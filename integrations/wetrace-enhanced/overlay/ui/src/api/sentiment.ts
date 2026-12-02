import { request } from "@/lib/request"

export interface SentimentRequest {
  talker: string
  time_range?: string
}

export interface SentimentCounts {
  sample_count: number
  positive: number
  neutral: number
  negative: number
  unclassified: number
}

export interface SentimentMonth extends SentimentCounts {
  period: string
}

interface SentimentEvidence {
  id: string
  speaker?: string
  date: string
  text: string
}

export interface SentimentResponse {
  model: string
  analyzed_at?: string
  range_start: string
  range_end: string
  overall_score: number | null
  observations: { text: string; evidence: SentimentEvidence[] }[]
  distribution: SentimentCounts
  timeline: SentimentMonth[]
  monthly_limit: number
  total_limit: number
}

export const sentimentApi = {
  async analyze(data: SentimentRequest) {
    const result = await request.post<SentimentResponse>("/api/v1/ai/sentiment", data)
    if (!result?.distribution || !Array.isArray(result.observations) || !Array.isArray(result.timeline)) {
      throw new Error("分析服务未返回带样本依据的结果，请检查客户端和服务端版本是否一致。")
    }
    return result
  },
}
