/** Explicit JSON Schema strings required by WebLLM 0.2.89 XGrammar. */
const string={type:'string'};
const array=items=>({type:'array',items});
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const messageIds=array(string);
const observations=object({
  observations:array(object({message_id:string,kind:{type:'string',enum:['want','like','avoid','owns','emotion','intent','style']},label:string,quote:string})),
});
const quote=object({message_id:string,quote:string});
const events=object({events:array(object({
  role:{type:'string',enum:['self','partner']},
  kind:{type:'string',enum:['want','like','avoid','owns','style','experience']},
  label:string,context:string,behavior:string,outcome:string,
  stance:{type:'string',enum:['explicit','inferred','historical']},
  evidence:array(quote),counter_evidence:array(quote),
}))});
const preflight=object({kind:{type:'string',enum:['want','like','avoid','owns']},label:string});
const behavior=object({label:string,context:string,behavior:string,evidence_ids:messageIds,counter_evidence_ids:messageIds});
const hypothesis=object({label:string,description:string,evidence_ids:messageIds,counter_evidence_ids:messageIds});
const gifting=object({label:string,evidence_ids:messageIds,counter_evidence_ids:messageIds});
const profile=object({behavior_patterns:array(behavior),personality_hypotheses:array(hypothesis),gifting_style:array(gifting)});
const synthesis=object({profiles:object({self:profile,partner:profile})});
const schemas=Object.freeze({extract:JSON.stringify(observations),events:JSON.stringify(events),synthesis:JSON.stringify(synthesis),preflight:JSON.stringify(preflight)});
export function schemaForTask(task){
  if(!Object.hasOwn(schemas,task))throw new Error('Unsupported model task.');
  return schemas[task];
}

// Transport validation is deliberately separate from evidence validation in core.
// Empty arrays are a valid abstention; missing dimensions and silent list truncation
// are not a successful task. Browser grammar fallback and cloud JSON mode use this.
export function hasModelResultShape(task,result){
  const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
  if(!record(result))return false;
  if(task==='preflight')return result.kind==='want'&&result.label==='杯子';
  if(task==='events')return Array.isArray(result.events)&&result.events.length<=12;
  if(task==='extract')return Array.isArray(result.observations)&&result.observations.length<=40;
  if(task==='synthesis')return record(result.profiles)&&['self','partner'].every(role=>record(result.profiles[role])&&['behavior_patterns','personality_hypotheses','gifting_style'].every(field=>Array.isArray(result.profiles[role][field])&&result.profiles[role][field].length<=8));
  return false;
}
