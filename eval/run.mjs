#!/usr/bin/env node
import {readFile,writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {AnalysisSession} from '../hosted/core.mjs';
import {hasModelResultShape} from '../hosted/model-json-schemas.mjs';
import {scoreCase,summarize} from './scorer.mjs';

export const DEFAULT_DATASET=new URL('./fixtures/gift-gold.v2.json',import.meta.url);
export const EVAL_PROFILES=Object.freeze({browser:Object.freeze({max_chars:1800,max_messages:8,event_tokens:768,synthesis_chars:2600,synthesis_tokens:768}),cloud:Object.freeze({max_chars:5000,max_messages:24,event_tokens:1400,synthesis_chars:16000,synthesis_tokens:1800})});
const profileSettings=profile=>{if(!EVAL_PROFILES[profile])throw new Error('Profile must be browser or cloud');return EVAL_PROFILES[profile];};
const selectionSettings=selection=>{if(!['all','priority'].includes(selection))throw new Error('Selection must be priority or all');return {selection,max_batches:selection==='all'?131072:12};};
export async function loadDataset(path=DEFAULT_DATASET){
 const dataset=JSON.parse(await readFile(path,'utf8'));
 if(dataset.synthetic_only!==true||!Array.isArray(dataset.cases))throw new Error('Evaluation accepts an explicitly synthetic gold dataset only.');
 return dataset;
}
function rows(fixture){return fixture.messages.map(m=>({sender:m.role==='self'?'我':'对方',is_self:m.role==='self',timestamp:m.timestamp,text:m.text}));}
export async function runCase(fixture,{mode='rules',prediction=null,complete=null,profile='browser',selection='priority'}={}){
 const settings=profileSettings(profile),plan=selectionSettings(selection);
 const session=new AnalysisSession();
 await session.dispatch('inspect',{format:'json',text:JSON.stringify(rows(fixture))});
 await session.dispatch('import',{self_name:'我',partner_name:'对方'});
 await session.dispatch('analyze');
 const outputs=[];let synthesisOutput=null;
 if(mode!=='rules'){
  if(mode==='predictions'&&!prediction)throw new Error(`Missing external prediction for case ${fixture.id}`);
  let cursor=0;
  while(true){
   const packet=await session.dispatch('next-model-batch',{pipeline:'events-v2',...plan,cursor,max_chars:settings.max_chars,max_messages:settings.max_messages});
   if(packet.done)break;
   if(packet.pipeline!=='events-v2'&&!packet.chat_messages?.some(m=>m.content.includes('events')))throw new Error('The events-v2 engine is not available; do not label legacy observations as semantic events.');
   let data;
   if(mode==='gold-replay')data={events:fixture.annotations.events};
   else if(mode==='predictions')data={events:prediction.events};
   else data=await complete(packet.chat_messages,{case_id:fixture.id,batch_id:packet.batch_id,task:'events',max_tokens:settings.event_tokens});
   if(!data||!Array.isArray(data.events))throw new Error(`${fixture.id}: model output must include an events array`);
   const allowed=new Set(packet.messages.map(m=>m.id??m.message_id));
   const primary=new Set(packet.messages.filter(m=>!m.context_only).map(m=>m.id??m.message_id));
   // A per-session model cannot cite another session that was not in its prompt.
   // Replay only local references; cross-session contradictions must be restored
   // by the actual aggregation engine, rather than smuggled in from gold.
   const sourceIds=new Set(fixture.messages.map(m=>m.id));
   const events=mode==='model'?data.events:data.events.filter(e=>Array.isArray(e.evidence)&&e.evidence.every(ref=>allowed.has(ref.message_id))&&e.evidence.some(ref=>primary.has(ref.message_id))||cursor===0&&(!Array.isArray(e.evidence)||e.evidence.some(ref=>!sourceIds.has(ref.message_id)))).map(e=>({...e,counter_evidence:Array.isArray(e.counter_evidence)?e.counter_evidence.filter(ref=>allowed.has(ref.message_id)||!sourceIds.has(ref.message_id)):[]}));
   if(!hasModelResultShape('events',{events}))throw new Error(`${fixture.id}: event output does not satisfy the site's task shape`);
   const applied=await session.dispatch('apply-model-observations',{batch_id:packet.batch_id,events});
   outputs.push({batch_id:packet.batch_id,events:data.events,applied_events:events,accepted:applied.accepted,rejected:applied.rejected,input_chars:packet.chat_messages.reduce((n,m)=>n+m.content.length,0),primary_messages:primary.size});
   if(applied.failed){const error=new Error(`${fixture.id}: event validation failed; rule fallback is not a successful model evaluation`);error.evaluationOutputs=outputs;throw error;}
   cursor=packet.next_cursor;
  }
  await session.dispatch('finalize-model',{model_name:mode==='gold-replay'?'人工金标准事件（非模型）':prediction?.model??'evaluation-model',provider:mode});
  const synthesis=mode==='gold-replay'?fixture.annotations.synthesis:prediction?.synthesis;
  if(mode==='model'||synthesis){
   for(const role of ['self','partner']){
    const packet=await session.dispatch('prepare-synthesis',{role,max_chars:settings.synthesis_chars});
    if(!packet.available)continue;
    const data=mode==='model'?await complete(packet.chat_messages,{case_id:fixture.id,task:'synthesis',role,max_tokens:settings.synthesis_tokens}):synthesis;
    if(!hasModelResultShape('synthesis',data))throw new Error(`${fixture.id}: synthesis output does not satisfy the site's task shape`);
    await session.dispatch('apply-synthesis',data);
    synthesisOutput??={profiles:{}};if(data?.profiles?.[role])synthesisOutput.profiles[role]=data.profiles[role];
   }
  }
 }
 const result=await session.dispatch('recommend',{gift:fixture.gift,catalog:fixture.catalog??[]});
 await session.dispatch('clear');
 return {...result,outputs,synthesis:synthesisOutput};
}
export async function runSuite({dataset,mode='rules',predictions=[],complete=null,model=null,profile='browser',selection='priority'}={}){
 const settings=profileSettings(profile),plan=selectionSettings(selection);
 const application_version=JSON.parse(await readFile(new URL('../hosted/package.json',import.meta.url),'utf8')).version;
 const results=[],rawPredictions=[];
 for(const fixture of dataset.cases){
  const supplied=predictions.find(p=>p.case_id===fixture.id);
  try{
   const result=await runCase(fixture,{mode,prediction:supplied,complete,profile,selection});
   results.push(scoreCase(fixture,result));
   rawPredictions.push({case_id:fixture.id,events:result.outputs.flatMap(x=>x.applied_events),synthesis:result.synthesis,batches:result.outputs,report:result.report,gifts:result.gifts});
  }catch(error){
   const scored=scoreCase(fixture,{profiles:{},questions:[],gifts:{}});
   scored.checks.push({category:'execution',id:'completed',pass:false,detail:String(error.message)});scored.failures.push(scored.checks.at(-1));scored.passed=false;results.push(scored);
   rawPredictions.push({case_id:fixture.id,error:String(error.message),batches:error.evaluationOutputs??[]});
  }
 }
 return {...summarize(results,{mode,model,dataset_id:dataset.dataset_id}),application_version,evaluated_at:new Date().toISOString(),profile,selection:plan.selection,max_batches:plan.max_batches,task_budget:settings,execution_environment:mode==='model'?'remote-chat-completions':mode==='gold-replay'?'hand-authored-event-replay':mode==='rules'?'rules-no-model':'external-output-unverified',browser_runtime_measured:false,model_output_validation:{accepted:rawPredictions.flatMap(x=>x.batches??[]).reduce((n,b)=>n+(b.accepted??0),0),rejected:rawPredictions.flatMap(x=>x.batches??[]).reduce((n,b)=>n+(b.rejected??0),0)},predictions:rawPredictions};
}
function parseArgs(args){const options={mode:'rules',profile:'browser',selection:'priority'};for(let i=0;i<args.length;i++){const arg=args[i];if(['--mode','--profile','--selection','--predictions','--out','--dataset','--case'].includes(arg)){if(!args[i+1]||args[i+1].startsWith('--'))throw new Error(`Missing value for ${arg}`);options[arg.slice(2)]=args[++i];}else if(arg==='--strict'||arg==='--allow-network'||arg==='--help')options[arg.slice(2)]=true;else throw new Error(`Unknown argument ${arg}`);}if(options.predictions)options.mode='predictions';if(!['rules','gold-replay','predictions','model'].includes(options.mode))throw new Error('Mode must be rules, gold-replay, predictions, or model');profileSettings(options.profile);selectionSettings(options.selection);return options;}
async function boundedModelBody(response,signal){
 let reader;try{reader=response.body?.getReader();}catch{throw new Error('Model response body could not be read.');}
 if(!reader)throw new Error('Model response has no readable body.');
 const decoder=new TextDecoder('utf-8',{fatal:true}),parts=[];let bytes=0,complete=false,oversized=false;
 const cancel=()=>{void reader.cancel().catch(()=>{});};
 signal.addEventListener('abort',cancel,{once:true});
 try{
  while(true){
   if(signal.aborted)throw new Error('timeout');
   const chunk=await reader.read();
   if(signal.aborted)throw new Error('timeout');
   if(chunk.done){complete=true;break;}
   bytes+=chunk.value.byteLength;
   if(bytes>256000){oversized=true;throw new Error('limit');}
   parts.push(decoder.decode(chunk.value,{stream:true}));
  }
  parts.push(decoder.decode());return parts.join('');
 }catch{
  if(signal.aborted)throw new Error('Model response timed out before its body completed.');
  if(oversized)throw new Error('Model response exceeds the 256,000-byte evaluation size limit.');
  throw new Error('Model response body could not be read; upstream details omitted.');
 }finally{
  signal.removeEventListener('abort',cancel);if(!complete)cancel();reader.releaseLock();
 }
}
export function createModelClient({endpoint,apiKey,model,allowNetwork=false,profile='browser'}={}){
 const settings=profileSettings(profile);
 if(!allowNetwork)throw new Error('Real model evaluation requires --allow-network; only synthetic fixtures will be sent.');
 // A model served on this machine (e.g. Ollama at http://localhost:11434/v1/chat/completions)
 // may use plain HTTP and needs no key; every other endpoint must be HTTPS with a key.
 let url;try{url=new URL(endpoint);}catch{throw new Error('Set WGI_EVAL_ENDPOINT, WGI_EVAL_API_KEY and WGI_EVAL_MODEL for a real model run.');}
 const local=['localhost','127.0.0.1','[::1]'].includes(url.hostname);
 if(!model||!local&&!apiKey)throw new Error('Set WGI_EVAL_ENDPOINT, WGI_EVAL_API_KEY and WGI_EVAL_MODEL for a real model run.');
 if(url.username||url.password||url.protocol!=='https:'&&!(local&&url.protocol==='http:'))throw new Error('WGI_EVAL_ENDPOINT must be an HTTPS chat-completions endpoint (or http://localhost for a local model) without embedded credentials.');
 apiKey||='local';
 return async (messages,{task='events'}={})=>{
  const signal=AbortSignal.timeout(90000);let response;
  try{response=await fetch(url,{method:'POST',redirect:'error',headers:{'content-type':'application/json',authorization:`Bearer ${apiKey}`},body:JSON.stringify({model,messages,...(url.hostname==='api.deepseek.com'?{thinking:{type:'disabled'}}:{temperature:0.1}),max_tokens:task==='synthesis'?settings.synthesis_tokens:settings.event_tokens,response_format:{type:'json_object'}}),signal});}catch{throw new Error('Model request failed, timed out, or attempted a redirect; upstream details omitted.');}
  if(!response.ok){void response.body?.cancel().catch(()=>{});throw new Error(`Model HTTP ${response.status}; response body omitted to avoid logging secrets.`);}
  const body=await boundedModelBody(response,signal);
  let content,choice;try{choice=JSON.parse(body).choices?.[0];content=choice?.message?.content;}catch{throw new Error('Model did not return a JSON response envelope');}
  if(choice?.message?.refusal)throw new Error('Model declined the evaluation task; a refusal is not a successful output.');
  if(choice?.finish_reason!=='stop'){const reason=['length','content_filter','tool_calls','abort'].includes(choice?.finish_reason)?choice.finish_reason:choice?.finish_reason==null?'missing':'unknown';throw new Error(`Model completion did not finish successfully (finish_reason=${reason}); truncated or interrupted output is not a successful evaluation.`);}
  if(typeof content!=='string')throw new Error('Model response has no text content');
  const cleaned=content.trim().replace(/^```(?:json)?\s*/u,'').replace(/\s*```$/u,'');
  let parsed;try{parsed=JSON.parse(cleaned);}catch{throw new Error('Model output was not valid event JSON');}
  if(!hasModelResultShape(task,parsed))throw new Error('Model output did not satisfy the site task shape.');
  return parsed;
 };
}
async function main(){
 const options=parseArgs(process.argv.slice(2));
 if(options.help){console.log('Usage: node eval/run.mjs [--mode rules|gold-replay|model] [--profile browser|cloud] [--selection priority|all] [--predictions file.json] [--case id] [--out result.json] [--strict]\nReal model mode requires --allow-network and WGI_EVAL_ENDPOINT / WGI_EVAL_API_KEY / WGI_EVAL_MODEL. All cases are fictional. Browser profile matches task budgets; priority selection defaults to 12 batches, all covers the complete plan. Remote inference is not a WebLLM browser benchmark.');return;}
 const dataset=await loadDataset(options.dataset??DEFAULT_DATASET);
 if(options.case){dataset.cases=dataset.cases.filter(c=>c.id===options.case);if(!dataset.cases.length)throw new Error('Unknown case ID');}
 const file=options.predictions?JSON.parse(await readFile(options.predictions,'utf8')):null;
 if(file?.dataset_id&&file.dataset_id!==dataset.dataset_id)throw new Error('Prediction dataset ID does not match the gold dataset');
 if(file?.profile&&file.profile!==options.profile)throw new Error('Prediction profile does not match --profile; evaluate with the same task budget as the original output.');
 if(file?.selection&&file.selection!==options.selection)throw new Error('Prediction selection does not match --selection; use the original sampling policy.');
 const predictions=Array.isArray(file)?file:file?.predictions??[];
 const complete=options.mode==='model'?createModelClient({endpoint:process.env.WGI_EVAL_ENDPOINT,apiKey:process.env.WGI_EVAL_API_KEY,model:process.env.WGI_EVAL_MODEL,allowNetwork:options['allow-network'],profile:options.profile}):null;
 const result=await runSuite({dataset,mode:options.mode,predictions,complete,model:options.mode==='model'?process.env.WGI_EVAL_MODEL:null,profile:options.profile,selection:options.selection});
 if(options.out)await writeFile(options.out,JSON.stringify(result,null,2)+'\n');
 const {predictions:raw,results,...summary}=result;console.log(JSON.stringify({...summary,failures:results.filter(r=>!r.passed).map(r=>({case_id:r.case_id,failures:r.failures}))},null,2));
 if(options.strict&&result.failed_cases)process.exitCode=1;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(error=>{console.error(error.message);process.exitCode=1;});
