"""Render the fixed persona template as escaped, portable Markdown.

Independent report design informed by Person Behavior Analysis's source-first
ordering and Chat Dynamics Analyzer's typed sections. See reference-projects.md.
"""

from html import escape
import re
from urllib.parse import urlsplit

from .persona import SECTIONS


KINDS = {"want": "想要", "like": "喜欢", "avoid": "避开", "owns": "已有"}
LEVELS = {"direct": "本人表达", "inferred": "推测，待确认", "user_confirmed": "用户确认", "observed": "对话观察"}
STATUS = {"changed": "出现相反的旧线索", "conflicted": "线索冲突，待核对", "historical": "过往偏好"}
DIMENSIONS = {"emotion": "情绪表达", "intent": "沟通意图", "style": "表达风格"}
ROLE_LABELS = {"self": "我", "partner": "对方", "both": "双方"}
SYNTHESIS_STATUS = {"complete": "已完成", "partial": "部分有效，已舍弃缺少证据的结论",
                    "failed": "失败，未用空想结论补齐", "no_evidence": "缺少可归纳证据",
                    "skipped_limit": "证据量超出本次归纳限额，未静默截断",
                    "not_configured": "未配置模型", "not_supported": "当前模型适配器未启用画像归纳"}


def _inline(text) -> str:
    value = escape(" ".join(str(text).split()), quote=False)
    return re.sub(r"([\\!#*_\[\]|\x60])", r"\\\1", value)


def _details(entries: list[dict]) -> str:
    return "；".join(
        f"「{_inline(item.get('quote', ''))}」"
        f"（{ROLE_LABELS.get(item.get('role'), '来源')} · {_inline(item.get('message_id', ''))}"
        + (f" · {_inline(item['timestamp'])}" if item.get("timestamp") else "") + "）"
        for item in entries
    )


def _safe_link(url) -> str | None:
    if not isinstance(url, str):
        return None
    try:
        parsed = urlsplit(url)
    except ValueError:
        return None
    if (parsed.scheme != "https" or parsed.hostname not in {
            "item.taobao.com", "h5.m.taobao.com", "detail.tmall.com", "detail.tmall.hk", "s.taobao.com"}
            or parsed.username or parsed.password or any(c in url for c in "()<>\r\n ")):
        return None
    return url


def _profile(lines: list[str], role: str, profile: dict) -> None:
    lines.extend([f"样本：{_inline(profile['message_count'])} 条消息。", "", "### 兴趣、愿望、已有物品与禁忌", ""])
    if profile.get("limits", {}).get("note"):
        lines.extend([_inline(profile["limits"]["note"]), ""])
    for item in profile["preferences"]:
        state = STATUS.get(item["status"])
        label = f"{KINDS[item['kind']]} {_inline(item['label'])}（{LEVELS.get(item['level'], '待确认')}）"
        lines.append(f"- {label}" + (f" · {state}" if state else ""))
        if item["evidence"]:
            lines.append(f"  - 依据：{_details(item['evidence'])}")
        if item["counter_evidence"]:
            lines.append(f"  - 相反线索：{_details(item['counter_evidence'])}")
    if not profile["preferences"]:
        lines.append("没有找到足够清楚的偏好线索。")
    lines.extend(["", "### 情绪表达与沟通方式", ""])
    for kind, entries in profile["expressions"].items():
        for label, item in sorted(entries.items(), key=lambda pair: (-pair[1]["count"], pair[0])):
            lines.append(f"- {DIMENSIONS.get(kind, '观察')} · {_inline(label)}"
                         f"（{_inline(item['count'])} 条；{LEVELS.get(item['level'], '待确认')}）。"
                         f"{_details(item['evidence'][:2])}")
            if "inferred" in item:
                tentative = item["inferred"]
                lines.append(f"  - 另有 {_inline(tentative['count'])} 条模型推测待确认。"
                             f"{_details(tentative['evidence'][:1])}")
    if not any(profile["expressions"].values()):
        lines.append("所选片段中缺少足够的对话线索。")
    for field, title in (("behavior_patterns", "情境化行为模式"),
                         ("personality_hypotheses", "人格倾向假设"),
                         ("gifting_style", "送礼与收礼表达偏好")):
        lines.extend(["", f"### {title}", ""])
        for item in profile.get(field, []):
            lines.append(f"- {_inline(item['label'])}（{LEVELS.get(item.get('level'), '待确认')}）")
            if field == "behavior_patterns":
                lines.append(f"  - 情境：{_inline(item['context'])}；表现：{_inline(item['behavior'])}。")
            if item.get("description"):
                lines.append(f"  - {_inline(item['description'])}")
            lines.append(f"  - 依据：{_details(item['evidence'])}")
            if item.get("counter_evidence"):
                lines.append(f"  - 反例：{_details(item['counter_evidence'])}")
        if not profile.get(field):
            lines.append("证据不足，暂不形成结论。")
    lines.append("")


def to_markdown(report: dict) -> str:
    semantic = report.get("semantic", {})
    conversation = report["conversation"]
    lines = ["# 聊天画像与送礼建议", "", "固定模板 1.0 · 仅描述本次提供的聊天片段。", "",
             f"## 1. {SECTIONS[0][1]}", "",
             f"分析 {_inline(conversation['message_count'])} 条文本消息；"
             f"跳过 {_inline(conversation['ignored_records'])} 条非文本或无效记录；"
             f"输入格式 {_inline(conversation['source_format'])}。", ""]
    if conversation.get("date_start") and conversation.get("date_end"):
        lines.extend([f"有时间记录的范围：{_inline(conversation['date_start'])} 至 {_inline(conversation['date_end'])}。",
                      f"缺少时间的消息：{_inline(conversation.get('missing_timestamps', 0))} 条；不推测其日期。", ""])
    else:
        lines.extend(["消息时间范围未知；没有把缺失时间填成当前日期。", ""])
    if report.get("privacy", {}).get("server_persistence") is False:
        lines.append("本次服务端不持久保存聊天；导出的报告仍包含来源引文。")
        if report["privacy"].get("remote_model_used"):
            lines.append("本次使用远程模型，脱敏文本已按用户确认发送到配置的模型服务商。")
        lines.append("")
    if semantic.get("mode") == "model-assisted":
        lines.extend([
            f"分析方式：规则核对 + LLM 分块提取。规则覆盖 {_inline(semantic.get('rule_messages_processed', conversation['message_count']))} 条。",
            f"模型尝试 {_inline(semantic.get('messages_attempted', semantic.get('messages_considered', 0)))} 条，"
            f"收到模型端点响应 {_inline(semantic.get('messages_sent', 0))} 条，"
            f"完整有效处理 {_inline(semantic.get('messages_fully_processed', 0))} 条。",
            f"模型有效处理字符 {_inline(semantic.get('chars_processed', 0))} / {_inline(semantic.get('chars_total', 0))}；"
            f"限额未尝试 {_inline(semantic.get('omitted_messages', 0))} 条、{_inline(semantic.get('omitted_chars', 0))} 字；"
            f"失败批次 {_inline(semantic.get('failed_batches', 0))}。",
            f"画像归纳：{SYNTHESIS_STATUS.get(semantic.get('synthesis', {}).get('status'), '未运行')}。",
            "模型判断与引文真实性分开：引文可核验，不代表推测一定正确。", "",
        ])
    else:
        lines.extend(["分析方式：本地规则演示，未调用大语言模型。", "可识别明确偏好和常见表达；复杂语义与人格假设需要配置模型后再分析。", ""])
    for number, role in ((2, "self"), (3, "partner")):
        lines.extend([f"## {number}. {SECTIONS[number - 1][1]}", ""])
        _profile(lines, role, report["profiles"][role])
    lines.extend([f"## 4. {SECTIONS[3][1]}", ""])
    metrics = report["interaction"]
    lines.extend([f"含时间的消息 {_inline(metrics['timed_messages'])} 条，覆盖 {_inline(metrics['active_days'])} 天。",
                  "消息数与回复间隔仅描述记录，不用于判断重视程度或关系健康。", ""])
    context = report.get("relationship_context", {})
    lines.extend(["### 共同兴趣", ""])
    for item in context.get("shared_interests", []):
        lines.append(f"- {_inline(item['label'])}：{_details(item['evidence'])}")
    if not context.get("shared_interests"):
        lines.append("没有找到双方共同明确表达的相同兴趣。")
    lines.extend(["", "### 庆祝与送礼方式线索", ""])
    for item in context.get("celebration_style", []):
        lines.append(f"- {ROLE_LABELS.get(item['role'], '对方')}：{_details(item['evidence'])}")
    if not context.get("celebration_style"):
        lines.append("庆祝方式尚不明确。")
    lines.extend(["", f"## 5. {SECTIONS[4][1]}", ""])
    for role in ("self", "partner"):
        for note in report["profiles"][role].get("unknowns", []):
            lines.append(f"- {ROLE_LABELS[role]}：{_inline(note)}")
    for note in context.get("unknowns", []):
        lines.append(f"- 双方：{_inline(note)}")
    lines.extend(["", "### 建议确认的问题", ""])
    for index, item in enumerate(report.get("questions", []), 1):
        lines.append(f"{index}. {_inline(item['question'])} {_inline(item['reason'])}")
        if item.get("evidence"):
            lines.append(f"   - 相关来源：{_details(item['evidence'])}")
        if item.get("options"):
            lines.append("   - 可选回答：" + " / ".join(_inline(option) for option in item["options"]))
    if not report.get("questions"):
        lines.append("暂无需要追问的关键问题。")
    lines.extend(["", f"## 6. {SECTIONS[5][1]}", ""])
    gifts = report.get("gifts")
    if not gifts:
        lines.append("请填写生日、纪念日或节日、预算、最晚送达日期与想表达的心意，再生成推荐。")
        return "\n".join(lines).rstrip() + "\n"
    request = report.get("gift_request", {})
    recipient = request.get("recipient", gifts.get("recipient", "partner"))
    lines.append(f"收礼人：{ROLE_LABELS.get(recipient, '对方')}；场合：{_inline(gifts['occasion'])}；"
                 f"预算：¥{_inline(gifts['budget_cny'])}。")
    for key, label in (("intent", "想表达的心意"), ("style", "送礼偏好"), ("deliver_by", "最晚送达")):
        value = request.get(key) or gifts.get(key) or gifts.get("sender_" + key)
        if value:
            lines.append(f"{label}：{_inline(value)}。")
    if request.get("additional_preferences"):
        lines.append("本次补充喜好：" + "、".join(_inline(v) for v in request["additional_preferences"]) + "。")
    if request.get("answers"):
        lines.extend(["", "已填写的追问答案：", ""])
        question_labels = {q["id"]: q["question"] for q in report.get("questions", []) + gifts.get("questions", [])}
        question_labels.update(request.get("answer_questions", {}))
        for question_id, answer in request["answers"].items():
            lines.append(f"- {_inline(question_labels.get(question_id, question_id))}：{_inline(answer)}")
    lines.extend(["", "用户填写的动机与限制是本次需求，与聊天推断出的对方喜好分别记录。", ""])
    for product in gifts.get("products", []):
        url = _safe_link(product.get("url"))
        name = _inline(product["name"])
        title = f"[{name}]({url})" if url else name
        lines.append(f"- {title} · {_inline(product['platform'])} · 参考价 ¥{_inline(product['price_cny'])}。"
                     f"{_inline(product['reason'])}。")
        details = []
        for key, label in (("shop", "店铺"), ("verified_on", "目录核验日期"), ("estimated_delivery", "目录估计送达日期")):
            if product.get(key):
                details.append(f"{label} {_inline(product[key])}")
        if details:
            lines.append(f"  - {'；'.join(details)}。")
        if product.get("evidence"):
            lines.append(f"  - 依据：{_details(product['evidence'])}")
        for warning in product.get("warnings", []):
            lines.append(f"  - 注意：{_inline(warning)}")
    for idea in gifts.get("ideas", []):
        url = _safe_link(idea.get("search_url"))
        title = _inline(idea.get("title", idea.get("query", "礼物方向")))
        lines.append(f"- {title}：{_inline(idea.get('reason', ''))}")
        if idea.get("price_note"):
            lines.append(f"  - {_inline(idea['price_note'])}")
        if idea.get("evidence"):
            lines.append(f"  - 依据：{_details(idea['evidence'])}")
        for warning in idea.get("warnings", []):
            lines.append(f"  - 注意：{_inline(warning)}")
        if url:
            lines.append(f"  - [去淘宝搜索]({url})（搜索入口，不代表已核验的商品报价。）")
    if not gifts.get("products") and gifts.get("search_terms") and not gifts.get("ideas"):
        lines.append("选品关键词：" + "、".join(_inline(term["query"]) for term in gifts["search_terms"]) + "。")
    if gifts.get("delivery_style_evidence"):
        lines.extend(["", "送礼方式参考：" + _details(gifts["delivery_style_evidence"])])
    if gifts.get("excluded_terms"):
        lines.extend(["", "本次排除：" + "、".join(_inline(term) for term in gifts["excluded_terms"]) + "。"])
    if gifts.get("delivery_advice"):
        lines.extend(["", "### 送出这份礼物的方式", ""])
        lines.extend("- " + _inline(advice) for advice in gifts["delivery_advice"])
    if gifts.get("next_step"):
        lines.extend(["", _inline(gifts["next_step"])])
    return "\n".join(lines).rstrip() + "\n"

