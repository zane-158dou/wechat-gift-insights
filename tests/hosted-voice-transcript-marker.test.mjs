import test from 'node:test';
import assert from 'node:assert/strict';
import {importChat} from '../hosted/public/chat-import.mjs';

const file = (text, name = 'chat.json') => new File([text], name, {type: 'application/json'});

test('Memobase records keep a boolean voice_transcript marker and never invent one', async () => {
  const doc = {blob_type: 'chat', blob_data: {messages: [
    {role: 'user', content: '想买一本书', alias: '甲', sender_id: 'a', source_row: 1, created_at: '2026-01-01T12:00:00+08:00'},
    {role: 'assistant', content: '我也喜欢读书', alias: '乙', sender_id: 'b', source_row: 2, created_at: '2026-01-01T12:01:00+08:00', voice_transcript: true},
    {role: 'user', content: '好的', alias: '甲', sender_id: 'a', source_row: 3, created_at: '2026-01-01T12:02:00+08:00', voice_transcript: 'yes'},
  ]}};
  const parsed = await importChat(file(JSON.stringify(doc)), {});
  assert.equal(parsed.rows[1].voice_transcript, true, 'marker kept');
  assert.equal(parsed.rows[0].voice_transcript, undefined, 'no marker when absent');
  assert.equal(parsed.rows[2].voice_transcript, undefined, 'only the boolean true is kept');
  const standard = await parsed.standard.text();
  assert.equal((standard.match(/"voice_transcript":true/g) || []).length, 1, 'standard output carries the marker');
});

test('WeTrace voice messages carry the marker only when a transcript text was used', async () => {
  const base = {talker: 'peer_wxid', talkerName: '乙', isChatRoom: false, time: '2026-01-01T12:00:00+08:00'};
  const rows = [
    {...base, seq: 1, sender: 'me_wxid', senderName: '甲', isSelf: true, type: 1, subType: 1, content: '想买一本书'},
    {...base, seq: 2, sender: 'peer_wxid', senderName: '乙', isSelf: false, type: 34, subType: 0, content: '[语音]', contents: {voiceText: '我也喜欢读书'}},
    {...base, seq: 3, sender: 'peer_wxid', senderName: '乙', isSelf: false, type: 1, subType: 1, content: '哈哈'},
    {...base, seq: 4, sender: 'me_wxid', senderName: '甲', isSelf: true, type: 34, subType: 0, content: '[语音]', extra: {transcription: '好的呀'}},
  ];
  const parsed = await importChat(file(JSON.stringify(rows)), {});
  assert.deepEqual(parsed.rows.map(r => r.voice_transcript ?? null), [null, true, null, true]);
  assert.deepEqual(parsed.rows.map(r => r.text), ['想买一本书', '我也喜欢读书', '哈哈', '好的呀']);
});
