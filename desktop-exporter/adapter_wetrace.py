"""Read exported WeTrace messages only; no database or attachment access."""
import json
import re
from adapter_streams import open_zip, selected_bytes
import zipfile
import zlib
from datetime import datetime, timezone
from pathlib import Path
from adapter_core import check_complete

ZIP_LIMIT = 1 << 30
BODY_LIMIT = 32 << 20
ROW_LIMIT = 60_000
_SPACE = ' \t\r\n'
_ASSIGN = re.compile(r'[ \t\r\n]*window\.CHAT_DATA[ \t\r\n]*=[ \t\r\n]*')


def _bad(*_):
    raise ValueError('Invalid or incomplete WeTrace export')


def _unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            _bad()
        result[key] = value
    return result


def _zip_body(path):
    with open_zip(path, ZIP_LIMIT, 65534, 8 << 20) as archive:
        names = archive.namelist()
        if ('data.js' not in names or any(
                re.fullmatch(r'conversations/[^/]+/messages\.json', n) for n in names)
                or any(re.search(r'(?:^|/)chats/[^/]+\.json$', n, re.I) for n in names)):
            _bad()
        return selected_bytes(archive, archive.getinfo('data.js'), BODY_LIMIT)


def _signature(row):
    return (isinstance(row, dict) and type(row.get('type')) in (str, int) and 'role' not in row and (
        ('talker' in row and ('isChatRoom' in row or ('seq' in row and 'sender' in row))) or
        ('typeName' in row and 'isSelf' in row and ('senderWxid' in row or 'createTime' in row))))


def _load(path):
    suffix = path.suffix.lower()
    if suffix not in ('.zip', '.json') or not path.is_file():
        _bad()
    zipped = suffix == '.zip'
    if zipped:
        data = _zip_body(path)
    else:
        with path.open('rb') as f:
            if f.seek(0, 2) > BODY_LIMIT:
                _bad()
            f.seek(0)
            data = f.read(BODY_LIMIT + 1)
    if len(data) > BODY_LIMIT:
        _bad()
    text = data.decode('utf-8' if zipped else 'utf-8-sig')
    if zipped:
        prefix = _ASSIGN.match(text)
        if not prefix or not text.rstrip(_SPACE).endswith(';'):
            _bad()
        text = text[prefix.end():].rstrip(_SPACE)[:-1]
    parsed = json.loads(text, object_pairs_hook=_unique, parse_constant=_bad)
    meta = {}
    if not zipped and isinstance(parsed, dict):
        meta = parsed
        if meta.get('success') is not True or meta.get('hasMore') not in (None, False) or 'messages' in meta:
            _bad()
        parsed = meta.get('data')
    if not isinstance(parsed, list) or len(parsed) > ROW_LIMIT or not all(map(_signature, parsed)):
        _bad()
    # Only detect() needs positive format evidence for an empty bare document.
    check_complete(meta,len(parsed))
    return parsed


_ERRORS = (ValueError, OSError, EOFError, RecursionError, RuntimeError, zipfile.BadZipFile, zlib.error)


def detect(path: Path):
    try:
        if not _load(path) and path.suffix.lower() != '.zip':
            return None
    except _ERRORS:
        return None
    return 'wetrace'


def _id(value):
    return str(value) if type(value) in (str, int) and str(value).strip() else None


def _text(value):
    return value if isinstance(value, str) and value.strip() else None


def _bool(value):
    if type(value) is bool:
        return value
    if type(value) is int and value in (0, 1):
        return bool(value)
    return None


def _timestamp(value):
    try:
        if type(value) in (int, float) or (isinstance(value, str) and re.fullmatch(r'\d{10}(?:\d{3})?', value)):
            epoch = float(value)
            if abs(epoch) >= 1e11:
                epoch /= 1000
            return datetime.fromtimestamp(epoch, timezone.utc).isoformat()
        if isinstance(value, str):
            dt = datetime.fromisoformat(value.replace('Z', '+00:00'))
            return dt.isoformat() if dt.utcoffset() is not None else None
    except (ValueError, OverflowError, OSError):
        pass
    return None


_TYPES = {'1':'text', '3':'image', '34':'voice', '43':'video', '47':'sticker', '48':'location',
          '50':'call', '10000':'system', '10002':'system', '244813135921':'reply'}


def _row(m, number, filename):
    extra, contents = (v if isinstance(v, dict) else {} for v in (m.get('extra'), m.get('contents')))
    refer = contents.get('refer') if isinstance(contents.get('refer'), dict) else {}
    code = str(m['type']).lower()
    enhanced_reply = code == '49' and str(m.get('subType')) == '57'
    kind = 'reply' if enhanced_reply or extra.get('kind') == 'quote_reply' else _TYPES.get(code, code if code in _TYPES.values() else 'unknown')
    content = _text(m.get('content'))
    quote = target = transcript = transcript_source = None
    if kind == 'reply':
        quote = _text(refer.get('content')) or _text(extra.get('quotedContent')) or _text(m.get('quotedContent'))
        target = next((v for v in (_id(refer.get('serverId')), _id(m.get('replyToServerId')),
                      *(_id(extra.get(k)) for k in ('quotedServerId', 'replyToServerId', 'replyServerId'))) if v), None)
        own = _text(extra.get('replyText'))
        if not enhanced_reply and content:
            parts = re.split(r'\r?\n↪[ \t]+', content, maxsplit=1)
            if len(parts) == 2:
                own, quote = own or _text(parts[0]), quote or _text(parts[1])
        content = own or (content if enhanced_reply else None)
        if content and re.match(r'\s*<(?:\?xml|msg|appmsg)\b', content, re.I):
            content = None
    elif kind == 'voice':
        for name, value in [('contents.voiceText', contents.get('voiceText')), ('extra.transcription', extra.get('transcription'))]:
            if _text(value):
                transcript, transcript_source = value, name
                break
    eligible = bool((kind in ('text', 'reply') and content) or transcript)
    conversation = _id(m.get('talker'))
    group = _bool(m.get('isChatRoom'))
    if conversation and conversation.lower().endswith('@chatroom'):
        group = True
    return dict(conversation_id=conversation, conversation_type={True:'group',False:'private',None:None}[group],
                conversation_name=_text(m.get('talkerName')), sender_id=_id(m.get('senderWxid')) or _id(m.get('sender')),
                sender_name=_text(m.get('senderName')), is_self=_bool(m.get('isSelf')),
                account_id=_id(m.get('accountId')), timestamp=_timestamp(m.get('createTime')) or _timestamp(m.get('time')),
                message_type=kind,
                content=content, quoted_content=quote, reply_to_message_id=target, voice_transcript=transcript,
                transcript_source=transcript_source, eligible_for_analysis=eligible,
                native_message_id=_id(m.get('serverId')), native_local_id=_id(m.get('localId')) or _id(m.get('id')),
                native_seq=_id(m.get('seq')) or _id(m.get('sortSeq')), source_file=filename, source_row=number)


def iter_rows(path: Path, source: str):
    try:
        messages = _load(path)
    except _ERRORS as exc:
        raise ValueError('Unsupported, incomplete or oversized WeTrace export') from exc
    for number, message in enumerate(messages, 1):
        yield _row(message, number, 'data.js' if path.suffix.lower() == '.zip' else path.name)
