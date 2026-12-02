"""Synthetic WeTrace fixtures only."""
import json
import sys
import tempfile
import unittest
import warnings
import zipfile
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import adapter_wetrace as adapter


class WeTraceTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / 'chat.json'
        self.base = dict(talker='peer', talkerName='Peer', isChatRoom=False, sender='user-1',
                         senderName='Same name', seq=1234, type=1, time='2025-01-01T12:15:00+08:00', content='hello')

    def put(self, doc):
        self.path.write_text(json.dumps(doc), encoding='utf-8')

    def archive(self, entries):
        self.path = self.path.with_suffix('.zip')
        with zipfile.ZipFile(self.path, 'w', zipfile.ZIP_DEFLATED) as z, warnings.catch_warnings():
            warnings.simplefilter('ignore', UserWarning)
            for name, body in entries:
                z.writestr(name, body)

    def rows(self):
        self.assertEqual(adapter.detect(self.path), 'wetrace')
        return list(adapter.iter_rows(self.path, 'wetrace'))

    def rejected(self):
        self.assertIsNone(adapter.detect(self.path))
        with self.assertRaises(ValueError):
            list(adapter.iter_rows(self.path, 'wetrace'))

    def test_identity_time_and_source_position(self):
        self.put([self.base, dict(self.base, serverId=99999999999999999999, createTime=1700000000000,
                                  talker='fiction@chatroom', sender='user-2', isSelf=True)])
        a, b = self.rows()
        self.assertEqual((a['conversation_type'], b['conversation_type']), ('private', 'group'))
        self.assertEqual((a['sender_id'], b['sender_id']), ('user-1', 'user-2'))
        self.assertEqual((a['is_self'], b['is_self']), (None, True))
        self.assertEqual((a['source_row'], b['source_row'], a['native_seq']), (1, 2, '1234'))
        self.assertEqual((a['native_message_id'], b['native_message_id']), (None, '99999999999999999999'))
        self.assertEqual((a['timestamp'], b['timestamp']), (self.base['time'], '2023-11-14T22:13:20+00:00'))

    def test_reference_and_transcript_are_not_message_text(self):
        items = [dict(self.base, type=49, subType=57, content='own', contents={'refer':{'serverId':99,'content':'quoted'}}),
                 dict(self.base, type=244813135921, content='mixed', extra={'quotedContent':'quote only'}),
                 dict(self.base, type=34, contents={'voiceText':'spoken'}), dict(self.base, type=34, contents={'voiceText':True}),
                 dict(self.base, type=3, extra={'transcription':'not spoken'}), dict(self.base, type=43),
                 dict(self.base, type=10000), dict(self.base, type=999)]
        self.put({'success':True,'data':items})
        rows = self.rows()
        self.assertEqual([r['message_type'] for r in rows], ['reply','reply','voice','voice','image','video','system','unknown'])
        self.assertEqual([r['eligible_for_analysis'] for r in rows], [True,False,True,False,False,False,False,False])
        self.assertEqual((rows[0]['content'], rows[0]['quoted_content'], rows[0]['reply_to_message_id']), ('own','quoted','99'))
        self.assertIsNone(rows[1]['content'])
        self.assertEqual([r['voice_transcript'] for r in rows[2:5]], ['spoken',None,None])
        self.assertEqual(rows[2]['transcript_source'], 'contents.voiceText')

    def test_foreign_partial_or_malformed(self):
        for doc in [[{'type':1,'sender':'A','content':'foreign'}], {'success':True,'data':[{'role':'user'}]},
                    [self.base, {}], {'success':False,'data':[self.base]}, {'success':True,'data':[self.base],'hasMore':True},
                    {'success':True,'data':[self.base],'messageCount':2}]:
            with self.subTest(doc=doc):
                self.put(doc)
                self.rejected()
        self.path.write_bytes(b'[{')
        self.rejected()

    def test_zip_reads_only_root_payload(self):
        self.archive([('data.js',' \twindow.CHAT_DATA = '+json.dumps([self.base])+' ;\r\n'),
                      ('media/anything.bin', b'fictional media' * 4096)])
        self.assertEqual(self.rows()[0]['content'], 'hello')
        # Media may be larger than the selected body limit.
        with patch.object(adapter, 'BODY_LIMIT', 512):
            self.assertEqual(len(self.rows()), 1)
        with patch.object(adapter, 'BODY_LIMIT', 64):
            self.rejected()
        with patch.object(adapter, 'ZIP_LIMIT', 128):
            self.rejected()
        self.path.write_bytes(self.path.read_bytes()[:-8])
        self.rejected()

    def test_zip_strict_source_and_grammar(self):
        entry = ('data.js', 'window.CHAT_DATA=[];')
        for entries in [[entry, entry], [entry, ('export/chats/a.json', '[]')], [('media/data.js',entry[1])],
                        [('data.js','window.CHAT_DATA=[];other();')], [('data.js','window.CHAT_DATA=[undefined];')],
                        [('data.js','window.CHAT_DATA={};')], [('data.js','window.CHAT_DATA=[]')]]:
            with self.subTest(entries=entries):
                self.archive(entries)
                self.rejected()

    def test_unknowns_stay_null(self):
        self.put([dict(self.base, isSelf='unknown', isChatRoom=None, time='2025-01-01T12:00:00', sender=None)])
        row, = self.rows()
        for key in ('is_self','conversation_type','timestamp','sender_id','native_message_id'):
            self.assertIsNone(row[key])
