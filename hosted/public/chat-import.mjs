// Streaming JSON reader. A frame tracks grammar and location, not the subtree.
const invalid = () => { throw new Error('JSON 格式错误或文件不完整。'); };
const fields = new Set('role type typeName subType content text message senderWxid sender_id senderId sender from senderName alias isSelf isChatRoom talker talkerName session created_at datetime timestamp createTime time source_row id localId serverId sortSeq seq replyToServerId quotedContent'.split(' '));
const quotedIdFields = ['replyToServerId','quotedServerId','replyServerId'];
const extraFields = new Set(['kind','replyText','quotedContent','transcription',...quotedIdFields]);
const referenceFields = new Set(['content','serverId']);
const idFields = new Set(['id','localId','serverId','sortSeq','seq',...quotedIdFields]);
const metadata = new Set(['username','type','displayName','blob_type','messageCount','exportedAt','success','selfWxid','talker','talkerName']);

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
    if (!container && kind !== 'string' && kind !== 'scalar') invalid();
    let loc = '';
    if (!f && kind === '{') loc = 'root';
    else if ((!f || (['root','wrapper'].includes(f.loc) && f.key === 'messages')) && kind === '[') {
      if (messages) throw new Error('检测到多个消息数组。');
      messages = !f ? 'array' : f.loc === 'wrapper' ? 'blob_data' : 'messages';
      loc = 'messages';
    } else if (f?.loc === 'root' && f.key === 'blob_data' && kind === '{') loc = 'wrapper';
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
        (f?.loc === 'contents' && f.key === 'voiceText') || (f?.loc === 'refer' && referenceFields.has(f.key))) {
      f.data[f.key] = container ? {} : idFields.has(f.key) && raw && /^-?\d+$/.test(raw) ? raw : value;
    } else if (f?.loc === 'root' && metadata.has(f.key) && !container &&
        (kind === 'string' || ['messageCount','success'].includes(f.key))) meta[f.key] = value;
    if (container) {
      const nested = ['extra','contents','refer'].includes(loc);
      const data = loc === 'row' || nested ? {} : null;
      if (nested) f.data[f.key] = data;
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
  let mode = '', parts = [], escaped = false;
  const special = /["\\\x00-\x1f]/g, atom = /[^\s\[\]{},:"]+/y, whitespace = /[ \n\t\r]+/y;
  function finishAtom() {
    const raw = parts.join('');
    if (!/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(raw)) invalid();
    emit('scalar', JSON.parse(raw), raw); parts = []; mode = '';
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
        if (match?.[0] !== '"') { parts.push(s.slice(start)); return; }
        i = special.lastIndex; parts.push(s.slice(start, i));
        emit('string', JSON.parse(parts.join(''))); parts = []; mode = ''; continue;
      }
      if (mode === 'atom') {
        atom.lastIndex = i;
        const run = atom.exec(s);
        if (run) { parts.push(run[0]); i = atom.lastIndex; }
        if (i < s.length) finishAtom();
        continue;
      }
      whitespace.lastIndex = i;
      if (whitespace.test(s)) { i = whitespace.lastIndex; continue; }
      const c = s[i++];
      if ('[]{},:'.includes(c)) emit(c);
      else if (c === '"') { mode = 'string'; parts = ['"']; }
      else if (/[-0-9tfn]/.test(c)) { mode = 'atom'; parts = [c]; }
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
  const quotedContent = first(m,['quotedContent']) || first(extra,['quotedContent']) ||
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
    return {text:typeof transcription === 'string' && transcription.trim() ? transcription : m.contents?.voiceText,textualType:true};
  }
  return {text:m.content ?? m.text ?? m.message,textualType:type === '1' || type === 'text'};
}

function knownSender(value) {
  return /^(?:未知(?:用户|发送者|联系人)?|unknown|0)$/iu.test(value) ? '' : value;
}

function normalizeWetrace(rows, meta) {
  if ('messageCount' in meta && meta.messageCount !== rows.length) {
    throw new Error('WeTrace 导出消息数量与清单不一致，请重新导出完整 JSON。');
  }
  const nameAccounts = new Map();
  let session = '', peerName = first(meta,['displayName','talkerName']), kept = 0;
  for (const [i,m] of rows.entries()) {
    rows[i] = null;
    const talker = first(m,['talker','session']);
    if (m.isChatRoom === true || groupSession(talker)) groupError();
    if (talker && session && talker !== session) throw new Error('检测到多个会话，请分别导出每个单聊。');
    session ||= talker;
    peerName ||= first(m,['talkerName']);
    if (isSystem(m)) continue;
    const {text,textualType,...reply} = wetraceText(m);
    if (!textualType || typeof text !== 'string' || !text.trim() || mediaPlaceholder(text)) continue;
    // senderId is local to one database shard. Prefer an account or a known nickname.
    const account = knownSender(first(m,['senderWxid','sender']));
    const label = knownSender(first(m,['senderName','alias']));
    if (!account && !label) continue;
    if (account && label) {
      const known = nameAccounts.get(label);
      nameAccounts.set(label, known === undefined || known === account ? account : null);
    }
    const epoch = first(m,['createTime']);
    const dates = /^\d{10}(?:\d{3})?$/.test(epoch) ? ['createTime'] : ['created_at','time','datetime','timestamp'];
    const date = dateOf(m,dates,true);
    const serverId = first(m,['serverId']), sortSeq = first(m,['sortSeq','seq']), localId = first(m,['id']);
    rows[kept++] = {id:i+1,text,date,account,label,self:m.isSelf,...reply,
      ...(serverId && {serverId}),...(sortSeq && {sortSeq}),...(localId && {localId})};
  }
  rows.length = kept;

  const speakers = new Map();
  kept = 0;
  for (const row of rows) {
    const account = row.account || nameAccounts.get(row.label);
    if (account === null) continue; // A nickname shared by two accounts cannot identify this row.
    const key = account ? 'account:' + account : 'name:' + row.label;
    if (!speakers.has(key)) speakers.set(key,{account,names:new Set(),self:false,other:false});
    if (speakers.size > 2) throw new Error('检测到超过两名发送者，请导入双人聊天。');
    const speaker = speakers.get(key);
    speaker.names.add(row.label);
    speaker.self ||= row.self === true;
    speaker.other ||= row.self === false;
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
  const peer = (peerAccount && participants.find(s => s.account === peerAccount)) ||
    (peerNames.length === 1 && peerNames[0] !== owner ? peerNames[0] : undefined);
  if (owner && owner === peer) throw new Error('WeTrace 的本人账号与联系人账号相同，请选择双人单聊。');
  const flagged = participants.filter(s => s.self);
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

function normalizeGeneric(rows, meta, sourceRows) {
  const ids = new Set(), flags = new Set();
  let kept = 0, roles = 0;
  for (const [i,m] of rows.entries()) {
    rows[i] = null;
    const id = sourceRows ? m.source_row : i+1;
    if (isSystem(m)) continue;
    const {text,textualType,...reply} = messageText(m,{literalText:sourceRows});
    if (text == null || (typeof text === 'string' && !text.trim())) continue;
    if (typeof text !== 'string') throw new Error(`第 ${id} 条消息的正文需要是字符串。`);
    const sender = first(m, ['senderWxid','sender_id','senderId','sender','from','senderName']);
    if (sender) ids.add(sender);
    if (ids.size > 2) throw new Error('检测到超过两名发送者，请导入双人聊天。');
    if (typeof m.isSelf === 'boolean') flags.add(m.isSelf);
    if (m.role === 'user' || m.role === 'assistant') roles++;
    else if (m.role != null) throw new Error('不支持的消息角色。');
    const eligible = textualType && !mediaPlaceholder(text);
    const serverId = first(m,['serverId']), sortSeq = first(m,['sortSeq']), localId = sourceRows && first(m,['localId']);
    rows[kept++] = {id,text,date:dateOf(m),eligible,sender,role:m.role,self:m.isSelf,label:first(m,['alias','senderName','sender','from']),
      ...reply,...(serverId && {serverId}),...(sortSeq && {sortSeq}),...(localId && {localId})};
  }
  rows.length = kept;
  if (!rows.length) throw new Error('文件中没有可读的聊天消息。');
  if (roles && roles !== rows.length) throw new Error('部分消息缺少角色，请统一补齐 user / assistant。');

  const ordered = [...ids], mapped = new Map();
  for (let i = 0; i < rows.length; i++) {
    const {id,text,date,eligible,sender,role,self,label:initialLabel,...messageMeta} = rows[i];
    let label = initialLabel, side;
    if (roles) side = Number(role === 'assistant');
    else if (ids.has(meta.username) && sender) {
      side = Number(sender === meta.username);
      label = side ? meta.displayName || label || '联系人' : '本人';
    } else if (flags.size === 2 && typeof self === 'boolean') {
      side = Number(!self); if (!side) label = '本人';
    } else if (sender && ids.size === 2) { side = ordered.indexOf(sender); label ||= sender; }
    else throw new Error(`无法可靠区分第 ${id} 条消息的发送方。`);
    if ((sender && ((mapped.has(sender) && mapped.get(sender) !== side) ||
        [...mapped].some(([other,s]) => other !== sender && s === side))) ||
        (flags.size === 2 && typeof self === 'boolean' && Number(!self) !== side)) {
      throw new Error(`第 ${id} 条消息的发送者标记冲突。`);
    }
    if (sender) mapped.set(sender, side);
    rows[i] = {id,side,text,date,eligible,label,...messageMeta};
  }
}

function standardChat(rows, total, sourceRows) {
  const counts = [0,0], labels = [new Map(),new Map()];
  const parts = ['{"blob_type":"chat","blob_data":{"messages":['];
  let buffer = '';
  for (const [i,row] of rows.entries()) {
    const {id,side,text,date,eligible,label,...messageMeta} = row;
    counts[side]++; if (label) labels[side].set(label, (labels[side].get(label) || 0) + 1);
    rows[i] = {id,side,text,date,eligible,...messageMeta};
    const record = {role:side ? 'assistant' : 'user', content:text,...messageMeta};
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

async function readChatRows(file, meta, rows, {onProgress, collectData = false} = {}) {
  const parser = documentReader(meta, m => {
    if (!isSystem(m)) { rows.push(m); return; }
    // Keep the export position and conversation markers while releasing the system body.
    const {role,type,typeName,talker,session,isChatRoom,source_row} = m;
    rows.push({role,type,typeName,talker,session,isChatRoom,source_row});
  }, collectData);
  const tokens = lexer(parser.token), decoder = new TextDecoder('utf-8', {fatal:true});
  for (let offset = 0; offset < file.size;) {
    const end = Math.min(offset + 256 * 1024, file.size);
    tokens.push(decoder.decode(await file.slice(offset,end).arrayBuffer(), {stream:true}));
    offset = end; onProgress?.(end, file.size);
  }
  tokens.push(decoder.decode()); tokens.finish();
  return parser.finish();
}

/** Import a local File/Blob; onProgress receives bytes read and total bytes. */
export async function importChat(file, {onProgress} = {}) {
  const meta = Object.create(null), rows = [];
  const source = await readChatRows(file,meta,rows,{onProgress});
  if (['group','chatroom','群聊'].includes(meta.type?.toLowerCase()) || groupSession(meta.username) || groupSession(meta.talker)) groupError();
  if (meta.blob_type && meta.blob_type !== 'chat') throw new Error('请导入 Memobase Chat JSON。');
  // The data array can precede its success flag, or belong to an unrelated field in a legacy file.
  // Collect its messages only after the document identifies data as its chat source.
  if (source === 'data') await readChatRows(file,meta,rows,{collectData:true});
  const total = rows.length;
  if (isWetrace(source,meta,rows)) {
    const orderOnly = normalizeWetrace(rows,meta);
    return {...standardChat(rows,total,true),source:'wetrace',orderOnly};
  }
  const sourceRows = source === 'blob_data' && rows.every((m,i) =>
    Number.isSafeInteger(m.source_row) && m.source_row > (i ? rows[i-1].source_row : 0));
  normalizeGeneric(rows,meta,sourceRows);
  return standardChat(rows,total,sourceRows);
}
