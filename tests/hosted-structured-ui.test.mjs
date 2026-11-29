import test from 'node:test';
import assert from 'node:assert/strict';
import {nextHonchoIdentity,honchoTimestamp,splitHonchoMessages} from '../hosted/public/honcho-ui.mjs';
import {makeProfileDemo} from '../hosted/public/profile-demo.mjs';
import {adaptReportsForGifts} from '../hosted/public/structured-profiles.mjs';
import {giftCandidates,recommendReportGifts,giftMarkdown} from '../hosted/public/report-gifts.mjs';

test('a new contact import does not inherit generic A/B Honcho identities',()=>{
  const current={workspace:'prior_contact',peers:['person_a','person_b']};
  const fresh=nextHonchoIdentity(current,{newImport:true,random:()=> 'fresh'});
  assert.equal(fresh.workspace,'shili_fresh');assert.equal(fresh.reuse,false);
  assert.equal(nextHonchoIdentity(current,{newImport:true,reuse:true}).workspace,'prior_contact');
  assert.equal(nextHonchoIdentity(current,{identityChanged:true,reuse:true,random:()=> 'changed'}).workspace,'shili_changed');
  assert.equal(current.workspace,'prior_contact');
});

test('historical timestamps use an explicit timezone and invalid dates are refused',()=>{
  assert.equal(honchoTimestamp('2026-10-12 18:00:00','+08:00'),'2026-10-12T18:00:00+08:00');
  assert.equal(honchoTimestamp('2026-10-12T18:00:00Z','+08:00'),'2026-10-12T18:00:00Z');
  assert.equal(honchoTimestamp(''),undefined);
  assert.throws(()=>honchoTimestamp('2026-02-31 18:00:00'));
  assert.throws(()=>honchoTimestamp('sometime last year'));
});

test('Honcho import batches respect both row and UTF-8 byte limits, skip media',()=>{
  const rows=Array.from({length:201},(_,i)=>({id:i+1,side:i%2,text:'聊天记录'.repeat(100),date:'2026-10-12 18:00:00',eligible:true}));
  rows.push({id:999,side:0,text:'[图片]',date:'',eligible:false});
  const batches=splitHonchoMessages(rows,['a','b'],'+08:00');
  assert.equal(batches.flat().length,201);
  assert.ok(batches.every(batch=>batch.length<=100&&new TextEncoder().encode(JSON.stringify(batch)).length<=70000));
  assert.ok(batches.flat().every(row=>['a','b'].includes(row.speaker)));
});

test('fabricated demo is explicitly labeled and all findings resolve to its own source rows',()=>{
  const {parsed,report}=makeProfileDemo();
  assert.equal(report.engine,'demo');assert.equal(parsed.rows.length,14);
  assert.equal(report.profiles.length,2);assert.equal(report.perceptions.length,2);
  for(const claim of [...report.profiles.flatMap(p=>p.claims),...report.relationship,...report.perceptions]){
    assert.ok(claim.evidence.length);
    for(const e of claim.evidence){const row=parsed.rows.find(r=>r.id===e.id);assert.ok(row.text.includes(e.quote));assert.equal(row.side,e.side);}
  }
});

test('untyped facts and uncertain or inferred positive preferences never become gift candidates',()=>{
  const fact={id:1,fact:'喜欢阅读',quote:'喜欢阅读',date:'2026-01-01',topic:'书',evidence:[{id:1,quote:'喜欢阅读',side:0}],status:'current',basis:'explicit',confidence:'high'};
  assert.deepEqual(giftCandidates({facts:[fact]}),[]);
  assert.deepEqual(giftCandidates({facts:[{...fact,kind:'like',basis:'inferred'},{...fact,kind:'want',status:'uncertain'}]}),[]);
  assert.equal(giftCandidates({facts:[{...fact,kind:'like'}]}).length,1);
});

test('demo gifts use typed recipient wish and preserve automatic constraints',()=>{
  const {report}=makeProfileDemo(),reports=adaptReportsForGifts(report),candidates=giftCandidates(reports[1]);
  const selected=candidates.filter(c=>c.kind==='want').map(c=>({index:c.index,kind:c.kind,label:c.label}));
  const record=recommendReportGifts(reports,1,{selected,wish:'',budget:300,occasion:'生日',intent:'有心意',style:'私下送礼',preferences:[],exclude:[],answers:{}});
  assert.equal(record.engine,'demo');assert.equal(record.is_demo,true);
  assert.match(giftMarkdown(record),/虚构演示 · 未调用模型 · 不代表上传聊天/);
  assert.ok(record.gifts.ideas.some(g=>g.title.includes('相册')));
  assert.ok(record.gifts.excluded_terms.includes('香水'));
  assert.ok(record.gifts.excluded_terms.includes('咖啡'));
  assert.ok(record.preferences.filter(p=>p.kind==='want').every(p=>p.evidence.every(e=>e.role==='partner')));
});
