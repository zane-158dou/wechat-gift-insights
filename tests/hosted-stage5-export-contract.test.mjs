import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {importChat} from '../hosted/public/chat-import.mjs';

const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const exporter = fileURLToPath(new URL('../desktop-exporter/exporter.py', import.meta.url));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const maxText = '🎁'.repeat(128000), maxQuote = '🎁'.repeat(300);
const inputName = 'mixed.json';

function fixture() {
  const messages = [];
  function add(chat, self, type, content, extra = {}) {
    const id = String(9223372036854700000n + BigInt(messages.length));
    messages.push({conversation_id:chat, conversation_name:chat,
      conversation_type:chat === 'group' ? 'group' : 'private',
      sender_id:self ? 'owner' : chat+'-peer', sender_name:self ? 'Owner' : chat+' friend',
      is_self:self, timestamp:1700000000 + messages.length, serverId:id, type, content, ...extra});
    return id;
  }
  const voice = add('regular', true, 'voice', 'audio', {voice_transcript:'tea, "jade"\nSaturday'});
  add('boundary', false, 'text', maxText);
  add('text-over', true, 'text', 'still retained');
  add('quote-over', true, 'text', 'still retained');
  add('group', true, 'text', 'group only');
  add('regular', true, 'system', 'notice');
  add('regular', false, 'reply', 'reply', {quoted_content:'jade', replyToServerId:voice});
  add('boundary', true, 'reply', 'legal quote', {quoted_content:maxQuote});
  add('boundary', false, 'image', 'picture');
  add('regular', true, 'text', '');
  add('text-over', false, 'text', maxText+'x');
  add('quote-over', false, 'reply', 'too much quote', {quoted_content:maxQuote+'x'});
  add('group', false, 'text', 'group peer');
  return messages;
}

// Python's standard CSV reader handles embedded newlines, doubled quotes and the BOM.
function csvRecords(path) {
  return JSON.parse(execFileSync(python, ['-c', [
    'import csv,json,sys', 'csv.field_size_limit(2**22)',
    'with open(sys.argv[1],encoding="utf-8-sig",newline="") as f:',
    ' print(json.dumps(list(csv.DictReader(f))))',
  ].join('\n'), path], {encoding:'utf8', maxBuffer:16*1024*1024}));
}

test('one desktop batch keeps complete archives but only publishes independently importable private chats', async t => {
  const dir = await mkdtemp(join(process.env.PI_SCRATCH_DIR || tmpdir(), 'shili-stage5-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const messages = fixture(), source = JSON.stringify({account:'owner', messages});
  const input = join(dir, inputName), out = join(dir, 'out');
  await writeFile(input, source);
  // Exercise redirected legacy Windows output; archive bytes must stay UTF-8.
  execFileSync(python, ['-B', exporter, 'convert', input, '--source', 'generic', '--output', out, '--confirm-authorized'], {env:{...process.env,PYTHONIOENCODING:'cp1252'}});
  const batches = await readdir(out);
  assert.equal(batches.length, 1);
  const batch = join(out, batches[0]), load = name => readFile(join(batch, name));
  const manifest = JSON.parse(await load('manifest.json'));
  const entries = manifest.shili_private_chat_files;
  const ready = entries.filter(e => e.status === 'ready');
  const expectedCounts = {regular:4, boundary:3, 'text-over':2, 'quote-over':2, group:2};

  await t.test('manifest and all three generic formats retain every source record without clipping', async () => {
    assert.equal(manifest.input_rows, messages.length);
    assert.equal(manifest.exported_rows, messages.length);
    assert.equal(manifest.conversation_count, 5);
    assert.equal(manifest.sources[0].sha256, digest(source));
    assert.deepEqual(Object.fromEntries(manifest.summary.conversations.map(c => [c.conversation_id,c.messages])), expectedCounts);
    const formats = {};
    for (const name of ['messages.json', 'messages.jsonl', 'messages.csv']) {
      const bytes = await load(name);
      assert.equal(bytes.length, manifest.outputs[name].bytes);
      assert.equal(digest(bytes), manifest.outputs[name].sha256);
      formats[name] = name.endsWith('.csv') ? csvRecords(join(batch,name)) : name.endsWith('.jsonl') ?
        bytes.toString().trimEnd().split('\n').map(line => JSON.parse(line)) : JSON.parse(bytes).messages;
      const records = formats[name];
      assert.equal(records.length, messages.length, name);
      for (const [i,m] of messages.entries()) {
        const r = records[i];
        assert.equal(Number(r.source_row), i+1);
        for (const [key,value] of Object.entries({conversation_id:m.conversation_id, sender_id:m.sender_id,
          source_message_id:m.serverId, type:m.type, content:m.content, quoted_content:m.quoted_content,
          voice_transcript:m.voice_transcript, reply_to_server_id:m.replyToServerId, source_sha256:digest(source)})) {
          assert.ok((r[key] ?? '') === (value ?? ''), `${name} row ${i+1}: ${key} changed`);
        }
      }
    }
    assert.deepEqual(formats['messages.jsonl'], formats['messages.json']);
  });

  await t.test('adjacent over-limit chats and the group have no artifact, including partial files', async () => {
    assert.equal(entries.length, 5);
    assert.deepEqual(ready.map(e => e.conversation_name).sort(), ['boundary','regular']);
    const rejected = entries.filter(e => e.status === 'skipped');
    assert.deepEqual(rejected.map(e => e.reason).sort(), ['group_chat','message_over_shili_limit','quote_over_shili_limit']);
    for (const e of rejected) {
      if (e.reason !== 'group_chat') assert.equal(e.conversation_name, e.reason.startsWith('quote') ? 'quote-over' : 'text-over');
      assert.equal(e.source_rows, 2); assert.equal(e.retained_rows, 2); assert.ok(!e.file);
    }
    assert.deepEqual((await readdir(join(batch,'shili-private-chats'))).sort(), ready.map(e => basename(e.file)).sort());
  });

  for (const e of ready) await t.test(`production browser import: ${e.conversation_name}`, async () => {
    const chat = e.conversation_name, original = messages.filter(m => m.conversation_id === chat);
    const kept = original.filter(m => m.content && m.type !== 'system');
    const bytes = await load(e.file), exported = JSON.parse(bytes).blob_data.messages;
    assert.equal(digest(bytes), e.sha256);
    const parsed = await importChat(new File([bytes], basename(e.file)));
    const counts = [true,false].map(self => kept.filter(m => m.is_self === self).length);
    const eligible = kept.filter(m => m.type !== 'image').length;
    assert.deepEqual(parsed.names, ['Owner',chat+' friend']); assert.equal(parsed.orderOnly,false);
    assert.deepEqual(parsed.counts, counts); assert.deepEqual(e.counts, counts);
    assert.equal(e.source_rows, original.length); assert.equal(e.retained_rows, original.length);
    assert.equal(e.omitted_system_or_empty, original.length-kept.length);
    assert.equal(parsed.omitted, 0); assert.equal(e.omitted, parsed.omitted);
    assert.equal(parsed.eligibleCount, eligible); assert.equal(e.eligibleCount, eligible);
    for (const n of [e.rows, e.total, parsed.total, parsed.rows.length, exported.length]) assert.equal(n, kept.length);
    for (const [i,m] of kept.entries()) {
      const r = parsed.rows[i], artifact = exported[i];
      assert.equal(artifact.sender_id, m.sender_id); assert.equal(r.side, Number(!m.is_self));
      assert.ok(r.text === (m.voice_transcript || m.content), `changed evidence: ${m.serverId}`);
      assert.equal(r.eligible, m.type !== 'image'); assert.equal(r.serverId, m.serverId);
      assert.equal(r.quotedContent, m.quoted_content); assert.equal(r.replyToServerId, m.replyToServerId);
      assert.equal(Boolean(r.voice_transcript), m.type === 'voice');
      assert.equal(r.origin_row, messages.indexOf(m)+1); assert.equal(r.origin_file, inputName);
      assert.equal(r.origin_sha256, digest(source));
    }
  });
});
