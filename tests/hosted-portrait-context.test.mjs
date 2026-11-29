import test from 'node:test';
import assert from 'node:assert/strict';
import {importChat} from '../hosted/public/chat-import.mjs';
import * as reportsModule from '../hosted/public/chat-reports.mjs';
import {buildPortraitContext} from '../hosted/public/portrait-context.mjs';
import {createApp} from '../hosted/server.mjs';

const options = {mode:'custom', provider:'openai', model:'test-model', api_key:'test-only-key', consent:true};
const memory = '据我回忆，5月2日那天末班车改点了。';
const row = (id, side, text, date = '2026-05-02T19:00:00+08:00') => ({id,side,text,date,eligible:true});
const concert = [
  row(1,0,'周六要不要一起去听室内乐？','2026-05-02T19:01:00+08:00'),
  row(2,0,'还是不去了？','2026-05-02T19:02:00+08:00'),
  {...row(3,1,'我去，刚才在查末班车。','2026-05-02T19:03:00+08:00'),serverId:'90071992547409931',replyToServerId:'90071992547409930'},
  row(4,0,'那约好周六七点见。','2026-05-02T19:04:00+08:00'),
  row(5,1,'好，七点见。','2026-05-02T19:05:00+08:00'),
  row(6,1,'这次室内乐我临时加班，最后没到现场。','2026-05-10T19:00:00+08:00'),
];
concert[1].serverId = '90071992547409930';
const parsed = {names:['Local Alice','Local Bob'], counts:[3,3], rows:concert};
const baseReports = parsed.names.map((name,side) => ({name,count:3,facts:side ? [] : [
  {id:1,date:concert[0].date,quote:concert[0].text,fact:'提议听室内乐',topic:'室内乐'},
]}));
const cite = message => ({id:message.id,quote:message.text});
const insight = (overrides = {}) => ({
  topic:'周六室内乐', scope:'one_event', stage:'did_not_occur',
  interpretation:'对方先确认愿意赴约，后来又说明因加班未到场。',
  uncertainty:'其他场次是否感兴趣还需更多记录。',
  evidence:[cite(concert[0]),cite(concert[2]),cite(concert[4])],
  counter_evidence:[cite(concert[5])], outcome_id:6,
  recollection_quote:'5月2日那天末班车改点了', ...overrides,
});

test('streaming WeChat import separates live reply text and keeps exact native IDs', async () => {
  const source = '{"username":"B","messages":['+
    '{"senderWxid":"A","type":1,"serverId":90071992547409930,"content":"还是不去了？"},'+
    '{"senderWxid":"B","type":244813135921,"serverId":90071992547409931,"content":"我去，刚才在查末班车。\\n↪ 还是不去了？","extra":{"replyText":"我去，刚才在查末班车。","quotedServerId":90071992547409930,"quotedContent":"还是不去了？"}}]}';
  const imported = await importChat(new Blob([source]));
  const reply = imported.rows[1];
  assert.equal(reply.text,'我去，刚才在查末班车。');
  assert.equal(reply.eligible,true);
  assert.equal(reply.serverId,'90071992547409931');
  assert.equal(reply.replyToServerId,'90071992547409930');
  assert.equal(reply.quotedContent,'还是不去了？');
  const roundTrip = await importChat(imported.standard);
  assert.deepEqual(roundTrip.rows,imported.rows);
});

test('plain messages retain their body and flattened native replies stay outside evidence', async () => {
  const imported = await importChat(new Blob([JSON.stringify([
    {role:'user',type:1,content:'我还在上班。',extra:{replyText:'我在现场。'}},
    {role:'assistant',type:244813135921,content:'混合正文 我到了',extra:{quotedContent:'我到了'}},
  ])]));
  assert.equal(imported.rows[0].text,'我还在上班。');
  assert.equal(imported.rows[1].eligible,false);
  assert.equal((await importChat(imported.standard)).rows[1].eligible,false);
});

test('two-sided report context follows explicit replies and finds a later change in plans', async t => {
  const calls = [];
  const app = createApp({fetchImpl:async (_,init) => {
    const {messages} = JSON.parse(init.body);
    const input = JSON.parse(messages[1].content);
    calls.push(input);
    assert.match(messages[0].content,/实际.*(?:成行|发生|行动)/u);
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({
      profiles:[{side:0,insights:[]},{side:1,insights:[insight()]}],
    })}}]});
  }});
  t.mock.method(globalThis,'fetch',(path,init)=>app.fetch(new Request(new URL(path,'https://demo.test'),init)));
  const result = await reportsModule.reviewReportContext(parsed,baseReports,{...options,recollection:memory});
  assert.equal(calls.length,1);
  assert.equal(calls[0].recollection,memory);
  assert.equal(JSON.stringify(calls[0]).includes('Local Bob'),false);
  const rows = calls[0].rows;
  assert.deepEqual(rows.map(x=>x.id),[1,2,3,4,5,6]);
  assert.equal(rows.find(x=>x.id===3).reply_to,2);
  assert.notEqual(rows[0].session,rows.at(-1).session);
  const point = result.profiles[1].insights[0];
  assert.equal(point.stage,'did_not_occur');
  assert.equal(point.evidence[1].serverId,'90071992547409931');
  assert.equal(point.counter_evidence[0].date,concert[5].date);
  assert.equal(point.recollection_quote,'5月2日那天末班车改点了');
  assert.equal(baseReports[0].facts[0].fact,'提议听室内乐');
});

test('the second search recovers a named event after a gap without forwarding unrelated history', () => {
  const earlier = {names:['A','B'],counts:[1,1],rows:concert.slice(0,5)};
  const unrelated = Array.from({length:84},(_,i)=>row(7+i,i%2,'普通聊天内容 '+i,'2026-05-08'));
  const later = row(91,1,'室内乐那场只剩后排座位。','2026-05-10');
  const {rows} = buildPortraitContext([later,...earlier.rows,...unrelated],baseReports);
  assert.deepEqual(rows.map(message=>message.id),[1,2,3,4,5,91]);
  assert.ok(rows.at(-1).session > rows[0].session);
});

test('a later mention is retrieved when an earlier mention has the same topic match', () => {
  const transcript = [
    row(1,0,'室内乐票已开售。','2026-05-01'),
    row(2,0,'室内乐要不要一起去？','2026-05-05'),
    row(3,1,'好。','2026-05-05'),
    row(4,1,'室内乐票已退。','2026-05-09'),
  ];
  const {rows} = buildPortraitContext(transcript,[]);
  assert.ok(rows.some(message=>message.id===4));
});

test('both people get a substantive anchor when one dominates the active conversations', () => {
  const focus = row(2,1,'我喜欢手冲咖啡，放假有空才慢慢冲。','2026-05-01');
  const noisy = Array.from({length:28},(_,i)=>{
    const date = new Date(Date.UTC(2026,4,10+i)).toISOString().slice(0,10);
    return [row(4+2*i,0,'后来我们临时改成一起去看另一家，最后没去。',date),row(5+2*i,1,'好',date)];
  }).flat();
  const {rows} = buildPortraitContext([row(1,0,'你要喝点什么？','2026-05-01'),focus,...noisy],[]);
  assert.ok(rows.some(message=>message.id===focus.id));
});

test('an undated turn does not prevent chronological review of a reverse-ordered export', () => {
  const input = [concert[5],row(7,0,'晚安',''),...concert.slice(0,5).reverse()];
  const {rows} = buildPortraitContext(input,baseReports);
  assert.deepEqual(rows.filter(message=>message.date).map(message=>message.id),[1,2,3,4,5,6]);
  assert.equal(rows.find(message=>message.id===3).reply_to,2);
});

test('preview text never replaces a missing explicitly referenced message', () => {
  const sameText = {...concert[1],side:1};
  const reply = {...concert[2],quotedContent:sameText.text,replyToServerId:'missing-original'};
  const {rows} = buildPortraitContext([concert[0],sameText,reply],baseReports);
  assert.equal(rows.find(message=>message.id===3).quote_preview,sameText.text);
  assert.equal(rows.find(message=>message.id===3).reply_to,undefined);
});

test('context endpoint validates citations, later evidence and the limits of a single conversation', async () => {
  const absence = row(7,1,'我不在现场。','2026-05-10');
  const rows = [...concert,absence].map((r,i)=>({id:r.id,side:r.side,date:r.date,text:r.text,session:i<5?1:2}));
  let point;
  const app = createApp({fetchImpl:async ()=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({
    profiles:[{side:0,insights:[]},{side:1,insights:[point]}],
  })}}]})});
  const request = consent => new Request('https://demo.test/api/models/report-context',{
    method:'POST',headers:{'content-type':'application/json','x-wgi-request':'1'},
    body:JSON.stringify({...options,tier:'pro',consent,remote_consent:true,rows,recollection:memory}),
  });
  assert.equal((await app.fetch(request(false))).status,403);
  for (const overrides of [
    {evidence:[{id:1,quote:'我已经到现场了'},cite(concert[2])]},
    {scope:'cross_date',stage:'none',counter_evidence:[],outcome_id:null},
    {stage:'occurred',outcome_id:5,counter_evidence:[]},
    {stage:'occurred',outcome_id:7,counter_evidence:[cite(absence)]},
    {recollection_quote:'不存在的线下经历'},
  ]) {
    point = insight(overrides);
    const res = await app.fetch(request(true));
    assert.equal(res.status,200);
    assert.deepEqual((await res.json()).profiles[1].insights,[]);
  }
  point = insight({topic:'仅采用聊天原话',recollection_quote:''});
  const res = await app.fetch(request(true));
  assert.equal(res.status,200);
  const {profiles} = await res.json();
  assert.deepEqual(profiles[1].insights.map(x=>[x.topic,x.recollection_quote]),[['仅采用聊天原话','']]);
});
