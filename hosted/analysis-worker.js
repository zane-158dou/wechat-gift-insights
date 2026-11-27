import {AnalysisSession} from './core.mjs';
import {extractWetraceJsonFromZip} from './zip-reader.mjs';

// Normal UI updates receive one preview page, compact reports or bounded model
// packets. Only an explicit export sends the full normalized, redacted chat.
const session = new AnalysisSession({onProgress: progress => self.postMessage(progress)});
self.addEventListener('message', async event => {
  const {id, type, payload = {}} = event.data || {};
  if (!Number.isSafeInteger(id) || typeof type !== 'string') return;
  try {
    if(type==='inspect' && payload.format==='zip'){
      const selected=await extractWetraceJsonFromZip(payload.file);
      const result=await session.dispatch('inspect',{format:'json',bytes:selected.bytes},{requestId:id});
      result.warnings=['已从 ZIP 中选择聊天 JSON；图片、联系人和其他媒体文件均未读取。',...result.warnings];
      self.postMessage({id,result});
    }else{
      const result=await session.dispatch(type,payload,{requestId:id});
      self.postMessage({id,result});
    }
  } catch (error) {
    self.postMessage({id, error: error instanceof Error ? error.message : '处理未完成，请重试。'});
  }
});
