import { replaceWithCanonicalUrl } from '../actions/canonical-url.js';
import { extractPageLinkInfo, formatLinkPayload } from '../actions/copy-link.js';

const copyButton = document.getElementById('copy-link');
const canonicalButton = document.getElementById('replace-canonical');
const statusEl = document.getElementById('status');

function setStatus(message, tone = '') {
  statusEl.textContent = message;
  if (tone) {
    statusEl.dataset.tone = tone;
  } else {
    delete statusEl.dataset.tone;
  }
}

function setBusy(busy) {
  copyButton.disabled = busy;
  canonicalButton.disabled = busy;
}

async function getActiveTabId() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id == null || tab.id < 0) {
    throw new Error('No active tab found.');
  }
  return tab.id;
}

async function writeRichLinkToClipboard({ html, plain }) {
  try {
    const item = new ClipboardItem({
      'text/html': new Blob([html], { type: 'text/html' }),
      'text/plain': new Blob([plain], { type: 'text/plain' }),
    });
    await navigator.clipboard.write([item]);
  } catch (clipboardError) {
    const response = await chrome.runtime.sendMessage({
      target: 'service-worker',
      type: 'COPY_RICH_LINK',
      html,
      plain,
    });
    if (!response?.ok) {
      throw new Error(
        response?.error || (clipboardError instanceof Error ? clipboardError.message : String(clipboardError)),
      );
    }
  }
}

export async function runCopyLink() {
  setStatus('');
  setBusy(true);
  try {
    let payload;
    try {
      const tabId = await getActiveTabId();
      const [execution] = await chrome.scripting.executeScript({
        target: { tabId },
        func: extractPageLinkInfo,
      });

      if (!execution?.result) {
        setStatus('Could not read page metadata.', 'error');
        return;
      }

      payload = formatLinkPayload(execution.result);
    } catch (error) {
      console.error('Copy link extraction failed:', error);
      setStatus('Cannot run on this page.', 'error');
      return;
    }

    try {
      await writeRichLinkToClipboard(payload);
      setStatus('Copied link to clipboard.', 'ok');
    } catch (error) {
      console.error('Copy link clipboard write failed:', error);
      setStatus('Failed to write to clipboard.', 'error');
    }
  } finally {
    setBusy(false);
  }
}

export async function runReplaceCanonical() {
  setStatus('');
  setBusy(true);
  try {
    const tabId = await getActiveTabId();
    const [execution] = await chrome.scripting.executeScript({
      target: { tabId },
      func: replaceWithCanonicalUrl,
    });

    const result = execution?.result;
    if (!result) {
      setStatus('Could not read canonical URL.', 'error');
      return;
    }

    if (result.ok) {
      setStatus(result.changed ? 'Replaced URL with canonical.' : 'Already on canonical URL.', 'ok');
      return;
    }

    if (result.reason === 'not-found') {
      setStatus('No canonical link found.', 'warn');
    } else if (result.reason === 'cross-origin') {
      setStatus('Canonical URL is cross-origin.', 'warn');
    } else if (result.reason === 'replace-failed') {
      setStatus('Could not update URL on this page.', 'error');
    } else {
      setStatus('Canonical URL is invalid.', 'warn');
    }
  } catch (error) {
    console.error('Replace canonical URL failed:', error);
    setStatus('Cannot run on this page.', 'error');
  } finally {
    setBusy(false);
  }
}

copyButton.addEventListener('click', () => {
  void runCopyLink();
});

canonicalButton.addEventListener('click', () => {
  void runReplaceCanonical();
});
