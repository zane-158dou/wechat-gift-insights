/* Adapted from hosted/zip-reader.mjs; reads one chat entry without opening media. */
/* Keep in sync with the hosted reader's decompression and integrity checks. */
export const MAX_ZIP_BYTES=512*1024*1024, MAX_DATA_JS_ZIP_BYTES=1024*1024*1024;
const MAX_CHAT_JSON_BYTES=32*1024*1024;
// Deflate can be slightly larger than its input. Bound the compressed range
// independently of the advertised output size before reading any payload.
const MAX_COMPRESSED_JSON_BYTES=MAX_CHAT_JSON_BYTES+1024*1024;
const MAX_CENTRAL_BYTES=4*1024*1024;
const u16=(v,o)=>v.getUint16(o,true),u32=(v,o)=>v.getUint32(o,true);
const utf8=new TextDecoder('utf-8',{fatal:true});
const CRC_TABLE=new Uint32Array(256);
for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;CRC_TABLE[n]=c>>>0;}
function crc32(bytes){let crc=0xffffffff;for(const b of bytes)crc=CRC_TABLE[(crc^b)&255]^(crc>>>8);return (crc^0xffffffff)>>>0;}
function ensure(test,message){if(!test)throw new Error(message);}
async function readPart(file,start,count){
  ensure(Number.isSafeInteger(start)&&Number.isSafeInteger(count)&&start>=0&&count>=0&&start+count<=file.size,'ZIP 数据位置无效。');
  const bytes=new Uint8Array(await file.slice(start,start+count).arrayBuffer());
  ensure(bytes.length===count,'ZIP 文件读取不完整，请重新选择文件。');
  return bytes;
}
// Strip only the fixed ASCII envelope. Never evaluate a data.js entry.
function chatArray(bytes){
  let i=0,end=bytes.length;
  const space=b=>b===32||b===9||b===10||b===13;
  const skip=()=>{while(i<end&&space(bytes[i]))i++;};
  const error='data.js 必须仅包含 window.CHAT_DATA = JSON数组;';
  skip();
  for(const c of 'window.CHAT_DATA')ensure(bytes[i++]===c.charCodeAt(0),error);
  skip();ensure(bytes[i++]===61,error);skip();ensure(bytes[i]===91,error);
  while(end>i&&space(bytes[end-1]))end--;
  ensure(bytes[--end]===59,error);
  while(end>i&&space(bytes[end-1]))end--;
  ensure(bytes[end-1]===93,error);
  return bytes.subarray(i,end);
}
export async function extractWetraceJsonFromZip(file, signal){
  signal?.throwIfAborted();
  ensure(file&&Number.isSafeInteger(file.size)&&typeof file.slice==='function','请选择 Wetrace ZIP 文件。');
  ensure(file.size>22,'文件不是有效的聊天记录 ZIP，或压缩包不完整。');
  ensure(file.size<=MAX_DATA_JS_ZIP_BYTES,'ZIP 文件最大支持 1 GiB。');
  // Most exports have no ZIP comment; read only the fixed trailer first.
  let size=22,start=file.size-size,tail=await readPart(file,start,size);
  if(u32(new DataView(tail.buffer,tail.byteOffset,tail.byteLength),0)!==0x06054b50||u16(new DataView(tail.buffer,tail.byteOffset,tail.byteLength),20)!==0){
    size=Math.min(65557,file.size);start=file.size-size;tail=await readPart(file,start,size);
  }
  const tailView=new DataView(tail.buffer,tail.byteOffset,tail.byteLength);
  let eocd=-1;
  for(let i=size-22;i>=0;i--)if(u32(tailView,i)===0x06054b50&&i+22+u16(tailView,i+20)===size){eocd=i;break;}
  ensure(eocd>=0,'ZIP 中央目录未找到，请检查压缩包是否完整。');
  ensure(u16(tailView,eocd+4)===0&&u16(tailView,eocd+6)===0,'暂不支持分卷 ZIP，请重新导出为单个 ZIP。');
  const entriesCount=u16(tailView,eocd+10),centralBytes=u32(tailView,eocd+12),centralOffset=u32(tailView,eocd+16);
  ensure(u16(tailView,eocd+8)===entriesCount,'ZIP 分卷信息或条目数量不一致。');
  ensure(entriesCount>0&&entriesCount<=10000&&centralBytes<=MAX_CENTRAL_BYTES,'ZIP 文件清单异常或过大。');
  ensure(centralOffset!==0xffffffff&&centralBytes!==0xffffffff&&centralOffset+centralBytes<=start+eocd,'暂不支持 ZIP64 或损坏的 ZIP。');
  const dir=await readPart(file,centralOffset,centralBytes),view=new DataView(dir.buffer,dir.byteOffset,dir.byteLength);
  const matches=[];let cursor=0;
  for(let i=0;i<entriesCount;i++){
    ensure(cursor+46<=dir.length&&u32(view,cursor)===0x02014b50,'ZIP 中央目录条目损坏。');
    const flags=u16(view,cursor+8),method=u16(view,cursor+10),checksum=u32(view,cursor+16),compressed=u32(view,cursor+20),uncompressed=u32(view,cursor+24);
    const nameLen=u16(view,cursor+28),extraLen=u16(view,cursor+30),commentLen=u16(view,cursor+32),localOffset=u32(view,cursor+42);
    const end=cursor+46+nameLen+extraLen+commentLen;
    ensure(end<=dir.length,'ZIP 目录文件名数据不完整。');
    const nameBytes=dir.subarray(cursor+46,cursor+46+nameLen);
    let name;
    try{name=utf8.decode(nameBytes);}catch{throw new Error('ZIP 文件名不是 UTF-8，请使用 WeTrace 重新导出单聊 ZIP。');}
    if((name==='data.js' && nameBytes.length===7)||/(?:^|\/)chats\/[^/]+\.json$/iu.test(name)){
      ensure(u16(view,cursor+34)===0,'暂不支持分卷 ZIP，请重新导出为单个 ZIP。');
      matches.push({name,nameBytes,flags,method,checksum,compressed,uncompressed,localOffset});
    }
    cursor=end;
  }
  ensure(cursor===dir.length,'ZIP 中央目录长度与条目数量不一致。');
  ensure(matches.length>0,'ZIP 中未找到 chats/*.json 或根目录 data.js。');
  ensure(matches.length===1,'ZIP 包含多个聊天来源，请单独导出一个单聊。');
  const entry=matches[0];
  ensure(file.size<=MAX_ZIP_BYTES||entry.name==='data.js','仅根目录 data.js 单聊 ZIP 可超过 512 MiB。');
  ensure(!(entry.flags&(1|0x40|0x2000)),'暂不支持加密 ZIP，请重新导出未加密的单聊 ZIP。');
  ensure(entry.method===0||entry.method===8,'聊天 JSON 使用了不支持的 ZIP 压缩方式。');
  ensure(entry.compressed!==0xffffffff&&entry.uncompressed!==0xffffffff&&entry.uncompressed<=MAX_CHAT_JSON_BYTES,'聊天 JSON 解压后超过 32 MiB，需分段导出。');
  ensure(entry.compressed<=MAX_COMPRESSED_JSON_BYTES,'ZIP 内聊天 JSON 的压缩数据超过 33 MiB，请缩小导出范围。');
  ensure(entry.method!==0||entry.compressed===entry.uncompressed,'ZIP 未压缩条目的输入与输出长度不符。');
  ensure(entry.localOffset!==0xffffffff&&entry.localOffset+30<=centralOffset,'ZIP 内聊天 JSON 的位置无效。');
  const header=await readPart(file,entry.localOffset,30),localView=new DataView(header.buffer);
  ensure(u32(localView,0)===0x04034b50,'ZIP 聊天文件头无效。');
  ensure(u16(localView,6)===entry.flags&&u16(localView,8)===entry.method,'ZIP 聊天文件头与目录的压缩信息不一致。');
  const hasDescriptor=Boolean(entry.flags&8);
  for(const [offset,expected] of [[14,entry.checksum],[18,entry.compressed],[22,entry.uncompressed]]){
    const actual=u32(localView,offset);
    ensure(actual===expected||(hasDescriptor&&actual===0),'ZIP 聊天文件头与目录的大小或校验值不一致。');
  }
  const nameLength=u16(localView,26),dataStart=entry.localOffset+30+nameLength+u16(localView,28);
  ensure(nameLength===entry.nameBytes.length&&dataStart+entry.compressed<=centralOffset,'ZIP 聊天 JSON 数据不完整。');
  const localName=await readPart(file,entry.localOffset+30,nameLength);
  ensure(localName.every((byte,index)=>byte===entry.nameBytes[index]),'ZIP 聊天文件名与目录不一致。');
  if(hasDescriptor){
    const descriptorStart=dataStart+entry.compressed;
    ensure(descriptorStart+12<=centralOffset,'ZIP 聊天 JSON 数据描述符缺失。');
    let descriptor=await readPart(file,descriptorStart,12),dv=new DataView(descriptor.buffer);
    if(u32(dv,0)===0x08074b50){
      ensure(descriptorStart+16<=centralOffset,'ZIP 聊天 JSON 数据描述符不完整。');
      descriptor=await readPart(file,descriptorStart+4,12);dv=new DataView(descriptor.buffer);
    }
    ensure(u32(dv,0)===entry.checksum&&u32(dv,4)===entry.compressed&&u32(dv,8)===entry.uncompressed,'ZIP 聊天 JSON 数据描述符与目录不一致。');
  }
  let uncompressed;
  if(entry.method===0)uncompressed=await readPart(file,dataStart,entry.compressed);
  else{
    ensure(typeof DecompressionStream==='function','当前客户端不支持 ZIP 解压，请更新 WeTrace。');
    try{
      // Stream the selected compressed range directly from the local File.
      // One bounded output allocation avoids retaining all chunks plus a copy.
      const stream=file.slice(dataStart,dataStart+entry.compressed).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      const reader=stream.getReader();let count=0;
      uncompressed=new Uint8Array(entry.uncompressed);
      while(true){
        if(signal?.aborted){await reader.cancel();signal.throwIfAborted();}
        const {value,done}=await reader.read();
        if(done)break;
        if(count+value.byteLength>entry.uncompressed){
          await reader.cancel();
          throw new Error('ZIP 解压超过声明大小，已停止读取。');
        }
        uncompressed.set(value,count);count+=value.byteLength;
      }
      ensure(count===entry.uncompressed,'ZIP 聊天 JSON 的解压长度不符。');
    }catch(error){
      signal?.throwIfAborted();
      if(error?.message?.startsWith('ZIP '))throw error;
      throw new Error('ZIP 聊天 JSON 解压失败，请重新导出单聊 ZIP 或更新 WeTrace。');
    }
  }
  signal?.throwIfAborted();
  ensure(uncompressed.byteLength===entry.uncompressed,'ZIP 聊天 JSON 的解压长度不符。');
  ensure(crc32(uncompressed)===entry.checksum,'ZIP 聊天 JSON 的 CRC 校验失败。');
  return {bytes:entry.name==='data.js'?chatArray(uncompressed):uncompressed,sourceName:entry.name};
}
