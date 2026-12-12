#!/usr/bin/env node
/**
 * 서버 쪽 회귀·법령 시험 (아티팩트 화면의 "회귀 테스트" · "법령 시험"과 같은 문항·같은 채점)
 *   ANTHROPIC_API_KEY=… LAW_OC=… KCSC_DATA_DIR=… node server/eval.mjs [regression|law|all] [--tier default] [--out result.json]
 * 정답지(GOLD)는 채점에만 쓴다 — 답변 흐름에는 들어가지 않는다.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import { createKcscBot } from './agent.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const which = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'all';
const tier = arg('--tier', 'default');
const bot = createKcscBot({ dataDir: process.env.KCSC_DATA_DIR || path.join(root, 'app/data'), anthropic: new Anthropic() });
const { GOLD, LAW_GOLD, score } = bot.core;
const suites = { regression: GOLD, law: LAW_GOLD };
const out = [];
for (const [name, gold] of Object.entries(suites)) {
  if (which !== 'all' && which !== name) continue;
  console.log(`\n== ${name} (${gold.length}문항, tier ${tier}) ==`);
  for (let i = 0; i < gold.length; i++) {
    const g = gold[i]; const codes = new Set(); let done = null, err = null;
    for await (const ev of bot.ask({ question: g.q, tier })) {
      if (ev.type === 'evidence') codes.add(ev.item.kind === 'law' ? 'LAW' : ev.item.key);
      if (ev.type === 'done') done = ev;
      if (ev.type === 'error' || ev.type === 'stop') err = ev;
    }
    const r = { ok: !!done, text: done?.text || '', codes: [...codes], sec: done?.sec, tools: done?.tools };
    const sc = score(g, r);
    const m = (v) => (v === null ? '–' : v ? 'O' : 'X');
    console.log(`${String(i + 1).padStart(2)} 근거 ${m(sc.hit)} 수치 ${g.keys.length ? m(sc.keyOk) : '–'} 함께 ${m(sc.bonus)} ${r.ok ? r.sec + 's' : '오류 ' + err?.code} 도구 ${r.tools ?? '-'} | ${g.q}`);
    out.push({ suite: name, id: i + 1, q: g.q, ...sc, ...r, error: err });
  }
  const rows = out.filter((x) => x.suite === name);
  const n = (f) => rows.filter(f).length;
  const keyed = rows.filter((x, i) => gold[i].keys.length);
  console.log(`합계: 근거 ${n((x) => x.hit)}/${rows.length} · 수치 ${keyed.filter((x) => x.keyOk).length}/${keyed.length} · 평균 ${(rows.reduce((a, x) => a + (x.sec || 0), 0) / rows.length).toFixed(1)}초`);
}
const file = arg('--out'); if (file) fs.writeFileSync(file, JSON.stringify(out, null, 2));
