import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { escapeHtml, extractPageLinkInfo, formatLinkPayload } from '../src/actions/copy-link.js';

function createFakeDoc({ ogTitle = null, title = '', canonicalHref = null, baseURI } = {}) {
  return {
    title,
    baseURI,
    querySelector(selector) {
      if (selector === "meta[property='og:title']" && ogTitle != null) {
        return {
          getAttribute(name) {
            return name === 'content' ? ogTitle : null;
          },
        };
      }
      if (selector === 'link[rel~="canonical" i]' && canonicalHref != null) {
        return {
          href: canonicalHref,
          getAttribute(name) {
            return name === 'href' ? canonicalHref : null;
          },
        };
      }
      return null;
    },
  };
}

test('prefers og:title and canonical URL when both exist', () => {
  const doc = createFakeDoc({
    ogTitle: 'OG Article Title',
    title: 'Document Title - Site',
    canonicalHref: 'https://example.com/articles/42',
  });
  const loc = { href: 'https://example.com/articles/42?ref=share' };

  const info = extractPageLinkInfo(doc, loc);

  assert.deepEqual(info, {
    title: 'OG Article Title',
    url: 'https://example.com/articles/42',
  });
});

test('falls back from blank og:title to trimmed document.title and then location.href', () => {
  const loc = { href: 'https://example.com/page' };

  const trimmedDoc = createFakeDoc({
    ogTitle: '   ',
    title: '  Fallback Title  ',
    canonicalHref: null,
  });
  assert.deepEqual(extractPageLinkInfo(trimmedDoc, loc), {
    title: 'Fallback Title',
    url: 'https://example.com/page',
  });

  const emptyTitleDoc = createFakeDoc({ ogTitle: null, title: '' });
  assert.deepEqual(extractPageLinkInfo(emptyTitleDoc, loc), {
    title: 'https://example.com/page',
    url: 'https://example.com/page',
  });

  const whitespaceTitleDoc = createFakeDoc({ ogTitle: '  ', title: '   \t\n  ' });
  assert.deepEqual(extractPageLinkInfo(whitespaceTitleDoc, loc), {
    title: 'https://example.com/page',
    url: 'https://example.com/page',
  });
});

test('resolves relative canonical URLs with baseURI and accepts cross-origin https canonicals', () => {
  const loc = { href: 'https://example.com/a/b/raw?a=1' };

  const relDoc = createFakeDoc({ title: 'Title', canonicalHref: '/canonical' });
  assert.equal(extractPageLinkInfo(relDoc, loc).url, 'https://example.com/canonical');

  const baseDoc = createFakeDoc({
    title: 'Title',
    canonicalHref: 'clean',
    baseURI: 'https://example.com/a/',
  });
  assert.equal(extractPageLinkInfo(baseDoc, loc).url, 'https://example.com/a/clean');

  const crossOriginDoc = createFakeDoc({
    title: 'Title',
    canonicalHref: 'https://canonical.example.org/article',
  });
  assert.equal(extractPageLinkInfo(crossOriginDoc, loc).url, 'https://canonical.example.org/article');
});

test('ignores blank, malformed, credential-bearing, and non-http(s) canonical URLs', () => {
  const loc = { href: 'https://example.com/raw?a=1' };

  for (const canonicalHref of [
    '   ',
    'http://[::1',
    'javascript:alert(1)',
    'data:text/html,hi',
    'file:///etc/passwd',
    'https://user:pass@example.com/secret',
    'https://user@example.com/secret',
  ]) {
    const doc = createFakeDoc({ title: 'Title', canonicalHref });
    assert.equal(extractPageLinkInfo(doc, loc).url, loc.href, `should ignore canonical: ${canonicalHref}`);
  }
});

test('extractPageLinkInfo serializes cleanly with zero outer bindings for executeScript', () => {
  const doc = createFakeDoc({
    ogTitle: '  Isolated Title  ',
    canonicalHref: 'https://example.com/isolated',
  });
  const loc = { href: 'https://example.com/raw' };

  const serialized = `(${extractPageLinkInfo.toString()})(document, window.location)`;
  const result = vm.runInNewContext(serialized, {
    URL,
    document: doc,
    window: { location: loc },
  });

  assert.deepEqual(structuredClone(result), {
    title: 'Isolated Title',
    url: 'https://example.com/isolated',
  });
});

test('escapes HTML and sanitizes Markdown special characters when formatting link payload', () => {
  assert.equal(escapeHtml(`A & B <"tag"> 'quote'`), 'A &amp; B &lt;&quot;tag&quot;&gt; &#39;quote&#39;');

  const payload = formatLinkPayload({
    title: 'Cats & Dogs <"Best">',
    url: 'https://example.com/?a=1&b="2"',
  });

  assert.deepEqual(payload, {
    html: '<a href="https://example.com/?a=1&amp;b=&quot;2&quot;">Cats &amp; Dogs &lt;&quot;Best&quot;&gt;</a>',
    plain: '[Cats & Dogs <"Best">](https://example.com/?a=1&b="2")',
    title: 'Cats & Dogs <"Best">',
    url: 'https://example.com/?a=1&b="2"',
  });

  const injected = formatLinkPayload({
    title: 'Doc](https://evil.example/phish)\r\n[x] \\test',
    url: 'https://en.wikipedia.org/wiki/Foo_(bar)<baz>',
  });

  assert.equal(
    injected.plain,
    '[Doc\\](https://evil.example/phish) \\[x\\] \\\\test](https://en.wikipedia.org/wiki/Foo_%28bar%29%3Cbaz%3E)',
  );
  assert.equal(
    injected.html,
    '<a href="https://en.wikipedia.org/wiki/Foo_(bar)&lt;baz&gt;">Doc](https://evil.example/phish)\r\n[x] \\test</a>',
  );
});

test('formatLinkPayload rejects non-http(s) and invalid URLs as defense-in-depth', () => {
  for (const url of [
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'not a url',
  ]) {
    assert.throws(() => formatLinkPayload({ title: 'Title', url }), Error, `should reject ${url}`);
  }
});
