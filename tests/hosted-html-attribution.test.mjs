import test from 'node:test';
import assert from 'node:assert/strict';
import {parseRecords,inspectRecords,normalizeRecords} from '../hosted/core.mjs';

const parse = html => parseRecords(html,'html').records;

test('HTML class-based outgoing/incoming bubbles without nicknames map both speakers',async()=>{
  const rows=parse('<div class="message sent"><span class="content">我喜欢咖啡</span></div><div class="message received"><span class="content">我想要便携磨豆机</span></div>');
  const info=inspectRecords(rows,'html');
  assert.equal(info.message_count,2);
  assert.equal(info.unattributed_count,0);
  assert.equal(info.has_direction,true);
  assert.deepEqual(info.direction_counts,{self:1,partner:1});
  const result=await normalizeRecords(rows,'html');
  assert.deepEqual(result.messages.map(m=>m.role),['self','partner']);
});
test('HTML explicit direction attributes work without sender nicknames',async()=>{
  const rows=parse('<div data-content="你好" data-is-self="1"></div><div data-content="我想买茶杯" data-is-send="0"></div>');
  assert.equal(inspectRecords(rows,'html').unattributed_count,0);
  assert.deepEqual((await normalizeRecords(rows,'html')).messages.map(m=>m.role),['self','partner']);
});
test('unlabelled HTML cannot guess speakers from manually entered names',async()=>{
  const rows=parse('<div class="message"><span class="content">第一个发言</span></div><div class="message"><span class="content">第二个发言</span></div>');
  const inspection=inspectRecords(rows,'html');
  assert.equal(inspection.unattributed_count,2);
  assert.equal(inspection.has_direction,false);
  await assert.rejects(normalizeRecords(rows,'html',{self_name:'用户自己',partner_name:'文件标题'}),/缺少发言人昵称和发送方向/);
});
test('one-sided HTML cannot produce an inaccurate two-party report',async()=>{
  const rows=parse('<div data-sender="对方">我喜欢咖啡</div><div data-sender="对方">我喜欢茶</div>');
  await assert.rejects(normalizeRecords(rows,'html',{self_name:'我',partner_name:'对方'}),/只识别到聊天的一方/);
});
test('conflicting CSS/explicit HTML directions fail closed',()=>{
  assert.throws(()=>parse('<div class="message sent" data-is-self="0"><span class="content">你好</span></div>'),/矛盾/);
});
