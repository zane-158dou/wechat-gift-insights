import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {importChat,rebuildStandardChat,IMPORT_LIMITS} from '../hosted/public/chat-import.mjs';
import {importChatInWorker} from '../hosted/public/import-client.mjs';

const file=(doc,name='chat.json')=>new File([typeof doc==='string'?doc:JSON.stringify(doc)],name);
const chatlab=(messages,extra={})=>({chatlab:{version:'0.0.2',generator:'WeFlow'},meta:{type:'private',platform:'wechat',ownerId:'mine'},members:[{platformId:'peer',accountName:'乙'},{platformId:'mine',accountName:'甲'}],messages,...extra});
const row=(sender,content,type=0,extra={})=>({sender,content,type,timestamp:1738713600,...extra});

test('private import validation counts both discarded records and retained non-text rows',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'shili-import-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'fixture.json');
  const validator=fileURLToPath(new URL('../eval/validate-import-sample.mjs',import.meta.url));
  const samples=[
    {data:chatlab([row('mine','虚构的校验文本'),row('peer','ok'),row('peer','[图片]',1),row('SYSTEM','通知',80)]),
      retained:2,retainedNonText:0,droppedNonText:1},
    {data:[{role:'user',content:'虚构的校验文本'},{role:'assistant',content:'ok'},{role:'assistant',type:34,content:'voice'},{role:'system',content:'通知'}],
      retained:3,retainedNonText:1,droppedNonText:0}
  ];
  for(const sample of samples){
    await writeFile(path,JSON.stringify(sample.data));
    const output=execFileSync(process.execPath,[validator,path],{encoding:'utf8'});
    assert.doesNotMatch(output,/虚构的校验文本/);
    const stats=JSON.parse(output);
    assert.equal(stats.source_messages,4);
    assert.equal(stats.retained_messages,sample.retained);
    assert.equal(stats.eligible_messages,2);
    assert.equal(stats.omitted_messages,4-sample.retained);
    assert.equal(stats.omitted_by_reason.system,1);
    assert.equal(stats.omitted_by_reason.non_text,sample.droppedNonText);
    assert.equal(stats.retained_non_text,sample.retainedNonText);
    assert.equal(stats.excluded_media,1);
    assert.equal(stats.network_requests,0);
  }
});

test('ChatLab distinguishes its TEXT=0 from IMAGE=1 and preserves platform identities and replies',async()=>{
  const raw=JSON.stringify(chatlab([
    row('peer','我不喜欢甜茶',0,{platformMessageId:'9223372036854775806'}),
    row('mine','那就无糖的',25,{platformMessageId:'9223372036854775807',replyToMessageId:'9223372036854775806'}),
    row('mine','图片里写着我想要钻戒',1),
    row('SYSTEM','系统提示',80),row('peer','',0)
  ])).replace('"9223372036854775806"','9223372036854775806');
  const parsed=await importChat(file(raw));
  assert.deepEqual(parsed.names,['甲','乙']);
  assert.deepEqual(parsed.rows.map(r=>r.side),[1,0]);
  assert.deepEqual(parsed.rows.map(r=>r.id),[1,2]);
  assert.equal(parsed.rows[0].serverId,'9223372036854775806');
  assert.equal(parsed.rows[1].replyToServerId,'9223372036854775806');
  assert.equal(parsed.total,5);assert.equal(parsed.eligibleCount,2);assert.equal(parsed.omitted,3);
  assert.deepEqual(parsed.omittedByReason,{system:1,empty:1,non_text:1,unknown_sender:0,ambiguous_sender:0});
  assert.equal(parsed.source,'chatlab');assert.equal(parsed.orderOnly,false);
  assert.match(parsed.fingerprint,/^sha256-tree-v1:[a-f0-9]{64}$/);
});

test('ChatLab rejects groups, malformed owners, unsupported versions, unsafe timestamps, and partial pages',async()=>{
  for(const [doc,error] of [
    [chatlab([row('mine','a'),row('peer','b')],{meta:{type:'group'}}),/双人/],
    [chatlab([row('mine','a'),row('peer','b')],{meta:{type:'private',ownerId:'missing'}}),/ownerId/],
    [chatlab([row('mine','a'),row('peer','b')],{chatlab:{version:'1.0.0'}}),/版本/],
    [chatlab([row('mine','a'),row('third','c')]),/双人/],
    [chatlab([row('mine','a',0,{timestamp:1738713600000})]),/秒级/],
    [chatlab([row('mine','a')],{sync:{hasMore:true}}),/更多消息/],
  ]) await assert.rejects(importChat(file(doc)),error);
});

test('WeFlow HTTP JSON maps isSend, raw localType and reply IDs without parsing XML',async()=>{
  const messages=[
    {localId:11,serverId:'9000000000000000001',localType:1,createTime:1738713600,isSend:0,senderUsername:'peer',content:'我想要手写卡片'},
    {localId:12,serverId:'9000000000000000002',localType:244813135921,createTime:1738713610,isSend:1,senderUsername:'mine',content:'好呀',parsedContent:'好呀',replyToMessageId:'9000000000000000001'},
    {localId:13,localType:3,createTime:1738713620,isSend:0,senderUsername:'peer',content:'[图片]'},
  ];
  const parsed=await importChat(file({success:true,talker:'peer',hasMore:false,messages}));
  assert.equal(parsed.source,'weflow');assert.deepEqual(parsed.rows.map(r=>r.side),[1,0]);
  assert.equal(parsed.rows[1].replyToServerId,'9000000000000000001');
  assert.equal(parsed.total,3);assert.equal(parsed.omittedByReason.non_text,1);
  await assert.rejects(importChat(file({success:true,talker:'peer',hasMore:true,messages})),/更多消息/);
});

test('portable JSON retains original row IDs and non-text exclusion after name edits and A/B swaps',async()=>{
  const parsed=await importChat(file([{role:'system',content:'系统'},{role:'user',content:'我喜欢茶'},{role:'assistant',type:34,content:'voice'},{role:'assistant',content:'我想要画册'}]));
  parsed.names=['乙的新称呼','甲的新称呼'];parsed.rows=parsed.rows.map(row=>({...row,side:1-row.side}));
  const round=await importChat(rebuildStandardChat(parsed));
  assert.deepEqual(round.rows.map(r=>r.id),[2,3,4]);
  assert.deepEqual(round.rows.map(r=>r.side),[1,0,0]);
  assert.deepEqual(round.rows.map(r=>r.eligible),[true,false,true]);
  assert.deepEqual(round.names,parsed.names);
  assert.equal(round.eligibleCount,2);
  await assert.rejects(importChat(file({blob_type:'chat',blob_data:{messages:[{role:'user',content:'a',source_row:5},{role:'assistant',content:'b',source_row:5}]}})),/source_row/);
});

test('UTF-8 BOM and GB18030 convert losslessly while fingerprints identify exact input bytes',async()=>{
  const text='我喜欢茶',suffix='"},{"role":"assistant","content":"ok"}]';
  const gb=new File([Buffer.from('[{"role":"user","content":"'),Buffer.from('ced2cfb2bbb6b2e8','hex'),Buffer.from(suffix)],'windows.json');
  const utf=file('\ufeff[{"role":"user","content":"'+text+suffix,'mac.json');
  const a=await importChat(gb),b=await importChat(utf),c=await importChat(new File([utf],'renamed.json'));
  assert.equal(a.rows[0].text,text);assert.equal(b.rows[0].text,text);
  assert.equal(a.encoding,'gb18030');assert.equal(b.encoding,'utf-8');
  assert.notEqual(a.fingerprint,b.fingerprint);assert.equal(b.fingerprint,c.fingerprint);
  assert.ok(a.warnings.some(w=>w.includes('GB18030')));
  await assert.rejects(importChat(new File([Uint8Array.of(255,254,91,0)],'utf16.json')),/UTF-16/);
});

test('CSV, TXT and non-executed HTML share the structured report row contract',async()=>{
  for(const format of ['csv','txt','html']) {
    const bytes=await readFile(new URL('../examples/birthday-chat.'+format,import.meta.url));
    const result=await importChat(new File([bytes],'birthday-chat.'+format));
    assert.equal(result.source,format);assert.equal(result.rows.length,12);
    assert.ok(result.rows.every(r=>Number.isSafeInteger(r.id)&&[0,1].includes(r.side)&&typeof r.text==='string'));
    assert.ok(result.rows.some(r=>r.side===0));assert.ok(result.rows.some(r=>r.side===1));
    const round=await importChat(result.standard);
    assert.deepEqual(round.rows.map(r=>[r.id,r.side,r.text]),result.rows.map(r=>[r.id,r.side,r.text]));
  }
  globalThis.__importScriptRan=false;
  const html='<article class="message" data-sender="甲"><p class="content">喜欢茶<script>globalThis.__importScriptRan=true</script></p></article><article class="message" data-sender="乙"><p class="content">想要画册</p></article>';
  const parsed=await importChat(file(html,'safe.html'));
  assert.equal(globalThis.__importScriptRan,false);assert.equal(parsed.rows[0].text,'喜欢茶');
  delete globalThis.__importScriptRan;
});

test('same-side labels, missing senders, third participants, and mixed sessions fail closed',async()=>{
  for(const [name,content,error] of [
    ['same.csv','sender,isSelf,text\n甲,true,a\n乙,true,b',/方向/],
    ['missing.csv','timestamp,text\n2026-11-30,a',/发送者/],
    ['group.txt','甲: a\n乙: b\n丙: c',/两位/],
    ['mixed.json',JSON.stringify([{role:'user',content:'a',session:'one'},{role:'assistant',content:'b',session:'two'}]),/多个会话/],
  ]) await assert.rejects(importChat(file(content,name)),error);
});

test('untimed known-sender lines cannot become the preceding timed speaker’s preferences',async()=>{
  for(const text of [
    '2026-11-30 12:00 甲: 今天聊聊礼物\n2026-11-30 12:01 乙: 好的\n甲: 我想要香水',
    '2026-11-30 12:00 甲: 今天聊聊礼物\n乙: 我想要香水',
    '2026-11-30 12:00 甲: 今天聊聊礼物\n对方: 我想要香水',
  ]) await assert.rejects(importChat(file(text,'mixed.txt')),/未带时间的发送者行/);
  const valid=await importChat(file('2026-11-30 12:00 甲: 今天聊聊礼物\n2026-11-30 12:01 乙: 我想要水杯\n颜色: 蓝色','valid.txt'));
  assert.equal(valid.rows[1].text,'我想要水杯\n颜色: 蓝色');
  const repaired=await importChat(file('2026-11-30 12:00 甲: 今天聊聊礼物\n[] 乙: 我想要香水','repaired.txt'));
  assert.equal(repaired.rows[1].side,1);assert.equal(repaired.rows[1].text,'我想要香水');
});

test('capacity and token guards reject oversized data rather than silently truncating it',async()=>{
  await assert.rejects(importChat(file([{role:'user',content:'a'.repeat(IMPORT_LIMITS.max_message_chars+1)}])),/256,000/);
  await assert.rejects(importChat(file('['+JSON.stringify({role:'user',content:'a'})+','+'{"role":"assistant","content":"b"},'.repeat(60000).slice(0,-1)+']')),/60,000/);
  await assert.rejects(importChat(file('{"messages":[{"role":"user","content":"a"}],"ignored":'+ '['.repeat(70)+'0'+']'.repeat(70)+'}')),/嵌套/);
  await assert.rejects(importChat(file('{"messages":[{"role":"user","content":"a"}],"avatar":"'+'a'.repeat(IMPORT_LIMITS.max_token_chars)+'"}')),/字段过大/);
});

test('direct and Worker-compatible imports respect preflight and in-progress cancellation',async()=>{
  const stop=new AbortController();stop.abort();
  const sample=file([{role:'user',content:'a'},{role:'assistant',content:'b'}]);
  await assert.rejects(importChat(sample,{signal:stop.signal}),{name:'AbortError'});
  await assert.rejects(importChatInWorker(sample,{signal:stop.signal}),{name:'AbortError'});
  const active=new AbortController();
  await assert.rejects(importChat(sample,{signal:active.signal,onProgress:()=>active.abort()}),{name:'AbortError'});
  const result=await importChatInWorker(sample);assert.equal(result.importInfo.worker,false);
});

test('20k and 60k fictional messages retain the last record, evidence IDs and both speakers',async t=>{
  for(const count of [20000,60000]) {
    const source=new File(['[',Array.from({length:count},(_,i)=>JSON.stringify({role:i%2?'assistant':'user',content:i===count-1?'最后一条：我已经有了旅行杯':'虚构聊天：我喜欢实用礼物',created_at:'2026-11-30T12:00:00+08:00'})).join(','),']'],'capacity.json');
    const started=performance.now();let last=0;
    const out=await importChat(source,{onProgress:(done,total)=>{assert.ok(done>last&&done<=total);last=done;}});
    assert.equal(out.total,count);assert.equal(out.eligibleCount,count);assert.equal(out.rows.at(-1).id,count);
    assert.equal(out.rows.at(-1).text,'最后一条：我已经有了旅行杯');assert.deepEqual(out.counts,[count/2,count/2]);
    assert.equal(last,source.size);
    t.diagnostic(JSON.stringify({format:'structured-json',messages:count,bytes:source.size,import_ms:Math.round(performance.now()-started),real_model:false}));
  }
});
