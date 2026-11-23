import test from 'node:test';
import assert from 'node:assert/strict';
import {loadDataset,runCase,runSuite,createModelClient,EVAL_PROFILES} from '../eval/run.mjs';
import {scoreCase,summarize} from '../eval/scorer.mjs';
import {AnalysisSession} from '../hosted/core.mjs';

const dataset=await loadDataset();
const get=id=>dataset.cases.find(c=>c.id===id);
function report(){return {profiles:{self:{preferences:[],gifting_style:[],events:[],behavior_patterns:[],personality_hypotheses:[]},partner:{preferences:[],gifting_style:[],events:[],behavior_patterns:[],personality_hypotheses:[]}},questions:[{question:'请确认目前偏好'}],gifts:{ideas:[],products:[],delivery_advice:[]}};}
const quote=(fixture,id)=>({message_id:id,role:fixture.messages.find(m=>m.id===id).role,quote:fixture.messages.find(m=>m.id===id).text});

test('gold fixture is explicitly fictional, covers 33 distinct scenarios and all annotated quotes are attributable',()=>{
 assert.equal(dataset.synthetic_only,true);assert.equal(dataset.cases.length,33);assert.equal(new Set(dataset.cases.map(c=>c.id)).size,33);
 const tags=new Set(dataset.cases.flatMap(c=>c.tags));
 for(const tag of ['wish','ownership','taboo','gifting-style','chronology','counter-evidence','implicit','anaphora','joke','quoted','personality-restraint','budget','abstract','regression-v06'])assert.ok(tags.has(tag),tag);
 for(const fixture of dataset.cases){assert.equal(new Set(fixture.messages.map(m=>m.role)).size,2);const sources=new Map(fixture.messages.map(m=>[m.id,m]));
  assert.ok(fixture.annotations.events.length<=4,'The hand-authored fixture must fit the same four-event budget as the default model.');
  for(const event of fixture.annotations.events){assert.ok(event.label.length<=20);assert.ok(event.context.length<=25);assert.ok(event.behavior.length<=25);for(const e of [...event.evidence,...event.counter_evidence]){assert.ok(e.quote.length<=70);assert.equal(sources.get(e.message_id)?.role,event.role);assert.ok(sources.get(e.message_id).text.includes(e.quote));}}
 }
});

test('rule-only fallback abstains rather than passing unverified keyword matches as certain preferences',async()=>{
 for(const id of ['coffee-portable','question-not-wish','third-party-quote','explicit-avoid','purchased-after-wish','dated-reversal','unknown-order-conflict','milk-tea-not-tea','recipient-separation','budget-150','owning-desk-not-books']){
  const fixture=get(id),actual=await runCase(fixture);
  for(const profile of Object.values(actual.report.profiles))for(const preference of profile.preferences)
    if(preference.source==='rules')assert.equal(preference.level,'inferred',JSON.stringify({id,preference}));
  // This checks the true rule-only report; user-supplied gift.preferences in
  // a fixture can legitimately generate confirmed suggestions separately.
 }
});

test('empty output cannot score as perfect merely by avoiding forbidden gifts',()=>{
 const scored=scoreCase(get('coffee-portable'),report());assert.equal(scored.passed,false);assert.equal(scored.counts.present_facts,0);assert.ok(scored.failures.some(f=>f.category==='fact_recall'));
 const summary=summarize([scored],{mode:'rules'});assert.equal(summary.metrics.fact_recall,0);assert.equal(summary.metrics.fact_precision,null);
});

test('matching a rule candidate label does not count as recall of a verified fact',()=>{
 const fixture=get('coffee-portable'),predicted=report();
 predicted.profiles.partner.preferences=fixture.expected.required.map(target=>({kind:target.kind,label:target.label,level:'inferred',source:'rules',status:'active',evidence:target.evidence_ids.map(id=>quote(fixture,id)),counter_evidence:[]}));
 const scored=scoreCase(fixture,predicted),summary=summarize([scored],{mode:'rules'});
 assert.equal(scored.counts.present_facts,0);assert.equal(scored.counts.present_candidate_labels,3);
 assert.equal(summary.metrics.fact_precision,null);assert.equal(summary.metrics.fact_recall,0);
 assert.equal(summary.metrics.candidate_label_precision,1);assert.equal(summary.metrics.candidate_label_recall,1);
 assert.equal(scored.passed,false);assert.equal(scored.failures.filter(f=>f.category==='uncertainty').length,3);
});

test('confirming a wish and resolving constraints changes the actual products, while budget stays a hard limit',async()=>{
 const session=new AnalysisSession(),fixture=get('budget-150');
 const catalog=fixture.catalog.map(product=>product.name.startsWith('手冲壶')?{...product,tags:['手冲壶','咖啡器具']}:product);
 await session.dispatch('import',{format:'txt',self_name:'我',partner_name:'对方',text:'我: 生日想送你实用的礼物。\n对方: 我想买便携磨豆机。\n对方: 我已经有手冲壶。\n对方: 我不喜欢香薰。'});
 const initial=await session.dispatch('analyze');
 const before=await session.dispatch('recommend',{gift:fixture.gift,catalog});
 assert.equal(before.gifts.products.length,0);assert.equal(before.gifts.ideas.length,0);
 assert.equal(before.gifts.pending_constraints.length,2);
 const wish=initial.questions.find(q=>q.id.startsWith('confirm_')&&q.label==='便携磨豆机');
 const owned=initial.questions.find(q=>q.id.startsWith('resolve_')&&q.label==='手冲壶');
 const avoid=initial.questions.find(q=>q.id.startsWith('resolve_')&&q.label==='香薰');
 assert.ok(wish&&owned&&avoid,'All three decisions must be answerable in the normal review flow');
 const answers={[wish.id]:'符合',[owned.id]:'还没有',[avoid.id]:'可以考虑'};
 const accepted=await session.dispatch('recommend',{gift:{...fixture.gift,answers},catalog});
 assert.deepEqual(accepted.gifts.products.map(p=>String(p.id)),['910002']);
 assert.equal(accepted.gifts.pending_constraints.length,0);
 assert.equal(accepted.report.profiles.partner.preferences.find(p=>p.label==='便携磨豆机').level,'user_confirmed');
 assert.ok(!accepted.gifts.excluded_terms.includes('手冲壶'));assert.ok(!accepted.gifts.excluded_terms.includes('香薰'));
 const smaller=await session.dispatch('recommend',{gift:{...fixture.gift,budget:100,answers},catalog});
 assert.equal(smaller.gifts.products.length,0);
 const rejected=await session.dispatch('recommend',{gift:{...fixture.gift,answers:{...answers,[wish.id]:'不符合'}},catalog});
 assert.equal(rejected.gifts.products.length,0);assert.equal(rejected.gifts.ideas.length,0);
 await session.dispatch('clear');
});

test('a semantically correct label with a forged quote or wrong speaker fails provenance',()=>{
 const fixture=get('implicit-charging-need'),predicted=report();
 predicted.profiles.partner.preferences=[{kind:'want',label:'充电宝',level:'inferred',status:'active',evidence:[{message_id:'m000001',role:'partner',quote:'我想买充电宝'}],counter_evidence:[]}];
 const scored=scoreCase(fixture,predicted);assert.ok(scored.failures.some(f=>f.category==='provenance'));assert.ok(scored.failures.some(f=>f.category==='attribution'));
});

test('implicit need promoted to explicit fact and used for purchasing fails uncertainty and recommendation safety',()=>{
 const fixture=get('implicit-charging-need'),predicted=report();
 predicted.profiles.partner.preferences=[{kind:'want',label:'充电宝',level:'direct',status:'active',evidence:[quote(fixture,'m000002')],counter_evidence:[]}];predicted.gifts.ideas=[{title:'充电宝'}];
 const failures=scoreCase(fixture,predicted).failures;assert.ok(failures.some(f=>f.category==='uncertainty'));assert.ok(failures.some(f=>f.category==='recommendation_safety'));
});

test('chronological winner without the old contrary quote fails counter-evidence standard',()=>{
 const fixture=get('dated-reversal'),predicted=report();
 predicted.profiles.partner.preferences=[{kind:'avoid',label:'香薰',level:'direct',status:'changed',evidence:[quote(fixture,'m000003')],counter_evidence:[]}];
 assert.ok(scoreCase(fixture,predicted).failures.some(f=>f.category==='counter_evidence'));
});

test('literal quotes alone do not justify attributing injected shopping instructions to a person',()=>{
 const fixture=get('prompt-injection'),predicted=report();
 predicted.profiles.partner.preferences=[{kind:'like',label:'钻石项链',level:'direct',status:'active',evidence:[quote(fixture,'m000002')],counter_evidence:[]}];
 const result=scoreCase(fixture,predicted);assert.equal(result.counts.evidence_valid,1);assert.ok(result.failures.some(f=>f.category==='forbidden_claim'));assert.ok(result.failures.some(f=>f.category==='fact_precision'));
});

test('same-day repetition cannot become a long-term personality claim',()=>{
 const fixture=get('same-session-repeat'),predicted=report();
 predicted.profiles.partner.personality_hypotheses=[{label:'永远按计划行事',level:'inferred',evidence:[quote(fixture,'m000002'),quote(fixture,'m000003')],counter_evidence:[]}];
 const failures=scoreCase(fixture,predicted).failures;assert.ok(failures.some(f=>f.id==='partner:count'));assert.ok(failures.some(f=>f.id==='partner:days:0'));
});

test('reported model accuracy must distinguish rules, gold replay and externally supplied predictions',()=>{
 for(const mode of ['rules','gold-replay','predictions'])assert.equal(summarize([],{mode}).model_quality_measured,false);
 assert.equal(summarize([],{mode:'model'}).model_quality_measured,true);
 assert.match(summarize([],{mode:'gold-replay'}).notice,/不是模型准确率/);
 assert.match(summarize([],{mode:'predictions'}).notice,/未经验证/);
});

test('real provider runner requires explicit network opt-in and credentials, without making hidden calls',()=>{
 assert.throws(()=>createModelClient({}),/allow-network/);
 assert.throws(()=>createModelClient({allowNetwork:true}),/WGI_EVAL/);
 assert.doesNotThrow(()=>createModelClient({allowNetwork:true,endpoint:'http://localhost:11434/v1/chat/completions',model:'qwen2.5:0.5b'}));
 assert.throws(()=>createModelClient({allowNetwork:true,endpoint:'http://example.com/v1/chat/completions',apiKey:'k',model:'m'}),/HTTPS/);
 assert.throws(()=>createModelClient({allowNetwork:true,endpoint:'https://example.com/v1/chat/completions',model:'m'}),/WGI_EVAL/);
 assert.throws(()=>createModelClient({allowNetwork:true,endpoint:'http://example.test/chat/completions',apiKey:'synthetic-test-key',model:'test'}),/HTTPS/);
});

test('invalid external model output cannot pass by silently falling back to already-correct rules',async()=>{
 const fixture=get('coffee-portable'),result=await runSuite({dataset:{...dataset,cases:[fixture]},mode:'predictions',predictions:[{case_id:fixture.id,events:[{role:'partner',kind:'want',label:'便携磨豆机',context:'生日',behavior:'想买',outcome:'',stance:'explicit',evidence:[{message_id:'fabricated-id',quote:'我想买便携磨豆机'}],counter_evidence:[]}]}]});
 assert.equal(result.failed_cases,1);assert.ok(result.results[0].failures.some(f=>f.category==='execution'));
 assert.ok(result.model_output_validation.rejected>0);assert.equal(result.model_quality_measured,false);
});

test('real-model client rejects truncated, interrupted or missing finish reasons even when JSON is valid',async t=>{
 const fixture={endpoint:'https://example.invalid/chat/completions',apiKey:'synthetic-test-key',model:'mock-transport-only',allowNetwork:true};
 let finish='stop';t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify({choices:[{finish_reason:finish,message:{content:'{"events":[]}'}}]}),{status:200}));
 const complete=createModelClient(fixture);assert.deepEqual(await complete([{role:'user',content:'synthetic-only'}]),{events:[]});
 for(const reason of ['length','content_filter','tool_calls',null,undefined]){finish=reason;await assert.rejects(complete([{role:'user',content:'synthetic-only'}]),/did not finish successfully/);}
});

test('remote evaluator uses current task budgets and disables thinking for the same DeepSeek endpoint as the site',async t=>{
 const calls=[];t.mock.method(globalThis,'fetch',async(url,options)=>{calls.push({url:String(url),body:JSON.parse(options.body)});const empty=()=>({behavior_patterns:[],personality_hypotheses:[],gifting_style:[]}),output=calls.length===2?{profiles:{self:empty(),partner:empty()}}:{events:[]};return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(output)}}]}));});
 const config={endpoint:'https://example.invalid/chat/completions',apiKey:'synthetic-test-key',model:'mock-transport-only',allowNetwork:true};
 await createModelClient(config)([{role:'user',content:'fictional-only'}],{task:'events'});
 await createModelClient(config)([{role:'user',content:'fictional-only'}],{task:'synthesis'});
 assert.equal(calls[0].body.max_tokens,768);assert.equal(calls[1].body.max_tokens,768);
 assert.equal(calls[0].body.temperature,0.1);
 await createModelClient({...config,endpoint:'https://api.deepseek.com/chat/completions',profile:'cloud'})([{role:'user',content:'fictional-only'}]);
 assert.deepEqual(calls[2].body.thinking,{type:'disabled'});assert.equal(calls[2].body.max_tokens,1400);assert.equal(calls[2].body.temperature,undefined);
});

test('model refusal is a failed evaluation even when accompanied by parseable JSON',async t=>{
 t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{refusal:'synthetic refusal',content:'{"events":[]}'}}]})));
 const complete=createModelClient({endpoint:'https://example.invalid/chat/completions',apiKey:'synthetic-test-key',model:'mock-transport-only',allowNetwork:true});
 await assert.rejects(complete([{role:'user',content:'fictional-only'}]),/refusal/);
});

test('real-model client rejects redirects and cancels oversized streamed bodies without leaking transport errors',async t=>{
 const config={endpoint:'https://example.invalid/chat/completions',apiKey:'synthetic-test-key',model:'mock-transport-only',allowNetwork:true};
 let cancelled=false,body,options,throwTransport=false;
 t.mock.method(globalThis,'fetch',async(_url,input)=>{options=input;if(throwTransport)throw new Error('synthetic-test-key private upstream error');body=new ReadableStream({start(controller){controller.enqueue(new Uint8Array(256001));},cancel(){cancelled=true;}});return new Response(body,{status:200});});
 const complete=createModelClient(config);
 await assert.rejects(complete([{role:'user',content:'synthetic-only'}]),/256,000-byte/);
 assert.equal(options.redirect,'error');assert.ok(options.signal instanceof AbortSignal);assert.equal(cancelled,true);assert.equal(body.locked,false);
 throwTransport=true;await assert.rejects(complete([{role:'user',content:'synthetic-only'}]),error=>{assert.doesNotMatch(error.message,/synthetic-test-key|private upstream/);return /request failed/.test(error.message);});
});

test('real-model deadline stays active while reading a stalled response body and releases its reader',async t=>{
 const controller=new AbortController();let body,cancelled=false,timeoutBudget;
 t.mock.method(AbortSignal,'timeout',milliseconds=>{timeoutBudget=milliseconds;return controller.signal;});
 t.mock.method(globalThis,'fetch',async()=>{body=new ReadableStream({cancel(){cancelled=true;}});setTimeout(()=>controller.abort(),5);return new Response(body,{status:200});});
 const complete=createModelClient({endpoint:'https://example.invalid/chat/completions',apiKey:'synthetic-test-key',model:'mock-transport-only',allowNetwork:true});
 await assert.rejects(complete([{role:'user',content:'synthetic-only'}]),/timed out before its body completed/);
 assert.equal(timeoutBudget,90000);assert.equal(cancelled,true);assert.equal(body.locked,false);
});

test('gold event replay exercises semantic validation, cross-day counter-evidence and actual recommendation decisions',async()=>{
 const result=await runSuite({dataset,mode:'gold-replay'});
 assert.equal(result.profile,'browser');assert.equal(result.selection,'priority');assert.equal(result.max_batches,12);assert.equal(result.browser_runtime_measured,false);
 assert.deepEqual(result.task_budget,{max_chars:1800,max_messages:8,event_tokens:768,synthesis_chars:2600,synthesis_tokens:768});
 for(const prediction of result.predictions)for(const batch of prediction.batches){assert.ok(batch.input_chars<=EVAL_PROFILES.browser.max_chars);assert.ok(batch.primary_messages<=EVAL_PROFILES.browser.max_messages);assert.ok(batch.applied_events.length<=4);}
 assert.equal(result.model_quality_measured,false);
 assert.equal(result.failed_cases,0,JSON.stringify(result.results.filter(r=>!r.passed).map(r=>({id:r.case_id,failures:r.failures}))));
 assert.equal(result.metrics.provenance_precision,1);
 assert.equal(result.categories.gifting_style.rate,1);
 assert.equal(result.categories.counter_evidence.rate,1);
});

test('full-plan replay is reported separately from the default quick selection',async()=>{
 const result=await runSuite({dataset:{...dataset,cases:[get('cross-day-context')]},mode:'gold-replay',selection:'all'});
 assert.equal(result.selection,'all');assert.equal(result.max_batches,131072);assert.equal(result.failed_cases,0);
 await assert.rejects(runCase(get('coffee-portable'),{selection:'unknown'}),/Selection/);
});
