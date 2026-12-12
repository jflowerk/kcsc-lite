// 전인 건설기준 & 법령 챗봇 — 서버 엔진 타입 (server/agent.mjs)
import type Anthropic from '@anthropic-ai/sdk';

export type Tier = 'quick' | 'default' | 'complex';
export type Domain = 'standard' | 'law' | 'both';

export interface StandardEvidence {
  kind: 'standard';
  /** "KCS 14 20 10" */ code: string;
  /** "KCS 142010" (채점·중복 판단용) */ key: string;
  version: string; name: string;
  /** 읽은 절 제목 "3.4.2 습윤 양생" */ section: string;
  /** AI 에게 준 원문 글 */ text: string;
  /** 원문 줄 [sort, …, 번호, 소속 절, 본문] — view-core stdHtml(parts) 로 그림 */ parts: unknown[][];
  /** 수식 그림 id → 그림 묶음 파일 (formulaImage / formulaToLatex 에 넘김) */ fx: Record<string, string>;
}
export interface LawInfo {
  kind: string; name: string; jo: string; joTitle: string; annex: string | null; annexNo: string;
  eff: string; rev: string; isForm: boolean; fileType?: string; links: { label: string; url: string }[]; adminId: string | null;
}
export interface LawEvidence {
  kind: 'law'; tool: string; args: Record<string, unknown>;
  /** 법령 원문 (view-core lawBodyHtml(text) 로 그림) */ text: string;
  fetched: string; stale: boolean; info: LawInfo;
}
export type Evidence = StandardEvidence | LawEvidence;

export type BotEvent =
  | { type: 'interp'; interpretation: string; terms: [string, number][]; slang: [string, string][]; domain: Domain; laws: string[]; fields: string[] }
  | { type: 'warn'; kind: 'slang'; pairs: [string, string][] }
  | { type: 'stop'; ask: string; slang: [string, string][] }
  | { type: 'trace'; text: string }
  | { type: 'evidence'; item: Evidence }
  | { type: 'text'; text: string }
  | { type: 'done'; text: string; sec: number; tools: number; evidenceCount: number; model: string; truncated: boolean; usage: { input: number; output: number; cached?: number } }
  | { type: 'error'; code: string; message: string; detail?: string };

export interface HistoryMessage { role: 'user' | 'assistant'; content: string }

export type RefResult =
  | { kind: 'law'; tool: string; args: Record<string, unknown>; text: string; info: LawInfo; fetched: string; stale: boolean }
  | { kind: 'standard'; code: string; key: string; name: string; version: string; field: string; clause?: string; parts?: unknown[][]; toc?: string }
  | { error: string; kind?: 'law'; name?: string; jo?: string };

export interface KcscBot {
  /** 질문 하나 처리 — 이벤트를 차례로 내보냄. 마지막은 done | error | stop */
  ask(o: { question: string; history?: HistoryMessage[]; tier?: Tier; signal?: AbortSignal }): AsyncGenerator<BotEvent>;
  /** 답변의 ⟦법령|이름|조문⟧ · ⟦기준|코드|절⟧ 등을 눌렀을 때 원문 */
  lookupRef(o: { kind: '법령' | '행정규칙' | '자치법규' | '기준'; name: string; part?: string }): Promise<RefResult>;
  formulaImage(o: { id: string; file: string }): Promise<string | null>;
  formulaToLatex(o: { id: string; file: string; upscaled?: string }): Promise<{ latex: string; uncertain: boolean } | null>;
  models: Record<Tier, string>;
  core: any;
}

export function createKcscBot(o: { dataDir: string; anthropic: Anthropic; lawOc?: string; lawTools?: unknown }): KcscBot;
export function stripPreamble(md: string): string;
