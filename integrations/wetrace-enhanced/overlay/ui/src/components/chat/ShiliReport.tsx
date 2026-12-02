import { useState, type Ref } from 'react'
import { Button } from '@/components/ui/button'
import type { analyzeShili } from '../../shili/engine.mjs'
import type { ModelResult } from './shiliProfileSession.mjs'
import { ShiliEvidence } from './ShiliEvidence'
import { ShiliQuickGift, type ShiliQuickGiftMode } from './ShiliQuickGift'
// @ts-expect-error Vendored upstream JavaScript has no declarations.
import { reportMarkdown } from '../../shili/vendor/core.mjs'

type Side = 'self' | 'partner'
export type ShiliResult = { mode: 'offline'; data: Awaited<ReturnType<typeof analyzeShili>> } | { mode: 'model'; data: ModelResult }
type Props = { result: ShiliResult; people?: string[]; inputRange?: string; headingRef?: Ref<HTMLHeadingElement>; onExportProgress?: () => void; exportBusy?: boolean }
type Source = { id: number; side: number; quote: string; date?: string; source_excerpt?: string }
type Claim = { claim_id: string; category: string; statement: string; basis?: string; uncertainty?: string; status?: string; evidence?: Source[]; counter_evidence?: Source[] }
const domains = [
  ['兴趣与愿望', ['like', 'want', 'wish']], ['已有物品与避开项', ['owns', 'avoid', 'dislike']], ['送礼风格', ['gift_style']],
  ['性格与行为', ['personality', 'behavior']], ['价值观', ['value']], ['变化', ['change']],
] as const
const states: Record<string, string> = { complete: '完整处理可分析文字', sampled: '均衡选读 · 部分覆盖', partial: '部分完成', interrupted: '已中断 · 阶段性结果' }
const claimStatus: Record<string, string> = { current: '当前', historical: '历史', uncertain: '有待确认', conflicted: '线索冲突', changed: '已有变化' }
const kindName: Record<string, string> = { like: '喜欢', want: '愿望', wish: '愿望', avoid: '避开', owns: '已有', dislike: '不喜欢' }
const days = (start?: string, end?: string) => start && end ? `${start.slice(0, 10)} 至 ${end.slice(0, 10)}` : '日期未知'
const escapeHtml = (value: string) => value.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c] || c))

function Findings({ claims, people }: { claims: Claim[]; people: string[] }) {
  if (!claims.length) return <p className="text-muted-foreground">证据不足，未作判断。</p>
  return <ul className="space-y-2">{claims.map(c => {
    const entries = ([['支持原话', c.evidence], ['相反线索', c.counter_evidence]] as const).flatMap(([label, refs]) => (refs ?? []).filter(ref => ref.quote).map((ref, i) => ({
      id: `${label}-${ref.id}-${i}`, speaker: `${label} · ${people[ref.side] || '发言人未知'}`, date: ref.date,
      text: ref.source_excerpt && ref.source_excerpt !== ref.quote ? `${ref.quote}\n\n原消息上下文：${ref.source_excerpt}` : ref.quote,
    })))
    return <li key={c.claim_id} className="rounded border p-2">
      <p className="text-xs text-muted-foreground">{c.basis === 'explicit' ? '明确表达（模型归类）' : '系统归纳（模型推断）'}{c.status && claimStatus[c.status] ? ` · ${claimStatus[c.status]}` : ''}</p>
      <p>{c.statement}</p>{c.uncertainty && <p className="text-xs">限制：{c.uncertainty}</p>}
      <ShiliEvidence title={c.statement} entries={entries} />
    </li>
  })}</ul>
}

export function ShiliReport({ result, people = ['我', '对方'], inputRange, headingRef, onExportProgress, exportBusy }: Props) {
  const [giftMode, setGiftMode] = useState<ShiliQuickGiftMode | null>(null)
  const model = result.mode === 'model' ? result.data : null
  const modelProfiles = model?.profiles as Array<{ claims: Claim[] }> | undefined
  const shared = model as (ModelResult & { relationship: Claim[]; perceptions: Claim[] }) | null
  const local = result.mode === 'offline' ? result.data.report as { conversation?: { date_start?: string; date_end?: string }; profiles?: Record<Side, { preferences?: Array<{ level?: string }> }> } : null
  const peopleName = (s: Side) => people[s === 'self' ? 0 : 1] || (s === 'self' ? '我' : '对方')
  function download(kind: 'md' | 'json' | 'html') {
    const markdown: string = result.mode === 'model' ? result.data.markdown : reportMarkdown(result.data.report)
    const body = kind === 'md' ? markdown : kind === 'html' ? `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>拾礼分析报告</title><style>body{max-width:65rem;margin:2rem auto;padding:0 1rem;font:16px/1.65 system-ui}article{white-space:pre-wrap;overflow-wrap:anywhere}</style><h1>拾礼分析报告</h1><p>此文件可能包含私人聊天原话，请妥善保管。</p><article>${escapeHtml(markdown)}</article></html>` : JSON.stringify({ format: 'shili-profile-report', version: 1, mode: result.mode, inputRange, report: result.mode === 'model' ? result.data : result.data.report }, null, 2)
    const type = kind === 'html' ? 'text/html;charset=utf-8' : kind === 'md' ? 'text/markdown;charset=utf-8' : 'application/json'
    const url = URL.createObjectURL(new Blob([body], { type })); const a = document.createElement('a'); a.href = url; a.download = `拾礼分析报告.${kind}`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return <section className="space-y-4 border-t pt-4">
    <h3 ref={headingRef} tabIndex={-1} className="text-lg font-semibold">03 {result.mode === 'model' ? '模型画像' : '离线分析报告'}</h3>
    <p>先阅读结论和覆盖范围，再核对原话或选择送礼方向。画像不代表对人物、性格或关系的定论。</p>
    <div className="space-y-1 rounded bg-muted/40 p-3">
      <p>所选输入实际日期：{inputRange || '日期未知'}</p>
      {model ? <><p>{states[model.coverage.report_state] || '覆盖状态未确认'} · 完整处理 {model.coverage.processed_complete_messages}/{model.coverage.eligible} 条可分析文字</p><p>实际处理日期：{days(model.coverage.processed_date_start, model.coverage.processed_date_end)}（首末日期不等于连续覆盖）</p><p>本轮请求 {model.usage.requests} 次 · 复用 {model.usage.cached_requests} 步 · 服务商报告输入 {model.usage.input_tokens}、输出 {model.usage.output_tokens} tokens{model.usage.tokens_complete ? '' : '（用量不完整）'}。费用以服务商账单为准。</p></> : <><p>本机规则处理 {result.mode === 'offline' && result.data.eligible} 条可读文字，未调用模型。</p><p>实际处理日期：{days(local?.conversation?.date_start, local?.conversation?.date_end)}</p></>}
    </div>
    <article aria-label="报告正文" className="space-y-3">
      <div className="grid gap-3 lg:grid-cols-2">{(['self', 'partner'] as const).map((person, i) => {
        const preferences = result.mode === 'offline' ? result.data.preferences.filter(p => p.side === person).map((p, index) => ({ ...p, index })) : []
        return <section key={person} className="min-w-0 space-y-3 rounded-lg border p-3">
          <h4 className="font-semibold">{person === 'self' ? '本人' : '对方'} · {peopleName(person)}</h4>
          {domains.map(([label, keys]) => {
            const kinds: readonly string[] = keys
            const matches = preferences.filter(p => kinds.includes(p.kind))
            return <div key={label} className="space-y-1"><h5 className="font-medium">{label}</h5>
              {model ? <Findings people={people} claims={(modelProfiles?.[i]?.claims || []).filter(c => kinds.includes(c.category))} /> : matches.length ? matches.map(p => <div key={p.index} className="rounded border p-2">
                <p>{kindName[p.kind] || p.kind} · {p.label}</p><p className="text-xs text-muted-foreground">{local?.profiles?.[person]?.preferences?.[p.index]?.level === 'direct' ? '明确表达候选（规则识别，待核实）' : '系统归纳（规则线索，待核实）'}</p>
                <ShiliEvidence title={`${peopleName(person)} · ${p.label}`} entries={p.quote ? [{ speaker: peopleName(person), text: p.quote }] : []} />
              </div>) : <p className="text-muted-foreground">证据不足，未作判断。</p>}
            </div>
          })}
        </section>
      })}</div>
      {([['双方关系与互动', shared?.relationship], ['双向认知', shared?.perceptions]] as const).map(([title, claims]) => <section key={title} className="rounded border p-3"><h4 className="font-semibold">{title}</h4><Findings claims={claims || []} people={people} /></section>)}
    </article>
    <details className="rounded border p-3"><summary className="cursor-pointer font-medium">导出报告</summary><p className="my-2">HTML 可离线阅读。文件可能包含私人引文和画像；请妥善保存，分享前先检查内容。进度文件不含 API Key。</p><div className="flex flex-wrap gap-2">
      <Button variant="outline" onClick={() => download('html')}>报告 HTML</Button><Button variant="outline" onClick={() => download('md')}>报告 Markdown</Button><Button variant="outline" onClick={() => download('json')}>报告 JSON</Button>{onExportProgress && <Button variant="outline" disabled={exportBusy} onClick={onExportProgress}>下载分析进度 JSON</Button>}
    </div></details>
    <section className="space-y-3 rounded border p-3" aria-label="可选选礼">
      <h4 className="font-semibold">按需选礼</h4>
      <div className="flex flex-wrap gap-2"><Button variant="outline" aria-pressed={giftMode === 'manual'} onClick={() => setGiftMode('manual')}>我知道对方想要什么</Button><Button variant="outline" aria-pressed={giftMode === 'portrait'} onClick={() => setGiftMode('portrait')}>使用已有画像，不重新分析</Button></div>
      {giftMode && <ShiliQuickGift key={giftMode} portrait={result} people={people} initialMode={giftMode} />}
    </section>
  </section>
}
