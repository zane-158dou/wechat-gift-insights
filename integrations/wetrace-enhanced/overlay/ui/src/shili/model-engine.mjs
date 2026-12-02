import {prepareShili} from './engine.mjs';
import {generateStructuredProfiles, structuredMarkdown, adaptReportsForGifts, PROFILE_SYSTEM,
  PROFILE_AUDIT_SYSTEM, profileInput, profileAuditInput, profileAuditOutput} from './vendor/public/structured-profiles.mjs';
import {giftCandidates, recommendReportGifts} from './vendor/public/report-gifts.mjs';

// Omit path-bearing lines altogether: a whitespace-delimited replacement can leak
// the remainder of a local file name containing spaces and invent a false quote.
const localPath = /(?:file:\/{1,3}|[a-z]:[\\/]|\\\\|(?:^|[\s("'=:：])\/(?!\/)[^\s/]|\/(?:Users|home|mnt|tmp|var|Volumes|storage)\/|(?:~|\.{1,2})[\\/])/iu;

/** request is supplied by the consent-gated UI; this module never selects a URL. */
export async function analyzeWithModel(payload, {peer, signal, model, request, onProgress, depth = 'balanced'} = {}) {
  if (typeof request !== 'function') throw new TypeError('缺少模型请求接口。');
  const {records, senderIds, check} = prepareShili(payload, {peer, signal});
  const rows = records.filter(r => r.text && !localPath.test(r.text) && !senderIds.some(id => r.text.includes(id)))
    .map(r => ({id:r.row, side:r.own ? 0 : 1, date:r.stamp || '', text:r.text, eligible:true, voice_transcript:r.voice_transcript}));
  if (![0,1].every(side => rows.some(r => r.side === side))) throw new Error('所选范围缺少双方可发送的正文。');
  const parsed = {names:['我','对方'], rows, total:records.length, omitted:records.length-rows.length};
  const infer = audit => async (input, {signal}) => {
    check();
    const packet = audit ? profileAuditInput(input) : profileInput(input);
    let system = audit ? PROFILE_AUDIT_SYSTEM : PROFILE_SYSTEM;
    if (audit && ['statement_actor','evidence_actor','statement_target','evidence_target'].includes(input.retry_missing_role))
      system += '\n上次输出缺少必填字段 '+input.retry_missing_role+'。请重新复核整批，在每项中显式填写人物归属字段；无法确定时填写 null。';
    const reply = await request({messages:[{role:'system',content:system},{role:'user',content:JSON.stringify(packet)}]}, signal);
    check();
    const body = reply?.choices?.[0]?.message?.content ?? reply?.content ?? reply;
    const output = typeof body === 'string' ? JSON.parse(body) : body;
    if (audit) profileAuditOutput(output, packet, {requireAttribution:true});
    return {...output, usage:reply?.usage ?? output?.usage};
  };
  const report = await generateStructuredProfiles(parsed, {consent:true, mode:'custom', model, signal,
    onProgress, scope:depth, request:infer(false), auditRequest:infer(true)});
  check();
  const people = adaptReportsForGifts(report).map(person => ({name:person.name, candidates:giftCandidates(person)}));
  return {...report, markdown:structuredMarkdown(report) + (report.usage?.tokens_complete === false ? '\n\n提示：部分请求未返回用量；上方数字仅为已回报数量，并不代表免费。' : ''), people};
}

export function recommendFromModel(result, side, {occasion, budget, style, intent, deliver_by, exclude, wish, selectedIndices = []}) {
  const reports = adaptReportsForGifts(result);
  if (![0,1].includes(side)) throw new Error('请选择有效的收礼人。');
  const candidates = giftCandidates(reports[side]);
  const selected = [...new Set(selectedIndices)].map(i => {
    const c = candidates[i];
    if (!Number.isInteger(i) || !['like','want'].includes(c?.kind)) throw new Error('只能确认当前收礼人的兴趣或愿望候选。');
    return {index:i, kind:c.kind, label:c.label};
  });
  const gift = recommendReportGifts(reports, side, {occasion,budget,style,intent,deliver_by,exclude,wish,selected});
  return {...gift, ideas:gift.gifts.ideas.map(i=>({...i,reason:[i.reason,i.price_note].filter(Boolean).join('。')}))};
}
