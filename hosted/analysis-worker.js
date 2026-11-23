import {AnalysisSession} from './core.mjs';

// The UI receives at most one preview page, compact reports and bounded model
// packets. Source files and full conversations are never posted back to it.
const session = new AnalysisSession({onProgress: progress => self.postMessage(progress)});
self.addEventListener('message', async event => {
  const {id, type, payload = {}} = event.data || {};
  if (!Number.isSafeInteger(id) || typeof type !== 'string') return;
  try {
    const result = await session.dispatch(type, payload, {requestId: id});
    self.postMessage({id, result});
  } catch (error) {
    self.postMessage({id, error: error instanceof Error ? error.message : '处理未完成，请重试。'});
  }
});
