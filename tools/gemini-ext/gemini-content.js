// Content script running inside https://gemini.google.com/*
// Submits multi-line prompts atomically into Gemini Web's Quill editor WITHOUT triggering Enter/insertParagraph premature submit,
// and streams the clean response back.
(function () {
  document.dispatchEvent(new CustomEvent('hltb-gemini-supersede'));
  let dead = false;
  const life = new AbortController();
  document.addEventListener('hltb-gemini-supersede', () => {
    dead = true;
    try { life.abort(); } catch (_) {}
  }, { signal: life.signal });

  function isExtAlive() {
    try {
      return !dead && typeof chrome !== 'undefined' && !!(chrome.runtime && chrome.runtime.id);
    } catch (_) {
      return false;
    }
  }

  function safeRuntimeSend(payload) {
    if (!isExtAlive()) return;
    try {
      const p = chrome.runtime.sendMessage(payload);
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (_) {
      dead = true;
    }
  }

  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const escHtml = (s) => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

  function findEditor() {
    const selectors = [
      'rich-textarea .ql-editor[contenteditable="true"]',
      'rich-textarea [contenteditable="true"]',
      'div.ql-editor[contenteditable="true"]',
      'div[contenteditable="true"][role="textbox"]',
      'textarea[aria-label]'
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  function hasSignInGate() {
    if (location.hostname.includes('accounts.google.com')) return true;
    if (findEditor()) return false;
    const signLinks = document.querySelectorAll('a[href*="accounts.google.com/ServiceLogin"], a[aria-label*="Sign in" i], a[aria-label*="登入"]');
    return signLinks.length > 0;
  }

  async function waitForEditor(timeoutMs = 15000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      const ed = findEditor();
      if (ed) return { editor: ed };
      if (Date.now() - t0 > 2000 && hasSignInGate()) return { needLogin: true };
      await sleep(250);
    }
    if (hasSignInGate()) return { needLogin: true };
    return { editor: null };
  }

  function stripWs(s) {
    return String(s || '').replace(/\s+/g, '');
  }

  // IMPORTANT: Never use document.execCommand('insertText', false, multiLineText) on Gemini's Quill editor!
  // Blink translates '\n' inside execCommand('insertText') into an 'insertParagraph' command, which Gemini's
  // Quill Enter-key binding intercepts to immediately submit ONLY line 1!
  // Instead, use atomic ClipboardEvent('paste') + direct Quill <p> DOM population with 'insertFromPaste'.
  async function fillEditorAtomic(editor, text) {
    editor.focus();

    if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
      editor.value = text;
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertFromPaste' }));
      editor.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }

    // 1. Clear any existing draft cleanly without firing insertParagraph
    editor.innerHTML = '<p><br></p>';
    editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
    await sleep(40);

    // 2. Try synthetic paste event first (handled natively by Quill's Clipboard module -> updates Quill Delta atomically)
    let pastedOk = false;
    try {
      editor.focus();
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);

      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      const pasteEvent = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt
      });
      editor.dispatchEvent(pasteEvent);
      await sleep(80);

      const expectedLen = stripWs(text).length;
      const actualLen = stripWs(editor.innerText || editor.textContent).length;
      if (expectedLen > 0 && actualLen >= expectedLen * 0.9) {
        pastedOk = true;
      }
    } catch (_) {}

    // 3. Fallback (or when tab is unfocused in background): write Quill <p> paragraphs directly & notify MutationObserver
    if (!pastedOk) {
      editor.innerHTML = text
        .split(/\r?\n/)
        .map(line => '<p>' + (escHtml(line) || '<br>') + '</p>')
        .join('');
      editor.classList.remove('ql-blank');
      editor.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        cancelable: false,
        inputType: 'insertFromPaste',
        data: text
      }));
      editor.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(100);
    }
  }

  function findSendButton() {
    const selectors = [
      'button.send-button:not([disabled]):not([aria-disabled="true"])',
      '.send-button-container button:not([disabled]):not([aria-disabled="true"])',
      'button[aria-label*="Send message" i]:not([disabled])',
      'button[aria-label*="Send" i]:not([disabled]):not([aria-label*="feedback" i])',
      'button[aria-label*="傳送"]:not([disabled])',
      'button[aria-label*="發送"]:not([disabled])',
      'button[aria-label*="发送"]:not([disabled])',
      'button[data-test-id*="send" i]:not([disabled])'
    ];
    for (const sel of selectors) {
      const btn = document.querySelector(sel);
      if (btn) return btn;
    }
    return null;
  }

  function getResponseContainers() {
    let list = Array.from(document.querySelectorAll('model-response'));
    if (!list.length) list = Array.from(document.querySelectorAll('[data-message-author-role="model"], .response-container'));
    return list;
  }

  // Extract clean answer text while excluding internal <model-thoughts> thinking blocks and toolbars.
  function extractAnswer(container) {
    if (!container) return '';
    const candidates = Array.from(container.querySelectorAll('message-content .markdown, .model-response-text .markdown, .markdown-main-panel, message-content'));
    const target = candidates.find(el => !el.closest('model-thoughts, .thoughts-container, [data-test-id*="thought" i]')) || container;
    const clone = target.cloneNode(true);
    clone.querySelectorAll('model-thoughts, .thoughts-container, [data-test-id*="thought" i], message-actions, .response-footer, button, style, script').forEach(n => n.remove());
    return (clone.innerText || clone.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
  }

  function isStillGenerating(container) {
    const stopSelectors = [
      'button[aria-label*="Stop" i]:not([disabled])',
      'button[aria-label*="停止"]:not([disabled])',
      'button.send-button.stop',
      '.stop-icon',
      '[data-test-id*="stop" i]'
    ];
    for (const sel of stopSelectors) {
      const el = document.querySelector(sel);
      if (el && el.offsetParent !== null) return true;
    }
    if (container) {
      if (container.querySelector('[aria-busy="true"], mat-progress-bar, mat-spinner, .pending-indicator')) return true;
    }
    return false;
  }

  let activeChain = Promise.resolve();

  async function runPrompt(requestId, prompt) {
    const found = await waitForEditor(15000);
    if (found.needLogin) return { ok: false, needLogin: true };
    if (!found.editor) return { ok: false, error: '找不到 Gemini 輸入框，請打開 Gemini 標籤頁確認頁面已正常載入。' };

    const beforeNodes = getResponseContainers();
    const beforeCount = beforeNodes.length;

    await fillEditorAtomic(found.editor, prompt);

    // Double-verify full prompt is still intact in the editor (guards against partial paste)
    const expectedLen = stripWs(prompt).length;
    const actualLen = stripWs(found.editor.innerText || found.editor.textContent).length;
    if (expectedLen > 0 && actualLen < expectedLen * 0.85) {
      found.editor.innerHTML = prompt
        .split(/\r?\n/)
        .map(line => '<p>' + (escHtml(line) || '<br>') + '</p>')
        .join('');
      found.editor.classList.remove('ql-blank');
      found.editor.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        inputType: 'insertFromPaste',
        data: prompt
      }));
      await sleep(120);
    }

    let sendBtn = null;
    for (let i = 0; i < 20; i++) {
      sendBtn = findSendButton();
      if (sendBtn) break;
      await sleep(100);
    }

    if (sendBtn) {
      sendBtn.click();
    } else {
      found.editor.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true
      }));
    }

    // Wait and stream response
    const t0 = Date.now();
    const maxWaitMs = 95000;
    let lastText = '';
    let stableTicks = 0;
    let sawNewContainer = false;

    while (Date.now() - t0 < maxWaitMs) {
      await sleep(400);
      const nodes = getResponseContainers();
      if (nodes.length <= beforeCount) {
        continue;
      }
      sawNewContainer = true;
      const latest = nodes[nodes.length - 1];
      const text = extractAnswer(latest);
      const generating = isStillGenerating(latest);

      if (!text) {
        safeRuntimeSend({
          type: 'GEMINI_STATUS',
          requestId,
          message: 'Gemini 正在思考中…'
        });
        continue;
      }

      if (text !== lastText) {
        lastText = text;
        stableTicks = 0;
        safeRuntimeSend({
          type: 'GEMINI_STREAM',
          requestId,
          text
        });
      } else if (!generating) {
        stableTicks++;
        if (stableTicks >= 3) {
          return { ok: true, text: lastText };
        }
      }
    }

    if (lastText) return { ok: true, text: lastText };
    return {
      ok: false,
      error: sawNewContainer
        ? '等待 Gemini 回覆超時，請點「打開 Gemini」查看是否有驗證或提示。'
        : '訊息未能成功送出，請點「打開 Gemini」確認頁面狀態後重試。'
    };
  }

  try {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!isExtAlive() || !msg) return false;
      if (msg.type === 'PING_GEMINI_CONTENT') {
        sendResponse({ ok: true });
        return false;
      }
      if (msg.type === 'RUN_GEMINI_PROMPT') {
        activeChain = activeChain
          .catch(() => {})
          .then(() => runPrompt(msg.requestId, msg.prompt))
          .then(res => sendResponse(res))
          .catch(err => sendResponse({ ok: false, error: String(err && err.message ? err.message : err) }));
        return true;
      }
      return false;
    });
  } catch (_) {}
})();
