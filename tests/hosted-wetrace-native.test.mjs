import test from 'node:test';
import assert from 'node:assert/strict';
import {parseRecords,inspectRecords,normalizeRecords} from '../hosted/core.mjs';
import {extractWetraceJsonFromZip} from '../hosted/zip-reader.mjs';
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
  for(const {name,content,method=8} of files){
    const title=Buffer.from(name,'utf8'),input=Buffer.from(content),body=method===8?deflateRawSync(input):input;
    const check=crc(input),flag=0x800;
    const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);
    local.writeUInt16LE(flag,6);local.writeUInt16LE(method,8);local.writeUInt32LE(check,14);
    local.writeUInt32LE(body.length,18);local.writeUInt32LE(input.length,22);local.writeUInt16LE(title.length,26);
    const directory=Buffer.alloc(46);directory.writeUInt32LE(0x02014b50,0);directory.writeUInt16LE(20,4);directory.writeUInt16LE(20,6);
    directory.writeUInt16LE(flag,8);directory.writeUInt16LE(method,10);directory.writeUInt32LE(check,16);
    directory.writeUInt32LE(body.length,20);directory.writeUInt32LE(input.length,24);directory.writeUInt16LE(title.length,28);
    directory.writeUInt32LE(off,42);locals.push(local,title,body);dirs.push(directory,title);
    off+=local.length+title.length+body.length;
  }
  const dir=Buffer.concat(dirs),eocd=Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50,0);eocd.writeUInt16LE(files.length,8);eocd.writeUInt16LE(files.length,10);
  eocd.writeUInt32LE(dir.length,12);eocd.writeUInt32LE(off,16);
  return new Blob([...locals,dir,eocd]);
}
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
});
