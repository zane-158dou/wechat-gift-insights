import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { AnalysisSession } from '../hosted/core.mjs';

// Exercise the real orchestration with a minimal DOM. Model factories and delayed
// worker replies are controlled here; these tests make no claim of GPU inference.
const source = readFileSync(new URL('../hosted/public/app.js', import.meta.url), 'utf8').replace(/\ninitialize\(\);\s*$/, '\n');
function harness() {
  class Element {
    constructor() {
      this.value = ''; this.checked = false; this.textContent = ''; this.children = [];
      this.handlers = new Map(); this.attributes = new Map(); this.dataset = {};
      const classes = new Set();
      this.classList = { toggle(name, force) { force ? classes.add(name) : classes.delete(name); }, contains(name) { return classes.has(name); }, add(name) { classes.add(name); }, remove(name) { classes.delete(name); } };
    }
    setAttribute(name, value) { this.attributes.set(name, value); }
    removeAttribute(name) { this.attributes.delete(name); }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    addEventListener(name, handler) { this.handlers.set(name, handler); }
    focus() {} scrollIntoView() {} close() {} showModal() {} reset() {}
    reportValidity() { return true; }
    closest() { return null; }
  }
  const elements = new Map();
  const element = key => { if (!elements.has(key)) elements.set(key, new Element()); return elements.get(key); };
  const document = { querySelector: element, querySelectorAll: () => [], createElement: () => new Element(), createTextNode: text => String(text), addEventListener() {}, activeElement: null };
  const timers = new Map(); let timerSequence = 0;
  const context = vm.createContext({ document, window: { addEventListener() {}, scrollTo() {} }, Node: Element, navigator: {}, AbortController, DOMException, Intl, URL, Blob, File, TextDecoder, setTimeout(fn, delay) { const id = ++timerSequence; timers.set(id, {fn, delay}); return id; }, clearTimeout(id) { timers.delete(id); }, console });
  vm.runInContext(source, context);
  return { context, element, run: code => vm.runInContext(code, context), async flush(delay=140) { for (const [id, timer] of [...timers]) if (timer.delay === delay) { timers.delete(id); await timer.fn(); } } };
}
function deferred() { let resolve, reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; }
const tick = () => new Promise(resolve => queueMicrotask(resolve));
const visibleText = item => typeof item === 'string' ? item : [item?.textContent, ...(item?.children || []).map(visibleText)].filter(Boolean).join(' ');

async function importedPage(text = '我：我想买露营灯。\n对方：我喜欢手冲咖啡。\n对方：我想买便携磨豆机。\n对方：我喜欢绿茶。\n对方：我已经有手冲壶。') {
  const h = harness();
  const session = new AnalysisSession();
  await session.dispatch('inspect', { format: 'txt', text });
  const imported = await session.dispatch('import', {self_name:'我', partner_name:'对方'});
  Object.assign(h.context, { session, imported, modelCalls: [] });
  h.element('#gift-recipient').value = 'partner';
  h.element('#gift-budget').value = '300';
  h.element('input[name="occasion"]:checked').value = '生日';
  h.element('#consent').checked = true;
  h.run(`state.config = {free:{available:true,requires_webgpu:true,mode:'browser',cloud_configured:true},pro:{mode:'trial',available:true},user:{signed_in:false}};
    state.conversation = imported.summary; state.preview = imported.preview; navigator.gpu = {};
    workerCall = (type, payload) => session.dispatch(type, payload);
    loadDefaultRuntime = async () => {modelCalls.push('device'); throw new Error('test device failure')};
    api = async () => {modelCalls.push('remote'); throw new Error('test remote failure')};
    refreshModelOptions(); bindEvents();`);
  return h;
}

test('the preview button generates rules profiles without a model on every configured tier', async () => {
  for (const plan of ['free', 'hosted', 'pro']) {
    const h = await importedPage();
    h.context.selected = plan;
    h.run("state.plan=selected; state.config.free.mode='cloud';state.config.user.signed_in=true;state.custom.apiKey='example-key';refreshModelOptions()");
    await h.element('#analyze-button').handlers.get('click')();
    assert.equal(h.run('state.sourceReport?.semantic.mode'), 'local-rules', plan);
    assert.equal(h.run('state.step'), 2, plan);
    assert.deepEqual(h.context.modelCalls, []);
  }
});

test('cloud sign-in, device download and remote consent match the explicitly selected model', async () => {
  const h = await importedPage();
  await h.run("analyze('rules')");
  h.run("refreshModelOptions()");
  assert.equal(h.element('#hosted-signin').classList.contains('hidden'), false);
  assert.match(h.element('#model-description').textContent, /278\s*MB/i);
  h.run("state.config.free.cloud_configured=false;refreshModelOptions()");
  assert.equal(h.element('#hosted-signin').classList.contains('hidden'), true);
  h.run("state.config.free.cloud_configured=true;state.config.free.mode='cloud';state.config.user.signed_in=true;state.plan='hosted';refreshModelOptions()");
  assert.equal(h.element('#hosted-signin').classList.contains('hidden'), true);
  assert.equal(h.element('#remote-consent-label').classList.contains('hidden'), false);
  await h.run("analyze('model')");
  assert.deepEqual(h.context.modelCalls, []);
  h.element('#remote-consent').checked = true;
  await h.run("analyze('model')");
  assert.ok(h.context.modelCalls.includes('remote'));
  assert.ok(!h.context.modelCalls.includes('device'));
});

const checkboxes = root => (root.children || []).flatMap(child =>
  child?.attributes?.get('type') === 'checkbox' ? [child] : checkboxes(child));
function check(input) {
  input.checked = true;
  input.handlers.get('change')();
}

test('gift review shows at most two attributed positive quotes and confirms both through recommendation and export', async () => {
  const h = await importedPage();
  await h.run("analyze('rules');");
  h.run('setStep(3)');
  const candidates = h.element('#gift-candidates');
  assert.equal(checkboxes(candidates).length, 2);
  assert.match(visibleText(candidates), /我想买便携磨豆机/);
  assert.doesNotMatch(visibleText(candidates), /我想买露营灯|我已经有手冲壶/);
  assert.ok(checkboxes(candidates).every(input => !input.checked));
  await h.run('recommend()');
  assert.equal(h.run('state.latestReport.gifts.ideas.length'), 0);
  for (const input of checkboxes(candidates)) check(input);
  await h.run('recommend()');
  const result = h.run('state.latestReport');
  assert.equal(result.profiles.partner.preferences.filter(p => p.level === 'user_confirmed').length, 2);
  assert.ok(result.gifts.ideas.some(item => item.title.includes('磨豆机')));
  assert.ok(result.gifts.excluded_terms.includes('手冲壶'));
  assert.doesNotMatch(visibleText(h.element('#gift-results').children[0]), /0 件商品/);
  h.run("download=content=>{globalThis.saved=JSON.parse(content)}");
  await h.run("exportReport('json')");
  assert.equal(h.context.saved.gifts.recipient, 'partner');
  assert.ok(h.context.saved.gifts.ideas.some(item => item.evidence.some(e => e.quote.includes('我想买便携磨豆机'))));
});

test('gift selection and typed wishes follow the recipient and survive a failed recommendation', async () => {
  const h = await importedPage('我：我想买露营灯。\n对方：今天放晴了。');
  await h.run("analyze('rules')");
  h.run('setStep(3)');
  assert.equal(checkboxes(h.element('#gift-candidates')).length, 0);
  const wish = h.element('#gift-wish');
  wish.value = '陶艺体验'; wish.handlers.get('input')?.();
  const role = h.element('#gift-recipient');
  role.value = 'self'; role.handlers.get('change')();
  assert.equal(h.element('#gift-wish').value, '');
  assert.match(visibleText(h.element('#gift-candidates')), /我想买露营灯/);
  check(checkboxes(h.element('#gift-candidates'))[0]);
  role.value = 'partner'; role.handlers.get('change')();
  assert.equal(wish.value, '陶艺体验');
  h.run("state.catalog={products:[{url:'invalid'}]}");
  await h.run('recommend()');
  assert.equal(h.run('state.edits.length'), 0);
  assert.equal(wish.value, '陶艺体验');
  h.run("state.catalog=null");
  await h.run('recommend()');
  const result = h.run('state.latestReport');
  const confirmed = result.profiles.partner.preferences.find(p => p.label === '陶艺体验');
  assert.equal(confirmed.kind, 'want');
  assert.equal(confirmed.evidence.length, 0);
  assert.ok(result.gifts.ideas.some(item => item.title === '陶艺体验'));
  assert.ok(result.profiles.self.preferences.every(p => p.level !== 'user_confirmed'));
  role.value = 'self'; role.handlers.get('change')();
  assert.equal(checkboxes(h.element('#gift-candidates'))[0].checked, true);
});

test('optional model failures and a return to preview keep the reviewed report and gift usable', async () => {
  const h = await importedPage();
  await h.run("analyze('rules')");
  h.run("addEdit({role:'partner',action:'add',kind:'want',label:'便携磨豆机'})");
  await h.run("analyze('model')");
  assert.equal(h.run("reviewedReport().profiles.partner.preferences.find(p=>p.label==='便携磨豆机').level"), 'user_confirmed');
  await h.run('recommend()');
  const before = h.run('state.latestReport.gifts');
  assert.ok(before.ideas.some(item => item.title.includes('磨豆机')));
  h.run("setStep(2);setStep(1)");
  await h.element('#analyze-button').handlers.get('click')();
  assert.equal(h.run("reviewedReport().profiles.partner.preferences.find(p=>p.label==='便携磨豆机').level"), 'user_confirmed');
  h.run("download=content=>{globalThis.saved=JSON.parse(content)}");
  await h.run("exportReport('json')");
  assert.deepEqual([...h.context.saved.gifts.excluded_terms], [...before.excluded_terms]);
  assert.equal(h.context.saved.gifts.ideas.length, before.ideas.length);
});

test('a paused AI upgrade retains the current gift and a successful retry reapplies existing edits and exclusions', async () => {
  const h = await importedPage(), started = deferred(), response = deferred();
  Object.assign(h.context, { started, response });
  await h.run("analyze('rules')");
  h.run("addEdit({role:'partner',kind:'want',action:'add',label:'陶艺体验'});");
  h.element('#gift-exclude').value = '香薰';
  await h.run('recommend()');
  h.run("localEngine = async () => ({complete: async () => {started.resolve();return response.promise}})");
  const upgrading = h.run("analyze('model')");
  await started.promise;
  assert.equal(h.run("reviewedReport()?.profiles.partner.preferences.some(p=>p.label==='陶艺体验'&&p.level==='user_confirmed')"), true);
  h.run('cancelTask()');
  response.resolve({events:[]});
  await upgrading;
  assert.ok(h.run("state.latestReport?.gifts.ideas.some(i=>i.title==='陶艺体验')"));
  h.run("download=content=>{globalThis.saved=JSON.parse(content)}");
  await h.run("exportReport('json')");
  assert.ok(h.context.saved.gifts?.ideas.some(i=>i.title==='陶艺体验'));
  h.run("localEngine=async()=>({complete:async(_input,{task})=>task==='synthesis'?{profiles:Object.fromEntries(['self','partner'].map(role=>[role,{behavior_patterns:[],gifting_style:[],personality_hypotheses:[]}]))}:{events:[]}})");
  await h.run("analyze('model',true)");
  assert.equal(h.run('state.modelRun.finished'), true, JSON.stringify(h.run('state.modelRun')));
  assert.ok(h.run("state.latestReport.gifts.ideas.some(i=>i.title==='陶艺体验')"));
  assert.ok(h.run("state.latestReport.gifts.excluded_terms.includes('香薰')"));
});

test('switching from a ZIP upload to pasted text restores a valid format and upload limits', () => {
  const h = harness();
  h.run("bindEvents(); state.sourceFile={name:'chat.zip'};state.sourceFormat='zip';state.inspected={message_count:20};state.messageEdits.set('m1',{text:'old'});");
  h.element('#input-format').value = 'zip';
  h.element('#remove-upload').handlers.get('click')();
  assert.equal(h.element('#input-format').value, 'txt');
  assert.equal(h.run('state.sourceFormat'), 'txt');
  assert.equal(h.run('state.messageEdits.size'), 0);
  assert.equal(h.run('state.inspected'), null);
  assert.match(h.element('#upload-caption').textContent, /ZIP（≤512 MiB/);
  assert.match(h.element('#upload-caption').textContent, /≤32 MiB/);
});

test('a late old worker edit cannot repopulate a replaced conversation', async () => {
  const h = harness(), reply = deferred(); h.context.reply = reply.promise;
  h.run('workerCall = () => reply');
  const mutation = h.run("enqueueMutation('edit',{message_id:'m1',text:'old'})");
  await tick();
  h.run('invalidatePreview();');
  reply.resolve({ summary: { message_count: 99 } });
  await assert.rejects(mutation, { name: 'AbortError' });
  assert.equal(h.run('state.conversation'), null);
});

test('a late model initialization cannot restore a cleared session or clear a new initialization', async () => {
  const h = harness(), first = deferred(), second = deferred();
  const oldEngine = { disposed: false, dispose() { this.disposed = true; } };
  const newEngine = { disposed: false, dispose() { this.disposed = true; } };
  h.context.factories = [first.promise, second.promise];
  h.run('loadDefaultRuntime = async () => ({createDefaultEngine: () => factories.shift()})');
  const oldTask = h.run('localEngine(new AbortController().signal)'); await tick();
  h.run('state.generation++; disposeLocalEngine();');
  const newTask = h.run('localEngine(new AbortController().signal)'); await tick();
  first.resolve(oldEngine);
  await assert.rejects(oldTask, { name: 'AbortError' });
  assert.equal(oldEngine.disposed, true);
  assert.equal(h.run('Boolean(state.localEnginePromise)'), true);
  assert.equal(h.run('state.localEngine'), null);
  second.resolve(newEngine);
  assert.equal(await newTask, newEngine);
  assert.equal(h.run('state.localEngine'), newEngine);
});

test('retry replaces an engine already disposed by the runtime', async () => {
  const h = harness(), replacement = { disposed: false };
  h.context.replacement = replacement;
  h.run('state.localEngine={disposed:true}; loadDefaultRuntime=async()=>({createDefaultEngine:async()=>replacement})');
  assert.equal(await h.run('localEngine(new AbortController().signal)'), replacement);
});

test('clearing a session during a catalog read prevents late private data restoration', async () => {
  const h = harness(), read = deferred(); h.context.file = {size:20,text:()=>read.promise};
  const task = h.run('importCatalog(file)');
  h.run('clearSession()');
  read.resolve('[{"name":"old private catalog"}]'); await task;
  assert.equal(h.run('state.catalog'), null);
  assert.match(h.element('#upload-caption').textContent, /ZIP（≤512 MiB/);
});

test('source badges distinguish rule candidates, verified quotations, and user confirmation', () => {
  const h = harness();
  const candidate = h.run("preferenceCard('partner',{kind:'want',label:'折叠水杯',source:'rules',level:'inferred',evidence:[]})");
  assert.match(visibleText(candidate), /规则候选 · 待确认/);
  assert.doesNotMatch(visibleText(candidate), /本人表达|模型推测/);
  const confirmed = h.run("preferenceCard('partner',{kind:'want',label:'折叠水杯',source:'rules',level:'user_confirmed',evidence:[]})");
  assert.match(visibleText(confirmed), /用户已确认/);
  assert.doesNotMatch(visibleText(confirmed), /规则候选|必须确认/);
  const model = h.run("preferenceCard('partner',{kind:'want',label:'折叠水杯',source:'model-event',level:'direct',evidence:[]})");
  assert.match(visibleText(model), /原话表达 · 模型识别/);
  const style = h.run("observation({label:'安静庆祝',level:'inferred',source:'rules',evidence:[]})");
  assert.match(visibleText(style), /规则候选 · 待确认/);
  assert.doesNotMatch(visibleText(style), /对话观察/);
  const downgradedEvent=h.run("eventCard({label:'安静庆祝',stance:'explicit',level:'inferred',evidence:[]})");
  assert.match(visibleText(downgradedEvent),/情境推测 · 待确认/);
  assert.doesNotMatch(visibleText(downgradedEvent),/本人明确|原话表达/);
});

test('remaining follow-up questions are reachable beyond the previous five-question cutoff', () => {
  const h = harness();
  h.context.report = { profiles: {}, questions: Array.from({length:7},(_,i)=>({id:'q'+i,role:'partner',question:'虚构核对问题'+i,options:['符合','不确定']})) };
  h.element('#gift-recipient').value = 'partner';
  h.run('state.sourceReport=report; renderQuestions()');
  assert.match(visibleText(h.element('#followup-questions')), /虚构核对问题6/);
});

test('editing at the cap cannot remove the old preference without adding its replacement', () => {
  const h = harness();
  h.run("state.edits=Array.from({length:189},()=>({role:'partner',action:'add',kind:'like',label:'绿茶'}));state.editor={role:'partner',preference:{kind:'like',label:'绿茶'}};");
  h.element('#edit-preference-label').value = '红茶'; h.element('#edit-preference-kind').value = 'like';
  h.run('savePreference()');
  assert.equal(h.run('state.edits.length'),189);
  assert.equal(h.run('state.edits.some(e=>e.action==="remove")'),false);
});

test('confirming a candidate and immediately recommending preserves the accepted correction', async () => {
  const h = harness(), session = new AnalysisSession();
  await session.dispatch('inspect',{format:'txt',text:'我：周末有什么打算？\n对方：我想买便携磨豆机。'});
  await session.dispatch('import',{self_name:'我',partner_name:'对方'});
  const report = await session.dispatch('analyze');
  h.context.session=session;h.context.report=report;
  h.element('#gift-recipient').value='partner'; h.element('#gift-budget').value='300';h.element('input[name="occasion"]:checked').value='生日';
  h.run("workerCall=(type,payload)=>session.dispatch(type,payload);state.sourceReport=report;state.step=3;addEdit({role:'partner',action:'add',kind:'want',label:'便携磨豆机'});");
  await h.run('recommend()');
  assert.equal(h.run('state.acceptedEdits.length'),1);
  assert.equal(h.run("reviewedReport().profiles.partner.preferences.some(p=>p.label==='便携磨豆机'&&p.level==='user_confirmed')"),true);
  assert.ok(h.run('state.latestReport.gifts.ideas.length')>0);
  h.run("workerCall=async()=>{throw new Error('synthetic review failure')};addEdit({role:'partner',action:'add',kind:'like',label:'夜光贴纸'});");
  await h.flush();
  assert.equal(h.run('state.edits.length'),1);
  assert.equal(h.run('state.edits[0].label'),'便携磨豆机');
  assert.equal(h.run("reviewedReport().profiles.partner.preferences.some(p=>p.label==='便携磨豆机'&&p.level==='user_confirmed')"),true);
});

test('changing model credentials cancels the old connection check and ignores its late reply', async () => {
  const h = harness(), old = deferred(), latest = deferred(); h.context.responses=[old.promise,latest.promise];h.context.checkSignals=[];
  h.run("state.config={pro:{mode:'trial',available:true}};api=(_p,_body,{signal})=>{checkSignals.push(signal);return responses.shift()};bindEvents();");
  h.element('#custom-provider').value='qwen';h.element('#custom-model').value='test-model';h.element('#custom-api-key').value='synthetic-test-key';
  const first=h.run('checkCustomModel()');await tick();
  h.element('#custom-api-key').handlers.get('input')();
  assert.equal(h.context.checkSignals[0].aborted,true);
  const second=h.run('checkCustomModel()');await tick();
  old.resolve({model:'old-model',elapsed_ms:1});await first;
  assert.doesNotMatch(h.element('#model-test-status').textContent,/old-model/);
  assert.equal(h.element('#check-custom-model').disabled,true);
  latest.resolve({model:'new-model',elapsed_ms:2});await second;
  assert.match(h.element('#model-test-status').textContent,/new-model/);
  assert.equal(h.element('#check-custom-model').disabled,false);
});

test('clearing a session cancels the connection check and cannot restore a success message', async () => {
  const h=harness(), pending=deferred();h.context.reply=pending.promise;h.context.signals=[];
  h.run("state.config={pro:{mode:'trial',available:true}};api=(_p,_body,{signal})=>{signals.push(signal);return reply};");
  h.element('#custom-provider').value='qwen';h.element('#custom-model').value='test-model';h.element('#custom-api-key').value='synthetic-test-key';
  const task=h.run('checkCustomModel()');await tick();h.run('clearSession()');
  assert.equal(h.context.signals[0].aborted,true);
  pending.resolve({model:'old-model'});await task;
  assert.equal(h.element('#model-test-status').textContent,'');
  assert.equal(h.element('#custom-api-key').value,'');
});
