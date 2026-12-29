// 香港化品質檢查（HK Edition QA）
//
// 檢查各節正文（book/*.md）仍未香港化嘅內地機構連結、內地用語、舊式熱線與貨幣寫法。
//
// 用法：
//   node tools/check-hk.mjs            # 列出所有問題（有 cn_url 或 cn_term 則退出碼 1）
//   node tools/check-hk.mjs --stat     # 只顯示分類與章節統計
//   node tools/check-hk.mjs --missing  # 加查法律/金錢/民生章節缺乏香港官方來源嘅條目
//   node tools/check-hk.mjs --file 05  # 只查檔名包含「05」嘅章節
//   node tools/check-hk.mjs --json     # 以 JSON 輸出，方便批量重寫排期
//
// 切行用 /\r?\n/，理由見 check-refs.mjs 文件頭。
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const STAT = args.includes('--stat');
const MISSING = args.includes('--missing');
const JSON_OUT = args.includes('--json');
const fileIdx = args.indexOf('--file');
const FILE_FILTER = fileIdx >= 0 ? args[fileIdx + 1] : null;

const CN_URL_PAT = /https?:\/\/[^\s)>]*(?:\.gov\.cn|court\.gov\.cn|chinatax\.gov\.cn|baike\.baidu\.com|12345|12315|12306\.cn|chsi\.com\.cn|cscse\.edu\.cn)[^\s)>]*/gi;

const CN_TERM_RULES = [
  [/社保|五險一金|公積金|職工醫保|城鎮戶口|農村戶口|戶口本|低保|救助站|勞動仲裁|專項附加扣除/, '內地制度詞'],
  [/4S\s*店|三甲|三級醫院|人民醫院|交警|派出所|京東|淘寶|拼多多|高鐵/, '內地機構/平台'],
  [/12345|12308|12356|12355|12333/, '內地熱線'],
  [/微信|支付寶/, '內地支付/通訊'],
  [/身分證/, '應寫「身份證」'],
  [/(?<![港美歐日加澳新台英單多新元幾])(?<![\u4e00-\u9fff]單)元(?=[以內下上，。；、（）\s])/, '疑為未標幣種「元」'],
  [/(?:打|撥打|致電|急救|報警|救護|熱線)[^\n。；]{0,6}(?<!\d)(110|119|120)(?!\d)/, '疑為內地緊急電話'],
];

// 法律、金錢、醫療、福利、勞工、物業等高度受香港法例與制度影響嘅章節
const HK_SOURCE_SECS = new Set([5, 7, 8, 9, 10, 11, 12, 14, 15, 17, 18, 19, 21, 24, 25, 26, 27, 31, 33]);
const HK_DOMAIN_PAT = /https?:\/\/[^\s)>]*(?:\.gov\.hk|\.org\.hk|\.edu\.hk|elegislation\.gov\.hk|ha\.org\.hk|hkma\.gov\.hk|sfc\.hk|mpfa\.org\.hk|compcomm\.hk|judiciary\.hk|smokefree\.hk|clic\.org\.hk|pcpd\.org\.hk|eoc\.org\.hk|ia\.org\.hk|fdrc\.org\.hk|pmsa\.org\.hk|mchk\.org\.hk|hkicpa\.org\.hk|hkcpa\.org\.hk)[^\s)>]*/i;

const issues = [];
const byType = { cn_url: 0, cn_term: 0, no_hk_source: 0 };
const byFile = new Map();
let totalItems = 0;

const files = readdirSync(resolve(ROOT, 'book'))
  .filter(f => /^\d\d-.*\.md$/.test(f))
  .filter(f => !FILE_FILTER || f.includes(FILE_FILTER))
  .sort();

for (const f of files) {
  const sec = Number(f.slice(0, 2));
  const text = readFileSync(resolve(ROOT, 'book', f), 'utf8');
  const lines = text.split(/\r?\n/);

  let no = 0;
  let title = '';
  let startLine = 0;
  let bodyLines = [];
  let sourceLine = '';

  const flush = () => {
    if (!no) return;
    totalItems++;
    const body = bodyLines.join('\n');
    const record = (type, label, sample, lineNo) => {
      issues.push({ file: f, sec, no, line: lineNo, type, label, sample });
      byType[type]++;
      const entry = byFile.get(f) ?? { cn_url: 0, cn_term: 0, no_hk_source: 0 };
      entry[type]++;
      byFile.set(f, entry);
    };

    for (const { text: l, lineNo } of bodyLines) {
      for (const m of l.matchAll(CN_URL_PAT)) {
        record('cn_url', '內地連結', m[0].slice(0, 80), lineNo);
      }
      const lineNoUrls = l.replace(/https?:\/\/[^\s)>]+/gi, '');
      for (const [pat, label] of CN_TERM_RULES) {
        const m = pat.exec(label === '內地熱線' || label === '疑為內地緊急電話' ? lineNoUrls : l);
        if (!m) continue;
        // 排除「單元」「多元」「元件」「元素」「紀元」「歐元」「美元」等正常詞彙
        if (label === '疑為未標幣種「元」') {
          const idx = m.index;
          const prev = l[idx - 1] || '';
          if ('單多紀元開公二三四五六七八九十百千萬億港美歐日加澳新台英'.includes(prev)) continue;
        }
        record('cn_term', label, m[0], lineNo);
      }
    }

    if (MISSING && HK_SOURCE_SECS.has(sec)) {
      if (!HK_DOMAIN_PAT.test(sourceLine) && !HK_DOMAIN_PAT.test(body)) {
        record('no_hk_source', '缺少香港官方來源', title.slice(0, 40), startLine);
      }
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const hm = /^### (\d+)\.\s*(.+)$/.exec(l);
    if (hm) {
      flush();
      no = Number(hm[1]);
      title = hm[2].trim();
      startLine = i + 1;
      bodyLines = [{ text: l, lineNo: i + 1 }];
      sourceLine = '';
      continue;
    }
    if (!no) continue;
    bodyLines.push({ text: l, lineNo: i + 1 });
    if (/^- 來源：/.test(l)) sourceLine = l;
  }
  flush();
}

const blocking = byType.cn_url + byType.cn_term;

if (JSON_OUT) {
  console.log(JSON.stringify({ totalItems, byType, byFile: Object.fromEntries(byFile), issues }, null, 2));
  process.exit(blocking > 0 ? 1 : 0);
}

console.log(`掃描 ${files.length} 個章節、${totalItems} 條條目：`);
console.log(`  內地連結 (cn_url)：${byType.cn_url}`);
console.log(`  內地用語 (cn_term)：${byType.cn_term}`);
if (MISSING) console.log(`  欠缺香港官方來源 (no_hk_source)：${byType.no_hk_source}`);

if (byFile.size > 0) {
  console.log('\n按章節分布（問題數由高到低）：');
  const sorted = [...byFile.entries()].sort((a, b) => {
    const sa = a[1].cn_url + a[1].cn_term + (MISSING ? a[1].no_hk_source : 0);
    const sb = b[1].cn_url + b[1].cn_term + (MISSING ? b[1].no_hk_source : 0);
    return sb - sa;
  });
  for (const [f, c] of sorted) {
    const parts = [];
    if (c.cn_url) parts.push(`連結 ${c.cn_url}`);
    if (c.cn_term) parts.push(`用語 ${c.cn_term}`);
    if (MISSING && c.no_hk_source) parts.push(`欠HK來源 ${c.no_hk_source}`);
    console.log(`  ${f.padEnd(36)} ${parts.join('，')}`);
  }
}

if (!STAT && issues.length > 0) {
  console.log('\n明細（最多顯示 80 條，用 --json 看全部）：');
  for (const it of issues.slice(0, 80)) {
    console.log(`  ${it.file}:${it.line} 第 ${it.no} 條 [${it.label}] ${it.sample}`);
  }
  if (issues.length > 80) console.log(`  …另有 ${issues.length - 80} 條`);
}

if (blocking === 0) {
  console.log('\n香港化用語與連結檢查通過。');
} else {
  process.exit(1);
}
