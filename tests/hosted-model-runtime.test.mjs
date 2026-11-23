import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

// Isolated browser/worker contract tests. These do not claim GPU inference or model quality.
const source=readFileSync(new URL('../hosted/model-runtime.mjs',import.meta.url),'utf8');
function setup({adapter=async()=>({features:new Set(['shader-f16'])}),autoInit=true,gpu=true,postError=false}={}){
  const timers=new Map(),workers=[];let timerId=0;
  class Worker{
    constructor(url,options){this.url=url;this.options=options;this.messages=[];this.terminated=false;workers.push(this);}
    postMessage(data){
      if(postError&&data.type==='complete')throw new Error('clone error');
      this.messages.push(data);
      if(autoInit&&data.type==='init')queueMicrotask(()=>this.reply({id:data.id,result:{model:data.payload.model}}));
    }
    reply(data){this.onmessage?.({data});}
    terminate(){this.terminated=true;}
  }
  const context=vm.createContext({Worker,DOMException,Promise,isSecureContext:true,navigator:gpu?{gpu:{requestAdapter:adapter}}:{},setTimeout:(fn,ms)=>{const id=++timerId;timers.set(id,{fn,ms});return id;},clearTimeout:id=>timers.delete(id)});
  vm.runInContext(source.replace('export async function','async function')+'\nglobalThis.create=createDefaultEngine;',context);
  return {create:context.create,timers,workers,fire(ms){const entry=[...timers].find(([,value])=>value.ms===ms);assert.ok(entry,`expected ${ms}ms timer`);timers.delete(entry[0]);entry[1].fn();}};
}
const settle=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};

test('unsupported device reports an actionable failure without constructing a worker',async()=>{
  const h=setup({gpu:false});
  await assert.rejects(h.create(),error=>error.code==='MODEL_UNAVAILABLE'&&/基础分析/.test(error.message));
  assert.equal(h.workers.length,0);
});

test('cancel during adapter lookup never starts a model download',async()=>{
  let release;const h=setup({adapter:()=>new Promise(resolve=>{release=resolve;})}),controller=new AbortController();
  const promise=h.create({signal:controller.signal});await settle();controller.abort();
  await assert.rejects(promise,{name:'AbortError'});
  release({features:new Set()});await settle();
  assert.equal(h.workers.length,0);assert.equal(h.timers.size,0);
});

test('adapter lookup has a finite wait and does not create a late worker',async()=>{
  let release;const h=setup({adapter:()=>new Promise(resolve=>{release=resolve;})});
  const promise=h.create();await settle();h.fire(15_000);
  await assert.rejects(promise,error=>error.code==='MODEL_UNAVAILABLE');
  release({features:new Set()});await settle();assert.equal(h.workers.length,0);
});

test('cancel during initialization rejects the caller and ignores late progress/results',async()=>{
  const h=setup({autoInit:false}),controller=new AbortController();let progresses=0;
  const promise=h.create({signal:controller.signal,onProgress:()=>progresses++});await settle();
  const worker=h.workers[0];assert.equal(worker.messages[0].type,'init');controller.abort();
  await assert.rejects(promise,{name:'AbortError'});
  worker.reply({type:'progress',progress:0.9});worker.reply({id:1,result:{}});
  assert.equal(worker.terminated,true);assert.equal(progresses,0);assert.equal(h.timers.size,0);
});

test('stalled initialization terminates, while progress refreshes only the idle timer',async()=>{
  const h=setup({autoInit:false});const promise=h.create({onProgress:()=>{throw new Error('view disappeared');}});await settle();
  const oldIdle=[...h.timers].find(([,v])=>v.ms===120_000)[0];
  h.workers[0].reply({type:'progress',progress:{progress:0.4}});
  assert.equal(h.timers.has(oldIdle),false);assert.ok([...h.timers.values()].some(v=>v.ms===600_000));
  h.fire(120_000);await assert.rejects(promise,error=>error.code==='MODEL_UNAVAILABLE'&&/没有进展/.test(error.message));
  assert.equal(h.workers[0].terminated,true);assert.equal(h.timers.size,0);
});

test('inference timeout terminates the worker and permits a fresh initialization',async()=>{
  const h=setup(),engine=await h.create(),pending=engine.complete([{role:'user',content:'test'}]);
  h.fire(180_000);await assert.rejects(pending,error=>error.code==='MODEL_UNAVAILABLE'&&/超时/.test(error.message));
  assert.equal(engine.disposed,true);assert.equal(h.workers[0].terminated,true);assert.equal(h.timers.size,0);
  const replacement=await h.create();assert.equal(replacement.disposed,false);assert.equal(h.workers.length,2);replacement.dispose();
});

test('worker crash rejects pending requests, clears timers, and signals disposal',async()=>{
  const h=setup(),engine=await h.create(),pending=engine.complete([{role:'user',content:'test'}]);
  h.workers[0].onerror();await assert.rejects(pending,error=>error.code==='MODEL_UNAVAILABLE');
  assert.equal(engine.disposed,true);assert.equal(h.timers.size,0);
});

test('recoverable output errors retain their code and the next request can succeed',async()=>{
  const h=setup(),engine=await h.create(),worker=h.workers[0];
  const first=engine.complete([{role:'user',content:'test'}]);worker.reply({id:worker.messages.at(-1).id,error:'output incomplete',code:'MODEL_OUTPUT_TRUNCATED'});
  await assert.rejects(first,error=>error.code==='MODEL_OUTPUT_TRUNCATED');assert.equal(engine.disposed,false);
  const second=engine.complete([{role:'user',content:'test'}],{max_tokens:900,task:'synthesis'});
  assert.equal(worker.messages.at(-1).payload.task,'synthesis');worker.reply({id:worker.messages.at(-1).id,result:'{"profiles":{}}'});
  assert.equal(await second,'{"profiles":{}}');assert.equal(h.timers.size,0);engine.dispose();
});

test('explicit interrupt rejects active completion immediately, with no late output',async()=>{
  const h=setup(),engine=await h.create(),worker=h.workers[0],promise=engine.complete([{role:'user',content:'test'}]);
  engine.interrupt();worker.reply({id:worker.messages.at(-1).id,result:'late'});
  await assert.rejects(promise,{name:'AbortError'});assert.equal(engine.disposed,true);assert.equal(h.timers.size,0);
});

test('a postMessage failure does not leave a pending timeout',async()=>{
  const h=setup({postError:true}),engine=await h.create();
  await assert.rejects(engine.complete([{role:'user',content:'test'}]),error=>error.code==='MODEL_UNAVAILABLE');
  assert.equal(h.timers.size,0);engine.dispose();
});
