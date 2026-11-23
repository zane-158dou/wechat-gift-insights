import {MLCEngine,prebuiltAppConfig} from '@mlc-ai/web-llm';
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
      const response=await engine.chat.completions.create({model:modelId,messages:payload.messages,temperature:0.1,max_tokens:payload.max_tokens||650,response_format:{type:'json_object'},stream:false,resumable:{enabled:false}});
      postMessage({id,result:response.choices[0]?.message?.content||''});return;
    }
    throw new Error('未知模型操作。');
  }catch(error){postMessage({id,error:String(error?.message||error).slice(0,800)});}
};
