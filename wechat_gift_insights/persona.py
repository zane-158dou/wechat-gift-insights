"""Fixed, evidence-first persona template and review questions.

Independently implemented after studying Chat2Profile's gift concepts,
Person Behavior Analysis's evidence discipline, SoulCraft's situational
patterns and WechatVibe's verified evidence ledger. See docs/reference-projects.md.
This module never calls a model or needs the original conversation.
"""

from hashlib import sha256
import re

from .gifts import keyword
from .importer import ROLES, anonymize


SECTIONS = (
    ("scope", "数据范围与分析方式"),
    ("self", "我的人物画像"),
    ("partner", "对方的人物画像"),
    ("relationship", "双方互动与庆祝偏好"),
    ("uncertainty", "冲突、未知与待确认问题"),
    ("gift", "送礼动机与推荐"),
)
PERSONA_FIELDS = ("behavior_patterns", "personality_hypotheses", "gifting_style")
FORBIDDEN = re.compile(
    r"MBTI|\b[IE][NS][FT][JP]\b|依恋型|焦虑型依恋|回避型依恋|人格障碍|精神疾病|"
    r"抑郁症|躁郁|自闭症|精神分裂|好感度|爱你程度|爱情分数|控制欲评分|\d+\s*[%％]", re.I
)


def _dedup_evidence(items):
    """Preserve complete evidence objects, never generate or reword quotes."""
    result = {}
    for item in items:
        if isinstance(item, dict) and item.get("message_id") and item.get("quote"):
            result[(item["role"], item["message_id"], item["quote"])] = dict(item)
    return list(result.values())


def evidence_ledger(profile: dict, role: str) -> dict[str, list[dict]]:
    """Only already-verified excerpts are eligible for a synthesis citation."""
    evidence = []
    for preference in profile.get("preferences", []):
        evidence.extend(preference.get("evidence", []))
        evidence.extend(preference.get("counter_evidence", []))
    for group in profile.get("expressions", {}).values():
        for item in group.values():
            evidence.extend(item.get("evidence", []))
            evidence.extend(item.get("inferred", {}).get("evidence", []))
    ledger = {}
    for item in _dedup_evidence(evidence):
        if item.get("role") == role:
            ledger.setdefault(item["message_id"], []).append(item)
    return ledger


def _clean_text(value, maximum=180):
    if (not isinstance(value, str) or not value.strip() or len(value) > maximum
            or value != anonymize(value) or re.search(r"[<>\[\]\r\n]", value)
            or FORBIDDEN.search(value)):
        return None
    return value.strip()


def validate_synthesis(payload: object, profiles: dict) -> tuple[dict, int]:
    """Validate role-scoped citations and a small fixed response schema.

    Claims remain hypotheses even when their supporting quote is genuine.
    A personality/behavior pattern requires at least two different messages.
    The model cannot supply/rewrite evidence objects; this function restores
    them from the existing ledger.
    """
    if (not isinstance(payload, dict) or set(payload) != {"profiles"}
            or not isinstance(payload["profiles"], dict)
            or set(payload["profiles"]) != set(ROLES)):
        raise ValueError("画像归纳响应缺少固定的双方结构。")
    output = {}
    rejected = 0
    for role in ROLES:
        raw_profile = payload["profiles"][role]
        if not isinstance(raw_profile, dict) or set(raw_profile) != set(PERSONA_FIELDS):
            raise ValueError("画像归纳维度不完整。")
        ledger = evidence_ledger(profiles[role], role)
        output[role] = {field: [] for field in PERSONA_FIELDS}
        for field in PERSONA_FIELDS:
            entries = raw_profile[field]
            if not isinstance(entries, list) or len(entries) > 8:
                raise ValueError("画像归纳条目超出上限。")
            for entry in entries:
                required = {"label", "evidence_ids", "counter_evidence_ids"}
                if field == "behavior_patterns":
                    required |= {"context", "behavior"}
                elif field == "personality_hypotheses":
                    required |= {"description"}
                if not isinstance(entry, dict) or set(entry) != required:
                    rejected += 1
                    continue
                text_fields = required - {"evidence_ids", "counter_evidence_ids"}
                clean = {key: _clean_text(entry[key], 80 if key == "label" else 180) for key in text_fields}
                refs, counter = entry["evidence_ids"], entry["counter_evidence_ids"]
                if (not all(clean.values()) or not isinstance(refs, list) or not isinstance(counter, list)
                        or not 1 <= len(refs) <= 8 or len(counter) > 8
                        or any(not isinstance(id, str) or id not in ledger for id in refs + counter)
                        or set(refs).intersection(counter)
                        or (field != "gifting_style" and len(set(refs)) < 2)):
                    rejected += 1
                    continue
                evidence = _dedup_evidence(e for id in refs for e in ledger[id])
                contrary = _dedup_evidence(e for id in counter for e in ledger[id])
                output[role][field].append({
                    **clean, "level": "inferred", "source": "model",
                    "evidence": evidence, "counter_evidence": contrary,
                })
    return output, rejected


def _question(id, question, role, reason, evidence=(), options=()):
    result = {"id": id, "question": question, "role": role, "reason": reason,
              "evidence": _dedup_evidence(evidence)}
    if options:
        result["options"] = list(options)
    return result


def _id(prefix, role, label):
    return prefix + "_" + role + "_" + sha256(label.encode()).hexdigest()[:10]


def enrich_report(report: dict) -> dict:
    """Rebuild computed template/context/questions in-place and return report.

    This is safe to rerun after preference edits. Unsupported model entries
    disappear when their evidence is removed. Callers may additionally clear
    source='model' entries after a substantive correction to avoid stale meaning.
    """
    profiles = report["profiles"]
    recipient = report.get("gift_request", {}).get("recipient", report.get("gifts", {}).get("recipient", "partner"))
    if recipient not in ROLES:
        recipient = "partner"
    questions = []
    for role in ROLES:
        profile = profiles[role]
        ledger = evidence_ledger(profile, role)
        for field in PERSONA_FIELDS:
            profile[field] = [item for item in profile.get(field, [])
                              if item.get("source") == "model" and item.get("evidence")
                              and all(e.get("role") == role and e.get("message_id") in ledger
                                      for e in item["evidence"] + item.get("counter_evidence", []))]
        style = profile.get("expressions", {}).get("style", {})
        for label, item in style.items():
            if item.get("level") == "observed" and item.get("count", 0) >= 2:
                profile["behavior_patterns"].append({
                    "label": label, "context": "本次聊天中多次出现的表达", "behavior": label,
                    "level": "observed", "source": "rules", "evidence": item["evidence"],
                    "counter_evidence": [],
                })
        preferences = profile.get("preferences", [])
        for item in preferences:
            if (item["kind"] in ("want", "like") and item["status"] in ("active", "changed")
                    and re.search(r"礼物|卡片|惊喜|庆祝|仪式|实用|纪念|一起", item["label"])):
                profile["gifting_style"].append({"label": item["label"], "level": item["level"],
                                                "evidence": item["evidence"], "source": "rules"})
        unknowns = []
        if not any(p["kind"] in ("want", "like") and p["status"] in ("active", "changed") for p in preferences):
            unknowns.append("尚未找到当前明确的兴趣或愿望。")
        if not any(p["kind"] == "owns" and p["status"] != "historical" for p in preferences):
            unknowns.append("已有物品未确认；没有提到不等于没有拥有。")
        if not profile["personality_hypotheses"]:
            unknowns.append("不足以形成有重复证据的人格倾向；不生成类型或分数。")
        for item in preferences:
            if item["status"] in ("conflicted", "changed"):
                question = _question(
                    _id("conflict", role, item["label"]),
                    f"关于“{item['label']}”的偏好现在是什么？", role,
                    "出现相反线索，需要确认目前的偏好。", item["evidence"] + item["counter_evidence"],
                    ("现在喜欢", "现在不喜欢", "还不确定"),
                )
                question.update({"label": item["label"], "preference_kind": item["kind"]})
                questions.append(question)
            elif item["level"] == "inferred" and role == recipient:
                question = _question(
                    _id("confirm", role, item["label"]),
                    f"“{item['label']}”是否确实符合收礼人目前的喜好？", role,
                    "这项是模型推测，购买前需要确认。", item["evidence"], ("符合", "不符合", "不确定"),
                )
                question.update({"label": item["label"], "preference_kind": item["kind"]})
                questions.append(question)
        profile["unknowns"] = unknowns

    positives = {
        role: {keyword(p["label"]): p for p in profiles[role]["preferences"]
               if p["kind"] in ("want", "like") and p["status"] in ("active", "changed")}
        for role in ROLES
    }
    shared = []
    for key in sorted(set(positives["self"]).intersection(positives["partner"])):
        a, b = positives["self"][key], positives["partner"][key]
        shared.append({"label": b["label"], "evidence": _dedup_evidence(a["evidence"] + b["evidence"]),
                       "level": "inferred" if "inferred" in (a["level"], b["level"]) else "observed"})
    celebration = []
    for role in ROLES:
        profile = profiles[role]
        candidates = []
        for group in profile["expressions"].values():
            for item in group.values():
                if item["level"] == "observed":
                    candidates.extend(item["evidence"])
        for item in profile["preferences"]:
            if item["status"] in ("active", "changed"):
                candidates.extend(item["evidence"])
        for evidence in _dedup_evidence(candidates):
            if re.search(r"生日|纪念日|庆祝|公开|私下|惊喜|安静过|仪式", evidence["quote"]):
                celebration.append({"role": role, "label": "关于庆祝方式的表达", "level": "observed",
                                    "evidence": [evidence]})
    relation_unknowns = []
    if not any(p["role"] == recipient for p in celebration):
        relation_unknowns.append("收礼人喜欢怎样庆祝尚不明确。")
        questions.append(_question("celebration_" + recipient, "收礼人更喜欢怎样收到礼物？", recipient,
                                   "庆祝方式会影响如何送礼。", options=("私下送", "一起体验", "公开庆祝", "不确定")))
    if not shared:
        relation_unknowns.append("未找到双方共同明确表达的相同兴趣；这不代表没有共同兴趣。")
    report["relationship_context"] = {"shared_interests": shared, "celebration_style": celebration,
                                      "unknowns": relation_unknowns}
    partner_prefs = profiles[recipient]["preferences"]
    wishes = [p for p in partner_prefs if p["kind"] == "want" and p["status"] in ("active", "changed")]
    owns = {keyword(p["label"]) for p in partner_prefs if p["kind"] == "owns" and p["status"] != "historical"}
    if wishes:
        wish = wishes[0]
        if keyword(wish["label"]) not in owns:
            from .recommendations import ownership_question

            ownership = ownership_question(wish["label"], recipient)
            ownership["evidence"] = wish["evidence"]
            questions.append(ownership)
    else:
        wish_question = _question("wish_" + recipient, "收礼人最近明确想要的物品或体验是什么？", recipient,
                                  "请填写具体名称；不确定可以留空，一条明确愿望可以缩小选礼范围。")
        wish_question["answer_kind"] = "want"
        questions.append(wish_question)
    if not report.get("gifts"):
        questions.append(_question("occasion_self", "这次为什么想送礼？", "self",
                                   "先确定场合，再结合对方喜好选礼。", options=("生日", "纪念日", "节日")))
    if not report.get("gift_request", report.get("gifts", {})).get("intent"):
        questions.append(_question("intent_self", "你最想通过这份礼物表达什么？", "self",
                                   "你的送礼动机与对方偏好分开记录。", options=("被记得", "日常关心", "庆祝共同经历", "支持兴趣")))
    # Keep high-value conflicts first; all raw conflicts also remain in preferences.
    report["questions"] = questions[:12]
    report["template"] = {"version": "1.0", "sections": [{"id": id, "title": title} for id, title in SECTIONS]}
    semantic = report.get("semantic", {})
    model_used = semantic.get("mode") == "model-assisted"
    report["stages"] = [
        {"id": "normalize", "title": "识别发言人与整理记录", "status": "complete", "detail": "保留消息编号与原话来源。"},
        {"id": "extract", "title": "按人提取事实与线索", "status": "partial" if semantic.get("failed_batches") or semantic.get("omitted_chars") else "complete",
         "detail": "模型分块提取与规则核对。" if model_used else "规则演示：明确表达匹配，未调用大语言模型。"},
        {"id": "verify", "title": "核对证据与相反线索", "status": "complete", "detail": "消息编号、逐字引文与发言人核验。"},
        {"id": "profile", "title": "按固定模板归纳双方画像", "status": semantic.get("synthesis", {}).get("status", "not_configured"),
         "detail": "模型归纳保持推测标记；缺少依据的维度留空。" if model_used else "展示规则可识别的偏好与表达，复杂倾向待模型补充。"},
        {"id": "review", "title": "确认画像与补充送礼动机", "status": "needs_review", "detail": "用户可以修正线索，预算与动机独立记录。"},
    ]
    return report
