import { request } from "@/lib/request"
import type { ShiliEvidenceEntry } from "@/components/chat/ShiliEvidence"

export type SpeakerScope = "all" | "self" | "other"

export interface WordItem {
  text: string
  count: number
  self_count: number
  other_count: number
}

export interface WordCloudResponse {
  total_messages: number
  total_words: number
  words: WordItem[]
  focused?: WordItem & { examples: ShiliEvidenceEntry[] }
  speaker: SpeakerScope
  talker?: string
  sender?: string
  requested_start: string
  requested_end: string
  actual_start?: string
  actual_end?: string
  sessions_scanned: number
  sessions_with_messages: number
  per_session_limit: number
  truncated: boolean
  senders: { id: string; name: string }[]
}

export type WordCloudParams = {
  time_range?: string
  limit?: number
  speaker?: SpeakerScope
  sender?: string
  term?: string
  ignore?: string
}

export const wordcloudApi = {
  getWordCloud: (id: string, params?: WordCloudParams, signal?: AbortSignal) =>
    request.get<WordCloudResponse>(`/api/v1/analysis/wordcloud/${encodeURIComponent(id)}`, { limit: 30, ...params }, { signal }),
  getGlobalWordCloud: (params?: WordCloudParams, signal?: AbortSignal) =>
    request.get<WordCloudResponse>("/api/v1/analysis/wordcloud/global", { limit: 30, ...params }, { signal }),
}
