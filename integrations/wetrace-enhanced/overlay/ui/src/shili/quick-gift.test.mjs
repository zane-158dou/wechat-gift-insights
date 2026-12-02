import test from 'node:test';
import assert from 'node:assert/strict';
import {CALL_LIMIT,ROW_LIMIT,planQuickGift,portraitGiftClues,recentGiftClues} from './quick-gift.mjs';

const quote='我喜欢手冲咖啡';
const clue={kind:'like',label:'手冲咖啡',quote};
const fields={recipient:'阿竹',budget:'110.25',owned:'',avoid:'',occasion:'',occasionDetail:'',style:'',intent:'',arrival:'',input:{type:'manual',wish:'手冲咖啡'}};
const row=(id,content,extra={})=>({source_row:id,content,created_at:'2026-07-11T08:00:00+08:00',role:id%2?'user':'assistant',sender_id:id%2?'secretSelf':'secretPeer',...extra});
const packet=(...messages)=>({blob_type:'chat',blob_data:{messages}});
const claim={side:1,category:'like',statement:'对方喜欢手冲咖啡',gift_label:'手冲咖啡',basis:'explicit',confidence:'high',status:'current',evidence:[{id:30,quote}]};
const sample={peer:'secretPeer',model:'mock',from:'2026-07-06T00:00:00+08:00',to:'2026-07-13T00:00:00+08:00'};
function answer(input){return input.claims ? {verdicts:input.claims.map(c=>({claim_id:c.claim_id,verdict:'supported',reason:'有原文',statement_actor:1,evidence_actor:1,statement_target:null,evidence_target:null}))} : {claims:input.phase==='extract'?[claim]:[]};}

test('manual wish needs recipient, concrete wish and valid budget and returns local directions only',()=>{
  const plan=planQuickGift(fields);
  assert.ok(plan.ideas.length);assert.deepEqual(Object.keys(plan.ideas[0]),['title','reason']);
  assert.equal(plan.source,'manual');assert.equal(plan.occasion,'');assert.equal(plan.budget,110.25);
  assert.throws(()=>planQuickGift({...fields,recipient:' '}),/收礼人/);
  for(const budget of ['','0','-1','0.123','1000001']) assert.throws(()=>planQuickGift({...fields,budget}),/预算/);
  assert.throws(()=>planQuickGift({...fields,input:{type:'manual',wish:' · '}}),/愿望/);
});

test('owned and avoid stay separate; broad exclusions block all without inventing a substitute',()=>{
  const result=planQuickGift({...fields,owned:'手冲壶、手冲壶',avoid:' 咖啡；'});
  assert.deepEqual(result.owned,['手冲壶']);assert.deepEqual(result.avoid,['咖啡']);
  assert.ok(result.allBlocked);assert.deepEqual(result.ideas,[]);
  const exact=planQuickGift({...fields,input:{type:'manual',wish:'定制琥珀棋子'},owned:'定制琥珀棋子'});
  assert.ok(exact.allBlocked);assert.deepEqual(exact.ideas,[]);
  const partial=planQuickGift({...fields,owned:'滤杯'});
  assert.ok(partial.ideas.length);assert.ok(partial.ideas.every(i=>!i.title.includes('滤杯')));
});

test('occasion details are conditional; style and arrival only carry the user’s planning notes',()=>{
  const input={...fields,occasionDetail:'中秋',style:'低调',intent:'致谢',arrival:'2026-09-25'};
  const plan=planQuickGift({...input,occasion:'holiday'});
  assert.equal(plan.occasion,'节日 · 中秋');assert.equal(plan.arrival,'2026-09-25');
  assert.equal(plan.style,'低调');assert.equal(plan.intent,'致谢');
  assert.equal(planQuickGift({...input,occasion:'thanks'}).occasion,'答谢');
  assert.equal(planQuickGift({...input,occasion:'other'}).occasion,'其他 · 中秋');
  assert.deepEqual(plan.ideas,planQuickGift(fields).ideas);
});

test('portrait directions ignore personality, unclear and other-person data, and require a confirmation',()=>{
  const portrait={mode:'model',data:{people:[{candidates:[{...clue,label:'自己'}]},{candidates:[clue,{...clue,kind:'personality'},{...clue,quote:''},{...clue,status:'conflicted'},{...clue,kind:'owns'}]}]}};
  assert.deepEqual(portraitGiftClues(portrait,'partner'),[clue]);
  const offline={mode:'offline',data:{preferences:[{...clue,side:'partner',status:'active'}],report:{profiles:{partner:{preferences:[{...clue,evidence:[{quote}],level:'inferred'}]}}}}};
  assert.deepEqual(portraitGiftClues(offline,'partner'),[]);
  offline.data.report.profiles.partner.preferences[0].level='direct';
  assert.deepEqual(portraitGiftClues(offline,'partner'),[clue]);
  const input={type:'portrait',clue,confirmed:false};
  assert.throws(()=>planQuickGift({...fields,input}),/确认/);
  assert.throws(()=>planQuickGift({...fields,input:{...input,confirmed:true,clue:{...clue,kind:'personality'}}}),/确认/);
  const result=planQuickGift({...fields,input:{...input,confirmed:true}});
  assert.equal(result.source,'portrait');assert.equal(result.quote,quote);assert.ok(result.ideas.length);
  const unknown=planQuickGift({...fields,input:{...input,confirmed:true,clue:{...clue,label:'不确定细节的抽象兴趣'}}});
  assert.deepEqual(unknown.ideas,[]);assert.equal(unknown.allBlocked,false);
});

test('recent mode supplies only the bounded date/window/text sample and returns audited quotes',async()=>{
  const rows=Array.from({length:29},(_,i)=>row(i+1,'今天不错'));
  rows.push(row(30,quote,{quotedContent:'secretReply'}),row(31,'D:\\secret path\\file'),row(32,'secretSelf 的消息'),row(33,'secretVoice',{voice_transcript:true}),row(34,'secret'.repeat(50)),row(35,'secretOld',{created_at:'2026-07-01T08:00:00+08:00'}),row(36,'secretUndated',{created_at:''}),row(37,'secretTyped',{type:'image'}));
  const counts=[];
  const result=await recentGiftClues(packet(...rows),{...sample,onCall:n=>counts.push(n),request:async({messages})=>{
    assert.doesNotMatch(messages[1].content,/secret|quotedContent/);
    const input=JSON.parse(messages[1].content);
    if(input.phase==='extract'){assert.ok(input.rows.length<=ROW_LIMIT);assert.ok(input.rows.every(r=>r.id>16));}
    return answer(input);
  }});
  assert.deepEqual(counts,[1,2,3]);assert.deepEqual(result.clues,[clue]);
  assert.throws(()=>planQuickGift({...fields,input:{type:'recent',clue,confirmed:false}}),/确认/);
  assert.ok(planQuickGift({...fields,input:{type:'recent',clue,confirmed:true}}).ideas.length);
});

test('group, invalid date scope, wrong owner outside sample and cancellation cause no provider requests',async()=>{
  let calls=0;const request=async()=>{calls++;return {claims:[]};};
  const rows=[row(29,'今天不错'),row(30,quote)];
  await assert.rejects(recentGiftClues(packet(...rows),{...sample,peer:'peer@chatroom',request}),/双人/);
  await assert.rejects(recentGiftClues(packet(...rows),{...sample,from:'2020-01-01',request}),/范围无效/);
  await assert.rejects(recentGiftClues(packet(...rows,row(100,'x'.repeat(300),{sender_id:'wrong'})),{...sample,request}),/账号/);
  await assert.rejects(recentGiftClues(packet(...rows),{...sample,signal:AbortSignal.abort(),request}),{name:'AbortError'});
  const result=await recentGiftClues(packet(row(30,quote)),{...sample,request});
  assert.match(result.message,/手填愿望/);assert.deepEqual(result.clues,[]);assert.equal(calls,0);
});

test('retries consume the request cap even with no callback; incomplete work does not leak clues',async()=>{
  let calls=0;
  await assert.rejects(recentGiftClues(packet(row(29,'今天不错'),row(30,quote)),{...sample,request:async({messages})=>{
    calls++;const input=JSON.parse(messages[1].content);
    if(calls===2)return {verdicts:input.claims.map(c=>({claim_id:c.claim_id,verdict:'supported',reason:'原文'}))};
    return answer(input);
  }}),/上限|复核/);
  assert.equal(calls,CALL_LIMIT);
});

test('small talk yields a manual fallback and no positive clues',async()=>{
  const result=await recentGiftClues(packet(row(1,'天气不错'),row(2,'是的')),{...sample,request:async()=>({claims:[]})});
  assert.deepEqual(result.clues,[]);assert.match(result.message,/样本不足.*手填愿望/);
});
