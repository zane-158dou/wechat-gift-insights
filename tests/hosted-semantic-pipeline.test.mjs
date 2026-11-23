/* These are pipeline/provenance tests using annotated events, not LLM accuracy tests. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {AnalysisSession,createSemanticPlan,segmentConversation,modelCoverage} from '../hosted/core.mjs';

async function session(rows){
  const s=new AnalysisSession();await s.dispatch('inspect',{format:'json',text:JSON.stringify(rows)});
  await s.dispatch('import',{});await s.dispatch('analyze');return s;
}
const rows=(text)=>text.map((value,i)=>({sender:i%2?'对方':'我',text:value}));
const event=(message,kind,label,extra={})=>({role:message.role,kind,label,context:'本次生日选礼',behavior:'表达自己的需要',outcome:'',stance:'explicit',evidence:[{message_id:message.id,quote:message.text}],counter_evidence:[],...extra});
const request={pipeline:'events-v2',selection:'all',max_chars:1800,max_messages:8};
const emptyProfile=()=>({behavior_patterns:[],personality_hypotheses:[],gifting_style:[]});

test('time sessions preserve conversational order and distinguish undated windows from temporal evidence',()=>{
  const conversation={messages:[
    {id:'a',role:'self',text:'周末一起出门吗',timestamp:'2026-11-01T10:00:00.000Z'},
    {id:'b',role:'partner',text:'我想先把车票订好',timestamp:'2026-11-01T10:01:00.000Z'},
    {id:'c',role:'self',text:'今天的安排呢',timestamp:'2026-11-02T10:00:00.000Z'},
    {id:'d',role:'partner',text:'我先查车次',timestamp:'2026-11-02T10:01:00.000Z'},
  ]};conversation.characters=conversation.messages.reduce((n,m)=>n+m.text.length,0);
  const segmented=segmentConversation(conversation);assert.equal(segmented.sessions.length,2);assert.deepEqual(segmented.byIndex,['s00001','s00001','s00002','s00002']);
  const plan=createSemanticPlan(conversation,request,4);assert.equal(plan.batches.length,2);assert.equal(plan.planned_chars,conversation.characters);assert.equal(plan.plan_truncated,false);
  const midnight={messages:[{...conversation.messages[0],timestamp:'2026-11-01T15:59:00.000Z'},{...conversation.messages[1],timestamp:'2026-11-01T16:01:00.000Z'}]};assert.equal(segmentConversation(midnight).sessions.length,1,'crossing midnight alone is not an independent conversation');
  const undated={messages:Array.from({length:81},(_,i)=>({id:'x'+i,role:i%2?'self':'partner',text:'好',timestamp:null}))};
  assert.equal(segmentConversation(undated).sessions[1].reason,'untimed_window');
});

test('full plan covers 22,000 messages instead of twelve priority snippets; sample scope is explicit',async t=>{
  const s=await session(Array.from({length:22000},(_,i)=>({sender:i%2?'对方':'我',text:'今天一起安排出行 '+i})));
  const before=performance.now(),first=await s.dispatch('next-model-batch',request);
  assert.ok(first.total_batches>12);assert.equal(first.selected_messages,22000);assert.equal(first.plan_truncated,false);
  assert.equal(s.plan.planned_chars,s.conversation.characters);
  const quick=createSemanticPlan(s.conversation,{...request,selection:'priority',max_batches:12},s.revision);
  assert.equal(quick.batches.length,12);assert.ok(quick.selected<22000);assert.equal(quick.selection,'priority');
  t.diagnostic(JSON.stringify({plan_ms:Math.round(performance.now()-before),messages:22000,full_batches:first.total_batches,sampled_messages:quick.selected}));
});

test('events infer semantics from context, preserve actual quotes, and accept explicit choices without keyword whitelist',async()=>{
  const s=await session(rows(['生日礼物最后选哪件呢？','生日礼物就定便携磨豆机吧，这就是我最中意的。']));
  const packet=await s.dispatch('next-model-batch',request),m=packet.messages[1];
  const applied=await s.dispatch('apply-model-observations',{batch_id:packet.batch_id,events:[event(m,'want','便携磨豆机')]});
  assert.equal(applied.accepted,1);const report=await s.dispatch('finalize-model',{});
  assert.equal(report.profiles.partner.preferences[0].level,'direct');assert.equal(report.profiles.partner.events[0].context,'本次生日选礼');
  assert.equal(report.profiles.partner.preferences[0].source,'model-event');assert.equal(report.semantic.semantic_replaced_rule_messages,2);
  const result=await s.dispatch('recommend',{gift:{occasion:'生日',recipient:'partner',budget:300}});
  assert.ok(result.gifts.ideas.some(i=>i.title.includes('磨豆机')));
});

test('all rejected events do not erase rules or claim successful semantic coverage',async()=>{
  const s=await session(rows(['生日有什么想要的','我想买磨豆机'])),packet=await s.dispatch('next-model-batch',request),m=packet.messages[1];
  const applied=await s.dispatch('apply-model-observations',{batch_id:packet.batch_id,events:[event(m,'want','磨豆机',{role:'self'})]});
  assert.equal(applied.failed,true);assert.equal(applied.code,'SEMANTIC_VALIDATION_FAILED');
  const report=await s.dispatch('finalize-model',{});assert.equal(report.semantic.failed_batches,1);assert.equal(report.semantic.model_messages_processed,0);
  assert.equal(report.profiles.partner.preferences[0].label,'磨豆机');assert.equal(report.semantic.semantic_replaced_rule_messages,0);
});

test('mixed rejected events retain a clearly labeled rule fallback and accurate semantic replacement count',async()=>{
  const s=await session(rows(['生日有什么想要的','我想买磨豆机'])),packet=await s.dispatch('next-model-batch',request),m=packet.messages[1];
  await s.dispatch('apply-model-observations',{batch_id:packet.batch_id,events:[event(m,'want','磨豆机'),event(m,'want','相机',{evidence:[{message_id:m.id,quote:'这是编造的原话'}]})]});
  const report=await s.dispatch('finalize-model',{});assert.equal(report.semantic.rejected_observations,1);assert.equal(report.semantic.model_messages_processed,2);assert.equal(report.semantic.semantic_replaced_rule_messages,0);
});

test('model omissions keep owned/avoid constraints unresolved until the user explicitly clears or confirms them',async()=>{
  const s=await session(rows(['生日送咖啡用品怎么样','我已经有手冲壶。我想买便携磨豆机。'])),packet=await s.dispatch('next-model-batch',request),m=packet.messages[1];
  await s.dispatch('apply-model-observations',{batch_id:packet.batch_id,events:[event(m,'want','便携磨豆机',{evidence:[{message_id:m.id,quote:'我想买便携磨豆机。'}]})]});
  const report=await s.dispatch('finalize-model',{});assert.equal(report.profiles.partner.unresolved_constraints[0].label,'手冲壶');
  let result=await s.dispatch('recommend',{gift:{occasion:'生日',recipient:'partner',budget:300}});assert.ok(result.gifts.excluded_terms.includes('手冲壶'));
  const question=result.report.questions.find(q=>q.id.startsWith('resolve_'));assert.ok(question);
  result=await s.dispatch('recommend',{gift:{occasion:'生日',recipient:'partner',budget:300,answers:{[question.id]:'还没有'}}});
  assert.equal(result.report.profiles.partner.unresolved_constraints.length,0);assert.equal(result.gifts.excluded_terms.includes('手冲壶'),false);
  const confirmed=await s.dispatch('review',{edits:[{role:'partner',action:'add',kind:'owns',label:'手冲壶'}]});assert.ok(confirmed.profiles.partner.preferences.find(p=>p.kind==='owns').evidence.some(e=>e.quote.includes('手冲壶')));
  const cleared=await s.dispatch('review',{edits:[{role:'partner',action:'remove',kind:'owns',label:'手冲壶'}]});assert.equal(cleared.profiles.partner.unresolved_constraints.length,0);
});

test('successes survive failures; retry skips completed chunks and split accounting remains exact',async()=>{
  const s=await session(rows(Array.from({length:12},(_,i)=>'这是用于分段恢复的第 '+i+' 条普通聊天。')));
  let p=await s.dispatch('next-model-batch',{...request,max_messages:4});await s.dispatch('apply-model-observations',{batch_id:p.batch_id,events:[]});
  const doneId=p.batch_id;p=await s.dispatch('next-model-batch',{cursor:p.next_cursor});const failedId=p.batch_id;
  await s.dispatch('apply-model-observations',{batch_id:failedId,failed:true,code:'MODEL_OUTPUT_TRUNCATED',reason:'输出未完成'});
  const status=await s.dispatch('model-status');assert.equal(status.successful_batches,1);assert.equal(status.failed_batches,1);assert.equal(status.failures[0].code,'MODEL_OUTPUT_TRUNCATED');
  const retry=await s.dispatch('next-model-batch',{cursor:0,retry_failed:true});assert.equal(retry.batch_id,failedId);assert.notEqual(retry.batch_id,doneId);
  const split=await s.dispatch('split-model-batch',{batch_id:failedId});assert.equal(split.split,true);assert.equal((await s.dispatch('model-status')).failed_batches,0);
  await assert.rejects(s.dispatch('apply-model-observations',{batch_id:failedId,events:[]}),/失效|不存在/);
  let cursor=0;while(true){const b=await s.dispatch('next-model-batch',{cursor});if(b.done)break;await s.dispatch('apply-model-observations',{batch_id:b.batch_id,events:[]});cursor=b.next_cursor;}
  const result=await s.dispatch('finalize-model',{});assert.equal(result.semantic.model_coverage_complete,true);assert.equal(result.semantic.processed_chars,s.conversation.characters);assert.equal(result.semantic.successful_batches,s.plan.batches.length);
});

test('dense short tasks can split and never lose UTF-16 surrogate pairs',async()=>{
  const s=await session(rows(['咖啡杯子☕😀测试消息一','我想要杯子😀测试消息二']));const p=await s.dispatch('next-model-batch',request);
  await s.dispatch('apply-model-observations',{batch_id:p.batch_id,failed:true});const split=await s.dispatch('split-model-batch',{batch_id:p.batch_id});assert.equal(split.split,true);
  for(const b of s.plan.batches)for(const f of b.fragments){const text=s.conversation.messages[f.index].text.slice(f.offset,f.end);assert.equal(text.isWellFormed(),true);}
});

test('changed conversations invalidate the plan and stale events cannot be applied',async()=>{
  const s=await session(rows(['你好','我想买杯子'])),p=await s.dispatch('next-model-batch',request);
  await s.dispatch('edit',{message_id:p.messages[1].id,text:'我想买茶叶'});assert.equal((await s.dispatch('model-status')).available,false);
  await assert.rejects(s.dispatch('apply-model-observations',{batch_id:p.batch_id,events:[]}),/失效/);
});

test('same-session repetition and unknown dates cannot establish longitudinal behavior',async()=>{
  const s=await session(rows(['我来安排路线','我来安排订票','我来安排住宿','我来安排餐厅']));
  const p=await s.dispatch('next-model-batch',request);await s.dispatch('apply-model-observations',{batch_id:p.batch_id,events:p.messages.map(m=>event(m,'style','提前安排',{context:'筹备出行',behavior:'安排具体步骤'}))});
  let report=await s.dispatch('finalize-model',{});assert.equal(report.profiles.partner.behavior_patterns.length,0);
  const prepared=await s.dispatch('prepare-synthesis',{role:'partner',max_chars:2600});const ids=prepared.profiles.partner.evidence.map(e=>e.message_id);
  report=await s.dispatch('apply-synthesis',{profiles:{self:emptyProfile(),partner:{...emptyProfile(),behavior_patterns:[{label:'稳定提前安排',context:'每次出行',behavior:'提前计划',evidence_ids:ids,counter_evidence_ids:[]}]}}});
  assert.equal(report.profiles.partner.behavior_patterns.length,0);assert.equal(report.semantic.synthesis.rejected,1);
});

test('cross-session synthesis retains three dated periods within browser budget and merges roles independently',async()=>{
  const input=[];for(const date of ['2026-10-01','2026-10-06','2026-10-15']){input.push({sender:'我',timestamp:date+' 18:00',text:'出发前我来安排，提前买票，先订酒店。'});input.push({sender:'对方',timestamp:date+' 18:01',text:'这次出发前我来安排，先列清单再订票。'});}
  const s=await session(input);let cursor=0;while(true){const p=await s.dispatch('next-model-batch',{...request,cursor});if(p.done)break;await s.dispatch('apply-model-observations',{batch_id:p.batch_id,events:p.messages.filter(m=>!m.context_only).map(m=>event(m,'style','提前安排',{context:'筹备出行',behavior:'列清单并提前安排'}))});cursor=p.next_cursor;}
  for(const role of ['self','partner']){const prepared=await s.dispatch('prepare-synthesis',{role,max_chars:2600}),other=role==='self'?'partner':'self';assert.equal(prepared.available,true);assert.ok(prepared.context_chars<=2600);assert.equal(new Set(prepared.profiles[role].evidence.map(e=>e.session_id)).size,3);assert.equal(prepared.profiles[other].evidence.length,0);
    const hypotheses=[{label:'在出行准备上偏向事先规划',description:'只在出行筹备情境出现，仍需本人确认',evidence_ids:prepared.profiles[role].evidence.map(e=>e.message_id),counter_evidence_ids:[]}];
    await s.dispatch('apply-synthesis',{profiles:{[other]:emptyProfile(),[role]:{...emptyProfile(),personality_hypotheses:hypotheses}}});}
  const report=await s.dispatch('finalize-model',{});assert.equal(report.profiles.self.personality_hypotheses.length,1);assert.equal(report.profiles.partner.personality_hypotheses.length,1);assert.equal(report.semantic.synthesis.status,'complete');
  assert.equal(report.profiles.partner.behavior_patterns[0].independent_sessions,3);
});

test('historical lower-confidence evidence survives as counterevidence after a newer preference reversal',async()=>{
  const s=await session([{sender:'对方',timestamp:'2026-10-01 18:00',text:'我以前喜欢香薰。'},{sender:'我',timestamp:'2026-10-01 18:01',text:'那现在呢'},{sender:'对方',timestamp:'2026-11-01 18:00',text:'我现在不喜欢香薰。'},{sender:'我',timestamp:'2026-11-01 18:01',text:'记住了'}]);let cursor=0;
  while(true){const p=await s.dispatch('next-model-batch',{...request,cursor});if(p.done)break;const m=p.messages.find(m=>m.role==='partner');await s.dispatch('apply-model-observations',{batch_id:p.batch_id,events:[event(m,cursor?'avoid':'like','香薰',{stance:cursor?'explicit':'historical'})]});cursor=p.next_cursor;}
  const r=await s.dispatch('finalize-model',{}),p=r.profiles.partner.preferences.find(p=>p.kind==='avoid');assert.equal(p.status,'changed');assert.ok(p.counter_evidence.some(e=>e.quote==='我以前喜欢香薰。'));
  const exported=await s.dispatch('export',{format:'md'});assert.match(exported.content,/事件与情境/);assert.match(exported.content,/我以前喜欢香薰/);assert.match(exported.content,/反证/);
});

test('private celebration and no-surprise events affect delivery from the recipient own words',async()=>{
  const s=await session(rows(['生日怎么安排？','不要在餐厅给我唱生日歌，我更想和你两个人安静地过。','还有需要注意的吗？','不要惊喜，提前告诉我具体安排。'])),p=await s.dispatch('next-model-batch',request);
  await s.dispatch('apply-model-observations',{batch_id:p.batch_id,events:[event(p.messages[1],'style','私下庆祝'),event(p.messages[3],'style','提前商量')]});await s.dispatch('finalize-model',{});
  const {gifts}=await s.dispatch('recommend',{gift:{occasion:'生日',recipient:'partner',budget:300}});assert.ok(gifts.delivery_advice.some(a=>a.includes('私下')));assert.ok(gifts.delivery_advice.some(a=>a.includes('商量')));
});

test('role synthesis totals survive an empty role and failed role states survive the other role completing',async()=>{
  const s=await session(rows(['我想买磨豆机。','你好。'])),packet=await s.dispatch('next-model-batch',request);
  await s.dispatch('apply-model-observations',{batch_id:packet.batch_id,events:[event(packet.messages[0],'want','磨豆机')]});
  const own=await s.dispatch('prepare-synthesis',{role:'self',max_chars:2600});assert.ok(own.evidence_count>0);
  await s.dispatch('apply-synthesis',{profiles:{self:emptyProfile(),partner:emptyProfile()}});
  const other=await s.dispatch('prepare-synthesis',{role:'partner',max_chars:2600});assert.equal(other.available,false);
  let report=await s.dispatch('finalize-model',{});assert.equal(report.semantic.synthesis.evidence_count,own.evidence_count);
  assert.equal(report.semantic.synthesis.roles.self.status,'complete');assert.equal(report.semantic.synthesis.roles.partner.status,'no_evidence');assert.equal(report.semantic.synthesis.status,'complete');

  const interrupted=await session(rows(['我想买磨豆机。','我想买茶杯。'])),p=await interrupted.dispatch('next-model-batch',request);
  await interrupted.dispatch('apply-model-observations',{batch_id:p.batch_id,events:[event(p.messages[0],'want','磨豆机'),event(p.messages[1],'want','茶杯')]});
  const first=await interrupted.dispatch('prepare-synthesis',{role:'self',max_chars:2600});
  report=await interrupted.dispatch('finalize-model',{interrupted:true});assert.equal(report.semantic.synthesis.roles.self.status,'failed');
  const second=await interrupted.dispatch('prepare-synthesis',{role:'partner',max_chars:2600});
  await interrupted.dispatch('apply-synthesis',{profiles:{self:emptyProfile(),partner:emptyProfile()}});
  report=await interrupted.dispatch('finalize-model',{});assert.equal(report.semantic.synthesis.roles.self.status,'failed');assert.equal(report.semantic.synthesis.roles.partner.status,'complete');
  assert.equal(report.semantic.synthesis.status,'partial');assert.equal(report.semantic.synthesis.evidence_count,first.evidence_count+second.evidence_count);
});
