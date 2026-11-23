"""Normalize one exported conversation without accessing the WeChat client."""

import csv
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
from io import StringIO
import json
from pathlib import Path
import re
import unicodedata


CHINA_TIME = timezone(timedelta(hours=8))
MAX_INPUT_BYTES = 64 * 1024 * 1024
MAX_MESSAGES = 60_000
MAX_MESSAGE_CHARS = 256_000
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

SENDER_KEYS = ("senderName", "sender", "sender_name", "发送者", "发言人", "昵称", "name", "senderWxid", "senderUsername")
CONTENT_KEYS = ("content", "text", "message", "内容", "正文", "消息内容")
TIME_KEYS = ("createTime", "timestamp", "time", "formattedTime", "datetime", "时间（北京时间）", "时间", "日期时间")
DIRECTION_KEYS = ("isSelf", "isSend", "is_self", "is_send", "是否本人")
SESSION_KEYS = ("talker", "session", "会话")


def _first(row: dict, keys: tuple[str, ...], default=None):
    """Recognize documented field aliases without interpreting message contents."""
    lookup = {str(key).strip().casefold(): value for key, value in row.items()}
    for key in keys:
        value = lookup.get(key.casefold())
        if value is not None and value != "":
            return value
    return default


def _direction(row: dict) -> bool | None:
    lookup = {str(key).strip().casefold(): value for key, value in row.items()}
    values = [lookup[key.casefold()] for key in DIRECTION_KEYS if key.casefold() in lookup]
    if "role" in lookup and lookup["role"] in ROLES:
        values.append(lookup["role"] == "self")
    if not values:
        return None
    flags = [_flag(value) for value in values]
    if any(value is None for value in flags) or len(set(flags)) != 1:
        raise ValueError("聊天包含无法识别或互相矛盾的发送方向。")
    return flags[0]


@dataclass(frozen=True, slots=True)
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


@dataclass(frozen=True, slots=True)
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


@dataclass(frozen=True, slots=True)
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
    try:
        dialect = csv.Sniffer().sniff(text[:8192], delimiters=",\t;")
    except csv.Error:
        dialect = csv.excel
    reader = csv.reader(StringIO(text, newline=""), dialect=dialect, strict=True)
    columns = [column.strip().lstrip("\ufeff") for column in next(reader, [])]
    headers = {column.casefold() for column in columns}
    if len(headers) != len(columns):
        raise ValueError("CSV 表头有重复列，请先整理表头。")
    if not (headers & {key.casefold() for key in SENDER_KEYS}
            and headers & {key.casefold() for key in CONTENT_KEYS}):
        raise ValueError("CSV 需要发送者（sender / 发送者）与正文（text / content / 内容）列。")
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
        sessions.add(_string(_first(row, SESSION_KEYS)))
        if _group(row) or _first(row, ("类型",)) in ("群聊", "group"):
            raise ValueError("只支持双人私聊，请按会话重新导出。")
        kind = _first(row, ("消息类型", "typeName", "type", "类型"))
        # Some WeTrace exports have a conversation-type column but no message type.
        if kind in ("私聊", "private"):
            kind = None
        body = _body(_first(row, CONTENT_KEYS)) if kind in TEXT_TYPES else ""
        own = _direction(row) if body else None
        records.append(Record(
            start, _string(_first(row, SENDER_KEYS)), body,
            _first(row, TIME_KEYS), own,
        ))
        if len(records) > MAX_MESSAGES:
            raise ValueError("聊天超过 60,000 条，请缩短导出日期。")
    _one_session(sessions)
    return records


def _json_records(document: object) -> tuple[list[Record], set[str]]:
    meta = document if isinstance(document, dict) else {}
    session = meta.get("session")
    if _group(meta) or (isinstance(session, dict) and _group(session)):
        raise ValueError("只支持双人私聊，请按会话重新导出。")
    rows = document if isinstance(document, list) else meta.get("messages", meta.get("data"))
    if isinstance(rows, dict):
        rows = rows.get("messages")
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
        sessions.add(_string(_first(row, SESSION_KEYS)))
        if _first(row, ("类型",)) in ("群聊", "group"):
            raise ValueError("只支持双人私聊，请按会话重新导出。")
        kind = _first(row, ("type", "typeName", "消息类型"))
        body = _body(_first(row, CONTENT_KEYS)) if kind in TEXT_TYPES else ""
        own = _direction(row) if body else None
        names = tuple(filter(None, (_string(row.get(key)) for key in
                                    SENDER_KEYS)))
        identities.update(names)
        sender = _string(_first(row, SENDER_KEYS))
        stamp = next((parsed for key in TIME_KEYS
                      if (parsed := parse_timestamp(_first(row, (key,)))) is not None), None)
        records.append(Record(number, sender, body, stamp, own))
    _one_session(sessions)
    return records, identities | sessions


_HTML_IGNORED = {"script", "style", "head", "noscript", "template", "iframe", "object", "svg"}
_HTML_VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}
_HTML_MESSAGES = {"message", "msg", "chat-message", "chat-item", "message-item", "chatmsg"}
_HTML_SENDERS = {"sender", "sender-name", "sendername", "nickname", "username", "author", "name"}
_HTML_CONTENTS = {"content", "text", "message-content", "message-text", "msg-content", "msg-text", "bubble"}
_HTML_TIMES = {"time", "timestamp", "datetime", "message-time", "msg-time"}


@dataclass
class _HTMLNode:
    tag: str
    attrs: dict = field(default_factory=dict)
    children: list = field(default_factory=list)


class _ChatHTMLParser(HTMLParser):
    """Parse only markup into text nodes; never execute scripts or fetch any URL."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = _HTMLNode("root")
        self.stack = [self.root]
        self.node_count = 0

    def handle_starttag(self, tag, attrs):
        self.node_count += 1
        if self.node_count > 250_000 or len(self.stack) > 160:
            raise ValueError("HTML 结构过大或嵌套过深，请分段导出。")
        node = _HTMLNode(tag, dict(attrs))
        self.stack[-1].children.append(node)
        if tag not in _HTML_VOID:
            self.stack.append(node)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in _HTML_VOID:
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        for index in range(len(self.stack) - 1, 0, -1):
            if self.stack[index].tag == tag:
                del self.stack[index:]
                break

    def handle_data(self, data):
        # Ignored elements are excluded at traversal, including nested descendants.
        self.stack[-1].children.append(data)


def _classes(node: _HTMLNode) -> set[str]:
    return set((node.attrs.get("class") or "").casefold().split())


def _node_text(node: _HTMLNode, omit: set[str] | None = None) -> str:
    if node.tag in _HTML_IGNORED or (omit and _classes(node) & omit):
        return ""
    if node.tag == "br":
        return "\n"
    return "".join(child if isinstance(child, str) else _node_text(child, omit)
                   for child in node.children)


def _nodes(node: _HTMLNode):
    for child in node.children:
        if isinstance(child, _HTMLNode) and child.tag not in _HTML_IGNORED:
            yield child
            yield from _nodes(child)


def _html_field(node: _HTMLNode, classes: set[str]) -> str | None:
    for child in _nodes(node):
        if _classes(child) & classes or (classes == _HTML_TIMES and child.tag == "time"):
            return (child.attrs.get("datetime") if child.tag == "time" else None) or _node_text(child).strip()
    return None


def _html_table(node: _HTMLNode) -> list[dict]:
    rows = [child for child in _nodes(node) if child.tag == "tr"]
    headers = None
    result = []
    for row in rows:
        cells = [child for child in row.children if isinstance(child, _HTMLNode) and child.tag in {"td", "th"}]
        values = [_node_text(cell).strip() for cell in cells]
        if not values:
            continue
        if headers is None:
            normalized = {value.casefold() for value in values}
            if not (normalized & {key.casefold() for key in SENDER_KEYS}
                    and normalized & {key.casefold() for key in CONTENT_KEYS}):
                continue
            if len(normalized) != len(values):
                raise ValueError("HTML 聊天表格有重复表头。")
            headers = values
            continue
        if len(values) != len(headers):
            raise ValueError("HTML 聊天表格中有一行的列数与表头不符。")
        result.append(dict(zip(headers, values)))
    return result


def _html_records(text: str) -> list[Record]:
    """Read a documented HTML subset, not arbitrary WeChat export scripts.

    Supported: elements with data-sender (+ data-timestamp/data-content),
    message/msg/chat-message/message-item/chat-item wrappers containing sender,
    content and optional time classes, and tables with sender/content headers.
    HTML ``source_row`` is the 1-based message-element ordinal, so minified HTML
    keeps unique references. It is not a physical source line number.
    """
    parser = _ChatHTMLParser()
    try:
        parser.feed(text)
        parser.close()
    except (RecursionError, AssertionError) as exc:
        raise ValueError("HTML 结构无效，请使用聊天文本或结构化 HTML。") from exc
    rows = []

    def collect(node):
        if node.tag in _HTML_IGNORED:
            return
        if node.tag == "table":
            table = _html_table(node)
            if table:
                rows.extend(table)
                return
        attrs = node.attrs
        if "data-sender" in attrs or _classes(node) & _HTML_MESSAGES:
            sender = attrs.get("data-sender") or _html_field(node, _HTML_SENDERS)
            body = attrs.get("data-content")
            if body is None:
                body = _html_field(node, _HTML_CONTENTS)
            if body is None and "data-sender" in attrs:
                body = _node_text(node, _HTML_SENDERS | _HTML_TIMES).strip()
            if body is not None:
                row = {"sender": sender, "content": body,
                       "timestamp": attrs.get("data-timestamp") or attrs.get("data-time") or _html_field(node, _HTML_TIMES)}
                for attr, key in (("data-is-self", "isSelf"), ("data-is-send", "isSend"),
                                  ("data-session", "session"), ("data-type", "type")):
                    if attr in attrs:
                        row[key] = attrs[attr]
                rows.append(row)
                return
        for child in node.children:
            if isinstance(child, _HTMLNode):
                collect(child)

    collect(parser.root)
    if not rows:
        raise ValueError("未识别到 HTML 聊天消息。请使用含 data-sender 的消息元素、sender/content 类消息块，或含发送者与内容表头的表格；脚本内聊天数据请另导出为 JSON。")
    records, _ = _json_records(rows)
    return records


def _structured(document: dict, names: tuple[str, ...]) -> Conversation:
    rows = document.get("messages")
    if document.get("version") != 1 or not isinstance(rows, list) or not 0 < len(rows) <= MAX_MESSAGES:
        raise ValueError("结构化聊天文件的版本或消息列表无效。")
    messages = {}
    text_bytes = 0
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("结构化聊天中有无效消息。")
        raw_text = row.get("text")
        if not isinstance(raw_text, str):
            raise ValueError("结构化聊天中有无效的消息。")
        if len(raw_text) > MAX_MESSAGE_CHARS:
            raise ValueError("单条消息超过 256,000 字符，请拆分长文后重新导入。")
        text_bytes += len(raw_text.encode("utf-8", errors="replace"))
        if text_bytes > MAX_INPUT_BYTES:
            raise ValueError("聊天内容超过 64 MiB，请按日期拆分。")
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
    return Conversation(tuple(messages.values()), origin if origin in ("txt", "csv", "json", "html") else "json", count)


def conversation_from_document(document: dict) -> Conversation:
    """Validate normalized browser data without a JSON encode/decode round trip.

    The HTTP body has a separate size limit. Direct Python callers receive the
    same role, provenance, message-count and aggregate-text checks as imports.
    Edited text is anonymized again; this is not a trust shortcut.
    """
    if not isinstance(document, dict) or document.get("format") != FORMAT:
        raise ValueError("请先导入聊天并确认消息归属。")
    return _structured(document, ())


def _input(text: str, input_format: str) -> tuple[str, str]:
    if not isinstance(text, str) or len(text) > MAX_INPUT_BYTES or len(text.encode("utf-8", errors="replace")) > MAX_INPUT_BYTES:
        raise ValueError("聊天内容超过 64 MiB，请按日期拆分。")
    if not isinstance(input_format, str):
        raise ValueError("请选择 TXT、CSV、JSON 或 HTML。")
    input_format = input_format.lower().lstrip(".")
    if input_format == "htm":
        input_format = "html"
    if input_format not in {"txt", "csv", "json", "html"}:
        raise ValueError("请选择 TXT、CSV、JSON 或 HTML。")
    return text.lstrip("\ufeff"), input_format


def _read_records(text: str, input_format: str) -> tuple[list[Record], set[str], dict | None]:
    if input_format == "json":
        try:
            document = json.loads(text)
        except (ValueError, RecursionError) as exc:
            raise ValueError("聊天 JSON 格式无效。") from exc
        if isinstance(document, dict) and document.get("format") == FORMAT:
            return [], set(), document
        records, aliases = _json_records(document)
        return records, aliases, None
    if input_format == "csv":
        try:
            return _csv_records(text), set(), None
        except csv.Error as exc:
            raise ValueError("聊天 CSV 格式无效。") from exc
    if input_format == "html":
        return _html_records(text), set(), None
    return list(_text_records(text)), set(), None


def _record_metadata(records: list[Record]) -> tuple[list[Record], list[str], dict[str, bool]]:
    if len(records) > MAX_MESSAGES:
        raise ValueError("聊天超过 60,000 条，请缩短导出日期。")
    if any(len(record.text) > MAX_MESSAGE_CHARS for record in records):
        raise ValueError("单条消息超过 256,000 字符，请拆分长文后重新导入。")
    candidates = [record for record in records if record.text]
    names = list(dict.fromkeys(record.sender for record in candidates if record.sender))
    if len(names) > 2:
        raise ValueError("请确认是双人会话；检测到超过两位发送者。")
    directions = {}
    for record in candidates:
        if record.sender and record.own is not None:
            if record.sender in directions and directions[record.sender] != record.own:
                raise ValueError("同一发送者的发送方向互相矛盾，请检查导出文件。")
            directions[record.sender] = record.own
    # Two distinct names claiming the same direction is often a mixed export.
    if len(directions) == 2 and len(set(directions.values())) != 2:
        raise ValueError("两个发送者被标为同一方，请确认聊天身份或重新导出。")
    if not candidates:
        raise ValueError("没有可分析的聊天文本。请检查文件格式和发送者标记。")
    if any(not record.sender and record.own is None for record in candidates):
        raise ValueError("存在缺少发送者和发送方向的消息，无法确定消息归属。")
    return candidates, names, directions


def inspect_chat(text: str, input_format="txt") -> dict:
    """List possible speakers before the user confirms their identity.

    A first-listed nickname is never asserted to be the user. Suggestions are
    returned only for an explicit export direction or the literal self labels
    我 / 本人 / self. No original message body is included in this metadata.
    """
    text, input_format = _input(text, input_format)
    records, _, structured = _read_records(text, input_format)
    if structured is not None:
        chat = _structured(structured, ())
        speakers = ["我" if role == "self" else "对方" for role in ROLES
                    if any(message.role == role for message in chat.messages)]
        return {"speakers": speakers, "has_direction": True,
                "suggested_self_name": "我", "suggested_partner_name": "对方",
                "message_count": len(chat.messages),
                "warnings": ["这是已脱敏的结构化聊天，仍请核对双方角色。"]}
    candidates, speakers, directions = _record_metadata(records)
    suggested_self = next((name for name in speakers if directions.get(name) is True), None)
    if suggested_self is None:
        suggested_self = next((name for name in speakers if name in {"我", "本人", "self"}), None)
    suggested_partner = next((name for name in speakers if directions.get(name) is False), None)
    if suggested_partner is None and suggested_self is not None:
        suggested_partner = next((name for name in speakers if name != suggested_self), None)
    has_direction = all(record.own is not None or record.sender in directions for record in candidates)
    warnings = []
    if not has_direction:
        warnings.append("请确认哪位是你；昵称排列顺序不代表本人或对方。")
    if not all(parse_timestamp(record.stamp) for record in candidates):
        warnings.append("部分消息没有可识别的时间，将保留输入顺序，不推断时间先后。")
    if input_format == "html":
        warnings.append("HTML 的来源位置为消息元素序号，不是文件行号；脚本和外部资源不会加载。")
    ignored = len(records) - len(candidates)
    if ignored:
        warnings.append(f"将跳过 {ignored} 条非文本或空消息。")
    return {"speakers": speakers, "has_direction": has_direction,
            "suggested_self_name": suggested_self, "suggested_partner_name": suggested_partner,
            "message_count": len(candidates), "warnings": warnings}


def parse_chat(text: str, input_format="txt", *, self_name="我", partner_name=None) -> Conversation:
    """Convert a plain transcript, exported file, or prior normalized JSON to messages."""
    text, input_format = _input(text, input_format)
    self_name, partner_name = _string(self_name), _string(partner_name)
    records, aliases, structured = _read_records(text, input_format)
    if structured is not None:
        return _structured(structured, (self_name, partner_name))
    candidates, sender_names, directions = _record_metadata(records)
    names = set(sender_names)
    unmapped = {record.sender for record in candidates if record.own is None and record.sender not in directions}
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
            own = record.own if record.own is not None else directions.get(record.sender, record.sender == self_name)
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
        raise ValueError("聊天文件超过 64 MiB，请按日期拆分。")
    text = decode_chat_bytes(content)
    return parse_chat(text, file.suffix.lower().removeprefix("."), **names)


def decode_chat_bytes(content: bytes) -> str:
    """Decode UTF-8/BOM, or common GB18030/GBK Chinese exports, strictly.

    No replacement characters are inserted. UTF-16 and binary archives must be
    converted by the user, to avoid silently producing a corrupted transcript.
    """
    if not isinstance(content, bytes) or len(content) > MAX_INPUT_BYTES:
        raise ValueError("聊天文件超过 64 MiB，请按日期拆分。")
    if b"\x00" in content:
        raise ValueError("文件含二进制内容或使用 UTF-16；请另存为 UTF-8 或 GB18030。")
    for encoding in ("utf-8-sig", "gb18030"):
        try:
            return content.decode(encoding)
        except UnicodeError:
            continue
    raise ValueError("无法识别文件编码，请将聊天文件另存为 UTF-8 或 GB18030 后重试。")

