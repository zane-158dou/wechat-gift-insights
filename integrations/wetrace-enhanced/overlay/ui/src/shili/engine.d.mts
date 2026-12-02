export interface ShiliPreference {
  label: string;
  kind: string;
  quote: string;
  side: 'self' | 'partner';
  status: string;
}
export interface ShiliAnalysis {
  total: number;
  eligible: number;
  preferences: ShiliPreference[];
  /** Opaque upstream report. Retain in memory and pass back unchanged. */
  report: unknown;
}
export function analyzeShili(payload: unknown, options?: { signal?: AbortSignal; peer?: string }): Promise<ShiliAnalysis>;
export function recommendShili(analysis: ShiliAnalysis, options: {
  occasion: string;
  budget: number | string;
  /** Partner candidate labels explicitly confirmed by the user in this session. */
  confirmedPreferences?: readonly string[];
}): Array<{ title: string; reason: string }>;
