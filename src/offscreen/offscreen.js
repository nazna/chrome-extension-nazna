chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target !== 'offscreen' || message?.type !== 'COPY_RICH_LINK') {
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

  let copied = false;
  let copyError = null;

  const onCopy = (event) => {
    try {
      event.preventDefault();
      if (!event.clipboardData) {
        throw new Error('Clipboard data is unavailable');
      }
      event.clipboardData.setData('text/html', html);
      event.clipboardData.setData('text/plain', plain);
      copied = true;
    } catch (error) {
      copyError = error && typeof error.message === 'string' ? error.message : String(error);
    }
  };

  const target = document.getElementById('clipboard-target');
  if (target) {
    target.value = plain;
    target.focus();
    target.select();
  }

  document.addEventListener('copy', onCopy);
  try {
    const ok = document.execCommand('copy');
    const success = Boolean(ok && copied && !copyError);
    const error = copyError || (success ? null : 'Copy command did not succeed');
    sendResponse({ ok: success, error });
  } catch (error) {
    sendResponse({ ok: false, error: error && typeof error.message === 'string' ? error.message : String(error) });
  } finally {
    document.removeEventListener('copy', onCopy);
    if (target) {
      target.value = '';
    }
  }
});
