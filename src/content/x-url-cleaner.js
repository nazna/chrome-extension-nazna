(() => {
  const STATUS_PATH_RE = /^\/([A-Za-z0-9_]+)\/status(?:es)?\/([0-9]+)((?:\/[^/?#]+)*)\/*$/;
  const I_WEB_STATUS_PATH_RE = /^\/i\/web\/status(?:es)?\/([0-9]+)((?:\/[^/?#]+)*)\/*$/;

  const installedPrototypes = new WeakSet();

  function cleanXUrl(rawUrl, baseHref) {
    if (rawUrl === undefined || rawUrl === null || rawUrl === '') {
      return rawUrl;
    }

    let current;
    let parsed;
    try {
      current = new URL(baseHref);
      parsed = new URL(String(rawUrl), current.href);
    } catch {
      return rawUrl;
    }

    if (parsed.origin !== current.origin) {
      return rawUrl;
    }

    let normalizedPath = null;
    const iWebMatch = I_WEB_STATUS_PATH_RE.exec(parsed.pathname);
    if (iWebMatch) {
      normalizedPath = `/i/status/${iWebMatch[1]}${iWebMatch[2]}`;
    } else {
      const statusMatch = STATUS_PATH_RE.exec(parsed.pathname);
      if (statusMatch) {
        normalizedPath = `/${statusMatch[1]}/status/${statusMatch[2]}${statusMatch[3]}`;
      }
    }

    if (normalizedPath === null) {
      return rawUrl;
    }

    const beforeHref = parsed.href;
    parsed.pathname = normalizedPath;
    parsed.search = '';

    return parsed.href !== beforeHref ? parsed.href : rawUrl;
  }

  function installHistoryCleaner(win = window) {
    if (!win || !win.History || !win.History.prototype) {
      return false;
    }

    const proto = win.History.prototype;
    if (installedPrototypes.has(proto)) {
      return false;
    }
    installedPrototypes.add(proto);

    function wrapMethod(methodName) {
      const orig = proto[methodName];
      if (typeof orig !== 'function') {
        return null;
      }

      proto[methodName] = function wrappedHistoryMethod(...args) {
        if (args.length >= 3 && args[2] !== undefined && args[2] !== null && args[2] !== '') {
          try {
            const baseHref = win.location && win.location.href;
            if (baseHref) {
              args[2] = cleanXUrl(args[2], baseHref);
            }
          } catch {
            // Preserve native call arguments if URL cleaning fails.
          }
        }
        return orig.apply(this, args);
      };

      return orig;
    }

    const origReplaceState = wrapMethod('replaceState');
    wrapMethod('pushState');

    if (origReplaceState && win.history && win.location && win.location.href) {
      try {
        const currentHref = win.location.href;
        const cleanedHref = cleanXUrl(currentHref, currentHref);
        if (cleanedHref !== currentHref) {
          origReplaceState.call(win.history, win.history.state, '', cleanedHref);
        }
      } catch {
        // Ignore replaceState failures on restricted documents.
      }
    }

    return true;
  }

  if (typeof window !== 'undefined' && window.History && window.History.prototype) {
    installHistoryCleaner(window);
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { cleanXUrl, installHistoryCleaner };
  }
})();
