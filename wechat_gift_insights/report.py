"""Render a readable local report from the structured analysis."""

from html import escape
import re


KINDS = {"want": "想要", "like": "喜欢", "avoid": "避开", "owns": "已有"}
LEVELS = {"direct": "本人表达", "inferred": "待确认", "user_confirmed": "用户确认"}
STATUS = {"changed": "有相反的旧线索", "conflicted": "线索冲突，待核对", "historical": "过往偏好"}
DIMENSIONS = {"emotion": "情绪表达", "intent": "沟通意图", "style": "表达风格"}
ROLE_LABELS = {"self": "本人", "partner": "对方"}


def _inline(text: str) -> str:
    value = escape(" ".join(text.split()), quote=False)
    return re.sub(r"([\\!#*_\[\]|\x60])", r"\\\1", value)


def _details(entries: list[dict]) -> str:
    return "；".join(f"「{_inline(item['quote'])}」[{item['message_id']}]" for item in entries)


def to_markdown(report: dict) -> str:
    lines = [
        "# 聊天画像与送礼建议", "",
        f"本次分析 {report['conversation']['message_count']} 条文本消息，"
        f"跳过 {report['conversation']['ignored_records']} 条记录。", "",
    ]
    for role, profile in report["profiles"].items():
        lines.extend([f"## {ROLE_LABELS[role]}", "",
                      f"样本 {profile['message_count']} 条消息。", "", "### 偏好线索", ""])
        for item in profile["preferences"]:
            state = STATUS.get(item["status"])
            label = f"{KINDS[item['kind']]} {_inline(item['label'])}（{LEVELS[item['level']]}）"
            lines.append(f"- {label}" + (f" · {state}" if state else ""))
            if item["evidence"]:
                lines.append(f"  - 依据 {_details(item['evidence'])}")
            if item["counter_evidence"]:
                lines.append(f"  - 相反线索 {_details(item['counter_evidence'])}")
        if not profile["preferences"]:
            lines.append("没有找到足够清楚的偏好线索。")
        lines.extend(["", "### 对话观察", ""])
        for kind, entries in profile["expressions"].items():
            for label, item in sorted(entries.items(), key=lambda pair: (-pair[1]["count"], pair[0])):
                certainty = "，待确认" if item["level"] == "inferred" else ""
                lines.append(f"- {DIMENSIONS[kind]} · {_inline(label)}（{item['count']} 条{certainty}）。"
                             f"{_details(item['evidence'][:1])}")
                if "inferred" in item:
                    tentative = item["inferred"]
                    lines.append(f"  - 另有 {tentative['count']} 条模型推测待确认。"
                                 f"{_details(tentative['evidence'][:1])}")
        if not any(profile["expressions"].values()):
            lines.append("所选片段中缺少足够的对话线索。")
        lines.append("")
    metrics = report["interaction"]
    lines.extend(["## 互动记录", "", f"含时间的消息 {metrics['timed_messages']} 条，"
                  f"覆盖 {metrics['active_days']} 天。", ""])
    for row in metrics["periods"]:
        lines.append(f"- {row['week_of']} 当周，本人 {row['self']} 条，对方 {row['partner']} 条。")
    if "gifts" in report:
        gifts = report["gifts"]
        lines.extend(["", "## 送礼建议", "", f"{_inline(gifts['occasion'])}，预算 ¥{gifts['budget_cny']}。", ""])
        for product in gifts["products"]:
            lines.append(f"- [{_inline(product['name'])}]({product['url']}) · {product['platform']} · "
                         f"参考价 ¥{product['price_cny']}。{_inline(product['reason'])}。")
            detail = [f"店铺 {_inline(product['shop'])}"] if product["shop"] else []
            if product["estimated_delivery"]:
                detail.append(f"目录估计 {product['estimated_delivery']} 送达")
            if product["verified_on"]:
                detail.append(f"目录核验于 {product['verified_on']}")
            if detail:
                lines.append(f"  - {'，'.join(detail)}。")
            if product["evidence"]:
                lines.append(f"  - 依据 {_details(product['evidence'])}")
        if not gifts["products"] and gifts["search_terms"]:
            lines.append("选品关键词 " + "、".join(_inline(term["query"]) for term in gifts["search_terms"]) + "。")
        if gifts["delivery_style_evidence"]:
            lines.extend(["", "送礼方式参考 " + _details(gifts["delivery_style_evidence"])])
        lines.extend(["", gifts["next_step"]])
    metrics = report["semantic"]
    if metrics["mode"] == "model-assisted":
        lines.extend(["", f"模型已处理 {metrics['messages_sent']} 条消息，{metrics['failed_batches']} 个批次失败。"])
    return "\n".join(lines).rstrip() + "\n"
