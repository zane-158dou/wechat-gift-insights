import test from 'node:test';
import assert from 'node:assert/strict';
import {giftCandidates, recommendReportGifts} from '../hosted/public/report-gifts.mjs';
import {ownershipQuestion} from '../hosted/core.mjs';

const fact = (id, topic, quote, kind, side, status='current') => ({
  id,topic,fact:quote,quote,date:'2025-01-15',kind,category:kind,
  basis:'explicit',status,confidence:'high',claim_id:'claim_'+id,
  evidence:[{id,quote,side,date:'2025-01-15'}],counter_evidence:[],
});
const reports = [
  {name:'小雨',structured:true,facts:[fact('m1','咖啡','喜欢咖啡','like',0),fact('m3','坚果','我对坚果过敏','avoid',0),fact('m6','手冲壶','已经有手冲壶','owns',0)]},
  {name:'小林',structured:true,facts:[fact('m2','陶艺课','我想试陶艺课','want',1)]}
];
const product = (id, name, price=99) => ({name, url:`https://item.taobao.com/item.htm?id=${id}`,price_cny:price,tags:['咖啡']});

test('uses explicit semantic categories without treating positive facts as user confirmed', () => {
  assert.deepEqual(reports.flatMap(person=>giftCandidates(person).map(c=>c.kind)),['like','avoid','owns','want']);
  assert.deepEqual(recommendReportGifts(reports,1,{budget:300}).gifts.search_terms,[]);
  const r = recommendReportGifts(reports,1,{budget:300,selected:[{index:0,kind:'want'}]});
  assert.equal(r.name,'小林'); assert.equal(r.gifts.ideas[0].title,'陶艺课');
  assert.equal(r.gifts.ideas[0].evidence[0].message_id,'m2');
  assert.equal(r.gifts.ideas[0].evidence[0].role,'partner');
  assert.doesNotMatch(JSON.stringify(r),/坚果|咖啡|小雨/);
});

test('catalog filters apply budget, manual exclusions, ownership and allergies even without checking negatives', () => {
  const before=structuredClone(reports);
  const catalog=[product(1,'咖啡'),product(2,'杏仁咖啡'),product(3,'咖啡手冲壶'),product(4,'咖啡杯'),product(5,'进口咖啡',399)];
  const r=recommendReportGifts(reports,0,{budget:300,exclude:['杯'],selected:[{index:0,kind:'like'}]},catalog);
  assert.deepEqual(r.gifts.products.map(p=>p.id),['1']);
  assert.ok(r.gifts.excluded_terms.includes('杏仁'));
  assert.equal(r.gifts.products[0].evidence[0].role,'self');
  assert.deepEqual(reports,before);
});

test('manual wish and interests are user additions without invented quotes; ownership answers update results', () => {
  const plan={budget:100,wish:'手工课',preferences:['摄影']};
  const r=recommendReportGifts(reports,1,plan);
  assert.ok(r.gifts.search_terms.some(t=>t.query==='手工课'));
  for(const p of r.preferences){assert.equal(p.source,'user'); assert.deepEqual(p.evidence,[]);}
  const updated=recommendReportGifts(reports,1,{...plan,answers:{[ownershipQuestion('手工课','partner').id]:'已经有了'}});
  assert.ok(updated.gifts.excluded_terms.includes('手工课'));
  assert.ok(!updated.gifts.search_terms.some(t=>t.query==='手工课'));
});

test('historical constraints remain protective until deliberately dismissed with an audit record', () => {
  const prior=[{name:'小雨',structured:true,facts:[fact('h1','手冲壶','当时已经有手冲壶','owns',0,'historical')]},reports[1]];
  const automatic=recommendReportGifts(prior,0,{budget:300,wish:'手冲壶'});
  assert.ok(automatic.gifts.excluded_terms.includes('手冲壶'));
  assert.deepEqual(automatic.dismissed_constraints,[]);
  const confirmed=recommendReportGifts(prior,0,{budget:300,wish:'手冲壶',dismissed_constraints:[0]});
  assert.ok(!confirmed.gifts.excluded_terms.includes('手冲壶'));
  assert.deepEqual(confirmed.dismissed_constraints,[{claim_id:'claim_h1',label:'手冲壶',prior_status:'historical',source:'user_confirmed_no_longer_applies'}]);
  assert.equal(prior[0].facts[0].status,'historical');
});

test('current explicit constraints cannot be dismissed through the historical review control', () => {
  assert.throws(()=>recommendReportGifts(reports,0,{budget:300,dismissed_constraints:[1]}),/过往或不确定限制/);
  assert.throws(()=>recommendReportGifts(reports,0,{budget:300,dismissed_constraints:[0]}),/过往或不确定限制/);
  assert.throws(()=>recommendReportGifts(reports,0,{budget:300,dismissed_constraints:[99]}),/过往或不确定限制/);
});

