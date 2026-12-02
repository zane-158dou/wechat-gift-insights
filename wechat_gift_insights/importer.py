"""Normalize one exported conversation without accessing the WeChat client."""

import csv
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
from io import StringIO
import json
from pathlib import Path
import re
import struct
import unicodedata
import zipfile
from .evidence_integrity import check_manifest, identifier, is_system, resolve_rows


CHINA_TIME = timezone(timedelta(hours=8))
MAX_INPUT_BYTES = 64 * 1024 * 1024
MAX_MESSAGES = 60_000
MAX_MESSAGE_CHARS = 256_000
MAX_ZIP_BYTES = 512 * 1024 * 1024
MAX_ZIP_CHAT_BYTES = 32 * 1024 * 1024
ROLES = ("self", "partner")
FORMAT = "wechat-gift-insights"
STAMP = r"\d{4}[-/]\d{1,2}[-/]\d{1,2}[ T]\d{1,2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?"
SENDER_TEXT = r"(?P<sender>[^:：\[\]<>]{1,48})[:：]\s*(?P<text>.*)$"
TEXT_HEADER = re.compile(SENDER_TEXT)
UNPADDED = re.compile(r"^(\d{4})-(\d{1,2})-(\d{1,2})(?:([ T])(\d{1,2}):)?")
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
SESSION_KEYS = ('talker', 'session', 'conversation_id', 'conversationId', '会话')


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
    evidence_kind: str = 'text'
    native_message_id: str = ''

    def to_dict(self) -> dict:
        return {
            "id": self.id, "role": self.role, "text": self.text,
            "timestamp": self.timestamp.isoformat() if self.timestamp else None,
            "source_row": self.source_row,
            **({'evidence_kind': self.evidence_kind} if self.evidence_kind != 'text' else {}),
            **({'native_message_id': self.native_message_id} if self.native_message_id else {}),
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
            'message_count': len(self.messages),
            "messages": [message.to_dict() for message in self.messages],
        }


@dataclass(frozen=True, slots=True)
class Record:
    row: int
    sender: str
    text: str
    stamp: object = None
    own: bool | None = None
    export_kind: str = ""
    # Untimed "name: text" lines folded into this timed message as continuation.
    folded_headers: tuple[str, ...] = ()
    evidence_kind: str = 'text'
    native_message_id: str = ''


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
        # Chat exports often omit zero padding (2026-11-3 9:05); fromisoformat does not.
        stamp = UNPADDED.sub(lambda m: f"{m[1]}-{int(m[2]):02d}-{int(m[3]):02d}"
                             + (f"{m[4]}{int(m[5]):02d}:" if m[5] else ""), stamp, count=1)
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
    return (any(_flag(row.get(k)) is True for k in ('isChatRoom', 'isGroup', 'is_group'))
            or row.get('conversation_type') in ('group', '群聊')
            or _string(row.get('conversation_id')).endswith('@chatroom')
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
    folded: list[str] = []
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
                yield Record(start, sender, _body("\n".join(parts)), stamp, folded_headers=tuple(folded))
            fields = header.groupdict()
            sender = fields["sender"].strip()
            stamp = fields.get("bracket") or fields.get("stamp")
            start, parts, folded = row, [fields.get("text", "")], []
        elif sender:
            parts.append(line)
            if timed and (plain := TEXT_HEADER.fullmatch(clean)):
                folded.append(plain["sender"].strip())
    if sender:
        yield Record(start, sender, _body("\n".join(parts)), stamp, folded_headers=tuple(folded))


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
    raw_rows = []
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
        raw_rows.append(row)
        sessions.add(_string(_first(row, SESSION_KEYS)))
        if _group(row) or _first(row, ("类型",)) in ("群聊", "group"):
            raise ValueError("只支持双人私聊，请按会话重新导出。")
        kind = _first(row, ("消息类型", "typeName", "type", "类型"))
        # Some WeTrace exports have a conversation-type column but no message type.
        if kind in ("私聊", "private"):
            kind = None
        body = _body(_first(row, CONTENT_KEYS)) if kind in TEXT_TYPES and not is_system(row) else ''
        own = None  # Resolved across all rows after reading the file.
        records.append(Record(
            start, _string(_first(row, SENDER_KEYS)), body,
            _first(row, TIME_KEYS), own,
        ))
        if len(records) > MAX_MESSAGES:
            raise ValueError("聊天超过 60,000 条，请缩短导出日期。")
    _one_session(sessions)
    return [replace(record, sender=label, own=flag) for record, (label, flag) in
            zip(records, resolve_rows(raw_rows, _direction))]


def _is_wetrace(document: object) -> bool:
    return (isinstance(document, dict) and isinstance(document.get("messages"), list)
            and type(document.get("messageCount")) is int
            and isinstance(document.get("exportedAt"), str)
            and bool(document["messages"]) and isinstance(document["messages"][0], dict)
            and isinstance(document["messages"][0].get("typeName"), str)
            and "senderName" in document["messages"][0])


def _wetrace_records(document: dict) -> tuple[list[Record], set[str]]:
    rows = document["messages"]
    if document["messageCount"] != len(rows):
        raise ValueError("Wetrace 导出消息数量与清单不一致，请重新导出完整 JSON。")
    if len(rows) > MAX_MESSAGES:
        raise ValueError("聊天超过 60,000 条，请缩短导出日期。")
    if _group(document) or re.search(r"group|chatroom|群聊", str(document.get("type", "")), re.I):
        raise ValueError("只支持双人私聊，请按会话重新导出。")
    records, names, sessions = [], set(), set()
    check_manifest(document, len(rows))
    speakers = resolve_rows(rows, _direction, legacy_wetrace=True)
    for number, row in enumerate(rows, 1):
        if not isinstance(row, dict):
            raise ValueError("Wetrace 消息内容无效。")
        if _group(row):
            raise ValueError("只支持双人私聊，请按会话重新导出。")
        sessions.add(_string(_first(row, SESSION_KEYS)))
        sender, own = speakers[number - 1]
        names.add(_string(row.get('senderName')))
        extra = row.get("extra") if isinstance(row.get("extra"), dict) else {}
        kind, value = row.get("typeName"), ""
        if sender and sender != "未知":
            names.add(sender)
            if kind == "text":
                value = row.get("content")
            elif kind == "type_244813135921":
                value = extra.get("replyText")
            elif kind == "voice":
                value = extra.get("transcription")
        else:
            sender = ""
        # Several Wetrace exports mark BOTH senders isSelf=false. Require the
        # user's explicit name mapping; never infer ownership from file order.
        stamp = row.get("createTime") or row.get("datetime")
        records.append(Record(number, sender, _body(value), stamp, own, 'wetrace',
                              evidence_kind='voice_transcript' if kind == 'voice' else 'text',
                              native_message_id=identifier(row, ('serverId', 'native_message_id'))))
    _one_session(sessions)
    return records, names


def _json_records(document: object) -> tuple[list[Record], set[str]]:
    if _is_wetrace(document):
        return _wetrace_records(document)
    meta = document if isinstance(document, dict) else {}
    session = meta.get("session")
    if any(_group(obj) for obj in (meta, session, meta.get('conversation'), meta.get('data')) if isinstance(obj, dict)):
        raise ValueError("只支持双人私聊，请按会话重新导出。")
    rows = document if isinstance(document, list) else meta.get("messages", meta.get("data"))
    if isinstance(rows, dict):
        if isinstance(rows.get('messages'), list):
            check_manifest(rows, len(rows['messages']))
        rows = rows.get("messages")
    if not isinstance(rows, list) or len(rows) > MAX_MESSAGES:
        raise ValueError("请选择单个 WeTrace / WeFlow 会话 JSON，或缩短导出日期。")
    records = []
    sessions = set()
    check_manifest(meta, len(rows))
    speakers = resolve_rows(rows, _direction)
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
        kind = _first(row, ('message_type', 'type', 'typeName', '消息类型'))
        body = _body(_first(row, CONTENT_KEYS)) if kind in TEXT_TYPES and not is_system(row) else ''
        sender, own = speakers[number - 1]
        names = tuple(filter(None, (_string(row.get(key)) for key in
                                    SENDER_KEYS)))
        identities.update(names)
        stamp = next((parsed for key in TIME_KEYS
                      if (parsed := parse_timestamp(_first(row, (key,)))) is not None), None)
        records.append(Record(number, sender, body, stamp, own,
                              native_message_id=identifier(row, ('native_message_id', 'serverId'))))
    _one_session(sessions)
    return records, identities | sessions


_HTML_IGNORED = {'script','style','head','noscript','template','iframe','object','svg','blockquote'}
_HTML_QUOTES = {'quote-block','quote-content','quoted-content'}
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
    if node.tag in _HTML_IGNORED or _classes(node) & _HTML_QUOTES or (omit and _classes(node) & omit):
        return ""
    if node.tag == "br":
        return "\n"
    return "".join(child if isinstance(child, str) else _node_text(child, omit)
                   for child in node.children)


def _nodes(node: _HTMLNode):
    for child in node.children:
        if isinstance(child, _HTMLNode) and child.tag not in _HTML_IGNORED and not _classes(child) & _HTML_QUOTES:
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


def _weiji_nodes(source: str, start_row: int = 0) -> list[Record]:
    parser = _ChatHTMLParser()
    parser.feed(source)
    parser.close()
    if len(parser.stack) != 1:
        raise ValueError("微迹 HTML 消息结构不完整，请重新导出完整文件。")
    quotes = {"quote-block", "quote-content"}
    result = []

    def visible_nodes(node):
        for child in node.children:
            if (isinstance(child, _HTMLNode) and child.tag not in _HTML_IGNORED
                    and not _classes(child) & quotes):
                yield child
                yield from visible_nodes(child)

    def collect(node):
        if node.tag in _HTML_IGNORED or _classes(node) & quotes:
            return
        if node.tag == "div" and "msg" in _classes(node):
            children = list(visible_nodes(node))
            if any(child.tag == "div" and "msg" in _classes(child) for child in children):
                raise ValueError("微迹 HTML 消息发生异常嵌套。")
            metas = [child for child in children if "meta" in _classes(child)]
            bubbles = [child for child in children if "bubble" in _classes(child)]
            if len(metas) != 1 or len(bubbles) > 1:
                raise ValueError("微迹导出缺少明确的时间与发言人信息。")
            meta = _node_text(metas[0], quotes).strip()
            match = re.fullmatch(r"(\d{4}-\d\d-\d\d\s+\d\d:\d\d:\d\d)(?:\s*[|｜]\s*(.*))?", meta)
            if not match:
                raise ValueError("微迹导出缺少可识别的时间与发言人信息。")
            sender = (match[2] or "").strip()
            unsupported = any(_classes(child) & {"bubble-media", "bubble-file", "bubble-voip", "media-tag", "note-text"}
                              for child in children)
            voices = [child for child in children if "voice-text" in _classes(child)]
            content = _node_text(voices[0], quotes) if len(voices) == 1 else _node_text(bubbles[0], quotes) if bubbles else ""
            if len(content) > MAX_MESSAGE_CHARS:
                raise ValueError("单条消息超过 256,000 字符，请拆分后导入。")
            text = "" if not sender or sender == "未知" or "system" in _classes(node) or unsupported else _body(content)
            result.append(Record(start_row + len(result) + 1, sender, text, match[1], None, 'weiji',
                                 evidence_kind='voice_transcript' if voices else 'text'))
            if start_row + len(result) > MAX_MESSAGES:
                raise ValueError("聊天超过 60,000 条，请缩短导出日期。")
            return
        for child in node.children:
            if isinstance(child, _HTMLNode):
                collect(child)

    collect(parser.root)
    return result


def _weiji_html_records(text: str) -> list[Record]:
    main = re.search(r'''<main\b(?=[^>]*\bid\s*=\s*["']chatMessages["'])[^>]*>''', text, re.I)
    if not main:
        raise ValueError("微迹导出缺少 chatMessages 节点。")
    closing = re.search(r"</main\s*>", text[main.end():], re.I)
    if not closing:
        raise ValueError("微迹导出未正确关闭消息区域。")
    end = main.end() + closing.start()
    result = _weiji_nodes(text[main.end():end])
    # Read a known JSON literal only. HTML scripts are never executed.
    pending_match = re.search(r"\bconst\s+pending\s*=\s*", text[end:])
    if not pending_match:
        raise ValueError("微迹导出中的后续消息数组不可识别，请重新导出完整文件。")
    try:
        pending, _ = json.JSONDecoder().raw_decode(text, end + pending_match.end())
    except (ValueError, RecursionError) as exc:
        raise ValueError("微迹导出中的后续消息数据格式不正确。") from exc
    if not isinstance(pending, list) or len(pending) + len(result) > MAX_MESSAGES:
        raise ValueError("微迹后续消息数量不符合限制，请按日期拆分。")
    for fragment in pending:
        if not isinstance(fragment, str) or len(fragment) > MAX_MESSAGE_CHARS + 4096:
            raise ValueError("微迹后续消息内容不符合限制。")
        chunk = _weiji_nodes(fragment, len(result))
        if len(chunk) != 1:
            raise ValueError("微迹后续消息数量不一致，可能存在截断。")
        result.extend(chunk)
    declared = re.search(r"<p\b[^>]*>\s*私聊\s*[|｜]\s*(\d+)\s*条消息\s*</p\s*>", text[:main.start()], re.I)
    if declared and int(declared[1]) != len(result):
        raise ValueError("微迹导出标称数量与实际消息数量不一致，已停止分析，避免遗漏。")
    return result


def _html_records(text: str) -> list[Record]:
    """Read a documented HTML subset, not arbitrary WeChat export scripts.

    Supported: elements with data-sender (+ data-timestamp/data-content),
    message/msg/chat-message/message-item/chat-item wrappers containing sender,
    content and optional time classes, and tables with sender/content headers.
    HTML ``source_row`` is the 1-based message-element ordinal, so minified HTML
    keeps unique references. It is not a physical source line number.
    """
    if re.search(r"<title\b[^>]*>[^<]{0,256}微迹导出\s*</title\s*>", text[:4096], re.I):
        return _weiji_html_records(text)
    parser = _ChatHTMLParser()
    try:
        parser.feed(text)
        parser.close()
        if len(parser.stack) != 1:
            raise ValueError('HTML 结构未闭合，可能存在截断，请重新导出。')
    except (RecursionError, AssertionError) as exc:
        raise ValueError("HTML 结构无效，请使用聊天文本或结构化 HTML。") from exc
    rows = []

    def collect(node):
        if node.tag in _HTML_IGNORED or _classes(node) & _HTML_QUOTES:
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
                                  ('data-sender-id', 'sender_id'), ('data-is-group', 'isGroup'),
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
    check_manifest(document, len(rows))
    if _group(document) or any(isinstance(row, dict) and (_group(row) or is_system(row)) for row in rows):
        raise ValueError('结构化证据包含群聊或系统消息。')
    resolve_rows(rows, _direction)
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
        kind = row.get('evidence_kind', 'text')
        if kind not in ('voice_transcript', 'text'):
            raise ValueError('无法识别证据类型。')
        messages[id] = Message(id, role, text, parse_timestamp(row.get('timestamp')), source, kind,
                               identifier(row, ('native_message_id',)))
    count = document.get('ignored_records', 0)
    if type(count) is not int or not 0 <= count <= MAX_MESSAGES - len(rows):
        raise ValueError('结构化聊天的忽略数量无效。')
    origin = document.get("source_format")
    ordered = list(messages.values())
    if all(m.timestamp is not None for m in ordered):
        ordered.sort(key=lambda m: (m.timestamp, m.source_row))
    return Conversation(tuple(ordered), origin if origin in ('txt', 'csv', 'json', 'html') else 'json', count)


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


SPEAKER_LABELS = {"我", "本人", "对方"}


def content_warnings(records: list[Record], speakers: list[str]) -> list[str]:
    """Explain two silent transformations that can change what is analyzed.

    1. In a timed transcript, an untimed ``name: text`` line is kept as part of
       the previous message (by design: pasted lists such as ``颜色：蓝色``).
       When it looks like another speaker's message, say so instead of
       silently attributing it to the previous sender.
    2. A nickname is replaced everywhere it appears for privacy. When the
       nickname is also an ordinary word (e.g. 咖啡), this can hide content.
    """
    warnings = []
    known = set(speakers) | SPEAKER_LABELS
    suspicious = [name for record in records for name in record.folded_headers
                  if name in known or len(speakers) < 2]
    if suspicious:
        sample = "、".join(dict.fromkeys(suspicious))
        warnings.append(f"有 {len(suspicious)} 行没有时间、看起来像「{sample}」发的消息，已按规则并入上一条带时间的消息。"
                        "如果它们其实是单独的消息，请给每行补上时间（无时间可写 []），或在预览中修改。")
    for name in speakers:
        if name in SPEAKER_LABELS:
            continue
        count = sum(name in record.text for record in records if record.text)
        if count:
            warnings.append(f"昵称「{name}」出现在 {count} 条消息正文中，脱敏时会被替换为 [昵称]。"
                            "如果它在正文里也是普通词语（例如昵称「咖啡」与「手冲咖啡」），相关偏好可能识别不到，请在预览中检查。")
    return warnings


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
    if any(record.export_kind == "wetrace" for record in records):
        warnings.append('WeTrace 中一致为 false 的旧版 isSelf 不作为身份依据；请确认哪位是你。')
    if not has_direction:
        warnings.append("请确认哪位是你；昵称排列顺序不代表本人或对方。")
    if not all(parse_timestamp(record.stamp) for record in candidates):
        warnings.append("部分消息没有可识别的时间，将保留输入顺序，不推断时间先后。")
    if input_format == "html":
        warnings.append("HTML 的来源位置为消息元素序号，不是文件行号；脚本和外部资源不会加载。")
        if any(record.export_kind == "weiji" for record in records):
            warnings.append("微迹 HTML 缺少部分原始消息类型，普通显示文字可能包含系统提示；优先导入同目录 JSON 或 ZIP。")
    ignored = len(records) - len(candidates)
    if ignored:
        warnings.append(f"将跳过 {ignored} 条非文本或空消息。")
    warnings.extend(content_warnings(records, speakers))
    return {"speakers": speakers, "has_direction": has_direction,
            "suggested_self_name": suggested_self, "suggested_partner_name": suggested_partner,
            "message_count": len(candidates), "source_count": len(records),
            "ignored_count": ignored, "warnings": warnings}


def import_warnings(text: str, input_format="txt") -> list[str]:
    """Content warnings for command-line use, where there is no preview page."""
    text, input_format = _input(text, input_format)
    records, _, structured = _read_records(text, input_format)
    if structured is not None:
        return []
    candidates, speakers, _ = _record_metadata(records)
    return content_warnings(records, speakers)


def parse_chat(text: str, input_format="txt", *, self_name="我", partner_name=None) -> Conversation:
    """Convert a plain transcript, exported file, or prior normalized JSON to messages."""
    text, input_format = _input(text, input_format)
    self_name, partner_name = _string(self_name), _string(partner_name)
    records, aliases, structured = _read_records(text, input_format)
    if structured is not None:
        return _structured(structured, (self_name, partner_name))
    candidates, sender_names, directions = _record_metadata(records)
    if directions.get(self_name) is False or directions.get(partner_name) is True:
        raise ValueError('所选身份与原始发送方向互相矛盾。')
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
                clean, parse_timestamp(record.stamp), record.row, record.evidence_kind, record.native_message_id,
            ))
    if not messages:
        raise ValueError("没有可分析的聊天文本。请检查文件格式和发送者标记。")
    folded = any(record.folded_headers for record in candidates)
    if (len(messages) > 1 or folded) and len({message.role for message in messages}) < 2:
        raise ValueError("只识别到聊天中的一方。请检查双方昵称、发送方向，以及没有时间的行是否被并入了上一条消息。")
    if all(message.timestamp is not None for message in messages):
        messages.sort(key=lambda message: (message.timestamp, message.source_row))
    return Conversation(tuple(messages), input_format, len(records) - len(messages))


def load_chat(path: str | Path, **names) -> Conversation:
    file = Path(path)
    if file.suffix.lower() == ".zip":
        return _load_wetrace_zip(file, names)
    with file.open("rb") as stream:
        content = stream.read(MAX_INPUT_BYTES + 1)
    if len(content) > MAX_INPUT_BYTES:
        raise ValueError("聊天文件超过 64 MiB，请按日期拆分。")
    text = decode_chat_bytes(content)
    return parse_chat(text, file.suffix.lower().removeprefix("."), **names)


def _load_wetrace_zip(file: Path, names: dict) -> Conversation:
    if file.stat().st_size > MAX_ZIP_BYTES:
        raise ValueError("ZIP 超过 512 MiB，请先解压并选择 chats 目录中的单个聊天 JSON。")
    # Bound the directory before ZipFile creates an object for every member.
    size = file.stat().st_size
    with file.open("rb") as stream:
        stream.seek(max(0, size - 65_557))
        tail = stream.read(65_557)
    end = len(tail)
    while True:
        position = tail.rfind(b"PK\x05\x06", 0, end)
        if position < 0:
            raise ValueError("ZIP 目录不完整，请重新导出。")
        if len(tail) - position >= 22:
            fields = struct.unpack_from("<4s4H2IH", tail, position)
            if position + 22 + fields[-1] == len(tail):
                break
        end = position
    _, disk, central_disk, disk_entries, entries_count, central_bytes, central_start, _ = fields
    eocd_offset = size - len(tail) + position
    if eocd_offset >= 20:
        with file.open("rb") as stream:
            stream.seek(eocd_offset - 20)
            if stream.read(4) == b"PK\x06\x07":
                raise ValueError("ZIP64 格式不支持，请直接选择聊天 JSON。")
    if (disk or central_disk or disk_entries != entries_count
            or entries_count > 10_000 or central_bytes > 4 * 1024 * 1024
            or central_start + central_bytes > size - len(tail) + position):
        raise ValueError("ZIP 目录过大、分卷或 ZIP64 格式不支持，请直接选择聊天 JSON。")
    try:
        with zipfile.ZipFile(file) as archive:
            entries = archive.infolist()
            if len(entries) > 10_000:
                raise ValueError("ZIP 文件条目过多，请先解压并选择单个聊天 JSON。")
            chats = [entry for entry in entries
                     if re.search(r"(?:^|/)chats/[^/]+\.json$", entry.filename, re.I)]
            if len(chats) != 1:
                raise ValueError("ZIP 需恰好包含一个 chats/*.json；多个聊天请分别选择 JSON 导入。")
            selected = chats[0]
            if (selected.flag_bits & 1 or selected.compress_type not in
                    (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)):
                raise ValueError("不支持此 ZIP 的加密或压缩方式，请先解压聊天 JSON。")
            if (selected.file_size > MAX_ZIP_CHAT_BYTES
                    or selected.compress_size > MAX_ZIP_CHAT_BYTES + 1024 * 1024):
                raise ValueError("ZIP 内聊天 JSON 超过 32 MiB，请按日期拆分。")
            # ZipExtFile validates CRC and reads only this member; media files
            # are never extracted. Bound the actual decompressed stream too.
            with archive.open(selected) as stream:
                content = stream.read(MAX_ZIP_CHAT_BYTES + 1)
            if len(content) > MAX_ZIP_CHAT_BYTES or len(content) != selected.file_size:
                raise ValueError("ZIP 聊天内容大小不符或超过 32 MiB。")
    except (zipfile.BadZipFile, NotImplementedError, RuntimeError, EOFError) as exc:
        raise ValueError("ZIP 内容损坏或格式不支持，请重新导出或直接选择聊天 JSON。") from exc
    return parse_chat(decode_chat_bytes(content), "json", **names)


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

