"""Evidence-linked profiles and descriptive interaction statistics.

Independent design inspired by Chat2Profile, Chat Dynamics Analyzer and
Person Behavior Analysis; see docs/reference-projects.md for the source review.
"""

from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import timedelta
from heapq import nlargest
import re
from statistics import median

from .gifts import GiftRequest, Product, keyword, recommend
from .importer import Conversation, Message, ROLES, anonymize


PREFERENCES = ("want", "like", "avoid", "owns")
EXPRESSIONS = ("emotion", "intent", "style")
EVIDENCE_LIMIT = 3
MAX_PROFILE_PREFERENCES = 1000
CLAUSE = re.compile(r"([^，,。.!！?？；;\n]+)([？?]?)")
TIME_PREFIX = r"(?:现在|最近|以前|之前|一向|一直|原来|从前|昨天|前天|前几天|上周|上个月|今天|刚刚?)"
START = rf"^(?:我(?:自己)?\s*)?(?:{TIME_PREFIX}\s*)?(?:我\s*)?"
INTENSITY = r"(?:真的|真|特别|有点|很|挺|超|蛮|非常|更|最|才|根本|一点(?:也|都))?"
SIGNALS = tuple((kind, re.compile(START + pattern + r"\s*(?P<label>.+)$")) for kind, pattern in (
    ("avoid", INTENSITY + r"(?:不太喜欢|不怎么喜欢|不想买|不想要|不喜欢|不太爱|讨厌|受不了|别送我|不要送我|不爱)"),
    ("owns", r"(?:我?家里\s*)?(?:已经有了?|早就有了?|已经买了?|已经下单了?|已经入手了?|买好了|买过|早就买了|入手了|下单了|有了)"),
    ("want", INTENSITY + r"(?:想买|想要|想换|想试试|想试用|想尝试|想体验|希望收到)"),
    ("like", INTENSITY + r"(?:喜欢|偏爱)"),
))
QUANTITY = re.compile(r"^(?:一[个台套本把条只双副张块盒件杯支款对袋瓶份]|个|那种|这种|那类|这类|那些|这些|那个|这个)(?=[\u3400-\u9fffA-Za-z0-9])")
SUFFIX = re.compile(r"(?:就好了?|来着|而已|了|呢|啊|呀|哦|吧|嘛)+$")
HISTORY = re.compile(r"^(?:我\s*)?(?:以前|之前|原来|从前)")
NON_ASSERTION = re.compile(r"[\x00\[\]「」『』“”\"]|(?:吗|嘛)$|^(?:的不是|的东西不是|不是|不确定|什么|谁)")
OTHER_RECIPIENT = re.compile(r"送给(?!自己|我自己)|送(?:你|他|她|我爸|我妈|朋友)")
QUOTE_PAIRS = {"“": "”", "「": "」", "『": "』", "‘": "’", '"': '"'}
CUES = {
    "emotion": {
        "期待": r"(?<!不)(?:好期待|很期待|超期待|特别期待|终于等到)",
        "开心": r"(?<!不)(?:好开心|很开心|太好了|好高兴|好快乐)",
        "紧张": r"(?<!不)(?:有点紧张|好紧张|很紧张|心里没底)",
        "沮丧": r"(?:有点失落|很难过|好难过|很沮丧|有点泄气)",
        "担心": r"(?<!不)(?:有点担心|我很担心|我怕|有点怕)",
    },
    "intent": {
        "邀约": r"(?:要不要一起|想不想一起|一起.{0,18}(?:吗|？|\?))",
        "关怀": r"(?:辛苦了|注意休息|照顾好自己|有我在|别太累)",
        "感谢": r"(?:谢谢你|多谢|感谢你)",
        "询问": r"(?:怎么样|方便吗|几点|为什么|什么情况|吗[！。？?\s]*$)",
        "分享": r"(?:给你看看|推荐给你|分享给你|我发现)",
    },
    "style": {
        "提出具体安排": r"(?:我来安排|我来订|定在|见面地点|到时候我|先.{1,20}再.{1,20})",
        "表达具体边界": r"(?:别在|别送|不想公开|不想被|想安静过|不喜欢被|不要告诉)",
        "直接表达需要": r"(?:希望你|我需要|我更希望|我更喜欢|我不想)",
    },
}
CUES = {kind: {label: re.compile(pattern) for label, pattern in labels.items()} for kind, labels in CUES.items()}


@dataclass(frozen=True, slots=True)
class Observation:
    kind: str
    label: str
    source: Message
    quote: str
    level: str
    historical: bool = False

    def evidence(self) -> dict:
        return {
            "message_id": self.source.id, "role": self.source.role,
            "source_row": self.source.source_row, "quote": self.quote,
            "timestamp": self.source.timestamp.isoformat() if self.source.timestamp else None,
        }


# Constraints whose object precedes the verb (allergies, sensory aversion,
# "X我已经下单了"). Allergies are always treated as current: a missed allergy
# can cause harm, an extra review question costs little.
SELF_PREFIX = r"^(?:(?:但是|不过|但|另外|而且|其实|对了)\s*)*(?:我(?!朋友|爸爸|妈妈|爸|妈|姑|姨|哥|姐|弟|妹|同学|同事|家人)(?:自己)?\s*)?(?:(?:现在|最近|以前|之前|一直|从小|本来|天生)\s*)?"
EXTRA_SIGNALS = (
    ("avoid", True, re.compile(SELF_PREFIX + r"(?:对\s*)?(?P<label>[\u3400-\u9fffA-Za-z0-9]{1,12}?)(?:有点|有些|特别|严重|会)?过敏")),
    ("avoid", True, re.compile(SELF_PREFIX + r"(?:不能吃|吃不了|不能碰|碰不了|忌口)\s*(?P<label>[\u3400-\u9fffA-Za-z0-9]{1,12})")),
    ("avoid", True, re.compile(SELF_PREFIX + r"(?:一)?吃\s*(?P<label>[\u3400-\u9fffA-Za-z0-9]{1,12}?)\s*(?:就|会)\s*(?:过敏|起疹子|长疹子|脸肿|喉咙肿|呼吸困难)")),
    ("avoid", False, re.compile(SELF_PREFIX + r"(?:一)?闻(?:到|着)?\s*(?![到着])(?P<label>[\u3400-\u9fffA-Za-z0-9]{2,12}?)\s*(?:就|会)?\s*(?:头疼|头痛|头晕|恶心|难受|打喷嚏)")),
    ("owns", False, re.compile(r"^(?P<label>[\u3400-\u9fffA-Za-z0-9]{2,12}?)\s*我(?:自己)?\s*(?:(?:昨天|前天|前几天|上周|上个月|今天|刚刚?|早就|已经)\s*)*(?:下单|买|入手)(?:了|好了)")),
)
EXTRA_BLOCK = re.compile(r"不|没|别人|你|他|她|是不是|会不会|有没有|吗|呢|^(?:朋友|妈妈|爸爸|我爸|我妈)")
NOT_ALLERGIC = re.compile(r"不过敏|没(?:有)?过敏|过敏(?:已经)?好了|不会过敏|什么|谁|如果|假如|开玩笑")
ALLERGEN_FAMILIES = {
    "坚果": ("坚果", "核桃", "杏仁", "腰果", "开心果", "榛子", "碧根果", "夏威夷果", "松子", "花生", "果仁"),
    "花生": ("花生", "果仁"), "海鲜": ("海鲜", "虾", "蟹", "贝", "鱼"), "芒果": ("芒果",),
    "牛奶": ("牛奶", "奶粉", "乳制品", "奶酪", "芝士"), "乳制品": ("牛奶", "奶粉", "乳制品", "奶酪", "芝士"),
    "鸡蛋": ("鸡蛋", "蛋糕", "蛋卷"), "麸质": ("面包", "饼干", "蛋糕", "麸质"), "小麦": ("面包", "饼干", "蛋糕", "小麦"),
    "酒精": ("酒", "红酒", "白酒", "啤酒", "酒精"), "花粉": ("鲜花", "花束", "花粉", "永生花"),
    "香水": ("香水", "香薰", "香氛"), "猫毛": ("猫",), "狗毛": ("狗",),
}


def expand_allergens(labels) -> tuple[str, ...]:
    """Widen avoid labels to foods and items that commonly contain the allergen."""
    out = dict.fromkeys(labels)
    for label in labels:
        for name, family in ALLERGEN_FAMILIES.items():
            if keyword(name) in keyword(label):
                out.update(dict.fromkeys(family))
    return tuple(out)


def _extra(clause: str, message: Message):
    for kind, allergy, pattern in EXTRA_SIGNALS:
        found = pattern.match(clause)
        if not found:
            continue
        label = _term(found["label"])
        if not 1 <= len(keyword(label)) <= 12 or EXTRA_BLOCK.search(label) or NOT_ALLERGIC.search(clause):
            return
        yield Observation(kind, label, message, clause[:160], "direct", False if allergy else bool(HISTORY.match(clause)))
        return


def _term(text: str) -> str:
    text = re.split(r"不过|但是|因为|只是", text, maxsplit=1)[0].strip()
    return QUANTITY.sub("", SUFFIX.sub("", text)).strip()


def _mask_quotations(text: str) -> str:
    closing = []
    result = []
    for character in text:
        if closing and character == closing[-1]:
            closing.pop()
            result.append("\x00")
        elif character in QUOTE_PAIRS:
            closing.append(QUOTE_PAIRS[character])
            result.append("\x00")
        else:
            result.append("\x00" if closing else character)
    return "".join(result)


def _terms(raw: str, kind: str) -> list[str]:
    parts = [_term(part.strip()) for part in re.split(r"、|以及|(?<=.)[和与]", raw)] if kind == "avoid" else []
    return parts if parts and all(len(keyword(part)) >= 2 for part in parts) else [_term(raw)]


def _extract(message: Message):
    unquoted = _mask_quotations(message.text)
    for match in CLAUSE.finditer(unquoted):
        clause = match[1].strip()
        if match[2] or not clause or NON_ASSERTION.search(clause):
            continue
        for kind, pattern in SIGNALS:
            signal = pattern.fullmatch(clause)
            if signal:
                for label in _terms(signal["label"], kind):
                    if (2 <= len(keyword(label)) <= 34 and not NON_ASSERTION.search(label)
                            and not (kind == "want" and OTHER_RECIPIENT.search(label))):
                        yield Observation(kind, label, message, clause[:160], "direct", bool(HISTORY.match(clause)))
                break
        else:
            yield from _extra(clause, message)
    for kind, cues in CUES.items():
        for label, pattern in cues.items():
            candidate = pattern.search(unquoted)
            if not candidate:
                continue
            start = max(0, candidate.start() - 24)
            stop = min(len(message.text), candidate.end() + 36)
            yield Observation(kind, label, message, message.text[start:stop].strip(), "observed")


def _distinct(observations: list[Observation]) -> list[Observation]:
    unique = {}
    for item in observations:
        previous = unique.get(item.source.id)
        if previous is None or (previous.level == "inferred" and item.level != "inferred"):
            unique[item.source.id] = item
    return list(unique.values())


def _chronological(item: Observation) -> tuple:
    date = item.source.timestamp
    return (date is not None, date.timestamp() if date else 0, item.source.source_row)


def _evidence(observations: list[Observation]) -> list[dict]:
    # Most repeated terms have thousands of citations but the report needs
    # only the latest three. Avoid sorting the whole history for every field.
    latest = nlargest(EVIDENCE_LIMIT, _distinct(observations), key=_chronological)
    return [item.evidence() for item in latest]


def _preference(items: list[Observation], counter: list[Observation], status: str) -> dict:
    supporting = [item for item in items if item.kind == "want"] or items
    latest = max(supporting, key=_chronological)
    evidence = _evidence(supporting)
    return {
        "label": latest.label, "kind": latest.kind, "level": latest.level,
        "status": status, "support_count": len(_distinct(supporting)), "last_seen": evidence[0]["timestamp"],
        "evidence": evidence, "counter_evidence": _evidence(counter),
    }


def _resolve(items: list[Observation]):
    # A semantic guess may fill a gap. It cannot cancel a direct statement.
    direct = [item for item in items if item.level == "direct"]
    selection = direct or items
    current = [item for item in selection if not item.historical]
    historical = [item for item in selection if item.historical]
    owned = [item for item in current if item.kind == "owns"]
    if owned:
        yield _preference(owned, [], "active")
    positive = [item for item in current if item.kind in ("want", "like")]
    negative = [item for item in current if item.kind == "avoid"]
    if positive and negative:
        # An absent timestamp gives no evidence about which statement is newer.
        both = positive + negative
        if all(item.source.timestamp for item in both):
            liked = max(item.source.timestamp for item in positive)
            disliked = max(item.source.timestamp for item in negative)
            if liked != disliked:
                chosen, previous = (positive, negative) if liked > disliked else (negative, positive)
                cutoff = disliked if liked > disliked else liked
                effective = [item for item in chosen if item.source.timestamp > cutoff]
                yield _preference(effective, previous, "changed")
                return
        yield _preference(negative, positive, "conflicted")
    elif positive or negative:
        selected = positive or negative
        past = [item for item in historical if (item.kind == "avoid" if positive else item.kind in ("want", "like"))]
        yield _preference(selected, past, "changed" if past else "active")
    elif historical:
        for kind in PREFERENCES:
            older = [item for item in historical if item.kind == kind]
            if older:
                yield _preference(older, [], "historical")


def _edits(raw: object) -> list[dict]:
    if not isinstance(raw, (list, tuple)) or len(raw) > 200:
        raise ValueError("画像修改须为数组，上限 200 项。")
    edits = []
    for entry in raw:
        if not isinstance(entry, dict):
            raise ValueError("画像修改条目无效。")
        role, action, kind, label = (entry.get(key) for key in ("role", "action", "kind", "label"))
        if (role not in ROLES or action not in ("add", "remove") or kind not in PREFERENCES
                or not isinstance(label, str) or not label.strip() or len(label) > 70):
            raise ValueError("画像修改需要有效的 role、action、kind 和 label。")
        clean = anonymize(label)
        if not keyword(clean) or "[" in clean:
            raise ValueError("画像标签请使用简短的物品或偏好名称。")
        edits.append({"role": role, "action": action, "kind": kind, "label": clean})
    return edits


def _review(preferences: list[dict], edits: list[dict], role: str) -> None:
    for change in edits:
        if change["role"] != role:
            continue
        target = keyword(change["label"])
        matches = [p for p in preferences if keyword(p["label"]) == target and p["kind"] == change["kind"]]
        preferences[:] = [p for p in preferences if p not in matches]
        if change["action"] == "add":
            # Confirming the same label must retain dated changes and their
            # counter-evidence, not erase the review trail.
            previous = next((p for p in matches if p["status"] == "active"), matches[0] if matches else {})
            preferences.append({
                "label": change["label"], "kind": change["kind"], "level": "user_confirmed", "status": "active",
                "evidence": previous.get("evidence", []), "counter_evidence": previous.get("counter_evidence", []),
                "last_seen": previous.get("last_seen"), "support_count": previous.get("support_count", 0),
            })


def _hard_constraint(preference: dict) -> bool:
    return (preference["kind"] in ("avoid", "owns")
            or preference["status"] == "conflicted" or bool(preference.get("counter_evidence")))


def _compact_preferences(preferences: list[dict]) -> tuple[list[dict], dict]:
    """Bound report size after processing every message, with explicit coverage.

    Constraints are selected before positives. If even those cannot all fit,
    gift matching is blocked instead of forgetting a contraindication. The
    original transcript is never presented as fully retained in this summary.
    """
    found = len(preferences)
    if found <= MAX_PROFILE_PREFERENCES:
        selected, omitted = preferences, []
    else:
        def priority(entry):
            position, preference = entry
            return (
                _hard_constraint(preference),
                preference["level"] == "user_confirmed",
                preference["kind"] == "want" and preference["status"] != "historical",
                preference["status"] != "historical",
                preference.get("last_seen") or "",
                preference.get("support_count", 0), position,
            )
        indices = {index for index, _ in nlargest(MAX_PROFILE_PREFERENCES, enumerate(preferences), key=priority)}
        selected = [preference for index, preference in enumerate(preferences) if index in indices]
        omitted = [preference for index, preference in enumerate(preferences) if index not in indices]
    counts = Counter(item["kind"] for item in omitted)
    hard_omitted = any(_hard_constraint(item) for item in omitted)
    limits = {
        "max_preferences": MAX_PROFILE_PREFERENCES, "preferences_found": found,
        "preferences_returned": len(selected), "preferences_omitted": len(omitted),
        "omitted_by_kind": {kind: counts[kind] for kind in PREFERENCES},
        "hard_constraints_omitted": hard_omitted,
        "selection_policy": "constraints_then_confirmations_wishes_and_recent_preferences",
        "note": (f"已检查全部消息，共找到 {found} 项偏好；报告保留 {len(selected)} 项，"
                 f"省略 {len(omitted)} 项。优先保留忌讳、已有物品、相反线索和明确愿望。"
                 + ("部分限制条件超出容量，已暂停选礼；请缩短日期范围后重新分析。" if hard_omitted else "")) if omitted else "",
    }
    return selected, limits


def _profile(message_count: int, observations: list[Observation], edits: list[dict], role: str) -> dict:
    by_term = defaultdict(list)
    by_expression = defaultdict(list)
    for item in observations:
        if item.kind in PREFERENCES:
            by_term[keyword(item.label)].append(item)
        else:
            by_expression[(item.kind, item.label)].append(item)
    preferences = [preference for group in by_term.values() for preference in _resolve(group)]
    _review(preferences, edits, role)
    preferences, limits = _compact_preferences(preferences)
    expressions = {kind: {} for kind in EXPRESSIONS}
    for (kind, label), items in by_expression.items():
        observed = [item for item in items if item.level == "observed"]
        observed_sources = {item.source.id for item in observed}
        inferred = [item for item in items if item.level == "inferred" and item.source.id not in observed_sources]
        primary = observed or inferred
        entry = {
            "count": len(_distinct(primary)), "evidence": _evidence(primary),
            "level": "observed" if observed else "inferred",
        }
        if observed and inferred:
            entry["inferred"] = {"count": len(_distinct(inferred)), "evidence": _evidence(inferred)}
        expressions[kind][label] = entry
    return {
        "message_count": message_count, "preferences": preferences, "expressions": expressions, "limits": limits,
    }


def _interaction(messages: tuple[Message, ...]) -> dict:
    weeks = defaultdict(Counter)
    active_days = set()
    switches = 0
    gaps = {role: [] for role in ROLES}
    for message in messages:
        if message.timestamp:
            day = message.timestamp.date()
            active_days.add(day)
            weeks[day - timedelta(days=day.weekday())][message.role] += 1
    for previous, message in zip(messages, messages[1:]):
        if previous.role == message.role:
            continue
        switches += 1
        if previous.timestamp and message.timestamp:
            minutes = (message.timestamp - previous.timestamp).total_seconds() / 60
            if 0 <= minutes <= 480:
                gaps[message.role].append(minutes)
    return {
        "timed_messages": sum(bool(message.timestamp) for message in messages),
        "active_days": len(active_days),
        "speaker_switches": switches,
        "reply_gap_samples": {role: len(gaps[role]) for role in ROLES},
        "median_reply_gap_minutes": {role: round(median(gaps[role]), 1) if gaps[role] else None for role in ROLES},
        "periods": [{"week_of": day.isoformat(), **{role: count[role] for role in ROLES}}
                    for day, count in sorted(weeks.items())],
    }


def analyze(conversation: Conversation, *, gift: GiftRequest | None = None, catalog: tuple[Product, ...] = (),
            edits: list[dict] | tuple = (), model=None) -> dict:
    """Combine direct evidence, optional model observations, and product matching."""
    corrections = _edits(edits)
    messages = conversation.messages
    records = {role: [] for role in ROLES}
    counts = Counter()
    for message in messages:
        counts[message.role] += 1
        records[message.role].extend(_extract(message))
    semantic = {"mode": "local-rules", "rule_messages_processed": len(messages),
                "rule_coverage_complete": True,
                "synthesis": {"status": "not_configured"}}
    if model:
        inferred, semantic = model.observe(messages)
        semantic["rule_messages_processed"] = len(messages)
        semantic["rule_coverage_complete"] = True
        for item in inferred:
            records[item.source.role].append(item)
    profiles = {role: _profile(counts[role], records[role], corrections, role)
                for role in ROLES}
    if model and callable(getattr(model, "summarize_profiles", None)):
        synthesis, synthesis_stats = model.summarize_profiles(profiles)
        semantic["synthesis"] = synthesis_stats
        for role in ROLES:
            profiles[role].update(synthesis.get(role, {}))
    elif model:
        semantic["synthesis"] = {"status": "not_supported"}
    dates = [message.timestamp for message in messages if message.timestamp]
    report = {
        "version": 1,
        "conversation": {"source_format": conversation.source_format, "message_count": len(messages),
                         "ignored_records": conversation.ignored_records,
                         "date_start": min(dates).isoformat() if dates else None,
                         "date_end": max(dates).isoformat() if dates else None,
                         "missing_timestamps": len(messages) - len(dates)},
        "profiles": profiles, "interaction": _interaction(messages), "semantic": semantic,
    }
    if gift:
        if profiles["partner"]["limits"]["hard_constraints_omitted"]:
            raise ValueError("收礼人的忌讳、已有物品或冲突线索超出报告容量；请缩短日期范围后重新分析，再生成选礼建议。")
        latest = max((message.timestamp for message in messages if message.timestamp), default=None)
        result = recommend(profiles["partner"]["preferences"], gift, catalog, latest)
        boundaries = profiles["partner"]["expressions"]["style"].get("表达具体边界")
        result["delivery_style_evidence"] = boundaries["evidence"] if boundaries and boundaries["level"] == "observed" else []
        report["gifts"] = result
    from .persona import enrich_report

    return enrich_report(report)

