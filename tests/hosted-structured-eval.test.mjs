import test from 'node:test';
import assert from 'node:assert/strict';
import {runStructuredEvaluation,contractProvider,parseEvaluationArgs} from '../eval/structured-run.mjs';
import {structuredGold} from '../eval/fixtures/structured-gold.v1.mjs';
import {scoreStructuredCase,normalizeLabel} from '../eval/structured-scorer.mjs';
import {profileOutput,profileInput} from '../hosted/public/structured-profiles.mjs';

test('contract evaluation traverses extraction, server validation, semantic audit and synthesis without claiming model quality',async()=>{
  const result=await runStructuredEvaluation();
  assert.equal(result.model_quality_measured,false);assert.equal(result.evaluation_complete,true);
  assert.equal(result.cases_completed,8);assert.equal(result.metrics.cases_passed,8);
  assert.equal(result.contract_stages.extract,8);assert.equal(result.contract_stages.audit,8);
  assert.ok(result.contract_stages.synthesis>=8);
  assert.equal(result.results.reduce((n,c)=>n+c.coverage.rejected_by_audit,0),4);
  assert.doesNotMatch(JSON.stringify(result),/fictional-contract-key/);
});

test('real-mode preflight authentication failure stops before any chat case and redacts upstream text',async()=>{
  const key='synthetic-auth-secret';let calls=0;
  const result=await runStructuredEvaluation({mode:'model',apiKey:key,fetchImpl:async(_url,init)=>{
    calls++;assert.equal(new Headers(init.headers).get('authorization'),'Bearer '+key);
    return Response.json({error:{message:'sensitive upstream detail '+key}},{status:401});
  }});
  assert.equal(calls,1);assert.equal(result.cases_completed,0);assert.equal(result.model_quality_measured,false);
  assert.equal(result.evaluation_complete,false);assert.deepEqual(result.blocked,{code:'MODEL_AUTH',phase:'preflight'});
  assert.equal(result.metrics.exact_alias_precision,null);
  assert.doesNotMatch(JSON.stringify(result),/synthetic-auth-secret|sensitive upstream detail/);
});

test('injected model transport remains labeled as a test even when requests succeed',async()=>{
  const fixture=structuredGold.cases[0];
  const result=await runStructuredEvaluation({mode:'model',apiKey:'fixture-only-key',cases:[fixture],fetchImpl:contractProvider(()=>fixture)});
  assert.equal(result.cases_completed,1);assert.equal(result.model_quality_measured,false);
  assert.equal(result.transport,'injected_test_transport');assert.equal(result.metrics.cases_passed,1);
});

test('scorer requires full labels, correct people and source IDs, and catches forbidden claims',()=>{
  const fixture=structuredGold.cases[0];
  const claims=profileOutput({claims:fixture.annotations.claims},profileInput({names:fixture.names,rows:fixture.rows})).claims;
  const report={profiles:[{side:0,claims:claims.filter(c=>c.side===0)},{side:1,claims:claims.filter(c=>c.side===1)}]};
  assert.equal(scoreStructuredCase(fixture,report).passed,true);
  report.profiles[1].claims[0].gift_label='便携磨豆机套装和其他未提及的物品';
  let score=scoreStructuredCase(fixture,report);assert.equal(score.required_matched,2);assert.ok(score.exact_alias_precision<1);
  report.profiles[1].claims[0]={...claims[1],gift_label:'便携磨豆机',side:0};
  score=scoreStructuredCase(fixture,report);assert.equal(score.wrong_side_predictions,1);assert.ok(score.provenance_errors>0);
  assert.equal(normalizeLabel(' ＡＢＣ，手冲壶！ '),'abc手冲壶');
  const negative=structuredGold.cases[1];
  const bad=profileOutput({claims:negative.annotations.claims},profileInput({names:negative.names,rows:negative.rows})).claims;
  assert.equal(scoreStructuredCase(negative,{profiles:[{claims:bad}]}).forbidden_hits,1);
});

test('evaluation flags reject credential arguments, missing keys fail locally with no provider call',async()=>{
  assert.throws(()=>parseEvaluationArgs(['--api-key','never-allowed']));
  assert.throws(()=>parseEvaluationArgs(['--limit','999']));
  let calls=0;const result=await runStructuredEvaluation({mode:'model',fetchImpl:async()=>{calls++;throw Error();}});
  assert.equal(calls,0);assert.equal(result.blocked.code,'EVAL_KEY_MISSING');assert.equal(result.cases_completed,0);
});

test('a missing audit actor produces a targeted retry and an attributable diagnostic',async()=>{
  const fixture=structuredGold.cases[1];
  const replay=contractProvider(()=>fixture);
  const auditPrompts=[];
  const fetchImpl=async(url,init)=>{
    const payload=JSON.parse(init.body);
    if(!payload.messages[1].content.startsWith('{'))return replay(url,init);
    const input=JSON.parse(payload.messages[1].content);
    if(input.phase!=='audit')return replay(url,init);
    auditPrompts.push(payload.messages[0].content);
    const verdicts=input.claims.map(c=>({
      claim_id:c.claim_id,verdict:'supported',reason:'已核对原话。',
      evidence_actor:c.side,...(auditPrompts.length>1 && {statement_actor:c.side})
    }));
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({verdicts})}}]});
  };
  const result=await runStructuredEvaluation({mode:'model',apiKey:'fictional-test-key',cases:[fixture],fetchImpl});
  assert.equal(result.cases_completed,1);
  assert.equal(auditPrompts.length,2);
  assert.match(auditPrompts[1],/上次输出缺少必填字段 statement_actor/);
  assert.deepEqual(result.results[0].validation_failures,[{phase:'audit',rule:'missing_statement_actor',attempt:1}]);
});
