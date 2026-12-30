import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

function loadAltEnterSend(extraGlobals = {}) {
  const scriptPath = new URL('../src/content/alt-enter-send.js', import.meta.url);
  const code = readFileSync(scriptPath, 'utf8');
  const mod = { exports: {} };
  vm.runInNewContext(code, { module: mod, exports: mod.exports, WeakSet, ...extraGlobals });
  return mod.exports;
}

const { handleKeyDown } = loadAltEnterSend();

class FakeKeyboardEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.key = init.key ?? '';
    this.code = init.code ?? '';
    this.keyCode = init.keyCode ?? 0;
    this.which = init.which ?? 0;
    this.altKey = Boolean(init.altKey);
    this.shiftKey = Boolean(init.shiftKey);
    this.ctrlKey = Boolean(init.ctrlKey);
    this.metaKey = Boolean(init.metaKey);
    this.isComposing = Boolean(init.isComposing);
    this.repeat = Boolean(init.repeat);
    this.bubbles = Boolean(init.bubbles);
    this.cancelable = Boolean(init.cancelable);
    this.composed = Boolean(init.composed);
    this.defaultPrevented = false;
    this.immediatePropagationStopped = false;
    this._path = init.path || [];
    this.target = this._path[0] || null;
  }

  composedPath() {
    return this._path;
  }

  preventDefault() {
    this.defaultPrevented = true;
  }

  stopImmediatePropagation() {
    this.immediatePropagationStopped = true;
  }
}

class FakeInputEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.inputType = init.inputType ?? '';
    this.bubbles = Boolean(init.bubbles);
    this.cancelable = Boolean(init.cancelable);
    this.composed = Boolean(init.composed);
    this.defaultPrevented = false;
    this._path = [];
    this.target = null;
  }

  preventDefault() {
    this.defaultPrevented = true;
  }
}

function fireKeyDown(ev, doc, extraDeps = {}) {
  handleKeyDown(ev, {
    KeyboardEvent: FakeKeyboardEvent,
    InputEvent: FakeInputEvent,
    document: doc,
    ...extraDeps,
  });
}

function makeElement({
  tagName = 'DIV',
  isContentEditable = false,
  attrs = {},
  parentElement = null,
  rootNode = null,
  doc = null,
  onDispatch,
} = {}) {
  const dispatched = [];
  const el = {
    nodeType: 1,
    tagName,
    isContentEditable,
    parentElement,
    dispatched,
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    },
    ...(rootNode ? { getRootNode: () => rootNode } : {}),
    dispatchEvent(ev) {
      const path = [];
      for (let cur = el; cur; cur = cur.parentElement) path.push(cur);
      ev._path = path;
      ev.target = el;
      if (ev.type === 'keydown') {
        fireKeyDown(ev, doc);
      }
      dispatched.push(ev);
      if (onDispatch) onDispatch(ev);
      return !ev.defaultPrevented;
    },
  };
  return el;
}

test('wires capture-phase keydown listener on window when loaded in browser context', () => {
  const listeners = [];
  const fakeWindow = {
    addEventListener(type, listener, options) {
      listeners.push({ type, listener, options });
    },
  };

  const exported = loadAltEnterSend({ window: fakeWindow });

  assert.equal(listeners.length, 1);
  assert.equal(listeners[0].type, 'keydown');
  assert.equal(listeners[0].listener, exported.handleKeyDown);
  assert.deepEqual(structuredClone(listeners[0].options), { capture: true });
});

test('bare Enter and repeated bare Enter in textarea stop propagation without preventing native newline', () => {
  const textarea = makeElement({ tagName: 'TEXTAREA' });
  const ev = new FakeKeyboardEvent('keydown', { key: 'Enter', path: [textarea] });
  const repeatedEv = new FakeKeyboardEvent('keydown', { key: 'Enter', repeat: true, path: [textarea] });

  fireKeyDown(ev);
  fireKeyDown(repeatedEv);

  assert.equal(ev.immediatePropagationStopped, true);
  assert.equal(ev.defaultPrevented, false);
  assert.equal(repeatedEv.immediatePropagationStopped, true);
  assert.equal(repeatedEv.defaultPrevented, false);
  assert.equal(textarea.dispatched.length, 0);
});

test('bare Enter in contenteditable dispatches synthetic Shift+Enter with full properties and skips execCommand when handled', () => {
  const execCommands = [];
  const doc = { execCommand: (cmd) => execCommands.push(cmd) };
  const editor = makeElement({
    tagName: 'DIV',
    isContentEditable: true,
    doc,
    onDispatch: (ev) => ev.preventDefault(),
  });
  const ev = new FakeKeyboardEvent('keydown', { key: 'Enter', path: [editor] });

  fireKeyDown(ev, doc);

  assert.equal(ev.defaultPrevented, true);
  assert.equal(ev.immediatePropagationStopped, true);
  assert.equal(editor.dispatched.length, 1);
  assert.equal(editor.dispatched[0].key, 'Enter');
  assert.equal(editor.dispatched[0].code, 'Enter');
  assert.equal(editor.dispatched[0].keyCode, 13);
  assert.equal(editor.dispatched[0].which, 13);
  assert.equal(editor.dispatched[0].shiftKey, true);
  assert.equal(editor.dispatched[0].bubbles, true);
  assert.equal(editor.dispatched[0].cancelable, true);
  assert.equal(editor.dispatched[0].composed, true);
  assert.deepEqual(execCommands, []);
});

test('bare Enter in contenteditable dispatches beforeinput(insertLineBreak) when Shift+Enter is not handled and skips execCommand when prevented', () => {
  const execCommands = [];
  const doc = { execCommand: (cmd) => execCommands.push(cmd) };
  const editor = makeElement({
    tagName: 'DIV',
    isContentEditable: true,
    doc,
    onDispatch: (ev) => {
      if (ev.type === 'beforeinput' && ev.inputType === 'insertLineBreak') {
        ev.preventDefault();
      }
    },
  });
  const ev = new FakeKeyboardEvent('keydown', { key: 'Enter', path: [editor] });

  fireKeyDown(ev, doc);

  assert.equal(editor.dispatched.length, 2);
  assert.equal(editor.dispatched[0].type, 'keydown');
  assert.equal(editor.dispatched[0].shiftKey, true);
  assert.equal(editor.dispatched[1].type, 'beforeinput');
  assert.equal(editor.dispatched[1].inputType, 'insertLineBreak');
  assert.deepEqual(execCommands, []);
});

test('bare Enter in contenteditable falls back to execCommand when neither Shift+Enter nor beforeinput is handled, or when InputEvent is missing', () => {
  const execCommands = [];
  const doc = { execCommand: (cmd) => execCommands.push(cmd) };
  const editor = makeElement({ tagName: 'DIV', isContentEditable: true, doc });
  const ev = new FakeKeyboardEvent('keydown', { key: 'Enter', path: [editor] });

  fireKeyDown(ev, doc);

  assert.equal(editor.dispatched.length, 2);
  assert.equal(editor.dispatched[1].type, 'beforeinput');
  assert.deepEqual(execCommands, ['insertLineBreak']);

  const execCommandsNoInput = [];
  const docNoInput = { execCommand: (cmd) => execCommandsNoInput.push(cmd) };
  const editorNoInput = makeElement({ tagName: 'DIV', isContentEditable: true, doc: docNoInput });
  const evNoInput = new FakeKeyboardEvent('keydown', { key: 'Enter', path: [editorNoInput] });

  fireKeyDown(evNoInput, docNoInput, { InputEvent: null });

  assert.equal(editorNoInput.dispatched.length, 1);
  assert.deepEqual(execCommandsNoInput, ['insertLineBreak']);

  const editorNoExecCommand = makeElement({ tagName: 'DIV', isContentEditable: true });
  const evNoExecCommand = new FakeKeyboardEvent('keydown', { key: 'Enter', path: [editorNoExecCommand] });
  assert.doesNotThrow(() => fireKeyDown(evNoExecCommand, {}));
});

test('Alt+Enter dispatches bare Enter on contenteditable and textarea without re-intercepting itself', () => {
  const editor = makeElement({ tagName: 'DIV', isContentEditable: true });
  const ev = new FakeKeyboardEvent('keydown', { key: 'Enter', altKey: true, path: [editor] });

  fireKeyDown(ev);

  assert.equal(ev.defaultPrevented, true);
  assert.equal(ev.immediatePropagationStopped, true);
  assert.equal(editor.dispatched.length, 1);
  assert.equal(editor.dispatched[0].key, 'Enter');
  assert.equal(editor.dispatched[0].keyCode, 13);
  assert.equal(editor.dispatched[0].altKey, false);
  assert.equal(editor.dispatched[0].shiftKey, false);
  assert.equal(editor.dispatched[0].bubbles, true);
  assert.equal(editor.dispatched[0].cancelable, true);
  assert.equal(editor.dispatched[0].composed, true);
  assert.equal(editor.dispatched[0].immediatePropagationStopped, false);

  const textarea = makeElement({ tagName: 'TEXTAREA' });
  const evTextarea = new FakeKeyboardEvent('keydown', { key: 'Enter', altKey: true, path: [textarea] });

  fireKeyDown(evTextarea);

  assert.equal(evTextarea.defaultPrevented, true);
  assert.equal(evTextarea.immediatePropagationStopped, true);
  assert.equal(textarea.dispatched.length, 1);
  assert.equal(textarea.dispatched[0].key, 'Enter');
  assert.equal(textarea.dispatched[0].altKey, false);
  assert.equal(textarea.dispatched[0].shiftKey, false);
});

test('composedPath starting with a text node and missing composedPath fallback resolve target element', () => {
  const editor = makeElement({ tagName: 'DIV', isContentEditable: true });
  const textNode = { nodeType: 3 };
  const ev = new FakeKeyboardEvent('keydown', { key: 'Enter', altKey: true, path: [textNode, editor] });

  fireKeyDown(ev);

  assert.equal(editor.dispatched.length, 1);
  assert.equal(editor.dispatched[0].key, 'Enter');
  assert.equal(editor.dispatched[0].altKey, false);

  const textarea = makeElement({ tagName: 'TEXTAREA' });
  const plainEvent = {
    key: 'Enter',
    altKey: false,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    isComposing: false,
    keyCode: 13,
    target: textarea,
    defaultPrevented: false,
    immediatePropagationStopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopImmediatePropagation() {
      this.immediatePropagationStopped = true;
    },
  };

  fireKeyDown(plainEvent);
  assert.equal(plainEvent.immediatePropagationStopped, true);
  assert.equal(plainEvent.defaultPrevented, false);
});

test('repeated Alt+Enter does not dispatch duplicate submit', () => {
  const textarea = makeElement({ tagName: 'TEXTAREA' });
  const ev = new FakeKeyboardEvent('keydown', {
    key: 'Enter',
    altKey: true,
    repeat: true,
    path: [textarea],
  });

  fireKeyDown(ev);

  assert.equal(ev.defaultPrevented, true);
  assert.equal(ev.immediatePropagationStopped, true);
  assert.equal(textarea.dispatched.length, 0);
});

test('IME composition Enter is ignored', () => {
  const textarea = makeElement({ tagName: 'TEXTAREA' });
  const ev1 = new FakeKeyboardEvent('keydown', { key: 'Enter', isComposing: true, path: [textarea] });
  const ev2 = new FakeKeyboardEvent('keydown', { key: 'Enter', keyCode: 229, path: [textarea] });

  fireKeyDown(ev1);
  fireKeyDown(ev2);

  assert.equal(ev1.defaultPrevented, false);
  assert.equal(ev1.immediatePropagationStopped, false);
  assert.equal(ev2.defaultPrevented, false);
  assert.equal(ev2.immediatePropagationStopped, false);
});

test('other modifier combos, non-Enter keys, and non-editable targets are ignored', () => {
  const textarea = makeElement({ tagName: 'TEXTAREA' });
  const input = makeElement({ tagName: 'INPUT' });
  const button = makeElement({ tagName: 'BUTTON' });

  const cases = [
    ['Shift+Enter', new FakeKeyboardEvent('keydown', { key: 'Enter', shiftKey: true, path: [textarea] })],
    ['Ctrl+Enter', new FakeKeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, path: [textarea] })],
    ['Meta+Enter', new FakeKeyboardEvent('keydown', { key: 'Enter', metaKey: true, path: [textarea] })],
    [
      'Alt+Shift+Enter',
      new FakeKeyboardEvent('keydown', { key: 'Enter', altKey: true, shiftKey: true, path: [textarea] }),
    ],
    ['non-Enter key', new FakeKeyboardEvent('keydown', { key: 'a', path: [textarea] })],
    ['single-line input', new FakeKeyboardEvent('keydown', { key: 'Enter', path: [input] })],
    ['button', new FakeKeyboardEvent('keydown', { key: 'Enter', altKey: true, path: [button] })],
  ];

  for (const [label, ev] of cases) {
    fireKeyDown(ev);
    assert.equal(ev.defaultPrevented, false, `${label}: defaultPrevented`);
    assert.equal(ev.immediatePropagationStopped, false, `${label}: immediatePropagationStopped`);
  }
});

test('single-line contenteditable, searchbox ancestors, and single-line textareas are ignored', () => {
  const searchBar = makeElement({
    tagName: 'DIV',
    isContentEditable: true,
    attrs: { role: 'combobox' },
  });
  const nestedSpan = makeElement({
    tagName: 'SPAN',
    isContentEditable: true,
    parentElement: searchBar,
  });
  const wrapperCombobox = makeElement({
    tagName: 'DIV',
    isContentEditable: false,
    attrs: { role: 'combobox' },
  });
  const innerEditorInCombobox = makeElement({
    tagName: 'DIV',
    isContentEditable: true,
    attrs: { role: 'textbox' },
    parentElement: wrapperCombobox,
  });
  const searchbox = makeElement({
    tagName: 'DIV',
    isContentEditable: true,
    attrs: { role: 'searchbox' },
  });
  const searchboxWrapper = makeElement({
    tagName: 'DIV',
    isContentEditable: false,
    attrs: { role: 'searchbox' },
  });
  const innerEditorInSearchbox = makeElement({
    tagName: 'DIV',
    isContentEditable: true,
    attrs: { role: 'textbox' },
    parentElement: searchboxWrapper,
  });
  const singleLineTextbox = makeElement({
    tagName: 'DIV',
    isContentEditable: true,
    attrs: { role: 'textbox', 'aria-multiline': 'false' },
  });
  const singleLineTextarea = makeElement({
    tagName: 'TEXTAREA',
    attrs: { 'aria-multiline': 'false' },
  });

  const cases = [
    ['combobox search bar', new FakeKeyboardEvent('keydown', { key: 'Enter', path: [searchBar] })],
    [
      'nested span in combobox search bar',
      new FakeKeyboardEvent('keydown', { key: 'Enter', path: [nestedSpan, searchBar] }),
    ],
    [
      'wrapper combobox around contenteditable',
      new FakeKeyboardEvent('keydown', { key: 'Enter', path: [innerEditorInCombobox, wrapperCombobox] }),
    ],
    [
      'wrapper searchbox around contenteditable',
      new FakeKeyboardEvent('keydown', { key: 'Enter', path: [innerEditorInSearchbox, searchboxWrapper] }),
    ],
    ['combobox Alt+Enter', new FakeKeyboardEvent('keydown', { key: 'Enter', altKey: true, path: [searchBar] })],
    ['searchbox', new FakeKeyboardEvent('keydown', { key: 'Enter', path: [searchbox] })],
    [
      'aria-multiline=false contenteditable',
      new FakeKeyboardEvent('keydown', { key: 'Enter', path: [singleLineTextbox] }),
    ],
    ['aria-multiline=false textarea', new FakeKeyboardEvent('keydown', { key: 'Enter', path: [singleLineTextarea] })],
  ];

  for (const [label, ev] of cases) {
    fireKeyDown(ev);
    assert.equal(ev.defaultPrevented, false, `${label}: defaultPrevented`);
    assert.equal(ev.immediatePropagationStopped, false, `${label}: immediatePropagationStopped`);
  }
});

test('bare Enter passes through when autocomplete popup is expanded, while Alt+Enter still dispatches bare Enter on host', () => {
  const discordEditor = makeElement({
    tagName: 'DIV',
    isContentEditable: true,
    attrs: { role: 'textbox', 'aria-multiline': 'true', 'aria-expanded': 'true' },
  });
  const nestedSpan = makeElement({
    tagName: 'SPAN',
    isContentEditable: true,
    parentElement: discordEditor,
  });

  const bareEnter = new FakeKeyboardEvent('keydown', { key: 'Enter', path: [nestedSpan, discordEditor] });
  fireKeyDown(bareEnter);
  assert.equal(bareEnter.defaultPrevented, false);
  assert.equal(bareEnter.immediatePropagationStopped, false);
  assert.equal(discordEditor.dispatched.length, 0);

  const altEnter = new FakeKeyboardEvent('keydown', { key: 'Enter', altKey: true, path: [nestedSpan, discordEditor] });
  fireKeyDown(altEnter);
  assert.equal(altEnter.defaultPrevented, true);
  assert.equal(altEnter.immediatePropagationStopped, true);
  assert.equal(nestedSpan.dispatched.length, 0);
  assert.equal(discordEditor.dispatched.length, 1);
  assert.equal(discordEditor.dispatched[0].key, 'Enter');
  assert.equal(discordEditor.dispatched[0].altKey, false);
});

test('bare Enter checks aria-activedescendant across document, Shadow DOM root, fallback, and whitespace-only values', () => {
  const discordEditor = makeElement({
    tagName: 'DIV',
    isContentEditable: true,
    attrs: {
      role: 'textbox',
      'aria-multiline': 'true',
      'aria-activedescendant': 'channel-autocomplete-0',
    },
    onDispatch: (ev) => ev.preventDefault(),
  });

  const activeDoc = { getElementById: (id) => (id === 'channel-autocomplete-0' ? { id } : null) };
  const evWithActive = new FakeKeyboardEvent('keydown', { key: 'Enter', path: [discordEditor] });
  fireKeyDown(evWithActive, activeDoc);
  assert.equal(evWithActive.defaultPrevented, false);
  assert.equal(evWithActive.immediatePropagationStopped, false);
  assert.equal(discordEditor.dispatched.length, 0);

  const staleDoc = { getElementById: () => null };
  const evWithStale = new FakeKeyboardEvent('keydown', { key: 'Enter', path: [discordEditor] });
  fireKeyDown(evWithStale, staleDoc);
  assert.equal(evWithStale.defaultPrevented, true);
  assert.equal(discordEditor.dispatched.length, 1);
  assert.equal(discordEditor.dispatched[0].shiftKey, true);

  // Fallback returns true when neither root nor doc provides getElementById.
  const evNoLookup = new FakeKeyboardEvent('keydown', { key: 'Enter', path: [discordEditor] });
  fireKeyDown(evNoLookup, {});
  assert.equal(evNoLookup.defaultPrevented, false);

  // Shadow DOM root lookup.
  const shadowRoot = { getElementById: (id) => (id === 'shadow-opt-1' ? { id } : null) };
  const shadowEditor = makeElement({
    tagName: 'DIV',
    isContentEditable: true,
    attrs: { role: 'textbox', 'aria-multiline': 'true', 'aria-activedescendant': 'shadow-opt-1' },
    rootNode: shadowRoot,
  });
  const evShadow = new FakeKeyboardEvent('keydown', { key: 'Enter', path: [shadowEditor] });
  fireKeyDown(evShadow, staleDoc);
  assert.equal(evShadow.defaultPrevented, false);

  // Whitespace-only aria-activedescendant does not block newlines.
  const whitespaceEditor = makeElement({
    tagName: 'DIV',
    isContentEditable: true,
    attrs: { role: 'textbox', 'aria-multiline': 'true', 'aria-activedescendant': '   ' },
    onDispatch: (ev) => ev.preventDefault(),
  });
  const evWhitespace = new FakeKeyboardEvent('keydown', { key: 'Enter', path: [whitespaceEditor] });
  fireKeyDown(evWhitespace, activeDoc);
  assert.equal(evWhitespace.defaultPrevented, true);
  assert.equal(whitespaceEditor.dispatched.length, 1);
});

test('wrapper combobox aria-expanded, aria-activedescendant, and aria-multiline handling', () => {
  const expandedCombobox = makeElement({
    tagName: 'DIV',
    isContentEditable: false,
    attrs: { role: 'combobox', 'aria-expanded': 'true' },
  });
  const editorInCombobox = makeElement({
    tagName: 'DIV',
    isContentEditable: true,
    attrs: { role: 'textbox', 'aria-multiline': 'true' },
    parentElement: expandedCombobox,
  });
  const ev1 = new FakeKeyboardEvent('keydown', { key: 'Enter', path: [editorInCombobox, expandedCombobox] });
  fireKeyDown(ev1);
  assert.equal(ev1.defaultPrevented, false);
  assert.equal(ev1.immediatePropagationStopped, false);

  const activeDescendantCombobox = makeElement({
    tagName: 'DIV',
    isContentEditable: false,
    attrs: { role: 'combobox', 'aria-multiline': 'true', 'aria-activedescendant': 'option-1' },
  });
  const editorInActiveCombobox = makeElement({
    tagName: 'DIV',
    isContentEditable: true,
    attrs: { role: 'textbox' },
    parentElement: activeDescendantCombobox,
  });
  const activeDoc = { getElementById: (id) => (id === 'option-1' ? { id } : null) };
  const evActiveCombo = new FakeKeyboardEvent('keydown', {
    key: 'Enter',
    path: [editorInActiveCombobox, activeDescendantCombobox],
  });
  fireKeyDown(evActiveCombo, activeDoc);
  assert.equal(evActiveCombo.defaultPrevented, false);

  // Wrapper combobox with aria-multiline="true" and no active popup is handled as multiline editor.
  const multilineCombobox = makeElement({
    tagName: 'DIV',
    isContentEditable: false,
    attrs: { role: 'combobox', 'aria-multiline': 'true' },
  });
  const editorInMultilineCombobox = makeElement({
    tagName: 'DIV',
    isContentEditable: true,
    attrs: { role: 'textbox' },
    parentElement: multilineCombobox,
    onDispatch: (ev) => ev.preventDefault(),
  });
  const evMultilineCombo = new FakeKeyboardEvent('keydown', {
    key: 'Enter',
    path: [editorInMultilineCombobox, multilineCombobox],
  });
  fireKeyDown(evMultilineCombo);
  assert.equal(evMultilineCombo.defaultPrevented, true);
  assert.equal(editorInMultilineCombobox.dispatched.length, 1);
  assert.equal(editorInMultilineCombobox.dispatched[0].shiftKey, true);

  const expandedRegion = makeElement({
    tagName: 'DIV',
    isContentEditable: false,
    attrs: { role: 'region', 'aria-expanded': 'true' },
  });
  const editorInRegion = makeElement({
    tagName: 'DIV',
    isContentEditable: true,
    attrs: { role: 'textbox', 'aria-multiline': 'true' },
    parentElement: expandedRegion,
    onDispatch: (ev) => ev.preventDefault(),
  });
  const ev2 = new FakeKeyboardEvent('keydown', { key: 'Enter', path: [editorInRegion, expandedRegion] });
  fireKeyDown(ev2);
  assert.equal(ev2.defaultPrevented, true);
  assert.equal(editorInRegion.dispatched.length, 1);
  assert.equal(editorInRegion.dispatched[0].shiftKey, true);
});

test('nested contenteditable child dispatches synthetic Shift+Enter on the editable host and supports repeated Enter', () => {
  const nonEditableParent = makeElement({ tagName: 'SECTION', isContentEditable: false });
  const host = makeElement({
    tagName: 'DIV',
    isContentEditable: true,
    parentElement: nonEditableParent,
    onDispatch: (ev) => ev.preventDefault(),
  });
  const line = makeElement({ tagName: 'DIV', isContentEditable: true, parentElement: host });
  const leafSpan = makeElement({ tagName: 'SPAN', isContentEditable: true, parentElement: line });

  const ev = new FakeKeyboardEvent('keydown', {
    key: 'Enter',
    repeat: true,
    path: [leafSpan, line, host, nonEditableParent],
  });
  fireKeyDown(ev);

  assert.equal(ev.defaultPrevented, true);
  assert.equal(leafSpan.dispatched.length, 0);
  assert.equal(host.dispatched.length, 1);
  assert.equal(host.dispatched[0].shiftKey, true);
});

test('textarea with aria-expanded=true passes bare Enter through and empty/text-only paths are ignored', () => {
  const textarea = makeElement({ tagName: 'TEXTAREA', attrs: { 'aria-expanded': 'true' } });
  const evTextarea = new FakeKeyboardEvent('keydown', { key: 'Enter', path: [textarea] });
  fireKeyDown(evTextarea);
  assert.equal(evTextarea.defaultPrevented, false);
  assert.equal(evTextarea.immediatePropagationStopped, false);

  const textOnly = new FakeKeyboardEvent('keydown', { key: 'Enter', path: [{ nodeType: 3 }] });
  const emptyPath = new FakeKeyboardEvent('keydown', { key: 'Enter', path: [] });
  fireKeyDown(textOnly);
  fireKeyDown(emptyPath);
  assert.equal(textOnly.defaultPrevented, false);
  assert.equal(emptyPath.defaultPrevented, false);
});

test('multiline combobox with collapsed popup is still handled as a message editor', () => {
  const editor = makeElement({
    tagName: 'DIV',
    isContentEditable: true,
    attrs: { role: 'combobox', 'aria-multiline': 'true', 'aria-expanded': 'false' },
    onDispatch: (ev) => ev.preventDefault(),
  });
  const ev = new FakeKeyboardEvent('keydown', { key: 'Enter', path: [editor] });

  fireKeyDown(ev);

  assert.equal(ev.defaultPrevented, true);
  assert.equal(ev.immediatePropagationStopped, true);
  assert.equal(editor.dispatched.length, 1);
  assert.equal(editor.dispatched[0].shiftKey, true);
});

test('Gemini rich-textarea comboboxes without aria-multiline handle bare Enter and Alt+Enter', () => {
  for (const containerTag of ['RICH-TEXTAREA-NO-QUILL', 'RICH-TEXTAREA', 'MODULAR-INPUT-TEXTAREA']) {
    const execCommands = [];
    const doc = { execCommand: (cmd) => execCommands.push(cmd) };
    const container = makeElement({ tagName: containerTag });
    const editor = makeElement({
      tagName: 'DIV',
      isContentEditable: true,
      parentElement: container,
      doc,
      attrs: {
        role: 'combobox',
        'aria-autocomplete': 'list',
        'aria-haspopup': 'menu',
        'aria-expanded': 'false',
      },
    });

    const bareEnter = new FakeKeyboardEvent('keydown', { key: 'Enter', path: [editor, container] });
    fireKeyDown(bareEnter, doc);
    assert.equal(bareEnter.defaultPrevented, true, `${containerTag}: bare Enter defaultPrevented`);
    assert.equal(bareEnter.immediatePropagationStopped, true, `${containerTag}: bare Enter stopImmediatePropagation`);
    assert.equal(editor.dispatched.length, 2, `${containerTag}: Shift+Enter + beforeinput dispatched`);
    assert.equal(editor.dispatched[0].shiftKey, true, `${containerTag}: synthetic Shift+Enter`);
    assert.equal(editor.dispatched[1].type, 'beforeinput', `${containerTag}: synthetic beforeinput`);
    assert.deepEqual(execCommands, ['insertLineBreak'], `${containerTag}: execCommand fallback`);

    editor.dispatched.length = 0;
    const altEnter = new FakeKeyboardEvent('keydown', { key: 'Enter', altKey: true, path: [editor, container] });
    fireKeyDown(altEnter, doc);
    assert.equal(altEnter.defaultPrevented, true, `${containerTag}: Alt+Enter defaultPrevented`);
    assert.equal(altEnter.immediatePropagationStopped, true, `${containerTag}: Alt+Enter stopImmediatePropagation`);
    assert.equal(editor.dispatched.length, 1, `${containerTag}: synthetic bare Enter dispatched`);
    assert.equal(editor.dispatched[0].key, 'Enter', `${containerTag}: synthetic Enter key`);
    assert.equal(editor.dispatched[0].altKey, false, `${containerTag}: synthetic altKey=false`);
    assert.equal(editor.dispatched[0].shiftKey, false, `${containerTag}: synthetic shiftKey=false`);
  }
});

test('Gemini rich-textarea combobox passes bare Enter through when @-mention popup is expanded, while Alt+Enter still submits', () => {
  const container = makeElement({ tagName: 'RICH-TEXTAREA-NO-QUILL' });
  const editor = makeElement({
    tagName: 'DIV',
    isContentEditable: true,
    parentElement: container,
    attrs: {
      role: 'combobox',
      'aria-autocomplete': 'list',
      'aria-haspopup': 'menu',
      'aria-expanded': 'true',
    },
  });

  const bareEnter = new FakeKeyboardEvent('keydown', { key: 'Enter', path: [editor, container] });
  fireKeyDown(bareEnter);
  assert.equal(bareEnter.defaultPrevented, false);
  assert.equal(bareEnter.immediatePropagationStopped, false);
  assert.equal(editor.dispatched.length, 0);

  const altEnter = new FakeKeyboardEvent('keydown', { key: 'Enter', altKey: true, path: [editor, container] });
  fireKeyDown(altEnter);
  assert.equal(altEnter.defaultPrevented, true);
  assert.equal(altEnter.immediatePropagationStopped, true);
  assert.equal(editor.dispatched.length, 1);
  assert.equal(editor.dispatched[0].altKey, false);
  assert.equal(editor.dispatched[0].shiftKey, false);
});

test('native textarea with role=combobox is handled unless aria-multiline=false', () => {
  const comboboxTextarea = makeElement({ tagName: 'TEXTAREA', attrs: { role: 'combobox', 'aria-expanded': 'false' } });
  const bareEnter = new FakeKeyboardEvent('keydown', { key: 'Enter', path: [comboboxTextarea] });
  fireKeyDown(bareEnter);
  assert.equal(bareEnter.immediatePropagationStopped, true);
  assert.equal(bareEnter.defaultPrevented, false);

  const altEnter = new FakeKeyboardEvent('keydown', { key: 'Enter', altKey: true, path: [comboboxTextarea] });
  fireKeyDown(altEnter);
  assert.equal(altEnter.defaultPrevented, true);
  assert.equal(altEnter.immediatePropagationStopped, true);
  assert.equal(comboboxTextarea.dispatched.length, 1);
  assert.equal(comboboxTextarea.dispatched[0].altKey, false);

  const singleLineComboTextarea = makeElement({
    tagName: 'TEXTAREA',
    attrs: { role: 'combobox', 'aria-multiline': 'false' },
  });
  const ignoredEnter = new FakeKeyboardEvent('keydown', { key: 'Enter', path: [singleLineComboTextarea] });
  fireKeyDown(ignoredEnter);
  assert.equal(ignoredEnter.defaultPrevented, false);
  assert.equal(ignoredEnter.immediatePropagationStopped, false);
});
