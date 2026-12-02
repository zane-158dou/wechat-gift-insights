"""Stage 3: exercise public ingest/rehydration boundaries, without private chat data."""
import json
import unittest

from wechat_gift_insights.importer import parse_chat, conversation_from_document


def parse(doc, **names):
    return parse_chat(json.dumps(doc), 'json', **names)


def row(sid, name, own, **fields):
    return dict(sender_id=sid, senderName=name, isSelf=own, content='合成正文', **fields)


class EvidenceIntegrityTests(unittest.TestCase):
    def test_accounts_survive_rename_and_collision(self):
        a, b = 9007199254740992, 9007199254740993
        records = [row(a, '同名', True), row(b, '同名', False), row(a, '新昵称', True)]
        self.assertEqual([m.role for m in parse(records).messages], ['self','partner','self'])
        with self.assertRaisesRegex(ValueError, '重名'):
            parse([*records, {'senderName':'同名', 'content':'不可归属'}])

    def test_nontext_sender_is_checked_before_omission(self):
        base = [row('a','甲',True), row('b','乙',False)]
        for extra in (row('c','乙',False,type='image'), row('a','新名',False,type='image'),
                      row('a','甲',True,isSend=False), row(1.5,'甲',True),
                      row('a','甲',True,senderWxid='other')):
            with self.subTest(extra=extra), self.assertRaises(ValueError):
                parse(base + [extra])
        with self.assertRaises(ValueError):
            parse(base, self_name='乙')

    def test_incomplete_manifests_and_groups_refused(self):
        rows = [row('a','甲',True), row('b','乙',False)]
        for doc in ({'messages':rows, 'hasMore':True}, {'data':{'messages':rows,'truncated':True}},
                    {'messages':rows,'messageCount':3}, {'messages':rows, 'is_group':True},
                    {'messages':[rows[0], dict(rows[1],conversation_id='g@chatroom')]}):
            with self.subTest(doc=doc), self.assertRaises(ValueError):
                parse(doc)

    def test_roundtrip_voice_reference_order_count_and_native_id(self):
        long_id = 9223372036854775807
        rows = [row('a','甲',True,typeName='type_244813135921',createTime=200,serverId=long_id,
                    extra={'replyText':'收到', 'quotedContent':'不要归给甲'}),
                row('b','乙',False,typeName='voice',createTime=100,extra={'transcription':'练琴'}),
                {'senderName':'通知', 'typeName':'system', 'content':'不要分析'}]
        chat = parse({'messages':rows,'messageCount':3,'exportedAt':'now'})
        self.assertEqual([(m.source_row,m.text,m.evidence_kind,m.native_message_id) for m in chat.messages],
                         [(2,'练琴','voice_transcript',''), (1,'收到','text',str(long_id))])
        self.assertEqual(len(chat.messages) + chat.ignored_records, 3)
        normalized = chat.to_dict()
        normalized['messages'].reverse()
        self.assertEqual(conversation_from_document(normalized), chat)
        for bad in (dict(normalized, truncated=True), dict(normalized, ignored_records=-1),
                    dict(normalized, messages=normalized['messages'][:-1]),
                    dict(normalized, messages=[dict(m,sender_id='same') for m in normalized['messages']])):
            with self.assertRaises(ValueError):
                conversation_from_document(bad)

    def test_html_quoted_author_is_not_a_speaker_and_partial_div_rejected(self):
        html = ('<div data-sender="我">收到<blockquote><span class="sender">其他人</span>想买鞋</blockquote></div>'
                '<div data-sender="对方">谢谢</div>')
        self.assertEqual([m.text for m in parse_chat(html, 'html').messages], ['收到', '谢谢'])
        with self.assertRaisesRegex(ValueError, '截断'):
            parse_chat(html[:-6], 'html')
