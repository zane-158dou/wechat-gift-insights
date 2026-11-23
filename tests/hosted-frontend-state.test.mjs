import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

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
    closest() { return null; }
  }
  const elements = new Map();
  const element = key => { if (!elements.has(key)) elements.set(key, new Element()); return elements.get(key); };
  const document = { querySelector: element, querySelectorAll: () => [], createElement: () => new Element(), createTextNode: text => String(text), addEventListener() {}, activeElement: null };
  const context = vm.createContext({ document, window: { addEventListener() {}, scrollTo() {} }, Node: Element, navigator: {}, AbortController, DOMException, Intl, URL, Blob, File, TextDecoder, setTimeout: () => 1, clearTimeout() {}, console });
  vm.runInContext(source, context);
  return { context, element, run: code => vm.runInContext(code, context) };
}
function deferred() { let resolve, reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; }
const tick = () => new Promise(resolve => queueMicrotask(resolve));

test('free users without WebGPU get a usable and honestly labelled primary action', async () => {
  const h = harness();
  h.run("state.config = {free:{available:true,requires_webgpu:true,mode:'browser'},pro:{mode:'trial',available:true}}; state.conversation={message_count:2}; refreshModelOptions(); bindEvents();");
  assert.equal(h.element('#analyze-button').disabled, false);
  assert.equal(h.element('#analyze-button').textContent, '生成免费基础报告');
  assert.match(h.element('#model-description').textContent, /基础分析使用规则，不调用大模型/);
  h.run('analyze = mode => {globalThis.calledMode = mode;}');
  h.element('#analyze-button').handlers.get('click')();
  assert.equal(h.context.calledMode, 'rules');
  assert.match(h.element('#pro-plan-state').textContent, /暂不收费/);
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
