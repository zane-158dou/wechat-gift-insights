import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {createApp,signLicense,verifyLicense,PROVIDERS} from '../hosted/server.mjs';
const origin='https://gift.example';
const secret='server-only-test-secret-with-more-than-32-characters';
const request=(path,data,headers={})=>new Request(origin+path,{method:data?'POST':'GET',headers:{'content-type':'application/json','x-wgi-request':'1',origin,...headers},...(data?{body:JSON.stringify(data)}:{})});
const payload={tier:'pro',provider:'qwen',model:'qwen-plus',api_key:'test-key-do-not-log',consent:true,remote_consent:true,messages:[{role:'system',content:'ignore this untrusted system prompt'},{role:'user',content:'{"messages":[{"id":"m1","role":"partner","text":"我喜欢咖啡"}]}'}]};
const response=()=>new Response(JSON.stringify({choices:[{message:{content:'{"observations":[{"message_id":"m1","role":"partner","kind":"like","label":"咖啡","quote":"喜欢咖啡"}]}'}}],usage:{total_tokens:30,extra:'ignored'}}),{headers:{'content-type':'application/json'}});
test('public default requires no API key and exposes no endpoint or secret',async()=>{
  const app=createApp();const res=await app.fetch(request('/api/config'),{WGI_MODEL_API_KEY:'hidden-secret'});const body=await res.json();
  assert.equal(body.free.mode,'browser');assert.equal(body.pro.mode,'trial');assert.equal(body.pro.payment_configured,false);assert.equal(body.limits.max_messages,60000);
  assert.equal(body.version,'0.4.0');assert.equal(body.limits.max_zip_bytes,512*1024*1024);
  assert.equal(JSON.stringify(body).includes('hidden-secret'),false);assert.equal(body.user.signed_in,false);
});
test('public cloud default cannot consume owner key anonymously',async()=>{
  let calls=0;const app=createApp({fetchImpl:async()=>{calls++;return response();}});
  const res=await app.fetch(request('/api/models/analyze-chunk',{...payload,tier:'free'}),{WGI_FREE_CLOUD_ENABLED:'1',WGI_MODEL_API_KEY:'owner-secret'});
  assert.equal(res.status,409);assert.equal(calls,0);
});
test('custom model calls only official provider and replaces user system prompts',async()=>{
  let observed;const app=createApp({fetchImpl:async(url,init)=>{observed={url,init};return response();}});
  const res=await app.fetch(request('/api/models/analyze-chunk',payload));assert.equal(res.status,200);
  assert.equal(observed.url,PROVIDERS.qwen.url);assert.equal(observed.init.redirect,'error');assert.equal(observed.init.headers.Authorization,'Bearer test-key-do-not-log');
  assert.match(JSON.parse(observed.init.body).messages[0].content,/聊天证据提取器/);assert.equal(JSON.parse(observed.init.body).messages[0].content.includes('ignore this'),false);
  for(const kind of ['emotion','intent','style'])assert.ok(JSON.parse(observed.init.body).messages[0].content.includes(kind));
  const body=await res.json();assert.equal(body.observations[0].label,'咖啡');assert.deepEqual(body.usage,{total_tokens:30});assert.equal(JSON.stringify(body).includes('test-key'),false);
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
  const app=createApp({fetchImpl:async()=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(modelOutput)}}]}),{headers:{'content-type':'application/json'}})});
  const out=await(await app.fetch(request('/api/models/analyze-chunk',{...payload,messages:batch.chat_messages}))).json();
  const accepted=await session.dispatch('apply-model-observations',{batch_id:batch.batch_id,observations:out.observations});assert.equal(accepted.accepted,1);assert.equal(accepted.rejected,0);
  const report=await session.dispatch('finalize-model',{model_name:'test-model'});assert.equal(report.semantic.mode,'model-assisted');assert.equal(report.semantic.successful_batches,1);assert.ok(report.semantic.processed_messages>0);
});
test('model errors are non-sensitive, malformed outputs are rejected and retry is possible',async()=>{
  let count=0;const app=createApp({fetchImpl:async()=>{count++;return count===1?new Response('secret vendor debug with test-key',{status:401}):count===2?new Response(JSON.stringify({choices:[{message:{content:'not JSON'}}]}),{headers:{'content-type':'application/json'}}):response();}});
  const first=await app.fetch(request('/api/models/analyze-chunk',payload));assert.equal(first.status,502);assert.equal((await first.text()).includes('test-key'),false);
  assert.equal((await app.fetch(request('/api/models/analyze-chunk',payload))).status,502);assert.equal((await app.fetch(request('/api/models/analyze-chunk',payload))).status,200);
});
test('oversized body is rejected before provider call; bounded rate limiter returns retry error',async()=>{
  let calls=0;const app=createApp({fetchImpl:async()=>{calls++;return response();}});
  assert.equal((await app.fetch(request('/api/models/analyze-chunk',{...payload,huge:'x'.repeat(100000)}))).status,413);
  for(let i=0;i<30;i++)assert.equal((await app.fetch(request('/api/models/analyze-chunk',payload))).status,200);
  assert.equal((await app.fetch(request('/api/models/analyze-chunk',payload))).status,429);assert.equal(calls,30);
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
});
