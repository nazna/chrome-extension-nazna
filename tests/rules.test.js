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

function matchAmazonShortener(rules, url) {
  const sorted = [...rules].sort((a, b) => b.priority - a.priority);
  for (const rule of sorted) {
    const regex = compileDnrRegex(rule.condition);
    if (regex.test(url)) {
      const replacement = rule.action.redirect.regexSubstitution.replace(/\\(\d+)/g, '$$$1');
      return { rule, redirected: url.replace(regex, replacement) };
    }
  }
  return null;
}

test('manifest references only existing files, syncs version, and declares exact minimal permissions', () => {
  const manifest = readJson('manifest.json');
  const pkg = readJson('package.json');

  assert.equal(manifest.manifest_version, 3);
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

  for (const cs of manifest.content_scripts) {
    for (const file of cs.js) {
      assert.ok(existsSync(resolve(rootDir, file)), `missing content script: ${file}`);
    }
  }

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
    ['https://www.amazon.co.jp/dp/B09V3KXJPB/ref=a?next=/dp/0000000000', 'https://www.amazon.co.jp/dp/B09V3KXJPB'],
    ['https://www.amazon.co.jp/dp/B09V3KXJPB/ref=a/dp/0000000000', 'https://www.amazon.co.jp/dp/B09V3KXJPB'],
    ['https://www.amazon.co.jp/Product/dp/B09V3KXJPB/ref=a/dp/0000000000', 'https://www.amazon.co.jp/dp/B09V3KXJPB'],
  ];

  for (const [input, expected] of positiveCases) {
    const match = matchAmazonShortener(amazonRules, input);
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
    assert.equal(matchAmazonShortener(amazonRules, input), null, `should not match: ${input}`);
  }
});

test('url-normalizer rules strip tracking params case-sensitively and scope th to amazon.co.jp', () => {
  const rules = readJson('rules/url-normalizer.json');
  assert.equal(rules.length, 2);

  const [globalRule, amazonThRule] = rules;
  assert.equal(globalRule.id, 1);
  assert.equal(globalRule.priority, 1);
  assert.equal(globalRule.condition.isUrlFilterCaseSensitive, true);
  assert.deepEqual(globalRule.condition.resourceTypes, ['main_frame']);
  assert.equal(globalRule.condition.requestDomains, undefined);

  const globalParams = globalRule.action.redirect.transform.queryTransform.removeParams;
  assert.deepEqual(globalParams, [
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
  ]);

  const globalRegex = compileDnrRegex(globalRule.condition);
  for (const param of globalParams) {
    assert.match(`https://example.com/page?${param}=value`, globalRegex, `should match ?${param}=value`);
    assert.match(`https://example.com/page?keep=1&${param}=value`, globalRegex, `should match &${param}=value`);
    assert.match(`https://example.com/page?${param}`, globalRegex, `should match valueless ?${param}`);
    assert.match(`https://example.com/page?keep=1&${param}`, globalRegex, `should match valueless &${param}`);
    assert.match(`https://example.com/page?${param}&keep=1`, globalRegex, `should match valueless ?${param}&`);
  }

  for (const url of [
    'https://example.com/page?q=hello&page=2',
    'https://example.com/page?th=1',
    'https://example.com/page?UTM_SOURCE=1',
    'https://example.com/page?my_utm_source=1',
    'https://example.com/page?utm_source_extra=1',
    'https://example.com/page?path=1&width=100&th_extra=1',
  ]) {
    assert.doesNotMatch(url, globalRegex, `global rule should not match: ${url}`);
  }

  assert.equal(amazonThRule.id, 2);
  assert.equal(amazonThRule.priority, 1);
  assert.equal(amazonThRule.condition.isUrlFilterCaseSensitive, true);
  assert.deepEqual(amazonThRule.condition.resourceTypes, ['main_frame']);
  assert.deepEqual(amazonThRule.condition.requestDomains, ['amazon.co.jp']);
  assert.deepEqual(amazonThRule.action.redirect.transform.queryTransform.removeParams, ['th']);

  const thRegex = compileDnrRegex(amazonThRule.condition);
  for (const url of [
    'https://www.amazon.co.jp/s?k=test&th=1',
    'https://www.amazon.co.jp/s?th=1',
    'https://www.amazon.co.jp/s?th',
    'https://www.amazon.co.jp/s?k=test&th',
    'https://www.amazon.co.jp/s?th&k=test',
  ]) {
    assert.match(url, thRegex, `th rule should match: ${url}`);
  }

  for (const url of [
    'https://www.amazon.co.jp/s?path=1',
    'https://www.amazon.co.jp/s?width=100',
    'https://www.amazon.co.jp/s?th_extra=1',
    'https://www.amazon.co.jp/s?TH=1',
  ]) {
    assert.doesNotMatch(url, thRegex, `th rule should not match: ${url}`);
  }
});
