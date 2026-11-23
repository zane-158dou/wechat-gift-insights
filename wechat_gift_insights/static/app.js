/* No third-party scripts. Chat and report state live only in this page's memory. */
"use strict";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const ROLES = { self: "我", partner: "对方", both: "双方" };
const KIND_NAMES = { want: "明确愿望", like: "兴趣偏好", owns: "已经拥有", avoid: "不喜欢与忌讳" };
const LEVEL_NAMES = { direct: "本人表达", observed: "对话观察", inferred: "推测 · 待确认", user_confirmed: "用户已确认" };
const STATUS_NAMES = { conflicted: "存在冲突", historical: "过往偏好", changed: "偏好有变化" };
const PAGE_SIZE = 30;
const state = {
  config: null, conversation: null, sourceReport: null, latestReport: null,
  edits: [], catalog: null, answers: {}, step: 1, page: 0, generation: 0,
  activeController: null, busy: false, editor: null, toastTimer: null,
  reviewedCache: null, acceptedEdits: [], reviewTimer: null, reviewVersion: 0,
};

function node(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (value == null) continue;
    if (key === "class") element.className = value;
    else if (key === "text") element.textContent = String(value);
    else if (key.startsWith("on") && typeof value === "function") element.addEventListener(key.slice(2), value);
    else if (key === "checked" || key === "disabled") element[key] = Boolean(value);
    else element.setAttribute(key, String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    element.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return element;
}

function replace(target, ...children) {
  (typeof target === "string" ? $(target) : target).replaceChildren(...children.filter(Boolean));
}

function show(target, visible = true) {
  (typeof target === "string" ? $(target) : target).classList.toggle("hidden", !visible);
}

function notify(message, isError = false) {
  show("#notice", false);
  show("#error", false);
  const target = isError ? "#error" : "#notice";
  $(target).textContent = String(message);
  show(target);
  if (isError) $(target).scrollIntoView({ behavior: "smooth", block: "center" });
}

function toast(message) {
  clearTimeout(state.toastTimer);
  $("#toast").textContent = message;
  show("#toast");
  state.toastTimer = setTimeout(() => show("#toast", false), 3200);
}

async function api(path, payload, { signal } = {}) {
  const options = payload === undefined ? { signal, cache: "no-store" } : {
    method: "POST", signal, cache: "no-store",
    headers: { "Content-Type": "application/json", "X-WGI-Request": "1" },
    body: JSON.stringify(payload),
  };
  const response = await fetch(path, options);
  let data;
  try { data = await response.json(); }
  catch { throw new Error("服务没有返回可读取的结果。请确认已启动拾礼本地程序。"); }
  if (!response.ok) throw new Error(data.error || data.detail || `请求未完成（${response.status}），请重试。`);
  return data;
}

async function busy(title, description, action) {
  if (state.busy) return;
  state.busy = true;
  state.activeController = new AbortController();
  const generation = state.generation;
  $("#busy-title").textContent = title;
  $("#busy-description").textContent = description;
  show("#busy-overlay");
  document.body.setAttribute("aria-busy", "true");
  const cancel = node("button", { class: "text-button cancel-analysis", type: "button", text: "取消等待", onclick: () => {
    state.activeController?.abort();
  }});
  $(".busy-card").append(cancel);
  try {
    await action(state.activeController.signal, generation);
  } catch (error) {
    if (error.name === "AbortError") toast("已取消等待，当前输入仍保留在页面中。");
    else notify(error.message || "暂时没有完成，请重试。", true);
  } finally {
    cancel.remove();
    state.activeController = null;
    state.busy = false;
    show("#busy-overlay", false);
    document.body.removeAttribute("aria-busy");
  }
}

function safeURL(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function readableDate(value) {
  if (!value) return "时间未提供";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
}

function list(value) { return Array.isArray(value) ? value : []; }
function terms(value) { return String(value || "").split(/[，,、；;\n]/).map(x => x.trim()).filter(Boolean).slice(0, 30); }
function levelClass(level) { return level === "inferred" ? "inferred" : level === "user_confirmed" ? "confirmed" : "direct"; }
function labelOf(value) { return typeof value === "string" ? value : value?.label || value?.title || value?.description || ""; }

function evidence(entries, counter = false) {
  const items = list(entries);
  if (!items.length) return null;
  const details = node("details", { class: `evidence${counter ? " counter-evidence" : ""}` },
    node("summary", { text: `${counter ? "相反线索" : "原话证据"} · ${items.length} 条` }));
  const body = node("div");
  for (const item of items) {
    body.append(node("blockquote", {}, String(item.quote || ""),
      node("cite", { text: `${ROLES[item.role] || "消息"} · ${item.message_id || ""}${item.source_row ? ` · 来源位置 ${item.source_row}` : ""} · ${readableDate(item.timestamp)}` })));
  }
  details.append(body);
  return details;
}

function setStep(step, scroll = true) {
  if (step > 1 && !state.sourceReport) return;
  state.step = step;
  $$(".step-panel").forEach(panel => show(panel, panel.id === `step-${step}`));
  $$(".step[data-step]").forEach(button => {
    const number = Number(button.dataset.step);
    button.disabled = number > 1 && !state.sourceReport;
    button.classList.toggle("active", number === step);
    button.classList.toggle("completed", number < step);
    if (number === step) button.setAttribute("aria-current", "step");
    else button.removeAttribute("aria-current");
  });
  if (step === 2) { renderProfiles(); queueReview(); }
  if (step === 3) { renderRecipient(); renderQuestions(); }
  if (scroll) {
    $(".step-nav").scrollIntoView({ behavior: "smooth", block: "start" });
    const heading = $(`#step-${step} h2`);
    heading?.focus({ preventScroll: true });
  }
}

function invalidateAnalysis() {
  state.sourceReport = null;
  state.latestReport = null;
  state.edits = [];
  state.acceptedEdits = [];
  state.reviewedCache = null;
  state.reviewVersion++;
  clearTimeout(state.reviewTimer);
  state.answers = {};
  replace("#profiles");
  replace("#gift-results");
  show("#gift-results", false);
  show("#gift-empty");
  $$(".step[data-step]").forEach(button => { if (Number(button.dataset.step) > 1) button.disabled = true; });
}

function invalidatePreview() {
  state.conversation = null;
  state.page = 0;
  show("#preview-section", false);
  invalidateAnalysis();
  updateInputCount();
}

function invalidateGifts() {
  state.latestReport = null;
  show("#gift-results", false);
  show("#gift-empty");
  $("#recommend-button").replaceChildren("更新礼物建议 ", node("span", { "aria-hidden": "true", text: "↗" }));
}

function updateInputCount() {
  const content = $("#chat-text").value;
  $("#input-count").textContent = content ? `${content.length.toLocaleString("zh-CN")} 个字符 · ${$("#input-format").value.toUpperCase()}` : "尚未导入聊天";
}

async function readFile(file, maxBytes) {
  if (!file) return null;
  if (file.size > maxBytes) throw new Error(`文件过大，请缩短聊天日期或将文件拆分到 ${Math.round(maxBytes / 1024 / 1024)} MiB 以内。`);
  const bytes = await file.arrayBuffer();
  try { return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "UTF-8" }; }
  catch {
    try { return { text: new TextDecoder("gb18030", { fatal: true }).decode(bytes), encoding: "GB18030" }; }
    catch { throw new Error("无法识别文件编码，请将文件另存为 UTF-8 后重试。"); }
  }
}

async function importFile(file) {
  if (!file) return;
  const extension = file.name.split(".").pop().toLowerCase();
  const format = extension === "htm" ? "html" : extension;
  if (!["txt", "csv", "json", "html"].includes(format)) { notify("请选择 TXT、CSV、JSON 或 HTML 聊天文件。", true); return; }
  await busy("正在读取聊天文件", "文件只会进入本次页面会话；下一步可以预览和删改。", async signal => {
    const result = await readFile(file, state.config?.limits?.max_input_bytes || 64 * 1024 * 1024);
    $("#chat-text").value = result.text;
    $("#input-format").value = format;
    $("#upload-title").textContent = file.name;
    $("#upload-caption").textContent = `${(file.size / 1024).toFixed(1)} KiB · ${result.encoding} · 点击可更换文件`;
    invalidatePreview();
    await inspect(signal, false);
    notify(`已读取 ${file.name}。请确认“哪一边是你”，并在预览中删除无关内容。`);
  });
}

async function inspect(signal, announce = true) {
  if (!$("#chat-text").value.trim()) throw new Error("请先上传或粘贴聊天内容。");
  const data = await api("/api/inspect", { text: $("#chat-text").value, format: $("#input-format").value }, { signal });
  const speakers = list(data.speakers);
  replace("#sender-options", ...speakers.map(name => node("option", { value: name })));
  const current = $("#self-name").value.trim();
  if (data.suggested_self_name && (!current || current === "我")) $("#self-name").value = data.suggested_self_name;
  if (data.suggested_partner_name && !$("#partner-name").value.trim()) $("#partner-name").value = data.suggested_partner_name;
  if (!data.has_direction && speakers.length === 2 && !speakers.includes($("#self-name").value.trim())) {
    $("#self-name").value = "";
    $("#partner-name").value = "";
    $("#self-name").placeholder = `请选择：${speakers.join(" / ")}`;
  }
  const hint = data.has_direction ? "文件含发送方向标记。请在预览中确认归属，必要时交换双方。" : speakers.length ? `识别到：${speakers.join("、")}。请选择你在原文中的昵称。` : "未识别到明确昵称，请检查字段和聊天格式。";
  $("#identity-hint").textContent = hint;
  if (announce) notify(`${hint}${data.message_count ? ` 共 ${data.message_count} 条候选消息。` : ""}${list(data.warnings).length ? ` ${data.warnings.join(" ")}` : ""}`);
  return data;
}

async function preview() {
  if (!$("#consent").checked) { notify("请先确认双方同意将这些聊天片段用于本次分析。", true); $("#consent").focus(); return; }
  if (!$("#chat-text").value.trim()) { notify("请先上传聊天文件、粘贴文本，或使用虚构样例。", true); return; }
  if (!$("#self-name").value.trim()) { notify("请填写你在聊天中的昵称，确保消息归属正确。", true); $("#self-name").focus(); return; }
  await busy("正在整理聊天记录", "识别发言人、保留原始消息编号，并遮盖常见联系方式。", async signal => {
    const result = await api("/api/preview", {
      text: $("#chat-text").value, format: $("#input-format").value,
      self_name: $("#self-name").value.trim(), partner_name: $("#partner-name").value.trim() || null, consent: true,
    }, { signal });
    state.conversation = result.conversation;
    state.page = 0;
    invalidateAnalysis();
    renderPreview();
    show("#preview-section");
    notify(list(result.warnings).length ? result.warnings.join("\n") : "预览已生成。请核对角色归属，删除无关或敏感内容，再生成画像。");
    $("#preview-section").scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

function renderPreview() {
  if (!state.conversation) return;
  const messages = state.conversation.messages;
  const totalPages = Math.max(1, Math.ceil(messages.length / PAGE_SIZE));
  state.page = Math.min(state.page, totalPages - 1);
  const selfCount = messages.filter(message => message.role === "self").length;
  $("#preview-summary").textContent = `${messages.length} 条保留消息 · 我 ${selfCount} 条 / 对方 ${messages.length - selfCount} 条${state.conversation.ignored_records ? ` · 跳过 ${state.conversation.ignored_records} 条非文本或无效记录` : ""}`;
  const rows = messages.slice(state.page * PAGE_SIZE, (state.page + 1) * PAGE_SIZE).map(message => {
    const role = node("select", { "aria-label": `${message.id} 的发言人`, class: message.role },
      node("option", { value: "self", text: "我" }), node("option", { value: "partner", text: "对方" }));
    role.value = message.role;
    role.addEventListener("change", () => { message.role = role.value; invalidateAnalysis(); renderPreview(); });
    const content = node("textarea", { class: "message-text", "aria-label": `编辑 ${message.id} 的内容`, rows: Math.min(5, Math.max(2, Math.ceil(message.text.length / 60))), spellcheck: "false" });
    content.value = message.text;
    content.addEventListener("input", () => { message.text = content.value; invalidateAnalysis(); });
    const remove = node("button", { class: "icon-button", type: "button", "aria-label": `删除消息 ${message.id}`, title: "删除这条消息", text: "×", onclick: () => {
      state.conversation.messages = state.conversation.messages.filter(item => item !== message);
      invalidateAnalysis(); renderPreview();
    }});
    return node("div", { class: "preview-message" },
      node("div", { class: "message-meta" }, role, node("time", { text: readableDate(message.timestamp) }), node("span", { text: `${message.id} · 来源位置 ${message.source_row}` })), content, remove);
  });
  replace("#preview-messages", ...rows);
  replace("#preview-pagination", node("button", { type: "button", disabled: state.page === 0, text: "上一页", onclick: () => { state.page--; renderPreview(); }}),
    node("span", { text: `${state.page + 1} / ${totalPages} 页 · 每页 ${PAGE_SIZE} 条` }),
    node("button", { type: "button", disabled: state.page >= totalPages - 1, text: "下一页", onclick: () => { state.page++; renderPreview(); }}));
  $("#analyze-button").disabled = !messages.some(item => item.text.trim());
}

async function analyze() {
  if (!state.conversation || !state.conversation.messages.length) { notify("请先预览聊天并保留至少一条消息。", true); return; }
  if (!$("#consent").checked) { notify("请先确认双方同意使用这些聊天片段。", true); return; }
  const useModel = $("#use-model").checked;
  if (useModel && state.config?.model?.remote && !$("#remote-consent").checked) { notify("当前使用远程模型。请确认允许发送预览中保留的脱敏片段。", true); return; }
  const retained = state.conversation.messages.filter(message => message.text.trim());
  if (!retained.length) { notify("保留的消息都为空，请填写有效内容。", true); return; }
  const payload = { conversation: { ...state.conversation, messages: retained }, consent: true, use_model: useModel, remote_consent: $("#remote-consent").checked };
  await busy(useModel ? "LLM 正在逐段阅读聊天" : "正在生成基础画像", useModel ? "先提取线索，再归纳行为和偏好，最后校验每条原话证据。长聊天可能需要数分钟。" : "根据明确表述提取偏好，按固定模板整理双方画像。当前为本机规则分析。", async (signal, generation) => {
    const report = await api("/api/analyze", payload, { signal });
    if (generation !== state.generation) return;
    state.sourceReport = report;
    state.latestReport = null;
    state.edits = [];
    state.acceptedEdits = [];
    state.reviewedCache = null;
    state.answers = {};
    setStep(2);
    const failures = report.semantic?.failed_batches || 0;
    const omitted = report.semantic?.omitted_messages || 0;
    const unprocessed = report.semantic?.unprocessed_chars || 0;
    const synthesisFailed = report.semantic?.synthesis?.status === "failed";
    notify(failures || omitted || unprocessed || synthesisFailed ? `报告已生成。${failures ? `有 ${failures} 个模型批次失败；` : ""}${omitted ? `${omitted} 条消息未进入模型分析；` : ""}${unprocessed ? `${unprocessed.toLocaleString("zh-CN")} 个字符未完成语义处理；` : ""}${synthesisFailed ? "LLM 画像归纳未成功，已保留已核验的线索；" : ""}请查看分析覆盖说明并确认待确认的线索。` : "双方画像已生成。每条偏好都可以查看原话、修改或移除；推测内容需要你确认。");
  });
}

function reviewedReport() {
  if (!state.sourceReport) return null;
  if (state.reviewedCache?.signature === JSON.stringify(state.edits) && state.reviewedCache.recipient === $("#gift-recipient").value) return JSON.parse(JSON.stringify(state.reviewedCache.report));
  const report = JSON.parse(JSON.stringify(state.sourceReport));
  for (const edit of state.edits) {
    const profile = report.profiles?.[edit.role];
    if (!profile) continue;
    const preferences = list(profile.preferences);
    const matching = preferences.find(item => item.label === edit.label && item.kind === edit.kind);
    profile.preferences = preferences.filter(item => !(item.label === edit.label && item.kind === edit.kind));
    if (edit.action === "add") profile.preferences.push({
      ...(matching || {}), label: edit.label, kind: edit.kind, level: "user_confirmed", status: "active",
      evidence: matching?.evidence || [], counter_evidence: matching?.counter_evidence || [],
      support_count: matching?.support_count || 0, last_seen: matching?.last_seen || null,
    });
    for (const field of ["behavior_patterns", "personality_hypotheses", "gifting_style"]) {
      profile[field] = list(profile[field]).filter(item => item.source !== "model");
    }
  }
  if (state.edits.length && report.relationship_context) report.relationship_context.shared_interests = [];
  return report;
}

function queueReview() {
  clearTimeout(state.reviewTimer);
  if (!state.sourceReport) return;
  const version = ++state.reviewVersion;
  const source = state.sourceReport;
  state.reviewTimer = setTimeout(async () => {
    const edits = JSON.parse(JSON.stringify(state.edits));
    const signature = JSON.stringify(edits);
    const recipient = $("#gift-recipient").value;
    try {
      const report = await api("/api/review", { report: source, edits, recipient });
      if (version !== state.reviewVersion || source !== state.sourceReport) return;
      state.reviewedCache = { report, signature, recipient };
      state.acceptedEdits = edits;
      renderProfiles();
      if (state.step === 3) { renderRecipient(); renderQuestions(); }
    } catch (error) {
      if (version !== state.reviewVersion || source !== state.sourceReport) return;
      state.edits = JSON.parse(JSON.stringify(state.acceptedEdits));
      state.reviewedCache = null;
      renderProfiles();
      notify(`画像更正暂未保存：${error.message} 先前确认的内容已保留。`, true);
    }
  }, 140);
}

function addEdit(edit) {
  if (state.edits.length >= 190) throw new Error("本次修改较多，请导出当前报告后重新开始分析。");
  state.edits.push(edit);
  state.reviewedCache = null;
  invalidateGifts();
  queueReview();
}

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
    toast("已保存为用户确认的偏好。");
  } catch (error) { notify(error.message, true); }
}

function preferenceCard(role, preference) {
  const tags = node("span", {}, node("span", { class: `tag ${levelClass(preference.level)}`, text: LEVEL_NAMES[preference.level] || "待确认" }));
  if (STATUS_NAMES[preference.status]) tags.append(node("span", { class: `tag ${preference.status === "conflicted" ? "danger" : "neutral"}`, text: STATUS_NAMES[preference.status] }));
  const actions = node("div", { class: "preference-actions" });
  if (preference.level !== "user_confirmed" || preference.status === "conflicted") actions.append(node("button", { type: "button", text: "确认这条", onclick: () => {
    try { addEdit({ role, action: "add", kind: preference.kind, label: preference.label }); renderProfiles(); toast("这条偏好已确认。"); }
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
    node("h4", { class: "category-title" }, node("span", { class: "category-number", text: String(number).padStart(2, "0") }), title, count == null ? null : node("span", { text: `${count} 条` })),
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
  const total = report.conversation?.message_count || 0;
  const synthesisLabels = { complete: "画像归纳完成", partial: "画像归纳部分完成", failed: "画像归纳失败，保留已核验线索", no_evidence: "证据不足，未进行画像归纳", skipped_limit: "归纳内容超限，未执行第二阶段", not_supported: "当前模型未提供第二阶段归纳" };
  const covered = semantic.messages_fully_processed ?? semantic.messages_considered ?? 0;
  let coverage = modelUsed ? `LLM 完整处理 ${covered} / ${total} 条消息${semantic.failed_batches ? ` · ${semantic.failed_batches} 批失败` : ""}${semantic.omitted_messages ? ` · ${semantic.omitted_messages} 条未发送` : ""}` : "本机规则演示 · 提取明确表达，无需 API 密钥";
  if (modelUsed && semantic.chars_total != null) coverage += ` · 字符处理 ${Number(semantic.chars_processed || 0).toLocaleString("zh-CN")} / ${Number(semantic.chars_total).toLocaleString("zh-CN")}`;
  if (modelUsed && semantic.unprocessed_chars) coverage += ` · ${Number(semantic.unprocessed_chars).toLocaleString("zh-CN")} 字符未完成处理`;
  if (modelUsed && semantic.omitted_chars) coverage += `（其中 ${Number(semantic.omitted_chars).toLocaleString("zh-CN")} 字符受上限影响未发送）`;
  const synthesisStatus = semantic.synthesis?.status;
  if (modelUsed && synthesisLabels[synthesisStatus]) coverage += ` · ${synthesisLabels[synthesisStatus]}`;
  const stageLabels = { complete: "已完成", partial: "部分完成", failed: "未完成", needs_review: "待你确认", no_evidence: "证据不足", skipped_limit: "超限跳过", not_configured: "规则模式", not_supported: "未启用" };
  replace("#analysis-summary", node("div", {}, node("strong", { text: `从 ${total} 条聊天里，整理你们各自的偏好` }), node("p", { text: `${coverage}。画像根据当前片段生成，不能代替完整的个人了解。` }),
    list(report.stages).length ? node("div", { class: "report-stages" }, ...report.stages.map(stage => node("span", { class: `stage-chip ${stage.status === "failed" ? "failed" : ""}`, title: stage.detail || "", text: `${stage.title || stage.id} · ${stageLabels[stage.status] || stage.status || ""}` }))) : null),
    node("span", { class: `tag ${modelUsed && !semantic.failed_batches && synthesisStatus !== "failed" ? "confirmed" : "neutral"}`, text: modelUsed ? semantic.failed_batches || synthesisStatus === "failed" ? "模型部分步骤未完成 · 可查看保留线索" : "分阶段分析 · 原话可追溯" : "配置模型后可启用 LLM 语义分析" }));
  const profiles = ["self", "partner"].map(role => {
    const profile = report.profiles?.[role] || {};
    const body = node("div", { class: "profile-body" });
    if (profile.limits?.note) body.append(node("p", { class: "empty-insight", role: "status", text: profile.limits.note }));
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

async function recommend(event) {
  event?.preventDefault();
  if (!state.sourceReport) { notify("请先导入聊天并生成画像。", true); return; }
  if (!$("#gift-form").reportValidity()) return;
  const gift = giftPayload();
  if (gift.deliver_by) {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    if (gift.deliver_by < today) { notify("最晚送达日期已过去，请选择今天或未来日期。", true); return; }
  }
  await busy("正在为这份心意找礼物", "结合收礼人偏好，筛选预算和忌讳；商品链接只来自目录或真实搜索入口。", async (signal, generation) => {
    const payload = { report: state.sourceReport, edits: state.edits, gift };
    if (state.catalog) payload.catalog = state.catalog;
    const result = await api("/api/recommend", payload, { signal });
    if (generation !== state.generation) return;
    state.latestReport = result.report || { ...reviewedReport(), gifts: result.gifts };
    const gifts = result.gifts || state.latestReport.gifts || {};
    renderRecipient();
    renderQuestions();
    renderGifts(gifts);
    show("#gift-empty", false);
    show("#gift-results");
    $("#recommend-button").replaceChildren("更新礼物建议 ", node("span", { "aria-hidden": "true", text: "↗" }));
    notify("礼物建议已更新。调整预算、偏好或送达时间后，点击“更新礼物建议”即可重新筛选。");
    if (window.innerWidth < 700) $(".gift-results-column").scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

function linkButton(url, text, primary = false) {
  const safe = safeURL(url);
  return safe ? node("a", { class: `button ${primary ? "primary" : "secondary"}`, href: safe, target: "_blank", rel: "noopener noreferrer" }, text, node("span", { "aria-hidden": "true", text: "↗" })) : node("span", { class: "tag neutral", text: "暂无有效购买链接" });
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
    content.push(node("p", { class: "result-note", text: "以下商品来自已导入或服务端配置的商品目录。库存、优惠与最终送达日期以平台详情页为准。" }));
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

async function exportReport(format) {
  if (!state.sourceReport) return;
  await busy("正在整理可保存的报告", "报告包含固定画像模板与原话证据，请妥善保存。", async signal => {
    const payload = { report: state.latestReport || state.sourceReport, edits: state.latestReport ? [] : state.edits, format };
    const result = await api("/api/export", payload, { signal });
    download(result.content, result.filename || `wechat-gift-report.${format === "json" ? "json" : "md"}`, result.mime);
    toast("报告已生成并开始下载。");
  });
}

async function sample(format, load = false) {
  try {
    const result = await api(`/api/sample?format=${encodeURIComponent(format)}`);
    if (load) {
      $("#chat-text").value = result.text;
      $("#input-format").value = result.format || format;
      $("#self-name").value = "我";
      $("#partner-name").value = "对方";
      $("#upload-title").textContent = "已载入虚构生日聊天";
      $("#upload-caption").textContent = "示例人物与聊天均为虚构 · 可以直接编辑体验";
      $("#identity-hint").textContent = "样例中“我”为送礼人，“对方”为收礼人。";
      $("#chat-file").value = "";
      invalidatePreview();
      notify("已载入虚构样例：对方喜欢咖啡、想要便携磨豆机，家里已有手冲壶。勾选确认后就可以预览。");
    } else download(result.text, result.filename || `birthday-chat.${format}`, format === "json" ? "application/json" : "text/plain;charset=utf-8");
  } catch (error) { notify(error.message, true); }
}

async function importCatalog(file) {
  if (!file) return;
  try {
    const result = await readFile(file, 4 * 1024 * 1024);
    const catalog = JSON.parse(result.text.replace(/^\uFEFF/, ""));
    const rows = Array.isArray(catalog) ? catalog : catalog.products;
    if (!Array.isArray(rows)) throw new Error("商品库需要 JSON 商品数组，或包含 products 数组的对象。");
    if (rows.length > 3000) throw new Error("商品库最多支持 3,000 条商品。");
    state.catalog = { products: rows };
    $("#catalog-status").textContent = `${file.name} · ${rows.length} 条商品，生成建议时将核验字段与链接。`;
    show("#clear-catalog");
    invalidateGifts();
    toast("商品库已读入本次会话。");
  } catch (error) { notify(error instanceof SyntaxError ? "商品库 JSON 格式无效，请检查文件。" : error.message, true); }
}

function clearSession() {
  state.generation++;
  state.activeController?.abort();
  state.conversation = null; state.sourceReport = null; state.latestReport = null;
  state.edits = []; state.answers = {}; state.catalog = null; state.page = 0; state.editor = null;
  state.acceptedEdits = []; state.reviewedCache = null; state.reviewVersion++;
  clearTimeout(state.reviewTimer);
  $("#chat-text").value = ""; $("#chat-file").value = ""; $("#input-format").value = "txt";
  $("#self-name").value = "我"; $("#self-name").placeholder = ""; $("#partner-name").value = "";
  $("#consent").checked = false; $("#remote-consent").checked = false;
  $("#gift-form").reset(); $("#catalog-file").value = "";
  $("#upload-title").textContent = "点击选择文件，或拖到这里";
  $("#upload-caption").textContent = "TXT · CSV · JSON · HTML  /  最大 64 MiB";
  $("#identity-hint").textContent = "导出自带发送方向时，会先按文件中的标记识别。";
  $("#catalog-status").textContent = state.config?.catalog_count ? `服务端已配置 ${state.config.catalog_count} 条商品。` : "尚未添加商品库。";
  show("#clear-catalog", false); show("#festival-field", false);
  for (const selector of ["#profiles", "#relationship-content", "#preview-messages", "#analysis-summary", "#gift-results", "#recipient-summary", "#followup-questions", "#sender-options", "#preview-pagination"]) replace(selector);
  show("#preview-section", false); show("#gift-results", false); show("#gift-empty");
  $("#edit-preference-dialog").close();
  $("#edit-preference-label").value = "";
  $("#edit-preference-kind").value = "want";
  updateInputCount(); setStep(1, false);
  notify("本次页面中的聊天、画像和问答已清除。已手动下载的文件需要你在设备上自行管理。");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function refreshModelOptions() {
  const model = state.config?.model || {};
  $("#use-model").disabled = !model.configured;
  if (!model.configured) $("#use-model").checked = false;
  $("#model-badge").textContent = model.configured ? model.name || "已配置模型" : "未配置 · 基础演示可用";
  $("#model-badge").className = `tag ${model.configured ? "confirmed" : "neutral"}`;
  $("#model-description").textContent = model.configured ? model.remote ? `启用后会将保留的脱敏消息发送至 ${model.host || "已配置的远程服务"}，再校验返回证据。` : "已配置本机模型，启用后会逐段提取线索并生成结构化人物分析。" : "当前使用本机规则演示。要获得 LLM 语义画像，请按 README 在服务端配置模型地址、模型名和 API 密钥。";
  show("#remote-consent-label", Boolean(model.configured && model.remote && $("#use-model").checked));
}

function bindEvents() {
  $("#chat-text").addEventListener("input", invalidatePreview);
  $("#input-format").addEventListener("change", invalidatePreview);
  $("#self-name").addEventListener("change", () => {
    const own = $("#self-name").value.trim();
    const names = $$("#sender-options option").map(item => item.value);
    if (names.length === 2 && names.includes(own)) $("#partner-name").value = names.find(name => name !== own);
    invalidatePreview();
  });
  $("#partner-name").addEventListener("change", invalidatePreview);
  $("#chat-file").addEventListener("change", event => importFile(event.target.files[0]));
  const dropzone = $("#dropzone");
  for (const name of ["dragenter", "dragover"]) dropzone.addEventListener(name, event => { event.preventDefault(); dropzone.classList.add("dragging"); });
  for (const name of ["dragleave", "drop"]) dropzone.addEventListener(name, event => { event.preventDefault(); dropzone.classList.remove("dragging"); });
  dropzone.addEventListener("drop", event => { if (event.dataTransfer.files.length) importFile(event.dataTransfer.files[0]); });
  $("#inspect-chat").addEventListener("click", () => busy("正在识别聊天双方", "先确认每句话是谁说的，避免把你的偏好误当成对方的。", signal => inspect(signal)));
  $("#load-sample").addEventListener("click", () => sample("txt", true));
  $$('[data-download-sample]').forEach(button => button.addEventListener("click", () => sample(button.dataset.downloadSample)));
  $("#preview-button").addEventListener("click", preview);
  $("#swap-roles").addEventListener("click", () => {
    if (!state.conversation) return;
    for (const message of state.conversation.messages) message.role = message.role === "self" ? "partner" : "self";
    invalidateAnalysis(); renderPreview(); toast("已交换预览中的双方身份，请再次核对。");
  });
  $("#use-model").addEventListener("change", refreshModelOptions);
  $("#analyze-button").addEventListener("click", analyze);
  $$(".step[data-step]").forEach(button => button.addEventListener("click", () => setStep(Number(button.dataset.step))));
  $("#to-gifts").addEventListener("click", () => setStep(3));
  $("#back-to-profiles").addEventListener("click", () => setStep(2));
  $("#save-preference").addEventListener("click", savePreference);
  $("#edit-preference-label").addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); savePreference(); } });
  $("#gift-form").addEventListener("submit", recommend);
  $("#gift-form").addEventListener("input", () => { if (state.latestReport) invalidateGifts(); });
  $("#gift-form").addEventListener("change", () => { if (state.latestReport) invalidateGifts(); });
  $("#gift-recipient").addEventListener("change", () => { invalidateGifts(); renderRecipient(); renderQuestions(); queueReview(); });
  $$('input[name="occasion"]').forEach(input => input.addEventListener("change", () => show("#festival-field", input.checked && input.value === "节日")));
  $("#catalog-file").addEventListener("change", event => importCatalog(event.target.files[0]));
  $("#clear-catalog").addEventListener("click", () => { state.catalog = null; $("#catalog-file").value = ""; $("#catalog-status").textContent = "已移除会话商品库，将使用服务端默认目录（如有）。"; show("#clear-catalog", false); invalidateGifts(); });
  $$('[data-export]').forEach(button => button.addEventListener("click", () => exportReport(button.dataset.export)));
  $("#print-report").addEventListener("click", () => {
    const opened = $$("details.evidence").filter(item => !item.open);
    opened.forEach(item => { item.open = true; });
    const restore = () => { opened.forEach(item => { item.open = false; }); window.removeEventListener("afterprint", restore); };
    window.addEventListener("afterprint", restore); window.print();
  });
  $("#clear-session").addEventListener("click", clearSession);
}

async function initialize() {
  bindEvents();
  try {
    state.config = await api("/api/config");
    refreshModelOptions();
    if (state.config.model?.configured) $("#use-model").checked = true;
    refreshModelOptions();
    if (state.config.catalog_count) $("#catalog-status").textContent = `服务端已配置 ${state.config.catalog_count} 条商品。也可在本次会话中替换。`;
  } catch (error) {
    refreshModelOptions();
    notify(`无法连接本地服务。请使用 README 中的启动命令运行程序后访问本页面。${error.message}`, true);
  }
}

initialize();
