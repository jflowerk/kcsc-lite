/**
 * 전인 법령 모듈 — korean-law-mcp(MIT, chrisryugj) 이식
 *
 * Claude 커넥터(korean-law)와 "같은 코드"를 서버 안에서 함수로 직접 호출한다.
 * - 워크허브 서버(Next.js API Route 등)에서 import 해서 쓴다. 브라우저(아티팩트)에서는 쓸 수 없다.
 * - 도구 이름·입력 형식은 커넥터와 동일: search_law, get_law_text, get_annexes, legal_research
 *   → 챗봇 지침·회귀 테스트를 그대로 옮길 수 있다.
 * - 법제처 OPEN API 아이디(OC)는 환경변수 LAW_OC 또는 createLawTools({ oc }).
 *
 * 사용 예:
 *   import { createLawTools } from './lib/law/index.mjs'
 *   const law = createLawTools({ oc: process.env.LAW_OC })
 *   const r = await law.call('search_law', { query: '주차장법' })   // { ok, text, error? }
 */
import { LawApiClient } from 'korean-law-mcp/lib/api-client'
import { searchLaw, SearchLawSchema } from 'korean-law-mcp/tools/search'
import { getLawText, GetLawTextSchema } from 'korean-law-mcp/tools/law-text'
import { getAnnexes, GetAnnexesSchema } from 'korean-law-mcp/tools/annex'
import { legalResearch, LegalResearchSchema } from 'korean-law-mcp/tools/legal-research'
import { searchAdminRule, SearchAdminRuleSchema, getAdminRule, GetAdminRuleSchema } from 'korean-law-mcp/tools/admin-rule'
import { searchOrdinance, SearchOrdinanceSchema } from 'korean-law-mcp/tools/ordinance-search'
import { getOrdinance, GetOrdinanceSchema } from 'korean-law-mcp/tools/ordinance'

/**
 * 챗봇이 쓰는 법령 도구 8종 — 커넥터 도구 이름과 같다.
 * 앞의 4개는 커넥터에 직접 노출된 도구, 뒤의 4개(행정규칙·자치법규)는 커넥터에서는 execute_tool 로 부른다.
 */
export const LAW_TOOLS = {
  search_law: { fn: searchLaw, schema: SearchLawSchema },
  get_law_text: { fn: getLawText, schema: GetLawTextSchema },
  get_annexes: { fn: getAnnexes, schema: GetAnnexesSchema },
  legal_research: { fn: legalResearch, schema: LegalResearchSchema },
  search_admin_rule: { fn: searchAdminRule, schema: SearchAdminRuleSchema },
  get_admin_rule: { fn: getAdminRule, schema: GetAdminRuleSchema },
  search_ordinance: { fn: searchOrdinance, schema: SearchOrdinanceSchema },
  get_ordinance: { fn: getOrdinance, schema: GetOrdinanceSchema },
}

/** 커넥터 서버가 AI에게 주는 사용 순서 안내(요약) — 챗봇 지침에 같은 내용을 넣는다 */
export const LAW_USAGE = [
  '법령·조례·행정규칙 본문: search_law 로 lawId·mst 를 얻은 뒤 get_law_text.',
  '시행예정본은 search_law 가 안내한 efYd 를 그대로 넣는다. 과거 기준일(허가 신청일 등)은 get_law_text 의 efYd.',
  '별표(수치표·기준표)는 get_annexes(lawName, query 또는 annexNo, 필요하면 jo·date).',
  '행정규칙(고시·지침·훈령): search_admin_rule → get_admin_rule(id=행정규칙일련번호 13자리, jo 또는 keyword).',
  '자치법규(조례·규칙): search_ordinance → get_ordinance(ordinSeq, jo).',
  '단일 조회로 답이 되면 search_law·get_law_text, 위임 체계·여러 API를 엮는 복합 질문만 legal_research.',
]

// 자치법규 검색: 법제처는 가나다순이라 "서울특별시 ○○ 조례"(시 조례)가 구 조례 40여 건 뒤에 나온다.
// 100건까지 받아 이름이 질문과 정확히 같은 것을 맨 앞으로 올리고, 나머지는 15건만 남긴다.
export function rankOrdinances(text, query) {
  const norm = (x) => String(x || '').replace(/\s+/g, '');
  const parts = text.split(/\n(?=\[\d+\] )/);
  const head = parts[0].startsWith('[') ? '' : parts.shift();
  const tail = [];
  if (parts.length) { const last = parts[parts.length - 1]; const i = last.indexOf('\n💡'); if (i >= 0) { tail.push(last.slice(i)); parts[parts.length - 1] = last.slice(0, i); } }
  if (!parts.length) return text;  // 목록 형식이 아니면(안내문·오류 등) 손대지 않음
  const q = norm(query), nameOf = (b) => norm((b.match(/^\[\d+\] ([^\n]+)/) || [])[1]);
  const exact = parts.filter((b) => nameOf(b) === q);
  const near = parts.filter((b) => !exact.includes(b) && (nameOf(b).startsWith(q) || q.startsWith(nameOf(b))));
  const rest = parts.filter((b) => !exact.includes(b) && !near.includes(b));
  const kept = [...exact, ...near, ...rest].slice(0, Math.max(15, exact.length + near.length));
  const note = exact.length ? `\n※ 이름이 정확히 일치하는 자치법규를 맨 앞에 두었습니다(전체 ${parts.length}건 중 ${kept.length}건 표시).\n` : `\n※ 전체 ${parts.length}건 중 ${kept.length}건 표시. 원하는 지자체가 없으면 지자체명을 정확히 넣어 다시 검색.\n`;
  return head + note + '\n' + kept.join('\n') + tail.join('');
}

const PAUSE_HINT = /HTML 에러 페이지|EXTERNAL_API_ERROR|fetch failed|시스템 점검|서비스 점검|maintenance/i  // '점검' 단독은 본문에도 나와 제외

/**
 * 법제처 별표 검색에 그 법령만 빠져 있을 때가 있다 (예: 시설물안전법 시행령 — 2027-01 확인, 본문에는 별표 16개).
 * 그러면 도구가 모법의 다른 법령(시행규칙) 별표를 요청한 법령 것처럼 내주거나 '없음'으로 답한다.
 * → 'other'(다른 법령 별표) · 'none'(못 찾음) · ''(정상)
 */
export function annexMismatch(lawName, text) {
  const name = String(lawName || '').replace(/\s*(별표|서식|별지).*$/, '').trim()
  const kind = (/(시행령|시행규칙)$/.exec(name) || [])[1]
  if (/\[NOT_FOUND\]/.test(text)) return /(법|법률|시행령|규칙)$/.test(name) ? 'none' : ''
  if (!kind) return ''  // 법률 이름으로 물으면 시행령 · 시행규칙 별표가 오는 것이 정상
  const got = [...text.matchAll(/^\s*(?:관련법령:|■)\s*(.+?)\s*(?:\[(?:별표|별지|서식).*)?$/gm)].map((m) => m[1]).filter((n) => /(법|법률|시행령|규칙)$/.test(n))
  return got.length && !got.some((n) => n.endsWith(kind)) ? 'other' : ''
}
const todayKst = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10).replaceAll('-', '')

export function createLawTools({ oc = process.env.LAW_OC, maxChars = 24000, rankOrdinance = true } = {}) {
  if (!oc) throw new Error('LAW_OC(법제처 OPEN API 아이디)가 필요합니다.')
  const client = new LawApiClient({ apiKey: oc })

  /** 도구 실행. 성공·실패 모두 { ok, text, error } 로 돌려준다(예외를 던지지 않음). */
  async function call(name, input = {}) {
    const r = await run(name, input)
    const a = name === 'execute_tool' ? input.params || {} : input
    if ((name === 'get_annexes' || input.tool_name === 'get_annexes') && !a.date && (r.ok || r.error === 'tool_error')) {
      const why = annexMismatch(a.lawName, r.text)
      if (why) {
        // 기준일을 주면 별표 검색이 아니라 법령 본문에서 읽는다
        const body = await run('get_annexes', { ...a, date: todayKst() })
        if (body.ok) return body
        if (why === 'other') return { ...r, text: `⚠️ 요청한 「${a.lawName}」의 별표를 찾지 못해 다른 법령의 별표가 왔습니다. 요청한 법령의 별표로 인용하지 마세요.\n${r.text}` }
      }
    }
    return r
  }
  async function run(name, input = {}) {
    // 커넥터 방식 호출(execute_tool)도 그대로 받는다
    if (name === 'execute_tool') { name = input.tool_name; input = input.params || {} }
    const t = LAW_TOOLS[name]
    if (!t) return { ok: false, error: 'unknown_tool', text: `알 수 없는 법령 도구: ${name}` }
    if (name === 'search_ordinance') input = { display: 100, ...input }
    if (input?.lawName) input = { ...input, lawName: String(input.lawName).replace(/[·・‧]/g, 'ㆍ') }
    let args
    try { args = t.schema.parse(input) } catch (e) { return { ok: false, error: 'bad_input', text: `입력 형식 오류: ${e.message}` } }
    try {
      const r = await t.fn(client, args)
      let text = (r?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n')
      if (text.length > maxChars) text = text.slice(0, maxChars) + '\n…(이하 생략: 조문 번호(jo)를 지정해 좁혀 주세요)'
      if (rankOrdinance && name === 'search_ordinance' && !r?.isError) text = rankOrdinances(text, args.query)
      if (r?.isError) return { ok: false, error: PAUSE_HINT.test(text) ? 'law_service_down' : 'tool_error', text }
      return { ok: true, text }
    } catch (e) {
      const msg = String(e?.message || e)
      return { ok: false, error: PAUSE_HINT.test(msg) ? 'law_service_down' : 'exception', text: msg }
    }
  }
  return { call, tools: Object.keys(LAW_TOOLS) }
}
