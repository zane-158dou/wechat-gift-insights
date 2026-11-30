import test from 'node:test';
import assert from 'node:assert/strict';
import {importChatInWorker} from '../hosted/public/import-client.mjs';

test('Worker client forwards progress, returns one result and releases its worker',async()=>{
  const original=globalThis.Worker;let terminated=0,created=0;
  class MockWorker {
    constructor(url,options){assert.equal(url.pathname.split('/').at(-1),'import-worker.mjs');assert.equal(options.type,'module');created++;}
    postMessage({id,file}) {queueMicrotask(()=>{
      this.onmessage({data:{id:'stale',type:'result',result:{bad:true}}});
      this.onmessage({data:{id,type:'progress',done:file.size,total:file.size}});
      this.onmessage({data:{id,type:'result',result:{rows:[],importInfo:{worker:true}}}});
    });}
    terminate(){terminated++;}
  }
  globalThis.Worker=MockWorker;
  try {
    let progress=0;
    const result=await importChatInWorker(new File(['[]'],'test.json'),{onProgress:()=>progress++});
    assert.equal(result.importInfo.worker,true);assert.equal(created,1);assert.equal(progress,1);assert.equal(terminated,1);
  } finally {globalThis.Worker=original;}
});

test('Worker cancellation immediately terminates parsing and error events never include a file body',async()=>{
  const original=globalThis.Worker;let terminated=0,current;
  class MockWorker {constructor(){current=this;}postMessage(){}terminate(){terminated++;}}
  globalThis.Worker=MockWorker;
  try {
    const controller=new AbortController(),pending=importChatInWorker(new File(['private body'],'test.json'),{signal:controller.signal});
    controller.abort();await assert.rejects(pending,{name:'AbortError'});assert.equal(terminated,1);
    const failed=importChatInWorker(new File(['private body'],'test.json'));
    current.onerror({preventDefault(){}});
    await assert.rejects(failed,e=>!e.message.includes('private body')&&/独立导入线程/.test(e.message));
    assert.equal(terminated,2);
  } finally {globalThis.Worker=original;}
});
