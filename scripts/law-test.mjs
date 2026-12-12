#!/usr/bin/env node
/**
 * 법령 모듈(lib/law) 실제 호출 시험 — 건설 실무 질문 8개
 * 실행: LAW_OC=아이디 node scripts/law-test.mjs   (GitHub Actions: 법령 시험 워크플로)
 * 결과: 화면 요약 + law-test-output/*.txt (원문 대조용)
 *
 * 기대값은 "원문에 이 말이 들어 있어야 한다"는 최소 확인용이다. 최종 판정은 원문을 읽고 한다.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createLawTools } from '../lib/law/index.mjs'

const law = createLawTools()
const OUT = 'law-test-output'
fs.mkdirSync(OUT, { recursive: true })

// search_law 결과에서 다음 단계용 mst 추출
const mstOf = (text) => (text.match(/get_law_text\(mst="(\d+)"/) || text.match(/MST[:\s]*(\d{5,})/) || [])[1]

const CASES = [
  { id: 'L1', q: '주차장 주차구획 크기', steps: [['search_law', { query: '주차장법 시행규칙' }], ['get_law_text', { jo: '제3조' }]], expect: ['주차구획'] },
  { id: 'L2', q: '내진설계(구조안전 확인) 대상', steps: [['search_law', { query: '건축법 시행령' }], ['get_law_text', { jo: '제32조' }]], expect: ['구조 안전'] },
  { id: 'L3', q: '공사장 생활소음 규제기준', steps: [['get_annexes', { lawName: '소음ㆍ진동관리법 시행규칙', query: '생활소음' }]], expect: ['공사장'] },
  { id: 'L4', q: '정기안전점검 실시 시기', steps: [['get_annexes', { lawName: '시설물의 안전 및 유지관리에 관한 특별법 시행령', query: '안전점검' }]], expect: ['정기안전점검'] },
  { id: 'L5', q: '직통계단 보행거리', steps: [['search_law', { query: '건축법 시행령' }], ['get_law_text', { jo: '제34조' }]], expect: ['직통계단'] },
  { id: 'L6', q: '장애인 경사로 기울기', steps: [['get_annexes', { lawName: '장애인ㆍ노인ㆍ임산부 등의 편의증진 보장에 관한 법률 시행규칙', query: '편의시설의 구조' }]], expect: ['경사로'] },
  { id: 'L7', q: '[행정규칙] 건설사업관리 업무수행지침', steps: [['search_admin_rule', { query: '건설공사 사업관리방식 검토기준 및 업무수행지침' }]], expect: ['사업관리'] },
  { id: 'L8', q: '[자치법규] 서울시 주차장 조례', steps: [['search_ordinance', { query: '서울특별시 주차장 설치 및 관리 조례' }]], expect: ['주차장'] },
]

const summary = ['| # | 질문 | 결과 | 시간 | 기대어 |', '|---|---|---|---|---|']
let downCount = 0
for (const c of CASES) {
  const t0 = Date.now()
  let mst, last = { ok: false, text: '', error: 'not_run' }, log = []
  for (const [tool, args0] of c.steps) {
    const args = { ...args0 }
    if (tool === 'get_law_text' && mst) args.mst = mst
    last = await law.call(tool, args)
    log.push(`## ${tool} ${JSON.stringify(args)}\nok=${last.ok} error=${last.error || ''}\n\n${last.text}\n`)
    if (!last.ok) break
    if (tool === 'search_law') mst = mstOf(last.text)
  }
  const sec = ((Date.now() - t0) / 1000).toFixed(1)
  if (last.error === 'law_service_down') downCount++
  const hit = c.expect.every((w) => last.text.replace(/\s+/g, '').includes(w.replace(/\s+/g, '')))
  const verdict = !last.ok ? `❌ ${last.error}` : hit ? '✅' : '⚠️ 기대어 없음'
  summary.push(`| ${c.id} | ${c.q} | ${verdict} | ${sec}s | ${c.expect.join(', ')} |`)
  fs.writeFileSync(path.join(OUT, `${c.id}.txt`), `# ${c.id} ${c.q}\n\n${log.join('\n')}`)
  console.log(`${c.id} ${verdict} ${sec}s  ${c.q}`)
}
const md = `## 법령 모듈 시험 (${new Date().toISOString().slice(0, 16)})\n\n${summary.join('\n')}\n`
fs.writeFileSync(path.join(OUT, 'summary.md'), md)
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md)
if (downCount === CASES.length) { console.error('법제처 서비스가 응답하지 않습니다(점검 가능성).'); process.exit(3) }
