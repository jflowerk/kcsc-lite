#!/usr/bin/env node
/**
 * KCSC 건설기준 원문 내보내기 (kcsc-lite PoC용)
 *
 * 실장님 PC에서 1회 실행 → data/ 폴더에 JSON 생성 → 레포에 커밋/푸시
 * - API 키는 PC의 .env 파일에만 둔다 (레포에 올라가지 않음, .gitignore 처리)
 * - 외부 패키지 없음. Node 18 이상이면 바로 실행.
 *
 * 사용법:
 *   node scripts/export-kcsc.mjs                 # 기본: --set eval
 *   node scripts/export-kcsc.mjs --set eval      # eval 질문 관련 기준 + 같은 분야(2자리) 기준 전체
 *   node scripts/export-kcsc.mjs --set observed  # eval 질문에 실제 등장한 기준 84건만 (가장 가벼움)
 *   node scripts/export-kcsc.mjs --set core      # KDS + KCS 전체
 *   node scripts/export-kcsc.mjs --set all       # 전체 기준
 *   node scripts/export-kcsc.mjs --set changed   # 지난번 이후 바뀐 기준만 (주간 자동 갱신용)
 *   node scripts/export-kcsc.mjs --codes "KCS 142010,KDS 142050"
 *   옵션: --keep-html (원본 HTML도 함께 저장, 변환 품질 점검용)
 *         --keep-html-for "KDS 171000,KCS 142010" (지정한 기준만 원본 HTML 함께 저장)
 *         --dry-run   (목록만 받고 대상 건수만 출력)
 *
 * 출력:
 *   data/index.json            전체 기준 목록(본문 없음, 기준명 검색용)
 *   data/codes/{TYPE}_{CODE}.json  기준별 절 단위 원문
 *   data/manifest.json         내보내기 범위·건수·용량
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'data');
const CODES_DIR = path.join(DATA_DIR, 'codes');

// ---------- .env 읽기 (의존성 없이) ----------
function loadEnv() {
  for (const name of ['.env', '.env.local']) {
    const p = path.join(ROOT, name);
    if (!fs.existsSync(p)) continue;
    for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}
loadEnv();

const API_BASE = process.env.KCSC_API_BASE_URL || 'https://kcsc.re.kr/OpenApi';
const API_KEY = process.env.KCSC_API_KEY || '';

// ---------- 인자 ----------
const args = process.argv.slice(2);
const argVal = (k) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : undefined;
};
const SET = argVal('--set') || 'eval';
const CODES_ARG = argVal('--codes');
const KEEP_HTML = args.includes('--keep-html');
// 일부 기준만 원본 HTML 함께 저장 (변환 품질 대조용). 예: --keep-html-for "KDS 171000,KCS 142010"
const KEEP_HTML_FOR = new Set((argVal('--keep-html-for') || '').split(',').map((x) => x.trim()).filter(Boolean));
const DRY_RUN = args.includes('--dry-run');
const CONCURRENCY = 3;
const DELAY_MS = 250;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (m) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);
const keyOf = (c) => `${c.codeType} ${c.code}`;
const fileOf = (c) => `${c.codeType}_${c.code}.json`.replace(/[^A-Za-z0-9_.-]/g, '_');

// ---------- API ----------
async function api(endpoint) {
  const url = `${API_BASE}${endpoint}${endpoint.includes('?') ? '&' : '?'}key=${encodeURIComponent(API_KEY)}`;
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 30000);
      const res = await fetch(url, { signal: ctrl.signal });
      clearTimeout(t);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      lastErr = e;
      await sleep(1000 * 2 ** attempt);
    }
  }
  throw lastErr;
}

// ---------- HTML → 텍스트 (표는 | 구분 행으로 보존) ----------
const ENTITIES = { nbsp: ' ', lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", middot: '·', times: '×', plusmn: '±', deg: '°', le: '≤', ge: '≥', micro: 'µ', sup2: '²', sup3: '³' };
function decodeEntities(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z0-9]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}
// 그림 등록부: src → 짧은 id. 본문에는 [그림#id] 로 남기고, 목록은 data/images.json 에 저장해 나중에 수식 텍스트로 바꾼다.
export const IMAGES = new Map();  // id -> { src, alt, n, codes:Set }
let CUR_CODE = '';
function imgToken(tag) {
  const src = (tag.match(/src\s*=\s*["']([^"']+)["']/i) || [])[1] || '';
  const alt = ((tag.match(/alt\s*=\s*["']([^"']*)["']/i) || [])[1] || '').trim();
  if (!src) return alt ? ` [그림: ${alt}] ` : ' [그림] ';
  let h = 2166136261;
  for (let i = 0; i < src.length; i++) { h ^= src.charCodeAt(i); h = Math.imul(h, 16777619); }
  const id = (h >>> 0).toString(36);
  const rec = IMAGES.get(id) || { src, alt, n: 0, codes: new Set() };
  rec.n++; if (CUR_CODE) rec.codes.add(CUR_CODE); IMAGES.set(id, rec);
  return ` [그림#${id}${alt ? ': ' + alt : ''}] `;
}

// 셀 안쪽 HTML → 한 줄 텍스트
function inlineText(html) {
  let s = String(html || '');
  s = s.replace(/<img[^>]*>/gi, imgToken);
  s = s.replace(/<sup>([\s\S]*?)<\/sup>/gi, '^$1').replace(/<sub>([\s\S]*?)<\/sub>/gi, '_$1');
  s = s.replace(/<br\s*\/?>/gi, ' ').replace(/<\/(p|div|li)>/gi, ' ');
  s = s.replace(/<[^>]+>/g, '');
  return decodeEntities(s).replace(/[\s\u00a0]+/g, ' ').replace(/\|/g, '/').trim();
}
const attrNum = (attrs, name) => { const m = String(attrs).match(new RegExp(name + '\\s*=\\s*["\']?(\\d+)', 'i')); return m ? Math.max(1, Math.min(50, +m[1])) : 1; };

// 표 HTML → "| a | b |" 행. rowspan·colspan으로 병합된 칸은 해당 위치마다 같은 값을 채워 칸이 밀리지 않게 한다.
export function tableToText(tableHtml) {
  const caption = [];
  const cap = tableHtml.match(/<caption[^>]*>([\s\S]*?)<\/caption>/i);
  if (cap) caption.push(inlineText(cap[1]));
  const grid = [];
  const trs = [...tableHtml.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)];
  trs.forEach((tr, r) => {
    grid[r] = grid[r] || [];
    let col = 0;
    for (const cell of tr[1].matchAll(/<(td|th)([^>]*)>([\s\S]*?)<\/\1>/gi)) {
      while (grid[r][col] !== undefined) col++;
      const rs = attrNum(cell[2], 'rowspan'), cs = attrNum(cell[2], 'colspan');
      const text = inlineText(cell[3]);
      for (let i = 0; i < rs; i++) {
        grid[r + i] = grid[r + i] || [];
        for (let j = 0; j < cs; j++) grid[r + i][col + j] = text;
      }
      col += cs;
    }
  });
  const width = Math.max(0, ...grid.map((row) => (row ? row.length : 0)));
  const rows = grid.filter(Boolean).map((row) => '| ' + Array.from({ length: width }, (_, i) => row[i] ?? '').join(' | ') + ' |');
  // 셀에 담기지 않은 표 안 텍스트(제목 등)
  const loose = inlineText(tableHtml.replace(/<caption[\s\S]*?<\/caption>/gi, '').replace(/<tr[\s\S]*?<\/tr>/gi, ''));
  if (loose) caption.push(loose);
  return '\n[표]\n' + (caption.length ? caption.join(' ') + '\n' : '') + rows.join('\n') + '\n[/표]\n';
}

export function htmlToText(html) {
  if (!html) return '';
  let s = String(html);
  s = s.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '');
  // 표는 먼저 따로 변환해 자리표시자로 바꿔 둔다 (중첩 표는 안쪽부터)
  const tables = [];
  let guard = 0;
  while (/<table[\s>]/i.test(s) && guard++ < 200) {
    s = s.replace(/<table[^>]*>((?:(?!<table[\s>])[\s\S])*?)<\/table>/gi, (m) => { tables.push(tableToText(m)); return `\u0000T${tables.length - 1}\u0000`; });
  }
  s = s.replace(/<img[^>]*>/gi, imgToken);
  s = s.replace(/<sup>([\s\S]*?)<\/sup>/gi, '^$1');
  s = s.replace(/<sub>([\s\S]*?)<\/sub>/gi, '_$1');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|li|h[1-6])>/gi, '\n').replace(/<li[^>]*>/gi, '\n- ');
  s = s.replace(/<[^>]+>/g, '');
  s = decodeEntities(s);
  s = s.replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n');
  s = s.replace(/\u0000T(\d+)\u0000/g, (_, i) => tables[+i]);
  s = s.replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

// ---------- 대상 선정 ----------
function loadEvalCodes() {
  const p = path.join(ROOT, 'eval', 'questions.seed.jsonl');
  if (!fs.existsSync(p)) return [];
  const set = new Set();
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    for (const c of JSON.parse(line).observed_codes || []) set.add(c.trim());
  }
  return [...set];
}

// 증분 갱신: 이전 목록(index.json)과 비교해 새로 생겼거나 버전·개정일이 바뀐 기준, 또는 옛 변환 방식 파일만 다시 받는다
let PREV = new Map();
function isChanged(c) {
  const p = PREV.get(keyOf(c));
  const file = path.join(CODES_DIR, fileOf(c));
  if (!p || !fs.existsSync(file)) return true;
  if (String(p.version ?? '') !== String(c.version ?? '') || String(p.updateDate ?? '') !== String(c.updateDate ?? '')) return true;
  try { return (JSON.parse(fs.readFileSync(file, 'utf8')).conv || 0) < 3; } catch { return true; }
}

function selectTargets(all) {
  if (CODES_ARG) {
    const want = new Set(CODES_ARG.split(',').map((s) => s.trim()));
    return all.filter((c) => want.has(keyOf(c)));
  }
  if (SET === 'all') return all;
  if (SET === 'changed') return all.filter((c) => isChanged(c));
  if (SET === 'core') return all.filter((c) => c.codeType === 'KDS' || c.codeType === 'KCS');
  const observed = new Set(loadEvalCodes());
  if (SET === 'observed') return all.filter((c) => observed.has(keyOf(c)));
  // eval: 등장 기준 + 같은 코드타입·같은 분야(코드 앞 2자리) 전체
  const groups = new Set([...observed].map((k) => {
    const [t, code] = k.split(' ');
    return `${t}:${(code || '').slice(0, 2)}`;
  }));
  return all.filter((c) => observed.has(keyOf(c)) || groups.has(`${c.codeType}:${String(c.code).slice(0, 2)}`));
}

// ---------- 메인 ----------
async function main() {
  if (!API_KEY) {
    console.error('KCSC_API_KEY가 없습니다. kcsc-lite 폴더에 .env 파일을 만들고 KCSC_API_KEY=발급키 를 넣어주세요.');
    process.exit(1);
  }
  fs.mkdirSync(CODES_DIR, { recursive: true });

  log('기준 목록(CodeList) 조회 중...');
  const list = await api('/CodeList');
  if (!Array.isArray(list)) throw new Error('CodeList 응답이 배열이 아닙니다: ' + JSON.stringify(list).slice(0, 200));
  log(`전체 ${list.length}건`);

  const indexPath = path.join(DATA_DIR, 'index.json');
  const prevList = fs.existsSync(indexPath) ? JSON.parse(fs.readFileSync(indexPath, 'utf8')) : [];
  PREV = new Map(prevList.map((c) => [`${c.codeType} ${c.code}`, c]));
  // 안전장치: 목록이 이전보다 10% 넘게 줄었으면 API 이상으로 보고 아무것도 덮어쓰지 않고 중단
  if (prevList.length && list.length < prevList.length * 0.9) {
    console.error(`중단: 기준 목록이 ${prevList.length}건 → ${list.length}건으로 크게 줄었습니다. API 응답 이상으로 보고 데이터를 바꾸지 않았습니다.`);
    process.exit(2);
  }
  if (SET === 'changed' && fs.existsSync(path.join(DATA_DIR, 'images.json'))) {
    // 증분일 때는 기존 그림 목록에 이어 붙인다
    for (const [id, r] of Object.entries(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'images.json'), 'utf8')))) IMAGES.set(id, { ...r, codes: new Set(r.codes || []) });
  }

  const index = list.map((c) => ({
    codeType: c.codeType,
    code: c.code,
    fullCode: c.fullCode,
    name: c.name,
    version: c.version ?? null,
    updateDate: c.updateDate ?? null,
    category: c.listParentCodes?.[1]?.name ?? null,
    parents: (c.listParentCodes || []).map((p) => p.name),
  }));
  if (!DRY_RUN) fs.writeFileSync(indexPath, JSON.stringify(index));

  const targets = selectTargets(list);
  const byType = targets.reduce((m, c) => ((m[c.codeType] = (m[c.codeType] || 0) + 1), m), {});
  log(`범위 '${CODES_ARG ? 'codes' : SET}': ${targets.length}건 ${JSON.stringify(byType)}`);
  if (DRY_RUN) return;

  let done = 0, ok = 0, empty = 0, failed = [];
  const kept = [];
  const queue = [...targets];
  async function worker() {
    while (queue.length) {
      const c = queue.shift();
      try {
        const d = await api(`/CodeViewer/${c.codeType}/${c.fullCode}`);
        const detail = Array.isArray(d) ? d[0] : d;
        const items = detail?.list || [];
        CUR_CODE = keyOf(c);
        if (!items.length) {
          empty++;
          // 안전장치: 이전에 본문이 있던 기준이 빈 응답이면 기존 파일을 지우지 않고 유지
          const old = path.join(CODES_DIR, fileOf(c));
          if (fs.existsSync(old) && (JSON.parse(fs.readFileSync(old, 'utf8')).sections || []).length) { kept.push(keyOf(c)); continue; }
        }
        const out = {
          conv: 3,  // 변환 버전 (2 = 병합 셀 펼침, 3 = 그림 주소 보존)
          codeType: c.codeType,
          code: c.code,
          fullCode: c.fullCode,
          name: c.name,
          version: c.version ?? null,
          updateDate: c.updateDate ?? null,
          sections: items
            .sort((a, b) => a.sort - b.sort)
            .map((it) => ({
              sort: it.sort,
              level: it.level,
              label: it.label ?? '',
              title: it.title ?? '',
              text: htmlToText(it.contents),
              ...(KEEP_HTML || KEEP_HTML_FOR.has(keyOf(c)) ? { html: it.contents } : {}),
            })),
        };
        fs.writeFileSync(path.join(CODES_DIR, fileOf(c)), JSON.stringify(out));
        ok++;
      } catch (e) {
        failed.push(`${keyOf(c)}: ${e.message}`);
      } finally {
        done++;
      }
      if (done % 20 === 0 || done === targets.length) log(`${done}/${targets.length} (실패 ${failed.length})`);
      await sleep(DELAY_MS);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  // 실패·빈 응답 유지 기준은 목록에 이전 버전을 남겨 다음 실행 때 다시 받게 한다
  const retry = new Set([...kept, ...failed.map((x) => x.split(':')[0])]);
  if (retry.size) {
    const fixed = index.map((e) => { const k = `${e.codeType} ${e.code}`; const p = PREV.get(k); return retry.has(k) && p ? { ...e, version: p.version ?? null, updateDate: p.updateDate ?? null } : e; });
    fs.writeFileSync(indexPath, JSON.stringify(fixed));
  }

  // 목록에서 사라진(폐지된) 기준은 본문 파일도 정리
  const nowKeys = new Set(list.map(keyOf));
  const removed = [...PREV.values()].filter((p) => !nowKeys.has(`${p.codeType} ${p.code}`));
  for (const p of removed) { const f = path.join(CODES_DIR, `${p.codeType}_${p.code}.json`.replace(/[^A-Za-z0-9_.-]/g, '_')); if (fs.existsSync(f)) fs.unlinkSync(f); }

  // 변경 보고서 (커밋 메시지·GitHub 요약에 사용)
  const failedKeys = new Set(failed.map((x) => x.split(':')[0]));
  const changes = targets.filter((c) => !failedKeys.has(keyOf(c)) && !kept.includes(keyOf(c))).map((c) => {
    const p = PREV.get(keyOf(c));
    return { code: keyOf(c), name: (c.name || '').trim(), kind: p ? 'updated' : 'added', from: p ? `${p.version ?? ''} ${p.updateDate ?? ''}`.trim() : '', to: `${c.version ?? ''} ${c.updateDate ?? ''}`.trim() };
  });
  const report = { at: new Date().toISOString(), set: CODES_ARG ? 'codes' : SET, added: changes.filter((x) => x.kind === 'added').length, updated: changes.filter((x) => x.kind === 'updated').length, removed: removed.map((p) => `${p.codeType} ${p.code} ${(p.name || '').trim()}`), kept, failed, changes };
  fs.writeFileSync(path.join(DATA_DIR, 'changes.json'), JSON.stringify(report, null, 1));
  const md = [`## KCSC 건설기준 갱신 (${report.at.slice(0, 10)})`, '', `- 범위: ${report.set} · 신규 ${report.added}건 · 개정 ${report.updated}건 · 폐지 ${removed.length}건 · 실패 ${failed.length}건 · 빈 응답 유지 ${kept.length}건`, ''];
  if (SET !== 'all') for (const x of changes.slice(0, 100)) md.push(`- ${x.kind === 'added' ? '신규' : '개정'} ${x.code} ${x.name}${x.from ? ` (${x.from} → ${x.to})` : ''}`);
  for (const r of report.removed) md.push(`- 폐지 ${r}`);
  fs.writeFileSync(path.join(DATA_DIR, 'changes.md'), md.join('\n') + '\n');
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md.join('\n') + '\n');

  let bytes = 0;
  for (const f of fs.readdirSync(CODES_DIR)) bytes += fs.statSync(path.join(CODES_DIR, f)).size;
  const manifest = {
    exportedAt: new Date().toISOString(),
    set: CODES_ARG ? 'codes' : SET,
    totalCodesInIndex: list.length,
    exported: ok,
    removed: removed.length,
    keptOnEmpty: kept.length,
    emptyBody: empty,
    failed,
    bodyBytes: bytes,
  };
  const imgs = {};
  for (const [id, r] of IMAGES) imgs[id] = { src: r.src, alt: r.alt, n: r.n, codes: [...r.codes].slice(0, 20) };
  fs.writeFileSync(path.join(DATA_DIR, 'images.json'), JSON.stringify(imgs));
  manifest.images = IMAGES.size;
  fs.writeFileSync(path.join(DATA_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
  log(`완료: ${ok}건 저장, 본문 없음 ${empty}건, 실패 ${failed.length}건, 본문 용량 ${(bytes / 1024 / 1024).toFixed(1)}MB`);
  if (failed.length) log('실패 목록은 data/manifest.json 참고 (다시 실행하면 재시도)');
}

// 직접 실행할 때만 내보내기 (다른 스크립트가 변환 함수만 가져다 쓸 수 있게)
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error('오류:', e.message);
    process.exit(1);
  });
}
