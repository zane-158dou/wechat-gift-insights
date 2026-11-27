// Wire format deliberately contains one speaker's evidence only. Names stay local.
const short = (s, n) => typeof s === 'string' && !!s.trim() && s.length <= n;
const validId = id => Number.isSafeInteger(id) || short(id, 96);
const bad = () => { throw new TypeError('报告片段格式无效。'); };
const complete = () => { throw new TypeError('模型未返回有效的报告复核结果。'); };

// Shared by the server and browser. Project onto this schema; never forward roles or prompts.
export function reportInput(stage, data) {
  const items = stage === 'extract' ? data.rows : data.candidates;
  if (!Array.isArray(items) || !items.length || items.length > (stage === 'extract' ? 24 : 36)) bad();
  if (stage === 'extract') {
    const ids = new Set(); let chars = 0;
    return items.map(({id, text, date}) => {
      if (!validId(id) || ids.has(id) || !short(text, 5000) || typeof date !== 'string' || date.length > 128 || (chars += text.length) > 5000) bad();
      ids.add(id); return {id, text, date};
    });
  }
  return items.map(({fact, quote, topic, context, date}, key) => {
    if (!short(fact, 250) || !short(topic, 30) || !short(quote, 200) || !short(context, 520) || !context.includes(quote) || typeof date !== 'string' || date.length > 128) bad();
    return {key, fact, quote, topic, context, date};
  });
}

export function reportOutput(stage, output, items) {
  if (stage === 'audit') {
    if (!Array.isArray(output?.keep) || output.keep.length > 24 || output.keep.some(k => !Number.isInteger(k) || k < 0 || k >= items.length)) complete();
    return {keep:[...new Set(output.keep)]};
  }
  if (!Array.isArray(output?.facts) || output.facts.length > 12) complete();
  const facts = [];
  for (const item of output.facts) {
    if (!item) continue;
    const {id, quote, fact, topic} = item;
    const row = items.find(r => r.id === id);
    if (!row || !short(quote, 200) || !row.text.includes(quote) || !short(fact, 250) || !short(topic, 30)) continue;
    facts.push({id, date:row.date, quote, fact:fact.trim(), topic:topic.trim()});
  }
  return {facts};
}

function* batches(rows, side) {
  let batch = [], size = 0;
  for (const row of rows) {
    if (row.side !== side || row.eligible !== true) continue;
    for (let i = 0; i < row.text.length; i += 5000) {
      const text = row.text.slice(i, i + 5000);
      if (!text.trim()) continue;
      if (size + text.length > 5000 || batch.length === 24) {yield batch; batch = []; size = 0;}
      batch.push({id:row.id, date:row.date ?? '', text}); size += text.length;
    }
  }
  if (batch.length) yield batch;
}

export async function generateReports(parsed, {mode, provider, model, api_key, consent, signal, onProgress} = {}) {
  signal?.throwIfAborted();
  if (consent !== true || !['custom','cloud'].includes(mode)) throw new Error('请选择模型，并确认双方同意向供应商发送片段。');
  const config = mode === 'cloud' ? {tier:'free'} : {tier:'pro', provider, model, api_key};
  async function ask(stage, data) {
    const items = reportInput(stage, data);
    for(let attempt=0;;attempt++){
      signal?.throwIfAborted();
      const response = await fetch('/api/models/report-' + stage, {method:'POST', credentials:'same-origin', redirect:'error', signal,
        headers:{'content-type':'application/json','x-wgi-request':'1'}, body:JSON.stringify({...config, consent:true, remote_consent:true, ...data})});
      const result = await response.json(); signal?.throwIfAborted();
      const wait = Number(result.retry_after_seconds);
      if(attempt<2&&response.status===429&&result.code==='MODEL_RATE_LIMIT'&&Number.isInteger(wait)&&wait>=1&&wait<=60){
        onProgress?.(`站点限流，${wait} 秒后继续当前批次…`);
        await new Promise((resolve,reject)=>{
          const stop=()=>{clearTimeout(timer);reject(signal.reason);};
          const timer=setTimeout(()=>{signal?.removeEventListener('abort',stop);resolve();},wait*1000);
          signal?.addEventListener('abort',stop,{once:true});if(signal?.aborted)stop();
        });
        continue;
      }
      if (!response.ok) throw Object.assign(new Error(result.error || '报告模型请求失败。'), {code:result.code, status:response.status});
      return reportOutput(stage, result, items);
    }
  }
  const reports = [];
  for (const side of [0,1]) {
    const name = parsed.names[side]; let candidates = [], index = 0, reviewed = false;
    async function audit() {
      onProgress?.(`正在核对${name}的原话`);
      const {keep} = await ask('audit', {candidates});
      candidates = candidates.filter((_, i) => keep.includes(i)); reviewed = true;
    }
    for (const rows of batches(parsed.rows, side)) {
      onProgress?.(`正在分析${name}的发言 · 第 ${++index} 批`);
      const {facts} = await ask('extract', {rows});
      for (const f of facts) {
        if (candidates.some(c => c.fact === f.fact || (c.id === f.id && c.quote === f.quote))) continue;
        const text = rows.find(r => r.id === f.id).text, pos = text.indexOf(f.quote);
        candidates.push({...f, context:text.slice(Math.max(0,pos-160), pos+f.quote.length+160)}); reviewed = false;
      }
      if (candidates.length > 24) await audit();
    }
    if (candidates.length && !reviewed) await audit();
    reports.push({name, count:parsed.counts[side], facts:candidates.map(({context,...fact}) => fact)});
  }
  signal?.throwIfAborted(); return reports;
}
