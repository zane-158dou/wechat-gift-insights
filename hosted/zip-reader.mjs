/* Selective Wetrace ZIP reader. Only chats/*.json is read; media is never inflated. */
const MAX_ZIP_BYTES=512*1024*1024;
const MAX_CHAT_JSON_BYTES=32*1024*1024;
const MAX_CENTRAL_BYTES=4*1024*1024;
const u16=(v,o)=>v.getUint16(o,true),u32=(v,o)=>v.getUint32(o,true);
const utf8=new TextDecoder('utf-8',{fatal:true});
const CRC_TABLE=new Uint32Array(256);
for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;CRC_TABLE[n]=c>>>0;}
function crc32(bytes){let crc=0xffffffff;for(const b of bytes)crc=CRC_TABLE[(crc^b)&255]^(crc>>>8);return (crc^0xffffffff)>>>0;}
function ensure(test,message){if(!test)throw new Error(message);}
async function readPart(file,start,count){return new Uint8Array(await file.slice(start,start+count).arrayBuffer());}
export async function extractWetraceJsonFromZip(file){
  ensure(file&&typeof file.size==='number'&&typeof file.slice==='function','请选择 Wetrace ZIP 文件。');
  ensure(file.size>22&&file.size<=MAX_ZIP_BYTES,'ZIP 文件需小于 512 MiB；超过限制时可手动解压 chats/*.json 上传。');
  const size=Math.min(65557,file.size),start=file.size-size,tail=await readPart(file,start,size);
  const tailView=new DataView(tail.buffer,tail.byteOffset,tail.byteLength);
  let eocd=-1;
  for(let i=size-22;i>=0;i--)if(u32(tailView,i)===0x06054b50&&i+22+u16(tailView,i+20)===size){eocd=i;break;}
  ensure(eocd>=0,'ZIP 中央目录未找到，请检查压缩包是否完整。');
  ensure(u16(tailView,eocd+4)===0&&u16(tailView,eocd+6)===0,'暂不支持分卷 ZIP，请使用普通 ZIP 或导出 JSON。');
  const entriesCount=u16(tailView,eocd+10),centralBytes=u32(tailView,eocd+12),centralOffset=u32(tailView,eocd+16);
  ensure(entriesCount>0&&entriesCount<=10000&&centralBytes<=MAX_CENTRAL_BYTES,'ZIP 文件清单异常或过大。');
  ensure(centralOffset!==0xffffffff&&centralBytes!==0xffffffff&&centralOffset+centralBytes<=file.size,'暂不支持 ZIP64 或损坏的 ZIP。');
  const dir=await readPart(file,centralOffset,centralBytes),view=new DataView(dir.buffer,dir.byteOffset,dir.byteLength);
  const matches=[];let cursor=0;
  for(let i=0;i<entriesCount;i++){
    ensure(cursor+46<=dir.length&&u32(view,cursor)===0x02014b50,'ZIP 中央目录条目损坏。');
    const flags=u16(view,cursor+8),method=u16(view,cursor+10),checksum=u32(view,cursor+16),compressed=u32(view,cursor+20),uncompressed=u32(view,cursor+24);
    const nameLen=u16(view,cursor+28),extraLen=u16(view,cursor+30),commentLen=u16(view,cursor+32),localOffset=u32(view,cursor+42);
    const end=cursor+46+nameLen+extraLen+commentLen;
    ensure(end<=dir.length,'ZIP 目录文件名数据不完整。');
    const name=utf8.decode(dir.subarray(cursor+46,cursor+46+nameLen));
    if(/(?:^|\/)chats\/[^/]+\.json$/iu.test(name))matches.push({name,flags,method,checksum,compressed,uncompressed,localOffset});
    cursor=end;
  }
  ensure(matches.length>0,'ZIP 中未找到 chats/*.json；请从 Wetrace 导出 JSON，或检查文件夹结构。');
  ensure(matches.length===1,'ZIP 包含多个聊天 JSON，请解压并单独选择需要分析的 chats/*.json。');
  const entry=matches[0];
  ensure(!(entry.flags&1),'暂不支持加密 ZIP，请解压后单独上传聊天 JSON。');
  ensure(entry.method===0||entry.method===8,'聊天 JSON 使用了不支持的 ZIP 压缩方式。');
  ensure(entry.compressed!==0xffffffff&&entry.uncompressed!==0xffffffff&&entry.uncompressed<=MAX_CHAT_JSON_BYTES,'聊天 JSON 解压后超过 32 MiB，需分段导出。');
  ensure(entry.localOffset+30<=file.size,'ZIP 内聊天 JSON 的位置无效。');
  const header=await readPart(file,entry.localOffset,30),localView=new DataView(header.buffer);
  ensure(u32(localView,0)===0x04034b50,'ZIP 聊天文件头无效。');
  const dataStart=entry.localOffset+30+u16(localView,26)+u16(localView,28);
  ensure(dataStart+entry.compressed<=file.size,'ZIP 聊天 JSON 数据不完整。');
  const compressed=await readPart(file,dataStart,entry.compressed);
  let uncompressed;
  if(entry.method===0)uncompressed=compressed;
  else{
    ensure(typeof DecompressionStream==='function','当前浏览器不支持 ZIP 解压，请手动解压后上传 chats/*.json。');
    try{
      const stream=new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      const reader=stream.getReader(),chunks=[];let count=0;
      while(true){
        const {value,done}=await reader.read();
        if(done)break;
        count+=value.byteLength;
        if(count>MAX_CHAT_JSON_BYTES){
          await reader.cancel();
          throw new Error('ZIP 解压超过安全限制。');
        }
        chunks.push(value);
      }
      uncompressed=new Uint8Array(count);let offset=0;
      for(const chunk of chunks){uncompressed.set(chunk,offset);offset+=chunk.byteLength;}
    }catch{throw new Error('ZIP 聊天 JSON 解压失败，请手动解压后上传 JSON。');}
  }
  ensure(uncompressed.byteLength===entry.uncompressed,'ZIP 聊天 JSON 的解压长度不符。');
  ensure(crc32(uncompressed)===entry.checksum,'ZIP 聊天 JSON 的 CRC 校验失败。');
  return {bytes:uncompressed,sourceName:entry.name};
}
