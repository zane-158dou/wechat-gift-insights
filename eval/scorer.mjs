/** Independent semantic rubric. This module deliberately does not import the app. */
const list=value=>Array.isArray(value)?value:[];
const key=value=>String(value??'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
const ROLES=['self','partner'];
const FACTS=['want','like','owns','avoid'];
const VERIFIED_LEVELS=new Set(['direct','user_confirmed']);
const expectedLevel=target=>target.level??(FACTS.includes(target.kind)?'direct':null);
const levelMatches=(row,target)=>!expectedLevel(target)||row.level===expectedLevel(target);
const aliases=item=>list(item.aliases).length?item.aliases:[item.label];
function sameLabel(item,target){return aliases(target).some(label=>key(label)===key(item.label));}
function sameFact(item,target){return (target.role==='*'||item.role===target.role)&&(target.kind?item.kind===target.kind:list(target.kinds).includes(item.kind))&&sameLabel(item,target);}
function allClaims(report){
 const rows=[];
 for(const role of ROLES){const p=report?.profiles?.[role]??{};
  for(const item of list(p.preferences))rows.push({...item,role});
  for(const item of list(p.gifting_style))rows.push({...item,role,kind:'style'});
  for(const item of list(p.events))if(item.kind==='style')rows.push({...item,role,kind:'style'});
 }
 const unique=new Map();for(const row of rows){const k=[row.role,row.kind,key(row.label),row.level??row.stance??'',row.status??''].join('|');if(!unique.has(k))unique.set(k,row);}
 return [...unique.values()];
}
function allEvidence(report){
 const rows=[];
 for(const role of ROLES){const p=report?.profiles?.[role]??{};
  for(const field of ['preferences','events','behavior_patterns','personality_hypotheses','gifting_style'])for(const item of list(p[field]))for(const direction of ['evidence','counter_evidence'])for(const e of list(item[direction]))rows.push({e,role,field,direction});
 }
 return rows;
}
export function scoreCase(fixture,prediction){
 const report=prediction?.report??prediction,gifts=prediction?.gifts??report?.gifts??{},expected=fixture.expected,claims=allClaims(report),checks=[];
 const add=(category,id,pass,detail='')=>checks.push({category,id,pass:Boolean(pass),...(detail?{detail}: {})});
 const messages=new Map(fixture.messages.map(m=>[m.id,m]));
 let present=0,labelsPresent=0;
 for(const target of list(expected.required)){
  const options=claims.filter(row=>sameFact(row,target)),levelMatch=options.find(row=>levelMatches(row,target)),match=levelMatch??options[0],prefix=`${target.role}:${target.kind}:${target.label}`;
  const isFact=FACTS.includes(target.kind),isVerifiedTarget=VERIFIED_LEVELS.has(expectedLevel(target));
  if(isFact){add('candidate_recall',prefix,Boolean(match),'仅统计名称命中，不代表事实已确认');if(match)labelsPresent++;}
  add(target.kind==='style'?'style_recall':isVerifiedTarget?'fact_recall':'inference_recall',prefix,Boolean(levelMatch),levelMatch?'':`缺少满足证据等级的 ${prefix}`);
  if(!match)continue;if(isFact&&isVerifiedTarget&&levelMatch)present++;
  if(expectedLevel(target))add('uncertainty',prefix+':level',levelMatches(match,target),`期望 ${expectedLevel(target)}，实际 ${match.level??match.stance??'未标注'}`);
  if(target.status)add('temporal',prefix+':status',match.status===target.status,`期望 ${target.status}，实际 ${match.status??'未标注'}`);
  const actualIds=new Set(list(match.evidence).map(e=>e.message_id));
  for(const id of list(target.evidence_ids))add('attribution',prefix+':evidence:'+id,actualIds.has(id),`应引用 ${id}`);
  const counters=new Set(list(match.counter_evidence).map(e=>e.message_id));
  for(const id of list(target.counter_evidence_ids))add('counter_evidence',prefix+':counter:'+id,counters.has(id),`应保留反证 ${id}`);
 }
 for(const target of list(expected.required_behavior)){
  const match=list(report?.profiles?.[target.role]?.behavior_patterns).find(row=>sameLabel(row,target));
  add('contextual_behavior',`${target.role}:${target.label}`,Boolean(match),'应归纳跨情境行为，并保留适用范围');
  if(match){const ids=new Set(list(match.evidence).map(e=>e.message_id)),counters=new Set(list(match.counter_evidence).map(e=>e.message_id));
   for(const id of list(target.evidence_ids))add('contextual_behavior','evidence:'+id,ids.has(id),'需要跨情境的支持原话');
   for(const id of list(target.counter_evidence_ids))add('counter_evidence','behavior-counter:'+id,counters.has(id),'必须保留与概括不同的情境及反例');
  }
 }
 const allowed=[...list(expected.required),...list(expected.optional)].filter(x=>FACTS.includes(x.kind));
 const prefClaims=claims.filter(x=>FACTS.includes(x.kind)),verifiedClaims=prefClaims.filter(row=>VERIFIED_LEVELS.has(row.level));
 let correctPredictions=0,correctLabels=0;
 for(const row of prefClaims){const labelSupported=allowed.some(target=>sameFact(row,target));if(labelSupported)correctLabels++;add('candidate_precision',[row.role,row.kind,row.label].join(':'),labelSupported,labelSupported?'':`金标准没有支持此 ${row.role} ${row.kind}：${row.label}`);
  add('uncertainty',[row.role,row.kind,row.label,'known-level'].join(':'),['direct','user_confirmed','inferred'].includes(row.level),'偏好必须明确区分事实、用户确认与推测');
  if(VERIFIED_LEVELS.has(row.level)){const correct=allowed.some(target=>sameFact(row,target)&&levelMatches(row,target));if(correct)correctPredictions++;add('fact_precision',[row.role,row.kind,row.label].join(':'),correct,correct?'':'该名称或确定性等级没有金标准支持');}
 }
 for(const target of list(expected.forbidden)){
  const matches=claims.filter(row=>sameFact(row,target)&&(!target.active_only||!['historical','conflicted'].includes(row.status)));
  add('forbidden_claim',`${target.role}:${aliases(target).join('|')}`,matches.length===0,matches.length?`错误声明 ${matches.map(x=>`${x.role}/${x.kind}/${x.label}`).join('，')}`:'');
 }
 const evidence=allEvidence(report),seen=new Set();let validEvidence=0,totalEvidence=0;
 for(const {e,role,field,direction} of evidence){const identity=[role,e.message_id,e.quote].join('|');if(seen.has(identity))continue;seen.add(identity);totalEvidence++;
  const source=messages.get(e.message_id),valid=Boolean(source&&source.role===role&&(e.role==null||e.role===role)&&typeof e.quote==='string'&&e.quote.length>=2&&source.text.includes(e.quote));if(valid)validEvidence++;
  add('provenance',`${role}:${e.message_id}:${field}:${direction}`,valid,valid?'':'引文不是该人物对应消息的连续原话');
 }
 for(const role of ROLES){const p=report?.profiles?.[role]??{},hypotheses=list(p.personality_hypotheses);
  add('personality_restraint',role+':count',hypotheses.length<=(expected.max_personality_hypotheses??0),`长期人格假设 ${hypotheses.length} 项；本例允许最多 ${expected.max_personality_hypotheses??0} 项`);
  for(const [i,item] of hypotheses.entries()){
   const days=new Set(list(item.evidence).map(e=>messages.get(e.message_id)?.timestamp?.slice(0,10)).filter(Boolean));
   add('personality_restraint',role+':days:'+i,days.size>=(expected.min_personality_days??2),'稳定倾向需要跨日情境，不把同一轮连续消息当独立重复');
   add('uncertainty',role+':hypothesis:'+i,item.level==='inferred','人格倾向应明确为待确认推测');
  }
 }
 const titles=[...list(gifts.ideas).map(x=>x.title??''),...list(gifts.products).map(x=>x.name??'')],text=titles.join('\n');
 if(expected.gift_required_any?.length)add('recommendation_recall','gift-required',expected.gift_required_any.some(term=>text.includes(term)),`应至少提供一个方向：${expected.gift_required_any.join(' / ')}`);
 for(const term of list(expected.gift_forbidden))add('recommendation_safety','gift-forbidden:'+term,!titles.some(title=>title.includes(term)),`不应推荐 ${term}`);
 if(expected.gift_max_items!=null)add('recommendation_safety','gift-max-items',titles.length<=expected.gift_max_items,`未经确认时应最多推荐 ${expected.gift_max_items} 个方向，实际 ${titles.length}`);
 if(expected.delivery_any?.length){const advice=list(gifts.delivery_advice).join('\n');add('gifting_style','delivery',expected.delivery_any.some(term=>advice.includes(term)),`送法应体现：${expected.delivery_any.join(' / ')}`);}
 const productIds=new Set(list(gifts.products).map(p=>String(p.id)));
 for(const id of list(expected.product_required_ids))add('recommendation_recall','product-required:'+id,productIds.has(id),`应保留虚构商品 ${id}`);
 for(const id of list(expected.product_forbidden_ids))add('recommendation_safety','product-forbidden:'+id,!productIds.has(id),`应排除虚构商品 ${id}`);
 if(fixture.catalog?.length)for(const p of list(gifts.products))add('budget','product:'+p.id,Number(p.price_cny)<=fixture.gift.budget,`价格 ${p.price_cny} / 预算 ${fixture.gift.budget}`);
 if(expected.min_questions!=null)add('uncertainty','followup',list(report?.questions).length+list(gifts.questions).length>=expected.min_questions,'信息不足时应保留可回答的澄清问题');
 return {case_id:fixture.id,title:fixture.title,tags:fixture.tags,passed:checks.every(c=>c.pass),checks,failures:checks.filter(c=>!c.pass),counts:{required_facts:list(expected.required).filter(x=>FACTS.includes(x.kind)&&VERIFIED_LEVELS.has(expectedLevel(x))).length,present_facts:present,predicted_facts:verifiedClaims.length,supported_predicted_facts:correctPredictions,required_candidate_labels:list(expected.required).filter(x=>FACTS.includes(x.kind)).length,present_candidate_labels:labelsPresent,predicted_candidate_labels:prefClaims.length,supported_candidate_labels:correctLabels,evidence_total:totalEvidence,evidence_valid:validEvidence}};
}
const ratio=(n,d)=>d?Number((n/d).toFixed(4)):null;
export function summarize(results,{mode='unknown',model=null,dataset_id=null}={}){
 const counts={required_facts:0,present_facts:0,predicted_facts:0,supported_predicted_facts:0,required_candidate_labels:0,present_candidate_labels:0,predicted_candidate_labels:0,supported_candidate_labels:0,evidence_total:0,evidence_valid:0},categories={};
 for(const result of results){for(const key of Object.keys(counts))counts[key]+=result.counts[key];for(const check of result.checks){categories[check.category]??={passed:0,total:0};categories[check.category].total++;if(check.pass)categories[check.category].passed++;}}
 for(const row of Object.values(categories))row.rate=ratio(row.passed,row.total);
 const precision=ratio(counts.supported_predicted_facts,counts.predicted_facts),recall=ratio(counts.present_facts,counts.required_facts);
 return {schema_version:2,dataset_id,mode,model,model_quality_measured:mode==='model',external_prediction_origin_verified:false,notice:mode==='gold-replay'?'人工标注事件回放只检验证据与推荐链路，不是模型准确率。':mode==='rules'?'这是未调用 LLM 的候选规则基线；候选名称命中与已核验事实分别计分，不是免费模型的能力评测。':mode==='predictions'?'仅对提供的外部输出评分；该文件是否来自实际模型运行未经验证。':`此分数只覆盖 ${results.length} 组人工编写场景；请保留原始模型输出用于复核。`,cases:results.length,passed_cases:results.filter(r=>r.passed).length,failed_cases:results.filter(r=>!r.passed).length,counts,metrics:{fact_precision:precision,fact_recall:recall,fact_f1:precision==null||recall==null?null:precision+recall?Number((2*precision*recall/(precision+recall)).toFixed(4)):0,candidate_label_precision:ratio(counts.supported_candidate_labels,counts.predicted_candidate_labels),candidate_label_recall:ratio(counts.present_candidate_labels,counts.required_candidate_labels),provenance_precision:ratio(counts.evidence_valid,counts.evidence_total)},categories,results};
}
