import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {AnalysisSession} from '../hosted/core.mjs';

// The actual page orchestration talks to the actual analysis session. Only the
// DOM and model are substitutes: these tests verify recovery, NOT LLM accuracy.
const source=readFileSync(new URL('../hosted/public/app.js',import.meta.url),'utf8').replace(/\ninitialize\(\);\s*$/,'\n');
async function harness(count=48, suppliedMessages=null){
  class Element{
    constructor(){this.value='';this.checked=false;this.textContent='';this.children=[];this.handlers=new Map();this.attributes=new Map();this.dataset={};const classes=new Set();this.classList={toggle(n,f){f?classes.add(n):classes.delete(n);},contains(n){return classes.has(n);},add(n){classes.add(n);},remove(n){classes.delete(n);}};}
    setAttribute(k,v){this.attributes.set(k,v);}removeAttribute(k){this.attributes.delete(k);}
    append(...children){this.children.push(...children);}replaceChildren(...children){this.children=children;}
    addEventListener(k,v){this.handlers.set(k,v);}focus(){}scrollIntoView(){}close(){}showModal(){}reset(){}closest(){return null;}
  }
  const elements=new Map(),element=k=>{if(!elements.has(k))elements.set(k,new Element());return elements.get(k);};
  const document={querySelector:element,querySelectorAll:()=>[],createElement:()=>new Element(),createTextNode:String,addEventListener(){},activeElement:null};
  const session=new AnalysisSession();
  const messages=suppliedMessages||Array.from({length:count},(_,i)=>({sender:i%2?'乙':'甲',text:`这是一段虚构的日常聊天，讨论第${i}天的行程和最近安排。到时先确认出发时间，再根据天气选择合适的路线。`,timestamp:`2026-10-${String(1+Math.floor(i/8)).padStart(2,'0')} 12:${String(i%8).padStart(2,'0')}:00`}));
  await session.dispatch('inspect',{format:'json',text:JSON.stringify(messages)});
  const imported=await session.dispatch('import',{self_name:'甲',partner_name:'乙'});
  const calls=[];let completion=async()=>({events:[]});
  const fakeEngine={preflight:{ok:true,scope:'synthetic-test'},complete:async(input,options)=>{calls.push(JSON.parse(input.find(m=>m.role==='user').content));options.onProgress?.({phase:'generating',generated_chars:13,elapsed_ms:20});return JSON.stringify(await completion(calls.at(-1),calls.length));}};
  const context=vm.createContext({document,window:{addEventListener(){},scrollTo(){}},Node:Element,navigator:{},AbortController,DOMException,Intl,URL,Blob,File,TextDecoder,console,setTimeout:()=>1,clearTimeout(){},session,fakeEngine,imported});
  vm.runInContext(source,context);
  vm.runInContext("workerCall=(type,payload={})=>session.dispatch(type,payload);localEngine=async()=>fakeEngine;state.config={free:{mode:'browser',available:true,requires_webgpu:false,max_batch_chars:1800,max_batch_messages:3,max_batches:12},pro:{mode:'trial',available:true}};state.conversation=imported.summary||imported;",context);
  element('#consent').checked=true;element('#analysis-scope').value='all';element('#gift-recipient').value='partner';
  return{context,session,calls,element,run:code=>vm.runInContext(code,context),setCompletion(fn){completion=fn;}};
}

test('complete mode really processes more than twelve segments through the page',async()=>{
  const h=await harness(64);await h.run('analyze("model")');
  const status=await h.session.dispatch('model-status');
  assert.ok(status.total_batches>12);assert.equal(status.successful_batches,status.total_batches);assert.equal(status.failed_batches,0);
  const report=h.run('state.sourceReport');assert.equal(report.semantic.model_messages_fully_processed,64);assert.equal(report.semantic.model_coverage_complete,true);
  assert.equal(h.run('state.modelRun.finished'),true);assert.ok(h.calls.length>12);
});

test('pausing a later segment and resuming does not run completed model segments again',async()=>{
  const h=await harness(20);let stopped=false;
  h.setCompletion(async(_,n)=>{if(n===2&&!stopped){stopped=true;throw new DOMException('synthetic pause','AbortError');}return{events:[]};});
  await h.run('analyze("model")');
  const first=JSON.stringify(h.calls[0]);assert.equal(h.run('state.modelRun.completed'),1);assert.equal(h.run('state.modelRun.finished'),false);
  await h.run('analyze("model",true)');
  assert.equal(h.calls.filter(x=>JSON.stringify(x)===first).length,1);
  assert.equal(h.run('state.sourceReport.semantic.model_coverage_complete'),true);
  assert.equal(h.run('state.modelRun.finished'),true);
});

test('a recoverable timeout splits only the failed segment and preserves prior successes',async()=>{
  const h=await harness(32);let failed=false;
  h.setCompletion(async(_,n)=>{if(n===2&&!failed){failed=true;throw Object.assign(new Error('synthetic timeout'),{code:'MODEL_TASK_TIMEOUT',retryable:true});}return{events:[]};});
  await h.run('analyze("model")');
  assert.ok(h.run('state.modelRun.splits')>=1);assert.equal(h.run('state.modelRun.failedCount'),0);
  const first=JSON.stringify(h.calls[0]);assert.equal(h.calls.filter(x=>JSON.stringify(x)===first).length,1);
  assert.equal(h.run('state.sourceReport.semantic.model_coverage_complete'),true);
});

test('device preflight failure sends zero private fragments and leaves a clearly basic report',async()=>{
  const h=await harness(10);
  h.run("localEngine=async()=>{throw Object.assign(new Error('短任务预检失败'),{code:'MODEL_PREFLIGHT_FAILED'});}");
  await h.run('analyze("model")');assert.equal(h.calls.length,0);
  assert.equal(h.run('state.sourceReport.semantic.mode'),'local-rules');assert.equal(h.run('state.modelRun.completed'),0);
  assert.match(h.run('state.modelRun.lastError'),/预检失败/);
});

test('invalid synthesis evidence retains retry and resumes only the unverified person',async()=>{
  const h=await harness(2,[{sender:'甲',text:'我喜欢绿茶。',timestamp:'2026-10-01 12:00:00'},{sender:'乙',text:'我喜欢咖啡。',timestamp:'2026-10-01 12:01:00'}]);
  let partnerAttempts=0;
  const blank=()=>({behavior_patterns:[],personality_hypotheses:[],gifting_style:[]});
  h.setCompletion(async input=>{
    if(input.focus_role){
      const profiles={self:blank(),partner:blank()};
      if(input.focus_role==='partner'&&++partnerAttempts===1)profiles.partner.gifting_style=[{label:'安静庆祝',evidence_ids:['not-a-real-message'],counter_evidence_ids:[]}];
      return {profiles};
    }
    return {events:input.messages.filter(m=>!m.context_only).map(m=>({role:m.role,kind:'like',label:m.role==='self'?'绿茶':'咖啡',stance:'explicit',context:'聊天中谈到饮品',behavior:'说明喜欢的饮品',outcome:'',evidence:[{message_id:m.id,quote:m.text}],counter_evidence:[]}))};
  });
  await h.run('analyze("model")');
  assert.equal(h.run('state.modelRun.synthesisRoles.self'),true,JSON.stringify({calls:h.calls,run:h.run('state.modelRun')}));
  assert.equal(h.run('state.modelRun.synthesisRoles.partner'),false);
  assert.equal(h.run('state.modelRun.finished'),false);
  assert.equal(h.run('state.sourceReport.semantic.synthesis.roles.partner.status'),'partial');
  const segments=h.calls.filter(c=>!c.focus_role).length;
  await h.run('analyze("model",true)');
  assert.equal(h.calls.filter(c=>!c.focus_role).length,segments);
  assert.equal(h.calls.filter(c=>c.focus_role==='self').length,1);
  assert.equal(h.calls.filter(c=>c.focus_role==='partner').length,2);
  assert.equal(h.run('state.modelRun.finished'),true);
});
