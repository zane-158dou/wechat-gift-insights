// Local-only adapters. JSON is tokenized in bounded slices; the UI runs this module in a Worker.
import {MAX_ZIP_BYTES,MAX_DATA_JS_ZIP_BYTES,extractWetraceJsonFromZip} from '../zip-reader.mjs';
export const IMPORT_LIMITS = Object.freeze({max_file_bytes:32*1024*1024,max_zip_bytes:MAX_ZIP_BYTES,max_data_js_zip_bytes:MAX_DATA_JS_ZIP_BYTES,max_messages:60000,max_message_chars:256000,max_token_chars:2*1024*1024,max_depth:64});
const READ_BYTES = 256*1024;
const abort = signal => { if(signal?.aborted) throw new DOMException('已取消导入。','AbortError'); };
const omissionCounts = () => ({system:0,empty:0,non_text:0,unknown_sender:0,ambiguous_sender:0});
const markOmitted = (counts,reason) => { counts[reason]++; };
const checkText = value => { if(typeof value==='string' && value.length>IMPORT_LIMITS.max_message_chars) throw new Error('单条消息超过 256,000 字符，请拆分后再导入。'); };
// A frame tracks grammar and location, not the subtree.
const invalid = () => { throw new Error('JSON 格式错误或文件不完整。'); };
const fields = new Set('role type typeName subType content text message senderWxid sender_id senderId sender from senderName alias isSelf isChatRoom talker talkerName session created_at datetime timestamp createTime time source_row id localId serverId sortSeq seq replyToServerId quotedContent platformMessageId replyToMessageId accountName groupNickname localType senderUsername senderDisplayName isSend parsedContent voice_transcript'.split(' '));
for (const field of ['is_self','origin_row','origin_file','origin_sha256']) fields.add(field);
const quotedIdFields = ['replyToServerId','quotedServerId','replyServerId'];
const extraFields = new Set(['kind','replyText','quotedContent','transcription',...quotedIdFields]);
const referenceFields = new Set(['content','serverId']);
const idFields = new Set(['id','localId','serverId','sortSeq','seq','platformMessageId','replyToMessageId','platformId','ownerId','sender','sender_id','senderId','senderWxid','senderUsername',...quotedIdFields]);
const metadata = new Set(['username','type','displayName','blob_type','messageCount','exportedAt','success','selfWxid','talker','talkerName','hasMore']);
const headerFields = new Set(['version','exportedAt','generator','name','platform','type','ownerId','groupId','hasMore']);
const memberFields = new Set(['platformId','accountName','groupNickname']);

function documentReader(meta, onRow, collectData) {
  const stack = [];
  let root = false, messages = '', hasData = false, invalidData = false;
  function token(kind, value, raw) {
    const f = stack.at(-1);
    if (f) {
      if (f.state === 'end') {
        if (kind === ',') { f.state = f.object ? 'key' : 'value'; return; }
        if (kind !== (f.object ? '}' : ']')) invalid();
      }
      if (kind === (f.object ? '}' : ']') && (f.state === 'end' || f.state === 'first')) {
        stack.pop();
        if (f.loc === 'row') onRow(f.data);
        if (f.loc === 'member') {
          meta.members.push(f.data);
          if(meta.members.length>100) throw new Error('成员清单过大，请选择双人单聊导出文件。');
        }
        return;
      }
      if (f.object && (f.state === 'first' || f.state === 'key')) {
        if (kind !== 'string') invalid();
        f.key = value; f.state = 'colon'; return;
      }
      if (f.state === 'colon') {
        if (kind !== ':') invalid();
        f.state = 'value'; return;
      }
      f.state = 'end';
    } else if (root) invalid();
    else root = true;

    const container = kind === '{' || kind === '[';
    if (['root','wrapper','header'].includes(f?.loc)) {
      if (['hasMore','has_more','isTruncated','truncated'].includes(f.key) && ![false,0,'false','0'].includes(value))
        throw new Error('文件标记为截断或仍有更多消息，请导出完整聊天。');
      if (['messageCount','message_count','totalCount','total'].includes(f.key)) {
        if (!Number.isSafeInteger(value) || value < 0 || (meta.declaredCount !== undefined && meta.declaredCount !== value))
          throw new Error('消息数量声明无效或互相矛盾。');
        meta.declaredCount = value;
      }
    }
    if (['root','wrapper','header','row'].includes(f?.loc) &&
        ((['isGroup','is_group','isChatRoom'].includes(f.key) && [true,1,'true','1'].includes(value)) ||
         (f.key === 'conversation_type' && ['group','群聊'].includes(value)))) groupError();
    if (idFields.has(f?.key) && ['member','row','extra','refer','header'].includes(f?.loc) &&
        typeof value === 'number' && !/^-?\d+$/.test(raw)) throw new Error('ID 必须是精确整数或字符串。');
    if (!container && kind !== 'string' && kind !== 'scalar') invalid();
    let loc = '';
    if (!f && kind === '{') loc = 'root';
    else if ((!f || (['root','wrapper'].includes(f.loc) && f.key === 'messages')) && kind === '[') {
      if (messages) throw new Error('检测到多个消息数组。');
      messages = !f ? 'array' : f.loc === 'wrapper' ? 'blob_data' : 'messages';
      loc = 'messages';
    } else if (f?.loc === 'root' && f.key === 'blob_data' && kind === '{') loc = 'wrapper';
    else if (f?.loc === 'root' && ['chatlab','meta','sync'].includes(f.key) && kind === '{') loc = 'header';
    else if (f?.loc === 'root' && f.key === 'members' && kind === '[') { loc = 'members'; meta.members = []; }
    else if (f?.loc === 'members' && kind === '{') loc = 'member';
    else if (f?.loc === 'root' && f.key === 'data' && kind === '[' && !messages) {
      if (hasData) invalidData = true;
      hasData = true; loc = 'data';
    } else if (f?.loc === 'messages' || (f?.loc === 'data' && collectData)) {
      if (kind === '{') loc = 'row';
      else if (f.loc === 'data') invalidData = true;
      else throw new Error('消息必须是 JSON 对象。');
    } else if (f?.loc === 'row' && ['extra','contents'].includes(f.key) && kind === '{') loc = f.key;
    else if (f?.loc === 'contents' && f.key === 'refer' && kind === '{') loc = 'refer';
    else if ((f?.loc === 'row' && fields.has(f.key)) || (f?.loc === 'extra' && extraFields.has(f.key)) ||
        (f?.loc === 'contents' && f.key === 'voiceText') || (f?.loc === 'refer' && referenceFields.has(f.key)) ||
        (f?.loc === 'header' && headerFields.has(f.key)) || (f?.loc === 'member' && memberFields.has(f.key))) {
      f.data[f.key] = container ? {} : idFields.has(f.key) && raw && /^-?\d+$/.test(raw) ? raw : value;
    } else if (f?.loc === 'root' && metadata.has(f.key) && !container &&
        (kind === 'string' || ['messageCount','success','hasMore'].includes(f.key))) meta[f.key] = value;
    if (container) {
      const nested = ['extra','contents','refer'].includes(loc);
      const data = ['row','member','header'].includes(loc) || nested ? {} : null;
      if (nested) f.data[f.key] = data;
      if (loc === 'header') meta[f.key] = data;
      if(stack.length>=IMPORT_LIMITS.max_depth) throw new Error('JSON 嵌套超过 64 层，请导出标准聊天格式。');
      stack.push({loc, object:kind === '{', state:'first', data});
    }
  }
  return {token, finish() {
    if (!root || stack.length) invalid();
    if (messages) return messages;
    if (hasData && meta.success === true) {
      if (invalidData) throw new Error('WeTrace 的 data 中包含无效记录。');
      return 'data';
    }
    throw new Error('请选择 WeTrace 的单聊消息 JSON、消息数组或 Memobase Chat JSON。');
  }};
}

// Strings/atoms that cross a read boundary are joined only for that token.
function lexer(emit) {
  let mode = '', parts = [], escaped = false, tokenSize = 0;
  const append = value => {tokenSize+=value.length;if(tokenSize>IMPORT_LIMITS.max_token_chars)throw new Error('JSON 单个字段过大，请移除头像或附件数据后重新导出。');parts.push(value);};
  const special = /["\\\x00-\x1f]/g, atom = /[^\s\[\]{},:"]+/y, whitespace = /[ \n\t\r]+/y;
  function finishAtom() {
    const raw = parts.join('');
    if (!/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(raw)) invalid();
    emit('scalar', JSON.parse(raw), raw); parts = []; mode = ''; tokenSize = 0;
  }
  return {push(s) {
    let i = 0;
    while (i < s.length) {
      if (mode === 'string') {
        const start = i;
        if (escaped) { i++; escaped = false; }
        special.lastIndex = i;
        let match;
        while ((match = special.exec(s))) {
          if (match[0] === '"') break;
          if (match[0] !== '\\') invalid();
          if (special.lastIndex === s.length) { escaped = true; break; }
          special.lastIndex++;
        }
        if (match?.[0] !== '"') { append(s.slice(start)); return; }
        i = special.lastIndex; append(s.slice(start, i));
        emit('string', JSON.parse(parts.join(''))); parts = []; mode = ''; tokenSize = 0; continue;
      }
      if (mode === 'atom') {
        atom.lastIndex = i;
        const run = atom.exec(s);
        if (run) { append(run[0]); i = atom.lastIndex; }
        if (i < s.length) finishAtom();
        continue;
      }
      whitespace.lastIndex = i;
      if (whitespace.test(s)) { i = whitespace.lastIndex; continue; }
      const c = s[i++];
      if ('[]{},:'.includes(c)) emit(c);
      else if (c === '"') { mode = 'string'; parts = []; tokenSize = 0; append('"'); }
      else if (/[-0-9tfn]/.test(c)) { mode = 'atom'; parts = []; tokenSize = 0; append(c); }
      else invalid();
    }
  }, finish() { if (mode === 'atom') finishAtom(); else if (mode) invalid(); }};
}

function first(m, keys) {
  for (const k of keys) if (['string','number'].includes(typeof m[k]) && String(m[k]).trim()) return String(m[k]).trim();
  return '';
}
function dateOf(m, keys = ['created_at','datetime','timestamp','createTime','time'], preserveMillis = false) {
  const d = first(m, keys);
  if (!/^\d{10}(?:\d{3})?$/.test(d)) return d;
  const millis = Number(d) * (d.length === 10 ? 1000 : 1);
  const stamp = new Date(millis + 28800000).toISOString();
  return stamp.slice(0,preserveMillis && millis % 1000 ? 23 : 19) + '+08:00';
}

const groupSession = name => /@chatroom$/i.test(name || '');
const groupError = () => { throw new Error('当前支持双人聊天，请选择单聊导出文件。'); };
const isSystem = m => m.role === 'system' || String(m.type) === '10000' || m.typeName === 'system';
const nativeReplyType = m => String(m.type) === '244813135921' || m.typeName === 'type_244813135921';
const rawXml = text => /^\s*<(?:\?xml|msg|appmsg)\b/i.test(text);
const mediaPlaceholder = text => /^\s*[\[【](?:图片|表情|视频|语音|文件|动画表情)[^\]】]*[\]】]\s*$/u.test(text);

function messageText(m, {replyKind, literalText = false} = {}) {
  const raw = 'content' in m ? m.content : 'text' in m ? m.text : m.message;
  const enhancedReply = replyKind === 'enhanced';
  const nativeReply = nativeReplyType(m) || Boolean(replyKind);
  const marker = !literalText && !enhancedReply && typeof raw === 'string' ? /\r?\n↪[ \t]+/u.exec(raw) : null;
  const extra = nativeReply ? m.extra || {} : {};
  const refer = enhancedReply ? m.contents?.refer || {} : {};
  const replyToServerId = first(m,['replyToServerId']) || first(extra,quotedIdFields) || first(refer,['serverId']);
  const explicitQuote = literalText && typeof m.quotedContent === 'string' ? m.quotedContent : first(m,['quotedContent']);
  if (literalText && explicitQuote.length > 600) throw new Error('标准聊天引用超过 600 个 UTF-16 单元；请重新导出，不会截短引用。');
  const quotedContent = explicitQuote || first(extra,['quotedContent']) ||
    first(refer,['content']) || (marker ? raw.slice(marker.index+marker[0].length).trim() : '');
  const separateBody = typeof extra.replyText === 'string' ? extra.replyText :
    marker ? raw.slice(0,marker.index) : enhancedReply ? raw : undefined;
  const text = separateBody ?? raw;
  const textualType = nativeReply ? typeof separateBody === 'string' && !rawXml(separateBody) :
    m.type == null || /^(1|text|chat|message)$/i.test(String(m.type));
  return {
    text, textualType,
    ...(nativeReply && !textualType && {type:'244813135921'}),
    ...(replyToServerId && {replyToServerId}),
    ...(quotedContent && {quotedContent:quotedContent.slice(0,600)}),
  };
}

function isWetrace(source, meta, rows) {
  if (source === 'blob_data' || meta.blob_type || rows.some(m => m.role != null && m.role !== 'system')) return false;
  const nativeHeader = source === 'messages' && ('messageCount' in meta || meta.exportedAt) &&
    (meta.type === 'private' || rows.some(m => 'typeName' in m && 'senderName' in m));
  return source === 'data' || nativeHeader || rows.some(m =>
    ('content' in m && 'typeName' in m && 'senderWxid' in m && 'isSelf' in m) ||
    ('talker' in m && (typeof m.isChatRoom === 'boolean' ||
      (('seq' in m || 'time' in m) && ('senderName' in m || 'sender' in m)))));
}

function wetraceText(m) {
  const type = String(m.type ?? m.typeName ?? '');
  if (type === '49' && String(m.subType) === '57') return messageText(m,{replyKind:'enhanced'});
  if (nativeReplyType(m) || m.extra?.kind === 'quote_reply') return messageText(m,{replyKind:'native'});
  if (type === '34' || type === 'voice') {
    const transcription = m.extra?.transcription;
    const text=typeof transcription === 'string' && transcription.trim() ? transcription : m.contents?.voiceText; return {text,textualType:true,...(typeof text === 'string' && text.trim() && {voice_transcript:true})};
  }
  return {text:m.content ?? m.text ?? m.message,textualType:type === '1' || type === 'text'};
}

function knownSender(value) {
  return /^(?:未知(?:用户|发送者|联系人)?|unknown|0)$/iu.test(value) ? '' : value;
}

function normalizeWetrace(rows, meta, omitted) {
  const nameAccounts = new Map();
  // Count native IDs before dropping media/system rows: after serialization
  // an originally ambiguous target could otherwise appear unique.
  const seenIds=new Set(), ambiguousIds=new Set();
  for(const row of rows){
    const id=first(row,['serverId']);
    if(id && seenIds.has(id))ambiguousIds.add(id);
    if(id)seenIds.add(id);
  }
  let session = '', peerName = first(meta,['displayName','talkerName']), kept = 0;
  for (const [i,m] of rows.entries()) {
    rows[i] = null;
    const talker = first(m,['talker','session']);
    if (m.isChatRoom === true || groupSession(talker)) groupError();
    if (talker && session && talker !== session) throw new Error('检测到多个会话，请分别导出每个单聊。');
    session ||= talker;
    peerName ||= first(m,['talkerName']);
    if (isSystem(m)) {markOmitted(omitted,'system');continue;}
    const {text,textualType,...reply} = wetraceText(m);
    if(ambiguousIds.has(reply.replyToServerId))delete reply.replyToServerId;
    checkText(text);
    const omission = !textualType || mediaPlaceholder(text) ? 'non_text' : typeof text !== 'string' || !text.trim() ? 'empty' : '';
    // senderId is local to one database shard. Prefer an account or a known nickname.
    const account = knownSender(first(m,['senderWxid','sender']));
    const label = knownSender(first(m,['senderName','alias']));
    if (!account && !label) {markOmitted(omitted,omission || 'unknown_sender');continue;}
    if (account && label) {
      const known = nameAccounts.get(label);
      nameAccounts.set(label, known === undefined || known === account ? account : null);
    }
    const epoch = first(m,['createTime']);
    const dates = /^\d{10}(?:\d{3})?$/.test(epoch) ? ['createTime'] : ['created_at','time','datetime','timestamp'];
    const date = dateOf(m,dates,true);
    const serverId = first(m,['serverId']), sortSeq = first(m,['sortSeq','seq']), localId = first(m,['localId','id']);
    if(m.isSelf===0 || m.isSelf===1)m.isSelf=Boolean(m.isSelf);
    if(m.isSelf!=null && typeof m.isSelf!=='boolean')throw new Error('无法验证发送者的方向标记。');
    rows[kept++] = {id:i+1,text,date,account,label,self:m.isSelf,omission,...reply,
      ...(serverId && {serverId}),...(sortSeq && {sortSeq}),...(localId && {localId})};
  }
  rows.length = kept;

  const speakers = new Map();
  kept = 0;
  for (const row of rows) {
    const account = row.account || nameAccounts.get(row.label);
    if (account === null) {markOmitted(omitted,row.omission || 'ambiguous_sender');continue;} // Never infer a shared nickname's owner.
    const key = account ? 'account:' + account : 'name:' + row.label;
    if (!speakers.has(key)) speakers.set(key,{account,names:new Set(),self:false,other:false});
    if (speakers.size > 2) throw new Error('检测到超过两名发送者，请导入双人聊天。');
    const speaker = speakers.get(key);
    speaker.names.add(row.label);
    speaker.self ||= row.self === true;
    speaker.other ||= row.self === false;
    if(row.omission){markOmitted(omitted,row.omission);continue;}
    delete row.omission;
    row.speaker = speaker;
    rows[kept++] = row;
  }
  rows.length = kept;
  if (!kept) throw new Error('该 WeTrace 单聊没有可用于画像的文字消息。');

  const participants = [...speakers.values()];
  const ownerAccount = first(meta,['selfWxid']);
  const peerAccount = first(meta,['username','talker']) || session;
  const owner = ownerAccount && participants.find(s => s.account === ownerAccount);
  const peerNames = peerName ? participants.filter(s => s.names.has(peerName)) : [];
  const peerById = peerAccount && participants.find(s => s.account === peerAccount);
  // A display name cannot override a stable account or a positive direction flag.
  const peer = peerById || (peerNames.length === 1 && peerNames[0] !== owner && !peerNames[0].self && (!peerAccount || !peerNames[0].account) ? peerNames[0] : undefined);
  if (owner && owner === peer) throw new Error('WeTrace 的本人账号与联系人账号相同，请选择双人单聊。');
  const flagged = participants.filter(s => s.self);
  if(ownerAccount && participants.every(s=>s.account) && participants.length===2 && !owner) throw new Error('本人账号与发送者清单冲突。');
  if (participants.some(s=>s.self && s.other) || flagged.length>1 || peer?.self ||
      (owner && flagged.length && flagged[0]!==owner) || (ownerAccount && flagged[0]?.account && flagged[0].account!==ownerAccount)) {
    throw new Error('发送者账号与方向标记冲突。');
  }
  const flaggedSelf = flagged.length === 1 && !flagged[0].other ? flagged[0] : undefined;
  const selfSpeaker = owner || (peer ? participants.find(s => s !== peer) : flaggedSelf);
  const orderOnly = !selfSpeaker && !peer;
  const firstSide = orderOnly ? participants[0] : selfSpeaker;
  for (const [i,row] of rows.entries()) {
    const {account,self,speaker,...record} = row;
    const side = Number(speaker !== firstSide);
    const label = record.label || (orderOnly ? '' : side ? peerName || '联系人' : '本人');
    rows[i] = {...record,side,label,eligible:true};
  }
  return orderOnly;
}

function normalizeGeneric(rows, meta, sourceRows, omitted) {
  const ids = new Set(), flags = new Set();
  let kept = 0, roles = 0;
  for (const [i,m] of rows.entries()) {
    rows[i] = null;
    const id = sourceRows ? m.source_row : i+1;
    if (m.isChatRoom === true || groupSession(first(m,['talker','session']))) groupError();
    if (isSystem(m)) {markOmitted(omitted,'system');continue;}
    if ('is_self' in m) {
      if(typeof m.is_self!=='boolean' || ('isSelf' in m && m.isSelf!==m.is_self)) throw new Error(`第 ${id} 条消息的方向标记冲突。`);
      m.isSelf=m.is_self;
    }
    const {text,textualType,...reply} = messageText(m,{literalText:sourceRows});
    checkText(text);
    if (text == null || (typeof text === 'string' && !text.trim())) {markOmitted(omitted,'empty');continue;}
    if (typeof text !== 'string') throw new Error(`第 ${id} 条消息的正文需要是字符串。`);
    const sender = first(m, ['senderWxid','sender_id','senderId','sender','from']) || (!m.role ? first(m,['senderName']) : '');
    if (sender) ids.add(sender);
    if (ids.size > 2) throw new Error('检测到超过两名发送者，请导入双人聊天。');
    if (typeof m.isSelf === 'boolean') flags.add(m.isSelf);
    if (m.role === 'user' || m.role === 'assistant') roles++;
    else if (m.role != null) throw new Error('不支持的消息角色。');
    const eligible = textualType && !mediaPlaceholder(text);
    const serverId = first(m,['serverId']), sortSeq = first(m,['sortSeq']), localId = first(m,['localId']);
    rows[kept++] = {id,text,date:dateOf(m),eligible,sender,role:m.role,self:m.isSelf,label:first(m,['alias','senderName','sender','from']),
      ...(sourceRows && typeof m.origin_file==='string' && {origin_file:m.origin_file}),
      ...(sourceRows && (typeof m.origin_row==='string' || Number.isSafeInteger(m.origin_row)) && {origin_row:m.origin_row}),
      ...(sourceRows && typeof m.origin_sha256==='string' && /^[\da-f]{64}$/iu.test(m.origin_sha256) && {origin_sha256:m.origin_sha256}),
      ...reply,...(serverId && {serverId}),...(sortSeq && {sortSeq}),...(localId && {localId}),...(m.voice_transcript === true && {voice_transcript:true})};
  }
  rows.length = kept;
  if (!rows.length) throw new Error('文件中没有可读的聊天消息。');
  if (roles && roles !== rows.length) throw new Error('部分消息缺少角色，请统一补齐 user / assistant。');

  const ordered = [...ids], mapped = new Map();
  const positive=rows.find(r=>r.sender && r.self===true)?.sender;
  for (let i = 0; i < rows.length; i++) {
    const {id,text,date,eligible,sender,role,self,label:initialLabel,...messageMeta} = rows[i];
    let label = initialLabel, side;
    if (roles) side = Number(role === 'assistant');
    else if (ids.has(meta.username) && sender) {
      side = Number(sender === meta.username);
      label = side ? meta.displayName || label || '联系人' : '本人';
    } else if (flags.size === 2 && typeof self === 'boolean') {
      side = Number(!self); if (!side) label = '本人';
    } else if (sender && positive) {side=Number(sender!==positive);label ||= sender;}
    else if (sender && ids.size === 2) { side = ordered.indexOf(sender); label ||= sender; }
    else throw new Error(`无法可靠区分第 ${id} 条消息的发送方。`);
    if ((sender && ((mapped.has(sender) && mapped.get(sender) !== side) ||
        [...mapped].some(([other,s]) => other !== sender && s === side))) ||
        ((roles || flags.size === 2 || self === true) && typeof self === 'boolean' && Number(!self) !== side) ||
        (roles && ids.has(meta.username) && sender && Number(sender === meta.username) !== side)) {
      throw new Error(`第 ${id} 条消息的发送者标记冲突。`);
    }
    if (sender) mapped.set(sender, side);
    rows[i] = {id,side,text,date,eligible,label,...messageMeta};
  }
  return !roles && !ids.has(meta.username) && !positive && flags.size!==2;
}

function standardChat(rows, total, sourceRows) {
  const counts = [0,0], labels = [new Map(),new Map()];
  const parts = ['{"blob_type":"chat","blob_data":{"messages":['];
  let buffer = '';
  for (const [i,row] of rows.entries()) {
    const {id,side,text,date,eligible,label,...messageMeta} = row;
    counts[side]++; if (label) labels[side].set(label, (labels[side].get(label) || 0) + 1);
    rows[i] = {id,side,text,date,eligible,...messageMeta};
    const record = {role:side ? 'assistant' : 'user', content:text,...(!eligible && {type:'non_text'}),...messageMeta};
    if (label) record.alias = label;
    if (date) record.created_at = date;
    if (sourceRows) record.source_row = id;
    buffer += (i ? ',' : '') + JSON.stringify(record);
    if (buffer.length >= 65536) { parts.push(new Blob([buffer])); buffer = ''; }
  }
  parts.push(buffer, ']}}');
  const names = labels.map((map,i) => {
    let best = 0, name = ['发送方 A','发送方 B'][i];
    for (const [label,n] of map) if (n > best) { name = label; best = n; }
    return name;
  });
  if (names[0] === names[1]) { names[0] += '（A）'; names[1] += '（B）'; }
  return {names,counts,omitted:total-rows.length,rows,standard:new Blob(parts,{type:'application/json'})};
}

function adaptChatlab(rows, meta, omitted) {
  if(!['0.0.1','0.0.2'].includes(meta.chatlab?.version)) throw new Error('暂不支持此 ChatLab 版本，请导出 ChatLab 0.0.2 或标准聊天 JSON。');
  if(meta.meta?.type!=='private' || meta.meta?.groupId) groupError();
  if(meta.sync?.hasMore === true) throw new Error('该 ChatLab 文件只是分页结果，仍有更多消息。请导出完整单聊文件后再分析。');
  const members = new Map();
  for(const member of meta.members || []) {
    const id=first(member,['platformId']);
    if(!id || id==='SYSTEM') continue;
    const name=first(member,['accountName','groupNickname']) || id;
    if(members.has(id) && members.get(id)!==name) throw new Error('ChatLab 成员账号重复且名称冲突，请核对导出文件。');
    members.set(id,name);
  }
  const speakers = new Set(members.keys());
  for(const m of rows) {
    if(m.sender==='SYSTEM' || [80,81].includes(Number(m.type))) continue;
    const sender=first(m,['sender']);
    if(!sender) throw new Error('ChatLab 消息缺少稳定的发送者账号。');
    speakers.add(sender);
    if(speakers.size>2) groupError();
  }
  if(speakers.size>2) groupError();
  const owner=first(meta.meta || {},['ownerId']);
  if(owner && !speakers.has(owner)) throw new Error('ChatLab ownerId 不在聊天成员中，请核对导出文件。');
  const ordered=[...speakers];
  const firstId=owner || ordered[0];
  let kept=0;
  for(const [i,m] of rows.entries()) {
    if(m.sender==='SYSTEM' || [80,81].includes(Number(m.type))) {markOmitted(omitted,'system');continue;}
    const type=Number(m.type),text=m.content;
    checkText(text);
    if(![0,25].includes(type)) {markOmitted(omitted,'non_text');continue;}
    if(text==null || typeof text==='string'&&!text.trim()) {markOmitted(omitted,'empty');continue;}
    if(typeof text!=='string') throw new Error(`第 ${i+1} 条 ChatLab 文字消息必须包含字符串 content。`);
    if(!Number.isSafeInteger(m.timestamp) || m.timestamp<=0 || m.timestamp>=1e12) throw new Error(`第 ${i+1} 条 ChatLab 消息的 timestamp 必须是秒级时间戳。`);
    const sender=first(m,['sender']),serverId=first(m,['platformMessageId']),replyToServerId=first(m,['replyToMessageId']);
    rows[kept++]={id:i+1,side:Number(sender!==firstId),text,date:dateOf(m),eligible:true,
      label:first(m,['accountName','groupNickname'])||members.get(sender)||sender,
      ...(serverId && {serverId}),...(replyToServerId && {replyToServerId})};
  }
  rows.length=kept;
  if(!kept) throw new Error('该 ChatLab 单聊没有可分析的文字消息。');
  return {orderOnly:!owner,names:[firstId,ordered.find(id=>id!==firstId)].map((id,i)=>members.get(id)||id||['发送方 A','发送方 B'][i])};
}

function adaptWeflow(rows, meta) {
  if(meta.hasMore === true) throw new Error('该 WeFlow 文件只是分页结果，仍有更多消息。请导出完整聊天文件。');
  if(meta.talker && groupSession(meta.talker)) groupError();
  const directionAccounts=new Map();
  for(const m of rows) {
    if (isSystem(m) || String(m.localType)==='10000') {m.type=10000;continue;}
    if(!('localType' in m) || !knownSender(first(m,['senderUsername']))) throw new Error('WeFlow 消息结构不一致，请导出完整 JSON 或 ChatLab 格式。');
    if(![0,1,false,true,'0','1'].includes(m.isSend)) throw new Error('WeFlow 消息缺少有效 isSend 方向。');
    m.senderWxid=String(m.senderUsername);m.isSelf=[1,true,'1'].includes(m.isSend);
    if(directionAccounts.has(m.isSelf) && directionAccounts.get(m.isSelf)!==m.senderWxid) throw new Error('WeFlow 多个账号标记为同一方向。');
    directionAccounts.set(m.isSelf,m.senderWxid);
    if(!m.isSelf && !meta.talker && !meta.username) meta.talker=m.senderWxid;
    m.senderName=first(m,['senderDisplayName','senderName']) || (m.isSelf?'本人':meta.displayName || m.senderWxid);
    m.type=m.localType;
    if(String(m.localType)==='244813135921') {
      m.extra={...(m.extra || {}),replyText:typeof m.parsedContent==='string'?m.parsedContent:m.content};
      if(m.replyToMessageId) m.replyToServerId=m.replyToMessageId;
    }
  }
}

async function readChatRows(file, meta, rows, {onProgress, collectData = false,encoding='utf-8',signal,chunkHashes} = {}) {
  const parser = documentReader(meta, m => {
    if(rows.length>=IMPORT_LIMITS.max_messages) throw new Error('一次最多导入 60,000 条消息，请按日期拆分。');
    for(const field of ['content','text','message']) checkText(m[field]);
    if (!isSystem(m)) { rows.push(m); return; }
    // Keep the export position and conversation markers while releasing the system body.
    const {role,type,typeName,talker,session,isChatRoom,source_row} = m;
    rows.push({role,type,typeName,talker,session,isChatRoom,source_row});
  }, collectData);
  const tokens = lexer(parser.token), decoder = new TextDecoder(encoding, {fatal:true});
  for (let offset = 0; offset < file.size;) {
    abort(signal);
    const end = Math.min(offset + READ_BYTES, file.size);
    const buffer=await file.slice(offset,end).arrayBuffer();
    abort(signal);
    let decoded;
    try {decoded=decoder.decode(buffer,{stream:true});}catch{const e=new Error('文件编码无法识别，请另存为 UTF-8。');e.code='INVALID_ENCODING';throw e;}
    if(decoded.includes('\0')) throw new Error('文件含二进制或不支持的编码，请导出 UTF-8 文本。');
    tokens.push(decoded);
    if(chunkHashes) chunkHashes.push(await hashBytes(buffer));
    offset = end; onProgress?.(end, file.size);
  }
  let tail;
  try {tail=decoder.decode();}catch{const e=new Error('文件编码无法识别，请另存为 UTF-8。');e.code='INVALID_ENCODING';throw e;}
  tokens.push(tail); tokens.finish();
  return parser.finish();
}

async function importJson(file, options) {
  let meta = Object.create(null), rows = [], chunkHashes=[], encoding='utf-8', source;
  try {source=await readChatRows(file,meta,rows,{...options,chunkHashes});}
  catch(error) {
    if(error.code!=='INVALID_ENCODING') throw error;
    abort(options.signal);meta=Object.create(null);rows=[];chunkHashes=[];encoding='gb18030';
    source=await readChatRows(file,meta,rows,{...options,encoding,chunkHashes});
  }
  if (['group','chatroom','群聊'].includes(meta.type?.toLowerCase()) || groupSession(meta.username) || groupSession(meta.talker)) groupError();
  if (meta.blob_type && meta.blob_type !== 'chat') throw new Error('请导入 Memobase Chat JSON。');
  // The data array can precede its success flag, or belong to an unrelated field in a legacy file.
  // Collect its messages only after the document identifies data as its chat source.
  if (source === 'data') await readChatRows(file,meta,rows,{collectData:true,encoding,signal:options.signal});
  abort(options.signal);
  const total = rows.length,omitted=omissionCounts();
  if (meta.declaredCount !== undefined && meta.declaredCount !== total) throw new Error('消息数量与清单不一致，请重新导出完整文件。');
  if ('messageCount' in meta && meta.messageCount !== total) throw new Error('导出消息数量与清单不一致，请重新导出完整 JSON。');
  if (rows.some(m=>m.isChatRoom===true || groupSession(first(m,['talker','session'])))) groupError();
  if(meta.hasMore === true || meta.sync?.hasMore === true) throw new Error('文件标记仍有更多消息，请导出完整单聊后再分析。');
  if(meta.chatlab) {
    const identity=adaptChatlab(rows,meta,omitted),out=standardChat(rows,total,true);
    // Message-time names take precedence; roster names fill a side with no text.
    out.names=out.names.map((name,i)=>out.counts[i]?name:identity.names[i]);
    return {...out,total,omittedByReason:omitted,source:'chatlab',orderOnly:identity.orderOnly,encoding,chunkHashes};
  }
  const weflow=!options.dataJs && rows.some(m=>'localType' in m && 'senderUsername' in m);
  if(weflow) adaptWeflow(rows,meta);
  if (options.dataJs || weflow || isWetrace(source,meta,rows)) {
    const orderOnly = normalizeWetrace(rows,meta,omitted);
    return {...standardChat(rows,total,true),total,omittedByReason:omitted,source:weflow?'weflow':'wetrace',orderOnly,encoding,chunkHashes};
  }
  const sourceRows = source === 'blob_data' && rows.every((m,i) =>
    Number.isSafeInteger(m.source_row) && m.source_row > (i ? rows[i-1].source_row : 0));
  if(source === 'blob_data' && rows.some(m=>'source_row' in m) && !sourceRows) throw new Error('标准 JSON 的 source_row 必须为严格递增的正整数，不能重复或混用。');
  const sessions=new Set(rows.map(m=>first(m,['talker','session'])).filter(Boolean));
  if(sessions.size>1) throw new Error('检测到多个会话，请分别导出每个单聊。');
  const orderOnly=normalizeGeneric(rows,meta,sourceRows,omitted);
  return {...standardChat(rows,total,true),total,omittedByReason:omitted,orderOnly,source:source==='blob_data'?'memobase':'json',encoding,chunkHashes};
}

async function hashBytes(bytes) {
  if(!globalThis.crypto?.subtle) throw new Error('当前环境不支持文件校验，请使用新版浏览器并通过 HTTPS 或 localhost 打开。');
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
}

async function readText(file,{onProgress,signal}={}) {
  for(const encoding of ['utf-8','gb18030']) {
    const decoder=new TextDecoder(encoding,{fatal:true}),parts=[],chunkHashes=[];
    try {
      for(let offset=0;offset<file.size;offset+=READ_BYTES) {
        abort(signal);
        const end=Math.min(offset+READ_BYTES,file.size),bytes=await file.slice(offset,end).arrayBuffer();
        abort(signal);parts.push(decoder.decode(bytes,{stream:true}));
        chunkHashes.push(await hashBytes(bytes));onProgress?.(end,file.size);
      }
      parts.push(decoder.decode());
      const text=parts.join('').replace(/^\ufeff/u,'');
      if(text.includes('\0')) throw new Error('文件含二进制或不支持的编码，请导出 UTF-8 文本。');
      return {text,encoding,chunkHashes};
    } catch(error) {
      if(error.name==='AbortError' || !(error instanceof TypeError)) throw error;
      if(encoding==='gb18030') throw new Error('文件编码无法识别，请另存为 UTF-8。');
    }
  }
}

async function importLegacy(file,format,options) {
  const {parseRecords,inspectRecords}=await import('../core.mjs');
  const {text,encoding,chunkHashes}=await readText(file,options);
  abort(options.signal);
  const {records}=parseRecords(text,format),inspection=inspectRecords(records,format);
  if(inspection.unattributed_count) throw new Error(`有 ${inspection.unattributed_count} 条消息缺少发送者或发送方向，请补全原文件后再导入。`);
  const senders=inspection.speakers,known=new Map();
  const knownNames=new Set([...senders,'我','本人','对方']);
  if(format==='txt' && records.some(r=>(r.folded_headers || []).some(name=>knownNames.has(name) || senders.length<2))) {
    throw new Error('TXT 中有未带时间的发送者行，可能被并入上一人的消息。请给这些行补上时间（未知可写 []），或改用 JSON / CSV 后再导入。');
  }
  for(const r of records) if(r.text && r.sender && r.own!==null) {
    if(known.has(r.sender) && known.get(r.sender)!==r.own) throw new Error('同一发送者的方向标记冲突。');
    known.set(r.sender,r.own);
  }
  if(new Set(known.values()).size<known.size) throw new Error('两位发送者被标记为同一方向，请核对导出文件。');
  const markedOther=senders.find(name=>known.get(name)===false);
  const firstName=senders.find(name=>known.get(name)===true) || inspection.suggested_self_name || (markedOther && senders.find(name=>name!==markedOther)) || senders[0];
  if(firstName && known.get(firstName)===false && senders.length>1) throw new Error('发送者与方向冲突，请核对导出文件。');
  const omitted=omissionCounts(),rows=[];
  for(const r of records) {
    if(!r.text) {
      markOmitted(omitted,r.unknown_sender?'unknown_sender':r.system_message?'system':r.unsupported_media?'non_text':'empty');
      continue;
    }
    const side=r.own!==null?Number(!r.own):known.has(r.sender)?Number(!known.get(r.sender)):Number(r.sender!==firstName);
    rows.push({id:r.row,side,text:r.text,date:r.stamp || '',eligible:true,label:r.sender || (side?'发送方 B':'发送方 A')});
  }
  if(!rows.length) throw new Error('文件中没有可读的聊天消息。');
  abort(options.signal);
  return {...standardChat(rows,records.length,true),total:records.length,omittedByReason:omitted,source:format,encoding,chunkHashes,
    orderOnly:!inspection.suggested_self_name && !inspection.has_direction,warnings:inspection.warnings};
}

/** Import a local File/Blob. No network, persistence, credential access or imported HTML execution. */
export async function importChat(file,options={}) {
  const {signal,onProgress}=options;
  abort(signal);
  if(!file || !Number.isSafeInteger(file.size) || file.size<=0 || typeof file.slice!=='function') throw new Error('请选择非空聊天文件。');
  if(file.size>MAX_DATA_JS_ZIP_BYTES) throw new Error('文件超过 1 GiB，请拆分单聊后再导入。');
  const fileName=typeof file.name==='string'?file.name:'chat.json';
  let format=options.format || (/\.([^.]+)$/u.exec(fileName)?.[1] || '').toLowerCase();
  const sniff=format==='zip'?0:file.size>IMPORT_LIMITS.max_file_bytes?2:512;
  const prefix=sniff?new Uint8Array(await file.slice(0,Math.min(sniff,file.size)).arrayBuffer()):new Uint8Array();
  abort(signal);
  const zipped=format==='zip' || prefix[0]===0x50 && prefix[1]===0x4b;
  let sourceName='',originalBytes=file.size;
  if(zipped) {
    const checked={size:file.size,slice(start,end){abort(signal);return file.slice(start,end);}};
    const extracted=await extractWetraceJsonFromZip(checked);
    abort(signal);sourceName=extracted.sourceName;file=new Blob([extracted.bytes]);format='json';
  }
  if(file.size>IMPORT_LIMITS.max_file_bytes) throw new Error('聊天文件超过 32 MiB，请按日期拆分后再导入。');
  if(!zipped && (prefix[0]===255 && prefix[1]===254 || prefix[0]===254 && prefix[1]===255)) throw new Error('请将 UTF-16 文件另存为 UTF-8 后再导入。');
  if(format==='htm') format='html';
  if(!['json','txt','csv','html'].includes(format)) {
    const start=new TextDecoder().decode(prefix).trimStart();
    format=/^[\[{]/u.test(start)?'json':start.startsWith('<')?'html':'txt';
  }
  // A Blob has no extension; sniff its content instead of assuming JSON.
  if(typeof file.name!=='string' && !options.format && !zipped) {
    const start=new TextDecoder().decode(prefix).trimStart();
    format=/^[\[{]/u.test(start)?'json':start.startsWith('<')?'html':'txt';
  }
  let lastProgress=0;
  const progress=(done,total)=>{if(done>lastProgress){lastProgress=done;onProgress?.(done,total);}};
  const out=format==='json'?await importJson(file,{...options,dataJs:sourceName==='data.js',onProgress:progress}):await importLegacy(file,format,{...options,onProgress:progress});
  abort(signal);
  const {chunkHashes,...result}=out;
  const fingerprint='sha256-tree-v1:'+await hashBytes(new TextEncoder().encode(JSON.stringify({bytes:file.size,chunk_bytes:READ_BYTES,sha256:chunkHashes})));
  const eligibleCount=result.rows.filter(row=>row.eligible).length;
  const warnings=[...(result.warnings || [])];
  if(result.encoding==='gb18030') warnings.push('检测到 GB18030 编码，已转换为 Unicode；请核对双方原话。');
  if(result.orderOnly) warnings.push('A/B 按导出文件的成员或首次出现顺序排列，不代表本人/对方，请核对称呼。');
  const ineligible=result.rows.length-eligibleCount;
  if(result.omitted!==Object.values(result.omittedByReason).reduce((a,b)=>a+b,0)) throw new Error('导入记录计数不一致，已停止分析。');
  return {...result,eligibleCount,fingerprint,warnings,importInfo:{schema_version:'shili-chat/1',format:result.source,encoding:result.encoding,
    file_name:fileName,file_bytes:originalBytes,chat_bytes:file.size,...(sourceName && {archive_entry:sourceName}),
    fingerprint,fingerprint_scope:zipped?'selected_chat_bytes':'file_bytes',total:result.total,kept:result.rows.length,eligible:eligibleCount,
    omitted:result.omitted,omitted_by_reason:result.omittedByReason,ineligible,worker:false}};
}

/** Rebuild a portable chat after the user changes display names or swaps A/B; source IDs stay intact. */
export function rebuildStandardChat(parsed) {
  if(!Array.isArray(parsed?.rows) || !Array.isArray(parsed?.names) || parsed.names.length!==2) throw new Error('聊天数据不完整。');
  const rows=parsed.rows.map(row=>({...row,label:parsed.names[row.side]}));
  return standardChat(rows,parsed.total ?? rows.length,true).standard;
}
