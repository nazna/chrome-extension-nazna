import { replaceWithCanonicalUrl } from '../actions/canonical-url.js';
import { extractPageLinkInfo, formatLinkPayload } from '../actions/copy-link.js';

const MENU_COPY_LINK = 'copy-link';
const MENU_REPLACE_CANONICAL = 'replace-canonical-url';
const OFFSCREEN_PATH = 'src/offscreen/offscreen.html';
const DOCUMENT_URL_PATTERNS = ['http://*/*', 'https://*/*'];
const SINGLE_OFFSCREEN_ERROR = 'Only a single offscreen document may be created';

const BADGE_COLORS = {
  success: '#16a34a',
  warn: '#d97706',
  error: '#dc2626',
};

let creatingOffscreen = null;
let clipboardQueue = Promise.resolve();
let settingUpMenus = null;
const badgeTimers = new Map();

function createOffscreenDocument() {
  return chrome.offscreen.createDocument({
    url: OFFSCREEN_PATH,
    reasons: ['CLIPBOARD'],
    justification: 'Write formatted HTML and Markdown link to clipboard from context menu.',
  });
}

export async function ensureOffscreenDocument() {
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_PATH);
  const existingContexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [offscreenUrl],
  });

  if (existingContexts.length > 0) {
    return;
  }

  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }

  creatingOffscreen = (async () => {
    try {
      await createOffscreenDocument();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes(SINGLE_OFFSCREEN_ERROR)) {
        throw error;
      }
      await chrome.offscreen.closeDocument().catch(() => {});
      await createOffscreenDocument();
    }
  })();

  try {
    await creatingOffscreen;
  } finally {
    creatingOffscreen = null;
  }
}

export function copyRichLinkViaOffscreen({ html, plain }) {
  const run = async () => {
    await ensureOffscreenDocument();
    try {
      const response = await chrome.runtime.sendMessage({
        target: 'offscreen',
        type: 'COPY_RICH_LINK',
        html,
        plain,
      });
      if (!response?.ok) {
        throw new Error(response?.error || 'Failed to write to clipboard');
      }
    } finally {
      await chrome.offscreen.closeDocument().catch(() => {});
    }
  };

  const task = clipboardQueue.then(run, run);
  clipboardQueue = task.catch(() => {});
  return task;
}

export async function flashBadge(tabId, text, color) {
  const existingTimer = badgeTimers.get(tabId);
  if (existingTimer !== undefined) {
    clearTimeout(existingTimer);
    badgeTimers.delete(tabId);
  }

  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color });
    await chrome.action.setBadgeText({ tabId, text });
    const previousTimer = badgeTimers.get(tabId);
    if (previousTimer !== undefined) {
      clearTimeout(previousTimer);
    }
    const timerId = setTimeout(() => {
      badgeTimers.delete(tabId);
      void chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    }, 1500);
    badgeTimers.set(tabId, timerId);
  } catch {
    // Tab may have been closed before badge update.
  }
}

export async function handleCopyLink(tabId) {
  const [execution] = await chrome.scripting.executeScript({
    target: { tabId },
    func: extractPageLinkInfo,
  });

  if (!execution?.result) {
    throw new Error('Could not extract page link information');
  }

  const payload = formatLinkPayload(execution.result);
  await copyRichLinkViaOffscreen(payload);
  await flashBadge(tabId, 'OK', BADGE_COLORS.success);
}

export async function handleReplaceCanonical(tabId) {
  const [execution] = await chrome.scripting.executeScript({
    target: { tabId },
    func: replaceWithCanonicalUrl,
  });

  const result = execution?.result;
  if (!result) {
    throw new Error('Could not inspect canonical URL');
  }

  if (result.ok) {
    await flashBadge(tabId, 'OK', BADGE_COLORS.success);
    return;
  }

  if (result.reason === 'replace-failed') {
    await flashBadge(tabId, 'ERR', BADGE_COLORS.error);
    return;
  }

  await flashBadge(tabId, 'NO', BADGE_COLORS.warn);
}

function createContextMenu(properties) {
  return new Promise((resolve, reject) => {
    chrome.contextMenus.create(properties, () => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve();
    });
  });
}

export function setupContextMenus() {
  if (settingUpMenus) {
    return settingUpMenus;
  }

  settingUpMenus = (async () => {
    await chrome.contextMenus.removeAll();
    await createContextMenu({
      id: MENU_COPY_LINK,
      title: 'Copy link (Title + Canonical)',
      contexts: ['page', 'selection'],
      documentUrlPatterns: DOCUMENT_URL_PATTERNS,
    });
    await createContextMenu({
      id: MENU_REPLACE_CANONICAL,
      title: 'Replace URL with Canonical',
      contexts: ['page', 'selection'],
      documentUrlPatterns: DOCUMENT_URL_PATTERNS,
    });
  })().finally(() => {
    settingUpMenus = null;
  });

  return settingUpMenus;
}

function registerContextMenus() {
  void setupContextMenus().catch((error) => {
    console.error('Failed to register context menus:', error);
  });
}

chrome.runtime.onInstalled.addListener(registerContextMenus);
chrome.runtime.onStartup.addListener(registerContextMenus);

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (tab?.id == null || tab.id < 0) return;

  const tabId = tab.id;
  void (async () => {
    try {
      if (info.menuItemId === MENU_COPY_LINK) {
        await handleCopyLink(tabId);
      } else if (info.menuItemId === MENU_REPLACE_CANONICAL) {
        await handleReplaceCanonical(tabId);
      }
    } catch (error) {
      console.error(`Action "${info.menuItemId}" failed:`, error);
      await flashBadge(tabId, 'ERR', BADGE_COLORS.error);
    }
  })();
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target !== 'service-worker' || message?.type !== 'COPY_RICH_LINK') {
    return;
  }

  if (sender?.id !== chrome.runtime.id || sender?.tab) {
    sendResponse({ ok: false, error: 'Unauthorized sender' });
    return;
  }

  const { html, plain } = message;
  if (typeof html !== 'string' || typeof plain !== 'string') {
    sendResponse({ ok: false, error: 'Invalid clipboard payload' });
    return;
  }

  void copyRichLinkViaOffscreen({ html, plain })
    .then(() => {
      sendResponse({ ok: true });
    })
    .catch((error) => {
      sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    });

  return true;
});
