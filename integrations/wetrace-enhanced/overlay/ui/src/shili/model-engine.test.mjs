import test from 'node:test';
import assert from 'node:assert/strict';
import {analyzeWithModel, recommendFromModel} from './model-engine.mjs';
import {PROFILE_SYSTEM, PROFILE_AUDIT_SYSTEM} from './vendor/public/structured-profiles.mjs';

const quote = '我喜欢手冲咖啡';
const row = (id,own,content,extra={}) => ({source_row:id,role:own?'user':'assistant',sender_id:own?'secretOwner':'secretPeer',content,...extra});
const envelope = (...rows) => ({blob_type:'chat',blob_data:{messages:rows}});
const sample = envelope(row(5,false,quote,{voice_transcript:true,quotedContent:'secretQuote'}),row(9,true,'今天晴天'),
  row(10,true,'secretCall',{type:'non_text'}),row(12,true,'文件：D:\\secret path\\chat.db'),row(14,false,'secretOwner 发来了消息'));
const claim = {side:1,category:'like',statement:'对方喜欢手冲咖啡',gift_label:'手冲咖啡',basis:'explicit',confidence:'high',status:'current',evidence:[{id:5,quote}]};

test('synthetic infer: exact upstream extract / audit / synthesis messages; selected source evidence drives gifts', async () => {
  const stages = new Set(); const controller = new AbortController();
  const result = await analyzeWithModel(sample, {peer:'secretPeer', model:'synthetic',signal:controller.signal,request:async ({messages},signal) => {
    assert.equal(signal,controller.signal);
    assert.deepEqual(messages.map(m=>m.role),['system','user']);
    const input = JSON.parse(messages[1].content);
    assert.doesNotMatch(messages[1].content,/sender_id|secret|chat\.db|quotedContent/);
    const audit = Array.isArray(input.claims);
    stages.add(audit?'audit':input.phase);
    assert.equal(messages[0].content,audit?PROFILE_AUDIT_SYSTEM:PROFILE_SYSTEM);
    if (input.phase==='extract') {
      assert.deepEqual(input.rows.map(r=>r.id),[5,9]); assert.equal(input.rows[0].voice_transcript,true);
    }
    const body = audit ? {verdicts:input.claims.map(c=>({claim_id:c.claim_id,verdict:'supported',reason:'原话明确',statement_actor:1,evidence_actor:1,statement_target:null,evidence_target:null}))}
      : {claims:input.phase==='extract'?[claim,{...claim,evidence:[{id:9,quote:'捏造引文'}]}]:[]};
    return {choices:[{message:{content:JSON.stringify(body)}}]};
  }});
  assert.deepEqual(stages,new Set(['extract','audit','synthesis']));
  assert.equal(result.coverage.processed,2); assert.equal(result.coverage.audit_status,'complete');
  const [c] = result.people[1].candidates; assert.equal(c.quote,quote); assert.equal(c.evidence[0].id,5);
  assert.match(result.markdown,/手冲咖啡/); assert.doesNotMatch(result.markdown,/捏造引文/);
  const options = {occasion:'生日',budget:100};
  assert.deepEqual(recommendFromModel(result,1,options).ideas,[]);
  assert.ok(recommendFromModel(result,1,{...options,selectedIndices:[c.index]}).ideas.length);
  assert.throws(()=>recommendFromModel(result,0,{...options,selectedIndices:[c.index]}));
});

test('identity, transport errors and abort never publish a success report', async () => {
  const request = async () => {throw new Error('transport unavailable')};
  await assert.rejects(analyzeWithModel(sample,{peer:'different',request}),/账号/);
  await assert.rejects(analyzeWithModel(sample,{request}),/transport unavailable/);
  const ctl = new AbortController();
  await assert.rejects(analyzeWithModel(sample,{signal:ctl.signal,request:async()=>{ctl.abort();return {claims:[]}}}),{name:'AbortError'});
});
