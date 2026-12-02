import { Fragment, useId, useState } from "react"
import { ChevronDown, Loader2 } from "lucide-react"
import { sentimentApi, type SentimentCounts, type SentimentMonth, type SentimentResponse } from "@/api/sentiment"
import { useSessions } from "@/hooks/useSession"
import { ShiliEvidence } from "@/components/chat/ShiliEvidence"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

interface Filters {
  talker: string
  start: string
  end: string
}

interface Analysis {
  filters: Filters
  displayName: string
  result: SentimentResponse
  revision: number
}

export default function SentimentView() {
  const { data: sessions = [] } = useSessions()
  const [filters, setFilters] = useState<Filters>({ talker: "", start: "", end: "" })
  const [filtersOpen, setFiltersOpen] = useState(true)
  const [searchText, setSearchText] = useState("")
  const [isAnalyzing, setIsAnalyzing] = useState(false)
  const [analysis, setAnalysis] = useState<Analysis | null>(null)
  const [error, setError] = useState("")
  const filterId = useId()
  const { talker, start, end } = filters
  const displayName = sessions.find((session) => session.talker === talker)?.name || talker
  const rangeValid = (!start && !end) || Boolean(start && end && start <= end)
  const rangeLabel = start || end ? `${start || "未选开始日期"} 至 ${end || "未选结束日期"}` : "最近 20 年"
  const stale = analysis !== null && (analysis.filters.talker !== talker || analysis.filters.start !== start || analysis.filters.end !== end)
  const search = searchText.trim().toLowerCase()
  const matches = search ? sessions.filter((session) => !session.talker.endsWith("@chatroom") &&
    (session.name?.toLowerCase().includes(search) || session.talker.toLowerCase().includes(search))).slice(0, 20) : []

  const handleAnalyze = async () => {
    if (!talker || !rangeValid || isAnalyzing) return
    const submitted = { filters, displayName }
    setFiltersOpen(false)
    setIsAnalyzing(true)
    setError("")
    try {
      const result = await sentimentApi.analyze({ talker, time_range: start && end ? `${start}~${end}` : undefined })
      setAnalysis((previous) => ({ ...submitted, result, revision: (previous?.revision ?? 0) + 1 }))
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "分析失败，请检查 AI 配置")
    } finally {
      setIsAnalyzing(false)
    }
  }

  return (
    <ScrollArea className="h-full">
      <div className="mx-auto max-w-5xl space-y-6 p-4 pb-20 sm:p-6">
        <header>
          <h2 className="text-2xl font-bold tracking-tight">聊天语气观察</h2>
          <p className="mt-1 text-sm text-muted-foreground">看看聊天样本里用了怎样的措辞、如何回应彼此。AI 只解读文字，不判断真实感受或关系好坏。</p>
        </header>

        <Card>
          <CardContent className="space-y-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <button type="button" onClick={() => setFiltersOpen(!filtersOpen)} aria-expanded={filtersOpen} aria-controls={filterId}
                className="inline-flex min-w-0 items-center gap-2 rounded-md text-left text-sm font-medium focus-visible:outline-2 focus-visible:outline-primary">
                <ChevronDown aria-hidden="true" className={`size-4 shrink-0 transition-transform ${filtersOpen ? "rotate-180" : ""}`} />
                <span className="break-words">筛选条件：{displayName || "未选聊天对象"} · {rangeLabel}</span>
              </button>
              <Button onClick={handleAnalyze} disabled={!talker || !rangeValid || isAnalyzing}>
                {isAnalyzing && <Loader2 aria-hidden="true" className="size-4 animate-spin" />}
                {isAnalyzing ? "正在分析…" : analysis ? "重新分析" : "开始分析"}
              </Button>
            </div>
            <div id={filterId} hidden={!filtersOpen} className="space-y-3 border-t pt-3">
              <label className="block space-y-1.5 text-sm">
                <span>搜索聊天对象</span>
                <Input placeholder="输入联系人名称或账号" value={searchText} onChange={(e) => setSearchText(e.target.value)} />
              </label>
              {search && (matches.length > 0 ? (
                <ul className="max-h-40 overflow-y-auto rounded-md border">
                  {matches.map((session) => (
                    <li key={session.talker}>
                      <button type="button" aria-pressed={talker === session.talker}
                        className="w-full break-words px-3 py-2 text-left text-sm hover:bg-muted aria-pressed:bg-muted"
                        onClick={() => {
                          setFilters((prev) => ({ ...prev, talker: session.talker }))
                          setSearchText("")
                        }}>
                        {session.name || session.talker}
                        {session.name && session.name !== session.talker && <span className="ml-2 text-xs text-muted-foreground">{session.talker}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : <p className="text-sm text-muted-foreground">没有匹配的单聊联系人。</p>)}
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1.5 text-sm">
                  <span>开始日期</span>
                  <Input type="date" value={start} onChange={(e) => setFilters((prev) => ({ ...prev, start: e.target.value }))} />
                </label>
                <label className="space-y-1.5 text-sm">
                  <span>结束日期</span>
                  <Input type="date" value={end} onChange={(e) => setFilters((prev) => ({ ...prev, end: e.target.value }))} />
                </label>
              </div>
              <p className="text-xs text-muted-foreground">请同时填写起止日期，或都留空。</p>
            </div>
            <p className="text-xs text-muted-foreground">开始分析后，文本样本将发送给已配置的 AI 服务。</p>
            {!rangeValid && <p role="status" className="text-sm text-destructive">请填写有效的起止日期，结束日期不能早于开始日期。</p>}
          </CardContent>
        </Card>

        {isAnalyzing && <p role="status" className="text-sm text-muted-foreground">正在分析所提交的筛选范围{analysis ? "，下方仍为上次结果" : ""}。</p>}
        {error && <p role="alert" className="rounded-md border p-4 text-sm text-destructive">{error}{analysis ? " 下方仍为上次结果。" : ""}</p>}
        {analysis && <SentimentResults key={analysis.revision} analysis={analysis} stale={stale} />}
        {!analysis && !isAnalyzing && !error && <p className="text-sm text-muted-foreground">选择一位联系人，生成第一份聊天观察。</p>}
      </div>
    </ScrollArea>
  )
}

function SentimentResults({ analysis, stale }: { analysis: Analysis; stale: boolean }) {
  const { result, displayName } = analysis
  const hasSamples = result.distribution.sample_count > 0
  return (
    <section aria-label="分析结果" className="space-y-4">
      {stale && <p role="status" className="rounded-md border border-amber-600/40 bg-amber-500/10 p-3 text-sm">筛选条件已变更。以下是上次分析结果，与当前筛选不同；请重新分析以更新。</p>}
      <Card>
        <CardHeader>
          <CardTitle>与 {displayName} 的聊天观察</CardTitle>
          <p className="text-sm text-muted-foreground">分析范围：{result.range_start} 至 {result.range_end} · {result.distribution.sample_count} 条文本样本</p>
          {hasSamples && (
            <p className="text-sm text-muted-foreground">
              AI 模型估计 · 配置模型：{result.model || "未提供"} · 分析时间：{result.analyzed_at ? (
                <time dateTime={result.analyzed_at}>{new Date(result.analyzed_at).toLocaleString("zh-CN")}</time>
              ) : "未提供"}
            </p>
          )}
        </CardHeader>
        <CardContent className="space-y-3">
          {!hasSamples ? <p className="text-sm text-muted-foreground">此日期范围没有可分析的文本样本。可以换一个日期范围再试。</p> : (
            <>
              {result.observations.length ? (
                <ul className="space-y-3">
                  {result.observations.map((observation, index) => (
                    <li key={index} className="space-y-2 rounded-md border p-3">
                      <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{observation.text}</p>
                      <ShiliEvidence title={`聊天观察 ${index + 1} 的依据`} entries={observation.evidence} label="查看依据" />
                    </li>
                  ))}
                </ul>
              ) : <p className="text-sm text-muted-foreground">模型未返回可展示的观察。</p>}
              <p className="text-xs text-muted-foreground">由近及远取样，每月最多取 {result.monthly_limit} 条，合计最多 {result.total_limit} 条；不代表完整聊天记录。证据入口仅展示能在样本中找到的原文。</p>
            </>
          )}
        </CardContent>
      </Card>
      {hasSamples && (
        <>
          <SentimentDistribution counts={result.distribution} />
          <SentimentTimeline timeline={result.timeline} />
          {result.overall_score !== null && <details className="rounded-md border p-4 text-sm text-muted-foreground">
            <summary className="cursor-pointer font-medium">模型整体估计（非关系评分）</summary>
            <p className="mt-2">文字整体偏积极的程度：{Math.round(result.overall_score * 100)} / 100。此数值是模型直接估计，不是消息比例，也不用于判断关系好坏。</p>
          </details>}
        </>
      )}
    </section>
  )
}

const distributionLabels = [
  { key: "positive", label: "积极表达", bar: "bg-teal-600" },
  { key: "neutral", label: "中性表达", bar: "bg-slate-500" },
  { key: "negative", label: "消极表达", bar: "bg-rose-600" },
  { key: "unclassified", label: "未归类", bar: "bg-slate-400" },
] as const

function formatPercent(count: number, total: number) {
  return `${new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 }).format(100 * count / total)}%`
}

function SentimentDistribution({ counts }: { counts: SentimentCounts }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">样本文字的语气分布</CardTitle>
        <p className="text-sm text-muted-foreground">模型逐条分类；分母是全部 {counts.sample_count} 条文本样本。遗漏或分类冲突的样本记为未归类。</p>
      </CardHeader>
      <CardContent>
        <ul className="space-y-3 text-sm">
          {distributionLabels.map(({ key, label, bar }) => (
            <li key={key} className="space-y-1">
              <div className="flex justify-between gap-3"><span>{label}</span><span className="tabular-nums">{counts[key]} / {counts.sample_count} 条 · {formatPercent(counts[key], counts.sample_count)}</span></div>
              <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-muted">
                <div className={`h-full rounded-full ${bar}`} style={{ width: `${100 * counts[key] / counts.sample_count}%` }} />
              </div>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}

function monthIndex(period: string) {
  const [year, month] = period.split("-").map(Number)
  return year * 12 + month - 1
}

function SentimentTimeline({ timeline }: { timeline: SentimentMonth[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">按月观察 · 积极表达占比</CardTitle>
        <p className="text-sm text-muted-foreground">每月仅以已归类的样本作分母。各月样本量不同，不用占比推断关系变化；无样本或未归类的月份不会按 0% 绘制。</p>
      </CardHeader>
      <CardContent>
        <ol className="space-y-3 text-sm">
          {timeline.map((month, index) => {
            const classified = month.sample_count - month.unclassified
            const gap = index > 0 ? monthIndex(month.period) - monthIndex(timeline[index - 1].period) - 1 : 0
            return (
              <Fragment key={month.period}>
                {gap > 0 && <li className="border-y border-dashed py-2 text-muted-foreground">相邻记录之间有 {gap} 个月未纳入样本</li>}
                <li className="space-y-1">
                  <div className="flex flex-wrap justify-between gap-x-3">
                    <span className="font-medium tabular-nums">{month.period}</span>
                    {classified > 0 ? <span className="tabular-nums">积极 {month.positive} / 已归类 {classified} 条 · {formatPercent(month.positive, classified)}<span className="text-muted-foreground">（抽样 {month.sample_count} 条）</span></span> : <span className="text-muted-foreground">{month.sample_count} 条样本均未归类，暂无占比</span>}
                  </div>
                  {classified > 0 && <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-muted">
                    <div className="h-full rounded-full bg-teal-600" style={{ width: `${100 * month.positive / classified}%` }} />
                  </div>}
                </li>
              </Fragment>
            )
          })}
        </ol>
      </CardContent>
    </Card>
  )
}
