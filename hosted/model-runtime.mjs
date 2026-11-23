/** Only model weights are cached by WebLLM. Chat and resumable work stay in memory. */
const ADAPTER_TIMEOUT_MS=15_000,INIT_IDLE_TIMEOUT_MS=120_000,INIT_TIMEOUT_MS=600_000;
const DEADLINES={preflight:{first:45_000,idle:20_000,total:75_000},complete:{first:60_000,idle:25_000,total:150_000}};
const failure=(message,code='MODEL_UNAVAILABLE',phase='initializing',retryable=true)=>Object.assign(new Error(message),{code,phase,retryable});
const unavailable=message=>failure(message);
const aborted=()=>new DOMException('模型已停止','AbortError');
const now=()=>Date.now();

function requestAdapter(signal){
  return new Promise((resolve,reject)=>{
    let settled=false;
    const finish=(value,error)=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',cancel);error?reject(error):resolve(value);};
    const cancel=()=>finish(null,aborted());
    const timer=setTimeout(()=>finish(null,unavailable('设备检查等待过久。可以重试免费模型，或先使用免费基础分析。')),ADAPTER_TIMEOUT_MS);
    signal?.addEventListener('abort',cancel,{once:true});
    if(signal?.aborted){cancel();return;}
    Promise.resolve().then(()=>navigator.gpu.requestAdapter()).then(adapter=>finish(adapter),()=>finish(null,unavailable('无法启用设备上的免费模型。可以重试，或先使用免费基础分析。')));
  });
}

export async function createDefaultEngine({onProgress=()=>{},signal}={}){
  if(signal?.aborted)throw aborted();
  if(!globalThis.isSecureContext||!globalThis.navigator?.gpu)throw unavailable('此浏览器无法运行设备上的免费模型。可先使用免费基础分析，或换用支持 WebGPU 的新版桌面浏览器。');
  const adapter=await requestAdapter(signal);
  if(signal?.aborted)throw aborted();
  if(!adapter)throw unavailable('未找到可用于免费模型的显卡。可先使用免费基础分析，或选择自定义模型。');
  const model=adapter.features.has('shader-f16')?'Qwen2.5-0.5B-Instruct-q4f16_1-MLC':'Qwen2.5-0.5B-Instruct-q4f32_1-MLC';
  let worker;
  try{worker=new Worker('/model-worker.js',{type:'module'});}
  catch{throw unavailable('免费模型启动失败。请刷新后重试，或先使用免费基础分析。');}
  const pending=new Map();let seq=0,disposed=false,stopReason=null;
  const clearTask=task=>{for(const name of ['timer','idleTimer','firstTimer','pulseTimer'])clearTimeout(task[name]);task.signal?.removeEventListener('abort',task.cancel);};
  function stop(reason=aborted()){
    if(disposed)return;disposed=true;stopReason=reason;worker.terminate();
    for(const task of pending.values()){clearTask(task);task.reject(reason);}pending.clear();
    signal?.removeEventListener('abort',cancel);
  }
  const cancel=()=>stop();
  const initStalled=()=>stop(unavailable('免费模型下载或初始化长时间没有进展。已停止等待；请检查网络后重试，或先使用免费基础分析。'));
  const emit=task=>{try{task.onProgress?.({...task.progress,task:task.type==='preflight'?'preflight':task.payloadTask,elapsed_ms:Math.max(0,now()-task.started)});}catch{}};
  signal?.addEventListener('abort',cancel,{once:true});
  if(signal?.aborted)stop();
  worker.onmessage=({data})=>{
    if(disposed||!data)return;
    if(data.type==='progress'){
      for(const task of pending.values())if(task.type==='init'){clearTimeout(task.idleTimer);task.idleTimer=setTimeout(initStalled,INIT_IDLE_TIMEOUT_MS);}
      try{onProgress(data.progress);}catch{}
      return;
    }
    const task=pending.get(data.id);if(!task)return;
    if(data.type==='generation-progress'){
      const p=data.progress||{},newAttempt=Number.isInteger(p.generation_attempt)&&p.generation_attempt>(task.progress.generation_attempt||1);
      if(newAttempt){
        // Grammar fallback or the one bounded preflight retry starts prefill
        // again. Its first-output deadline replaces the previous decode idle
        // deadline, while the overall task deadline is never extended.
        clearTimeout(task.firstTimer);clearTimeout(task.idleTimer);task.startFirstTimer?.();
      }
      const previous=newAttempt?0:task.progress.generated_chars||0;
      // Only real newly decoded output extends the idle deadline; heartbeats do not.
      if(Number.isFinite(p.generated_chars)&&p.generated_chars>previous){
        clearTimeout(task.firstTimer);clearTimeout(task.idleTimer);
        task.idleTimer=setTimeout(()=>stop(failure('模型生成中断，长时间没有新内容。已保留已完成片段，可缩小当前片段后继续。','MODEL_IDLE_TIMEOUT','generating')),task.deadlines.idle);
      }
      task.progress={...task.progress,...p};emit(task);return;
    }
    pending.delete(data.id);clearTask(task);
    if(data.error){
      const error=failure(String(data.error),data.code||'MODEL_FAILED',data.phase||task.progress.phase,data.retryable!==false);
      if(data.code==='MODEL_CANCELLED')error.name='AbortError';
      task.reject(error);
      if(data.code==='MODEL_UNAVAILABLE')stop(error);
    }else task.resolve(data.result);
  };
  worker.onerror=()=>stop(unavailable('免费模型工作线程意外停止。已完成片段会保留，可以重新启动模型继续。'));
  worker.onmessageerror=()=>stop(unavailable('免费模型的结果未能传回页面。已完成片段会保留，可以重试。'));
  const call=(type,payload={},options={})=>new Promise((resolve,reject)=>{
    if(disposed){reject(stopReason||aborted());return;}
    if(options.signal?.aborted){reject(aborted());return;}
    const id=++seq,started=now(),deadlines=DEADLINES[type];
    const task={type,payloadTask:payload.task,resolve,reject,started,deadlines,signal:options.signal,onProgress:options.onProgress,progress:{phase:type==='preflight'?'preflight':'preparing',generated_chars:0}};
    task.cancel=()=>stop();
    options.signal?.addEventListener('abort',task.cancel,{once:true});
    if(type==='init'){
      task.timer=setTimeout(()=>stop(unavailable('免费模型准备超时。已停止等待；可以重试，或先使用免费基础分析。')),INIT_TIMEOUT_MS);
      task.idleTimer=setTimeout(initStalled,INIT_IDLE_TIMEOUT_MS);
    }else{
      task.startFirstTimer=()=>{task.firstTimer=setTimeout(()=>stop(failure(type==='preflight'?'短任务预检没有及时产生结果，此设备暂不适合运行免费模型。聊天尚未开始交给模型，可重试或切换模型。':'此片段等待首个结果过久。已保留已完成片段，可缩小当前片段后继续。','MODEL_FIRST_TOKEN_TIMEOUT',task.progress.phase)),deadlines.first);};
      task.startFirstTimer();
      task.timer=setTimeout(()=>stop(failure(type==='preflight'?'短任务预检超时，聊天尚未开始交给模型。可重试或切换模型。':'当前小段已达到处理时间上限。已完成片段仍保留，可拆分这一段继续。','MODEL_TASK_TIMEOUT',task.progress.phase)),deadlines.total);
      const pulse=()=>{if(!pending.has(id)||disposed)return;emit(task);task.pulseTimer=setTimeout(pulse,1000);};
      task.pulseTimer=setTimeout(pulse,1000);
    }
    pending.set(id,task);if(type!=='init')emit(task);
    if(disposed)return; // A view callback may synchronously cancel or clear this session.
    try{worker.postMessage({id,type,payload});}
    catch{pending.delete(id);clearTask(task);reject(unavailable('无法向免费模型发送分析任务。请重试。'));}
  });
  let preflight;
  try{
    await call('init',{model});
    preflight=await call('preflight',{}, {onProgress});
    if(preflight?.ok!==true)throw failure('免费模型未通过短任务预检，聊天尚未交给模型。请重试或切换模型。','MODEL_PREFLIGHT_FAILED','preflight');
  }catch(error){stop(error);throw error;}
  return {
    model,preflight,get disposed(){return disposed;},
    async complete(messages,{max_tokens,maxTokens,task='extract',onProgress,signal:taskSignal}={}){
      const budget=max_tokens??maxTokens??(task==='events'||task==='synthesis'?768:320);
      if(!Number.isInteger(budget)||budget<1)throw new Error('模型输出长度参数无效。');
      return call('complete',{messages,max_tokens:Math.min(900,budget),task},{onProgress,signal:taskSignal});
    },
    // Termination cancels download, grammar compilation and prefill as well as decoding.
    interrupt:cancel,dispose:cancel,
  };
}
