import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createApp} from '../hosted/server.mjs';
import {profileInput,profileOutput} from '../hosted/public/structured-profiles.mjs';

const origin='https://fiction.example';
const base={tier:'pro',provider:'deepseek',model:'deepseek-flash',api_key:'fictional-session-key',consent:true,remote_consent:true};
const rows=[{id:1,side:0,text:'我喜欢绿茶，不要送香水。',date:'2026-11-01'}, {id:2,side:1,text:'我已经有相机了。',date:'2026-11-01'}];
const request=(path,body)=>new Request(origin+path,{method:'POST',headers:{'content-type':'application/json','x-wgi-request':'1',origin},body:JSON.stringify({...base,...body})});
const input=profileInput({names:['甲','乙'],rows});
const raw={claims:[{side:0,category:'like',statement:'喜欢绿茶',gift_label:'绿茶',basis:'explicit',confidence:'high',status:'current',evidence:[{id:1,quote:'我喜欢绿茶'}],counter_evidence:[]}]};
const completion=(content,usage={prompt_tokens:40,completion_tokens:20,total_tokens:60})=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(content)}}],usage});

test('structured extraction and audit return sanitized provider usage and auditable verdicts',async()=>{
  const app=createApp({fetchImpl:async(url,init)=>{
    assert.equal(url,'https://api.deepseek.com/chat/completions');
    const sent=JSON.parse(init.body),body=JSON.parse(sent.messages[1].content);
    assert.equal(sent.thinking.type,'disabled');assert.equal(sent.response_format.type,'json_object');
    return completion(body.phase==='audit'?{verdicts:body.claims.map(c=>({claim_id:c.claim_id,statement_actor:c.side,evidence_actor:c.side,statement_target:c.subject_side,evidence_target:c.subject_side,verdict:'supported',reason:'本人明确表达。'}))}:raw,{prompt_tokens:40,completion_tokens:20,total_tokens:60,api_key:'never-expose',negative:-1});
  }});
  const extract=await app.fetch(request('/api/models/report-profile',input));
  assert.equal(extract.status,200);const result=await extract.json();
  assert.deepEqual(result.usage,{prompt_tokens:40,completion_tokens:20,total_tokens:60});
  const audit=await app.fetch(request('/api/models/report-profile-audit',{...input,phase:'audit',claims:result.claims}));
  assert.equal(audit.status,200);const checked=await audit.json();
  assert.equal(checked.verdicts[0].verdict,'supported');assert.equal(checked.usage.total_tokens,60);
  assert.doesNotMatch(JSON.stringify([result,checked]),/never-expose|fictional-session-key/);
});

test('semantic audit fails closed on missing verdict or invented original quotation',async()=>{
  let calls=0;const app=createApp({fetchImpl:async()=>{calls++;return completion({verdicts:[]});}});
  const valid=profileOutput(raw,input);
  const missing=await app.fetch(request('/api/models/report-profile-audit',{...input,phase:'audit',claims:valid.claims}));
  assert.equal(missing.status,502);assert.equal((await missing.json()).code,'MODEL_OUTPUT_INVALID');
  const bad=structuredClone(valid.claims);bad[0].evidence[0].quote='伪造的原话';
  const forged=await app.fetch(request('/api/models/report-profile-audit',{...input,claims:bad}));
  assert.equal(forged.status,400);assert.equal(calls,1);
});

test('provider errors distinguish throttle, balance, authentication, context and configuration',async()=>{
  const cases=[
    [429,{code:'rate_limit'},'MODEL_RATE_LIMIT',true],
    [429,{code:'insufficient_quota'},'MODEL_QUOTA',false],
    [402,{code:'balance'},'MODEL_QUOTA',false],
    [401,{code:'invalid_key'},'MODEL_AUTH',false],
    [403,{code:'forbidden'},'MODEL_AUTH',false],
    [400,{code:'context_length_exceeded'},'MODEL_INPUT_TOO_LARGE',true],
    [400,{code:'invalid_model'},'MODEL_CONFIG',false],
    [503,{code:'unavailable'},'MODEL_PROVIDER_ERROR',true],
  ];
  for(const [status,error,code,retryable]of cases){
    const app=createApp({fetchImpl:async()=>Response.json({error:{...error,message:'private debug secret'}},{status,headers:{'retry-after':'3'}})});
    const response=await app.fetch(request('/api/models/report-profile',input)),body=await response.json();
    assert.equal(body.code,code);assert.equal(body.retryable,retryable);assert.doesNotMatch(JSON.stringify(body),/private debug|fictional-session/);
    if(code==='MODEL_AUTH'){
      assert.equal(body.provider_status,status);
      assert.ok(body.error.includes(`DeepSeek 返回 HTTP ${status}`));
      assert.match(body.error,status===401?/密钥认证失败/:/拒绝访问/);
    }
    if(code==='MODEL_RATE_LIMIT'){assert.equal(body.retry_after_seconds,3);assert.equal(response.headers.get('retry-after'),'3');}
  }
});

test('cloud preflight reads remaining quota without reserving inference requests',async t=>{
  const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());
  sql.exec(readFileSync(new URL('../hosted/drizzle/0000_gift_quota.sql',import.meta.url),'utf8'));
  const DB={prepare(q){return {bind(...args){return ()=>sql.prepare(q).all(...args);}};},async batch(stmts){return stmts.map(run=>({success:true,results:run()}));}};
  const env={DB,WGI_FREE_CLOUD_ENABLED:'1',WGI_MODEL_PROVIDER:'deepseek',WGI_MODEL_API_KEY:'site-test-key',WGI_TEAM_USER_DAILY_LIMIT:'5',WGI_TEAM_SITE_DAILY_LIMIT:'10'};
  const app=createApp({now:()=>Date.UTC(2026,10,30,12),fetchImpl:async()=>completion(raw)});
  const quotaRequest=()=>new Request(origin+'/api/quota',{headers:{'oai-authenticated-user-id':'account-one'}});
  const first=await(await app.fetch(quotaRequest(),env)).json();
  assert.equal(first.remaining_requests,5);assert.equal(first.reservation,false);assert.equal(first.resets_at,'2026-12-01T00:00:00.000Z');
  const repeated=await(await app.fetch(quotaRequest(),env)).json();assert.equal(repeated.remaining_requests,5);
  assert.equal(sql.prepare('SELECT COUNT(*) n FROM team_usage').get().n,0);
  const post=request('/api/models/report-profile',{...input,tier:'free'});post.headers.set('oai-authenticated-user-id','account-one');
  assert.equal((await app.fetch(post,env)).status,200);
  assert.equal((await(await app.fetch(quotaRequest(),env)).json()).remaining_requests,4);
  const anonymous=await(await app.fetch(new Request(origin+'/api/quota'),env)).json();
  assert.equal(anonymous.balance_known,false);assert.equal(anonymous.remaining_requests,null);
});

test('nested Unicode assets and binary content remain accessible with safe MIME',async()=>{
  const app=createApp({assets:{'/images/礼物.svg':{body:'<svg/>',type:'image/svg+xml'},'/font/a.woff2':{body:'AQIDBA==',encoding:'base64',type:'font/woff2'}}});
  const svg=await app.fetch(new Request(origin+'/images/%E7%A4%BC%E7%89%A9.svg'));assert.equal(svg.status,200);
  const binary=await app.fetch(new Request(origin+'/font/a.woff2'));assert.deepEqual([...new Uint8Array(await binary.arrayBuffer())],[1,2,3,4]);
});
