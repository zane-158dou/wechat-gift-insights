import tempfile
import unittest
from pathlib import Path

import gui_model as m
from exporter import convert
from test_exporter import sample_archive

TARGETS = [
    {"id": "wxid_a", "name": "Alice Friend", "group": False},
    {"id": "123@chatroom", "name": "Study Group", "group": True},
    {"id": "wxid_b", "name": "张三", "group": False},
]


class TestFilters(unittest.TestCase):
    def test_default_kind_is_all(self):
        self.assertEqual(len(m.filter_targets(TARGETS)), 3)

    def test_single_and_group_kinds(self):
        self.assertEqual([t["id"] for t in m.filter_targets(TARGETS, kind="single")], ["wxid_a", "wxid_b"])
        self.assertEqual([t["id"] for t in m.filter_targets(TARGETS, kind="group")], ["123@chatroom"])

    def test_query_matches_name_or_id_case_insensitively(self):
        self.assertEqual([t["id"] for t in m.filter_targets(TARGETS, query="alice")], ["wxid_a"])
        self.assertEqual([t["id"] for t in m.filter_targets(TARGETS, query="张")], ["wxid_b"])
        self.assertEqual([t["id"] for t in m.filter_targets(TARGETS, query="chatroom")], ["123@chatroom"])

    def test_unknown_kind_rejected(self):
        with self.assertRaises(ValueError):
            m.filter_targets(TARGETS, "", "everyone")


class TestDatesAndLabels(unittest.TestCase):
    def test_empty_range_is_valid(self):
        self.assertIsNone(m.validate_date_range("", ""))

    def test_valid_and_same_day_ranges(self):
        self.assertIsNone(m.validate_date_range("2026-01-01", "2026-12-31"))
        self.assertIsNone(m.validate_date_range("2026-01-01", "2026-01-01"))

    def test_bad_format_and_reversed_range(self):
        self.assertIn("YYYY-MM-DD", m.validate_date_range("2026/01/01", ""))
        self.assertIn("不能晚于", m.validate_date_range("2026-02-01", "2026-01-01"))

    def test_range_label(self):
        self.assertIn("未限定", m.range_label("", ""))
        self.assertEqual(m.range_label("2026-01-01", ""), "2026-01-01 至 最近")


class TestResultText(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        root = Path(cls.tmp.name)
        archive = root / "sample.zip"
        archive.write_bytes(sample_archive())
        cls.folder, cls.manifest = convert([archive], root / "out")

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_result_lines_report_counts_and_participants(self):
        lines = "\n".join(m.result_lines(self.manifest))
        self.assertIn("导出消息：3 条", lines)
        self.assertIn("可分析文字：3 条", lines)
        self.assertIn("本人：Alice", lines)
        self.assertIn("对方：Bob", lines)

    def test_missing_lines_report_duplicate_removal(self):
        self.assertIn("1 条完全重复的记录已去除", m.missing_lines(self.manifest))

    def test_private_file_lines_name_both_parties(self):
        lines = m.private_file_lines(self.manifest)
        self.assertEqual(len(lines), 1)
        self.assertIn("已生成", lines[0])
        self.assertIn("本人 Alice / 对方 Bob", lines[0])

    def test_skipped_private_file_gets_plain_reason(self):
        manifest = {"shili_private_chat_files": [{"conversation_key": "k", "status": "skipped", "reason": "group_chat"}]}
        self.assertEqual(m.private_file_lines(manifest), ["未生成拾礼兼容文件：k（群聊不进入双人画像）"])

    def test_options_lines_show_defaults(self):
        self.assertIn("引用回复 是", m.options_lines(self.manifest)[0])

    def test_preview_is_bounded_and_marks_transcripts(self):
        rows = m.read_preview(self.folder / "messages.jsonl", 2)
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0]["who"], "本人")
        rows = m.read_preview(self.folder / "messages.jsonl", 3)
        self.assertTrue(any(r["text"].startswith("[语音转写]") for r in rows))
        self.assertTrue(m.format_preview(rows)[0].startswith(rows[0]["time"]))


if __name__ == "__main__":
    unittest.main()
