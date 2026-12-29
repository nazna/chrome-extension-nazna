/**
 * Self-contained function executed inside the active tab via chrome.scripting.executeScript.
 * Do not reference outer module bindings so it serializes cleanly.
 */
export function replaceWithCanonicalUrl(doc = document, loc = window.location, hist = window.history) {
  const link = doc.querySelector('link[rel~="canonical" i]');
  const rawHref = (link?.getAttribute?.('href') ?? link?.href ?? '').trim();

  if (!rawHref) {
    return { ok: false, reason: 'not-found' };
  }

  let currentUrl;
  let targetUrl;
  try {
    currentUrl = new URL(loc.href);
    targetUrl = new URL(rawHref, doc.baseURI || currentUrl.href);
  } catch {
    return { ok: false, reason: 'invalid-url' };
  }

  if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
    return { ok: false, reason: 'invalid-url' };
  }

  if (targetUrl.username || targetUrl.password) {
    return { ok: false, reason: 'invalid-url' };
  }

  if (targetUrl.origin !== currentUrl.origin) {
    return { ok: false, reason: 'cross-origin', url: targetUrl.href };
  }

  if (targetUrl.href === currentUrl.href) {
    return { ok: true, changed: false, url: targetUrl.href };
  }

  try {
    hist.replaceState(null, '', targetUrl.href);
  } catch {
    return { ok: false, reason: 'replace-failed' };
  }

  return { ok: true, changed: true, url: targetUrl.href };
}
