import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {schemaForTask} from '../hosted/model-json-schemas.mjs';

// Execute the real worker handler with an SDK stand-in, not a simulated GPU success.
const source=readFileSync(new URL('../hosted/model-worker.mjs',import.meta.url),'utf8').replace(/^import .*;\n/gm,'');
const model='Qwen2.5-0.5B-Instruct-q4f16_1-MLC';
const response=(content='{"observations":[]}',finish_reason='stop')=>({choices:[{message:{content},finish_reason}]});
function setup({responses=[response()],tokenLength=20,reloadError}={}){
  const posted=[],calls=[],instances=[];let serial=0;
  class MLCEngine{
    constructor(config){this.config=config;this.resets=0;this.interrupts=0;this.chat={completions:{create:async request=>{calls.push(request);const next=responses.shift();if(next instanceof Error)throw next;return typeof next==='function'?next():next;}}};instances.push(this);}
    async reload(){if(reloadError)throw reloadError;}
    async tokenize(){return new Int32Array(tokenLength);}
    async resetChat(){this.resets++;}
    async interruptGenerate(){this.interrupts++;}
    async unload(){}
  }
  const context=vm.createContext({MLCEngine,prebuiltAppConfig:{model_list:[{model_id:model},{model_id:'unapproved'}]},schemaForTask,self:{},postMessage:data=>posted.push(data),Int32Array});
  vm.runInContext(source,context);
  const send=async(type,payload={})=>{const id=++serial;await context.self.onmessage({data:{id,type,payload}});return posted.find(item=>item.id===id);};
  return {calls,posted,instances,send,init:()=>send('init',{model}),complete:(task='extract')=>send('complete',{messages:[{role:'system',content:'Only JSON.'},{role:'user',content:'{"messages":[]}'}],max_tokens:900,task})};
}

test('worker sends explicit serialized schema including behavioral observations',async()=>{
  const h=setup();await h.init();const result=await h.complete();
  assert.equal(result.result,'{"observations":[]}');assert.equal(h.calls.length,1);
  assert.equal(typeof h.calls[0].response_format.schema,'string');
  assert.ok(JSON.parse(h.calls[0].response_format.schema).properties.observations.items.properties.kind.enum.includes('style'));
  assert.equal(h.instances[0].resets,1);assert.equal(h.instances[0].config.appConfig.model_list.length,1);
});

test('grammar initialization failure retries once without grammar and keeps the session usable',async()=>{
  const h=setup({responses:[new Error('GrammarMatcherInitError: Cannot pass non-string to std::string'),response(),response()]});await h.init();
  assert.equal((await h.complete()).result,'{"observations":[]}');
  assert.ok(h.calls[0].response_format);assert.equal(h.calls[1].response_format,undefined);
  assert.equal((await h.complete()).result,'{"observations":[]}');assert.equal(h.calls[2].response_format,undefined);
});

test('length-truncated JSON is retried compactly and never accepted as success',async()=>{
  const h=setup({responses:[response('{"observations":[]}','length'),response('{"observations":[]}','length')]});await h.init();
  const result=await h.complete();assert.equal(result.code,'MODEL_OUTPUT_TRUNCATED');assert.equal(result.result,undefined);assert.equal(h.calls.length,2);
  assert.match(h.calls[1].messages[0].content,/最多3条/);
});

test('invalid model text can recover through one compact retry',async()=>{
  const h=setup({responses:[response('not JSON'),response('```json\n{"observations":[]}\n```')]});await h.init();
  assert.equal((await h.complete()).result,'{"observations":[]}');assert.equal(h.calls.length,2);
});

test('synthesis requires profiles instead of accidentally accepting extraction JSON',async()=>{
  const h=setup({responses:[response(),response()]});await h.init();const result=await h.complete('synthesis');
  assert.equal(result.code,'MODEL_OUTPUT_INVALID');assert.equal(h.calls.length,2);
  assert.deepEqual(Object.keys(JSON.parse(h.calls[0].response_format.schema).properties),['profiles']);
});

test('oversized tokenized input is rejected before generation without truncating messages',async()=>{
  const h=setup({tokenLength:2000});await h.init();const result=await h.complete();
  assert.equal(result.code,'MODEL_INPUT_TOO_LARGE');assert.equal(h.calls.length,0);
});

test('initialization failure and device loss return recoverable user guidance',async()=>{
  const h=setup({reloadError:new Error('Failed to fetch model')});const result=await h.init();
  assert.equal(result.code,'MODEL_UNAVAILABLE');assert.match(result.error,/重试/);
  const h2=setup({responses:[new Error('WebGPU device was lost')]});await h2.init();
  const result2=await h2.complete();assert.equal(result2.code,'MODEL_UNAVAILABLE');assert.equal(h2.calls.length,1);
});

test('interrupt prevents late model results from becoming successful output',async()=>{
  let finish;const h=setup({responses:[()=>new Promise(resolve=>{finish=resolve;})]});await h.init();
  const work=h.complete();for(let i=0;i<10&&!finish;i++)await Promise.resolve();assert.equal(typeof finish,'function');
  await h.send('interrupt');finish(response());
  assert.equal((await work).code,'MODEL_CANCELLED');assert.equal(h.instances[0].interrupts,1);
});

test('concurrent work is rejected without overwriting the active generation',async()=>{
  let finish;const h=setup({responses:[()=>new Promise(resolve=>{finish=resolve;})]});await h.init();
  const work=h.complete();for(let i=0;i<10&&!finish;i++)await Promise.resolve();
  assert.equal((await h.complete()).code,'MODEL_BUSY');finish(response());
  assert.equal((await work).result,'{"observations":[]}');assert.equal(h.calls.length,1);
});
