import test from 'node:test';
import assert from 'node:assert/strict';
import {createApp} from '../hosted/server.mjs';

const payload={tier:'pro',provider:'qwen',api_key:'synthetic-test-key',consent:true,remote_consent:true,
  messages:[{role:'user',content:'{"messages":[{"id":"m1","role":"partner","text":"我喜欢咖啡"}]}'}]};
const request=()=>new Request('https://gift.example/api/models/analyze-chunk',{method:'POST',headers:{'content-type':'application/json','x-wgi-request':'1',origin:'https://gift.example'},body:JSON.stringify(payload)});

test('cloud truncated and refused responses cannot be counted as successful analysis',async()=>{
  for(const choice of [
    {finish_reason:'length',message:{content:'{"observations":[]}'}},
    {finish_reason:'content_filter',message:{content:'{"observations":[]}'}},
    {finish_reason:'stop',message:{content:'{"observations":[]}',refusal:'not completed'}},
  ]){
    let calls=0;
    const app=createApp({fetchImpl:async()=>new Response(JSON.stringify({choices:[calls++===0?choice:{finish_reason:'stop',message:{content:'{"observations":[]}'}}]}),{headers:{'content-type':'application/json'}})});
    const failed=await app.fetch(request());assert.equal(failed.status,502);assert.match((await failed.json()).error,/保留/);
    const retry=await app.fetch(request());assert.equal(retry.status,200);assert.deepEqual((await retry.json()).observations,[]);
  }
});
