import {importChat} from './chat-import.mjs';

/** The same adapters run in browsers and Node; only the scheduling boundary differs. */
export async function importChatInWorker(file,{onProgress,signal,format}={}) {
  const cancelled=()=>new DOMException('已取消导入。','AbortError');
  if(signal?.aborted) throw cancelled();
  if(typeof Worker!=='function') {
    const result=await importChat(file,{onProgress,signal,format});
    result.importInfo.worker=false;
    result.warnings.push('当前浏览器不支持独立导入线程，已使用兼容模式；大文件可能短暂占用页面。');
    return result;
  }
  return new Promise((resolve,reject)=>{
    let worker;
    const id=globalThis.crypto?.randomUUID?.() || String(Date.now());
    const cleanup=()=>{signal?.removeEventListener('abort',onAbort);worker?.terminate();};
    const onAbort=()=>{cleanup();reject(cancelled());};
    try {worker=new Worker(new URL('./import-worker.mjs',import.meta.url),{type:'module'});}
    catch {reject(new Error('无法启动独立导入线程，请刷新页面或使用新版浏览器。'));return;}
    signal?.addEventListener('abort',onAbort,{once:true});
    if(signal?.aborted) {onAbort();return;}
    worker.onmessage=event=>{
      const data=event.data;
      if(data?.id!==id) return;
      if(data.type==='progress') {onProgress?.(data.done,data.total);return;}
      if(data.type==='result') {cleanup();resolve(data.result);return;}
      if(data.type==='error') {const error=new Error(data.error?.message || '聊天导入失败。');error.name=data.error?.name || 'Error';cleanup();reject(error);}
    };
    worker.onerror=event=>{event.preventDefault?.();cleanup();reject(new Error('独立导入线程未能完成，请刷新页面后重试。'));};
    worker.onmessageerror=()=>{cleanup();reject(new Error('导入结果无法读取，请刷新页面后重试。'));};
    try {worker.postMessage({id,file,format});}
    catch {cleanup();reject(new Error('无法读取所选文件，请重新选择。'));}
  });
}
