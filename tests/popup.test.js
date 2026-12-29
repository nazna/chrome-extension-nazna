import assert from 'node:assert/strict';
import test from 'node:test';

let moduleCounter = 0;

class FakeClipboardItem {
  constructor(items) {
    this.items = items;
  }
}

function makeButton() {
  const listeners = new Map();
  return {
    disabled: false,
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    click() {
      const fn = listeners.get('click');
      if (fn) fn();
    },
  };
}

async function setupPopup({
  activeTabs = [{ id: 1 }],
  executeScriptImpl = async () => [{ result: { title: 'Example', url: 'https://example.com/' } }],
  clipboardWriteImpl = async () => {},
  sendMessageImpl = async () => ({ ok: true }),
} = {}) {
  const copyButton = makeButton();
  const canonicalButton = makeButton();
  const statusEl = {
    textContent: '',
    dataset: {},
  };

  const clipboardWrites = [];
  const runtimeMessages = [];
  const statusSnapshots = [];

  const originalGlobals = {
    document: globalThis.document,
    chrome: globalThis.chrome,
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    ClipboardItem: globalThis.ClipboardItem,
  };

  globalThis.document = {
    getElementById(id) {
      if (id === 'copy-link') return copyButton;
      if (id === 'replace-canonical') return canonicalButton;
      if (id === 'status') return statusEl;
      return null;
    },
  };

  globalThis.chrome = {
    tabs: {
      query: async () => activeTabs,
    },
    scripting: {
      executeScript: async (opts) => {
        statusSnapshots.push({
          text: statusEl.textContent,
          tone: statusEl.dataset.tone,
          copyDisabled: copyButton.disabled,
          canonicalDisabled: canonicalButton.disabled,
        });
        return executeScriptImpl(opts);
      },
    },
    runtime: {
      sendMessage: async (msg) => {
        runtimeMessages.push(msg);
        return sendMessageImpl(msg);
      },
    },
  };

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      clipboard: {
        write: async (items) => {
          clipboardWrites.push(items);
          return clipboardWriteImpl(items);
        },
      },
    },
  });

  globalThis.ClipboardItem = FakeClipboardItem;

  const restore = () => {
    if (originalGlobals.document === undefined) delete globalThis.document;
    else globalThis.document = originalGlobals.document;

    if (originalGlobals.chrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = originalGlobals.chrome;

    if (originalGlobals.navigator) {
      Object.defineProperty(globalThis, 'navigator', originalGlobals.navigator);
    } else {
      delete globalThis.navigator;
    }

    if (originalGlobals.ClipboardItem === undefined) delete globalThis.ClipboardItem;
    else globalThis.ClipboardItem = originalGlobals.ClipboardItem;
  };

  try {
    const mod = await import(`../src/popup/popup.js?case=${++moduleCounter}`);
    return {
      mod,
      copyButton,
      canonicalButton,
      statusEl,
      clipboardWrites,
      runtimeMessages,
      statusSnapshots,
      restore,
    };
  } catch (error) {
    restore();
    throw error;
  }
}

test('runCopyLink clears stale status, toggles busy state, and writes HTML and Markdown ClipboardItem blobs', async () => {
  const ctx = await setupPopup();

  try {
    ctx.statusEl.textContent = 'Stale message';
    ctx.statusEl.dataset.tone = 'warn';

    await ctx.mod.runCopyLink();

    assert.deepEqual(ctx.statusSnapshots, [{ text: '', tone: undefined, copyDisabled: true, canonicalDisabled: true }]);
    assert.equal(ctx.copyButton.disabled, false);
    assert.equal(ctx.canonicalButton.disabled, false);
    assert.equal(ctx.statusEl.textContent, 'Copied link to clipboard.');
    assert.equal(ctx.statusEl.dataset.tone, 'ok');

    assert.equal(ctx.clipboardWrites.length, 1);
    const [item] = ctx.clipboardWrites[0];
    assert.equal(await item.items['text/html'].text(), '<a href="https://example.com/">Example</a>');
    assert.equal(await item.items['text/plain'].text(), '[Example](https://example.com/)');
    assert.equal(ctx.runtimeMessages.length, 0);
  } finally {
    ctx.restore();
  }
});

test('runCopyLink falls back to service-worker offscreen copy when navigator.clipboard.write throws NotAllowedError', async () => {
  const ctx = await setupPopup({
    clipboardWriteImpl: async () => {
      const error = new Error('Document is not focused.');
      error.name = 'NotAllowedError';
      throw error;
    },
    sendMessageImpl: async () => ({ ok: true }),
  });

  try {
    await ctx.mod.runCopyLink();

    assert.equal(ctx.statusEl.textContent, 'Copied link to clipboard.');
    assert.equal(ctx.statusEl.dataset.tone, 'ok');
    assert.deepEqual(ctx.runtimeMessages, [
      {
        target: 'service-worker',
        type: 'COPY_RICH_LINK',
        html: '<a href="https://example.com/">Example</a>',
        plain: '[Example](https://example.com/)',
      },
    ]);
  } finally {
    ctx.restore();
  }
});

test('runCopyLink distinguishes clipboard failures from restricted-page errors', async () => {
  const clipboardFailed = await setupPopup({
    clipboardWriteImpl: async () => {
      throw new Error('NotAllowedError');
    },
    sendMessageImpl: async () => ({ ok: false, error: 'Offscreen failed' }),
  });

  try {
    await clipboardFailed.mod.runCopyLink();
    assert.equal(clipboardFailed.statusEl.textContent, 'Failed to write to clipboard.');
    assert.equal(clipboardFailed.statusEl.dataset.tone, 'error');
    assert.equal(clipboardFailed.copyButton.disabled, false);
  } finally {
    clipboardFailed.restore();
  }

  const restrictedPage = await setupPopup({
    executeScriptImpl: async () => {
      throw new Error('Cannot access a chrome:// URL');
    },
  });

  try {
    await restrictedPage.mod.runCopyLink();
    assert.equal(restrictedPage.statusEl.textContent, 'Cannot run on this page.');
    assert.equal(restrictedPage.statusEl.dataset.tone, 'error');
    assert.equal(restrictedPage.clipboardWrites.length, 0);
  } finally {
    restrictedPage.restore();
  }

  const missingMetadata = await setupPopup({
    executeScriptImpl: async () => [{ result: null }],
  });

  try {
    await missingMetadata.mod.runCopyLink();
    assert.equal(missingMetadata.statusEl.textContent, 'Could not read page metadata.');
    assert.equal(missingMetadata.statusEl.dataset.tone, 'error');
  } finally {
    missingMetadata.restore();
  }
});

test('guards missing active tab and chrome.tabs.TAB_ID_NONE (-1)', async () => {
  for (const activeTabs of [[], [{ id: -1 }]]) {
    const ctx = await setupPopup({ activeTabs });
    try {
      await ctx.mod.runCopyLink();
      assert.equal(ctx.statusEl.textContent, 'Cannot run on this page.');
      assert.equal(ctx.statusEl.dataset.tone, 'error');
      assert.equal(ctx.statusSnapshots.length, 0);
    } finally {
      ctx.restore();
    }
  }
});

test('runReplaceCanonical handles every result branch cleanly', async () => {
  const branches = [
    [{ ok: true, changed: true, url: 'https://example.com/' }, 'Replaced URL with canonical.', 'ok'],
    [{ ok: true, changed: false, url: 'https://example.com/' }, 'Already on canonical URL.', 'ok'],
    [{ ok: false, reason: 'not-found' }, 'No canonical link found.', 'warn'],
    [{ ok: false, reason: 'cross-origin', url: 'https://other.test/' }, 'Canonical URL is cross-origin.', 'warn'],
    [{ ok: false, reason: 'replace-failed' }, 'Could not update URL on this page.', 'error'],
    [{ ok: false, reason: 'invalid-url' }, 'Canonical URL is invalid.', 'warn'],
    [null, 'Could not read canonical URL.', 'error'],
  ];

  for (const [result, expectedText, expectedTone] of branches) {
    const ctx = await setupPopup({
      executeScriptImpl: async () => [{ result }],
    });
    try {
      ctx.statusEl.textContent = 'Previous status';
      ctx.statusEl.dataset.tone = 'ok';
      await ctx.mod.runReplaceCanonical();

      assert.equal(ctx.statusSnapshots[0].text, '');
      assert.equal(ctx.statusEl.textContent, expectedText);
      assert.equal(ctx.statusEl.dataset.tone, expectedTone);
      assert.equal(ctx.canonicalButton.disabled, false);
    } finally {
      ctx.restore();
    }
  }

  const restricted = await setupPopup({
    executeScriptImpl: async () => {
      throw new Error('Cannot access contents of the page');
    },
  });
  try {
    await restricted.mod.runReplaceCanonical();
    assert.equal(restricted.statusEl.textContent, 'Cannot run on this page.');
    assert.equal(restricted.statusEl.dataset.tone, 'error');
  } finally {
    restricted.restore();
  }
});
