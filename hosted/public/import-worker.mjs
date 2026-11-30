import {importChat} from './chat-import.mjs';

// One short-lived worker per file. Cancellation terminates it, including synchronous adapter work.
self.onmessage = async event => {
  const {id,file,format} = event.data || {};
  if(!id || !file) return;
  try {
    const result = await importChat(file,{format,onProgress:(done,total)=>self.postMessage({id,type:'progress',done,total})});
    result.importInfo.worker=true;
    self.postMessage({id,type:'result',result});
  } catch(error) {
    self.postMessage({id,type:'error',error:{name:error.name || 'Error',message:error.message || '聊天导入失败。'}});
  }
};
