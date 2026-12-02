import json
from contextlib import closing
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import incremental
from adapter_core import canonicalize


class IncrementalTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.src = Path(temp.name) / 'messages.jsonl'
        self.db = Path(temp.name) / 'records.db'
        self.msg = canonicalize(dict(source_row=1, native_message_id='s', account_id='a', conversation_id='c', content='你好'), 'generic', 'source.jsonl', 'a'*64, 'batch')

    def write(self, rows):
        with self.src.open('w', encoding='utf-8', newline='\n') as out:
            for row in rows:
                out.write(json.dumps(row, ensure_ascii=False) + '\n')

    def query(self, sql):
        with closing(sqlite3.connect(self.db)) as db:
            return db.execute(sql).fetchall()

    def ingest(self, **opts):
        return incremental.ingest_jsonl(self.src, self.db, **opts)

    def test_identity_scope_conflict_fallback_and_manifest(self):
        rows = [self.msg, dict(self.msg, source_sha256='b'*64, import_batch_id='new', source_row=42), dict(self.msg, content='edited'), dict(self.msg, account_id='b'), dict(self.msg, conversation_id='b'), dict(self.msg, source='wda')]
        rows.extend([dict(self.msg, account_id=None), dict(self.msg, native_message_id=None, source_message_id=None), dict(self.msg, native_message_id=None, source_message_id=None)])
        self.write(rows)
        result = self.ingest()
        self.assertEqual([result[k] for k in ('added', 'unchanged', 'conflicts', 'fallback', 'total')], [7, 1, 1, 3, 7])
        self.assertEqual(incremental.task_status(self.db, result['task_id'])['manifest'], result)
        self.assertEqual(json.loads(self.query('SELECT manifest FROM tasks')[0][0]), result)
        self.assertEqual(json.loads(self.query('SELECT payload FROM conflicts')[0][0])['content'], 'edited')
        self.assertEqual(json.loads(self.query('SELECT payload FROM messages WHERE line=1')[0][0]), self.msg)
        self.assertEqual(self.ingest()['added'], 0)
        self.write(rows + [dict(self.msg, native_message_id='end', source_message_id='end')])
        self.assertEqual(self.ingest()['added'], 4)  # new digest retains uncertain rows

    def test_cancel_checkpoint_resume_and_writer(self):
        self.write(dict(self.msg, native_message_id=str(i+1), source_message_id=str(i+1)) for i in range(7))
        stop = threading.Event()
        def committed(event):
            self.assertEqual(event['processed'], 3)
            self.assertEqual(self.query('SELECT processed,byte_offset FROM tasks'), [(3, event['byte_offset'])])
            self.assertEqual(self.query('SELECT count(*) FROM staged'), [(3,)])
            self.assertEqual(self.query('SELECT count(*) FROM messages'), [(0,)])
            with self.assertRaisesRegex(RuntimeError, 'writer busy'):
                self.ingest()
            stop.set()
        with self.assertRaises(incremental.ImportCancelled):
            self.ingest(progress=committed, batch_size=3, cancel=stop)
        self.assertEqual(self.query('SELECT status FROM tasks'), [('cancelled',)])
        original = self.src.read_bytes()
        self.write([self.msg])
        with self.assertRaisesRegex(ValueError, 'changed since checkpoint'):
            self.ingest()
        self.assertEqual(incremental.task_status(self.db)['status'], 'cancelled')
        self.src.write_bytes(original)
        events = []
        with patch.object(incremental, '_record', wraps=incremental._record) as record:
            self.assertEqual(self.ingest(progress=events.append, batch_size=3)['total'], 7)
            self.assertEqual(record.call_count, 4)
        self.assertEqual([e['processed'] for e in events], [6, 7])
        self.assertEqual(self.query('SELECT status FROM tasks'), [('complete',)])

    def test_keyboard_interrupt_and_latest_resumed_attempt(self):
        self.write([self.msg] * 3)
        def interrupt(_):
            raise KeyboardInterrupt
        with self.assertRaises(KeyboardInterrupt):
            self.ingest(batch_size=1, progress=interrupt)
        a = incremental.task_status(self.db)
        self.assertEqual((a['status'], a['processed']), ('cancelled', 1))
        self.assertTrue(a['reason'])
        with patch.object(incremental, '_hash', side_effect=KeyboardInterrupt), self.assertRaises(KeyboardInterrupt):
            self.ingest()
        b = incremental.task_status(self.db)
        self.assertNotEqual(a['task_id'], b['task_id'])
        self.assertEqual((b['status'], b['processed'], b['sha256']), ('cancelled', 0, ''))
        def check_resuming(event):
            latest = incremental.task_status(self.db)
            self.assertEqual((latest['task_id'], latest['status'], event['processed']), (a['task_id'], 'running', 3))
        result = self.ingest(progress=check_resuming)
        self.assertEqual(result['task_id'], a['task_id'])
        self.assertEqual(incremental.task_status(self.db)['manifest'], result)
        self.assertEqual(incremental.task_status(self.db, b['task_id']), b)

    def test_keyboard_interrupt_in_publication_rolls_back(self):
        self.write([self.msg])
        original = incremental._hash
        def interrupt_final(f, cancel, length=None):
            if length is None and self.query('SELECT count(*) FROM staged') == [(1,)]:
                raise KeyboardInterrupt
            return original(f, cancel, length)
        with patch.object(incremental, '_hash', side_effect=interrupt_final), self.assertRaises(KeyboardInterrupt):
            self.ingest()
        task = incremental.task_status(self.db)
        self.assertEqual((task['status'], task['processed'], task['manifest']), ('cancelled', 1, None))
        self.assertEqual(self.query('SELECT count(*) FROM messages'), [(0,)])
        self.assertEqual(self.ingest()['task_id'], task['task_id'])

    def test_malformed_then_different_digest(self):
        self.write([self.msg])
        self.ingest()
        self.write([dict(self.msg, native_message_id='bad batch', source_message_id='bad batch')])
        with self.src.open('ab') as out:
            out.write(b'not JSON\n')
        with self.assertRaisesRegex(ValueError, 'line 2'):
            self.ingest(batch_size=1)
        self.assertEqual(self.query('SELECT count(*) FROM messages'), [(1,)])
        status, reason, checkpoint = self.query('SELECT status,reason,processed FROM tasks ORDER BY rowid DESC')[0]
        self.assertEqual((status, checkpoint), ('failed', 1))
        self.assertIn('line 2', reason)
        self.write([dict(self.msg, native_message_id='corrected', source_message_id='corrected')])
        self.assertEqual(self.ingest()['total'], 2)
        self.assertNotIn('bad batch', str(self.query('SELECT payload FROM messages')))

    def test_edit_after_last_progress_rolls_back(self):
        self.write([self.msg])
        def mutate(event):
            self.write([dict(self.msg, content='世界')])
        with self.assertRaisesRegex(ValueError, 'Source changed'):
            self.ingest(progress=mutate)
        self.assertEqual(self.query('SELECT count(*) FROM messages'), [(0,)])
        self.assertEqual(self.query('SELECT status FROM tasks'), [('failed',)])

    def test_refuse_external_or_empty_files(self):
        self.write([self.msg])
        with closing(sqlite3.connect(self.db)) as db:
            db.execute('CREATE TABLE messages(payload TEXT)')
        original = self.db.read_bytes()
        for content in (original, b'', b'not sqlite'):
            self.db.write_bytes(content)
            with self.assertRaises((ValueError, sqlite3.DatabaseError)):
                self.ingest()
            self.assertEqual(self.db.read_bytes(), content)
        with self.assertRaises(ValueError):
            incremental.ingest_jsonl(self.src, self.src)

    def test_bounded_line_batch_and_duplicate_keys(self):
        self.write([self.msg]*4)
        events = []
        with patch.object(incremental, 'MAX_BATCH_BYTES', 1):
            self.ingest(batch_size=10**8, progress=events.append)
        self.assertEqual([e['processed'] for e in events], [1,2,3,4])
        for body, error in ((b'a'*(incremental.MAX_LINE_BYTES + 1), 'record too large'),
                            (b'{"content":1,"content":2}', 'Duplicate JSON field')):
            self.src.write_bytes(body)
            with self.assertRaisesRegex(ValueError, error):
                self.ingest()
            self.assertEqual(incremental.task_status(self.db)['status'], 'failed')
            self.assertEqual(self.query('SELECT count(*) FROM messages'), [(1,)])


if __name__ == '__main__':
    unittest.main()
