(() => {
  const ELEMENT_NODE = 1;
  const IME_PROCESS_KEY_CODE = 229;
  const MULTILINE_EDITOR_CONTAINER_TAGS = ['RICH-TEXTAREA', 'RICH-TEXTAREA-NO-QUILL', 'MODULAR-INPUT-TEXTAREA'];
  const syntheticEvents = new WeakSet();

  function getTargetElement(event) {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
    return path.find((node) => node && node.nodeType === ELEMENT_NODE) || null;
  }

  function getEditableHost(el) {
    let host = el;
    while (host && host.parentElement && host.parentElement.isContentEditable) {
      host = host.parentElement;
    }
    return host;
  }

  function getAttr(el, name) {
    return el && typeof el.getAttribute === 'function' ? el.getAttribute(name) : null;
  }

  function findAncestorByRole(el, roles) {
    let cur = el ? el.parentElement : null;
    while (cur) {
      if (roles.includes(getAttr(cur, 'role'))) return cur;
      cur = cur.parentElement || null;
    }
    return null;
  }

  function hasAncestorByTagName(el, tagNames) {
    let cur = el ? el.parentElement : null;
    while (cur) {
      if (typeof cur.tagName === 'string' && tagNames.includes(cur.tagName.toUpperCase())) return true;
      cur = cur.parentElement || null;
    }
    return false;
  }

  function isExplicitlyMultiline(host) {
    // Gemini's @-mentions directive removes aria-multiline when setting role="combobox" for ARIA 1.2 conformance.
    return (
      getAttr(host, 'aria-multiline') === 'true' ||
      host.tagName === 'TEXTAREA' ||
      hasAncestorByTagName(host, MULTILINE_EDITOR_CONTAINER_TAGS)
    );
  }

  function isSingleLineInput(host) {
    const role = getAttr(host, 'role');
    const multiline = getAttr(host, 'aria-multiline');
    if (role === 'searchbox' || multiline === 'false') return true;

    const searchAncestor = findAncestorByRole(host, ['searchbox']);
    if (searchAncestor) return true;

    if (isExplicitlyMultiline(host)) return false;

    if (role === 'combobox') return true;

    const comboboxAncestor = findAncestorByRole(host, ['combobox']);
    if (comboboxAncestor && getAttr(comboboxAncestor, 'aria-multiline') !== 'true') {
      return true;
    }
    return false;
  }

  function getEditableTarget(el) {
    if (!el) return null;
    if (el.tagName === 'TEXTAREA') {
      return isSingleLineInput(el) ? null : { kind: 'textarea', host: el };
    }
    if (el.isContentEditable) {
      const host = getEditableHost(el);
      return isSingleLineInput(host) ? null : { kind: 'contenteditable', host };
    }
    return null;
  }

  function hasActiveDescendant(el, doc) {
    const id = getAttr(el, 'aria-activedescendant');
    if (!id || !id.trim()) return false;
    const root = typeof el.getRootNode === 'function' ? el.getRootNode() : null;
    const lookup = root && typeof root.getElementById === 'function' ? root : doc;
    if (lookup && typeof lookup.getElementById === 'function') {
      return Boolean(lookup.getElementById(id));
    }
    return true;
  }

  function isAutocompleteExpanded(host, doc) {
    if (getAttr(host, 'aria-expanded') === 'true') return true;
    if (hasActiveDescendant(host, doc)) return true;

    const comboboxAncestor = findAncestorByRole(host, ['combobox']);
    if (comboboxAncestor) {
      if (getAttr(comboboxAncestor, 'aria-expanded') === 'true') return true;
      if (hasActiveDescendant(comboboxAncestor, doc)) return true;
    }
    return false;
  }

  function dispatchSyntheticEnter(target, EventCtor, { shiftKey = false } = {}) {
    const synthetic = new EventCtor('keydown', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      shiftKey,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      bubbles: true,
      cancelable: true,
      composed: true,
    });
    syntheticEvents.add(synthetic);
    return target.dispatchEvent(synthetic);
  }

  function dispatchBeforeInputLineBreak(target, InputEventCtor) {
    if (typeof InputEventCtor !== 'function') return false;
    const beforeInput = new InputEventCtor('beforeinput', {
      inputType: 'insertLineBreak',
      bubbles: true,
      cancelable: true,
      composed: true,
    });
    return !target.dispatchEvent(beforeInput);
  }

  function handleKeyDown(event, deps = {}) {
    if (syntheticEvents.has(event)) return;
    if (event.isComposing || event.keyCode === IME_PROCESS_KEY_CODE) return;
    if (event.key !== 'Enter') return;
    if (event.ctrlKey || event.metaKey || event.shiftKey) return;

    const target = getTargetElement(event);
    const editable = getEditableTarget(target);
    if (!editable) return;

    const { kind, host } = editable;
    const EventCtor = deps.KeyboardEvent || globalThis.KeyboardEvent;
    const InputEventCtor = deps.InputEvent !== undefined ? deps.InputEvent : globalThis.InputEvent;
    const doc = deps.document || globalThis.document;

    if (event.altKey) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat) return;

      // shortcut: relies on the page accepting untrusted Enter keydown to submit; add a send-button click fallback if a site checks event.isTrusted
      dispatchSyntheticEnter(host, EventCtor, { shiftKey: false });
      return;
    }

    if (isAutocompleteExpanded(host, doc)) return;

    if (kind === 'textarea') {
      // Stop page listeners from sending while letting the browser insert a native newline.
      event.stopImmediatePropagation();
      return;
    }

    // For contenteditable (Quill on Gemini, Lexical on Muse, Slate on Discord), prevent default so beforeinput(insertParagraph) cannot trigger send.
    event.preventDefault();
    event.stopImmediatePropagation();

    const handledByKeyDown = !dispatchSyntheticEnter(host, EventCtor, { shiftKey: true });
    if (handledByKeyDown) return;

    // Slate/Lexical handle Shift+Enter via native beforeinput(insertLineBreak), which synthetic KeyboardEvent and execCommand do not fire in Chromium.
    const handledByBeforeInput = dispatchBeforeInputLineBreak(host, InputEventCtor);
    if (!handledByBeforeInput && doc && typeof doc.execCommand === 'function') {
      doc.execCommand('insertLineBreak');
    }
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('keydown', handleKeyDown, { capture: true });
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { handleKeyDown };
  }
})();
