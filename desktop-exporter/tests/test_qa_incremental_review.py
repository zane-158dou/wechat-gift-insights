"""Black-box checks using synthetic local files; no exporter implementation oracle."""
from contextlib import closing
import hashlib
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from adapter_core import canonicalize
from incremental import ingest_jsonl, task_status


class IndependentArchiveQA(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.src = self.root / 'messages.jsonl'
        self.db = self.root / 'archive.sqlite'

    def row(self, native, body, **scope):
        raw = dict(account_id='a', conversation_id='c', source_row=1,
                   native_message_id=native, content=body, message_type='text')
        raw.update(scope)
        return canonicalize(raw, 'generic', 'fixture', 'a'*64, 'batch')

    def write(self, rows):
        self.src.write_bytes(b''.join((json.dumps(r) + '\n').encode() for r in rows))

    def check_manifest_race(self, initially_present):
        self.write([self.row('1', 'seed')])
        ingest_jsonl(self.src, self.db)
        self.write([self.row('2', 'added'), self.row('1', 'conflict')])
        body = self.src.read_bytes()
        manifest = self.src.with_name('manifest.json')
        doc = dict(schema_version='shili.chat.v2', exported_rows=2, outputs={
            'messages.jsonl': dict(bytes=len(body), sha256=hashlib.sha256(body).hexdigest())})
        if initially_present:
            manifest.write_text(json.dumps(doc))
        def change(_):
            manifest.write_text(json.dumps(dict(doc, exported_rows=3)))
        with self.assertRaises(ValueError):
            ingest_jsonl(self.src, self.db, progress=change)
        status = task_status(self.db)
        self.assertEqual((status['status'], status['manifest']), ('failed', None))
        with closing(sqlite3.connect(self.db)) as db:
            self.assertEqual(tuple(db.execute(f'SELECT count(*) FROM {table}').fetchone()[0]
                                   for table in ('messages','conflicts','staged')), (1,0,2))
        manifest.write_text(json.dumps(doc))
        ok = ingest_jsonl(self.src, self.db)
        self.assertEqual((ok['task_id'], ok['added'], ok['conflicts']), (status['task_id'],1,1))

    def test_manifest_replaced_after_checkpoint(self):
        self.check_manifest_race(True)

    def test_manifest_appears_after_checkpoint(self):
        self.check_manifest_race(False)

    def test_new_archive_must_not_consume_existing_sidecar(self):
        self.write([self.row('1', 'seed')])
        journal = self.db.with_name(self.db.name + '-journal')
        journal.write_bytes(b'unrelated data')
        try:
            ingest_jsonl(self.src, self.db)
        except ValueError:
            pass
        self.assertTrue(journal.is_file(), 'unrelated file removed')
        self.assertEqual(journal.read_bytes(), b'unrelated data')
        self.assertFalse(self.db.exists())

    def test_permuted_merge_first_winner_sql_oracle(self):
        # Full payloads checked independently of the implementation's key/hash.
        a = self.row('001', 'same')
        b = self.row('1', 'same')
        c = self.row('001', 'same', account_id='b')
        x = self.row(None, 'ambiguous')
        edited = self.row('001', 'different')
        original = [a,b,c,x,x]
        self.write(original)
        ingest_jsonl(self.src, self.db)
        self.write([edited,c,b,dict(a, source_row=7),x])
        result = ingest_jsonl(self.src, self.db)
        self.assertEqual(tuple(result[k] for k in ('added','unchanged','conflicts','total')), (1,3,1,6))
        with closing(sqlite3.connect(self.db)) as db:
            rows = [json.loads(r[0]) for r in db.execute('SELECT payload FROM messages ORDER BY rowid')]
            conflicts = [json.loads(r[0]) for r in db.execute('SELECT payload FROM conflicts')]
        self.assertEqual((rows,conflicts), (original+[x],[edited]))
