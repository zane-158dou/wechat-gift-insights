import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {schemaForTask,hasModelResultShape} from '../hosted/model-json-schemas.mjs';

// Execute the real worker handler with an SDK stand-in, not a simulated GPU success.
const source=readFileSync(new URL('../hosted/model-worker.mjs',import.meta.url),'utf8');
const model='Qwen2.5-0.5B-Instruct-q4f16_1-MLC';
const response=(content='{"observations":[]}',finish_reason='stop')=>({choices:[{message:{content},finish_reason}]});
async function* streamResponse(value){
  const choice=value?.choices?.[0],text=choice?.message?.content||'';
  for(let i=0;i<text.length;i+=7)yield {choices:[{delta:{content:text.slice(i,i+7)},finish_reason:null}]};
  yield {choices:[{delta:{},finish_reason:choice?.finish_reason}]};
  yield {choices:[],usage:{completion_tokens:17,prompt_tokens:30,extra:{decode_tokens_per_s:12}}};
}
function setup({responses=[response()],tokenLength=20,reloadError,workerSource=source}={}){
  const posted=[],calls=[],instances=[];let serial=0;
  class MLCEngine{
    constructor(config){this.config=config;this.resets=0;this.interrupts=0;this.chat={completions:{create:async request=>{calls.push(request);const next=responses.shift();if(next instanceof Error)throw next;const value=typeof next==='function'?await next():next;return value?.[Symbol.asyncIterator]?value:streamResponse(value);}}};instances.push(this);}
    async reload(){if(reloadError)throw reloadError;}
    async tokenize(){return new Int32Array(tokenLength);}
    async resetChat(){this.resets++;}
    async interruptGenerate(){this.interrupts++;}
    async unload(){}
  }
  const context=vm.createContext({MLCEngine,prebuiltAppConfig:{model_list:[{model_id:model},{model_id:'unapproved'}]},schemaForTask,hasModelResultShape,self:{},postMessage:data=>posted.push(data),Int32Array});
  vm.runInContext(workerSource.replace(/^import .*;\r?\n/gm,''),context);
  const send=async(type,payload={})=>{const id=++serial;await context.self.onmessage({data:{id,type,payload}});return posted.find(item=>item.id===id&&item.type!=='generation-progress');};
  return {calls,posted,instances,send,init:()=>send('init',{model}),complete:(task='extract')=>send('complete',{messages:[{role:'system',content:'Only JSON.'},{role:'user',content:'{"messages":[]}'}],max_tokens:900,task})};
}

for(const [ending,newline] of [['LF','\n'],['CRLF','\r\n']]){
  test(`worker sends explicit serialized schema including behavioral observations (${ending} checkout)`,async()=>{
    const h=setup({workerSource:source.replace(/\r?\n/g,newline)});
    await h.init();const result=await h.complete();
    assert.equal(result.result,'{"observations":[]}');assert.equal(h.calls.length,1);
    assert.equal(typeof h.calls[0].response_format.schema,'string');
    assert.ok(JSON.parse(h.calls[0].response_format.schema).properties.observations.items.properties.kind.enum.includes('style'));
    assert.equal(h.instances[0].resets,1);assert.equal(h.instances[0].config.appConfig.model_list.length,1);
  });
}

test('grammar initialization failure retries once without grammar and keeps the session usable',async()=>{
  const h=setup({responses:[new Error('GrammarMatcherInitError: Cannot pass non-string to std::string'),response(),response()]});await h.init();
  assert.equal((await h.complete()).result,'{"observations":[]}');
  assert.ok(h.calls[0].response_format);assert.equal(h.calls[1].response_format,undefined);
  assert.equal((await h.complete()).result,'{"observations":[]}');assert.equal(h.calls[2].response_format,undefined);
});

test('length-truncated JSON is never accepted or regenerated at full size',async()=>{
  const h=setup({responses:[response('{"observations":[]}','length'),response('{"observations":[]}','length')]});await h.init();
  const result=await h.complete();assert.equal(result.code,'MODEL_OUTPUT_TRUNCATED');assert.equal(result.result,undefined);assert.equal(h.calls.length,1);assert.equal(result.retryable,true);
});

test('a valid JSON prefix without a normal stream finish is not marked successful',async()=>{
  const h=setup({responses:[response('{"observations":[]}',null)]});await h.init();const result=await h.complete();
  assert.equal(result.code,'MODEL_STREAM_INTERRUPTED');assert.equal(result.result,undefined);assert.equal(result.retryable,true);
});

test('invalid model text permits caller-managed smaller retry without hidden regeneration',async()=>{
  const h=setup({responses:[response('not JSON'),response('```json\n{"observations":[]}\n```')]});await h.init();
  assert.equal((await h.complete()).code,'MODEL_OUTPUT_INVALID');assert.equal(h.calls.length,1);
  assert.equal((await h.complete()).result,'{"observations":[]}');assert.equal(h.calls.length,2);
});

test('synthesis requires profiles instead of accidentally accepting extraction JSON',async()=>{
  const h=setup({responses:[response(),response()]});await h.init();const result=await h.complete('synthesis');
  assert.equal(result.code,'MODEL_OUTPUT_INVALID');assert.equal(h.calls.length,1);
  assert.deepEqual(Object.keys(JSON.parse(h.calls[0].response_format.schema).properties),['profiles']);
});

test('streaming publishes actual character counts and SDK tokens without disclosing partial text',async()=>{
  const h=setup();await h.init();await h.complete();
  assert.equal(h.calls[0].stream,true);assert.equal(h.calls[0].stream_options.include_usage,true);
  const updates=h.posted.filter(p=>p.type==='generation-progress').map(p=>p.progress);
  assert.ok(updates.some(p=>p.generated_chars===7));assert.ok(updates.some(p=>p.generated_chars==='{"observations":[]}'.length));
  assert.ok(updates.some(p=>p.completion_tokens===17));
  assert.ok(updates.every(p=>!Object.hasOwn(p,'content')&&!Object.hasOwn(p,'text')));
});

test('short preflight actually runs a synthetic Chinese wish extraction',async()=>{
  const h=setup({responses:[response('{"kind":"want","label":"杯子"}')]});await h.init();const checked=await h.send('preflight');
  assert.equal(h.calls.length,1);assert.equal(h.calls[0].max_tokens,128);assert.match(h.calls[0].messages[1].content,/虚构测试/);
  assert.equal(checked.result.ok,true);assert.equal(checked.result.scope,'synthetic-wish-json');assert.equal(checked.result.completion_tokens,17);assert.equal(checked.result.decode_tokens_per_s,12);
});

test('preflight rejects a valid JSON object with an incorrect wish interpretation',async()=>{
  const h=setup({responses:[response('{"kind":"owns","label":"杯子"}')]});await h.init();const checked=await h.send('preflight');
  assert.equal(checked.code,'MODEL_PREFLIGHT_FAILED');assert.equal(checked.result,undefined);
});

test('device events resolve the selected source line without inventing quotes',async()=>{
  const h=setup({responses:[response(JSON.stringify({events:[{line:2,kind:'want',label:'磨豆机',stance:'explicit'},{line:1,kind:'like',label:'绿茶',stance:'explicit'}]}))]});
  await h.init();
  const messages=[{role:'user',content:JSON.stringify({messages:[{id:'a',role:'self',text:'生日想要什么？'},{id:'b',role:'partner',text:'我想买磨豆机。'}]})}];
  const result=await h.send('complete',{task:'events',messages});
  const [valid,invalid]=JSON.parse(result.result).events;
  assert.deepEqual(JSON.parse(h.calls[0].response_format.schema).properties.events.items.properties.line.enum,[2]);
  assert.equal(valid.role,'partner');
  assert.deepEqual(valid.evidence,[{message_id:'b',quote:'我想买磨豆机。'}]);
  assert.equal(invalid,null);
});

test('event tasks use event evidence grammar and reject legacy extraction output',async()=>{
  const h=setup({responses:[response('{"events":[]}'),response()]});await h.init();assert.equal((await h.complete('events')).result,'{"events":[]}');
  const schema=JSON.parse(h.calls[0].response_format.schema);assert.ok(schema.properties.events.items.required.includes('line'));
  assert.equal((await h.complete('events')).code,'MODEL_OUTPUT_INVALID');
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

test('preflight truncated at first cap retries once with a bounded larger token budget',async()=>{
  const h=setup({responses:[
    response('{"kind":"want"', 'length'),
    response('{"kind":"want","label":"杯子"}')
  ]});
  await h.init();
  const checked=await h.send('preflight');
  assert.equal(checked.result.ok,true);
  assert.deepEqual(h.calls.map(c=>c.max_tokens),[128,256]);
  assert.equal(h.instances[0].resets,2);
});

test('preflight repeated truncation reports explicit failure without reading private messages',async()=>{
  const h=setup({responses:[
    response('{"kind":"want"', 'length'),
    response('{"kind":"want"', 'length')
  ]});
  await h.init();
  const checked=await h.send('preflight');
  assert.equal(checked.code,'MODEL_PREFLIGHT_FAILED');
  assert.equal(checked.result,undefined);
  assert.match(checked.error,/短任务预检/);
  assert.equal(h.calls.length,2);
  assert.ok(h.calls.every(c=>c.messages.some(m=>m.content.includes('虚构测试'))));
});

test('preflight retry starts a new progress attempt and does not carry old output counts',async()=>{
  const h=setup({responses:[response('{"kind":"want"','length'),response('{"kind":"want","label":"杯子"}')]});
  await h.init();assert.equal((await h.send('preflight')).result.ok,true);
  const updates=h.posted.filter(p=>p.type==='generation-progress').map(p=>p.progress);
  const restart=updates.findIndex(p=>p.generation_attempt===2);
  assert.ok(restart>0);assert.equal(updates[restart].phase,'retrying');assert.equal(updates[restart].generated_chars,0);
  assert.ok(updates.slice(restart).every(p=>p.generation_attempt===2));
});

test('retry rechecks context capacity after increasing its preflight output budget',async()=>{
  const h=setup({tokenLength:1900,responses:[response('{"kind":"want"','length'),response('{"kind":"want","label":"杯子"}')]});
  await h.init();const checked=await h.send('preflight');
  assert.equal(checked.code,'MODEL_INPUT_TOO_LARGE');assert.equal(checked.result,undefined);assert.equal(h.calls.length,1);
});

test('grammar fallback still rejects incomplete synthesis and overlong event or observation arrays',async()=>{
  const cases=[['synthesis',{profiles:{}}],['events',{events:Array.from({length:13},()=>({}))}],['extract',{observations:Array.from({length:41},()=>({}))}]];
  for(const [task,value]of cases){
    const h=setup({responses:[new Error('GrammarMatcherInitError'),response(JSON.stringify(value))]});
    await h.init();const result=await h.complete(task);
    assert.equal(h.calls.length,2);assert.equal(h.calls[1].response_format,undefined);assert.equal(result.code,'MODEL_OUTPUT_INVALID');assert.equal(result.result,undefined);
  }
});
