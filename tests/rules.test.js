import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(fileURLToPath(new URL('..', import.meta.url)));

function readJson(relativePath) {
  return JSON.parse(readFileSync(resolve(rootDir, relativePath), 'utf8'));
}

function compileDnrRegex(condition) {
  // Chrome DNR defaults isUrlFilterCaseSensitive to false when omitted.
  const flags = condition.isUrlFilterCaseSensitive === true ? '' : 'i';
  return new RegExp(condition.regexFilter, flags);
}

function matchesDomainList(hostname, domains) {
  return domains.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`));
}

function matchesDnrCondition(condition, rawUrl) {
  const parsed = new URL(rawUrl);
  if (condition.urlFilter && !rawUrl.includes(condition.urlFilter)) {
    return false;
  }
  if (condition.regexFilter && !compileDnrRegex(condition).test(rawUrl)) {
    return false;
  }
  if (condition.requestDomains && !matchesDomainList(parsed.hostname, condition.requestDomains)) {
    return false;
  }
  if (condition.excludedRequestDomains && matchesDomainList(parsed.hostname, condition.excludedRequestDomains)) {
    return false;
  }
  return true;
}

function applyRemoveParams(rawUrl, removeParams) {
  const removeSet = new Set(removeParams);
  const qIndex = rawUrl.indexOf('?');
  if (qIndex === -1) return null;

  const base = rawUrl.slice(0, qIndex);
  const query = rawUrl.slice(qIndex + 1);
  const kept = query.split('&').filter((pair) => {
    const eqIndex = pair.indexOf('=');
    const key = eqIndex === -1 ? pair : pair.slice(0, eqIndex);
    return !removeSet.has(key);
  });

  const nextUrl = kept.length > 0 ? `${base}?${kept.join('&')}` : base;
  return nextUrl === rawUrl ? null : nextUrl;
}

function applyUrlNormalizer(rules, rawUrl) {
  const matched = rules.filter((rule) => matchesDnrCondition(rule.condition, rawUrl));
  assert.ok(matched.length <= 1, `expected at most one matching url-normalizer rule for ${rawUrl}`);
  if (matched.length === 0) return null;

  const [rule] = matched;
  const redirected = applyRemoveParams(rawUrl, rule.action.redirect.transform.queryTransform.removeParams);
  return redirected ? { rule, redirected } : null;
}

function matchRegexRedirect(rules, url) {
  const sorted = [...rules].sort((a, b) => b.priority - a.priority);
  for (const rule of sorted) {
    if (!matchesDnrCondition(rule.condition, url)) {
      continue;
    }
    const regex = compileDnrRegex(rule.condition);
    const replacement = rule.action.redirect.regexSubstitution.replace(/\\(\d+)/g, '$$$1');
    return { rule, redirected: url.replace(regex, replacement) };
  }
  return null;
}

test('manifest references only existing files, syncs version, and declares exact minimal permissions', () => {
  const manifest = readJson('manifest.json');
  const pkg = readJson('package.json');

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, 'nazna');
  assert.equal(manifest.action.default_title, 'nazna');
  assert.equal(manifest.$schema, undefined, '$schema should not be present in Chrome manifest');
  assert.equal(manifest.minimum_chrome_version, '123');
  assert.equal(manifest.version, pkg.version, 'manifest.version must match package.json version');

  const requiredFiles = [
    manifest.action.default_popup,
    'src/popup/popup.css',
    'src/popup/popup.js',
    manifest.background.service_worker,
    'src/offscreen/offscreen.html',
    'src/offscreen/offscreen.js',
  ];
  for (const file of requiredFiles) {
    assert.ok(existsSync(resolve(rootDir, file)), `missing required extension file: ${file}`);
  }

  assert.equal(manifest.content_scripts.length, 4);
  for (const cs of manifest.content_scripts) {
    const files = [...(cs.js ?? []), ...(cs.css ?? [])];
    assert.ok(files.length > 0, 'content script entry must declare at least one js or css file');
    for (const file of files) {
      assert.ok(existsSync(resolve(rootDir, file)), `missing content script asset: ${file}`);
    }
  }

  const amazonCleanerScript = manifest.content_scripts.find((cs) =>
    cs.js?.includes('src/content/amazon-url-cleaner.js'),
  );
  assert.ok(amazonCleanerScript, 'missing amazon-url-cleaner content script entry');
  assert.deepEqual(amazonCleanerScript.matches, ['https://www.amazon.co.jp/*']);
  assert.equal(amazonCleanerScript.run_at, 'document_start');
  assert.equal(amazonCleanerScript.world, 'MAIN');

  const xCleanerScript = manifest.content_scripts.find((cs) => cs.js?.includes('src/content/x-url-cleaner.js'));
  assert.ok(xCleanerScript, 'missing x-url-cleaner content script entry');
  assert.deepEqual(xCleanerScript.matches, ['https://x.com/*']);
  assert.equal(xCleanerScript.run_at, 'document_start');
  assert.equal(xCleanerScript.world, 'MAIN');

  const johoTodaiHideLoginStyle = manifest.content_scripts.find((cs) =>
    cs.css?.includes('src/content/joho-todai-hide-login.css'),
  );
  assert.ok(johoTodaiHideLoginStyle, 'missing joho-todai-hide-login content script entry');
  assert.deepEqual(johoTodaiHideLoginStyle.matches, ['https://joho-todai.com/*']);
  assert.equal(johoTodaiHideLoginStyle.run_at, 'document_start');

  const johoTodaiCss = readFileSync(resolve(rootDir, 'src/content/joho-todai-hide-login.css'), 'utf8');
  assert.match(johoTodaiCss, /#auth-nudge\s*\{[\s\S]*display:\s*none\s*!important;/);

  for (const resource of manifest.declarative_net_request.rule_resources) {
    assert.ok(existsSync(resolve(rootDir, resource.path)), `missing ruleset: ${resource.path}`);
  }

  assert.deepEqual(manifest.permissions, [
    'declarativeNetRequestWithHostAccess',
    'scripting',
    'activeTab',
    'contextMenus',
    'offscreen',
    'clipboardWrite',
  ]);
  assert.deepEqual(manifest.host_permissions, ['https://*/*', 'http://*/*']);
});

test('amazon-shortener rules shorten product URLs safely without false positives or self-matching', () => {
  const amazonRules = readJson('rules/amazon-shortener.json');
  const normalizerRules = readJson('rules/url-normalizer.json');

  assert.equal(amazonRules.length, 2);
  const maxNormalizerPriority = Math.max(...normalizerRules.map((rule) => rule.priority));
  const ids = new Set();

  for (const rule of amazonRules) {
    assert.ok(!ids.has(rule.id), `duplicate amazon rule id: ${rule.id}`);
    ids.add(rule.id);
    assert.ok(rule.priority > maxNormalizerPriority);
    assert.deepEqual(rule.condition.resourceTypes, ['main_frame']);
    assert.equal(rule.condition.isUrlFilterCaseSensitive, true);
  }

  const positiveCases = [
    [
      'https://www.amazon.co.jp/%E5%95%86%E5%93%81%E5%90%8D/dp/B09V3KXJPB/ref=sr_1_1?th=1&srsltid=abc',
      'https://www.amazon.co.jp/dp/B09V3KXJPB',
    ],
    ['https://www.amazon.co.jp/Product-Name/dp/B09V3KXJPB', 'https://www.amazon.co.jp/dp/B09V3KXJPB'],
    ['https://www.amazon.co.jp/dp/B09V3KXJPB/', 'https://www.amazon.co.jp/dp/B09V3KXJPB'],
    ['https://www.amazon.co.jp/dp/B09V3KXJPB/ref=sr_1_1?th=1', 'https://www.amazon.co.jp/dp/B09V3KXJPB'],
    ['https://www.amazon.co.jp/dp/B09V3KXJPB?th=1', 'https://www.amazon.co.jp/dp/B09V3KXJPB'],
    ['https://www.amazon.co.jp/dp/B0HQMWBYV6?th=1&psc=1', 'https://www.amazon.co.jp/dp/B0HQMWBYV6'],
    ['https://www.amazon.co.jp/dp/B09V3KXJPB/ref=a?next=/dp/0000000000', 'https://www.amazon.co.jp/dp/B09V3KXJPB'],
    ['https://www.amazon.co.jp/dp/B09V3KXJPB/ref=a/dp/0000000000', 'https://www.amazon.co.jp/dp/B09V3KXJPB'],
    ['https://www.amazon.co.jp/Product/dp/B09V3KXJPB/ref=a/dp/0000000000', 'https://www.amazon.co.jp/dp/B09V3KXJPB'],
  ];

  for (const [input, expected] of positiveCases) {
    const match = matchRegexRedirect(amazonRules, input);
    assert.ok(match, `expected amazon-shortener to match: ${input}`);
    assert.equal(match.redirected, expected, `unexpected redirect for ${input}`);
  }

  const negativeCases = [
    'https://www.amazon.co.jp/dp/B09V3KXJPB',
    'https://www.amazon.co.jp/gp/cart/view.html',
    'https://www.amazon.co.jp/ap/signin?openid.return_to=https://www.amazon.co.jp/dp/B09V3KXJPB',
    'https://www.amazon.co.jp/s?k=udp/1234567890',
    'https://www.amazon.co.jp/foo-dp/1234567890',
    'https://www.amazon.co.jp/dp/B09V3KXJPB12345',
    'https://www.amazon.co.jp/Product/dp/B09V3KXJPB12345',
    'https://www.amazon.co.jp/dp/promotions?page=1',
  ];

  for (const input of negativeCases) {
    assert.equal(matchRegexRedirect(amazonRules, input), null, `should not match: ${input}`);
  }
});

test('x-shortener rules simplify X/Twitter status URLs safely without false positives or self-matching', () => {
  const xRules = readJson('rules/x-shortener.json');
  const normalizerRules = readJson('rules/url-normalizer.json');

  assert.equal(xRules.length, 5);
  const maxNormalizerPriority = Math.max(...normalizerRules.map((rule) => rule.priority));
  const ids = new Set();

  for (const rule of xRules) {
    assert.ok(!ids.has(rule.id), `duplicate x-shortener rule id: ${rule.id}`);
    ids.add(rule.id);
    assert.ok(rule.priority > maxNormalizerPriority);
    assert.deepEqual(rule.condition.resourceTypes, ['main_frame']);
    assert.equal(rule.condition.isUrlFilterCaseSensitive, true);
  }

  const positiveCases = [
    [
      'https://x.com/Shachiku_bank/status/2137549420002709953?Ob=fXwR6R1pp2l23QViUbI&s=09',
      'https://x.com/Shachiku_bank/status/2137549420002709953',
    ],
    [
      'https://x.com/Shachiku_bank/status/2137549420002709953/?Ob=fXwR6R1pp2l23QViUbI&s=09',
      'https://x.com/Shachiku_bank/status/2137549420002709953',
    ],
    [
      'https://x.com/Shachiku_bank/status/2137549420002709953/',
      'https://x.com/Shachiku_bank/status/2137549420002709953',
    ],
    [
      'https://x.com/Shachiku_bank/status/2137549420002709953///?s=20&t=abc',
      'https://x.com/Shachiku_bank/status/2137549420002709953',
    ],
    [
      'https://x.com/Shachiku_bank/status/2137549420002709953?',
      'https://x.com/Shachiku_bank/status/2137549420002709953',
    ],
    [
      'https://x.com/Shachiku_bank/status/2137549420002709953/photo/1?Ob=fXwR6R1pp2l23QViUbI&s=09',
      'https://x.com/Shachiku_bank/status/2137549420002709953/photo/1',
    ],
    [
      'https://x.com/Shachiku_bank/status/2137549420002709953/photo/1/',
      'https://x.com/Shachiku_bank/status/2137549420002709953/photo/1',
    ],
    [
      'https://x.com/Shachiku_bank/status/2137549420002709953/video/1?s=20',
      'https://x.com/Shachiku_bank/status/2137549420002709953/video/1',
    ],
    [
      'https://x.com/Shachiku_bank/status/2137549420002709953/quotes?s=20&utm_source=x',
      'https://x.com/Shachiku_bank/status/2137549420002709953/quotes',
    ],
    [
      'https://x.com/Shachiku_bank/statuses/2137549420002709953?s=20',
      'https://x.com/Shachiku_bank/status/2137549420002709953',
    ],
    [
      'https://x.com/Shachiku_bank/statuses/2137549420002709953',
      'https://x.com/Shachiku_bank/status/2137549420002709953',
    ],
    ['https://x.com/i/status/2137549420002709953?Ob=abc&s=09', 'https://x.com/i/status/2137549420002709953'],
    ['https://x.com/i/web/status/2137549420002709953?Ob=abc&s=09', 'https://x.com/i/status/2137549420002709953'],
    [
      'https://twitter.com/i/web/status/2137549420002709953/photo/1/?s=20',
      'https://x.com/i/status/2137549420002709953/photo/1',
    ],
    [
      'https://twitter.com/Shachiku_bank/status/2137549420002709953?Ob=abc&s=09',
      'https://x.com/Shachiku_bank/status/2137549420002709953',
    ],
    [
      'https://twitter.com/Shachiku_bank/status/2137549420002709953',
      'https://x.com/Shachiku_bank/status/2137549420002709953',
    ],
    [
      'https://mobile.twitter.com/Shachiku_bank/statuses/2137549420002709953/photo/2?s=20',
      'https://x.com/Shachiku_bank/status/2137549420002709953/photo/2',
    ],
    [
      'https://www.twitter.com/Shachiku_bank/status/2137549420002709953?s=20',
      'https://x.com/Shachiku_bank/status/2137549420002709953',
    ],
    [
      'https://mobile.x.com/Shachiku_bank/status/2137549420002709953?s=20',
      'https://x.com/Shachiku_bank/status/2137549420002709953',
    ],
    [
      'https://www.x.com/Shachiku_bank/status/2137549420002709953',
      'https://x.com/Shachiku_bank/status/2137549420002709953',
    ],
    [
      'http://x.com/Shachiku_bank/status/2137549420002709953?s=20',
      'https://x.com/Shachiku_bank/status/2137549420002709953',
    ],
    [
      'http://mobile.x.com/Shachiku_bank/status/2137549420002709953',
      'https://x.com/Shachiku_bank/status/2137549420002709953',
    ],
  ];

  for (const [input, expected] of positiveCases) {
    const match = matchRegexRedirect(xRules, input);
    assert.ok(match, `expected x-shortener to match: ${input}`);
    assert.equal(match.redirected, expected, `unexpected redirect for ${input}`);
    assert.equal(
      matchRegexRedirect(xRules, match.redirected),
      null,
      `redirect target must not match again (redirect loop): ${match.redirected}`,
    );
  }

  const negativeCases = [
    'https://x.com/Shachiku_bank/status/2137549420002709953',
    'https://x.com/Shachiku_bank/status/2137549420002709953/photo/1',
    'https://x.com/Shachiku_bank/status/2137549420002709953/quotes',
    'https://x.com/i/status/2137549420002709953',
    'https://x.com/home',
    'https://x.com/search?q=https://x.com/Shachiku_bank/status/2137549420002709953&f=live',
    'https://x.com/i/flow/login?redirect_after_login=%2FShachiku_bank%2Fstatus%2F2137549420002709953',
    'https://x.com/intent/tweet?url=https://x.com/Shachiku_bank/status/2137549420002709953',
    'https://x.com/Shachiku_bank/status/notanumber?s=20',
    'https://x.com/Shachiku_bank/status/2137549420002709953abc?s=20',
    'https://notx.com/Shachiku_bank/status/2137549420002709953?s=20',
    'https://api.x.com/Shachiku_bank/status/2137549420002709953?s=20',
  ];

  for (const input of negativeCases) {
    assert.equal(matchRegexRedirect(xRules, input), null, `should not match: ${input}`);
  }
});

test('url-normalizer rules use regex-free mutually exclusive queryTransform rules and scope th and psc to amazon.co.jp', () => {
  const rules = readJson('rules/url-normalizer.json');
  assert.equal(rules.length, 2);

  const expectedGlobalParams = [
    'srsltid',
    'utm_source',
    'utm_medium',
    'utm_campaign',
    'utm_term',
    'utm_content',
    'utm_id',
    'utm_source_platform',
    'utm_creative_format',
    'utm_marketing_tactic',
    'fbclid',
  ];

  const [globalRule, amazonRule] = rules;

  for (const rule of rules) {
    assert.equal(rule.priority, 1);
    assert.equal(rule.condition.regexFilter, undefined, 'url-normalizer should avoid regexFilter 2KB memory limit');
    assert.equal(rule.condition.urlFilter, '?');
    assert.deepEqual(rule.condition.resourceTypes, ['main_frame']);
  }

  assert.equal(globalRule.id, 1);
  assert.deepEqual(globalRule.condition.excludedRequestDomains, ['amazon.co.jp']);
  assert.equal(globalRule.condition.requestDomains, undefined);
  assert.deepEqual(globalRule.action.redirect.transform.queryTransform.removeParams, expectedGlobalParams);

  assert.equal(amazonRule.id, 2);
  assert.deepEqual(amazonRule.condition.requestDomains, ['amazon.co.jp']);
  assert.equal(amazonRule.condition.excludedRequestDomains, undefined);
  assert.deepEqual(amazonRule.action.redirect.transform.queryTransform.removeParams, [
    ...expectedGlobalParams,
    'th',
    'psc',
  ]);

  for (const param of expectedGlobalParams) {
    assert.equal(
      applyUrlNormalizer(rules, `https://example.com/page?${param}=value`)?.redirected,
      'https://example.com/page',
      `should strip ?${param}=value`,
    );
    assert.equal(
      applyUrlNormalizer(rules, `https://example.com/page?keep=1&${param}=value`)?.redirected,
      'https://example.com/page?keep=1',
      `should strip &${param}=value`,
    );
    assert.equal(
      applyUrlNormalizer(rules, `https://example.com/page?${param}`)?.redirected,
      'https://example.com/page',
      `should strip valueless ?${param}`,
    );
    assert.equal(
      applyUrlNormalizer(rules, `https://example.com/page?keep=1&${param}`)?.redirected,
      'https://example.com/page?keep=1',
      `should strip valueless &${param}`,
    );
    assert.equal(
      applyUrlNormalizer(rules, `https://example.com/page?${param}&keep=1`)?.redirected,
      'https://example.com/page?keep=1',
      `should strip valueless ?${param}&`,
    );
  }

  assert.equal(
    applyUrlNormalizer(rules, 'https://example.com/page?th=1&psc=1&utm_source=x')?.redirected,
    'https://example.com/page?th=1&psc=1',
    'non-Amazon sites should keep th and psc while stripping tracking params',
  );

  for (const url of [
    'https://example.com/page',
    'https://example.com/page?q=hello&page=2',
    'https://example.com/page?th=1',
    'https://example.com/page?psc=1',
    'https://notamazon.co.jp/page?th=1&psc=1',
    'https://example.com/page?UTM_SOURCE=1',
    'https://example.com/page?my_utm_source=1',
    'https://example.com/page?utm_source_extra=1',
    'https://example.com/page?path=1&width=100&th_extra=1',
  ]) {
    assert.equal(applyUrlNormalizer(rules, url), null, `should be a no-op for: ${url}`);
  }

  const amazonCases = [
    ['https://www.amazon.co.jp/s?k=foo&th=1', 'https://www.amazon.co.jp/s?k=foo'],
    ['https://www.amazon.co.jp/s?k=foo&psc=1', 'https://www.amazon.co.jp/s?k=foo'],
    ['https://www.amazon.co.jp/s?k=foo&th=1&psc=1', 'https://www.amazon.co.jp/s?k=foo'],
    ['https://amazon.co.jp/s?th=1&psc', 'https://amazon.co.jp/s'],
    ['https://www.amazon.co.jp/s?th', 'https://www.amazon.co.jp/s'],
    ['https://www.amazon.co.jp/s?k=foo&th', 'https://www.amazon.co.jp/s?k=foo'],
    ['https://www.amazon.co.jp/s?th&k=foo', 'https://www.amazon.co.jp/s?k=foo'],
    ['https://www.amazon.co.jp/s?k=foo&th=1&psc=1&utm_source=x&fbclid', 'https://www.amazon.co.jp/s?k=foo'],
  ];

  for (const [input, expected] of amazonCases) {
    const res = applyUrlNormalizer(rules, input);
    assert.ok(res, `expected Amazon rule to redirect: ${input}`);
    assert.equal(res.rule.id, 2);
    assert.equal(res.redirected, expected, `unexpected Amazon redirect for ${input}`);
  }

  for (const url of [
    'https://www.amazon.co.jp/s',
    'https://www.amazon.co.jp/s?path=1',
    'https://www.amazon.co.jp/s?width=100',
    'https://www.amazon.co.jp/s?th_extra=1',
    'https://www.amazon.co.jp/s?psc_extra=1',
    'https://www.amazon.co.jp/s?TH=1&PSC=1',
  ]) {
    assert.equal(applyUrlNormalizer(rules, url), null, `Amazon rule should be a no-op for: ${url}`);
  }
});
