/** Fictional orchestration / safety regressions. They do not measure live-model accuracy. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  profileInput,profileOutput,profileAuditInput,profileAuditOutput,generateStructuredProfiles,
  planStructuredAnalysis,exportProfileCheckpoint,importProfileCheckpoint,adaptReportsForGifts
} from '../hosted/public/structured-profiles.mjs';
const config={mode:'custom',provider:'fixture',model:'fictional-model',api_key:'session-secret-never-export',consent:true};
const row=(id,text=`虚构发言 ${id}`,side=id%2)=>({id,side,text,date:`2026-11-${String(1+Math.floor((id-1)/50)%28).padStart(2,'0')} 12:00:00`,eligible:true});
const parsed=rows=>({names:['甲','乙'],rows,counts:[0,1].map(side=>rows.filter(r=>r.side===side).length)});
function makeClaim(r,extra={}) {
  return {side:r.side,category:'want',statement:'想要旅行水杯',gift_label:'旅行水杯',basis:'explicit',confidence:'high',status:'current',evidence:[{id:r.id,quote:r.text}],counter_evidence:[],...extra};
}
const supported=async input=>({verdicts:input.claims.map(c=>({claim_id:c.claim_id,verdict:'supported',reason:'虚构测试：本人明确自述。'}))});
const sha=async value=>Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))).toString('hex');
const resign=async e=>{e.checksum=await sha(JSON.stringify({format:e.format,version:e.version,identity:e.identity,entries:e.entries}));return e;};

test('audit validates every candidate ID exactly once and cannot silently omit a claim',()=>{
  const input=profileInput({names:['甲','乙'],rows:[{...row(1,'我想要旅行水杯',0),session:1}]});
  const claims=profileOutput({claims:[makeClaim(input.rows[0])]},input).claims;
  const audit=profileAuditInput({...input,claims});
  assert.throws(()=>profileAuditOutput({verdicts:[]},audit),/全部候选/);
  assert.throws(()=>profileAuditOutput({verdicts:[{claim_id:'unknown',verdict:'supported',reason:'无效'}]},audit));
  assert.throws(()=>profileAuditOutput({verdicts:[{claim_id:claims[0].claim_id,verdict:'supported',reason:''}]},audit));
  assert.equal(profileAuditOutput({verdicts:[{claim_id:claims[0].claim_id,verdict:'contradicted',reason:'主体不对'}]},audit).verdicts.length,1);
});

test('a true substring about another person is removed by semantic audit, not promoted as a self preference',async()=>{
  const data=parsed([row(1,'我姐姐想买香水。我自己不喜欢香水。',0),row(2,'那我们选别的吧',1)]);
  let audits=0;
  const result=await generateStructuredProfiles(data,{...config,request:async input=>({claims:input.phase==='extract'?[makeClaim(input.rows[0],{
    statement:'想买香水',gift_label:'香水',evidence:[{id:1,quote:'想买香水'}]
  })]:[]}),auditRequest:async input=>{
    audits++;assert.match(input.rows.find(r=>r.id===1).text,/姐姐.*自己不喜欢/);
    return {verdicts:input.claims.map(c=>({claim_id:c.claim_id,verdict:'contradicted',reason:'愿望属于姐姐；本人明确不喜欢。'}))};
  }});
  assert.equal(audits,1);assert.equal(result.profiles.flatMap(p=>p.claims).length,0);
  assert.equal(result.coverage.rejected_by_audit,1);assert.equal(result.coverage.complete,false);
});

test('inferred audit verdict cannot retain explicit current gift eligibility',async()=>{
  const data=parsed([row(1,'这个旅行水杯好像还不错',0),row(2,'再看看',1)]);
  const report=await generateStructuredProfiles(data,{...config,request:async input=>({claims:input.phase==='extract'?[makeClaim(input.rows[0])]:[]}),
    auditRequest:async input=>({verdicts:input.claims.map(c=>({claim_id:c.claim_id,verdict:'inferred',reason:'正面评价不等于明确购买愿望。'}))})});
  const c=report.profiles[0].claims[0];assert.equal(c.basis,'inferred');assert.equal(c.confidence,'low');assert.equal(c.status,'uncertain');
  assert.equal(adaptReportsForGifts(report)[0].facts[0].requires_review,true);assert.equal(report.coverage.audit_status,'complete');
});

test('authentication or account quota failures are terminal even behind HTTP 502',async()=>{
  for(const code of ['MODEL_AUTH','MODEL_QUOTA']) {
    let calls=0;
    await assert.rejects(generateStructuredProfiles(parsed([row(1),row(2)]),{...config,request:async()=>{calls++;throw Object.assign(new Error('fixture failure'),{code,status:502,retryable:false});}}));
    assert.equal(calls,1,code);
  }
});

test('a failed audit resumes from saved extraction after changing only the API key',async()=>{
  const data=parsed([row(1,'我想要旅行水杯',0),row(2,'记下了',1)]),checkpoint=[];let extracts=0;
  const request=async input=>{if(input.phase==='extract')extracts++;return {claims:input.phase==='extract'?[makeClaim(input.rows[0])]:[]};};
  await assert.rejects(generateStructuredProfiles(data,{...config,checkpoint,request,auditRequest:async()=>{throw Object.assign(new Error('no quota'),{code:'MODEL_QUOTA',retryable:false});}}));
  assert.equal(checkpoint.length,1);
  const report=await generateStructuredProfiles(data,{...config,api_key:'new-session-key',checkpoint,request,auditRequest:supported});
  assert.equal(extracts,1);assert.equal(report.coverage.complete,true);assert.ok(report.usage.cached_requests>=1);
});

test('adaptive splitting covers the entire original source and preserves Unicode boundaries',async()=>{
  const data=parsed([row(1,'🙂'.repeat(6500),0),row(2,'短句',1)]);let truncations=0;
  const report=await generateStructuredProfiles(data,{...config,scope:'full',request:async input=>{
    for(const r of input.rows)assert.doesNotMatch(r.text,/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u);
    if(input.rows.some(r=>r.text.length>2200)){truncations++;throw Object.assign(new Error('length'),{code:'MODEL_OUTPUT_TRUNCATED',retryable:true});}
    return {claims:[]};
  }});
  assert.ok(truncations>1);assert.equal(report.coverage.processed_chars,13002);assert.equal(report.coverage.processed_complete_messages,2);
  assert.equal(report.coverage.complete,true);assert.ok(report.usage.split_batches>=truncations);
});

test('successful child fragments survive a later split-child failure and are not charged again on resume',async()=>{
  const data=parsed(Array.from({length:80},(_,i)=>row(i+1))),checkpoint=[];let firstRun=true,calls=0,firstChildCalls=0;
  const request=async input=>{
    calls++;
    if(input.rows.length>60)throw Object.assign(new Error('length'),{code:'MODEL_OUTPUT_TRUNCATED'});
    if(input.rows[0].id===1)firstChildCalls++;
    if(firstRun&&calls===3)throw Object.assign(new Error('quota'),{code:'MODEL_QUOTA',retryable:false});
    return {claims:[]};
  };
  await assert.rejects(generateStructuredProfiles(data,{...config,scope:'full',checkpoint,request}),e=>{
    assert.ok(e.partialReport.coverage.processed>0);assert.equal(e.partialReport.coverage.complete,false);return true;
  });
  const before=firstChildCalls;firstRun=false;
  const result=await generateStructuredProfiles(data,{...config,scope:'full',checkpoint,request});
  assert.equal(firstChildCalls,before);assert.equal(result.coverage.complete,true);
});

test('extraction concurrency is bounded at two with one initial validation request',async()=>{
  let active=0,max=0,calls=0;
  const report=await generateStructuredProfiles(parsed(Array.from({length:450},(_,i)=>row(i+1))),{...config,scope:'full',request:async()=>{
    active++;calls++;max=Math.max(max,active);await new Promise(r=>setTimeout(r,8));active--;return {claims:[]};
  }});
  assert.equal(max,2);assert.equal(calls,report.coverage.total_batches);assert.equal(report.coverage.complete,true);
});

test('portable checkpoint validates source/model/identity, excludes credentials, and survives key rotation',async()=>{
  const data=parsed([row(1,'我想要旅行水杯',0),row(2,'记下了',1)]),checkpoint=[];
  const request=async input=>({claims:input.phase==='extract'?[makeClaim(input.rows[0])]:[],usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15}});
  await generateStructuredProfiles(data,{...config,checkpoint,request,auditRequest:supported});
  checkpoint[0].api_key=config.api_key;checkpoint[0].result.api_key=config.api_key;checkpoint[0].input.api_key=config.api_key;
  const envelope=await exportProfileCheckpoint(data,config,checkpoint),json=JSON.stringify(envelope);
  assert.ok(!json.includes(config.api_key));assert.ok(!json.includes('api_key'));
  const restored=await importProfileCheckpoint(json,data,{...config,api_key:'replacement',scope:'full',budget:900});
  assert.ok(restored.length>=3);assert.ok(restored.every(e=>e.origin==='imported'));
  await assert.rejects(importProfileCheckpoint(json,data,{...config,model:'different'}),/不一致/);
  await assert.rejects(importProfileCheckpoint(json,parsed([row(1,'新内容',0),row(2,'记下了',1)]),config),/不一致/);
  const damaged=JSON.parse(json);damaged.entries[0].result.claims[0].statement='changed';
  await assert.rejects(importProfileCheckpoint(damaged,data,config),/校验和/);
  const forged=JSON.parse(json);forged.entries[0].input.rows[0].text='外部内容';
  await resign(forged);await assert.rejects(importProfileCheckpoint(forged,data,config),/之外|校验|无效/);
  let liveCalls=0;const resumed=await generateStructuredProfiles(data,{...config,checkpoint:restored,request:async()=>{liveCalls++;throw Error('should reuse');},auditRequest:async()=>{liveCalls++;throw Error('should reuse');}});
  assert.equal(liveCalls,0);assert.equal(resumed.coverage.complete,true);assert.ok(resumed.usage.cached_requests>=3);assert.equal(resumed.usage.total_tokens,0);
});

test('hierarchical synthesis considers every atomic claim and more than one hundred source rows',async()=>{
  const data=parsed(Array.from({length:610},(_,i)=>row(i+1,`虚构本人愿望 ${i+1}，我需要物品。`))),seenSources=new Set();
  const report=await generateStructuredProfiles(data,{...config,scope:'full',request:async input=>{
    if(input.phase==='synthesis'){for(const r of input.rows)seenSources.add(r.id);return {claims:[]};}
    const candidates=[];
    for(let i=0;i<input.rows.length;i+=5){const refs=input.rows.slice(i,i+5),r=refs[0];candidates.push(makeClaim(r,{statement:`需要物品 ${r.id}`,gift_label:`物品 ${r.id}`,evidence:refs.map(r=>({id:r.id,quote:r.text}))}));}
    return {claims:candidates};
  }});
  assert.ok(seenSources.size>500);assert.ok(seenSources.has(610));assert.ok(report.coverage.synthesis_groups>1);
  assert.equal(report.coverage.synthesis_omitted_evidence,0);assert.equal(report.coverage.synthesis_claims_considered,report.coverage.synthesis_claims_total);
  assert.equal(report.coverage.complete,true);assert.equal(report.coverage.audit_status,'not_run');
});

test('request usage includes audit and synthesis and distinguishes cache reuse',async()=>{
  const data=parsed([row(1,'我想要旅行水杯',0),row(2,'好',1)]),checkpoint=[];
  const request=async input=>({claims:input.phase==='extract'?[makeClaim(input.rows[0])]:[],usage:{input_tokens:10,output_tokens:5,total_tokens:15}});
  const auditRequest=async input=>({...await supported(input),usage:{prompt_tokens:12,completion_tokens:3,total_tokens:15}});
  const report=await generateStructuredProfiles(data,{...config,checkpoint,request,auditRequest});
  assert.deepEqual([report.usage.requests,report.usage.input_tokens,report.usage.output_tokens,report.usage.total_tokens],[3,32,13,45]);
  const plan=await planStructuredAnalysis(data,config);assert.equal(plan.selected_batches,1);assert.ok(plan.estimated_input_tokens>0);
  assert.ok(!JSON.stringify(plan).includes(config.api_key));
});


test('adaptive split retains chronological order when export IDs run in the opposite direction',async()=>{
  const data=parsed(Array.from({length:10},(_,i)=>({...row(i+1),date:`2026-11-${String(10-i).padStart(2,'0')} 12:00:00`})));
  let splitCalls=0;
  const report=await generateStructuredProfiles(data,{...config,scope:'full',request:async input=>{
    const dates=input.rows.map(r=>r.date);assert.deepEqual(dates,[...dates].sort());
    if(input.rows.length>7){splitCalls++;throw Object.assign(new Error('length'),{code:'MODEL_OUTPUT_TRUNCATED'});}
    return {claims:[]};
  }});
  assert.ok(splitCalls>0);assert.equal(report.coverage.processed_complete_messages,10);assert.equal(report.coverage.complete,true);
});


test('repeated profile validation does not duplicate relationship or personality limitations',()=>{
  const input=profileInput({names:['甲','乙'],rows:[{...row(1,'我们一起把旅行计划列清楚',0),session:1},{...row(2,'我会先列好清单',1),session:1}]});
  const actual='只观察到这一次共同规划活动，不能代表其他情境。';
  let result=profileOutput({claims:[
    makeClaim(input.rows[0],{category:'relationship',statement:'双方一起商量旅行计划',gift_label:'',uncertainty:actual,evidence:input.rows.map(r=>({id:r.id,quote:r.text}))}),
    makeClaim(input.rows[1],{category:'personality',statement:'这次活动中表现出提前准备的倾向',gift_label:'',uncertainty:actual})
  ]},input);
  const first=structuredClone(result);
  for(let i=0;i<20;i++)result=profileOutput(result,input);
  assert.deepEqual(result,first);
  for(const c of result.claims){
    assert.ok(c.uncertainty.startsWith(actual));
    const note=c.category==='relationship'?'只描述所选聊天里的互动线索；实际关系与双方感受需要当事人确认。':'仅有单次情境或日期不足，不能据此确定长期性格。';
    assert.equal(c.uncertainty.split(note).length-1,1);
    assert.equal(c.claim_id,first.claims.find(item=>item.category===c.category).claim_id);
  }
});

test('relationship and personality limitations remain stable through server, audit and checkpoint restoration',async()=>{
  const data=parsed([row(1,'我们一起把旅行计划列清楚',0),row(2,'我会先列好清单',1)]),checkpoint=[];
  const actual='本次旅行讨论以外的行为未知。';
  const request=async input=>profileOutput({claims:input.phase==='extract'?[
    makeClaim(input.rows[0],{category:'relationship',statement:'双方共同规划旅行',gift_label:'',uncertainty:actual,evidence:input.rows.map(r=>({id:r.id,quote:r.text}))}),
    makeClaim(input.rows[1],{category:'personality',statement:'在本次规划中倾向提前列清单',gift_label:'',uncertainty:actual})
  ]:[]},input);
  let report=await generateStructuredProfiles(data,{...config,checkpoint,request,auditRequest:supported});
  const findings=r=>[...r.profiles.flatMap(p=>p.claims),...r.relationship].map(c=>({id:c.claim_id,uncertainty:c.uncertainty})).sort((a,b)=>a.id.localeCompare(b.id));
  const original=findings(report);let entries=checkpoint;
  for(let i=0;i<4;i++){
    const exported=await exportProfileCheckpoint(data,config,entries);
    entries=await importProfileCheckpoint(JSON.stringify(exported),data,config);
    report=await generateStructuredProfiles(data,{...config,checkpoint:entries,request:async()=>{throw Error('unexpected extraction');},auditRequest:async()=>{throw Error('unexpected audit');}});
    assert.deepEqual(findings(report),original);assert.equal(report.coverage.complete,true);
  }
});

test('live audits check the named actor and evidence actor before accepting a personal finding',()=>{
  const data=parsed([row(1,'我想要旅行水杯',0),row(2,'我已经有了',1)]);
  const input=profileInput(data);
  const claims=profileOutput({claims:[makeClaim(input.rows[0],{statement:'乙想要旅行水杯'})]},input).claims;
  const audit=profileAuditInput({...input,claims});
  const base={claim_id:claims[0].claim_id,verdict:'supported',reason:'虚构归属测试'};
  const check=roles=>profileAuditOutput({verdicts:[{...base,...roles}]},audit,{requireAttribution:true}).verdicts[0];
  assert.equal(check({statement_actor:1,evidence_actor:0}).verdict,'contradicted');
  assert.equal(check({statement_actor:0,evidence_actor:1}).verdict,'contradicted');
  assert.equal(check({statement_actor:0,evidence_actor:null}).verdict,'insufficient');
  assert.throws(()=>check({}),/缺少人物归属/);
});
test('a perception needs the correct observer and target in both the wording and the evidence',()=>{
  const input=profileInput(parsed([row(1,'你也打算报名吗？',0),row(2,'还没决定。',1)]));
  const claims=profileOutput({claims:[makeClaim(input.rows[0],{
    category:'perception',subject_side:1,statement:'甲询问乙是否打算报名',basis:'inferred'
  })]},input).claims;
  const audit=profileAuditInput({...input,claims});
  const v={claim_id:claims[0].claim_id,verdict:'inferred',reason:'一次问答',statement_actor:0,evidence_actor:0,statement_target:1,evidence_target:1};
  const check=value=>profileAuditOutput({verdicts:[value]},audit,{requireAttribution:true}).verdicts[0];
  assert.deepEqual(check(check(v)),v);
  assert.equal(check({...v,evidence_target:0}).verdict,'contradicted');
  assert.equal(check({...v,statement_actor:1,statement_target:0}).verdict,'contradicted');
});
