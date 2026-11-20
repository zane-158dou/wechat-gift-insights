"""Normalize one exported conversation without accessing the WeChat client."""

import csv
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from io import StringIO
import json
from pathlib import Path
import re
import unicodedata


CHINA_TIME = timezone(timedelta(hours=8))
MAX_INPUT_BYTES = 24 * 1024 * 1024
MAX_MESSAGES = 60_000
ROLES = ("self", "partner")
FORMAT = "wechat-gift-insights"
STAMP = r"\d{4}[-/]\d{1,2}[-/]\d{1,2}[ T]\d{1,2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?"
SENDER_TEXT = r"(?P<sender>[^:：\[\]<>]{1,48})[:：]\s*(?P<text>.*)$"
TEXT_HEADER = re.compile(SENDER_TEXT)
TIMED_HEADER = re.compile(
    rf"^(?:\[(?P<bracket>{STAMP})?\]\s*|(?P<stamp>{STAMP})\s+(?:-\s*)?)" + SENDER_TEXT
)
BLOCK_HEADER = re.compile(rf"^(?P<stamp>{STAMP})\s+(?P<sender>[^:：\[\]<>]{{1,48}})$")
NON_TEXT = re.compile(r"^\[(?:图片|视频|语音|表情包?|动画表情|文件|位置|名片|链接|系统消息|通话|已省略长数据)\]")
TEXT_TYPES = (None, "", 1, "1", "文本", "文本消息", "text")
PHONE = re.compile(r"(?<!\d)(?:\+?86[-\s]?)?1[3-9]\d(?:[- ]?\d){8}(?!\d)")
CITIZEN_ID = re.compile(r"(?<!\d)\d{17}[\dXx](?!\d)")
EMAIL = re.compile(r"[\w.+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+", re.ASCII)
URL = re.compile(r"(?i)(?<![a-z0-9_])(?:https?://|www\.)[^\s<>\u3000，。！？；、）】]+")
WECHAT_ID = re.compile(r"(?i)(?<![a-z0-9_])wxid_[a-z0-9_]+")


@dataclass(frozen=True)
class Message:
    id: str
    role: str
    text: str
    timestamp: datetime | None
    source_row: int

    def to_dict(self) -> dict:
        return {
            "id": self.id, "role": self.role, "text": self.text,
            "timestamp": self.timestamp.isoformat() if self.timestamp else None,
            "source_row": self.source_row,
        }


@dataclass(frozen=True)
class Conversation:
    messages: tuple[Message, ...]
    source_format: str
    ignored_records: int = 0

    def to_dict(self) -> dict:
        return {
            "format": FORMAT, "version": 1, "source_format": self.source_format,
            "ignored_records": self.ignored_records,
            "messages": [message.to_dict() for message in self.messages],
        }


@dataclass(frozen=True)
class Record:
    row: int
    sender: str
    text: str
    stamp: object = None
    own: bool | None = None


def parse_timestamp(value: object) -> datetime | None:
    try:
        if isinstance(value, datetime):
            return value.astimezone(CHINA_TIME) if value.tzinfo else value.replace(tzinfo=CHINA_TIME)
        if type(value) in (int, float):
            if value <= 0:
                return None
            seconds = value / 1000 if abs(value) >= 10**12 else value
            return datetime.fromtimestamp(seconds, CHINA_TIME)
        if not isinstance(value, str) or not value.strip():
            return None
        stamp = value.strip().replace("/", "-").removesuffix("Z")
        if value.strip().endswith("Z"):
            stamp += "+00:00"
        parsed = datetime.fromisoformat(stamp)
        return parsed.astimezone(CHINA_TIME) if parsed.tzinfo else parsed.replace(tzinfo=CHINA_TIME)
    except (ValueError, OverflowError, OSError):
        return None


def anonymize(text: str, names=()) -> str:
    text = "".join(c for c in text if c in "\n\t" or unicodedata.category(c) not in {"Cc", "Cf", "Cs"})
    for pattern, placeholder in (
        (URL, "[网址]"), (EMAIL, "[邮箱]"), (CITIZEN_ID, "[证件号]"),
        (PHONE, "[手机号]"), (WECHAT_ID, "[微信号]"),
    ):
        text = pattern.sub(placeholder, text)
    for name in sorted(set(names) - {"", "我", "本人", "对方"}, key=lambda name: (-len(name), name)):
        if name.isascii():
            text = re.sub(r"(?<![A-Za-z0-9_])" + re.escape(name) + r"(?![A-Za-z0-9_])", "[昵称]", text)
        else:
            text = text.replace(name, "[昵称]")
    return text.strip()


def _body(value: object) -> str:
    if not isinstance(value, str):
        return ""
    text = re.split(r"(?m)^\s*↪", value, maxsplit=1)[0].strip()
    return "" if NON_TEXT.match(text) else text


def _string(value: object) -> str:
    return value.strip() if isinstance(value, str) else ""


def _flag(value: object) -> bool | None:
    if type(value) in (bool, int, str) and value in (True, 1, "1", "true", "是", "True"):
        return True
    if type(value) in (bool, int, str) and value in (False, 0, "0", "false", "否", "False"):
        return False
    return None


def _group(row: dict) -> bool:
    return (_flag(row.get("isChatRoom")) is True
            or row.get("type") in ("group", "群聊")
            or any(_string(row.get(key)).endswith("@chatroom")
                   for key in ("talker", "session", "username", "senderUsername")))


def _one_session(sessions: set[str]) -> None:
    if any(session.endswith("@chatroom") for session in sessions) or len(sessions - {""}) > 1:
        raise ValueError("请选择同一个私聊会话，分别导入不同的聊天。")


def _text_records(text: str):
    timed = False
    sender = stamp = None
    start = 0
    parts: list[str] = []
    for row, line in enumerate(text.splitlines(), 1):
        clean = line.strip()
        if re.fullmatch(r"#\s*类型\s*[:：]\s*群聊", clean):
            raise ValueError("只支持双人私聊，请按会话重新导出。")
        header = None
        if not clean.startswith(("#", "↪", ">", "https://", "http://")):
            header = TIMED_HEADER.fullmatch(clean) or BLOCK_HEADER.fullmatch(clean)
            if header:
                timed = True
            elif not timed:
                header = TEXT_HEADER.fullmatch(clean)
        if header:
            if sender:
                yield Record(start, sender, _body("\n".join(parts)), stamp)
            fields = header.groupdict()
            sender = fields["sender"].strip()
            stamp = fields.get("bracket") or fields.get("stamp")
            start, parts = row, [fields.get("text", "")]
        elif sender:
            parts.append(line)
    if sender:
        yield Record(start, sender, _body("\n".join(parts)), stamp)


def _csv_records(text: str) -> list[Record]:
    reader = csv.reader(StringIO(text, newline=""), strict=True)
    columns = next(reader, [])
    headers = set(columns)
    if not {"发送者", "内容"} <= headers:
        raise ValueError("CSV 需要 WeTrace 导出的发送者与内容列。")
    records = []
    sessions = set()
    while True:
        start = reader.line_num + 1
        cells = next(reader, None)
        if cells is None:
            break
        if not cells:
            continue
        if len(cells) != len(columns):
            raise ValueError("CSV 有一行的列数与表头不符。")
        row = dict(zip(columns, cells))
        sessions.add(_string(row.get("会话")))
        if row.get("类型") in ("群聊", "group"):
            raise ValueError("只支持双人私聊，请按会话重新导出。")
        kind = row.get("消息类型") if "消息类型" in headers else row.get("类型")
        own = _flag(row.get("是否本人"))
        if "是否本人" in headers and own is None:
            raise ValueError("CSV 包含无法识别的是否本人标记。")
        records.append(Record(
            start, _string(row.get("发送者")),
            _body(row.get("内容")) if kind in TEXT_TYPES else "",
            row.get("时间（北京时间）") or row.get("时间"), own,
        ))
    _one_session(sessions)
    return records


def _json_records(document: object) -> tuple[list[Record], set[str]]:
    meta = document if isinstance(document, dict) else {}
    session = meta.get("session")
    if _group(meta) or (isinstance(session, dict) and _group(session)):
        raise ValueError("只支持双人私聊，请按会话重新导出。")
    rows = document if isinstance(document, list) else meta.get("messages", meta.get("data"))
    if not isinstance(rows, list) or len(rows) > MAX_MESSAGES:
        raise ValueError("请选择单个 WeTrace / WeFlow 会话 JSON，或缩短导出日期。")
    records = []
    sessions = set()
    identities = {_string(meta.get(key)) for key in ("username", "displayName", "nickname")}
    if isinstance(session, dict):
        identities.update(_string(session.get(key)) for key in ("username", "wxid", "displayName", "nickname"))
    for number, row in enumerate(rows, 1):
        if not isinstance(row, dict):
            raise ValueError("聊天 JSON 中有无效消息。")
        if _group(row):
            raise ValueError("只支持双人私聊，请按会话重新导出。")
        sessions.add(_string(row.get("talker")) or _string(row.get("session")))
        body = _body(row.get("content")) if row.get("type", row.get("typeName")) in TEXT_TYPES else ""
        own = _flag(row.get("isSelf", row.get("isSend")))
        if body and ("isSelf" in row or "isSend" in row) and own is None:
            raise ValueError("聊天 JSON 中有无法识别的发送方向。")
        names = tuple(filter(None, (_string(row.get(key)) for key in
                                    ("senderName", "sender", "senderWxid", "senderUsername"))))
        identities.update(names)
        sender = names[0] if names else ""
        stamp = next((parsed for key in ("createTime", "time", "formattedTime", "datetime")
                      if (parsed := parse_timestamp(row.get(key))) is not None), None)
        records.append(Record(number, sender, body, stamp, own))
    _one_session(sessions)
    return records, identities | sessions


def _structured(document: dict, names: tuple[str, ...]) -> Conversation:
    rows = document.get("messages")
    if document.get("version") != 1 or not isinstance(rows, list) or not 0 < len(rows) <= MAX_MESSAGES:
        raise ValueError("结构化聊天文件的版本或消息列表无效。")
    messages = {}
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("结构化聊天中有无效消息。")
        source = row.get("source_row")
        if type(source) is not int or not 0 < source <= MAX_INPUT_BYTES:
            raise ValueError("结构化聊天中有无效来源位置。")
        id = f"m{source:06d}"
        role, text = row.get("role"), anonymize(_body(row.get("text")), names)
        if row.get("id") != id or id in messages or role not in ROLES or not text:
            raise ValueError("结构化聊天中有重复或无效的消息。")
        messages[id] = Message(id, role, text, parse_timestamp(row.get("timestamp")), source)
    raw_count = document.get("ignored_records")
    count = raw_count if type(raw_count) is int and 0 <= raw_count <= MAX_MESSAGES else 0
    origin = document.get("source_format")
    return Conversation(tuple(messages.values()), origin if origin in ("txt", "csv", "json") else "json", count)


def parse_chat(text: str, input_format="txt", *, self_name="我", partner_name=None) -> Conversation:
    """Convert a plain transcript, exported file, or prior normalized JSON to messages."""
    if not isinstance(text, str) or len(text) > MAX_INPUT_BYTES:
        raise ValueError("聊天内容过大，请按日期拆分。")
    text = text.lstrip("\ufeff")
    self_name, partner_name = _string(self_name), _string(partner_name)
    aliases = set()
    if input_format == "json":
        try:
            document = json.loads(text)
        except (ValueError, RecursionError) as exc:
            raise ValueError("聊天 JSON 格式无效。") from exc
        if isinstance(document, dict) and document.get("format") == FORMAT:
            return _structured(document, (self_name, partner_name))
        records, aliases = _json_records(document)
    elif input_format == "csv":
        try:
            records = _csv_records(text)
        except csv.Error as exc:
            raise ValueError("聊天 CSV 格式无效。") from exc
    elif input_format == "txt":
        records = list(_text_records(text))
    else:
        raise ValueError("请选择 TXT、CSV 或 JSON。")
    if len(records) > MAX_MESSAGES:
        raise ValueError("聊天超过 60,000 条，请缩短导出日期。")
    candidates = [record for record in records if record.text]
    names = {record.sender for record in candidates if record.sender}
    unmapped = {record.sender for record in candidates if record.own is None}
    if not self_name or self_name == partner_name or len(names) > 2:
        raise ValueError("请确认是双人会话，并指定两位不同的发送者。")
    if not partner_name and "" not in unmapped and self_name in names:
        partner_name = next(iter(unmapped - {self_name}), "")
    if unmapped - ({self_name, partner_name} - {""}):
        raise ValueError("无法确定消息归属。请用 --self-name 和 --partner-name 指定原文昵称。")
    hidden_names = names | aliases | {self_name, partner_name}
    messages = []
    for record in candidates:
        clean = anonymize(record.text, hidden_names)
        if clean:
            own = record.own if record.own is not None else record.sender == self_name
            messages.append(Message(
                f"m{record.row:06d}", "self" if own else "partner",
                clean, parse_timestamp(record.stamp), record.row,
            ))
    if not messages:
        raise ValueError("没有可分析的聊天文本。请检查文件格式和发送者标记。")
    if all(message.timestamp is not None for message in messages):
        messages.sort(key=lambda message: (message.timestamp, message.source_row))
    return Conversation(tuple(messages), input_format, len(records) - len(messages))


def load_chat(path: str | Path, **names) -> Conversation:
    file = Path(path)
    with file.open("rb") as stream:
        content = stream.read(MAX_INPUT_BYTES + 1)
    if len(content) > MAX_INPUT_BYTES:
        raise ValueError("聊天文件超过 24 MiB，请按日期拆分。")
    try:
        text = content.decode("utf-8-sig")
    except UnicodeError as exc:
        raise ValueError("请将聊天文件另存为 UTF-8 后重试。") from exc
    return parse_chat(text, file.suffix.lower().removeprefix("."), **names)
