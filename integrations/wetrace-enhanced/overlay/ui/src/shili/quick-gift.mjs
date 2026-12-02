import {prepareShili} from './engine.mjs';
import {analyzeWithModel} from './model-engine.mjs';
import {expandAllergens, giftDirections, keyword, validateGift} from './vendor/core.mjs';

export const RECENT_DAYS = 7;
export const ROW_LIMIT = 16;
export const CHAR_LIMIT = 240;
export const CALL_LIMIT = 3;
export const OCCASIONS = {birthday:'生日', holiday:'节日', thanks:'答谢', everyday:'日常', other:'其他'};
const insufficient = '近期私聊样本不足，或没有可确认的明确兴趣／愿望。请改用手填愿望。';
const positive = clue => ['want', 'like'].includes(clue?.kind) && keyword(clue.label) && typeof clue.quote === 'string' && clue.quote.trim() && !['historical','conflicted','changed','uncertain'].includes(clue.status);

function candidateList(candidates) {
  return candidates.filter(positive).map(({kind,label,quote}) => ({kind,label,quote}));
}

// Read the existing report only. Offline rule inferences and all non-gift claims stay out.
export function portraitGiftClues(portrait, side) {
  if (portrait?.mode === 'model') return candidateList(portrait.data.people[side === 'self' ? 0 : 1]?.candidates ?? []);
  if (portrait?.mode !== 'offline') return [];
  const levels = portrait.data.report?.profiles?.[side]?.preferences ?? [];
  return candidateList(portrait.data.preferences.filter(p => p.side === side && levels.some(record =>
    ['direct','user_confirmed'].includes(record.level) && record.kind === p.kind && record.label === p.label && record.evidence?.some(e => e.quote === p.quote))));
}

function terms(value) {
  const seen = new Set();
  return value.split(/[,，、;；\n]+/u).map(v=>v.trim()).filter(t=>{
    const key = keyword(t);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// No model call, request, URL or product catalog: only one explicitly selected positive.
export function planQuickGift(form) {
  const recipient = form.recipient.trim();
  if (!recipient) throw new Error('请填写收礼人。');
  const input = form.input;
  const isManual = input.type === 'manual';
  const topic = isManual ? input.wish.trim() : input.confirmed && positive(input.clue) ? input.clue.label.trim() : '';
  if (!keyword(topic)) throw new Error(isManual ? '请填写收礼人已明确表达的愿望。' : '请先核对并确认一条收礼人的原话。');
  const occasionName = Object.hasOwn(OCCASIONS, form.occasion) ? OCCASIONS[form.occasion] : '';
  const detail = form.occasion === 'holiday' || form.occasion === 'other' ? form.occasionDetail.trim() : '';
  const occasion = [occasionName,detail].filter(Boolean).join(' · ');
  const gift = validateGift({budget:form.budget, occasion:occasion || '未指定场合', style:form.style, intent:form.intent, deliver_by:form.arrival, preferences:[topic]});
  const label = gift.preferences[0];
  if (!keyword(label)) throw new Error('请填写不含个人联系方式的具体物品或兴趣。');
  const owned = terms(form.owned), avoid = terms(form.avoid);
  const expanded = expandAllergens(avoid);
  const blocked = [...new Set([...owned, ...expanded])];
  const prefs = [{kind:isManual ? 'want' : input.clue.kind, label, level:'user_confirmed',status:'active',evidence:[]}];
  const directions = giftDirections(prefs, gift, blocked);
  // An unknown but confirmed interest can be too vague for a direction. Do not
  // treat that as a blocked direction unless the interest itself was excluded.
  const allBlocked = !directions.length && (blocked.some(t=>keyword(label).includes(keyword(t))) || giftDirections(prefs,gift,[]).length > 0);
  return {recipient, occasion, budget:gift.budget, style:gift.style, intent:gift.intent, arrival:gift.deliver_by,
    source:input.type, label, quote:isManual ? '' : input.clue.quote, owned, avoid, expandedAvoid:expanded.filter(t=>!avoid.includes(t)), allBlocked,
    ideas:directions.map(({title,reason})=>({title,reason}))};
}

// The full export is validated before narrowing, so conflicts outside the
// sample cannot disappear. Only short, dated, original text goes to the model.
export async function recentGiftClues(payload, {peer, model, from, to, signal, request, onCall}) {
  if (!peer?.trim() || peer.toLowerCase().endsWith('@chatroom')) throw new Error('仅支持指定双人私聊。');
  const start = Date.parse(from), end = Date.parse(to);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end-start > (RECENT_DAYS * 24 + 1)*60*60*1000)
    throw new Error('近期私聊范围无效。');
  try { prepareShili(payload, {peer,signal}); }
  catch (e) { if (e.message.startsWith('所选范围缺少双方')) return {clues:[],processed:0,message:insufficient}; throw e; }
  const rows = payload.blob_data.messages.filter(r=>{
    const time = Date.parse(r.created_at);
    return time >= start && time < end && !r.type && !r.voice_transcript && r.content.trim() && r.content.length <= CHAR_LIMIT;
  }).sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at) || b.source_row-a.source_row).slice(0,ROW_LIMIT).reverse();
  if (!['user','assistant'].every(role=>rows.some(r=>r.role===role))) return {clues:[],processed:0,message:insufficient};
  let calls = 0, limited = false;
  let result;
  try {
    result = await analyzeWithModel({blob_type:'chat',blob_data:{messages:rows}}, {peer,model,signal,request:async (packet, subSignal)=>{
      signal?.throwIfAborted(); subSignal?.throwIfAborted();
      if (calls >= CALL_LIMIT) {
        limited = true;
        throw Object.assign(new Error('已达到模型请求上限。'),{retryable:false});
      }
      calls++;
      onCall?.(calls);
      return request(packet,subSignal);
    }});
  } catch (e) {
    if (limited) throw new Error('已达到模型请求上限，未完成核对。请改用手填愿望。');
    if (e.message.startsWith('所选范围缺少双方')) return {clues:[],processed:0,message:insufficient};
    throw e;
  }
  signal?.throwIfAborted();
  if (result.coverage.audit_status !== 'complete' || !result.coverage.complete) throw new Error('本轮没有完成线索复核，请改用手填愿望。');
  const clues = candidateList(result.people[1]?.candidates ?? []);
  return {clues, processed:result.coverage.processed, message:clues.length ? '' : insufficient};
}
