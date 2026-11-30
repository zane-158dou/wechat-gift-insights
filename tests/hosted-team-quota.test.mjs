import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createApp} from '../hosted/server.mjs';

const migration=readFileSync(new URL('../hosted/drizzle/0000_gift_quota.sql',import.meta.url),'utf8');
const env={WGI_FREE_CLOUD_ENABLED:'1', WGI_MODEL_PROVIDER:'qwen', WGI_MODEL_NAME:'test-model', WGI_MODEL_API_KEY:'fixture-key',WGI_TEAM_USER_DAILY_LIMIT:'2',WGI_TEAM_SITE_DAILY_LIMIT:'3'};
const origin='https://gift.example';
const payload={tier:'free', consent:true,remote_consent:true,task:'events',messages:[{role:'user',content:JSON.stringify({messages:[{id:'m1',role:'partner',text:'虚构的聊天'}]})}]};
function request(account, body=payload){
  return new Request(origin+'/api/models/analyze-chunk',{method:'POST',headers:{origin,'Content-Type':'application/json','x-wgi-request':'1',...(account?{'oai-authenticated-user-id':account}:{})},body:JSON.stringify(body)});
}
function database(t){
  const sql=new DatabaseSync(':memory:'); sql.exec(migration); t.after(()=>sql.close());
  return {sql, prepare(query){return {bind(...args){return ()=>sql.prepare(query).all(...args);}};},
    async batch(stmts){sql.exec('BEGIN IMMEDIATE');try{const values=stmts.map(run=>({results:run(),success:true}));sql.exec('COMMIT');return values;}catch(e){sql.exec('ROLLBACK');throw e;}}};
}
test('shared team quota reserves before provider calls, across Worker instances, both caps reset at UTC midnight',async t=>{
  const db=database(t),settings={...env,DB:db};let timestamp=Date.UTC(2026,10,23,23,59),calls=0;
  const worker=()=>createApp({now:()=>timestamp,fetchImpl:async()=>{calls++;return Response.json({choices:[{finish_reason:'stop',message:{content:'{"events":[]}'}}]});}});
  const post=async(id,body)=>worker().fetch(request(id,body),settings);
  const config=async id=>(await worker().fetch(new Request(origin+'/api/config',{headers:id?{'oai-authenticated-user-id':id}:{}}),settings)).json();
  assert.equal((await config()).free.cloud_configured,true);
  assert.equal((await config()).free.mode,'unavailable');
  assert.equal((await config('user-one')).free.mode,'cloud');
  assert.notEqual((await post(null)).status,200);
  assert.equal((await post('user-one',{...payload,remote_consent:false})).status,403);
  const concurrent=await Promise.all([post('user-one'),post('user-one'),post('user-one')]);
  assert.deepEqual(concurrent.map(r=>r.status).sort(),[200,200,429]);
  const denied=await concurrent.find(r=>r.status===429).json();assert.equal(denied.code,'MODEL_TEAM_DAILY_QUOTA');assert.equal(denied.retryable,false);
  assert.equal((await post('user-two')).status,200);assert.equal((await post('user-three')).status,429);assert.equal(calls,3);
  assert.doesNotMatch(JSON.stringify(db.sql.prepare('SELECT * FROM team_usage').all()),/user-one|user-two|fixture-key|虚构/);
  timestamp+=60_000;assert.equal((await post('user-one')).status,200);assert.equal(db.sql.prepare('SELECT COUNT(*) n FROM team_usage').get().n,1);
});
test('team inference fails closed if quota storage fails, while a caller-supplied key stays independent',async()=>{
  let calls=0;
  const app=createApp({fetchImpl:async()=>{calls++;return Response.json({choices:[{finish_reason:'stop',message:{content:'{"events":[]}'}}]});}});
  const broken={...env,DB:{prepare(){throw new Error('unavailable');}}};
  let res=await app.fetch(request('user-one'),broken);
  assert.equal(res.status,503);assert.equal((await res.json()).code,'MODEL_QUOTA_UNAVAILABLE');assert.equal(calls,0);
  res=await app.fetch(request(null,{...payload,tier:'pro',provider:'qwen',model:'test-model',api_key:'byok-key'}),broken);
  assert.equal(res.status,200);assert.equal(calls,1);
});
