#!/usr/bin/env node
/**
 * 건설기준(KDS·KCS·전문시방서) 검색 CLI — 챗봇과 같은 코드(server/core/page-core.js)로 원문을 찾는다.
 * jeonin-standard 스킬이 쓰는 도구. 설치할 패키지 없음 (node 18+).
 *
 *   node scripts/kcsc-cli.mjs info
 *   node scripts/kcsc-cli.mjs search "습윤 양생" "양생 기간" [--types KDS,KCS] [--field 41] [--code "KCS 14 20 10"]
 *   node scripts/kcsc-cli.mjs toc "KCS 14 20 12"
 *   node scripts/kcsc-cli.mjs read "KCS 14 20 10#658" "KDS 41 17 00#120" ...   (코드#sort — search·toc 결과의 sort)
 *   node scripts/kcsc-cli.mjs clause "KCS 14 20 10" 3.4.2                    (절 번호로 그 절 전체)
 *   node scripts/kcsc-cli.mjs pack <작업폴더> --basis 20260901 "KCS 14 20 10 3.4.2" "KDS 41 17 00 2.2" ...
 *        → <작업폴더>/기준/ 에 근거 패키지(기준_index.tsv + STDnn 파일, 원문 그대로) — 도면검토 연계용
 *   공통 옵션: --json (가공 없이 JSON)
 *
 * 데이터: app/data 가 없으면 data/ 에서 자동으로 만든다(수 초). KCSC_DATA_DIR 로 다른 폴더 지정 가능.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.KCSC_DATA_DIR || path.join(root, 'app/data');
const args = process.argv.slice(2);
const flag = (n) => { const i = args.indexOf(n); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v; };
const asJson = args.includes('--json') && args.splice(args.indexOf('--json'), 1);
const basis = flag('--basis'); const types = flag('--types'); const field = flag('--field'); const inCode = flag('--code');
const [cmd, ...rest] = args;

if (!fs.existsSync(path.join(dataDir, 'index.json'))) {
  if (process.env.KCSC_DATA_DIR) { console.error(`데이터 폴더가 없습니다: ${dataDir}`); process.exit(2); }
  if (!fs.existsSync(path.join(root, 'data/index.json'))) { console.error('data/ 원본이 없습니다. 저장소를 data 포함으로 받았는지 확인하세요.'); process.exit(2); }
  console.error('기준 데이터 묶음을 만드는 중… (처음 한 번)');
  execFileSync(process.execPath, [path.join(root, 'scripts/build-shards.mjs')], { stdio: ['ignore', 'ignore', 'inherit'] });
}

const { createPageCore } = await import('../server/core/page-core.js');
const core = createPageCore({ dataDir, request: () => ({ lawCalls: 0 }), lawCall: async () => ({ unavailable: true, message: 'CLI 에서는 법령 조회 안 함' }) });
await core.coreReady; await core.allReady;

const manifest = (() => { try { return JSON.parse(fs.readFileSync(path.join(root, 'data/manifest.json'), 'utf8')); } catch { return {}; } })();
const dataDate = (manifest.exportedAt || '').slice(0, 10);
const lastCheck = (() => { try { return JSON.parse(fs.readFileSync(path.join(root, 'data/last-check.json'), 'utf8')); } catch { return {}; } })();
const checkDate = (lastCheck.checkedAt || '').slice(0, 10);
const out = (o, text) => console.log(asJson ? JSON.stringify(o, null, 1) : text);

const fmtRead = (r) => (Array.isArray(r) ? r : [r]).map((x) => x.error ? `(${x.error})` : `# ${x.code} ${x.name} (${x.version}) — ${x.section}\n분류: ${x.field} · 개정 반영일 ${String(x.updated || '').slice(0, 10)}\n\n${String(x.text || '').replace(/⟪([0-9a-z]+)\|[^⟫]*⟫/g, '[수식 그림 #$1]')}`).join('\n\n---\n\n');
// 원문 줄 → 읽기 좋은 글 (표·번호 유지, 수식 그림은 표시만)
const partText = (p) => { const [, level, label, title, body] = p; const head = [label, title].filter(Boolean).join(' ').trim(); return [head && `${'#'.repeat(Math.min(6, (level || 1) + 2))} ${head}`, String(body || '').replace(/⟪([0-9a-z]+)\|[^⟫]*⟫/g, '[수식 그림 #$1]')].filter(Boolean).join('\n'); };

if (!cmd || cmd === 'info' || cmd === 'help') {
  const n = core.INDEX().length;
  out({ dataDate, checkDate, standards: n, dataDir }, `건설기준 데이터: ${n}건 · KCSC 갱신일 ${dataDate || '알 수 없음'} · 마지막 확인일 ${checkDate || '알 수 없음'}\n명령: search · toc · read · clause (scripts/kcsc-cli.mjs 머리말 참고)`);
} else if (cmd === 'search') {
  if (!rest.length) { console.error('검색어를 넣으세요.'); process.exit(1); }
  const q = { keywords: rest };
  if (types) q.types = types.split(',');
  if (field) q.codePrefix = field;
  if (inCode) q.code = inCode;
  const r = await core.searchStandards(q);
  const lines = [];
  if (r.standards?.length) { lines.push('## 기준명 일치'); for (const x of r.standards.slice(0, 10)) lines.push(`- ${x.code} ${x.name} (${x.version || ''}) · ${x.field || ''}${x.body && x.body !== '수록' ? ' · 본문 ' + x.body : ''}`); }
  if (r.sections?.length) { lines.push('## 본문 일치 절 (코드#sort 로 read)'); for (const x of r.sections) lines.push(`- ${x.code}#${x.sort} "${x.section}" — ${x.name} · ${x.field}\n  ${String(x.snippet || '').replace(/\s+/g, ' ').slice(0, 160)}`); }
  if (!lines.length) lines.push('일치 없음 — 다른 표현(실무 명칭·상위 개념)으로 다시 검색');
  out(r, lines.join('\n'));
} else if (cmd === 'toc') {
  const r = await core.getToc({ code: rest.join(' ') });
  out(r, `# ${r.code} ${r.name} (${r.version})${r.field ? '\n분류: ' + r.field : ''}\n(sort | 절)\n${r.toc}`);
} else if (cmd === 'read') {
  const items = [...rest.join(' ').matchAll(/([A-Za-z]+[\s\d]*?\d)\s*#\s*(\d+)/g)].map((m) => ({ code: m[1].trim(), sort: +m[2] }));
  if (!items.length) { console.error('"코드#sort" 형식으로 넣으세요.'); process.exit(1); }
  const r = await core.readSections({ items });
  out(r, fmtRead(r));
} else if (cmd === 'clause') {
  const num = rest.at(-1); const code = rest.slice(0, -1).join(' '); const want = String(num || '').replace(/\.$/, '');
  let c; try { c = await core.getCode(code); } catch { console.error('기준을 찾지 못했습니다: ' + code); process.exit(1); }
  const idx = c.s.findIndex((x) => core.isClause(x) && x[2].replace(/\.$/, '') === want);
  if (idx < 0) { console.error(`${code} 에 ${num} 절이 없습니다. toc 로 확인하세요.`); process.exit(1); }
  const r = await core.readSections({ items: [{ code, sort: c.s[idx][0] }] });
  out(r, fmtRead(r));
} else if (cmd === 'pack') {
  const outDir = path.join(rest[0] || '.', '기준');
  const pairs = [...rest.slice(1).join(' ').matchAll(/([A-Za-z]+(?:\s?\d{2}){3,4})\s+(\d+(?:\.\d+)*)\.?/g)].map((m) => [m[1].replace(/\s+/g, ' ').trim(), m[2]]);
  if (!rest[0] || !pairs.length) { console.error('pack <작업폴더> [--basis YYYYMMDD] "KCS 14 20 10 3.4.2" ... 형식으로 넣으세요.'); process.exit(1); }
  fs.mkdirSync(outDir, { recursive: true });
  const idxFile = path.join(outDir, '기준_index.tsv');
  const HEAD = 'KEY\t기준코드\t기준명\t절\t절제목\t판(연도)\t개정반영일\t분류\t기준일\t기준일이후개정\t데이터갱신일\t파일명\t비고';
  const old = fs.existsSync(idxFile) ? fs.readFileSync(idxFile, 'utf8').split('\n').filter((l) => l && !l.startsWith('KEY')) : [];
  const have = new Set(old.map((l) => { const c = l.split('\t'); return c[1] + ' ' + c[3]; }));
  let n = old.reduce((m, l) => Math.max(m, +(l.match(/^STD(\d+)/)?.[1] || 0)), 0);
  const rows = [], miss = [];
  const ymd = (d) => String(d || '').slice(0, 10).replace(/-/g, '');
  for (const [code, num] of pairs) {
    if (have.has(code + ' ' + num)) continue;
    let c; try { c = await core.getCode(code); } catch { miss.push(`${code} ${num} — 기준을 찾지 못함`); continue; }
    const idx = c.s.findIndex((x) => core.isClause(x) && x[2].replace(/\.$/, '') === num);
    if (idx < 0) { miss.push(`${code} ${num} — 절 번호 없음(toc 확인)`); continue; }
    const r = (await core.readSections({ items: [{ code, sort: c.s[idx][0] }] }))[0];
    if (!r || r.error) { miss.push(`${code} ${num} — 읽기 실패`); continue; }
    const key = 'STD' + String(++n).padStart(2, '0');
    const upd = ymd(r.updated); const after = basis && upd && upd > basis ? '예' : (basis ? '아니오' : '');
    const fname = `${key}_${r.code.replace(/\s+/g, '')}_${num}.txt`;
    const nums = [...new Set([...String(r.text).matchAll(/\d+분의\s?\d+|\d+(?:\.\d+)?\s?(?:천|만)\s?(?:제곱미터|미터|킬로그램)/g)].map((m) => m[0]))];
    const body = String(r.text).replace(/⟪([0-9a-z]+)\|[^⟫]*⟫/g, '[수식 그림 #$1 — 원문 그림, 판독 안 함]');
    fs.writeFileSync(path.join(outDir, fname), [
      `# 기준: ${r.code} ${r.name}`,
      `# 절: ${r.section}`,
      `# 판: ${r.version} (KCSC 개정 반영일 ${String(r.updated || '').slice(0, 10)})`,
      `# 분류: ${r.field}`,
      `# 기준일: ${basis || '현행'}${after === '예' ? ' — 기준일 이후 개정됨: 기준일 당시 판 확인 필요' : ''}`,
      `# 인용표기: ${r.code} ${num}`,
      `# 데이터 갱신일: ${dataDate} (kcsc-lite, 국가건설기준센터 KCSC)`,
      ...(nums.length ? [`# 수치환산(원문 표기 → 숫자): ${nums.join(', ')} — 계산에 쓸 때 직접 환산해 적을 것`] : []),
      '', body, ''].join('\n'));
    rows.push([key, r.code, r.name, num, r.section, r.version, String(r.updated || '').slice(0, 10), r.field, basis || '현행', after, dataDate, fname, ''].join('\t'));
  }
  fs.writeFileSync(idxFile, [HEAD, ...old, ...rows].join('\n') + '\n');
  if (miss.length) fs.appendFileSync(path.join(outDir, '확인필요.md'), miss.map((m) => `- ${m}`).join('\n') + '\n');
  out({ outDir, added: rows.map((r) => r.split('\t')[0]), missing: miss }, `${outDir}\n추가 ${rows.length}건: ${rows.map((r) => r.split('\t').slice(0, 2).join(' ')).join(' · ') || '없음'}${miss.length ? '\n확인 필요 ' + miss.length + '건:\n' + miss.join('\n') : ''}`);
} else { console.error('알 수 없는 명령: ' + cmd); process.exit(1); }
