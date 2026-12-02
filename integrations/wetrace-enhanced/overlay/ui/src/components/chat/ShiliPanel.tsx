import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { format, subDays } from 'date-fns'
import { Button } from '@/components/ui/button'
import { getApiBaseUrl } from '@/lib/request'
import { analyzeShili } from '../../shili/engine.mjs'
import { analyzeWithModel } from '../../shili/model-engine.mjs'
import { ShiliReport, type ShiliResult } from './ShiliReport'

type Props = { talker: string; name: string; onClose: () => void }
type Config = { model: string; endpoint: string; revision: string }
const modelRoute = '/api/v1/shili/model'
function localUrl(path: string) {
  const url = new URL(getApiBaseUrl().replace(/\/$/, '') + path, window.location.href)
  if (!['http:', 'https:'].includes(url.protocol) || !['localhost','127.0.0.1','[::1]'].includes(url.hostname) || url.username || url.password) throw new Error('请在 WeTrace 设置中选择本机 API 地址。')
  return url
}
function headers() { return { 'X-Auth-Token': localStorage.getItem('auth_token') || '' } }
async function json(response: Response, onConflict?: () => void) {
  const body = await response.json().catch(() => null)
  if (!response.ok || !body || body.success === false) {
    if (body?.code === 'SHILI_CALL_DIRECTION') onConflict?.()
    throw new Error(String(body?.error?.message || body?.message || `本机服务请求失败（HTTP ${response.status}）`).slice(0,240))
  }
  return body
}
export function ShiliPanel(props: Props) { return <Session key={props.talker} {...props}/> }
function Session({talker,name,onClose}: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const active = useRef<AbortController | null>(null)
  const [mode, setMode] = useState<'model'|'offline'>('model')
  const [depth,setDepth] = useState<'balanced'|'full'>('balanced')
  const [scope,setScope] = useState('recent')
  const [config,setConfig] = useState<Config|null>(null)
  const [consent,setConsent] = useState(false)
  const [send,setSend] = useState(false)
  const [busy,setBusy] = useState(false)
  const [status,setStatus] = useState('')
  const [conflict,setConflict] = useState(false)
  const [excluded,setExcluded] = useState(0)
  const [result,setResult] = useState<ShiliResult|null>(null)
  const group = talker.toLowerCase().endsWith('@chatroom')
  useEffect(() => {
    const d = dialog.current!, trigger = document.activeElement
    d.showModal()
    return () => { active.current?.abort(); d.close(); if(trigger instanceof HTMLElement && trigger.isConnected) trigger.focus() }
  }, [])
  function clear() { setResult(null); setStatus(''); setConflict(false); setExcluded(0); setConsent(false); setSend(false) }
  function begin() { active.current?.abort(); const c = new AbortController(); active.current = c; setBusy(true); return c.signal }
  function fail(e: unknown) { setStatus(e instanceof Error ? e.message : '处理失败，请重试。') }
  async function checkConfig() {
    clear(); setConfig(null); const signal = begin(); setStatus('正在读取本机模型配置…')
    try {
      const response = await fetch(localUrl(modelRoute),{signal,headers:headers(),redirect:'error',cache:'no-store'})
      const {data}=await json(response), revision=response.headers.get('ETag')
      if(!revision) throw new Error('模型配置版本不可用，请重新打开最新版客户端。')
      signal.throwIfAborted()
      if(data?.enabled !== true || typeof data.model !== 'string' || !data.model.trim() || typeof data.endpoint !== 'string' || !data.endpoint.trim()) throw new Error('未配置可用模型。请在 WeTrace 设置中配置并保存模型，再重新读取。')
      setConfig({model:data.model,endpoint:data.endpoint,revision}); setStatus('配置已读取，尚未读取会话或调用模型。')
    } catch(e) { if(!signal.aborted) fail(e) } finally { if(!signal.aborted) setBusy(false) }
  }
  const ready = consent && (mode === 'offline' || (!!config && send)) && !group
  async function start(omit = false) {
    if(!ready || busy) return
    const signal = begin(); setResult(null); setConflict(false); setExcluded(0); setStatus('正在读取所选会话…')
    try {
      const url = localUrl('/api/v1/export/chat'); url.searchParams.set('talker',talker); url.searchParams.set('format','shili')
      if(omit) url.searchParams.set('omit_ambiguous_calls','1')
      if(scope === 'recent') { const today = new Date(); url.searchParams.set('time_range',`${format(subDays(today,29),'yyyy-MM-dd')}~${format(today,'yyyy-MM-dd')}`) }
      const payload = await json(await fetch(url,{signal,headers:headers(),redirect:'error',cache:'no-store'}), () => {if(!signal.aborted) setConflict(true)})
      signal.throwIfAborted(); let next: ShiliResult
      if(mode === 'model' && config && send) {
        setStatus('正在分析会话片段…'); let calls = 0
        const data = await analyzeWithModel(payload,{peer:talker, signal, model:config.model, depth,
          onProgress: (p: unknown) => { if(!signal.aborted) setStatus(typeof p === 'string' ? p : `正在整理模型报告 · 已请求 ${calls} 次`) },
          request: async ({messages}: {messages:unknown}, subSignal?:AbortSignal) => {
            signal.throwIfAborted(); const combined = subSignal && subSignal !== signal ? AbortSignal.any([signal,subSignal]) : signal
            setStatus(`正在请求模型 · 第 ${++calls} 次`)
            const response=await fetch(localUrl(modelRoute),{method:'POST',signal:combined,redirect:'error',cache:'no-store',headers:{...headers(),'Content-Type':'application/json','X-Shili-Intent':'analyze','If-Match':config.revision},body:JSON.stringify({consent:true,model:config.model,endpoint:config.endpoint,messages})})
            if(response.status===409){setConfig(null);setSend(false);throw Object.assign(new Error('配置已变更，请重新读取模型配置并确认授权。'),{retryable:false})}
            if(!response.ok)throw Object.assign(new Error(`模型调用失败（HTTP ${response.status}），请检查设置、API Key、额度或服务可用性。`),{retryable:false})
            const {data}=await json(response)
            combined.throwIfAborted(); if(typeof data?.content !== 'string') throw new Error('模型未返回 JSON 文本。')
            try { return {...JSON.parse(data.content),usage:data.usage} } catch { throw new Error('模型返回的内容不是有效 JSON，请重试或手动选择离线分析。') }
          }})
        next = {mode:'model',data}
      } else if(mode === 'offline') { setStatus('正在本机整理偏好…'); next = {mode:'offline',data:await analyzeShili(payload,{peer:talker,signal})} } else throw new Error('请重新确认模型配置。')
      signal.throwIfAborted(); setResult(next); setExcluded(Number(payload.excluded_call_direction)||0); setStatus(next.mode==='model' ? `报告已生成：处理 ${next.data.coverage.processed}/${next.data.coverage.eligible} 条可读正文，请结合报告的覆盖范围阅读。` : '离线报告已生成。')
    } catch(e) { if(!signal.aborted) fail(e) } finally { if(!signal.aborted) setBusy(false) }
  }
  return <dialog ref={dialog} onCancel={e=>{e.preventDefault();onClose()}} aria-labelledby="shili-title" className="m-auto max-h-[90dvh] w-[min(42rem,95vw)] space-y-4 overflow-auto rounded-xl border bg-background p-5 text-sm text-foreground backdrop:bg-black/45 [overflow-wrap:anywhere]">
    <header className="flex items-start justify-between border-b pb-3"><div><h2 id="shili-title" className="text-lg font-semibold">拾礼选礼</h2><p>当前会话 · {name || talker}</p></div><Button variant="ghost" onClick={onClose}>关闭</Button></header>
    {group ? <p>仅支持双人私聊，不会读取群聊记录。</p> : <><fieldset disabled={busy} className="space-y-3"><legend className="font-semibold">01 分析方式与范围</legend>
      <div className="flex flex-wrap gap-4">{(['model','offline'] as const).map(m=><label key={m}><input type="radio" checked={mode===m} onChange={()=>{clear();setMode(m);setConfig(null)}}/> {m==='model'?'模型分析（首选）':'离线规则（不发送）'}</label>)}</div>
      <label>聊天范围 <select value={scope} onChange={e=>{clear();setScope(e.target.value)}}><option value="recent">最近 30 天</option><option value="all">全部记录</option></select></label>
      {mode==='model' && <div className="space-y-2 rounded-lg border p-3"><label>分析深度　<select value={depth} onChange={e=>{clear();setDepth(e.target.value as typeof depth)}}><option value="balanced">均衡选读（推荐）</option><option value="full">完整分析（请求及费用可能较多）</option></select></label><p>提取、复核和归纳可能产生多次 API 请求，费用按服务商计。先授权读取本机配置。此步骤不读取聊天，不调用模型。</p><Button variant="outline" onClick={checkConfig}>允许读取本机模型配置</Button> <Link className="underline" to="/settings" onClick={onClose}>打开 WeTrace 设置</Link>
      {config && <label className="block"><input type="checkbox" checked={send} onChange={e=>{if(!e.target.checked) clear();setSend(e.target.checked)}}/> 我同意将所选会话范围的文本片段发往 {config.endpoint}，由模型 {config.model} 处理。</label>}</div>}
      <label className="block"><input type="checkbox" checked={consent} onChange={e=>{if(!e.target.checked) clear();else setConsent(true)}}/> 我有权使用这些记录，并同意读取所选会话。</label>
    </fieldset>
    {busy ? <Button onClick={()=>{active.current?.abort();setBusy(false);setStatus('已取消后续处理；已发送的片段无法撤回。')}}>取消处理</Button> : <><Button disabled={!ready} onClick={()=>start()}>{mode==='model'?'开始模型分析':'开始离线分析'}</Button>{!ready && <p className="text-xs text-muted-foreground">{mode==='model'?'请读取配置，并分别确认读取会话和发送片段。':'请先同意读取所选会话。'}</p>}</>}
    {conflict && <div><p>存在方向不明的通话结果。仅在你确认后排除这些通话，其他身份冲突仍会阻止分析。</p><Button disabled={!ready || busy} onClick={()=>start(true)}>排除异常通话后分析</Button></div>}
    <p role="status">{status}</p>{excluded>0 && <p>已排除 {excluded} 条方向冲突的通话结果。</p>}
    {result && <ShiliReport result={result}/>}</>}
  </dialog>
}
