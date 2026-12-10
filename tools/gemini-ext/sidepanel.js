// Chrome Side Panel Studio controller (synced with page-studio.js)
(function () {
  const STORE_EDITS = 'hltb_edits_v2';
  const STORE_SEL = 'hltb_current_sel';

  const PRESETS = {
    hk: '請將選中內容改寫為地道、自然的香港繁體中文用語，所有數字與核心意思保持不變。只輸出替換後的內容，不要多餘解釋。',
    short: '請將選中內容精簡改寫得更通順直白，保留所有數字、範圍和條件。只輸出替換後的內容，不要多餘解釋。',
    words: '請針對選中內容提供 3 個更準確自然的香港繁體替換詞或句式（每行一個，格式：1. 替換文字 —— 簡短說明）。',
    law: '請核查這段內容在香港本地對應的法例、政府部門做法或官方數據與出處，並給出具體修改建議。',
    check: '請檢查選中內容是否有邏輯、數據或表述問題，並指出具體該怎麼改。'
  };

  const $ = (id) => document.getElementById(id);
  const selCtxEl = $('sel-ctx'), selQuoteEl = $('sel-quote');
  const promptEl = $('prompt'), withCtxEl = $('with-ctx'), sendBtn = $('send');
  const msgEl = $('msg'), candsEl = $('cands'), ansEl = $('ans');
  const edCntEl = $('ed-cnt'), edListEl = $('ed-list');

  let curSelection = null; // { text, ctx }
  let edits = [];
  let activeReqId = '';
  const activePresets = new Set();

  function syncChipUI() {
    document.querySelectorAll('#chips .chip[data-k]').forEach(btn => {
      const on = activePresets.has(btn.dataset.k);
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
    });
  }

  function esc(s) {
    return String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  function looksStructured(s) {
    if (!s) return false;
    const lines = s.trim().split(/\r?\n/);
    let hits = 0;
    for (const raw of lines) {
      const ln = raw.trim();
      if (/^#{1,4}\s+/.test(ln)) hits++;
      else if (/^(?:[-*•]\s*)?(?:\*\*)?(標題|建議|簡單講|說人話|成本|收益|證據等級|來源|備註)(?:\*\*)?\s*[：:]/.test(ln)) hits++;
    }
    return hits >= 2;
  }

  function formatEditPrompt(ed) {
    const filePart = ed.file || (ed.sec ? `book/${String(ed.sec).padStart(2, '0')}-*.md` : '頁面');
    const loc = ed.sec && ed.n
      ? `${filePart} 第 ${ed.sec} 節第 ${ed.n} 條「${ed.entryTitle || ''}」${ed.fieldLabel ? '（' + ed.fieldLabel + '）' : ''}`
      : `${filePart}${ed.fieldLabel ? '（' + ed.fieldLabel + '）' : ''}`;
    if (ed.kind === 'note') {
      return `請參考以下意見修改 ${loc}（針對「${ed.before}」）：\n${ed.after}`;
    }
    if (looksStructured(ed.after)) {
      return `請將 ${filePart} 第 ${ed.sec} 節第 ${ed.n} 條對應欄位更新為：\n${ed.after}`;
    }
    return `請修改 ${loc}：\n將：「${ed.before}」\n改為：「${ed.after}」`;
  }

  function formatAllPrompts() {
    if (!edits.length) return '';
    return '請按以下清單逐項修改對應的 Markdown 源文件（未提及的部分保持原文與格式不變）：\n\n' +
      edits.map((ed, i) => `${i + 1}. ${formatEditPrompt(ed)}`).join('\n\n');
  }

  async function copyText(text, btn, okLabel = '已複製 ✓') {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    if (btn) {
      const prev = btn.textContent;
      btn.textContent = okLabel;
      setTimeout(() => { btn.textContent = prev; }, 1300);
    }
  }

  function setSelectionState(sel) {
    if (!sel || !sel.text) return;
    curSelection = sel;
    const ctx = sel.ctx || {};
    const shortFile = ctx.file ? ` (${ctx.file.replace(/^book\//, '')})` : '';
    selCtxEl.textContent = (ctx.label || '當前選中') + shortFile;
    selQuoteEl.textContent = sel.text;
    if (!activeReqId) {
      ansEl.value = sel.text;
    }
  }

  function buildPromptText() {
    if (!curSelection) return '';
    const ctx = curSelection.ctx || {};
    const demands = [];
    for (const k of activePresets) {
      if (PRESETS[k]) demands.push(PRESETS[k]);
    }
    const custom = promptEl.value.trim();
    if (custom) demands.push(custom);
    let ask = demands.length
      ? demands.join('\n')
      : '請檢查這段選中內容的用詞與事實（香港繁體語境），如有更自然準確的寫法請直接給出替換建議。';

    if (ctx.isMulti) {
      ask += '\n（重要格式要求：選中內容包含多個欄位，輸出時請嚴格保留每行的 `### 標題` 及 `- 簡單講：`、`- 成本：`、`- 收益：`、`- 備註：`、`- 來源：` 欄位前綴逐欄輸出，不要合併成一整段，也不要加入徽章字樣或多餘解釋。）';
    }

    const lines = [
      `【修改／查詢要求】：\n${ask}`,
      `\n【選中要處理的內容】（出自《高性價比人生指南》${ctx.label || '正文'}${ctx.file ? ' · ' + ctx.file : ''}）：\n${ctx.isMulti ? curSelection.text : '「' + curSelection.text + '」'}`
    ];

    if (withCtxEl.checked && ctx.cardSnapshot && !ctx.isMulti) {
      const s = ctx.cardSnapshot;
      lines.push(
        `\n---\n【所屬條目參考背景（僅供理解上下文語境，請只針對上方「選中要處理的內容」作答）】：`,
        `出處：第 ${ctx.sec} 節（${ctx.secTitle}）第 ${ctx.n} 條${ctx.file ? '（' + ctx.file + '）' : ''}`,
        `標題：${s.title}`,
        s.human ? `簡單講：${s.human}` : '',
        s.cost ? `成本：${s.cost}` : '',
        s.gain ? `收益：${s.gain}` : '',
        s.note ? `備註：${s.note}` : ''
      );
    }
    return lines.filter(Boolean).join('\n');
  }

  function renderCandidates(text) {
    candsEl.textContent = '';
    candsEl.hidden = true;
    if (!text || looksStructured(text)) return;
    const items = [];
    for (const ln of text.split('\n').map(l => l.trim()).filter(Boolean)) {
      const m = /^(?:[1-5][.)、]|[-•*])\s+(.+)$/.exec(ln);
      if (!m) continue;
      let core = m[1].split(/\s*(?:——|—|--|：說明)\s*/)[0].trim();
      core = core.replace(/^\*\*(.+)\*\*$/, '$1').replace(/^「(.+)」$/, '$1').trim();
      if (core && core.length >= 2 && core.length <= 220) items.push({ display: m[1], value: core });
    }
    if (items.length < 2) return;
    for (const it of items.slice(0, 4)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cand';
      b.textContent = '套用候選：' + (it.value.length > 52 ? it.value.slice(0, 52) + '…' : it.value);
      b.title = it.display;
      b.addEventListener('click', () => {
        ansEl.value = it.value;
        ansEl.focus();
      });
      candsEl.appendChild(b);
    }
    candsEl.hidden = false;
  }

  function renderEditList() {
    edCntEl.textContent = String(edits.length);
    edListEl.textContent = '';
    if (!edits.length) {
      const d = document.createElement('div');
      d.className = 'ed-empty';
      d.textContent = '暫無改動記錄。在左側網頁劃選文字詢問 Gemini 後點「替換」或「釘在條目下」即會收集於此。';
      edListEl.appendChild(d);
      return;
    }
    for (const ed of edits) {
      const item = document.createElement('div');
      item.className = 'ed-item';
      const head = document.createElement('div');
      head.className = 'ed-head';

      const link = document.createElement('a');
      link.className = 'ed-link';
      link.textContent = ed.sec && ed.n
        ? `第 ${ed.sec} 節第 ${ed.n} 條 · ${ed.fieldLabel || ''}`
        : `${ed.file || '頁面'} · ${ed.fieldLabel || ''}`;
      link.title = '點擊在左側網頁滾動定位到這一條';
      link.addEventListener('click', () => {
        if (ed.cardId) {
          chrome.runtime.sendMessage({
            type: 'PAGE_ACTION',
            action: 'SCROLL_TO_CARD',
            cardId: ed.cardId
          }).catch(() => {});
        }
      });

      const cpBtn = document.createElement('button');
      cpBtn.type = 'button';
      cpBtn.className = 'btn';
      cpBtn.textContent = '複製';
      cpBtn.addEventListener('click', () => copyText(formatEditPrompt(ed), cpBtn));

      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'btn danger';
      rmBtn.textContent = '撤銷';
      rmBtn.addEventListener('click', () => {
        edits = edits.filter(x => x.id !== ed.id);
        chrome.storage.local.set({ [STORE_EDITS]: edits }).catch(() => {});
      });

      head.append(link, cpBtn, rmBtn);

      const diff = document.createElement('div');
      diff.className = 'ed-diff';
      const shortBefore = (ed.before || '').replace(/\s+/g, ' ').slice(0, 72);
      const shortAfter = (ed.after || '').replace(/\s+/g, ' ').slice(0, 96);
      if (ed.kind === 'note') {
        diff.innerHTML = `<span style="color:var(--t3)">[備註 · ${esc(shortBefore.slice(0, 28))}]</span> ${esc(shortAfter)}${ed.after.length > 96 ? '…' : ''}`;
      } else {
        diff.innerHTML = `<del>${esc(shortBefore)}${ed.before.length > 72 ? '…' : ''}</del> → <ins>${esc(shortAfter)}${ed.after.length > 96 ? '…' : ''}</ins>`;
      }

      item.append(head, diff);
      edListEl.appendChild(item);
    }
  }

  function getChosenAnswer() {
    if (ansEl.selectionStart !== ansEl.selectionEnd) {
      const sub = ansEl.value.slice(ansEl.selectionStart, ansEl.selectionEnd).trim();
      if (sub) return sub;
    }
    let v = ansEl.value.trim();
    v = v.replace(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i, '$1').trim();
    const orig = curSelection?.text || '';
    if (v.startsWith('「') && v.endsWith('」') && !orig.startsWith('「') && !v.slice(1, -1).includes('」')) {
      v = v.slice(1, -1).trim();
    }
    return v;
  }

  function askGemini() {
    if (!curSelection || !curSelection.text) {
      msgEl.textContent = '⚠ 請先在左側指南網頁用鼠標高亮選中一段文字';
      return;
    }
    const fullPrompt = buildPromptText();
    activeReqId = 'panel_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    sendBtn.disabled = true;
    candsEl.hidden = true;
    ansEl.value = '';
    msgEl.textContent = '正在向已登入的 Gemini Web 查詢…';
    chrome.runtime.sendMessage({
      type: 'ASK_GEMINI',
      requestId: activeReqId,
      prompt: fullPrompt
    }).catch(err => {
      sendBtn.disabled = false;
      msgEl.textContent = '⚠ 發送失敗：' + String(err.message || err);
    });
  }

  $('open-gm').addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'OPEN_GEMINI_TAB' }).catch(() => {});
  });

  $('chips').addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-k]');
    if (!b) return;
    const k = b.dataset.k;
    if (activePresets.has(k)) activePresets.delete(k);
    else activePresets.add(k);
    syncChipUI();
    promptEl.focus();
  });

  sendBtn.addEventListener('click', askGemini);
  promptEl.addEventListener('keydown', (ev) => {
    if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
      ev.preventDefault();
      askGemini();
    }
  });

  $('rep').addEventListener('click', (ev) => {
    if (!curSelection) return;
    const after = getChosenAnswer();
    if (!after) { ansEl.focus(); return; }
    const btn = ev.currentTarget;
    chrome.runtime.sendMessage({
      type: 'PAGE_ACTION',
      action: 'APPLY_FROM_PANEL',
      kind: 'replace',
      selection: curSelection,
      after,
      prompt: promptEl.value.trim()
    }, () => {
      void chrome.runtime?.lastError;
      curSelection = { ...curSelection, text: after };
      selQuoteEl.textContent = after;
      const prev = btn.textContent;
      btn.textContent = '已替換到頁面 ✓';
      setTimeout(() => { btn.textContent = prev; }, 1200);
    });
  });

  $('pin').addEventListener('click', (ev) => {
    if (!curSelection) return;
    const after = getChosenAnswer();
    if (!after) { ansEl.focus(); return; }
    const btn = ev.currentTarget;
    chrome.runtime.sendMessage({
      type: 'PAGE_ACTION',
      action: 'APPLY_FROM_PANEL',
      kind: 'note',
      selection: curSelection,
      after,
      prompt: promptEl.value.trim()
    }, () => {
      void chrome.runtime?.lastError;
      const prev = btn.textContent;
      btn.textContent = '已釘在條目下 ✓';
      setTimeout(() => { btn.textContent = prev; }, 1200);
    });
  });

  $('cp-one').addEventListener('click', (ev) => {
    if (!curSelection) return;
    const after = getChosenAnswer() || '（請按要求修改）';
    const ctx = curSelection.ctx || {};
    const p = formatEditPrompt({
      kind: after === curSelection.text ? 'note' : 'replace',
      sec: ctx.sec, n: ctx.n, file: ctx.file,
      entryTitle: ctx.entryTitle, fieldLabel: ctx.fieldLabel,
      before: curSelection.text, after
    });
    copyText(p, ev.currentTarget);
  });

  $('cp-all').addEventListener('click', (ev) => {
    if (!edits.length) return;
    copyText(formatAllPrompts(), ev.currentTarget);
  });

  // ---------- Local Mac Save Server & GitHub Push ----------
  const srvDot = $('srv-dot'), srvTxt = $('srv-txt'), srvTip = $('srv-tip');
  const commitIn = $('commit-msg'), autoPushEl = $('auto-push'), saveGhBtn = $('save-gh'), saveLogEl = $('save-log');

  function checkSaveServer() {
    chrome.runtime.sendMessage({ type: 'CHECK_SAVE_SERVER' }, (res) => {
      void chrome.runtime?.lastError;
      if (res && res.ok) {
        srvDot.classList.add('ok');
        srvTxt.textContent = `本地倉庫已連接（分支：${res.branch || 'main'}）`;
        srvTip.hidden = true;
      } else {
        srvDot.classList.remove('ok');
        srvTxt.textContent = '本地保存服務未啟動';
        srvTip.hidden = false;
      }
    });
  }
  $('srv-check').addEventListener('click', checkSaveServer);
  checkSaveServer();

  saveGhBtn.addEventListener('click', () => {
    const repEdits = edits.filter(e => e.kind === 'replace');
    saveLogEl.hidden = false;
    if (!repEdits.length) {
      saveLogEl.className = 'save-log err';
      saveLogEl.textContent = '目前清單中沒有「替換」類改動（備註卡不會直接改動正文）。';
      return;
    }
    saveGhBtn.disabled = true;
    const origBtnTxt = saveGhBtn.textContent;
    saveGhBtn.textContent = '正在寫入 book/*.md 並推送到 GitHub…';
    saveLogEl.className = 'save-log';
    saveLogEl.textContent = '正在執行 git commit / git push…';

    chrome.runtime.sendMessage({
      type: 'SAVE_TO_GITHUB',
      edits: repEdits,
      commitMessage: commitIn.value.trim(),
      push: autoPushEl.checked
    }, (res) => {
      void chrome.runtime?.lastError;
      saveGhBtn.disabled = false;
      saveGhBtn.textContent = origBtnTxt;
      checkSaveServer();

      if (!res || !res.ok) {
        saveLogEl.className = 'save-log err';
        saveLogEl.textContent = '⚠ ' + (res?.error || '保存失敗');
        if (res?.offline) srvTip.hidden = false;
        return;
      }

      // Mark committed IDs first so page-studio keeps the new text visible on the live page!
      const doneIds = new Set(res.appliedIds || []);
      edits = edits.filter(e => !doneIds.has(e.id));
      chrome.storage.local.set({
        hltb_last_committed_ids: [...doneIds],
        [STORE_EDITS]: edits
      }).catch(() => {});
      commitIn.value = '';

      const ghCommitUrl = `https://github.com/dr-data/HowToLiveBetter/commit/${encodeURIComponent(res.commitHash || '')}`;
      if (res.pushError) {
        saveLogEl.className = 'save-log err';
        saveLogEl.innerHTML = `已寫入並本地 commit (<code>${esc(res.commitHash)}</code>)，但 git push 失敗：${esc(res.pushError)}`;
      } else {
        saveLogEl.className = 'save-log';
        saveLogEl.innerHTML = `✓ 已寫入 ${(res.appliedIds || []).length} 處改動到 ${esc((res.files || []).join(', '))}` +
          (res.pushed
            ? `，並推送到 GitHub（<a href="${ghCommitUrl}" target="_blank" rel="noopener">${esc(res.commitHash)}</a>）`
            : `（本地 commit: <code>${esc(res.commitHash)}</code>）`) +
          ((res.skipped && res.skipped.length) ? `<br><span style="color:var(--t3)">跳過 ${res.skipped.length} 項未匹配項目</span>` : '');
      }
    });
  });

  $('dl-md').addEventListener('click', () => {
    if (!edits.length) return;
    const blob = new Blob([formatAllPrompts() + '\n'], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'howtolivebetter-edits-' + new Date().toISOString().slice(0, 10) + '.md';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  $('clear-all').addEventListener('click', () => {
    if (!edits.length) return;
    edits = [];
    chrome.storage.local.set({ [STORE_EDITS]: [] }).catch(() => {});
  });

  chrome.storage.local.get([STORE_EDITS, STORE_SEL], (data) => {
    if (Array.isArray(data[STORE_EDITS])) edits = data[STORE_EDITS];
    if (data[STORE_SEL]) setSelectionState(data[STORE_SEL]);
    renderEditList();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[STORE_EDITS]) {
      edits = Array.isArray(changes[STORE_EDITS].newValue) ? changes[STORE_EDITS].newValue : [];
      renderEditList();
    }
    if (changes[STORE_SEL] && changes[STORE_SEL].newValue) {
      setSelectionState(changes[STORE_SEL].newValue);
    }
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || !msg.type) return;
    if (msg.type === 'SELECTION_SYNC' && msg.selection) {
      setSelectionState(msg.selection);
      return;
    }
    if (msg.type === 'GEMINI_STATUS') {
      msgEl.textContent = msg.message || '正在等待 Gemini Web…';
    } else if (msg.type === 'GEMINI_STREAM') {
      msgEl.textContent = 'Gemini 正在生成回覆…';
      if (msg.text) ansEl.value = msg.text;
    } else if (msg.type === 'GEMINI_DONE') {
      activeReqId = '';
      sendBtn.disabled = false;
      if (msg.text) {
        ansEl.value = msg.text;
        renderCandidates(msg.text);
      }
      msgEl.textContent = '回覆完成（按「替換到左側頁面」自動保留所有欄位與 Markdown 排版）：';
    } else if (msg.type === 'GEMINI_ERROR') {
      activeReqId = '';
      sendBtn.disabled = false;
      msgEl.textContent = '⚠ ' + (msg.error || '查詢失敗');
    }
  });
})();
