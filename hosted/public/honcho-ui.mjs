const node=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text??''});
const encoder=new TextEncoder();
const identifier=value=>/^[A-Za-z0-9_-]{1,100}$/.test(value);

export function nextHonchoIdentity(current,{newImport=false,identityChanged=false,reuse=false,random=()=>crypto.randomUUID().replaceAll('-','').slice(0,20)}={}){
  if(identityChanged||(newImport&&!reuse))return {workspace:'shili_'+random(),peers:['person_a','person_b'],reuse:false};
  return {workspace:current.workspace,peers:[...current.peers],reuse};
}

export function honchoTimestamp(value,zone='+08:00'){
  const raw=String(value||'').trim();if(!raw)return undefined;
  const local=/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(\.\d{1,3})?)?$/.exec(raw);
  if(local){
    const [,year,month,day,hour,minute,second='00',fraction='']=local;
    const check=new Date(Date.UTC(+year,+month-1,+day,+hour,+minute,+second));
    if(check.getUTCFullYear()!==+year||check.getUTCMonth()+1!==+month||check.getUTCDate()!==+day||check.getUTCHours()!==+hour||check.getUTCMinutes()!==+minute||check.getUTCSeconds()!==+second)throw Error('聊天中存在无效日期，请先修正后同步。');
    return `${year}-${month}-${day}T${hour}:${minute}:${second}${fraction}${zone}`;
  }
  if(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(raw)&&Number.isFinite(Date.parse(raw)))return raw;
  throw Error('聊天日期无法转换为明确时间。请检查日期格式及选定的时区。');
}

export function splitHonchoMessages(rows,peerIds,zone){
  const batches=[];let batch=[],bytes=2;
  for(const row of rows){
    if(row.eligible!==true)continue;
    if([...row.text].length>25000)throw Error(`第 ${row.id} 条文字超出 Honcho 单条限制，请拆分后导入。`);
    const timestamp=honchoTimestamp(row.date,zone);
    const record={id:row.id,speaker:peerIds[row.side],content:row.text,...(timestamp?{timestamp}:{})};
    const size=encoder.encode(JSON.stringify(record)).length+1;
    if(size>70000)throw Error(`第 ${row.id} 条文字过长，请拆分后同步。`);
    if(batch.length&&(batch.length===100||bytes+size>70000)){batches.push(batch);batch=[];bytes=2;}
    batch.push(record);bytes+=size;
  }
  if(batch.length)batches.push(batch);
  return batches;
}

export function setupHoncho({getParsed,isBlocked=()=>false,onBusy=()=>{},onMemory=()=>{},onUseMemory=()=>{}}){
  const $=id=>document.getElementById(id),val=id=>$(id).value.trim();
  let controller=null,memory='',importIndex=0,signature='',automaticSession='',configured=false;
  const fields=['honcho-url','honcho-key','honcho-workspace','honcho-session','honcho-peer-0','honcho-peer-1','honcho-zone','honcho-recall-scope','honcho-reuse'];
  $('honcho-workspace').value='shili_'+crypto.randomUUID().replaceAll('-','').slice(0,20);
  function message(text){$('honcho-message').textContent=text;}
  function clearMemory(){memory='';$('honcho-results').replaceChildren();$('honcho-use').hidden=true;onMemory('');}
  function reset({newImport=false,identityChanged=false}={}){
    controller?.abort();importIndex=0;signature='';configured=false;clearMemory();
    const next=nextHonchoIdentity({workspace:val('honcho-workspace'),peers:[val('honcho-peer-0'),val('honcho-peer-1')]},{newImport,identityChanged,reuse:$('honcho-reuse').checked});
    $('honcho-workspace').value=next.workspace;$('honcho-peer-0').value=next.peers[0];$('honcho-peer-1').value=next.peers[1];$('honcho-reuse').checked=next.reuse;
    if(newImport||val('honcho-session')===automaticSession){$('honcho-session').value='';automaticSession='';}
    $('honcho-badge').textContent=val('honcho-key')?'待连接':'未连接 · 可选';
    message('尚未同步当前聊天。独立的大模型画像仍可直接使用。');refresh();
  }
  function refresh(){
    const locked=Boolean(controller)||isBlocked(),ready=!!val('honcho-key')&&$('honcho-consent').checked;
    for(const id of fields)$(id).disabled=locked;
    $('honcho-consent').disabled=locked;
    $('honcho-sync').disabled=locked||!getParsed()||!ready;
    $('honcho-status').disabled=locked||!ready||!val('honcho-session');
    $('honcho-read').disabled=locked||!ready||!val('honcho-session');
    $('honcho-use').disabled=locked||!memory;
    $('honcho-cancel').hidden=!controller;
  }
  function config(){
    const workspace_id=val('honcho-workspace'),session_id=val('honcho-session'),ids=[val('honcho-peer-0'),val('honcho-peer-1')];
    if(![workspace_id,session_id,...ids].every(identifier)||ids[0]===ids[1])throw Error('工作区、会话和两个不同的人物 ID 须使用英文字母、数字、下划线或短横线。');
    if(!$('honcho-consent').checked)throw Error('请先确认聊天存储授权。');
    return {base_url:val('honcho-url'),api_key:val('honcho-key'),workspace_id,session_id,peers:ids.map((id,i)=>({id,name:getParsed()?.names[i]||`发送方 ${i?'B':'A'}`})),consent:true,honcho_consent:true};
  }
  async function request(common,action,extra={}){
    for(let attempt=0;attempt<3;attempt++){
      const response=await fetch('/api/honcho',{method:'POST',headers:{'content-type':'application/json','x-wgi-request':'1'},credentials:'same-origin',redirect:'error',signal:controller.signal,body:JSON.stringify({...common,action,...extra})});
      let data;try{data=await response.json();}catch{throw Error('Honcho 请求未返回完整结果，请稍后重试。');}
      const wait=Number(data.retry_after_seconds||response.headers.get('retry-after'));
      if(response.status===429&&attempt<2&&Number.isInteger(wait)&&wait>0&&wait<=60){
        message(`请求较密集，${wait} 秒后继续当前批次。已同步内容会先核对，避免重复写入。`);
        await new Promise((resolve,reject)=>{
          const signal=controller.signal;
          const stop=()=>{clearTimeout(timer);signal.removeEventListener('abort',stop);reject(new DOMException('已取消','AbortError'));};
          const timer=setTimeout(()=>{signal.removeEventListener('abort',stop);resolve();},wait*1000);
          signal.addEventListener('abort',stop,{once:true});if(signal.aborted)stop();
        });continue;
      }
      if(!response.ok||data.ok!==true)throw Error(data.error||'Honcho 请求未完成。');
      return data;
    }
  }
  function queueStatus(data){
    const queue=data.queue||data;
    const pending=Number(queue.pending_work_units)||0,active=Number(queue.in_progress_work_units)||0;
    $('honcho-badge').textContent=data.ready?'已连接 · 处理完成':'已连接 · 正在推理';
    message(data.ready?'Honcho 当前队列已处理完成，可读取双方记忆。':`文字已入库，Honcho 正在后台推理：待处理 ${pending}，进行中 ${active}。稍后点击「查看处理进度」。`);
  }
  async function run(action){
    if(controller||isBlocked())return;
    controller=new AbortController();onBusy(true);refresh();
    try{
      if(action==='sync'){
        const parsed=getParsed();if(!parsed)throw Error('请先导入聊天。');
        const zone=val('honcho-zone'),peerIds=[val('honcho-peer-0'),val('honcho-peer-1')];
        const batches=splitHonchoMessages(parsed.rows,peerIds,zone);
        if(!batches.length)throw Error('没有可同步的文字消息。');
        if(!val('honcho-session')){
          const data=JSON.stringify(parsed.rows.map(r=>[r.id,r.side,r.date,r.text]));
          const digest=await crypto.subtle.digest('SHA-256',encoder.encode(data));
          automaticSession='chat_'+[...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,'0')).join('').slice(0,24);$('honcho-session').value=automaticSession;
        }
        const common=config(),nextSignature=JSON.stringify([common.base_url,common.workspace_id,common.session_id,peerIds,zone]);
        if(signature!==nextSignature){importIndex=0;signature=nextSignature;}
        clearMemory();
        let earliest;for(const batch of batches)for(const row of batch)if(row.timestamp&&(!earliest||Date.parse(row.timestamp)<Date.parse(earliest)))earliest=row.timestamp;
        message('正在建立双方人物与当前聊天的记忆空间…');
        await request(common,'setup',earliest?{earliest_timestamp:earliest}:{});configured=true;
        const total=batches.reduce((n,b)=>n+b.length,0);
        for(;importIndex<batches.length;importIndex++){
          const done=batches.slice(0,importIndex).reduce((n,b)=>n+b.length,0);
          message(`正在同步文字 ${done.toLocaleString('zh-CN')} / ${total.toLocaleString('zh-CN')} 条 · 第 ${importIndex+1} / ${batches.length} 批`);
          await request(common,'import',{messages:batches[importIndex]});
        }
        queueStatus(await request(common,'status'));
      }else if(action==='status')queueStatus(await request(config(),'status'));
      else{
        clearMemory();const common=config(),recall_scope=val('honcho-recall-scope');
        message('正在读取 Honcho 的个人记忆和双方视角…');
        const data=await request(common,'context',{mode:'representation',recall_scope});
        if(!data.ready){queueStatus(data);return;}
        const views=Array.isArray(data.perspectives)?data.perspectives:[];
        const container=$('honcho-results');
        container.append(node('p',`${recall_scope==='workspace'?'读取这个工作区的累计记忆':'仅读取本次聊天记忆'}。以下为 Honcho 返回的材料，未逐条核对本次上传原文。`));
        const usable=[];
        for(const view of views){
          const observer=common.peers.find(p=>p.id===view.observer_id)?.name||view.observer_id;
          const target=common.peers.find(p=>p.id===view.target_id)?.name||view.target_id;
          const heading=view.kind==='self'?`${observer} 的记忆`:`${observer} 视角下的 ${target}`;
          const details=node('details');details.append(node('summary',heading));
          details.append(node('p',view.status==='error'?(view.error?.message||'这一视角读取失败。'):view.content||'尚未形成可读取的记忆。'));container.append(details);
          if(view.status==='ready'&&view.content)usable.push(heading+'：'+view.content);
        }
        memory=usable.map(t=>t.slice(0,950)).join('\n').slice(0,4000);onMemory(memory);
        $('honcho-use').hidden=!memory;$('honcho-badge').textContent=memory?'已读取记忆':'已连接 · 暂无记忆';
        message(memory?'已读取记忆。可辅助模型重新查看当前聊天；画像中的每项判断仍需当前原文支持。':'Honcho 暂无可用记忆，可稍后再次读取。');
      }
    }catch(error){
      message(controller.signal.aborted?'已取消；成功同步的批次保留。再次同步会核对已入库消息后继续。':error.message);
      if(!controller.signal.aborted)$('honcho-badge').textContent=configured?'连接或读取未完成':'连接未完成';
    }finally{controller=null;onBusy(false);refresh();}
  }
  for(const id of fields)$(id).addEventListener('input',()=>{importIndex=0;signature='';configured=false;clearMemory();$('honcho-badge').textContent='设置已变更 · 待连接';refresh();});
  $('honcho-consent').onchange=()=>{if(!$('honcho-consent').checked)clearMemory();refresh();};
  $('honcho-sync').onclick=()=>run('sync');$('honcho-status').onclick=()=>run('status');$('honcho-read').onclick=()=>run('read');$('honcho-cancel').onclick=()=>controller?.abort();
  $('honcho-use').onclick=()=>{if(memory)onUseMemory(memory);};
  refresh();return {refresh,reset,cancel:()=>controller?.abort()};
}
