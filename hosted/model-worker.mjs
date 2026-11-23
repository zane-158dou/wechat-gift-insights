import {MLCEngine,prebuiltAppConfig} from '@mlc-ai/web-llm';
import {schemaForTask} from './model-json-schemas.mjs';
// Use only the two small, explicitly selected model records. No model-name injection.
const allowed=['Qwen2.5-0.5B-Instruct-q4f16_1-MLC','Qwen2.5-0.5B-Instruct-q4f32_1-MLC'];
let engine=null,modelId=null;
self.onmessage=async({data})=>{
  const {id,type,payload={}}=data;
  if(type==='interrupt'){engine?.interruptGenerate();return;}
  try{
    if(type==='init'){
      if(!allowed.includes(payload.model))throw new Error('Unsupported default model.');
      modelId=payload.model;
      engine=new MLCEngine({appConfig:{...prebuiltAppConfig,model_list:prebuiltAppConfig.model_list.filter(m=>allowed.includes(m.model_id))},initProgressCallback:progress=>postMessage({type:'progress',progress}),logLevel:'ERROR'});
      await engine.reload(modelId,{context_window_size:4096});
      postMessage({id,result:{model:modelId}});return;
    }
    if(type==='complete'){
      if(!engine)throw new Error('模型尚未初始化。');
      const base={model:modelId,messages:payload.messages,temperature:0.1,max_tokens:payload.max_tokens||650,stream:false};
      // WebLLM 0.2.89 passes response_format.schema directly to XGrammar's
      // compileJSONSchema, which requires a JSON *string* (not undefined/object).
      const responseFormat={type:'json_object',schema:schemaForTask(payload.task||'extract')};
      let response;
      try {
        response=await engine.chat.completions.create({...base,response_format:responseFormat});
      } catch (error) {
        // A grammar compiler/runtime failure must not abort a complete chat
        // analysis. Retry once with JSON-only prompting; the app will still
        // parse the result and verify every source quote independently.
        if(!/(grammar matcher|grammar compiler|json schema|std::string)/i.test(String(error?.message||error)))throw error;
        response=await engine.chat.completions.create(base);
      }
      postMessage({id,result:response.choices[0]?.message?.content||''});return;
    }
    throw new Error('未知模型操作。');
  }catch(error){postMessage({id,error:String(error?.message||error).slice(0,800)});}
};
