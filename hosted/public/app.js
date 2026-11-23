"use strict";
/* Shared render functions; orchestration follows below. */
function openPreferenceEditor(role, preference = null) {
  state.editor = { role, preference };
  $("#edit-preference-title").textContent = preference ? "确认或修改这条偏好" : `为${ROLES[role]}补充偏好`;
  $("#edit-preference-kind").value = preference?.kind || "like";
  $("#edit-preference-label").value = preference?.label || "";
  $("#edit-preference-dialog").showModal();
  $("#edit-preference-label").focus();
}

function savePreference() {
  const input = $("#edit-preference-label");
  if (!input.reportValidity()) return;
  const label = input.value.trim();
  if (!label) return;
  const kind = $("#edit-preference-kind").value;
  const { role, preference } = state.editor;
  try {
    if (preference && (preference.label !== label || preference.kind !== kind)) addEdit({ role, action: "remove", kind: preference.kind, label: preference.label });
    addEdit({ role, action: "add", kind, label });
    $("#edit-preference-dialog").close();
    renderProfiles();
    renderRecipient();
    toast("偏好修改已提交，将标记为用户确认。");
  } catch (error) { notify(error.message, true); }
}

function preferenceCard(role, preference) {
  const tags = node("span", {}, node("span", { class: `tag ${levelClass(preference.level)}`, text: LEVEL_NAMES[preference.level] || "待确认" }));
  if (STATUS_NAMES[preference.status]) tags.append(node("span", { class: `tag ${preference.status === "conflicted" ? "danger" : "neutral"}`, text: STATUS_NAMES[preference.status] }));
  const actions = node("div", { class: "preference-actions" });
  if (preference.level !== "user_confirmed" || preference.status === "conflicted") actions.append(node("button", { type: "button", text: "确认这条", onclick: () => {
    try { addEdit({ role, action: "add", kind: preference.kind, label: preference.label }); renderProfiles(); toast("已提交这条偏好的确认。"); }
    catch (error) { notify(error.message, true); }
  }}));
  actions.append(node("button", { type: "button", text: "修改", onclick: () => openPreferenceEditor(role, preference) }),
    node("button", { type: "button", class: "remove-preference", text: "移除", "aria-label": `移除${preference.label}`, onclick: () => {
      try { addEdit({ role, action: "remove", kind: preference.kind, label: preference.label }); renderProfiles(); toast("已移除这条线索。"); }
      catch (error) { notify(error.message, true); }
    }}));
  return node("article", { class: `preference ${preference.level}` },
    node("div", { class: "preference-top" }, node("span", { class: "preference-title", text: preference.label }), tags),
    evidence(preference.evidence), evidence(preference.counter_evidence, true),
    preference.level === "user_confirmed" && !list(preference.evidence).length ? node("p", { class: "field-hint", text: "由用户补充，不冒充聊天中出现过的原话。" }) : null, actions);
}

function category(title, number, children, count = null) {
  return node("section", { class: "profile-category" },
    node("h4", { class: "category-title" }, title, count == null ? null : node("span", { text: `${count} 条` })),
    ...children);
}

function observation(item, fallback) {
  if (typeof item === "string") return node("div", { class: "observation", text: item });
  const label = item.label || item.title || fallback || "观察线索";
  const detail = item.description || item.behavior || item.context || "";
  return node("div", { class: "observation" }, node("h5", { text: label }),
    node("span", { class: `tag ${levelClass(item.level)}`, text: LEVEL_NAMES[item.level] || "对话观察" }),
    item.context && item.behavior ? node("p", { text: `当${item.context}时：${item.behavior}` }) : detail && detail !== label ? node("p", { text: detail }) : null,
    evidence(item.evidence), evidence(item.counter_evidence, true));
}

function renderProfiles() {
  const report = reviewedReport();
  if (!report) return;
  const semantic = report.semantic || {};
  const modelUsed = semantic.mode === "model-assisted" || semantic.mode === "llm";
  const modelAttempted = Boolean(semantic.total_batches || semantic.failed_batches);
  const total = report.conversation?.message_count || 0;
  const synthesisLabels = { complete: "画像归纳完成", partial: "画像归纳部分完成", failed: "画像归纳失败，保留已核验线索", no_evidence: "证据不足，未进行画像归纳", skipped_limit: "归纳内容超限，未执行第二阶段", not_supported: "当前模型未提供第二阶段归纳" };
  const covered = semantic.model_messages_processed ?? semantic.processed_messages ?? semantic.messages_fully_processed ?? semantic.messages_considered ?? 0;
  const fullyCovered = semantic.model_messages_fully_processed ?? semantic.messages_fully_processed;
  const totalChars = semantic.chars_total ?? semantic.total_chars;
  const processedChars = semantic.chars_processed ?? semantic.processed_chars ?? 0;
  let coverage = modelUsed ? `基础扫描 ${total} 条 · LLM 精读涉及 ${covered} / ${total} 条消息${semantic.failed_batches ? ` · ${semantic.failed_batches} 批失败` : ""}${semantic.omitted_messages ? ` · ${semantic.omitted_messages} 条未发送` : ""}` : modelAttempted ? "浏览器规则预览 · 模型尚未完成，以下为基础线索" : "浏览器规则预览 · 提取明确表达，未调用 LLM";
  if (modelUsed && fullyCovered != null && fullyCovered !== covered) coverage += `（其中 ${fullyCovered} 条全文已读，其余为消息片段）`;
  if (modelUsed && totalChars != null) coverage += ` · 模型字符处理 ${Number(processedChars).toLocaleString("zh-CN")} / ${Number(totalChars).toLocaleString("zh-CN")}`;
  if (modelUsed && semantic.unprocessed_chars) coverage += ` · ${Number(semantic.unprocessed_chars).toLocaleString("zh-CN")} 字符未完成处理`;
  if (modelUsed && semantic.omitted_chars) coverage += ` · ${Number(semantic.omitted_chars).toLocaleString("zh-CN")} 字符未进行模型处理`;
  const synthesisStatus = semantic.synthesis?.status;
  if (modelUsed && synthesisLabels[synthesisStatus]) coverage += ` · ${synthesisLabels[synthesisStatus]}`;
  if (modelUsed && semantic.synthesis?.evidence_count != null) coverage += ` · 归纳输入 ${semantic.synthesis.evidence_count} 条原话${semantic.synthesis.evidence_omitted ? `，另有 ${semantic.synthesis.evidence_omitted} 条原话未进入归纳` : ""}`;
  const stageLabels = { complete: "已完成", partial: "部分完成", failed: "未完成", needs_review: "待你确认", no_evidence: "证据不足", skipped_limit: "超限跳过", not_configured: "规则模式", not_supported: "未启用" };
  replace("#analysis-summary", node("div", {}, node("strong", { text: `从 ${total} 条聊天里，整理你们各自的偏好` }), node("p", { text: `${coverage}。画像根据当前片段生成，不能代替完整的个人了解。` }),
    list(report.stages).length ? node("div", { class: "report-stages" }, ...report.stages.map(stage => node("span", { class: `stage-chip ${stage.status === "failed" ? "failed" : ""}`, title: stage.detail || "", text: `${stage.title || stage.id} · ${stageLabels[stage.status] || stage.status || ""}` }))) : null),
    node("span", { class: `tag ${modelUsed && !semantic.failed_batches && synthesisStatus !== "failed" ? "confirmed" : "neutral"}`, text: modelUsed ? semantic.failed_batches || synthesisStatus === "failed" ? "模型部分步骤未完成 · 可查看保留线索" : "分阶段分析 · 原话可追溯" : modelAttempted ? "模型尚未完成 · 基础线索可用" : "基础线索预览 · 未调用模型" }));
  const profiles = ["self", "partner"].map(role => {
    const profile = report.profiles?.[role] || {};
    const body = node("div", { class: "profile-body" });
    for (const [index, kind] of ["want", "like", "owns", "avoid"].entries()) {
      const preferences = list(profile.preferences).filter(item => item.kind === kind);
      body.append(category(KIND_NAMES[kind], index + 1, preferences.length ? preferences.map(item => preferenceCard(role, item)) : [node("p", { class: "empty-insight", text: kind === "owns" ? "暂无明确的已有物品线索，可以手动补充。" : "这段聊天里还没有足够明确的线索。" })], preferences.length));
    }
    const expressions = [];
    for (const [kind, name] of [["style", "表达方式"], ["intent", "沟通意图"], ["emotion", "情绪表达"]]) {
      for (const [label, item] of Object.entries(profile.expressions?.[kind] || {})) expressions.push(observation({ ...item, label: `${name} · ${label}` }));
    }
    body.append(category("沟通与表达", 5, expressions.length ? expressions : [node("p", { class: "empty-insight", text: "表达习惯暂不明确，需要更多相关情境。" })]));
    const behaviorItems = [...list(profile.behavior_patterns), ...list(profile.personality_hypotheses)];
    body.append(category("情境中的行为倾向", 6, behaviorItems.length ? behaviorItems.map(item => observation(item)) : [node("p", { class: "empty-insight", text: "证据不足，暂不判断稳定的性格倾向。" })]));
    body.append(category("适合的送礼方式", 7, list(profile.gifting_style).length ? profile.gifting_style.map(item => observation(item)) : [node("p", { class: "empty-insight", text: "暂时无法确认是否喜欢惊喜、公开庆祝或私下送礼。" })]));
    if (list(profile.unknowns).length) body.append(category("还需要了解", 8, [node("ul", { class: "unknown-list" }, ...profile.unknowns.map(item => node("li", { text: labelOf(item) })))]));
    return node("article", { class: `panel profile-card ${role}` },
      node("div", { class: "profile-header" }, node("div", { class: "profile-avatar", "aria-hidden": "true", text: role === "self" ? "我" : "你" }),
        node("div", {}, node("h3", { text: role === "self" ? "我的画像" : "对方的画像" }), node("p", { text: `${profile.message_count || 0} 条发言 · 独立整理偏好` })),
        node("button", { class: "text-button", type: "button", text: "+ 补充偏好", onclick: () => openPreferenceEditor(role) })), body);
  });
  replace("#profiles", ...profiles);
  const notes = [...new Set([report.limits?.note, ...Object.values(report.profiles || {}).map(profile => profile.limits?.note)].filter(Boolean))];
  if (modelUsed && semantic.selection_strategy) notes.unshift(semantic.selection_strategy);
  for (const note of notes) $("#analysis-summary").append(node("p", { class: "field-hint", text: note }));
  renderRelationship(report);
}

function renderRelationship(report) {
  const interaction = report.interaction || {};
  const context = report.relationship_context || {};
  const stats = node("div", { class: "interaction-stats" });
  for (const [value, label] of [[interaction.active_days || 0, "有记录的天数"], [interaction.speaker_switches || 0, "发言人切换"], [interaction.timed_messages || 0, "带时间的消息"]]) stats.append(node("div", { class: "interaction-stat" }, node("strong", { text: value }), node("span", { text: label })));
  const common = list(context.shared_interests);
  const celebrations = list(context.celebration_style);
  const content = node("div", { class: "relationship-content-grid" },
    node("div", {}, node("h4", { text: "共同兴趣" }), ...(common.length ? common.map(item => observation(item)) : [node("p", { class: "empty-insight", text: "暂无双方都明确表达过的共同兴趣。" })])),
    node("div", {}, node("h4", { text: "庆祝与互动边界" }), ...(celebrations.length ? celebrations.map(item => observation({ ...item, label: `${ROLES[item.role] || "双方"} · ${labelOf(item)}` })) : [node("p", { class: "empty-insight", text: "还需要确认对方希望如何庆祝。" })])));
  replace("#relationship-content", stats, content,
    list(context.unknowns).length ? node("ul", { class: "unknown-list" }, ...context.unknowns.map(item => node("li", { text: labelOf(item) }))) : null,
    node("p", { class: "relationship-note", text: "这些统计只描述所选聊天样本，不用于判断爱意、依恋类型或关系质量。" }));
}

function renderRecipient() {
  const report = state.latestReport || reviewedReport();
  if (!report) return;
  const role = $("#gift-recipient").value;
  const preferences = list(report.profiles?.[role]?.preferences).filter(item => item.level !== "inferred" && item.status !== "historical");
  const chips = preferences.slice(0, 12).map(item => node("span", { class: `recipient-chip${["avoid", "owns"].includes(item.kind) ? " avoid" : ""}`, text: `${item.kind === "owns" ? "已有" : item.kind === "avoid" ? "避开" : item.kind === "want" ? "想要" : "喜欢"} · ${item.label}` }));
  replace("#recipient-summary", node("h3", { text: `这次送给${role === "self" ? "自己" : "对方"} · 从这些线索出发` }),
    node("div", { class: "recipient-chips" }, ...(chips.length ? chips : [node("span", { class: "recipient-chip", text: "尚无明确偏好，可在左侧补充" })])),
    node("p", { text: "已拥有、明确忌讳与冲突线索会参与排除；未确认的模型推测不会直接决定选品。" }));
}

function renderQuestions() {
  if (!state.sourceReport) return;
  const role = $("#gift-recipient").value;
  const report = state.latestReport || reviewedReport();
  const allQuestions = [...list(report?.questions), ...list(report?.gifts?.questions)];
  const seen = new Set();
  const questions = allQuestions.filter(question => {
    if (question.role && question.role !== role && question.role !== "both") return false;
    const identity = question.id || question.question;
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  }).slice(0, 5);
  if (!questions.length) { replace("#followup-questions"); return; }
  const fields = questions.map((question, index) => {
    const id = String(question.id || `question-${role}-${index}`);
    const inputId = `followup-${role}-${index}`;
    const options = list(question.options);
    const input = options.length ? node("select", { id: inputId }, node("option", { value: "", text: "请选择，或暂时留空" }), ...options.map(option => node("option", { value: typeof option === "string" ? option : option.value || option.label, text: typeof option === "string" ? option : option.label || option.value }))) : node("textarea", { id: inputId, rows: "2", maxlength: "500", placeholder: "知道就补充，不确定可以留空。" });
    input.value = state.answers[id] || "";
    input.addEventListener("input", () => { state.answers[id] = input.value; invalidateGifts(); });
    return node("div", { class: "field" }, node("label", { for: inputId, text: question.question || question.text || "还有什么需要补充？" }), input,
      question.reason ? node("p", { class: "question-reason", text: question.reason }) : null, evidence(question.evidence));
  });
  replace("#followup-questions", node("h4", { text: "根据画像，再问你几句" }), node("p", { class: "field-hint", text: "证据不足的地方，我们不猜。补充会用来完善送礼建议。" }), ...fields);
}

function giftPayload() {
  const chosenOccasion = $('input[name="occasion"]:checked').value;
  const occasion = chosenOccasion === "节日" && $("#festival-name").value.trim() ? $("#festival-name").value.trim() : chosenOccasion;
  return {
    occasion, budget: $("#gift-budget").value, deliver_by: $("#gift-date").value || null,
    style: $("#gift-style").value, intent: $("#gift-intent").value.trim(),
    exclude: terms($("#gift-exclude").value), recipient: $("#gift-recipient").value,
    preferences: terms($("#gift-preferences").value), answers: { ...state.answers },
  };
}


function linkButton(url, text, primary = false) {
  const safe = safeURL(url);
  return safe ? node("a", { class: `button ${primary ? "primary" : "secondary"}`, href: safe, target: "_blank", rel: "noopener noreferrer" }, text) : node("span", { class: "tag neutral", text: "暂无有效购买链接" });
}

function productCard(product, index) {
  const warnings = [...list(product.warnings || product.cautions)];
  if (!product.estimated_delivery) warnings.push("到货日期尚未确认，请到商品页核对。");
  return node("article", { class: "gift-card" },
    node("div", { class: "gift-card-top" }, node("span", { class: "gift-card-number", text: String(index + 1).padStart(2, "0") }),
      node("div", { class: "gift-card-main" }, node("h4", { text: product.name || product.title }), node("p", { class: "card-subtitle", text: `${product.platform || "商品目录"}${product.shop ? ` · ${product.shop}` : " · 店铺信息未提供"}` })),
      product.price_cny != null ? node("div", { class: "gift-price" }, `¥${product.price_cny}`, node("small", { text: "目录参考价" })) : null),
    node("p", { class: "gift-card-reason", text: product.reason || "基于画像偏好与本次送礼条件匹配。" }),
    node("p", { class: "price-note", text: `${product.verified_on ? `目录核验日期：${product.verified_on}` : "目录未提供核验时间"}${product.estimated_delivery ? ` · 目录预计 ${product.estimated_delivery} 送达` : ""}` }),
    evidence(product.evidence), warnings.length ? node("ul", { class: "gift-warnings" }, ...warnings.map(warning => node("li", { text: labelOf(warning) }))) : null,
    node("div", { class: "gift-card-footer" }, node("span", { class: "tag neutral", text: "商品目录详情页 · 价格以平台为准" }), linkButton(product.url, "查看商品", true)));
}

function ideaCard(idea, index) {
  const reason = Array.isArray(idea.reasons) ? idea.reasons.join("；") : idea.reason;
  return node("article", { class: "gift-card" },
    node("div", { class: "gift-card-top" }, node("span", { class: "gift-card-number", text: String(index + 1).padStart(2, "0") }), node("div", { class: "gift-card-main" }, node("h4", { text: idea.title || idea.name || idea.query }), node("p", { class: "card-subtitle", text: "基于画像的选品方向" }))),
    node("p", { class: "gift-card-reason", text: reason || "与已确认偏好相匹配，购买前请核对款式和规格。" }),
    idea.price_note ? node("p", { class: "price-note", text: idea.price_note }) : null,
    evidence(idea.evidence),
    list(idea.warnings || idea.cautions).length ? node("ul", { class: "gift-warnings" }, ...(idea.warnings || idea.cautions).map(warning => node("li", { text: labelOf(warning) }))) : null,
    node("div", { class: "gift-card-footer" }, node("span", { class: "tag neutral", text: "搜索入口 · 非已核验商品" }), linkButton(idea.search_url || idea.url, "去淘宝看看")));
}

function renderGifts(gifts) {
  const products = list(gifts.products);
  const ideas = list(gifts.ideas);
  const content = [];
  content.push(node("div", { class: "gift-results-header" }, node("div", {}, node("h3", { text: "为这次心意，整理好的选择" }), node("p", { text: `${gifts.occasion || giftPayload().occasion} · 预算 ¥${gifts.budget_cny || $("#gift-budget").value}${gifts.deliver_by ? ` · 最晚 ${gifts.deliver_by}` : ""}` })), node("span", { class: "tag confirmed", text: `${products.length} 件商品 · ${ideas.length} 个方向` })));
  if (products.length) {
    content.push(node("p", { class: "result-note", text: "以下商品来自已导入的商品目录。库存、优惠与最终送达日期以平台详情页为准。" }));
    content.push(...products.map(productCard));
  }
  if (ideas.length) {
    if (products.length) content.push(node("div", { class: "gift-results-header" }, node("h3", { text: "也可以从这些方向继续找" })));
    content.push(node("p", { class: "result-note", text: "这些是根据画像生成的选品方向，按钮打开淘宝搜索。尚未核验具体商家、价格或库存，不会把搜索结果冒充为可直接购买的商品。" }));
    content.push(...ideas.map(ideaCard));
  }
  if (!products.length && !ideas.length) {
    content.push(node("div", { class: "result-note" }, node("strong", { text: "还没有足够合适的候选" }), node("p", { text: gifts.next_step || "可以补充对方最近的明确愿望，或放宽预算和送达条件。" })));
    for (const search of list(gifts.search_terms)) content.push(node("div", { class: "gift-card" }, node("h4", { text: search.query }), evidence(search.evidence), search.url || search.search_url ? linkButton(search.url || search.search_url, "搜索这个方向") : node("p", { class: "field-hint", text: "可复制此关键词到淘宝搜索。" })));
  }
  if (list(gifts.excluded_terms).length) content.push(node("p", { class: "excluded-summary", text: `本次已避开：${gifts.excluded_terms.join("、")}` }));
  const advice = gifts.delivery_advice;
  const adviceItems = Array.isArray(advice) ? advice : advice ? [advice] : [];
  const delivery = node("section", { class: "delivery-advice" }, node("h4", { text: "礼物怎么送，也可以更贴心" }));
  if (adviceItems.length) delivery.append(node("ul", {}, ...adviceItems.map(item => node("li", { text: typeof item === "string" ? item : item.advice || item.text || item.label || item.description || "" }))));
  else delivery.append(node("p", { text: gifts.sender_intent ? `把“${gifts.sender_intent}”写进一张小卡片，结合对方的庆祝偏好来安排。` : "送礼前确认对方是否已经购买，以及是否喜欢惊喜或公开庆祝。" }));
  if (list(gifts.delivery_style_evidence).length) delivery.append(evidence(gifts.delivery_style_evidence));
  content.push(delivery);
  if (gifts.next_step) content.push(node("p", { class: "field-hint", text: gifts.next_step }));
  replace("#gift-results", ...content);
}

function download(content, filename, mime) {
  const blob = new Blob([content], { type: mime || "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = node("a", { href: url, download: filename });
  document.body.append(anchor); anchor.click(); anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}


/* Chat records stay in analysis-worker.js. Only metadata, one preview page and
   bounded reports cross this boundary. API credentials are memory-only. */
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const ROLES = { self: "我", partner: "对方", both: "双方" };
const KIND_NAMES = { want: "明确愿望", like: "兴趣偏好", owns: "已经拥有", avoid: "不喜欢与忌讳" };
const LEVEL_NAMES = { direct: "本人表达", observed: "对话观察", inferred: "推测 · 待确认", user_confirmed: "用户已确认" };
const STATUS_NAMES = { conflicted: "存在冲突", historical: "过往偏好", changed: "偏好有变化" };
const PAGE_SIZE = 30;
const PROVIDER_DEFAULTS = { qwen: "qwen-plus", deepseek: "deepseek-chat", openai: "gpt-4.1-mini" };
const state = {
  config: null, configError: null, conversation: null, preview: null, inspected: null,
  sourceFile: null, sourceFormat: "txt", sourceRevision: 0, inspectedRevision: -1,
  sourceReport: null, latestReport: null, reviewedCache: null, edits: [], acceptedEdits: [],
  catalog: null, answers: {}, step: 1, page: 0, generation: 0, previewVersion: 0,
  activeController: null, busy: false, editor: null, toastTimer: null, reviewTimer: null, reviewVersion: 0,
  worker: null, requestSequence: 0, pending: new Map(), mutationQueue: Promise.resolve(),
  messageEdits: new Map(), messageEditTimer: null,
  plan: "free", custom: { provider: "qwen", model: "qwen-plus", apiKey: "" },
  localEngine: null, localEnginePromise: null, modelRun: null, partialReport: null, freeModelIssue: null,
};

function node(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (value == null) continue;
    if (key === "class") element.className = value;
    else if (key === "text") element.textContent = String(value);
    else if (key.startsWith("on") && typeof value === "function") element.addEventListener(key.slice(2), value);
    else if (["checked", "disabled"].includes(key)) element[key] = Boolean(value);
    else element.setAttribute(key, String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child != null && child !== false) element.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return element;
}
function replace(target, ...children) { (typeof target === "string" ? $(target) : target).replaceChildren(...children.filter(Boolean)); }
function show(target, visible = true) { (typeof target === "string" ? $(target) : target).classList.toggle("hidden", !visible); }
function list(value) { return Array.isArray(value) ? value : []; }
function terms(value) { return String(value || "").split(/[，,、；;\n]/).map(x => x.trim()).filter(Boolean).slice(0, 30); }
function levelClass(level) { return level === "inferred" ? "inferred" : level === "user_confirmed" ? "confirmed" : "direct"; }
function labelOf(value) { return typeof value === "string" ? value : value?.label || value?.title || value?.description || ""; }
function readableDate(value) {
  if (!value) return "时间未提供";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
}
function safeURL(value) {
  try { const url = new URL(value); return url.protocol === "https:" && !url.username && !url.password ? url.href : null; } catch { return null; }
}
function evidence(entries, counter = false) {
  const items = list(entries); if (!items.length) return null;
  return node("details", { class: `evidence${counter ? " counter-evidence" : ""}` },
    node("summary", { text: `${counter ? "相反线索" : "原话证据"} · ${items.length} 条` }),
    node("div", {}, ...items.map(item => node("blockquote", {}, String(item.quote || ""),
      node("cite", { text: `${ROLES[item.role] || "消息"} · ${item.message_id || ""}${item.source_row ? ` · 来源位置 ${item.source_row}` : ""} · ${readableDate(item.timestamp)}` })))));
}
function notify(message, isError = false, retry = null) {
  show("#notice", false); show("#error", false);
  const target = isError ? "#error" : "#notice";
  replace(target, node("span", { text: message }), retry ? node("button", { type: "button", class: "text-button notice-retry", text: "重试", onclick: retry }) : null);
  show(target);
  if (isError) $(target).scrollIntoView({ behavior: "smooth", block: "center" });
}
function toast(message) {
  clearTimeout(state.toastTimer); $("#toast").textContent = message; show("#toast");
  state.toastTimer = setTimeout(() => show("#toast", false), 3600);
}
function progress(title, detail = "", done = null, total = null) {
  if (!state.busy) return;
  if (title) $("#busy-description").textContent = title;
  $("#busy-detail").textContent = detail;
  const bar = $("#busy-progress");
  if (Number.isFinite(done) && Number.isFinite(total) && total > 0) bar.value = Math.max(0, Math.min(100, 100 * done / total));
  else bar.removeAttribute("value");
}
async function api(path, payload, { signal } = {}) {
  const response = await fetch(path, payload === undefined ? { signal, cache: "no-store", credentials: "same-origin" } : {
    method: "POST", signal, cache: "no-store", credentials: "same-origin",
    headers: { "Content-Type": "application/json", "X-WGI-Request": "1" }, body: JSON.stringify(payload),
  });
  let data;
  try { data = await response.json(); } catch { throw new Error("服务暂时没有返回可读取的结果，请稍后重试。聊天仍留在本次浏览器会话中。"); }
  if (!response.ok) {
    const error = new Error(typeof data.error === "string" ? data.error : data.error?.message || data.detail || `请求未完成（${response.status}）。`);
    error.code = data.code || data.error?.code; error.status = response.status; throw error;
  }
  return data;
}
function abortError() { return new DOMException("任务已取消", "AbortError"); }
function checkAbort(signal) { if (signal?.aborted) throw abortError(); }
function ensureWorker() {
  if (state.worker) return state.worker;
  const worker = new Worker("/analysis-worker.js", { type: "module", name: "gift-chat-analysis" });
  worker.onmessage = event => {
    const message = event.data || {};
    if (message.type === "progress") {
      const pending = state.pending.get(message.requestId ?? message.id);
      if (pending && !pending.signal?.aborted) {
        const names = { parse: "正在识别聊天记录", read: "正在读取文件", analyze: "正在扫描全部聊天", import: "正在整理发言人与来源", inspect: "正在识别聊天双方" };
        progress(names[message.stage] || message.label || "正在后台整理聊天", message.detail || `${Number(message.done || 0).toLocaleString("zh-CN")} / ${Number(message.total || 0).toLocaleString("zh-CN")} ${message.unit || (message.stage === "parse" ? "字符" : message.stage === "read" ? "步" : "条")}`, message.done, message.total);
      }
      return;
    }
    const pending = state.pending.get(message.id); if (!pending) return;
    state.pending.delete(message.id); pending.cleanup();
    if (message.error) { const error = new Error(typeof message.error === "string" ? message.error : message.error.message || "后台分析未完成。"); error.code = message.error.code; pending.reject(error); }
    else pending.resolve(message.result ?? message.payload);
  };
  worker.onerror = () => {
    for (const pending of state.pending.values()) { pending.cleanup(); pending.reject(new Error("后台分析进程已停止。请重新导入文件后重试；较大的文件可以先缩短日期范围。")); }
    state.pending.clear(); worker.terminate(); state.worker = null; state.inspectedRevision = -1; state.conversation = null;
    invalidateAnalysis(); refreshModelOptions();
  };
  state.worker = worker; return worker;
}
function workerCall(type, payload = {}, { signal, transfer = [] } = {}) {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const worker = ensureWorker(); const id = ++state.requestSequence;
    const onAbort = () => {
      state.pending.delete(id); signal?.removeEventListener("abort", onAbort);
      worker.postMessage({ id: ++state.requestSequence, type: "cancel", payload: { request_id: id, requestId: id } });
      reject(abortError());
    };
    state.pending.set(id, { type, resolve, reject, signal, cleanup: () => signal?.removeEventListener("abort", onAbort) });
    signal?.addEventListener("abort", onAbort, { once: true });
    worker.postMessage({ id, type, payload }, transfer);
  });
}
function resetWorker() {
  state.worker?.terminate(); state.worker = null;
  for (const pending of state.pending.values()) { pending.cleanup(); pending.reject(abortError()); }
  state.pending.clear(); state.inspectedRevision = -1; state.inspected = null;
}
async function busy(title, description, action, retry = null) {
  if (state.busy) return false;
  state.busy = true; state.activeController = new AbortController();
  const controller = state.activeController, generation = state.generation;
  const focused = document.activeElement;
  $("#busy-title").textContent = title; $("#busy-description").textContent = description;
  $("#busy-progress").removeAttribute("value"); $("#busy-detail").textContent = "";
  $(".site-shell").inert = true; show("#busy-overlay"); $("#cancel-task").focus();
  try { await action(controller.signal, generation); return true; }
  catch (error) {
    if (generation !== state.generation) return false;
    if (error.name === "AbortError") toast("已取消本次任务。当前文件与已完成的分析可以继续使用。");
    else notify(error.message || "暂时没有完成，请重试。", true, retry);
    return false;
  } finally {
    if (state.activeController === controller) {
      state.activeController = null; state.busy = false;
      show("#busy-overlay", false); $(".site-shell").inert = false;
      if (focused?.isConnected && !focused.closest(".hidden")) focused.focus({ preventScroll: true });
    }
  }
}
function disposeLocalEngine() {
  const engine = state.localEngine;
  state.localEngine = null; state.localEnginePromise = null;
  if (engine) { engine.interrupt?.(); Promise.resolve(engine.dispose?.()).catch(() => {}); }
}
function cancelTask() {
  const wasParsing = [...state.pending.values()].some(request => request.type === "inspect");
  state.activeController?.abort();
  if (wasParsing) { resetWorker(); invalidatePreview(false); }
  disposeLocalEngine();
}
function setStep(step, scroll = true) {
  if (step > 1 && !state.sourceReport) return;
  state.step = step;
  $$(".step-panel").forEach(panel => show(panel, panel.id === `step-${step}`));
  $$(".step[data-step]").forEach(button => {
    const number = Number(button.dataset.step); button.disabled = number > 1 && !state.sourceReport;
    button.classList.toggle("active", number === step); button.classList.toggle("completed", number < step);
    if (number === step) button.setAttribute("aria-current", "step"); else button.removeAttribute("aria-current");
  });
  if (step === 2) { renderProfiles(); renderResume(); }
  if (step === 3) { renderRecipient(); renderQuestions(); }
  if (scroll) { $(".step-nav").scrollIntoView({ behavior: "smooth", block: "start" }); $(`#step-${step} h2`)?.focus({ preventScroll: true }); }
}
function invalidateAnalysis() {
  state.sourceReport = null; state.latestReport = null; state.reviewedCache = null; state.partialReport = null;
  state.edits = []; state.acceptedEdits = []; state.answers = {}; state.modelRun = null;
  state.reviewVersion++; clearTimeout(state.reviewTimer);
  replace("#profiles"); replace("#gift-results"); show("#gift-results", false); show("#gift-empty");
  show("#resume-analysis", false); show("#report-retry", false);
  $$(".step[data-step]").forEach(button => { if (Number(button.dataset.step) > 1) button.disabled = true; });
}
function invalidatePreview(sourceChanged = true) {
  state.generation++;
  state.conversation = null; state.preview = null; state.page = 0; state.previewVersion++;
  state.messageEdits.clear(); clearTimeout(state.messageEditTimer); state.mutationQueue = Promise.resolve();
  if (sourceChanged) {
    state.sourceRevision++; resetWorker(); disposeLocalEngine();
    show("#import-diagnostics", false); replace("#sender-choice-buttons");
  }
  show("#preview-section", false); invalidateAnalysis(); updateInputCount();
}
function invalidateGifts() { state.latestReport = null; show("#gift-results", false); show("#gift-empty"); $("#recommend-button").textContent = "更新礼物建议"; }
function updateInputCount() {
  if (state.sourceFile) $("#input-count").textContent = `文件已在后台读取 · ${state.inspected?.message_count?.toLocaleString("zh-CN") || "待识别"} 条候选消息`;
  else { const content = $("#chat-text").value; $("#input-count").textContent = content ? `${content.length.toLocaleString("zh-CN")} 个字符 · ${$("#input-format").value.toUpperCase()}` : "尚未导入聊天"; }
}
function fileMode(enabled) {
  show("#file-summary", enabled); $("#chat-text").disabled = enabled; $("#input-format").disabled = enabled;
  $("#chat-text").classList.toggle("file-mode", enabled);
  $("#chat-text").placeholder = enabled ? "文件内容保留在后台，预览时每页仅显示 30 条。无需把整份记录放进文本框。" : "我：周末想做些什么？\n对方：最近想买一台便携磨豆机。\n对方：家里已经有手冲壶啦。";
}
function uploadCaption() {
  const textLimit = Math.round((state.config?.limits?.max_input_bytes || 32 * 1048576) / 1048576);
  return `TXT · CSV · JSON · HTML（≤${textLimit} MiB） · Wetrace ZIP（≤512 MiB，仅读取聊天 JSON）`;
}
function resetUploadCaption() {
  $("#upload-title").textContent = "点击选择文件，或拖到这里";
  $("#upload-caption").textContent = uploadCaption();
}
function renderSenderChoices() {
  const names = list(state.inspected?.speakers).map(item => typeof item === "string" ? item : item.name || item.sender).filter(Boolean);
  const own = $("#self-name").value.trim();
  replace("#sender-choice-buttons", ...names.slice(0, 12).map(name => node("button", {
    type: "button", class: `sender-choice${own === name ? " selected" : ""}`, "aria-pressed": own === name ? "true" : "false", text: `我是 ${name}`,
    onclick: () => {
      $("#self-name").value = name;
      if (names.length === 2) $("#partner-name").value = names.find(other => other !== name);
      invalidatePreview(false); renderSenderChoices();
      $("#identity-hint").textContent = `已选择“${name}”是你。请在预览中再次核对双方发言。`;
    },
  })));
}
function renderImportDiagnostics(data) {
  const candidate = Number(data.message_count || 0);
  const source = Number(data.source_record_count || candidate);
  const exclusions = [
    [data.unknown_sender_count, "无法确认发送者"], [data.system_message_count, "系统消息"],
    [data.unsupported_media_count, "图片、文件等无可用文本的消息"], [data.empty_text_count, "空白或无有效正文"],
  ].filter(([count]) => Number(count) > 0);
  const skipped = Number(data.ignored_records || 0);
  replace("#import-diagnostics", node("strong", { text: `原始记录 ${source.toLocaleString("zh-CN")} 条 · 候选文本 ${candidate.toLocaleString("zh-CN")} 条` }),
    skipped ? node("p", { text: `已跳过 ${skipped.toLocaleString("zh-CN")} 条：${exclusions.map(([count, reason]) => `${reason} ${Number(count).toLocaleString("zh-CN")} 条`).join("；") || "未包含可分析的正文"}。` }) : null,
    node("p", { text: "请先选择“哪一边是你”。预览页会显示最终保留条数，只有保留的内容参与分析。" }),
    list(data.warnings).length ? node("details", {}, node("summary", { text: "查看导入说明" }), ...data.warnings.map(warning => node("p", { text: warning }))) : null);
  show("#import-diagnostics");
}
function applyInspection(data, announce) {
  state.inspected = data; state.inspectedRevision = state.sourceRevision;
  const speakers = list(data.speakers).map(name => typeof name === "string" ? name : name.name || name.sender).filter(Boolean);
  replace("#sender-options", ...speakers.map(name => node("option", { value: name })));
  const current = $("#self-name").value.trim();
  if (data.suggested_self_name && (!current || current === "我" || !speakers.includes(current))) $("#self-name").value = data.suggested_self_name;
  if (data.suggested_partner_name && !speakers.includes($("#partner-name").value.trim())) $("#partner-name").value = data.suggested_partner_name;
  if (!data.has_direction && speakers.length === 2 && !speakers.includes($("#self-name").value.trim())) {
    $("#self-name").value = ""; $("#partner-name").value = ""; $("#self-name").placeholder = `请选择：${speakers.join(" / ")}`;
  }
  const missing = Number(data.unattributed_count || 0);
  const hint = missing
    ? `识别到 ${Number(data.message_count || 0)} 条候选消息，但 ${missing} 条缺少发言人/发送方向。仅填写昵称不能解决；请导出含 sender、isSend 字段的 CSV/JSON，或含发送方向标记的 HTML。`
    : data.has_direction ? "检测到发送方向标记。请在预览中确认左右归属。"
    : speakers.length ? `识别到：${speakers.join("、")}。请选择你在原文中的昵称。`
    : "未识别到发言人字段，请使用包含发送者信息的聊天导出文件。";
  $("#identity-hint").textContent = hint; renderSenderChoices(); renderImportDiagnostics(data); updateInputCount();
  if (announce) notify(`${hint} 共 ${Number(data.message_count || 0).toLocaleString("zh-CN")} 条候选消息。${list(data.warnings).join(" ")}`);
}
async function inspect(signal, announce = true) {
  if (state.inspectedRevision === state.sourceRevision && state.inspected) { if (announce) applyInspection(state.inspected, true); return state.inspected; }
  let payload; let transfer = [];
  if (state.sourceFile) {
    if(state.sourceFormat==='zip'){
      payload={format:'zip',file:state.sourceFile}; // The worker reads only chats/*.json via File.slice().
    }else{
      const buffer=await state.sourceFile.arrayBuffer();checkAbort(signal);
      payload={format:state.sourceFormat,buffer};transfer=[buffer];
    }
  } else {
    const text = $("#chat-text").value;
    if (!text.trim()) throw new Error("请先上传聊天文件、粘贴文本，或使用虚构样例。");
    payload = { text, format: $("#input-format").value };
  }
  const data = await workerCall("inspect", payload, { signal, transfer }); checkAbort(signal);
  applyInspection(data, announce); return data;
}
async function importFile(file) {
  if (!file || state.busy) return;
  const extension = file.name.split(".").pop().toLowerCase(), format = extension === "htm" ? "html" : extension;
  if (!["txt", "csv", "json", "html","zip"].includes(format)) { notify("请选择 TXT、CSV、JSON、HTML 或 Wetrace ZIP 聊天文件。", true); return; }
  const limit = format==='zip'?512*1024*1024:(state.config?.limits?.max_input_bytes || 32 * 1024 * 1024);
  if (file.size > limit) { notify(`当前${format==='zip'?'ZIP':'文件'}最多支持 ${Math.round(limit / 1048576)} MiB；ZIP 只读取其中的聊天 JSON，不处理媒体。`, true); return; }
  state.sourceFile = file; state.sourceFormat = format;
  $("#chat-text").value = ""; $("#input-format").value = format; fileMode(true); invalidatePreview();
  $("#file-summary-name").textContent = file.name;
  $("#file-summary-detail").textContent = `${(file.size / 1048576).toFixed(2)} MiB · ${format.toUpperCase()} · 正在后台读取`;
  $("#upload-title").textContent = "更换聊天文件"; $("#upload-caption").textContent = "文件内容不会整份填入页面，长聊天可逐页预览";
  const imported = await busy("正在读取聊天文件", format==='zip'?"仅从 ZIP 内读取聊天记录，不处理媒体和联系人文件。":"在独立后台线程识别文件，页面会保持响应。", async signal => {
    const data = await inspect(signal, false);
    $("#file-summary-detail").textContent = `${(file.size / 1048576).toFixed(2)} MiB · ${Number(data.message_count || 0).toLocaleString("zh-CN")} 条候选消息 · ${format.toUpperCase()}`;
    notify(`已读取 ${file.name}。请确认双方昵称，并勾选双方同意后生成预览。${list(data.warnings).length ? " " + data.warnings.join(" ") : ""}`);
  }, () => importFile(file));
  if (!imported && state.sourceFile === file) $("#file-summary-detail").textContent = `${(file.size / 1048576).toFixed(2)} MiB · 读取未完成，可重试或更换文件`;
}
async function preview() {
  if (!$("#consent").checked) { notify("请先确认双方同意将聊天用于本次分析。", true); $("#consent").focus(); return; }
  await busy("正在整理聊天预览", "核对发言人，遮盖常见联系方式，并保留原始消息编号。", async signal => {
    const inspection = await inspect(signal, false);
    if (inspection.unattributed_count) throw new Error(`有 ${inspection.unattributed_count} 条消息缺少发送者/发送方向。文件名和手填昵称不等于消息归属；建议从导出工具选择 CSV/JSON（含 sender、isSend），或提供脱敏的 HTML 消息结构以适配。`);
    if (!$("#self-name").value.trim()) throw new Error("请填写你在聊天中的昵称，确保消息归属正确。");
    const result = await workerCall("import", { self_name: $("#self-name").value.trim(), partner_name: $("#partner-name").value.trim() || null }, { signal });
    state.conversation = result.summary; state.preview = result.preview; state.page = 0; state.inspectedRevision = -1;
    invalidateAnalysis(); renderPreview(); show("#preview-section"); refreshModelOptions();
    notify(list(result.warnings).length ? result.warnings.join(" ") : "预览已生成。可以逐页删除、改写内容，或调整发言人，再开始分析。");
    $("#preview-section").scrollIntoView({ behavior: "smooth", block: "start" });
  }, preview);
}
function enqueueMutation(type, payload) {
  const generation = state.generation;
  const task = state.mutationQueue.catch(() => {}).then(async () => {
    if (generation !== state.generation) throw abortError();
    const result = await workerCall(type, payload);
    if (generation !== state.generation) throw abortError();
    if (result?.summary) state.conversation = result.summary;
    else if (result?.message_count != null) state.conversation = result;
    return result;
  });
  state.mutationQueue = task;
  return task;
}
async function flushMessageEdits() {
  clearTimeout(state.messageEditTimer);
  const edits = [...state.messageEdits.values()]; state.messageEdits.clear();
  for (let index = 0; index < edits.length; index++) {
    const edit = edits[index], generation = state.generation;
    try { await enqueueMutation("edit", edit); }
    catch (error) {
      if (generation === state.generation) for (const pending of edits.slice(index)) if (!state.messageEdits.has(pending.message_id)) state.messageEdits.set(pending.message_id, pending);
      throw error;
    }
  }
  await state.mutationQueue;
}
function editMessage(messageId, patch) {
  const old = state.messageEdits.get(messageId) || {};
  state.messageEdits.set(messageId, { ...old, ...patch, message_id: messageId });
  invalidateAnalysis(); clearTimeout(state.messageEditTimer);
  state.messageEditTimer = setTimeout(() => flushMessageEdits().catch(error => { if (error.name !== "AbortError") notify(error.message, true); }), 300);
}
async function loadPage(page) {
  const version = ++state.previewVersion;
  try {
    await flushMessageEdits();
    const pages = Math.max(1, Math.ceil((state.conversation?.message_count || 0) / PAGE_SIZE));
    state.page = Math.max(0, Math.min(page, pages - 1));
    const result = await workerCall("preview", { offset: state.page * PAGE_SIZE, limit: PAGE_SIZE });
    if (version !== state.previewVersion) return;
    state.preview = result; if (result.summary) state.conversation = result.summary;
    renderPreview();
  } catch (error) { if (version === state.previewVersion && error.name !== "AbortError") notify(error.message, true); }
}
function renderPreview() {
  if (!state.conversation || !state.preview) return;
  const total = state.preview.total ?? state.conversation.message_count ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE)); state.page = Math.min(state.page, pages - 1);
  $("#preview-summary").textContent = `${Number(total).toLocaleString("zh-CN")} 条保留消息 · 每页 ${PAGE_SIZE} 条${state.conversation.ignored_records ? ` · 跳过 ${Number(state.conversation.ignored_records).toLocaleString("zh-CN")} 条非文本或无效记录` : ""}`;
  const rows = list(state.preview.messages).map(message => {
    const id = message.id || message.message_id;
    const role = node("select", { "aria-label": `${id} 的发言人`, class: message.role }, node("option", { value: "self", text: "我" }), node("option", { value: "partner", text: "对方" }));
    role.value = message.role;
    role.addEventListener("change", () => { role.className = role.value; editMessage(id, { role: role.value }); });
    const text = node("textarea", { class: "message-text", "aria-label": `编辑 ${id} 的内容`, rows: Math.min(5, Math.max(2, Math.ceil(String(message.text || "").length / 60))), spellcheck: "false" });
    text.value = message.text || "";
    if (message.text_truncated) { text.disabled = true; text.setAttribute("aria-describedby", `long-note-${id}`); }
    else text.addEventListener("input", () => editMessage(id, { text: text.value }));
    const content = message.text_truncated ? node("div", { class: "message-content" }, text, node("p", { id: `long-note-${id}`, class: "field-hint", text: `这条消息共 ${Number(message.full_length || 0).toLocaleString("zh-CN")} 字符，仅展示前 4,000 字符。完整内容仍参与分析；为避免覆盖未展示的内容，此处不可编辑，可删除整条记录。` })) : text;
    const remove = node("button", { class: "icon-button", type: "button", "aria-label": `删除消息 ${id}`, title: "删除这条消息", text: "×", onclick: async () => {
      remove.disabled = true;
      try { state.messageEdits.delete(id); await state.mutationQueue.catch(() => {}); state.messageEdits.delete(id); state.mutationQueue = Promise.resolve(); await flushMessageEdits(); await enqueueMutation("delete", { message_id: id }); invalidateAnalysis(); await loadPage(state.page); }
      catch (error) { notify(error.message, true); remove.disabled = false; }
    }});
    return node("div", { class: "preview-message" }, node("div", { class: "message-meta" }, role, node("time", { text: readableDate(message.timestamp) }), node("span", { text: `${id}${message.source_row ? ` · 来源位置 ${message.source_row}` : ""}` })), content, remove);
  });
  replace("#preview-messages", ...rows);
  const jump = node("input", { type: "number", min: "1", max: String(pages), value: String(state.page + 1), "aria-label": "跳转到第几页" });
  const jumpToPage = () => loadPage(Math.max(1, Number(jump.value) || 1) - 1);
  jump.addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); jumpToPage(); } });
  replace("#preview-pagination", node("button", { type: "button", disabled: state.page === 0, text: "上一页", onclick: () => loadPage(state.page - 1) }),
    node("span", { text: `${state.page + 1} / ${pages} 页` }), node("button", { type: "button", disabled: state.page >= pages - 1, text: "下一页", onclick: () => loadPage(state.page + 1) }),
    pages > 4 ? node("label", {}, "跳到 ", jump, " 页") : null, pages > 4 ? node("button", { type: "button", text: "前往", onclick: jumpToPage }) : null);
  refreshModelOptions();
}

function proAvailable() {
  const pro = state.config?.pro;
  return Boolean(pro?.available && (pro.mode === "trial" || pro.entitled));
}
function freeAvailable() {
  const free = state.config?.free;
  return Boolean(free?.available && (!free.requires_webgpu || navigator.gpu));
}
function modelIsRemote() { return state.plan === "pro" || state.config?.free?.mode === "cloud"; }
function modelIdentity() {
  return state.plan === "pro" ? { tier: "pro", provider: state.custom.provider, model: state.custom.model } : {
    tier: "free", provider: state.config?.free?.mode === "cloud" ? "default-cloud" : "browser", model: state.config?.free?.name || "默认模型",
  };
}
function modelSignature() { return JSON.stringify(modelIdentity()); }
function refreshModelOptions() {
  const free = state.config?.free || {}, pro = state.config?.pro || {};
  const chosen = state.plan === "pro";
  const available = chosen ? proAvailable() && Boolean(state.custom.apiKey && state.custom.model) : freeAvailable() && !state.freeModelIssue;
  $("#model-choice-name").textContent = chosen ? "高级版 · 自定义模型" : "免费版 · 默认模型";
  $("#model-badge").textContent = chosen ? proAvailable() ? state.custom.apiKey ? state.custom.model : "待填写模型密钥" : "尚未获得高级版权限" : available ? free.name || "默认模型可用" : "免费基础分析可用";
  $("#model-badge").className = `tag ${available ? "confirmed" : "neutral"}`;
  const maxBatches = chosen ? pro.max_batches || 12 : free.max_batches || 12;
  const scope = `先扫描全部聊天，再按偏好线索与时间分布精读最多 ${maxBatches} 段。报告会说明模型的实际阅读范围。`;
  const fallbackReason = state.freeModelIssue || (!state.config ? "暂时无法读取模型服务状态。" : free.requires_webgpu && !navigator.gpu ? "这台设备暂时无法运行免费模型。" : "默认模型暂时不可用。");
  $("#model-description").textContent = chosen ? `${state.custom.model || "你选择的模型"}将阅读保留的脱敏片段。${scope}` : !available ? `${fallbackReason} 你可以直接生成免费基础报告，整理明确愿望、喜好和忌讳，再继续选礼；基础分析使用规则，不调用大模型。` : free.mode === "cloud" ? `免费默认模型由本站提供，无需填写密钥。${scope}` : `无需注册或填写密钥，点击即可开始。首次使用会下载模型，在本设备分析。${scope}`;
  $("#analyze-button").textContent = chosen ? "使用自定义模型生成画像" : available ? "开始免费模型分析" : "生成免费基础报告";
  $("#analyze-button").disabled = !state.conversation?.message_count || (chosen && !available);
  $("#rules-preview-button").disabled = !state.conversation?.message_count;
  show("#rules-preview-button", chosen || available);
  show("#retry-free-model", !chosen && Boolean(state.freeModelIssue) && freeAvailable());
  $("#analysis-mode-hint").textContent = chosen || available ? "也可以先整理基础线索，无需等待模型；基础分析不含大模型语义理解。" : "无需配置，也能完成基础报告与选礼。设备支持时可再用模型深入分析。";
  show("#remote-consent-label", Boolean(modelIsRemote()));
  $("#remote-consent-text").textContent = `我同意将保留的脱敏片段发送至${chosen ? list(pro.custom_providers).find(p => p.id === state.custom.provider)?.name || "所选模型服务" : free.name || "默认云端模型"}，用于本次分析。`;
  $("#free-plan-name").textContent = free.name || "默认模型";
  $("#free-plan-detail").textContent = free.mode === "cloud" ? "由本站提供默认云端模型，无需填写 API 密钥。" : "模型在本设备上运行，首次使用下载模型文件，无需密钥。";
  $("#pro-plan-state").textContent = pro.mode === "trial" && pro.available ? "内测开放，暂不收费" : pro.entitled ? "高级版已激活" : pro.payment_configured ? "需要高级版权限" : "需激活；本站暂未开放在线购买";
  $("#pro-plan-badge").textContent = pro.mode === "trial" && pro.available ? "内测开放" : pro.entitled ? "已激活" : "Pro";
  renderResume();
}
function renderModelDialog() {
  const plan = $('input[name="model-plan"]:checked')?.value || "free";
  const custom = plan === "pro", pro = state.config?.pro || {}, free = state.config?.free || {};
  show("#custom-model-fields", custom); show("#local-model-notice", !custom && free.mode !== "cloud");
  show("#activation-fields", custom && pro.mode === "licensed" && !pro.entitled);
  show("#pro-access-note", custom && !proAvailable());
  $("#pro-access-note").textContent = pro.mode === "licensed" ? "自定义模型功能需要有效的高级版权限。填写激活码后，权限由服务器校验。" : "高级版当前未开放，免费版和基础线索预览仍可使用。";
  const requiresSignIn = custom && pro.mode === "licensed" && !pro.entitled && !state.config?.user?.signed_in;
  show("#pro-signin", requiresSignIn);
  $("#activate-pro").disabled = requiresSignIn;
  $("#pro-signin-note").textContent = state.conversation || state.sourceReport ? "登录会离开此页面。如已生成报告，请先导出；聊天文件需要在登录后重新导入。" : "登录后可在当前账户中验证高级版激活码。";
  $("#activation-note").textContent = pro.payment_configured ? "激活结果以当前账户的服务端权限为准。" : "当前没有在线付款入口。已有激活码可以在这里启用。";
  $("#model-capability-note").textContent = custom ? pro.mode === "trial" ? "平台当前内测暂不收费。自定义模型的调用费用由你的模型供应商按其价格收取。" : "高级版使用你自己的模型账户；模型供应商的调用费用另计。" : free.requires_webgpu && !navigator.gpu ? "这台设备暂时无法运行默认模型。免费基础分析仍可直接使用，报告会明确标注没有调用大模型。" : `免费模型每轮精读最多 ${free.max_batches || 12} 段聊天；全部记录仍会参与基础线索扫描。`;
  $("#save-model-settings").disabled = custom ? !proAvailable() : false;
}
function openModelSettings() {
  $(`input[name="model-plan"][value="${state.plan}"]`).checked = true;
  $("#custom-provider").value = state.custom.provider; $("#custom-model").value = state.custom.model; $("#custom-api-key").value = state.custom.apiKey;
  renderModelDialog(); $("#model-settings-dialog").showModal();
}
function saveModelSettings(event) {
  event.preventDefault();
  const plan = $('input[name="model-plan"]:checked').value;
  if (plan === "pro") {
    if (!proAvailable()) { renderModelDialog(); return; }
    const provider = $("#custom-provider").value, model = $("#custom-model").value.trim(), key = $("#custom-api-key").value.trim();
    if (!model || !key) { $(model ? "#custom-api-key" : "#custom-model").focus(); toast("请填写模型名称与 API 密钥。"); return; }
    if (!list(state.config?.pro?.custom_providers).some(item => item.id === provider)) { toast("请选择已支持的模型服务。"); return; }
    state.custom = { provider, model, apiKey: key };
  } else { state.freeModelIssue = null; }
  const before = modelSignature(); state.plan = plan;
  if (before !== modelSignature() || state.modelRun?.signature !== modelSignature()) { state.modelRun = null; state.partialReport = null; }
  $("#remote-consent").checked = false; $("#model-settings-dialog").close(); refreshModelOptions();
  toast(plan === "free" ? "已选择免费默认模型，无需配置密钥。" : "已选择自定义模型。密钥仅留在本次会话内存中。");
}
async function activatePro() {
  const token = $("#activation-code").value.trim();
  if (!token) { $("#activation-code").focus(); return; }
  const button = $("#activate-pro"); button.disabled = true;
  try {
    await api("/api/activate", { token }); $("#activation-code").value = "";
    state.config = await api("/api/config"); refreshModelOptions(); renderModelDialog();
    $("#activation-note").textContent = state.config.pro?.entitled ? "高级版已激活。" : "已提交，当前权限尚未生效。";
  } catch (error) { $("#activation-note").textContent = error.message; }
  finally { button.disabled = Boolean(state.config?.pro?.mode === "licensed" && !state.config?.user?.signed_in); }
}
function loadDefaultRuntime() { return import("/model-runtime.mjs"); }
async function localEngine(signal) {
  checkAbort(signal);
  if (state.localEngine && !state.localEngine.disposed) return state.localEngine;
  state.localEngine = null;
  const generation = state.generation;
  progress("正在准备免费默认模型", "首次使用需要下载模型文件。下载不包含聊天记录；模型文件可由浏览器缓存。");
  if (!state.localEnginePromise) {
    let pending;
    pending = loadDefaultRuntime().then(runtime => {
      checkAbort(signal);
      if (generation !== state.generation) throw abortError();
      return runtime.createDefaultEngine({
      signal,
      onProgress: update => {
        if (signal.aborted || generation !== state.generation || state.localEnginePromise !== pending) return;
        const ratio = typeof update === "number" ? update : update?.progress;
        progress("正在下载与初始化免费模型", typeof update === "string" ? update : update?.text || update?.message || "首次准备可能需要几分钟。", Number.isFinite(ratio) ? ratio : null, 1);
      },
    });
    }).then(async engine => {
      if (signal.aborted || generation !== state.generation || state.localEnginePromise !== pending) { await engine.dispose?.(); throw abortError(); }
      state.localEngine = engine; return engine;
    }).finally(() => { if (state.localEnginePromise === pending) state.localEnginePromise = null; });
    state.localEnginePromise = pending;
  }
  const engine = await state.localEnginePromise;
  if (signal.aborted || generation !== state.generation) { await engine.dispose?.(); if (state.localEngine === engine) state.localEngine = null; throw abortError(); }
  return engine;
}
function parseModelJSON(raw) {
  if (raw && typeof raw === "object") return raw;
  const text = String(raw || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try { return JSON.parse(text); }
  catch {
    const start = text.indexOf("{"), end = text.lastIndexOf("}");
    if (start >= 0 && end > start) { try { return JSON.parse(text.slice(start, end + 1)); } catch { /* handled below */ } }
    throw new Error("模型未返回有效的结构化结果。可以重试该片段，或选用其他模型。");
  }
}
function modelRequestFields() {
  return { tier: state.plan, ...(state.plan === "pro" ? { provider: state.custom.provider, model: state.custom.model, api_key: state.custom.apiKey } : {}), consent: true, remote_consent: true };
}
async function completeBatch(batch, signal) {
  if (!modelIsRemote()) {
    const engine = await localEngine(signal); checkAbort(signal);
    const result = parseModelJSON(await engine.complete(batch.chat_messages, { max_tokens: 900, task: 'extract' })); checkAbort(signal);
    const observations = Array.isArray(result) ? result : result.observations;
    if (!Array.isArray(observations)) throw new Error("模型没有返回可核对的偏好线索，该片段可以稍后重试。");
    return observations;
  }
  const result = await api("/api/models/analyze-chunk", { ...modelRequestFields(), messages: batch.chat_messages }, { signal });
  if (!Array.isArray(result.observations)) throw new Error("模型服务没有返回结构化线索，请稍后重试。");
  return result.observations;
}
function acceptReport(report, reset = true) {
  state.sourceReport = report; state.partialReport = report; state.latestReport = null; state.reviewedCache = null;
  if (reset) { state.edits = []; state.acceptedEdits = []; state.answers = {}; }
  state.reviewVersion++; clearTimeout(state.reviewTimer);
  if (state.edits.length) queueReview();
}
function safeModelError(error) {
  let text = String(error?.message || error || "模型暂时没有完成，请稍后重试。");
  if (state.custom.apiKey) text = text.split(state.custom.apiKey).join("[已隐藏密钥]");
  return text.replace(/[\r\n]+/g, " ").slice(0, 350);
}
function renderResume() {
  const run = state.modelRun;
  const canResume = Boolean(run && !run.finished && run.signature === modelSignature());
  show("#resume-analysis", canResume && Boolean(state.conversation));
  show("#report-retry", canResume && Boolean(state.sourceReport));
  const detail = run ? `${run.completed || 0} 个片段已完成模型处理${run.failedCursors.length ? `，${run.failedCursors.length} 个片段需重试` : ""}。${run.completed ? "已核验的模型线索与基础线索均已保留。" : "基础线索已整理好；目前没有成功完成的大模型结果。"}你可以重试，也可以确认当前线索后继续选礼。${run.lastError ? ` 原因：${run.lastError}` : ""}` : "";
  $("#resume-description").textContent = detail; $("#report-retry-copy").textContent = detail;
  $("#view-partial-button").disabled = !state.partialReport;
}
async function analyze(mode = "model", resume = false) {
  if (!state.conversation?.message_count) { notify("请先生成聊天预览，至少保留一条消息。", true); return; }
  if (!$("#consent").checked) { notify("请先确认双方同意本次分析。", true); return; }
  if (mode === "model") {
    if (state.plan === "pro" && (!proAvailable() || !state.custom.apiKey)) { openModelSettings(); return; }
    if (state.plan === "free" && !freeAvailable()) { await analyze("rules"); return; }
    if (modelIsRemote() && !$("#remote-consent").checked) { notify("所选模型需要远程处理，请确认允许发送保留的脱敏片段。", true); $("#remote-consent").focus(); return; }
  }
  if (mode === "model" && state.plan === "free") state.freeModelIssue = null;
  const fresh = !(resume && state.modelRun && state.modelRun.signature === modelSignature());
  await busy(mode === "rules" ? "正在整理基础线索" : "正在生成有依据的双方画像", mode === "rules" ? "在浏览器后台扫描全部保留的聊天，提取明确偏好。此模式不调用 LLM。" : "先扫描全部聊天，再逐段精读重点线索，最后核对原话证据。", async (signal, generation) => {
    clearTimeout(state.reviewTimer); state.reviewVersion++;
    await flushMessageEdits(); checkAbort(signal);
    if (mode === "rules" || fresh) invalidateAnalysis();
    if (mode === "rules") {
      const report = await workerCall("analyze", {}, { signal }); checkAbort(signal);
      if (generation !== state.generation) return;
      state.modelRun = null; acceptReport(report); setStep(2);
      notify("基础线索已整理完成。本次使用浏览器规则，没有调用 LLM；你可以确认偏好、继续选礼，或返回使用模型深入分析。"); return;
    }
    const settings = state.plan === "pro" ? state.config.pro : state.config.free;
    if (fresh) {
      const baseline = await workerCall("analyze", {}, { signal }); checkAbort(signal);
      state.partialReport = baseline;
      state.modelRun = { signature: modelSignature(), cursor: 0, completed: 0, failedCursors: [], done: false, finished: false, synthesisDone: false, lastError: "", ...modelIdentity(),
        options: { selection: "priority", max_batches: settings.max_batches || 12, max_chars: settings.max_batch_chars || (modelIsRemote() ? 6000 : 1800), max_messages: settings.max_batch_messages || (modelIsRemote() ? 40 : 20) } };
    }
    const run = state.modelRun; const retryQueue = [...run.failedCursors];
    let report = null, interrupted = false, synthesisError = null, consecutiveFailures = 0;
    try {
      while (retryQueue.length || !run.done) {
        checkAbort(signal);
        const retrying = retryQueue.length > 0, cursor = retrying ? retryQueue.shift() : run.cursor;
        const batch = await workerCall("next-model-batch", { ...run.options, cursor }, { signal });
        if (batch.done) { if (!retrying) run.done = true; continue; }
        progress(`模型正在精读第 ${Number(batch.index ?? cursor) + 1} / ${batch.total_batches || run.options.max_batches} 段`, `全部 ${Number(batch.total_messages || state.conversation.message_count).toLocaleString("zh-CN")} 条聊天已参与基础扫描。模型结果还会核对原始消息编号与引文。`, run.completed, batch.total_batches || run.options.max_batches);
        try {
          const observations = await completeBatch(batch, signal); checkAbort(signal);
          await workerCall("apply-model-observations", { batch_id: batch.batch_id, observations }, { signal });
          if (!retrying) run.completed++;
          else if (run.failedCursors.includes(cursor)) run.completed++;
          run.failedCursors = run.failedCursors.filter(value => value !== cursor); consecutiveFailures = 0;
        } catch (error) {
          if (error.name === "AbortError" || signal.aborted) throw abortError();
          run.lastError = safeModelError(error);
          await workerCall("apply-model-observations", { batch_id: batch.batch_id, observations: [], failed: true });
          if (!run.failedCursors.includes(cursor)) run.failedCursors.push(cursor);
          consecutiveFailures++;
          if (!retrying) run.cursor = batch.next_cursor;
          if ([401, 402, 403, 429].includes(error.status) || error.code === "MODEL_UNAVAILABLE" || consecutiveFailures >= 2) throw error;
        }
        if (!retrying) run.cursor = batch.next_cursor;
      }
      if (run.completed && !run.synthesisDone) {
        checkAbort(signal);
        const prepared = await workerCall("prepare-synthesis", { max_chars: modelIsRemote() ? 16000 : 2000 }, { signal });
        if (prepared.available && (modelIsRemote() || list(prepared.chat_messages).reduce((count, item) => count + String(item.content || "").length, 0) <= 2500)) {
          progress("正在归纳双方画像", "仅使用已核验的线索归纳表达与行为倾向；缺少证据的结论会留空。");
          try {
            let result;
            if (modelIsRemote()) result = await api("/api/models/synthesize", { ...modelRequestFields(), profiles: prepared.profiles, chat_messages: prepared.chat_messages }, { signal });
            else { const engine = await localEngine(signal); result = parseModelJSON(await engine.complete(prepared.chat_messages, { max_tokens: 900, task: 'synthesis' })); }
            checkAbort(signal);
            report = await workerCall("apply-synthesis", { profiles: result.profiles || result }, { signal }); run.synthesisDone = true;
          } catch (error) { if (error.name === "AbortError" || signal.aborted) throw abortError(); synthesisError = error; run.lastError = safeModelError(error); }
        } else run.synthesisDone = true;
      }
      run.finished = run.done && !run.failedCursors.length && run.synthesisDone;
      if (run.finished) run.lastError = "";
    } catch (error) {
      interrupted = true;
      if (error.name === "AbortError" || signal.aborted) throw abortError();
      run.lastError = safeModelError(error);
      if (state.plan === "free") state.freeModelIssue = run.lastError;
      throw new Error(run.completed ? `模型部分步骤未完成：${run.lastError.replace(/[。.!！]+$/u, "")}。已保留此前核验的线索。` : `模型未完成：${run.lastError.replace(/[。.!！]+$/u, "")}。下方是基础线索预览，尚未生成 LLM 画像。可以重试或切换模型。`);
    }
    finally {
      if (generation === state.generation && run === state.modelRun) {
        report = await workerCall("finalize-model", { model_name: run.model, provider: run.provider, interrupted: interrupted || Boolean(run.failedCursors.length) || Boolean(synthesisError), synthesis_failed: Boolean(synthesisError) });
        if (generation === state.generation && run === state.modelRun) {
          acceptReport(report, fresh); refreshModelOptions();
          if (!signal.aborted) setStep(2);
        }
      }
    }
    const missing = run.failedCursors.length;
    if (!run.completed && missing) notify(`模型未完成：${(run.lastError || "尚未取得有效的结构化结果").replace(/[。.!！]+$/u, "")}。下方是基础线索预览，尚未生成 LLM 画像。可以重试或切换模型。`, true, () => analyze("model", true));
    else if (missing || synthesisError) notify(`报告已保留可核验的线索。${missing ? `${missing} 个模型片段未完成。` : ""}${synthesisError ? "画像归纳尚未完成。" : ""}${run.lastError ? ` 原因：${run.lastError}` : ""} 可继续重试。`);
    else notify(`双方画像已生成。模型精读了 ${run.completed} 段聊天；具体覆盖范围见报告。每条偏好都可以查看原话、修改或移除。`);
  }, () => analyze(mode, true));
  renderResume();
}
function reviewedReport() { return state.reviewedCache?.report || state.sourceReport; }
function queueReview() {
  clearTimeout(state.reviewTimer); if (!state.sourceReport) return;
  const version = ++state.reviewVersion, source = state.sourceReport;
  state.reviewTimer = setTimeout(async () => {
    const edits = state.edits.map(edit => ({ ...edit })), recipient = $("#gift-recipient").value;
    try {
      const report = await workerCall("review", { edits, recipient });
      if (version !== state.reviewVersion || source !== state.sourceReport) return;
      state.reviewedCache = { report, recipient }; state.acceptedEdits = edits; renderProfiles();
      if (state.step === 3) { renderRecipient(); renderQuestions(); }
    } catch (error) {
      if (version !== state.reviewVersion || source !== state.sourceReport) return;
      state.edits = state.acceptedEdits.map(edit => ({ ...edit }));
      renderProfiles(); notify(`画像更正暂未保存：${error.message} 先前确认的内容已保留。`, true);
    }
  }, 140);
}
function addEdit(edit) {
  if (state.edits.length >= 190) throw new Error("本次修改较多，请先导出当前报告，再重新开始分析。");
  state.edits.push(edit); invalidateGifts(); queueReview();
}
async function recommend(event) {
  event?.preventDefault();
  if (!state.sourceReport) { notify("请先生成双方画像。", true); return; }
  if (!$("#gift-form").reportValidity()) return;
  const gift = giftPayload();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  if (gift.deliver_by && gift.deliver_by < today) { notify("最晚送达日期已过去，请选择今天或未来日期。", true); return; }
  await busy("正在为这份心意找礼物", "结合收礼人的偏好、预算和忌讳重新筛选。", async (signal, generation) => {
    clearTimeout(state.reviewTimer); state.reviewVersion++;
    const result = await workerCall("recommend", { gift, edits: state.edits, ...(state.catalog ? { catalog: state.catalog } : {}) }, { signal });
    if (generation !== state.generation) return;
    state.latestReport = result.report || { ...reviewedReport(), gifts: result.gifts };
    renderRecipient(); renderQuestions(); renderGifts(result.gifts || state.latestReport.gifts || {});
    show("#gift-empty", false); show("#gift-results"); $("#recommend-button").textContent = "更新礼物建议";
    notify("礼物建议已更新。调整预算、喜好或送达时间后，再点击“更新礼物建议”即可重新筛选。");
    if (window.innerWidth < 700) $(".gift-results-column").scrollIntoView({ behavior: "smooth", block: "start" });
  }, () => recommend());
}
async function exportReport(format) {
  if (!state.sourceReport) return;
  await busy("正在整理报告", "报告包含已确认偏好与原话证据，请按需要保存。", async signal => {
    clearTimeout(state.reviewTimer); state.reviewVersion++;
    if (!state.latestReport) await workerCall("review", { edits: state.edits, recipient: $("#gift-recipient").value }, { signal });
    const result = await workerCall("export", { format, edits: state.edits }, { signal });
    download(result.content, result.filename || `wechat-gift-report.${format === "json" ? "json" : "md"}`, result.mime);
    toast("报告已生成并开始下载。");
  });
}

const SAMPLE_MESSAGES = [
  ["我", "2026-11-03 20:10", "周末想一起做些什么？"],
  ["对方", "2026-11-03 20:12", "我特别喜欢手冲咖啡。"],
  ["我", "2026-11-03 20:13", "好呀，我们找家店坐坐？"],
  ["对方", "2026-11-03 20:15", "家里已经有手冲壶了。"],
  ["对方", "2026-11-03 20:16", "我想买一台便携磨豆机，不过我还没选好。"],
  ["我", "2026-11-03 20:18", "我更喜欢实用的礼物。"],
  ["对方", "2026-11-03 20:20", "我不喜欢浓香香薰。"],
  ["对方", "2026-11-10 20:00", "周六要不要一起试这支新咖啡豆？"],
  ["我", "2026-11-10 20:04", "辛苦了，这几天我来安排。"],
  ["对方", "2026-11-10 20:06", "好期待！"],
  ["我", "2026-11-10 20:08", "我喜欢亲手写卡片。"],
  ["对方", "2026-11-10 20:10", "生日想安静过，别在店里唱生日歌。"],
].map(([sender, timestamp, text]) => ({ sender, timestamp, text }));
function sampleText(format) {
  if (format === "json") return JSON.stringify({ messages: SAMPLE_MESSAGES }, null, 2);
  if (format === "csv") return "sender,timestamp,text\n" + SAMPLE_MESSAGES.map(message => [message.sender, message.timestamp, message.text].map(value => '"' + value.replaceAll('"', '""') + '"').join(",")).join("\n");
  if (format === "html") {
    const escape = value => value.replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]));
    return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>虚构生日聊天样例</title><body>' + SAMPLE_MESSAGES.map(message => `<div class="message" data-sender="${escape(message.sender)}" data-timestamp="${escape(message.timestamp)}"><span class="sender">${escape(message.sender)}</span><span class="content">${escape(message.text)}</span></div>`).join("\n") + "</body></html>";
  }
  return SAMPLE_MESSAGES.map(message => `[${message.timestamp}] ${message.sender}：${message.text}`).join("\n");
}
function sample(format, load = false) {
  if (state.busy) return;
  const content = sampleText(format);
  if (!load) { download(content, `birthday-chat.${format}`, format === "json" ? "application/json;charset=utf-8" : "text/plain;charset=utf-8"); return; }
  state.sourceFile = null; state.sourceFormat = format; fileMode(false);
  $("#chat-text").value = content; $("#input-format").value = format;
  $("#self-name").value = "我"; $("#partner-name").value = "对方"; $("#chat-file").value = "";
  $("#upload-title").textContent = "也可以上传自己的聊天文件";
  $("#upload-caption").textContent = "当前为虚构生日样例，可编辑体验";
  $("#identity-hint").textContent = "样例中“我”为送礼人，“对方”为收礼人。";
  invalidatePreview();
  notify("已载入虚构样例：对方想要便携磨豆机，已有手冲壶，也表达过庆祝偏好。确认后即可预览。");
}
async function importCatalog(file) {
  if (!file || state.busy) return;
  const generation = state.generation;
  try {
    if (file.size > 4 * 1048576) throw new Error("商品库最大支持 4 MiB，请精简后重新导入。");
    const catalog = JSON.parse((await file.text()).replace(/^\uFEFF/, ""));
    if (generation !== state.generation) return;
    const rows = Array.isArray(catalog) ? catalog : catalog.products;
    if (!Array.isArray(rows)) throw new Error("商品库需要 JSON 商品数组，或包含 products 数组的对象。");
    if (rows.length > 3000) throw new Error("商品库最多支持 3,000 条商品。");
    state.catalog = { products: rows }; $("#catalog-status").textContent = `${file.name} · ${rows.length} 条商品，生成建议时核验字段与链接。`;
    show("#clear-catalog"); invalidateGifts(); toast("商品库已读入本次会话。");
  } catch (error) { if (generation === state.generation) notify(error instanceof SyntaxError ? "商品库 JSON 格式无效，请检查文件。" : error.message, true); }
}
function clearSession() {
  state.generation++; state.previewVersion++; cancelTask(); resetWorker();
  disposeLocalEngine(); state.freeModelIssue = null;
  state.sourceFile = null; state.sourceFormat = "txt"; state.sourceRevision++;
  state.conversation = null; state.preview = null; state.catalog = null; state.page = 0; state.editor = null;
  state.custom.apiKey = ""; state.plan = "free"; state.messageEdits.clear(); clearTimeout(state.messageEditTimer); state.mutationQueue = Promise.resolve();
  invalidateAnalysis();
  $("#chat-text").value = ""; $("#chat-file").value = ""; $("#input-format").value = "txt"; fileMode(false);
  $("#self-name").value = "我"; $("#self-name").placeholder = ""; $("#partner-name").value = "";
  $("#consent").checked = false; $("#remote-consent").checked = false;
  $("#gift-form").reset(); $("#catalog-file").value = "";
  resetUploadCaption(); show("#import-diagnostics", false); replace("#sender-choice-buttons");
  $("#identity-hint").textContent = "导出自带发送方向时，会先按文件中的标记识别。";
  $("#catalog-status").textContent = "尚未添加商品库。";
  show("#clear-catalog", false); show("#festival-field", false);
  for (const selector of ["#profiles", "#relationship-content", "#preview-messages", "#analysis-summary", "#gift-results", "#recipient-summary", "#followup-questions", "#sender-options", "#preview-pagination"]) replace(selector);
  show("#preview-section", false); show("#gift-results", false); show("#gift-empty");
  $("#edit-preference-dialog").close(); $("#model-settings-dialog").close();
  $("#edit-preference-label").value = ""; $("#custom-api-key").value = ""; $("#activation-code").value = "";
  updateInputCount(); setStep(1, false); refreshModelOptions();
  notify("本次聊天、画像、问答与自定义 API 密钥已清除。你手动下载的报告仍保存在设备中；浏览器可保留不含聊天的模型文件缓存。");
  window.scrollTo({ top: 0, behavior: "smooth" });
}
function bindEvents() {
  $("#chat-text").addEventListener("input", () => invalidatePreview());
  $("#chat-text").addEventListener("paste", event => {
    const pasted = event.clipboardData?.getData("text/plain");
    if (pasted && pasted.length > 262144) {
      event.preventDefault(); const input = event.currentTarget;
      const content = input.value.slice(0, input.selectionStart) + pasted + input.value.slice(input.selectionEnd);
      importFile(new File([content], `粘贴的聊天.${$("#input-format").value}`, { type: "text/plain" }));
    }
  });
  $("#input-format").addEventListener("change", () => invalidatePreview());
  $("#self-name").addEventListener("change", () => {
    const own = $("#self-name").value.trim(), names = $$("#sender-options option").map(item => item.value);
    if (names.length === 2 && names.includes(own)) $("#partner-name").value = names.find(name => name !== own);
    invalidatePreview(false); renderSenderChoices();
  });
  $("#partner-name").addEventListener("change", () => invalidatePreview(false));
  $("#chat-file").addEventListener("change", event => importFile(event.target.files[0]));
  $("#remove-upload").addEventListener("click", () => {
    state.sourceFile = null; state.sourceFormat = "txt"; state.inspected = null;
    $("#chat-file").value = ""; $("#input-format").value = "txt"; fileMode(false); invalidatePreview();
    resetUploadCaption();
    $("#chat-text").focus();
  });
  const dropzone = $("#dropzone");
  for (const name of ["dragenter", "dragover"]) dropzone.addEventListener(name, event => { event.preventDefault(); dropzone.classList.add("dragging"); });
  for (const name of ["dragleave", "drop"]) dropzone.addEventListener(name, event => { event.preventDefault(); dropzone.classList.remove("dragging"); });
  dropzone.addEventListener("drop", event => { if (event.dataTransfer.files.length) importFile(event.dataTransfer.files[0]); });
  $("#inspect-chat").addEventListener("click", () => busy("正在识别聊天双方", "在后台读取昵称和发送方向，避免混淆双方偏好。", signal => inspect(signal)));
  $("#load-sample").addEventListener("click", () => sample("txt", true));
  $$("[data-download-sample]").forEach(button => button.addEventListener("click", () => sample(button.dataset.downloadSample)));
  $("#preview-button").addEventListener("click", preview);
  $("#swap-roles").addEventListener("click", async () => {
    if (!state.conversation || state.busy) return;
    await busy("正在交换双方身份", "聊天内容保留，双方角色会重新对应。", async signal => {
      await flushMessageEdits(); await workerCall("swap", {}, { signal });
      const own = $("#self-name").value; $("#self-name").value = $("#partner-name").value || "对方"; $("#partner-name").value = own;
      invalidateAnalysis(); await loadPage(state.page); toast("双方身份已交换，请再次核对。");
    });
  });
  $("#analyze-button").addEventListener("click", () => analyze(state.plan === "free" && (!freeAvailable() || state.freeModelIssue) ? "rules" : "model"));
  $("#rules-preview-button").addEventListener("click", () => analyze("rules"));
  $("#retry-free-model").addEventListener("click", () => analyze("model", true));
  $("#resume-model-button").addEventListener("click", () => analyze("model", true));
  $("#retry-from-report").addEventListener("click", () => analyze("model", true));
  $("#continue-with-report").addEventListener("click", () => setStep(3));
  $("#view-partial-button").addEventListener("click", () => { if (state.partialReport) { if (!state.sourceReport) acceptReport(state.partialReport); setStep(2); } });
  $("#cancel-task").addEventListener("click", cancelTask);
  document.addEventListener("keydown", event => { if (state.busy && event.key === "Escape") { event.preventDefault(); cancelTask(); } });
  $("#open-model-settings").addEventListener("click", openModelSettings); $("#change-model").addEventListener("click", openModelSettings);
  $("#model-settings-form").addEventListener("submit", saveModelSettings);
  for (const selector of ["#close-model-settings", "#cancel-model-settings"]) $(selector).addEventListener("click", () => $("#model-settings-dialog").close());
  $$('input[name="model-plan"]').forEach(input => input.addEventListener("change", renderModelDialog));
  $("#custom-provider").addEventListener("change", () => {
    const provider = list(state.config?.pro?.custom_providers).find(item => item.id === $("#custom-provider").value);
    $("#custom-model").value = provider?.default_model || PROVIDER_DEFAULTS[$("#custom-provider").value] || "";
    $("#custom-api-key").value = "";
  });
  $("#activate-pro").addEventListener("click", activatePro);
  $$(".step[data-step]").forEach(button => button.addEventListener("click", () => setStep(Number(button.dataset.step))));
  $("#to-gifts").addEventListener("click", () => setStep(3)); $("#back-to-profiles").addEventListener("click", () => setStep(2));
  $("#save-preference").addEventListener("click", savePreference);
  $("#edit-preference-label").addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); savePreference(); } });
  $("#gift-form").addEventListener("submit", recommend);
  $("#gift-form").addEventListener("input", () => { if (state.latestReport) invalidateGifts(); });
  $("#gift-form").addEventListener("change", () => { if (state.latestReport) invalidateGifts(); });
  $("#gift-recipient").addEventListener("change", () => { invalidateGifts(); renderRecipient(); renderQuestions(); queueReview(); });
  $$('input[name="occasion"]').forEach(input => input.addEventListener("change", () => show("#festival-field", Boolean($('input[name="occasion"]:checked')?.value === "节日"))));
  $("#catalog-file").addEventListener("change", event => importCatalog(event.target.files[0]));
  $("#clear-catalog").addEventListener("click", () => { state.catalog = null; $("#catalog-file").value = ""; $("#catalog-status").textContent = "尚未添加商品库。"; show("#clear-catalog", false); invalidateGifts(); });
  $$('[data-export]').forEach(button => button.addEventListener("click", () => exportReport(button.dataset.export)));
  $("#print-report").addEventListener("click", () => {
    const opened = $$("details.evidence").filter(item => !item.open); opened.forEach(item => { item.open = true; });
    const restore = () => { opened.forEach(item => { item.open = false; }); window.removeEventListener("afterprint", restore); };
    window.addEventListener("afterprint", restore); window.print();
  });
  $("#clear-session").addEventListener("click", clearSession);
  window.addEventListener("pageshow", event => { if (event.persisted) clearSession(); });
  window.addEventListener("pagehide", () => {
    state.generation++; state.previewVersion++;
    state.sourceReport = null; state.latestReport = null; state.reviewedCache = null; state.partialReport = null; state.preview = null;
    state.sourceFile = null; state.edits = []; state.answers = {}; state.catalog = null;
    state.custom.apiKey = ""; $("#custom-api-key").value = ""; $("#activation-code").value = "";
    cancelTask(); resetWorker(); disposeLocalEngine();
  });
}
async function loadConfig() {
  try {
    state.config = await api("/api/config"); state.configError = null;
    const providers = list(state.config.pro?.custom_providers);
    if (providers.length) replace("#custom-provider", ...providers.map(provider => node("option", { value: provider.id, text: provider.name || provider.id })));
    const first = providers.find(provider => provider.id === state.custom.provider) || providers[0];
    if (first && !state.custom.apiKey) { state.custom.provider = first.id; state.custom.model = first.default_model || PROVIDER_DEFAULTS[first.id] || ""; }
    if (!state.sourceFile && !$("#chat-text").value) $("#upload-caption").textContent = uploadCaption();
    refreshModelOptions();
  } catch (error) {
    state.configError = error; refreshModelOptions();
    notify(`模型服务状态暂不可用。文件导入与基础线索预览仍可使用。${error.message}`, true, loadConfig);
  }
}
async function initialize() { bindEvents(); refreshModelOptions(); await loadConfig(); }
initialize();
