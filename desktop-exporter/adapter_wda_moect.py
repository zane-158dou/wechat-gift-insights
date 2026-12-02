"""Readers for selected WDA chat JSON packages and Moect application JSON/JSONL.

Pinned field references and intentional exclusions: see WDA-MOECT-FORMATS.md.
"""
import json
import re
from pathlib import Path
from adapter_streams import open_zip, selected_bytes, read_line
from adapter_core import check_complete, unique_object

MIB = 1024 * 1024
DOC_LIMIT, LINE_LIMIT, ARCHIVE_LIMIT = 32 * MIB, 2 * MIB, 256 * MIB
MEMBER_LIMIT = 5000


def _read(stream, limit):
    data = stream.read(limit + 1)
    if len(data) > limit:
        raise ValueError('Export document exceeds the size limit; split by conversation or date.')
    return data


def _json(data):
    return json.loads(data.decode('utf-8-sig'), object_pairs_hook=unique_object)


def _obj(v):
    return v if isinstance(v, dict) else {}


def _wda(d):
    c = _obj(d.get('conversation'))
    return (type(d.get('schemaVersion')) is int and d['schemaVersion'] == 1
            and isinstance(d.get('account'), str) and isinstance(d.get('exportedAt'), str)
            and isinstance(c.get('username'), str) and isinstance(c.get('displayName'), str)
            and type(c.get('isGroup')) is bool and isinstance(d.get('filters'), dict)
            and isinstance(d.get('messages'), list))


def _moect_meta(d):
    m = _obj(d.get('metadata'))
    return (m.get('application') == 'Moect' and isinstance(m.get('version'), str)
            and isinstance(m.get('exported_at'), str) and isinstance(m.get('name'), str)
            and isinstance(m.get('session'), str) and bool(m['session']))


def _shape(d):
    d = _obj(d)
    if _wda(d):
        return 'wda'
    if _moect_meta(d) and isinstance(d.get('messages'), list) and type(d.get('count')) is int:
        return 'moect'
    return None


def _limit(path, maximum):
    if not path.is_file() or path.stat().st_size > maximum:
        raise ValueError('Select a regular export file within the documented size limit.')


def _archive(z):
    infos = z.infolist()
    if len(infos) > MEMBER_LIMIT or sum(i.file_size for i in infos) > ARCHIVE_LIMIT:
        raise ValueError('ZIP exceeds member or expanded-size limit.')
    docs = [i for i in infos if re.fullmatch(r'conversations/[^/]+/messages\.json', i.filename)]
    if docs and 'data.js' in z.namelist():
        raise ValueError('Ambiguous ZIP export format.')
    if not docs or 'manifest.json' not in z.namelist():
        return [], None
    manifest = _obj(_zip_json(z, 'manifest.json', LINE_LIMIT))
    if not (manifest.get('format') == 'json' and type(manifest.get('schemaVersion')) is int
            and manifest['schemaVersion'] == 1 and isinstance(manifest.get('exportId'), str)
            and isinstance(manifest.get('account'), str) and isinstance(manifest.get('stats'), dict)):
        return [], None
    return docs, manifest


def _zip_json(z, name, limit):
    info = z.getinfo(name) if isinstance(name, str) else name
    if info.file_size > max(1, info.compress_size) * 500:
        raise ValueError('Excessive compressed JSON member ratio.')
    return _json(selected_bytes(z, info, limit))


def _zip(path):
    return open_zip(path, ARCHIVE_LIMIT, MEMBER_LIMIT, 2 * MIB)


def validate_download_scope(path, account, job, usernames, start, end, check_cancel):
    """Bind a loopback response to the user's request, not just to its own manifest."""
    selected, seen = set(usernames), set()
    with _zip(path) as archive:
        docs, manifest = _archive(archive)
        if not manifest or manifest['account'] != account or manifest['exportId'] != job:
            raise ValueError('Unexpected account or export job')
        for info in docs:
            check_cancel()
            doc = _zip_json(archive, info, DOC_LIMIT)
            if not isinstance(doc, dict) or not _wda(doc) or doc['account'] != account:
                raise ValueError('Invalid scoped conversation document')
            peer = doc['conversation']['username']
            if peer not in selected or peer in seen:
                raise ValueError('Unexpected conversation')
            seen.add(peer)
            for row in doc['messages']:
                check_cancel()
                if not isinstance(row, dict) or row.get('conversationUsername',peer) != peer:
                    raise ValueError('Unexpected message conversation')
                if start is not None or end is not None:
                    stamp = row.get('createTime')
                    if type(stamp) is not int or (start is not None and stamp < start) or (end is not None and stamp > end):
                        raise ValueError('Message outside requested time range')
        if seen != selected:
            raise ValueError('Incomplete selection')


def _line(stream):
    return read_line(stream, LINE_LIMIT)


def detect(path: Path) -> str | None:
    ext = path.suffix.lower()
    if ext == '.zip':
        with _zip(path) as z:
            return 'wda' if _archive(z)[0] else None
    if ext not in ('.json', '.jsonl'):
        return None
    if path.stat().st_size > (DOC_LIMIT if ext == '.json' else ARCHIVE_LIMIT):
        return None  # other adapters have independent limits
    with path.open('rb') as stream:
        if ext == '.jsonl':
            data = _line(stream)
            if not data.decode('utf-8-sig').strip(): return None
            header = _obj(_json(data))
            return 'moect' if set(header) == {'metadata'} and _moect_meta(header) else None
        # Native envelopes are objects; skip the full parse for bare chat arrays.
        prefix = stream.read(4096).removeprefix(b'\xef\xbb\xbf').lstrip(b' \t\r\n')
        if prefix and not prefix.startswith(b'{'): return None
        stream.seek(0)
        return _shape(_json(_read(stream, DOC_LIMIT)))


_BASE = {1:'text', 3:'image', 34:'voice', 43:'video', 62:'video', 47:'emoji',
         48:'location', 50:'voip', 10000:'system'}
_WDA = {**_BASE, 244813135921:'reply', 266287972401:'system'}
_MOECT = {**_BASE, 42:'card', 10002:'system', 11000:'emoji', 11001:'reply', 11002:'file'}
_RENDER = {k:k for k in ('voice', 'image', 'video', 'system', 'emoji', 'file', 'link',
                          'location', 'card', 'voip', 'transfer', 'music', 'chatrecord')}
_RENDER['quote'] = 'reply'


def _text(v):
    return v if isinstance(v, str) and v.strip() else None


def _id(v):
    return str(v) if type(v) is int and v != 0 else (_text(v) if v != '0' else None)


def _row(source, header, msg, name, n):
    if not isinstance(msg, dict):
        raise ValueError(f'Invalid {source} message at row {n}.')
    w = source == 'wda'
    required = ('type', 'createTime', 'isSent', 'content') if w else ('type', 'create_time', 'is_sender', 'text', 'session')
    if not all(k in msg for k in required) or type(msg['type']) is not int:
        raise ValueError(f'Invalid {source} message fields at row {n}.')
    c = header['conversation'] if w else header['metadata']
    cid = _text(c['username' if w else 'session'])
    row_cid = _text(msg.get('conversationUsername' if w else 'session'))
    if row_cid != cid and (row_cid or not w):
        raise ValueError(f'Conversation mismatch at row {n}.')
    group = c['isGroup'] if w else cid.endswith('@chatroom')
    ctype = 'group' if group else 'private'
    if not w and (cid.startswith(('gh_', 'local-msg:')) or cid in {'filehelper','fmessage','medianote','newsapp','notification_messages','weixin','qqmail','tmessage'}):
        ctype = None
    code = msg['type']
    label = _text(msg.get('renderType' if w else 'kind'))
    # WDA defaults renderType to "text" even for unrecognized local types.
    typ = (_WDA if w else _MOECT).get(code)
    if typ is None:
        typ = _RENDER.get(label, 'unknown')
    quote = _obj(_obj(msg.get('extra')).get('reply')) or _obj(msg.get('quote'))
    transcript = (_text(msg.get('voiceTranscript')) if w and typ == 'voice'
                  and msg.get('voiceTranscriptStatus') == 'success' else None)
    content = _text(msg.get('content' if w else 'text'))
    evidence = transcript if typ == 'voice' else content if typ in ('reply', 'text') else None
    account = _text(header.get('account')) if w else None
    direction = msg['isSent' if w else 'is_sender']
    return dict(conversation_id=cid, conversation_type=ctype,
                conversation_name=_text(c['displayName' if w else 'name']),
                account_id=None if account == 'hidden' else account,
                sender_id=_text(msg.get('senderUsername' if w else 'sender_wxid')),
                sender_name=_text(msg.get('senderDisplayName' if w else 'sender')),
                is_self=direction if type(direction) is bool else None,
                timestamp=msg['createTime' if w else 'create_time'] or None,
                message_type=typ, content=content,
                quoted_content=_text(msg.get('quoteContent') if w else quote.get('text')) if typ == 'reply' else None,
                reply_to_message_id=_id(msg.get('quoteServerId') if w else quote.get('server_id')) if typ == 'reply' else None,
                voice_transcript=transcript, transcript_source='voiceTranscript' if transcript else None,
                eligible_for_analysis=bool(evidence and evidence.strip() not in ('[引用消息]', '[引用回复]', '[语音]', '[文本]', '[未识别到文字]') and not (w and account == 'hidden' and not cid)),
                native_message_id=_id(msg.get('serverId' if w else 'server_id')),
                native_local_id=_id(msg.get('localId' if w else 'local_id')), source_file=name, source_row=n)


def _rows(doc, source, name):
    if _shape(doc) != source:
        raise ValueError(f'Not a supported {source} conversation export.')
    check_complete(doc, len(doc['messages']))
    if source == 'moect': check_complete(doc['metadata'],len(doc['messages']))
    for n, msg in enumerate(doc['messages'], 1):
        yield _row(source, doc, msg, name, n)


def iter_rows(path: Path, source: str):
    ext = path.suffix.lower()
    if ext == '.zip' and source == 'wda':
        with _zip(path) as z:
            docs, manifest = _archive(z)
            if not docs:
                raise ValueError('Not a supported WDA JSON chat archive.')
            total = 0
            for info in docs:
                doc = _zip_json(z, info, DOC_LIMIT)
                if not isinstance(doc,dict) or doc.get('account') != manifest['account']:
                    raise ValueError('Archive account mismatch.')
                yield from _rows(doc, source, info.filename)
                total += len(doc['messages'])
                del doc  # release the previous conversation before decoding the next
            stats = manifest['stats']
            for k, expected in [('messagesExported',total),('messageCount',total),('messages',total),('conversationCount',len(docs)),('conversations',len(docs))]:
                if k in stats and (type(stats[k]) is not int or stats[k] != expected):
                    raise ValueError('Archive count mismatch.')
            check_complete(manifest,total)
    elif ext == '.json' and source in ('wda', 'moect'):
        _limit(path, DOC_LIMIT)
        with path.open('rb') as f:
            yield from _rows(_json(_read(f, DOC_LIMIT)), source, path.name)
    elif ext == '.jsonl' and source == 'moect':
        _limit(path, ARCHIVE_LIMIT)
        with path.open('rb') as f:
            data = _line(f)
            consumed = len(data)
            header = _obj(_json(data))
            if set(header) != {'metadata'} or not _moect_meta(header):
                raise ValueError('Not a supported Moect JSONL header.')
            n = 1
            for n, data in enumerate(iter(lambda: _line(f), b''), 2):
                consumed += len(data)
                if consumed > ARCHIVE_LIMIT: raise ValueError('Moect JSONL exceeds the size limit.')
                yield _row(source, header, _json(data), path.name, n)
            check_complete(header['metadata'],n - 1)
    else:
        raise ValueError(f'Unsupported file type for {source}.')
