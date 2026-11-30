import test from 'node:test';
import assert from 'node:assert/strict';
import {profileInput,profileOutput,generateStructuredProfiles,adaptReportsForGifts} from '../hosted/public/structured-profiles.mjs';
const cfg={mode:'custom',provider:'fixture',model:'fictional',scope:'full',consent:true};
const rows=[{id:1,side:0,text:'我喜欢咖啡。',date:'2026-01-01 10:00:00',eligible:true},{id:2,side:0,text:'我想买磨豆机。',date:'2026-02-01 10:00:00',eligible:true},{id:3,side:1,text:'别送我浓香香水。',date:'2026-02-01 10:01:00',eligible:true}];
const parsed={names:['甲','乙'],rows,counts:[2,1]};
function claim(r,extra={}){return {side:r.side,category:'like',statement:r.text,gift_label:'咖啡',basis:'explicit',confidence:'high',status:'current',evidence:[{id:r.id,quote:r.text}],counter_evidence:[],...extra};}
const review=input=>({verdicts:input.claims.map(c=>({claim_id:c.claim_id,verdict:'supported',reason:'虚构原话支持'}))});
test('model-assigned domain groups related objects and leaves standalone evidence intact',async()=>{
  const synthesis=[];
  const report=await generateStructuredProfiles(parsed,{...cfg,request:async input=>{
    if(input.phase==='synthesis'){synthesis.push(input);return {claims:[]};}
    return {claims:input.rows.map(r=>claim(r,r.id===1?{theme:'food-drink',gift_relevance:'direct'}:r.id===2?{theme:'food-drink',gift_relevance:'direct',category:'want',gift_label:'磨豆机'}:{theme:'style-care',gift_relevance:'direct',category:'avoid',gift_label:'香水'}))};
  }});
  assert.equal(synthesis.length,1);assert.deepEqual(new Set(synthesis[0].known_claims.map(c=>c.gift_label)),new Set(['咖啡','磨豆机']));
  assert.equal(report.coverage.synthesis_locally_retained,1);assert.equal(report.coverage.synthesis_claims_considered,3);assert.equal(report.coverage.complete,true);
});
test('non-gift task context is not a product lead; isolated personality remains uncertain',()=>{
  const input=profileInput({names:parsed.names,rows});
  const out=profileOutput({claims:[claim(rows[0],{theme:'study-work',gift_relevance:'context'}),claim(rows[2],{category:'personality',theme:'social-communication',gift_relevance:'none'})]},input);
  assert.equal(out.claims[0].gift_label,'');assert.equal(out.claims[1].status,'uncertain');
  const report={profiles:[{side:0,name:'甲',claims:[out.claims[0]]},{side:1,name:'乙',claims:[out.claims[1]]}],coverage:{complete:true}};
  assert.equal(adaptReportsForGifts(report)[0].facts.length,0);
});
test('partial source failure cannot be checkpointed as completed synthesis',async()=>{
  const checkpoint=[];let bad=true;let extraction=0;
  const request=async input=>{if(input.phase==='extract'){extraction++;return {claims:[claim(input.rows[0]),claim(input.rows[1],{gift_label:'咖啡'})]};}
    if(bad)return {claims:[claim(input.rows[0],{category:'behavior',statement:'观察记录'}),claim(input.rows[0],{evidence:[{id:999,quote:'不存在'}]})]};
    return {claims:[]};};
  const first=await generateStructuredProfiles(parsed,{...cfg,request,checkpoint});
  assert.equal(first.coverage.complete,false);assert.equal(first.coverage.synthesis_unverified_groups,1);assert.ok(first.profiles[0].claims.length>=2);
  assert.equal(checkpoint.some(c=>c.phase==='synthesis'),false);
  const old=extraction;bad=false;
  const next=await generateStructuredProfiles(parsed,{...cfg,request,checkpoint});
  assert.equal(next.coverage.complete,true);assert.equal(extraction,old);
});
test('semantic rejection of all new synthesis claims keeps task pending',async()=>{
  const checkpoint=[];
  const report=await generateStructuredProfiles(parsed,{...cfg,checkpoint,request:async input=>({claims:input.phase==='extract'?[claim(input.rows[0]),claim(input.rows[1])]:[claim(input.rows[0],{category:'behavior',statement:'虚构无依据的长期行为'})]}),auditRequest:async input=>input.claims.some(c=>c.category==='behavior')?{verdicts:input.claims.map(c=>({claim_id:c.claim_id,verdict:'insufficient',reason:'事实缺少证据'}))}:review(input)});
  assert.equal(report.coverage.complete,false);assert.equal(report.coverage.synthesis_unverified_groups,1);
  assert.equal(checkpoint.some(c=>c.phase==='synthesis'),false);
});
test('request budget pauses before second paid call and successful steps resume',async()=>{
  const checkpoint=[];let calls=0;
  const request=async input=>{calls++;return {claims:input.phase==='extract'?[claim(input.rows[0])]:[],usage:{input_tokens:50,output_tokens:50,total_tokens:100}};};
  await assert.rejects(generateStructuredProfiles(parsed,{...cfg,checkpoint,budget:{max_requests:1},request}),e=>e.code==='PROFILE_BUDGET'&&e.partialReport.coverage.complete===false);
  assert.equal(calls,1);
  const report=await generateStructuredProfiles(parsed,{...cfg,checkpoint,budget:{max_requests:1},request});
  assert.equal(calls,2);assert.equal(report.usage.requests,1);assert.equal(report.coverage.complete,true);
});
test('token budget reserves before dispatch and does not count refusal as a request',async()=>{
  let calls=0;await assert.rejects(generateStructuredProfiles(parsed,{...cfg,budget:{max_tokens:1},request:async()=>{calls++;return {claims:[]};}}),e=>e.code==='PROFILE_BUDGET');
  assert.equal(calls,0);
});
