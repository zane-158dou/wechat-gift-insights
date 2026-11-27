import test from 'node:test';
import assert from 'node:assert/strict';
import {AnalysisSession} from '../hosted/core.mjs';

const input = messages => ({format:'json',text:JSON.stringify({blob_type:'chat',blob_data:{messages}})});
const messages = [
  {role:'assistant',alias:'小林',content:'我喜欢骑行。',created_at:'2026-11-25T09:00:00+08:00'},
  {role:'user',alias:'小何',content:'我喜欢游泳。',created_at:'2026-11-25T09:01:00+08:00'},
];

test('Memobase JSON preserves explicit role and date, and exports the edited preview', async () => {
  const session = new AnalysisSession();
  const inspected = await session.dispatch('inspect', input(messages));
  assert.equal(inspected.has_direction, true);
  assert.equal(inspected.suggested_self_name, '小何');
  const {preview} = await session.dispatch('import');
  assert.deepEqual(preview.messages.map(row => row.role), ['partner','self']);
  assert.equal(preview.messages[0].timestamp, '2026-11-25T01:00:00.000Z');
  await session.dispatch('edit', {message_id:preview.messages[1].id,text:'我喜欢徒步。'});
  await session.dispatch('swap');
  const result = JSON.parse((await session.dispatch('export-chat')).content);
  assert.equal(result.blob_type,'chat');
  assert.deepEqual(result.blob_data.messages.map(({role,content}) => ({role,content})), [
    {role:'user',content:'我喜欢骑行。'}, {role:'assistant',content:'我喜欢徒步。'},
  ]);
  const restored = await new AnalysisSession().dispatch('import',{format:'json',text:JSON.stringify(result)});
  assert.deepEqual(restored.preview.messages.map(row => row.role), ['self','partner']);
});

test('rejects unsupported Memobase roles and blob types', async () => {
  const session = new AnalysisSession();
  await assert.rejects(session.dispatch('inspect', input([{role:'tool',content:'x'}])), /角色/u);
  await assert.rejects(session.dispatch('inspect',{format:'json',text:JSON.stringify({blob_type:'document',blob_data:{messages}})}), /Chat/u);
});

test('each individual report contains only its own evidence and omits the gift section', async () => {
  const session = new AnalysisSession();
  await session.dispatch('import', input(messages));
  await session.dispatch('analyze');
  for (const [role, own, other] of [['self','游泳','骑行'], ['partner','骑行','游泳']]) {
    const file = await session.dispatch('export',{format:'markdown',role});
    assert.equal(file.filename, `wechat-profile-${role}.md`);
    assert.ok(file.content.includes(own));
    assert.ok(!file.content.includes(other));
    assert.ok(!file.content.includes('送礼动机与推荐'));
    assert.match(file.content, /本地规则分析/u);
  }
  assert.match((await session.dispatch('export',{format:'markdown'})).content, /送礼动机与推荐/u);
});
