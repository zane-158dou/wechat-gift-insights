import {importChat} from './chat-import.mjs';
import {generateStructuredProfiles,structuredMarkdown,adaptReportsForGifts} from './structured-profiles.mjs';
import {renderStructuredReport} from './profile-view.mjs';
import {makeProfileDemo} from './profile-demo.mjs';
import {setupHoncho} from './honcho-ui.mjs';
import {setupGifts} from './report-gifts.mjs';

const $ = id => document.getElementById(id);
const node = (tag,text) => { const e=document.createElement(tag); if(text!=null)e.textContent=text; return e; };
let config=null, settings=null, parsed=null, reports=null, controller=null, reading=false, checking=false, giftCleanup;
let reportCheckpoint=[], structured=null, memory='', honchoUI=null, honchoBusy=false;
const message = (id,text) => { $(id).textContent=text; };
function error(text=''){ message('error',text); $('error').classList.toggle('hidden',!text); }
function refresh(){
  const locked=reading||checking||Boolean(controller)||honchoBusy;
  $('generate').disabled=locked||!parsed||!settings||!$('remote-consent').checked;
  $('remote-consent').disabled=locked||!parsed||!settings;
  $('context-note').disabled=locked||!parsed;
  for(const id of ['chat-file','pick-file','load-sample','view-demo','config-retry','custom-api-key','custom-model','custom-provider','activate-pro','person-name-0','person-name-1','profile-scope'])$(id).disabled=locked;
  $('model-mode').disabled=locked||!config||!$('model-mode').value;
  $('save-model').disabled=$('model-mode').disabled;
  $('check-model').hidden=$('model-mode').value!=='custom';
  $('check-model').disabled=locked||!settings||settings.mode!=='custom';
  $('cancel-run').hidden=!controller;honchoUI?.refresh();
}
function resetReports(){reports=null;structured=null;$('report-cards').replaceChildren();$('shared-profiles').replaceChildren();$('report-coverage').hidden=true;$('report-exports').hidden=true;$('to-gifts').hidden=true;$('run-progress').hidden=true;message('run-status','导入聊天、确认模型与授权后，即可生成双方结构化画像。');}
function invalidate(){settings=null;reportCheckpoint=[];$('remote-consent').checked=false;message('config-state','设置尚未确认。');refresh();}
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
  if(!settings||Object.keys(next).some(k=>settings[k]!==next[k]))reportCheckpoint=[];
  settings=next;
  message('config-state','已确认本次设置，调用模型时验证权限。');refresh();};
$('check-model').onclick=async()=>{
  if($('check-model').disabled)return;
  checking=true;refresh();error();message('config-state','正在用虚构消息测试连接…');
  try{
    const {provider,model,api_key}=settings;
    const r=await fetch('/api/models/check',{method:'POST',credentials:'same-origin',redirect:'error',
      headers:{'content-type':'application/json','x-wgi-request':'1'},
      body:JSON.stringify({tier:'pro',provider,model,api_key,consent:true,remote_consent:true})});
    const result=await r.json();
    if(!r.ok||result.ok!==true)throw Error(result.error||'连接测试未通过。');
    message('config-state','连接测试通过，可以生成报告。');
  }catch(e){message('config-state','连接测试未通过。');error(e.message);}finally{checking=false;refresh();}
};
$('activate-pro').onclick=async()=>{try{const r=await fetch('/api/activate',{method:'POST',headers:{'content-type':'application/json','x-wgi-request':'1'},body:JSON.stringify({token:$('activation-code').value})});const b=await r.json();if(!r.ok)throw Error(b.error);$('activation-code').value='';await capabilities();}catch(e){error(e.message);}};
function download(blob,name){const a=node('a');a.href=URL.createObjectURL(blob);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),60000);}
function identity(){
  if(!parsed)return;
  $('identity-fields').hidden=false;
  const preview=$('identity-preview');preview.replaceChildren();
  for(const side of [0,1]){
    $(`person-name-${side}`).value=parsed.names[side];
    const row=parsed.rows.find(r=>r.side===side&&r.eligible);
    preview.append(node('strong',`发送方 ${side?'B':'A'} · ${parsed.names[side]}`),node('blockquote',row?row.text.slice(0,120):'没有可读文字'));
  }
  message('identity-hint',parsed.source==='wetrace'?'请核对导出文件中的两位发送者；下面的名称只影响展示，原始消息编号保持不变。':'标准 JSON 中 user 对应 A、assistant 对应 B。这只是导出标签，两边都可以是真实人物。请核对称呼。');
  message('participants',parsed.names.map((n,i)=>`${n}：${parsed.counts[i].toLocaleString('zh-CN')} 条`).join('　/　'));
}
function readNames(){
  const names=[0,1].map(i=>$(`person-name-${i}`).value.trim());
  if(names.some(n=>!n)||names[0]===names[1])throw Error('请填写两个不同的称呼，便于核对证据归属。');
  parsed.names=names;return names;
}
function inputChanged(){
  if(!parsed)return;
  try{readNames();}catch(e){error(e.message);return;}
  reportCheckpoint=[];resetReports();honchoUI?.reset({identityChanged:true});identity();error();
}
for(const side of [0,1])$(`person-name-${side}`).onchange=inputChanged;
async function load(file){
  if(!file||reading||controller||honchoBusy)return;
  reading=true;parsed=null;reportCheckpoint=[];resetReports();honchoUI?.reset({newImport:true});error();$('context-note').value='';$('remote-consent').checked=false;$('export-chat').hidden=true;$('identity-fields').hidden=true;$('participants').replaceChildren();message('file-heading',file.name);refresh();
  try{
    parsed=await importChat(file,{onProgress:(done,total)=>message('file-detail',`本地读取 ${Math.round(100*done/total)}%`)});
    const summary=parsed.source==='wetrace'?['WeTrace 已转换为标准聊天 JSON',`略过 ${parsed.omitted} 条非正文或身份不明记录`,parsed.orderOnly&&'请核对首次出现的发言人'].filter(Boolean).join(' · '):`标准 JSON 已就绪 · 略过 ${parsed.omitted} 条系统或空记录`;
    identity();message('file-detail',summary);$('export-chat').hidden=false;
  }catch(e){error(e.message);message('file-detail','未导入，请重新选择双人聊天 JSON。');}
  finally{reading=false;refresh();}
}
$('pick-file').onclick=()=>$('chat-file').click();$('chat-file').onchange=e=>{load(e.target.files[0]);e.target.value='';};
$('dropzone').ondragover=e=>e.preventDefault();$('dropzone').ondrop=e=>{e.preventDefault();load(e.dataTransfer.files[0]);};
$('load-sample').onclick=()=>{const demo=makeProfileDemo();load(new File([demo.parsed.standard],'虚构双人聊天.json',{type:'application/json'}));};
$('view-demo').onclick=()=>{
  if(reading||controller||honchoBusy)return;
  const demo=makeProfileDemo();reportCheckpoint=[];resetReports();honchoUI?.reset({newImport:true});parsed=demo.parsed;structured=demo.report;
  $('context-note').value='';$('remote-consent').checked=false;message('file-heading','虚构双人聊天.json');message('file-detail','14 条虚构消息 · 仅用于演示');$('export-chat').hidden=false;identity();showReports();
  message('run-status','虚构演示 · 未调用模型。这份演示不是上传聊天的分析结果。');error();refresh();$('reports-title').focus();
};
$('export-chat').onclick=()=>{if(parsed)download(parsed.standard,'memobase-chat.json');};$('remote-consent').onchange=refresh;
$('profile-scope').onchange=()=>{
  message('profile-scope-note',$('profile-scope').value==='full'?'分批读取全部可分析文字并跨日期归纳，时间与 API 费用随消息量增加。可取消后在本页继续。':'先覆盖不同时间段，最多选读 12 个批次。结果会显示实际覆盖量，适合先确认模型效果。');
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
  message('memory-note',structured.engine==='demo'?'演示数据仅用于体验':structured.memory_used?'本次使用 Honcho 辅助线索；全部结论仍需当前聊天证据支持。':'本次使用聊天原文生成画像。');
}
function exportObject(){return {...structured,...($('context-note').value.trim()?{user_note:{text:$('context-note').value.trim(),source:'user',analyzed:false}}:{})};}
$('export-profile-json').onclick=()=>{if(structured)download(new Blob([JSON.stringify(exportObject(),null,2)],{type:'application/json'}),'shili-person-profiles.json');};
$('export-profile-md').onclick=()=>{
  if(!structured)return;
  const note=$('context-note').value.trim();
  const content=structuredMarkdown(structured)+(note?'\n\n## 用户补充背景\n\n'+note+'\n\n此项由用户提供，未作为自动分析的聊天证据。':'');
  download(new Blob([content],{type:'text/markdown;charset=utf-8'}),'shili-person-profiles.md');
};
async function generate(){
  if($('generate').disabled)return;
  try{readNames();}catch(e){error(e.message);return;}
  controller=new AbortController();resetReports();error();refresh();$('run-progress').hidden=false;$('run-progress').removeAttribute('value');
  try{
    structured=await generateStructuredProfiles(parsed,{...settings,consent:$('remote-consent').checked,signal:controller.signal,scope:$('profile-scope').value,checkpoint:reportCheckpoint,memory,
      onProgress:(text,detail)=>{message('run-status',text);const c=detail?.coverage;if(c&&c.total_batches){$('run-progress').max=c.total_batches;$('run-progress').value=c.batches||0;}}
    });
    showReports();$('reports-title').focus();
    const c=structured.coverage;
    message('run-status',c.complete&&c.processed>=c.eligible?'双方结构化画像已生成，已完成全部可分析文字。请展开原话核对，再选择送礼线索。':'已生成本次选读的阶段画像。可切换「完整分析」继续扩大覆盖范围。');
  }catch(e){
    if(e.partialReport){structured=e.partialReport;showReports();}
    message('run-status',(controller.signal.aborted?'已取消。':'本轮尚未全部完成。')+(reportCheckpoint.length?'成功批次保留在本页，点击生成可继续。':'导入的聊天仍在本页，可以重试。'));
    if(!controller.signal.aborted)error(e.message);
  }finally{controller=null;$('run-progress').hidden=true;refresh();}
}
$('generate').onclick=generate;
$('cancel-run').onclick=()=>controller?.abort();$('clear-session').onclick=()=>{controller?.abort();honchoUI?.cancel();location.reload();};
$('to-gifts').onclick=()=>{
  if(!reports)return;giftCleanup?.();$('workbench').hidden=true;$('step-3').classList.remove('hidden');
  giftCleanup=setupGifts(reports,()=>{$('step-3').classList.add('hidden');$('workbench').hidden=false;$('to-gifts').focus();});$('gift-title').focus();
};
honchoUI=setupHoncho({getParsed:()=>parsed,isBlocked:()=>reading||checking||Boolean(controller),onBusy:value=>{honchoBusy=value;refresh();},
  onMemory:value=>{if(memory!==value){memory=value;reportCheckpoint=[];}},
  onUseMemory:value=>{memory=value;reportCheckpoint=[];if($('generate').disabled){message('run-status','Honcho 记忆已准备。请确认模型设置与发送片段授权，再生成画像。');$('model-title').scrollIntoView({behavior:'smooth'});}else generate();}
});
capabilities();
