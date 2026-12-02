import { useLayoutEffect, useId, useRef, useState, type Ref } from 'react'
import { addDays, format, startOfDay, subDays } from 'date-fns'
import { Button } from '@/components/ui/button'
import { getApiBaseUrl } from '@/lib/request'
import {
  CALL_LIMIT, CHAR_LIMIT, OCCASIONS, RECENT_DAYS, ROW_LIMIT, planQuickGift, portraitGiftClues, recentGiftClues,
  type GiftClue, type GiftFields, type GiftInput, type GiftPlan, type Occasion, type Portrait, type Side,
} from '../../shili/quick-gift.mjs'

export type ShiliQuickGiftMode = 'manual' | 'portrait' | 'recent'
export type ShiliQuickGiftProps = {
  talker?: string
  name?: string
  portrait?: Portrait
  people?: readonly string[]
  initialMode?: ShiliQuickGiftMode
  headingRef?: Ref<HTMLHeadingElement>
}

const field = 'mt-1 block w-full rounded border border-input bg-background px-3 py-2'
const errorText = (e: unknown) => e instanceof Error ? e.message : '处理失败，请重试。'
const modelRoute = '/api/v1/shili/model'
const sources = {manual:'手填明确愿望', portrait:'已有画像 · 已确认原话', recent:'近期私聊 · 已确认原话'}
const empty: GiftFields = {budget:'',owned:'',avoid:'',occasion:'',occasionDetail:'',style:'',intent:'',arrival:''}
type Config = { url: string; endpoint: string; model: string; revision: string }

function localUrl(path: string) {
  const url = new URL(getApiBaseUrl().replace(/\/$/, '') + path, window.location.href)
  if (!['http:', 'https:'].includes(url.protocol) || !['localhost','127.0.0.1','[::1]'].includes(url.hostname) || url.username || url.password)
    throw new Error('请在 WeTrace 设置中选择本机 API 地址。')
  return url
}

async function readJson(response: Response) {
  const body = await response.json().catch(() => null)
  if (!response.ok || !body || body.success === false)
    throw new Error(String(body?.error?.message || body?.message || `本机服务请求失败（HTTP ${response.status}）`).slice(0,240))
  return body
}

export function ShiliQuickGift(props: ShiliQuickGiftProps) {
  return <GiftSession key={JSON.stringify([props.talker, props.name, props.people, props.initialMode])} {...props} />
}

function GiftSession({talker='',name='',portrait,people,initialMode='manual',headingRef}: ShiliQuickGiftProps) {
  const id = useId()
  const recentAvailable = !!talker.trim() && !talker.toLowerCase().endsWith('@chatroom')
  const portraitAvailable = !!portrait
  const [mode,setMode] = useState<ShiliQuickGiftMode>(initialMode)
  const current = (mode==='recent' && !recentAvailable) || (mode==='portrait' && !portraitAvailable) ? 'manual' : mode
  const [recipient,setRecipient] = useState(name || people?.[1] || '')
  const [wish,setWish] = useState('')
  const [side,setSide] = useState<Side>('partner')
  const [clues,setClues] = useState<GiftClue[]>([])
  const [selected,setSelected] = useState<{index:number; portrait?:Portrait} | null>(null)
  const [form,setForm] = useState(empty)
  const [plan,setPlan] = useState<{value:GiftPlan; portrait?:Portrait} | null>(null)
  const [error,setError] = useState('')
  const sideLabel = (s: Side) => s==='self' ? (people?.[0] || '本人') : (people?.[1] || name || '对方')
  const recipientName = current==='portrait' ? sideLabel(side) : current==='recent' ? name || talker : recipient
  const choices = current==='portrait' ? portraitGiftClues(portrait,side) : clues
  const selectedIndex = selected && (current!=='portrait' || selected.portrait===portrait) ? selected.index : -1
  const activePlan = plan && (plan.value.source!=='portrait' || plan.portrait===portrait) ? plan.value : null

  function clear() { setPlan(null); setError('') }
  function switchMode(next: ShiliQuickGiftMode) { setMode(next); setSelected(null); setClues([]); clear() }
  function change<K extends keyof GiftFields>(key: K, value: GiftFields[K]) {
    setForm(old=>({...old,[key]:value,...(key==='occasion'?{occasionDetail:''}:{})})); clear()
  }

  return <section className="space-y-4 rounded-lg border p-4 text-sm [overflow-wrap:anywhere]" aria-labelledby={id}>
    <header><h3 id={id} ref={headingRef} tabIndex={-1} className="text-lg font-semibold">快速选礼</h3>
      <p>只根据收礼人明确表达、经你核对的愿望或兴趣整理方向，不根据性格猜礼物。</p></header>
    {(portraitAvailable || recentAvailable) && <div className="flex flex-wrap gap-2" role="group" aria-label="愿望来源">
      <Button type="button" aria-pressed={current==='manual'} variant={current==='manual'?'default':'outline'} onClick={()=>switchMode('manual')}>手动填写选礼</Button>
      {portraitAvailable && <Button type="button" aria-pressed={current==='portrait'} variant={current==='portrait'?'default':'outline'} onClick={()=>switchMode('portrait')}>使用已有画像选礼</Button>}
      {recentAvailable && <Button type="button" aria-pressed={current==='recent'} variant={current==='recent'?'default':'outline'} onClick={()=>switchMode('recent')}>近期私聊找线索</Button>}
    </div>}
    <form className="space-y-3" noValidate onSubmit={e=>{
      e.preventDefault();clear()
      try {
        const input: GiftInput = current==='manual' ? {type:current,wish} : {type:current,clue:choices[selectedIndex],confirmed:selectedIndex>=0}
        setPlan({value:planQuickGift({...form,recipient:recipientName,input}),portrait:current==='portrait'?portrait:undefined})
      } catch (e) { setError(errorText(e)) }
    }}>
    <div className="space-y-3">
      {current==='manual' ? <label className="block">收礼人<input className={field} maxLength={60} placeholder="姓名或称呼" value={recipient} onChange={e=>{setRecipient(e.target.value);clear()}} /></label>
        : current==='portrait' ? <label className="block">收礼人<select className={field} value={side} onChange={e=>{setSide(e.target.value as Side);setSelected(null);clear()}}>
          <option value="partner">{sideLabel('partner')}</option><option value="self">{sideLabel('self')}</option>
        </select></label> : <p>收礼人（当前私聊）：<strong>{recipientName}</strong></p>}
      {current==='recent' && <RecentClues talker={talker} onClues={next=>{setClues(next);setSelected(null);clear()}} />}
      {current==='manual' ? <label className="block">已明确表达的愿望
        <input className={field} maxLength={70} placeholder="例如：手冲咖啡器具" value={wish} onChange={e=>{setWish(e.target.value);clear()}} />
        <span className="text-xs text-muted-foreground">不读取聊天，只使用你填写的内容，不需要账号或模型。</span>
      </label> : <>
        {current==='portrait' && <p className="text-xs text-muted-foreground">只使用已有画像中的可核对原话，不会重新分析聊天或调用模型。</p>}
        {choices.length ? <fieldset className="max-h-64 space-y-2 overflow-auto rounded border p-2"><legend>核对原话后选择一条，即确认用于选礼</legend>
          {choices.map((clue,i)=><label className="block cursor-pointer rounded border p-2" key={i}>
            <span className="flex items-start gap-2"><input type="radio" name={`${id}-clue`} className="mt-1" checked={selectedIndex===i} onChange={()=>{setSelected({index:i,portrait:current==='portrait'?portrait:undefined});clear()}} />
              <strong>{clue.kind==='want'?'愿望':'兴趣'} · {clue.label}</strong></span>
            <span className="block whitespace-pre-wrap pl-5">原话：“{clue.quote}”</span>
          </label>)}
        </fieldset> : current==='portrait' && <p>没有可确认的愿望或兴趣原话。可改用手填愿望，不会猜测偏好。</p>}
      </>}
    </div>
      <label className="block">预算上限（元）<input className={field} type="number" min="0.01" max="1000000" step="0.01" value={form.budget} onChange={e=>change('budget',e.target.value)} />
        <span className="text-xs text-muted-foreground">只用于规划和排序，不是实际报价。</span>
      </label>
      <fieldset className="grid gap-3 sm:grid-cols-2"><legend className="mb-1">排除关键词（逗号或顿号分隔，可能漏掉近义词）</legend>
        <label>已有物品<input className={field} maxLength={600} value={form.owned} onChange={e=>change('owned',e.target.value)} /></label>
        <label>避开项<input className={field} maxLength={600} value={form.avoid} onChange={e=>change('avoid',e.target.value)} /></label>
      </fieldset>
      <details className="rounded border p-3"><summary className="cursor-pointer font-medium">补充送礼安排（可选）</summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label>场合<select className={field} value={form.occasion} onChange={e=>change('occasion',e.target.value as Occasion)}>
            <option value="">不指定</option>{Object.entries(OCCASIONS).map(([value,label])=><option key={value} value={value}>{label}</option>)}
          </select></label>
          {form.occasion==='other' && <label>其他场合说明<input className={field} maxLength={40} value={form.occasionDetail} onChange={e=>change('occasionDetail',e.target.value)} /></label>}
          <label>送礼风格<input className={field} maxLength={70} value={form.style} onChange={e=>change('style',e.target.value)} /></label>
          <label>想表达的心意<input className={field} maxLength={100} value={form.intent} onChange={e=>change('intent',e.target.value)} /></label>
          <label>期望最晚到货日（仅提醒）<input type="date" className={field} value={form.arrival} onChange={e=>change('arrival',e.target.value)} /></label>
        </div>
      </details>
      <Button type="submit">查看本地选礼方向</Button>
    </form>
    <div aria-live="polite">{error && <p className="text-destructive">{error}</p>}{activePlan && <GiftResult plan={activePlan} />}</div>
  </section>
}

function GiftResult({plan}: {plan:GiftPlan}) {
  return <div className="space-y-2 rounded border p-3">
    <h4 className="font-semibold">给 {plan.recipient} 的选礼方向</h4>
    <p>线索来源：{sources[plan.source]} · {plan.label}</p>
    {plan.quote && <blockquote className="whitespace-pre-wrap border-l-2 pl-2">“{plan.quote}”</blockquote>}
    <p>计划预算上限：¥{plan.budget.toFixed(2)}{plan.occasion && ` · ${plan.occasion}`}</p>
    <p className="font-medium">仅为本地规划，不查询商品目录；价格、库存和到货时间均未核实。</p>
    {plan.owned.length>0 && <p>已有物品排除：{plan.owned.join('、')}</p>}
    {plan.avoid.length>0 && <p>避开项排除：{plan.avoid.join('、')}{plan.expandedAvoid.length>0 && `（含相关关键词：${plan.expandedAvoid.join('、')}）`}</p>}
    {plan.ideas.length ? <ul className="space-y-2">{plan.ideas.map(idea=><li key={idea.title} className="rounded border p-2"><strong>{idea.title}</strong><p>{idea.reason}</p></li>)}</ul>
      : <p>{plan.allBlocked ? '所有方向都被已有物品或避开关键词排除，未生成替代礼物。请核对排除项，或补充另一条明确愿望。' : '没有足够具体的方向。请再确认一个明确愿望，不会根据其他线索猜测。'}</p>}
    {plan.style && <p>送礼方式备注：{plan.style}</p>}
    {plan.intent && <p>心意备注：{plan.intent}</p>}
    {plan.arrival && <p>期望最晚到货日：{plan.arrival}。下单前请与商家核对，不代表到货承诺。</p>}
  </div>
}

function RecentClues({talker,onClues}: {talker:string;onClues:(clues:GiftClue[])=>void}) {
  const active = useRef<AbortController|null>(null)
  const [busy,setBusy] = useState(false)
  const [config,setConfig] = useState<Config|null>(null)
  const [read,setRead] = useState(false)
  const [send,setSend] = useState(false)
  const [calls,setCalls] = useState(0)
  const [status,setStatus] = useState('')
  useLayoutEffect(()=>()=>{active.current?.abort();active.current=null},[])

  async function run(loadConfig: boolean) {
    if (active.current || (!loadConfig && !(config && read && send))) return
    const controller = new AbortController(), {signal} = controller
    active.current = controller; onClues([]); setCalls(0); setBusy(true)
    if (loadConfig) {setConfig(null);setRead(false);setSend(false);setStatus('正在读取本机的模型配置…')}
    try {
      const headers = {'X-Auth-Token':localStorage.getItem('auth_token') || ''}
      const options = {signal,headers,redirect:'error',cache:'no-store'} as const
      const url = localUrl(modelRoute)
      if (loadConfig) {
        const response = await fetch(url,options)
        const {data} = await readJson(response), revision = response.headers.get('ETag')
        signal.throwIfAborted()
        if (!revision || data?.enabled!==true || typeof data.model!=='string' || !data.model.trim() || typeof data.endpoint!=='string' || !data.endpoint.trim())
          throw new Error('没有可用的模型配置。请在 WeTrace 设置中保存模型，再读取配置，或改用手填愿望。')
        setConfig({url:url.href,endpoint:data.endpoint,model:data.model,revision});setStatus('仅已读取本机配置，尚未读取聊天或调用模型。')
      } else if (config) {
        function checkConfig() {
          signal.throwIfAborted()
          if (config && localUrl(modelRoute).href!==config.url) throw Object.assign(new Error('本机 API 地址已变更，请重新读取配置并授权。'),{retryable:false})
        }
        checkConfig()
        const today = startOfDay(new Date()), start = subDays(today,RECENT_DAYS-1), end = addDays(today,1)
        const exportUrl = localUrl('/api/v1/export/chat')
        exportUrl.searchParams.set('talker',talker);exportUrl.searchParams.set('format','shili')
        exportUrl.searchParams.set('time_range',`${format(start,'yyyy-MM-dd')}~${format(today,'yyyy-MM-dd')}`)
        setStatus('正在本机读取并筛选短文本…')
        const payload = await readJson(await fetch(exportUrl,options));signal.throwIfAborted()
        const result = await recentGiftClues(payload,{peer:talker,model:config.model,from:start.toISOString(),to:end.toISOString(),signal,
          onCall:n=>{setCalls(n);setStatus('正在提取并复核小样本中的原话…')},
          request:async({messages},phaseSignal)=>{
            checkConfig()
            const combined = phaseSignal && phaseSignal!==signal ? AbortSignal.any([signal,phaseSignal]) : signal
            combined.throwIfAborted()
            const response = await fetch(config.url,{...options,signal:combined,method:'POST',
              headers:{...headers,'Content-Type':'application/json','X-Shili-Intent':'analyze','If-Match':config.revision},
              body:JSON.stringify({consent:true,endpoint:config.endpoint,model:config.model,messages})})
            combined.throwIfAborted()
            if (response.status===409) {
              setConfig(null);setRead(false);setSend(false)
              throw Object.assign(new Error('模型配置已变更，请重新读取并授权。'),{retryable:false})
            }
            if (!response.ok) throw Object.assign(new Error(`模型请求失败（HTTP ${response.status}），请检查配置或改用手填愿望。`),{retryable:false})
            const {data} = await readJson(response);combined.throwIfAborted()
            if (typeof data?.content!=='string') throw new Error('模型未返回有效文本。')
            return {content:data.content,usage:data.usage}
          }})
        signal.throwIfAborted();onClues(result.clues)
        setStatus(result.message || `已处理 ${result.processed} 条可发送文本。请核对并确认一条原话。`)
      }
    } catch (e) { if (!signal.aborted) setStatus(errorText(e)) }
    finally { if (active.current===controller) {active.current=null;setBusy(false)} }
  }

  return <div className="space-y-2 rounded border p-3">
    <p>仅本机读取当前双人私聊最近 {RECENT_DAYS} 天。筛选后最多发送 {ROW_LIMIT} 条、每条不超过 {CHAR_LIMIT} 字符的文字，不含语音转写或附件。小样本不代表完整画像。</p>
    <fieldset className="space-y-2" disabled={busy}>
      <Button type="button" variant="outline" onClick={()=>void run(true)}>允许读取本机模型配置</Button>
      {config && <>
        <p>模型服务地址：{config.endpoint} · 模型：{config.model}</p>
        <label className="flex items-start gap-2"><input className="mt-1" type="checkbox" checked={read} onChange={e=>{setRead(e.target.checked);onClues([]);setStatus('')}} />我有权使用这些记录，同意在本机读取这段私聊。</label>
        <label className="flex items-start gap-2"><input className="mt-1" type="checkbox" checked={send} onChange={e=>{setSend(e.target.checked);onClues([]);setStatus('')}} />我同意将筛选后的短文本发送给上述服务处理，服务商可能计费。</label>
      </>}
      <Button type="button" disabled={!config || !read || !send} onClick={()=>void run(false)}>查找可确认的线索</Button>
    </fieldset>
    <p>本轮模型请求：{calls}/{CALL_LIMIT}（含重试）。达到上限停止。</p>
    {busy && <Button type="button" variant="outline" onClick={()=>{active.current?.abort();active.current=null;setBusy(false);setStatus('已取消，已发送的片段不能撤回。')}}>取消</Button>}
    <p role="status">{status}</p>
  </div>
}
