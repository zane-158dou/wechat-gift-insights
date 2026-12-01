import json, sqlite3, tempfile, unittest
from contextlib import closing
from pathlib import Path
from exporter import convert, ExportError

class TestV02(unittest.TestCase):
    def test_plaintext_sqlite(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d); path=root/'export.db'
            with closing(sqlite3.connect(path)) as conn, conn:
                conn.execute('CREATE TABLE shili_messages (conversation_id TEXT, sender_id TEXT, sender TEXT, is_self INTEGER, is_group INTEGER, timestamp TEXT, type TEXT, content TEXT, serverId TEXT, replyToServerId TEXT, quotedContent TEXT)')
                conn.executemany('INSERT INTO shili_messages VALUES (?,?,?,?,?,?,?,?,?,?,?)', [('peer','me','A',1,0,'2026-12-01T10:00:00+08:00','text','hello','90071992547409931','',''),('peer','peer','B',0,0,'2026-12-01T10:01:00+08:00','text','reply','90071992547409932','90071992547409931','hello')])
            before=path.read_bytes(); dest,m=convert([path],root/'out'); self.assertEqual(path.read_bytes(),before)
            self.assertEqual(m['exported_rows'],2); item=m['shili_private_chat_files'][0]; self.assertEqual(item['status'],'ready')
            rows=json.loads((dest/item['file']).read_text(encoding='utf-8'))['blob_data']['messages'];self.assertEqual(rows[1]['replyToServerId'],'90071992547409931');self.assertEqual(rows[1]['quotedContent'],'hello')
            path.unlink(); self.assertFalse(path.exists())
    def test_reject_non_exchange_database(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d); path=root/'unknown.db'
            with closing(sqlite3.connect(path)) as conn, conn:conn.execute('CREATE TABLE x (value TEXT)')
            with self.assertRaises(ExportError):convert([path],root/'out')
            self.assertEqual(list((root/'out').iterdir()),[])
            path.unlink(); self.assertFalse(path.exists())
    def test_reject_encrypted_database(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d); path=root/'unknown.db';path.write_bytes(b'not sqlite')
            with self.assertRaises(ExportError):convert([path],root/'out')
    def test_same_filename_different_sources(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d); p=root/'a';q=root/'b';p.mkdir();q.mkdir(); a=p/'same.json';b=q/'same.json'
            common={'sender':'A','text':'hello'}
            a.write_text(json.dumps([common]));b.write_text(json.dumps([common,{'sender':'B','text':'reply'}]))
            _,m=convert([a,b],root/'out');self.assertEqual(m['exported_rows'],3)
