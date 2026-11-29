import test from 'node:test';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';

// Isolated HTTP contract tests. No test contacts Honcho or uploads real chats.
const moduleURL = process.env.HONCHO_MODULE_PATH ? pathToFileURL(process.env.HONCHO_MODULE_PATH) : new URL('../hosted/honcho.mjs', import.meta.url);
const {handleHonchoRequest, HonchoError, validateHonchoBaseURL} = await import(moduleURL.href);
const KEY = 'hch-synthetic-contract-test-secret';
const common = {api_key: KEY, workspace_id: 'test_workspace', session_id: 'test_session', peers: [{id: 'person_a', name: '虚构甲'}, {id: 'person_b', name: '虚构乙'}]};
const zeroQueue = {total_work_units: 0, completed_work_units: 0, in_progress_work_units: 0, pending_work_units: 0};
const json = (data, status = 200) => new Response(JSON.stringify(data), {status, headers: {'content-type': 'application/json'}});
const message = (id, extra = {}) => ({id, speaker: id % 2 ? 'person_a' : 'person_b', content: `虚构聊天 ${id}：希望礼物实用。`, timestamp: '2025-11-01T18:30:00+08:00', ...extra});

function service(options = {}) {
  const calls = [], stored = [], configs = new Map();
  let writes = 0, sequence = 0;
  const fetchImpl = async (input, init) => {
    const url = new URL(input), path = url.pathname.replace(/^\/v3/, '');
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({path, url: url.href, method: init.method, body, init});
    assert.equal(init.redirect, 'manual');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.headers.Authorization, `Bearer ${KEY}`);
    if (options.intercept) {
      const result = await options.intercept({path, body, init, calls, stored, configs});
      if (result !== undefined) return result;
    }
    if (path === '/workspaces') return json({id: body.id});
    if (path.endsWith('/peers')) return json({id: body.id});
    if (path.endsWith('/sessions')) {
      for (const [id, config] of Object.entries(body.peers)) configs.set(id, config);
      return json({id: body.id});
    }
    const peerConfig = /\/peers\/([^/]+)\/config$/.exec(path);
    if (peerConfig) {
      if (init.method === 'PUT') { configs.set(peerConfig[1], body); return json(null); }
      return json(configs.get(peerConfig[1]) ?? {observe_me: false, observe_others: false});
    }
    if (path.endsWith('/messages/list')) {
      const fingerprints = new Set(body.filters.OR.map(item => item.metadata.shili_fingerprint));
      const items = stored.filter(row => fingerprints.has(row.metadata.shili_fingerprint));
      return json({items, total: items.length, page: 1, pages: items.length ? 1 : 0});
    }
    if (path.endsWith('/messages')) {
      writes++;
      if (options.failBeforeWrite && writes === 1) throw new Error(`connection failed ${KEY}`);
      const items = body.messages.map(item => ({...item, id: `remote_${++sequence}`, session_id: common.session_id, workspace_id: common.workspace_id, created_at: item.created_at ?? '2026-11-29T00:00:00Z'}));
      stored.push(...items);
      if (options.failAfterWrite && writes === 1) throw new Error(`connection failed ${KEY}`);
      return json(items, 201);
    }
    if (path.endsWith('/queue/status')) return json(options.queue ?? zeroQueue);
    const recall = /\/peers\/([^/]+)\/(representation|chat)$/.exec(path);
    if (recall) {
      const [, observer, mode] = recall, target = body.target ?? observer;
      if (options.failPerspectives?.includes(`${observer}:${target}`)) return json({detail: `private ${KEY}`}, 500);
      return json(mode === 'representation'
        ? {representation: options.empty ? '' : `${observer} 视角中的 ${target}`}
        : {content: `虚构记录 ${observer} / ${target}。${options.echoKey ? KEY : ''}`, evidence: options.evidence ?? {messages: [], conclusions: []}});
    }
    assert.fail(`Unexpected mocked request ${init.method} ${path}`);
  };
  return {fetchImpl, calls, stored, configs, get writes() { return writes; }};
}
const call = (mock, action, extra = {}, options = {}) => handleHonchoRequest({...common, action, ...extra}, {fetchImpl: mock.fetchImpl, ...options});
async function ready(mock) { await call(mock, 'setup', {earliest_timestamp: '2025-01-01T00:00:00+08:00'}); }

test('endpoint validation blocks local networks, unusual IP forms, secrets and redirect paths', () => {
  for (const value of [
    'http://api.honcho.dev', 'https://localhost', 'https://machine.local', 'https://metadata.google.internal',
    'https://127.0.0.1', 'https://2130706433', 'https://0x7f000001', 'https://0177.0.0.1', 'https://[::1]',
    'https://10.0.0.1', 'https://127.0.0.1.nip.io', 'https://api.honcho.dev:8443',
    'https://name:password@api.honcho.dev', 'https://api.honcho.dev?api_key=bad',
    'https://api.honcho.dev/#secret', 'https://api.honcho.dev/v3/messages', 'https://api.honcho.dev.',
  ]) assert.throws(() => validateHonchoBaseURL(value), HonchoError, value);
  assert.equal(validateHonchoBaseURL(), 'https://api.honcho.dev/v3');
  assert.equal(validateHonchoBaseURL('https://api.honcho.dev/v3/'), 'https://api.honcho.dev/v3');
  assert.equal(validateHonchoBaseURL('https://memory.company.com'), 'https://memory.company.com/v3');
});

test('invalid identity, mode, key and participant pairs are rejected before external writes', async () => {
  const mock = service();
  for (const overrides of [
    {action: 'delete'}, {api_key: ''}, {api_key: 'key\r\nInjected'}, {workspace_id: '../wrong'},
    {session_id: '中文'}, {peers: [{id: 'same'}, {id: 'same'}]}, {peers: [{id: 'only_one'}]},
  ]) await assert.rejects(call(mock, 'setup', overrides), {name: 'HonchoError'});
  assert.equal(mock.calls.length, 0);
});

test('setup establishes both observers and historical join dates before any message exists', async () => {
  const mock = service(), result = await call(mock, 'setup', {earliest_timestamp: '2025-01-01T08:00:00+08:00'});
  assert.equal(result.status, 'configured');
  assert.equal(result.imported_count, 0);
  assert.equal(result.joined_at, '2025-01-01T00:00:00.000Z');
  assert.deepEqual(mock.calls.map(call => call.method), ['POST', 'POST', 'POST', 'POST', 'PUT', 'PUT']);
  for (const peer of common.peers) assert.deepEqual(mock.configs.get(peer.id), {observe_me: true, observe_others: true, joined_at: result.joined_at});
  assert.equal(mock.stored.length, 0);
  assert.ok(!JSON.stringify(result).includes(KEY));
});

test('unknown message dates remain unknown and an epoch join boundary only controls visibility', async () => {
  const mock = service();
  const configured = await call(mock, 'setup');
  assert.equal(configured.joined_at, '1970-01-01T00:00:00.000Z');
  const messages = [null, undefined, ''].map((timestamp, index) => message(index + 1, {timestamp}));
  const result = await call(mock, 'import', {messages});
  assert.equal(result.imported_count, 3);
  const write = mock.calls.find(call => call.path.endsWith('/messages'));
  for (const item of write.body.messages) {
    assert.ok(!Object.hasOwn(item, 'created_at'));
    assert.equal(item.metadata.shili_timestamp_known, false);
  }
  for (const item of result.message_map) {
    assert.equal(item.created_at, null);
    assert.equal(item.honcho_created_at, '2026-11-29T00:00:00.000Z');
  }
  const retry = await call(mock, 'import', {messages});
  assert.equal(retry.already_imported_count, 3);
  assert.equal(retry.imported_count, 0);
  assert.deepEqual(retry.message_map, result.message_map);
  assert.equal(mock.writes, 1);
});

test('invalid or excessive batches fail without sending any messages', async () => {
  for (const messages of [
    [], Array.from({length: 101}, (_, i) => message(i)), [message(1), message(1)],
    [message(1, {speaker: 'unselected_third_party'})], [message(1, {content: 'x'.repeat(25_001)})],
    [message(1, {timestamp: '2025-02-30T00:00:00Z'})], [message(1, {timestamp: '2025-01-01 00:00:00'})],
    [message(1, {content: '中'.repeat(24_900)}), message(2, {content: 'a'.repeat(1000)})],
  ]) {
    const mock = service();
    await assert.rejects(call(mock, 'import', {messages}), {code: 'HONCHO_INVALID_INPUT'});
    assert.equal(mock.calls.length, 0);
  }
});

test('import refuses missing directional configuration instead of silently writing self-only memories', async () => {
  const mock = service();
  await assert.rejects(call(mock, 'import', {messages: [message(1)]}), {code: 'HONCHO_SETUP_REQUIRED'});
  assert.equal(mock.writes, 0);
});

test('100-message import preserves speaker/date/source identity and retry produces no duplicate write', async () => {
  const mock = service(); await ready(mock);
  const messages = Array.from({length: 100}, (_, index) => message(index + 1));
  const first = await call(mock, 'import', {messages});
  assert.equal(first.imported_count, 100);
  assert.equal(first.already_imported_count, 0);
  assert.equal(first.message_map.length, 100);
  assert.equal(first.message_map[0].source_id, '1');
  assert.equal(first.message_map[0].peer_id, 'person_a');
  assert.equal(first.message_map[0].created_at, '2025-11-01T10:30:00.000Z');
  assert.equal(first.message_map[0].honcho_created_at, '2025-11-01T10:30:00.000Z');
  assert.ok(mock.stored.every(item => item.metadata.shili_timestamp_known === true));
  const retry = await call(mock, 'import', {messages});
  assert.equal(retry.imported_count, 0);
  assert.equal(retry.already_imported_count, 100);
  assert.equal(retry.batch_id, first.batch_id);
  assert.deepEqual(retry.message_map, first.message_map);
  assert.equal(mock.writes, 1);
});

test('overlapping imports recognize the same sources even when batch boundaries change', async () => {
  const mock = service(); await ready(mock);
  await call(mock, 'import', {messages: [message(1), message(2), message(3)]});
  const overlap = await call(mock, 'import', {messages: [message(2), message(3), message(4)]});
  assert.equal(overlap.already_imported_count, 2);
  assert.equal(overlap.imported_count, 1);
  assert.equal(mock.stored.length, 4);
  assert.equal(mock.calls.filter(c => c.path.endsWith('/messages')).at(-1).body.messages.length, 1);
});

test('a response lost after commit is reconciled before any second write', async () => {
  const mock = service({failAfterWrite: true}); await ready(mock);
  const result = await call(mock, 'import', {messages: [message(1), message(2)]});
  assert.equal(result.reconciled_after_error, true);
  assert.equal(result.message_map.length, 2);
  assert.equal(mock.writes, 1);
  assert.equal(mock.stored.length, 2);
});

test('uncertain writes stop safely and an explicit continuation reconciles before writing', async () => {
  const mock = service({failBeforeWrite: true}); await ready(mock);
  await assert.rejects(call(mock, 'import', {messages: [message(1)]}), error => error.code === 'HONCHO_WRITE_UNCONFIRMED' && error.retryable && !error.message.includes(KEY));
  assert.equal(mock.writes, 1);
  assert.equal(mock.stored.length, 0);
  const continued = await call(mock, 'import', {messages: [message(1)]});
  assert.equal(continued.imported_count, 1);
  assert.equal(mock.stored.length, 1);
  assert.equal(mock.writes, 2);
});

test('processing queue gates context retrieval and never fabricates finished perspectives', async () => {
  const mock = service({queue: {total_work_units: 9, completed_work_units: 7, pending_work_units: 1, in_progress_work_units: 1}});
  const result = await call(mock, 'context');
  assert.equal(result.ready, false);
  assert.equal(result.status, 'processing');
  assert.deepEqual(result.perspectives, []);
  assert.equal(mock.calls.length, 1);
});

test('queue completion uses pending and in-progress counts, not lifetime percentages', async () => {
  const mock = service();
  const result = await call(mock, 'status');
  assert.equal(result.ready, true);
  assert.equal(result.completed_work_units, 0);
  assert.equal(result.total_work_units, 0);
  const invalid = service({queue: {...zeroQueue, pending_work_units: -1}});
  await assert.rejects(call(invalid, 'status'), {code: 'HONCHO_RESPONSE_INVALID'});
});

test('context retrieves self/self and both directed peer pairs under the current session', async () => {
  const mock = service(), result = await call(mock, 'context');
  assert.equal(result.recall_scope, 'session');
  assert.deepEqual(result.perspectives.map(item => [item.observer_id, item.target_id, item.kind]), [
    ['person_a', 'person_a', 'self'], ['person_b', 'person_b', 'self'], ['person_a', 'person_b', 'directional'], ['person_b', 'person_a', 'directional'],
  ]);
  const reads = mock.calls.filter(c => c.path.endsWith('/representation'));
  assert.equal(reads.length, 4);
  assert.ok(reads.every(read => read.body.session_id === common.session_id));
  assert.ok(!Object.hasOwn(reads[0].body, 'target'));
  assert.equal(reads[2].body.target, 'person_b');
  assert.ok(result.perspectives.every(p => p.evidence.audit_only === true));
});

test('workspace recall omits session restrictions only when explicitly requested', async () => {
  const evidence = {messages: [
    {id: 'old_msg', session_id: 'older_session', peer_id: 'person_a', created_at: '2025-01-01T00:00:00Z'},
    {id: 'third_msg', session_id: 'older_session', peer_id: 'person_c', created_at: '2025-01-01T00:00:00Z'},
  ]};
  const mock = service({evidence});
  const result = await call(mock, 'context', {mode: 'chat', recall_scope: 'workspace'});
  assert.equal(result.recall_scope, 'workspace');
  const reads = mock.calls.filter(c => c.path.endsWith('/chat'));
  assert.equal(reads.length, 4);
  assert.ok(reads.every(read => !Object.hasOwn(read.body, 'session_id')));
  assert.deepEqual(result.perspectives[0].evidence.messages.map(m => m.id), ['old_msg']);
  const scoped = await call(mock, 'context', {mode: 'chat'});
  assert.deepEqual(scoped.perspectives[0].evidence.messages, []);
  await assert.rejects(call(mock, 'context', {recall_scope: 'all-users'}), {code: 'HONCHO_INVALID_INPUT'});
});

test('chat evidence remains an audit trail, filters unrelated people, and redacts echoed credentials', async () => {
  const mock = service({echoKey: true, evidence: {
    messages: [{id: 'remote_1', session_id: common.session_id, peer_id: 'person_a', created_at: '2025-01-01T00:00:00Z'}, {id: 'remote_other', session_id: common.session_id, peer_id: 'third_person'}],
    conclusions: [{id: 'conclusion_1', observer_id: 'person_a', observed_id: 'person_b', level: 'explicit', session_id: common.session_id, content: `虚构结论 ${KEY}`, source_ids: ['valid_id', '../bad']}],
  }});
  const result = await call(mock, 'context', {mode: 'chat'});
  assert.ok(!JSON.stringify(result).includes(KEY));
  assert.deepEqual(result.perspectives[0].evidence.messages.map(m => m.id), ['remote_1']);
  assert.deepEqual(result.perspectives[0].evidence.conclusions[0].source_ids, ['valid_id']);
  assert.ok(result.audit_note.includes('不能自动'));
  assert.ok(mock.calls.filter(c => c.path.endsWith('/chat')).every(c => c.body.include_evidence === true && c.body.reasoning_level === 'low'));
});

test('partial context preserves successful views and makes unavailable views explicit', async () => {
  const mock = service({failPerspectives: ['person_a:person_b']});
  const result = await call(mock, 'context');
  assert.equal(result.status, 'partial');
  assert.equal(result.perspectives.filter(p => p.status === 'ready').length, 3);
  assert.equal(result.perspectives[2].status, 'error');
  assert.equal(result.perspectives[2].content, '');
  assert.ok(!JSON.stringify(result).includes(KEY));
  assert.equal((await call(service({empty: true}), 'context')).status, 'empty');
});

test('all unavailable views are a failure rather than an empty successful analysis', async () => {
  const mock = service({failPerspectives: ['person_a:person_a', 'person_b:person_b', 'person_a:person_b', 'person_b:person_a']});
  await assert.rejects(call(mock, 'context'), {code: 'HONCHO_CONTEXT_FAILED'});
});

test('redirects and authentication failures never expose upstream bodies or forward credentials', async () => {
  const redirect = service({intercept: () => new Response('secret response', {status: 302, headers: {location: 'https://other.example.com'}})});
  await assert.rejects(call(redirect, 'status'), {code: 'HONCHO_REDIRECT_REFUSED'});
  assert.equal(redirect.calls.length, 1);
  const unauthorized = service({intercept: () => json({detail: `private response ${KEY}`}, 401)});
  await assert.rejects(call(unauthorized, 'status'), error => error.code === 'HONCHO_AUTH_FAILED' && !error.message.includes(KEY) && !error.message.includes('private response'));
});

test('response bodies are bounded, including streaming responses without content-length', async () => {
  const mock = service({intercept: () => json({representation: 'x'.repeat(600_000)})});
  await assert.rejects(call(mock, 'status'), {code: 'HONCHO_RESPONSE_TOO_LARGE'});
  const wrongType = service({intercept: () => new Response('<html>login</html>', {headers: {'content-type': 'text/html'}})});
  await assert.rejects(call(wrongType, 'status'), {code: 'HONCHO_RESPONSE_INVALID'});
});

test('caller cancellation stops before transport and provider timeouts are bounded and secret-free', async () => {
  const aborted = new AbortController(); aborted.abort();
  const mock = service();
  await assert.rejects(call(mock, 'status', {}, {signal: aborted.signal}), {code: 'HONCHO_CANCELLED'});
  assert.equal(mock.calls.length, 0);
  const stalled = service({intercept: ({init}) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error(KEY)), {once: true}))});
  await assert.rejects(call(stalled, 'status', {}, {timeoutMs: 10}), error => error.code === 'HONCHO_TIMEOUT' && !error.message.includes(KEY));
});
