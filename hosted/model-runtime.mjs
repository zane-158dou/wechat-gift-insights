/** First-use download; model and weights only are cached by WebLLM. No chat storage. */
export async function createDefaultEngine({onProgress=()=>{},signal}={}){
  if(!globalThis.isSecureContext||!navigator.gpu)throw new Error('此浏览器未提供 WebGPU。请使用支持 WebGPU 的新版桌面浏览器，或选择高级版；也可先看规则预览。');
  if(signal?.aborted)throw new DOMException('已取消','AbortError');
  const adapter=await navigator.gpu.requestAdapter();
  if(!adapter)throw new Error('未找到可用的 WebGPU 显卡。可先看规则预览，或使用高级版。');
  const model=adapter.features.has('shader-f16')?'Qwen2.5-0.5B-Instruct-q4f16_1-MLC':'Qwen2.5-0.5B-Instruct-q4f32_1-MLC';
  const worker=new Worker('/model-worker.js',{type:'module'}),pending=new Map();let seq=0,disposed=false;
  function dispose(){if(disposed)return;disposed=true;worker.terminate();for(const {reject}of pending.values())reject(new DOMException('模型已停止','AbortError'));pending.clear();signal?.removeEventListener('abort',dispose);}
  signal?.addEventListener('abort',dispose,{once:true});
  worker.onmessage=({data})=>{if(data.type==='progress'){onProgress(data.progress);return;}const task=pending.get(data.id);if(!task)return;pending.delete(data.id);data.error?task.reject(new Error(data.error)):task.resolve(data.result);};
  worker.onerror=()=>{for(const {reject}of pending.values())reject(new Error('免费模型工作线程启动失败。请检查浏览器或稍后重试。'));dispose();};
  const call=(type,payload={})=>new Promise((resolve,reject)=>{if(disposed){reject(new DOMException('模型已停止','AbortError'));return;}const id=++seq;pending.set(id,{resolve,reject});worker.postMessage({id,type,payload});});
  try{await call('init',{model});}catch(error){dispose();throw error;}
  return {model,async complete(messages,{max_tokens=650,task='extract'}={}){return call('complete',{messages,max_tokens:Math.min(900,max_tokens),task});},interrupt(){if(!disposed)worker.postMessage({id:++seq,type:'interrupt'});},dispose};
}
