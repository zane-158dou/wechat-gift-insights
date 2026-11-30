import {importChatInWorker} from './import-client.mjs';
import {rebuildStandardChat} from './chat-import.mjs';
import {generateStructuredProfiles,structuredMarkdown,adaptReportsForGifts,planStructuredAnalysis,exportProfileCheckpoint,importProfileCheckpoint} from './structured-profiles.mjs';
import {structuredHTML,reportJSON} from './profile-export.mjs';
import {renderStructuredReport} from './profile-view.mjs';
import {makeProfileDemo} from './profile-demo.mjs';
import {setupHoncho} from './honcho-ui.mjs';
import {setupGifts} from './report-gifts.mjs';

const $ = id => document.getElementById(id);
const node = (tag,text) => { const e=document.createElement(tag); if(text!=null)e.textContent=text; return e; };
let config=null, settings=null, parsed=null, reports=null, controller=null, reading=false, checking=false, giftCleanup;
let reportCheckpoint=[], structured=null, memory='', honchoUI=null, honchoBusy=false;
let importController=null,planGeneration=0,currentPlan=null,modelIdentity='',checkpointBusy=false,lastPartialRender=0;
let modelAccessError='';
const message = (id,text) => { $(id).textContent=text; };
function error(text=''){ message('error',text); $('error').classList.toggle('hidden',!text); }
function refresh(){
  const locked=reading||checking||Boolean(controller)||honchoBusy||checkpointBusy;
  const canUseModel=Boolean(parsed&&settings&&!modelAccessError);
  $('generate').disabled=locked||!canUseModel||!$('remote-consent').checked;
  $('remote-consent').disabled=locked||!canUseModel;
  $('context-note').disabled=locked||!parsed;
  for(const id of ['chat-file','pick-file','load-sample','view-demo','config-retry','custom-api-key','custom-model','custom-provider','activate-pro','person-name-0','person-name-1','profile-scope','profile-max-requests','profile-max-tokens'])$(id).disabled=locked;
  $('model-mode').disabled=locked||!config||!$('model-mode').value;
  $('save-model').disabled=$('model-mode').disabled;
  $('check-model').hidden=$('model-mode').value!=='custom';
  $('check-model').disabled=locked||!settings||settings.mode!=='custom';
  $('cancel-run').hidden=!controller;honchoUI?.refresh();
  $('cancel-import').hidden=!reading;
  $('export-checkpoint').disabled=reading||checkpointBusy||!parsed||!settings||!reportCheckpoint.length;
  $('import-checkpoint').disabled=locked||!parsed||!settings;
  $('checkpoint-file').disabled=$('import-checkpoint').disabled;
  $('to-gifts').disabled=Boolean(controller);
}
function resetReports(){reports=null;structured=null;$('report-cards').replaceChildren();$('shared-profiles').replaceChildren();$('report-coverage').hidden=true;$('report-exports').hidden=true;$('to-gifts').hidden=true;$('run-progress').hidden=true;message('run-status','导入聊天、确认模型与授权后，即可生成双方结构化画像。');}
function invalidate(){settings=null;modelAccessError='';planGeneration++;currentPlan=null;message('analysis-quota','');$('remote-consent').checked=false;message('config-state','设置尚未确认。');refresh();}
function rememberAccessFailure(failure){
  if(settings?.mode==='custom'&&failure.code==='MODEL_AUTH'){
    modelAccessError=failure.message;
    $('remote-consent').checked=false;
    message('config-state',modelAccessError);
  }
}
function modeChanged(){invalidate();$('custom-fields').hidden=$('model-mode').value!=='custom';}
async function capabilities(){
  invalidate();config=null;refresh();error();
  try{
    const res=await fetch('/api/config',{cache:'no-store'});if(!res.ok)throw Error('无法读取站点模型设置，请稍后刷新。');
    config=await res.json();const mode=$('model-mode');mode.replaceChildren();
    if(config.free?.mode==='cloud')mode.add(new Option('站点云模型','cloud'));
    if(config.pro?.available&&config.pro?.entitled)mode.add(new Option('使用自己的 API Key','custom'));
    if(!mode.length)mode.add(new Option('暂无已授权的模型服务',''));
    $('hosted-signin').hidden=Boolean(config.user?.signed_in)||!config.free?.cloud_configured&&config.pro?.mode!=='licensed';
    $('activate-fields').hidden=!(config.pro?.available&&config.pro?.mode==='licensed'&&!config.pro?.entitled&&config.user?.signed_in);
    const providers=$('custom-provider');providers.replaceChildren();
    for(const p of config.pro?.custom_providers||[])providers.add(new Option(p.name,p.id));
    if([...providers.options].some(p=>p.value==='deepseek'))providers.value='deepseek';
    setDefaultModel();modeChanged();message('config-state',mode.value?'请选择服务并确认设置。':'当前没有可用授权。可先导入并下载标准 JSON；生成报告需开通自带密钥或登录已配置的云模型。');
  }catch(e){error(e.message);}finally{refresh();}
}
function setDefaultModel(){const p=config?.pro?.custom_providers?.find(p=>p.id===$('custom-provider').value);$('custom-model').value=p?.default_model||'';$('custom-api-key').value='';}
$('config-retry').onclick=capabilities;$('model-mode').onchange=modeChanged;
$('custom-provider').onchange=()=>{setDefaultModel();invalidate();};
for(const id of ['custom-model','custom-api-key'])$(id).oninput=invalidate;
$('model-form').onsubmit=event=>{event.preventDefault();error();const mode=$('model-mode').value;
  const api_key=$('custom-api-key').value.trim(),model=$('custom-model').value.trim();
  if(mode==='custom'&&(!api_key||!model)){error('请填写模型名称和 API Key。');return;}
  if(!mode)return;
  const next={mode,provider:$('custom-provider').value,model,api_key:mode==='custom'?api_key:''};
  const identity=JSON.stringify([next.mode,next.provider,next.model]);
  if(modelIdentity&&modelIdentity!==identity)reportCheckpoint=[];
  modelIdentity=identity;
  settings=next;
  message('config-state',modelAccessError||'已确认本次设置，调用模型时验证权限。');refresh();updatePlan();refreshCheckpoint();};
$('check-model').onclick=async()=>{
  if($('check-model').disabled)return;
  checking=true;refresh();error();message('config-state','正在用虚构消息测试连接…');
  try{
    const {provider,model,api_key}=settings;
    const r=await fetch('/api/models/check',{method:'POST',credentials:'same-origin',redirect:'error',
      headers:{'content-type':'application/json','x-wgi-request':'1'},
      body:JSON.stringify({tier:'pro',provider,model,api_key,consent:true,remote_consent:true})});
    const result=await r.json();
    if(!r.ok||result.ok!==true)throw Object.assign(Error(result.error||'连接测试未通过。'),{code:result.code});
    modelAccessError='';
    message('config-state',`连接测试通过 · ${result.model||model}${Number.isFinite(result.elapsed_ms)?` · ${(result.elapsed_ms/1000).toFixed(1)} 秒`:''}。`);
  }catch(e){message('config-state',`连接测试未通过。${e.message}`);rememberAccessFailure(e);}finally{checking=false;refresh();}
};
$('activate-pro').onclick=async()=>{try{const r=await fetch('/api/activate',{method:'POST',headers:{'content-type':'application/json','x-wgi-request':'1'},body:JSON.stringify({token:$('activation-code').value})});const b=await r.json();if(!r.ok)throw Error(b.error);$('activation-code').value='';await capabilities();}catch(e){error(e.message);}};
function download(blob,name){const a=node('a');a.href=URL.createObjectURL(blob);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),60000);}
function readBudget(){
  const read=id=>{const raw=$(id).value.trim();if(!raw)return null;const n=Number(raw);if(!Number.isSafeInteger(n)||n<1)throw Error('预算必须为正整数，留空表示不设该限制。');return n;};
  return {max_requests:read('profile-max-requests'),max_tokens:read('profile-max-tokens')};
}
function analysisOptions(){return {...settings,scope:$('profile-scope').value,memory,budget:readBudget()};}
function syncRunProgress(c){
  if(!c)return;const bar=$('run-progress');
  if(c.analysis_phase==='synthesis'&&c.synthesis_groups){bar.max=c.synthesis_groups;bar.value=c.synthesis_attempted_groups??c.synthesis_completed_groups??0;bar.setAttribute('aria-label','已处理归纳任务组（包括待修复）');}
  else if(c.analysis_phase==='audit'){bar.removeAttribute('value');bar.setAttribute('aria-label','正在语义复核');}
  else if(c.total_batches){bar.max=c.total_batches;bar.value=c.batches||0;bar.setAttribute('aria-label','已完成提取及复核的批次进度');}
}
function refreshCheckpoint(){message('checkpoint-state',reportCheckpoint.length?`已保留 ${reportCheckpoint.length} 个成功分析步骤；可下载后在另一台设备恢复。`:'尚无已完成批次。');refresh();}
async function updatePlan(){
  const generation=++planGeneration,source=parsed;
  currentPlan=null;$('analysis-plan').hidden=!source;
  if(!source)return;
  message('analysis-plan-detail','正在计算阅读范围…');message('analysis-plan-cost','');message('analysis-quota','');
  try{
    const plan=await planStructuredAnalysis(source,analysisOptions());
    if(generation!==planGeneration||source!==parsed)return;
    currentPlan=plan;
    message('analysis-plan-detail',`原始记录 ${Number(plan.total??source.total??source.rows.length).toLocaleString('zh-CN')} 条 · 可分析文字 ${Number(plan.eligible).toLocaleString('zh-CN')} 条 · 本轮 ${plan.selected_batches} / ${plan.available_batches} 批。`);
    const requests=plan.estimated_requests||{};
    message('analysis-plan-cost',`含提取、语义复核和跨段归纳，预计 ${requests.minimum??'—'}–${requests.maximum??'—'} 次请求。${reportCheckpoint.length?'成功步骤会复用；以上为未扣除进度的估算。':''}费用由服务商按实际用量收取，超时拆分可能增加请求。`);
    if(settings?.mode==='cloud'){
      const response=await fetch('/api/quota',{cache:'no-store'}),quota=await response.json();
      if(generation!==planGeneration)return;
      message('analysis-quota',response.ok&&quota.kind==='site_daily'?`当前站点云模型剩余 ${quota.remaining_requests} 次。额度查询不预留次数。`:'暂时无法查询站点额度，开始前会再次核对。');
    }
  }catch(e){if(generation===planGeneration)message('analysis-plan-detail',e.message||'暂时无法计算阅读计划。');}
}
async function preflight(signal){
  if(settings?.mode!=='cloud')return;
  const response=await fetch('/api/quota',{cache:'no-store',signal}),quota=await response.json();
  if(!response.ok)throw Error(quota.error||'暂时无法核验站点云模型额度。');
  if(quota.kind!=='site_daily')throw Error('站点云模型当前不可用，请重新确认模型设置。');
  const minimum=reportCheckpoint.length?1:currentPlan?.estimated_requests?.minimum||1;
  if(quota.remaining_requests<minimum)throw Error(`站点剩余 ${quota.remaining_requests} 次，本轮至少需要约 ${minimum} 次。请使用自己的密钥、缩小范围或在额度重置后继续。`);
}
$('export-checkpoint').onclick=async()=>{
  if($('export-checkpoint').disabled)return;
  checkpointBusy=true;refresh();error();
  try{const snapshot=await exportProfileCheckpoint(parsed,analysisOptions(),[...reportCheckpoint]);download(new Blob([JSON.stringify(snapshot)],{type:'application/json'}),'shili-analysis-progress.json');message('checkpoint-state','分析进度已导出。文件含聊天证据，请自行妥善保存；API 密钥未包含。');}
  catch(e){error(e.message);}finally{checkpointBusy=false;refresh();}
};
$('import-checkpoint').onclick=()=>$('checkpoint-file').click();
$('checkpoint-file').onchange=async event=>{
  const file=event.target.files[0];event.target.value='';if(!file||!parsed||!settings||controller||reading||checking||honchoBusy||checkpointBusy)return;
  checkpointBusy=true;refresh();error();
  try{
    if(file.size>64*1024*1024)throw Error('进度文件超过 64 MB，请核对所选文件。');
    const payload=JSON.parse(await file.text());
    const entries=await importProfileCheckpoint(payload,parsed,analysisOptions());
    reportCheckpoint=entries;refreshCheckpoint();message('run-status','进度与当前聊天、人物和模型已核对。确认发送授权后，点击生成即可继续。');updatePlan();
  }catch(e){error(e instanceof SyntaxError?'进度文件不是有效 JSON。':e.message);}finally{checkpointBusy=false;refresh();}
};
function identity(){
  if(!parsed)return;
  $('identity-fields').hidden=false;
  const preview=$('identity-preview');preview.replaceChildren();
  for(const side of [0,1]){
    $(`person-name-${side}`).value=parsed.names[side];
    const row=parsed.rows.find(r=>r.side===side&&r.eligible);
    preview.append(node('strong',`发送方 ${side?'B':'A'} · ${parsed.names[side]}`),node('blockquote',row?row.text.slice(0,120):'没有可读文字'));
  }
  message('identity-hint',parsed.orderOnly?'当前按发送者首次出现顺序标记 A/B，请结合首条原话核对两人的称呼。':'请结合首条原话核对两位发送者。称呼用于展示；原始消息编号与发言归属保持不变。');
  message('participants',parsed.names.map((n,i)=>`${n}：${parsed.counts[i].toLocaleString('zh-CN')} 条`).join('　/　'));
}
function readNames(){
  const names=[0,1].map(i=>$(`person-name-${i}`).value.trim());
  if(names.some(n=>!n)||names[0]===names[1])throw Error('请填写两个不同的称呼，便于核对证据归属。');
  parsed.names=names;parsed.standard=rebuildStandardChat(parsed);return names;
}
function inputChanged(){
  if(!parsed)return;
  try{readNames();readBudget();}catch(e){error(e.message);return;}
  reportCheckpoint=[];resetReports();honchoUI?.reset({identityChanged:true});identity();error();refreshCheckpoint();updatePlan();
}
for(const side of [0,1])$(`person-name-${side}`).onchange=inputChanged;
async function load(file){
  if(!file||reading||controller||honchoBusy||checkpointBusy)return;
  reading=true;importController=new AbortController();parsed=null;reportCheckpoint=[];resetReports();honchoUI?.reset({newImport:true});error();$('context-note').value='';$('remote-consent').checked=false;$('export-chat').hidden=true;$('identity-fields').hidden=true;$('participants').replaceChildren();message('file-heading',file.name);refreshCheckpoint();updatePlan();
  try{
    parsed=await importChatInWorker(file,{signal:importController.signal,onProgress:(done,total)=>message('file-detail',`本地读取 ${Math.min(100,Math.round(100*done/Math.max(1,total)))}%`)});
    const reasons={system:'系统消息',empty:'空记录',non_text:'非文字记录',unknown_sender:'身份不明',ambiguous_sender:'归属不明'};
    const omitted=Object.entries(parsed.omittedByReason||{}).filter(([,n])=>n>0).map(([key,n])=>`${reasons[key]||key} ${n}`).join('、');
    const summary=[`${parsed.source||'聊天文件'} 已转换为标准 JSON`,parsed.encoding,`保留 ${parsed.rows.length.toLocaleString('zh-CN')} 条`,parsed.omitted?`略过 ${parsed.omitted} 条${omitted?`（${omitted}）`:''}`:'',parsed.importInfo?.worker===false?'当前环境使用兼容导入模式':''].filter(Boolean).join(' · ');
    identity();message('file-detail',summary);$('export-chat').hidden=false;
    if(parsed.warnings?.length){message('notice',parsed.warnings.join('；'));$('notice').classList.remove('hidden');}else{$('notice').classList.add('hidden');message('notice','');}
  }catch(e){if(importController.signal.aborted)message('file-detail','已取消导入，可以重新选择文件。');else{error(e.message);message('file-detail','未导入，请核对文件格式与两位发送者。');}}
  finally{reading=false;importController=null;refresh();updatePlan();}
}
$('cancel-import').onclick=()=>importController?.abort();
$('pick-file').onclick=()=>$('chat-file').click();$('chat-file').onchange=e=>{load(e.target.files[0]);e.target.value='';};
$('dropzone').ondragover=e=>e.preventDefault();$('dropzone').ondrop=e=>{e.preventDefault();load(e.dataTransfer.files[0]);};
$('load-sample').onclick=()=>{const demo=makeProfileDemo();load(new File([demo.parsed.standard],'虚构双人聊天.json',{type:'application/json'}));};
$('view-demo').onclick=()=>{
  if(reading||controller||honchoBusy||checkpointBusy)return;
  const demo=makeProfileDemo();reportCheckpoint=[];resetReports();honchoUI?.reset({newImport:true});parsed=demo.parsed;structured=demo.report;
  $('context-note').value='';$('remote-consent').checked=false;message('file-heading','虚构双人聊天.json');message('file-detail','14 条虚构消息 · 仅用于演示');$('export-chat').hidden=false;identity();showReports();
  message('run-status','虚构演示 · 未调用模型。这份演示不是上传聊天的分析结果。');error();refreshCheckpoint();updatePlan();$('reports-title').focus();
};
$('export-chat').onclick=()=>{if(parsed)download(parsed.standard,'memobase-chat.json');};$('remote-consent').onchange=refresh;
$('profile-scope').onchange=()=>{
  message('profile-scope-note',$('profile-scope').value==='full'?'分批读取全部可分析文字并跨日期归纳。成功步骤会复用，可取消后下载进度，稍后继续。':'先覆盖不同时间段，最多选读 12 个批次。结果会显示实际覆盖量，适合先确认模型效果。');updatePlan();
};
$('context-note').oninput=()=>{if(structured)showReports();};
function showReports(){
  if(!structured)return;
  reports=adaptReportsForGifts(structured);
  renderStructuredReport(structured,{cards:$('report-cards'),shared:$('shared-profiles'),coverage:$('report-coverage'),userNote:$('context-note').value.trim()});
  if(structured.engine==='demo'){
    const demo=node('div','虚构演示 · 未调用模型 · 不代表上传聊天的结果');demo.className='demo-banner';$('report-coverage').prepend(demo);
  }
  $('report-coverage').hidden=false;$('report-exports').hidden=false;$('to-gifts').hidden=false;
  const final=structured.engine==='demo'||structured.coverage.complete===true;
  message('export-profile-md',final?'下载报告 .md':'下载当前阶段报告 .md');message('to-gifts',final?'确认线索，去选礼物':'基于当前线索选礼（非全文最终报告）');
  message('memory-note',structured.engine==='demo'?'演示数据仅用于体验':structured.memory_used?'本次使用 Honcho 辅助线索；全部结论仍需当前聊天证据支持。':'本次使用聊天原文生成画像。');
}
function exportObject(){return reportJSON(structured,{userNote:$('context-note').value.trim()});}
$('export-profile-json').onclick=()=>{if(structured)download(new Blob([JSON.stringify(exportObject(),null,2)],{type:'application/json'}),'shili-person-profiles.json');};
$('export-profile-md').onclick=()=>{
  if(!structured)return;
  const note=$('context-note').value.trim();
  const content=structuredMarkdown(structured)+(note?'\n\n## 用户补充背景\n\n'+note+'\n\n此项由用户提供，未作为自动分析的聊天证据。':'');
  download(new Blob([content],{type:'text/markdown;charset=utf-8'}),'shili-person-profiles.md');
};
$('export-profile-html').onclick=()=>{if(structured)download(new Blob([structuredHTML(structured,{userNote:$('context-note').value.trim()})],{type:'text/html;charset=utf-8'}),'shili-person-profiles.html');};
async function generate(){
  if($('generate').disabled)return;
  try{readNames();}catch(e){error(e.message);return;}
  controller=new AbortController();resetReports();error();refresh();$('run-progress').hidden=false;$('run-progress').removeAttribute('value');
  try{
    currentPlan=await planStructuredAnalysis(parsed,analysisOptions());
    await preflight(controller.signal);
    const budget=readBudget();
    structured=await generateStructuredProfiles(parsed,{...settings,budget,repairSynthesis:true,consent:$('remote-consent').checked,signal:controller.signal,scope:$('profile-scope').value,checkpoint:reportCheckpoint,memory,
      onProgress:(text,detail)=>{message('run-status',text);syncRunProgress(detail?.coverage);refreshCheckpoint();},
      onPartial:report=>{structured=report;syncRunProgress(report.coverage);if(Date.now()-lastPartialRender>1500){showReports();lastPartialRender=Date.now();}refreshCheckpoint();}
    });
    showReports();$('reports-title').focus();
    const c=structured.coverage;
    message('run-status',c.complete&&c.processed>=c.eligible?'双方结构化画像已生成，已完成全部可分析文字。请展开原话核对，再选择送礼线索。':c.report_state==='sampled'?'本次选读报告已完成，并非全文报告；可切换「完整分析」继续。':'本轮已结束，但证据或归纳存在限制，请查看报告状态及排除原因。');
  }catch(e){
    if(e.partialReport){structured=e.partialReport;showReports();}
    rememberAccessFailure(e);
    message('run-status',(controller.signal.aborted?'已取消。':'本轮尚未全部完成。')+(reportCheckpoint.length?'成功步骤保留在本页，可下载进度或再次点击生成继续。':'导入的聊天仍在本页，可以重试。'));
    if(!controller.signal.aborted)error(e.message);
  }finally{controller=null;$('run-progress').hidden=true;refreshCheckpoint();}
}
$('generate').onclick=generate;
$('cancel-run').onclick=()=>controller?.abort();$('clear-session').onclick=()=>{controller?.abort();importController?.abort();honchoUI?.cancel();settings=null;$('custom-api-key').value='';location.reload();};
$('to-gifts').onclick=()=>{
  if(!reports)return;giftCleanup?.();$('workbench').hidden=true;$('step-3').classList.remove('hidden');
  giftCleanup=setupGifts(reports,()=>{$('step-3').classList.add('hidden');$('workbench').hidden=false;$('to-gifts').focus();});$('gift-title').focus();
};
honchoUI=setupHoncho({getParsed:()=>parsed,isBlocked:()=>reading||checking||Boolean(controller)||checkpointBusy,onBusy:value=>{honchoBusy=value;refresh();},
  onMemory:value=>{if(memory!==value){memory=value;reportCheckpoint=[];refreshCheckpoint();updatePlan();}},
  onUseMemory:value=>{memory=value;reportCheckpoint=[];if($('generate').disabled){message('run-status','Honcho 记忆已准备。请确认模型设置与发送片段授权，再生成画像。');$('model-title').scrollIntoView({behavior:'smooth'});}else generate();}
});
capabilities();
