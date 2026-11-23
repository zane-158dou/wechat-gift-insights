/** Explicit JSON Schema strings required by WebLLM 0.2.89 XGrammar. */
const string={type:'string'};
const array=items=>({type:'array',items});
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const messageIds=array(string);
const observations=object({
  observations:array(object({message_id:string,kind:{type:'string',enum:['want','like','avoid','owns','emotion','intent','style']},label:string,quote:string})),
});
const behavior=object({label:string,context:string,behavior:string,evidence_ids:messageIds,counter_evidence_ids:messageIds});
const hypothesis=object({label:string,description:string,evidence_ids:messageIds,counter_evidence_ids:messageIds});
const gifting=object({label:string,evidence_ids:messageIds,counter_evidence_ids:messageIds});
const profile=object({behavior_patterns:array(behavior),personality_hypotheses:array(hypothesis),gifting_style:array(gifting)});
const synthesis=object({profiles:object({self:profile,partner:profile})});
const schemas=Object.freeze({extract:JSON.stringify(observations),synthesis:JSON.stringify(synthesis)});
export function schemaForTask(task){
  if(!Object.hasOwn(schemas,task))throw new Error('Unsupported model task.');
  return schemas[task];
}
