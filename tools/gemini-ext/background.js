// Background Service Worker (Manifest V3)
// Coordinates between:
// 1. HowToLiveBetter webpage (page-studio.js) on howtolivebetter.shorlol.workers.dev / github.io / localhost
// 2. Chrome Native Side Panel (sidepanel.html / sidepanel.js)
// 3. Logged-in free Gemini Web tab (https://gemini.google.com/app) — zero API key, zero cost

let lastGeminiTabId = null;
let lastHltbTabId = null;
const requestOwners = new Map(); // requestId -> tabId | null

const HLTB_URL_PATTERNS = [
  'https://howtolivebetter.shorlol.workers.dev/*',
  'https://*.workers.dev/*',
  'https://*.pages.dev/*',
  'https://dr-data.github.io/*',
  'http://localhost/*',
  'http://127.0.0.1/*'
];

// Clicking the extension toolbar icon opens the docked Chrome Side Panel directly.
if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
}

async function waitForTabComplete(tabId, timeoutMs = 20000) {
  const tab = await chrome.tabs.get(tabId);
  if (tab.status === 'complete') return tab;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(onUpd);
      resolve(tab);
    }, timeoutMs);
    function onUpd(id, info, updatedTab) {
      if (id === tabId && info.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(onUpd);
        resolve(updatedTab);
      }
    }
    chrome.tabs.onUpdated.addListener(onUpd);
  });
}

async function getOrCreateGeminiTab({ activate = false } = {}) {
  if (lastGeminiTabId !== null) {
    try {
      const t = await chrome.tabs.get(lastGeminiTabId);
      if (t && t.url && t.url.startsWith('https://gemini.google.com/')) {
        if (activate) {
          await chrome.tabs.update(t.id, { active: true });
          await chrome.windows.update(t.windowId, { focused: true });
        }
        return t;
      }
    } catch (_) {
      lastGeminiTabId = null;
    }
  }

  const tabs = await chrome.tabs.query({ url: 'https://gemini.google.com/*' });
  if (tabs.length > 0) {
    const picked = tabs.find(t => t.url && t.url.includes('/app')) || tabs[0];
    lastGeminiTabId = picked.id;
    if (activate) {
      await chrome.tabs.update(picked.id, { active: true });
      await chrome.windows.update(picked.windowId, { focused: true });
    }
    return picked;
  }

  const created = await chrome.tabs.create({
    url: 'https://gemini.google.com/app',
    active: activate
  });
  lastGeminiTabId = created.id;
  return await waitForTabComplete(created.id);
}

async function ensureGeminiScript(tabId) {
  try {
    const pong = await chrome.tabs.sendMessage(tabId, { type: 'PING_GEMINI_CONTENT' });
    if (pong && pong.ok) return;
  } catch (_) {}
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['gemini-content.js']
  });
}

async function findTargetHltbTab() {
  if (lastHltbTabId !== null) {
    try {
      const t = await chrome.tabs.get(lastHltbTabId);
      if (t && t.url && !t.url.startsWith('https://gemini.google.com/')) return t;
    } catch (_) {
      lastHltbTabId = null;
    }
  }
  const activeTabs = await chrome.tabs.query({ active: true, currentWindow: true });
  if (activeTabs[0] && activeTabs[0].url && !activeTabs[0].url.startsWith('https://gemini.google.com/')) {
    return activeTabs[0];
  }
  const matched = await chrome.tabs.query({ url: HLTB_URL_PATTERNS });
  return matched[0] || null;
}

function broadcastResult(sourceTabId, payload) {
  if (sourceTabId) {
    chrome.tabs.sendMessage(sourceTabId, payload).catch(() => {});
  } else if (lastHltbTabId) {
    chrome.tabs.sendMessage(lastHltbTabId, payload).catch(() => {});
  }
  // Also notify Side Panel if open
  chrome.runtime.sendMessage(payload).catch(() => {});
}

// Auto-inject updated scripts into already-open tabs right after installing/reloading the extension!
chrome.runtime.onInstalled.addListener(async () => {
  try {
    const hltbTabs = await chrome.tabs.query({ url: HLTB_URL_PATTERNS });
    for (const t of hltbTabs) {
      if (!t.id) continue;
      chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['page-studio.js'] }).catch(() => {});
    }
    const gmTabs = await chrome.tabs.query({ url: 'https://gemini.google.com/*' });
    for (const t of gmTabs) {
      if (!t.id) continue;
      chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['gemini-content.js'] }).catch(() => {});
    }
  } catch (_) {}
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  if (sender.tab && sender.tab.id && sender.tab.url && !sender.tab.url.startsWith('https://gemini.google.com/')) {
    lastHltbTabId = sender.tab.id;
  }

  if (msg.type === 'OPEN_SIDE_PANEL') {
    const winId = sender.tab ? sender.tab.windowId : undefined;
    if (chrome.sidePanel && chrome.sidePanel.open && winId !== undefined) {
      chrome.sidePanel.open({ windowId: winId })
        .then(() => sendResponse({ ok: true }))
        .catch(err => sendResponse({ error: String(err.message || err) }));
      return true;
    }
    sendResponse({ ok: false });
    return false;
  }

  if (msg.type === 'SAVE_TO_GITHUB') {
    (async () => {
      try {
        const res = await fetch('http://127.0.0.1:18923/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            edits: msg.edits || [],
            commitMessage: msg.commitMessage || '',
            push: msg.push !== false
          })
        });
        const data = await res.json();
        sendResponse(data);
      } catch (err) {
        sendResponse({
          ok: false,
          offline: true,
          error: '本地保存服務未啟動：請在終端運行 node tools/save-server.mjs（或雙擊 tools/start-save-server.command）'
        });
      }
    })();
    return true;
  }

  if (msg.type === 'CHECK_SAVE_SERVER') {
    (async () => {
      try {
        const res = await fetch('http://127.0.0.1:18923/status');
        const data = await res.json();
        sendResponse(data);
      } catch (_) {
        sendResponse({ ok: false, offline: true });
      }
    })();
    return true;
  }

  if (msg.type === 'OPEN_GEMINI_TAB') {
    getOrCreateGeminiTab({ activate: true })
      .then(() => sendResponse({ ok: true }))
      .catch(err => sendResponse({ error: String(err.message || err) }));
    return true;
  }

  if (msg.type === 'SELECTION_SYNC') {
    // Store latest selection so Side Panel has it immediately even if opened AFTER highlighting!
    chrome.storage.local.set({ hltb_current_sel: msg.selection || null }).catch(() => {});
    chrome.runtime.sendMessage(msg).catch(() => {});
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'PAGE_ACTION') {
    // Forward actions from Side Panel (replace, pin, scroll, undo) to the active HowToLiveBetter tab
    (async () => {
      const tab = await findTargetHltbTab();
      if (!tab || !tab.id) {
        sendResponse({ ok: false, error: '找不到已打開的指南網頁標籤頁' });
        return;
      }
      try {
        const res = await chrome.tabs.sendMessage(tab.id, msg);
        sendResponse(res || { ok: true });
      } catch (e) {
        try {
          await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['page-studio.js'] });
          const res = await chrome.tabs.sendMessage(tab.id, msg);
          sendResponse(res || { ok: true });
        } catch (err) {
          sendResponse({ ok: false, error: String(err.message || err) });
        }
      }
    })();
    return true;
  }

  if (msg.type === 'ASK_GEMINI') {
    const sourceTabId = (sender.tab && sender.tab.id) || lastHltbTabId || null;
    const { requestId, prompt } = msg;
    if (requestId) requestOwners.set(requestId, sourceTabId);

    (async () => {
      try {
        broadcastResult(sourceTabId, {
          type: 'GEMINI_STATUS',
          requestId,
          message: '正在連接已登入的 Gemini Web…'
        });
        const gTab = await getOrCreateGeminiTab({ activate: false });
        await waitForTabComplete(gTab.id);
        const freshTab = await chrome.tabs.get(gTab.id);

        if (freshTab.url && freshTab.url.includes('accounts.google.com')) {
          await chrome.tabs.update(gTab.id, { active: true });
          broadcastResult(sourceTabId, {
            type: 'GEMINI_ERROR',
            requestId,
            error: '尚未登入 Gemini Web：已自動打開登入標籤頁，登入後再點一次詢問即可。'
          });
          return;
        }

        await ensureGeminiScript(gTab.id);
        broadcastResult(sourceTabId, {
          type: 'GEMINI_STATUS',
          requestId,
          message: '已送達 Gemini Web，正在等待回覆…'
        });

        const res = await chrome.tabs.sendMessage(gTab.id, {
          type: 'RUN_GEMINI_PROMPT',
          requestId,
          prompt
        });

        if (res && res.needLogin) {
          await chrome.tabs.update(gTab.id, { active: true });
          broadcastResult(sourceTabId, {
            type: 'GEMINI_ERROR',
            requestId,
            error: '請先在打開的 Gemini 頁面登入 Google 賬號，登入後再試。'
          });
          return;
        }
        if (!res || !res.ok) {
          broadcastResult(sourceTabId, {
            type: 'GEMINI_ERROR',
            requestId,
            error: (res && res.error) || '未能從 Gemini Web 取得回覆，請點「打開 Gemini」檢查頁面。'
          });
          return;
        }
        broadcastResult(sourceTabId, {
          type: 'GEMINI_DONE',
          requestId,
          text: res.text
        });
      } catch (err) {
        broadcastResult(sourceTabId, {
          type: 'GEMINI_ERROR',
          requestId,
          error: String(err && err.message ? err.message : err)
        });
      } finally {
        requestOwners.delete(requestId);
      }
    })();

    sendResponse({ accepted: true });
    return false;
  }

  if (msg.type === 'GEMINI_STREAM' || msg.type === 'GEMINI_STATUS') {
    const ownerTab = requestOwners.get(msg.requestId) || lastHltbTabId;
    broadcastResult(ownerTab, msg);
    return false;
  }

  return false;
});
