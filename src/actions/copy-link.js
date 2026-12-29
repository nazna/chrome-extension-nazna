/**
 * Self-contained function executed inside the active tab via chrome.scripting.executeScript.
 * Do not reference outer module bindings so it serializes cleanly.
 */
export function extractPageLinkInfo(doc = document, loc = window.location) {
  const ogTitle = doc.querySelector("meta[property='og:title']")?.getAttribute('content')?.trim() || '';
  const docTitle = doc.title?.trim() || '';
  const title = ogTitle || docTitle || loc.href;

  const link = doc.querySelector('link[rel~="canonical" i]');
  const rawHref = (link?.getAttribute?.('href') ?? link?.href ?? '').trim();

  let url = loc.href;
  if (rawHref) {
    try {
      const parsed = new URL(rawHref, doc.baseURI || loc.href);
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password) {
        url = parsed.href;
      }
    } catch {
      url = loc.href;
    }
  }

  return { title, url };
}

const HTML_ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const MARKDOWN_URL_ESCAPE_MAP = {
  '(': '%28',
  ')': '%29',
  '<': '%3C',
  '>': '%3E',
};

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch]);
}

function escapeMarkdownTitle(value) {
  return String(value)
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\\[\]]/g, '\\$&');
}

function escapeMarkdownUrl(value) {
  return String(value).replace(/[()<>]/g, (ch) => MARKDOWN_URL_ESCAPE_MAP[ch]);
}

export function formatLinkPayload({ title, url }) {
  const normalizedUrl = String(url);
  let parsed;
  try {
    parsed = new URL(normalizedUrl);
  } catch {
    throw new Error('Invalid URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
  }

  const normalizedTitle = String(title);
  const html = `<a href="${escapeHtml(normalizedUrl)}">${escapeHtml(normalizedTitle)}</a>`;
  const plain = `[${escapeMarkdownTitle(normalizedTitle)}](${escapeMarkdownUrl(normalizedUrl)})`;
  return { html, plain, title: normalizedTitle, url: normalizedUrl };
}
