/**
 * 전인 건설기준 & 법령 챗봇 — 서버 질문 처리 (아티팩트 화면의 질문 흐름을 그대로 옮김)
 *
 *   const bot = createKcscBot({ dataDir, anthropic, lawOc });
 *   for await (const ev of bot.ask({ question, history, tier })) { ...SSE 로 내보냄 }
 *
 * 이벤트 (화면 요소와 1:1):
 *   { type: 'interp',   interpretation, terms:[[용어,조항수]], slang:[[은어,실무명]], domain, laws, fields }  → "이렇게 이해했어요"
 *   { type: 'warn',     kind:'slang', pairs }                                                              → 은어 안내
 *   { type: 'stop',     ask, slang }                                                                       → 불명확 질문: 답변 멈춤
 *   { type: 'trace',    text }                                                                             → 도구 호출 줄
 *   { type: 'evidence', item }                                                                             → 근거 패널 카드 (기준 절 / 법령)
 *   { type: 'text',     text }                                                                             → 누적 답변(마크다운, 스트리밍)
 *   { type: 'done',     text, sec, tools, evidenceCount, model, truncated, usage }
 *   { type: 'error',    code, message }
 *
 * 핵심 코드(도구·지침·용어 변환)는 server/core/page-core.js — app/index.html 에서 자동 생성. 여기서 고치지 말 것.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import { createPageCore } from './core/page-core.js';
import { createLawTools } from '../lib/law/index.mjs';

const MODELS = {
  quick: process.env.KCSC_MODEL_QUICK || 'claude-haiku-5-5',
  default: process.env.KCSC_MODEL || 'claude-sonnet-5-5',
  complex: process.env.KCSC_MODEL_COMPLEX || 'claude-opus-5-5',
};
const MAX_ROUNDS = +(process.env.KCSC_MAX_ROUNDS || 14);
const MAX_TOKENS = +(process.env.KCSC_MAX_TOKENS || 6000);
const LAW_FRESH = 6 * 3600e3;
const ERR = {
  rate_limit: '요청이 많아 잠시 후 다시 질문해 주세요.',
  overloaded: 'AI 서버가 바쁩니다. 잠시 후 다시 질문해 주세요.',
  auth: 'AI 키 설정을 확인해야 합니다(관리자).',
  error: '응답 중 문제가 생겼습니다. 다시 질문해 주세요.',
};

export function stripPreamble(md) { const i = (md || '').search(/^## /m); return i > 0 && i < 400 ? md.slice(i) : (md || ''); }

/**
 * @param {object} o
 * @param {string} o.dataDir                 기준 데이터 폴더 (kcsc-lite app/data)
 * @param {import('@anthropic-ai/sdk').default} o.anthropic   Anthropic 클라이언트
 * @param {string} [o.lawOc]                 법제처 OC (없으면 법령 도구는 '미연결'로 응답)
 * @param {object} [o.lawTools]              테스트용 법령 도구 대체
 */
// 행정규칙 검색 결과에서 이름이 정확히 같은 것의 일련번호 (없으면 첫 결과). 결과 줄: "1. 이름" 다음 줄 "- 행정규칙일련번호: 21000…"
const squashName = (x) => String(x || '').replace(/[\s·ㆍ・‧「」]/g, '');
function pickAdminRule(text, name) {
  const want = squashName(name);
  for (const m of text.matchAll(/^\s*\d+\.\s+(.+)\r?\n\s*-\s*행정규칙일련번호:\s*(\d{8,})/gm)) if (squashName(m[1]) === want) return m[2];
  return text.match(/행정규칙일련번호:\s*(\d{8,})/)?.[1];
}

export function createKcscBot({ dataDir, anthropic, lawOc = process.env.LAW_OC, lawTools } = {}) {
  const als = new AsyncLocalStorage();
  const req = () => als.getStore() || { lawCalls: 0, emit() {}, evidence: new Set() };
  const law = lawTools || (lawOc ? createLawTools({ oc: lawOc, rankOrdinance: false }) : null);
  const lawCache = new Map();
  const ymd = (t) => new Date(t).toISOString().slice(0, 10);

  // 화면 lawCall 과 같은 약속: {text, fetched} | {unavailable, reason, message}
  async function lawCall(tool, input) {
    const key = tool + ' ' + JSON.stringify(input, Object.keys(input).sort());
    const hit = lawCache.get(key);
    if (hit && Date.now() - hit.t < LAW_FRESH) return { text: hit.x, fetched: ymd(hit.t), cached: true };
    const stale = (reason, message) => hit
      ? { text: hit.x, fetched: ymd(hit.t), stale: true, note: `법제처 조회 불가(${message}) — ${ymd(hit.t)}에 저장한 조문 기준. 이후 개정됐을 수 있음을 답변에 밝힐 것` }
      : { unavailable: true, reason, message };
    if (!law) return stale('off', '법령 연결 설정(LAW_OC)이 없습니다.');
    let r = await law.call(tool, input);
    if (!r.ok && (r.error === 'law_service_down' || r.error === 'exception')) {
      await new Promise((ok) => setTimeout(ok, 1200 + Math.random() * 1200));  // 읽기 전용 조회 — 1회 재시도
      r = await law.call(tool, input);
    }
    if (!r.ok) {
      if (r.error === 'law_service_down' || r.error === 'exception') return stale('down', '법제처 점검·장애');
      return { text: '[도구 오류] ' + String(r.text).slice(0, 1500), fetched: ymd(Date.now()) };
    }
    lawCache.set(key, { t: Date.now(), x: r.text.length > 60000 ? r.text.slice(0, 60000) : r.text });
    if (lawCache.size > 400) lawCache.delete(lawCache.keys().next().value);
    return { text: r.text, fetched: ymd(Date.now()) };
  }

  const core = createPageCore({
    dataDir,
    request: req,
    lawCall,
    onTrace: (text) => req().emit({ type: 'trace', text }),
    onEvidence: (c, label, text, parts) => {
      const s = req(); const k = core.keyOf(c.t, c.c) + label; if (s.evidence.has(k)) return; s.evidence.add(k);
      const fx = {}; for (const p of parts || []) for (const m of String(p[4] || '').matchAll(/⟪([0-9a-z]+)\|/g)) fx[m[1]] = core.fxFile.get(m[1]);
      s.emit({ type: 'evidence', item: { kind: 'standard', code: core.fmtCode(c.t, c.c), key: core.keyOf(c.t, c.c), version: c.v || '', name: c.n, section: label, text, parts: parts || [], fx } });
    },
    onLawEvidence: (tool, args, text, r) => {
      const s = req(); const k = `${tool}|${JSON.stringify(args)}`; if (s.evidence.has(k)) return; s.evidence.add(k);
      if (/별표\/서식 목록 \(총|검색 결과 \(총/.test(text.slice(0, 300))) return;  // 목록은 근거가 아님 (화면과 동일)
      s.emit({ type: 'evidence', item: { kind: 'law', tool, args, text, fetched: r.fetched, stale: !!r.stale, info: core.parseLawInfo(tool, args, text) } });
    },
  });

  core.coreReady.catch(() => {}); core.allReady?.catch?.(() => {});  // 데이터 폴더가 없을 때 서버 전체가 죽지 않게 — 질문 시점에 오류 이벤트로 알림

  // ---- Claude 호출 어댑터 (화면 sample 과 같은 역할) ----
  const tierOf = (t) => MODELS[t] || MODELS.default;
  const errCode = (e) => (e?.status === 429 ? 'rate_limit' : e?.status === 529 ? 'overloaded' : e?.status === 401 ? 'auth' : 'error');
  const sampleJson = async (prompt, { modelTier = 'quick' } = {}) => {
    const r = await anthropic.messages.create({ model: tierOf(modelTier), max_tokens: 1500, messages: [{ role: 'user', content: prompt + '\n\nJSON 하나만 출력한다.' }] });
    const t = r.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    const m = t.match(/\{[\s\S]*\}/); if (!m) throw Object.assign(new Error('no json'), { code: 'rewrite_error' });
    return JSON.parse(m[0]);
  };
  const toolDefs = () => core.TOOLS.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
  const runTool = async (name, input) => {
    const t = core.TOOLS.find((x) => x.name === name);
    if (!t) return JSON.stringify({ error: `알 수 없는 도구: ${name}` });
    try { const r = await t.execute(input || {}); return typeof r === 'string' ? r : JSON.stringify(r); }
    catch (e) { return JSON.stringify({ error: String(e?.message || e).slice(0, 500) }); }
  };

  // ---- 화면의 "참고 힌트" 만들기 (app/index.html 질문 처리와 같은 규칙) ----
  async function buildContent(q, rw) {
    let content = q;
    if (rw && rw.terms.some(([, n]) => n)) {
      const ok = rw.terms.filter(([, n]) => n).map(([t, n]) => `${t}(${n})`).join(', ');
      content = `${q}\n\n[참고 힌트 — 용어 변환 결과. 원래 질문이 우선]\n해석: ${rw.interpretation}\n기준서에 실제 있는 용어(출현 조항 수): ${ok}\nsearch_standards의 keywords에 이 용어들을 활용하세요.`;
    }
    if (rw && rw.domain !== 'standard') {
      content += `${content === q ? '\n\n[참고 힌트 — 원래 질문이 우선]' : ''}\n질문 유형: ${rw.domain === 'law' ? '법령 사항' : '법령 + 기준서'}${rw.laws.length ? ` · 관련 법령 후보: ${rw.laws.join(', ')} (정식 명칭은 search_law 등으로 확인)` : ''}`;
      if (!law) content += '\n(법령 커넥터 미연결: 법령 도구가 unavailable을 돌려줄 수 있음)';
    }
    if (rw) {
      const isLaw = rw.domain !== 'standard';
      const fields = (rw.fields.length ? rw.fields : [core.DEFAULT_FACILITY.field]).filter((f) => isLaw || +f >= 20);
      const kw = [...new Set([...core.questionWords(q).filter((w) => core.countTerm(w) > 0), ...rw.terms.filter(([, n]) => n).map(([t]) => t)])].slice(0, 8);
      if (kw.length && (isLaw || fields.length)) {
        try {
          const runs = isLaw ? [core.searchStandards({ keywords: kw, types: ['KDS', 'KCS'] })] : [];
          for (const f of fields) runs.push(core.searchStandards({ keywords: kw, types: ['KDS', 'KCS'], codePrefix: f }));
          const res2 = await Promise.all(runs);
          const names = new Map(), secs = new Map();
          for (const r of res2) {
            for (const x of r.standards.filter((x) => x.body === '수록').slice(0, 2)) names.set(x.code, x);
            for (const x of r.sections.slice(0, 4)) secs.set(x.code + '#' + x.sort, x);
          }
          const nameLine = [...names.values()].slice(0, 3).map((x) => `${x.code} ${x.name}(기준명 일치 — get_toc로 해당 절 확인)`);
          const secLine = [...secs.values()].slice(0, 6).map((c) => `${c.code} sort ${c.sort} "${c.section}"`);
          const all = [...nameLine, ...secLine];
          const head = content === q ? '\n\n[참고 힌트 — 원래 질문이 우선]' : '';
          const tag = `${isLaw ? '기준서 후보' : '분야 기준 후보'} — 화면이 미리 검색함${fields.length ? ', AI가 고른 분야 ' + fields.join('·') : ''}`;
          if (all.length) content += `${head}\n[${tag}] ${all.join(' / ')}\n` + (isLaw
            ? '법령 도구와 같은 라운드에 이 중 질문 대상과 같은 시설·공종을 다루는 1~2개를 읽어 근거에 "기준서 함께 확인:"으로 넣는다.'
            : '공통 기준을 찾는 같은 라운드에 이 중 질문과 같은 작업을 다루는 조항이 있으면 1~2개를 함께 읽어 근거에 "분야 기준 함께 확인:"으로 넣는다.')
            + ' 질문과 다른 시설 전용 기준이거나 읽어 보니 설계·시공 방법을 더해 주지 않으면 넣지 않는다 — 억지로 채우지 않는다.';
          else if (isLaw) content += `${head}\n[${tag}] 관련 절 없음`;
        } catch {}
      }
    }
    return content;
  }

  /**
   * 질문 하나 처리. history: [{role:'user'|'assistant', content}] 최근 대화(최대 6개, 답변은 최종 마크다운)
   * @returns {AsyncGenerator<object>}
   */
  async function* ask({ question, history = [], tier = 'default', signal } = {}) {
    const q = String(question || '').trim();
    if (!q) { yield { type: 'error', code: 'empty', message: '질문을 입력해 주세요.' }; return; }
    const queue = []; let wake = null; let finished = false;
    const emit = (ev) => { queue.push(ev); wake?.(); };
    const state = { lawCalls: 0, emit, evidence: new Set() };
    const t0 = Date.now();

    const work = als.run(state, async () => {
      await core.coreReady;
      let rw = null;
      try {
        rw = await core.rewriteQuery({ json: sampleJson }, q);
      } catch (e) { emit({ type: 'error', code: e.code || 'rewrite_error', message: ERR[errCode(e)] || '질문을 처리하지 못했습니다.' }); return; }
      if (rw && rw.clarity === 'unclear') { emit({ type: 'stop', ask: rw.ask || '어떤 공종의 무엇에 대한 기준인지 실무 명칭으로 알려주세요.', slang: rw.slang }); return; }
      if (rw && rw.clarity === 'slang' && rw.slang.length) emit({ type: 'warn', kind: 'slang', pairs: rw.slang });
      if (rw && (rw.terms.some(([, n]) => n) || rw.domain !== 'standard')) {
        emit({ type: 'interp', interpretation: rw.interpretation, terms: rw.terms, slang: rw.slang, domain: rw.domain, laws: rw.laws, fields: rw.fields });
      }
      const content = await buildContent(q, rw);
      await core.allReady;
      // 지침(RULES)은 system 으로, 도구 정의와 함께 프롬프트 캐시 — 질문마다 같은 부분 비용 절감
      const system = [{ type: 'text', text: core.RULES, cache_control: { type: 'ephemeral' } }];
      const toolList = toolDefs(); toolList[toolList.length - 1] = { ...toolList[toolList.length - 1], cache_control: { type: 'ephemeral' } };
      const messages = [...history.slice(-5).map((m) => ({ role: m.role, content: String(m.content).slice(0, 12000) })), { role: 'user', content }];
      while (messages.length && messages[0].role !== 'user') messages.shift();
      // 대화가 user→user 로 붙지 않게 정리
      for (let i = messages.length - 1; i > 0; i--) if (messages[i].role === messages[i - 1].role) messages.splice(i, 0, { role: messages[i].role === 'user' ? 'assistant' : 'user', content: '(계속)' });

      const model = tierOf(tier); let text = '', tools = 0, truncated = false; const usage = { input: 0, output: 0 };
      try {
        for (let round = 0; round < MAX_ROUNDS; round++) {
          const stream = anthropic.messages.stream({ model, max_tokens: MAX_TOKENS, system, messages, tools: toolList }, { signal });
          let roundText = '';
          stream.on('text', (d) => { roundText += d; emit({ type: 'text', text: stripPreamble(text + roundText) }); });
          const msg = await stream.finalMessage();
          usage.input += (msg.usage?.input_tokens || 0) + (msg.usage?.cache_read_input_tokens || 0) + (msg.usage?.cache_creation_input_tokens || 0); usage.cached = (usage.cached || 0) + (msg.usage?.cache_read_input_tokens || 0); usage.output += msg.usage?.output_tokens || 0;
          const uses = msg.content.filter((b) => b.type === 'tool_use');
          if (!uses.length) { text += roundText; truncated = msg.stop_reason === 'max_tokens'; break; }
          text = '';  // 도구 사이 중간 문장은 버린다 (화면 stripPreamble 과 같은 의도)
          messages.push({ role: 'assistant', content: msg.content });
          const results = await Promise.all(uses.map(async (u) => { tools++; return { type: 'tool_result', tool_use_id: u.id, content: await runTool(u.name, u.input) }; }));
          if (round >= MAX_ROUNDS - 2) results.push({ type: 'text', text: '도구 호출은 여기까지. 읽은 원문만으로 지금 답변을 완성한다.' });
          // 직전 대화 끝에 캐시 지점 하나만 둔다 — 다음 라운드는 앞부분을 캐시로 읽어 입력 비용이 크게 준다
          for (const m of messages) if (Array.isArray(m.content)) for (const blk of m.content) delete blk.cache_control;
          results[results.length - 1] = { ...results[results.length - 1], cache_control: { type: 'ephemeral' } };
          messages.push({ role: 'user', content: results });
        }
        const finalText = stripPreamble(text);
        emit({ type: 'text', text: finalText });
        emit({ type: 'done', text: finalText, sec: +((Date.now() - t0) / 1000).toFixed(1), tools, evidenceCount: state.evidence.size, model, truncated, usage });
      } catch (e) {
        if (e?.name === 'AbortError' || signal?.aborted) emit({ type: 'error', code: 'cancelled', message: '중지했습니다.' });
        else emit({ type: 'error', code: errCode(e), message: ERR[errCode(e)], detail: String(e?.message || e).slice(0, 300) });
      }
    }).catch((e) => emit({ type: 'error', code: 'error', message: ERR.error, detail: String(e?.message || e) }))
      .finally(() => { finished = true; wake?.(); });

    while (true) {
      while (queue.length) { const ev = queue.shift(); yield ev; if (ev.type === 'done' || ev.type === 'error' || ev.type === 'stop') { await work; return; } }
      if (finished) return;
      await new Promise((ok) => { wake = ok; }); wake = null;
    }
  }

  // ---- 수식 그림 (원문의 ⟪id|…⟫ 표시) ----
  const imgPacks = new Map();
  const safe = (f) => /^[\w.-]+\.json$/.test(f || '') ? f : null;
  /** 수식 그림 원본(data URI). file 은 근거 이벤트의 item.fx[id] */
  async function formulaImage({ id, file }) {
    const f = safe(file || core.fxFile.get(id)); if (!f || !/^[0-9a-z]+$/.test(id || '')) return null;
    if (!imgPacks.has(f)) imgPacks.set(f, import('node:fs/promises').then((fs) => fs.readFile(path.join(dataDir, 'img', f), 'utf8')).then(JSON.parse).catch(() => ({})));
    const pack = await imgPacks.get(f); return pack[id] || null;
  }
  /** 수식 그림 → LaTeX (화면 FX_PROMPT 그대로). 결과는 호출하는 쪽에서 저장(json-store)해 재사용 */
  // 원본은 아주 작은 GIF 라 화면처럼 브라우저에서 2~5배 키운 PNG(upscaled, data URI)를 보내면 정확도가 높다
  async function formulaToLatex({ id, file, upscaled }) {
    const uri = (typeof upscaled === 'string' && upscaled.length < 2e6 && /^data:image\/png;base64,/.test(upscaled)) ? upscaled : await formulaImage({ id, file }); const m = /^data:(image\/[\w+]+);base64,(.+)$/.exec(uri || ''); if (!m) return null;
    const r = await anthropic.messages.create({ model: MODELS.default, max_tokens: 800, messages: [{ role: 'user', content: [
      { type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } }, { type: 'text', text: core.FX_PROMPT + '\n\nJSON 하나만 출력한다.' }] }] });
    const t = r.content.filter((b) => b.type === 'text').map((b) => b.text).join(''); const j = t.match(/\{[\s\S]*\}/);
    try { const o = JSON.parse(j[0]); return { latex: String(o.latex || '').trim(), uncertain: !!o.uncertain }; } catch { return null; }
  }

  // ---- 원문 팝업용 조회 (화면 openRef / openStdRef 와 같은 순서) ----
  /**
   * 답변의 교차참조(⟦법령|이름|조문⟧ 등)를 눌렀을 때 원문을 가져온다. 질문 단위 호출 한도와 무관.
   * @returns {{kind:'law', tool, args, text, info, fetched, stale} | {kind:'standard', code, name, version, field, toc?, clause?, text?, parts?} | {error, siteUrl?}}
   */
  async function lookupRef({ kind, name, part = '' }) {
    name = String(name || '').trim().slice(0, 120); part = String(part || '').trim().slice(0, 60);
    if (!name || !['법령', '행정규칙', '자치법규', '기준'].includes(kind)) return { error: '잘못된 요청입니다.' };
    await core.coreReady;
    if (kind === '기준') {
      try {
        const c = await core.getCode(name);
        const want = ((part.match(/\d+(?:\.\d+)*\.?/) || [])[0] || '').replace(/\.$/, '');
        const base = { kind: 'standard', code: core.fmtCode(c.t, c.c), key: core.keyOf(c.t, c.c), name: c.n, version: c.v || '', field: core.fieldOf(c.t, c.c) };
        if (want) {
          const idx = c.s.findIndex((x) => core.isClause(x) && x[2].replace(/\.$/, '') === want);
          if (idx >= 0) { let end = idx + 1; while (end < c.s.length && !(core.isClause(c.s[end]) && c.s[end][2].split('.').length <= want.split('.').length)) end++; return { ...base, clause: c.s[idx][2], parts: c.s.slice(idx, end) }; }
        }
        return { ...base, toc: (await core.getToc({ code: name })).toc };
      } catch (e) { return { error: '기준 원문을 찾지 못했습니다.' }; }
    }
    const lawName = name.replace(/[·・‧]/g, 'ㆍ');
    const an = (part.match(/별표\s*(\d+(?:의\d+)?)/) || [])[1];
    const jo = (part.match(/제\d+조(?:의\d+)?/) || [])[0] || '';
    const fail = (msg) => ({ error: msg, kind: 'law', name: lawName, jo });
    let tool, args, r;
    if (kind === '법령' && an) { tool = 'get_annexes'; args = { lawName, annexNo: an }; r = await lawCall(tool, args); }
    else if (kind === '행정규칙') {
      // 검색 첫 줄이 다른 규칙일 수 있다 ("전기설비기술기준" → NFTC 103A 가 먼저) — 100건 받아 이름이 정확히 같은 것을 고른다
      const s = await lawCall('search_admin_rule', { query: lawName, display: 100 });
      const id = pickAdminRule(s.text || '', lawName);
      if (!id) return fail(s.unavailable ? `법령 조회 불가(${s.message})` : '행정규칙을 찾지 못했습니다.');
      tool = 'get_admin_rule'; args = jo ? { id, jo } : { id }; r = await lawCall(tool, args);
    } else if (kind === '자치법규') {
      const s = await lawCall('search_ordinance', { query: lawName, display: 100 });
      const seq = core.rankOrdinances(s.text || '', lawName).match(/^\[(\d+)\]\s/m)?.[1];
      if (!seq) return fail(s.unavailable ? `법령 조회 불가(${s.message})` : '자치법규를 찾지 못했습니다.');
      tool = 'get_ordinance'; args = jo ? { ordinSeq: seq, jo } : { ordinSeq: seq }; r = await lawCall(tool, args);
    } else {
      const s = await lawCall('search_law', { query: lawName });
      const t = s.text || '';
      const mst = t.match(/get_law_text\(mst="(\d+)"/)?.[1] || t.match(/MST:\s*(\d+)/)?.[1];
      if (!mst) {
        const id = t.match(/행정규칙일련번호:\s*(\d{8,})/)?.[1];
        if (!id) return fail(s.unavailable ? `법령 조회 불가(${s.message})` : '법령을 찾지 못했습니다. 법제처에서 직접 확인해 주세요.');
        tool = 'get_admin_rule'; args = jo ? { id, jo } : { id };
      } else { tool = 'get_law_text'; args = jo ? { mst, jo } : { mst }; }
      r = await lawCall(tool, args);
    }
    if (r.unavailable) return fail(`법령 조회 불가(${r.message})`);
    let text = core.lawTablesToMd(r.text || '');
    if (text.length > 30000) text = text.slice(0, 30000) + '\n\n…(길어서 일부만 표시 — 전체는 법제처에서 보기)';
    const info = core.parseLawInfo(tool, args, text); if (!info.name) info.name = lawName;
    return { kind: 'law', tool, args, text, info, fetched: r.fetched, stale: !!r.stale };
  }

  return { ask, lookupRef, formulaImage, formulaToLatex, core, models: MODELS };
}
