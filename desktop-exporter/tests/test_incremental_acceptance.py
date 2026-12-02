"""Synthetic, disk-isolated acceptance tests for the desktop JSONL archive."""
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from incremental import ingest_jsonl
from adapter_core import canonicalize
from exporter import convert


def message(i):
    # Every adjacent pair has the same author, conversation, time and text.
    raw = dict(native_message_id=str(i + 1), conversation_id='room@chatroom',
               account_id='self', sender_id='peer', is_self=False, timestamp=1704067200,
               message_type='text', content=f'合成消息 {i // 2}', source_row=i + 1)
    return canonicalize(raw, 'generic', 'synthetic.jsonl', 'a' * 64, 'batch')


def write_rows(path, rows):
    with path.open('w', encoding='utf-8', newline='\n') as f:
        for row in rows:
            f.write(json.dumps(row, ensure_ascii=False, separators=(',', ':')) + '\n')


def fixture(path, count):
    write_rows(path, (message(i) for i in range(count)))
    return path


def visible(db):
    with closing(sqlite3.connect(db.as_uri() + '?mode=ro', uri=True)) as conn:
        for (payload,) in conn.execute("SELECT payload FROM messages ORDER BY json_extract(payload, '$.source_row')"):
            yield json.loads(payload)


def crash(source, db, checkpoint):
    def stop(event):
        if event['processed'] >= 2048:
            checkpoint.write_text(str(event['processed']), encoding='ascii')
            os._exit(73)  # No finally, close, or application-level cancellation.
    ingest_jsonl(source, db, progress=stop, batch_size=128)


class IncrementalAcceptance(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.db = self.root / 'archive.sqlite'

    def counts(self, result, added, unchanged, total):
        for name, expected in dict(status='complete', added=added, unchanged=unchanged,
                                   conflicts=0, total=total).items():
            self.assertEqual(result[name], expected, name)

    def contents(self, db, count):
        rows = visible(db)
        with closing(rows):
            for i in range(count):
                self.assertEqual(next(rows, None), message(i), f'visible row {i}')
            self.assertIsNone(next(rows, None), 'unexpected extra visible row')

    def test_cumulative_and_replay(self):
        def export(count):
            path = self.root / f'raw-{count}.jsonl'
            write_rows(path, (dict(id=str(i+1), account_id='self', conversation_id='room@chatroom',
                                   sender_id='peer', type='text', timestamp=1704067200,
                                   content=f'合成消息 {i // 2}') for i in range(count)))
            dest, _ = convert([path], self.root / 'exports')
            return dest / 'messages.jsonl'
        first, cumulative = export(20000), export(20500)
        self.counts(ingest_jsonl(first, self.db), 20000, 0, 20000)
        self.counts(ingest_jsonl(cumulative, self.db), 500, 20000, 20500)
        self.counts(ingest_jsonl(cumulative, self.db), 0, 20500, 20500)
        with closing(visible(self.db)) as archived:
            for path, skip in ((first, 0), (cumulative, 20000)):
                with path.open(encoding='utf-8') as stream:
                    for i, line in enumerate(stream):
                        if i >= skip:
                            self.assertEqual(next(archived), json.loads(line))
            self.assertIsNone(next(archived, None))

    def test_capacity(self):
        source = fixture(self.root / 'boundary.jsonl', 60000)
        self.counts(ingest_jsonl(source, self.db), 60000, 0, 60000)
        self.contents(self.db, 60000)

    def test_process_death_then_resume(self):
        seed = fixture(self.root / 'seed.jsonl', 64)
        source = fixture(self.root / 'full.jsonl', 4096)
        mark = self.root / 'checkpoint.txt'
        self.counts(ingest_jsonl(seed, self.db), 64, 0, 64)
        child = subprocess.run([sys.executable, __file__, '--crash', str(source), str(self.db), str(mark)],
                               capture_output=True, timeout=120)
        self.assertEqual(child.returncode, 73, child.stderr.decode(errors='replace'))
        checkpoint = int(mark.read_text(encoding='ascii'))
        self.assertEqual(checkpoint, 2048)
        self.contents(self.db, 64)  # Staged new rows may not leak through messages.
        events = []
        result = ingest_jsonl(source, self.db, batch_size=128,
                              progress=lambda event: events.append(event['processed']))
        self.assertTrue(events)
        self.assertGreater(events[0], checkpoint)
        self.counts(result, 4032, 64, 4096)
        control = self.root / 'uninterrupted.sqlite'
        self.counts(ingest_jsonl(source, control, batch_size=128), 4096, 0, 4096)
        # Both archives must match the same complete ordered sequence, including content.
        self.contents(control, 4096)
        self.contents(self.db, 4096)

    def test_process_death_inside_publication(self):
        source = fixture(self.root / 'full.jsonl', 4096)
        child = subprocess.run([sys.executable, __file__, '--crash-publish', str(source), str(self.db)],
                               capture_output=True, timeout=120)
        self.assertEqual(child.returncode, 74, child.stderr.decode(errors='replace'))
        # Recovery must undo the uncommitted manifest, inserts and staging deletion.
        events = []
        self.counts(ingest_jsonl(source, self.db, progress=events.append), 4096, 0, 4096)
        self.assertEqual(events, [])  # all records were already checkpointed
        self.contents(self.db, 4096)

    def test_ambiguous_native_ids_and_conflict(self):
        source = self.root / 'ambiguous.jsonl'
        rows = [dict(message(i), native_message_id=None, source_message_id=None) for i in range(2)]
        write_rows(source, rows)
        self.counts(ingest_jsonl(source, self.db), 2, 0, 2)
        self.assertEqual(list(visible(self.db)), rows)
        other = self.root / 'other.sqlite'
        write_rows(source, [message(0)])
        self.counts(ingest_jsonl(source, other), 1, 0, 1)
        edited = self.root / 'edited.jsonl'
        write_rows(edited, [dict(message(0), content='合成冲突')])
        result = ingest_jsonl(edited, other)
        self.assertEqual(result['conflicts'], 1)
        self.assertEqual(result['added'], 0)
        self.contents(other, 1)  # A conflict must not replace the archived original.

    def test_malformed_input_never_published(self):
        source = fixture(self.root / 'repair.jsonl', 64)
        self.counts(ingest_jsonl(source, self.db), 64, 0, 64)
        fixture(source, 512)
        with source.open('ab') as f:
            f.write(b'{bad-json\n')
        try:
            outcome = ingest_jsonl(source, self.db, batch_size=64)
        except Exception as exc:
            self.assertTrue(str(exc).strip(), 'failure should report a reason')
        else:
            self.assertNotEqual(outcome['status'], 'complete')
        self.contents(self.db, 64)
        fixture(source, 512)
        self.counts(ingest_jsonl(source, self.db, batch_size=64), 448, 64, 512)
        self.contents(self.db, 512)


if __name__ == '__main__':
    if sys.argv[1:2] == ['--crash']:
        crash(*(Path(arg) for arg in sys.argv[2:]))
    elif sys.argv[1:2] == ['--crash-publish']:
        import incremental
        original = incremental._hash
        def interrupt(f, cancel, length=None):
            if length is None and interrupt.seen:
                os._exit(74)  # final source check inside BEGIN IMMEDIATE
            if length is None:
                interrupt.seen = True
            return original(f, cancel, length)
        interrupt.seen = False
        incremental._hash = interrupt
        ingest_jsonl(*sys.argv[2:])
    else:
        unittest.main()
