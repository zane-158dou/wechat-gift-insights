import {prepareShili} from '../../shili/engine.mjs';
import {generateStructuredProfiles, structuredMarkdown, adaptReportsForGifts, profileInput, profileAuditInput,
  profileAuditOutput, PROFILE_SYSTEM, PROFILE_AUDIT_SYSTEM, planStructuredAnalysis, exportProfileCheckpoint,
  importProfileCheckpoint} from '../../shili/vendor/public/structured-profiles.mjs';
import {giftCandidates} from '../../shili/vendor/public/report-gifts.mjs';

// Keep the session adapter's wire data aligned with shili/model-engine.mjs. Never send
// archive names, file paths, account metadata, or raw quotedContent to the provider.
const localPath = /(?:file:\/{1,3}|[a-z]:[\\/]|\\\\|(?:^|[\s("'=:：])\/(?!\/)[^\s/]|\/(?:Users|home|mnt|tmp|var|Volumes|storage)\/|(?:~|\.{1,2})[\\/])/iu;
export function profileSource(payload, {peer,signal,fingerprint}={}) {
  const {records,senderIds} = prepareShili(payload,{peer,signal});
  const rows = records.filter(r=>r.text && !localPath.test(r.text) && !senderIds.some(id=>r.text.includes(id)))
    .map(r=>({id:r.row,side:r.own?0:1,date:r.stamp||'',text:r.text,eligible:true,voice_transcript:r.voice_transcript}));
  if (![0,1].every(side=>rows.some(r=>r.side===side))) throw new Error('所选范围没有双方可发送的正文；请改用全部记录或离线分析。');
  return {names:['我','对方'],rows,total:records.length,omitted:records.length-rows.length,fingerprint};
}
export async function restoreProfileProgress(progress, source, settings) {
  const current = await planStructuredAnalysis(source,settings);
  const identity = progress.identity;
  if (identity.mode!==current.mode || identity.model!==current.model || identity.provider!==current.provider)
    throw new Error('分析进度与当前模型或服务地址不匹配。请恢复原模型和服务地址，再重新读取配置。');
  if (identity.schema_version!==current.schema_version || identity.prompt_fingerprint!==current.prompt_fingerprint)
    throw new Error('分析进度与当前画像版本不匹配，请使用导出进度时的拾礼版本，或移除进度重新分析。');
  if (identity.source_fingerprint!==current.source_fingerprint)
    throw new Error('分析进度与所选聊天、双方身份或日期范围不匹配。请重新选择原 ZIP（或原会话）、原发言人及相同时间范围。');
  return importProfileCheckpoint(progress,source,settings);
}
export {exportProfileCheckpoint};

export async function runProfileSession(source, settings, {signal, checkpoint, maxRequests, request, onProgress}) {
  const infer = audit => async (input, {signal}) => {
    const packet = audit ? profileAuditInput(input) : profileInput(input);
    let system = audit ? PROFILE_AUDIT_SYSTEM : PROFILE_SYSTEM;
    if (audit && ['statement_actor','evidence_actor','statement_target','evidence_target'].includes(input.retry_missing_role))
      system += '\n上次输出缺少必填字段 '+input.retry_missing_role+'。请重新复核整批，在每项中显式填写人物归属字段；无法确定时填写 null。';
    const reply = await request({phase:packet.phase,messages:[{role:'system',content:system},{role:'user',content:JSON.stringify(packet)}]},signal);
    if (audit) profileAuditOutput(reply,packet,{requireAttribution:true});
    return reply;
  };
  const report = await generateStructuredProfiles(source,{...settings,signal,consent:true,checkpoint,
    budget:{max_requests:maxRequests},request:infer(false),auditRequest:infer(true),onProgress});
  signal?.throwIfAborted();
  return asModelReport(report);
}

export function asModelReport(report) {
  const people = adaptReportsForGifts(report).map(person=>({name:person.name,candidates:giftCandidates(person)}));
  return {...report,markdown:structuredMarkdown(report)+(report.usage?.tokens_complete===false?'\n\n部分请求未返回用量；供应商可能对这些请求计费。':''),people};
}
