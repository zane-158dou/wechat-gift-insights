import test from 'node:test';
import assert from 'node:assert/strict';
import {giftCandidates, recommendReportGifts} from '../hosted/public/report-gifts.mjs';
import {ownershipQuestion} from '../hosted/core.mjs';

const fact = (id, topic, quote) => ({id, topic, fact:quote, quote, date:'2025-01-15'});
const reports = [
  {name:'小雨',facts:[fact('m1','咖啡','喜欢咖啡'),fact('m3','饮食限制','我对坚果过敏'),fact('m6','手冲壶','已经有手冲壶')]},
  {name:'小林',facts:[fact('m2','陶艺课','我想试陶艺课')]}
];
const product = (id, name, price=99) => ({name, url:`https://item.taobao.com/item.htm?id=${id}`,price_cny:price,tags:['咖啡']});

test('suggests four categories without treating positive facts as confirmed', () => {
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
