// Streaming JSON reader. A frame tracks grammar and location, not the subtree.
const invalid = () => { throw new Error('JSON 格式错误或文件不完整。'); };
const fields = new Set('role type typeName content text message senderWxid sender_id senderId sender from senderName alias isSelf created_at datetime timestamp createTime time serverId sortSeq replyToServerId quotedContent'.split(' '));
const quotedIdFields = ['replyToServerId','quotedServerId','replyServerId'];
const replyFields = new Set(['replyText','quotedContent',...quotedIdFields]);
const idFields = new Set(['serverId','sortSeq',...quotedIdFields]);
const metadata = new Set(['username', 'type', 'displayName', 'blob_type']);

function documentReader(meta, onRow) {
  const stack = [];
  let root = false, messages = false;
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
      messages = true; loc = 'messages';
    } else if (f?.loc === 'root' && f.key === 'blob_data' && kind === '{') loc = 'wrapper';
    else if (f?.loc === 'messages') {
      if (kind !== '{') throw new Error('消息必须是 JSON 对象。');
      loc = 'row';
    } else if (f?.loc === 'row' && f.key === 'extra' && kind === '{') loc = 'reply';
    else if ((f?.loc === 'row' && fields.has(f.key)) || (f?.loc === 'reply' && replyFields.has(f.key))) {
      f.data[f.key] = container ? {} : idFields.has(f.key) && raw && /^-?\d+$/.test(raw) ? raw : value;
    } else if (f?.loc === 'root' && metadata.has(f.key) && kind === 'string') meta[f.key] = value;
    if (container) {
      const data = loc === 'row' || loc === 'reply' ? Object.create(null) : null;
      if (loc === 'reply') f.data.extra = data;
      stack.push({loc, object:kind === '{', state:'first', data});
    }
  }
  return {token, finish() {
    if (!root || stack.length) invalid();
    if (!messages) throw new Error('请提供消息数组、含 messages 的导出文件或 Memobase Chat JSON。');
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
function dateOf(m) {
  const d = first(m, ['created_at','datetime','timestamp','createTime','time']);
  if (!/^\d{10}(?:\d{3})?$/.test(d)) return d;
  return new Date(Number(d) * (d.length === 10 ? 1000 : 1) + 28800000).toISOString().slice(0,19) + '+08:00';
}

function messageText(m) {
  const raw = 'content' in m ? m.content : 'text' in m ? m.text : m.message;
  const nativeReply = String(m.type) === '244813135921' || m.typeName === 'type_244813135921';
  const marker = typeof raw === 'string' ? /\r?\n↪[ \t]+/u.exec(raw) : null;
  const extra = nativeReply ? m.extra || {} : {};
  const replyToServerId = first(m,['replyToServerId']) || first(extra,quotedIdFields);
  const quotedContent = first(m,['quotedContent']) || first(extra,['quotedContent']) ||
    (marker ? raw.slice(marker.index+marker[0].length).trim() : '');
  const separateBody = typeof extra.replyText === 'string' ? extra.replyText : marker ? raw.slice(0,marker.index) : undefined;
  const text = separateBody ?? raw;
  const textualType = nativeReply ? typeof separateBody === 'string' && !/^\s*<(?:\?xml|msg|appmsg)\b/i.test(separateBody) :
    m.type == null || /^(1|text|chat|message)$/i.test(String(m.type));
  return {
    text, textualType,
    ...(nativeReply && !textualType && {type:'244813135921'}),
    ...(replyToServerId && {replyToServerId}),
    ...(quotedContent && {quotedContent:quotedContent.slice(0,600)}),
  };
}

/** Import a local File/Blob; onProgress receives bytes read and total bytes. */
export async function importChat(file, {onProgress} = {}) {
  const meta = Object.create(null), rows = [], ids = new Set(), flags = new Set();
  let total = 0, roles = 0;
  const parser = documentReader(meta, m => {
    const id = ++total;
    if (m.role === 'system' || String(m.type) === '10000' || m.typeName === 'system') return;
    const {text,textualType,...reply} = messageText(m);
    if (text == null || (typeof text === 'string' && !text.trim())) return;
    if (typeof text !== 'string') throw new Error(`第 ${id} 条消息的正文需要是字符串。`);
    const sender = first(m, ['senderWxid','sender_id','senderId','sender','from','senderName']);
    if (sender) ids.add(sender);
    if (ids.size > 2) throw new Error('检测到超过两名发送者，请导入双人聊天。');
    if (typeof m.isSelf === 'boolean') flags.add(m.isSelf);
    if (m.role === 'user' || m.role === 'assistant') roles++;
    else if (m.role != null) throw new Error('不支持的消息角色。');
    const eligible = textualType &&
      !/^\s*[\[【](?:图片|表情|视频|语音|文件|动画表情)[^\]】]*[\]】]\s*$/u.test(text);
    const serverId = first(m,['serverId']), sortSeq = first(m,['sortSeq']);
    rows.push({id, text, date:dateOf(m), eligible, sender, role:m.role, self:m.isSelf, label:first(m,['alias','senderName','sender','from']),
      ...reply, ...(serverId && {serverId}), ...(sortSeq && {sortSeq})});
  });
  const tokens = lexer(parser.token), decoder = new TextDecoder('utf-8', {fatal:true});
  for (let offset = 0; offset < file.size;) {
    const end = Math.min(offset + 256 * 1024, file.size);
    tokens.push(decoder.decode(await file.slice(offset,end).arrayBuffer(), {stream:true}));
    offset = end; onProgress?.(end, file.size);
  }
  tokens.push(decoder.decode()); tokens.finish(); parser.finish();
  if (['group','chatroom'].includes(meta.type) || meta.username?.endsWith('@chatroom')) throw new Error('当前支持双人聊天，请选择单聊导出文件。');
  if (meta.blob_type && meta.blob_type !== 'chat') throw new Error('请导入 Memobase Chat JSON。');
  if (!rows.length) throw new Error('文件中没有可读的聊天消息。');
  if (roles && roles !== rows.length) throw new Error('部分消息缺少角色，请统一补齐 user / assistant。');

  const counts = [0,0], labels = [new Map(),new Map()], ordered = [...ids], mapped = new Map();
  const parts = ['{"blob_type":"chat","blob_data":{"messages":['];
  let buffer = '';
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
    counts[side]++; if (label) labels[side].set(label, (labels[side].get(label) || 0) + 1);
    rows[i] = {id,side,text,date,eligible,...messageMeta};
    const record = {role:side ? 'assistant' : 'user', content:text,...messageMeta};
    if (label) record.alias = label;
    if (date) record.created_at = date;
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
