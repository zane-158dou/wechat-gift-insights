#!/usr/bin/env node
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createApp} from '../hosted/server.mjs';
import {generateStructuredProfiles,PROFILE_SCHEMA_VERSION,PROFILE_PROMPT_VERSION,PROFILE_SYSTEM,PROFILE_AUDIT_SYSTEM} from '../hosted/public/structured-profiles.mjs';
import {structuredGold} from './fixtures/structured-gold.v1.mjs';
import {reportClaims,scoreStructuredCase,summarizeStructuredScores} from './structured-scorer.mjs';

const origin='https://structured-eval.invalid';
const defaults={deepseek:'deepseek-flash',qwen:'qwen-plus',openai:'gpt-4.1-mini'};
const terminal=new Set(['MODEL_AUTH','MODEL_CONFIG','MODEL_QUOTA','MODEL_TEAM_DAILY_QUOTA','EVAL_REQUEST_BUDGET','EVAL_KEY_MISSING']);
const safeCode=value=>typeof value==='string'&&/^(?:MODEL|EVAL)_[A-Z_]{1,64}$/.test(value)?value:'EVAL_FAILED';
const completion=value=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}],usage:{prompt_tokens:0,completion_tokens:0,total_tokens:0}});

export function contractProvider(getFixture,stages=[]){
  return async(_url,init)=>{
    const payload=JSON.parse(init.body),system=payload.messages[0].content;
    if(![PROFILE_SYSTEM,PROFILE_AUDIT_SYSTEM].includes(system)){stages.push('check');return completion({ok:true});}
    const input=JSON.parse(payload.messages[1].content),fixture=getFixture();stages.push(input.phase);
    if(input.phase==='audit')return completion({verdicts:input.claims.map(c=>({claim_id:c.claim_id,statement_actor:c.side,evidence_actor:c.side,statement_target:c.subject_side,evidence_target:c.subject_side,
      verdict:fixture.annotations.semantic_rejections.includes(c.statement)?'contradicted':'supported',
      reason:fixture.annotations.semantic_rejections.includes(c.statement)?'人工金标：此候选误读否定、转述、条件或玩笑。':'人工金标：主体、类别、时间状态和所引用的原文相符。'}))});
    if(input.phase==='synthesis')return completion({claims:[]});
    const ids=new Set(input.rows.map(r=>r.id));
    return completion({claims:fixture.annotations.claims.filter(c=>c.evidence.every(e=>ids.has(e.id)))});
  };
}

/** Runs the active browser pipeline through the actual server validation and audit routes. */
export async function runStructuredEvaluation({mode='contract',provider='deepseek',model=defaults[provider],apiKey='',cases=structuredGold.cases,fetchImpl,maxProviderRequests=40}={}){
  if(!['contract','model'].includes(mode)||!Object.hasOwn(defaults,provider))throw new TypeError('Unsupported evaluation mode or provider.');
  let activeFixture=cases[0],providerRequests=0;
  const stages=[],injected=Boolean(fetchImpl);
  const upstream=mode==='contract'?contractProvider(()=>activeFixture,stages):fetchImpl||((...args)=>globalThis.fetch(...args));
  const app=createApp({fetchImpl:async(...args)=>{providerRequests++;return upstream(...args);}});
  const credentials={tier:'pro',provider,model,api_key:mode==='contract'?'fictional-contract-key':apiKey,consent:true,remote_consent:true};
  const result={evaluation_schema:'shili-structured-eval/v1',dataset_id:structuredGold.dataset_id,synthetic_only:true,mode,provider,model,
    pipeline:'generateStructuredProfiles + createApp + report-profile + report-profile-audit',profile_schema:PROFILE_SCHEMA_VERSION,prompt_version:PROFILE_PROMPT_VERSION,
    transport:mode==='contract'?'hand_authored_provider_fixture':injected?'injected_test_transport':'official_provider_via_server',
    model_quality_measured:false,evaluation_complete:false,cases_selected:cases.length,cases_completed:0,provider_requests:0,
    metric_scope:'Exact normalized gift labels and listed aliases, correct person and quoted source IDs, forbidden-claim and personality limits. Narrow rubric only; not general semantic accuracy.',
    limitations:structuredGold.limitations,results:[]};
  const route=async(endpoint,input={},signal)=>{
    if(providerRequests>=maxProviderRequests)throw Object.assign(new Error('Evaluation request budget reached.'),{code:'EVAL_REQUEST_BUDGET',retryable:false});
    const response=await app.fetch(new Request(origin+endpoint,{method:'POST',signal,headers:{origin,'content-type':'application/json','x-wgi-request':'1'},body:JSON.stringify({...input,...credentials})}),{});
    const body=await response.json();
    if(!response.ok)throw Object.assign(new Error('Evaluation provider step failed.'),{code:safeCode(body.code),status:response.status,rule:body.rule,retryable:body.retryable===true,retry_after_seconds:body.retry_after_seconds});
    return body;
  };
  if(mode==='model'&&!apiKey){result.blocked={code:'EVAL_KEY_MISSING',phase:'preflight'};result.metrics=summarizeStructuredScores([]);return result;}
  try{
    await route('/api/models/check');
    result.preflight={passed:true};
  }catch(error){
    result.blocked={code:safeCode(error.code),phase:'preflight'};
    result.provider_requests=providerRequests;result.metrics=summarizeStructuredScores([]);return result;
  }
  const scores=[];
  for(const fixture of cases){
    activeFixture=fixture;
    const validation_failures=[];
    const parsed={names:fixture.names,rows:fixture.rows,counts:[0,1].map(side=>fixture.rows.filter(r=>r.side===side).length),total:fixture.rows.length,omitted:0};
    try{
      const report=await generateStructuredProfiles(parsed,{mode:'custom',consent:true,scope:'full',concurrency:1,provider,model,api_key:credentials.api_key,
        onValidationFailure:failure=>validation_failures.push(failure),
        request:(input,{signal}={})=>route('/api/models/report-profile',input,signal),
        auditRequest:(input,{signal}={})=>route('/api/models/report-profile-audit',input,signal)});
      const score=scoreStructuredCase(fixture,report);scores.push(score);
      // Only include label diagnostics for the built-in fictional cases that miss the rubric.
      const scoredLabels=!score.passed && structuredGold.cases.includes(fixture)
        ? reportClaims(report).filter(c=>['like','want','owns','avoid','gift_style'].includes(c.category))
            .map(c=>({side:c.side,category:c.category,label:c.gift_label||c.object?.name||'',status:c.status,evidence_ids:c.evidence.map(e=>e.id)}))
        : undefined;
      result.results.push({id:fixture.id,title:fixture.title,status:'completed',validation_failures,score,scored_labels:scoredLabels,coverage:report.coverage,usage:report.usage});
      result.cases_completed++;
    }catch(error){
      const code=safeCode(error.code);
      result.results.push({id:fixture.id,title:fixture.title,status:'failed',error:{code,phase:error.profilePhase,rule:error.rule},validation_failures,partial_coverage:error.partialReport?.coverage??null});
      if(terminal.has(code)||error.retryable===false){result.blocked={code,phase:'analysis'};break;}
    }
  }
  result.provider_requests=providerRequests;
  result.metrics=summarizeStructuredScores(scores);
  result.evaluation_complete=result.cases_completed===cases.length;
  result.model_quality_measured=mode==='model'&&!injected&&result.cases_completed>0;
  if(mode==='contract')result.contract_stages={extract:stages.filter(s=>s==='extract').length,audit:stages.filter(s=>s==='audit').length,synthesis:stages.filter(s=>s==='synthesis').length};
  return result;
}

export function parseEvaluationArgs(args){
  const options={mode:'contract',provider:'deepseek',limit:structuredGold.cases.length,strict:false,keyStdin:false};
  for(let i=0;i<args.length;i++){
    const arg=args[i];
    if(arg==='--strict')options.strict=true;
    else if(arg==='--key-stdin')options.keyStdin=true;
    else if(['--mode','--provider','--model','--limit','--output'].includes(arg)){
      const value=args[++i];if(!value)throw new Error('An evaluation option is missing its value.');
      options[arg.slice(2)]=value;
    }else throw new Error('Unsupported evaluation option. API keys must use environment variables or --key-stdin.');
  }
  if(!['contract','model'].includes(options.mode)||!Object.hasOwn(defaults,options.provider))throw new Error('Unsupported evaluation mode or provider.');
  if(!/^\d+$/.test(String(options.limit))||Number(options.limit)<1||Number(options.limit)>structuredGold.cases.length)throw new Error('Limit must be between 1 and '+structuredGold.cases.length+'.');
  options.limit=Number(options.limit);options.model??=defaults[options.provider];
  if(!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/.test(options.model))throw new Error('Invalid model name.');
  return options;
}
export async function readHiddenKey(stream=process.stdin){
  return new Promise((resolve,reject)=>{
    let text='';const tty=Boolean(stream.isTTY);
    const finish=(error)=>{
      stream.off('data',data);stream.off('end',end);stream.off('error',failed);
      if(tty)stream.setRawMode(false);stream.pause();
      error?reject(error):resolve(text.trim());
    };
    const data=chunk=>{text+=chunk;if(text.includes('\u0003'))finish(new Error('Credential entry cancelled.'));else if(text.length>1024)finish(new Error('Credential input is too long.'));else if(/[\r\n]/.test(text))finish();};
    const end=()=>finish(),failed=()=>finish(new Error('Unable to read credential input.'));
    if(tty){stream.setRawMode(true);process.stderr.write('Ready for API key on hidden stdin.\n');}
    stream.setEncoding('utf8');stream.on('data',data);stream.once('end',end);stream.once('error',failed);stream.resume();
  });
}
async function main(){
  const options=parseEvaluationArgs(process.argv.slice(2));
  const envName={deepseek:'DEEPSEEK_API_KEY',qwen:'DASHSCOPE_API_KEY',openai:'OPENAI_API_KEY'}[options.provider];
  let apiKey=options.mode==='model'?(options.keyStdin?await readHiddenKey():process.env.SHILI_MODEL_API_KEY||process.env[envName]||''):'';
  const result=await runStructuredEvaluation({...options,apiKey,cases:structuredGold.cases.slice(0,options.limit)});
  let output=JSON.stringify(result,null,2)+'\n';
  if(apiKey)output=output.split(apiKey).join('[redacted]');apiKey='';
  if(options.output)await writeFile(path.resolve(options.output),output,{encoding:'utf8',mode:0o600});
  process.stdout.write(output);
  if(result.blocked||!result.evaluation_complete)process.exitCode=2;
  else if(options.strict&&result.metrics.cases_passed!==result.cases_completed)process.exitCode=1;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  main().catch(()=>{console.error('Evaluation did not complete. Check the documented options and local file permissions. No credentials were written to diagnostics.');process.exitCode=2;});
}
