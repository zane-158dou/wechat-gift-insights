"""Local, user-supplied exchange files only. No archive extraction or schema discovery."""
import csv
from contextlib import closing
import json
import sqlite3
from pathlib import Path
from adapter_core import boolean, text, check_complete, identifier, unique_object
from adapter_streams import LINE_LIMIT, read_line

JSON_LIMIT = 128 << 20  # plain JSON is parsed as one document; use JSONL for larger inputs
CSV_LINE_LIMIT, CSV_RECORD_LIMIT = 2 << 20, 4 << 20  # encoded bytes, including BOM and line endings

SQL_SUFFIX = {'.sqlite', '.sqlite3', '.db'}
REQUIRED_SQL = {'conversation_id', 'sender_id', 'sender', 'is_self', 'is_group', 'timestamp', 'type', 'content'}


def first(row, *keys, default=None):
    return next((row[k] for k in keys if row.get(k) not in ('', None)), default)


def semantic(row, conv, account, n):
    if not isinstance(row, dict): raise ValueError('Expected a message object.')
    if ('isChatRoom' in row and 'talker' in row and 'type' in row) or ('typeName' in row and 'senderWxid' in row and 'isSelf' in row):
        raise ValueError('Native WeTrace records require the native adapter.')
    sender = row.get('sender'); person = sender if isinstance(sender, dict) else {}
    cid = first(row, 'conversation_id','conversationId','conversationUsername','talker','chat_id','session', default=first(conv,'username','id'))
    header_cid = identifier(first(conv,'username','id'))
    if header_cid and identifier(cid) != header_cid: raise ValueError('Conversation header conflicts with row.')
    if identifier(account) and identifier(first(row,'account_id','account',default=account)) != identifier(account):
        raise ValueError('Account header conflicts with row.')
    flags = {boolean(row[k]) for k in ('is_self','isSelf','isSent','isSend','is_sent','is_send','isMe') if row.get(k) not in (None,'')}
    direction = flags.pop() if len(flags) == 1 else None
    if row.get('role') in ('user','assistant') and direction is not (row['role'] == 'user'): direction = None
    name = first(row,'sender_name','senderName','senderDisplayName','speaker','nickname','alias',default=person.get('name') or text(sender))
    ids = {identifier(v) for v in [person.get('id'), *(row.get(k) for k in ('sender_id','senderId','senderUsername','senderWxid','fromUser'))] if v not in (None,'')}
    sid = ids.pop() if len(ids) == 1 else None
    stamp = first(row,'timestamp','timestamp_unix','createTime','time','datetime','createTimeText','created_at','date')
    if not (any(v is not None for v in (cid, name, sid, direction, stamp, row.get('native_message_id'))) and any(k in row for k in ('content','message','text','body','message_type','type','renderType','msgType','voice_transcript','voiceTranscript'))):
        raise ValueError('Unrecognized generic chat record.')
    typ = first(row,'message_type','type','renderType','msgType')
    types = {'text':'text','chat':'text','message':'text','voice':'voice','audio':'voice','system':'system','image':'image','video':'video','sticker':'sticker','file':'file','quote':'quote','reply':'reply'}
    # Numeric type codes are vendor-specific. Only documented textual semantics are admitted.
    typ = types.get(str(typ).lower()) if typ is not None else ('text' if isinstance(row.get('text'),str) else None)
    if row.get('role') == 'system' or str(first(row,'message_type','type')) in ('10000','10002'): typ = 'system'
    group = boolean(first(row,'is_group','isGroup','isChatRoom',default=conv.get('isGroup')))
    ct = text(row.get('conversation_type'))
    if any(boolean(v) is True for v in (row.get('is_group'),row.get('isGroup'),row.get('isChatRoom'),conv.get('isGroup'))) or isinstance(cid,str) and cid.lower().endswith('@chatroom'): ct = 'group'
    elif group is False and ct is None: ct = 'private'
    refer = row.get('refer') if isinstance(row.get('refer'),dict) else {}
    native = first(row,'native_message_id','serverId','server_id','source_message_id','msgId','id')
    if native is None and 'schema_version' not in row and 'source_message_id' not in row: native = row.get('message_id')
    return dict(conversation_id=cid, conversation_type=ct, sender_id=sid, sender_name=name, is_self=direction,
                native_message_id=native, timestamp=stamp, message_type=typ, content=first(row,'content','text','message','body'),
                quoted_content=first(row,'quoted_content','quotedContent',default=first(refer,'content','text')),
                reply_to_message_id=first(row,'reply_to_message_id','replyToMessageId','replyToServerId','reply_to_server_id',default=first(refer,'serverId','native_message_id')),
                voice_transcript=first(row,'voice_transcript','voiceTranscript','transcript'), transcript_source=row.get('transcript_source'),
                eligible_for_analysis=row.get('eligible_for_analysis'), source_row=n, account_id=first(row,'account_id','account',default=account),
                conversation_name=first(row,'conversation_name','conversationName','chat_name',default=first(conv,'displayName','name')))


def check_sqlite_snapshot(path):
    """Preflight the original path, before copying only its main database file."""
    path = Path(path)
    for base in {path, path.resolve(strict=True)}:
        for suffix in ('-wal', '-journal'):
            sidecar = base.with_name(base.name + suffix)
            try:
                size = sidecar.stat().st_size
            except FileNotFoundError:
                continue
            if size:
                raise ValueError('Non-empty SQLite WAL/journal: export a standalone SQLite snapshot before importing.')


def _csv_records(path):
    # Latin-1 maps each byte to one character, so readline(size) budgets bytes
    # while newline='' preserves CR/LF/CRLF, including inside quoted fields.
    with path.open(encoding='latin-1', newline='') as f:
        remaining = CSV_RECORD_LIMIT

        def physical_lines():
            nonlocal remaining
            first_line = True
            while True:
                cap = min(CSV_LINE_LIMIT, remaining)
                raw = f.readline(cap + 1)
                if not raw: return
                if len(raw) > cap:
                    raise ValueError('CSV physical line or logical record exceeds its byte limit.')
                remaining -= len(raw)
                yield raw.encode('latin-1').decode('utf-8-sig' if first_line else 'utf-8')
                first_line = False

        reader = csv.reader(physical_lines(), strict=True)
        fields = next(reader, [])
        if len(fields) != len(set(fields)): raise ValueError('Duplicate CSV column.')
        while True:
            remaining = CSV_RECORD_LIMIT
            values = next(reader, None)
            if values is None: return
            if not values: continue  # DictReader skipped blank records
            if len(values) != len(fields): raise ValueError('Incomplete CSV record.')
            yield dict(zip(fields, values))


def iter_rows(path, source):
    suffix = path.suffix.lower()
    if source != 'generic' or suffix not in SQL_SUFFIX | {'.json','.jsonl','.csv'}: raise ValueError('Unsupported generic file format.')
    if suffix in SQL_SUFFIX:
        check_sqlite_snapshot(path)
        with path.open('rb') as f:
            if f.read(16) != b'SQLite format 3\0': raise ValueError('Expected a plaintext SQLite exchange database.')
        with closing(sqlite3.connect(path.resolve().as_uri()+'?mode=ro&immutable=1', uri=True)) as db:
            db.execute('PRAGMA query_only=ON'); db.execute('PRAGMA trusted_schema=OFF')
            if not any(r[1:3]==('shili_messages','table') for r in db.execute('PRAGMA table_list')): raise ValueError('Expected a regular shili_messages table.')
            if not REQUIRED_SQL <= {r[1] for r in db.execute('PRAGMA table_info(shili_messages)')}: raise ValueError('Missing documented SQLite exchange columns.')
            db.row_factory = sqlite3.Row
            for n,row in enumerate(db.execute('SELECT * FROM shili_messages ORDER BY rowid'),1): yield semantic(dict(row),{},None,n)
        return
    if suffix == '.jsonl':
        with path.open('rb') as f:
            for n, data in enumerate(iter(lambda: read_line(f, LINE_LIMIT), b''), 1):
                line = data.decode('utf-8-sig' if n == 1 else 'utf-8')
                if line.strip(): yield semantic(json.loads(line, object_pairs_hook=unique_object),{},None,n)
        return
    if suffix == '.json':
        with path.open('rb') as f:
            if f.seek(0, 2) > JSON_LIMIT: raise ValueError('JSON exceeds 128 MiB; use JSONL.')
            f.seek(0)
            data = f.read(JSON_LIMIT + 1)
            if len(data) > JSON_LIMIT: raise ValueError('JSON exceeds 128 MiB; use JSONL.')
            obj = json.loads(data.decode('utf-8-sig'), object_pairs_hook=unique_object); meta = obj if isinstance(obj,dict) else {}
            del data
            if 'data' in meta or isinstance(meta.get('metadata'),dict) and meta['metadata'].get('application') == 'Moect' or {'schemaVersion','account','exportedAt','filters'} <= meta.keys():
                raise ValueError('Native export envelope requires a complete native format.')
            rows = meta.get('messages') if isinstance(obj,dict) else obj
            if not isinstance(rows,list): raise ValueError('Expected a list of messages.')
            check_complete(meta,len(rows))
            conv = meta.get('conversation'); conv = conv if isinstance(conv,dict) else {}
            for n,row in enumerate(rows,1): yield semantic(row,conv,meta.get('account'),n)
    else:
        with closing(_csv_records(path)) as records:
            for n,row in enumerate(records,2): yield semantic(row,{},None,n)


def detect(path):
    if path.suffix.lower() not in SQL_SUFFIX | {'.json','.jsonl','.csv'}: return None
    with closing(iter_rows(path,'generic')) as rows:
        return 'generic' if next(rows,None) is not None else None
