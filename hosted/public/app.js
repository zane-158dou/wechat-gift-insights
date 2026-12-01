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
    const edits = preference && (preference.label !== label || preference.kind !== kind) ? [{ role, action: "remove", kind: preference.kind, label: preference.label }] : [];
    addEdits([...edits, { role, action: "add", kind, label }]);
    $("#edit-preference-dialog").close();
    renderProfiles();
    renderRecipient();
    toast("偏好修改已提交，将标记为用户确认。");
  } catch (error) { notify(error.message, true); }
}

function preferenceCard(role, preference) {
  const sourceLabel = insightSourceLabel(preference);
  const tags = node("span", {}, node("span", { class: `tag ${levelClass(preference.level)}`, text: sourceLabel }));
  if (STATUS_NAMES[preference.status]) tags.append(node("span", { class: `tag ${preference.status === "conflicted" ? "danger" : "neutral"}`, text: STATUS_NAMES[preference.status] }));
  const actions = node("div", { class: "preference-actions" });
  if (preference.level !== "user_confirmed" || preference.status === "conflicted") actions.append(node("button", { type: "button", text: "确认这条", onclick: () => {
    try { addEdit({ role, action: "add", kind: preference.kind, label: preference.label }); renderProfiles(); toast("已提交这条偏好的确认。"); }
    catch (error) { notify(error.message, true); }
  }}));
  actions.append(node("button", { type: "button", text: "修改", onclick: () => openPreferenceEditor(role, preference) }),
    node("button", { type: "button", class: "remove-preference", text: "移除", "aria-label": `移除${preference.label}`, onclick: () => {
      try { addEdit({ role, action: "remove", kind: preference.kind, label: preference.label }); renderProfiles(); toast("已提交这条线索的移除请求。"); }
      catch (error) { notify(error.message, true); }
    }}));
  return node("article", { class: `preference ${preference.level}` },
    node("div", { class: "preference-top" }, node("span", { class: "preference-title", text: preference.label }), tags),
    evidence(preference.evidence), evidence(preference.counter_evidence, true),
    preference.level === "user_confirmed" ? null : preference.source === "model-event" || preference.source === "model" ? node("p", { class: "field-hint", text: "模型依据上下文识别；引用来源已核对，语义解释仍请你确认。" }) : isRuleCandidate(preference) ? node("p", { class: "field-hint", text: "仅由词句规则初筛，尚未理解对话含义。确认后才作为选礼依据；可能已有或不喜欢的物品会先提示核对。" }) : null,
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
    node("span", { class: `tag ${levelClass(item.level)}`, text: insightSourceLabel(item) }),
    item.context && item.behavior ? node("p", { text: `当${item.context}时：${item.behavior}` }) : detail && detail !== label ? node("p", { text: detail }) : null,
    item.session_count || item.independent_sessions ? node("p", { class: "field-hint", text: `来自 ${item.session_count || item.independent_sessions} 次独立会话${item.day_count || item.evidence_days ? `，跨 ${item.day_count || item.evidence_days} 天` : ""}。${item.scope_note || item.note || ""}` }) : null,
    evidence(item.evidence), evidence(item.counter_evidence, true),
    isRuleCandidate(item) ? node("p", { class: "field-hint", text: "这是待核对的措辞线索，不代表已确定的性格或送礼偏好。送礼方式请在选礼页补充。" }) : null,
    ["model", "model-event"].includes(item.source) && !list(item.counter_evidence).length ? node("p", { class: "field-hint", text: "本次已读片段中未附相反线索，不代表其他情境下也成立。" }) : null);
}

function eventCard(item) {
  const stance = item.stance === "historical" || item.status === "historical" ? "过往情境" : item.level === "direct" && item.stance === "explicit" ? "原话表达 · 模型识别" : "情境推测 · 待确认";
  const details = node("dl", { class: "event-facts" });
  for (const [key, title] of [["context", "发生情境"], ["behavior", "表达或行动"], ["outcome", "结果与反馈"]]) {
    details.append(node("dt", { text: title }), node("dd", { text: item[key] || "原话未说明" }));
  }
  return node("article", { class: "event-card" },
    node("div", { class: "preference-top" }, node("h5", { text: item.label || "一次聊天事件" }), node("span", { class: `tag ${item.level === "inferred" ? "inferred" : "neutral"}`, text: stance })),
    details, evidence(item.evidence), evidence(item.counter_evidence, true));
}

function renderProfiles() {
  const report = reviewedReport();
  if (!report) return;
  const semantic = report.semantic || {};
  const modelUsed = semantic.mode === "model-assisted" || semantic.mode === "llm";
  const modelAttempted = Boolean(semantic.total_batches || semantic.failed_batches);
  const total = report.conversation?.message_count || 0;
  const synthesisLabels = { complete: "画像归纳完成", partial: "画像归纳部分完成", failed: "画像归纳失败，保留已核验事件", no_evidence: "跨会话证据不足，暂不归纳稳定倾向", skipped_limit: "归纳内容超限，未执行最后阶段", not_supported: "当前模型未提供画像归纳" };
  const covered = semantic.model_messages_processed ?? semantic.processed_messages ?? semantic.messages_fully_processed ?? semantic.messages_considered ?? 0;
  const fullyCovered = semantic.model_messages_fully_processed ?? semantic.messages_fully_processed;
  const totalChars = semantic.chars_total ?? semantic.total_chars;
  const processedChars = semantic.chars_processed ?? semantic.processed_chars ?? 0;
  let coverage = modelUsed ? `基础扫描 ${total} 条 · LLM 精读涉及 ${covered} / ${total} 条消息${semantic.failed_batches ? ` · ${semantic.failed_batches} 批失败` : ""}${semantic.omitted_messages ? ` · ${semantic.omitted_messages} 条未发送` : ""}` : modelAttempted ? "浏览器规则预览 · 模型尚未完成，以下线索需要确认" : "浏览器规则预览 · 仅整理待确认候选，未调用 LLM";
  if (modelUsed && fullyCovered != null && fullyCovered !== covered) coverage += `（其中 ${fullyCovered} 条全文已读，其余为消息片段）`;
  if (modelUsed && totalChars != null) coverage += ` · 模型字符处理 ${Number(processedChars).toLocaleString("zh-CN")} / ${Number(totalChars).toLocaleString("zh-CN")}`;
  if (modelUsed && semantic.unprocessed_chars) coverage += ` · ${Number(semantic.unprocessed_chars).toLocaleString("zh-CN")} 字符未完成处理`;
  if (modelUsed && semantic.omitted_chars) coverage += ` · ${Number(semantic.omitted_chars).toLocaleString("zh-CN")} 字符未进行模型处理`;
  if (semantic.pipeline === "events-v2") coverage += ` · ${semantic.session_count || semantic.total_sessions || 0} 次会话 · ${semantic.accepted_events || 0} 条已核对来源的事件`;
  if (semantic.rejected_observations) coverage += ` · ${semantic.rejected_observations} 条结果未通过来源核验，相关规则预览保留`;
  const synthesisStatus = semantic.synthesis?.status;
  if (modelUsed && synthesisLabels[synthesisStatus]) coverage += ` · ${synthesisLabels[synthesisStatus]}`;
  if (modelUsed && semantic.synthesis?.evidence_count != null) coverage += ` · 归纳输入 ${semantic.synthesis.evidence_count} 条原话${semantic.synthesis.evidence_omitted ? `，另有 ${semantic.synthesis.evidence_omitted} 条原话未进入归纳` : ""}`;
  const stageLabels = { complete: "已完成", partial: "部分完成", failed: "未完成", pending: "待完成", needs_review: "待你确认", no_evidence: "证据不足", insufficient_evidence: "证据不足", skipped_limit: "超限跳过", not_configured: "规则模式", not_supported: "未启用", cleared_after_review: "画像已更正，旧归纳已清除" };
  replace("#analysis-summary", node("div", {}, node("strong", { text: `从 ${total} 条聊天里，整理你们各自的偏好` }), node("p", { text: `${coverage}。画像根据当前片段生成，不能代替完整的个人了解。` }),
    list(report.stages).length ? node("div", { class: "report-stages" }, ...report.stages.map(stage => node("span", { class: `stage-chip ${stage.status === "failed" ? "failed" : ""}`, title: stage.detail || "", text: `${stage.title || stage.id} · ${stageLabels[stage.status] || stage.status || ""}` }))) : null),
    node("span", { class: `tag ${modelUsed && semantic.model_coverage_complete && !semantic.failed_batches && synthesisStatus === "complete" ? "confirmed" : "neutral"}`, text: modelUsed ? semantic.failed_batches || ["failed", "partial"].includes(synthesisStatus) ? "模型部分步骤未完成 · 可查看保留线索" : semantic.model_coverage_complete ? "分阶段分析 · 原话可追溯" : "部分片段已分析 · 请核对覆盖范围" : modelAttempted ? "模型尚未完成 · 线索待确认" : "基础候选预览 · 未调用模型" }));
  const profiles = ["self", "partner"].map(role => {
    const profile = report.profiles?.[role] || {};
    const body = node("div", { class: "profile-body" });
    for (const [index, kind] of ["want", "like", "owns", "avoid"].entries()) {
      const preferences = list(profile.preferences).filter(item => item.kind === kind);
      body.append(category(KIND_NAMES[kind], index + 1, preferences.length ? preferences.map(item => preferenceCard(role, item)) : [node("p", { class: "empty-insight", text: kind === "owns" ? "暂无明确的已有物品线索，可以手动补充。" : "这段聊天里还没有足够明确的线索。" })], preferences.length));
    }
    const unresolved = list(profile.unresolved_constraints);
    if (unresolved.length) body.append(category("购买前需要核对", 5, [node("p", { class: "coverage-warning", text: `基础扫描发现可能的已有物品或忌讳，模型尚未明确解释。涉及这些物品的推荐会先暂停，确认或移除后再选。${profile.limits?.unresolved_constraints_omitted ? `此处展示 ${unresolved.length} 项，另外 ${profile.limits.unresolved_constraints_omitted} 项仍保留在会话中参与筛选。` : ""}` }), ...unresolved.map(item => preferenceCard(role, { ...item, level: "inferred" }))], unresolved.length));
    const expressions = [];
    for (const [kind, name] of [["style", "表达方式"], ["intent", "沟通意图"], ["emotion", "情绪表达"]]) {
      for (const [label, item] of Object.entries(profile.expressions?.[kind] || {})) expressions.push(observation({ ...item, label: `${name} · ${label}` }));
    }
    body.append(category("沟通与表达", 5, expressions.length ? expressions : [node("p", { class: "empty-insight", text: "表达习惯暂不明确，需要更多相关情境。" })]));
    const events = list(profile.events || report.events?.[role]);
    if (events.length) body.append(category("从聊天中还原的事件", 6, [node("p", { class: "field-hint", text: `模型结合前后对话归纳。原话与发言人已核对；情境、行动和结果的解释仍可能有误。${profile.limits?.events_omitted ? `共识别 ${profile.limits.events_found} 个事件，此处展示最近 ${events.length} 个；其余已参与本次汇总。` : ""}` }), ...events.map(eventCard)], events.length));
    const behaviorItems = list(profile.behavior_patterns);
    body.append(category("情境中的行为", 7, behaviorItems.length ? behaviorItems.map(item => observation(item)) : [node("p", { class: "empty-insight", text: "还没有足够的相关情境，暂不概括行为模式。" })]));
    const longitudinal = list(profile.personality_hypotheses);
    body.append(category("跨会话的长期倾向", 8, longitudinal.length ? longitudinal.map(item => observation(item)) : [node("p", { class: "empty-insight", text: "需要跨不同会话的重复证据。一次情绪、一次客套或几条短回复不足以判断性格。" })]));
    body.append(category("适合的送礼方式", 7, list(profile.gifting_style).length ? profile.gifting_style.map(item => observation(item)) : [node("p", { class: "empty-insight", text: "暂时无法确认是否喜欢惊喜、公开庆祝或私下送礼。" })]));
    if (list(profile.unknowns).length) body.append(category("还需要了解", 8, [node("ul", { class: "unknown-list" }, ...profile.unknowns.map(item => node("li", { text: labelOf(item) })))]));
    return node("article", { class: `panel profile-card ${role}` },
      node("div", { class: "profile-header" }, node("div", { class: "profile-avatar", "aria-hidden": "true", text: role === "self" ? "我" : "你" }),
        node("div", {}, node("h3", { text: role === "self" ? "我的画像" : "对方的画像" }), node("p", { text: `${profile.message_count || 0} 条发言 · 每条线索标明来源与确认状态` })),
        node("button", { class: "text-button", type: "button", text: "+ 补充偏好", onclick: () => openPreferenceEditor(role) })), body);
  });
  replace("#profiles", ...profiles);
  const notes = [...new Set([report.limits?.note, ...Object.values(report.profiles || {}).map(profile => profile.limits?.note)].filter(Boolean))];
  if (modelUsed && semantic.selection_strategy) notes.unshift(semantic.selection_strategy);
  if (semantic.interpretation_note) notes.push(semantic.interpretation_note);
  if (semantic.plan_truncated) notes.push("本次计划达到处理上限，剩余内容未进入模型。请按日期拆分文件后继续，不要把当前报告当作完整画像。");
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

function giftDraft(role) {
  if (!state.giftDrafts.has(role)) state.giftDrafts.set(role,{wish:"",selected:new Map()});
  return state.giftDrafts.get(role);
}
function renderGiftReview(report,role) {
  const prefs = list(report.profiles?.[role]?.preferences);
  const candidates = prefs.filter(p => ["want","like"].includes(p.kind) && isRuleCandidate(p) && p.status === "active" && p.evidence?.some(e => e.role === role && e.quote))
    .sort((a,b) => Number(b.kind === "want") - Number(a.kind === "want")).slice(0,2);
  const draft = giftDraft(role), keys = candidates.map(p => p.kind+"|"+p.label);
  for (const key of draft.selected.keys()) if (!keys.includes(key)) draft.selected.delete(key);
  const update = () => { $("#apply-gift-review").disabled = !draft.selected.size && !draft.wish.trim(); };
  $("#gift-wish").value = draft.wish;
  const rows = candidates.map((p,index) => {
    const key = keys[index], quote = p.evidence.find(e => e.role === role && e.quote);
    const input = node("input",{type:"checkbox",checked:draft.selected.has(key)});
    input.addEventListener("change",() => {
      if (input.checked) draft.selected.set(key,{action:"add",role,kind:p.kind,label:p.label});
      else draft.selected.delete(key);
      invalidateGifts(); update();
    });
    return node("label",{class:"gift-candidate"},input,node("span",{},node("strong",{text:p.label}),node("small",{text:ROLES[role]+" · "+quote.message_id+" · “"+quote.quote+"”"})));
  });
  replace("#gift-candidates",...rows);
  $("#gift-review-hint").textContent = candidates.length ? "勾选符合现状的原话，或填写一个明确愿望。" : "可以填写一个你已核实的愿望。";
  show("#gift-review"); update();
}
function renderRecipient() {
  const report = state.latestReport || reviewedReport();
  if (!report) return;
  const role = $("#gift-recipient").value;
  renderGiftReview(report,role);
  const preferences = list(report.profiles?.[role]?.preferences).filter(item => ["direct", "user_confirmed"].includes(item.level) && !["historical", "conflicted", "needs_review"].includes(item.status) && !isRuleCandidate(item));
  const chips = preferences.slice(0, 12).map(item => node("span", { class: `recipient-chip${["avoid", "owns"].includes(item.kind) ? " avoid" : ""}`, text: `${item.kind === "owns" ? "已有" : item.kind === "avoid" ? "避开" : item.kind === "want" ? "想要" : "喜欢"} · ${item.label}` }));
  replace("#recipient-summary", node("h3", { text: `这次送给${role === "self" ? "自己" : "对方"} · 从这些线索出发` }),
    node("div", { class: "recipient-chips" }, ...(chips.length ? chips : [node("span", { class: "recipient-chip", text: "尚无明确偏好，可在左侧补充" })])),
    node("p", { text: "当前已确认或模型识别的原话表达用于选品。未确认候选不作为喜好；可能已有、忌讳或冲突的物品会先提示核对。" }));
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
  });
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
  content.push(node("div", { class: "gift-results-header" }, node("div", {}, node("h3", { text: "为这次心意，整理好的选择" }), node("p", { text: `${gifts.occasion || giftPayload().occasion} · 预算 ¥${gifts.budget_cny || $("#gift-budget").value}${gifts.deliver_by ? ` · 最晚 ${gifts.deliver_by}` : ""}` })), node("span", { class: "tag confirmed", text: (products.length ? products.length+" 件商品 · " : "")+ideas.length+" 个方向" })));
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
const KIND_NAMES = { want: "愿望线索", like: "兴趣线索", owns: "已有物品线索", avoid: "忌讳线索" };
const LEVEL_NAMES = { direct: "本人表达", observed: "对话观察", inferred: "推测 · 待确认", user_confirmed: "用户已确认" };
const STATUS_NAMES = { conflicted: "存在冲突", historical: "过往偏好", changed: "偏好有变化", needs_review: "购买前核对" };
const PAGE_SIZE = 30;
const PROVIDER_DEFAULTS = { qwen: "qwen-plus", deepseek: "deepseek-flash", openai: "gpt-4.1-mini" };
const state = {
  config: null, configError: null, conversation: null, preview: null, inspected: null,
  sourceFile: null, sourceFormat: "txt", sourceRevision: 0, inspectedRevision: -1,
  sourceReport: null, latestReport: null, reviewedCache: null, edits: [], acceptedEdits: [],
  catalog: null, answers: {}, step: 1, page: 0, generation: 0, previewVersion: 0,
  activeController: null, busy: false, editor: null, toastTimer: null, reviewTimer: null, reviewVersion: 0, modelCheckController: null,
  worker: null, requestSequence: 0, pending: new Map(), mutationQueue: Promise.resolve(),
  giftDrafts: new Map(), messageEdits: new Map(), messageEditTimer: null,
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
function isRuleCandidate(item) { return item?.level !== "user_confirmed" && ["rules", "unverified-rule", "unreconciled-rule"].includes(item?.source); }
function insightSourceLabel(item) {
  if (item?.level === "user_confirmed") return LEVEL_NAMES.user_confirmed;
  if (isRuleCandidate(item)) return "规则候选 · 待确认";
  if (item?.level === "direct" && ["model", "model-event"].includes(item?.source)) return "原话表达 · 模型识别";
  return LEVEL_NAMES[item?.level] || "待确认";
}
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
    error.code = data.code || data.error?.code; error.status = response.status;
    error.phase = data.phase; error.retryable = Boolean(data.retryable); error.retryAfterSeconds = data.retry_after_seconds; throw error;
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
  $("#busy-progress").removeAttribute("value"); $("#busy-detail").textContent = ""; $("#busy-model-detail").textContent = "";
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
  show("#resume-analysis", false); state.giftDrafts.clear();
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
  return `TXT · CSV · JSON · HTML（≤${textLimit} MiB） · Wetrace ZIP（≤512 MiB，唯一根目录 data.js 可至 1 GiB）`;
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
      payload={format:'zip',file:state.sourceFile}; // Pass the File itself for bounded reads in the worker.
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
  const limit = format==='zip'?(state.config?.limits?.max_data_js_zip_bytes || 1024**3):(state.config?.limits?.max_input_bytes || 32 * 1024 * 1024);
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
function teamAvailable() { return state.config?.free?.mode === "cloud" && Boolean(state.config?.user?.signed_in); }
function freeAvailable() {
  if (state.plan === "hosted") return teamAvailable();
  return Boolean(navigator.gpu || (state.config?.free?.mode === "browser" && state.config.free.requires_webgpu === false));
}
function modelIsRemote() { return state.plan === "pro" || state.plan === "hosted"; }
function modelIdentity() {
  if (state.plan === "pro") return {tier:"pro", provider:state.custom.provider, model:state.custom.model};
  if (state.plan === "hosted") return {tier:"free", provider:"default-cloud", model:state.config?.free?.name || "站点云模型"};
  return {tier:"free", provider:"browser", model:"Qwen2.5 · 浏览器免费模型"};
}
function modelSignature() { return JSON.stringify({ ...modelIdentity(), scope: $("#analysis-scope")?.value || "priority" }); }
function refreshModelOptions() {
  const free = state.config?.free || {}, pro = state.config?.pro || {};
  const custom = state.plan === "pro", team = state.plan === "hosted";
  const available = custom ? proAvailable() && Boolean(state.custom.apiKey && state.custom.model) : freeAvailable();
  $("#analyze-button").disabled = !state.conversation?.message_count;
  $("#analyze-model-button").disabled = !state.conversation?.message_count || !available;
  $("#model-choice-name").textContent = custom ? "自定义云模型" : team ? "站点云模型" : "设备端模型";
  $("#model-badge").textContent = custom ? state.custom.model || "待配置" : team ? free.name || "站点云模型" : "Qwen2.5 · 0.5B";
  $("#model-description").textContent = custom ? "使用你配置的供应商和 API 密钥，费用由该模型账户承担。" : team ? "站点承担调用费用。勾选同意后才会发送脱敏片段。" : "首次使用需下载约 278 MB 模型文件，在支持 WebGPU 的设备上运行。"+(available ? "" : "当前设备无法运行，可继续使用基础画像。");
  $("#analysis-scope-note").textContent = $("#analysis-scope").value === "all" ? "按顺序阅读所有片段。每段都需要推理，进度只保留在本页。" : "扫描全部聊天后，最多选取 12 个片段深入阅读。";
  show("#remote-consent-label", modelIsRemote());
  $("#remote-consent-text").textContent = "我同意将保留的脱敏片段发送至"+(custom ? state.custom.provider : free.name || "站点云模型")+"，用于本次分析。";
  show("#hosted-signin", Boolean(free.cloud_configured && !state.config?.user?.signed_in));
  show("#hosted-plan-option", teamAvailable());
  $("#hosted-plan-radio").disabled = !teamAvailable();
  $("#hosted-plan-state").textContent = free.name || "站点提供";
  $("#pro-plan-state").textContent = pro.mode === "trial" && pro.available ? "内测开放，自带 API 密钥" : pro.entitled ? "高级版已激活" : "需激活";
  $("#pro-plan-badge").textContent = pro.mode === "trial" && pro.available ? "内测开放" : pro.entitled ? "已激活" : "Pro";
  renderResume();
}
function renderModelDialog() {
  const plan = $('input[name="model-plan"]:checked')?.value || "free";
  const custom = plan === "pro", pro = state.config?.pro || {}, free = state.config?.free || {};
  show("#custom-model-fields", custom);
  show("#activation-fields", custom && pro.mode === "licensed" && !pro.entitled);
  show("#pro-access-note", custom && !proAvailable());
  $("#pro-access-note").textContent = pro.mode === "licensed" ? "自定义模型功能需要有效的高级版权限。填写激活码后，权限由服务器校验。" : "高级版当前未开放，免费版和基础线索预览仍可使用。";
  const requiresSignIn = custom && pro.mode === "licensed" && !pro.entitled && !state.config?.user?.signed_in;
  show("#pro-signin", requiresSignIn);
  $("#activate-pro").disabled = requiresSignIn;
  $("#pro-signin-note").textContent = state.conversation || state.sourceReport ? "登录会离开此页面。如已生成报告，请先导出；聊天文件需要在登录后重新导入。" : "登录后可在当前账户中验证高级版激活码。";
  $("#activation-note").textContent = pro.payment_configured ? "激活结果以当前账户的服务端权限为准。" : "当前没有在线付款入口。已有激活码可以在这里启用。";
  $("#model-capability-note").textContent = custom ? pro.mode === "trial" ? "平台当前内测暂不收费。自定义模型的调用费用由你的模型供应商按其价格收取。" : "高级版使用你自己的模型账户；模型供应商的调用费用另计。" : plan === "hosted" ? "登录后可用站点每日额度，分析前需要单独同意发送片段。" : !navigator.gpu ? "这台设备暂时无法运行默认模型。免费基础分析仍可直接使用，报告会明确标注没有调用大模型。" : "先用一个不含聊天的短任务检测设备，再开始分段分析。支持完整阅读或重点试读；轻量模型的理解结果需要你核对。";
  $("#save-model-settings").disabled = custom ? !proAvailable() : false;
}
function openModelSettings() {
  cancelModelCheck();
  $(`input[name="model-plan"][value="${state.plan}"]`).checked = true;
  $("#custom-provider").value = state.custom.provider; $("#custom-model").value = state.custom.model; $("#custom-api-key").value = state.custom.apiKey;
  $("#model-test-status").textContent="";renderModelDialog(); $("#model-settings-dialog").showModal();
}
function cancelModelCheck() {
  state.modelCheckController?.abort(); state.modelCheckController = null;
  $("#check-custom-model").disabled = false; $("#model-test-status").textContent = "";
}
async function checkCustomModel(){
  cancelModelCheck();
  const button=$("#check-custom-model"),status=$("#model-test-status");
  const provider=$("#custom-provider").value,model=$("#custom-model").value.trim(),apiKey=$("#custom-api-key").value.trim();
  if(!model||!apiKey){status.textContent="请先填写模型名称与 API 密钥。";return;}
  if(!proAvailable()){status.textContent="此账号暂时不能使用高级模型。";return;}
  const controller = new AbortController(), generation = state.generation;
  state.modelCheckController = controller;
  button.disabled=true;status.textContent="正在用虚构 JSON 检测 API 连接，不会发送任何聊天记录。";
  try{
    const result=await api("/api/models/check",{tier:"pro",provider,model,api_key:apiKey,consent:true,remote_consent:true},{signal:controller.signal});
    if (state.modelCheckController !== controller || generation !== state.generation) return;
    status.textContent=`连接成功：${result.model}（${(Number(result.elapsed_ms||0)/1000).toFixed(1)} 秒）。现在可以选择试读。`;
  }catch(error){if (state.modelCheckController === controller && generation === state.generation && error.name !== "AbortError") status.textContent=`连接未通过：${safeModelError(error)}`;}
  finally{if (state.modelCheckController === controller) {state.modelCheckController=null;button.disabled=false;}}
}
function saveModelSettings(event) {
  event.preventDefault();
  const plan = $('input[name="model-plan"]:checked').value;
  if (plan === "hosted" && !teamAvailable()) return;
  const before = modelSignature();
  if (plan === "pro") {
    if (!proAvailable()) { renderModelDialog(); return; }
    const provider = $("#custom-provider").value, model = $("#custom-model").value.trim(), key = $("#custom-api-key").value.trim();
    if (!model || !key) { $(model ? "#custom-api-key" : "#custom-model").focus(); toast("请填写模型名称与 API 密钥。"); return; }
    if (!list(state.config?.pro?.custom_providers).some(item => item.id === provider)) { toast("请选择已支持的模型服务。"); return; }
    state.custom = { provider, model, apiKey: key };
  } else { state.freeModelIssue = null; }
  state.plan = plan;
  if (before !== modelSignature() || state.modelRun?.signature !== modelSignature()) { state.modelRun = null; state.partialReport = null; }
  cancelModelCheck(); $("#remote-consent").checked = false; $("#model-settings-dialog").close(); refreshModelOptions();
  toast(plan === "pro" ? "已选择自定义模型。密钥仅留在本次会话内存中。" : plan === "hosted" ? "已选择站点云模型。" : "已选择设备端模型。");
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
function inferenceProgress(update = {}) {
  if (!state.busy) return;
  const names = { tokenizing: "正在检查片段长度", prefill: "正在读取当前片段", generating: "正在生成结构化结果", validating: "正在校验结果格式", retrying: "正在调整输出格式", preflight: "正在执行短任务预检", ready: "短任务预检通过" };
  const label = names[update.phase] || update.text || update.message || "模型正在准备";
  const elapsed = Number.isFinite(update.elapsed_ms) ? ` · ${Math.floor(update.elapsed_ms / 1000)} 秒` : "";
  const generated = Number.isFinite(update.generated_chars) ? ` · 已生成 ${update.generated_chars} 字符` : "";
  const tokens = Number.isFinite(update.completion_tokens) ? ` · ${update.completion_tokens} 个输出 token` : "";
  $("#busy-model-detail").textContent = `${label}${elapsed}${generated}${tokens}`;
}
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
        const checking = update?.phase && update.phase !== "download" && update.phase !== "initializing";
        progress(checking ? "正在检查免费模型能否实际完成任务" : "正在下载与初始化免费模型", checking ? "使用不含聊天内容的小任务预检。通过后才开始读取你的聊天片段。" : typeof update === "string" ? update : update?.text || update?.message || "首次准备可能需要几分钟。", Number.isFinite(ratio) ? ratio : null, 1);
        if (checking) inferenceProgress(update);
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
  return { tier: state.plan === "pro" ? "pro" : "free", ...(state.plan === "pro" ? { provider: state.custom.provider, model: state.custom.model, api_key: state.custom.apiKey } : {}), consent: true, remote_consent: true };
}
async function remoteModelRequest(path, payload, signal) {
  // A site rate window is recoverable without re-reading successful segments.
  // Provider quota/authentication failures stay actionable and are not retried.
  for (let attempt = 0; attempt < 2; attempt++) {
    checkAbort(signal);
    try { return await api(path, payload, { signal }); }
    catch (error) {
      if (attempt || error.code !== "MODEL_RATE_LIMIT") throw error;
      const seconds = Math.max(1, Math.min(65, Number(error.retryAfterSeconds) || 60));
      const until = Date.now() + seconds * 1000;
      while (Date.now() < until) {
        checkAbort(signal);
        $("#busy-model-detail").textContent = `正在等待站点请求频率恢复 · ${Math.ceil((until - Date.now()) / 1000)} 秒后继续；已完成片段保留。`;
        await new Promise((resolve, reject) => {
          const finish = () => { signal?.removeEventListener("abort", cancel); resolve(); };
          const timer = setTimeout(finish, Math.min(1000, Math.max(1, until - Date.now())));
          const cancel = () => { clearTimeout(timer); signal?.removeEventListener("abort", cancel); reject(abortError()); };
          signal?.addEventListener("abort", cancel, { once: true });
          if (signal?.aborted) cancel();
        });
      }
    }
  }
}
async function completeBatch(batch, signal) {
  if (!modelIsRemote()) {
    const engine = await localEngine(signal); checkAbort(signal);
    const result = parseModelJSON(await engine.complete(batch.chat_messages, { max_tokens: 768, task: batch.task || "events", signal, onProgress: update => { if (!signal.aborted) inferenceProgress(update); } })); checkAbort(signal);
    const field = batch.task === "extract" ? "observations" : "events";
    if (!Array.isArray(result[field])) { const error = new Error("模型没有返回可核对的事件，该片段将尝试拆小后重读。"); error.code = "MODEL_OUTPUT_INVALID"; error.retryable = true; throw error; }
    return { [field]: result[field] };
  }
  $("#busy-model-detail").textContent = "正在等待所选模型服务返回当前片段；不会把等待时间当作推理完成度。";
  const result = await remoteModelRequest("/api/models/analyze-chunk", { ...modelRequestFields(), task: batch.task || "events", messages: batch.chat_messages }, signal);
  const field = batch.task === "extract" ? "observations" : "events";
  if (!Array.isArray(result[field])) throw new Error("模型服务没有返回结构化事件，请稍后重试。");
  return { [field]: result[field] };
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
  $("#analyze-model-button").textContent = canResume ? "继续 AI 分析" : "开始 AI 深入分析";
  const failed = run?.failedCount ?? run?.failedCursors?.length ?? 0;
  const detail = run ? `${run.completed || 0} / ${run.totalBatches || "待规划"} 个片段已完成${failed ? `，${failed} 个片段需重试` : ""}${run.splits ? `，已自动拆小 ${run.splits} 次` : ""}。${run.completed ? "继续时会跳过成功片段；已核对来源的事件和原话仍保留。" : "目前尚未取得有效的大模型结果。"}关闭或刷新页面会清除进度。${run.lastError ? ` 原因：${run.lastError}` : ""}` : "";
  $("#resume-description").textContent = detail;
}
async function analyze(mode = "model", resume = false) {
  if (!state.conversation?.message_count) { notify("请先生成聊天预览，至少保留一条消息。", true); return; }
  if (!$("#consent").checked) { notify("请先确认双方同意本次分析。", true); return; }
  if (mode === "rules" && state.sourceReport) { setStep(2); return; }
  if (mode === "model") {
    if (state.plan === "pro" && (!proAvailable() || !state.custom.apiKey)) { openModelSettings(); return; }
    if (state.plan !== "pro" && !freeAvailable()) { notify("当前所选模型无法使用，可以继续使用基础画像或选择其他模型。", true); return; }
    if (modelIsRemote() && !$("#remote-consent").checked) { notify("所选模型需要远程处理，请确认允许发送保留的脱敏片段。", true); $("#remote-consent").focus(); return; }
  }
  if (mode === "model" && state.plan === "free") state.freeModelIssue = null;
  const fresh = !(resume && state.modelRun && state.modelRun.signature === modelSignature());
  await busy(mode === "rules" ? "正在整理基础线索" : "正在生成有依据的双方画像", mode === "rules" ? "在浏览器后台扫描全部保留的聊天，提取明确偏好。此模式不调用 LLM。" : "按会话整理上下文，再提取事件、核对原话，最后归纳跨会话的行为与偏好。", async (signal, generation) => {
    clearTimeout(state.reviewTimer); state.reviewVersion++;
    await flushMessageEdits(); checkAbort(signal);
    const hadReport = Boolean(state.sourceReport), hadGifts = Boolean(state.latestReport?.gifts);
    if (mode === "rules") {
      const report = await workerCall("analyze", {}, { signal }); checkAbort(signal);
      if (generation !== state.generation) return;
      state.modelRun = null; acceptReport(report); setStep(2);
      notify("基础线索已整理完成。本次使用浏览器规则，没有调用 LLM；你可以确认偏好、继续选礼，或返回使用模型深入分析。"); return;
    }
    const settings = state.plan === "pro" ? state.config.pro : state.config?.free || {};
    if (fresh) {
      if (!hadReport) {
        const baseline = await workerCall("analyze", {}, { signal }); checkAbort(signal);
        acceptReport(baseline);
      }
      const full = ($("#analysis-scope")?.value || "priority") === "all";
      state.modelRun = { signature: modelSignature(), cursor: 0, completed: 0, failedCursors: [], failedCount: 0, totalBatches: 0, splits: 0, done: false, finished: false, synthesisDone: false, synthesisRoles: {}, lastError: "", ...modelIdentity(),
        options: { pipeline: "events-v2", selection: full ? "all" : "priority", max_batches: full ? 131072 : settings.max_batches || 12, max_chars: modelIsRemote() ? settings.max_batch_chars || 5000 : Math.min(settings.max_batch_chars || 1800,1800), max_messages: modelIsRemote() ? settings.max_batch_messages || 24 : Math.min(settings.max_batch_messages || 8,8) } };
    }
    const run = state.modelRun;
    let report = null, interrupted = false, synthesisError = null, consecutiveFailures = 0;
    async function updateRun() {
      const status = await workerCall("model-status");
      if (status.available) {
        run.completed = status.successful_batches; run.failedCount = status.failed_batches;
        run.failedCursors = list(status.failures).map(item => item.index); run.totalBatches = status.total_batches;
      }
      return status;
    }
    if (state.edits.length && !hadGifts) {
      const recipient = $("#gift-recipient").value;
      const report = await workerCall("review", { edits:state.edits, recipient }, {signal});
      checkAbort(signal); state.reviewedCache = {report, recipient}; state.acceptedEdits = [...state.edits];
    }
    try {
      // The probe contains synthetic text only, and must complete before the
      // first private fragment is handed to the default model.
      if (!modelIsRemote()) { const engine = await localEngine(signal); checkAbort(signal); run.preflight = engine.preflight || null; }
      if (!run.started) {
        await workerCall("reset-model-plan", {}, {signal}); checkAbort(signal); run.started = true;
      }
      run.cursor = 0; run.done = false;
      while (!run.done) {
        checkAbort(signal);
        const batch = await workerCall("next-model-batch", { ...run.options, cursor: run.cursor, retry_failed: true }, { signal });
        if (batch.done) { run.done = true; await updateRun(); break; }
        run.totalBatches = batch.total_batches;
        progress(`正在阅读会话片段 ${Number(batch.index ?? run.cursor) + 1} / ${batch.total_batches}`, `已完成 ${run.completed} 段${run.splits ? ` · 已自动拆小 ${run.splits} 次` : ""}。每条事件都要核对发言人、原话和时间；进度条只表示已完成片段。`, run.completed, batch.total_batches);
        $("#busy-model-detail").textContent = "";
        try {
          const output = await completeBatch(batch, signal); checkAbort(signal);
          const checked = await workerCall("apply-model-observations", { batch_id: batch.batch_id, ...output }, { signal });
          if (checked.failed || checked.rejected > 0 && checked.accepted === 0) { const error = new Error(checked.reason || "本段事件没有通过原话或归属核验，将拆小后重读。"); error.code = checked.code || "MODEL_OUTPUT_INVALID"; error.retryable = true; throw error; }
          run.synthesisDone = false; run.synthesisRoles = {}; run.cursor = batch.next_cursor; consecutiveFailures = 0;
          await updateRun();
        } catch (error) {
          if (error.name === "AbortError" || signal.aborted) throw abortError();
          run.lastError = safeModelError(error);
          await workerCall("apply-model-observations", { batch_id: batch.batch_id, events: [], failed: true, code: error.code || "MODEL_REQUEST_FAILED", reason: run.lastError });
          consecutiveFailures++;
          const canSplit = error.retryable || /TIMEOUT|OUTPUT_INVALID|OUTPUT_TRUNCATED|INPUT_TOO_LARGE/.test(error.code || "");
          let split = null;
          if (canSplit) split = await workerCall("split-model-batch", { batch_id: batch.batch_id, code: error.code, reason: run.lastError });
          if (split?.split) { run.splits++; run.cursor = split.next_cursor; }
          else run.cursor = batch.next_cursor;
          await updateRun();
          if ([401, 402, 403, 429].includes(error.status) || /MODEL_UNAVAILABLE|MODEL_PREFLIGHT|MODEL_AUTH|MODEL_QUOTA/.test(error.code || "") || consecutiveFailures >= 3) throw error;
        }
      }
      if (run.completed && !run.synthesisDone) {
        for (const role of ["self", "partner"]) {
          if (run.synthesisRoles?.[role]) continue;
          checkAbort(signal);
          const maximum = run.synthesisBudgets?.[role] || (modelIsRemote() ? 16000 : 2600);
          const prepared = await workerCall("prepare-synthesis", { role, max_chars: maximum }, { signal });
          if (!prepared.available) {
            run.synthesisRoles[role] = prepared.status === "no_evidence";
            if (!run.synthesisRoles[role]) { synthesisError = new Error(prepared.reason || "画像归纳暂未完成，请重试或切换模型。"); run.lastError = safeModelError(synthesisError); }
            continue;
          }
          progress(`正在归纳${ROLES[role]}的画像`, "优先使用不同日期的事件、原话和相反线索。双方分别归纳，证据不足的长期倾向留空。");
          try {
            let result;
            if (modelIsRemote()) result = await remoteModelRequest("/api/models/synthesize", { ...modelRequestFields(), profiles: prepared.profiles, chat_messages: prepared.chat_messages }, signal);
            else { const engine = await localEngine(signal); result = parseModelJSON(await engine.complete(prepared.chat_messages, { max_tokens: 768, task: "synthesis", signal, onProgress: update => { if (!signal.aborted) inferenceProgress(update); } })); }
            checkAbort(signal);
            report = await workerCall("apply-synthesis", { profiles: result.profiles || result }, { signal });
            run.synthesisRoles[role] = report.semantic?.synthesis?.roles?.[role]?.status === "complete";
            if (!run.synthesisRoles[role]) throw Object.assign(new Error(`${ROLES[role]}的画像归纳有内容未通过原话核验，已保留通过的线索，可单独重试这一步。`), { code: "SEMANTIC_VALIDATION_FAILED", retryable: true });
          } catch (error) {
            if (error.name === "AbortError" || signal.aborted) throw abortError();
            synthesisError = error; run.lastError = safeModelError(error);
            if (error.retryable && !modelIsRemote()) { run.synthesisBudgets ||= {}; run.synthesisBudgets[role] = Math.max(1400, Math.floor(maximum * .7)); }
          }
        }
        run.synthesisDone = ["self", "partner"].every(role => run.synthesisRoles?.[role]);
      }
      if (!run.completed && run.done) run.synthesisDone = true;
      run.finished = run.done && !run.failedCount && run.synthesisDone;
      if (run.finished) run.lastError = "";
    } catch (error) {
      interrupted = true;
      if (error.name === "AbortError" || signal.aborted) throw abortError();
      run.lastError = safeModelError(error);
      if (state.plan === "free") state.freeModelIssue = run.lastError;
      throw new Error(run.completed ? `模型部分步骤未完成：${run.lastError.replace(/[。.!！]+$/u, "")}。已保留此前核验的线索。` : `模型未完成：${run.lastError.replace(/[。.!！]+$/u, "")}。下方是基础线索预览，尚未生成 LLM 画像。可以重试或切换模型。`);
    }
    finally {
      if (generation === state.generation && run === state.modelRun && (run.completed || !hadReport && run.started)) {
        report = await workerCall("finalize-model", { model_name: run.model, provider: run.provider, interrupted: interrupted || Boolean(run.failedCount) || Boolean(synthesisError), synthesis_failed: Boolean(synthesisError) });
        if (generation === state.generation && run === state.modelRun) {
          run.completed = report.semantic?.successful_batches ?? run.completed;
          run.failedCount = report.semantic?.failed_batches ?? run.failedCount;
          run.totalBatches = report.semantic?.total_batches ?? run.totalBatches;
          acceptReport(report, false); clearTimeout(state.reviewTimer);
          const recipient = $("#gift-recipient").value, edits = [...state.edits];
          if (hadGifts) {
            const result = await workerCall("recommend", {gift:giftPayload(), edits, catalog:state.catalog || []});
            if (generation !== state.generation) return;
            state.latestReport = result.report; state.reviewedCache = {report:result.report,recipient}; renderGifts(result.gifts);
          } else if (edits.length) {
            const reviewed = await workerCall("review", {edits,recipient});
            if (generation !== state.generation) return;
            state.reviewedCache = {report:reviewed,recipient};
          }
          state.acceptedEdits = edits; refreshModelOptions();
          if (!signal.aborted) setStep(2);
        }
      } else if (generation === state.generation && run === state.modelRun && !signal.aborted) { setStep(2); }
    }
    const missing = run.failedCount;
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
function addEdits(edits) {
  if (state.edits.length + edits.length > 190) throw new Error("本次修改较多，请先导出当前报告，再重新开始分析。");
  state.edits = [...state.edits, ...edits]; invalidateGifts(); queueReview();
}
function addEdit(edit) { addEdits([edit]); }
async function recommend(event) {
  event?.preventDefault();
  if (!state.sourceReport) { notify("请先生成双方画像。", true); return; }
  if (!$("#gift-form").reportValidity()) return;
  const gift = giftPayload();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  if (gift.deliver_by && gift.deliver_by < today) { notify("最晚送达日期已过去，请选择今天或未来日期。", true); return; }
  await busy("正在为这份心意找礼物", "结合收礼人的偏好、预算和忌讳重新筛选。", async (signal, generation) => {
    clearTimeout(state.reviewTimer); state.reviewVersion++;
    const draft = giftDraft(gift.recipient);
    const additions = [...draft.selected.values()];
    if (draft.wish.trim()) additions.push({role:gift.recipient,action:"add",kind:"want",label:draft.wish.trim()});
    const edits = [...state.edits,...additions];
    if (edits.length > 200) throw new Error("本次画像修改已达到 200 项。");
    const result = await workerCall("recommend", { gift, edits, ...(state.catalog ? { catalog: state.catalog } : {}) }, { signal });
    if (generation !== state.generation) return;
    state.edits = edits; draft.wish = ""; draft.selected.clear();
    state.latestReport = result.report || { ...reviewedReport(), gifts: result.gifts };
    state.reviewedCache = { report: state.latestReport, recipient: gift.recipient }; state.acceptedEdits = edits;
    renderRecipient(); renderQuestions(); renderGifts(result.gifts || state.latestReport.gifts || {});
    show("#gift-empty", false); show("#gift-results"); $("#recommend-button").textContent = "更新礼物建议";
    notify("礼物建议已更新。调整预算、喜好或送达时间后，再点击“更新礼物建议”即可重新筛选。");
    if (window.innerWidth < 700) $(".gift-results-column").scrollIntoView({ behavior: "smooth", block: "start" });
  }, () => recommend());
}
async function exportChat() {
  if (!state.conversation || state.busy) return;
  await busy("正在整理标准 JSON", "仅导出预览中保留的脱敏消息和已确认的发言角色。", async (signal, generation) => {
    await flushMessageEdits();
    const result = await workerCall("export-chat", {}, { signal });
    if (generation !== state.generation) return;
    download(result.content, result.filename, result.mime);
    toast("标准聊天 JSON 已开始下载。");
  });
}

async function exportReport(format, role) {
  if (!state.sourceReport) return;
  await busy("正在整理报告", "报告包含已确认偏好与原话证据，请按需要保存。", async (signal, generation) => {
    clearTimeout(state.reviewTimer); state.reviewVersion++;
    const edits = state.edits.map(edit => ({ ...edit })), recipient = $("#gift-recipient").value;
    if (!state.latestReport) {
      const report = await workerCall("review", { edits, recipient }, { signal });
      if (generation !== state.generation) return;
      state.reviewedCache = { report, recipient }; state.acceptedEdits = edits; renderProfiles();
    }
    const result = await workerCall("export", { format, edits, role }, { signal });
    if (generation !== state.generation) return;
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
  cancelModelCheck();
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
  $("#export-chat").addEventListener("click", exportChat);
  $("#swap-roles").addEventListener("click", async () => {
    if (!state.conversation || state.busy) return;
    await busy("正在交换双方身份", "聊天内容保留，双方角色会重新对应。", async signal => {
      await flushMessageEdits(); await workerCall("swap", {}, { signal });
      const own = $("#self-name").value; $("#self-name").value = $("#partner-name").value || "对方"; $("#partner-name").value = own;
      invalidateAnalysis(); await loadPage(state.page); toast("双方身份已交换，请再次核对。");
    });
  });
  $("#analyze-button").addEventListener("click", () => analyze("rules"));
  $("#analyze-model-button").addEventListener("click", () => analyze("model", Boolean(state.modelRun && !state.modelRun.finished)));
  $("#analysis-scope").addEventListener("change", refreshModelOptions);
  $("#cancel-task").addEventListener("click", cancelTask);
  document.addEventListener("keydown", event => { if (state.busy && event.key === "Escape") { event.preventDefault(); cancelTask(); } });
  $("#open-model-settings").addEventListener("click", openModelSettings); $("#change-model").addEventListener("click", openModelSettings);
  $("#model-settings-form").addEventListener("submit", saveModelSettings);
  $("#check-custom-model").addEventListener("click", checkCustomModel);
  for (const selector of ["#close-model-settings", "#cancel-model-settings"]) $(selector).addEventListener("click", () => { cancelModelCheck(); $("#model-settings-dialog").close(); });
  $("#model-settings-dialog").addEventListener("cancel", cancelModelCheck);
  for (const selector of ["#custom-model", "#custom-api-key"]) $(selector).addEventListener("input", cancelModelCheck);
  $$('input[name="model-plan"]').forEach(input => input.addEventListener("change", () => { cancelModelCheck(); renderModelDialog(); }));
  $("#custom-provider").addEventListener("change", () => {
    cancelModelCheck();
    const provider = list(state.config?.pro?.custom_providers).find(item => item.id === $("#custom-provider").value);
    $("#custom-model").value = provider?.default_model || PROVIDER_DEFAULTS[$("#custom-provider").value] || "";
    $("#custom-api-key").value = "";
    $("#model-test-status").textContent = "";
  });
  $("#activate-pro").addEventListener("click", activatePro);
  $$(".step[data-step]").forEach(button => button.addEventListener("click", () => setStep(Number(button.dataset.step))));
  $("#to-gifts").addEventListener("click", () => setStep(3)); $("#to-gifts-bottom").addEventListener("click", () => setStep(3)); $("#back-to-profiles").addEventListener("click", () => setStep(2));
  $("#save-preference").addEventListener("click", savePreference);
  $("#edit-preference-label").addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); savePreference(); } });
  $("#gift-wish").addEventListener("input", () => {
    const draft = giftDraft($("#gift-recipient").value); draft.wish = $("#gift-wish").value;
    $("#apply-gift-review").disabled = !draft.selected.size && !draft.wish.trim();
    invalidateGifts();
  });
  $("#gift-form").addEventListener("submit", recommend);
  $("#gift-form").addEventListener("input", () => { if (state.latestReport) invalidateGifts(); });
  $("#gift-form").addEventListener("change", () => { if (state.latestReport) invalidateGifts(); });
  $("#gift-recipient").addEventListener("change", () => { invalidateGifts(); renderRecipient(); renderQuestions(); queueReview(); });
  $$('input[name="occasion"]').forEach(input => input.addEventListener("change", () => show("#festival-field", Boolean($('input[name="occasion"]:checked')?.value === "节日"))));
  $("#catalog-file").addEventListener("change", event => importCatalog(event.target.files[0]));
  $("#clear-catalog").addEventListener("click", () => { state.catalog = null; $("#catalog-file").value = ""; $("#catalog-status").textContent = "尚未添加商品库。"; show("#clear-catalog", false); invalidateGifts(); });
  $$('[data-export]').forEach(button => button.addEventListener("click", () => exportReport(button.dataset.export, button.dataset.exportRole)));
  $("#print-report").addEventListener("click", () => {
    const opened = $$("details.evidence").filter(item => !item.open); opened.forEach(item => { item.open = true; });
    const restore = () => { opened.forEach(item => { item.open = false; }); window.removeEventListener("afterprint", restore); };
    window.addEventListener("afterprint", restore); window.print();
  });
  $("#clear-session").addEventListener("click", clearSession);
  window.addEventListener("pageshow", event => { if (event.persisted) clearSession(); });
  window.addEventListener("pagehide", () => {
    cancelModelCheck();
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
    if (teamAvailable() && !state.sourceReport && state.plan === "free") state.plan = "hosted";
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
