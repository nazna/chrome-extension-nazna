import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { replaceWithCanonicalUrl } from '../src/actions/canonical-url.js';

function createFakeDoc(canonicalHref, { baseURI, omitGetAttribute = false } = {}) {
  return {
    baseURI,
    querySelector(selector) {
      if (selector !== 'link[rel~="canonical" i]' || canonicalHref == null) {
        return null;
      }
      const link = { href: canonicalHref };
      if (!omitGetAttribute) {
        link.getAttribute = (name) => (name === 'href' ? canonicalHref : null);
      }
      return link;
    },
  };
}

function createFakeHistory({ throwOnReplace = false } = {}) {
  const calls = [];
  return {
    calls,
    replaceState(...args) {
      calls.push(args);
      if (throwOnReplace) {
        throw new Error('SecurityError');
      }
    },
  };
}

test('replaces URL when same-origin canonical link differs from current URL', () => {
  const doc = createFakeDoc('https://example.com/articles/123');
  const loc = { href: 'https://example.com/articles/123?ref=top&page=1' };
  const hist = createFakeHistory();

  const result = replaceWithCanonicalUrl(doc, loc, hist);

  assert.deepEqual(result, {
    ok: true,
    changed: true,
    url: 'https://example.com/articles/123',
  });
  assert.deepEqual(hist.calls, [[null, '', 'https://example.com/articles/123']]);
});

test('resolves relative canonical URLs against current location and document.baseURI', () => {
  const doc = createFakeDoc('/clean/path');
  const loc = { href: 'https://example.com/dirty/path?foo=bar' };
  const hist = createFakeHistory();

  const result = replaceWithCanonicalUrl(doc, loc, hist);
  assert.deepEqual(result, {
    ok: true,
    changed: true,
    url: 'https://example.com/clean/path',
  });
  assert.deepEqual(hist.calls, [[null, '', 'https://example.com/clean/path']]);

  const baseDoc = createFakeDoc('clean', { baseURI: 'https://example.com/a/' });
  const baseLoc = { href: 'https://example.com/a/b/page' };
  const baseHist = createFakeHistory();

  const baseResult = replaceWithCanonicalUrl(baseDoc, baseLoc, baseHist);
  assert.deepEqual(baseResult, {
    ok: true,
    changed: true,
    url: 'https://example.com/a/clean',
  });
  assert.deepEqual(baseHist.calls, [[null, '', 'https://example.com/a/clean']]);
});

test('supports protocol-relative, whitespace-padded, hash-stripped, http:, and link.href fallback URLs', () => {
  const loc = { href: 'https://example.com/articles/123#section' };

  const protoRelHist = createFakeHistory();
  assert.deepEqual(replaceWithCanonicalUrl(createFakeDoc('//example.com/articles/123'), loc, protoRelHist), {
    ok: true,
    changed: true,
    url: 'https://example.com/articles/123',
  });

  const paddedHist = createFakeHistory();
  assert.deepEqual(replaceWithCanonicalUrl(createFakeDoc('  https://example.com/clean  '), loc, paddedHist), {
    ok: true,
    changed: true,
    url: 'https://example.com/clean',
  });

  const httpHist = createFakeHistory();
  assert.deepEqual(
    replaceWithCanonicalUrl(
      createFakeDoc('http://example.com/clean'),
      { href: 'http://example.com/raw?a=1' },
      httpHist,
    ),
    {
      ok: true,
      changed: true,
      url: 'http://example.com/clean',
    },
  );

  const fallbackHist = createFakeHistory();
  assert.deepEqual(
    replaceWithCanonicalUrl(
      createFakeDoc('https://example.com/fallback', { omitGetAttribute: true }),
      loc,
      fallbackHist,
    ),
    {
      ok: true,
      changed: true,
      url: 'https://example.com/fallback',
    },
  );
});

test('skips replaceState when already at canonical URL', () => {
  const doc = createFakeDoc('https://example.com/articles/123');
  const loc = { href: 'https://example.com/articles/123' };
  const hist = createFakeHistory();

  const result = replaceWithCanonicalUrl(doc, loc, hist);

  assert.deepEqual(result, {
    ok: true,
    changed: false,
    url: 'https://example.com/articles/123',
  });
  assert.equal(hist.calls.length, 0);
});

test('returns not-found when canonical link is missing or empty', () => {
  const hist = createFakeHistory();
  const loc = { href: 'https://example.com/articles/123' };

  assert.deepEqual(replaceWithCanonicalUrl(createFakeDoc(null), loc, hist), {
    ok: false,
    reason: 'not-found',
  });
  assert.deepEqual(replaceWithCanonicalUrl(createFakeDoc('   '), loc, hist), {
    ok: false,
    reason: 'not-found',
  });
  assert.equal(hist.calls.length, 0);
});

test('rejects cross-origin, protocol-mismatch, and port-mismatch canonical URLs without calling replaceState', () => {
  const loc = { href: 'https://example.com/articles/123' };
  const hist = createFakeHistory();

  assert.deepEqual(replaceWithCanonicalUrl(createFakeDoc('https://other.example.org/articles/123'), loc, hist), {
    ok: false,
    reason: 'cross-origin',
    url: 'https://other.example.org/articles/123',
  });
  assert.deepEqual(replaceWithCanonicalUrl(createFakeDoc('http://example.com/articles/123'), loc, hist), {
    ok: false,
    reason: 'cross-origin',
    url: 'http://example.com/articles/123',
  });
  assert.deepEqual(replaceWithCanonicalUrl(createFakeDoc('https://example.com:8443/articles/123'), loc, hist), {
    ok: false,
    reason: 'cross-origin',
    url: 'https://example.com:8443/articles/123',
  });
  assert.equal(hist.calls.length, 0);
});

test('rejects non-http(s), malformed, and credential-bearing canonical URLs', () => {
  const loc = { href: 'https://example.com/articles/123' };
  const hist = createFakeHistory();

  for (const href of [
    'javascript:alert(1)',
    'data:text/html,hello',
    'http://[::1',
    'https://user:pass@example.com/articles/123',
    'https://user@example.com/articles/123',
  ]) {
    assert.deepEqual(
      replaceWithCanonicalUrl(createFakeDoc(href), loc, hist),
      { ok: false, reason: 'invalid-url' },
      `expected invalid-url for ${href}`,
    );
  }
  assert.equal(hist.calls.length, 0);
});

test('returns replace-failed when history.replaceState throws', () => {
  const doc = createFakeDoc('https://example.com/clean');
  const loc = { href: 'https://example.com/dirty?a=1' };
  const hist = createFakeHistory({ throwOnReplace: true });

  const result = replaceWithCanonicalUrl(doc, loc, hist);

  assert.deepEqual(result, {
    ok: false,
    reason: 'replace-failed',
  });
  assert.equal(hist.calls.length, 1);
});

test('replaceWithCanonicalUrl serializes cleanly with zero outer bindings for executeScript', () => {
  const doc = createFakeDoc('https://example.com/clean');
  const loc = { href: 'https://example.com/dirty?x=1' };
  const hist = createFakeHistory();

  const serialized = `(${replaceWithCanonicalUrl.toString()})(document, window.location, window.history)`;
  const result = vm.runInNewContext(serialized, {
    URL,
    document: doc,
    window: { location: loc, history: hist },
  });

  assert.deepEqual(structuredClone(result), {
    ok: true,
    changed: true,
    url: 'https://example.com/clean',
  });
  assert.deepEqual(hist.calls, [[null, '', 'https://example.com/clean']]);
});
