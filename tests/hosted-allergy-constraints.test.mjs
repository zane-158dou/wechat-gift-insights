/* Fictional regressions for safety and colloquial constraints. These check the
 * local rule scan only; they do not measure real LLM accuracy. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {extractObservations,analyzeConversation,normalizeRecords,parseRecords,recommendForReport,reviewReport,expandAllergens} from '../hosted/core.mjs';

async function report(text){const p=parseRecords(text,'txt');return analyzeConversation(await normalizeRecords(p.records,p.format));}
const gift={occasion:'生日',recipient:'partner',budget:300};
const kinds=['want','like','owns','avoid'];
const found=text=>[...extractObservations({id:'fictional',role:'partner',text})].filter(o=>kinds.includes(o.kind)).map(o=>o.kind+':'+o.label);

test('first-person allergy and cannot-eat statements become avoid candidates',()=>{
  const cases={
    '我对坚果过敏':'avoid:坚果','我芒果过敏':'avoid:芒果','我对虾过敏':'avoid:虾','我不能吃海鲜':'avoid:海鲜',
    '我吃不了辣椒':'avoid:辣椒','我一吃花生就起疹子':'avoid:花生','其实我从小对牛奶过敏':'avoid:牛奶',
  };
  for(const [text,expected] of Object.entries(cases))assert.deepEqual(found(text),[expected],text);
});

test('allergy is never marked historical, so it still blocks gifts',()=>{
  const [o]=[...extractObservations({id:'f',role:'partner',text:'我以前对坚果过敏'})].filter(o=>o.kind==='avoid');
  assert.equal(o.historical,false);assert.equal(o.safety,'allergy');
});

test('questions, negations and other people do not create allergy constraints',()=>{
  for(const text of ['你对坚果过敏吗','我不过敏','我对什么都不过敏','我妈对花粉过敏','他对芒果过敏','我同事不能吃海鲜','是不是对坚果过敏','我过敏已经好了'])
    assert.deepEqual(found(text),[],text);
});

test('colloquial aversion and already-ordered items are recognised',()=>{
  assert.deepEqual(found('我闻到香薰就头晕'),['avoid:香薰']);
  assert.deepEqual(found('我受不了香水'),['avoid:香水']);
  assert.deepEqual(found('我才不喜欢那种花里胡哨的包呢'),['avoid:花里胡哨的包']);
  assert.deepEqual(found('Kindle我自己昨天已经下单了'),['owns:Kindle']);
  assert.deepEqual(found('我已经下单了降噪耳机'),['owns:降噪耳机']);
  assert.deepEqual(found('我昨天已经买了相机'),['owns:相机']);
  for(const text of ['我闻着头疼','下单了吗','我喜欢什么呢','我妈已经下单了','你才不喜欢呢'])assert.deepEqual(found(text),[],text);
});

test('allergen families widen exclusions without touching unrelated labels',()=>{
  const out=expandAllergens(['坚果']);
  for(const item of ['核桃','杏仁','花生','腰果'])assert.ok(out.includes(item),item);
  assert.deepEqual(expandAllergens(['手冲壶']),['手冲壶']);
});

test('an allergy holds back matching catalog products until reviewed',async()=>{
  const r=await report('我: 生日想吃点什么\n对方: 我对坚果过敏，上次吃了脸肿了。\n对方: 我想要零食礼盒。');
  const pending=r.profiles.partner.unresolved_constraints.find(c=>c.label==='坚果');
  assert.ok(pending);assert.match(pending.reason,/过敏/);
  const confirmed=reviewReport(r,[{role:'partner',kind:'want',label:'零食礼盒',action:'add'}]);
  const catalog=[
    {name:'每日核桃零食礼盒（虚构测试品）',url:'https://item.taobao.com/item.htm?id=930001',price_cny:120,tags:['零食礼盒'],shop:'虚构评估店',verified_on:'2026-11-01'},
    {name:'果干零食礼盒（虚构测试品）',url:'https://item.taobao.com/item.htm?id=930002',price_cny:110,tags:['零食礼盒'],shop:'虚构评估店',verified_on:'2026-11-01'},
  ];
  const g=recommendForReport(confirmed,gift,catalog).gifts;
  assert.ok(g.excluded_terms.includes('核桃'));
  const names=g.products.map(p=>p.name);
  assert.ok(!names.some(n=>n.includes('核桃')),names.join(','));
  assert.ok(names.some(n=>n.includes('果干')),names.join(','));
});

test('an already-ordered wish is held back instead of recommended',async()=>{
  const r=await report('我: 生日想要什么\n对方: 我想要一台新的Kindle\n对方: 算了，Kindle我自己昨天已经下单了');
  assert.ok(r.profiles.partner.unresolved_constraints.some(c=>c.kind==='owns'&&c.label==='Kindle'));
  const confirmed=reviewReport(r,[{role:'partner',kind:'want',label:'新的Kindle',action:'add'}]);
  const g=recommendForReport(confirmed,gift).gifts;
  assert.ok(!g.ideas.some(i=>/Kindle/.test(i.title)),JSON.stringify(g.ideas));
});
