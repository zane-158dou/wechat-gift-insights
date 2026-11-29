import {buildPortraitContext, contextInput, contextOutput} from './portrait-context.mjs';

// Extraction and audit use one speaker at a time. Context review uses both sides.
const BATCH_BUDGET = 11500;
const BATCH_ROWS = 100;
const CONTEXT_MARGIN = 160;
const REVIEW_BATCH = 48;
const REPORT_LIMIT = 24;
const MAX_QUOTE = BATCH_BUDGET - 100;
const length = value => [...value].length;
const short = (value, max) => typeof value === 'string' && !!value.trim() && length(value) <= max;
const validId = id => Number.isSafeInteger(id) || short(id, 96);
const bad = () => { throw new TypeError('报告片段格式无效。'); };
const invalid = () => { throw Object.assign(new Error('模型返回的报告格式无效。'), {code:'MODEL_OUTPUT_INVALID'}); };

export function reportInput(stage, data) {
  if (stage === 'context') return contextInput(data);
  const items = stage === 'extract' ? data.rows : data.candidates;
  if (!Array.isArray(items) || !items.length || items.length > (stage === 'extract' ? BATCH_ROWS : REVIEW_BATCH)) bad();
  if (stage === 'extract') {
    const ids = new Set();
    let cost = 0;
    return items.map(({id, text, date}) => {
      if (!validId(id) || ids.has(id) || !short(text, MAX_QUOTE) ||
          typeof date !== 'string' || date.length > 128 ||
          (cost += length(text) + 70) > BATCH_BUDGET) bad();
      ids.add(id);
      return {id, text, date};
    });
  }
  return items.map(({fact, quote, topic, context, date}) => {
    if (!short(fact, 250) || !short(topic, 30) || !short(quote, MAX_QUOTE) ||
        !short(context, MAX_QUOTE + 2 * CONTEXT_MARGIN) || !context.includes(quote) ||
        typeof date !== 'string' || date.length > 128) bad();
    return {fact, quote, topic, context, date};
  });
}

// Preserve the browser-facing zero-based indices while the provider uses the
// same one-based keys and field names as the Memobase Demo.
export function reportProviderInput(stage, items) {
  if (stage !== 'audit') return items;
  return items.map(({fact, quote, date, context}, i) => ({key:i+1, fact, quote, date, message:context}));
}

export function reportProviderOutput(stage, output, items) {
  if (stage !== 'audit') return reportOutput(stage, output, items);
  const keep = output?.keep;
  if (!Array.isArray(keep) || keep.some(key => !Number.isInteger(key) || key < 1 || key > items.length)) invalid();
  return {keep:[...new Set(keep.slice(0, REPORT_LIMIT).map(key => key-1))]};
}

function reportOutput(stage, output, items) {
  if (stage === 'context') return contextOutput(output,items);
  if (stage === 'audit') {
    if (!Array.isArray(output?.keep) || output.keep.length > REPORT_LIMIT ||
        output.keep.some(index => !Number.isInteger(index) || index < 0 || index >= items.length)) invalid();
    return {keep:[...new Set(output.keep)]};
  }
  if (!Array.isArray(output?.facts)) invalid();
  const sources = new Map(items.map(row => [row.id, row]));
  const facts = [];
  for (const item of output.facts) {
    if (!item || typeof item !== 'object') continue;
    const {id, quote, fact, topic} = item;
    const row = sources.get(id);
    if (!row || !short(quote, MAX_QUOTE) || !row.text.includes(quote) ||
        !short(fact, 250) || !short(topic, 30)) continue;
    facts.push({id, date:row.date, quote, fact:fact.trim(), topic:topic.trim()});
  }
  return {facts};
}

/** Port of core.py make_batches, including its cost per record and code-point budget. */
export function* makeReportBatches(rows, side) {
  let batch = [];
  let cost = 0;
  for (const row of rows) {
    if (row.side !== side || row.eligible !== true) continue;
    const characters = [...row.text];
    for (let offset = 0; offset < characters.length; offset += MAX_QUOTE) {
      const piece = characters.slice(offset, offset + MAX_QUOTE);
      const text = piece.join('');
      // A whitespace-only fragment carries no evidence and cannot be submitted.
      if (!text.trim()) continue;
      const size = piece.length + 70;
      if (batch.length && (cost + size > BATCH_BUDGET || batch.length >= BATCH_ROWS)) {
        yield batch;
        batch = [];
        cost = 0;
      }
      batch.push({id:row.id, text, date:row.date ?? ''});
      cost += size;
    }
  }
  if (batch.length) yield batch;
}

function evidenceContext(text, quote) {
  const start = text.indexOf(quote);
  const before = [...text.slice(0, start)].slice(-CONTEXT_MARGIN).join('');
  const after = [...text.slice(start+quote.length)].slice(0, CONTEXT_MARGIN).join('');
  return before + quote + after;
}

function waitForRetry(seconds, signal) {
  return new Promise((resolve, reject) => {
    const stop = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, seconds * 1000);
    signal?.addEventListener('abort', stop, {once:true});
    if (signal?.aborted) stop();
  });
}

const retryable = new Set(['MODEL_OUTPUT_INVALID','MODEL_OUTPUT_TRUNCATED','MODEL_STREAM_INTERRUPTED',
  'MODEL_TASK_TIMEOUT','MODEL_PROVIDER_CONNECT','MODEL_TRANSPORT']);

function reportRequester({mode, provider, model, api_key, consent, signal, onProgress} = {}) {
  signal?.throwIfAborted();
  if (consent !== true || !['custom','cloud'].includes(mode)) throw new Error('请选择模型，并确认双方同意向供应商发送片段。');
  const config = mode === 'cloud' ? {tier:'free'} : {tier:'pro', provider, model, api_key};
  return async function request(stage, data) {
    const items = reportInput(stage, data);
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      let response, result;
      try {
        response = await fetch('/api/models/report-' + stage, {method:'POST', credentials:'same-origin', redirect:'error', signal,
          headers:{'content-type':'application/json','x-wgi-request':'1'},
          body:JSON.stringify({...config, consent:true, remote_consent:true, ...(stage === 'context' ? items : data)})});
        result = await response.json();
      } catch {
        signal?.throwIfAborted();
        throw Object.assign(new Error('报告请求没有返回完整结果。'), {code:'MODEL_TRANSPORT',status:response?.status});
      }
      signal?.throwIfAborted();
      const wait = Number(result?.retry_after_seconds);
      if (attempt < 2 && response.status === 429 && result?.code === 'MODEL_RATE_LIMIT' &&
          Number.isInteger(wait) && wait >= 1 && wait <= 60) {
        onProgress?.('站点限流，等待 ' + wait + ' 秒后继续当前批次…');
        await waitForRetry(wait, signal);
        continue;
      }
      if (!response.ok) throw Object.assign(new Error(result?.error || '报告模型请求失败。'), {code:result?.code, status:response.status});
      return reportOutput(stage, result, items);
    }
  };
}

export async function generateReports(parsed, {signal,onProgress,checkpoint=[],...options} = {}) {
  const request = reportRequester({...options,signal,onProgress});
  let step = 0;

  async function recover(stage, data, depth = 0) {
    const key = stage === 'extract' ? 'rows' : 'candidates';
    for (let attempt = 0; ; attempt++) {
      try {
        return await request(stage, data);
      } catch (error) {
        signal?.throwIfAborted();
        const transient = retryable.has(error.code);
        const shouldSplit = error.status === 413 || error.code === 'MODEL_OUTPUT_TRUNCATED';
        if (!transient && !shouldSplit) throw error;
        if (attempt === 0 && !shouldSplit) {
          onProgress?.(stage === 'audit' ? '正在重试当前复核批次…' : '正在重试当前提取批次…');
          continue;
        }
        const rows = data[key];
        if (rows.length < 2 || depth >= 4) throw error;
        onProgress?.(stage === 'audit' ? '当前复核批次已拆小，正在继续…' : '当前提取批次已拆小，正在继续…');
        const middle = Math.ceil(rows.length / 2);
        const first = await recover(stage, {[key]:rows.slice(0, middle)}, depth+1);
        const second = await recover(stage, {[key]:rows.slice(middle)}, depth+1);
        if (stage === 'extract') return {facts:[...first.facts,...second.facts]};
        return {keep:[...first.keep,...second.keep.map(index => index+middle)].slice(0, REPORT_LIMIT)};
      }
    }
  }

  async function ask(stage, data) {
    signal?.throwIfAborted();
    const index = step++;
    if (checkpoint[index]) return checkpoint[index];
    const result = await recover(stage, data);
    checkpoint[index] = result;
    return result;
  }

  async function select(candidates) {
    const {keep} = await ask('audit', {candidates});
    const selected = new Set(keep);
    return candidates.filter((_, i) => selected.has(i));
  }

  const reports = [];
  for (const side of [0,1]) {
    const name = parsed.names[side];
    const levels = [[]];
    let index = 0;
    for (const rows of makeReportBatches(parsed.rows, side)) {
      onProgress?.('正在分析' + name + '的发言 · 第 ' + (++index) + ' 批');
      const {facts} = await ask('extract', {rows});
      const textById = new Map(rows.map(row => [row.id, row.text]));
      for (const fact of facts) {
        levels[0].push({...fact, context:evidenceContext(textById.get(fact.id),fact.quote)});
        for (let level = 0; levels[level].length >= REVIEW_BATCH; level++) {
          onProgress?.('正在核对' + name + '的原话');
          const reviewed = await select(levels[level].splice(0, REVIEW_BATCH));
          (levels[level+1] ??= []).push(...reviewed);
        }
      }
    }
    onProgress?.('正在核对' + name + '的原话');
    const byEvidence = new Map();
    for (const group of levels.reverse()) for (const fact of group) {
      byEvidence.set(JSON.stringify([fact.id,fact.fact]),fact);
    }
    let candidates = [...byEvidence.values()];
    while (candidates.length > REVIEW_BATCH) {
      const reduced = [];
      for (let offset = 0; offset < candidates.length; offset += REVIEW_BATCH) {
        reduced.push(...await select(candidates.slice(offset, offset+REVIEW_BATCH)));
      }
      candidates = reduced;
    }
    const reviewed = candidates.length ? await select(candidates) : [];
    reports.push({name, count:parsed.counts[side], facts:reviewed.map(({context,...fact}) => fact)});
  }
  signal?.throwIfAborted();
  return reports;
}

export async function reviewReportContext(parsed, reports, {recollection='', ...options} = {}) {
  const request = reportRequester(options);
  const input = buildPortraitContext(parsed.rows,reports,recollection);
  if (new Set(input.rows.map(row => row.side)).size < 2) {
    return {sampledCount:0,profiles:[{side:0,insights:[]},{side:1,insights:[]}]};
  }
  const {profiles} = await request('context',input);
  const rows = new Map(input.rows.map(row => [row.id,row]));
  const nativeIds = new Map(parsed.rows.filter(row => rows.has(row.id)).map(row => [row.id,row.serverId]));
  function evidence(items) {
    return items.map(item => {
      const {side,date,reply_to,quote_preview} = rows.get(item.id);
      const quoted = rows.get(reply_to);
      return {...item,side,date,serverId:nativeIds.get(item.id),quote_preview,reply:quoted && {
        id:quoted.id,side:quoted.side,date:quoted.date,text:quoted.text,serverId:nativeIds.get(quoted.id),
      }};
    });
  }
  return {sampledCount:input.rows.length,profiles:profiles.map(({side,insights}) => ({
    side,insights:insights.map(point => ({...point,evidence:evidence(point.evidence),counter_evidence:evidence(point.counter_evidence)})),
  }))};
}
