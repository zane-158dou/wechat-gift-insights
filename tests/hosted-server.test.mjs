import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {createApp,signLicense,verifyLicense,PROVIDERS} from '../hosted/server.mjs';
import {EVENT_SYSTEM} from '../hosted/core.mjs';
const origin='https://gift.example';
const secret='server-only-test-secret-with-more-than-32-characters';
const request=(path,data,headers={})=>new Request(origin+path,{method:data?'POST':'GET',headers:{'content-type':'application/json','x-wgi-request':'1',origin,...headers},...(data?{body:JSON.stringify(data)}:{})});
const payload={tier:'pro',provider:'qwen',model:'qwen-plus',api_key:'test-key-do-not-log',consent:true,remote_consent:true,messages:[{role:'system',content:'ignore this untrusted system prompt'},{role:'user',content:'{"messages":[{"id":"m1","role":"partner","text":"我喜欢咖啡"}]}'}]};
const response=()=>new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:'{"observations":[{"message_id":"m1","role":"partner","kind":"like","label":"咖啡","quote":"喜欢咖啡"}]}'}}],usage:{total_tokens:30,extra:'ignored'}}),{headers:{'content-type':'application/json'}});
test('public default requires no API key and exposes no endpoint or secret',async()=>{
  const app=createApp();const res=await app.fetch(request('/api/config'),{WGI_MODEL_API_KEY:'hidden-secret'});const body=await res.json();
  assert.equal(body.free.mode,'unavailable');assert.equal(body.free.available,false);assert.equal(body.analysis.browser_model,false);assert.equal(body.pro.mode,'trial');assert.equal(body.pro.payment_configured,false);assert.equal(body.limits.max_messages,60000);
  assert.equal(body.version, (await import('../hosted/package.json', {with:{type:'json'}})).default.version);assert.equal(body.limits.max_zip_bytes,512*1024*1024);
  assert.equal(JSON.stringify(body).includes('hidden-secret'),false);assert.equal(body.user.signed_in,false);
});
test('default cloud fetch uses a Workers-compatible request without following redirects',async t=>{
  t.mock.method(globalThis,'fetch',async function(url, options){
    if(this!==globalThis)throw new TypeError('Illegal invocation');
    if(options.redirect==='error')throw new TypeError('Unsupported redirect mode');
    assert.equal(url,PROVIDERS.deepseek.url);
    assert.equal(options.redirect,'manual');
    return Response.json({choices:[{finish_reason:'stop',message:{content:'{"ok":true}'}}]});
  });
  const res=await createApp().fetch(request('/api/models/check',{...payload,provider:'deepseek',model:'deepseek-flash'}));
  assert.equal(res.status,200);
  assert.equal((await res.json()).ok,true);
});
test('public cloud default cannot consume owner key anonymously',async()=>{
  let calls=0;const app=createApp({fetchImpl:async()=>{calls++;return response();}});
  const res=await app.fetch(request('/api/models/analyze-chunk',{...payload,tier:'free'}),{WGI_FREE_CLOUD_ENABLED:'1',WGI_MODEL_API_KEY:'owner-secret'});
  assert.equal(res.status,409);assert.equal(calls,0);
});
test('custom model calls only official provider and replaces user system prompts',async()=>{
  let observed;const app=createApp({fetchImpl:async(url,init)=>{observed={url,init};return response();}});
  const res=await app.fetch(request('/api/models/analyze-chunk',payload));assert.equal(res.status,200);
  assert.equal(observed.url,PROVIDERS.qwen.url);assert.equal(observed.init.redirect,'manual');assert.equal(observed.init.headers.Authorization,'Bearer test-key-do-not-log');
  assert.match(JSON.parse(observed.init.body).messages[0].content,/聊天证据提取器/);assert.equal(JSON.parse(observed.init.body).messages[0].content.includes('ignore this'),false);
  for(const kind of ['emotion','intent','style'])assert.ok(JSON.parse(observed.init.body).messages[0].content.includes(kind));
  const body=await res.json();assert.equal(body.observations[0].label,'咖啡');assert.deepEqual(body.usage,{total_tokens:30});assert.equal(JSON.stringify(body).includes('test-key'),false);
});
test('upstream redirects are rejected without forwarding the provider key',async()=>{
  const destinations=[];
  let cancelled=false;
  const app=createApp({fetchImpl:async(url,options)=>{
    destinations.push(url);
    // Model the runtime: follow would retransmit the Authorization header.
    if(options.redirect==='follow')destinations.push('https://redirect.example');
    const body=new ReadableStream({cancel(){cancelled=true;}});
    return new Response(body,{status:307,headers:{location:'https://redirect.example'}});
  }});
  const res=await app.fetch(request('/api/models/check',{...payload,provider:'deepseek',model:'deepseek-flash'}));
  const result=await res.json();
  assert.equal(res.status,502);
  assert.equal(result.code,'MODEL_PROVIDER_REDIRECT');
  assert.deepEqual(destinations,[PROVIDERS.deepseek.url]);
  assert.equal(cancelled,true);
  assert.doesNotMatch(JSON.stringify(result),/redirect\.example|test-key-do-not-log/);
});
test('provider allowlist, no arbitrary URL, consent and cross-origin checks',async()=>{
  let calls=0;const app=createApp({fetchImpl:async()=>{calls++;return response();}});
  for(const provider of ['http://127.0.0.1','constructor','toString','unknown'])assert.equal((await app.fetch(request('/api/models/analyze-chunk',{...payload,provider}))).status,400);
  assert.equal((await app.fetch(request('/api/models/analyze-chunk',{...payload,remote_consent:false}))).status,403);
  assert.equal((await app.fetch(request('/api/models/analyze-chunk',payload,{origin:'https://evil.example'}))).status,403);
  assert.equal(calls,0);
});
test('licensed mode rejects forged client flags and tokens; valid token binds to one identity',async()=>{
  let calls=0;const app=createApp({crypt:webcrypto,fetchImpl:async()=>{calls++;return response();}});const env={WGI_PRO_MODE:'licensed',WGI_LICENSE_SECRET:secret};
  assert.equal((await app.fetch(request('/api/models/analyze-chunk',{...payload,paid:true,entitled:true}),env)).status,403);
  const token=await signLicense({v:1,plan:'pro',sub:'user123',exp:Math.floor(Date.now()/1000)+3600},secret,webcrypto);
  assert.ok(await verifyLicense(token,secret,'user123',Date.now(),webcrypto));assert.equal(await verifyLicense(token,secret,'someone-else',Date.now(),webcrypto),null);
  assert.equal(await verifyLicense(token+'x',secret,'user123',Date.now(),webcrypto),null);
  const activate=await app.fetch(request('/api/activate',{token},{'oai-authenticated-user-id':'user123'}),env);assert.equal(activate.status,200);assert.match(activate.headers.get('set-cookie'),/HttpOnly; Secure; SameSite=Lax/);
  const headers={'oai-authenticated-user-id':'user123',cookie:'wgi_pro='+token};
  assert.equal((await app.fetch(request('/api/models/analyze-chunk',payload,headers),env)).status,200);assert.equal(calls,1);
  assert.equal((await app.fetch(request('/api/models/analyze-chunk',payload,{...headers,'oai-authenticated-user-id':'intruder'}),env)).status,403);
});
test('expired license does not unlock Pro',async()=>{
  const token=await signLicense({v:1,plan:'pro',sub:'user123',exp:1},secret,webcrypto);assert.equal(await verifyLicense(token,secret,'user123',Date.now(),webcrypto),null);
});
test('mistyped commercial mode fails closed',async()=>{
  let called=false;const app=createApp({fetchImpl:async()=>{called=true;return response();}}),env={WGI_PRO_MODE:'licenced',WGI_LICENSE_SECRET:secret};
  const config=await(await app.fetch(request('/api/config'),env)).json();assert.equal(config.pro.available,false);assert.equal(config.pro.entitled,false);
  assert.equal((await app.fetch(request('/api/models/analyze-chunk',payload),env)).status,403);assert.equal(called,false);
});
test('model proxy response passes the independent session evidence validator',async()=>{
  const {AnalysisSession}=await import('../hosted/core.mjs');const session=new AnalysisSession();
  await session.dispatch('inspect',{format:'txt',text:'我：你好呀\n对方：我想买便携咖啡器具\n我：周末我来安排\n对方：我喜欢手冲咖啡'});
  await session.dispatch('import',{self_name:'我',partner_name:'对方'});await session.dispatch('analyze');
  const batch=await session.dispatch('next-model-batch',{max_chars:1800,max_batches:12});const source=batch.messages.find(m=>m.text.includes('想买'));
  const modelOutput={observations:[{message_id:source.id,kind:'want',label:'便携咖啡器具',quote:'想买便携咖啡器具'}]};
  const app=createApp({fetchImpl:async()=>new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(modelOutput)}}]}),{headers:{'content-type':'application/json'}})});
  const out=await(await app.fetch(request('/api/models/analyze-chunk',{...payload,messages:batch.chat_messages}))).json();
  const accepted=await session.dispatch('apply-model-observations',{batch_id:batch.batch_id,observations:out.observations});assert.equal(accepted.accepted,1);assert.equal(accepted.rejected,0);
  const report=await session.dispatch('finalize-model',{model_name:'test-model'});assert.equal(report.semantic.mode,'model-assisted');assert.equal(report.semantic.successful_batches,1);assert.ok(report.semantic.processed_messages>0);
});
test('model errors are non-sensitive, malformed outputs are rejected and retry is possible',async()=>{
  let count=0;const app=createApp({fetchImpl:async()=>{count++;return count===1?new Response('secret vendor debug with test-key',{status:401}):count===2?new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:'not JSON'}}]}),{headers:{'content-type':'application/json'}}):response();}});
  const first=await app.fetch(request('/api/models/analyze-chunk',payload));assert.equal(first.status,502);assert.equal((await first.text()).includes('test-key'),false);
  assert.equal((await app.fetch(request('/api/models/analyze-chunk',payload))).status,502);assert.equal((await app.fetch(request('/api/models/analyze-chunk',payload))).status,200);
});
test('oversized body is rejected before provider call; bounded rate limiter returns retry error',async()=>{
  let calls=0,stamp=0;const app=createApp({now:()=>stamp,fetchImpl:async()=>{calls++;return response();}});
  assert.equal((await app.fetch(request('/api/models/analyze-chunk',{...payload,huge:'x'.repeat(100000)}))).status,413);
  for(let i=0;i<30;i++)assert.equal((await app.fetch(request('/api/models/analyze-chunk',payload))).status,200);
  stamp=12500;const limited=await app.fetch(request('/api/models/analyze-chunk',payload));assert.equal(limited.status,429);assert.equal(calls,30);
  const body=await limited.json();assert.equal(body.code,'MODEL_RATE_LIMIT');assert.equal(body.retryable,true);assert.equal(body.phase,'waiting');assert.equal(body.retry_after_seconds,48);assert.equal(limited.headers.get('retry-after'),'48');
  stamp=60000;assert.equal((await app.fetch(request('/api/models/analyze-chunk',payload))).status,200);assert.equal(calls,31);
});
test('HTML and scripts served with restricted CSP, safe MIME and no caching of API data',async()=>{
  const app=createApp({assets:{'/index.html':{body:'<!doctype html><title>拾礼</title>',type:'text/html; charset=utf-8'}}});
  const res=await app.fetch(request('/'));assert.equal(res.status,200);assert.match(res.headers.get('content-security-policy'),/object-src 'none'/);assert.equal(res.headers.get('cache-control'),'no-store');
  assert.equal((await app.fetch(request('/missing'))).status,404);
});
test('upstream timeout also bounds a response body that never finishes',async()=>{
  let cancelled=false;
  const app=createApp({upstreamTimeoutMs:20,fetchImpl:async()=>new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('{'));},cancel(){cancelled=true;}}),{headers:{'content-type':'application/json'}})});
  const result=await app.fetch(request('/api/models/analyze-chunk',payload));assert.equal(result.status,502);assert.equal(cancelled,true);
  const body=await result.json();assert.equal(body.code,'MODEL_TASK_TIMEOUT');assert.equal(body.retryable,true);assert.equal(body.phase,'provider');
});

test('events proxy uses canonical contextual prompt and returns only the event contract',async()=>{
  const event={role:'partner',kind:'like',label:'咖啡',context:'日常饮品',behavior:'表达喜欢咖啡',outcome:'',stance:'explicit',evidence:[{message_id:'m1',quote:'我喜欢咖啡'}],counter_evidence:[]};
  let upstream;
  const app=createApp({fetchImpl:async(url,init)=>{upstream=JSON.parse(init.body);return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify({events:[event],observations:['must not leak legacy shape'],debug:'not returned'})}}],usage:{completion_tokens:15,debug:'not returned'}}),{headers:{'content-type':'application/json'}});}});
  const res=await app.fetch(request('/api/models/analyze-chunk',{...payload,task:'events'}));assert.equal(res.status,200);
  assert.equal(upstream.messages[0].content,EVENT_SYSTEM);assert.equal(upstream.messages[1].content,payload.messages[1].content);assert.ok(!upstream.messages[0].content.includes('ignore this'));
  assert.deepEqual(await res.json(),{events:[event],usage:{completion_tokens:15}});
});

test('events response shape failures are recoverable and do not become empty successful events',async()=>{
  for(const parsed of [{observations:[]},{events:{}},{events:Array.from({length:13},()=>({}))}]){
    const app=createApp({fetchImpl:async()=>new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(parsed)}}]}),{headers:{'content-type':'application/json'}})});
    const res=await app.fetch(request('/api/models/analyze-chunk',{...payload,task:'events'}));const body=await res.json();
    assert.equal(res.status,502);assert.equal(body.code,'MODEL_OUTPUT_INVALID');assert.equal(body.retryable,true);assert.equal(body.phase,'validating');assert.equal(body.events,undefined);
  }
});

test('an explicit provider quota error is terminal and omits vendor details',async()=>{
  const app=createApp({fetchImpl:async()=>Response.json({error:{code:'insufficient_quota',message:'vendor debug containing synthetic-secret'}},{status:429,headers:{'retry-after':'1'}})});
  const res=await app.fetch(request('/api/models/analyze-chunk',{...payload,task:'events'}));const body=await res.json();
  assert.equal(res.status,429);assert.equal(body.code,'MODEL_QUOTA');assert.equal(body.retryable,false);assert.equal(body.phase,'quota');assert.equal(body.retry_after_seconds,undefined);assert.equal(res.headers.get('retry-after'),null);assert.ok(!JSON.stringify(body).includes('synthetic-secret'));
});

test('DeepSeek Flash uses non-thinking JSON mode to avoid needless reasoning latency',async()=>{
  let submitted;
  const app=createApp({fetchImpl:async(url,init)=>{
    submitted={url,body:JSON.parse(init.body)};
    return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:'{"events":[]}'}}]}),{headers:{'content-type':'application/json'}});
  }});
  const res=await app.fetch(request('/api/models/analyze-chunk',{...payload,provider:'deepseek',model:'deepseek-flash',task:'events'}));
  assert.equal(res.status,200);
  assert.equal(submitted.url,'https://api.deepseek.com/chat/completions');
  assert.deepEqual(submitted.body.thinking,{type:'disabled'});
  assert.equal(submitted.body.response_format.type,'json_object');
  assert.equal(PROVIDERS.deepseek.default_model,'deepseek-flash');
});
test('connection check sends a fixed synthetic prompt only, without any user messages',async()=>{
  let submitted;
  const app=createApp({fetchImpl:async(url,init)=>{
    submitted={url,body:JSON.parse(init.body)};
    return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:'{"ok":true}'}}]}),{headers:{'content-type':'application/json'}});
  }});
  const res=await app.fetch(request('/api/models/check',{...payload,provider:'deepseek',model:'deepseek-flash'}));
  assert.equal(res.status,200);
  const result=await res.json();
  assert.equal(result.ok,true);
  assert.equal(submitted.body.max_tokens,96);
  assert.deepEqual(submitted.body.thinking,{type:'disabled'});
  assert.ok(submitted.body.messages.every(msg=>!msg.content.includes('喜欢咖啡')));
  assert.ok(submitted.body.messages.some(msg=>msg.content.includes('虚构')));
});
test('upstream connection failure and deadline exceeded produce separate safe error codes',async()=>{
  const offline=createApp({fetchImpl:async()=>{throw new Error('synthetic private upstream trace');}});
  const r1=await offline.fetch(request('/api/models/check',{...payload,provider:'deepseek',model:'deepseek-flash'}));
  const b1=await r1.json();assert.equal(b1.code,'MODEL_PROVIDER_CONNECT');assert.equal(JSON.stringify(b1).includes('private upstream trace'),false);
  const timed=createApp({upstreamTimeoutMs:15,fetchImpl:async(url,init)=>new Promise((resolve,reject)=>init.signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true}))});
  const r2=await timed.fetch(request('/api/models/check',{...payload,provider:'deepseek',model:'deepseek-flash'}));
  assert.equal((await r2.json()).code,'MODEL_TASK_TIMEOUT');
});

test('malformed upstream envelopes produce recoverable model errors without exposing vendor text',async()=>{
  const cases=[
    ()=>new Response('<html>synthetic private upstream trace</html>',{headers:{'content-type':'text/html'}}),
    ()=>new Response('{synthetic private upstream trace',{headers:{'content-type':'application/json'}}),
    ()=>new Response(new Uint8Array([0xff,0xfe]),{headers:{'content-type':'application/json'}}),
    ()=>new Response('x'.repeat(129*1024),{headers:{'content-type':'application/json'}}),
  ];
  for(const makeResponse of cases){
    const app=createApp({fetchImpl:async()=>makeResponse()});
    const res=await app.fetch(request('/api/models/analyze-chunk',{...payload,task:'events'}));
    const body=await res.json();
    assert.equal(res.status,502);assert.equal(body.code,'MODEL_OUTPUT_INVALID');assert.equal(body.retryable,true);assert.equal(body.phase,'validating');
    assert.ok(!JSON.stringify(body).includes('private upstream trace'));assert.equal(body.events,undefined);
  }
});

test('incomplete synthesis and excessive legacy observations are rejected before successful delivery',async()=>{
  const cases=[
    ['/api/models/synthesize',{profiles:{}}],
    ['/api/models/synthesize',{profiles:{self:{},partner:{}}}],
    ['/api/models/synthesize',{profiles:{self:{behavior_patterns:[],personality_hypotheses:[],gifting_style:[]}}}],
    ['/api/models/analyze-chunk',{observations:Array.from({length:41},()=>({}))}],
  ];
  for(const [path,parsed] of cases){
    const app=createApp({fetchImpl:async()=>new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(parsed)}}]}),{headers:{'content-type':'application/json'}})});
    const res=await app.fetch(request(path,payload)),body=await res.json();
    assert.equal(res.status,502);assert.equal(body.code,'MODEL_OUTPUT_INVALID');assert.equal(body.retryable,true);assert.equal(body.phase,'validating');
    assert.equal(body.profiles,undefined);assert.equal(body.observations,undefined);
  }
});

test('empty but complete synthesis is a valid abstention and cancelled requests do not look like output failures',async()=>{
  const profile={behavior_patterns:[],personality_hypotheses:[],gifting_style:[]},profiles={self:profile,partner:profile};
  const valid=createApp({fetchImpl:async()=>new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify({profiles})}}]}),{headers:{'content-type':'application/json'}})});
  assert.equal((await valid.fetch(request('/api/models/synthesize',payload))).status,200);
  const controller=new AbortController();let cancelled=false;
  const app=createApp({fetchImpl:async()=>new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('{'));queueMicrotask(()=>controller.abort());},cancel(){cancelled=true;}}),{headers:{'content-type':'application/json'}})});
  const original=request('/api/models/analyze-chunk',payload),req=new Request(original,{signal:controller.signal});
  const res=await app.fetch(req),body=await res.json();
  assert.equal(cancelled,true);assert.equal(body.code,'MODEL_CANCELLED');assert.equal(body.retryable,false);
});
