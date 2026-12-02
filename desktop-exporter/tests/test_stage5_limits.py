"""Check the actual Memobase writer, not a truncated prefix or a mock parser."""
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

import exporter
import shili_contract as contract


class WebsiteFileLimits(unittest.TestCase):
    def test_file_budget_rejects_entire_conversation(self):
        base=Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); batch,_=exporter.convert([base/'examples/sample.json'],root)
            rows=[json.loads(line) for line in (batch/'messages.jsonl').read_text(encoding='utf-8').splitlines()]
            with sqlite3.connect(':memory:') as db:
                db.execute('CREATE TABLE records (seq INTEGER, epoch REAL, conv_key TEXT, payload TEXT)')
                audit={'source_rows':0}
                for i in range(135):
                    row=dict(rows[i%2],source_row=i+1,content='a'*250_000)
                    exporter.audit_sender(audit,row)
                    db.execute('INSERT INTO records VALUES(?,?,?,?)',(i,i,'chat',json.dumps(row)))
                item,=exporter.write_shili_chats(db,root,{'chat':audit})
            self.assertEqual(item['reason'],'over_32_mib'); self.assertIn('32 MiB',item['hint'])
            self.assertNotIn('file',item); self.assertFalse((root/'shili-private-chats/chat.json').exists())

    def test_token_size_is_raw_json_utf16_including_escapes(self):
        # Each NUL encodes to six ASCII units; string delimiters count too.
        limit=contract.LIMITS['max_token_chars']; n=(limit-2)//6
        value='\x00'*n+'a'*((limit-2)%6)
        self.assertIsNotNone(contract.encode_record({'alias':value}))
        self.assertIsNone(contract.encode_record({'alias':value+'x'}))

    def test_row_limit_uses_source_count_even_when_retained_rows_are_fewer(self):
        with tempfile.TemporaryDirectory() as tmp, sqlite3.connect(':memory:') as db:
            db.execute('CREATE TABLE records (seq INTEGER, epoch REAL, conv_key TEXT, payload TEXT)')
            db.execute("INSERT INTO records VALUES(1,1,'chat','{}')")
            item,=exporter.write_shili_chats(db,Path(tmp),{'chat':{'source_rows':60_001}})
            self.assertEqual(item['reason'],'over_60000_source_rows'); self.assertIn('60,000',item['hint'])
            self.assertFalse((Path(tmp)/'shili-private-chats').exists())
