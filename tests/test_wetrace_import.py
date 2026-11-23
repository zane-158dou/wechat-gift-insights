"""Synthetic export fixtures: no user chat data is stored in this repository."""
import json
from pathlib import Path
import tempfile
import struct
import unittest
from unittest.mock import patch
import zipfile

from wechat_gift_insights.importer import inspect_chat, load_chat, parse_chat


def document():
    messages = [
        {"typeName": "text", "senderName": "甲", "isSelf": False, "content": "我喜欢咖啡"},
        {"typeName": "text", "senderName": "乙", "isSelf": False, "content": "我想买磨豆机"},
        {"typeName": "type_244813135921", "senderName": "甲", "isSelf": False,
         "content": "混合引用", "extra": {"replyText": "我来安排", "quotedContent": "我想买磨豆机"}},
        {"typeName": "voice", "senderName": "乙", "isSelf": False,
         "content": "[语音]", "extra": {"transcription": "不喜欢公开庆祝"}},
        {"typeName": "image", "senderName": "甲", "isSelf": False, "content": "[图片]"},
        {"typeName": "system", "senderName": None, "isSelf": False, "content": "系统提示"},
    ]
    return {"type": "private", "messageCount": len(messages), "exportedAt": "2026-11-23", "messages": messages}


def bubble(name, text):
    return '<div class="msg other"><div class="meta">2026-11-01 12:00:00 | '+name+'</div><div class="bubble">'+text+'</div></div>'


def html(initial, pending, count=None):
    return ('<title>虚构会话 - 微迹导出</title><p class="count">私聊 | '+str(count or len(initial)+len(pending))+
            ' 条消息</p><main class="chat" id="chatMessages">'+''.join(initial)+
            '</main><script>const pending = '+json.dumps(pending, ensure_ascii=False)+
            '; if (!Array.isArray(pending)) return;</script>')


class WetraceImportTests(unittest.TestCase):
    def test_uniform_direction_is_ignored_and_reply_transcript_are_kept(self):
        source = json.dumps(document(), ensure_ascii=False)
        info = inspect_chat(source, "json")
        self.assertEqual(info["speakers"], ["甲", "乙"])
        self.assertFalse(info["has_direction"])
        self.assertIsNone(info["suggested_self_name"])
        self.assertEqual((info["source_count"], info["message_count"], info["ignored_count"]), (6, 4, 2))
        self.assertIn("isSelf", " ".join(info["warnings"]))
        chat = parse_chat(source, "json", self_name="乙")
        self.assertEqual([m.role for m in chat.messages], ["partner", "self", "partner", "self"])
        self.assertEqual(chat.messages[2].text, "我来安排")
        self.assertEqual(chat.messages[3].text, "不喜欢公开庆祝")

    def test_declared_count_mismatch_fails(self):
        doc = document()
        doc["messageCount"] += 1
        with self.assertRaisesRegex(ValueError, "数量"):
            inspect_chat(json.dumps(doc), "json")

    def test_wetrace_mixed_sessions_and_message_group_are_rejected(self):
        doc = document()
        doc["messages"][0]["talker"] = "session-one"
        doc["messages"][1]["talker"] = "session-two"
        with self.assertRaisesRegex(ValueError, "同一个私聊"):
            inspect_chat(json.dumps(doc), "json")
        doc = document()
        doc["messages"][1]["isChatRoom"] = True
        with self.assertRaisesRegex(ValueError, "双人私聊"):
            inspect_chat(json.dumps(doc), "json")

    def test_weiji_loads_pending_and_excludes_quotes_scripts_and_media(self):
        source = html([bubble("甲", "你好")], [
            bubble("乙", '<div class="reply-text">我喜欢书</div><div class="quote-block"><div class="bubble">我想买电脑</div></div><script>no()</script>'),
            bubble("甲", "[图片]"), bubble("未知", "不能归属"),
        ])
        info = inspect_chat(source, "html")
        self.assertEqual((info["source_count"], info["message_count"]), (4, 2))
        chat = parse_chat(source, "html", self_name="甲")
        self.assertEqual([m.text for m in chat.messages], ["你好", "我喜欢书"])
        self.assertEqual([m.source_row for m in chat.messages], [1, 2])

    def test_weiji_missing_pending_count_mismatch_and_deep_tree_fail(self):
        for source in [
            '<title>微迹导出</title><main id="chatMessages">'+bubble("甲", "你好")+'</main>',
            html([bubble("甲", "你好")], [bubble("乙", "你好")], count=9),
            html([bubble("甲", "你好")], [bubble("乙", "<div>"*180+"过深"+"</div>"*180)]),
            html([bubble("甲", "你好")], [bubble("乙", "你好")+bubble("甲", "重复")]),
        ]:
            with self.subTest(source=source[:50]), self.assertRaises(ValueError):
                inspect_chat(source, "html")

    def test_zip_selects_one_chat_and_does_not_open_media_or_contacts(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary)/"chat.zip"
            with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as output:
                output.writestr("export/chats/test.json", json.dumps(document()))
                output.writestr("export/contacts.json", "{}")
                output.writestr("export/chats/test.media/photo.jpg", b"media"*10000)
            original = zipfile.ZipFile.open
            opened = []
            def checked(archive, member, *args, **kwargs):
                opened.append(member.filename if isinstance(member, zipfile.ZipInfo) else member)
                return original(archive, member, *args, **kwargs)
            with patch.object(zipfile.ZipFile, "open", checked):
                chat = load_chat(path, self_name="甲")
            self.assertEqual(len(chat.messages), 4)
            self.assertEqual(opened, ["export/chats/test.json"])

    def test_zip_multiple_chats_and_bounded_directory_are_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary)/"chat.zip"
            with zipfile.ZipFile(path, "w") as output:
                output.writestr("chats/a.json", json.dumps(document()))
                output.writestr("chats/b.json", json.dumps(document()))
            with self.assertRaisesRegex(ValueError, "多个聊天"):
                load_chat(path, self_name="甲")
            raw = bytearray(path.read_bytes())
            raw[-12:-10] = (10001).to_bytes(2, "little")
            path.write_bytes(raw)
            with self.assertRaisesRegex(ValueError, "目录"):
                load_chat(path, self_name="甲")

    def test_zip64_locator_is_rejected_even_outside_maximum_comment_tail(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary)/"chat.zip"
            with zipfile.ZipFile(path, "w") as output:
                output.writestr("chats/test.json", json.dumps(document()))
            raw = path.read_bytes()
            central_size, central_start = struct.unpack_from("<II", raw, len(raw)-10)
            zip64 = struct.pack("<4sQ2H2I4Q", b"PK\x06\x06", 44, 45, 45, 0, 0, 1, 1, central_size, central_start)
            locator = struct.pack("<4sIQI", b"PK\x06\x07", 0, len(raw)-22, 1)
            for comment_size in (0, 65535):
                end = bytearray(raw[-22:])
                end[-2:] = comment_size.to_bytes(2, "little")
                path.write_bytes(raw[:-22]+zip64+locator+end+b"x"*comment_size)
                with self.subTest(comment_size=comment_size), self.assertRaisesRegex(ValueError, "ZIP64"):
                    load_chat(path, self_name="甲")


if __name__ == "__main__":
    unittest.main()
