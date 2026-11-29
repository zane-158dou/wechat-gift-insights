import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

const hosted=process.env.WGI_HOSTED_ROOT ? pathToFileURL(process.env.WGI_HOSTED_ROOT.replace(/\/$/u,'')+'/') : new URL('../hosted/',import.meta.url);
const {PROFILE_SYSTEM,profileInput,profileOutput,generateStructuredProfiles,structuredMarkdown,adaptReportsForGifts}=await import(new URL('public/structured-profiles.mjs',hosted));
const names=['参与者 A','参与者 B'];
const row=(id,side,text,date='2026-05-01 18:00:00',session=1)=>({id,side,text,date,session});
const parsed=rows=>({names,rows:rows.map(r=>({...r,eligible:r.eligible!==false})),counts:[0,1].map(side=>rows.filter(r=>r.side===side).length)});
const claim=(overrides={})=>({side:0,category:'like',statement:'喜欢建筑摄影',gift_label:'建筑摄影',basis:'explicit',confidence:'high',status:'current',
  evidence:[{id:1,quote:'我喜欢拍建筑'}],counter_evidence:[],...overrides});
const input={names,rows:[row(1,0,'我喜欢拍建筑'),row(2,1,'我不想收到相机，已经有了。'),row(3,0,'你安排得很细心。'),
  row(4,0,'最近改成拍街景了','2026-10-01 18:00:00',2),row(5,1,'现在不用相机了','2026-10-01 18:01:00',2)]};
const config={mode:'custom',provider:'test',model:'fixture-model',api_key:'test-only-key',consent:true};

test('structured input is bounded and preserves exact source metadata',()=>{
  const out=profileInput({...input,memory:'辅助记忆不得替代原文',phase:'synthesis'});
  assert.equal(out.rows[1].side,1);assert.equal(out.phase,'synthesis');assert.equal(out.memory,'辅助记忆不得替代原文');
  assert.throws(()=>profileInput({...input,rows:[...input.rows,input.rows[0]]}));
  assert.throws(()=>profileInput({...input,rows:Array.from({length:101},(_,i)=>row(i+1,i%2,'短句'))}));
  assert.throws(()=>profileInput({...input,rows:[row(1,0,'长'.repeat(12000))]}));
  assert.throws(()=>profileInput({...input,memory:'长'.repeat(4001)}));
});

test('quote, source ID and ownership are verified; mentions never become automatic likes',()=>{
  const out=profileOutput({claims:[claim(),claim({side:1}),claim({evidence:[{id:999,quote:'我喜欢拍建筑'}]}),
    claim({evidence:[{id:1,quote:'我最喜欢拍建筑'}]}),claim({category:'not_a_category'}),
    claim({category:'behavior',statement:'在讨论摄影话题',gift_label:''})]},input);
  assert.equal(out.claims.length,2);assert.equal(out.rejected,4);
  assert.equal(out.claims[0].evidence[0].side,0);assert.equal(out.claims[0].evidence[0].date,input.rows[0].date);
  assert.equal(out.claims[1].category,'behavior');assert.equal(out.claims[1].basis,'inferred');
  assert.equal(out.claims[0].claim_id,profileOutput({claims:[claim()]},input).claims[0].claim_id);
});

test('directional perception cannot swap observer or synthesize the reverse view',()=>{
  const out=profileOutput({claims:[claim({category:'perception',subject_side:1,statement:'A 认为 B 安排细心',gift_label:'',evidence:[{id:3,quote:'你安排得很细心'}]}),
    claim({category:'perception',subject_side:0}),claim({side:1,category:'perception',subject_side:0})]},input);
  assert.equal(out.claims.length,1);assert.equal(out.claims[0].side,0);assert.equal(out.claims[0].subject_side,1);
});

test('single-context personality remains a low-confidence inference; changes need dates',()=>{
  const out=profileOutput({claims:[claim({category:'personality',statement:'偏好细节',gift_label:''}),
    claim({category:'change',previous:'建筑摄影',current:'街景摄影'}),
    claim({category:'change',statement:'摄影对象发生变化',previous:'建筑摄影',current:'街景摄影',
      evidence:[{id:1,quote:'我喜欢拍建筑'},{id:4,quote:'最近改成拍街景了'}]})]},input);
  assert.equal(out.claims.length,2);assert.equal(out.claims[0].confidence,'low');assert.equal(out.claims[0].basis,'inferred');
  assert.match(out.claims[0].uncertainty,/不能据此确定长期性格/u);
  assert.equal(out.claims[1].scope,'cross_session');assert.equal(out.claims[1].previous,'建筑摄影');
});

test('memory-only claims fail local evidence validation and relationship confidence is bounded',()=>{
  const out=profileOutput({claims:[claim({evidence:[{id:1,quote:'记忆说喜欢钢琴'}]}),
    claim({category:'relationship',statement:'对话中有共同话题',gift_label:''})]}, {...input,memory:'记忆说喜欢钢琴'});
  assert.equal(out.claims.length,1);assert.equal(out.claims[0].confidence,'low');assert.equal(out.claims[0].basis,'inferred');
  assert.match(out.claims[0].uncertainty,/实际关系/u);
  assert.match(PROFILE_SYSTEM,/memory.*辅助历史线索/u);
});

test('balanced mode stratifies chronology and reports honest partial coverage',async()=>{
  const rows=Array.from({length:1600},(_,i)=>row(i+1,i%2,`虚构日常发言 ${i+1}`,`2026-${String(1+Math.floor(i/150)).padStart(2,'0')}-01 18:00:00`));
  const seen=[];
  const result=await generateStructuredProfiles(parsed(rows),{...config,request:async request=>{seen.push(request);return {claims:[]};}});
  assert.equal(seen.length,12);assert.equal(result.coverage.total_batches,12);assert.equal(result.coverage.scope,'balanced');
  assert.equal(result.coverage.complete,false);assert.ok(result.coverage.selected<1600);assert.ok(result.coverage.omitted>0);
  assert.ok(seen[0].rows.some(r=>r.id===1));assert.ok(seen.at(-1).rows.some(r=>r.id===1600));
  assert.equal(result.coverage.processed,result.coverage.selected);assert.equal(result.coverage.synthesis_status,'no_evidence');
});

test('full runs preserve mixed-speaker context, process each long fragment, and exclude media',async()=>{
  const rows=[row(1,0,'甲'.repeat(20000)),row(2,1,'[图片]'),row(3,1,'一个实际短句')];rows[1].eligible=false;
  const seen=[];
  const result=await generateStructuredProfiles(parsed(rows),{...config,scope:'full',request:async req=>{seen.push(req);return {claims:[]};}});
  assert.equal(result.coverage.eligible,2);assert.equal(result.coverage.total,3);assert.equal(result.coverage.processed_complete_messages,2);
  assert.equal(result.coverage.processed_chars,20006);assert.equal(result.coverage.complete,true);assert.ok(seen.length>=3);
  assert.ok(seen.every(req=>req.rows.every(r=>r.id!==2)));assert.ok(seen.every(req=>JSON.stringify({rows:req.rows,names:req.names,phase:req.phase}).length<=12000));
});

test('checkpoint is bound to message data and model settings, not array position',async()=>{
  const checkpoint=[];let calls=0;
  const request=async()=>{calls++;return {claims:[]};};const base=parsed([row(1,0,'第一条'),row(2,1,'第二条')]);
  await generateStructuredProfiles(base,{...config,checkpoint,request});assert.equal(calls,1);
  await generateStructuredProfiles(base,{...config,checkpoint,request});assert.equal(calls,1);
  await generateStructuredProfiles(base,{...config,model:'changed-model',checkpoint,request});assert.equal(calls,2);
  await generateStructuredProfiles(parsed([row(1,0,'换了内容'),row(2,1,'第二条')]),{...config,checkpoint,request});assert.equal(calls,3);
  assert.ok(checkpoint.every(entry=>!entry.key.includes(config.api_key)));
});

test('cross-date synthesis selects old and new source evidence and retains failures for resume',async()=>{
  const rows=[row(1,0,'我喜欢拍建筑','2026-01-01 18:00:00'),...Array.from({length:110},(_,i)=>row(i+2,i%2,'虚构闲聊','2026-05-01 18:00:00')),
    row(112,0,'最近改成拍街景了','2026-10-01 18:00:00')];
  const checkpoint=[];let synthesisFails=true,extractCalls=0;
  const request=async req=>{
    if(req.phase==='synthesis') {
      if(synthesisFails)throw Object.assign(new Error('fixture provider denied'),{status:401});
      assert.ok(req.rows.some(r=>r.id===1));assert.ok(req.rows.some(r=>r.id===112));
      return {claims:[claim({category:'change',previous:'建筑摄影',current:'街景摄影',evidence:[{id:1,quote:'我喜欢拍建筑'},{id:112,quote:'最近改成拍街景了'}]})]};
    }
    extractCalls++;return {claims:req.rows.filter(r=>[1,112].includes(r.id)).map(r=>claim({statement:r.text,evidence:[{id:r.id,quote:r.text}]}))};
  };
  await assert.rejects(generateStructuredProfiles(parsed(rows),{...config,scope:'full',checkpoint,request}),e=>{
    assert.equal(e.partialReport.coverage.synthesis_status,'failed');assert.equal(e.partialReport.coverage.complete,false);
    assert.equal(e.partialReport.coverage.processed_complete_messages,112);return true;
  });
  const firstCalls=extractCalls;synthesisFails=false;
  const result=await generateStructuredProfiles(parsed(rows),{...config,scope:'full',checkpoint,request});
  assert.equal(extractCalls,firstCalls);assert.equal(result.coverage.synthesis_status,'complete');
  assert.ok(result.profiles[0].claims.some(c=>c.category==='change'));assert.equal(result.coverage.complete,true);
});

test('cancellation preserves completed batches without saying all messages were processed',async()=>{
  const controller=new AbortController(),rows=Array.from({length:210},(_,i)=>row(i+1,i%2,'虚构消息'));let calls=0;
  await assert.rejects(generateStructuredProfiles(parsed(rows),{...config,scope:'full',signal:controller.signal,
    request:async()=>{calls++;if(calls===2)controller.abort();return {claims:[]};}}),e=>{
      assert.equal(e.name,'AbortError');assert.equal(e.partialReport.coverage.batches,1);assert.equal(e.partialReport.coverage.complete,false);return true;
    });
});

test('gift adapter uses explicit semantic categories, excludes historical/unrelated facts, and preserves sources',()=>{
  const validated=profileOutput({claims:[claim(),claim({category:'behavior',gift_label:'',statement:'讨论过购物'}),
    claim({category:'like',gift_label:'旧兴趣',status:'historical'}),claim({side:1,category:'avoid',gift_label:'相机',statement:'明确不希望收到相机',
      evidence:[{id:2,quote:'我不想收到相机'}]})]},input).claims;
  const report={version:'1',generated_at:'2026-11-29T00:00:00.000Z',profiles:[0,1].map(side=>({side,name:names[side],count:3,claims:validated.filter(c=>c.side===side)})),
    relationship:[],perceptions:[],coverage:{total:5,eligible:5,processed:5,complete:true,synthesis_status:'complete'}};
  const gifts=adaptReportsForGifts(report);assert.equal(gifts[0].facts.length,1);assert.equal(gifts[0].facts[0].kind,'like');
  assert.equal(gifts[1].facts[0].kind,'avoid');assert.equal(gifts[1].facts[0].topic,'相机');assert.equal(gifts[1].facts[0].evidence[0].side,1);
  const md=structuredMarkdown(report);assert.match(md,/性格倾向/u);assert.match(md,/当前证据不足/u);assert.match(md,/原话/u);
  assert.match(structuredMarkdown({...report,engine:'demo',userNote:'用户补充的背景'}),/未调用模型/u);
  assert.match(structuredMarkdown({...report,userNote:'用户补充的背景'}),/未作为聊天证据/u);
});

test('later explicit dislikes and owned items suppress older positive gift candidates without deleting evidence',()=>{
  const ownInput={names,rows:[row(1,0,'我想要一台相机','2026-01-01 18:00:00'),row(2,0,'现在不想收到相机了','2026-10-01 18:00:00',2)]};
  const result=profileOutput({claims:[claim({category:'want',statement:'想要相机',gift_label:'相机',evidence:[{id:1,quote:'我想要一台相机'}]}),
    claim({category:'avoid',gift_label:'相机',statement:'近期不希望收到相机',evidence:[{id:2,quote:'现在不想收到相机了'}]})]},ownInput);
  const report={profiles:[{side:0,name:'A',count:3,claims:result.claims},{side:1,name:'B',count:2,claims:[]}],coverage:{complete:false}};
  const adapted=adaptReportsForGifts(report);
  assert.equal(adapted[0].facts.length,1);assert.equal(adapted[0].facts[0].kind,'avoid');
  assert.equal(adapted[0].blocked_positive_count,1);assert.equal(report.profiles[0].claims.length,2);
  assert.ok(adapted[0].gift_warnings.some(w=>w.includes('部分资料')));
});

test('explicit source-linked preference reversals retire old constraints; bare later mentions stay unresolved',()=>{
  const ownInput={names,rows:[row(1,0,'以前不喜欢咖啡','2026-01-01 18:00:00'),row(2,0,'现在喜欢咖啡了，想要一包咖啡豆','2026-10-01 18:00:00',2)]};
  const old=claim({category:'avoid',statement:'不喜欢咖啡',gift_label:'咖啡',evidence:[{id:1,quote:'以前不喜欢咖啡'}]});
  const current=claim({category:'want',statement:'想要咖啡',gift_label:'咖啡',evidence:[{id:2,quote:'现在喜欢咖啡了，想要一包咖啡豆'}]});
  const change=claim({category:'change',statement:'从不喜欢咖啡转为想要咖啡',gift_label:'咖啡',previous:'不喜欢咖啡',current:'想要咖啡',
    previous_category:'avoid',current_category:'want',evidence:[{id:1,quote:'以前不喜欢咖啡'},{id:2,quote:'现在喜欢咖啡了，想要一包咖啡豆'}]});
  const report=claims=>({profiles:[{side:0,name:'A',count:2,claims:profileOutput({claims},ownInput).claims},{side:1,name:'B',count:0,claims:[]}],coverage:{complete:true}});
  const unresolved=adaptReportsForGifts(report([old,current]))[0];
  assert.equal(unresolved.facts.find(f=>f.kind==='want').status,'uncertain');assert.ok(unresolved.facts.some(f=>f.kind==='avoid'));
  const original=report([old,current,change]),resolved=adaptReportsForGifts(original)[0];
  assert.equal(resolved.superseded_constraints,1);assert.ok(!resolved.facts.some(f=>f.kind==='avoid'));
  assert.equal(resolved.facts.find(f=>f.kind==='want').status,'current');assert.equal(original.profiles[0].claims.length,3);
});

test('explicit reply identity, quoted previews and surrounding negation survive the new wire contract',async()=>{
  const rows=[{...row(1,1,'我喜欢花'),serverId:'origin-1'},
    {...row(2,0,'不，我不是说我喜欢花'),serverId:'reply-2',replyToServerId:'origin-1',quotedContent:'我喜欢花'}];
  let captured;
  await generateStructuredProfiles(parsed(rows),{...config,request:async req=>{captured=req;return {claims:[]};}});
  assert.equal(captured.rows[1].reply_to,1);assert.equal(captured.rows[1].quote_preview,'我喜欢花');
  const out=profileOutput({claims:[claim({category:'behavior',statement:'回应讨论',gift_label:'',evidence:[{id:2,quote:'我喜欢花'}]})]},captured);
  assert.equal(out.claims[0].evidence[0].reply.side,1);assert.match(out.claims[0].evidence[0].source_excerpt,/不，我不是说/u);
});

test('all-rejected output retries and fails instead of reporting clean no-evidence completion',async()=>{
  let calls=0;
  await assert.rejects(generateStructuredProfiles(parsed(input.rows),{...config,request:async()=>{
    calls++;return {claims:[claim({evidence:[{id:999,quote:'凭空编造'}]})]};
  }}),e=>e.code==='MODEL_OUTPUT_INVALID');
  assert.equal(calls,3);
});

test('balanced-to-full continuation reuses matching data batches',async()=>{
  const rows=Array.from({length:1600},(_,i)=>row(i+1,i%2,`发言 ${i+1}`));
  const checkpoint=[];let calls=0;const request=async()=>{calls++;return {claims:[]};};
  const first=await generateStructuredProfiles(parsed(rows),{...config,checkpoint,request,scope:'balanced'});
  assert.equal(calls,12);
  const full=await generateStructuredProfiles(parsed(rows),{...config,checkpoint,request,scope:'full'});
  assert.equal(calls,full.coverage.total_batches);assert.equal(full.coverage.complete,true);assert.equal(first.coverage.complete,false);
});

test('uploaded sample imports and fully traverses the new pipeline locally without model transmission',
  {skip:!process.env.WGI_SAMPLE_PATH},async()=>{
    const {importChat}=await import(new URL('public/chat-import.mjs',hosted));
    const sample=await importChat(new Blob([await readFile(process.env.WGI_SAMPLE_PATH)]));
    assert.equal(sample.rows.length,24712);assert.deepEqual(sample.counts,[13485,11227]);
    let calls=0;
    const report=await generateStructuredProfiles(sample,{...config,scope:'full',request:async()=>{calls++;return {claims:[]};}});
    assert.equal(report.coverage.total,24712);assert.equal(report.coverage.eligible,22605);
    assert.equal(report.coverage.processed_complete_messages,22605);assert.equal(report.coverage.media_or_empty,2107);
    assert.equal(report.coverage.complete,true);assert.ok(calls>200);
    assert.equal(report.coverage.date_start,'2024-12-31 22:16:49');assert.equal(report.coverage.date_end,'2026-11-06 14:02:56');
  });
