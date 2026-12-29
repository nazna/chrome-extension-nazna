import assert from 'node:assert/strict';
import test from 'node:test';

let moduleCounter = 0;

function createMockChrome(overrides = {}) {
  const listeners = {
    onInstalled: [],
    onStartup: [],
    onClicked: [],
    onMessage: [],
  };

  const calls = {
    removeAll: 0,
    createMenu: [],
    getContexts: [],
    createDocument: [],
    closeDocument: 0,
    sendMessage: [],
    executeScript: [],
    setBadgeBackgroundColor: [],
    setBadgeText: [],
  };

  const chrome = {
    runtime: {
      id: 'ext-id-sw',
      lastError: null,
      getURL: (path) => `chrome-extension://ext-id-sw/${path}`,
      getContexts: async (filter) => {
        calls.getContexts.push(filter);
        return [];
      },
      sendMessage: async (message) => {
        calls.sendMessage.push(message);
        return { ok: true };
      },
      onInstalled: {
        addListener: (fn) => listeners.onInstalled.push(fn),
      },
      onStartup: {
        addListener: (fn) => listeners.onStartup.push(fn),
      },
      onMessage: {
        addListener: (fn) => listeners.onMessage.push(fn),
      },
    },
    offscreen: {
      createDocument: async (opts) => {
        calls.createDocument.push(opts);
      },
      closeDocument: async () => {
        calls.closeDocument += 1;
      },
    },
    contextMenus: {
      removeAll: async () => {
        calls.removeAll += 1;
      },
      create: (props, callback) => {
        calls.createMenu.push(props);
        if (callback) callback();
      },
      onClicked: {
        addListener: (fn) => listeners.onClicked.push(fn),
      },
    },
    scripting: {
      executeScript: async (opts) => {
        calls.executeScript.push(opts);
        return [{ result: null }];
      },
    },
    action: {
      setBadgeBackgroundColor: async (opts) => {
        calls.setBadgeBackgroundColor.push(opts);
      },
      setBadgeText: async (opts) => {
        calls.setBadgeText.push(opts);
      },
    },
  };

  if (overrides.runtime) Object.assign(chrome.runtime, overrides.runtime);
  if (overrides.offscreen) Object.assign(chrome.offscreen, overrides.offscreen);
  if (overrides.contextMenus) Object.assign(chrome.contextMenus, overrides.contextMenus);
  if (overrides.scripting) Object.assign(chrome.scripting, overrides.scripting);
  if (overrides.action) Object.assign(chrome.action, overrides.action);

  return { chrome, listeners, calls };
}

async function loadServiceWorker(overrides = {}) {
  const env = createMockChrome(overrides);
  const previousChrome = globalThis.chrome;
  globalThis.chrome = env.chrome;
  try {
    const mod = await import(`../src/background/service-worker.js?case=${++moduleCounter}`);
    return {
      ...env,
      mod,
      cleanup() {
        if (previousChrome === undefined) {
          delete globalThis.chrome;
        } else {
          globalThis.chrome = previousChrome;
        }
      },
    };
  } catch (error) {
    if (previousChrome === undefined) {
      delete globalThis.chrome;
    } else {
      globalThis.chrome = previousChrome;
    }
    throw error;
  }
}

test('registers onInstalled and onStartup listeners, serializes setupContextMenus, and checks lastError', async () => {
  let resolveRemoveAll;
  const env = await loadServiceWorker({
    contextMenus: {
      removeAll: () =>
        new Promise((resolve) => {
          env.calls.removeAll += 1;
          resolveRemoveAll = resolve;
        }),
    },
  });

  try {
    assert.equal(env.listeners.onInstalled.length, 1);
    assert.equal(env.listeners.onStartup.length, 1);

    const p1 = env.mod.setupContextMenus();
    const p2 = env.mod.setupContextMenus();
    assert.equal(p1, p2, 'concurrent setupContextMenus calls should share the in-flight promise');
    assert.equal(env.calls.removeAll, 1);

    resolveRemoveAll();
    await p1;

    assert.equal(env.calls.createMenu.length, 2);
    assert.deepEqual(
      env.calls.createMenu.map((item) => item.id),
      ['copy-link', 'replace-canonical-url'],
    );
    for (const item of env.calls.createMenu) {
      assert.deepEqual(item.contexts, ['page', 'selection']);
      assert.deepEqual(item.documentUrlPatterns, ['http://*/*', 'https://*/*']);
    }

    // Verify chrome.runtime.lastError is surfaced as a rejection.
    env.chrome.contextMenus.removeAll = async () => {};
    env.chrome.contextMenus.create = (_props, cb) => {
      env.chrome.runtime.lastError = { message: 'Cannot create item with duplicate id' };
      cb();
      env.chrome.runtime.lastError = null;
    };

    await assert.rejects(() => env.mod.setupContextMenus(), /duplicate id/);
  } finally {
    env.cleanup();
  }
});

test('ensureOffscreenDocument skips when open, deduplicates concurrent creates, and recovers from single-document error', async () => {
  let existing = [{ documentUrl: 'chrome-extension://ext-id-sw/src/offscreen/offscreen.html' }];
  const env = await loadServiceWorker({
    runtime: {
      getContexts: async (filter) => {
        env.calls.getContexts.push(filter);
        return existing;
      },
    },
  });

  try {
    await env.mod.ensureOffscreenDocument();
    assert.equal(env.calls.createDocument.length, 0);

    // Concurrent calls should deduplicate createDocument.
    existing = [];
    let resolveCreate;
    env.chrome.offscreen.createDocument = (opts) =>
      new Promise((resolve) => {
        env.calls.createDocument.push(opts);
        resolveCreate = resolve;
      });

    const c1 = env.mod.ensureOffscreenDocument();
    const c2 = env.mod.ensureOffscreenDocument();
    await Promise.resolve();
    resolveCreate();
    await Promise.all([c1, c2]);
    assert.equal(env.calls.createDocument.length, 1);

    // Recover once when Chrome reports an existing offscreen document.
    let attempts = 0;
    env.chrome.offscreen.createDocument = async (opts) => {
      env.calls.createDocument.push(opts);
      attempts += 1;
      if (attempts === 1) {
        throw new Error('Only a single offscreen document may be created.');
      }
    };

    await env.mod.ensureOffscreenDocument();
    assert.equal(attempts, 2);
    assert.equal(env.calls.closeDocument, 1);
  } finally {
    env.cleanup();
  }
});

test('copyRichLinkViaOffscreen serializes writes, closes offscreen document in finally, and recovers queue after errors', async () => {
  const order = [];
  let firstSendResolve;
  let sendCount = 0;

  const env = await loadServiceWorker({
    runtime: {
      sendMessage: (msg) => {
        sendCount += 1;
        order.push(`send:${sendCount}:${msg.plain}`);
        if (sendCount === 1) {
          return new Promise((resolve) => {
            firstSendResolve = resolve;
          });
        }
        if (sendCount === 2) {
          return Promise.resolve({ ok: false, error: 'clipboard failed' });
        }
        return Promise.resolve({ ok: true });
      },
    },
    offscreen: {
      closeDocument: async () => {
        env.calls.closeDocument += 1;
        order.push(`close:${env.calls.closeDocument}`);
      },
    },
  });

  try {
    const p1 = env.mod.copyRichLinkViaOffscreen({ html: '<a>1</a>', plain: '1' });
    const p2 = env.mod.copyRichLinkViaOffscreen({ html: '<a>2</a>', plain: '2' });
    const p3 = env.mod.copyRichLinkViaOffscreen({ html: '<a>3</a>', plain: '3' });

    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(order, ['send:1:1']);

    firstSendResolve({ ok: true });
    await p1;
    await assert.rejects(() => p2, /clipboard failed/);
    await p3;

    assert.deepEqual(order, ['send:1:1', 'close:1', 'send:2:2', 'close:2', 'send:3:3', 'close:3']);
  } finally {
    env.cleanup();
  }
});

test('flashBadge cancels overlapping timers for the same tab and swallows closed-tab errors', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const env = await loadServiceWorker();

  try {
    await env.mod.flashBadge(7, 'NO', '#d97706');
    t.mock.timers.tick(1000);
    await env.mod.flashBadge(7, 'OK', '#16a34a');

    // 500ms later, the first timer would have fired if not cancelled.
    t.mock.timers.tick(500);
    assert.deepEqual(env.calls.setBadgeText, [
      { tabId: 7, text: 'NO' },
      { tabId: 7, text: 'OK' },
    ]);

    // After full 1500ms from second flash, badge clears once.
    t.mock.timers.tick(1000);
    assert.deepEqual(env.calls.setBadgeText, [
      { tabId: 7, text: 'NO' },
      { tabId: 7, text: 'OK' },
      { tabId: 7, text: '' },
    ]);

    env.chrome.action.setBadgeBackgroundColor = async () => {
      throw new Error('No tab with id');
    };
    await assert.doesNotReject(() => env.mod.flashBadge(999, 'ERR', '#dc2626'));
  } finally {
    env.cleanup();
  }
});

test('onClicked ignores invalid tab IDs and routes copy-link and replace-canonical-url actions', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const resultsQueue = [
    [{ result: { title: 'Example', url: 'https://example.com/' } }],
    [{ result: { ok: true, changed: true, url: 'https://example.com/' } }],
    [{ result: { ok: false, reason: 'not-found' } }],
    [{ result: { ok: false, reason: 'replace-failed' } }],
  ];
  const env = await loadServiceWorker({
    scripting: {
      executeScript: async (opts) => {
        env.calls.executeScript.push(opts);
        return resultsQueue.shift();
      },
    },
  });

  try {
    const [onClicked] = env.listeners.onClicked;
    onClicked({ menuItemId: 'copy-link' }, null);
    onClicked({ menuItemId: 'copy-link' }, { id: -1 });
    assert.equal(env.calls.executeScript.length, 0);

    await env.mod.handleCopyLink(10);
    assert.equal(env.calls.sendMessage.length, 1);
    assert.equal(env.calls.sendMessage[0].html, '<a href="https://example.com/">Example</a>');
    assert.equal(env.calls.setBadgeText.at(-1).text, 'OK');

    await env.mod.handleReplaceCanonical(10);
    assert.equal(env.calls.setBadgeText.at(-1).text, 'OK');

    await env.mod.handleReplaceCanonical(10);
    assert.equal(env.calls.setBadgeText.at(-1).text, 'NO');

    await env.mod.handleReplaceCanonical(10);
    assert.equal(env.calls.setBadgeText.at(-1).text, 'ERR');

    t.mock.timers.tick(1500);
  } finally {
    env.cleanup();
  }
});

test('onMessage handles popup COPY_RICH_LINK fallback and validates sender and payload', async () => {
  const env = await loadServiceWorker();

  try {
    const [onMessage] = env.listeners.onMessage;

    // Unrelated messages return undefined and do not respond.
    let unrelatedResponded = false;
    const unrelatedRet = onMessage(
      { target: 'offscreen', type: 'COPY_RICH_LINK', html: '<a>x</a>', plain: 'x' },
      { id: 'ext-id-sw' },
      () => {
        unrelatedResponded = true;
      },
    );
    assert.equal(unrelatedRet, undefined);
    assert.equal(unrelatedResponded, false);

    // Unauthorized sender (wrong id or has sender.tab).
    const rejected = [];
    onMessage(
      { target: 'service-worker', type: 'COPY_RICH_LINK', html: '<a>x</a>', plain: 'x' },
      { id: 'other-ext' },
      (res) => rejected.push(res),
    );
    onMessage(
      { target: 'service-worker', type: 'COPY_RICH_LINK', html: '<a>x</a>', plain: 'x' },
      { id: 'ext-id-sw', tab: { id: 5 } },
      (res) => rejected.push(res),
    );
    onMessage({ target: 'service-worker', type: 'COPY_RICH_LINK', html: 42, plain: 'x' }, { id: 'ext-id-sw' }, (res) =>
      rejected.push(res),
    );
    assert.deepEqual(rejected, [
      { ok: false, error: 'Unauthorized sender' },
      { ok: false, error: 'Unauthorized sender' },
      { ok: false, error: 'Invalid clipboard payload' },
    ]);

    // Valid popup fallback request responds asynchronously and returns true.
    const asyncResponse = await new Promise((resolve) => {
      const keepChannelOpen = onMessage(
        {
          target: 'service-worker',
          type: 'COPY_RICH_LINK',
          html: '<a href="https://example.com">Example</a>',
          plain: '[Example](https://example.com)',
        },
        { id: 'ext-id-sw', url: 'chrome-extension://ext-id-sw/src/popup/popup.html' },
        resolve,
      );
      assert.equal(keepChannelOpen, true);
    });

    assert.deepEqual(asyncResponse, { ok: true });
    assert.equal(env.calls.sendMessage.length, 1);
    assert.equal(env.calls.sendMessage[0].target, 'offscreen');
  } finally {
    env.cleanup();
  }
});
