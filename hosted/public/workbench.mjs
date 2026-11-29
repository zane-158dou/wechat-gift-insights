import {importChat} from './chat-import.mjs';
import {generateReports} from './chat-reports.mjs';
import {setupGifts} from './report-gifts.mjs';

const $ = id => document.getElementById(id);
const node = (tag,text) => { const e=document.createElement(tag); if(text!=null)e.textContent=text; return e; };
let config=null, settings=null, parsed=null, reports=null, controller=null, reading=false, checking=false, giftCleanup;
let reportCheckpoint=[];
const message = (id,text) => { $(id).textContent=text; };
function error(text=''){ message('error',text); $('error').classList.toggle('hidden',!text); }
function refresh(){
  const locked=reading||checking||Boolean(controller);
  $('generate').disabled=locked||!parsed||!settings||!$('remote-consent').checked;
  $('remote-consent').disabled=locked||!parsed||!settings;
  for(const id of ['chat-file','pick-file','load-sample','config-retry','custom-api-key','custom-model','custom-provider','activate-pro'])$(id).disabled=locked;
  $('model-mode').disabled=locked||!config||!$('model-mode').value;
  $('save-model').disabled=$('model-mode').disabled;
  $('check-model').hidden=$('model-mode').value!=='custom';
  $('check-model').disabled=locked||!settings||settings.mode!=='custom';
  $('cancel-run').hidden=!controller;
}
function resetReports(){reports=null;$('report-cards').replaceChildren();$('to-gifts').hidden=true;message('run-status','导入聊天、确认模型与授权后，即可生成两份独立报告。');}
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
async function load(file){if(!file||reading||controller)return;reading=true;parsed=null;reportCheckpoint=[];resetReports();error();$('remote-consent').checked=false;$('export-chat').hidden=true;$('participants').replaceChildren();message('file-heading',file.name);refresh();
  try{parsed=await importChat(file,{onProgress:(done,total)=>message('file-detail',`本地读取 ${Math.round(100*done/total)}%`)});
    message('participants',parsed.names.map((n,i)=>`${n}：${parsed.counts[i]} 条`).join('　/　'));message('file-detail',`标准 JSON 已就绪 · 略过 ${parsed.omitted} 条系统或空记录`);$('export-chat').hidden=false;
  }catch(e){error(e.message);message('file-detail','未导入，请重新选择双人聊天 JSON。');}finally{reading=false;refresh();}}
$('pick-file').onclick=()=>$('chat-file').click();$('chat-file').onchange=e=>{load(e.target.files[0]);e.target.value='';};
$('dropzone').ondragover=e=>e.preventDefault();$('dropzone').ondrop=e=>{e.preventDefault();load(e.dataTransfer.files[0]);};
$('load-sample').onclick=()=>load(new File([JSON.stringify({messages:[{sender:'小林',content:'我每周去游泳，周末喜欢拍建筑。'},{sender:'小禾',content:'我喜欢手冲咖啡，今年想买一台便携磨豆机。'}]})],'虚构聊天.json',{type:'application/json'}));
$('export-chat').onclick=()=>{if(parsed)download(parsed.standard,'memobase-chat.json');};$('remote-consent').onchange=refresh;
function showReports(){const cards=$('report-cards');cards.replaceChildren();for(const [side,r] of reports.entries()){
  const card=node('article');card.className='panel desk-panel';card.append(node('h3',r.name),node('p',`${r.count} 条消息 · ${r.facts.length} 条可核对的线索`));
  const md=[`# ${r.name}的报告`,'',`${r.count} 条消息；模型提取结果请对照原话核实。`,''];
  if(!r.facts.length){card.append(node('p','没有找到足以归于本人且有原话支持的结论。'));md.push('未找到明确自述。');}
  for(const f of r.facts){const d=node('details');d.append(node('summary',`查看原话 · 第 ${f.id} 条${f.date?' · '+f.date:''}`),node('blockquote',f.quote));card.append(node('h4',f.topic),node('p',f.fact),d);md.push(`## ${f.topic}`,f.fact,'',`原话 · 第 ${f.id} 条 ${f.date}`, ...f.quote.split('\n').map(s=>'> '+s),'');}
  const save=node('button','下载这份报告 .md');save.className='button secondary small';save.onclick=()=>download(new Blob([md.join('\n')],{type:'text/markdown;charset=utf-8'}),`chat-report-${side+1}.md`);card.append(save);cards.append(card);
} $('to-gifts').hidden=false;message('run-status','已按发送方分别核对原话。引文存在不代表模型解释一定正确。');}
$('generate').onclick=async()=>{if($('generate').disabled)return;controller=new AbortController();resetReports();error();refresh();try{
  reports=await generateReports(parsed,{...settings,consent:$('remote-consent').checked,signal:controller.signal,checkpoint:reportCheckpoint,onProgress:text=>message('run-status',text)});showReports();$('reports-title').focus();
}catch(e){
  const saved=reportCheckpoint.length?'已完成的批次保留在本页，再点「生成双方报告」即可继续。':'可以直接再试，导入的记录仍在本页。';
  message('run-status',(controller.signal.aborted?'已取消。':'生成暂未完成。')+saved);
  if(!controller.signal.aborted)error(e.message);
}finally{controller=null;refresh();}};
$('cancel-run').onclick=()=>controller?.abort();$('clear-session').onclick=()=>{controller?.abort();location.reload();};
$('to-gifts').onclick=()=>{if(!reports)return;giftCleanup?.();$('workbench').hidden=true;$('step-3').classList.remove('hidden');giftCleanup=setupGifts(reports,()=>{$('step-3').classList.add('hidden');$('workbench').hidden=false;$('to-gifts').focus();});$('gift-title').focus();};
capabilities();
