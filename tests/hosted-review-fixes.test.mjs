import test from 'node:test';
import assert from 'node:assert/strict';
import {parseRecords, normalizeRecords, inspectRecords, analyzeConversation, recommendForReport, reviewReport, timestamp} from '../hosted/core.mjs';

async function conversation(text,options={self_name:'我',partner_name:'小满'}){
  const parsed=parseRecords(text,'txt');return normalizeRecords(parsed.records,parsed.format,options);
}
async function ideas(text){
  const report=await analyzeConversation(await conversation(text));
  // The user explicitly verifies the gift-relevant candidates in this
  // recommendation test; rule-only candidates must not automatically drive it.
  const confirmed=reviewReport(report,report.profiles.partner.preferences.filter(p=>['like','want'].includes(p.kind)).map(p=>({role:'partner',action:'add',kind:p.kind,label:p.label})));
  return recommendForReport(confirmed,{occasion:'生日',budget:300}).gifts.ideas.map(idea=>idea.title);
}

test('unpadded dates and hours keep their time',()=>{
  for(const raw of ['2026/11/3 9:05','2026-11-3 09:05','2026-11-03 9:05:00'])
    assert.equal(timestamp(raw),'2026-11-03T01:05:00.000Z',raw);
});

test('untimed speaker lines folded into a timed message are reported and not silent',async()=>{
  const text='[2026-11-03 20:10] 我: 周末有空吗？\n小满: 我最近特别想买一个拍立得。\n我: 好呀\n';
  const {records}=parseRecords(text,'txt');
  assert.ok(inspectRecords(records,'txt').warnings.some(w=>w.includes('并入上一条')&&w.includes('小满')));
  await assert.rejects(conversation(text),/只识别到聊天的一方/);
});

test('ordinary pasted lists inside a timed message do not warn',()=>{
  const {records}=parseRecords('[2026-11-03 20:10] 我: 清单\n颜色：蓝色\n[2026-11-03 20:13] 小满: 收到了','txt');
  assert.ok(!inspectRecords(records,'txt').warnings.some(w=>w.includes('并入上一条')));
});

test('typed partner name is anonymized even when not detected as a speaker',async()=>{
  const chat=await conversation('[2026-11-03 20:10] 小满: 在吗\n[2026-11-03 20:11] 我: 在\n小满: 我最近特别想买一个拍立得。\n');
  assert.ok(chat.messages.every(m=>!m.text.includes('小满')));
});

test('nickname that is also an ordinary word is reported',()=>{
  const {records}=parseRecords('我: 你喜欢什么？\n咖啡: 我特别喜欢手冲咖啡。\n','txt');
  assert.ok(inspectRecords(records,'txt').warnings.some(w=>w.includes('昵称「咖啡」')));
});

test('milk tea does not produce tea-leaf directions',async()=>{
  const milk=await ideas('小满: 我特别喜欢喝奶茶。\n我: 好\n');
  assert.ok(!milk.includes('茶叶小份品鉴组合')&&!milk.includes('便携泡茶杯'));
  assert.ok((await ideas('小满: 我特别喜欢喝绿茶。\n我: 好\n')).includes('茶叶小份品鉴组合'));
});

test('single-character components do not block gift directions',async()=>{
  assert.ok((await ideas('小满: 我特别喜欢阅读。\n小满: 家里已经有书桌了。\n我: 好\n')).includes('指定书单中的纸质书'));
});
