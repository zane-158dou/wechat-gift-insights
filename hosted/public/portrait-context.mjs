const MAX_ROWS = 48;
const MAX_TEXT = 360;
const MAX_PREVIEW = 160;
const MAX_CHARS = 13500;
const MAX_NOTE = 500;
const SESSION_GAP = 15 * 60 * 1000;
const SIGNALS = {
  invites: /要不要|要不|一起|想去|约(?:好|了|吗)|定在|几点见|七点见|改到|改成/u,
  followUp: /后来|最后|临时|改口|取消|没(?:有)?(?:去|来|见|到|参加|赶上)|不去了|不再|以前|现在/u,
  actions: /到了|到场|到家|在现场|去了|看了|听了|见面了|参加了|吃了|做了|用过|买了|收到|去了现场/u,
  preference: /喜欢|不爱|想(?:看|吃|听|学|试|买)|愿意|更想|习惯|每(?:周|天)/u,
};
const STOP_WORDS = new Set('刚才 这个 那个 这样 之前 一起 还是 最后 现在 后来 时候 当时 今天 明天 昨天 喜欢 不喜欢 有点 什么 怎么 知道 应该 感觉 真的 终于 不能 可以 我们 你们 没有 已经 不要 要不 想去 想要'.split(' '));
const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh', {granularity:'word'}) : null;
const isSide = side => side === 0 || side === 1;
const nonempty = (value, max) => typeof value === 'string' && value.length <= max && !!value.trim();
const isoDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?=$|[T ])/.test(value) ? value.slice(0,10) : '';
const invalidInput = () => { throw new TypeError('情境片段格式无效。'); };
const invalidOutput = () => { throw Object.assign(new Error('模型返回的情境复核格式无效。'), {code:'MODEL_OUTPUT_INVALID'}); };

function keywords(text) {
  const words = segmenter ? Array.from(segmenter.segment(text), item => item.isWordLike ? item.segment : '') :
    text.match(/[\p{L}\p{N}]+/gu) || [];
  return [...new Set(words.map(word => word.toLowerCase()).filter(word =>
    word.length >= 2 && /[\p{L}]/u.test(word) && !STOP_WORDS.has(word)
  ))].sort((a,b) => b.length - a.length).slice(0,8);
}

function excerpt(text, quote = '') {
  if (text.length <= MAX_TEXT) return text;
  const position = quote ? text.indexOf(quote.slice(0,MAX_TEXT)) : -1;
  if (position >= 0) return text.slice(Math.max(0,position-40),Math.max(0,position-40)+MAX_TEXT);
  const beginning = text.slice(0,MAX_TEXT), ending = text.slice(-MAX_TEXT);
  return Object.values(SIGNALS).some(signal => signal.test(beginning)) || !Object.values(SIGNALS).some(signal => signal.test(ending)) ?
    beginning : ending;
}

/** Select bounded windows and recheck related terms in other sessions before any upload. */
export function buildPortraitContext(rows, reports, recollection = '') {
  const facts = new Map(reports.flatMap(report => report.facts.map(fact => [fact.id,fact])));
  const note = recollection.trim().slice(0,MAX_NOTE);
  const seen = new Set();
  const ordered = [];
  for (const source of rows) {
    if (!source.eligible || !isSide(source.side) || !source.text.trim()) continue;
    if (source.serverId && source.serverId !== '0') {
      if (seen.has(source.serverId)) continue;
      seen.add(source.serverId);
    }
    const stamp = isoDay(source.date) ? Date.parse(source.date.replace(' ','T')) : NaN;
    const date = Number.isFinite(stamp) ? source.date.slice(0,128) : '';
    const fact = facts.get(source.id);
    const text = excerpt(source.text,fact?.quote);
    const followUp = SIGNALS.followUp.test(text), action = SIGNALS.actions.test(text);
    const score = Number(Boolean(fact))*3 + Number(Boolean(source.replyToServerId || source.quotedContent))*5 +
      Number(SIGNALS.invites.test(text))*3 + Number(followUp)*4 + Number(action)*3 + Number(SIGNALS.preference.test(text))*2;
    ordered.push({source,date,stamp,text,score,followUp,action,topic:fact?.topic || ''});
  }
  if (new Set(ordered.map(row => row.source.side)).size < 2) return {rows:[],recollection:note};
  // Keep undated rows in their export slots while putting dated turns in order.
  const dated = ordered.filter(row => Number.isFinite(row.stamp)).sort((a,b) =>
    a.stamp - b.stamp || (a.source.sortSeq && b.source.sortSeq ? a.source.sortSeq.localeCompare(b.source.sortSeq,'en',{numeric:true}) : 0) || a.source.id-b.source.id
  );
  let nextDated = 0;
  for (const [i,row] of ordered.entries()) if (Number.isFinite(row.stamp)) ordered[i] = dated[nextDated++];

  const byNative = new Map();
  let session = 1, previous;
  for (const [i,row] of ordered.entries()) {
    if (Number.isFinite(row.stamp)) {
      if (previous) {
        const dateOnly = row.date.length === 10 || previous.date.length === 10;
        if (dateOnly ? isoDay(row.date) !== isoDay(previous.date) : row.stamp - previous.stamp >= SESSION_GAP) session++;
      }
      previous = row;
    }
    row.session = session;
    if (row.source.serverId && row.source.serverId !== '0') byNative.set(row.source.serverId,i);
  }

  const selected = new Map();
  let cost = note.length;
  function add(index) {
    if (selected.has(index) || selected.size >= MAX_ROWS) return;
    const {source,date,text,session} = ordered[index];
    const preview = source.quotedContent?.slice(0,MAX_PREVIEW) || '';
    const size = text.length + date.length + preview.length + 65;
    if (cost + size > MAX_CHARS) return;
    cost += size;
    selected.set(index,{id:source.id,side:source.side,date,text,session,...(preview && {quote_preview:preview})});
  }
  function explicitReply(index) {
    const target = byNative.get(ordered[index].source.replyToServerId);
    return target !== undefined && target < index ? target : -1;
  }
  function replyIndex(index) {
    const {source} = ordered[index];
    if (source.replyToServerId) return explicitReply(index);
    if (!source.quotedContent) return -1;
    const matches = [];
    for (let i = Math.max(0,index-40); i < index; i++) {
      if (ordered[i].session !== ordered[index].session) continue;
      if (ordered[i].source.text.trim() === source.quotedContent) matches.push(i);
    }
    return matches.length === 1 ? matches[0] : -1;
  }
  function addWindow(index) {
    const {session} = ordered[index];
    add(index);
    for (let distance=1; distance<=3; distance++) {
      for (const neighbor of [index-distance,index+distance]) {
        if (ordered[neighbor]?.session === session) add(neighbor);
      }
    }
    for (let neighbor=index-3; neighbor<=index+3; neighbor++) {
      if (!selected.has(neighbor) || ordered[neighbor].session !== session) continue;
      const target = replyIndex(neighbor);
      if (target >= 0) add(target);
    }
  }

  const ranked = ordered.map((row,index) => ({index,score:row.score}))
    .filter(item => item.score > 0).sort((a,b) => b.score-a.score || b.index-a.index);
  const seeds = ranked.length ? ranked : [{index:ordered.length-1}];
  const centers = [0,1].map(side => ranked.find(({index}) => ordered[index].source.side === side)?.index)
    .filter(index => index !== undefined);
  const usedSessions = new Set(centers.map(index => ordered[index].session));
  for (const {index} of seeds) {
    const {session} = ordered[index];
    if (usedSessions.has(session)) continue;
    usedSessions.add(session);
    centers.push(index);
    if (centers.length === 3) break;
  }
  for (const index of centers) addWindow(index);
  if (new Set([...selected.values()].map(row => row.side)).size < 2) {
    const side = selected.values().next().value?.side;
    const index = ordered.findLastIndex(row => row.source.side !== side);
    if (index >= 0) addWindow(index);
  }
  const earlierMatches = [];
  for (const center of centers) {
    const base = ordered[center];
    const local = ordered.slice(Math.max(0,center-2),center+3).filter(row => row.session === base.session);
    const terms = keywords(base.topic + ' ' + local.map(row => row.text).join(' ') + ' ' + note);
    let earlier, later;
    for (let i=0; i<ordered.length; i++) {
      const row = ordered[i];
      if (row.session === base.session || selected.has(i)) continue;
      const text = row.text.toLowerCase();
      const matches = terms.reduce((score,word) => score + (text.includes(word) ? word.length : 0),0);
      const score = matches ? matches + Number(row.followUp)*4 + Number(row.action)*3 : 0;
      if (!score) continue;
      if (i < center) {
        if (!earlier || score >= earlier.score) earlier = {index:i,score};
      } else if (!later || score >= later.score) {
        later = {index:i,score};
      }
    }
    if (later) addWindow(later.index);
    if (earlier) earlierMatches.push(earlier.index);
  }
  for (const index of earlierMatches) addWindow(index);
  for (const {index} of seeds) {
    if (selected.size >= MAX_ROWS-6 || cost >= MAX_CHARS-2450) break;
    if (!selected.has(index)) addWindow(index);
  }
  const snippets = [...selected.entries()].sort(([a],[b]) => a-b).map(([index,row]) => {
    const target = selected.get(explicitReply(index));
    if (target) {
      const {quote_preview, ...body} = row;
      return {...body,reply_to:target.id};
    }
    return row;
  });
  return {rows:snippets,recollection:note};
}

/** Rebuild the wire model, keeping sender names, native IDs and unknown fields local. */
export function contextInput(data) {
  if (!Array.isArray(data?.rows) || data.rows.length < 2 || data.rows.length > MAX_ROWS ||
      typeof data.recollection !== 'string' || data.recollection.length > MAX_NOTE) invalidInput();
  const ids = new Set(), sides = new Set();
  let cost = data.recollection.length, lastSession = 0;
  const rows = data.rows.map(({id,side,date,text,session,reply_to,quote_preview}) => {
    if (!Number.isSafeInteger(id) || id < 1 || ids.has(id) || !isSide(side) ||
        !Number.isSafeInteger(session) || session < 1 || session < lastSession ||
        typeof date !== 'string' || date.length > 128 || !nonempty(text,MAX_TEXT) ||
        (reply_to !== undefined && !ids.has(reply_to)) ||
        (quote_preview !== undefined && !nonempty(quote_preview,MAX_PREVIEW)) ||
        (cost += text.length + date.length + (quote_preview?.length || 0) + 65) > MAX_CHARS) invalidInput();
    ids.add(id); sides.add(side); lastSession = session;
    return {id,side,date,text,session,...(reply_to !== undefined && {reply_to}),...(quote_preview && {quote_preview})};
  });
  if (sides.size !== 2) invalidInput();
  return {rows,recollection:data.recollection.trim()};
}

const stages = new Set(['none','proposed','agreed','occurred','did_not_occur','unclear']);
const didNotOccur = /没(?:有)?(?:去|来|见|到|参加|成行|做|吃|看|听|收到|用|玩|赶上|买成)|取消(?:了|掉|这次)|没能|未能|爽约|没成行|最后.{0,10}不去|\b(?:did not go|didn['’]t go|missed|couldn['’]t make it|cancelled|canceled)\b/iu;
const occurred = /到了|到场了|到家了|见面了|回来了|在现场|已经参加|已经去了|成行了|去了|看了|听了|见了|参加了|吃了|做了|用过|买了|收到了|玩了|拿到了|\b(?:went|arrived|attended|met|watched|received|got there|already left)\b/iu;
function explicitOutcome(stage, quote, text) {
  if (!quote) return false;
  const position = text.indexOf(quote);
  const sentenceEnd = /[。！？!?；;\n]/u;
  const before = text.slice(Math.max(0,position-45),position).split(sentenceEnd).at(-1);
  const after = /^[^。！？!?；;\n]*[!?！？]?/u.exec(text.slice(position+quote.length,position+quote.length+45))[0];
  const surrounding = before + quote + after;
  if (/[?？]|如果|假如|要是|等到|之后再|了.{0,8}(?:记得|给我发|跟我说)|\b(?:if|would|when you)\b/iu.test(surrounding)) return false;
  const match = (stage === 'occurred' ? occurred : didNotOccur).exec(quote);
  if (!match) return false;
  const prefix = before + quote.slice(0,match.index);
  if (/(?:并非|不是|差点|险些|本来想|原本想|计划|准备|打算).{0,3}$/u.test(prefix)) return false;
  if (stage === 'occurred' && (didNotOccur.test(quote) ||
      /(?:没(?:有)?|并未|未|不曾|从未|不).{0,2}$|\b(?:didn['’]t|did not|never|not|almost)\s+$/iu.test(prefix))) return false;
  return true;
}

export function contextOutput(output, input) {
  if (!Array.isArray(output?.profiles) || output.profiles.length !== 2 ||
      ![0,1].every(side => output.profiles.some(profile => profile?.side === side &&
        Array.isArray(profile.insights) && profile.insights.length <= 4))) invalidOutput();
  const ledger = new Map(input.rows.map((row,index) => [row.id,{...row,index}]));
  function citations(value, max) {
    if (!Array.isArray(value) || value.length > max || value.some(item =>
      !item || !nonempty(item.quote,180) || !ledger.get(item.id)?.text.includes(item.quote))) return null;
    return [...new Map(value.map(({id,quote}) => [id,{id,quote}])).values()].sort((a,b) => ledger.get(a.id).index-ledger.get(b.id).index);
  }
  const profiles = [0,1].map(side => {
    const insights = [], seen = new Set();
    for (const point of output.profiles.find(item => item.side === side).insights) {
      if (!point || !nonempty(point.topic,48) || !nonempty(point.interpretation,280) ||
          !nonempty(point.uncertainty,180) || !['one_event','cross_date'].includes(point.scope) || !stages.has(point.stage)) continue;
      const {scope,stage} = point;
      const evidence = citations(point.evidence,6), counter = citations(point.counter_evidence,4);
      const recollection = point.recollection_quote || '';
      if (!evidence || !counter || (recollection && (!nonempty(recollection,MAX_NOTE) || !input.recollection.includes(recollection)))) continue;
      const own = evidence.map(item => ledger.get(item.id)).filter(row => row.side === side);
      if (!own.length || evidence.length + Number(Boolean(recollection)) < 2) continue;
      const dated = own.filter(row => isoDay(row.date));
      if (scope === 'cross_date' && (new Set(dated.map(row => isoDay(row.date))).size < 2 ||
          new Set(dated.map(row => row.session)).size < 2)) continue;
      if (stage === 'agreed' && evidence.every(item => ledger.get(item.id).side === own[0].side)) continue;
      const uniqueCounter = counter.filter(item => evidence.every(source => source.id !== item.id));
      const outcome = [...evidence,...uniqueCounter].find(item => item.id === point.outcome_id);
      if (['occurred','did_not_occur'].includes(stage) && !explicitOutcome(stage,outcome?.quote,ledger.get(outcome?.id)?.text)) continue;
      const key = JSON.stringify(evidence.map(item => item.id));
      if (seen.has(key)) continue;
      seen.add(key);
      insights.push({topic:point.topic.trim(),scope,stage,interpretation:point.interpretation.trim(),uncertainty:point.uncertainty.trim(),
        evidence,counter_evidence:uniqueCounter,outcome_id:outcome?.id ?? null,recollection_quote:recollection});
    }
    return {side,insights};
  });
  return {profiles};
}
