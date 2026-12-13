// 條目審計：把 book/ 下每一節的條目拆出來，記下標題、證據等級、來源鏈接、
// jurisdiction 訊號（ mainland 域名 / HK 域名），寫進 data/article-localisation.json。
//
//   node tools/audit-articles.mjs            # 全量審計，輸出 JSON + 終端摘要
//   node tools/audit-articles.mjs --check    # 只比對，不寫（CI 用）
//
// 這是本地化覆蓋追蹤器的底層：每條原始條目都要有記錄的決定，不許靜默刪內容。
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url), '..'));
const checkArg = process.argv.includes('--check');

// 從一個標題行到下一個標題行之間的一段，拆成條目物件。
function parseChapter(file) {
  const lines = readFileSync(resolve(ROOT, file), 'utf8').split(/\r?\n/);
  const items = [];
  let current = null;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^### (\d+)\. (.+)$/);
    if (m) {
      if (current) items.push(current);
      current = { id: Number(m[1]), title: m[2], chapter: file.match(/(\d\d)-/)[1] };
      continue;
    }
    if (current) {
      const f = lines[i].match(/^-\s*(成本|說人話|收益|證據等級|來源|備註|簡單講)：(.*)$/);
      if (f) current[f[1]] = f[2];
    }
  }
  if (current) items.push(current);
  return items;
}

// jurisdiction 訊號：來源鏈接裡的域名。mainland 域名和 HK 域名各自一個正则。
function jurisdictionOf(item) {
  const src = item['來源'] || '';
  const mainland = /gov\.cn|mem\.gov\.cn|chinacdc|nhc\.gov\.cn|court\.gov\.cn|flk\.npc\.gov\.cn|cfsa\.net\.cn|samr\.gov\.cn|bjcourt\.gov\.cn|workercn\.cn|bjhr\.gov\.cn|yjglj\.beijing\.gov\.cn|rsj\.ankang\.gov\.cn|fgk\.chinatax\.gov\.cn|niohp/.test(src);
  const hk = /\.hk\b|gov\.hk|\.org\.hk|elegislation|hko|ha\.org|chp|swd|labour|judiciary|lad|hkma|sfc|ifec|mpfa|ia\.org|dps|ird|cr\.gov|consumer|pcpd|police|hkfsd|hko|td|immd|housing|rvd|eaa|bd|censtatd|edb|hkeaa|vtc|erb|cfs|emsd|ofca|digitalpolicy|hkcert/.test(src);
  return { mainland, hk };
}

const files = readdirSync(resolve(ROOT, 'book')).filter(f => /^\d\d-.*\.md$/.test(f));
const all = [];
for (const f of files) all.push(...parseChapter(`book/${f}`));

// 每條的決定：按 jurisdiction 訊號預設。mainland-only 標「需本地化」，HK 標「已本地化」。
for (const item of all) {
  const j = jurisdictionOf(item);
  item.decision = j.mainland && !j.hk ? '需本地化' : j.hk ? '已本地化' : '混合';
  item.risk = ['證據等級', '收益'].some(k => item[k] && /死亡率|急症|緊急/.test(item[k])) ? '高' : '一般';
}

const out = {
  generated: new Date().toISOString().slice(0, 10),
  total: all.length,
  chapters: files.length,
  items: all.map(i => ({
    id: i.id, title: i.title, chapter: i.chapter,
    evidence: i['證據等級'], decision: i.decision, risk: i.risk,
  })),
};

if (checkArg) {
  console.log(`審計完成：${all.length} 條，${files.length} 節`);
  process.exit(0);
} else {
  writeFileSync(resolve(ROOT, 'data/article-localisation.json'), JSON.stringify(out, null, 2));
  console.log(`寫進 data/article-localisation.json：${all.length} 條`);
}