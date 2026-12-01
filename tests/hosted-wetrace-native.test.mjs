import test from 'node:test';
import assert from 'node:assert/strict';
import {parseRecords,inspectRecords,normalizeRecords} from '../hosted/core.mjs';
import {extractWetraceJsonFromZip} from '../hosted/zip-reader.mjs';
import {importChat} from '../hosted/public/chat-import.mjs';
import {deflateRawSync} from 'node:zlib';

const messages=[
  {type:1,typeName:'text',createTime:1736000000,senderName:'甲',isSelf:false,content:'喜欢手写卡片'},
  {type:1,typeName:'text',createTime:1736000001,senderName:'乙',isSelf:false,content:'我想买便携磨豆机'},
  {type:244813135921,typeName:'type_244813135921',createTime:1736000002,senderName:'甲',isSelf:false,content:'回复内容和引用混合',extra:{replyText:'我知道了',quotedContent:'这句是乙说的'}},
  {type:34,typeName:'voice',createTime:1736000003,senderName:'乙',isSelf:false,content:'[语音]',extra:{transcription:'喜欢露营'}},
  {type:3,typeName:'image',createTime:1736000004,senderName:'甲',isSelf:false,content:'[图片]',extra:{kind:'image'}},
  {type:10000,typeName:'system',createTime:1736000005,senderName:null,isSelf:false,content:'撤回提示'}
];
const document=()=>JSON.stringify({type:'private',messageCount:messages.length,exportedAt:'2026-11-23 00:00:00',displayName:'测试私聊',messages});
test('Wetrace JSON ignores untrustworthy uniformly-false isSelf and preserves speakers',async()=>{
  const parsed=parseRecords(document(),'json'),info=inspectRecords(parsed.records,'json');
  assert.deepEqual(info.speakers,['甲','乙']);assert.equal(info.has_direction,false);
  assert.equal(info.message_count,4);
  assert.equal(info.unknown_sender_count,1);
  assert.equal(info.unsupported_media_count,1);
  assert.match(info.warnings.join(' '),/isSelf/);
  const normalized=await normalizeRecords(parsed.records,'json',{self_name:'甲',partner_name:'乙'});
  assert.deepEqual(normalized.messages.map(m=>m.role),['self','partner','self','partner']);
  assert.deepEqual(normalized.messages.map(m=>m.text),['喜欢手写卡片','我想买便携磨豆机','我知道了','喜欢露营']);
});
test('Wetrace header mismatch is rejected instead of silently missing messages',()=>{
  const doc=JSON.parse(document());doc.messageCount+=1;
  assert.throws(()=>parseRecords(JSON.stringify(doc),'json'),/数量/);
});
test('native Wetrace metadata cannot hide mixed sessions or message-level groups',()=>{
  const doc=JSON.parse(document());doc.messages[0].talker='session-one';doc.messages[1].talker='session-two';
  assert.throws(()=>inspectRecords(parseRecords(JSON.stringify(doc),'json').records,'json'),/会话/);
  doc.messages[1].isChatRoom=true;
  assert.throws(()=>parseRecords(JSON.stringify(doc),'json'),/私聊/);
});
test('generic JSON remains supported without the Wetrace marker',async()=>{
  const data=JSON.stringify([{sender:'甲',isSelf:true,text:'想去旅行'},{sender:'乙',isSelf:false,text:'喜欢徒步'}]);
  const parsed=parseRecords(data,'json');
  assert.equal(inspectRecords(parsed.records,'json').has_direction,true);
  assert.equal((await normalizeRecords(parsed.records,'json',{self_name:'甲',partner_name:'乙'})).messages.length,2);
});
const crcTable=new Uint32Array(256);
for(let i=0;i<256;i++){let c=i;for(let k=0;k<8;k++)c=(c&1)?0xedb88320^(c>>>1):c>>>1;crcTable[i]=c>>>0;}
function crc(bytes){let n=0xffffffff;for(const b of bytes)n=crcTable[(n^b)&255]^(n>>>8);return (n^0xffffffff)>>>0;}
function buildArchive(files){
  let off=0;const locals=[],dirs=[];
  for(const {name,content,method=8,descriptor=false} of files){
    const title=Buffer.from(name,'utf8'),input=Buffer.from(content),body=method===8?deflateRawSync(input):input;
    const check=crc(input),flag=0x800|(descriptor?8:0);
    const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);
    local.writeUInt16LE(flag,6);local.writeUInt16LE(method,8);local.writeUInt32LE(descriptor?0:check,14);
    local.writeUInt32LE(descriptor?0:body.length,18);local.writeUInt32LE(descriptor?0:input.length,22);local.writeUInt16LE(title.length,26);
    const trailer=Buffer.alloc(descriptor?16:0);
    if(descriptor){trailer.writeUInt32LE(0x08074b50,0);trailer.writeUInt32LE(check,4);trailer.writeUInt32LE(body.length,8);trailer.writeUInt32LE(input.length,12);}
    const directory=Buffer.alloc(46);directory.writeUInt32LE(0x02014b50,0);directory.writeUInt16LE(20,4);directory.writeUInt16LE(20,6);
    directory.writeUInt16LE(flag,8);directory.writeUInt16LE(method,10);directory.writeUInt32LE(check,16);
    directory.writeUInt32LE(body.length,20);directory.writeUInt32LE(input.length,24);directory.writeUInt16LE(title.length,28);
    directory.writeUInt32LE(off,42);locals.push(local,title,body,trailer);dirs.push(directory,title);
    off+=local.length+title.length+body.length+trailer.length;
  }
  const dir=Buffer.concat(dirs),eocd=Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50,0);eocd.writeUInt16LE(files.length,8);eocd.writeUInt16LE(files.length,10);
  eocd.writeUInt32LE(dir.length,12);eocd.writeUInt32LE(off,16);
  return new Blob([...locals,dir,eocd]);
}
test('complete archive imports the root CHAT_DATA array without reading media',async()=>{
  const rows=messages.map(m=>({...m,talker:'peer',isChatRoom:false}));
  const body=JSON.stringify(rows),zip=buildArchive([{name:'data.js',content:` window.CHAT_DATA = ${body};\n`},{name:'media/ignored',method:0,content:'x'.repeat(100000)}]);
  let read=0;
  const result=await importChat({name:'export.zip',size:zip.size,slice(a,b){read+=b-a;return zip.slice(a,b);}});
  assert.equal(result.importInfo.archive_entry,'data.js');assert.equal(result.total,rows.length);
  assert.equal(result.rows.filter(r=>r.voice_transcript).length,1);assert.ok(read<zip.size/10);
});
test('complete archive rejects ambiguous sources and non-literal data.js',async()=>{
  const entry={name:'data.js',content:'window.CHAT_DATA = [];'};
  for(const other of [entry,{name:'chats/a.json',content:'[]'}])
    await assert.rejects(importChat(buildArchive([entry,other])),/多个聊天/);
  await assert.rejects(importChat(buildArchive([{...entry,name:'media/data.js'}])),/未找到/);
  for(const content of ['const CHAT_DATA = [];','window.CHAT_DATA = []; extra();','window.CHAT_DATA = []; window.CHAT_DATA = [];','window.CHAT_DATA = [undefined];'])
    await assert.rejects(importChat(buildArchive([{...entry,content}])));
});
test('Wetrace ZIP extracts only chats/*.json; ignores contacts and large media',async()=>{
  const zip=buildArchive([
    {name:'export/contacts.json',content:'{"private":"not-chat"}'},
    {name:'export/chats/test.json',content:document()},
    {name:'export/chats/test.media/media/photo.jpg',content:'fake-media-content'.repeat(15000)}
  ]);
  const data=await extractWetraceJsonFromZip(zip);
  assert.equal(data.sourceName,'export/chats/test.json');
  assert.equal(new TextDecoder().decode(data.bytes),document());
});
test('multiple chats in ZIP require explicit selection',async()=>{
  const zip=buildArchive([{name:'export/chats/a.json',content:document()},{name:'export/chats/b.json',content:document()}]);
  await assert.rejects(extractWetraceJsonFromZip(zip),/多个聊天/);
  await assert.rejects(importChat(new File([zip],'multiple.zip')),/多个聊天/);
});

test('active structured importer accepts a single-chat ZIP with exact omission counts and stable selected-chat hash',async()=>{
  const zip=buildArchive([{name:'export/chats/test.json',content:document()},{name:'media/ignored.jpg',content:'image'}]);
  const a=await importChat(new File([zip],'export.zip')),b=await importChat(new File([document()],'test.json'));
  assert.equal(a.total,6);assert.equal(a.rows.length,4);assert.equal(a.omitted,2);
  assert.equal(a.importInfo.archive_entry,'export/chats/test.json');assert.equal(a.importInfo.fingerprint_scope,'selected_chat_bytes');
  assert.equal(a.fingerprint,b.fingerprint);assert.deepEqual(a.rows,b.rows);
});

test('Wetrace ZIP supports stored files and streaming data descriptors',async()=>{
  for(const options of [{method:0},{method:8,descriptor:true},{method:0,descriptor:true}]){
    const zip=buildArchive([{name:'export/chats/test.json',content:document(),...options}]);
    const result=await extractWetraceJsonFromZip(zip);
    assert.equal(new TextDecoder().decode(result.bytes),document());
  }
});

async function damagedArchive(mutator,content=document()){
  const zip=buildArchive([{name:'export/chats/test.json',content}]);
  const bytes=Buffer.from(await zip.arrayBuffer()),eocd=bytes.length-22,central=bytes.readUInt32LE(eocd+16);
  mutator(bytes,central,eocd);
  return new Blob([bytes]);
}

test('ZIP rejects large advertised compressed data before selecting that range',async()=>{
  const zip=await damagedArchive((bytes,central)=>{
    bytes.writeUInt32LE(200*1024*1024,central+20);bytes.writeUInt32LE(200*1024*1024,18);
  });
  const reads=[],file={size:zip.size,slice(start,end){reads.push(end-start);return zip.slice(start,end);}};
  await assert.rejects(extractWetraceJsonFromZip(file),/压缩数据超过 33 MiB/);
  assert.ok(Math.max(...reads)<1024*1024);
});

test('ZIP validates local header, directory boundaries and entry counts',async t=>{
  const cases=[
    ['compression mismatch',(b)=>b.writeUInt16LE(0,8),/压缩信息不一致/],
    ['flag mismatch',(b)=>b.writeUInt16LE(0,6),/压缩信息不一致/],
    ['name mismatch',(b)=>b[30]=88,/文件名与目录不一致/],
    ['length mismatch',(b)=>b.writeUInt32LE(1,22),/大小或校验值不一致/],
    ['central overlaps trailer',(b,c,e)=>b.writeUInt32LE(e-c+1,e+12),/ZIP64|损坏/],
    ['disk count mismatch',(b,c,e)=>b.writeUInt16LE(2,e+8),/条目数量不一致/],
    ['local offset inside directory',(b,c)=>b.writeUInt32LE(c,c+42),/位置无效/],
  ];
  for(const [label,mutate,error] of cases)await t.test(label,async()=>{
    await assert.rejects(extractWetraceJsonFromZip(await damagedArchive(mutate)),error);
  });
});

test('ZIP stops inflation at the declared output length and checks CRC',async()=>{
  const inflated=await damagedArchive((bytes,central)=>{
    bytes.writeUInt32LE(16,22);bytes.writeUInt32LE(16,central+24);
  },'X'.repeat(1024*1024));
  await assert.rejects(extractWetraceJsonFromZip(inflated),/超过声明大小/);
  const crcMismatch=await damagedArchive((bytes,central)=>{
    bytes.writeUInt32LE(123,14);bytes.writeUInt32LE(123,central+16);
  });
  await assert.rejects(extractWetraceJsonFromZip(crcMismatch),/CRC 校验失败/);
});

test('ZIP does not read unrelated media bodies for a normal export',async()=>{
  const media='fake-media-body'.repeat(10000);
  const zip=buildArchive([{name:'export/chats/test.json',content:document()},
    {name:'export/chats/test.media/photo.jpg',content:media,method:0}]);
  const secondHeader=30+Buffer.byteLength('export/chats/test.json')+deflateRawSync(Buffer.from(document())).length;
  const mediaStart=secondHeader+30+Buffer.byteLength('export/chats/test.media/photo.jpg'),mediaEnd=mediaStart+Buffer.byteLength(media);
  const reads=[],file={size:zip.size,slice(start,end){reads.push([start,end]);return zip.slice(start,end);}};
  await extractWetraceJsonFromZip(file);
  assert.ok(reads.every(([start,end])=>end<=mediaStart||start>=mediaEnd));
  assert.ok(reads.reduce((sum,[start,end])=>sum+end-start,0)<zip.size/10);
});
