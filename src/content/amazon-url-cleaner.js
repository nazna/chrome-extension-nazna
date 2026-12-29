(() => {
  const DIRECT_DP_PATH_RE = /^\/dp\/([A-Z0-9]{10})(?:\/.*)?$/;
  const PREFIXED_DP_PATH_RE = /^\/[^?#]+?\/dp\/([A-Z0-9]{10})(?:\/.*)?$/;

  const REMOVABLE_PARAMS = [
    'th',
    'psc',
    'srsltid',
    'fbclid',
    'utm_source',
    'utm_medium',
    'utm_campaign',
    'utm_term',
    'utm_content',
    'utm_id',
    'utm_source_platform',
    'utm_creative_format',
    'utm_marketing_tactic',
  ];

  const installedPrototypes = new WeakSet();

  function cleanAmazonUrl(rawUrl, baseHref) {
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

    let changed = false;

    const dpMatch = DIRECT_DP_PATH_RE.exec(parsed.pathname) || PREFIXED_DP_PATH_RE.exec(parsed.pathname);
    if (dpMatch) {
      const normalizedPath = `/dp/${dpMatch[1]}`;
      if (parsed.pathname !== normalizedPath) {
        parsed.pathname = normalizedPath;
        changed = true;
      }
    }

    for (const param of REMOVABLE_PARAMS) {
      if (parsed.searchParams.has(param)) {
        parsed.searchParams.delete(param);
        changed = true;
      }
    }

    return changed ? parsed.href : rawUrl;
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
              args[2] = cleanAmazonUrl(args[2], baseHref);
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
        const cleanedHref = cleanAmazonUrl(currentHref, currentHref);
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
    module.exports = { cleanAmazonUrl, installHistoryCleaner };
  }
})();
