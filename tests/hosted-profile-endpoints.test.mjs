import test from 'node:test';
import assert from 'node:assert/strict';
import {createApp} from '../hosted/server.mjs';
import {generateStructuredProfiles,PROFILE_SYSTEM,PROFILE_AUDIT_SYSTEM} from '../hosted/public/structured-profiles.mjs';

const origin='https://gift.example';
const options={mode:'custom',provider:'deepseek',model:'deepseek-flash',api_key:'fixture-never-real',consent:true,scope:'full'};
const rows=[
  {id:1,side:0,text:'我喜欢摄影，也想找一个轻便的相机包。',date:'2026-01-01 12:00:00',eligible:true},
  {id:2,side:1,text:'别给我送香水，我闻着会不舒服。',date:'2026-01-01 12:00:10',eligible:true},
  {id:3,side:0,text:'记住了，我会先确认你想要什么。',date:'2026-01-01 12:00:20',eligible:true},
];
const request=(path,body)=>new Request(origin+path,{method:'POST',headers:{'content-type':'application/json','x-wgi-request':'1',origin},body:JSON.stringify(body)});
const completion=value=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]});

test('structured browser workflow uses real server provider contract and validates sources twice',async t=>{
  const upstream=[];
  const app=createApp({fetchImpl:async(url,init)=>{
    const payload=JSON.parse(init.body);upstream.push(payload);
    assert.equal(url,'https://api.deepseek.com/chat/completions');
    assert.equal(init.redirect,'manual');assert.deepEqual(payload.thinking,{type:'disabled'});
    assert.equal(payload.response_format.type,'json_object');
    const input=JSON.parse(payload.messages[1].content);
    if(input.phase==='audit'){
      assert.equal(payload.messages[0].content,PROFILE_AUDIT_SYSTEM);
      return completion({verdicts:input.claims.map(c=>({claim_id:c.claim_id,statement_actor:c.side,evidence_actor:c.side,statement_target:c.subject_side,evidence_target:c.subject_side,verdict:'supported',reason:'虚构测试中本人明确表达，条件与原话相符。'}))});
    }
    assert.equal(payload.messages[0].content,PROFILE_SYSTEM);
    if(input.phase==='synthesis')return completion({claims:[]});
    return completion({claims:[
      {side:0,category:'want',statement:'想要轻便相机包',gift_label:'轻便相机包',basis:'explicit',confidence:'high',status:'current',evidence:[{id:1,quote:'想找一个轻便的相机包'}],counter_evidence:[]},
      {side:1,category:'avoid',statement:'不适合赠送香水',gift_label:'香水',basis:'explicit',confidence:'high',status:'current',evidence:[{id:2,quote:'别给我送香水'}],counter_evidence:[]},
      {side:0,category:'like',statement:'伪造事实',gift_label:'香水',basis:'explicit',confidence:'high',status:'current',evidence:[{id:2,quote:'别给我送香水'}],counter_evidence:[]},
      {side:1,category:'want',statement:'不存在的原文',gift_label:'礼物',basis:'explicit',confidence:'high',status:'current',evidence:[{id:3,quote:'从未说过的话'}],counter_evidence:[]},
    ]});
  }});
  t.mock.method(globalThis,'fetch',(path,init)=>app.fetch(new Request(new URL(path,origin),init)));
  const report=await generateStructuredProfiles({names:['A','B'],counts:[2,1],rows},options);
  assert.ok(upstream.length>=3);assert.equal(report.coverage.audit_status,'complete');assert.equal(report.coverage.complete,true);
  assert.equal(report.profiles[0].claims[0].category,'want');
  assert.equal(report.profiles[1].claims[0].category,'avoid');
  assert.equal(report.profiles.flatMap(p=>p.claims).length,2);
  assert.equal(report.coverage.processed,3);
  assert.doesNotMatch(JSON.stringify(report),/fixture-never-real|伪造事实|不存在的原文/);
});

test('profile endpoint preserves consent and refusal/error boundaries',async()=>{
  let calls=0;const app=createApp({fetchImpl:async()=>{calls++;return completion({claims:[]});}});
  const body={tier:'pro',provider:'deepseek',model:'deepseek-flash',api_key:'fixture-only',names:['A','B'],rows,consent:true,remote_consent:false};
  assert.equal((await app.fetch(request('/api/models/report-profile',body))).status,403);
  assert.equal(calls,0);
  const invalid=await app.fetch(request('/api/models/report-profile',{...body,remote_consent:true,rows:[...rows,rows[0]]}));
  assert.equal(invalid.status,400);assert.equal(calls,0);
  const failure=createApp({fetchImpl:async()=>Response.json({error:{message:'secret upstream detail'}},{status:401})});
  const result=await failure.fetch(request('/api/models/report-profile',{...body,remote_consent:true}));
  assert.equal(result.status,502);const safe=await result.json();assert.equal(safe.code,'MODEL_AUTH');
  assert.doesNotMatch(JSON.stringify(safe),/secret upstream detail|fixture-only/);
});

test('Honcho endpoint requires explicit separate consent and an allowed public service',async()=>{
  let calls=0;const app=createApp({fetchImpl:async()=>{calls++;return Response.json({pending_work_units:0,in_progress_work_units:0,completed_work_units:0,total_work_units:0});}});
  const body={action:'status',api_key:'fixture-honcho-key',workspace_id:'workspace_a',session_id:'session_a',peers:[{id:'a'},{id:'b'}],consent:true};
  assert.equal((await app.fetch(request('/api/honcho',body))).status,403);
  assert.equal((await app.fetch(request('/api/honcho',{...body,honcho_consent:true,base_url:'https://attacker.com'}))).status,403);
  assert.equal((await app.fetch(request('/api/honcho',{...body,honcho_consent:true,base_url:'http://127.0.0.1'}))).status,400);
  assert.equal(calls,0);
  const good=await app.fetch(request('/api/honcho',{...body,honcho_consent:true}));
  assert.equal(good.status,200);assert.equal(calls,1);
  assert.doesNotMatch(JSON.stringify(await good.json()),/fixture-honcho-key/);
});
