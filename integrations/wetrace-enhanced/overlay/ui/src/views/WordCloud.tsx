import { useId, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { wordcloudApi, type SpeakerScope, type WordCloudParams, type WordItem } from "@/api/wordcloud"
import { useSessions } from "@/hooks/useSession"
import { ShiliEvidence } from "@/components/chat/ShiliEvidence"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { cn, formatNumber } from "@/lib/utils"

const selectClass = "h-9 w-full rounded-md border bg-background px-2 text-sm"
const speakerLabels = { all: "全部发言人", self: "仅我", other: "仅其他人" }
const maxIgnored = 50

function queryCloud(talker: string, params: WordCloudParams, signal: AbortSignal) {
  return talker ? wordcloudApi.getWordCloud(talker, params, signal) : wordcloudApi.getGlobalWordCloud(params, signal)
}

export default function WordCloudView() {
  const { data: sessions = [], isLoading: sessionsLoading, isError: sessionsError } = useSessions()
  const [mode, setMode] = useState<"global" | "session">("global")
  const [selectedTalker, setSelectedTalker] = useState("")
  const [search, setSearch] = useState("")
  const [startDate, setStartDate] = useState("")
  const [endDate, setEndDate] = useState("")
  const [speaker, setSpeaker] = useState<SpeakerScope>("all")
  const [sender, setSender] = useState("")
  const [limit, setLimit] = useState(30)
  const [focusedTerm, setFocusedTerm] = useState("")
  const [ignored, setIgnored] = useState<string[]>([])
  const [notice, setNotice] = useState("")
  const detailId = useId()
  const detail = useRef<HTMLElement>(null)
  const ignoreStatus = useRef<HTMLParagraphElement>(null)

  const talker = mode === "session" ? selectedTalker : ""
  const dateError = Boolean(startDate) !== Boolean(endDate) ? "请同时填写开始和结束日期，或同时留空。" :
    startDate && startDate > endDate ? "结束日期不能早于开始日期。" : ""
  const params: WordCloudParams = {
    time_range: startDate && endDate ? `${startDate}~${endDate}` : undefined,
    speaker,
    sender: talker && sender ? sender : undefined,
    limit,
    ignore: ignored.length ? ignored.join(",") : undefined,
  }
  const { data, isLoading, isError } = useQuery({
    queryKey: ["wordcloud", talker, params],
    queryFn: ({ signal }) => queryCloud(talker, params, signal),
    enabled: !dateError && (mode === "global" || !!talker),
  })
  const current = !dateError && (mode === "global" || talker) ? data : undefined
  const selectedSession = sessions.find((session) => session.talker === selectedTalker)
  const filteredSessions = sessions.filter((session) => `${session.name ?? ""} ${session.talker}`.toLowerCase().includes(search.trim().toLowerCase()))
  const selectedSender = current?.senders.find((person) => person.id === sender)
  const focused = current?.words.find((word) => word.text === focusedTerm)
  const max = current?.words[0]?.count || 1

  function resetScope(resetSender = true) {
    setFocusedTerm("")
    if (resetSender) setSender("")
  }

  function focusWord(term: string) {
    setFocusedTerm(term)
    requestAnimationFrame(() => detail.current?.focus())
  }

  function ignoreWord(term: string) {
    if (ignored.length >= maxIgnored) return
    setIgnored([...ignored, term])
    setNotice(`已忽略「${term}」。`)
    setFocusedTerm("")
    ignoreStatus.current?.focus()
  }

  function undoIgnore() {
    const last = ignored.at(-1)
    if (!last) return
    setIgnored(ignored.slice(0, -1))
    setNotice(`已恢复「${last}」。`)
    ignoreStatus.current?.focus()
  }

  return (
    <ScrollArea className="h-full">
      <div className="mx-auto max-w-5xl space-y-5 p-6 pb-20">
        <header>
          <h2 className="text-2xl font-bold tracking-tight">词云分析</h2>
          <p className="mt-1 text-sm text-muted-foreground">词频只反映所选消息中出现的次数，不代表发言人的喜好、兴趣或购买意愿。</p>
        </header>
        <Card>
          <CardContent className="grid gap-4 pt-6 sm:grid-cols-2">
            <label className="grid gap-1 text-sm">会话范围
              <select className={selectClass} value={mode} onChange={(event) => { setMode(event.target.value as typeof mode); resetScope() }}>
                <option value="global">跨会话（限量样本）</option>
                <option value="session">指定会话</option>
              </select>
            </label>
            <label className="grid gap-1 text-sm">发言人
              <select className={selectClass} value={speaker} onChange={(event) => { setSpeaker(event.target.value as SpeakerScope); resetScope() }}>
                {Object.entries(speakerLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            {mode === "session" && <>
              <label className="grid gap-1 text-sm">搜索会话
                <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="联系人、群聊或 ID" />
              </label>
              <label className="grid gap-1 text-sm">选择会话
                <select className={selectClass} value={selectedTalker} onChange={(event) => { setSelectedTalker(event.target.value); resetScope() }}>
                  <option value="">{sessionsLoading ? "正在读取会话…" : sessionsError ? "无法读取会话" : "请选择会话"}</option>
                  {selectedSession && !filteredSessions.includes(selectedSession) && <option value={selectedTalker}>{selectedSession.name || selectedTalker}</option>}
                  {filteredSessions.map((session) => <option key={session.talker} value={session.talker}>{session.name || session.talker}</option>)}
                </select>
              </label>
              {talker.endsWith("@chatroom") && speaker !== "self" && <label className="grid gap-1 text-sm sm:col-span-2">群成员（可选）
                <select className={selectClass} value={sender} onChange={(event) => { setSender(event.target.value); resetScope(false) }}>
                  <option value="">不限定成员</option>
                  {sender && !selectedSender && <option value={sender}>{sender}</option>}
                  {current?.senders.map((person) => <option key={person.id} value={person.id}>{person.name === person.id ? person.name : `${person.name}（${person.id}）`}</option>)}
                </select>
              </label>}
            </>}
            <label className="grid gap-1 text-sm">开始日期
              <Input type="date" value={startDate} onChange={(event) => { setStartDate(event.target.value); resetScope() }} />
            </label>
            <label className="grid gap-1 text-sm">结束日期（含当天）
              <Input type="date" value={endDate} onChange={(event) => { setEndDate(event.target.value); resetScope() }} />
            </label>
            <label className="grid gap-1 text-sm">显示词数
              <select className={selectClass} value={limit} onChange={(event) => { setLimit(Number(event.target.value)); resetScope(false) }}>
                {[15, 30, 50, 100].map((value) => <option key={value} value={value}>前 {value} 词</option>)}
              </select>
            </label>
            {dateError && <p role="alert" className="text-sm text-destructive sm:col-span-2">{dateError}</p>}
          </CardContent>
        </Card>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <p ref={ignoreStatus} tabIndex={-1} role="status" className="text-muted-foreground">{notice} {ignored.length ? `本页已忽略 ${ignored.length} 个词。` : "忽略只影响本页，不改变聊天记录。"}</p>
          {ignored.length > 0 && <Button type="button" variant="outline" size="sm" onClick={undoIgnore}>撤销忽略「{ignored.at(-1)}」</Button>}
        </div>
        {isLoading && <p role="status" className="text-sm text-muted-foreground">正在统计词频…</p>}
        {isError && !dateError && (mode === "global" || talker) && <p role="alert" className="text-sm text-destructive">加载词云数据失败。</p>}
        {current && <>
          <Card>
            <CardHeader><CardTitle>统计范围与样本</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-sm">
              <p>{current.talker ? `会话：${selectedSession?.name || current.talker}` : `跨会话样本：已读取 ${current.sessions_scanned} 个会话，${current.sessions_with_messages} 个有符合条件的消息`}
                {` · ${current.sender ? `群成员：${selectedSender?.name || current.sender}` : speakerLabels[current.speaker]}`}</p>
              <p>请求日期：{current.requested_start} 至 {current.requested_end}；实际消息日期：{current.actual_start && current.actual_end ? `${current.actual_start} 至 ${current.actual_end}` : "无"}</p>
              <p>{formatNumber(current.total_messages)} 条文本消息 · {formatNumber(current.total_words)} 次词项出现（不含忽略词）</p>
              <p className="text-muted-foreground">{!current.talker && "最多读取 40 个会话；"}每个会话最多取范围内最早的 {formatNumber(current.per_session_limit)} 条文本消息，再按发言人筛选。{current.truncated && "已达到样本上限，不是全部记录。"}</p>
              <p className="text-muted-foreground">中文使用相邻双字和独立单字，英文及代码词项不区分大小写；过滤常见虚词与纯数字。过长消息不参与统计。</p>
            </CardContent>
          </Card>
          {current.words.length === 0 ? <p role="status" className="text-sm text-muted-foreground">此范围内暂无可显示的词项。</p> : <>
            <Card>
              <CardHeader><CardTitle>词云</CardTitle></CardHeader>
              <CardContent className="flex flex-wrap items-center justify-center gap-2">
                {current.words.map((word) => (
                  <button key={word.text} type="button" aria-label={`${word.text}：${word.count} 次`} aria-pressed={focused?.text === word.text} aria-controls={detailId}
                    className={cn("max-w-full break-all rounded-md border border-transparent px-2 py-1 font-semibold hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring", focused?.text === word.text && "border-primary bg-primary/10")}
                    style={{ fontSize: `${14 + 28 * Math.sqrt(word.count / max)}px` }} onClick={() => focusWord(word.text)}>
                    {word.text}
                  </button>
                ))}
              </CardContent>
            </Card>
            <section id={detailId} tabIndex={-1} ref={detail} aria-label="词项详情" className="scroll-mt-4">
              {focused ? <FocusedTerm key={focused.text} word={focused} talker={talker} params={params} onIgnore={ignoreWord} canIgnore={ignored.length < maxIgnored} /> :
                <p className="text-sm text-muted-foreground">点选词云或排行中的词项，查看词频和可核对的原文示例。</p>}
            </section>
            <Card>
              <CardHeader><CardTitle>词频排行</CardTitle></CardHeader>
              <CardContent>
                <ol className="space-y-1">
                  {current.words.map((word, index) => (
                    <li key={word.text}>
                      <button type="button" aria-label={`第 ${index + 1} 名，${word.text}：${word.count} 次`} aria-pressed={focused?.text === word.text} aria-controls={detailId}
                        className={cn("grid w-full grid-cols-[2rem_minmax(3rem,1fr)_minmax(2rem,1fr)_auto] items-center gap-2 rounded-md p-2 text-left text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring", focused?.text === word.text && "bg-primary/10")}
                        onClick={() => focusWord(word.text)}>
                        <span className="text-muted-foreground">{index + 1}</span>
                        <span className="break-all font-medium">{word.text}</span>
                        <span aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-muted"><span className="block h-full rounded-full bg-primary" style={{ width: `${100 * word.count / max}%` }} /></span>
                        <span className="tabular-nums">{formatNumber(word.count)} 次</span>
                      </button>
                    </li>
                  ))}
                </ol>
              </CardContent>
            </Card>
          </>}
        </>}
      </div>
    </ScrollArea>
  )
}

function FocusedTerm({ word, talker, params, onIgnore, canIgnore }: { word: WordItem; talker: string; params: WordCloudParams; onIgnore: (term: string) => void; canIgnore: boolean }) {
  const [revealed, setRevealed] = useState(false)
  const evidence = useQuery({
    queryKey: ["wordcloud-evidence", talker, params, revealed ? word.text : null],
    queryFn: ({ signal }) => queryCloud(talker, { ...params, term: word.text }, signal),
    enabled: revealed,
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  })
  return (
    <Card>
      <CardHeader><CardTitle className="break-all">词项：{word.text}</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p>出现 {formatNumber(word.count)} 次（我 {formatNumber(word.self_count)} · 其他人 {formatNumber(word.other_count)}）。</p>
        <p className="text-muted-foreground">最多展示 5 条实际存储的匹配消息。示例只用于核对词频。</p>
        <div className="flex flex-wrap items-center gap-2">
          <ShiliEvidence title={`「${word.text}」的原文示例`} label="查看原文示例" entries={evidence.data?.focused?.examples} loading={evidence.isLoading} error={evidence.isError} onRevealChange={setRevealed} />
          <Button type="button" variant="outline" size="sm" disabled={!canIgnore} onClick={() => onIgnore(word.text)}>忽略此词</Button>
          {!canIgnore && <span className="text-muted-foreground">忽略列表已达上限，请先撤销。</span>}
        </div>
      </CardContent>
    </Card>
  )
}
