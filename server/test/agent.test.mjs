// 가짜 Claude(키 없이)로 서버 질문 흐름을 점검: 용어 변환 → 힌트 → 도구 반복 → 근거·답변 이벤트
// node server/test/agent.test.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createKcscBot } from '../agent.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const seen = { prompts: [], tools: null };
let round = 0;
const fakeStream = (msg, chunks) => { const h = {}; return { on(ev, f) { h[ev] = f; return this; }, async finalMessage() { for (const c of chunks) h.text?.(c); return msg; } }; };
const anthropic = {
  messages: {
    create: async ({ messages }) => ({ content: [{ type: 'text', text: JSON.stringify({ interpretation: '주차장 주차구획 크기(법령)', terms: ['주차'], clarity: 'ok', domain: 'both', laws: ['주차장법 시행규칙'], fields: ['41'] }) }] }),
    stream: ({ messages, tools, system }) => {
      seen.prompts.push(messages.slice()); seen.system = system; seen.tools = tools.map((t) => t.name); round++;
      if (round === 1) return fakeStream({ content: [
        { type: 'text', text: 'Let me look.' },
        { type: 'tool_use', id: 't1', name: 'get_law_text', input: { lawName: '주차장법 시행규칙', jo: '제3조' } },
        { type: 'tool_use', id: 't2', name: 'search_standards', input: { keywords: ['습윤 양생'] } },
      ], stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 5 } }, ['Let me look.']);
      const res = messages.at(-1).content;
      if (round === 2) { assert.equal(res.length, 2); assert.match(res[0].content, /주차구획/); }
      if (round === 2) return fakeStream({ content: [{ type: 'tool_use', id: 't3', name: 'read_sections', input: { items: [{ code: JSON.parse(res[1].content).sections[0].code, sort: JSON.parse(res[1].content).sections[0].sort }] } }], stop_reason: 'tool_use', usage: {} }, []);
      const ans = '중간 문장\n## 핵심 답\n- 2.5m × 5.0m ⟦법령|주차장법 시행규칙|제3조⟧\n## 근거 조항\n…';
      return fakeStream({ content: [{ type: 'text', text: ans }], stop_reason: 'end_turn', usage: {} }, [ans.slice(0, 10), ans.slice(10)]);
    },
  },
};
const lawTools = { call: async (name, input) => name === 'search_law' ? { ok: true, text: '1. 주차장법 시행규칙 MST: 270001' } : ({ ok: true, text: `법령명: 주차장법 시행규칙\n시행일: 20260727\n\n제3조(주차장의 주차구획) ① 일반형 너비 2.5미터 이상, 길이 5.0미터 이상 (${name})` }) };
const bot = createKcscBot({ dataDir: path.join(root, 'app/data'), anthropic, lawTools });

const evs = [];
for await (const ev of bot.ask({ question: '주차구획 크기 기준은?' })) evs.push(ev);
const types = evs.map((e) => e.type);
assert.ok(types.includes('interp'), 'interp');
assert.ok(types.filter((t) => t === 'trace').length >= 2, 'trace');
const ev = evs.filter((e) => e.type === 'evidence').map((e) => e.item);
assert.ok(ev.some((x) => x.kind === 'law' && /주차장법/.test(x.text)), '법령 근거');
assert.ok(ev.some((x) => x.kind === 'standard' && /^KCS|^KDS/.test(x.code)), '기준 근거');
const done = evs.at(-1); assert.equal(done.type, 'done', JSON.stringify(done));
assert.ok(done.text.startsWith('## 핵심 답'), '앞 문장 제거');
assert.equal(done.tools, 3);
assert.ok(seen.tools.includes('search_ordinance') && seen.tools.includes('read_sections'));
const first = seen.prompts[0]; assert.match(seen.system[0].text, /핵심 답/); // RULES
assert.match(first.at(-1).content, /\[기준서 후보 — 화면이 미리 검색함, AI가 고른 분야 41\]/);
assert.match(first.at(-1).content, /관련 법령 후보: 주차장법 시행규칙/);

// 불명확 질문 → stop
anthropic.messages.create = async () => ({ content: [{ type: 'text', text: '{"interpretation":"","terms":[],"clarity":"unclear","ask":"무엇의 기준인지 알려주세요.","domain":"standard","fields":[]}' }] });
const ev2 = []; for await (const e of bot.ask({ question: '그거 몇이야' })) ev2.push(e);
assert.equal(ev2.at(-1).type, 'stop');
console.log('agent test OK —', types.join(' '));

// 원문 팝업 조회
const r1 = await bot.lookupRef({ kind: '법령', name: '주차장법 시행규칙', part: '제3조' });
assert.equal(r1.kind, 'law'); assert.equal(r1.info.name, '주차장법 시행규칙');
const r2 = await bot.lookupRef({ kind: '기준', name: 'KCS 14 20 10', part: '3.4' });
assert.equal(r2.clause.replace(/\.$/, ''), '3.4'); assert.ok(r2.parts.length > 3 && r2.field);
const r3 = await bot.lookupRef({ kind: '기준', name: 'KCS 14 20 10' }); assert.ok(r3.toc);
const r4 = await bot.lookupRef({ kind: '해킹', name: 'x' }); assert.ok(r4.error);
console.log('lookupRef OK');
