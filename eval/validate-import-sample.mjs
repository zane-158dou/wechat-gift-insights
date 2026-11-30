/** Local-only validation: never calls an LLM, never emits chat text or names. */
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {basename} from 'node:path';
import {performance} from 'node:perf_hooks';
import {importChat} from '../hosted/public/chat-import.mjs';
import {generateStructuredProfiles,profileInput} from '../hosted/public/structured-profiles.mjs';

const input=process.argv[2];
if(!input)throw new Error('Usage: node eval/validate-import-sample.mjs <chat-export-file>');
const bytes=await readFile(input),start=performance.now();
const parsed=await importChat(new File([bytes],basename(input)));
const importMs=Math.round(performance.now()-start);
const eligible=new Set(parsed.rows.filter(row=>row.eligible).map(row=>row.id));
const runs=[];
for(const scope of ['balanced','full']){
  const seen=new Set();let calls=0,maxRows=0,maxChars=0;
  const started=performance.now();
  const report=await generateStructuredProfiles(parsed,{
    mode:'custom',provider:'openai',model:'validation-fixture',api_key:'no-network-fixture',consent:true,scope,
    request:async input=>{
      const checked=profileInput(input);
      assert.equal(checked.rows.length<=100,true);
      maxRows=Math.max(maxRows,checked.rows.length);
      maxChars=Math.max(maxChars,JSON.stringify(checked).length);
      for(const row of checked.rows){assert.ok(eligible.has(row.id));seen.add(row.id);}
      calls++;
      // Empty fixture output exercises ingestion, coverage and checkpointing.
      // It is deliberately NOT a semantic analysis of the private messages.
      return {claims:[]};
    }
  });
  assert.equal(report.coverage.processed,seen.size);
  if(scope==='full'){
    assert.equal(seen.size,eligible.size);
    assert.equal(report.coverage.processed_complete_messages,eligible.size);
    assert.equal(report.coverage.complete,true);
  }
  runs.push({scope,requests:calls,max_rows:maxRows,max_input_chars:maxChars,
    processed:seen.size,eligible:eligible.size,coverage_complete:report.coverage.complete,
    sessions:report.coverage.session_count,elapsed_ms:Math.round(performance.now()-started)});
}
const retainedNonText=parsed.rows.length-eligible.size;
console.log(JSON.stringify({validation:'local processing with deterministic empty model fixture',semantic_analysis:false,
  network_requests:0,source_bytes:bytes.length,source_messages:parsed.total,retained_messages:parsed.rows.length,
  participant_counts:parsed.counts,eligible_messages:eligible.size,retained_non_text:retainedNonText,
  omitted_messages:parsed.omitted,omitted_by_reason:parsed.omittedByReason,
  excluded_media:parsed.omittedByReason.non_text+retainedNonText,
  source_ids_unique:new Set(parsed.rows.map(row=>row.id)).size===parsed.rows.length,
  start:parsed.rows[0]?.date,end:parsed.rows.at(-1)?.date,import_ms:importMs,runs},null,2));
