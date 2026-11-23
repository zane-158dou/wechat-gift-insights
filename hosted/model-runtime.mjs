/** First-use download; model and weights only are cached by WebLLM. No chat storage. */
const ADAPTER_TIMEOUT_MS=15_000,INIT_IDLE_TIMEOUT_MS=120_000,INIT_TIMEOUT_MS=600_000,COMPLETE_TIMEOUT_MS=180_000;
const unavailable=message=>Object.assign(new Error(message),{code:'MODEL_UNAVAILABLE'});
const aborted=()=>new DOMException('模型已停止','AbortError');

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
  // Aborting while the adapter request was pending must never start a download.
  if(signal?.aborted)throw aborted();
  if(!adapter)throw unavailable('未找到可用于免费模型的显卡。可先使用免费基础分析，或选择自定义模型。');
  const model=adapter.features.has('shader-f16')?'Qwen2.5-0.5B-Instruct-q4f16_1-MLC':'Qwen2.5-0.5B-Instruct-q4f32_1-MLC';
  let worker;
  try{worker=new Worker('/model-worker.js',{type:'module'});}
  catch{throw unavailable('免费模型启动失败。请刷新后重试，或先使用免费基础分析。');}
  const pending=new Map();let seq=0,disposed=false,stopReason=null;
  const clearTask=task=>{clearTimeout(task.timer);clearTimeout(task.idleTimer);};
  function stop(reason=aborted()){
    if(disposed)return;disposed=true;stopReason=reason;worker.terminate();
    for(const task of pending.values()){clearTask(task);task.reject(reason);}pending.clear();
    signal?.removeEventListener('abort',cancel);
  }
  const cancel=()=>stop();
  const initStalled=()=>stop(unavailable('免费模型下载或初始化长时间没有进展。已停止等待；请检查网络后重试，或先使用免费基础分析。'));
  signal?.addEventListener('abort',cancel,{once:true});
  if(signal?.aborted)stop();
  worker.onmessage=({data})=>{
    if(disposed||!data)return;
    if(data.type==='progress'){
      for(const task of pending.values())if(task.type==='init'){clearTimeout(task.idleTimer);task.idleTimer=setTimeout(initStalled,INIT_IDLE_TIMEOUT_MS);}
      // Rendering a progress message must not leave an otherwise successful model stuck.
      try{onProgress(data.progress);}catch{}
      return;
    }
    const task=pending.get(data.id);if(!task)return;
    pending.delete(data.id);clearTask(task);
    if(data.error){
      const error=Object.assign(new Error(String(data.error)),{code:data.code||'MODEL_FAILED'});
      if(data.code==='MODEL_CANCELLED')error.name='AbortError';
      task.reject(error);
      if(data.code==='MODEL_UNAVAILABLE')stop(error);
    }else task.resolve(data.result);
  };
  worker.onerror=()=>stop(unavailable('免费模型工作线程意外停止。可以重试模型，或先使用免费基础分析。'));
  worker.onmessageerror=()=>stop(unavailable('免费模型的结果未能传回页面。可以重试模型，或先使用免费基础分析。'));
  const call=(type,payload={})=>new Promise((resolve,reject)=>{
    if(disposed){reject(stopReason||aborted());return;}
    const id=++seq;
    const task={type,resolve,reject,timer:setTimeout(()=>stop(unavailable(type==='init'?'免费模型准备超时。已停止等待；可以重试，或先使用免费基础分析。':'该片段的模型分析超时。已保留之前的结果，可以重试未完成片段，或继续查看基础线索。')),type==='init'?INIT_TIMEOUT_MS:COMPLETE_TIMEOUT_MS)};
    if(type==='init')task.idleTimer=setTimeout(initStalled,INIT_IDLE_TIMEOUT_MS);
    pending.set(id,task);
    try{worker.postMessage({id,type,payload});}
    catch{pending.delete(id);clearTask(task);reject(unavailable('无法向免费模型发送分析任务。请重试。'));}
  });
  try{await call('init',{model});}catch(error){stop(error);throw error;}
  return {
    model,get disposed(){return disposed;},
    async complete(messages,{max_tokens=650,task='extract'}={}){
      if(!Number.isInteger(max_tokens)||max_tokens<1)throw new Error('模型输出长度参数无效。');
      return call('complete',{messages,max_tokens:Math.min(900,max_tokens),task});
    },
    // Termination also cancels downloads and prefill, which interruptGenerate alone cannot guarantee.
    interrupt:cancel,dispose:cancel,
  };
}
