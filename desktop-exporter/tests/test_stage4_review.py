import json
import tempfile
import unittest
import zipfile
from pathlib import Path

from exporter import ExportError, convert, select_adapter
from save_batch import save_batch, publish_new


class ReviewRegressions(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory(); self.addCleanup(tmp.cleanup); self.base=Path(tmp.name)

    def test_snapshot_label_matches_bytes_despite_transient_source_replacement(self):
        source=self.base/'input.jsonl'
        rows=[dict(account_id='a',conversation_id=f'peer-{i//2}',sender_id=('a','b')[i%2],is_self=not i%2,is_group=False,type='text',content='original',native_message_id=str(i+1)) for i in range(1000)]
        original=''.join(json.dumps(r)+'\n' for r in rows).encode(); source.write_bytes(original)
        def replace(event):
            if event['stage']=='read': source.write_bytes(original.replace(b'original',b'replaced'))
            if event['stage']=='parse' and event['processed']==1000: source.write_bytes(original)
        batch, m=convert([source],self.base/'out',source='generic',progress=replace)
        self.assertEqual(m['exported_rows'],1000)
        self.assertEqual(sum(x['status']=='ready' for x in m['shili_private_chat_files']),500)
        with (batch/'messages.jsonl').open(encoding='utf-8') as stream:
            self.assertTrue(all(json.loads(line)['content']=='original' for line in stream))
        self.assertFalse((batch/'.input-snapshots').exists())

    def test_save_checks_actual_copy_against_original_manifest(self):
        fixture=Path(__file__).resolve().parents[1]/'examples/sample.json'
        batch, manifest=convert([fixture],self.base); parent=self.base/'saved'; parent.mkdir()
        missing=batch/'messages.csv'; original=missing.read_bytes(); missing.unlink()
        with self.assertRaises(OSError): save_batch(batch,parent,manifest=manifest)
        self.assertEqual(list(parent.iterdir()),[])
        missing.write_bytes(b'x'*len(original))
        with self.assertRaises(ExportError): save_batch(batch,parent,manifest=manifest)
        self.assertEqual(list(parent.iterdir()),[])
        missing.write_bytes(original); self.assertTrue(save_batch(batch,parent,manifest=manifest).is_dir())

    def test_oversize_normalized_line_not_published(self):
        src=self.base/'input.json'; src.write_text(json.dumps([{'type':'text','sender_id':'x','content':'a'*(4<<20)}]),encoding='utf-8')
        with self.assertRaisesRegex(ExportError,'archive limit'): convert([src],self.base/'out',source='generic')
        self.assertEqual(list((self.base/'out').iterdir()),[])

    def test_auto_zip_not_constrained_by_unrelated_adapter(self):
        src=self.base/'archive.zip'
        with zipfile.ZipFile(src,'w') as z:
            z.writestr('data.js','window.CHAT_DATA = [{"type":1,"talker":"p","isChatRoom":false}];')
            for i in range(5000): z.writestr(f'media/{i}',b'')
        self.assertEqual(select_adapter(src,'auto')[0],'wetrace')

    def test_publish_does_not_replace_existing_empty_directory(self):
        src=self.base/'stage'; dst=self.base/'saved'; src.mkdir(); dst.mkdir()
        with self.assertRaises(OSError): publish_new(src,dst)
        self.assertTrue(src.exists()); self.assertTrue(dst.exists())
