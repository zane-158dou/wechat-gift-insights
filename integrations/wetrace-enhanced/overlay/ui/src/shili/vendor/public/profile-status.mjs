/** Shared status wording for web and exports. */
const n=v=>Math.max(0,Number(v)||0).toLocaleString('zh-CN');
export function reportHeading(c={}){
 if(c.synthesis_status==='demo')return '虚构画像演示';
 if(c.report_state==='running')return '阶段画像 · 分析进行中';
 if(c.report_state==='interrupted')return '阶段画像 · 本轮已暂停或中断';
 if(c.report_state==='sampled')return '选读报告已完成（非全文）';
 if(c.complete===true)return '全文分析已完成';
 return c.scope==='balanced'?'按时间抽样的阶段画像':'当前为部分分析结果';
}
export function coverageWarning(c={}){
 if(c.complete||c.synthesis_status==='demo')return '';
 if(c.extraction_complete===true)return '可分析文字已读完，但最终归纳或质量复核尚未全部完成；不能视为最终报告。';
 return '下列判断仅适用于已读片段；未读聊天可能包含更近的变化、反例或禁忌。';
}
export function synthesisLine(c={}){
 const s=c.synthesis_status;
 if(s==='demo')return '跨日期归纳：演示中预设的观察。';
 if(s==='no_evidence')return '跨日期归纳：当前已接受证据不足，未作跨日期判断。';
 if(s==='skipped')return '跨日期归纳未执行。';
 const failed=c.synthesis_failed_groups?' · '+n(c.synthesis_failed_groups)+' 个任务请求失败，可续跑':'';
 const local=c.synthesis_locally_retained?'（其中 '+n(c.synthesis_locally_retained)+' 条独立事实直接保留）':'';
 const unverified=c.synthesis_unverified_groups?' · '+n(c.synthesis_unverified_groups)+' 个归纳分组的新增结论未通过核验，已保留原有依据，可续跑重试':'';
 const omitted=c.synthesis_omitted_evidence?' · '+n(c.synthesis_omitted_evidence)+' 条来源未进入归纳':'';
 if(c.synthesis_claims_total==null&&['complete','partial','failed'].includes(s)&&c.analysis_phase!=='extract'&&c.analysis_phase!=='audit'){
   const label=s==='complete'?'跨日期归纳已完成':s==='partial'?'跨日期归纳部分完成':'最终跨日期归纳已中断';
   return label+'；旧报告未记录原子事实归纳分母'+omitted+unverified+'。';
 }
 if(c.synthesis_claims_total==null||(!c.synthesis_claims_total&&['pending','failed','running'].includes(s))){
   return (c.report_state==='interrupted'?'本轮已中断，最终归纳尚未启动':'等待选定聊天提取与复核完成，尚未启动最终归纳')+'。当前已保留 '+n(c.validated_claims)+' 条有效结论'+omitted+unverified+'。';
 }
 const labels={running:'正在进行最终跨日期归纳',complete:'跨日期归纳已完成',partial:'跨日期归纳部分完成',failed:'最终跨日期归纳已中断',pending:'等待最终归纳'};
 return (labels[s]||'跨日期归纳：'+(s||'未记录'))+'。已考虑 '+n(c.synthesis_claims_considered)+' / '+n(c.synthesis_claims_total)+' 条已接受原子事实'+(c.synthesis_groups?' · '+n(c.synthesis_completed_groups)+' / '+n(c.synthesis_groups)+' 个任务组成功'+(c.synthesis_attempted_groups!=null?'，'+n(c.synthesis_attempted_groups)+' 组已处理':''):'')+local+omitted+unverified+failed+'。';
}
export function auditLine(c={}){
 const labels={not_run:'未执行',in_progress:'当前候选持续复核中',partial:'当前候选部分复核',complete:c.selected_extraction_complete===false?'当前候选结论已复核（非全部聊天）':c.report_state==='running'?'当前候选结论已复核（后续归纳可能新增候选）':'当前分析范围的候选结论已复核'};
 const count=Number(c.audit_candidates??c.audited_claims)||0;
 return '模型语义复核：'+(labels[c.audit_status]||'未记录')+(count?' · 核对 '+n(c.audited_claims)+' / '+n(count)+' 条候选':' · 暂无候选计数')+' · 排除 '+n(c.rejected_by_audit)+' 条未获支持的解释。';
}
export function rejectionLine(c={}){
 if(!c.rejected_claims)return '';
 const d=c.rejection_counts;
 if(!d)return '共排除 '+n(c.rejected_claims)+' 条模型输出（旧版未细分原因）。';
 const labels=[['格式不符',d.format],['来源或归属不符',d.source],['语义不支持',d.semantic],['复核容量不足',d.capacity],['旧记录原因未分类',d.unknown]];
 return '共排除 '+n(c.rejected_claims)+' 条模型输出：'+labels.filter(([,v])=>Number(v)>0).map(([k,v])=>k+' '+n(v)+' 条').join('；')+'。不含失败请求。';
}
