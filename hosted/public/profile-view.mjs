import {reportHeading,synthesisLine,auditLine,rejectionLine,coverageWarning} from './profile-status.mjs';
const list = value => Array.isArray(value) ? value : [];
const node = (tag, text, className) => {
  const el = document.createElement(tag);
  if (text != null) el.textContent = String(text);
  if (className) el.className = className;
  return el;
};
export const categoryLabels = Object.freeze({like:'兴趣与喜好',want:'愿望与计划',owns:'已有物品',avoid:'禁忌与边界',gift_style:'送礼方式',personality:'性格倾向',behavior:'行为与沟通',value:'看重的事情',change:'随时间的变化',perception:'对彼此的观察',relationship:'双方关系观察'});
const basisLabels = {explicit:'本人明确表达',inferred:'基于对话推断'};
const confidenceLabels = {high:'较充分',medium:'有限',low:'较弱'};
const statusLabels = {current:'当前线索',historical:'过往状态',uncertain:'待确认',conflicted:'存在冲突'};

function sourceName(report, side) { return report.profiles?.find(p=>p.side===side)?.name || `发送方 ${side===0?'A':'B'}`; }
function evidenceBlock(report, claims, title) {
  const group = node('div',null,'profile-evidence-group');
  if (!claims.length) return group;
  group.append(node('strong',title));
  for (const e of claims) {
    group.append(node('small',[sourceName(report,e.side),e.date,`原消息 ${e.id}`].filter(Boolean).join(' · ')),node('blockquote',e.quote));
    if(e.source_excerpt&&e.source_excerpt!==e.quote){
      const context=node('details',null,'source-context');context.append(node('summary','核对这条原话的前后文'),node('blockquote',e.source_excerpt));group.append(context);
    }
    if(e.reply)group.append(node('small',`回复所引用的消息 · ${sourceName(report,e.reply.side)} · ${e.reply.date||''} · 原消息 ${e.reply.id}`),node('blockquote',e.reply.text));
    else if(e.quote_preview)group.append(node('small','引用预览，尚未定位原消息'),node('blockquote',e.quote_preview));
  }
  return group;
}
function finding(report, claim) {
  const article=node('article',null,'profile-finding');
  const tags=node('div',null,'profile-tags');
  tags.append(node('span',basisLabels[claim.basis]||'待核对',`tag ${claim.basis==='inferred'?'inferred':'direct'}`));
  if(claim.status!=='current')tags.append(node('span',statusLabels[claim.status]||'待确认','tag neutral'));
  tags.append(node('span',`证据强度：${confidenceLabels[claim.confidence]||'待核对'}`,'profile-strength'));
  article.append(tags,node('p',claim.statement));
  const object=claim.object, details=[];
  if(object?.name)details.push(['相关物品或活动',object.name]);
  for(const attr of list(object?.attributes))details.push([attr.name,attr.value]);
  if(list(claim.pain_points).length)details.push(['明确需求或不便',claim.pain_points.join('；')]);
  if(list(claim.missing_info).length)details.push(['仍需确认',claim.missing_info.join('；')]);
  if(details.length){
    const facts=node('dl',null,'profile-change');
    for(const [label,value]of details)facts.append(node('dt',label),node('dd',value));
    article.append(facts);
  }
  if(claim.category==='change'&&(claim.previous||claim.current)){
    const timeline=node('dl',null,'profile-change');
    if(claim.previous)timeline.append(node('dt','过去'),node('dd',claim.previous));
    if(claim.current)timeline.append(node('dt','近期'),node('dd',claim.current));
    article.append(timeline);
  }
  if(claim.uncertainty)article.append(node('p',claim.uncertainty,'profile-uncertainty'));
  if(claim.semantic_audit?.reason)article.append(node('p',`模型语义复核：${claim.semantic_audit.reason}`,'field-hint'));
  const evidence=list(claim.evidence), counter=list(claim.counter_evidence);
  if(evidence.length||counter.length){
    const details=node('details',null,'profile-evidence');
    details.append(node('summary',`查看 ${evidence.length} 条依据${counter.length?`与 ${counter.length} 条反证`:''}`),evidenceBlock(report,evidence,'支持这一判断的原话'),evidenceBlock(report,counter,'需要一起考虑的原话'));
    article.append(details);
  }
  return article;
}
function section(report, category, claims, empty) {
  const group=node('section',null,'structured-category');
  const head=node('div',null,'profile-category-heading');
  head.append(node('h4',categoryLabels[category]),node('span',String(claims.length),'profile-count'));
  group.append(head);
  if(!claims.length)group.append(node('p',empty||'当前已读聊天中证据不足，暂不作判断。','profile-empty'));
  // Group evidence-sharing variants without deleting or declaring them equivalent.
  const byEvidence=new Map();
  for(const claim of claims){
    const ids=items=>[...new Set(list(items).map(e=>e.id))].sort((a,b)=>a-b);
    const key=JSON.stringify([claim.side,claim.category,claim.subject_side,claim.gift_label,ids(claim.evidence),ids(claim.counter_evidence)]);
    if(!byEvidence.has(key))byEvidence.set(key,[]);
    byEvidence.get(key).push(claim);
  }
  const bundles=[...byEvidence.values()];
  const renderBundle=bundle=>{
    const wrap=node('div');wrap.append(finding(report,bundle[0]));
    if(bundle.length>1){const variants=node('details',null,'profile-evidence');variants.append(node('summary','展开同一证据的其他 '+(bundle.length-1)+' 条表述（保留差异）'));for(const c of bundle.slice(1))variants.append(finding(report,c));wrap.append(variants);}
    return wrap;
  };
  for(const bundle of bundles.slice(0,12))group.append(renderBundle(bundle));
  if(bundles.length>12){
    const more=node('details',null,'profile-more');more.append(node('summary',`展开其余 ${bundles.length-12} 个证据组`));
    let shown=12;const content=node('div'),next=node('button','继续显示 12 条','button secondary small');next.type='button';
    const append=()=>{for(const bundle of bundles.slice(shown,shown+12))content.append(renderBundle(bundle));shown=Math.min(shown+12,bundles.length);next.hidden=shown>=bundles.length;};
    more.addEventListener('toggle',()=>{if(more.open&&shown===12)append();});next.onclick=append;more.append(content,next);
    group.append(more);
  }
  return group;
}
export function renderStructuredReport(report, {cards,shared,coverage,userNote=''}={}) {
  cards.replaceChildren();shared.replaceChildren();coverage.replaceChildren();
  const c=report.coverage||{}, total=Number(c.total)||0, processed=Number(c.processed_complete_messages??c.processed)||0, eligible=Number(c.eligible)||0;
  const complete=c.complete===true&&processed>=eligible;
  const line=node('div',null,'coverage-title');
  line.append(node('strong',reportHeading(c)),node('span',`${processed.toLocaleString('zh-CN')} / ${eligible.toLocaleString('zh-CN')} 条可分析文字`));
  const bar=node('progress');bar.max=Math.max(1,eligible);bar.value=processed;bar.setAttribute('aria-label','已分析文字消息比例');
  coverage.append(line,bar,node('p',`原始消息 ${total.toLocaleString('zh-CN')} 条 · ${c.batches||0} / ${c.total_batches||0} 个所选批次完成${c.date_start?` · ${c.date_start.slice(0,10)} 至 ${(c.date_end||c.date_start).slice(0,10)}`:''}`,'field-hint'));
  const warning=coverageWarning(c);if(warning)coverage.append(node('p',warning,'coverage-warning'));
  const rejected=rejectionLine(c);if(rejected)coverage.append(node('p',rejected,'coverage-warning'));
  if(c.synthesis_status)coverage.append(node('p',synthesisLine(c),'field-hint'));
  if(c.audit_status)coverage.append(node('p',auditLine(c),'field-hint'));
  if(c.interim_updates)coverage.append(node('p','已更新 '+c.interim_updates+' 次阶段主题汇总，不增加模型调用；最终全局复核另计。','field-hint'));
  if(report.usage?.requests||report.usage?.cached_requests){
    const u=report.usage;
    coverage.append(node('p',`本轮供应商已返回的用量：模型请求 ${u.requests} 次 · 输入 ${Number(u.input_tokens||0).toLocaleString('zh-CN')} tokens · 输出 ${Number(u.output_tokens||0).toLocaleString('zh-CN')} tokens${u.cached_requests?` · 复用 ${u.cached_requests} 个已完成结果`:''}${u.split_batches?` · 自动拆分 ${u.split_batches} 次`:''}。`,'field-hint'));
    if(u.deduplicated_candidates||u.reused_audit_candidates)coverage.append(node('p',`精确候选去重 ${u.deduplicated_candidates||0} 条 · 复用候选复核 ${u.reused_audit_candidates||0} 条。`,'field-hint'));
    if(u.requests_by_phase)coverage.append(node('p',`本轮提取 ${u.requests_by_phase.extract||0} 次 · 复核 ${u.requests_by_phase.audit||0} 次 · 归纳 ${u.requests_by_phase.synthesis||0} 次 · 失败 ${u.failed_requests||0} 次。`,'field-hint'));
    if(u.budget&&(u.budget.max_requests!=null||u.budget.max_tokens!=null))coverage.append(node('p','本轮预算：请求 '+u.requests+' / '+(u.budget.max_requests??'不限')+'；Token 控制已记 '+Number(u.budget.charged_tokens||0).toLocaleString('zh-CN')+' / '+(u.budget.max_tokens?.toLocaleString('zh-CN')??'不限')+'，进行中预留 '+Number(u.budget.reserved_tokens||0).toLocaleString('zh-CN')+'（非账单）。','field-hint'));
    if(u.unknown_usage_requests)coverage.append(node('p',`${u.unknown_usage_requests} 次请求缺少完整用量，费用以供应商账单为准。`,'field-hint'));
    else if(u.note)coverage.append(node('p',u.note,'field-hint'));
  }
  if(report.checkpoint_restored)coverage.append(node('p','部分结果来自导入的分析进度；已重新核对当前聊天来源，未重新调用模型复核这些步骤。','coverage-warning'));
  coverage.append(node('p','原话与消息来源已由程序核对；模型语义复核也可能出错，事实归属、语气及解释仍需你复核。证据强度不是心理测量分数。','field-hint'));
  for(const profile of list(report.profiles)){
    const card=node('article',null,'panel desk-panel structured-profile');
    const title=node('div',null,'profile-person');title.append(node('span',profile.side===0?'A':'B','profile-avatar'));
    const titleCopy=node('div');titleCopy.append(node('h3',profile.name),node('p',`${Number(profile.count||0).toLocaleString('zh-CN')} 条原始消息`,'field-hint'));title.append(titleCopy);card.append(title);
    const claims=list(profile.claims), explicit=claims.filter(x=>x.basis==='explicit').length;
    card.append(node('p',`${explicit} 条直接表达 · ${claims.length-explicit} 条情境推断`,'profile-overview'));
    for(const category of ['like','want','owns','avoid','gift_style','personality','behavior','value','change']){
      const empty=category==='personality'?'不足以判断稳定性格。需要跨日期、不同情境的重复证据。':category==='change'?'尚无足够的前后证据，不能确定偏好是否发生变化。':undefined;
      card.append(section(report,category,claims.filter(x=>x.category===category),empty));
    }
    cards.append(card);
  }
  const relationship=node('article',null,'panel desk-panel shared-profile');
  relationship.append(node('h3','双方的互动与关系'),node('p','区分聊天中可见的互动与无法从对话确定的关系身份。','field-hint'),section(report,'relationship',list(report.relationship),'当前证据不足以确定关系状态；不会由回复频率或亲昵措辞直接判断恋爱关系。'));
  shared.append(relationship);
  const perceptions=node('article',null,'panel desk-panel shared-profile');
  perceptions.append(node('h3','对彼此的观察'),node('p','分别呈现谁对谁作了什么表达，不把一方的评价当成另一方的客观性格。','field-hint'));
  for(const observer of [0,1]){
    const group=node('section',null,'structured-category');group.append(node('h4',`${sourceName(report,observer)} 眼中的 ${sourceName(report,1-observer)}`));
    const points=list(report.perceptions).filter(x=>x.side===observer&&x.subject_side===1-observer);
    if(!points.length)group.append(node('p','尚无足够的明确表达支持这一方向的观察。','profile-empty'));
    for(const point of points)group.append(finding(report,point));
    perceptions.append(group);
  }
  shared.append(perceptions);
  if(list(report.interim_topics).length){const section=node('article',null,'panel desk-panel shared-profile');section.append(node('h3','阶段主题汇总（尚未完成全局复核）'),node('p','按已复核事实的主题及日期整理，不代表偏好已经改变，不参与自动选礼。','coverage-warning'));for(const t of report.interim_topics){section.append(node('h4',sourceName(report,t.side)+' · '+t.topic),node('p',t.claims_count+' 条结论 · '+t.distinct_dates+' 个日期 · '+t.first_date+' 至 '+t.last_date,'field-hint'),node('p','较早：'+t.first_statement),node('p','较近：'+t.last_statement));}shared.append(section);}
  if(userNote){const note=node('section',null,'profile-user-note');note.append(node('h3','你补充的背景'),node('p',userNote),node('small','用户提供，未作为聊天证据或自动判断依据。'));shared.append(note);}
}
