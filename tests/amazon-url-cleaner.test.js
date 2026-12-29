import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const scriptCode = readFileSync(new URL('../src/content/amazon-url-cleaner.js', import.meta.url), 'utf8');

function loadAmazonUrlCleaner(extraGlobals = {}) {
  const mod = { exports: {} };
  vm.runInNewContext(scriptCode, {
    module: mod,
    exports: mod.exports,
    URL,
    WeakSet,
    ...extraGlobals,
  });
  return mod.exports;
}

function createFakeWindow(initialHref, { state = { initial: true } } = {}) {
  const calls = [];

  class FakeHistory {
    constructor() {
      this.state = state;
    }

    replaceState(...args) {
      calls.push({ method: 'replaceState', args });
      if (args.length >= 1) this.state = args[0];
      if (args.length >= 3 && args[2] != null && args[2] !== '') {
        win.location.href = new URL(String(args[2]), win.location.href).href;
      }
      return 'replace-return';
    }

    pushState(...args) {
      calls.push({ method: 'pushState', args });
      if (args.length >= 1) this.state = args[0];
      if (args.length >= 3 && args[2] != null && args[2] !== '') {
        win.location.href = new URL(String(args[2]), win.location.href).href;
      }
      return 'push-return';
    }
  }

  const win = {
    History: FakeHistory,
    location: { href: initialHref },
    history: null,
  };
  win.history = new FakeHistory();

  return { win, calls };
}

const { cleanAmazonUrl, installHistoryCleaner } = loadAmazonUrlCleaner();

test('cleanAmazonUrl strips th, psc, tracking params, and ref paths on /dp/ URLs while preserving hash and functional params', () => {
  const base = 'https://www.amazon.co.jp/dp/B0HQMWBYV6';

  assert.equal(cleanAmazonUrl('/dp/B0HQMWBYV6?th=1&psc=1', base), 'https://www.amazon.co.jp/dp/B0HQMWBYV6');
  assert.equal(
    cleanAmazonUrl(
      '/%E5%95%86%E5%93%81%E5%90%8D/dp/B0HQMWBYV6/ref=sr_1_1?th=1&psc=1&utm_source=x#customerReviews',
      base,
    ),
    'https://www.amazon.co.jp/dp/B0HQMWBYV6#customerReviews',
  );
  assert.equal(
    cleanAmazonUrl('/dp/B0HQMWBYV6?smid=AN1VRQENFRJN5&th=1&psc=1', base),
    'https://www.amazon.co.jp/dp/B0HQMWBYV6?smid=AN1VRQENFRJN5',
  );
  assert.equal(
    cleanAmazonUrl('/dp/B0HQMWBYV6/ref=a/dp/0000000000?th=1', base),
    'https://www.amazon.co.jp/dp/B0HQMWBYV6',
  );
  assert.equal(
    cleanAmazonUrl('/Product/dp/B0HQMWBYV6/ref=a/dp/0000000000?psc=1', base),
    'https://www.amazon.co.jp/dp/B0HQMWBYV6',
  );
});

test('cleanAmazonUrl strips tracking/th/psc params on non-dp Amazon pages while keeping functional params', () => {
  const base = 'https://www.amazon.co.jp/s?k=book';

  assert.equal(cleanAmazonUrl('/s?k=book&th=1&psc=1', base), 'https://www.amazon.co.jp/s?k=book');
  assert.equal(
    cleanAmazonUrl(
      '/s?k=book&m=AN1VRQENFRJN5&srsltid=a&fbclid=b&utm_id=c&utm_source_platform=d&utm_creative_format=e&utm_marketing_tactic=f',
      base,
    ),
    'https://www.amazon.co.jp/s?k=book&m=AN1VRQENFRJN5',
  );
});

test('cleanAmazonUrl leaves non-matching paths, >10-char IDs, cross-origin, invalid, and empty inputs untouched', () => {
  const base = 'https://www.amazon.co.jp/';

  assert.equal(cleanAmazonUrl('/foo-dp/1234567890', base), '/foo-dp/1234567890');
  assert.equal(cleanAmazonUrl('/dp/B0HQMWBYV612345', base), '/dp/B0HQMWBYV612345');
  assert.equal(cleanAmazonUrl('/dp/promotions?k=1', base), '/dp/promotions?k=1');
  assert.equal(
    cleanAmazonUrl('https://other.example.com/dp/B0HQMWBYV6?th=1&psc=1', base),
    'https://other.example.com/dp/B0HQMWBYV6?th=1&psc=1',
  );
  assert.equal(cleanAmazonUrl('http://[::1', base), 'http://[::1');
  assert.equal(cleanAmazonUrl(null, base), null);
  assert.equal(cleanAmazonUrl(undefined, base), undefined);
  assert.equal(cleanAmazonUrl('', base), '');
});

test('installHistoryCleaner intercepts replaceState and pushState, preserves 2-arg/empty calls, and is idempotent', () => {
  const { win, calls } = createFakeWindow('https://www.amazon.co.jp/dp/B0HQMWBYV6');

  assert.equal(installHistoryCleaner(win), true);
  assert.equal(installHistoryCleaner(win), false, 'second install on same History.prototype should be a no-op');
  assert.equal(calls.length, 0, 'already-clean initial location should not call replaceState');

  const ret1 = win.history.replaceState({ v: 1 }, '', '/dp/B0HQMWBYV6?th=1&psc=1');
  assert.equal(ret1, 'replace-return');
  assert.equal(win.location.href, 'https://www.amazon.co.jp/dp/B0HQMWBYV6');
  assert.deepEqual(structuredClone(calls[0]), {
    method: 'replaceState',
    args: [{ v: 1 }, '', 'https://www.amazon.co.jp/dp/B0HQMWBYV6'],
  });

  const ret2 = win.history.pushState({ v: 2 }, '', '/Product/dp/B0HQMWBYV6/ref=twister?th=1&psc=1#detail');
  assert.equal(ret2, 'push-return');
  assert.equal(win.location.href, 'https://www.amazon.co.jp/dp/B0HQMWBYV6#detail');
  assert.deepEqual(structuredClone(calls[1]), {
    method: 'pushState',
    args: [{ v: 2 }, '', 'https://www.amazon.co.jp/dp/B0HQMWBYV6#detail'],
  });

  // 2-arg, null, undefined, and empty string URLs pass through untouched.
  win.history.replaceState({ v: 3 }, '');
  win.history.replaceState({ v: 4 }, '', null);
  win.history.pushState({ v: 5 }, '', undefined);
  win.history.pushState({ v: 6 }, '', '');

  assert.deepEqual(structuredClone(calls[2]), { method: 'replaceState', args: [{ v: 3 }, ''] });
  assert.deepEqual(structuredClone(calls[3]), { method: 'replaceState', args: [{ v: 4 }, '', null] });
  assert.deepEqual(structuredClone(calls[4]), { method: 'pushState', args: [{ v: 5 }, '', undefined] });
  assert.deepEqual(structuredClone(calls[5]), { method: 'pushState', args: [{ v: 6 }, '', ''] });

  // Cross-origin URL is passed through untouched so native SecurityError behavior is preserved.
  win.history.replaceState({ v: 7 }, '', 'https://evil.example/dp/B0HQMWBYV6?th=1');
  assert.deepEqual(structuredClone(calls[6]), {
    method: 'replaceState',
    args: [{ v: 7 }, '', 'https://evil.example/dp/B0HQMWBYV6?th=1'],
  });
});

test('auto-installs on browser window, cleans initial dirty location.href, and leaks zero globals onto window', () => {
  const { win, calls } = createFakeWindow('https://www.amazon.co.jp/dp/B0HQMWBYV6?th=1&psc=1', {
    state: { page: 'product' },
  });
  const keysBefore = Object.keys(win).sort();
  const protoKeysBefore = Object.getOwnPropertyNames(win.History.prototype).sort();

  loadAmazonUrlCleaner({ window: win });

  assert.equal(win.location.href, 'https://www.amazon.co.jp/dp/B0HQMWBYV6');
  assert.equal(calls.length, 1);
  assert.deepEqual(structuredClone(calls[0]), {
    method: 'replaceState',
    args: [{ page: 'product' }, '', 'https://www.amazon.co.jp/dp/B0HQMWBYV6'],
  });

  assert.deepEqual(Object.keys(win).sort(), keysBefore, 'must not leak properties onto window in MAIN world');
  assert.deepEqual(
    Object.getOwnPropertyNames(win.History.prototype).sort(),
    protoKeysBefore,
    'must not add properties to History.prototype',
  );
});

test('handles missing History prototype cleanly without throwing', () => {
  assert.equal(installHistoryCleaner(null), false);
  assert.equal(installHistoryCleaner({}), false);
});
