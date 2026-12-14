#!/usr/bin/env node
/**
 * 死 CSS 探测：找出「CSS 里定义了、但源码/脚本/HTML 里从未出现过」的 class。
 *
 * 用法：node scripts/dead-css.mjs [--json]
 *
 * 判据是**宽松的**——只要 class 名作为标识符出现在 src/、scripts/、index.html 的任意位置
 * （包括注释、字符串、审计脚本），就算「被用到」。这样只会**漏报死代码，不会误报**，
 * 删之前仍然要人看一眼：动态拼出来的修饰类（如 `is-${tone}`）不会被识别，
 * 这类名字以 `is-` / `has-` 开头，输出里单独标注，**不要直接删**。
 *
 * 本工具只读，不写文件；删除请单独做，并用 git diff + 视觉/审计门禁复核。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, extname, relative } from 'node:path';

const ROOT = process.cwd();
const CSS_DIR = 'src/styles';
const USAGE_DIRS = ['src', 'scripts'];
const USAGE_EXT = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.jsx', '.html', '.json']);
const SELF = relative(ROOT, new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')).replace(/\\/g, '/');

function walk(dir, out = []) {
  let entries;
  try { entries = readdirSync(dir); } catch { return out; }
  for (const name of entries) {
    if (name === 'node_modules' || name === '.git' || name === 'dist') continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/* ---------- 1. 收集所有出现过的标识符（宁多勿少） ---------- */
const used = new Set();
let usedFileCount = 0;
const usageSources = [];
for (const d of USAGE_DIRS) usageSources.push(...walk(join(ROOT, d)));
usageSources.push(join(ROOT, 'index.html'));
for (const f of usageSources) {
  const rel = relative(ROOT, f).replace(/\\/g, '/');
  if (rel === SELF) continue;
  if (!USAGE_EXT.has(extname(f).toLowerCase()) && !f.endsWith('index.html')) continue;
  const text = readFileSync(f, 'utf8');
  for (const m of text.matchAll(/[A-Za-z_][A-Za-z0-9_-]*/g)) used.add(m[0]);
  usedFileCount++;
}

/* ---------- 2. 解析 CSS：只在选择器里取 class ---------- */
function blankComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

const dead = [];
for (const f of walk(join(ROOT, CSS_DIR))) {
  if (extname(f).toLowerCase() !== '.css') continue;
  const text = blankComments(readFileSync(f, 'utf8'));
  const rel = relative(ROOT, f).replace(/\\/g, '/');
  const stack = []; // 'rule' | 'keyframes'
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '{') {
      let s = i;
      while (s > 0 && !'{};'.includes(text[s - 1])) s--;
      const sel = text.slice(s, i).trim();
      const inKeyframes = stack[stack.length - 1] === 'keyframes';
      if (sel.startsWith('@')) {
        stack.push(/@(-\w+-)?keyframes/.test(sel) ? 'keyframes' : 'at');
      } else {
        stack.push('rule');
        if (!inKeyframes) {
          const line = text.slice(0, i).split('\n').length;
          for (const m of sel.matchAll(/\.([A-Za-z_][A-Za-z0-9_-]*)/g)) {
            if (!used.has(m[1])) dead.push({ file: rel, line, cls: m[1], selector: sel.replace(/\s+/g, ' ') });
          }
        }
      }
    } else if (ch === '}') {
      stack.pop();
    }
  }
}

/* ---------- 3. 输出 ---------- */
const byFile = new Map();
for (const d of dead) {
  if (!byFile.has(d.file)) byFile.set(d.file, []);
  byFile.get(d.file).push(d);
}

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ usedFileCount, dead }, null, 2));
} else {
  for (const [file, rows] of [...byFile].sort()) {
    console.log(`\n== ${file} (${rows.length})`);
    for (const r of rows) {
      const dynamic = /^(is|has)-/.test(r.cls) ? '  ⚠️ 可能是动态拼的，删前确认' : '';
      console.log(`  L${r.line}  .${r.cls}${dynamic}\n      ${r.selector.slice(0, 120)}`);
    }
  }
  const classes = new Set(dead.map((d) => d.cls));
  console.log(`\n扫描 ${usedFileCount} 个源文件；死 class 定义 ${dead.length} 条（去重 ${classes.size} 个）`);
  console.log('提示：这是**可能**的死代码清单，删除前逐条确认；`is-*` / `has-*` 优先当活代码处理。');
}
