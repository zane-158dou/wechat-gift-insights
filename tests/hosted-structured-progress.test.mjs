import test from 'node:test';
import assert from 'node:assert/strict';
import {profileInput,profileOutput,generateStructuredProfiles,exportProfileCheckpoint,importProfileCheckpoint,structuredMarkdown} from '../hosted/public/structured-profiles.mjs';
import {reportHeading,synthesisLine,auditLine,rejectionLine,coverageWarning} from '../hosted/public/profile-status.mjs';
const cfg={mode:'custom',provider:'test',model:'fictional',consent:true,scope:'full'};
const claim=r=>({side:r.side,category:'like',statement:'明确喜欢旅行水杯',gift_label:'旅行水杯',basis:'explicit',confidence:'high',status:'current',evidence:[{id:r.id,quote:'我喜欢旅行水杯'}],counter_evidence:[]});
const rows=Array.from({length:2600},(_,i)=>({id:i+1,side:i%2,date:'2026-10-'+String(1+Math.floor(i/100)).padStart(2,'0')+' 12:00:00',text:'我喜欢旅行水杯。虚构消息'+i+'。',eligible:true}));
const data={names:['甲','乙'],rows,counts:[1300,1300]};
const review=input=>({verdicts:input.claims.map(c=>({claim_id:c.claim_id,verdict:'supported',reason:'虚构案例原话支持。'}))});
test('waiting and interrupted status never presents false 0/0 or full audit completion',()=>{
 const c={synthesis_status:'pending',synthesis_claims_total:null,validated_claims:665,report_state:'running',analysis_phase:'extract',selected_extraction_complete:false,audit_status:'in_progress',audited_claims:721,audit_candidates:721};
 assert.match(reportHeading(c),/阶段画像/);assert.match(synthesisLine(c),/等待.*665/);assert.doesNotMatch(synthesisLine(c),/0\s*\/\s*0/);
 assert.match(auditLine(c),/持续复核/);assert.match(synthesisLine({...c,report_state:'interrupted'}),/中断/);
 assert.match(coverageWarning({...c,extraction_complete:true}),/文字已读完/);
});
test('rejection reasons survive repeated validation and old totals stay explicitly unknown',()=>{
 const input=profileInput({names:data.names,rows:rows.slice(0,2)}),good=claim(rows[0]);
 const out=profileOutput({claims:[good,{...good,category:'bad'},{...good,evidence:[{id:1,quote:'不存在'}]},{...good,side:1}]},input);
 assert.equal(out.rejected,3);assert.deepEqual(out.rejection_counts,{format:1,source:2,unknown:0});
 assert.deepEqual(profileOutput(out,input),out);
 assert.deepEqual(profileOutput({claims:[good],rejected:2},input).rejection_counts,{format:0,source:0,unknown:2});
 assert.match(rejectionLine({rejected_claims:3,rejection_counts:{format:1,source:2}}),/格式不符 1 条.*来源或归属不符 2 条/);
});
test('large full analysis coalesces reviews, generates interim topics, considers all facts, restores without paid calls',async()=>{
 const checkpoint=[],auditSizes=[];let extracted=0,synthesis=0,interim=false;
 const request=async input=>{
   if(input.phase==='extract'){extracted++;return {claims:[claim(input.rows[0])]};}
   synthesis++;return {claims:[]};
 };
 const auditRequest=async input=>{auditSizes.push(input.claims.length);return review(input);};
 const report=await generateStructuredProfiles(data,{...cfg,request,auditRequest,checkpoint,onPartial:r=>{
   if(r.coverage.report_state==='running')assert.equal(r.coverage.complete,false);
   if(r.interim_topics.length){interim=true;assert.ok(r.interim_topics.every(t=>t.distinct_dates>=2));}
 }});
 assert.ok(extracted>=16);assert.ok(auditSizes.some(n=>n>1));assert.ok(auditSizes.length<extracted);
 assert.ok(interim);assert.ok(synthesis>0);assert.equal(report.coverage.complete,true);assert.equal(report.coverage.report_state,'complete');
 assert.equal(report.coverage.synthesis_claims_considered,report.coverage.synthesis_claims_total);
 assert.ok(report.coverage.synthesis_completed_groups<=report.coverage.synthesis_groups);
 assert.equal(report.interim_topics.length,0);assert.match(structuredMarkdown(report),/全文分析已完成/);
 const saved=await exportProfileCheckpoint(data,cfg,checkpoint),restored=await importProfileCheckpoint(saved,data,cfg);
 const again=await generateStructuredProfiles(data,{...cfg,checkpoint:restored,request:async()=>{throw Error('unexpected paid extraction or synthesis');},auditRequest:async()=>{throw Error('unexpected paid audit');}});
 assert.equal(again.usage.requests,0);assert.equal(again.coverage.complete,true);assert.ok(again.usage.reused_audit_candidates>0);
});
test('semantic rejection is separate from malformed output',async()=>{
 const tiny={...data,rows:rows.slice(0,2),counts:[1,1]};
 const r=await generateStructuredProfiles(tiny,{...cfg,request:async input=>({claims:input.phase==='extract'?[claim(input.rows[0]),{...claim(input.rows[1]),statement:null}]:[]}),auditRequest:async input=>({verdicts:input.claims.map(c=>({claim_id:c.claim_id,verdict:'insufficient',reason:'虚构复核拒绝'}))})});
 assert.equal(r.coverage.rejected_claims,2);assert.deepEqual(r.coverage.rejection_counts,{format:1,source:0,semantic:1,capacity:0,unknown:0});
 assert.equal(r.coverage.rejected_by_audit,1);assert.equal(r.coverage.complete,false);
});

test('whole-message synthesis references are bounded to the supplied text, ID and speaker',()=>{
 const sample=[rows[0],{...rows[1],text:'长'.repeat(241)}];
 const short=claim(sample[0]);
 const check=(phase,overrides)=>profileOutput({claims:[{...short,...overrides}]},{names:data.names,rows:sample,phase});
 const valid=check('synthesis',{evidence:[1]});
 assert.equal(valid.rejected,0);
 assert.equal(valid.claims[0].evidence[0].quote,sample[0].text);
 assert.equal(valid.claims[0].evidence[0].side,0);
 for(const overrides of [{evidence:[3]},{evidence:[2],side:1},{evidence:[1],side:1},{evidence:[{id:1,quote:'不存在'}]},{evidence:[1],counter_evidence:[9]}]){
   assert.equal(check('synthesis',overrides).rejection_counts.source,1);
 }
 assert.equal(check('extract',{evidence:[1]}).rejected,1);
 assert.deepEqual(profileOutput(valid,{names:data.names,rows:sample,phase:'synthesis'}),valid);
});

test('an unverifiable synthesis page leaves other groups and atomic facts usable, and retries from checkpoint',async()=>{
 const sample={...data,rows:rows.slice(0,400),counts:[200,200]};
 const checkpoint=[];
 let rejectOne=true;
 const request=async input=>{
   if(input.phase==='extract')return {claims:[0,1].map(side=>claim(input.rows.find(r=>r.side===side)))};
   if(rejectOne){rejectOne=false;return {claims:[{...claim(input.rows[0]),evidence:[{id:99999,quote:'不存在'}]}]};}
   return {claims:[]};
 };
 const partial=await generateStructuredProfiles(sample,{...cfg,request,checkpoint});
 assert.ok(partial.profiles.every(p=>p.claims.length>0));
 assert.equal(partial.coverage.synthesis_status,'partial');
 assert.equal(partial.coverage.synthesis_unverified_groups,1);
 assert.ok(partial.coverage.synthesis_completed_groups>0);
 assert.equal(partial.coverage.rejection_counts.source,1);
 assert.match(synthesisLine(partial.coverage),/1 个归纳分组/);
 const saved=await exportProfileCheckpoint(sample,cfg,checkpoint);
 const restored=await importProfileCheckpoint(saved,sample,cfg);
 const final=await generateStructuredProfiles(sample,{...cfg,checkpoint:restored,request:async input=>{
   assert.equal(input.phase,'synthesis');return {claims:[]};
 }});
 assert.equal(final.coverage.complete,true);
 assert.equal(final.coverage.synthesis_unverified_groups,0);
 assert.equal(final.usage.requests,1);
});
