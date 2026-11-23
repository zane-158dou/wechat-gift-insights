/* Fictional semantic safety regressions; these do not measure real LLM accuracy. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {AnalysisSession,extractObservations,analyzeConversation,normalizeRecords,parseRecords,reviewReport,recommendForReport,reportMarkdown,validateObservations} from '../hosted/core.mjs';

async function report(text){const p=parseRecords(text,'txt');return analyzeConversation(await normalizeRecords(p.records,p.format));}
const gift={occasion:'生日',recipient:'partner',budget:300};
const prefKinds=['want','like','owns','avoid'];

test('compound abstract arrangements are not owned gift objects',()=>{
  for(const text of ['我已经有春游计划了','我已经有会议安排了','我想要学习机会','我已经有答题方法了']){
    assert.deepEqual([...extractObservations({id:'fictional',role:'partner',text})].filter(o=>prefKinds.includes(o.kind)),[],text);
  }
  assert.ok([...extractObservations({id:'fictional',role:'partner',text:'我已经有旅行水杯了'})].some(o=>o.kind==='owns'&&o.label==='旅行水杯'));
});

test('rule expression cues remain candidates and never supply unconfirmed celebration advice',async()=>{
  const r=await report('我: 生日怎么安排？\n对方: 我朋友不想公开庆祝，我只是转述。\n我: 收到了');
  for(const group of Object.values(r.profiles.partner.expressions))for(const e of Object.values(group)){
    assert.equal(e.level,'inferred');assert.equal(e.source,'rules');
  }
  assert.equal(r.relationship_context.celebration_style.length,0);
  assert.ok(r.questions.some(q=>q.id==='celebration_partner'));
  const g=recommendForReport(r,gift).gifts;
  assert.equal(g.delivery_style_evidence.length,0);
  assert.ok(!g.delivery_advice.some(a=>/说过的|优先考虑私下/.test(a)));
  const confirmed=recommendForReport(r,{...gift,answers:{celebration_partner:'私下送'}}).gifts;
  assert.ok(confirmed.delivery_advice.some(a=>a.includes('根据你补充的庆祝偏好')));
});

test('historical rule candidates do not become current holds or current confirmation questions',async()=>{
  const r=await report('我: 最近有想买的吗\n对方: 我以前有了旅行水杯。\n对方: 不过我以前不喜欢浓香香薰。\n对方: 我以前喜欢手冲咖啡。');
  assert.ok(r.profiles.partner.preferences.every(p=>p.status==='historical'));
  assert.equal(r.profiles.partner.unresolved_constraints.length,0);
  assert.ok(!r.questions.some(q=>q.id.startsWith('confirm_')||q.id.startsWith('resolve_')));
  const confirmed=reviewReport(r,[{role:'partner',kind:'want',label:'旅行水杯',action:'add'}]);
  assert.ok(!recommendForReport(confirmed,gift).gifts.excluded_terms.includes('旅行水杯'));
});

test('export distinguishes rule candidates, model inferences, and user confirmation',async()=>{
  const r=await report('我: 最近有什么想买\n对方: 我想买旅行水杯。');
  const markdown=reportMarkdown(r);
  assert.match(markdown,/规则候选.*待确认/);assert.doesNotMatch(markdown,/模型推测/);
  const reviewed=reviewReport(r,[{role:'partner',kind:'want',label:'旅行水杯',action:'add'}]);
  const p=reviewed.profiles.partner.preferences[0];assert.equal(p.source,'user');assert.equal(p.evidence[0].source,'rules');
  assert.match(reportMarkdown(reviewed),/用户已确认/);
});

test('legacy validated LLM observations preserve their model origin',async()=>{
  const text='我想买旅行水杯',conv={messages:[{id:'m1',role:'partner',text,source_row:1,timestamp:null}],source_format:'txt',characters:text.length};
  const validated=validateObservations([{kind:'want',label:'旅行水杯',quote:text,message_id:'m1'}],[{id:'m1',role:'partner',text}],conv);
  assert.equal(validated.observations[0].source,'model');
  const r=await analyzeConversation(conv,{modelObservations:validated.observations});
  assert.equal(r.profiles.partner.preferences[0].source,'model');
});

test('many unresolved items cannot hide the recipient celebration followup',async()=>{
  const r=await report('我: 最近整理东西了吗\n'+Array.from({length:20},(_,i)=>'对方: 我已经有旅行配件'+i).join('\n')+'\n'+Array.from({length:5},(_,i)=>'对方: 我想买旅行饰品'+i).join('\n'));
  assert.ok(r.questions.length<=12);assert.ok(r.questions.some(q=>q.id==='celebration_partner'));
  assert.ok(r.questions.some(q=>q.id.startsWith('resolve_partner_')));
  assert.equal(recommendForReport(r,gift).gifts.exclusion_count,20);
});

test('model style events cannot promote questions, quotations or third-party statements into advice',async()=>{
  for(const text of ['你是不是不想公开庆祝？','我姐姐不喜欢惊喜，我在说她。','他写道“不要惊喜，提前告诉我”。']){
    const s=new AnalysisSession();await s.dispatch('inspect',{format:'json',text:JSON.stringify([{sender:'我',text:'你怎么想'},{sender:'对方',text}])});await s.dispatch('import',{});await s.dispatch('analyze');
    const packet=await s.dispatch('next-model-batch',{pipeline:'events-v2',selection:'all'}),m=packet.messages[1];
    await s.dispatch('apply-model-observations',{batch_id:packet.batch_id,events:[{role:'partner',kind:'style',label:'提前商量',context:'谈论庆祝方式',behavior:'描述庆祝安排',outcome:'',stance:'explicit',evidence:[{message_id:m.id,quote:m.text}],counter_evidence:[]}]});
    const r=await s.dispatch('finalize-model',{});assert.equal(r.profiles.partner.events[0].level,'inferred',text);
    const exported=await s.dispatch('export',{format:'md'});assert.match(exported.content,/模型原始立场 explicit；核对后状态：模型推测，待确认/);assert.doesNotMatch(exported.content,/本人明确表达/);
    const {gifts}=await s.dispatch('recommend',{gift});assert.equal(gifts.delivery_style_evidence.length,0,text);
  }
});

test('an own style sentence does not lend its credibility to a neighbouring third-party sentence',async()=>{
  const s=new AnalysisSession();await s.dispatch('inspect',{format:'json',text:JSON.stringify([{sender:'我',text:'你怎么想'},{sender:'对方',text:'我想私下庆祝。我姐姐不喜欢惊喜。'}])});await s.dispatch('import',{});await s.dispatch('analyze');
  const packet=await s.dispatch('next-model-batch',{pipeline:'events-v2',selection:'all'}),m=packet.messages[1];
  await s.dispatch('apply-model-observations',{batch_id:packet.batch_id,events:[{role:'partner',kind:'style',label:'私下庆祝',context:'讨论生日',behavior:'希望私下庆祝',outcome:'',stance:'explicit',evidence:[{message_id:m.id,quote:m.text}],counter_evidence:[]}]});
  await s.dispatch('finalize-model',{});const {gifts}=await s.dispatch('recommend',{gift});
  assert.deepEqual(gifts.delivery_style_evidence.map(e=>e.quote),['我想私下庆祝。']);
  assert.ok(gifts.delivery_advice.some(a=>a.includes('私下')));assert.ok(!gifts.delivery_advice.some(a=>a.includes('商量具体安排')));
});
