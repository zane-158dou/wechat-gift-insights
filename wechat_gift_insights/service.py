"""Stateless application actions shared by the local HTTP UI and tests.

Raw conversations live in one request only. No transcript, profile or key is
written to a database, log file, cookie or server-side session.
"""

from copy import deepcopy
from dataclasses import dataclass, field
from datetime import date, datetime
import json
import os
from pathlib import Path
import re
from urllib.parse import urlsplit

from . import __version__
from .analysis import PREFERENCES, _edits, _review, analyze
from .gifts import GiftRequest, load_catalog, parse_catalog
from .importer import (CHINA_TIME, MAX_INPUT_BYTES, MAX_MESSAGE_CHARS, MAX_MESSAGES, ROLES, anonymize,
                       conversation_from_document, inspect_chat, parse_chat, parse_timestamp)
from .model import ChatModel, _loopback
from .recommendations import ownership_question, recommend_for_report
from .report import to_markdown


MAX_WEB_MESSAGES = MAX_MESSAGES
ENV_KEYS = {"WGI_MODEL_NAME", "WGI_MODEL", "WGI_MODEL_URL", "WGI_MODEL_KEY", "DASHSCOPE_API_KEY",
            "WGI_MODEL_MAX_MESSAGES", "WGI_MODEL_MAX_BATCHES", "WGI_MODEL_TIMEOUT", "WGI_CATALOG"}


def load_environment(path):
    """Read a minimal .env file as data (no expansion, interpolation or eval)."""
    file = Path(path)
    if not file.exists():
        return
    if file.stat().st_size > 32 * 1024:
        raise ValueError("配置文件超过 32 KiB。")
    for line in file.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        key, separator, value = line.partition("=")
        key, value = key.strip(), value.strip()
        if separator and key in ENV_KEYS:
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                value = value[1:-1]
            os.environ.setdefault(key, value)


@dataclass(frozen=True)
class Settings:
    model_name: str = ""
    model_url: str = "http://127.0.0.1:11434/v1/chat/completions"
    model_key: str = field(default="", repr=False)
    max_messages: int = 800
    max_batches: int = 12
    timeout: int = 30
    catalog: tuple = ()

    @classmethod
    def from_environment(cls):
        try:
            result = cls(
                model_name=os.environ.get("WGI_MODEL_NAME", os.environ.get("WGI_MODEL", "")).strip(),
                model_url=os.environ.get("WGI_MODEL_URL") or cls.model_url,
                model_key=os.environ.get("WGI_MODEL_KEY") or os.environ.get("DASHSCOPE_API_KEY", ""),
                max_messages=int(os.environ.get("WGI_MODEL_MAX_MESSAGES", "800")),
                max_batches=int(os.environ.get("WGI_MODEL_MAX_BATCHES", "12")),
                timeout=int(os.environ.get("WGI_MODEL_TIMEOUT", "30")),
                catalog=load_catalog(os.environ["WGI_CATALOG"]) if os.environ.get("WGI_CATALOG") else (),
            )
        except (ValueError, OSError):
            raise ValueError("配置无效：请检查模型处理上限、超时和 WGI_CATALOG 商品目录。") from None
        if result.model_name:
            result.model(allow_remote=True)  # Validate configuration, without sending anything.
        return result

    @property
    def remote(self):
        return bool(self.model_name and not _loopback(urlsplit(self.model_url).hostname or ""))

    def model(self, *, allow_remote=False):
        return ChatModel(url=self.model_url, name=self.model_name, api_key=self.model_key,
                         allow_remote=allow_remote, max_messages=self.max_messages,
                         timeout_seconds=self.timeout, max_batches=self.max_batches)

    def public(self):
        return {"model": {"configured": bool(self.model_name), "name": self.model_name,
                          "remote": self.remote, "host": urlsplit(self.model_url).hostname if self.model_name else "",
                          "max_messages": self.max_messages, "max_batches": self.max_batches},
                "limits": {"max_input_bytes": MAX_INPUT_BYTES, "max_messages": MAX_WEB_MESSAGES,
                           "max_message_chars": MAX_MESSAGE_CHARS},
                "catalog_count": len(self.catalog), "version": __version__}


def _text(value, name, limit=300, *, empty=True):
    if not isinstance(value, str) or len(value) > limit or (not empty and not value.strip()):
        raise ValueError(f"{name}须为有效文本，最多 {limit} 字。")
    return value.strip()


def _bool(value, name):
    if type(value) is not bool:
        raise ValueError(f"{name}须为布尔值。")
    return value


def _consent(payload):
    if payload.get("consent") is not True:
        raise ValueError("请先确认双方同意使用这些聊天片段进行分析。")


def inspect_input(payload):
    text = _text(payload.get("text"), "聊天内容", MAX_INPUT_BYTES, empty=False)
    return inspect_chat(text, _text(payload.get("format", "txt"), "文件格式", 10))


def preview_input(payload):
    _consent(payload)
    chat = parse_chat(_text(payload.get("text"), "聊天内容", MAX_INPUT_BYTES, empty=False),
                      _text(payload.get("format", "txt"), "文件格式", 10),
                      self_name=_text(payload.get("self_name", "我"), "本人昵称", 48, empty=False),
                      partner_name=_text(payload.get("partner_name") or "", "对方昵称", 48) or None)
    if len(chat.messages) > MAX_WEB_MESSAGES:
        raise ValueError("网页每次最多分析 60,000 条文本消息，请按日期拆分后导入。")
    warnings = ["已做基础脱敏；请继续检查地址、工作信息等内容，删除不需要分析的消息。"]
    if chat.source_format == "html":
        warnings.append("HTML 的来源位置表示消息元素序号；页面脚本和外部资源不会执行或加载。")
    draft = chat.to_dict()
    # Source counts were checked on import. This preview is explicitly editable;
    # it is not a sealed export manifest (users can remove rows before analysis).
    draft.pop('message_count')
    return {'conversation': draft, 'warnings': warnings}


def analyze_input(payload, settings):
    _consent(payload)
    document = payload.get("conversation")
    if not isinstance(document, dict):
        raise ValueError("请先导入聊天并确认消息归属。")
    chat = conversation_from_document(document)
    if len(chat.messages) > MAX_WEB_MESSAGES:
        raise ValueError("网页每次最多分析 60,000 条文本消息，请缩短片段。")
    use_model = _bool(payload.get("use_model", False), "模型开关")
    model = None
    if use_model:
        if not settings.model_name:
            raise ValueError("尚未配置模型。可先体验本地规则，或在 .env 配置模型后重启。")
        if settings.remote and payload.get("remote_consent") is not True:
            raise ValueError("远程模型会收到所选脱敏文本，请先确认允许发送。")
        model = settings.model(allow_remote=bool(settings.remote and payload.get("remote_consent") is True))
    result = analyze(chat, model=model)
    result["privacy"] = {"server_persistence": False, "raw_chat_saved": False,
                         "remote_model_used": bool(model and settings.remote),
                         "note": "服务端不保存聊天；报告含来源引文，下载前请自行确认。"}
    return result


def _validate_evidence(entries, role):
    if not isinstance(entries, list) or len(entries) > 30:
        raise ValueError("报告中的证据列表无效。")
    for entry in entries:
        if (not isinstance(entry, dict) or entry.get("role") != role
                or not re.fullmatch(r"m[0-9]{6,10}", str(entry.get("message_id", "")))
                or type(entry.get("source_row")) is not int or entry["source_row"] < 1):
            raise ValueError("报告中的消息证据归属无效。请重新分析聊天。")
        _text(entry.get("quote"), "证据原话", 2000, empty=False)


def checked_report(raw):
    if not isinstance(raw, dict) or len(json.dumps(raw, ensure_ascii=False)) > 16 * 1024 * 1024:
        raise ValueError("请提供有效的本程序画像报告。")
    report = deepcopy(raw)
    for required in ("profiles", "conversation", "interaction", "semantic"):
        if not isinstance(report.get(required), dict):
            raise ValueError("画像报告缺少必要部分，请重新分析。")
    for role in ROLES:
        profile = report["profiles"].get(role)
        if not isinstance(profile, dict) or not isinstance(profile.get("preferences"), list):
            raise ValueError("画像报告缺少双方偏好，请重新分析。")
        if len(profile["preferences"]) > 5000:
            raise ValueError("偏好条目过多，请缩短分析片段。")
        for preference in profile["preferences"]:
            if (not isinstance(preference, dict) or preference.get("kind") not in PREFERENCES
                    or preference.get("level") not in {"direct", "inferred", "user_confirmed"}
                    or preference.get("status") not in {"active", "changed", "historical", "conflicted"}):
                raise ValueError("报告中有无效的偏好条目。")
            _text(preference.get("label"), "画像标签", 120, empty=False)
            for field_name in ("evidence", "counter_evidence"):
                _validate_evidence(preference.get(field_name, []), role)
                preference.setdefault(field_name, [])
            count = preference.setdefault("support_count", len(preference["evidence"]))
            if type(count) is not int or not 0 <= count <= 60_000:
                raise ValueError("报告的线索计数无效。")
            stamp = parse_timestamp(preference.get("last_seen"))
            preference["last_seen"] = stamp.isoformat() if stamp else None
        if not isinstance(profile.get("expressions"), dict):
            raise ValueError("报告缺少沟通风格部分。")
        for dimension in ("emotion", "intent", "style"):
            entries = profile["expressions"].setdefault(dimension, {})
            if not isinstance(entries, dict) or len(entries) > 100:
                raise ValueError("报告的沟通观察无效。")
            for label, entry in entries.items():
                _text(label, "沟通标签", 120, empty=False)
                if not isinstance(entry, dict) or entry.get("level") not in {"observed", "inferred"}:
                    raise ValueError("报告的沟通观察缺少依据类型。")
                _validate_evidence(entry.get("evidence", []), role)
        for field_name in ("behavior_patterns", "personality_hypotheses", "gifting_style"):
            entries = profile.setdefault(field_name, [])
            # Rule-derived entries may mirror every accepted preference,
            # including preferences subsequently added through user review.
            limit = 5000 if field_name == "gifting_style" else 100
            if not isinstance(entries, list) or len(entries) > limit:
                raise ValueError("报告中的人物归纳列表无效。")
            for entry in entries:
                if (not isinstance(entry, dict) or entry.get("source") not in {"rules", "model"}
                        or entry.get("level") not in {"observed", "inferred", "direct", "user_confirmed"}):
                    raise ValueError("报告中的人物归纳条目无效。")
                _text(entry.get("label"), "人物归纳标签", 120, empty=False)
                _validate_evidence(entry.get("evidence", []), role)
                _validate_evidence(entry.get("counter_evidence", []), role)
                if field_name == "behavior_patterns":
                    _text(entry.get("context"), "行为情境", 300, empty=False)
                    _text(entry.get("behavior"), "行为描述", 300, empty=False)
                elif field_name == "personality_hypotheses":
                    _text(entry.get("description"), "倾向描述", 500, empty=False)
    return report


def reviewed_report(raw, edits=(), *, recipient=None):
    from .persona import enrich_report

    report = checked_report(raw)
    if recipient is not None:
        if recipient not in ROLES:
            raise ValueError("请指定收礼人。")
        report["gift_request"] = {**report.get("gift_request", {}), "recipient": recipient}
    changes = _edits(edits)
    if changes:
        # A saved recommendation belongs to its reviewed preferences. Do not
        # silently export old gift suggestions after a subsequent correction.
        report.pop("gifts", None)
    for role in ROLES:
        _review(report["profiles"][role]["preferences"], changes, role)
        if any(change["role"] == role for change in changes):
            # Do not keep model-derived interpretations after their basis was edited.
            for field_name in ("behavior_patterns", "gifting_style", "personality_hypotheses"):
                report["profiles"][role][field_name] = [x for x in report["profiles"][role].get(field_name, [])
                                                       if x.get("source") != "model"]
    return enrich_report(report)


def review_input(payload):
    return reviewed_report(payload.get("report"), payload.get("edits", []), recipient=payload.get("recipient"))


def _answer_edits(report, answers, recipient):
    """Only typed, visible questions can change a confirmed preference."""
    changes = []
    unknown = {"", "不确定", "不知道", "我不知道", "没有", "无", "还没想好", "暂时没有", "unknown", "none"}
    for question in report.get("questions", []):
        answer = answers.get(question["id"], "")
        role = question.get("role")
        if role != recipient or not answer:
            continue
        base = {"role": role, "action": "add"}
        if question.get("answer_kind") in PREFERENCES and answer.casefold() not in unknown:
            changes.append({**base, "kind": question["answer_kind"],
                            "label": _text(answer, "愿望名称", 70, empty=False)})
        label, kind = question.get("label"), question.get("preference_kind")
        if not label or kind not in PREFERENCES:
            continue
        if question["id"].startswith("confirm_") and answer in {"符合", "不符合"}:
            changes.append({**base, "action": "add" if answer == "符合" else "remove",
                            "kind": kind, "label": label})
        elif question["id"].startswith("conflict_") and answer in {"现在喜欢", "现在不喜欢"}:
            for old_kind in ("like", "want", "avoid"):
                changes.append({**base, "action": "remove", "kind": old_kind, "label": label})
            changes.append({**base, "kind": "avoid" if answer == "现在不喜欢" else "like", "label": label})
    return changes


def recommend_input(payload, settings):
    gift = payload.get("gift")
    if not isinstance(gift, dict):
        raise ValueError("请先填写送礼场合、预算和想表达的心意。")
    recipient = gift.get("recipient", "partner")
    if recipient not in ROLES:
        raise ValueError("请指定收礼人。")
    answers = gift.get("answers", {})
    if not isinstance(answers, dict) or len(answers) > 100:
        raise ValueError("追问答案格式无效。")
    answers = {_text(k, "问题编号", 160): anonymize(_text(v, "追问答案", 500)) for k, v in answers.items()}
    report = reviewed_report(payload.get("report"), payload.get("edits", []), recipient=recipient)
    question_labels = {q["id"]: q["question"] for q in report.get("questions", [])}
    for preference in report["profiles"][recipient]["preferences"]:
        if preference["kind"] == "want":
            question = ownership_question(preference["label"], recipient)
            question_labels[question["id"]] = question["question"]
    preferences = gift.get("preferences", [])
    if not isinstance(preferences, list) or len(preferences) > 50:
        raise ValueError("补充偏好须为数组，最多 50 项。")
    additions = _answer_edits(report, answers, recipient)
    additions += [{"role": recipient, "action": "add", "kind": "like",
                   "label": _text(p, "补充偏好", 70, empty=False)} for p in preferences]
    for p in report["profiles"][recipient]["preferences"]:
        if p["kind"] == "want" and answers.get(ownership_question(p["label"], recipient)["id"]) == "已经有了":
            additions.append({"role": recipient, "action": "add", "kind": "owns", "label": p["label"]})
    if additions:
        report = reviewed_report(report, additions)
    deliver_by = gift.get("deliver_by") or None
    if deliver_by:
        try:
            deliver_by = date.fromisoformat(_text(deliver_by, "最晚送达日", 10))
        except ValueError:
            raise ValueError("最晚送达日期请使用 YYYY-MM-DD。") from None
        if deliver_by < datetime.now(CHINA_TIME).date():
            raise ValueError("最晚送达日期已经过去，请重新选择。")
    request = GiftRequest(
        _text(gift.get("occasion") or answers.get("occasion_self", ""), "送礼场合", 50, empty=False), gift.get("budget"),
        deliver_by=deliver_by, style=_text(gift.get("style", ""), "送礼方式", 70),
        intent=_text(gift.get("intent") or answers.get("intent_self", ""), "送礼心意", 100), exclude=gift.get("exclude", []),
    )
    catalog = parse_catalog(payload["catalog"]) if "catalog" in payload else settings.catalog
    result = recommend_for_report(report, request, catalog, recipient=recipient, answers=answers)
    report["gifts"] = result
    report["gift_request"] = {"occasion": request.occasion, "budget_cny": str(request.budget),
                              "recipient": recipient, "intent": request.intent, "style": request.style,
                              "deliver_by": str(deliver_by) if deliver_by else None,
                              "additional_preferences": preferences, "answers": answers,
                              "answer_questions": {id: question_labels.get(id, id) for id in answers}}
    from .persona import enrich_report
    enrich_report(report)
    return {"report": report, "gifts": result}


def export_input(payload):
    report = reviewed_report(payload.get("report"), payload.get("edits", []))
    output_format = payload.get("format", "markdown")
    if output_format == "json":
        content = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
        return {"filename": "gift-profile.json", "content": content, "mime": "application/json"}
    if output_format == "markdown":
        return {"filename": "gift-profile.md", "content": to_markdown(report), "mime": "text/markdown"}
    raise ValueError("报告格式请选择 markdown 或 json。")
