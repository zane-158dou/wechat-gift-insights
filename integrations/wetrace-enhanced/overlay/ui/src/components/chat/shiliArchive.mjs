import {extractWetraceJsonFromZip} from './shiliZipReader.mjs';

const str = value => typeof value === 'string' ? value.trim() : '';
const group = value => /@chatroom$/i.test(str(value));
const account = value => {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) throw new Error('发送者账号精度不足，请重新导出聊天。');
  const text = typeof value === 'number' ? String(value) : str(value);
  return /^(?:未知(?:发送者|用户)?|unknown|0)$/iu.test(text) ? '' : text;
};
const placeholder = /^\s*[\[【](?:图片|表情|视频|语音|文件|动画表情)[^\]】]*[\]】]\s*$/u;

// Calendar dates follow the export's clock; numeric WeChat times use UTC+08:00.
function stamp(value) {
  if (/^\d{10}(?:\d{3})?$/.test(value)) {
    const raw = String(value);
    return new Date(Number(raw) * (raw.length === 10 ? 1000 : 1) + 28800000).toISOString().slice(0,19) + '+08:00';
  }
  const text = str(value);
  const date = text.match(/^\d{4}-\d{2}-\d{2}(?=$|[T ])/u)?.[0];
  if (!date) return '';
  const ms = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0,10) === date ? text.slice(0,80) : '';
}
export function dateRange(messages) {
  let start = '', end = '', undated = 0;
  for (const message of messages) {
    const day = stamp(message.created_at).slice(0,10);
    if (!day) { undated++; continue; }
    if (!start || day < start) start = day;
    if (!end || day > end) end = day;
  }
  return {start,end,undated};
}
export function recentStart(end) {
  return end ? new Date(Date.parse(`${end}T00:00:00Z`) - 29*86400000).toISOString().slice(0,10) : '';
}
export function selectArchive(archive, scope, self) {
  if (self !== 0 && self !== 1) throw new Error('请先确认两位发言人中哪一位是你。');
  const start = recentStart(archive.range.end);
  if (scope === 'recent' && !start) throw new Error('归档没有有效消息日期，请选择全部记录。');
  const rows = archive.rows.filter(row => scope !== 'recent' || row.created_at.slice(0,10) >= start);
  const messages = rows.map(({speaker, ...row}) => ({...row, role:speaker===self?'user':'assistant'}));
  const people = [archive.people[self], archive.people[1-self]];
  return {payload:{blob_type:'chat',blob_data:{messages}}, names:people.map(p=>p.label), range:dateRange(messages), count:messages.length};
}

export async function openArchive(file, signal) {
  if (!/\.zip$/iu.test(file.name)) throw new Error('聊天记录请选择 WeTrace 导出的单聊 ZIP；分析进度 JSON 请用下方专用入口。');
  const {bytes,sourceName} = await extractWetraceJsonFromZip(file,signal);
  let doc;
  try { doc = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)); }
  catch { throw new Error('ZIP 中的聊天记录不是有效 UTF-8 JSON，请重新导出单聊。'); }
  const result = parseArchiveChat(doc);
  const fingerprint = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)), b=>b.toString(16).padStart(2,'0')).join('');
  signal?.throwIfAborted();
  return {...result, filename:file.name, entry:sourceName, fingerprint};
}

export function parseArchiveChat(doc) {
  const header = doc?.blob_type === 'chat' ? doc.blob_data : doc;
  const rows = Array.isArray(doc) ? doc : header?.messages ?? header?.data;
  const native = doc?.blob_type !== 'chat';
  if (!Array.isArray(rows) || !rows.length || rows.length > 60000) throw new Error('ZIP 中没有有效的聊天记录，或记录超过 60,000 条。');
  const groupMeta = m => Boolean(m && ([true,1,'true','1'].some(x=>[m.isGroup,m.is_group,m.isChatRoom].includes(x)) || /group|chatroom|群聊/iu.test(str(m.conversation_type)) || [m.talker,m.session,m.username,m.sender_id,m.senderWxid,m.sender].some(group)));
  if (groupMeta(doc) || groupMeta(header) || /group|chatroom|群聊/iu.test(str(header?.type))) throw new Error('只支持双人私聊，请重新导出单聊 ZIP。');
  if ([doc,header].some(v=>v && ['hasMore','has_more','truncated','isTruncated'].some(k=>v[k]!=null && ![false,0,'0','false'].includes(v[k])))) throw new Error('此 ZIP 标记为分页或截断记录，请重新导出完整的选定聊天。');
  if ([doc,header].some(v=>v && ['messageCount','message_count','totalCount','total'].some(k=>v[k]!=null && v[k]!==rows.length))) throw new Error('归档声明的消息数与实际记录数不符，请重新导出。');
  let session = account(header?.talker ?? header?.username);
  const owner = account(header?.selfWxid), namesToIds = new Map(), people = [], records = [], dates = [], usedRows=new Set();
  for (const [i,m] of rows.entries()) {
    if (!m || typeof m !== 'object' || Array.isArray(m)) throw new Error(`第 ${i+1} 条聊天记录格式无效。`);
    if (groupMeta(m)) throw new Error('归档包含群聊，无法将其归属给两位发言人。');
    const talker = account(m.talker ?? m.session);
    if (talker && session && talker!==session) throw new Error('ZIP 内包含不同会话，请单独导出一个双人聊天。');
    session ||= talker;
    const created_at = stamp(m.createTime || m.created_at || m.datetime || m.timestamp || m.time);
    dates.push({created_at});
    const type = String(m.type ?? m.typeName ?? ''), system = m.role==='system' || type==='10000' || type==='system';
    if (system) continue;
    const id = account(native ? (m.senderWxid ?? m.sender_id ?? m.sender) : m.sender_id);
    const label = account(native ? (m.senderName ?? m.alias) : m.alias);
    const role = native ? ([true,1].includes(m.isSelf)?true:[false,0].includes(m.isSelf)?false:null) : m.role==='user'?true:m.role==='assistant'?false:null;
    if (!native && role===null || native && m.isSelf!=null && role===null) throw new Error('发送方向标记无效，请重新导出。');
    if (id && label) {
      if (!namesToIds.has(label)) namesToIds.set(label,new Set());
      namesToIds.get(label).add(id);
    }
    let content = '', voice_transcript = false;
    if (!native && !type || native && /^(?:1|text)$/iu.test(type)) content = m.content;
    if (native && (type==='244813135921'||type==='type_244813135921'||m.extra?.kind==='quote_reply')) content = m.extra?.replyText;
    if (native && type==='49' && String(m.subType)==='57') content = typeof m.content==='string' ? m.content.split(/\r?\n↪[ \t]+/u,1)[0] : '';
    if (native && /^(34|voice)$/iu.test(type)) { content = m.extra?.transcription || m.contents?.voiceText; voice_transcript = true; }
    if (/^\s*<(?:\?xml|msg|appmsg)\b/iu.test(content) || placeholder.test(content)) content = '';
    if (typeof content !== 'string') content = '';
    if (content.length > 256000) throw new Error('单条消息超过 256,000 字符，请分段导出。');
    const source_row = native ? i+1 : m.source_row;
    if (!Number.isSafeInteger(source_row) || source_row<1 || usedRows.has(source_row)) throw new Error('聊天的来源行号无效或重复。');
    usedRows.add(source_row);
    if (!id && !label) continue;
    records.push({id,label,role,created_at,content,source_row,voice_transcript:!native?m.voice_transcript===true:voice_transcript});
  }
  const buckets = new Map(), out = [];
  for (const {id,label,role,...row} of records) {
    const mapped = namesToIds.get(label);
    if (!id && mapped?.size>1) throw new Error('有同名发言人且部分记录缺少账号，无法可靠归属。');
    const stable = id || (mapped?.size===1 ? [...mapped][0] : '');
    const key = stable ? `id:${stable}` : `name:${label}`;
    if (!buckets.has(key)) {
      if (people.length===2) throw new Error('发现超过两位发言人，或同一人的账号/昵称无法对应。');
      buckets.set(key,people.length);
      people.push({key,id:stable,label:label||stable,positive:false,negative:false,count:0});
    }
    const speaker = buckets.get(key), person = people[speaker];
    person.positive ||= role===true;
    person.negative ||= role===false;
    person.count++;
    out.push({...row,speaker,sender_id:stable||key,alias:label,...(!row.content.trim()&&{type:'non_text'})});
  }
  if (people.length!==2 || ![0,1].every(i=>out.some(row=>row.speaker===i && row.content.trim()))) throw new Error('归档没有两位身份可辨且都有可读文字的发言人。');
  if (people[0].label===people[1].label) people.forEach((p,i)=>{p.label+=`（发言人 ${i?'B':'A'}）`;});
  const marked = people.findIndex(p=>p.positive), ownerIndex=owner?people.findIndex(p=>p.id===owner):-1;
  const peer = session?people.findIndex(p=>p.id===session):-1;
  const suggested = ownerIndex>=0?ownerIndex:peer>=0?1-peer:marked;
  if (people.some(p=>p.positive&&p.negative) || people.filter(p=>p.positive).length>1 || owner && peer>=0 && owner===session || marked>=0 && marked!==suggested || owner && ownerIndex===-1 && people.every(p=>p.id)) throw new Error('归档的账号与发言方向不一致，请核对原聊天后重新导出。');
  return {people,rows:out,suggested,range:dateRange(dates),total:rows.length, omitted:rows.length-out.length,
    exportedAt:stamp(header?.exportedAt ?? doc?.exportedAt)};
}

export async function readProgressFile(file) {
  if (!/\.json$/iu.test(file.name)) throw new Error('请选择分析进度 JSON（.json），聊天 ZIP 请用上方入口。');
  if (file.size>64*1024*1024) throw new Error('进度文件超过 64 MiB，请核对所选文件。');
  let data;
  try { data=JSON.parse(await file.text()); }
  catch { throw new Error('分析进度文件不是有效 JSON。'); }
  if (data?.format!=='shili-profile-checkpoint') {
    if (data?.format==='shili-profile-report' || data?.profiles || data?.report || data?.engine) throw new Error('这是分析报告 JSON，不是分析进度。请选择导出的「分析进度 JSON」。');
    throw new Error('这不是拾礼分析进度 JSON；请选择「分析进度 JSON」，而非聊天记录或报告。');
  }
  if (data.version!==2 || !Array.isArray(data.entries) || data.entries.length>20000 || !data.identity || typeof data.checksum!=='string') throw new Error('分析进度 JSON 的结构或版本不受支持。');
  return data;
}
