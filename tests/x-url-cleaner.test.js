import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const scriptCode = readFileSync(new URL('../src/content/x-url-cleaner.js', import.meta.url), 'utf8');

function loadXUrlCleaner(extraGlobals = {}) {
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

const { cleanXUrl, installHistoryCleaner } = loadXUrlCleaner();

test('cleanXUrl strips query params and trailing slashes on status URLs while preserving subpaths and hash', () => {
  const base = 'https://x.com/home';

  assert.equal(
    cleanXUrl('/Shachiku_bank/status/2137549420002709953?Ob=fXwR6R1pp2l23QViUbI&s=09', base),
    'https://x.com/Shachiku_bank/status/2137549420002709953',
  );
  assert.equal(
    cleanXUrl('/Shachiku_bank/status/2137549420002709953/?Ob=fXwR6R1pp2l23QViUbI&s=09#top', base),
    'https://x.com/Shachiku_bank/status/2137549420002709953#top',
  );
  assert.equal(
    cleanXUrl('/Shachiku_bank/status/2137549420002709953/', base),
    'https://x.com/Shachiku_bank/status/2137549420002709953',
  );
  assert.equal(
    cleanXUrl('/Shachiku_bank/status/2137549420002709953?', base),
    'https://x.com/Shachiku_bank/status/2137549420002709953',
  );
  assert.equal(
    cleanXUrl('/Shachiku_bank/status/2137549420002709953/photo/1?Ob=xyz&s=09', base),
    'https://x.com/Shachiku_bank/status/2137549420002709953/photo/1',
  );
  assert.equal(
    cleanXUrl('/Shachiku_bank/status/2137549420002709953/photo/1/', base),
    'https://x.com/Shachiku_bank/status/2137549420002709953/photo/1',
  );
  assert.equal(
    cleanXUrl('/Shachiku_bank/statuses/2137549420002709953?s=20', base),
    'https://x.com/Shachiku_bank/status/2137549420002709953',
  );
  assert.equal(cleanXUrl('/i/web/status/2137549420002709953?s=20', base), 'https://x.com/i/status/2137549420002709953');
});

test('cleanXUrl leaves already-clean status URLs, non-status X routes, cross-origin, invalid, and empty inputs untouched', () => {
  const base = 'https://x.com/home';

  assert.equal(
    cleanXUrl('/Shachiku_bank/status/2137549420002709953', base),
    '/Shachiku_bank/status/2137549420002709953',
  );
  assert.equal(
    cleanXUrl('/Shachiku_bank/status/2137549420002709953/photo/1', base),
    '/Shachiku_bank/status/2137549420002709953/photo/1',
  );
  assert.equal(cleanXUrl('/search?q=hello&f=live', base), '/search?q=hello&f=live');
  assert.equal(
    cleanXUrl('/i/flow/login?redirect_after_login=%2FShachiku_bank%2Fstatus%2F2137549420002709953', base),
    '/i/flow/login?redirect_after_login=%2FShachiku_bank%2Fstatus%2F2137549420002709953',
  );
  assert.equal(cleanXUrl('/intent/tweet?text=hi', base), '/intent/tweet?text=hi');
  assert.equal(
    cleanXUrl('/Shachiku_bank/status/2137549420002709953abc?s=09', base),
    '/Shachiku_bank/status/2137549420002709953abc?s=09',
  );
  assert.equal(
    cleanXUrl('https://other.example.com/Shachiku_bank/status/2137549420002709953?s=09', base),
    'https://other.example.com/Shachiku_bank/status/2137549420002709953?s=09',
  );
  assert.equal(cleanXUrl('http://[::1', base), 'http://[::1');
  assert.equal(cleanXUrl(null, base), null);
  assert.equal(cleanXUrl(undefined, base), undefined);
  assert.equal(cleanXUrl('', base), '');
});

test('installHistoryCleaner intercepts replaceState and pushState, preserves 2-arg/empty calls, and is idempotent', () => {
  const { win, calls } = createFakeWindow('https://x.com/Shachiku_bank/status/2137549420002709953');

  assert.equal(installHistoryCleaner(win), true);
  assert.equal(installHistoryCleaner(win), false, 'second install on same History.prototype should be a no-op');
  assert.equal(calls.length, 0, 'already-clean initial location should not call replaceState');

  const ret1 = win.history.replaceState(
    { v: 1 },
    '',
    '/Shachiku_bank/status/2137549420002709953?Ob=fXwR6R1pp2l23QViUbI&s=09',
  );
  assert.equal(ret1, 'replace-return');
  assert.equal(win.location.href, 'https://x.com/Shachiku_bank/status/2137549420002709953');
  assert.deepEqual(structuredClone(calls[0]), {
    method: 'replaceState',
    args: [{ v: 1 }, '', 'https://x.com/Shachiku_bank/status/2137549420002709953'],
  });

  const ret2 = win.history.pushState(
    { v: 2 },
    '',
    '/Shachiku_bank/status/2137549420002709953/photo/1/?Ob=abc&s=09#img',
  );
  assert.equal(ret2, 'push-return');
  assert.equal(win.location.href, 'https://x.com/Shachiku_bank/status/2137549420002709953/photo/1#img');
  assert.deepEqual(structuredClone(calls[1]), {
    method: 'pushState',
    args: [{ v: 2 }, '', 'https://x.com/Shachiku_bank/status/2137549420002709953/photo/1#img'],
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
  win.history.replaceState({ v: 7 }, '', 'https://evil.example/Shachiku_bank/status/2137549420002709953?s=09');
  assert.deepEqual(structuredClone(calls[6]), {
    method: 'replaceState',
    args: [{ v: 7 }, '', 'https://evil.example/Shachiku_bank/status/2137549420002709953?s=09'],
  });
});

test('auto-installs on browser window, cleans initial dirty location.href, and leaks zero globals onto window', () => {
  const { win, calls } = createFakeWindow(
    'https://x.com/Shachiku_bank/status/2137549420002709953?Ob=fXwR6R1pp2l23QViUbI&s=09',
    {
      state: { page: 'status' },
    },
  );
  const keysBefore = Object.keys(win).sort();
  const protoKeysBefore = Object.getOwnPropertyNames(win.History.prototype).sort();

  loadXUrlCleaner({ window: win });

  assert.equal(win.location.href, 'https://x.com/Shachiku_bank/status/2137549420002709953');
  assert.equal(calls.length, 1);
  assert.deepEqual(structuredClone(calls[0]), {
    method: 'replaceState',
    args: [{ page: 'status' }, '', 'https://x.com/Shachiku_bank/status/2137549420002709953'],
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
