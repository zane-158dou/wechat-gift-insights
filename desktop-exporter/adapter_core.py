"""Versioned local import contract. No discovery of accounts, files or services."""
from datetime import datetime, timezone
from enum import StrEnum
import hashlib
import json
from pathlib import Path, PureWindowsPath
import re
from typing import Iterator, Protocol

SCHEMA_VERSION = 'shili.chat.v2'
CANONICAL_FIELDS = tuple('schema_version source conversation_id conversation_type message_id native_message_id sender_id sender_name is_self timestamp message_type content quoted_content reply_to_message_id voice_transcript eligible_for_analysis source_row import_batch_id'.split())
EXTRA_FIELDS = tuple('timestamp_unix timestamp_raw timestamp_reliability transcript_source account_id conversation_name source_file source_sha256 native_local_id native_seq sender type is_group source_message_id reply_to_server_id null_reasons'.split())


class ChatSource(StrEnum):
    GENERIC = 'generic'
    WETRACE = 'wetrace'
    WDA = 'wda'
    MOECT = 'moect'


class ImportAdapter(Protocol):
    def detect(self, path: Path) -> str | None: ...
    def iter_rows(self, path: Path, source: str) -> Iterator[dict]: ...


def fingerprint(parts):
    return hashlib.sha256(json.dumps(parts, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()


def unique_object(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs): raise ValueError('Duplicate JSON field.')
    return obj


def check_complete(meta, size):
    for key in ('count', 'messageCount', 'total'):
        if key in meta and (type(meta[key]) is not int or meta[key] != size):
            raise ValueError('Declared message count mismatch.')
    for key in ('hasMore', 'has_more', 'truncated'):
        if key in meta and meta[key] is not False: raise ValueError('Incomplete message export.')


def identifier(value):
    # In particular, never turn a rounded IEEE float or JSON bool into an ID.
    if type(value) is int or (isinstance(value, str) and value.strip()):
        return str(value)
    return None


def text(value):
    return value if isinstance(value, str) and value != '' else None


def boolean(value):
    if value is True or type(value) is int and value == 1: return True
    if value is False or type(value) is int and value == 0: return False
    if isinstance(value, str):
        return {'true': True, 'yes': True, '1': True, 'false': False, 'no': False, '0': False}.get(value.strip().lower())
    return None


def times(value):
    if value is None or value == '': return None, None, 'missing'
    try:
        if type(value) in (int, float) or isinstance(value, str) and re.fullmatch(r'-?\d+(?:\.\d+)?', value):
            epoch = float(value)
            if abs(epoch) >= 1e12: epoch /= 1000
            instant = datetime.fromtimestamp(epoch, timezone.utc)
        else:
            instant = datetime.fromisoformat(value.replace('Z', '+00:00'))
            if instant.tzinfo is None: return None, None, 'timezone_unknown'
        return instant.isoformat(), instant.timestamp(), 'absolute'
    except (ValueError, AttributeError, TypeError, OverflowError, OSError):
        return None, None, 'invalid'


PLACEHOLDERS = frozenset(('[图片]', '[视频]', '[语音]', '[表情]', '[动画表情]', '[文件]', '[image]', '[video]', '[voice]', '[sticker]', '[emoji]', '[photo]', '[audio]', '[file]'))


def canonicalize(raw, source, file_name, digest, batch):
    if not isinstance(raw, dict): raise ValueError('Adapter produced a non-object record.')
    r = {k: None for k in CANONICAL_FIELDS}
    for key in ('conversation_id', 'sender_id', 'native_message_id', 'reply_to_message_id', 'native_local_id', 'native_seq', 'account_id'):
        r[key] = identifier(raw.get(key))
    for key in ('native_message_id', 'reply_to_message_id'):
        if r[key] == '0': r[key] = None
    for key in ('conversation_name', 'sender_name', 'content', 'voice_transcript', 'quoted_content', 'transcript_source'):
        r[key] = text(raw.get(key))
    if not r['voice_transcript']: r['transcript_source'] = None
    elif not r['transcript_source']: r['transcript_source'] = 'source_export'
    r['source_row'] = raw.get('source_row')
    if type(r['source_row']) not in (int, str) or not r['source_row']: raise ValueError('Adapter omitted source row locator.')
    locator = text(raw.get('source_file')) or file_name
    parsed = PureWindowsPath(locator)
    if parsed.anchor or '..' in parsed.parts: raise ValueError('Unsafe source file locator.')
    r.update(schema_version=SCHEMA_VERSION, source=str(ChatSource(source)), import_batch_id=batch, source_file=locator, source_sha256=digest)
    r['conversation_type'] = {'single':'private','direct':'private','private':'private','group':'group'}.get(raw.get('conversation_type'))
    if (r['conversation_id'] or '').lower().endswith('@chatroom'): r['conversation_type'] = 'group'
    r['is_self'] = boolean(raw.get('is_self'))
    r['timestamp'], r['timestamp_unix'], r['timestamp_reliability'] = times(raw.get('timestamp'))
    r['timestamp_raw'] = raw.get('timestamp') if type(raw.get('timestamp')) in (str,int,float) else None
    typ = text(raw.get('message_type'))
    r['message_type'] = typ if typ not in ('unknown', '') else None
    evidence = r['voice_transcript'] if typ == 'voice' else r['content'] if typ in ('text','quote','reply') else None
    body = evidence.strip() if evidence else ''
    placeholder = body.lower() in PLACEHOLDERS or re.fullmatch(r'[\[【](?:图片|表情|视频|语音|文件|动画表情)[^\]】]*[\]】]', body)
    r['eligible_for_analysis'] = bool(body and not placeholder and boolean(raw.get('eligible_for_analysis')) is not False)
    scope = [source, r['account_id'], r['conversation_id']]
    # Unknown account/conversation scopes cannot support cross-export deduplication.
    if not all(scope): scope.append(digest)
    identity = ['native', r['native_message_id']] if r['native_message_id'] else ['row', digest, locator if locator != file_name else None, r['source_row']]
    r['message_id'] = fingerprint(scope + identity)[:32]
    r.update(sender=r['sender_name'] or r['sender_id'], type=r['message_type'] or 'unknown',
             source_message_id=r['native_message_id'], reply_to_server_id=r['reply_to_message_id'],
             is_group={'private': False, 'group': True}.get(r['conversation_type']))
    r['null_reasons'] = {k: (r['timestamp_reliability'] if k=='timestamp' else 'missing_or_unverified') for k in CANONICAL_FIELDS if r[k] is None}
    return r
