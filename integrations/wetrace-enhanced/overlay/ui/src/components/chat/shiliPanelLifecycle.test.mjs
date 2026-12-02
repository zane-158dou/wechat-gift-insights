import test from 'node:test';
import assert from 'node:assert/strict';
import {crc32,deflateRawSync} from 'node:zlib';
import {openArchive,readProgressFile,recentStart,selectArchive} from './shiliArchive.mjs';
import {exportProfileCheckpoint,profileSource,restoreProfileProgress,runProfileSession} from './shiliProfileSession.mjs';

const quote = '我喜欢手冲咖啡';
const messages = [
  {type:1,senderName:'甲',isSelf:false,created_at:'2024-12-31',content:'较早消息'},
  {type:1,senderName:'甲',isSelf:false,created_at:'2025-01-01',content:'是个晴天'},
  {type:1,senderName:'乙',isSelf:false,created_at:'2025-01-30',content:quote},
  {type:244813135921,senderName:'甲',isSelf:false,content:'引用和正文',extra:{replyText:'仅保留回复',quotedContent:'不要归给当前发言人'}},
];
const document = {type:'private',messageCount:messages.length,exportedAt:'2026-05-10',messages};
function zip(entries) {
  let offset=0;const locals=[],central=[];
  for(const [name,content,stored] of entries){
    const raw=Buffer.from(content),encoded=stored?raw:deflateRawSync(raw),filename=Buffer.from(name);
    const l=Buffer.alloc(30),d=Buffer.alloc(46),checksum=crc32(raw);
    l.writeUInt32LE(0x04034b50);l.writeUInt16LE(stored?0:8,8);l.writeUInt32LE(checksum,14);l.writeUInt32LE(encoded.length,18);l.writeUInt32LE(raw.length,22);l.writeUInt16LE(filename.length,26);
    d.writeUInt32LE(0x02014b50);d.writeUInt16LE(stored?0:8,10);d.writeUInt32LE(checksum,16);d.writeUInt32LE(encoded.length,20);d.writeUInt32LE(raw.length,24);d.writeUInt16LE(filename.length,28);d.writeUInt32LE(offset,42);
    locals.push(l,filename,encoded);central.push(d,filename);offset+=l.length+filename.length+encoded.length;
  }
  const dir=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(dir.length,12);end.writeUInt32LE(offset,16);
  return new File([...locals,dir,end],'聊天.zip');
}
const fixture = doc => zip([['chats/thread.json',JSON.stringify(doc)]]);

test('ZIP imports a single chat locally, filters quote provenance, and anchors 30 days to the archive',async()=>{
  const archive=await openArchive(fixture(document));
  assert.deepEqual(archive.range,{start:'2024-12-31',end:'2025-01-30',undated:1});
  assert.equal(archive.exportedAt,'2026-05-10');assert.equal(archive.suggested,-1);assert.match(archive.fingerprint,/^[a-f0-9]{64}$/);
  assert.equal(recentStart(archive.range.end),'2025-01-01');
  assert.throws(()=>selectArchive(archive,'recent',-1),/确认/);
  const recent=selectArchive(archive,'recent',0);
  assert.deepEqual(recent.payload.blob_data.messages.map(m=>[m.source_row,m.role]),[[2,'user'],[3,'assistant']]);
  const all=selectArchive(archive,'all',1);
  assert.equal(all.count,4);assert.equal(all.payload.blob_data.messages[3].content,'仅保留回复');
  assert.equal(all.payload.blob_data.messages[3].role,'assistant');
});

test('single CHAT_DATA entry does not read media; mixed or corrupt ZIPs and wrong files fail',async()=>{
  const archive=zip([['data.js',`window.CHAT_DATA = ${JSON.stringify(messages)};`],['media/large', 'x'.repeat(100000),true]]);
  let read=0; const wrapper={name:archive.name,size:archive.size,slice(a,b){read+=b-a;return archive.slice(a,b)}};
  assert.equal((await openArchive(wrapper)).entry,'data.js');assert.ok(read<archive.size/10);
  await assert.rejects(openArchive(zip([['data.js','window.CHAT_DATA = [];'],['chats/a.json','[]']])),/多个聊天来源/);
  await assert.rejects(openArchive(fixture({...document,messages:messages.map(m=>({...m,isChatRoom:true}))})),/群聊/);
  await assert.rejects(openArchive(new File(['{}'],'报告.json')), /请选择.*ZIP/);
  await assert.rejects(readProgressFile(archive),/进度 JSON/);
  await assert.rejects(readProgressFile(new File(['{"format":"shili-profile-report"}'],'报告.json')),/这是分析报告 JSON/);
  const stored=zip([['chats/a.json',JSON.stringify(document),true]]),bad=new Uint8Array(await stored.arrayBuffer());bad[50]^=1;
  await assert.rejects(openArchive(new File([bad],'bad.zip')), /CRC/);
  const abort=new AbortController();abort.abort();await assert.rejects(openArchive(archive,abort.signal),{name:'AbortError'});
});

test('model session stops at actual request cap; matching progress resumes preflighted without re-sending extraction',async()=>{
  const archive=await openArchive(fixture(document)),selection=selectArchive(archive,'recent',0),settings={mode:'custom',provider:'https://mock.invalid',model:'mock',scope:'full'};
  const source=profileSource(selection.payload,{fingerprint:`${archive.fingerprint}:recent:0`}),checkpoint=[],phases=[];
  const claim={side:1,category:'like',statement:'对方喜欢手冲咖啡',gift_label:'手冲咖啡',basis:'explicit',confidence:'high',status:'current',evidence:[{id:3,quote}]};
  const request=async ({messages,phase})=>{
    const wire=messages[1].content;assert.doesNotMatch(wire,/sender_id|chats\/|甲|乙|mock.invalid/);
    const input=JSON.parse(wire);phases.push(phase);
    if(phase==='audit')return {verdicts:input.claims.map(c=>({claim_id:c.claim_id,verdict:'supported',reason:'原话明确',statement_actor:1,evidence_actor:1,statement_target:null,evidence_target:null}))};
    return {claims:phase==='extract'?[claim]:[],usage:{prompt_tokens:2,completion_tokens:3}};
  };
  const options={signal:new AbortController().signal,request,onProgress:()=>{}};
  await assert.rejects(runProfileSession(source,settings,{...options,checkpoint,maxRequests:1}),{code:'PROFILE_BUDGET'});
  assert.deepEqual(phases,['extract']);assert.equal(checkpoint.length,1);
  const snapshot=await exportProfileCheckpoint(source,settings,checkpoint),file=await readProgressFile(new File([JSON.stringify(snapshot)],'进度.json'));
  await assert.rejects(restoreProfileProgress(file,source,{...settings,model:'different'}),/模型或服务地址/);
  await assert.rejects(restoreProfileProgress(file,{...source,fingerprint:'moved date range'},settings),/日期范围/);
  await assert.rejects(restoreProfileProgress({...file,checksum:'tampered'},source,settings),/校验和/);
  assert.deepEqual(phases,['extract']);
  const restored=await restoreProfileProgress(file,source,settings);
  const report=await runProfileSession(source,settings,{...options,checkpoint:restored,maxRequests:6});
  assert.deepEqual(phases,['extract','audit','synthesis']);assert.equal(report.coverage.processed_complete_messages,2);
  assert.equal(report.usage.cached_requests,1);assert.equal(report.usage.requests,2);assert.equal(report.usage.tokens_complete,false);
});
