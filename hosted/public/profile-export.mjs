import {categoryLabels} from './profile-view.mjs';
import {reportHeading,synthesisLine,auditLine,rejectionLine,coverageWarning} from './profile-status.mjs';

const list=value=>Array.isArray(value)?value:[];
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const number=value=>Math.max(0,Number(value)||0).toLocaleString('zh-CN');
const secretKey=/^(?:api[_-]?key|authorization|credentials?|password|secret|access[_-]?token|refresh[_-]?token)$/i;
const basis={explicit:'本人明确表达',inferred:'基于对话推断'};
const confidence={high:'较充分',medium:'有限',low:'较弱'};
const state={current:'当前线索',historical:'过往状态',uncertain:'待确认',conflicted:'存在冲突'};
const synthesis={complete:'已完成',partial:'部分完成',pending:'尚未完成',no_evidence:'证据不足',skipped:'未执行',demo:'预设演示'};

/** Export only a portable report snapshot; never include session credentials. */
export function reportJSON(report,{userNote=''}={}) {
  if(!report||!Array.isArray(report.profiles))throw new TypeError('需要已生成的结构化报告。');
  const result=JSON.parse(JSON.stringify(report,(key,value)=>secretKey.test(key)?undefined:value));
  result.export_schema='shili-report/v1';
  if(userNote)result.user_note={text:String(userNote),source:'user',analyzed:false};
  return result;
}

function sourceName(report,side){return report.profiles.find(p=>p.side===side)?.name||`发送方 ${side===0?'A':'B'}`;}
function evidence(report,items,label){
  if(!list(items).length)return '';
  return `<section class="evidence"><h5>${escape(label)}</h5>${items.map(ref=>`<div class="source"><p class="source-meta">${escape(sourceName(report,ref.side))} · 原消息 ${escape(ref.id)} · ${escape(ref.date||'日期未知')}</p><blockquote>${escape(ref.quote)}</blockquote>${ref.source_excerpt&&ref.source_excerpt!==ref.quote?`<p class="caption">原消息上下文</p><blockquote class="context">${escape(ref.source_excerpt)}</blockquote>`:''}${ref.reply?`<p class="caption">回复的原消息 · ${escape(sourceName(report,ref.reply.side))} · ${escape(ref.reply.date||'日期未知')} · 原消息 ${escape(ref.reply.id)}</p><blockquote class="context">${escape(ref.reply.text)}</blockquote>`:ref.quote_preview?`<p class="caption">未定位的引用预览，不能代替已核验原消息</p><blockquote class="context">${escape(ref.quote_preview)}</blockquote>`:''}</div>`).join('')}</section>`;
}
function objectDetails(claim){
  const parts=[];
  if(claim.object?.name)parts.push(`<dt>相关物品或活动</dt><dd>${escape(claim.object.name)}</dd>`);
  for(const attr of list(claim.object?.attributes))parts.push(`<dt>${escape(attr.name)}</dt><dd>${escape(attr.value)}</dd>`);
  if(list(claim.pain_points).length)parts.push(`<dt>明确需求或不便</dt><dd>${claim.pain_points.map(escape).join('；')}</dd>`);
  if(list(claim.missing_info).length)parts.push(`<dt>仍需确认</dt><dd>${claim.missing_info.map(escape).join('；')}</dd>`);
  return parts.length?`<dl class="facts">${parts.join('')}</dl>`:'';
}
function claimHTML(report,claim){
  return `<article class="claim"><div class="tags"><span>${escape(basis[claim.basis]||'待核对')}</span><span>${escape(state[claim.status]||claim.status||'待确认')}</span><span>证据强度：${escape(confidence[claim.confidence]||'待核对')}</span></div><h4>${escape(claim.statement)}</h4>${claim.previous||claim.current?`<dl class="facts"><dt>过去</dt><dd>${escape(claim.previous||'未明确')}</dd><dt>近期</dt><dd>${escape(claim.current||'未明确')}</dd></dl>`:''}${objectDetails(claim)}${claim.uncertainty?`<p class="notice">${escape(claim.uncertainty)}</p>`:''}${claim.semantic_audit?`<p class="caption">模型语义复核：${claim.semantic_audit.verdict==='supported'?'原文支持此表达':claim.semantic_audit.verdict==='inferred'?'仅作为推断保留':'待确认'}${claim.semantic_audit.reason?` · ${escape(claim.semantic_audit.reason)}`:''}</p>`:''}${evidence(report,claim.evidence,'支持原文')}${evidence(report,claim.counter_evidence,'反证与相反线索')}</article>`;
}
function categoryHTML(report,category,claims){
  return `<section class="category"><h3>${escape(categoryLabels[category]||category)} <span class="count">${number(claims.length)}</span></h3>${claims.length?claims.map(c=>claimHTML(report,c)).join(''):'<p class="empty">当前证据不足，未作判断。</p>'}</section>`;
}
function comparison(report){
  const categories=['like','want','owns','avoid','gift_style'];
  return `<section class="overview"><h2>双方线索对照</h2><p class="caption">概览每格最多列出 3 条当前线索；所有结论、历史状态和原文证据完整保留在后文。</p><table><thead><tr><th scope="col">维度</th>${report.profiles.map(p=>`<th scope="col">${escape(p.name)}</th>`).join('')}</tr></thead><tbody>${categories.map(category=>`<tr><th scope="row">${escape(categoryLabels[category])}</th>${report.profiles.map(p=>{const claims=list(p.claims).filter(c=>c.category===category&&c.status==='current');return `<td>${claims.length?`<ul>${claims.slice(0,3).map(c=>`<li>${escape(c.statement)}${c.basis==='inferred'?'（推断）':''}</li>`).join('')}</ul>${claims.length>3?`<p class="caption">另有 ${number(claims.length-3)} 条，详见人物画像。</p>`:''}`:'证据不足'}</td>`;}).join('')}</tr>`).join('')}</tbody></table></section>`;
}

/** Self-contained, script-free HTML. Open locally and use the browser's Print / Save as PDF. */
export function structuredHTML(input,{userNote='',generatedAt=input?.generated_at}={}){
  const report=reportJSON(input,{userNote}), c=report.coverage||{}, usage=report.usage||{};
  const processed=c.processed_complete_messages??c.processed??0,eligible=c.eligible??0;
  const complete=c.complete===true&&processed>=eligible;
  const date=[c.date_start,c.date_end].filter(Boolean).join(' 至 ')||'日期未知';
  const note=typeof report.user_note==='string'?report.user_note:report.user_note?.text;
  const auditText=c.audit_status==='complete'?'已完成':c.audit_status==='partial'?'部分完成':'未执行或未提供';
  const allClaims=[...report.profiles.flatMap(p=>list(p.claims)),...list(report.relationship),...list(report.perceptions)];
  const sourceCount=new Set(allClaims.flatMap(claim=>[...list(claim.evidence),...list(claim.counter_evidence)]).map(ref=>`${ref.side}:${ref.id}`)).size;
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>拾礼 · 双方聊天画像</title><style>
:root{color-scheme:light;--ink:#183b35;--muted:#4b625b;--line:#d2dfda;--accent:#176450;--soft:#edf5f1}*{box-sizing:border-box}body{margin:0;background:#f2f5f3;color:var(--ink);font:16px/1.75 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}main{max-width:1080px;margin:auto;padding:44px 36px 64px;background:#fff}header{border-bottom:3px solid var(--accent);padding-bottom:24px;margin-bottom:28px}.eyebrow{font-weight:700;letter-spacing:.15em;color:var(--accent)}h1{font-size:2.1rem;line-height:1.35;margin:12px 0}h2{font-size:1.5rem;margin:36px 0 16px}h3{font-size:1.15rem;margin:24px 0 12px}h4{font-size:1rem;font-weight:650;margin:12px 0;white-space:pre-wrap}h5{font-size:.95rem;margin:14px 0 8px}.caption,.source-meta,.empty{color:var(--muted);font-size:.875rem}.source-meta{margin-bottom:5px}.notice{border-left:3px solid #b07724;padding:10px 14px;background:#fff6e8;white-space:pre-wrap}.coverage{border:1px solid var(--line);padding:20px 22px;border-radius:12px}.metrics{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}.metric strong{display:block;font-size:1.35rem}.metric span{font-size:.875rem;color:var(--muted)}.tags{display:flex;flex-wrap:wrap;gap:8px}.tags span{background:var(--soft);font-size:.875rem;padding:2px 9px;border-radius:6px}.claim{border-top:1px solid var(--line);padding:18px 0;overflow-wrap:anywhere}.count{font-weight:400;font-size:.875rem;color:var(--muted)}blockquote{margin:6px 0 12px;border-left:3px solid #b5cfc4;padding:10px 16px;background:#f4f8f6;white-space:pre-wrap;overflow-wrap:anywhere}.context{background:#fafcfb;font-size:.925rem}.source{margin-bottom:18px}.facts{display:grid;grid-template-columns:minmax(70px,130px) 1fr;gap:6px 16px}.facts dt{color:var(--muted)}.facts dd{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}table{border-collapse:collapse;width:100%;table-layout:fixed}th,td{border:1px solid var(--line);padding:13px 15px;text-align:left;vertical-align:top;overflow-wrap:anywhere}thead th{background:var(--soft)}th:first-child{width:18%}td ul{margin:0;padding-left:20px}.profile>h2,.shared>h2{padding-bottom:10px;border-bottom:2px solid var(--line)}footer{border-top:1px solid var(--line);margin-top:40px;padding-top:18px;color:var(--muted);font-size:.875rem}.demo{border:2px solid #b07724;padding:16px;font-weight:700}.print-help{background:var(--soft);padding:12px 18px;border-radius:8px}.user-note{white-space:pre-wrap}
@media(max-width:640px){main{padding:24px 16px}.metrics{grid-template-columns:1fr}h1{font-size:1.7rem}th,td{padding:9px}th:first-child{width:20%}.facts{grid-template-columns:80px 1fr}}
@page{size:A4;margin:16mm 14mm} @media print{body,main{background:white}body{font-size:10.5pt}main{max-width:none;margin:0;padding:0}.print-help{display:none}h1{font-size:23pt}h2{font-size:17pt;break-after:avoid}h3,h4,h5,.source-meta{break-after:avoid}blockquote,.source{break-inside:avoid}.profile{break-before:page}.claim{break-inside:auto}table{font-size:9.5pt}tr{break-inside:avoid}thead{display:table-header-group}.coverage{break-inside:avoid}.tags span,blockquote{-webkit-print-color-adjust:exact;print-color-adjust:exact}footer{break-inside:avoid}}
</style></head><body><main><header><div class="eyebrow">拾礼 SHILI</div><h1>从对话理解彼此</h1><p>双方聊天画像与选礼线索报告</p><p class="caption">生成时间：${escape(generatedAt||'未提供')}<br>聊天日期：${escape(date)}</p></header>
<p class="print-help">这是可离线阅读的完整报告。需要 PDF 时，请在浏览器中按 Ctrl + P（macOS：⌘ + P），选择“另存为 PDF”。</p>
${report.engine==='demo'?'<p class="demo">虚构演示 · 未调用模型 · 不代表上传聊天的分析结果</p>':''}
<section class="coverage"><h2 style="margin-top:0">${escape(reportHeading(c))}</h2><div class="metrics"><div class="metric"><strong>${number(processed)} / ${number(eligible)}</strong><span>已完整处理 / 可分析文字</span></div><div class="metric"><strong>${number(c.total)}</strong><span>原始记录</span></div><div class="metric"><strong>${number(sourceCount)}</strong><span>报告引用的不同原消息</span></div></div><p>${escape(synthesisLine(c))}</p><p>${escape(auditLine(c))}</p>${coverageWarning(c)?'<p class="notice">'+escape(coverageWarning(c))+'</p>':''}${rejectionLine(c)?'<p class="caption">'+escape(rejectionLine(c))+'</p>':''}${usage.requests||usage.cached_requests?`<p class="caption">本轮供应商已返回的用量：模型请求 ${number(usage.requests)} 次 · 输入 ${number(usage.input_tokens)} tokens · 输出 ${number(usage.output_tokens)} tokens${usage.cached_requests?` · 复用 ${number(usage.cached_requests)} 个已完成结果`:''}</p>`:''}${usage.unknown_usage_requests?`<p class="caption">${number(usage.unknown_usage_requests)} 次请求缺少完整用量，费用以供应商账单为准。</p>`:usage.note?`<p class="caption">${escape(usage.note)}</p>`:''}${report.checkpoint_restored?'<p class="notice">部分结果来自导入的分析进度；已重新核对当前聊天来源，未重新调用模型复核这些步骤。</p>':''}<p class="caption">报告保留所有已接受的结论及其引用原文，并非聊天全文备份。证据强度不是心理测量分数；性格、关系和语气解读仍需结合现实情况核对。</p></section>
${comparison(report)}
${report.profiles.map(profile=>`<section class="profile"><h2>${escape(profile.name)}的画像</h2><p class="caption">${number(profile.count)} 条发言 · ${number(list(profile.claims).filter(c=>c.basis==='explicit').length)} 条直接表达 · ${number(list(profile.claims).filter(c=>c.basis==='inferred').length)} 条情境推断</p>${Object.keys(categoryLabels).filter(category=>!['relationship','perception'].includes(category)).map(category=>categoryHTML(report,category,list(profile.claims).filter(c=>c.category===category))).join('')}</section>`).join('')}
<section class="shared"><h2>双方互动与关系</h2><p class="caption">区分聊天中的互动与尚不能确定的关系身份。</p>${list(report.relationship).length?report.relationship.map(c=>claimHTML(report,c)).join(''):'<p class="empty">当前证据不足，关系状态未知。</p>'}<h2>对彼此的观察</h2>${[0,1].map(side=>{const claims=list(report.perceptions).filter(c=>c.side===side&&c.subject_side===1-side);return `<h3>${escape(sourceName(report,side))}眼中的${escape(sourceName(report,1-side))}</h3>${claims.length?claims.map(c=>claimHTML(report,c)).join(''):'<p class="empty">暂无足够的明确表达支持这一方向的观察。</p>'}`;}).join('')}</section>
${list(report.interim_topics).length?`<section><h2>阶段主题汇总（待最终复核）</h2><p class="notice">已读证据的时间整理，不代表偏好变化，不用于自动选礼。</p>${report.interim_topics.map(t=>`<h3>${escape(sourceName(report,t.side))} · ${escape(t.topic)}</h3><p>${number(t.claims_count)} 条结论 · ${escape(t.first_date)} 至 ${escape(t.last_date)}</p><p>较早：${escape(t.first_statement)}</p><p>较近：${escape(t.last_statement)}</p>`).join('')}</section>`:''}
${note?`<section><h2>你补充的背景</h2><p class="user-note">${escape(note)}</p><p class="caption">用户提供，未作为自动分析的聊天证据。</p></section>`:''}
<footer>拾礼 · 先核对原话，再决定如何表达心意。购买前请确认当前偏好、已有物品、禁忌和预算。<br>导出格式：shili-report/v1 · 所有内容随文件保存在本地，打开报告不需要联网。</footer></main></body></html>`;
}
