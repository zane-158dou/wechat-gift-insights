import {recommendForReport, parseCatalog, expandAllergens, ownershipQuestion, validateGift} from '../core.mjs';

const kinds = {like:'喜欢', want:'想要', avoid:'避开', owns:'已有'};
const terms = value => String(value || '').split(/[，,、；;\n]/u).map(x => x.trim()).filter(Boolean);
const roleFor = side => side === 0 ? 'self' : 'partner';

// Categories are supplied by the evidence-validated model contract. Free text
// and unrelated personal facts are never converted to positive gift preferences.
export function giftCandidates(person) {
  return (person.facts || []).filter(item => {
    const kind = item.kind || item.category;
    if (!Object.hasOwn(kinds, kind) || !Array.isArray(item.evidence) || !item.evidence.length) return false;
    if (['like','want'].includes(kind) && (item.status !== 'current' || item.basis !== 'explicit' || item.confidence === 'low')) return false;
    return typeof item.topic === 'string' && item.topic.trim().length > 0 && item.topic.length <= 70;
  }).map((item, index) => ({...item,index,kind:item.kind || item.category,label:item.topic.trim()}));
}

export function recommendReportGifts(reports, side, {selected = [], dismissed_constraints = [], wish = '', ...gift}, catalog = []) {
  if (![0,1].includes(side) || !reports[side]) throw new Error('请选择有效的收礼人。');
  const person = reports[side], recipient = roleFor(side), candidates = giftCandidates(person);
  const profile = () => ({preferences:[], expressions:{}});
  const base = {profiles:{self:profile(), partner:profile()}, semantic:{}};
  const prefs = base.profiles[recipient].preferences;
  if(!Array.isArray(dismissed_constraints)||dismissed_constraints.some(index=>!Number.isInteger(index)||!candidates[index]||!['avoid','owns'].includes(candidates[index].kind)||!['historical','uncertain'].includes(candidates[index].status)))throw new Error('只有经你确认的过往或不确定限制可以移除。');
  const dismissed=new Set(dismissed_constraints);
  function add(kind, label, candidate, confirmed) {
    [label] = validateGift({budget:1, preferences:[label]}).preferences;
    const evidence = candidate ? candidate.evidence.map(e=>({message_id:e.id, timestamp:e.date || null, role:roleFor(e.side), quote:e.quote, source:'report', claim_id:candidate.claim_id})) : [];
    prefs.push({kind, label, level:confirmed ? 'user_confirmed' : 'direct', status:'active', source:candidate?'report':'user', claim_id:candidate?.claim_id, evidence, counter_evidence:candidate?.counter_evidence || [], support_count:evidence.length});
  }
  for (const label of gift.exclude || []) add('avoid', label, null, true);
  for (const c of candidates) {
    // Negative facts are protective defaults; they never become positive evidence just by submitting.
    if (['avoid','owns'].includes(c.kind) && !dismissed.has(c.index)) {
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
  return {engine:person.engine||'unknown',is_demo:person.engine==='demo',name:person.name, request:report.gift_request, preferences:report.profiles[recipient].preferences, gifts,dismissed_constraints:[...dismissed].map(index=>({claim_id:candidates[index].claim_id,label:candidates[index].label,prior_status:candidates[index].status,source:'user_confirmed_no_longer_applies'}))};
}

export function giftMarkdown({name, request, preferences, gifts:g,dismissed_constraints=[],engine,is_demo=false}) {
  const literal = s => String(s ?? '').replace(/[\r\n]/gu,' ').replace(/[\\`*_{}\[\]()#+.!|<>~&]/gu,'\\$&');
  const demo=is_demo||engine==='demo';
  const lines = [demo?'# 选礼记录 · 虚构演示':'# 选礼记录', '', ...(demo?['虚构演示 · 未调用模型 · 不代表上传聊天的分析或送礼结果。','']:[]), `收礼人：${literal(name)} · ${literal(g.occasion)} · 预算 ¥${g.budget_cny}`];
  if (request.deliver_by) lines.push('最晚送达：'+literal(request.deliver_by));
  lines.push('', '## 本次线索');
  for (const p of preferences) {
    lines.push(`- ${kinds[p.kind]}：${literal(p.label)}（${p.source==='user'?'手动补充':'报告线索'}）`);
    for (const e of p.evidence) lines.push(`  - 原话：${literal(e.quote)}`);
  }
  if(dismissed_constraints.length){lines.push('','## 经用户确认移除的过往限制');for(const c of dismissed_constraints)lines.push('- '+literal(c.label)+'（用户确认已不适用）');}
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
    const person = reports[side()]; $('recipient-summary').replaceChildren(node('h3',`收礼人：${person.name}`));
    if(person.engine==='demo'){const notice=node('p','虚构演示 · 未调用模型 · 不代表上传聊天的送礼结果。');notice.className='demo-banner';$('recipient-summary').append(notice);}
    const styles=(person.gift_styles||[]).filter(c=>c.status==='current');
    for(const warning of person.gift_warnings||[])$('recipient-summary').append(node('p',warning));
    for(const style of styles) $('recipient-summary').append(node('p','画像中的收礼方式：'+style.statement));
    const selectedStyle=styles.find(c=>c.basis==='explicit'&&[...$('gift-style').options].some(o=>o.value===c.gift_label));
    $('gift-style').value=selectedStyle?.gift_label||'';
    if(person.coverage && !person.coverage.complete)$('recipient-summary').append(node('small','当前为部分聊天画像，请再核对尚未发现的禁忌与已有物品。'));
    $('gift-review-hint').textContent = '这里只列出有原话支持的送礼相关结论。勾选并核对愿望或兴趣；禁忌与已有物品自动作为限制，未勾选也会保留。';
    const box = $('gift-candidates'); box.replaceChildren();
    const candidates=giftCandidates(person);if(!candidates.length)box.append(node('p','暂未找到可直接用于选礼的明确偏好。你可以补充已确认的愿望，其他人物事实不会自动变成喜好。'));
    rows = candidates.map(c => {
      const row = node('div'), check = node('input'), select = node('select'), label = node('input');
      row.className='typed-gift-candidate';check.type = 'checkbox';if(['avoid','owns'].includes(c.kind)){check.checked=true;check.disabled=true;} const caption = node('label'); caption.append(check, c.fact);
      for (const [value, text] of Object.entries(kinds)) select.add(new Option(text, value));
      select.value = c.kind; select.disabled=['avoid','owns'].includes(c.kind); select.setAttribute('aria-label', '线索类别');
      label.value = c.label; label.disabled=['avoid','owns'].includes(c.kind); label.maxLength = 70; label.setAttribute('aria-label', '具体物品或兴趣');
      row.append(caption,node('small',`${kinds[c.kind]} · ${c.status==='historical'?'过往线索，购买前确认':c.status==='uncertain'?'不确定，购买前确认':['avoid','owns'].includes(c.kind)?'自动保留的限制':'需你确认后使用'}`), node('blockquote', c.quote), select, label); box.append(row);
      const dismiss=node('input');dismiss.type='checkbox';
      if(['avoid','owns'].includes(c.kind)&&['historical','uncertain'].includes(c.status)){const control=node('label');control.append(dismiss,'我确认这条过往或不确定的限制已不适用');row.append(control);}
      return {index:c.index, check, select, label,dismiss};
    });
  }
  function result(record) {
    const g = record.gifts, box = $('gift-results'); box.replaceChildren(node('h3', `${record.name}的选礼记录`), node('p',g.next_step));
    function card(title, url, detail, reason, evidence, warnings) {
      const article = node('article'), link = node('a', title); link.href=url; link.target='_blank'; link.rel='noopener noreferrer';
      article.append(link, node('p',detail), node('p',reason));
      for (const e of evidence || []) article.append(node('small',`${reports[e.role==='self'?0:1].name} · 原消息 ${e.message_id}${e.timestamp?' · '+e.timestamp:''}`),node('blockquote',e.quote));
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
      latest = recommendReportGifts(reports,side(),{dismissed_constraints:rows.filter(r=>r.dismiss.checked).map(r=>r.index),selected:rows.filter(r=>r.check.checked&&!r.check.disabled).map(r=>({index:r.index,kind:r.select.value,label:r.label.value.trim()})),wish:val('gift-wish'),budget:val('gift-budget'), occasion:occasion()==='节日'?(val('festival-name')||'节日'):occasion(),deliver_by:val('gift-date'), intent:val('gift-intent'),style:val('gift-style'),preferences:terms(val('gift-preferences')),exclude:terms(val('gift-exclude')),answers},catalog);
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
