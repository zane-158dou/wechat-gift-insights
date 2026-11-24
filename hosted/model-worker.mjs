import {MLCEngine,prebuiltAppConfig} from '@mlc-ai/web-llm';
import {schemaForTask,hasModelResultShape} from './model-json-schemas.mjs';
// Small, allowlisted records; never cache chat or trust a model name from chat text.
const allowed=['Qwen2.5-0.5B-Instruct-q4f16_1-MLC','Qwen2.5-0.5B-Instruct-q4f32_1-MLC'];
const CONTEXT_TOKENS=4096,MAX_OUTPUT_CHARS=32_768;
let engine=null,modelId=null,busy=false,grammarAvailable=true,operation=0;
const fail=(message,code,phase='generating',retryable=true)=>Object.assign(new Error(message),{code,phase,retryable});
const grammarFailure=error=>/(grammar\s*matcher|grammar\s*compiler|xgrammar|json\s*schema|std::string)/i.test(String(error?.message||error));
const compactInstruction=task=>task==='preflight'?'只输出JSON：{"kind":"want","label":"杯子"}。不添加任何说明。':task==='events'
  ?'最多2个最重要的核心事件，优先保留明确愿望、已有物品、禁忌和送礼方式，不用单个标签合并不同事实。只用真实原话；label≤20字，context和behavior≤25字，quote≤70字；未知字段填空字符串。不要重复证据或猜测原因。只输出完整JSON。'
  :task==='synthesis'?'每类最多1项，文字各不超过25字，引用只保留必要的真实消息编号。证据不足的数组留空；只输出完整JSON。'
  :'最多4条清晰线索，label不超过16字，quote只保留足以证明结论的连续原文短句。只输出完整JSON。';

function messagesForTask(messages,task){
  if(!Array.isArray(messages)||!messages.length||messages.length>8||messages.some(m=>!m||!['system','user','assistant'].includes(m.role)||typeof m.content!=='string'))throw fail('模型输入格式无效，请重新开始分析。','MODEL_INPUT_INVALID','preparing',false);
  if(messages.reduce((sum,m)=>sum+m.content.length,0)>12000)throw fail('此片段超出免费模型的容量，可以拆成更短片段继续。','MODEL_INPUT_TOO_LARGE','tokenizing');
  const copy=messages.map(m=>({role:m.role,content:m.content})),extra=compactInstruction(task);
  if(copy[0].role==='system')copy[0].content+='\n'+extra;
  else copy.unshift({role:'system',content:extra});
  return copy;
}

// Ask the small device model to point at a line. Only the application can
// supply the citation and speaker associated with that line.
function deviceEventTask(messages){
  const input=JSON.parse(messages.find(m=>m.role==='user').content);
  if(!Array.isArray(input.messages))throw fail('片段消息格式无效。','MODEL_INPUT_INVALID','preparing',false);
  const lines=[];
  for(const message of input.messages){
    for(const sentence of message.text.match(/[^。！？!?\n]+[。！？!?]?/gu)||[]){
      // A standalone question supplies context, never evidence of the asker's own wish.
      const question=/[？?]$/u.test(sentence.trim())&&!/[，,；;]/u.test(sentence);
      for(const chunk of sentence.match(/[\s\S]{1,70}/gu)||[]){
        if(chunk.trim())lines.push({id:message.id,role:message.role,quote:chunk.trim(),contextOnly:question||Boolean(message.context_only)});
      }
    }
  }
  const system='你是中文聊天标注员。逐行读双人聊天，只标本人想要(want)、喜欢(like)、不喜欢(avoid)、已经有(owns)的东西或送礼方式(style)、经历(experience)。line 填原句行号，label 从该句逐字复制具体物品名或行为。明确表达填 explicit，推测填 inferred，过往填 historical。忽略提问、转述、玩笑和仅供参考的行。最多4项，无证据填空数组。示例：第2行「我想买保温杯。」输出 {"events":[{"line":2,"kind":"want","label":"保温杯","stance":"explicit"}]}。只输出 JSON。';
  const numbered=lines.map((line,i)=>JSON.stringify([i+1,line.role,line.quote,...(line.contextOnly?['仅供参考']:[])])).join('\n');
  const schema=JSON.parse(schemaForTask('events'));
  const base=schema.properties.events.items.properties;
  const eligible=lines.flatMap((line,i)=>line.contextOnly?[]:[i+1]);
  schema.properties.events.items={type:'object',properties:{line:eligible.length?{type:'integer',enum:eligible}:{type:'integer'},kind:base.kind,label:base.label,stance:base.stance},required:['line','kind','label','stance'],additionalProperties:false};
  return {lines,schema:JSON.stringify(schema),messages:[{role:'system',content:system},{role:'user',content:numbered||'没有可读取的句子。'}]};
}
function expandDeviceEvent(event,lines){
  if(!Number.isInteger(event?.line)||event.line<1)return null;
  const line=lines[event.line-1];
  if(!line||line.contextOnly||typeof event.label!=='string'||!event.label.trim()||!line.quote.includes(event.label))return null;
  return {role:line.role,kind:event.kind,label:event.label,stance:event.stance,context:'',behavior:'',outcome:'',
    evidence:[{message_id:line.id,quote:line.quote}],counter_evidence:[]};
}

async function complete(payload,epoch,id){
  const task=payload.task||'extract',started=Date.now();
  let maxTokens=payload.max_tokens??(task==='preflight'?128:task==='events'||task==='synthesis'?768:320),preflightExpanded=false;
  if(!Number.isInteger(maxTokens)||maxTokens<1||maxTokens>900)throw fail('模型输出长度参数无效。','MODEL_INPUT_INVALID','preparing',false);
  const original=messagesForTask(payload.messages,task);
  const deviceTask=task==='events'?deviceEventTask(original):null;
  const messages=deviceTask?.messages||original,schema=deviceTask?.schema||schemaForTask(task);
  let generatedChars=0,firstTokenMs=null,usage=null,generationAttempt=1;
  const progress=(phase,extra={})=>{if(epoch===operation)postMessage({id,type:'generation-progress',progress:{phase,elapsed_ms:Date.now()-started,generation_attempt:generationAttempt,generated_chars:generatedChars,...extra}});};
  const checkCancelled=()=>{if(epoch!==operation)throw fail('分析已取消。','MODEL_CANCELLED','cancelled',false);};
  checkCancelled();progress('tokenizing');
  // Chinese characters are not tokens: measure with the actual model tokenizer,
  // reserve template delimiters and output, and never silently drop message text.
  let inputTokens=128+messages.length*16;
  for(const message of messages){inputTokens+=(await engine.tokenize(message.content,modelId)).length;checkCancelled();}
  for(let attempt=0;attempt<3;attempt++){
    checkCancelled();
    if(inputTokens+maxTokens>CONTEXT_TOKENS)throw fail('此片段超出免费模型的上下文容量。已保留其他结果，可以拆成更短片段继续。','MODEL_INPUT_TOO_LARGE','tokenizing');
    generationAttempt=attempt+1;generatedChars=0;usage=null;
    progress(attempt?'retrying':'prefill',{input_tokens:inputTokens});
    await engine.resetChat(false,modelId);checkCancelled();
    const base={model:modelId,messages,temperature:0,max_tokens:maxTokens,stream:true,stream_options:{include_usage:true}};
    let content='',finishReason=null;
    try{
      // WebLLM 0.2.89 XGrammar requires a serialized JSON Schema string.
      const chunks=await engine.chat.completions.create(grammarAvailable?{...base,response_format:{type:'json_object',schema}}:base);
      checkCancelled();
      const consume=chunk=>{
        checkCancelled();
        const choice=chunk?.choices?.[0],delta=choice?.delta?.content??choice?.message?.content;
        if(typeof delta==='string'&&delta.length){
          if(firstTokenMs===null)firstTokenMs=Date.now()-started;
          content+=delta;generatedChars=content.length;
          if(generatedChars>MAX_OUTPUT_CHARS)throw fail('模型返回内容超出单段容量，请拆分当前片段继续。','MODEL_OUTPUT_TRUNCATED');
          // Send counts, not model text or source chat. Partial JSON is never a report.
          progress('generating',{first_token_ms:firstTokenMs});
        }
        if(choice?.finish_reason)finishReason=choice.finish_reason;
        if(chunk?.usage){usage=chunk.usage;progress('generating',{...(Number.isFinite(usage.completion_tokens)?{completion_tokens:usage.completion_tokens}:{}),...(Number.isFinite(usage.prompt_tokens)?{input_tokens:usage.prompt_tokens}:{}),first_token_ms:firstTokenMs});}
      };
      if(chunks?.[Symbol.asyncIterator])for await(const chunk of chunks)consume(chunk);
      else consume(chunks); // Defensive compatibility with SDKs returning a complete response.
    }catch(error){
      checkCancelled();
      // Retry only an unavailable grammar, once. Repeating a long bad generation
      // hides the failure for minutes; the caller can instead split this segment.
      if(attempt<2&&grammarAvailable&&!content&&grammarFailure(error)){grammarAvailable=false;progress('retrying',{reason:'grammar_unavailable'});continue;}
      throw error;
    }
    checkCancelled();progress('validating');
    if(finishReason==='length'){
      // The synthetic preflight must not fail simply because its small initial
      // output allowance was exhausted. Retry ONCE with a bounded budget.
      if(task==='preflight'&&!preflightExpanded&&attempt<2){
        preflightExpanded=true;maxTokens=256;
        progress('retrying',{reason:'preflight_output_budget',max_tokens:maxTokens});continue;
      }
      throw task==='preflight'
        ? fail('免费模型短任务预检连续输出被截断。尚未分析你的聊天；请使用免费基础报告，或选择支持稳定结构化输出的云端模型。','MODEL_PREFLIGHT_FAILED','preflight',false)
        : fail('本段输出未完整生成。已保留之前的结果，可以拆分本段继续。','MODEL_OUTPUT_TRUNCATED');
    }
    if(finishReason==='abort')throw fail('分析已取消。','MODEL_CANCELLED','cancelled',false);
    if(finishReason==='content_filter')throw fail('模型未完成此片段。已保留其他结果，可以移除无关内容后重试。','MODEL_OUTPUT_INVALID','validating');
    if(finishReason!=='stop')throw fail('本段模型输出连接未正常结束。已保留其他结果，可以重试或拆分本段。','MODEL_STREAM_INTERRUPTED','generating');
    if(!content.trim())throw fail('本段返回空结果。已保留之前的结果，可以重试或拆分本段。','MODEL_OUTPUT_INVALID','validating');
    const text=content.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
    let result;
    try{result=JSON.parse(text);}catch{throw fail('本段未返回完整的结构化结果。已保留之前的结果，可以拆分本段继续。','MODEL_OUTPUT_INVALID','validating');}
    if(!hasModelResultShape(task,result))throw fail(task==='preflight'?'免费模型没有通过短任务预检，聊天尚未交给模型。':'模型结果格式不符合此阶段要求，可以拆分本段继续。',task==='preflight'?'MODEL_PREFLIGHT_FAILED':'MODEL_OUTPUT_INVALID','validating');
    if(task==='preflight')return {ok:true,scope:'synthetic-wish-json',elapsed_ms:Date.now()-started,first_token_ms:firstTokenMs,completion_tokens:Number.isFinite(usage?.completion_tokens)?usage.completion_tokens:null,decode_tokens_per_s:Number.isFinite(usage?.extra?.decode_tokens_per_s)?usage.extra.decode_tokens_per_s:null};
    if(deviceTask){
      const events=deviceTask.lines.some(line=>!line.contextOnly)?result.events.map(event=>expandDeviceEvent(event,deviceTask.lines)):[];
      return JSON.stringify({events});
    }
    return text;
  }
  throw fail('模型未完成此片段，可以重试或拆分本段继续。','MODEL_OUTPUT_INVALID');
}

self.onmessage=async({data})=>{
  const {id,type,payload={}}=data||{};
  if(type==='interrupt'){operation++;try{await engine?.interruptGenerate();}catch{}return;}
  if(busy){postMessage({id,error:'模型正在处理上一段聊天，请稍后重试。',code:'MODEL_BUSY',phase:'queued',retryable:true});return;}
  busy=true;const epoch=++operation;
  try{
    if(type==='init'){
      if(!allowed.includes(payload.model))throw fail('不支持此默认模型。','MODEL_INPUT_INVALID','initializing',false);
      if(engine)await engine.unload();
      modelId=payload.model;grammarAvailable=true;
      engine=new MLCEngine({appConfig:{...prebuiltAppConfig,model_list:prebuiltAppConfig.model_list.filter(m=>allowed.includes(m.model_id))},initProgressCallback:progress=>postMessage({type:'progress',progress}),logLevel:'ERROR'});
      await engine.reload(modelId,{context_window_size:CONTEXT_TOKENS});
      if(epoch!==operation)throw fail('分析已取消。','MODEL_CANCELLED','cancelled',false);
      postMessage({id,result:{model:modelId}});return;
    }
    if(type==='complete'||type==='preflight'){
      if(!engine)throw fail('模型尚未初始化，请重试。','MODEL_UNAVAILABLE','initializing');
      const request=type==='preflight'?{task:'preflight',max_tokens:128,messages:[{role:'system',content:'阅读虚构测试句子，返回代表愿望的JSON对象。只写kind和label，不要解释。'},{role:'user',content:'虚构测试：我想买杯子。'}]}:payload;
      postMessage({id,result:await complete(request,epoch,id)});return;
    }
    throw fail('未知模型操作。','MODEL_INPUT_INVALID','preparing',false);
  }catch(error){
    const detail=String(error?.message||error),deviceFailure=/(device.*lost|out of memory|gpu.*memory|failed to request.*device|WebGPU.*not|memory allocation)/i.test(detail);
    const code=error?.code||(type==='init'||deviceFailure?'MODEL_UNAVAILABLE':'MODEL_FAILED');
    const message=error?.code?detail:type==='init'?'免费模型下载或初始化失败。请检查网络后重试，或先使用免费基础分析。':deviceFailure?'设备暂时无法继续运行免费模型。已完成片段会保留，可以重新启动模型继续。':'免费模型没有完成此片段。已保留其他结果，可以拆分当前片段或重试。';
    postMessage({id,error:message.slice(0,800),code,phase:error?.phase||(type==='init'?'initializing':type==='preflight'?'preflight':'generating'),retryable:error?.retryable!==false});
  }finally{busy=false;}
};
