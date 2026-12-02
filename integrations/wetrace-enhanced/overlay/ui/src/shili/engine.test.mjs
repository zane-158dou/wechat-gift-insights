import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeShili, recommendShili } from './engine.mjs';

const rows = [
  { source_row: 1, role: 'assistant', content: '我喜欢手冲咖啡', quotedContent: '我想要钢琴' },
  { source_row: 2, role: 'user', content: '我喜欢露营' },
  { source_row: 3, role: 'assistant', content: '我喜欢滑雪', type: 'non_text' },
  { source_row: 4, role: 'user', content: '我喜欢花瓶', voice_transcript: true },
];
for (const r of rows) r.sender_id = r.role === 'user' ? 'owner' : 'peer';
const envelope = (messages = rows) => ({ blob_type: 'chat', blob_data: { messages } });

test('Go roles work with stable IDs; only reply text and transcripts contribute evidence', async () => {
  const a = await analyzeShili(JSON.stringify(envelope()));
  assert.equal(a.total, 4);
  assert.equal(a.eligible, 3);
  assert.deepEqual(a.preferences.map(p => [p.side, p.kind, p.label, p.quote]).sort(), [
    ['partner', 'like', '手冲咖啡', '我喜欢手冲咖啡'], ['self', 'like', '露营', '我喜欢露营'], ['self', 'like', '花瓶', '我喜欢花瓶'],
  ].sort());
  assert.doesNotMatch(JSON.stringify(a.report), /钢琴|滑雪|serverId|replyToServerId|sender_id/);
});

test('invalid directions, third participants and missing/duplicate source rows fail closed', async () => {
  for (const messages of [ [{...rows[0], sender_id: undefined},rows[1]], [{...rows[0], role: undefined}], [{...rows[0], source_row: undefined}], [rows[0],rows[0]],
    [ {...rows[0],sender_id:'peer'}, {...rows[2],sender_id:'third'} ], [ {...rows[0],sender_id:'x'}, {...rows[1],sender_id:'x'} ],
  ]) await assert.rejects(analyzeShili(envelope(messages)));
});

test('recommendations require real confirmation, respect budget ranking, and do not persist confirmation', async () => {
  const a = await analyzeShili(envelope());
  const rec = (budget, confirmedPreferences) => recommendShili(a, { occasion: '生日', budget, confirmedPreferences });
  assert.deepEqual(rec(50), []);
  const small = rec(50, ['手冲咖啡']), large = rec(500, ['手冲咖啡']);
  assert.ok(small.length && large.length);
  assert.notDeepEqual(small.map(v => v.title), large.map(v => v.title));
  assert.match(small[0].reason, /手冲咖啡.*¥50\.00/);
  assert.match(large[0].reason, /¥500\.00/);
  assert.throws(() => rec(-1), /预算/);
  assert.throws(() => rec(20, ['露营']), /对方/);
  assert.deepEqual(rec(50), []);
});

test('aborted analysis does not publish a report', async () => {
  const controller = new AbortController();
  const task = analyzeShili(envelope(), { signal: controller.signal });
  controller.abort();
  await assert.rejects(task, { name: 'AbortError' });
});
