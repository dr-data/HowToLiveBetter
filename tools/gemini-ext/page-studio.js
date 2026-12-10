// Self-contained Author Highlight & Gemini Studio injected onto HowToLiveBetter pages.
// Preserves 100% native card layout (.card-h, .badges, .human callout, .rows grid, ul.chunks, ol sources, bold, links, xrefs)
// for single-word edits, single-field Markdown pastes, AND whole-item / multi-field rewrites.
(function () {
  function isHltbSite() {
    if (location.hostname === 'howtolivebetter.shorlol.workers.dev') return true;
    if (location.pathname.includes('HowToLiveBetter')) return true;
    if (document.title && document.title.includes('高性價比人生指南')) return true;
    if (document.getElementById('list') && document.getElementById('f-sec')) return true;
    return false;
  }

  if (!isHltbSite()) return;

  // Notify any older content-script instance (across isolated worlds after extension reload) to self-destruct immediately!
  document.dispatchEvent(new CustomEvent('hltb-studio-supersede'));
  document.getElementById('hltb-gm-studio-host')?.remove();

  const life = new AbortController();
  const sig = { signal: life.signal };
  let dead = false;
  let domObserver = null;
  let selTimer = 0;
  let patchTimer = 0;

  function isExtAlive() {
    try {
      return !dead && typeof chrome !== 'undefined' && !!(chrome.runtime && chrome.runtime.id);
    } catch (_) {
      return false;
    }
  }

  function teardown() {
    if (dead) return;
    dead = true;
    clearTimeout(selTimer);
    clearTimeout(patchTimer);
    try { life.abort(); } catch (_) {}
    try { if (domObserver) domObserver.disconnect(); } catch (_) {}
    try { if (host && host.isConnected) host.remove(); } catch (_) {}
    try { if (pageStyle && pageStyle.isConnected) pageStyle.remove(); } catch (_) {}
  }

  document.addEventListener('hltb-studio-supersede', teardown, sig);

  function safeSend(payload, cb) {
    if (!isExtAlive()) { teardown(); return; }
    try {
      if (typeof cb === 'function') {
        chrome.runtime.sendMessage(payload, (res) => {
          void chrome.runtime?.lastError;
          if (!isExtAlive()) { teardown(); return; }
          cb(res);
        });
      } else {
        const p = chrome.runtime.sendMessage(payload);
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch (_) {
      teardown();
    }
  }

  function safeStorageSet(obj) {
    if (!isExtAlive()) { teardown(); return; }
    try {
      const p = chrome.storage.local.set(obj);
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (_) {
      teardown();
    }
  }

  function safeStorageGet(keys, cb) {
    if (!isExtAlive()) { teardown(); return; }
    try {
      chrome.storage.local.get(keys, (data) => {
        void chrome.runtime?.lastError;
        if (!isExtAlive()) { teardown(); return; }
        cb(data || {});
      });
    } catch (_) {
      teardown();
    }
  }

  const STORE_EDITS = 'hltb_edits_v2';
  const STORE_PAUSED = 'hltb_studio_paused';
  const REPO_BLOB = 'https://github.com/dr-data/HowToLiveBetter/blob/main/';
  const SEC_FILE = new Map();       // '1' -> 'book/01-不要早死.md'
  const RAW_ENTRIES = new Map();    // '1-4' -> { title, cost, human, gain, grade, src, note }
  const LOADED_SECS = new Set();
  const ORIG_HTML = new WeakMap();

  const FIELD_SLOTS = [
    { key: 'title', sel: '.card-h .t', legacySel: '.t', label: '標題', mdPrefix: '### ' },
    { key: 'human', sel: '.human', legacySel: '.human', label: '簡單講', mdPrefix: '- 簡單講：' },
    { key: 'cost', sel: '.v.cost', legacySel: '.cost', label: '成本', mdPrefix: '- 成本：' },
    { key: 'gain', sel: '.v.gain', legacySel: '.gain', label: '收益', mdPrefix: '- 收益：' },
    { key: 'note', sel: '.v.note', legacySel: '.note', label: '備註', mdPrefix: '- 備註：' },
    { key: 'src', sel: '.src .body', legacySel: '.src', label: '來源', mdPrefix: '- 來源：' }
  ];
  const SLOT_BY_KEY = Object.fromEntries(FIELD_SLOTS.map(s => [s.key, s]));
  const SLOT_BY_SEL = Object.fromEntries([
    ...FIELD_SLOTS.map(s => [s.sel, s]),
    ...FIELD_SLOTS.map(s => [s.legacySel, s])
  ]);

  const PRESETS = {
    hk: '請將選中內容改寫為地道、自然的香港繁體中文用語，所有數字與核心意思保持不變。只輸出替換後的內容，不要多餘解釋。',
    short: '請將選中內容精簡改寫得更通順直白，保留所有數字、範圍和條件。只輸出替換後的內容，不要多餘解釋。',
    words: '請針對選中內容提供 3 個更準確自然的香港繁體替換詞或句式（每行一個，格式：1. 替換文字 —— 簡短說明）。',
    law: '請核查這段內容在香港本地對應的法例、政府部門做法或官方數據與出處，並給出具體修改建議。',
    check: '請檢查選中內容是否有邏輯、數據或表述問題，並指出具體該怎麼改。'
  };

  let edits = [];
  let paused = false;
  let curSel = null;
  let activeReqId = '';
  let isPatchingDom = false;
  let editingExistingId = null;
  const activePresets = new Set();

  // ---------- 1. Raw Book Markdown Loader (for lossless links & bolding) ----------
  async function loadSecFiles() {
    try {
      const res = await fetch('README.md', { cache: 'force-cache' });
      if (!res.ok) return;
      const md = await res.text();
      for (const m of md.matchAll(/\]\((book\/0*(\d+)-[^)]+\.md)\)/g)) {
        SEC_FILE.set(String(Number(m[2])), m[1]);
      }
    } catch (_) {}
  }
  loadSecFiles();

  async function ensureRawSectionLoaded(sec) {
    if (!sec || LOADED_SECS.has(sec)) return;
    if (!SEC_FILE.size) await loadSecFiles();
    const file = SEC_FILE.get(String(sec));
    if (!file) return;
    LOADED_SECS.add(sec);
    try {
      const res = await fetch(file, { cache: 'force-cache' });
      if (!res.ok) return;
      const md = await res.text();
      let cur = null;
      for (const raw of md.split(/\r?\n/)) {
        const line = raw.trimEnd();
        let m;
        if ((m = /^### (\d+)\. (.+)$/.exec(line))) {
          cur = { n: m[1], title: m[2].trim(), cost: '', human: '', gain: '', grade: '', src: '', note: '' };
          RAW_ENTRIES.set(`${sec}-${cur.n}`, cur);
          continue;
        }
        if (!cur) continue;
        if (/^#{1,2} /.test(line)) { cur = null; continue; }
        if ((m = /^- 成本：(.*)$/.exec(line))) cur.cost = m[1];
        else if ((m = /^- (?:說人話|簡單講)：(.*)$/.exec(line))) cur.human = m[1];
        else if ((m = /^- 收益：(.*)$/.exec(line))) cur.gain = m[1];
        else if ((m = /^- 證據等級：\s*([ABC])/.exec(line))) cur.grade = m[1];
        else if ((m = /^- 來源：(.*)$/.exec(line))) cur.src = m[1];
        else if ((m = /^- 備註：(.*)$/.exec(line))) cur.note = m[1];
      }
    } catch (_) {}
  }

  // ---------- 2. Native Website Markdown Renderer (1:1 match with index.html) ----------
  const URL_RE = /<?(https?:\/\/[A-Za-z0-9\-._~:\/?#\[\]@!$&'()*+,=%]+)>?/g;
  const MD_LINK_RE = /\[([^\]\n]+)\]\(([^)\s]+)\)/;
  const BOLD_RE = /\*\*((?:\\\*|[^*\n])+)\*\*/;
  const LINK_RE = new RegExp([MD_LINK_RE.source, URL_RE.source, BOLD_RE.source].join('|'), 'g');
  const NUMS_PAT = '[\\d、]+(?:\\s*到\\s*\\d+)?';
  const XREF_RE = new RegExp(`第\\s*(\\d+)\\s*節第\\s*(${NUMS_PAT})\\s*條|本節第\\s*(${NUMS_PAT})\\s*條|第\\s*(${NUMS_PAT})\\s*條|第\\s*([\\d、]+)\\s*節`, 'g');

  function unescMd(s) { return s.replace(/\\([*_])/g, '$1'); }
  function trimUrl(u) {
    let t = '';
    for (;;) {
      const ch = u.slice(-1);
      const unbalanced = ch === ')' && (u.split('(').length < u.split(')').length);
      if (!/[）。,，]/.test(ch) && !unbalanced) break;
      t = ch + t;
      u = u.slice(0, -1);
    }
    return [u, t];
  }
  function hrefOf(p) {
    if (/^(https?:|mailto:|#)/.test(p)) return p;
    return REPO_BLOB + p.replace(/^(\.\.?\/)+/, '').split('/').map(encodeURIComponent).join('/');
  }
  function mkLink(href, text) {
    const a = document.createElement('a');
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = text;
    return a;
  }
  function resolveXrefKeys(sec, spec) {
    const ns = [];
    for (const part of String(spec).split('、')) {
      const r = /^\s*(\d+)\s*到\s*(\d+)\s*$/.exec(part);
      if (r) {
        const a = +r[1], b = +r[2];
        if (b >= a && b - a <= 40) for (let i = a; i <= b; i++) ns.push(i);
        continue;
      }
      const n = part.trim();
      if (n) ns.push(n);
    }
    return ns.map(n => `${sec}-${n}`).filter(k => !!document.getElementById(`e-${k}`));
  }
  function appendTextWithXrefs(el, s, curSec) {
    XREF_RE.lastIndex = 0;
    let m, last = 0, any = false;
    while ((m = XREF_RE.exec(s))) {
      const keys = m[5] != null
        ? String(m[5]).split('、').map(x => x.trim()).filter(x => !!document.getElementById(`sec-${x}`)).map(x => 's' + x)
        : resolveXrefKeys(m[1] ?? curSec, m[2] ?? m[3] ?? m[4] ?? '');
      if (!keys.length) continue;
      if (m.index > last) el.appendChild(document.createTextNode(s.slice(last, m.index)));
      const span = document.createElement('span');
      span.className = 'xref';
      span.tabIndex = 0;
      span.dataset.keys = keys.join(',');
      span.textContent = m[0];
      el.appendChild(span);
      last = m.index + m[0].length;
      any = true;
    }
    if (!any) {
      el.appendChild(document.createTextNode(s));
      return;
    }
    if (last < s.length) el.appendChild(document.createTextNode(s.slice(last)));
  }

  function renderMdText(el, text, curSec = '', urlsLast = false) {
    el.textContent = '';
    if (!text) return;
    const held = [];
    let justHeld = false;
    let last = 0;
    LINK_RE.lastIndex = 0;
    let m;
    const pushText = (s) => {
      if (!s) return;
      if (justHeld && /^[\s、,，]+$/.test(s)) return;
      justHeld = false;
      appendTextWithXrefs(el, unescMd(s), curSec);
    };
    while ((m = LINK_RE.exec(text))) {
      pushText(text.slice(last, m.index));
      last = m.index + m[0].length;
      if (m[4] !== undefined) {
        const b = document.createElement('strong');
        b.textContent = unescMd(m[4]);
        el.appendChild(b);
        justHeld = false;
        continue;
      }
      if (m[3]) {
        const [u, tail] = trimUrl(m[3]);
        const a = mkLink(u, u.replace(/^https?:\/\//, '').replace(/\/$/, ''));
        a.className = 'url';
        if (urlsLast) { held.push(a); justHeld = true; } else el.appendChild(a);
        pushText(tail);
        continue;
      }
      el.appendChild(mkLink(hrefOf(m[2]), m[1]));
      justHeld = false;
    }
    pushText(text.slice(last));
    for (const a of held) el.appendChild(a);
  }

  // Exact splitGain & splitSrc rules from index.html
  const GAIN_MIN_LEN = 300, GAIN_MIN_CHUNK = 25;
  const GAIN_TOPIC_START = [
    /^[^，。「」《》：；（）的]{1,12}看(《|[^，。「」的]{0,10}(?:法|條例|規例)[：「（第])/,
    /^《[^》]{2,40}》/,
    /^(?!該|本|此|這|同|上述|但|而|所以|因此|並且|也)[一-龥]{1,12}(?:法|條例|規例)(第[一二三四五六七八九十百零\dA-Z]+條|「)/,
    /^(另一|另有一|還有一|再一|又一)(項|篇)/,
    /^(國內|國外|國內外|本地|香港|海外)也有/,
    /^案例[一二三四五六七八九十]/,
    /^(同一天|同一試驗|同一指南|同一指引|同一研究)/,
    /^(美國|英國|歐洲|世界衞生組織|世界衛生組織|WHO|香港|中國)[^，。]{0,20}(指南|指引|共識|建議|學會)/,
    /^(先說|再說|最後說|先看|再看|最後看)/,
    /^一(項|篇)[^，。]{0,20}(試驗|研究|綜述|分析|調查)/,
    /^(芬蘭|北歐|英國|美國|日本|韓國|瑞典|丹麥|挪威|德國|法國|澳大利亞|澳洲|加拿大|荷蘭|台灣|香港|上海|北京)[^，。]{0,25}(研究|數據庫|資料庫|試驗|隊列|調查)/
  ];
  function splitGain(text) {
    if (!text || text.length < GAIN_MIN_LEN) return [text];
    // If user explicitly separated paragraphs with newlines, split on newlines too
    if (text.includes('\n')) {
      const nlParts = text.split(/\n+/).map(s => s.trim()).filter(Boolean);
      if (nlParts.length >= 2) return nlParts;
    }
    const sentences = [];
    let buf = '', depth = 0;
    for (const c of text) {
      if ('「『《（'.includes(c)) depth++;
      else if ('」』》）'.includes(c)) depth = Math.max(0, depth - 1);
      buf += c;
      if (c === '。' && depth === 0) { sentences.push(buf); buf = ''; }
    }
    if (buf) sentences.push(buf);
    const chunks = [];
    for (const s of sentences) {
      if (chunks.length && GAIN_TOPIC_START.some(re => re.test(s))) chunks.push(s);
      else if (chunks.length) chunks[chunks.length - 1] += s;
      else chunks.push(s);
    }
    const out = [];
    for (const c of chunks) {
      if (out.length && c.length < GAIN_MIN_CHUNK) out[out.length - 1] += c;
      else out.push(c);
    }
    if (out.length > 1 && out[0].length < GAIN_MIN_CHUNK) out.splice(0, 2, out[0] + out[1]);
    return out;
  }

  const SRC_OPEN = '「『（', SRC_CLOSE = '」』）';
  function splitSrc(text) {
    const parts = [];
    let buf = '', depth = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (SRC_OPEN.includes(c)) depth++;
      if (SRC_CLOSE.includes(c)) depth = Math.max(0, depth - 1);
      const semi = c === '；' || (c === ';' && /\s/.test(text[i - 1] || '') && /\s/.test(text[i + 1] || ''));
      if (semi && depth === 0) { parts.push(buf); buf = ''; continue; }
      buf += c;
    }
    parts.push(buf);
    return parts.map(s => s.trim()).filter(Boolean);
  }

  function renderMdGain(el, text, curSec = '') {
    const parts = splitGain(text);
    if (parts.length < 2) {
      renderMdText(el, text, curSec);
      return;
    }
    el.textContent = '';
    const ul = document.createElement('ul');
    ul.className = 'chunks';
    for (const p of parts) {
      const li = document.createElement('li');
      renderMdText(li, p.replace(/^[-*•]\s+/, ''), curSec);
      ul.appendChild(li);
    }
    el.appendChild(ul);
  }

  function renderMdSrc(el, text, curSec = '', cntEl = null) {
    el.textContent = '';
    const parts = splitSrc(text);
    if (parts.length < 2) {
      renderMdText(el, text, curSec, true);
    } else {
      const ol = document.createElement('ol');
      for (const p of parts) {
        const li = document.createElement('li');
        renderMdText(li, p, curSec, true);
        ol.appendChild(li);
      }
      el.appendChild(ol);
    }
    if (cntEl) cntEl.textContent = parts.length > 1 ? ` · ${parts.length} 條` : '';
  }

  // ---------- 3. Smart Structured Multi-Field Entry Parser ----------
  // Parses:
  // A) Book Markdown (### 4. Title / - 成本：... / - 簡單講：... / - 收益：... / - 備註：... / - 來源：...)
  // B) Gemini Markdown bullets (- **成本**：... / **簡單講：** ...)
  // C) Browser-flattened card text (<Title> 性價比 高 證據 C 級 ... <Human> 成本 <Cost> 收益 <Gain> 備註 <Note>)
  function parseStructuredFields(rawText) {
    if (!rawText || typeof rawText !== 'string') return null;
    const text = rawText.trim();
    if (!text) return null;

    // Pass 1: Line-by-line Markdown / labeled fields
    const out = {};
    let curKey = '';
    const lines = text.split(/\r?\n/);
    for (const rawLine of lines) {
      const ln = rawLine.trim();
      if (!ln || /^<!--[\s\S]*-->$/.test(ln) || /^```/.test(ln)) continue;

      let m;
      // Heading: ### 4. Title OR ### 標題：Title OR ### Title
      if ((m = /^#{1,4}\s*(?:\d+\.\s*)?(?:標題\s*[：:]\s*)?(.+)$/.exec(ln))) {
        out.title = m[1].replace(/^\*\*(.+)\*\*$/, '$1').trim();
        curKey = 'title';
        continue;
      }
      // Labeled field: - 成本：... OR - **簡單講**：... OR 收益：...
      if ((m = /^(?:[-*•]\s*)?(?:\*\*)?(標題|建議|簡單講|說人話|成本|收益|證據等級|來源|備註)(?:\*\*)?\s*[：:]\s*(.*)$/.exec(ln))) {
        const label = m[1];
        const body = m[2].trim();
        const keyMap = {
          '標題': 'title',
          '建議': 'title',
          '簡單講': 'human',
          '說人話': 'human',
          '成本': 'cost',
          '收益': 'gain',
          '證據等級': 'grade',
          '來源': 'src',
          '備註': 'note'
        };
        curKey = keyMap[label] || '';
        if (curKey) out[curKey] = body;
        continue;
      }
      if (curKey && curKey !== 'grade' && curKey !== 'title') {
        out[curKey] = out[curKey] ? (out[curKey] + '\n' + ln) : ln;
      }
    }

    const foundKeys = Object.keys(out).filter(k => k !== 'grade' && out[k]);
    if (foundKeys.length >= 2) return out;

    // Pass 2: Flattened webpage card text (e.g. "<Title> 性價比 高 證據 C 級 ... <Human> 成本 <Cost> 收益 <Gain> 備註 <Note>")
    const flatBadgeRe = /^(?:\d+\s+)?([\s\S]+?)\s*性價比\s*(?:極高|高|一般)\s+證據\s*([ABC])\s*級(?:\s+(?:換壽命|換錢|換時間精力|換人身自由|不花錢|花少量錢|花不少錢|順手|花幾小時|每天佔時間|不用毅力|要一點毅力|要很多毅力|適用：[^\s]+|爭議|含待核實|✎\s*已改(?:\s*\d+)?|\d+\s*月\s*\d+\s*日(?:新增|改過)))*\s+([\s\S]+)$/;
    let rest = text;
    const flatOut = {};
    const bm = flatBadgeRe.exec(text);
    if (bm) {
      flatOut.title = bm[1].replace(/\s*#\s*$/, '').trim();
      flatOut.grade = bm[2];
      rest = bm[3].trim();
    }

    // Look for inline field boundaries: "。成本 ...", " 收益 ...", " 備註 ...", " 來源 ..."
    const tokenRe = /(?<=^|[\n\r\s。！？])(成本|收益|備註|來源(?:\s*·\s*\d+\s*條)?)(?:\s*([：:])\s*|\s+)/g;
    const hits = [];
    let tm;
    while ((tm = tokenRe.exec(rest))) {
      const rawLbl = tm[1].startsWith('來源') ? '來源' : tm[1];
      // Guard against matching ordinary prose without sentence end or colon (e.g. "降低 成本")
      const prevChar = tm.index > 0 ? rest[tm.index - 1] : '。';
      const prev2 = tm.index > 1 ? rest[tm.index - 2] : '。';
      const hasColon = !!tm[2];
      if (!hasColon && tm.index > 0 && !/[。！？\n\r\t]/.test(prevChar) && !/[。！？\n\r\t]/.test(prev2)) {
        continue;
      }
      hits.push({
        label: rawLbl,
        tokenStart: tm.index,
        bodyStart: tm.index + tm[0].length
      });
    }

    if (hits.length >= 2 || (bm && hits.length >= 1)) {
      const lead = rest.slice(0, hits[0].tokenStart).trim();
      if (lead) {
        if (flatOut.title) flatOut.human = lead;
        else flatOut.human = lead;
      }
      const kMap = { '成本': 'cost', '收益': 'gain', '備註': 'note', '來源': 'src' };
      for (let i = 0; i < hits.length; i++) {
        const end = i + 1 < hits.length ? hits[i + 1].tokenStart : rest.length;
        const val = rest.slice(hits[i].bodyStart, end).trim();
        const k = kMap[hits[i].label];
        if (k && val) flatOut[k] = val;
      }
      if (Object.keys(flatOut).filter(k => k !== 'grade' && flatOut[k]).length >= 2) {
        return flatOut;
      }
    }

    return null;
  }

  // Render a single parsed field into its exact native .card slot
  function renderFieldSlot(cardEl, sec, fieldKey, value, editId = '') {
    const slot = SLOT_BY_KEY[fieldKey];
    if (!slot) return;
    const targetEl = cardEl.querySelector(slot.sel);
    if (!targetEl) return;

    if (!ORIG_HTML.has(targetEl)) {
      ORIG_HTML.set(targetEl, targetEl.innerHTML);
    }

    if (fieldKey === 'human') {
      targetEl.hidden = !value;
    }
    if (fieldKey === 'gain' || fieldKey === 'note') {
      renderMdGain(targetEl, value, sec);
    } else if (fieldKey === 'src') {
      const cntEl = cardEl.querySelector('.src summary .cnt');
      renderMdSrc(targetEl, value, sec, cntEl);
    } else {
      renderMdText(targetEl, value, sec);
    }

    targetEl.dataset.hltbPatched = '1';
    if (editId) {
      targetEl.dataset.hltbEditId = editId;
      targetEl.classList.add('hltb-field-edited');
    }
  }

  // ---------- 4. Page Styles & Isolated Shadow DOM ----------
  const pageStyle = document.createElement('style');
  pageStyle.textContent = `
    mark.hltb-gm-edited {
      background: rgba(16, 185, 129, 0.18) !important;
      color: inherit !important;
      border-bottom: 2px solid #10b981 !important;
      padding: 0 2px !important;
      border-radius: 3px !important;
      cursor: pointer !important;
    }
    mark.hltb-gm-edited:hover {
      background: rgba(16, 185, 129, 0.32) !important;
    }
    /* Whole-field / structured-item edit indicator: preserves 100% native typography & layout */
    .hltb-field-edited {
      position: relative;
      box-shadow: -3px 0 0 0 rgba(16, 185, 129, 0.7);
      padding-left: 8px;
      border-radius: 2px;
      transition: background .2s;
    }
    p.human.hltb-field-edited {
      border-left-color: #10b981 !important;
      box-shadow: none;
      padding-left: 14px;
    }
    h3.t.hltb-field-edited {
      box-shadow: none;
      padding-left: 0;
      text-decoration: underline;
      text-decoration-color: rgba(16, 185, 129, 0.6);
      text-underline-offset: 4px;
    }
    .badge.hltb-gm-badge {
      background: rgba(16, 185, 129, 0.16) !important;
      color: #10b981 !important;
      cursor: pointer;
    }
    .hltb-gm-notes {
      margin-top: 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .hltb-gm-pin {
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid rgba(92, 115, 231, 0.55);
      background: var(--bg-elv, #fff);
      font-size: 13px;
      line-height: 1.65;
    }
    .hltb-gm-pin-h {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 4px;
      font-size: 12px;
      color: var(--t3, #888);
    }
    .hltb-gm-pin-h b {
      color: var(--brand-1, #3451b2);
      font-weight: 600;
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .hltb-gm-pin-h button {
      font: inherit;
      font-size: 11.5px;
      color: var(--t2, #555);
      padding: 1px 8px;
      border: 1px solid var(--divider, #ddd);
      border-radius: 5px;
      background: var(--bg-soft, #f6f6f7);
      cursor: pointer;
    }
    .hltb-gm-pin-h button:hover {
      border-color: var(--brand-1, #3451b2);
      color: var(--brand-1, #3451b2);
    }
    .hltb-gm-pin-b {
      white-space: pre-wrap;
      word-break: break-word;
      color: var(--t1, #222);
    }
  `;
  document.head.appendChild(pageStyle);

  const host = document.createElement('div');
  host.id = 'hltb-gm-studio-host';
  document.body.appendChild(host);
  const shadow = host.attachShadow({ mode: 'open' });

  shadow.innerHTML = `
    <style>
      :host { all: initial; }
      * { box-sizing: border-box; font-family: "Inter", -apple-system, BlinkMacSystemFont, "PingFang HK", "PingFang SC", "Microsoft JhengHei", sans-serif; }
      [hidden] { display: none !important; }

      .bar {
        position: fixed;
        z-index: 2147483645;
        display: inline-flex;
        align-items: center;
        gap: 3px;
        padding: 4px;
        border-radius: 999px;
        background: #1e2028;
        color: #f4f5f8;
        box-shadow: 0 10px 28px rgba(0,0,0,.32), 0 0 0 1px rgba(255,255,255,.12);
        user-select: none;
      }
      .bar button {
        border: 0;
        background: transparent;
        color: #e5e7ef;
        font-size: 12px;
        font-weight: 500;
        padding: 5px 10px;
        border-radius: 999px;
        cursor: pointer;
        white-space: nowrap;
        transition: background .15s, color .15s;
      }
      .bar button:hover { background: rgba(255,255,255,.14); color: #fff; }
      .bar button.pri {
        background: linear-gradient(135deg, #4f6ef7, #3451b2);
        color: #fff;
        font-weight: 600;
      }
      .bar button.pri:hover { filter: brightness(1.1); }
      .bar i { width: 1px; height: 14px; background: rgba(255,255,255,.16); margin: 0 1px; }

      .pop {
        position: fixed;
        z-index: 2147483646;
        width: min(480px, calc(100vw - 20px));
        max-height: calc(100vh - 24px);
        display: flex;
        flex-direction: column;
        background: #1e2028;
        color: #eceef4;
        border: 1px solid rgba(255,255,255,.14);
        border-radius: 14px;
        box-shadow: 0 18px 48px rgba(0,0,0,.42);
        font-size: 13px;
        line-height: 1.55;
        overflow: hidden;
      }
      .ph {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 9px 12px;
        background: #16181f;
        border-bottom: 1px solid rgba(255,255,255,.1);
        cursor: move;
        user-select: none;
      }
      .ph b {
        flex: 1;
        min-width: 0;
        font-size: 12.5px;
        font-weight: 600;
        color: #a8b5ff;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .pbtn {
        border: 1px solid rgba(255,255,255,.14);
        background: rgba(255,255,255,.06);
        color: #d4d8e8;
        border-radius: 6px;
        padding: 3px 8px;
        font-size: 11.5px;
        cursor: pointer;
        white-space: nowrap;
      }
      .pbtn:hover { border-color: #7c93ff; color: #fff; background: rgba(124,147,255,.16); }
      .px {
        border: 0;
        background: transparent;
        color: #9aa0b4;
        width: 24px;
        height: 24px;
        border-radius: 6px;
        cursor: pointer;
        font-size: 14px;
      }
      .px:hover { background: rgba(255,255,255,.1); color: #fff; }
      .pb {
        padding: 12px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 9px;
      }
      .quote {
        padding: 7px 10px;
        border-left: 3px solid #5c73e7;
        background: rgba(255,255,255,.05);
        border-radius: 0 7px 7px 0;
        font-size: 12px;
        color: #cfd4e6;
        max-height: 92px;
        overflow-y: auto;
        white-space: pre-wrap;
        word-break: break-word;
      }
      .chips { display: flex; flex-wrap: wrap; gap: 5px; }
      .chip {
        border: 1px solid rgba(255,255,255,.13);
        background: rgba(255,255,255,.05);
        color: #cfd4e6;
        border-radius: 999px;
        padding: 3px 10px;
        font-size: 11.5px;
        cursor: pointer;
        transition: all .15s;
      }
      .chip:hover { border-color: #7c93ff; color: #fff; background: rgba(124,147,255,.18); }
      .chip.on {
        border-color: #6ee7b7;
        background: rgba(16,185,129,.22);
        color: #a7f3d0;
        font-weight: 600;
      }
      textarea {
        width: 100%;
        resize: vertical;
        padding: 8px 10px;
        border-radius: 8px;
        border: 1px solid rgba(255,255,255,.15);
        background: #14161c;
        color: #f3f4f8;
        font-size: 13px;
        line-height: 1.55;
      }
      textarea:focus { outline: none; border-color: #6e85ff; }
      .row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
      .chk { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: #aeb4c8; cursor: pointer; user-select: none; }
      .chk input { accent-color: #5c73e7; margin: 0; }
      .send {
        border: 0;
        padding: 6px 14px;
        border-radius: 8px;
        background: linear-gradient(135deg, #4f6ef7, #3451b2);
        color: #fff;
        font-weight: 600;
        font-size: 12.5px;
        cursor: pointer;
      }
      .send:hover { filter: brightness(1.08); }
      .send:disabled { opacity: .5; cursor: not-allowed; }
      .status { font-size: 12px; color: #9aa2ba; display: flex; align-items: center; justify-content: space-between; gap: 6px; }
      .cands { display: flex; flex-direction: column; gap: 4px; }
      .cand {
        text-align: left;
        border: 1px solid rgba(16,185,129,.35);
        background: rgba(16,185,129,.1);
        color: #c8f5e0;
        border-radius: 7px;
        padding: 5px 9px;
        font-size: 12px;
        cursor: pointer;
        line-height: 1.45;
      }
      .cand:hover { background: rgba(16,185,129,.22); color: #fff; }
      .acts { display: flex; flex-wrap: wrap; gap: 6px; }
      .act-rep {
        border: 1px solid #10b981;
        background: rgba(16,185,129,.2);
        color: #6ee7b7;
        font-weight: 600;
        border-radius: 7px;
        padding: 5px 12px;
        font-size: 12.5px;
        cursor: pointer;
      }
      .act-rep:hover { background: rgba(16,185,129,.32); color: #fff; }
      .act-del {
        border: 1px solid rgba(244,63,94,.45);
        background: rgba(244,63,94,.14);
        color: #fda4af;
        border-radius: 7px;
        padding: 5px 10px;
        font-size: 12px;
        cursor: pointer;
      }
      .act-del:hover { background: rgba(244,63,94,.28); color: #fff; }

      .dock {
        position: fixed;
        right: 16px;
        bottom: 16px;
        z-index: 2147483644;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 6px 12px;
        border-radius: 999px;
        background: #1e2028;
        color: #e8ebf4;
        border: 1px solid rgba(124,147,255,.45);
        box-shadow: 0 6px 22px rgba(0,0,0,.28);
        font-size: 12px;
        user-select: none;
      }
      .dock button {
        border: 0;
        background: transparent;
        color: inherit;
        font: inherit;
        cursor: pointer;
        padding: 1px 4px;
        border-radius: 5px;
      }
      .dock button:hover { color: #a8b5ff; background: rgba(255,255,255,.08); }
      .dock .main { color: #a8b5ff; font-weight: 600; }
      .dock .sep { color: rgba(255,255,255,.2); }
      .dock.mini { padding: 6px 9px; opacity: .72; }
      .dock.mini:hover { opacity: 1; }
    </style>

    <div class="bar" id="bar" hidden>
      <button type="button" class="pri" data-act="open">✦ 問 Gemini</button>
      <i></i>
      <button type="button" data-act="hk" title="一鍵用 Gemini 改寫為地道香港繁體中文">🇭🇰 港式改寫</button>
      <button type="button" data-act="short" title="一鍵精簡句子（保留數字）">✂️ 精簡</button>
      <button type="button" data-act="law" title="核查香港對應法例、部門與官方數據">🔍 查香港資料</button>
      <i></i>
      <button type="button" data-act="direct" title="不用等 AI，直接修改選中文字或貼上 Markdown">✎ 直接改</button>
    </div>

    <div class="pop" id="pop" hidden>
      <div class="ph" id="drag">
        <b id="ctx">Ask Gemini</b>
        <button type="button" class="pbtn" id="open-side" title="在瀏覽器右側開啟固定改稿台">側邊欄</button>
        <button type="button" class="pbtn" id="open-gm" title="切換到 Gemini Web 標籤頁">Gemini 頁</button>
        <button type="button" class="px" id="close" aria-label="關閉">✕</button>
      </div>
      <div class="pb">
        <div class="quote" id="quote"></div>
        <div class="chips" id="chips">
          <button type="button" class="chip" data-k="hk">🇭🇰 改港式用語</button>
          <button type="button" class="chip" data-k="short">✂️ 精簡改寫</button>
          <button type="button" class="chip" data-k="words">🔄 3 個換詞建議</button>
          <button type="button" class="chip" data-k="law">🔍 查香港法例/數據</button>
          <button type="button" class="chip" data-k="check">🧐 挑錯審校</button>
        </div>
        <textarea id="prompt" rows="2" placeholder="可點選上方一個或多個需求標籤，並在此補充具體改字指令（⌘/Ctrl+Enter 發送）…"></textarea>
        <div class="row">
          <label class="chk"><input type="checkbox" id="with-ctx" checked> 附帶本條全文背景</label>
          <button type="button" class="send" id="send">✦ 詢問 Gemini</button>
        </div>
        <div class="status">
          <span id="msg">支持直接貼上整條 Markdown（### 標題 / - 成本：/ - 簡單講：…），自動保留網頁排版：</span>
        </div>
        <div class="cands" id="cands" hidden></div>
        <textarea id="ans" rows="5" placeholder="Gemini 的回覆會實時顯示在這裡（支持 **粗體**、[連結](url)、整條 Markdown 結構化替換）…"></textarea>
        <div class="acts">
          <button type="button" class="act-rep" id="rep">替換到頁面</button>
          <button type="button" class="pbtn" id="pin">釘在條目下</button>
          <button type="button" class="pbtn" id="cp-p">複製改動 Prompt</button>
          <button type="button" class="pbtn" id="cp-a">複製回覆</button>
          <button type="button" class="act-del" id="undo-cur" hidden>撤銷此處改動</button>
        </div>
      </div>
    </div>

    <div class="dock" id="dock">
      <button type="button" class="main" id="dock-side" title="打開右側固定改稿台與改動清單">✦ Gemini 改稿 · <span id="dock-cnt">0</span> 處</button>
      <span class="sep" id="s0">|</span>
      <button type="button" id="dock-push" title="一鍵寫入本地 book/*.md 並 git push 到 GitHub" style="color:#6ee7b7;font-weight:600">⬆ 推送 GitHub</button>
      <span class="sep" id="s1">|</span>
      <button type="button" id="dock-cp" title="一鍵複製全部已改項目的 Prompt">複製 Prompt</button>
      <span class="sep" id="s2">|</span>
      <button type="button" id="dock-pause" title="暫停/恢復劃詞按鈕（快捷鍵 Alt+Shift+E）">暫停</button>
    </div>
  `;

  const $ = (id) => shadow.getElementById(id);
  const barEl = $('bar'), popEl = $('pop'), dockEl = $('dock');
  const ctxEl = $('ctx'), quoteEl = $('quote'), promptEl = $('prompt'), withCtxEl = $('with-ctx');
  const sendBtn = $('send'), msgEl = $('msg'), ansEl = $('ans'), candsEl = $('cands'), undoCurBtn = $('undo-cur');
  const dockCnt = $('dock-cnt'), dockPause = $('dock-pause'), dockCp = $('dock-cp'), dockPush = $('dock-push'), s0 = $('s0'), s1 = $('s1'), s2 = $('s2');

  function updateDockUI() {
    dockCnt.textContent = String(edits.length);
    dockEl.classList.toggle('mini', paused);
    dockPush.hidden = paused;
    dockCp.hidden = paused;
    s0.hidden = paused;
    s1.hidden = paused;
    s2.hidden = paused;
    dockPause.textContent = paused ? '開啟劃詞' : '暫停';
    if (paused) {
      barEl.hidden = true;
      popEl.hidden = true;
    }
  }

  function saveEdits() {
    safeStorageSet({ [STORE_EDITS]: edits });
    dockCnt.textContent = String(edits.length);
  }

  function formatEditPrompt(ed) {
    const filePart = ed.file || (ed.sec ? `book/${String(ed.sec).padStart(2, '0')}-*.md` : '頁面');
    const loc = ed.sec && ed.n
      ? `${filePart} 第 ${ed.sec} 節第 ${ed.n} 條「${ed.entryTitle || ''}」${ed.fieldLabel ? '（' + ed.fieldLabel + '）' : ''}`
      : `${filePart}${ed.fieldLabel ? '（' + ed.fieldLabel + '）' : ''}`;
    if (ed.kind === 'note') {
      return `請參考以下意見修改 ${loc}（針對「${ed.before}」）：\n${ed.after}`;
    }
    const parsed = parseStructuredFields(ed.after);
    if (parsed) {
      const lines = [];
      if (parsed.title) lines.push(`### ${ed.n ? ed.n + '. ' : ''}${parsed.title}`);
      if (parsed.cost) lines.push(`- 成本：${parsed.cost}`);
      if (parsed.human) lines.push(`- 簡單講：${parsed.human}`);
      if (parsed.gain) lines.push(`- 收益：${parsed.gain}`);
      if (parsed.grade) lines.push(`- 證據等級：${parsed.grade}`);
      if (parsed.src) lines.push(`- 來源：${parsed.src}`);
      if (parsed.note) lines.push(`- 備註：${parsed.note}`);
      return `請將 ${filePart} 第 ${ed.sec} 節第 ${ed.n} 條對應欄位更新為：\n${lines.join('\n')}`;
    }
    return `請修改 ${loc}：\n將：「${ed.before}」\n改為：「${ed.after}」`;
  }

  function formatAllPrompts() {
    if (!edits.length) return '';
    return '請按以下清單逐項修改對應的 Markdown 源文件（未提及的部分保持原文與格式不變）：\n\n' +
      edits.map((ed, i) => `${i + 1}. ${formatEditPrompt(ed)}`).join('\n\n');
  }

  async function copyText(text, btn, okText = '已複製 ✓') {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    if (btn) {
      const old = btn.textContent;
      btn.textContent = okText;
      setTimeout(() => { btn.textContent = old; }, 1300);
    }
  }

  // Cross-node Range finder strictly inside a single leaf field container
  function findRangeAcrossNodes(leafRoot, targetText) {
    if (!leafRoot || !targetText) return null;
    const walker = document.createTreeWalker(leafRoot, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
        if (node.parentElement && node.parentElement.closest('.hltb-gm-notes')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    const segs = [];
    let full = '';
    let n;
    while ((n = walker.nextNode())) {
      const start = full.length;
      full += n.nodeValue;
      segs.push({ node: n, start, end: full.length });
    }
    const idx = full.indexOf(targetText);
    if (idx === -1) return null;
    const endIdx = idx + targetText.length;

    let startNode = null, startOffset = 0, endNode = null, endOffset = 0;
    for (const seg of segs) {
      if (!startNode && idx >= seg.start && idx < seg.end) {
        startNode = seg.node;
        startOffset = idx - seg.start;
      }
      if (endIdx > seg.start && endIdx <= seg.end) {
        endNode = seg.node;
        endOffset = endIdx - seg.start;
        break;
      }
    }
    if (!startNode || !endNode) return null;
    const range = document.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    return range;
  }

  function hasMarkdownSyntax(s) {
    return /\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)|https?:\/\/|\n/.test(s);
  }

  // Apply all saved edits & pinned notes to a .card WITHOUT ever destroying .card-h, .badges, .human, .rows, or .src!
  function patchCardDom(cardEl) {
    if (!cardEl || !cardEl.id) return;
    const cardEdits = edits.filter(e => e.cardId === cardEl.id);
    const m = /^e-(\d+)-(\d+)$/.exec(cardEl.id);
    const sec = m ? m[1] : '';

    isPatchingDom = true;
    try {
      for (const slot of FIELD_SLOTS) {
        const fEl = cardEl.querySelector(slot.sel);
        if (fEl && ORIG_HTML.has(fEl)) {
          const hasOurMark = fEl.querySelector('mark.hltb-gm-edited') || fEl.classList.contains('hltb-field-edited');
          if (!hasOurMark && fEl.dataset.hltbPatched === '1') {
            ORIG_HTML.set(fEl, fEl.innerHTML);
            delete fEl.dataset.hltbPatched;
          }
        }
      }

      // Badge
      let badge = cardEl.querySelector('.badges .hltb-gm-badge');
      if (cardEdits.length > 0) {
        if (!badge) {
          badge = document.createElement('span');
          badge.className = 'badge hltb-gm-badge';
          badge.title = '點擊打開側邊改稿台查看或撤銷改動';
          badge.addEventListener('click', () => safeSend({ type: 'OPEN_SIDE_PANEL' }));
          cardEl.querySelector('.badges')?.appendChild(badge);
        }
        badge.textContent = `✎ 已改 ${cardEdits.length}`;
      } else if (badge) {
        badge.remove();
      }

      // Apply replacements safely into leaf field slots
      const repEdits = cardEdits.filter(e => e.kind === 'replace');
      for (const ed of repEdits) {
        const structured = parseStructuredFields(ed.after);

        // Case 1: Multi-field / Whole-item structured replacement!
        if (structured) {
          for (const slot of FIELD_SLOTS) {
            if (structured[slot.key] !== undefined && structured[slot.key] !== '') {
              renderFieldSlot(cardEl, sec, slot.key, structured[slot.key], ed.id);
            }
          }
          if (structured.grade && /^[ABC]$/.test(structured.grade)) {
            const gBadge = cardEl.querySelector('.badges .badge.A, .badges .badge.B, .badges .badge.C');
            if (gBadge) {
              gBadge.className = 'badge ' + structured.grade;
              gBadge.textContent = `證據 ${structured.grade} 級`;
            }
          }
          continue;
        }

        // Case 2: Single-field replacement
        const slot = SLOT_BY_KEY[ed.fieldKey] || SLOT_BY_SEL[ed.fieldSel];
        if (!slot) {
          // Unstructured text without a single field target -> safe fallback: never nuke cardEl; only update if before matches inside one specific slot
          for (const candidate of FIELD_SLOTS) {
            const fEl = cardEl.querySelector(candidate.sel);
            if (fEl && (fEl.textContent || '').includes(ed.before)) {
              applySingleSlotEdit(cardEl, sec, candidate, fEl, ed);
              break;
            }
          }
          continue;
        }
        const targetField = cardEl.querySelector(slot.sel);
        if (!targetField) continue;
        applySingleSlotEdit(cardEl, sec, slot, targetField, ed);
      }

      // Apply pinned notes
      const noteEdits = cardEdits.filter(e => e.kind === 'note');
      let notesBox = cardEl.querySelector('.hltb-gm-notes');
      if (!noteEdits.length) {
        if (notesBox) notesBox.remove();
      } else {
        if (!notesBox) {
          notesBox = document.createElement('div');
          notesBox.className = 'hltb-gm-notes';
          cardEl.appendChild(notesBox);
        }
        notesBox.textContent = '';
        for (const ed of noteEdits) {
          const pin = document.createElement('div');
          pin.className = 'hltb-gm-pin';
          const hd = document.createElement('div');
          hd.className = 'hltb-gm-pin-h';
          const b = document.createElement('b');
          const shortBefore = ed.before.replace(/\s+/g, ' ').slice(0, 26);
          b.textContent = `✦ Gemini 備註（針對「${shortBefore}${ed.before.length > 26 ? '…' : ''}」）`;
          const cpBtn = document.createElement('button');
          cpBtn.type = 'button';
          cpBtn.textContent = '複製 Prompt';
          cpBtn.addEventListener('click', () => copyText(formatEditPrompt(ed), cpBtn));
          const rmBtn = document.createElement('button');
          rmBtn.type = 'button';
          rmBtn.textContent = '移除';
          rmBtn.addEventListener('click', () => undoEditById(ed.id));
          hd.append(b, cpBtn, rmBtn);
          const bd = document.createElement('div');
          bd.className = 'hltb-gm-pin-b';
          bd.textContent = ed.after;
          pin.append(hd, bd);
          notesBox.appendChild(pin);
        }
      }
    } finally {
      isPatchingDom = false;
    }
  }

  function applySingleSlotEdit(cardEl, sec, slot, targetField, ed) {
    if (targetField.querySelector(`mark.hltb-gm-edited[data-edit-id="${ed.id}"]`)) return;
    if (targetField.dataset.hltbEditId === ed.id && targetField.classList.contains('hltb-field-edited')) return;

    if (!ORIG_HTML.has(targetField)) {
      ORIG_HTML.set(targetField, targetField.innerHTML);
    }

    const curText = (targetField.textContent || '').trim();
    const isWholeField = ed.isFullField || (curText && ed.before.trim().length >= curText.length * 0.9);
    const needsMdRender = isWholeField || hasMarkdownSyntax(ed.after) || slot.key === 'gain' || slot.key === 'note' || slot.key === 'src';

    if (isWholeField) {
      // Strip leading "- 收益：" if user pasted a single prefixed markdown line into a single field
      const cleaned = ed.after.replace(/^(?:###\s*(?:\d+\.\s*)?|[-*•]\s*(?:\*\*)?(?:標題|建議|簡單講|說人話|成本|收益|來源|備註)(?:\*\*)?\s*[：:]\s*)/, '').trim();
      renderFieldSlot(cardEl, sec, slot.key, cleaned, ed.id);
      return;
    }

    if (needsMdRender) {
      const rawEntry = RAW_ENTRIES.get(`${ed.sec}-${ed.n}`);
      const baseStr = (rawEntry && rawEntry[slot.key] && rawEntry[slot.key].includes(ed.before))
        ? rawEntry[slot.key]
        : curText;
      if (baseStr.includes(ed.before)) {
        const updated = baseStr.replace(ed.before, () => ed.after);
        renderFieldSlot(cardEl, sec, slot.key, updated, ed.after.length > 100 ? ed.id : '');
        if (ed.after.length <= 100) {
          const plainAfter = ed.after.replace(/\*\*/g, '');
          const r2 = findRangeAcrossNodes(targetField, plainAfter);
          if (r2) {
            const frag = r2.extractContents();
            const mk = document.createElement('mark');
            mk.className = 'hltb-gm-edited';
            mk.dataset.editId = ed.id;
            mk.title = `原字：${ed.before}\n（點擊再次修改或撤銷）`;
            mk.appendChild(frag);
            r2.insertNode(mk);
          }
        }
        return;
      }
    }

    // Short inline phrase edit inside one leaf field
    const r = findRangeAcrossNodes(targetField, ed.before);
    if (r) {
      r.deleteContents();
      const mk = document.createElement('mark');
      mk.className = 'hltb-gm-edited';
      mk.dataset.editId = ed.id;
      mk.title = `原字：${ed.before}\n（點擊再次修改或撤銷）`;
      renderMdText(mk, ed.after, sec);
      r.insertNode(mk);
      targetField.dataset.hltbPatched = '1';
    }
  }

  const COMMITTED_EDIT_IDS = new Set();

  function promoteCommittedCardDom(cardId) {
    const cardEl = cardId && document.getElementById(cardId);
    if (!cardEl) return;
    isPatchingDom = true;
    try {
      cardEl.querySelectorAll('mark.hltb-gm-edited').forEach(mk => {
        if (COMMITTED_EDIT_IDS.has(mk.dataset.editId)) {
          const frag = document.createDocumentFragment();
          while (mk.firstChild) frag.appendChild(mk.firstChild);
          mk.replaceWith(frag);
        }
      });
      for (const slot of FIELD_SLOTS) {
        const fEl = cardEl.querySelector(slot.sel);
        if (!fEl) continue;
        if (COMMITTED_EDIT_IDS.has(fEl.dataset.hltbEditId)) {
          fEl.classList.remove('hltb-field-edited');
          delete fEl.dataset.hltbEditId;
        }
        ORIG_HTML.set(fEl, fEl.innerHTML);
      }
      cardEl.querySelector('.badges .hltb-gm-badge')?.remove();
    } finally {
      isPatchingDom = false;
    }
  }

  function resetAndRepatchCard(cardId) {
    const cardEl = cardId && document.getElementById(cardId);
    if (!cardEl) return;
    isPatchingDom = true;
    try {
      for (const slot of FIELD_SLOTS) {
        const fEl = cardEl.querySelector(slot.sel);
        if (fEl && ORIG_HTML.has(fEl)) {
          fEl.innerHTML = ORIG_HTML.get(fEl);
          fEl.classList.remove('hltb-field-edited');
          delete fEl.dataset.hltbPatched;
          delete fEl.dataset.hltbEditId;
        }
      }
    } finally {
      isPatchingDom = false;
    }
    patchCardDom(cardEl);
  }

  function patchAllCards() {
    const cardIds = new Set(edits.map(e => e.cardId).filter(Boolean));
    for (const id of cardIds) {
      const el = document.getElementById(id);
      if (el) patchCardDom(el);
    }
  }

  function undoEditById(id) {
    const idx = edits.findIndex(e => e.id === id);
    if (idx === -1) return;
    const [removed] = edits.splice(idx, 1);
    saveEdits();
    if (removed.cardId) resetAndRepatchCard(removed.cardId);
    if (editingExistingId === id) {
      editingExistingId = null;
      popEl.hidden = true;
    }
  }

  // ---------- 5. Clean Selection Extraction (Never Pollutes with Badges / Grid Chrome!) ----------
  function getCleanFieldText(cardEl, sec, n, slot) {
    const raw = RAW_ENTRIES.get(`${sec}-${n}`);
    if (raw && raw[slot.key]) return raw[slot.key];
    const el = cardEl.querySelector(slot.sel);
    if (!el || el.hidden) return '';
    if (slot.key === 'gain' || slot.key === 'note') {
      const lis = el.querySelectorAll('ul.chunks > li');
      if (lis.length) return Array.from(lis, li => li.textContent.trim()).join('');
    }
    if (slot.key === 'src') {
      const lis = el.querySelectorAll('ol > li');
      if (lis.length) return Array.from(lis, li => li.textContent.trim()).join(' ； ');
    }
    return (el.textContent || '').trim();
  }

  function inspectSelectionRange(range, rawSelText) {
    const anc = range.commonAncestorContainer;
    const el = anc.nodeType === 1 ? anc : anc.parentElement;
    if (!el) return null;

    const cardEl = el.closest('.card');
    if (cardEl) {
      const m = /^e-(\d+)-(\d+)$/.exec(cardEl.id || '');
      const sec = m ? m[1] : '';
      const n = m ? m[2] : '';
      ensureRawSectionLoaded(sec); // warm cache for this section

      const secBlock = cardEl.closest('.sec-block');
      const secHeading = secBlock?.querySelector('.sec-h h2')?.textContent?.replace(/^\d+\.\s*/, '').trim() || '';
      const file = SEC_FILE.get(sec) || (sec ? `book/${String(sec).padStart(2, '0')}-*.md` : '');
      const entryTitle = cardEl.querySelector('.card-h .t')?.textContent?.trim() || '';
      const human = getCleanFieldText(cardEl, sec, n, SLOT_BY_KEY.human);
      const cost = getCleanFieldText(cardEl, sec, n, SLOT_BY_KEY.cost);
      const gain = getCleanFieldText(cardEl, sec, n, SLOT_BY_KEY.gain);
      const note = getCleanFieldText(cardEl, sec, n, SLOT_BY_KEY.note);

      // Find which leaf field slots are touched by the user's selection range
      const touched = [];
      for (const slot of FIELD_SLOTS) {
        const fEl = cardEl.querySelector(slot.sel);
        if (!fEl || fEl.hidden) continue;
        try {
          if (range.intersectsNode(fEl)) {
            const subR = range.cloneRange();
            // Check that actual characters in this field are selected (not just boundary touch)
            const fieldRange = document.createRange();
            fieldRange.selectNodeContents(fEl);
            if (subR.compareBoundaryPoints(Range.END_TO_START, fieldRange) < 0 &&
                subR.compareBoundaryPoints(Range.START_TO_END, fieldRange) > 0) {
              touched.push({ slot, fEl });
            }
          }
        } catch (_) {}
      }

      // Case A: Selection spans 2+ fields (e.g. user highlighted the entire item card!)
      // Build clean Book Markdown without badges/numbers/labels mushing together!
      if (touched.length >= 2) {
        const mdLines = [];
        for (const { slot } of touched) {
          const val = getCleanFieldText(cardEl, sec, n, slot);
          if (!val) continue;
          mdLines.push(`${slot.mdPrefix}${val}`);
        }
        const cleanMd = mdLines.join('\n');
        const labelNames = touched.length >= 4 ? '整條內容' : touched.map(t => t.slot.label).join('+');
        return {
          cleanText: cleanMd || rawSelText,
          isMulti: true,
          isFullField: true,
          cardId: cardEl.id,
          sec,
          n,
          secTitle: secHeading,
          file,
          entryTitle,
          fieldKey: '',
          fieldSel: '',
          fieldLabel: labelNames,
          cardSnapshot: { title: entryTitle, human, cost, gain, note },
          label: sec && n ? `第 ${sec} 節第 ${n} 條 · ${labelNames}` : labelNames
        };
      }

      // Case B: Selection is inside 1 specific field
      if (touched.length === 1) {
        const { slot, fEl } = touched[0];
        const fullDomText = (fEl.textContent || '').trim();
        const isFullField = fullDomText.length > 0 && rawSelText.length >= fullDomText.length * 0.92;
        const cleanText = isFullField ? (getCleanFieldText(cardEl, sec, n, slot) || rawSelText) : rawSelText;
        return {
          cleanText,
          isMulti: false,
          isFullField,
          cardId: cardEl.id,
          sec,
          n,
          secTitle: secHeading,
          file,
          entryTitle,
          fieldKey: slot.key,
          fieldSel: slot.sel,
          fieldLabel: slot.label,
          cardSnapshot: { title: entryTitle, human, cost, gain, note },
          label: sec && n ? `第 ${sec} 節第 ${n} 條 · ${slot.label}` : slot.label
        };
      }
    }

    const secBlock = el.closest('.sec-block');
    if (secBlock) {
      const sec = secBlock.dataset.sec || '';
      const secHeading = secBlock.querySelector('.sec-h h2')?.textContent?.replace(/^\d+\.\s*/, '').trim() || '';
      return {
        cleanText: rawSelText,
        isMulti: false,
        isFullField: false,
        cardId: '',
        sec,
        n: '',
        secTitle: secHeading,
        file: SEC_FILE.get(sec) || '',
        entryTitle: '',
        fieldKey: '',
        fieldSel: '',
        fieldLabel: '節首導讀',
        cardSnapshot: null,
        label: `第 ${sec} 節 · 節首導讀`
      };
    }

    const dmDoc = el.closest('#dm-doc');
    if (dmDoc) {
      const docTitle = document.getElementById('dm-t')?.textContent?.trim() || '長文';
      const ghHref = document.getElementById('dm-gh')?.getAttribute('href') || '';
      const dmMatch = ghHref.match(/docs\/[^?#]+/);
      const file = dmMatch ? decodeURIComponent(dmMatch[0]) : 'docs/';
      return {
        cleanText: rawSelText,
        isMulti: false,
        isFullField: false,
        cardId: '',
        sec: '',
        n: '',
        secTitle: '',
        file,
        entryTitle: docTitle,
        fieldKey: '',
        fieldSel: '',
        fieldLabel: '長文',
        cardSnapshot: null,
        label: `長文 · ${docTitle}`
      };
    }

    return null;
  }

  function syncChipUI() {
    shadow.querySelectorAll('#chips .chip[data-k]').forEach(btn => {
      const on = activePresets.has(btn.dataset.k);
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
    });
  }

  function buildPromptText(selObj, userAsk, includeContext) {
    const ctx = selObj.ctx || {};
    const demands = [];
    for (const k of activePresets) {
      if (PRESETS[k]) demands.push(PRESETS[k]);
    }
    const custom = (userAsk || '').trim();
    if (custom) demands.push(custom);
    let ask = demands.length
      ? demands.join('\n')
      : '請檢查這段選中內容的用詞與事實（香港繁體語境），如有更自然準確的寫法請直接給出替換建議。';

    if (ctx.isMulti) {
      ask += '\n（重要格式要求：選中內容包含多個欄位，輸出時請嚴格保留每行的 `### 標題` 及 `- 簡單講：`、`- 成本：`、`- 收益：`、`- 備註：`、`- 來源：` 欄位前綴逐欄輸出，不要合併成一整段，也不要加入徽章字樣或多餘解釋。）';
    }

    const lines = [
      `【修改／查詢要求】：\n${ask}`,
      `\n【選中要處理的內容】（出自《高性價比人生指南》${ctx.label || '正文'}${ctx.file ? ' · ' + ctx.file : ''}）：\n${ctx.isMulti ? selObj.text : '「' + selObj.text + '」'}`
    ];

    if (includeContext && ctx.cardSnapshot && !ctx.isMulti) {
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
    if (!text || parseStructuredFields(text)) return;
    const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
    const items = [];
    for (const ln of lines) {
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
      b.textContent = '套用候選：' + (it.value.length > 56 ? it.value.slice(0, 56) + '…' : it.value);
      b.title = it.display;
      b.addEventListener('click', () => {
        ansEl.value = it.value;
        ansEl.focus();
      });
      candsEl.appendChild(b);
    }
    candsEl.hidden = false;
  }

  function openStudioPopover({ autoPresetKey = null, directEdit = false } = {}) {
    if (!curSel) return;
    barEl.hidden = true;
    const { text, rect, ctx } = curSel;
    const shortFile = ctx.file ? ` (${ctx.file.replace(/^book\//, '')})` : '';
    ctxEl.textContent = ctx.label + shortFile;
    ctxEl.title = ctx.label + (ctx.file ? ' · ' + ctx.file : '');
    quoteEl.textContent = text;
    undoCurBtn.hidden = !editingExistingId;
    candsEl.hidden = true;

    popEl.hidden = false;
    const pw = popEl.offsetWidth || 470;
    const ph = Math.min(popEl.offsetHeight || 400, innerHeight - 24);
    let left = Math.max(10, Math.min(rect.left, innerWidth - pw - 10));
    let top = rect.bottom + 10;
    if (top + ph > innerHeight - 10) top = Math.max(10, rect.top - ph - 10);
    popEl.style.left = Math.round(left) + 'px';
    popEl.style.top = Math.round(top) + 'px';

    if (autoPresetKey && PRESETS[autoPresetKey]) {
      activePresets.clear();
      activePresets.add(autoPresetKey);
      syncChipUI();
      triggerAskGemini();
    } else if (directEdit) {
      ansEl.value = text;
      msgEl.textContent = '直接修改或貼上 Markdown，點「替換到頁面」自動保留排版：';
      ansEl.focus();
      ansEl.select();
    } else {
      syncChipUI();
      if (!activeReqId && !editingExistingId) {
        ansEl.value = text;
        msgEl.textContent = '點選上方需求標籤及／或輸入指令後按「詢問 Gemini」：';
      }
      promptEl.focus();
    }
  }

  function triggerAskGemini() {
    if (!curSel) return;
    if (!isExtAlive()) { teardown(); return; }
    const fullPrompt = buildPromptText(curSel, promptEl.value, withCtxEl.checked);
    activeReqId = 'req_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    sendBtn.disabled = true;
    candsEl.hidden = true;
    ansEl.value = '';
    msgEl.textContent = '正在透過瀏覽器已登入的 Gemini Web 查詢…';
    safeSend({
      type: 'ASK_GEMINI',
      requestId: activeReqId,
      prompt: fullPrompt
    });
  }

  function getChosenReplacement() {
    if (ansEl.selectionStart !== ansEl.selectionEnd) {
      const sub = ansEl.value.slice(ansEl.selectionStart, ansEl.selectionEnd).trim();
      if (sub) return sub;
    }
    let v = ansEl.value.trim();
    // Strip outer ```markdown ... ``` fence if Gemini wrapped output in a code block
    v = v.replace(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i, '$1').trim();
    const orig = curSel?.text || '';
    if (v.startsWith('「') && v.endsWith('」') && !orig.startsWith('「') && !v.slice(1, -1).includes('」')) {
      v = v.slice(1, -1).trim();
    }
    return v;
  }

  function commitEdit(kind, afterText, sourcePrompt = '') {
    if (!curSel || !afterText) return null;
    const { text: beforeText, ctx, liveRange } = curSel;

    if (editingExistingId && kind === 'replace') {
      const ex = edits.find(e => e.id === editingExistingId);
      if (ex) {
        ex.after = afterText;
        ex.prompt = sourcePrompt || ex.prompt;
        ex.ts = Date.now();
        saveEdits();
        if (ex.cardId) resetAndRepatchCard(ex.cardId);
        curSel.text = afterText;
        quoteEl.textContent = afterText;
        return ex;
      }
    }

    const rec = {
      id: 'ed_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      kind,
      isMulti: !!ctx.isMulti,
      isFullField: !!ctx.isFullField,
      cardId: ctx.cardId || '',
      sec: ctx.sec || '',
      n: ctx.n || '',
      file: ctx.file || '',
      entryTitle: ctx.entryTitle || '',
      fieldKey: ctx.fieldKey || '',
      fieldSel: ctx.fieldSel || '',
      fieldLabel: ctx.fieldLabel || '',
      before: beforeText,
      after: afterText,
      prompt: sourcePrompt,
      ts: Date.now()
    };
    edits.push(rec);
    saveEdits();

    if (rec.cardId) {
      resetAndRepatchCard(rec.cardId);
    } else if (kind === 'replace' && liveRange) {
      // Non-card text (section intro or long article modal): only replace if ancestor is inside p/li/td/h2/h3
      const anc = liveRange.commonAncestorContainer;
      const ancEl = anc.nodeType === 1 ? anc : anc.parentElement;
      if (ancEl && ancEl.closest('p.intro, #dm-doc p, #dm-doc li, #dm-doc td')) {
        try {
          liveRange.deleteContents();
          const mk = document.createElement('mark');
          mk.className = 'hltb-gm-edited';
          mk.dataset.editId = rec.id;
          mk.title = '原字：' + beforeText;
          renderMdText(mk, afterText, ctx.sec);
          liveRange.insertNode(mk);
        } catch (_) {}
      }
    }

    if (kind === 'replace') {
      editingExistingId = rec.id;
      undoCurBtn.hidden = false;
      curSel.text = afterText;
      quoteEl.textContent = afterText;
    }
    return rec;
  }

  // ---------- 6. Event Wiring ----------
  function handleSelectionCheck() {
    if (paused || !isExtAlive()) { if (!isExtAlive()) teardown(); return; }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) {
      barEl.hidden = true;
      return;
    }
    const rawText = sel.toString().trim();
    if (!rawText) {
      barEl.hidden = true;
      return;
    }
    const range = sel.getRangeAt(0);
    const anc = range.commonAncestorContainer;
    const el = anc.nodeType === 1 ? anc : anc.parentElement;
    if (!el || el.closest('#hltb-gm-studio-host,input,textarea')) return;
    if (!el.closest('.content,#dm-doc')) {
      barEl.hidden = true;
      return;
    }
    const ctx = inspectSelectionRange(range, rawText);
    if (!ctx) {
      barEl.hidden = true;
      return;
    }
    const rect = range.getBoundingClientRect();
    if (!rect.width && !rect.height) {
      barEl.hidden = true;
      return;
    }

    const cleanText = ctx.cleanText || rawText;
    editingExistingId = null;
    curSel = {
      text: cleanText,
      liveRange: range.cloneRange(),
      rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height },
      ctx
    };

    safeSend({
      type: 'SELECTION_SYNC',
      selection: { text: cleanText, ctx }
    });

    barEl.hidden = false;
    const bw = barEl.offsetWidth || 360;
    const bh = barEl.offsetHeight || 36;
    let left = rect.left + rect.width / 2 - bw / 2;
    left = Math.max(8, Math.min(left, innerWidth - bw - 8));
    let top = rect.top - bh - 8;
    if (top < 8) top = Math.min(innerHeight - bh - 8, rect.bottom + 8);
    barEl.style.left = Math.round(left) + 'px';
    barEl.style.top = Math.round(top) + 'px';
  }

  document.addEventListener('mouseup', (ev) => {
    if (!isExtAlive()) { teardown(); return; }
    if (paused || ev.composedPath().includes(host)) return;
    clearTimeout(selTimer);
    selTimer = setTimeout(handleSelectionCheck, 30);
  }, sig);

  document.addEventListener('keyup', (ev) => {
    if (!isExtAlive()) { teardown(); return; }
    if (paused || ev.composedPath().includes(host)) return;
    clearTimeout(selTimer);
    selTimer = setTimeout(handleSelectionCheck, 50);
  }, sig);

  document.addEventListener('selectionchange', () => {
    if (!isExtAlive()) { teardown(); return; }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) barEl.hidden = true;
  }, sig);

  window.addEventListener('scroll', () => {
    if (!isExtAlive()) { teardown(); return; }
    if (!barEl.hidden) barEl.hidden = true;
  }, { passive: true, signal: life.signal });

  // Click any green inline <mark> to reopen studio for tweaking/undoing
  document.addEventListener('click', (ev) => {
    if (!isExtAlive()) { teardown(); return; }
    if (paused) return;
    const mk = ev.target.closest?.('mark.hltb-gm-edited');
    if (!mk || !mk.dataset.editId) return;
    const ed = edits.find(e => e.id === mk.dataset.editId);
    if (!ed) return;
    ev.preventDefault();
    ev.stopPropagation();
    const r = mk.getBoundingClientRect();
    const fakeRange = document.createRange();
    fakeRange.selectNodeContents(mk);
    const ctx = inspectSelectionRange(fakeRange, ed.before) || {
      cardId: ed.cardId, sec: ed.sec, n: ed.n, file: ed.file,
      entryTitle: ed.entryTitle, fieldKey: ed.fieldKey, fieldSel: ed.fieldSel, fieldLabel: ed.fieldLabel,
      label: ed.sec && ed.n ? `第 ${ed.sec} 節第 ${ed.n} 條 · ${ed.fieldLabel}` : ed.fieldLabel
    };
    editingExistingId = ed.id;
    curSel = { text: ed.before, liveRange: fakeRange, rect: r, ctx };
    ansEl.value = ed.after;
    promptEl.value = ed.prompt || '';
    msgEl.textContent = `正在查看已改文字（原字：「${ed.before.slice(0, 32)}${ed.before.length > 32 ? '…' : ''}」）：`;
    openStudioPopover();
  }, sig);

  barEl.addEventListener('mousedown', (ev) => { ev.preventDefault(); ev.stopPropagation(); });
  barEl.addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-act]');
    if (!b) return;
    ev.preventDefault();
    ev.stopPropagation();
    const act = b.dataset.act;
    if (act === 'open') openStudioPopover();
    else if (act === 'direct') openStudioPopover({ directEdit: true });
    else openStudioPopover({ autoPresetKey: act });
  });

  (function wireDrag() {
    const dragBar = $('drag');
    let dragging = false, sx = 0, sy = 0, ox = 0, oy = 0;
    dragBar.addEventListener('mousedown', (ev) => {
      if (ev.target.closest('button')) return;
      dragging = true;
      sx = ev.clientX; sy = ev.clientY;
      const r = popEl.getBoundingClientRect();
      ox = r.left; oy = r.top;
      ev.preventDefault();
    });
    window.addEventListener('mousemove', (ev) => {
      if (!dragging) return;
      const nx = Math.max(6, Math.min(innerWidth - popEl.offsetWidth - 6, ox + ev.clientX - sx));
      const ny = Math.max(6, Math.min(innerHeight - 48, oy + ev.clientY - sy));
      popEl.style.left = Math.round(nx) + 'px';
      popEl.style.top = Math.round(ny) + 'px';
    }, sig);
    window.addEventListener('mouseup', () => { dragging = false; }, sig);
  })();

  $('close').addEventListener('click', () => {
    popEl.hidden = true;
    activeReqId = '';
    sendBtn.disabled = false;
  });
  $('open-side').addEventListener('click', () => {
    safeSend({ type: 'OPEN_SIDE_PANEL' });
  });
  $('open-gm').addEventListener('click', () => {
    safeSend({ type: 'OPEN_GEMINI_TAB' });
  });
  $('chips').addEventListener('click', (ev) => {
    const c = ev.target.closest('button[data-k]');
    if (!c) return;
    const k = c.dataset.k;
    if (activePresets.has(k)) activePresets.delete(k);
    else activePresets.add(k);
    syncChipUI();
    promptEl.focus();
  });
  sendBtn.addEventListener('click', triggerAskGemini);
  promptEl.addEventListener('keydown', (ev) => {
    if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
      ev.preventDefault();
      triggerAskGemini();
    }
    if (ev.key === 'Escape') {
      ev.stopPropagation();
      popEl.hidden = true;
    }
  });

  $('rep').addEventListener('click', (ev) => {
    const after = getChosenReplacement();
    if (!after) { ansEl.focus(); return; }
    commitEdit('replace', after, promptEl.value.trim());
    const btn = ev.currentTarget, old = btn.textContent;
    btn.textContent = '已替換 ✓';
    setTimeout(() => { btn.textContent = old; }, 1200);
  });

  $('pin').addEventListener('click', (ev) => {
    const after = getChosenReplacement();
    if (!after) { ansEl.focus(); return; }
    commitEdit('note', after, promptEl.value.trim());
    const btn = ev.currentTarget, old = btn.textContent;
    btn.textContent = '已釘在條目下 ✓';
    setTimeout(() => { btn.textContent = old; }, 1200);
  });

  $('cp-p').addEventListener('click', (ev) => {
    if (!curSel) return;
    const after = getChosenReplacement() || '（請按要求修改）';
    const p = formatEditPrompt({
      kind: after === curSel.text ? 'note' : 'replace',
      sec: curSel.ctx.sec, n: curSel.ctx.n, file: curSel.ctx.file,
      entryTitle: curSel.ctx.entryTitle, fieldLabel: curSel.ctx.fieldLabel,
      before: curSel.text, after
    });
    copyText(p, ev.currentTarget);
  });

  $('cp-a').addEventListener('click', (ev) => {
    copyText(getChosenReplacement(), ev.currentTarget);
  });

  undoCurBtn.addEventListener('click', () => {
    if (editingExistingId) undoEditById(editingExistingId);
  });

  $('dock-side').addEventListener('click', () => {
    safeSend({ type: 'OPEN_SIDE_PANEL' });
  });
  dockPush.addEventListener('click', () => {
    const repEdits = edits.filter(e => e.kind === 'replace');
    if (!repEdits.length) {
      safeSend({ type: 'OPEN_SIDE_PANEL' });
      return;
    }
    const prevLabel = dockPush.textContent;
    dockPush.textContent = '推送中…';
    dockPush.disabled = true;
    safeSend({
      type: 'SAVE_TO_GITHUB',
      edits: repEdits,
      push: true
    }, (res) => {
      dockPush.disabled = false;
      if (!res || !res.ok) {
        dockPush.textContent = res?.offline ? '未開本地服務(點側欄)' : '保存失敗(看側欄)';
        safeSend({ type: 'OPEN_SIDE_PANEL' });
        setTimeout(() => { dockPush.textContent = prevLabel; }, 2600);
        return;
      }
      const doneSet = new Set(res.appliedIds || []);
      for (const id of doneSet) COMMITTED_EDIT_IDS.add(id);
      const committedCards = new Set(edits.filter(e => doneSet.has(e.id) && e.cardId).map(e => e.cardId));
      for (const cid of committedCards) promoteCommittedCardDom(cid);
      edits = edits.filter(e => !doneSet.has(e.id));
      saveEdits();
      dockPush.textContent = res.pushed ? `已推送 ${res.commitHash} ✓` : `已提交 ${res.commitHash} ✓`;
      setTimeout(() => { dockPush.textContent = prevLabel; }, 3000);
    });
  });
  dockCp.addEventListener('click', (ev) => {
    if (!edits.length) {
      safeSend({ type: 'OPEN_SIDE_PANEL' });
      return;
    }
    copyText(formatAllPrompts(), ev.currentTarget);
  });
  dockPause.addEventListener('click', () => {
    paused = !paused;
    safeStorageSet({ [STORE_PAUSED]: paused });
    updateDockUI();
  });
  document.addEventListener('keydown', (ev) => {
    if (!isExtAlive()) { teardown(); return; }
    if (ev.altKey && ev.shiftKey && (ev.code === 'KeyE' || ev.key === 'E' || ev.key === 'e')) {
      ev.preventDefault();
      paused = !paused;
      safeStorageSet({ [STORE_PAUSED]: paused });
      updateDockUI();
    }
  }, sig);

  const listRoot = document.getElementById('list') || document.body;
  domObserver = new MutationObserver((mutations) => {
    if (!isExtAlive()) { teardown(); return; }
    if (isPatchingDom || !edits.length) return;
    let relevant = false;
    for (const m of mutations) {
      if (m.target && m.target.closest && m.target.closest('#hltb-gm-studio-host,.hltb-gm-notes')) continue;
      relevant = true;
      break;
    }
    if (!relevant) return;
    clearTimeout(patchTimer);
    patchTimer = setTimeout(patchAllCards, 120);
  });
  domObserver.observe(listRoot, { childList: true, subtree: true });

  safeStorageGet([STORE_EDITS, STORE_PAUSED], (data) => {
    if (Array.isArray(data[STORE_EDITS])) edits = data[STORE_EDITS];
    paused = !!data[STORE_PAUSED];
    updateDockUI();
    patchAllCards();
  });

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (!isExtAlive()) { teardown(); return; }
      if (area !== 'local') return;
      if (changes[STORE_EDITS]) {
        const oldList = Array.isArray(changes[STORE_EDITS].oldValue) ? changes[STORE_EDITS].oldValue : edits;
        const newList = Array.isArray(changes[STORE_EDITS].newValue) ? changes[STORE_EDITS].newValue : [];
        edits = newList;
        dockCnt.textContent = String(edits.length);
        const allAffected = new Set([...oldList, ...newList].map(e => e.cardId).filter(Boolean));
        for (const cid of allAffected) {
          const removed = oldList.filter(o => o.cardId === cid && !newList.some(n => n.id === o.id));
          if (removed.length && removed.every(r => COMMITTED_EDIT_IDS.has(r.id))) {
            promoteCommittedCardDom(cid);
          } else {
            resetAndRepatchCard(cid);
          }
        }
      }
      if (changes.hltb_last_committed_ids && Array.isArray(changes.hltb_last_committed_ids.newValue)) {
        for (const id of changes.hltb_last_committed_ids.newValue) COMMITTED_EDIT_IDS.add(id);
      }
    });

    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!isExtAlive()) { teardown(); return false; }
    if (!msg || !msg.type) return false;

    if (msg.type === 'PAGE_ACTION') {
      if (msg.action === 'SCROLL_TO_CARD' && msg.cardId) {
        const el = document.getElementById(msg.cardId);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          el.classList.remove('flash');
          void el.offsetWidth;
          el.classList.add('flash');
        }
        sendResponse({ ok: true });
        return false;
      }
      if (msg.action === 'APPLY_FROM_PANEL' && msg.selection && msg.after) {
        curSel = {
          text: msg.selection.text,
          liveRange: curSel?.liveRange || null,
          rect: curSel?.rect || { left: 40, top: 80, bottom: 100 },
          ctx: msg.selection.ctx || {}
        };
        editingExistingId = null;
        const rec = commitEdit(msg.kind || 'replace', msg.after, msg.prompt || '');
        if (rec && rec.cardId) {
          const el = document.getElementById(rec.cardId);
          if (el) {
            el.classList.remove('flash');
            void el.offsetWidth;
            el.classList.add('flash');
          }
        }
        sendResponse({ ok: true });
        return false;
      }
      sendResponse({ ok: false });
      return false;
    }

    if (msg.requestId && msg.requestId !== activeReqId) return false;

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
      msgEl.textContent = '回覆完成（按「替換到頁面」自動保留所有欄位與 Markdown 排版）：';
    } else if (msg.type === 'GEMINI_ERROR') {
      activeReqId = '';
      sendBtn.disabled = false;
      msgEl.textContent = '⚠ ' + (msg.error || '查詢失敗');
    }
      return false;
    });
  } catch (_) {
    teardown();
  }
})();
