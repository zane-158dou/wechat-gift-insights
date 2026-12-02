import json
import unittest
from wechat_gift_insights.importer import parse_chat


class IdentityQA(unittest.TestCase):
    def test_native_accounts_with_same_name_cannot_hide_third_speaker(self):
        rows = [dict(senderName='Owner' if account=='a' else 'Alias', sender=account, typeName='text', type=1,
                     content='synthetic', isSelf=account=='a') for account in ('a','b','c')]
        doc = dict(messages=rows, exportedAt='2025-01-01', messageCount=3)
        with self.assertRaisesRegex(ValueError, '超过两位'):
            parse_chat(json.dumps(doc), 'json', self_name='Owner')
