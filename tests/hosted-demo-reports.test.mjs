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
    {keep:[0]}, {facts:[fact(2,'I swim.')]}, {keep:[0]},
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
    assert.deepEqual(audit.items, expected.map((q,key) => ({key, quote:q, fact:q, topic:'exercise', date, context:text})));
    assert.deepEqual(reports[side], {name:parsed.names[side], count:parsed.counts[side], facts:[{...fact(id,quote),date}]});
  }
});

test('audit rejection and upstream authentication errors fail the entire generation', async t => {
  for (const [label, failure, code] of [
    ['invalid audit key', () => completion({keep:[1]}), 'MODEL_OUTPUT_INVALID'],
    ['provider refuses key', () => new Response(null,{status:401}), 'MODEL_AUTH'],
  ]) await t.test(label, async t => {
    const {routes} = connect(t, (_, n) => n === 1 ? completion({facts:[fact(1,'I hike.')]}) : failure());
    await assert.rejects(generateReports(parsed, options), {status:502, code});
    assert.deepEqual(routes, ['/api/models/report-extract','/api/models/report-audit']);
  });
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
