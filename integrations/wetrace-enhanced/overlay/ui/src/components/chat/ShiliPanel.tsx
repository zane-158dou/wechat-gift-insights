import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { format, subDays } from 'date-fns'
import { Button } from '@/components/ui/button'
import { getApiBaseUrl } from '@/lib/request'
import { analyzeShili } from '../../shili/engine.mjs'
import { dateRange, openArchive, readProgressFile, recentStart, selectArchive, type Archive, type ChatPayload, type ProgressFile } from './shiliArchive.mjs'
import { asModelReport, exportProfileCheckpoint, profileSource, restoreProfileProgress, runProfileSession, type Checkpoint, type ProfileSource, type Settings } from './shiliProfileSession.mjs'
import { ShiliReport, type ShiliResult } from './ShiliReport'

export type ShiliPanelProps = { talker?: string; name?: string; onClose: () => void; source?: 'zip' | 'chat' }
type Config = { model: string; endpoint: string; revision: string }
type Saved = { source:ProfileSource; settings:Settings; entries:Checkpoint }
type Task = 'zip'|'progress'|'config'|'export'|'analysis'|'model'
const modelRoute = '/api/v1/shili/model'
const dateLabel = (start:string,end:string) => start && end ? `${start.slice(0,10)} 至 ${end.slice(0,10)}` : '日期未知'
const phases: Record<string,string> = {extract:'提取线索',audit:'复核原话与归属',synthesis:'归纳人物画像'}
const control = 'rounded border border-input bg-background px-2 py-1'
const errorText = (e:unknown) => e instanceof Error ? e.message : '处理失败，请重试。'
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
function modelFailure(message:string) { return Object.assign(new Error(message),{code:'MODEL_NOT_AVAILABLE',retryable:false}) }
export function ShiliPanel(props: ShiliPanelProps) { return <Session key={`${props.source || ''}:${props.talker || ''}`} {...props}/> }
function Session({talker='',name='',source,onClose}: ShiliPanelProps) {
  const zip = source==='zip' || !talker
  const group = !zip && talker.toLowerCase().endsWith('@chatroom')
  const dialog = useRef<HTMLDialogElement>(null)
  const zipInput = useRef<HTMLInputElement>(null), progressInput = useRef<HTMLInputElement>(null)
  const active = useRef<AbortController | null>(null)
  const reportHeading = useRef<HTMLHeadingElement>(null)
  const [task,setTask] = useState<Task|null>(null)
  const [archive,setArchive] = useState<Archive|null>(null), [self,setSelf] = useState(-1)
  const [progress,setProgress] = useState<{file:string;data:ProgressFile}|null>(null)
  const [progressError,setProgressError] = useState('')
  const [mode,setMode] = useState<'model'|'offline'|''>('')
  const [depth,setDepth] = useState<'balanced'|'full'>('balanced')
  const [scope,setScope] = useState<'recent'|'all'>('recent')
  const [config,setConfig] = useState<Config|null>(null)
  const [consent,setConsent] = useState(false), [send,setSend] = useState(false)
  const [status,setStatus] = useState(''), [error,setError] = useState('')
  const [conflict,setConflict] = useState(false), [excluded,setExcluded] = useState(0)
  const [result,setResult] = useState<ShiliResult|null>(null), [inputRange,setInputRange] = useState('')
  const [saved,setSaved] = useState<Saved|null>(null), [paused,setPaused] = useState(false)
  const [cap,setCap] = useState('12'), [calls,setCalls] = useState(0)
  const selection = useMemo(()=>archive && self>=0 ? selectArchive(archive,scope,self) : null,[archive,scope,self])
  useEffect(() => {
    const d = dialog.current!, trigger = document.activeElement
    d.showModal()
    return () => { active.current?.abort(); d.close(); if(trigger instanceof HTMLElement && trigger.isConnected) trigger.focus() }
  }, [])
  useEffect(()=>{ if(result && !task) reportHeading.current?.focus() },[result,task])
  function begin(next:Task) {
    if(active.current) return null
    const c = new AbortController(); active.current=c; setTask(next); setError(''); return c
  }
  function finish(c:AbortController) { if(active.current===c) {active.current=null;setTask(null)} }
  function stop(keep:boolean) {
    active.current?.abort(); active.current=null; setTask(null)
    if(!keep && (task==='model'||task==='analysis')) {setSaved(null);setPaused(false)}
    else if(keep) setPaused(true)
    setStatus(task==='model'?(keep?'已暂停。可继续并复用已完成的步骤；已发送的片段不能撤回。':'已取消并清除本轮内存进度；已发送的片段不能撤回，也可能计费。'):'已取消本地处理。')
  }
  function resetAnalysis() {
    setResult(null); setInputRange(''); setStatus(''); setError(''); setConflict(false); setExcluded(0)
    setSaved(null);setPaused(false);setCalls(0);setSend(false)
  }
  async function loadZip(file:File) {
    const c=begin('zip'); if(!c)return
    resetAnalysis(); setArchive(null);setSelf(-1);setConsent(false);setStatus('正在本机读取聊天 ZIP…')
    try {const value=await openArchive(file,c.signal);c.signal.throwIfAborted();setScope(value.range.end?'recent':'all');setArchive(value);setStatus('ZIP 已在本机读取；请确认发言人。')}
    catch(e){if(!c.signal.aborted){setError(errorText(e));setStatus('')}}finally{finish(c)}
  }
  async function loadProgress(file:File) {
    const c=begin('progress');if(!c)return
    resetAnalysis();setProgress(null);setProgressError('');setStatus('正在本机检查分析进度 JSON…')
    try {const data=await readProgressFile(file);c.signal.throwIfAborted();setProgress({file:file.name,data});setStatus('进度格式有效。模型分析前会在本机核对聊天、人物、范围和模型。')}
    catch(e){if(!c.signal.aborted){setProgressError(errorText(e));setStatus('')}}finally{finish(c)}
  }
  async function checkConfig() {
    const c=begin('config');if(!c)return
    setConfig(null);setSend(false);setStatus('正在读取本机模型配置…')
    try {
      const response=await fetch(localUrl(modelRoute),{signal:c.signal,headers:headers(),redirect:'error',cache:'no-store'})
      const {data}=await json(response), revision=response.headers.get('ETag')
      c.signal.throwIfAborted()
      if(!revision) throw new Error('本机模型配置版本不可用，请更新 WeTrace 或重新打开客户端。')
      if(data?.enabled!==true || typeof data.model!=='string' || !data.model.trim() || typeof data.endpoint!=='string' || !data.endpoint.trim()) throw new Error('未配置可用模型。请先在 WeTrace 设置保存模型和 API Key，再重新读取。')
      setConfig({model:data.model,endpoint:data.endpoint,revision});setStatus('配置已读取；本步骤没有读取聊天或调用模型。')
    }catch(e){if(!c.signal.aborted){setError(errorText(e));setStatus('')}}finally{finish(c)}
  }
  const capNumber=Number(cap), capValid=Number.isSafeInteger(capNumber)&&capNumber>=1&&capNumber<=1000
  const ready=!!mode && consent && (!zip || !!selection?.count) && !progressError && (mode==='offline'||(!!config && send && capValid))
  async function start(omit=false) {
    if(!ready || task || group)return
    const c=begin(mode==='model'?'model':'analysis');if(!c)return
    const {signal}=c;setResult(null);setConflict(false);if(!omit)setExcluded(0);setPaused(false);setCalls(0)
    let callsThisRun=0
    try {
      setStatus(zip?'正在整理所选 ZIP 记录…':'正在读取本机会话…')
      let payload:ChatPayload
      if(zip && selection) payload=selection.payload
      else {
        const url=localUrl('/api/v1/export/chat');url.searchParams.set('talker',talker);url.searchParams.set('format','shili')
        if(omit)url.searchParams.set('omit_ambiguous_calls','1')
        if(scope==='recent'){const today=new Date();url.searchParams.set('time_range',`${format(subDays(today,29),'yyyy-MM-dd')}~${format(today,'yyyy-MM-dd')}`)}
        payload=await json(await fetch(url,{signal,headers:headers(),redirect:'error',cache:'no-store'}),()=>{if(!signal.aborted)setConflict(true)})
      }
      signal.throwIfAborted()
      const range=dateRange(payload.blob_data.messages);setInputRange(`${dateLabel(range.start,range.end)}${range.undated?`（另有 ${range.undated} 条无日期）`:''}`)
      setExcluded(Number(payload.excluded_call_direction)||0)
      if(mode==='offline') {
        setStatus('正在本机整理可读文字和规则线索…')
        const data=await analyzeShili(payload,{peer:zip?undefined:talker,signal});signal.throwIfAborted()
        setResult({mode:'offline',data});setStatus('离线报告已生成。没有调用模型。');return
      }
      if(!config || !send)throw new Error('请重新确认模型配置与发送授权。')
      const settings:Settings={mode:'custom',provider:config.endpoint,model:config.model,scope:depth}
      const prepared=profileSource(payload,{peer:zip?undefined:talker,signal,fingerprint:zip&&archive?`${archive.fingerprint}:${scope}:${self}`:`chat:${talker}:${scope}:${omit}`})
      const prior=saved && saved.settings.model===settings.model && saved.settings.provider===settings.provider ? saved : null
      const resume=prior?.source.fingerprint===prepared.fingerprint && JSON.stringify(prior?.source.rows)===JSON.stringify(prepared.rows)
      const entries=resume && prior ? [...prior.entries] : progress ? await restoreProfileProgress(progress.data,prepared,settings) : []
      signal.throwIfAborted()
      setSaved({source:prepared,settings,entries})
      setStatus(entries.length?`已核对 ${entries.length} 个成功步骤，正在恢复…`:'正在规划所选正文的分析批次…')
      const data=await runProfileSession(prepared,settings,{signal,checkpoint:entries,maxRequests:capNumber,
        onProgress:(message)=>{if(!signal.aborted)setStatus(message)},
        request:async({messages,phase},subSignal)=>{
          signal.throwIfAborted();subSignal?.throwIfAborted()
          const combined=subSignal && subSignal!==signal ? AbortSignal.any([signal,subSignal]):signal
          setCalls(++callsThisRun);setStatus(`${phases[phase]||'分析'} · 正在等待模型响应`)
          const response=await fetch(localUrl(modelRoute),{method:'POST',signal:combined,redirect:'error',cache:'no-store',headers:{...headers(),'Content-Type':'application/json','X-Shili-Intent':'analyze','If-Match':config.revision},body:JSON.stringify({consent:true,model:config.model,endpoint:config.endpoint,messages})})
          if(response.status===409){if(!signal.aborted){setConfig(null);setSend(false)}throw modelFailure('模型配置已变更。请重新读取配置并确认发送授权；若恢复原模型与地址，可继续复用成功步骤。')}
          if(!response.ok)throw modelFailure(`模型调用失败（HTTP ${response.status}）。请查 WeTrace 设置和服务商的密钥、额度与连接；本机服务不提供更具体的服务商错误。`)
          const {data}=await json(response);combined.throwIfAborted()
          try {const value=JSON.parse(data.content);if(!value||typeof value!=='object'||Array.isArray(value))throw new Error();return {...value,usage:data.usage}}
          catch {throw Object.assign(new Error('模型未返回有效分析 JSON。可检查模型设置后继续或选择离线分析。'),{code:'MODEL_OUTPUT_INVALID'})}
        }})
      signal.throwIfAborted();setResult({mode:'model',data});setPaused(data.coverage.report_state==='partial');setStatus('画像已生成，请先阅读报告与实际覆盖范围。')
    }catch(e){
      if(!signal.aborted){
        const failure=e as {code?:string;partialReport?:unknown}
        if(failure?.partialReport)setResult({mode:'model',data:asModelReport(failure.partialReport)})
        if(failure?.code==='PROFILE_BUDGET'){setPaused(true);setStatus(`本轮已达到 ${capNumber} 次请求上限，已暂停。可继续下一轮并复用成功步骤。`)}
        else {setStatus('');setError(errorText(e));if(callsThisRun>0)setPaused(true)}
      }
    }finally{finish(c)}
  }
  async function downloadProgress() {
    if(!saved?.entries.length)return
    const c=begin('export');if(!c)return
    try {const snapshot=await exportProfileCheckpoint(saved.source,saved.settings,[...saved.entries]);c.signal.throwIfAborted();const url=URL.createObjectURL(new Blob([JSON.stringify(snapshot)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='拾礼分析进度.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);setStatus('已下载含聊天证据的进度文件，请妥善保存。')}
    catch(e){if(!c.signal.aborted)setError(errorText(e))}finally{finish(c)}
  }
  const exportProgress=saved?.entries.length?downloadProgress:undefined
  return <dialog ref={dialog} onCancel={e=>{e.preventDefault();onClose()}} aria-labelledby="shili-title" className="m-auto max-h-[90dvh] w-[min(72rem,95vw)] space-y-5 overflow-auto rounded-xl border bg-background p-5 text-sm text-foreground backdrop:bg-black/45 [overflow-wrap:anywhere]">
    <header className="flex items-start justify-between gap-2 border-b pb-3"><div><h2 id="shili-title" className="text-lg font-semibold">拾礼 · 人物画像</h2><p>{zip?'导入聊天记录 ZIP，不需要选择联系人。':`当前会话 · ${name || talker}`}</p></div><Button variant="ghost" onClick={onClose}>关闭</Button></header>
    {group?<p>仅支持双人私聊，不会读取群聊记录。</p>:<>
      <fieldset disabled={!!task} className="space-y-3"><legend className="font-semibold">01 聊天来源与身份</legend>
        {zip && <div className="space-y-2"><p id="shili-zip-help">选择 WeTrace 导出的双人聊天 ZIP（.zip）。仅在本机读取聊天条目，不打开媒体，不调用模型。</p><input ref={zipInput} hidden type="file" accept=".zip,application/zip" onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void loadZip(f)}}/><Button aria-describedby="shili-zip-help" onClick={()=>zipInput.current?.click()}>{archive?'更换聊天记录 ZIP':'选择聊天记录 ZIP'}</Button></div>}
        {archive && <div className="space-y-2 rounded border p-3"><p><strong>{archive.filename}</strong> · 来源条目 {archive.entry}</p><p>导出日期：{archive.exportedAt||'未记录'} · 聊天内容指纹：<code>{archive.fingerprint.slice(0,12)}</code></p><p>归档全范围：{dateLabel(archive.range.start,archive.range.end)} · 原始 {archive.total} 条{archive.range.undated?` · 无日期 ${archive.range.undated} 条`:''}{archive.omitted?` · ${archive.omitted} 条未归入发言人`:''}</p>
          <label className="block">哪位发言人是你？ <select className={control} value={self} onChange={e=>{resetAnalysis();setConsent(false);setSelf(Number(e.target.value))}}><option value={-1}>请选择本人</option>{archive.people.map((p,i)=><option key={i} value={i}>{p.label} · {p.count} 条{i===archive.suggested?'（导出信息提示）':''}</option>)}</select></label>
          <details><summary className="cursor-pointer">核对两位发言人的文字预览（仅本机）</summary>{archive.people.map((p,i)=><p key={i} className="my-2"><strong>{p.label}：</strong>{archive.rows.find(r=>r.speaker===i&&r.content.trim())?.content.slice(0,120)}</p>)}</details>
        </div>}
        <div className="space-y-2"><p id="shili-progress-help">继续上次分析（可选）：第一次分析请跳过。请选择通过「下载分析进度」保存的 JSON，不能用画像报告代替。请先导入原聊天 ZIP，并使用同一身份、范围、深度和模型，以便只复用相同条件下的分析步骤。</p><input hidden ref={progressInput} type="file" accept=".json,application/json" onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void loadProgress(f)}}/><Button variant="outline" aria-describedby="shili-progress-help" onClick={()=>progressInput.current?.click()}>选择分析进度 JSON</Button>{progress && <span className="ml-2">{progress.file}</span>}{(progress||progressError)&&<Button variant="ghost" onClick={()=>{resetAnalysis();setProgress(null);setProgressError('')}}>移除进度</Button>}{progressError&&<p role="alert">{progressError}</p>}</div>
        {(!zip||archive)&&<label className="block">聊天范围 <select className={control} value={scope} onChange={e=>{resetAnalysis();setConsent(false);setScope(e.target.value as typeof scope)}}><option value="recent" disabled={zip&&!archive?.range.end}>{zip?'归档最近 30 天':'最近 30 天（截至今天）'}</option><option value="all">全部记录</option></select></label>}
        {zip&&scope==='recent'&&archive?.range.end&&<p>选择区间：{dateLabel(recentStart(archive.range.end),archive.range.end)}，以归档最后一条有日期的消息为准，不含无日期消息。</p>}
        {selection&&<p>所选输入实际日期：{dateLabel(selection.range.start,selection.range.end)} · {selection.count} 条{selection.range.undated?`（其中 ${selection.range.undated} 条无日期）`:''}。报告另列实际处理的文字与日期。</p>}
      </fieldset>
      <fieldset disabled={!!task} className="space-y-3"><legend className="font-semibold">02 分析方式与授权</legend>
        <div className="flex flex-wrap gap-4">{(['offline','model'] as const).map(m=><label key={m}><input name="shili-mode" type="radio" checked={mode===m} onChange={()=>{resetAnalysis();setMode(m)}}/> {m==='model'?'模型画像（需要发送授权）':'离线规则（不发送）'}</label>)}</div>
        {mode==='offline'&&<p>仅在本机按规则整理线索，不推断性格与关系；不复用模型进度。</p>}
        {mode==='model'&&<div className="space-y-2 rounded-lg border p-3"><p>先读取本机配置，不读取聊天，也不会发起模型请求。</p><Button variant="outline" onClick={()=>void checkConfig()}>读取本机模型配置</Button> <Link className="underline" to="/settings" onClick={onClose}>打开 WeTrace 设置</Link>
          <div className="flex flex-wrap gap-3"><label>分析深度 <select className={control} value={depth} onChange={e=>{resetAnalysis();setDepth(e.target.value as typeof depth)}}><option value="balanced">均衡选读（可能只覆盖部分文字）</option><option value="full">尝试完整阅读可分析文字</option></select></label><label>本轮请求上限 <input className={`${control} w-24`} type="number" min={1} max={1000} step={1} value={cap} onChange={e=>setCap(e.target.value)}/></label></div>
          {!capValid&&<p role="alert">请输入 1 至 1000 的整数。</p>}
          <p>提取、复核、归纳和重试均计入本轮上限。上限不是费用上限；失败或取消的请求也可能计费，实际费用以服务商账单为准。</p>
          {config&&<label className="block"><input type="checkbox" checked={send} onChange={e=>setSend(e.target.checked)}/> 我同意向 {config.endpoint} 的 {config.model} 发送所选范围内的必要聊天片段进行分析。</label>}
        </div>}
        <label className="block"><input type="checkbox" checked={consent} onChange={e=>{setConsent(e.target.checked);if(!e.target.checked)setSend(false)}}/> {zip?'我有权使用这份 ZIP，并同意整理所选聊天范围。':'我有权使用这些记录，并同意读取所选会话范围。'}</label>
      </fieldset>
      {paused&&!task&&<p>本轮已停止，不会继续发送文本。选择继续将启用新一轮请求额度，可能产生费用；也可以先保存进度，稍后继续。</p>}
      <div className="flex flex-wrap gap-2">{task?<>{task==='model'&&<Button onClick={()=>stop(true)}>暂停分析</Button>}<Button variant="outline" onClick={()=>stop(false)}>取消处理</Button></>:<Button disabled={!ready} onClick={()=>void start(excluded>0)}>{mode==='model'?(paused?'继续下一轮':'开始模型分析'):mode==='offline'?'开始离线分析':'请选择分析方式'}</Button>}{conflict&&<Button variant="outline" disabled={!ready||!!task} onClick={()=>void start(true)}>仅排除方向不明的通话后重试</Button>}{paused&&!task&&exportProgress&&<Button variant="outline" onClick={()=>void exportProgress()}>保存进度，稍后继续</Button>}</div>
      <p role="status">{status}{mode==='model'&&calls>0?` · 本轮已发起 ${calls}/${capNumber} 次请求（含已发起的重试）`:''}</p>{error&&<p role="alert">{error}</p>}{excluded>0&&<p>已排除 {excluded} 条方向冲突的通话结果。</p>}
      {result?<ShiliReport result={result} inputRange={inputRange} people={selection?.names ?? ['我',name||'对方']} headingRef={reportHeading} onExportProgress={exportProgress} exportBusy={!!task}/>:exportProgress&&!task&&<details className="rounded border p-3"><summary className="cursor-pointer">导出</summary><p>进度含聊天证据，不含 API Key；请保存到受信任的位置。</p><Button variant="outline" onClick={()=>void downloadProgress()}>下载分析进度 JSON</Button></details>}
      <p className="text-xs text-muted-foreground">ZIP、进度和画像只在本次窗口内使用，关闭即丢弃内存进度；分析进度可手动导出。模型模式下服务商会收到所需文本，取消不能撤回已发送内容。</p>
    </>}
  </dialog>
}
