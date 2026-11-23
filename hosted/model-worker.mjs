import {MLCEngine,prebuiltAppConfig} from '@mlc-ai/web-llm';
import {schemaForTask} from './model-json-schemas.mjs';
// Use only the two small, explicitly selected model records. No model-name injection.
const allowed=['Qwen2.5-0.5B-Instruct-q4f16_1-MLC','Qwen2.5-0.5B-Instruct-q4f32_1-MLC'];
const CONTEXT_TOKENS=4096;
let engine=null,modelId=null,busy=false,grammarAvailable=true,operation=0;
const fail=(message,code)=>Object.assign(new Error(message),{code});
const grammarFailure=error=>/(grammar\s*matcher|grammar\s*compiler|xgrammar|json\s*schema|std::string)/i.test(String(error?.message||error));
const compactInstruction=(task,retry)=>task==='synthesis'
  ? retry?'请精简输出：每人只保留一项证据最充分的结论，其余数组留空。文字各不超过15字。只输出完整JSON，不能补造证据。':'本轮每类最多1项，文字各不超过20字，引用只保留必要的真实消息编号。证据不足的数组留空；只输出完整JSON。'
  : retry?'请精简输出：最多3条最清晰的线索，label不超过12字，quote只保留足以证明结论的连续原文短句。只输出完整JSON，不能补造证据。':'本轮最多6条最清晰的线索，label不超过16字，quote只保留足以证明结论的连续原文短句。只输出完整JSON。';

function messagesForAttempt(messages,task,retry){
  if(!Array.isArray(messages)||!messages.length||messages.length>8||messages.some(m=>!m||!['system','user','assistant'].includes(m.role)||typeof m.content!=='string'))throw fail('模型输入格式无效，请重新开始分析。','MODEL_INPUT_INVALID');
  if(messages.reduce((sum,m)=>sum+m.content.length,0)>12000)throw fail('此片段超出免费模型的容量，请使用较短的聊天片段或自定义模型。','MODEL_INPUT_TOO_LARGE');
  const copy=messages.map(m=>({role:m.role,content:m.content})),extra=compactInstruction(task,retry);
  if(copy[0].role==='system')copy[0].content+='\n'+extra;
  else copy.unshift({role:'system',content:extra});
  return copy;
}

async function complete(payload,epoch){
  const task=payload.task||'extract',schema=schemaForTask(task);
  const maxTokens=payload.max_tokens??650;
  if(!Number.isInteger(maxTokens)||maxTokens<1||maxTokens>900)throw fail('模型输出长度参数无效。','MODEL_INPUT_INVALID');
  let finalError;
  for(let attempt=0;attempt<2;attempt++){
    if(epoch!==operation)throw fail('分析已取消。','MODEL_CANCELLED');
    const messages=messagesForAttempt(payload.messages,task,attempt>0);
    // Tokenize with the loaded model rather than treating a Chinese character as a token.
    // Reserve template/role delimiters as well as the complete output budget; never silently trim chat.
    let inputTokens=128+messages.length*16;
    for(const message of messages)inputTokens+=(await engine.tokenize(message.content,modelId)).length;
    if(inputTokens+maxTokens>CONTEXT_TOKENS)throw fail('此片段超出免费模型的上下文容量。已保留其他结果；可以用较短片段或自定义模型重试。','MODEL_INPUT_TOO_LARGE');
    if(epoch!==operation)throw fail('分析已取消。','MODEL_CANCELLED');
    await engine.resetChat(false,modelId);
    const base={model:modelId,messages,temperature:0.1,max_tokens:maxTokens,stream:false};
    let response;
    try{
      // WebLLM 0.2.89 sends schema directly to XGrammar; it must be a JSON string.
      response=await engine.chat.completions.create(grammarAvailable?{...base,response_format:{type:'json_object',schema}}:base);
    }catch(error){
      if(attempt===0&&grammarAvailable&&grammarFailure(error)){grammarAvailable=false;continue;}
      throw error;
    }
    if(epoch!==operation)throw fail('分析已取消。','MODEL_CANCELLED');
    const choice=response?.choices?.[0],content=choice?.message?.content;
    if(choice?.finish_reason==='length')finalError=fail('模型输出达到长度上限，未生成完整报告。已保留其他结果，可以重试该片段。','MODEL_OUTPUT_TRUNCATED');
    else if(choice?.finish_reason==='abort')throw fail('分析已取消。','MODEL_CANCELLED');
    else if(choice?.finish_reason==='content_filter')throw fail('模型未完成此片段。已保留其他结果，可以移除无关内容后重试。','MODEL_OUTPUT_INVALID');
    else if(typeof content!=='string'||!content.trim())finalError=fail('模型返回了空结果，可以重试该片段。','MODEL_OUTPUT_INVALID');
    else{
      const text=content.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
      try{
        const result=JSON.parse(text);
        if(!result||typeof result!=='object'||Array.isArray(result)||(task==='extract'?!Array.isArray(result.observations):!result.profiles||typeof result.profiles!=='object'||Array.isArray(result.profiles)))throw new Error('shape');
        return text;
      }catch{finalError=fail('模型未返回完整的结构化结果。已保留其他结果，可以重试该片段。','MODEL_OUTPUT_INVALID');}
    }
    // One compact retry at most, then surface an honest, resumable failure.
  }
  throw finalError||fail('模型未完成此片段，请重试。','MODEL_OUTPUT_INVALID');
}

self.onmessage=async({data})=>{
  const {id,type,payload={}}=data||{};
  if(type==='interrupt'){
    operation++;
    try{await engine?.interruptGenerate();}catch{}
    return;
  }
  if(busy){postMessage({id,error:'模型正在处理上一段聊天，请稍后重试。',code:'MODEL_BUSY'});return;}
  busy=true;const epoch=++operation;
  try{
    if(type==='init'){
      if(!allowed.includes(payload.model))throw fail('不支持此默认模型。','MODEL_INPUT_INVALID');
      if(engine)await engine.unload();
      modelId=payload.model;grammarAvailable=true;
      engine=new MLCEngine({appConfig:{...prebuiltAppConfig,model_list:prebuiltAppConfig.model_list.filter(m=>allowed.includes(m.model_id))},initProgressCallback:progress=>postMessage({type:'progress',progress}),logLevel:'ERROR'});
      await engine.reload(modelId,{context_window_size:CONTEXT_TOKENS});
      if(epoch!==operation)throw fail('分析已取消。','MODEL_CANCELLED');
      postMessage({id,result:{model:modelId}});return;
    }
    if(type==='complete'){
      if(!engine)throw fail('模型尚未初始化，请重试。','MODEL_UNAVAILABLE');
      postMessage({id,result:await complete(payload,epoch)});return;
    }
    throw fail('未知模型操作。','MODEL_INPUT_INVALID');
  }catch(error){
    const detail=String(error?.message||error),deviceFailure=/(device.*lost|out of memory|gpu.*memory|failed to request.*device|WebGPU.*not|memory allocation)/i.test(detail);
    const code=error?.code||(type==='init'||deviceFailure?'MODEL_UNAVAILABLE':'MODEL_FAILED');
    const message=type==='init'&&code==='MODEL_UNAVAILABLE'?'免费模型下载或初始化失败。请检查网络后重试，或先使用免费基础分析。':deviceFailure?'设备暂时无法继续运行免费模型。可以重试，或先使用免费基础分析。':detail;
    postMessage({id,error:message.slice(0,800),code});
  }finally{busy=false;}
};
