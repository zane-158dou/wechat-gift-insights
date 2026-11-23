"""Regression tests for import, anonymization and gift-direction review fixes."""

import contextlib
import io
import os
import tempfile
import unittest

from wechat_gift_insights import GiftRequest, analyze, parse_chat
from wechat_gift_insights.__main__ import main
from wechat_gift_insights.importer import import_warnings, inspect_chat, parse_timestamp
from wechat_gift_insights.recommendations import recommend_for_report


def ideas(text):
    report = analyze(parse_chat(text, self_name="我", partner_name="小满"))
    return [idea["title"] for idea in recommend_for_report(report, GiftRequest("生日", 300), ())["ideas"]]


class TimestampTests(unittest.TestCase):
    def test_unpadded_dates_and_hours_keep_their_time(self):
        for raw in ("2026/11/3 9:05", "2026-11-3 09:05", "2026-11-03 9:05:00"):
            self.assertEqual(parse_timestamp(raw).isoformat(), "2026-11-03T09:05:00+08:00", raw)

    def test_block_headers_with_unpadded_hour_are_timed(self):
        chat = parse_chat("2026-11-03 9:05 小满\n我想买拍立得\n2026-11-03 9:07 我\n好\n")
        self.assertTrue(all(message.timestamp for message in chat.messages))


class FoldedLineTests(unittest.TestCase):
    MIXED = "[2026-11-03 20:10] 我: 周末有空吗？\n小满: 我最近特别想买一个拍立得。\n我: 好呀\n"

    def test_untimed_speaker_lines_are_reported(self):
        warnings = inspect_chat(self.MIXED)["warnings"]
        self.assertTrue(any("并入上一条" in warning and "小满" in warning for warning in warnings))

    def test_one_sided_result_from_folded_lines_is_not_silent(self):
        with self.assertRaisesRegex(ValueError, "只识别到聊天中的一方"):
            parse_chat(self.MIXED, self_name="我", partner_name="小满")

    def test_ordinary_pasted_lists_do_not_warn(self):
        text = "[2026-11-03 20:10] 我: 清单\n颜色：蓝色\n[2026-11-03 20:13] 小满: 收到了"
        self.assertFalse(any("并入上一条" in warning for warning in inspect_chat(text)["warnings"]))


class NicknameTests(unittest.TestCase):
    def test_nickname_that_is_also_a_word_is_reported(self):
        text = "我: 你喜欢什么？\n咖啡: 我特别喜欢手冲咖啡。\n"
        warnings = import_warnings(text)
        self.assertTrue(any("昵称「咖啡」" in warning for warning in warnings))

    def test_cli_prints_import_warnings(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "chat.txt")
            with open(path, "w", encoding="utf-8") as stream:
                stream.write("我: 你喜欢什么？\n咖啡: 我特别喜欢手冲咖啡。\n")
            stderr = io.StringIO()
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(stderr):
                self.assertEqual(main(["structure", path, "--partner-name", "咖啡"]), 0)
        self.assertIn("昵称「咖啡」", stderr.getvalue())


class DirectionTests(unittest.TestCase):
    def test_milk_tea_is_not_tea_leaves(self):
        self.assertFalse({"茶叶小份品鉴组合", "便携泡茶杯"} & set(ideas("小满: 我特别喜欢喝奶茶。\n我: 好\n")))
        self.assertIn("茶叶小份品鉴组合", ideas("小满: 我特别喜欢喝绿茶。\n我: 好\n"))

    def test_single_character_components_do_not_block_directions(self):
        owns_desk = ideas("小满: 我特别喜欢阅读。\n小满: 家里已经有书桌了。\n我: 好\n")
        self.assertIn("指定书单中的纸质书", owns_desk)
        owns_laptop = ideas("小满: 我喜欢手账。\n小满: 已经有笔记本电脑了。\n我: 好\n")
        self.assertIn("手账本与书写配件", owns_laptop)


class CliTextTests(unittest.TestCase):
    def test_invalid_delivery_date_is_explained_in_chinese(self):
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            code = main(["analyze", "examples/birthday-chat.txt", "--occasion", "生日",
                         "--budget", "300", "--deliver-by", "2026-11-3"])
        self.assertEqual(code, 2)
        self.assertIn("YYYY-MM-DD", stderr.getvalue())

    def test_keyword_hint_points_up(self):
        stdout = io.StringIO()
        with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(io.StringIO()):
            main(["analyze", "examples/birthday-chat.txt", "--occasion", "生日", "--budget", "300",
                  "--format", "markdown"])
        self.assertNotIn("下方关键词", stdout.getvalue())


if __name__ == "__main__":
    unittest.main()
