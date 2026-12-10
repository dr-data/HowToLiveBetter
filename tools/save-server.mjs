#!/usr/bin/env node
// 本地改稿保存與 GitHub 推送服務（零依賴，僅監聽本機 127.0.0.1:18923）
// 配合 Chrome 擴展（tools/gemini-ext）側邊改稿台的「保存並推送到 GitHub」按鈕使用：
// 1. 將你在網頁上確認的詞句/條目改動精確寫入對應的 book/*.md（或 docs/*.md），保持單行字段格式；
// 2. 若鏈接數或證據等級變動，自動跑 sync-stats.mjs --no-screenshot 同步統計；
// 3. 使用本機已登入的 git 憑證執行 git commit 與 git push origin HEAD。
//
// 啟動方式：
//   node tools/save-server.mjs
// 或在 Finder 雙擊 tools/start-save-server.command

import http from 'node:http';
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve, dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HOST = '127.0.0.1';
const PORT = Number(process.env.HLTB_SAVE_PORT || 18923);

function runGit(args) {
  const res = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  return {
    code: res.status ?? 1,
    stdout: (res.stdout || '').trim(),
    stderr: (res.stderr || '').trim()
  };
}

function isAllowedOrigin(origin) {
  if (!origin) return true;
  if (origin.startsWith('chrome-extension://')) return true;
  if (/^https:\/\/([a-z0-9-]+\.)*(workers\.dev|pages\.dev|github\.io)$/i.test(origin)) return true;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
  return false;
}

function setCors(req, res) {
  const origin = req.headers.origin || '';
  if (isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin || '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
  }
}

function sendJson(req, res, code, data) {
  setCors(req, res);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function escRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// book/*.md 每個欄位嚴格佔單行（見 CLAUDE.md）
function toSingleLine(s, isSrc = false) {
  if (!s) return '';
  const parts = String(s)
    .split(/\r?\n+/)
    .map(l => l.trim().replace(/^[-*•]\s+/, '').trim())
    .filter(Boolean);
  if (parts.length <= 1) return parts[0] || '';
  if (isSrc) return parts.join(' ; ');
  return parts.map(p => (/[。！？；.!?;]$/.test(p) ? p : p + '。')).join('');
}

// 與 page-studio.js 一致的結構化多欄位解析器
function parseStructuredFields(rawText) {
  if (!rawText || typeof rawText !== 'string') return null;
  const text = rawText.trim();
  if (!text) return null;

  const out = {};
  let curKey = '';
  for (const rawLine of text.split(/\r?\n/)) {
    const ln = rawLine.trim();
    if (!ln || /^<!--[\s\S]*-->$/.test(ln) || /^```/.test(ln)) continue;
    let m;
    if ((m = /^#{1,4}\s*(?:\d+\.\s*)?(?:標題\s*[：:]\s*)?(.+)$/.exec(ln))) {
      out.title = m[1].replace(/^\*\*(.+)\*\*$/, '$1').trim();
      curKey = 'title';
      continue;
    }
    if ((m = /^(?:[-*•]\s*)?(?:\*\*)?(標題|建議|簡單講|說人話|成本|收益|證據等級|來源|備註)(?:\*\*)?\s*[：:]\s*(.*)$/.exec(ln))) {
      const keyMap = {
        '標題': 'title', '建議': 'title', '簡單講': 'human', '說人話': 'human',
        '成本': 'cost', '收益': 'gain', '證據等級': 'grade', '來源': 'src', '備註': 'note'
      };
      curKey = keyMap[m[1]] || '';
      if (curKey) out[curKey] = m[2].trim();
      continue;
    }
    if (curKey && curKey !== 'grade' && curKey !== 'title') {
      out[curKey] = out[curKey] ? (out[curKey] + '\n' + ln) : ln;
    }
  }
  if (Object.keys(out).filter(k => k !== 'grade' && out[k]).length >= 2) return out;

  const flatBadgeRe = /^(?:\d+\s+)?([\s\S]+?)\s*性價比\s*(?:極高|高|一般)\s+證據\s*([ABC])\s*級(?:\s+(?:換壽命|換錢|換時間精力|換人身自由|不花錢|花少量錢|花不少錢|順手|花幾小時|每天佔時間|不用毅力|要一點毅力|要很多毅力|適用：[^\s]+|爭議|含待核實|✎\s*已改(?:\s*\d+)?|\d+\s*月\s*\d+\s*日(?:新增|改過)))*\s+([\s\S]+)$/;
  let rest = text;
  const flatOut = {};
  const bm = flatBadgeRe.exec(text);
  if (bm) {
    flatOut.title = bm[1].replace(/\s*#\s*$/, '').trim();
    flatOut.grade = bm[2];
    rest = bm[3].trim();
  }
  const tokenRe = /(?<=^|[\n\r\s。！？])(成本|收益|備註|來源(?:\s*·\s*\d+\s*條)?)(?:\s*([：:])\s*|\s+)/g;
  const hits = [];
  let tm;
  while ((tm = tokenRe.exec(rest))) {
    const rawLbl = tm[1].startsWith('來源') ? '來源' : tm[1];
    const prevChar = tm.index > 0 ? rest[tm.index - 1] : '。';
    const prev2 = tm.index > 1 ? rest[tm.index - 2] : '。';
    if (!tm[2] && tm.index > 0 && !/[。！？\n\r\t]/.test(prevChar) && !/[。！？\n\r\t]/.test(prev2)) continue;
    hits.push({ label: rawLbl, tokenStart: tm.index, bodyStart: tm.index + tm[0].length });
  }
  if (hits.length >= 2 || (bm && hits.length >= 1)) {
    const lead = rest.slice(0, hits[0].tokenStart).trim();
    if (lead) flatOut.human = lead;
    const kMap = { '成本': 'cost', '收益': 'gain', '備註': 'note', '來源': 'src' };
    for (let i = 0; i < hits.length; i++) {
      const end = i + 1 < hits.length ? hits[i + 1].tokenStart : rest.length;
      const val = rest.slice(hits[i].bodyStart, end).trim();
      const k = kMap[hits[i].label];
      if (k && val) flatOut[k] = val;
    }
    if (Object.keys(flatOut).filter(k => k !== 'grade' && flatOut[k]).length >= 2) return flatOut;
  }
  return null;
}

function replaceSubstringMdAware(sourceStr, plainBefore, afterStr) {
  if (!sourceStr || !plainBefore) return null;
  if (sourceStr.includes(plainBefore)) {
    return sourceStr.replace(plainBefore, () => afterStr);
  }
  // 容忍原 Markdown 中夾帶 **粗體** 標記
  if (plainBefore.length <= 200) {
    const pat = Array.from(plainBefore).map(escRe).join('(?:\\*\\*)?');
    const re = new RegExp(pat);
    if (re.test(sourceStr)) {
      return sourceStr.replace(re, () => afterStr);
    }
  }
  return null;
}

function resolveBookFile(ed) {
  let rel = (ed.file || '').trim().replace(/^\/+/, '');
  if ((!rel || rel.includes('*')) && ed.sec) {
    const prefix = String(ed.sec).padStart(2, '0') + '-';
    const found = readdirSync(join(ROOT, 'book')).find(f => f.startsWith(prefix) && f.endsWith('.md'));
    if (found) rel = `book/${found}`;
  }
  if (!rel) return null;
  const abs = resolve(ROOT, rel);
  const inBook = abs.startsWith(join(ROOT, 'book') + sep);
  const inDocs = abs.startsWith(join(ROOT, 'docs') + sep);
  if ((!inBook && !inDocs) || !abs.endsWith('.md') || !existsSync(abs)) return null;
  return { rel: rel.replace(/\\/g, '/'), abs };
}

// 在單個 Markdown 文件內容中精確應用一條改動
function applyOneEditToMarkdown(content, ed) {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.split(/\r?\n/);

  // 若有具體條號 ed.n，將修改範圍嚴格鎖定在 `### <n>. ` 這一條內，絕不誤傷同節其他條目
  let startLine = 0, endLine = lines.length;
  if (ed.n) {
    const headRe = new RegExp(`^###\\s+${escRe(String(ed.n))}\\.\\s+`);
    startLine = lines.findIndex(l => headRe.test(l));
    if (startLine === -1) {
      return { ok: false, reason: `找不到第 ${ed.n} 條標題行` };
    }
    endLine = lines.length;
    for (let i = startLine + 1; i < lines.length; i++) {
      if (/^###\s+\d+\.\s+|^#{1,2}\s+/.test(lines[i])) {
        endLine = i;
        break;
      }
    }
  }

  const structured = parseStructuredFields(ed.after);

  // 情況 1：整條或多欄位結構化替換
  if (structured && ed.n) {
    let changed = false;
    for (let i = startLine; i < endLine; i++) {
      const ln = lines[i];
      let m;
      if (structured.title && (m = /^(###\s+\d+\.\s+)(.*)$/.exec(ln))) {
        const next = m[1] + toSingleLine(structured.title);
        if (next !== ln) { lines[i] = next; changed = true; }
      } else if (structured.cost && (m = /^(- 成本：)(.*)$/.exec(ln))) {
        const next = m[1] + toSingleLine(structured.cost);
        if (next !== ln) { lines[i] = next; changed = true; }
      } else if (structured.human && (m = /^(- (?:簡單講|說人話)：)(.*)$/.exec(ln))) {
        const next = m[1] + toSingleLine(structured.human);
        if (next !== ln) { lines[i] = next; changed = true; }
      } else if (structured.gain && (m = /^(- 收益：)(.*)$/.exec(ln))) {
        const next = m[1] + toSingleLine(structured.gain);
        if (next !== ln) { lines[i] = next; changed = true; }
      } else if (structured.grade && /^[ABC]/.test(structured.grade) && (m = /^(- 證據等級：)(.*)$/.exec(ln))) {
        const next = m[1] + toSingleLine(structured.grade);
        if (next !== ln) { lines[i] = next; changed = true; }
      } else if (structured.src && (m = /^(- 來源：)(.*)$/.exec(ln))) {
        const next = m[1] + toSingleLine(structured.src, true);
        if (next !== ln) { lines[i] = next; changed = true; }
      } else if (structured.note && (m = /^(- 備註：)(.*)$/.exec(ln))) {
        const next = m[1] + toSingleLine(structured.note);
        if (next !== ln) { lines[i] = next; changed = true; }
      }
    }
    if (!changed) return { ok: false, reason: '結構化欄位內容與現有文件相同或未匹配到欄位行' };
    return { ok: true, content: lines.join(eol) };
  }

  // 情況 2：指定單一欄位的整欄或局部詞句替換
  const fieldMatchers = {
    title: /^(###\s+\d+\.\s+)(.*)$/,
    cost: /^(- 成本：)(.*)$/,
    human: /^(- (?:簡單講|說人話)：)(.*)$/,
    gain: /^(- 收益：)(.*)$/,
    src: /^(- 來源：)(.*)$/,
    note: /^(- 備註：)(.*)$/
  };
  const fKey = ed.fieldKey || ({
    '.card-h .t': 'title', '.t': 'title',
    '.human': 'human',
    '.v.cost': 'cost', '.cost': 'cost',
    '.v.gain': 'gain', '.gain': 'gain',
    '.v.note': 'note', '.note': 'note',
    '.src .body': 'src', '.src': 'src'
  }[ed.fieldSel] || '');

  const cleanAfter = toSingleLine(
    String(ed.after || '').replace(/^(?:###\s*(?:\d+\.\s*)?|[-*•]\s*(?:\*\*)?(?:標題|建議|簡單講|說人話|成本|收益|來源|備註)(?:\*\*)?\s*[：:]\s*)/, ''),
    fKey === 'src'
  );

  if (ed.n && fKey && fieldMatchers[fKey]) {
    const re = fieldMatchers[fKey];
    for (let i = startLine; i < endLine; i++) {
      const m = re.exec(lines[i]);
      if (!m) continue;
      const prefix = m[1], body = m[2];
      let nextBody = null;
      if (ed.isFullField) {
        nextBody = cleanAfter;
      } else {
        nextBody = replaceSubstringMdAware(body, ed.before, cleanAfter);
      }
      if (nextBody !== null && nextBody !== body) {
        lines[i] = prefix + nextBody;
        return { ok: true, content: lines.join(eol) };
      }
    }
  }

  // 情況 3：在鎖定條目範圍（或節首導讀 / docs 長文）內做局部詞句匹配
  for (let i = startLine; i < endLine; i++) {
    if (/^<!--/.test(lines[i])) continue;
    const replaced = replaceSubstringMdAware(lines[i], ed.before, cleanAfter || ed.after);
    if (replaced !== null && replaced !== lines[i]) {
      lines[i] = replaced;
      return { ok: true, content: lines.join(eol) };
    }
  }

  return { ok: false, reason: `在目標範圍內找不到原文「${String(ed.before || '').slice(0, 36)}」` };
}

export function applyEditsBatch(editList) {
  const fileContents = new Map(); // abs -> { rel, text, orig }
  const appliedIds = [];
  const skipped = [];

  for (const ed of editList) {
    if (!ed || ed.kind !== 'replace') {
      skipped.push({ id: ed?.id, reason: '備註卡（note）不直接改動正文' });
      continue;
    }
    const target = resolveBookFile(ed);
    if (!target) {
      skipped.push({ id: ed.id, reason: `找不到對應 Markdown 文件（${ed.file || ed.sec || '未知'}）` });
      continue;
    }
    if (!fileContents.has(target.abs)) {
      const raw = readFileSync(target.abs, 'utf8');
      fileContents.set(target.abs, { rel: target.rel, text: raw, orig: raw });
    }
    const entry = fileContents.get(target.abs);
    const res = applyOneEditToMarkdown(entry.text, ed);
    if (res.ok) {
      entry.text = res.content;
      appliedIds.push(ed.id);
    } else {
      skipped.push({ id: ed.id, loc: `第 ${ed.sec} 節第 ${ed.n} 條`, reason: res.reason });
    }
  }

  const touchedRelFiles = [];
  for (const [abs, info] of fileContents) {
    if (info.text !== info.orig) {
      writeFileSync(abs, info.text, 'utf8');
      touchedRelFiles.push(info.rel);
    }
  }

  return { appliedIds, skipped, touchedRelFiles };
}

const server = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') {
    setCors(req, res);
    res.writeHead(204);
    res.end();
    return;
  }

  if (!isAllowedOrigin(req.headers.origin || '')) {
    sendJson(req, res, 403, { ok: false, error: 'Origin not allowed' });
    return;
  }

  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);

  if (req.method === 'GET' && url.pathname === '/status') {
    const branch = runGit(['rev-parse', '--abbrev-ref', 'HEAD']).stdout || 'main';
    const remote = runGit(['remote', 'get-url', 'origin']).stdout || '';
    sendJson(req, res, 200, { ok: true, branch, remote, root: ROOT });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/save') {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 5 * 1024 * 1024) req.destroy();
    });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        const editList = Array.isArray(payload.edits) ? payload.edits : [];
        const doPush = payload.push !== false;
        if (!editList.length) {
          sendJson(req, res, 400, { ok: false, error: '沒有可保存的改動項目' });
          return;
        }

        const { appliedIds, skipped, touchedRelFiles } = applyEditsBatch(editList);
        if (!touchedRelFiles.length) {
          sendJson(req, res, 200, {
            ok: false,
            appliedIds: [],
            skipped,
            error: skipped.length
              ? `未能匹配寫入（${skipped[0].loc || ''} ${skipped[0].reason}）`
              : '沒有產生實際文件變更（可能已經保存過）'
          });
          return;
        }

        // 檢查統計數字是否需要同步（例如增減了來源鏈接或改了證據等級）
        const stageFiles = [...touchedRelFiles];
        const chk = spawnSync(process.execPath, [join(ROOT, 'tools', 'sync-stats.mjs'), '--check'], {
          cwd: ROOT,
          encoding: 'utf8'
        });
        if (chk.status !== 0) {
          spawnSync(process.execPath, [join(ROOT, 'tools', 'sync-stats.mjs'), '--no-screenshot'], {
            cwd: ROOT,
            encoding: 'utf8'
          });
          for (const extra of ['README.md', 'index.html', 'tools/og.html', 'docs/引用对照.md', 'updates.json']) {
            if (existsSync(join(ROOT, extra))) stageFiles.push(extra);
          }
        }

        const addRes = runGit(['add', '--', ...new Set(stageFiles)]);
        if (addRes.code !== 0) {
          sendJson(req, res, 500, { ok: false, error: 'git add 失敗：' + addRes.stderr });
          return;
        }

        const defaultMsg = `edit: update ${appliedIds.length} item(s) in ${touchedRelFiles.join(', ')}`;
        const commitMsg = String(payload.commitMessage || '').trim() || defaultMsg;
        const commitRes = runGit(['commit', '-m', commitMsg]);
        if (commitRes.code !== 0) {
          sendJson(req, res, 500, {
            ok: false,
            error: 'git commit 失敗：' + (commitRes.stderr || commitRes.stdout)
          });
          return;
        }

        const commitHash = runGit(['rev-parse', '--short', 'HEAD']).stdout;
        let pushed = false;
        let pushError = '';
        if (doPush) {
          const pushRes = runGit(['push', 'origin', 'HEAD']);
          if (pushRes.code === 0) {
            pushed = true;
          } else {
            pushError = pushRes.stderr || pushRes.stdout;
          }
        }

        sendJson(req, res, 200, {
          ok: true,
          appliedIds,
          skipped,
          files: touchedRelFiles,
          commitHash,
          pushed,
          pushError
        });
      } catch (err) {
        sendJson(req, res, 500, { ok: false, error: String(err && err.message ? err.message : err) });
      }
    });
    return;
  }

  sendJson(req, res, 404, { ok: false, error: 'Not found' });
});

// 僅在直接執行時啟動監聽（方便單元測試 import applyEditsBatch）
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  server.listen(PORT, HOST, () => {
    console.log(`✦ HowToLiveBetter 本地保存與 GitHub 推送服務已啟動：http://${HOST}:${PORT}`);
    console.log(`  倉庫目錄：${ROOT}`);
    console.log('  保持此終端窗口開啟，即可在 Chrome 側邊改稿台一鍵「寫入並推送到 GitHub」（按 Ctrl+C 停止）。');
  });
}
