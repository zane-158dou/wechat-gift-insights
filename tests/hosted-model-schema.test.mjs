import test from 'node:test';
import assert from 'node:assert/strict';
import {schemaForTask} from '../hosted/model-json-schemas.mjs';

test('free model JSON mode always receives a serialized schema string',()=>{
  for(const task of ['extract','events','synthesis','preflight']){
    const schema=schemaForTask(task);
    assert.equal(typeof schema,'string');
    const parsed=JSON.parse(schema);
    assert.equal(parsed.type,'object');
    assert.equal(parsed.additionalProperties,false);
  }
  assert.throws(()=>schemaForTask('toString'),/Unsupported model task/);
});
test('event schema requires contextual behavior, polarity and traceable counterevidence',()=>{
  const item=JSON.parse(schemaForTask('events')).properties.events.items;
  assert.deepEqual(item.properties.role.enum,['self','partner']);
  for(const key of ['kind','label','context','behavior','outcome','stance','evidence','counter_evidence'])assert.ok(item.required.includes(key));
  assert.deepEqual(item.properties.stance.enum,['explicit','inferred','historical']);
  assert.deepEqual(item.properties.evidence.items.required,['message_id','quote']);
});
test('extraction JSON grammar constrains evidence fields',()=>{
  const schema=JSON.parse(schemaForTask('extract'));
  assert.deepEqual(schema.required,['observations']);
  const item=schema.properties.observations.items;
  assert.deepEqual(item.required,['message_id','kind','label','quote']);
  assert.deepEqual(item.properties.kind.enum,['want','like','avoid','owns','emotion','intent','style']);
});
test('synthesis JSON grammar constrains separate personas and source ID lists',()=>{
  const schema=JSON.parse(schemaForTask('synthesis'));
  assert.deepEqual(schema.properties.profiles.required,['self','partner']);
  for(const role of ['self','partner']){
    const p=schema.properties.profiles.properties[role];
    assert.deepEqual(p.required,['behavior_patterns','personality_hypotheses','gifting_style']);
    assert.equal(p.properties.behavior_patterns.items.properties.evidence_ids.items.type,'string');
  }
});
