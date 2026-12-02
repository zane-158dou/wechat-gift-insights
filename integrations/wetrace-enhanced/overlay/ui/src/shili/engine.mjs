import { LIMITS, ROLES, anonymize, timestamp, normalizeRecords, analyzeConversation, reviewReport, recommendForReport } from './vendor/core.mjs';

// Only the Go BuildShiliChat envelope is accepted. Do not pass arbitrary importer
// rows through: quotedContent is the *other* speaker's text, not reply evidence.
export function prepareShili(payload, { signal, peer } = {}) {
  const check = () => { signal?.throwIfAborted(); return false; };
  check();
  const json = typeof payload === 'string' ? payload : JSON.stringify(payload);
  if (!json || json.length > LIMITS.max_input_bytes || new TextEncoder().encode(json).length > LIMITS.max_input_bytes)
    throw new Error('拾礼输入无效或超过 32 MiB。');
  const data = typeof payload === 'string' ? JSON.parse(json) : payload;
  const rows = data?.blob_data?.messages;
  if (data?.blob_type !== 'chat' || !Array.isArray(rows) || rows.length > LIMITS.max_messages)
    throw new Error('需要有效的拾礼双人聊天记录，最多 60000 条。');
  const senders = new Map(), seen = new Set();
  const records = rows.map(row => {
    if (!['user', 'assistant'].includes(row?.role)) throw new Error('缺少或无效的发送方向。');
    const own = row.role === 'user';
    if (!Number.isSafeInteger(row.source_row) || row.source_row < 1 || seen.has(row.source_row))
      throw new Error('缺少或重复的来源行号。');
    seen.add(row.source_row);
    const id = row.sender_id?.trim();
    if (!id || id !== row.sender_id || (peer && (own ? id === peer : id !== peer))) throw new Error('发送者账号与当前会话不符，无法可靠归属。');
    if (id) {
      if ((senders.has(own) && senders.get(own) !== id) || senders.get(!own) === id)
        throw new Error('双人聊天发送者和方向不一致。');
      senders.set(own, id);
    }
    if (typeof row.content !== 'string' || row.content.length > LIMITS.max_message_chars)
      throw new Error('消息内容无效或超过长度限制。');
    const text = row.type ? '' : anonymize(row.content, [row.alias, id]);
    // Upstream generates local evidence handles from source_row; these are NOT WeChat IDs.
    return { row: row.source_row, own, text, voice_transcript: row.voice_transcript === true, stamp: timestamp(row.created_at) };
  });
  if (![true,false].every(side => records.some(r => r.own === side && r.text.trim()))) throw new Error('所选范围缺少双方可分析的正文，请更换范围。');
  return { records, senderIds: [...senders.values()], check };
}

export async function analyzeShili(payload, options = {}) {
  const { records, check } = prepareShili(payload, options);
  const conversation = await normalizeRecords(records, 'json', { cancelled: check });
  const report = await analyzeConversation(conversation, { cancelled: check });
  check();
  const preferences = ROLES.flatMap(side => report.profiles[side].preferences.map(p => ({
    side, kind: p.kind, label: p.label, quote: p.evidence[0]?.quote ?? '', status: p.status,
  })));
  return { total: records.length, eligible: conversation.messages.length, preferences, report };
}

export function recommendShili(analysis, { occasion, budget, confirmedPreferences = [] }) {
  // Explicit user confirmation only. Do not silently promote rule candidates to facts.
  const edits = [...new Set(confirmedPreferences)].map(label => {
    const p = analysis.report.profiles.partner.preferences.find(p => p.label === label &&
      ['like', 'want'].includes(p.kind) && !['historical', 'conflicted', 'changed'].includes(p.status));
    if (!p) throw new Error('只能确认对方当前的兴趣或愿望候选。');
    return { action: 'add', role: 'partner', kind: p.kind, label };
  });
  const report = edits.length ? reviewReport(analysis.report, edits) : analysis.report;
  const { gifts } = recommendForReport(report, { recipient: 'partner', occasion, budget });
  return gifts.ideas.map(({ title, reason, price_note }) => ({ title, reason: `${reason}。${price_note}` }));
}
