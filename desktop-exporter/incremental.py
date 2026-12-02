"""Transactional import of local exporter messages.jsonl. No network dependencies."""
from contextlib import closing, contextmanager
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import stat
import uuid

from adapter_core import CANONICAL_FIELDS, EXTRA_FIELDS, SCHEMA_VERSION, ChatSource, unique_object


class ImportCancelled(RuntimeError):
    """A committed checkpoint can be resumed by supplying the same input."""


# Distinct archive signature: legacy identity keys must never share this DB.
APP_ID = 0x53484931
MAX_LINE_BYTES = 4 << 20  # includes the newline
MAX_BATCH_BYTES = 8 << 20
REQUIRED = frozenset((*CANONICAL_FIELDS, *EXTRA_FIELDS))
PROVENANCE = frozenset(('source_row', 'source_file', 'source_sha256', 'import_batch_id'))
SCHEMA = (
    'CREATE TABLE tasks (task_id TEXT PRIMARY KEY, source TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL, status TEXT NOT NULL, processed INTEGER NOT NULL DEFAULT 0, byte_offset INTEGER NOT NULL DEFAULT 0, prefix_hash TEXT NOT NULL, reason TEXT, manifest TEXT, started_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)',
    'CREATE INDEX task_lookup ON tasks(source,sha256,status)',
    'CREATE TABLE staged (task_id TEXT NOT NULL, line INTEGER NOT NULL, identity TEXT NOT NULL, fingerprint TEXT NOT NULL, payload TEXT NOT NULL, fallback INTEGER NOT NULL, PRIMARY KEY(task_id,line))',
    'CREATE TABLE messages (identity TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, payload TEXT NOT NULL, task_id TEXT NOT NULL, line INTEGER NOT NULL)',
    'CREATE TABLE conflicts (task_id TEXT NOT NULL, line INTEGER NOT NULL, identity TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(task_id,line))',
)


def _json(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(',', ':'))


def _check(cancel):
    if cancel is not None and cancel.is_set():
        raise ImportCancelled('Import cancelled')


def _failure(exc):
    if isinstance(exc, (ImportCancelled, KeyboardInterrupt)):
        return 'cancelled', str(exc) or 'Import cancelled by keyboard interrupt'
    return 'failed', str(exc) or type(exc).__name__


@contextmanager
def _writer(path):
    # Persistent empty sidecar: deleting it on release races the next writer.
    # Advisory lock is released by the OS even after a process crash.
    lockpath = path.with_name(path.name + '.writer.lock')
    with lockpath.open('a+b') as lock:
        lock.seek(0)
        try:
            if os.name == 'nt':
                import msvcrt
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise RuntimeError('Archive writer busy') from exc
        yield


def _signature(db):
    return (db.execute('PRAGMA application_id').fetchone()[0] == APP_ID
            and db.execute('PRAGMA user_version').fetchone()[0] == 1
            and {r[0] for r in db.execute('SELECT sql FROM sqlite_master WHERE sql IS NOT NULL')} == set(SCHEMA))


@contextmanager
def _archive(path):
    if path.exists():
        # Immutable probe cannot replay/delete journals belonging to another DB.
        with closing(sqlite3.connect(path.as_uri() + '?mode=ro&immutable=1', uri=True)) as probe:
            if not _signature(probe):
                raise ValueError('Not a dedicated incremental archive')
    else:
        # A missing main database cannot own existing SQLite sidecars. SQLite
        # may otherwise overwrite or unlink an unrelated rollback journal.
        if any(os.path.lexists(path.with_name(path.name + suffix))
               for suffix in ('-journal', '-wal', '-shm')):
            raise ValueError('Refusing new archive with pre-existing SQLite sidecars')
        # Never expose an empty/half-initialized archive at the user's path.
        tmp = path.with_name('.incremental-' + uuid.uuid4().hex + '.tmp')
        os.close(os.open(tmp, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
        try:
            with closing(sqlite3.connect(tmp)) as init, init:
                init.execute('BEGIN IMMEDIATE')
                for sql in SCHEMA:
                    init.execute(sql)
                init.execute(f'PRAGMA application_id={APP_ID}')
                init.execute('PRAGMA user_version=1')
            if os.name == 'nt':
                os.rename(tmp, path)  # no overwrite on Windows
            else:
                os.link(tmp, path)  # atomic create-if-absent
        finally:
            tmp.unlink(missing_ok=True)
    with closing(sqlite3.connect(path.as_uri() + '?mode=rw', uri=True)) as db:
        if not _signature(db):
            raise ValueError('Invalid archive schema')
        yield db


def _stamp(s):
    # Windows stat(path) and fstat(fd) may disagree on ctime (creation/change).
    return s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, None if os.name == 'nt' else s.st_ctime_ns


def _consistent(f, path, stamp):
    if _stamp(os.fstat(f.fileno())) != stamp or _stamp(path.stat()) != stamp:
        raise ValueError('Source changed during import')


def _hash(f, cancel, length=None):
    h = hashlib.sha256()
    while length is None or length > 0:
        _check(cancel)
        block = f.read(min(length, 1 << 20) if length is not None else 1 << 20)
        if not block:
            if length:
                raise ValueError('Source truncated')
            break
        h.update(block)
        if length is not None:
            length -= len(block)
    return h


def _record(raw, line, digest, offset):
    try:
        row = json.loads(raw.decode('utf-8-sig' if offset == 0 else 'utf-8'), object_pairs_hook=unique_object)
        if not isinstance(row, dict) or not REQUIRED.issubset(row) or row['schema_version'] != SCHEMA_VERSION:
            raise ValueError('Expected a complete stage-3 message object')
        source = ChatSource(row['source'])
        if row['source_message_id'] != row['native_message_id']:
            raise ValueError('Inconsistent native message ID aliases')
        payload = _json(row)
        ids = [row[k] for k in ('account_id', 'conversation_id', 'native_message_id')]
        stable = (all(type(v) is str and v.strip().lower() not in ('', '0', 'none', 'null') for v in ids)
                  and not ids[1].lower().startswith('file:'))
        key = ['native', source, *ids] if stable else ['position', digest, offset]
        # Only export provenance is ignored; archive the entire original row.
        comparable = {k: v for k, v in row.items() if k not in PROVENANCE}
        fingerprint = hashlib.sha256(_json(comparable).encode('utf-8')).hexdigest()
        return line, _json(key), fingerprint, payload, int(not stable)
    except (ValueError, TypeError) as exc:
        raise ValueError(f'Invalid JSONL at line {line}: {exc}') from exc


def _expected_export(src):
    manifest = src.with_name('manifest.json')
    if src.name != 'messages.jsonl' or not manifest.exists():
        return None
    with manifest.open('rb') as stream:
        raw = stream.read((16 << 20) + 1)
    if len(raw) > 16 << 20:
        raise ValueError('Export manifest exceeds 16 MiB')
    try:
        doc = json.loads(raw, object_pairs_hook=unique_object)
        entry = doc['outputs']['messages.jsonl']
        digest, size, count = entry['sha256'], entry['bytes'], doc['exported_rows']
        if doc['schema_version'] != SCHEMA_VERSION or type(size) is not int or size <= 0 or type(count) is not int or count <= 0 or not isinstance(digest, str) or len(digest) != 64:
            raise ValueError('Invalid fields')
        return digest, size, count
    except (KeyError, TypeError, ValueError) as exc:
        raise ValueError('Invalid stage-3 export manifest') from exc


def ingest_jsonl(source, archive, *, progress=None, cancel=None, batch_size=500):
    """Return published task manifest; raise on cancellation, invalid input or I/O failure.

    ``processed`` counts physical JSONL records, including duplicates/conflicts.
    A progress callback runs synchronously outside each committed staging transaction.
    Retry using the same resolved source path and identical bytes to resume.
    """
    if type(batch_size) is not int or batch_size < 1:
        raise ValueError('batch_size must be a positive integer')
    src, dest = Path(source).resolve(strict=True), Path(archive).resolve()
    if not src.is_file() or (dest.exists() and (not dest.is_file() or src.samefile(dest))):
        raise ValueError('Expected separate regular source and archive files')
    for suffix in ('-journal', '-wal', '-shm', '.writer.lock'):
        sidecar = dest.with_name(dest.name + suffix)
        if sidecar.exists() and src.samefile(sidecar):
            raise ValueError('Source overlaps an archive sidecar')
    with _writer(dest), _archive(dest) as db, src.open('rb') as f:
        s = os.fstat(f.fileno())
        if not stat.S_ISREG(s.st_mode):
            raise ValueError('Expected regular source')
        stamp = _stamp(s)
        try:
            digest = _hash(f, cancel).hexdigest()
            expected = _expected_export(src)
            if not s.st_size or (expected and expected[:2] != (digest, s.st_size)):
                raise ValueError('Empty or incomplete JSONL: export manifest mismatch')
            _consistent(f, src, stamp)
        except (Exception, KeyboardInterrupt) as exc:
            with db:
                status, reason = _failure(exc)
                db.execute('INSERT INTO tasks(task_id,source,sha256,size,status,prefix_hash,reason) VALUES(?,?,?,?,?,?,?)', (uuid.uuid4().hex, str(src), '', s.st_size, status, '', reason))
            raise
        f.seek(0)
        pending = db.execute("SELECT task_id,sha256 FROM tasks WHERE source=? AND status IN ('running','cancelled') AND sha256!='' ORDER BY rowid DESC LIMIT 1", (str(src),)).fetchone()
        if pending and pending[1] != digest:
            raise ValueError(f'Source changed since checkpoint {pending[0]}; restore original bytes or import using another path')
        prior = db.execute("SELECT task_id,processed,byte_offset,prefix_hash FROM tasks WHERE source=? AND sha256=? AND status IN ('running','failed','cancelled') ORDER BY rowid DESC LIMIT 1", (str(src), digest)).fetchone()
        if prior:
            task, processed, offset, prefix = prior
        else:
            task, processed, offset, prefix = uuid.uuid4().hex, 0, 0, hashlib.sha256().hexdigest()
        with db:
            if prior:
                # Single writer: rowid orders attempts, task_id identifies evidence.
                # Promote a resumed task above any newer preflight failure.
                db.execute("UPDATE tasks SET rowid=(SELECT MAX(rowid)+1 FROM tasks), status='running',reason=NULL,updated_at=CURRENT_TIMESTAMP WHERE task_id=?", (task,))
            else:
                db.execute("INSERT INTO tasks(task_id,source,sha256,size,status,prefix_hash) VALUES(?,?,?,?,'running',?)", (task, str(src), digest, s.st_size, prefix))
        try:
            # Revalidate the committed prefix without decoding or restaging it.
            h = _hash(f, cancel, offset)
            if h.hexdigest() != prefix:
                # A transient edit may have contaminated a prior uncompleted batch.
                with db:
                    db.execute('DELETE FROM staged WHERE task_id=?', (task,))
                    db.execute('UPDATE tasks SET processed=0,byte_offset=0,prefix_hash=? WHERE task_id=?', (hashlib.sha256().hexdigest(), task))
                raise ValueError('Checkpoint prefix mismatch; checkpoint reset')
            while offset < s.st_size:
                batch = []
                batch_bytes = 0
                for _ in range(batch_size):
                    _check(cancel)
                    raw = f.readline(MAX_LINE_BYTES + 1)
                    if len(raw) > MAX_LINE_BYTES:
                        raise ValueError(f'Invalid JSONL at line {processed + 1}: record too large')
                    if not raw:
                        break
                    batch.append((task, *_record(raw, processed + 1, digest, offset)))
                    processed += 1
                    offset += len(raw)
                    h.update(raw)
                    batch_bytes += len(raw)
                    if batch_bytes >= MAX_BATCH_BYTES:
                        break
                _consistent(f, src, stamp)
                if not batch:
                    raise ValueError('Unexpected end of source')
                with db:
                    db.executemany('INSERT INTO staged VALUES(?,?,?,?,?,?)', batch)
                    db.execute('UPDATE tasks SET processed=?,byte_offset=?,prefix_hash=?,updated_at=CURRENT_TIMESTAMP WHERE task_id=?', (processed, offset, h.hexdigest(), task))
                if progress is not None:
                    progress(dict(task_id=task, processed=processed, byte_offset=offset, size=s.st_size))
            if h.hexdigest() != digest or offset != s.st_size:
                raise ValueError('Source digest changed during import')
            if expected and processed != expected[2]:
                raise ValueError('Record count differs from export manifest')
            added = unchanged = conflicts = fallback = 0
            with db:
                db.execute('BEGIN IMMEDIATE')
                for line, key, fp, payload, uncertain in db.execute('SELECT line,identity,fingerprint,payload,fallback FROM staged WHERE task_id=? ORDER BY line', (task,)):
                    _check(cancel)
                    fallback += uncertain
                    cur = db.execute('INSERT OR IGNORE INTO messages VALUES(?,?,?,?,?)', (key, fp, payload, task, line))
                    if cur.rowcount:
                        added += 1
                    elif db.execute('SELECT fingerprint FROM messages WHERE identity=?', (key,)).fetchone()[0] == fp:
                        unchanged += 1
                    else:
                        conflicts += 1
                        db.execute('INSERT INTO conflicts VALUES(?,?,?,?)', (task, line, key, payload))
                if added + unchanged + conflicts != processed:
                    raise ValueError('Checkpoint count differs from staged rows; nothing published')
                total = db.execute('SELECT count(*) FROM messages').fetchone()[0]
                result = dict(status='complete', task_id=task, source=str(src), sha256=digest, size=s.st_size, processed=processed, added=added, unchanged=unchanged, conflicts=conflicts, fallback=fallback, total=total)
                db.execute('DELETE FROM staged WHERE task_id=?', (task,))
                db.execute("UPDATE tasks SET status='complete',manifest=?,updated_at=CURRENT_TIMESTAMP WHERE task_id=?", (_json(result), task))
                f.seek(0)
                if _hash(f, cancel).hexdigest() != digest:
                    raise ValueError('Source changed before publication')
                if _expected_export(src) != expected:
                    raise ValueError('Export manifest changed before publication')
                _consistent(f, src, stamp)
                _check(cancel)
            return result
        except (Exception, KeyboardInterrupt) as exc:
            with db:
                # An interrupt just after COMMIT must not relabel published evidence.
                db.execute("UPDATE tasks SET status=?,reason=?,updated_at=CURRENT_TIMESTAMP WHERE task_id=? AND status='running'", (*_failure(exc), task))
            raise


def task_status(archive, task_id=None):
    """Read a checkpoint (latest if omitted); None if no matching task exists."""
    uri = Path(archive).resolve(strict=True).as_uri() + '?mode=ro'
    with closing(sqlite3.connect(uri, uri=True)) as db:
        if not _signature(db):
            raise ValueError('Not a dedicated incremental archive')
        db.row_factory = sqlite3.Row
        row = (db.execute('SELECT * FROM tasks ORDER BY rowid DESC LIMIT 1') if task_id is None
               else db.execute('SELECT * FROM tasks WHERE task_id=?', (task_id,))).fetchone()
        if row is None:
            return None
        result = dict(row)
        if result['manifest'] is not None:
            result['manifest'] = json.loads(result['manifest'])
        return result
