export interface ModelCandidate {
  index: number; kind: 'want' | 'like' | 'avoid' | 'owns'; label: string; quote: string;
  claim_id: string; evidence: Array<{id: number; side: number; quote: string; date: string}>;
}
export interface ModelAnalysis {
  markdown: string; people: Array<{name: string; candidates: ModelCandidate[]}>;
  coverage: {total: number; eligible: number; processed: number; report_state: string; audit_status: string};
  profiles: unknown[]; engine: string;
}
export interface ModelRequestInput {messages: Array<{role: 'system' | 'user'; content: string}>}
export function analyzeWithModel(payload: unknown, options: {
  peer?: string; signal?: AbortSignal; model?: string; depth?: 'balanced'|'full';
  /** Resolves to the provider JSON object, JSON content string, or OpenAI choices envelope. */
  request: (input: ModelRequestInput, signal?: AbortSignal) => Promise<unknown>;
  onProgress?: (message: string, detail: {phase: string; coverage: unknown}) => void;
}): Promise<ModelAnalysis>;
export function recommendFromModel(result: ModelAnalysis, side: number, options: {
  occasion: string; budget: number|string; style?: string; intent?: string; deliver_by?: string;
  exclude?: string[]; wish?: string; selectedIndices?: readonly number[];
}): {ideas: Array<{title: string; reason: string}>};
