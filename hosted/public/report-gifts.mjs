import {recommendForReport, parseCatalog, expandAllergens, ownershipQuestion, validateGift} from '../core.mjs';

const kinds = {like:'喜欢', want:'想要', avoid:'避开', owns:'已有'};
const terms = value => String(value || '').split(/[，,、；;\n]/u).map(x => x.trim()).filter(Boolean);
const roleFor = side => side === 0 ? 'self' : 'partner';

// Only report facts enter this adapter. A topic is a suggested label, not a confirmed preference.
export function giftCandidates(person) {
  return person.facts.map(({id, fact, quote, date, topic}, index) => {
    const text = `${fact}。${quote}`;
    const kind = /过敏|忌口|不喜欢|不想要|不要送|讨厌|避开|不能吃|不爱/.test(text) ? 'avoid'
      : /已经有|已经买|买过|已有|拥有/.test(text) ? 'owns'
      : /想要|想买|想试|愿望|想学|希望收到/.test(text) ? 'want' : 'like';
    return {index, id, fact, quote, date, label:topic, kind};
  });
}

export function recommendReportGifts(reports, side, {selected = [], wish = '', ...gift}, catalog = []) {
  if (![0,1].includes(side) || !reports[side]) throw new Error('请选择有效的收礼人。');
  const person = reports[side], recipient = roleFor(side), candidates = giftCandidates(person);
  const profile = () => ({preferences:[], expressions:{}});
  const base = {profiles:{self:profile(), partner:profile()}, semantic:{}};
  const prefs = base.profiles[recipient].preferences;
  function add(kind, label, candidate, confirmed) {
    [label] = validateGift({budget:1, preferences:[label]}).preferences;
    const evidence = candidate ? [{message_id:candidate.id, timestamp:candidate.date || null, role:recipient, quote:candidate.quote, source:'report'}] : [];
    prefs.push({kind, label, level:confirmed ? 'user_confirmed' : 'direct', status:'active', source:candidate?'report':'user', evidence, counter_evidence:[], support_count:evidence.length});
  }
  for (const label of gift.exclude || []) add('avoid', label, null, true);
  for (const c of candidates) {
    // Negative facts are protective defaults; they never become positive evidence just by submitting.
    if (['avoid','owns'].includes(c.kind)) {
      add(c.kind, c.label, c, false);
      if (c.kind === 'avoid') {
        const text = `${c.fact}。${c.quote}`;
        const blocked = new Set(expandAllergens([text]).slice(1));
        for (const match of text.matchAll(/(?:对([\p{L}]{1,16}?)过敏|(?:不喜欢|不能吃|忌口|讨厌|避开)([\p{L}]{1,16}?)(?:[，。；！、]|$))/gu)) blocked.add(match[1] || match[2]);
        for (const label of blocked) if (label !== c.label) add('avoid', label, c, false);
      }
    }
  }
  for (const {index, kind, label} of selected) {
    const c = candidates[index];
    if (!c || !Object.hasOwn(kinds, kind)) throw new Error('无效的报告线索。');
    add(kind, label ?? c.label, c, true);
  }
  if (wish.trim()) add('want', wish.trim(), null, true);
  for (const p of [...prefs]) if (p.kind === 'want' && gift.answers?.[ownershipQuestion(p.label, recipient).id] === '已经有了') add('owns', p.label, null, true);
  const {report, gifts} = recommendForReport(base, {...gift, recipient}, catalog);
  return {name:person.name, request:report.gift_request, preferences:report.profiles[recipient].preferences, gifts};
}

function giftMarkdown({name, request, preferences, gifts:g}) {
  const literal = s => String(s ?? '').replace(/[\r\n]/gu,' ').replace(/[\\`*_{}\[\]()#+.!|<>~&]/gu,'\\$&');
  const lines = ['# 选礼记录', '', `收礼人：${literal(name)} · ${literal(g.occasion)} · 预算 ¥${g.budget_cny}`];
  if (request.deliver_by) lines.push('最晚送达：'+literal(request.deliver_by));
  lines.push('', '## 本次线索');
  for (const p of preferences) {
    lines.push(`- ${kinds[p.kind]}：${literal(p.label)}（${p.source==='user'?'手动补充':'报告线索'}）`);
    for (const e of p.evidence) lines.push(`  - 原话：${literal(e.quote)}`);
  }
  lines.push('', '## 商品与选品方向', literal(g.recommendation_basis));
  for (const c of [...g.products,...g.ideas]) {
    lines.push('',`- [${literal(c.name || c.title)}](${c.url || c.search_url})：${literal(c.price_note || '目录价 ¥'+c.price_cny)}`,`  - ${literal(c.reason)}`);
    for (const warning of c.warnings) lines.push('  - '+literal(warning));
  }
  if (!g.ideas.length) for (const t of g.search_terms) lines.push(`- [搜索：${literal(t.query)}](${t.search_url})`);
  lines.push('', '## 送礼安排', literal(g.next_step), ...g.delivery_advice.map(a=>'- '+literal(a)));
  if (g.excluded_terms.length) lines.push('已避开：'+literal(g.excluded_terms.join('、')));
  return lines.join('\n');
}

const node = (tag, text) => Object.assign(document.createElement(tag), {textContent:text ?? ''});
let dispose;
export function setupGifts(reports, onBack) {
  dispose?.();
  const controller = new AbortController(), {signal} = controller;
  dispose = () => controller.abort();
  const root = document.getElementById('step-3'), $ = id => root.querySelector('#' + id);
  const form = $('gift-form'), val = id => $(id).value.trim();
  const on = (el, type, fn) => el.addEventListener(type, fn, {signal});
  const show = (id, visible) => $(id).classList.toggle('hidden', !visible);
  const exports = [...root.querySelectorAll('[data-export]')];
  let catalog = [], revision = 0, pending = false, latest, rows, answers;
  const side = () => val('gift-recipient') === 'self' ? 0 : 1;
  const occasion = () => form.querySelector('input[name="occasion"]:checked').value;
  function invalidate() {
    latest = null; $('gift-results').replaceChildren(); show('gift-results', false); show('gift-empty', true);
    exports.forEach(b => b.disabled = true);
    for (const id of ['recommend-button','apply-gift-review']) $(id).disabled = pending;
  }
  function recipient() {
    invalidate(); answers = {}; $('followup-questions').replaceChildren();
    for (const id of ['gift-wish','gift-preferences','gift-exclude']) $(id).value = '';
    const person = reports[side()]; $('recipient-summary').textContent = `收礼人：${person.name}`;
    $('gift-review-hint').textContent = '勾选要使用的线索，并核对类别和具体物品名。忌口和已有物品默认避开。';
    const box = $('gift-candidates'); box.replaceChildren();
    rows = giftCandidates(person).map(c => {
      const row = node('div'), check = node('input'), select = node('select'), label = node('input');
      check.type = 'checkbox'; const caption = node('label'); caption.append(check, c.fact);
      for (const [value, text] of Object.entries(kinds)) select.add(new Option(text, value));
      select.value = c.kind; select.setAttribute('aria-label', '线索类别');
      label.value = c.label; label.maxLength = 70; label.setAttribute('aria-label', '具体物品或兴趣');
      row.append(caption, node('blockquote', c.quote), select, label); box.append(row);
      return {index:c.index, check, select, label};
    });
  }
  function result(record) {
    const g = record.gifts, box = $('gift-results'); box.replaceChildren(node('h3', `${record.name}的选礼记录`), node('p',g.next_step));
    function card(title, url, detail, reason, evidence, warnings) {
      const article = node('article'), link = node('a', title); link.href=url; link.target='_blank'; link.rel='noopener noreferrer';
      article.append(link, node('p',detail), node('p',reason));
      for (const e of evidence || []) article.append(node('blockquote',e.quote));
      for (const w of warnings || []) article.append(node('small',w)); box.append(article);
    }
    for (const p of g.products) card(p.name,p.url,`目录价 ¥${p.price_cny}`,p.reason,p.evidence,p.warnings);
    for (const i of g.ideas) card(i.title,i.search_url,i.price_note,i.reason,i.evidence,i.warnings);
    if (!g.ideas.length) for (const t of g.search_terms) card(t.query,t.search_url,'淘宝搜索 · 价格与库存未核实','',t.evidence);
    if (g.excluded_terms.length) box.append(node('p','已避开：'+g.excluded_terms.join('、')));
    for (const a of g.delivery_advice) box.append(node('p',a));
    const questions = $('followup-questions'); questions.replaceChildren();
    for (const q of [...record.preferences.filter(p=>p.kind==='want').map(p=>ownershipQuestion(p.label,g.recipient)), {id:'celebration_'+g.recipient,question:'喜欢怎样收到礼物？',options:['私下送','一起体验','公开庆祝']}].filter((q,i,all)=>all.findIndex(x=>x.id===q.id)===i)) {
      const label = node('label', q.question), select = node('select'); select.dataset.answer=q.id;
      select.add(new Option('待确认','')); for(const option of q.options) select.add(new Option(option,option));
      select.value = answers[q.id] || ''; label.append(select); questions.append(label);
    }
    show('gift-results',true); show('gift-empty',false); exports.forEach(b => b.disabled=false);
  }
  form.reset();
  for (const opt of $('gift-recipient').options) opt.textContent = reports[opt.value==='self'?0:1].name;
  show('gift-review',true); show('festival-field',occasion()==='节日');
  function clearCatalog() {
    revision++; pending=false; catalog=[]; $('catalog-file').value=''; $('catalog-status').textContent='尚未添加商品库。'; show('clear-catalog',false); invalidate();
  }
  clearCatalog(); recipient();
  on($('gift-recipient'),'change',recipient);
  on(form,'input',invalidate);
  on(form,'change',e => {
    if(e.target.dataset.answer) answers[e.target.dataset.answer]=e.target.value;
    show('festival-field',occasion()==='节日'); invalidate();
  });
  on($('clear-catalog'),'click',clearCatalog);
  on($('catalog-file'),'change',async e => {
    const file=e.target.files[0]; clearCatalog(); if(!file) return;
    const token=revision; pending=true; invalidate(); $('catalog-status').textContent='正在读取商品库…'; show('clear-catalog',true);
    try {
      if(file.size>8*1024*1024) throw new Error('商品库须小于 8 MB。');
      const text=await file.text(); if(signal.aborted || revision!==token) return;
      catalog=parseCatalog(JSON.parse(text)); $('catalog-status').textContent=`已添加 ${catalog.length} 件商品。`;
    } catch(error) { if(!signal.aborted && revision===token) $('catalog-status').textContent='商品库读取失败：'+error.message; }
    finally { if(!signal.aborted && revision===token) { pending=false; invalidate(); } }
  });
  on(form,'submit',e => {
    e.preventDefault(); invalidate(); if(pending) return;
    try {
      latest = recommendReportGifts(reports,side(),{selected:rows.filter(r=>r.check.checked).map(r=>({index:r.index,kind:r.select.value,label:r.label.value.trim()})),wish:val('gift-wish'),budget:val('gift-budget'), occasion:occasion()==='节日'?(val('festival-name')||'节日'):occasion(),deliver_by:val('gift-date'), intent:val('gift-intent'),style:val('gift-style'),preferences:terms(val('gift-preferences')),exclude:terms(val('gift-exclude')),answers},catalog);
      result(latest);
    } catch(error) { $('gift-results').textContent=error.message; show('gift-results',true); show('gift-empty',false); }
  });
  for (const button of exports) on(button,'click',() => {
    if(!latest) return;
    const json=button.dataset.export==='json', data=JSON.stringify(latest,null,2);
    const content=json?data:giftMarkdown(latest);
    const url=URL.createObjectURL(new Blob([content],{type:json?'application/json':'text/markdown;charset=utf-8'}));
    const a=node('a'); a.href=url; a.download='选礼记录.'+(json?'json':'md'); a.click(); setTimeout(()=>URL.revokeObjectURL(url),1000);
  });
  signal.addEventListener('abort', () => {
    clearCatalog(); form.reset(); answers={}; rows=[];
    for (const id of ['gift-candidates','followup-questions','recipient-summary']) $(id).replaceChildren();
    for (const opt of $('gift-recipient').options) opt.textContent=opt.value==='self'?'我自己':'对方';
    dispose=undefined;
  }, {once:true});
  on($('back-to-profiles'),'click',()=>{controller.abort(); onBack();});
  return dispose;
}
