// 아티팩트 화면의 글자→HTML 순수 함수 (server/view/view-core.js, 자동 생성)
export function esc(s: string): string;
/** 답변 마크다운 보정: **굵게** 뒤 한글 붙음 처리 */
export function fixBold(md: string): string;
/** 첫 "## " 앞의 중간 문장 제거 */
export function stripPreamble(md: string): string;
export const XREF_RE: RegExp;
/** ⟦법령|이름|조문⟧ → <a class="xref" data-k data-n data-p> (marked 전에 적용) */
export function xrefToHtml(md: string): string;
/** 법령 원문 → 조·항·호·목 들여쓰기 HTML (법제처 상자표 포함, DOMPurify 처리됨) */
export function lawBodyHtml(text: string): string;
/** 법제처 상자표(┌─┐) → <table> HTML */
export function boxGridHtml(text: string): string;
export function boxTablesToMd(text: string): string;
/** 기준 원문 줄(parts) → HTML (수식 그림 자리는 ⟪id|…⟫ 표시 유지) */
export function stdHtml(parts: unknown[][]): string;
export function sectionParts(c: unknown, idx: number): unknown[][];
export function parseLawInfo(tool: string, args: Record<string, unknown>, text: string): import('../index').LawInfo;
/** "20260727" → "2026.07.27" */
export function fmtDate(s: string): string;
export function normName(s: string): string;
export function lawSiteUrl(info: Partial<import("./../index").LawInfo> & { kind?: string; name?: string; jo?: string }): string;
export const LAW_SITE: string;
export const LAW_KIND: Record<string, string>;
export function lawTablesToMd(text: string): string;
export function fmtCode(t: string, c: string): string;
export function normCode(s: string): string;
export function keyOf(t: string, c: string): string;
export function isClause(row: unknown[]): boolean;
/** 첫 화면 예시 질문 [질문, 횟수, 법령 예시 여부] 등 (아티팩트와 동일) */
export const EXAMPLES: unknown[];
/** 답변 속 기준 코드(KDS/KCS …) 굵게 표시용 */
export const CODE_RE: RegExp;
