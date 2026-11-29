import {importChat} from './chat-import.mjs';
import {generateReports, reviewReportContext} from './chat-reports.mjs';
import {setupGifts} from './report-gifts.mjs';

const $ = id => document.getElementById(id);
const node = (tag,text) => { const e=document.createElement(tag); if(text!=null)e.textContent=text; return e; };
let config=null, settings=null, parsed=null, reports=null, controller=null, reading=false, checking=false, giftCleanup;
let reportCheckpoint=[], portraitContext=null;
const message = (id,text) => { $(id).textContent=text; };
function error(text=''){ message('error',text); $('error').classList.toggle('hidden',!text); }
function refresh(){
  const locked=reading||checking||Boolean(controller);
  $('generate').disabled=locked||!parsed||!settings||!$('remote-consent').checked;
  $('remote-consent').disabled=locked||!parsed||!settings;
  $('context-note').disabled=locked||!parsed;
  for(const id of ['chat-file','pick-file','load-sample','config-retry','custom-api-key','custom-model','custom-provider','activate-pro'])$(id).disabled=locked;
  $('model-mode').disabled=locked||!config||!$('model-mode').value;
  $('save-model').disabled=$('model-mode').disabled;
  $('check-model').hidden=$('model-mode').value!=='custom';
  $('check-model').disabled=locked||!settings||settings.mode!=='custom';
  $('cancel-run').hidden=!controller;
}
function resetReports(){reports=null;portraitContext=null;$('report-cards').replaceChildren();$('to-gifts').hidden=true;message('run-status','导入聊天、确认模型与授权后，即可生成两份独立报告。');}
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
async function load(file){if(!file||reading||controller)return;reading=true;parsed=null;reportCheckpoint=[];resetReports();error();$('context-note').value='';$('remote-consent').checked=false;$('export-chat').hidden=true;$('participants').replaceChildren();message('file-heading',file.name);refresh();
  try{parsed=await importChat(file,{onProgress:(done,total)=>message('file-detail',`本地读取 ${Math.round(100*done/total)}%`)});
    message('participants',parsed.names.map((n,i)=>`${n}：${parsed.counts[i]} 条`).join('　/　'));message('file-detail',`标准 JSON 已就绪 · 略过 ${parsed.omitted} 条系统或空记录`);$('export-chat').hidden=false;
  }catch(e){error(e.message);message('file-detail','未导入，请重新选择双人聊天 JSON。');}finally{reading=false;refresh();}}
$('pick-file').onclick=()=>$('chat-file').click();$('chat-file').onchange=e=>{load(e.target.files[0]);e.target.value='';};
$('dropzone').ondragover=e=>e.preventDefault();$('dropzone').ondrop=e=>{e.preventDefault();load(e.dataTransfer.files[0]);};
$('load-sample').onclick=()=>{
  const messages=[
    ['小林','2026-05-01T19:00:00+08:00','我每周去游泳，周末喜欢拍建筑。'],
    ['小禾','2026-05-01T19:01:00+08:00','我喜欢手冲咖啡，今年想买一台便携磨豆机。'],
    ['小林','2026-05-01T19:02:00+08:00','周六要不要一起去听室内乐？'],
    ['小林','2026-05-01T19:03:00+08:00','还是不去了？'],
    ['小禾','2026-05-01T19:04:00+08:00','我去，刚才在查末班车。\n↪ 还是不去了？','104'],
    ['小林','2026-05-01T19:05:00+08:00','那周六七点在音乐厅门口见。'],
    ['小禾','2026-05-01T19:06:00+08:00','好，七点见。'],
    ['小禾','2026-05-10T19:00:00+08:00','上次那场室内乐我临时加班，最后没去。白天的场次我倒是还想听。'],
  ].map(([sender,datetime,content,replyToServerId],index)=>({sender,datetime,content,serverId:String(101+index),...(replyToServerId && {replyToServerId})}));
  load(new File([JSON.stringify({messages})],'虚构聊天.json',{type:'application/json'}));
};
$('export-chat').onclick=()=>{if(parsed)download(parsed.standard,'memobase-chat.json');};$('remote-consent').onchange=refresh;
$('context-note').oninput=()=>{
  $('remote-consent').checked=false;
  if (reports) {
    portraitContext=null;
    renderPortraitContext();
    message('run-status','线下背景已更新。重新确认授权后即可复核。');
  }
  refresh();
};

const stageLabels={proposed:'提出邀约',agreed:'双方定下安排',occurred:'聊天提到已发生',
  did_not_occur:'聊天提到未发生',unclear:'结果待确认'};
function sourceLabel({id,side,date,serverId}) {
  return [parsed.names[side],date,`第 ${id} 条`,serverId && `微信 ID ${serverId}`].filter(Boolean).join(' · ');
}
function dateScope(point) {
  const dates=[...new Set([...point.evidence,...point.counter_evidence].map(e=>e.date.slice(0,10)).filter(Boolean))].sort();
  return [point.scope==='cross_date'?'跨日期观察':'单次情境',dates.length>1?`${dates[0]} 至 ${dates.at(-1)}`:dates[0],
    stageLabels[point.stage]].filter(Boolean).join(' · ');
}
function portraitEvidence(group,title,items) {
  if (!items.length) return;
  group.append(node('p',title));
  for (const item of items) {
    group.append(node('small',sourceLabel(item)),node('blockquote',item.quote));
    if (item.reply) group.append(node('small',`引用回复 · ${sourceLabel(item.reply)}`),node('blockquote',item.reply.text));
    else if (item.quote_preview) group.append(node('small','引用预览（未定位原消息）'),node('blockquote',item.quote_preview));
  }
}
function renderPortraitContext() {
  for (const side of [0,1]) {
    const section=$(`portrait-context-${side}`);
    if (!section) continue;
    section.hidden=!portraitContext;
    if (!portraitContext) continue;
    const {sampledCount,profiles}=portraitContext;
    section.replaceChildren(node('h4','情境解读'));
    const caption=sampledCount?`本次选读 ${sampledCount} 条双方发言。`:'可供复核的双人文字不足。';
    section.append(node('p',caption));
    const points=profiles[side].insights;
    if (sampledCount && !points.length) section.append(node('p','本次选读未找到足够证据支持具体的情境判断。'));
    for (const point of points) {
      const article=node('article');article.className='portrait-observation';
      const meta=node('small',dateScope(point));meta.className='field-hint';
      const evidence=node('details');evidence.append(node('summary','查看对话依据'));
      portraitEvidence(evidence,'支持判断的发言',point.evidence);
      portraitEvidence(evidence,'需要一起考虑的发言',point.counter_evidence);
      if (point.recollection_quote) evidence.append(node('small','据你回忆'),node('blockquote',point.recollection_quote));
      article.append(node('h5',point.topic),meta,node('p',point.interpretation),node('p',point.uncertainty),evidence);
      section.append(article);
    }
  }
}
function portraitMarkdown(side) {
  if (!portraitContext) return [];
  const {sampledCount,profiles}=portraitContext;
  const lines=['## 情境解读','',sampledCount?`本次选读 ${sampledCount} 条双方发言。`:'可供复核的双人文字不足。',''];
  if (sampledCount && !profiles[side].insights.length) lines.push('本次选读未找到足够证据支持具体的情境判断。','');
  const quote=text=>text.split('\n').map(line=>'> '+line);
  for (const point of profiles[side].insights) {
    lines.push(`### ${point.topic}`,dateScope(point),'',point.interpretation,'',point.uncertainty,'');
    for (const [title,items] of [['支持判断的发言',point.evidence],['需要一起考虑的发言',point.counter_evidence]]) {
      if (items.length) lines.push(`**${title}**`,'');
      for (const item of items) {
        lines.push(sourceLabel(item),...quote(item.quote),'');
        if (item.reply) lines.push(`引用回复 · ${sourceLabel(item.reply)}`,...quote(item.reply.text),'');
        else if (item.quote_preview) lines.push('引用预览（未定位原消息）',...quote(item.quote_preview),'');
      }
    }
    if (point.recollection_quote) lines.push('据你回忆',...quote(point.recollection_quote),'');
  }
  return lines;
}

function showReports(){const cards=$('report-cards');cards.replaceChildren();for(const [side,r] of reports.entries()){
  const card=node('article');card.className='panel desk-panel';card.append(node('h3',r.name),node('p',`${r.count} 条消息 · ${r.facts.length} 条可核对的线索`));
  const md=[`# ${r.name}的报告`,'',`${r.count} 条消息；模型提取结果请对照原话核实。`,''];
  if(!r.facts.length){card.append(node('p','没有找到足以归于本人且有原话支持的结论。'));md.push('未找到明确自述。');}
  for(const f of r.facts){const d=node('details');d.append(node('summary',`查看原话 · 第 ${f.id} 条${f.date?' · '+f.date:''}`),node('blockquote',f.quote));card.append(node('h4',f.topic),node('p',f.fact),d);md.push(`## ${f.topic}`,f.fact,'',`原话 · 第 ${f.id} 条 ${f.date}`, ...f.quote.split('\n').map(s=>'> '+s),'');}
  const context=node('section');context.id=`portrait-context-${side}`;context.className='portrait-context';context.hidden=true;
  const save=node('button','下载这份报告 .md');save.className='button secondary small';save.onclick=()=>download(new Blob([[...md,...portraitMarkdown(side)].join('\n')],{type:'text/markdown;charset=utf-8'}),`chat-report-${side+1}.md`);card.append(context,save);cards.append(card);
} $('to-gifts').hidden=false;}
$('generate').onclick=async()=>{if($('generate').disabled)return;controller=new AbortController();resetReports();error();refresh();try{
  const request={...settings,consent:$('remote-consent').checked,signal:controller.signal,onProgress:text=>message('run-status',text)};
  reports=await generateReports(parsed,{...request,checkpoint:reportCheckpoint});showReports();$('reports-title').focus();
  message('run-status','双方报告已生成。正在复核对话前后和后续进展…');
  portraitContext=await reviewReportContext(parsed,reports,{...request,recollection:$('context-note').value});
  renderPortraitContext();
  message('run-status','双方报告已生成。可展开原话查看判断依据。');
}catch(e){
  if(reports){
    message('run-status',controller.signal.aborted?'已取消情境复核。两份报告可继续查看。':'情境复核暂未完成。两份报告可继续查看，也可点「生成双方报告」重试复核。');
  }else{
    const saved=reportCheckpoint.length?'已完成的批次保留在本页，再点「生成双方报告」即可继续。':'可以直接再试，导入的记录仍在本页。';
    message('run-status',(controller.signal.aborted?'已取消。':'生成暂未完成。')+saved);
  }
  if(!controller.signal.aborted)error(e.message);
}finally{controller=null;refresh();}};
$('cancel-run').onclick=()=>controller?.abort();$('clear-session').onclick=()=>{controller?.abort();location.reload();};
$('to-gifts').onclick=()=>{if(!reports)return;giftCleanup?.();$('workbench').hidden=true;$('step-3').classList.remove('hidden');giftCleanup=setupGifts(reports,()=>{$('step-3').classList.add('hidden');$('workbench').hidden=false;$('to-gifts').focus();});$('gift-title').focus();};
capabilities();
