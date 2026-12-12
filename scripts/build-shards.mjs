#!/usr/bin/env node
/**
 * data/codes/*.json → app/data/ 묶음 파일로 변환 (아티팩트 게시용)
 * - 아티팩트는 한 번에 256개 파일까지 올릴 수 있어 기준 1,600여 건을 몇 MB 단위 묶음으로 합친다.
 * - 같은 코드타입·분야(코드 앞 2자리)끼리 묶는다.
 *
 * 사용법: node scripts/build-shards.mjs [--max-mb 4]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'data', 'codes');
const OUT = path.join(ROOT, 'app', 'data');
const i = process.argv.indexOf('--max-mb');
const MAX_BYTES = (i > 0 ? Number(process.argv[i + 1]) : 4) * 1024 * 1024;

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const index = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'index.json'), 'utf8'));
const files = fs.readdirSync(SRC).filter((f) => f.endsWith('.json')).sort();

// 표 복원: 셀 안 줄바꿈으로 갈라진 표를 "| a | b | c |" 행으로 되돌린다.
// 내보내기 결과에서 새 셀은 "| "로 시작하는 줄, 행 끝은 "|"만 있는 줄이다.
function fixTables(text) {
  if (!text.includes('[표]')) return text;
  return text.replace(/\[표\]\n([\s\S]*?)\n\[\/표\]/g, (_, body) => {
    const lines = body.split('\n');
    const head = [], rows = [];
    let row = null, cell = null;
    const pushCell = () => { if (cell !== null) { row.push(cell.trim()); cell = null; } };
    const pushRow = () => { pushCell(); if (row && row.length) rows.push('| ' + row.join(' | ') + ' |'); row = null; };
    for (const ln of lines) {
      const t = ln.trimEnd();
      if (t === '|') { pushRow(); continue; }
      if (t.startsWith('| ') || t === '| ') { if (!row) row = []; pushCell(); cell = t.slice(2); continue; }
      if (row) cell = (cell ?? '') + ' ' + t.trim();
      else if (t.trim()) head.push(t.trim());
    }
    pushRow();
    return '[표]\n' + (head.length ? head.join(' ') + '\n' : '') + rows.join('\n') + '\n[/표]';
  });
}

// 그림: 기호 텍스트(symbols.json)로 바꿀 수 있으면 ⟪id|텍스트⟫, 아니면 ⟪id|⟫ (화면에서 원본 그림 표시), 점·여백 그림은 삭제
const IMG = fs.existsSync(path.join(ROOT, 'data', 'images.json')) ? JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'images.json'), 'utf8')) : {};
const SYM = fs.existsSync(path.join(ROOT, 'data', 'symbols.json')) ? JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'symbols.json'), 'utf8')) : { symbols: {}, blank: [] };
const BLANK = new Set(SYM.blank);
function imgTokens(text, used) {
  return text.replace(/ ?\[그림#([0-9a-z]+)(?::[^\]]*)?\] ?/g, (m, id) => {
    if (BLANK.has(id)) return ' ';
    used.add(id);
    return `⟪${id}|${SYM.symbols[id] || ''}⟫`;
  });
}

const groups = new Map();
for (const f of files) {
  const c = JSON.parse(fs.readFileSync(path.join(SRC, f), 'utf8'));
  const slim = {
    t: c.codeType,
    c: c.code,
    n: c.name,
    v: c.version,
    u: c.updateDate,
    s: (c.sections || []).map((s) => [s.sort, s.level, s.label || '', s.title || '', imgTokens(c.conv >= 2 ? (s.text || '') : fixTables(s.text || ''), (c._used ||= new Set()))]),
  };
  Object.defineProperty(slim, '_used', { value: c._used || new Set(), enumerable: false });
  const g = `${c.codeType}_${String(c.code).slice(0, 2)}`;
  if (!groups.has(g)) groups.set(g, []);
  groups.get(g).push(slim);
}

const shards = [];
for (const [g, list] of groups) {
  let cur = [], size = 0, part = 0;
  const flush = () => {
    if (!cur.length) return;
    const name = `${g}${part ? '_' + part : ''}.json`;
    const body = JSON.stringify(cur);
    fs.writeFileSync(path.join(OUT, name), body);
    const pack = {};
    for (const c of cur) for (const id of c._used) if (IMG[id]) pack[id] = IMG[id].src;
    if (Object.keys(pack).length) { fs.mkdirSync(path.join(OUT, 'img'), { recursive: true }); fs.writeFileSync(path.join(OUT, 'img', name), JSON.stringify(pack)); }
    shards.push({ file: name, codes: cur.map((x) => `${x.t} ${x.c}`), bytes: Buffer.byteLength(body) });
    cur = []; size = 0; part++;
  };
  for (const c of list) {
    const b = Buffer.byteLength(JSON.stringify(c));
    if (size + b > MAX_BYTES && cur.length) flush();
    cur.push(c); size += b;
  }
  flush();
}

const bodySet = new Set(shards.flatMap((s) => s.codes));
const slimIndex = index.map((c) => [c.codeType, c.code, c.name, c.version, c.updateDate, (c.parents || []).slice(1).join(' > '), bodySet.has(`${c.codeType} ${c.code}`) ? 1 : 0]);
fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify(slimIndex));
const rank = (f) => (f.startsWith('KDS_') || f.startsWith('KCS_') ? 0 : 1);
shards.sort((x, y) => rank(x.file) - rank(y.file) || x.file.localeCompare(y.file));
fs.writeFileSync(path.join(OUT, 'shards.json'), JSON.stringify(shards.map(({ file, bytes, codes }) => ({ file, bytes, core: rank(file) === 0, codes }))));

const total = shards.reduce((a, s) => a + s.bytes, 0);
console.log(`기준 ${files.length}건 → 묶음 ${shards.length}개, 본문 ${(total / 1024 / 1024).toFixed(1)}MB, 가장 큰 묶음 ${(Math.max(...shards.map((s) => s.bytes)) / 1024 / 1024).toFixed(1)}MB`);
