import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { analyzeShili, recommendShili } from '../../shili/engine.mjs'
import { analyzeWithModel, recommendFromModel } from '../../shili/model-engine.mjs'
// @ts-expect-error Vendored upstream JavaScript has no declarations.
import { recommendForReport, reportMarkdown, reviewReport } from '../../shili/vendor/core.mjs'

type Side = 'self'|'partner'
type Idea = { title:string; reason:string }
type Candidate = { index:number; kind:string; label:string; quote:string; status?:string }
export type ShiliResult = {mode:'offline';data:Awaited<ReturnType<typeof analyzeShili>>} | {mode:'model';data:Awaited<ReturnType<typeof analyzeWithModel>>}
const sides: Side[] = ['partner','self']
const sideName = (s:Side) => s==='self'?'我':'对方'
const kindName:Record<string,string> = {like:'喜欢',want:'愿望',wish:'愿望',avoid:'避开',owns:'已有',dislike:'不喜欢'}
const inputClass = 'mt-1 block w-full rounded border border-input bg-background px-3 py-2'
const initial = {budget:'300',occasion:'生日',style:'',intent:'',deliver_by:'',exclude:'',wish:''}
const fields = {occasion:'场合',budget:'预算上限（元）',style:'送礼风格',intent:'送礼意图',deliver_by:'最晚送达日',exclude:'避开（用逗号分隔）',wish:'手动填写收礼人愿望'}
export function ShiliReport({result}:{result:ShiliResult}) {
  const [side,setSide] = useState<Side>('partner'), [form,setForm] = useState(initial)
  const [selected,setSelected] = useState<number[]>([]), [ideas,setIdeas] = useState<Idea[]|null>(null), [error,setError] = useState('')
  const markdown:string = result.mode==='model'?result.data.markdown:reportMarkdown(result.data.report)
  const peopleName = (s:Side) => result.mode==='model'?result.data.people[s === 'self' ? 0 : 1].name || sideName(s):sideName(s)
  function candidates(s:Side):Candidate[] {
    return result.mode==='model'?result.data.people[s === 'self' ? 0 : 1].candidates:result.data.preferences.filter(p=>p.side===s).map((p,index)=>({...p,index}))
  }
  function resetIdeas(){setIdeas(null);setError('')}
  const missing = !selected.length && !form.wish.trim() ? '请先核实并勾选原话，或手动填写收礼人愿望。' : !form.budget.trim() || !Number.isFinite(Number(form.budget)) || Number(form.budget)<=0 ? '请填写大于零的有效预算。' : !form.occasion.trim() ? '请填写送礼场合。' : ''
  function recommend() {
    resetIdeas(); if(missing) {setError(missing);document.getElementById('shili-gift-'+(!selected.length && !form.wish.trim()?'wish':(!form.occasion.trim()?'occasion':'budget')))?.focus();return}
    try {
      const options = {...form,budget:Number(form.budget),wish:form.wish.trim(),exclude:form.exclude.split(/[,，、;；\n]+/).map(x=>x.trim()).filter(Boolean), selectedIndices:selected}
      if(result.mode==='model') setIdeas(recommendFromModel(result.data,side === 'self' ? 0 : 1,options).ideas)
      else {
        const labels = candidates(side).filter(p=>selected.includes(p.index)).map(p=>p.label)
        if(side==='partner' && !options.wish && !options.exclude.length && !form.style && !form.intent && !form.deliver_by) setIdeas(recommendShili(result.data,{...options,confirmedPreferences:labels}))
        else {
          const edits = candidates(side).filter(p=>selected.includes(p.index)).map(p=>({action:'add',role:side,kind:p.kind,label:p.label}))
          if(options.wish) edits.push({action:'add',role:side,kind:'want',label:options.wish})
          const reviewed = reviewReport(result.data.report,edits,side)
          setIdeas(recommendForReport(reviewed,{...options,recipient:side}).gifts.ideas)
        }
      }
    } catch(e) {setError(e instanceof Error?e.message:'无法生成建议，请检查输入。')}
  }
  function download() {
    const url=URL.createObjectURL(new Blob([markdown],{type:'text/markdown;charset=utf-8'})); const a=document.createElement('a');a.href=url;a.download='拾礼分析报告.md';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
  }
  return <section className="space-y-4 border-t pt-4"><div className="flex items-center justify-between"><h3 className="font-semibold">02 {result.mode==='model'?'模型':'离线'}分析报告</h3><Button variant="outline" onClick={download}>下载报告</Button></div>
    <article aria-label="报告正文" className="max-h-80 space-y-1 overflow-auto rounded-lg bg-muted/40 p-3">{markdown.split(/\r?\n/).map((line,i)=>/^#{1,6}\s/.test(line)?<h4 key={i} className="pt-2 font-semibold">{line.replace(/^#{1,6}\s+/,'')}</h4>:<p key={i} className="whitespace-pre-wrap">{line}</p>)}</article>
    <h3 className="font-semibold">03 核对原话，选择送礼方向</h3>
    <label>收礼人<select aria-label="收礼人" className={inputClass} value={side} onChange={e=>{setSide(e.target.value as Side);setSelected([]);setForm(initial);resetIdeas()}}>{sides.map(s=><option key={s} value={s}>{sideName(s)}{peopleName(s)!==sideName(s)?` · ${peopleName(s)}`:''}</option>)}</select></label>
    <ul className="max-h-64 space-y-2 overflow-auto">{candidates(side).map(p=><li className="rounded-lg border p-3" key={p.index}><strong>{kindName[p.kind] || p.kind} · {p.label}</strong><blockquote className="my-1 border-l-2 pl-2">{p.quote || '无可核对的原话'}</blockquote>{(['want','like'].includes(p.kind) && !['historical','conflicted','changed'].includes(p.status||'')) && <label><input type="checkbox" checked={selected.includes(p.index)} onChange={e=>{setSelected(e.target.checked?[...selected,p.index]:selected.filter(i=>i!==p.index));resetIdeas()}}/> 已核实此线索</label>}</li>)}</ul>
    {!candidates(side).length && <p>这位收礼人没有可核对的候选。仍可填写愿望、预算与限制，生成建议。</p>}
    <div className="grid gap-3 sm:grid-cols-2">{(Object.keys(fields) as (keyof typeof fields)[]).map(k=><label key={k}>{fields[k]}<input id={'shili-gift-'+k} className={inputClass} type={k==='deliver_by'?'date':k==='budget'?'number':'text'} value={form[k]} onChange={e=>{setForm({...form,[k]:e.target.value});resetIdeas()}}/></label>)}</div>
    <p className="text-xs text-muted-foreground">{missing || '选礼方向不代表已核验的商品报价或到货承诺。'}</p><Button onClick={recommend}>查看选礼建议</Button>
    <div aria-live="polite">{error && <p>{error}</p>}{ideas && (ideas.length?ideas.map((idea,i)=><div key={i} className="my-2 rounded-lg border p-3"><h4 className="font-semibold">{idea.title}</h4><p>{idea.reason}</p></div>):<p>没有符合条件的建议。可调整愿望、预算或避开项后重试。</p>)}</div>
  </section>
}
