import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const offscreenScriptCode = readFileSync(new URL('../src/offscreen/offscreen.js', import.meta.url), 'utf8');

function setupOffscreen({ execCommandImpl, includeTarget = true } = {}) {
  let messageListener = null;
  const copyListeners = new Set();
  const target = includeTarget
    ? {
        value: '',
        focused: false,
        selected: false,
        focus() {
          this.focused = true;
        },
        select() {
          this.selected = true;
        },
      }
    : null;

  const doc = {
    getElementById(id) {
      return id === 'clipboard-target' ? target : null;
    },
    addEventListener(type, listener) {
      if (type === 'copy') {
        copyListeners.add(listener);
      }
    },
    removeEventListener(type, listener) {
      if (type === 'copy') {
        copyListeners.delete(listener);
      }
    },
    execCommand(command) {
      if (execCommandImpl) {
        return execCommandImpl(command, copyListeners);
      }
      const data = {};
      const event = {
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        clipboardData: {
          setData(mime, value) {
            data[mime] = value;
          },
        },
      };
      for (const listener of copyListeners) {
        listener(event);
      }
      doc.lastCopied = { event, data };
      return true;
    },
    lastCopied: null,
  };

  const chrome = {
    runtime: {
      id: 'ext-id-123',
      onMessage: {
        addListener(listener) {
          messageListener = listener;
        },
      },
    },
  };

  vm.runInNewContext(offscreenScriptCode, { chrome, document: doc });

  return { messageListener, doc, target, copyListeners };
}

test('ignores unrelated messages without calling sendResponse', () => {
  const { messageListener } = setupOffscreen();
  let called = false;
  const sendResponse = () => {
    called = true;
  };

  messageListener({ target: 'service-worker', type: 'COPY_RICH_LINK' }, { id: 'ext-id-123' }, sendResponse);
  messageListener({ target: 'offscreen', type: 'OTHER' }, { id: 'ext-id-123' }, sendResponse);
  messageListener(null, { id: 'ext-id-123' }, sendResponse);

  assert.equal(called, false);
});

test('rejects unauthorized senders and invalid payloads', () => {
  const { messageListener } = setupOffscreen();
  const responses = [];
  const sendResponse = (res) => responses.push(structuredClone(res));

  const validMessage = { target: 'offscreen', type: 'COPY_RICH_LINK', html: '<a>x</a>', plain: '[x](https://a.test)' };
  messageListener(validMessage, { id: 'wrong-ext-id' }, sendResponse);
  messageListener(validMessage, { id: 'ext-id-123', tab: { id: 1 } }, sendResponse);
  messageListener(
    { target: 'offscreen', type: 'COPY_RICH_LINK', html: 123, plain: 'ok' },
    { id: 'ext-id-123' },
    sendResponse,
  );
  messageListener(
    { target: 'offscreen', type: 'COPY_RICH_LINK', html: 'ok', plain: null },
    { id: 'ext-id-123' },
    sendResponse,
  );

  assert.deepEqual(responses, [
    { ok: false, error: 'Unauthorized sender' },
    { ok: false, error: 'Unauthorized sender' },
    { ok: false, error: 'Invalid clipboard payload' },
    { ok: false, error: 'Invalid clipboard payload' },
  ]);
});

test('focuses hidden textarea, writes HTML and plain MIME types, and cleans up after copy', () => {
  const { messageListener, doc, target, copyListeners } = setupOffscreen();
  let response = null;

  messageListener(
    {
      target: 'offscreen',
      type: 'COPY_RICH_LINK',
      html: '<a href="https://example.com">Example</a>',
      plain: '[Example](https://example.com)',
    },
    { id: 'ext-id-123' },
    (res) => {
      response = res;
    },
  );

  assert.deepEqual(structuredClone(response), { ok: true, error: null });
  assert.equal(target.focused, true);
  assert.equal(target.selected, true);
  assert.equal(target.value, '');
  assert.equal(copyListeners.size, 0);
  assert.equal(doc.lastCopied.event.defaultPrevented, true);
  assert.deepEqual(doc.lastCopied.data, {
    'text/html': '<a href="https://example.com">Example</a>',
    'text/plain': '[Example](https://example.com)',
  });
});

test('captures errors thrown inside copy event listener and reports failure', () => {
  const { messageListener, copyListeners } = setupOffscreen({
    execCommandImpl(_command, listeners) {
      const event = {
        preventDefault() {},
        clipboardData: null,
      };
      for (const listener of listeners) {
        listener(event);
      }
      return true;
    },
  });

  let response = null;
  messageListener(
    { target: 'offscreen', type: 'COPY_RICH_LINK', html: '<a>x</a>', plain: 'x' },
    { id: 'ext-id-123' },
    (res) => {
      response = res;
    },
  );

  assert.deepEqual(structuredClone(response), { ok: false, error: 'Clipboard data is unavailable' });
  assert.equal(copyListeners.size, 0);
});

test('reports failure when execCommand returns true without firing copy or returns false or throws', () => {
  const noEvent = setupOffscreen({ execCommandImpl: () => true });
  let res1 = null;
  noEvent.messageListener(
    { target: 'offscreen', type: 'COPY_RICH_LINK', html: '<a>x</a>', plain: 'x' },
    { id: 'ext-id-123' },
    (res) => {
      res1 = res;
    },
  );
  assert.deepEqual(structuredClone(res1), { ok: false, error: 'Copy command did not succeed' });
  assert.equal(noEvent.copyListeners.size, 0);

  const returnsFalse = setupOffscreen({ execCommandImpl: () => false });
  let res2 = null;
  returnsFalse.messageListener(
    { target: 'offscreen', type: 'COPY_RICH_LINK', html: '<a>x</a>', plain: 'x' },
    { id: 'ext-id-123' },
    (res) => {
      res2 = res;
    },
  );
  assert.deepEqual(structuredClone(res2), { ok: false, error: 'Copy command did not succeed' });
  assert.equal(returnsFalse.copyListeners.size, 0);

  const throwsError = setupOffscreen({
    execCommandImpl: () => {
      throw new Error('execCommand blocked');
    },
  });
  let res3 = null;
  throwsError.messageListener(
    { target: 'offscreen', type: 'COPY_RICH_LINK', html: '<a>x</a>', plain: 'x' },
    { id: 'ext-id-123' },
    (res) => {
      res3 = res;
    },
  );
  assert.deepEqual(structuredClone(res3), { ok: false, error: 'execCommand blocked' });
  assert.equal(throwsError.copyListeners.size, 0);
  assert.equal(throwsError.target.value, '');
});
