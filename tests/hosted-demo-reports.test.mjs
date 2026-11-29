import test from 'node:test';
import assert from 'node:assert/strict';
import {generateReports} from '../hosted/public/chat-reports.mjs';
import {createApp} from '../hosted/server.mjs';

const options = {mode:'custom', provider:'openai', model:'test-model', api_key:'test-only-key', consent:true};
const row = (id, side, text, eligible = true) => ({id, side, text, eligible, date:`2026-01-0${side + 1}`});
const parsed = {names:['Local Alice','Local Bob'], counts:[2,1], rows:[
  row(1, 0, 'I hike. I used to run.'), row(2, 1, 'I swim.'), row(3, 0, 'private media caption', false),
]};
const fact = (id, quote, text = quote) => ({id, quote, fact:text, topic:'exercise'});
const completion = result => Response.json({choices:[{finish_reason:'stop', message:{content:JSON.stringify(result)}}]});

// Run the browser request through the real route; replace only the two network hops.
function connect(t, provider, env = {}) {
  const calls = [], routes = [];
  const app = createApp({fetchImpl:async (url, init) => {
    const {messages} = JSON.parse(init.body);
    const items = JSON.parse(messages[1].content);
    calls.push({url, auth:init.headers.Authorization, items});
    return provider(items, calls.length);
  }});
  t.mock.method(globalThis, 'fetch', (path, init) => {
    routes.push(path);
    return app.fetch(new Request(new URL(path,'https://demo.test'), init), env);
  });
  return {calls, routes};
}

test('each speaker gets only exact, source-dated evidence retained by that speaker’s audit', async t => {
  const {calls, routes} = connect(t, (_, n) => completion([
    {facts:[{...fact(1,'I hike.'),date:'fabricated'}, fact(1,'I used to run.'), fact(1,'I swim.'),
      fact(2,'I swim.'), fact('1','I hike.'), fact(1,'i hike.'), fact(1,'I hike.','duplicate quote')]},
    {keep:[1]}, {facts:[fact(2,'I swim.')]}, {keep:[1]},
  ][n-1]));
  const reports = await generateReports(parsed, options);
  assert.deepEqual(routes, ['extract','audit','extract','audit'].map(s => `/api/models/report-${s}`));
  for (const [side, quote] of ['I hike.', 'I swim.'].entries()) {
    const source = parsed.rows[side];
    const {id, date, text} = source;
    const extraction = calls[2*side], audit = calls[2*side+1];
    assert.equal(extraction.auth, 'Bearer test-only-key');
    assert.deepEqual(extraction.items, [{id, date, text}]);
    const expected = side === 0 ? [quote,'I used to run.'] : [quote];
    const expectedInput = expected.map((q,i) => ({key:i+1, quote:q, fact:q, date, message:text}));
    // Like the Demo, leave different facts from the same quote for the audit.
    if (side === 0) expectedInput.push({key:3,quote,fact:'duplicate quote',date,message:text});
    assert.deepEqual(audit.items, expectedInput);
    assert.deepEqual(reports[side], {name:parsed.names[side], count:parsed.counts[side], facts:[{...fact(id,quote),date}]});
  }
});

test('unrecoverable audit errors do not publish unreviewed facts', async t => {
  for (const [label, failure, code] of [
    ['invalid audit key', () => completion({keep:[2]}), 'MODEL_OUTPUT_INVALID'],
    ['provider refuses key', () => new Response(null,{status:401}), 'MODEL_AUTH'],
  ]) await t.test(label, async t => {
    const {routes} = connect(t, (_, n) => n === 1 ? completion({facts:[fact(1,'I hike.')]}) : failure());
    await assert.rejects(generateReports(parsed, options), {status:502, code});
    assert.deepEqual(routes, code==='MODEL_AUTH'
      ? ['/api/models/report-extract','/api/models/report-audit']
      : ['/api/models/report-extract','/api/models/report-audit','/api/models/report-audit']);
  });
});

test('matches the Demo batch size and separates the two speakers throughout', async t => {
  const transcript = {names:['Left','Right'], counts:[101,1], rows:[
    ...Array.from({length:101},(_,i)=>row(i+1,0,'I hike.')), row(102,1,'I swim.'),
  ]};
  const {calls} = connect(t, () => completion({facts:[]}));
  await generateReports(transcript, options);
  assert.deepEqual(calls.map(({items})=>items.length),[100,1,1]);
  assert.ok(calls[0].items.every(r=>r.id<=100));
  assert.equal(calls[2].items[0].id,102);
});

test('matches one-based Demo review keys and keeps at most the first 24 decisions', async () => {
  const items=Array.from({length:36},(_,i)=>({...fact(i,'evidence'),context:'evidence',date:''}));
  let sent;
  const app=createApp({fetchImpl:async (_,init)=>{
    sent=JSON.parse(JSON.parse(init.body).messages[1].content);
    return completion({keep:sent.map(x=>x.key)});
  }});
  const request=new Request('https://demo.test/api/models/report-audit',{
    method:'POST',headers:{'content-type':'application/json','x-wgi-request':'1'},
    body:JSON.stringify({...options,tier:'pro',remote_consent:true,candidates:items}),
  });
  const response=await app.fetch(request);
  assert.equal(response.status,200);
  assert.deepEqual(sent[0],{key:1,fact:'evidence',quote:'evidence',date:'',message:'evidence'});
  assert.deepEqual((await response.json()).keep,Array.from({length:24},(_,i)=>i));
});

test('retry after a failed review resumes from completed extraction and still reviews both speakers', async t=>{
  let rejectReviews=true;
  const checkpoint=[];
  const {routes}=connect(t, items => {
    if ('text' in items[0]) return completion({facts:[fact(items[0].id,items[0].text)]});
    return completion({keep:[rejectReviews ? 99 : 1]});
  });
  await assert.rejects(generateReports(parsed,{...options,checkpoint}),{code:'MODEL_OUTPUT_INVALID'});
  assert.equal(routes.filter(path=>path.endsWith('-extract')).length,1);
  assert.equal(routes.filter(path=>path.endsWith('-audit')).length,2);
  rejectReviews=false;
  const reports=await generateReports(parsed,{...options,checkpoint});
  assert.deepEqual(reports.map(r=>r.facts.map(f=>f.id)),[[1],[2]]);
  assert.equal(routes.filter(path=>path.endsWith('-extract')).length,2);
});

test('malformed review is split and each decision is remapped to its original candidate', async t=>{
  const transcript={names:['Left','Right'],counts:[2,1],rows:[
    row(1,0,'I hike.'),row(2,0,'I run.'),row(3,1,'I swim.'),
  ]};
  const {calls}=connect(t, items=>{
    if ('text' in items[0]) return completion({facts:items.map(x=>fact(x.id,x.text))});
    if (items.length>1) return completion({keep:[items.length+1]});
    return completion({keep:items[0].quote==='I hike.'?[]:[1]});
  });
  const reports=await generateReports(transcript,options);
  assert.deepEqual(reports.map(r=>r.facts.map(x=>x.id)),[[2],[3]]);
  assert.deepEqual(calls.filter(({items})=>!('text' in items[0])).map(({items})=>items.length),[2,2,1,1,1]);
});

test('long transcripts use the Demo review levels before producing the two reports', async t=>{
  const transcript={names:['Left','Right'],counts:[421,1],rows:[
    ...Array.from({length:421},(_,i)=>row(i+1,0,'My own hobby '+(i+1))),row(422,1,'I swim.'),
  ]};
  const {calls}=connect(t, items => 'text' in items[0]
    ? completion({facts:items.slice(0,12).map(x=>fact(x.id,x.text))})
    : completion({keep:items.slice(0,24).map(x=>x.key)}));
  const reports=await generateReports(transcript,options);
  assert.deepEqual(calls.filter(({items})=>!('text' in items[0])).map(({items})=>items.length),[48,36,1]);
  assert.deepEqual(reports.map(r=>r.facts.length),[24,1]);
  assert.ok(reports[0].facts.every(f=>f.id<422));
  assert.equal(reports[1].facts[0].id,422);
});

test('missing browser consent prevents any report request', async t => {
  const {routes} = connect(t, () => completion({facts:[]}));
  await assert.rejects(generateReports(parsed, {...options, consent:false}), /同意/u);
  assert.deepEqual(routes, []);
});

test('both routes enforce consent and tier authorization before any provider call', async () => {
  let upstream = 0;
  const app = createApp({fetchImpl:async () => {upstream++; return completion({});}});
  const env = {WGI_FREE_CLOUD_ENABLED:'1', WGI_MODEL_API_KEY:'site-key', DB:{}};
  for (const [stage, payload] of [['extract',{rows:[parsed.rows[0]]}], ['audit',{candidates:[{
    ...fact(1,'I hike.'), context:parsed.rows[0].text, date:parsed.rows[0].date,
  }]}]]) {
    const post = (overrides, environment = env) => app.fetch(new Request(`https://demo.test/api/models/report-${stage}`, {
      method:'POST', headers:{'content-type':'application/json','x-wgi-request':'1'},
      body:JSON.stringify({...payload,...options,tier:'pro',remote_consent:true,...overrides}),
    }), environment);
    assert.equal((await post({consent:false})).status, 403);
    assert.equal((await post({remote_consent:false})).status, 403);
    assert.equal((await post({}, {WGI_PRO_MODE:'licensed'})).status, 403);
    assert.equal((await post({tier:'free'})).status, 409);
  }
  assert.equal(upstream, 0);
});
