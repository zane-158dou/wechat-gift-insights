"""Synthetic boundary tests for the streaming adapter layer."""
import io
import json
from pathlib import Path
import sqlite3
import struct
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import adapter_generic as generic
import adapter_streams as streams
import adapter_wda_moect as native
import adapter_wetrace as trace


class StreamTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.p = Path(temp.name) / 'messages.jsonl'

    def test_line_read_stops_before_tail(self):
        f = io.BytesIO(b'a' * 1024)
        with self.assertRaises(ValueError): streams.read_line(f, 32)
        self.assertEqual(f.tell(), 33)

    def test_generic_encoded_line_boundary_and_physical_locator(self):
        row = json.dumps({'sender':'a','text':'你好'}, ensure_ascii=False).encode() + b'\r\n'
        self.p.write_bytes(b'\xef\xbb\xbf\n' + row + b' ' * 1024)
        with patch.object(generic, 'LINE_LIMIT', len(row)):
            self.assertEqual(generic.detect(self.p), 'generic')
            rows = generic.iter_rows(self.p, 'generic')
            self.assertEqual(next(rows)['source_row'], 2)
            with self.assertRaisesRegex(ValueError, 'line limit'): next(rows)

    def test_moect_header_body_and_late_count(self):
        header = json.dumps({'metadata':dict(application='Moect', version='1', exported_at='now', name='P', session='p', count=2)}).encode() + b'\n'
        row = b'{"session":"p","type":1,"is_sender":true,"text":"x","create_time":1}\n'
        self.p.write_bytes(header + row)
        with patch.object(native, 'LINE_LIMIT', len(header)-1), self.assertRaisesRegex(ValueError, 'line limit'):
            native.detect(self.p)
        with patch.object(native, 'LINE_LIMIT', len(header)):
            self.assertEqual(native.detect(self.p), 'moect')
            rows = native.iter_rows(self.p, 'moect')
            self.assertEqual(next(rows)['source_row'], 2)
            with self.assertRaisesRegex(ValueError, 'count mismatch'): next(rows)
            self.p.write_bytes(header + row + b'x' * (len(header)+1))
            rows = native.iter_rows(self.p, 'moect'); next(rows)
            with self.assertRaisesRegex(ValueError, 'line limit'): next(rows)

    def test_plain_document_limit_and_detection_probe(self):
        self.p = self.p.with_suffix('.json')
        self.p.write_bytes(b'[{"sender":"a","text":"b"}]')
        with patch.object(generic, 'JSON_LIMIT', self.p.stat().st_size-1), self.assertRaises(ValueError):
            next(generic.iter_rows(self.p, 'generic'))
        with patch.object(native, '_read', side_effect=AssertionError): self.assertIsNone(native.detect(self.p))

    def archive(self, names, method=zipfile.ZIP_STORED):
        self.p = self.p.with_suffix('.zip')
        with zipfile.ZipFile(self.p, 'w', method) as z:
            for name, data in names: z.writestr(name, data)

    def test_directory_rejected_before_index_allocation(self):
        self.archive([('data.js', b'x'), ('extra', b'y')])
        original = bytearray(self.p.read_bytes())
        for count, limit, cd_limit in [(1,10,4096),(2,1,4096),(2,10,64)]:
            with self.subTest(count=count, limit=limit, cd_limit=cd_limit):
                data = original.copy(); struct.pack_into('<2H', data, len(data)-14, count, count)
                self.p.write_bytes(data)
                with patch.object(zipfile, 'ZipFile', side_effect=AssertionError), self.assertRaises(ValueError):
                    with streams.open_zip(self.p, 4096, limit, cd_limit): pass

    def test_archive_names_and_mixed_formats(self):
        root = [('data.js', b'window.CHAT_DATA=[];')]
        for names in [['../other'], ['DATA.JS'], ['NUL.txt'], ['a','a/file'], ['a/file','A/file2'],
                      ['manifest.json','conversations/peer/messages.json'], ['conversations/peer/messages.json']]:
            with self.subTest(names=names):
                self.archive(root + [(name,b'{}') for name in names])
                self.assertIsNone(trace.detect(self.p))
                with self.assertRaises(ValueError): native.detect(self.p)

    def test_selected_member_size_and_crc(self):
        for method in [zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED]:
            self.archive([('manifest.json', b'{"valid":true}')], method)
            with native._zip(self.p) as z:
                info = z.getinfo('manifest.json')
                self.assertEqual(native._zip_json(z, info, info.file_size), {'valid':True})
                with self.assertRaises(ValueError): native._zip_json(z, info, info.file_size-1)
            # A damaged stored body with intact metadata must fail actual CRC validation.
            if method == zipfile.ZIP_STORED:
                self.p.write_bytes(self.p.read_bytes().replace(b'true',b'null'))
                with native._zip(self.p) as z, self.assertRaises(ValueError): native._zip_json(z, 'manifest.json', 64)

    def test_wda_iteration_reads_each_selected_document_once(self):
        doc_name = 'conversations/peer/messages.json'
        manifest = dict(format='json',schemaVersion=1,exportId='x',account='a',stats={'messageCount':1})
        doc = dict(schemaVersion=1,account='a',exportedAt='x',filters={},conversation=dict(username='peer',displayName='P',isGroup=False),
                   messages=[dict(type=1,createTime=1,isSent=True,content='hello')])
        self.archive([('manifest.json',json.dumps(manifest)),(doc_name,json.dumps(doc)),('media/ignored',b'anything')], zipfile.ZIP_DEFLATED)
        with patch.object(native, 'selected_bytes', wraps=streams.selected_bytes) as read:
            row, = native.iter_rows(self.p, 'wda')
            self.assertEqual((row['source_file'],row['source_row'],row['content']), (doc_name,1,'hello'))
            self.assertEqual([call.args[1].filename for call in read.call_args_list], ['manifest.json',doc_name])

    def test_sqlite_requires_standalone_snapshot(self):
        self.p = self.p.with_suffix('.sqlite')
        db = sqlite3.connect(self.p)
        try:
            db.execute('CREATE TABLE shili_messages(conversation_id,sender_id,sender,is_self,is_group,timestamp,type,content)')
            db.execute("INSERT INTO shili_messages VALUES ('peer','a','A',0,0,1,'text','hi')")
            db.commit()
        finally:
            db.close()
        for suffix in ('-wal', '-journal'):
            with self.subTest(suffix=suffix):
                sidecar = Path(str(self.p) + suffix)
                sidecar.touch()
                self.assertEqual(generic.detect(self.p), 'generic')
                sidecar.write_bytes(b'x')
                for check in (generic.check_sqlite_snapshot, generic.detect, lambda p: list(generic.iter_rows(p, 'generic'))):
                    with self.assertRaisesRegex(ValueError, 'standalone SQLite snapshot'): check(self.p)
                sidecar.unlink()

    def test_csv_multiline_byte_budgets(self):
        self.p = self.p.with_suffix('.csv')
        for ending in (b'\r', b'\n', b'\r\n'):
            header = b'\xef\xbb\xbfsender,text' + ending
            first = 'A,"你好你好'.encode() + ending
            last = b'bye"' + ending
            record = first + last
            self.p.write_bytes(header + record + ending + record)
            with patch.object(generic,'CSV_LINE_LIMIT',len(first)), patch.object(generic,'CSV_RECORD_LIMIT',len(record)):
                rows = list(generic.iter_rows(self.p,'generic'))
                self.assertEqual([r['source_row'] for r in rows], [2,3])
                self.assertEqual(rows[0]['content'], '你好你好' + ending.decode() + 'bye')
            for line, logical in [(len(first)-1,len(record)),(len(first),len(record)-1)]:
                with patch.object(generic,'CSV_LINE_LIMIT',line), patch.object(generic,'CSV_RECORD_LIMIT',logical):
                    with self.assertRaisesRegex(ValueError,'byte limit'): generic.detect(self.p)
        self.p.write_bytes(b'sender,text\nA,"' + b'x\n'*1000)
        with patch.object(generic,'CSV_RECORD_LIMIT',32), self.assertRaisesRegex(ValueError,'byte limit'):
            generic.detect(self.p)
