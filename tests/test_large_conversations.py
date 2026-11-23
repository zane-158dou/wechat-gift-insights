"""Large synthetic transcripts, no private chats or paid model requests.

Run all assertions: python -m unittest discover -s tests -p 'test_large_conversations.py' -v
One fresh-process measurement: python tests/test_large_conversations.py --benchmark --count 50000 --kind realistic
"""

import argparse
import csv
from datetime import datetime, timedelta
from html import escape
from http.client import HTTPConnection
from io import StringIO
import json
from pathlib import Path
import platform
import sys
import threading
from time import perf_counter
import unittest
from unittest.mock import patch

try:
    import resource
except ImportError:  # The application and its assertions also run on Windows.
    resource = None


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from wechat_gift_insights import GiftRequest, analyze
from wechat_gift_insights.analysis import MAX_PROFILE_PREFERENCES
from wechat_gift_insights.importer import CHINA_TIME, MAX_MESSAGES, conversation_from_document, parse_chat
from wechat_gift_insights.model import ChatModel
from wechat_gift_insights.recommendations import recommend_for_report
from wechat_gift_insights.report import to_markdown
from wechat_gift_insights.service import Settings, analyze_input, checked_report, preview_input
from wechat_gift_insights.web import AppServer


def synthetic_rows(count, kind="realistic"):
    """Unique dated messages spanning months, including rare and late signals."""
    start = datetime(2025, 1, 1, 8, tzinfo=CHINA_TIME)
    ordinary = (
        "刚出门，车站人有点多，到了给你发消息。",
        "午饭吃过了，今天下午有些事情要处理。",
        "周末天气不错，要不要一起去河边走走？",
        "收到，晚一点再和你说具体时间。",
        "给你看看路上拍的照片，树叶颜色变了。",
        "我喜欢手冲咖啡，周末慢慢做一杯。",
        "辛苦了，回去早点休息，明天再聊。",
        "我喜欢轻便实用的东西，带出门方便。",
    )
    for index in range(count):
        text = ordinary[index % len(ordinary)]
        if kind == "varied":
            text = f"我喜欢实用礼物款式{index:05d}。"
        elif kind == "constraints":
            text = f"我不喜欢配件款式{index:05d}。"
        # All four sentinel messages belong to partner for even-sized tests.
        if index == 1:
            text = "我不喜欢香薰，味道太浓了。"
        elif index == 3:
            text = "我家里已经有手冲壶。"
        elif index == 5:
            text = "我喜欢摇滚音乐。"
        elif index == count - 3:
            text = "我不喜欢摇滚音乐。"
        elif index == count - 1:
            text = "我想买便携磨豆机。"
        stamp = start + timedelta(minutes=index * 7 + index % 5, seconds=index % 59)
        yield {"sender": "我" if index % 2 == 0 else "对方", "content": text, "timestamp": stamp.isoformat()}


def synthetic_text(count, kind="realistic", fmt="json"):
    rows = synthetic_rows(count, kind)
    if fmt == "json":
        return json.dumps(list(rows), ensure_ascii=False, separators=(",", ":"))
    if fmt == "txt":
        return "\n".join(f"[{r['timestamp']}] {r['sender']}: {r['content']}" for r in rows)
    if fmt == "csv":
        stream = StringIO(newline="")
        writer = csv.DictWriter(stream, fieldnames=("sender", "content", "timestamp"))
        writer.writeheader()
        writer.writerows(rows)
        return stream.getvalue()
    if fmt == "html":
        return "<html><body>" + "".join(
            f'<div data-sender="{r["sender"]}" data-time="{r["timestamp"]}">{escape(r["content"])}</div>'
            for r in rows) + "</body></html>"
    raise ValueError(fmt)


def measure(count, kind="realistic", fmt="json"):
    text = synthetic_text(count, kind, fmt)
    started = perf_counter()
    preview = preview_input({"consent": True, "text": text, "format": fmt})
    parsed = perf_counter()
    report = analyze_input({"consent": True, "conversation": preview["conversation"]}, Settings())
    analyzed = perf_counter()
    encoded = json.dumps(report, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    validated = checked_report(report)
    finished = perf_counter()
    memory = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss if resource else None
    peak_mib = memory / (1024 * 1024 if sys.platform == "darwin" else 1024) if memory is not None else None
    return report, {
        "messages": count, "kind": kind, "format": fmt,
        "python": platform.python_version(), "platform": platform.system(),
        "input_bytes": len(text.encode("utf-8")), "report_bytes": len(encoded),
        "preview_seconds": round(parsed - started, 4),
        "analysis_seconds": round(analyzed - parsed, 4),
        "serialization_and_validation_seconds": round(finished - analyzed, 4),
        "total_seconds": round(finished - started, 4), "peak_process_rss_mib": round(peak_mib, 2) if peak_mib is not None else None,
        "rule_messages_processed": report["semantic"]["rule_messages_processed"],
        "preferences_found": {role: p["limits"]["preferences_found"] for role, p in report["profiles"].items()},
        "preferences_returned": {role: len(p["preferences"]) for role, p in validated["profiles"].items()},
        "omitted_preferences": sum(p["limits"]["preferences_omitted"] for p in report["profiles"].values()),
    }


class LargeConversationTests(unittest.TestCase):
    def assert_full_coverage_and_sentinels(self, report, count):
        self.assertEqual(report["conversation"]["message_count"], count)
        self.assertEqual(report["semantic"]["rule_messages_processed"], count)
        self.assertTrue(report["semantic"]["rule_coverage_complete"])
        self.assertEqual(report["conversation"]["missing_timestamps"], 0)
        self.assertEqual(sum(p["message_count"] for p in report["profiles"].values()), count)
        partner = report["profiles"]["partner"]["preferences"]
        lookup = {(p["kind"], p["label"]): p for p in partner}
        self.assertEqual(lookup[("avoid", "香薰")]["evidence"][0]["source_row"], 2 + (report["conversation"]["source_format"] == "csv"))
        self.assertIn(("owns", "手冲壶"), lookup)
        self.assertIn(("want", "便携磨豆机"), lookup)
        changed = lookup[("avoid", "摇滚音乐")]
        self.assertEqual(changed["status"], "changed")
        self.assertTrue(changed["counter_evidence"])
        for profile in report["profiles"].values():
            for preference in profile["preferences"]:
                self.assertLessEqual(len(preference["evidence"]), 3)
                self.assertLessEqual(len(preference["counter_evidence"]), 3)

    def test_25000_records_in_all_four_formats(self):
        for fmt in ("txt", "csv", "json", "html"):
            with self.subTest(format=fmt):
                report, metrics = measure(25_000, fmt=fmt)
                self.assert_full_coverage_and_sentinels(report, 25_000)
                self.assertLess(metrics["report_bytes"], 100_000)
                self.assertEqual(metrics["omitted_preferences"], 0)

    def test_50000_records_are_analyzed_without_reencoding_document(self):
        preview = preview_input({"consent": True, "text": synthetic_text(50_000), "format": "json"})
        # A regression to JSON serialization in the service doubles large input
        # allocations. Nothing in rule analysis should need json.dumps here.
        with patch("wechat_gift_insights.service.json.dumps", side_effect=AssertionError("unexpected serialization")):
            report = analyze_input({"consent": True, "conversation": preview["conversation"]}, Settings())
        self.assert_full_coverage_and_sentinels(report, 50_000)

    def test_50000_varied_preferences_have_bounded_reports_and_no_lost_constraints(self):
        report, metrics = measure(50_000, "varied")
        self.assert_full_coverage_and_sentinels(report, 50_000)
        self.assertLess(metrics["report_bytes"], 4 * 1024 * 1024)
        self.assertGreater(metrics["omitted_preferences"], 40_000)
        for profile in report["profiles"].values():
            self.assertEqual(len(profile["preferences"]), MAX_PROFILE_PREFERENCES)
            self.assertFalse(profile["limits"]["hard_constraints_omitted"])
            self.assertEqual(profile["limits"]["preferences_found"],
                             profile["limits"]["preferences_returned"] + profile["limits"]["preferences_omitted"])
            self.assertEqual(profile["limits"]["omitted_by_kind"]["avoid"], 0)
            self.assertEqual(profile["limits"]["omitted_by_kind"]["owns"], 0)
        self.assertIn("省略", to_markdown(report))
        recommendation = recommend_for_report(report, GiftRequest("生日", 300))
        self.assertIn("香薰", recommendation["excluded_terms"])
        self.assertIn("手冲壶", recommendation["excluded_terms"])

    def test_constraint_overflow_blocks_gifts_instead_of_hiding_exclusions(self):
        chat = parse_chat(synthetic_text(2500, "constraints"), "json")
        report = analyze(chat)
        self.assertTrue(report["profiles"]["partner"]["limits"]["hard_constraints_omitted"])
        self.assertIn("暂停选礼", to_markdown(report))
        with self.assertRaisesRegex(ValueError, "超出报告容量"):
            recommend_for_report(report, GiftRequest("生日", 300))
        with self.assertRaisesRegex(ValueError, "超出报告容量"):
            analyze(chat, gift=GiftRequest("生日", 300))

    def test_60000_capacity_and_explicit_llm_coverage_budget(self):
        preview = preview_input({"consent": True, "text": synthetic_text(MAX_MESSAGES, fmt="txt"), "format": "txt"})
        chat = conversation_from_document(preview["conversation"])
        report = analyze(chat)
        self.assert_full_coverage_and_sentinels(report, MAX_MESSAGES)
        model = ChatModel("http://127.0.0.1:11434/v1/chat/completions", "test", max_messages=MAX_MESSAGES, max_batches=2)
        response = json.dumps({"choices": [{"message": {"content": '{"observations": []}'}}]}).encode()
        with patch.object(ChatModel, "_call", return_value=response) as call:
            _, stats = model.observe(chat.messages)
        self.assertEqual(call.call_count, 2)
        self.assertEqual(stats["messages_total"], MAX_MESSAGES)
        self.assertEqual(stats["messages_processed"], 80)
        self.assertEqual(stats["omitted_messages"], MAX_MESSAGES - 80)
        self.assertEqual(stats["batches_available_within_message_limit"], MAX_MESSAGES // 40)
        self.assertFalse(stats["coverage_complete"])
        oversized = {**preview["conversation"], "messages": preview["conversation"]["messages"] + [preview["conversation"]["messages"][0]]}
        with self.assertRaises(ValueError):
            conversation_from_document(oversized)

    def test_normalized_document_keeps_size_and_provenance_validation(self):
        document = parse_chat("我: 你好\n对方: 我喜欢咖啡").to_dict()
        document["messages"][0]["id"] = document["messages"][1]["id"]
        with self.assertRaisesRegex(ValueError, "重复或无效"):
            conversation_from_document(document)
        document = parse_chat("我: 你好\n对方: 我喜欢咖啡").to_dict()
        for message in document["messages"]:
            message["text"] = "a" * 40
        with patch("wechat_gift_insights.importer.MAX_INPUT_BYTES", 64):
            with self.assertRaisesRegex(ValueError, "超过"):
                conversation_from_document(document)
        with patch("wechat_gift_insights.importer.MAX_MESSAGE_CHARS", 20):
            with self.assertRaisesRegex(ValueError, "单条消息"):
                conversation_from_document(document)

    def test_http_accepts_25000_and_checks_capacity_before_reading_body(self):
        document = parse_chat(synthetic_text(25_000), "json").to_dict()
        with AppServer(("127.0.0.1", 0), Settings()) as server:
            thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
            thread.start()
            headers = {"Origin": f"http://127.0.0.1:{server.server_port}",
                       "Content-Type": "application/json", "X-WGI-Request": "1"}
            try:
                connection = HTTPConnection("127.0.0.1", server.server_port, timeout=10)
                body = json.dumps({"consent": True, "conversation": document}, ensure_ascii=False).encode()
                connection.request("POST", "/api/analyze", body, headers)
                response = connection.getresponse()
                self.assertEqual(response.status, 200)
                self.assert_full_coverage_and_sentinels(json.loads(response.read()), 25_000)
                connection.close()
                server.analysis_slots.acquire()
                server.analysis_slots.acquire()
                try:
                    busy = HTTPConnection("127.0.0.1", server.server_port, timeout=2)
                    # Deliberately do not send the declared body: a full server
                    # must respond before allocating/reading a huge request.
                    busy.request("POST", "/api/preview", headers={**headers, "Content-Length": str(64 * 1024 * 1024)})
                    response = busy.getresponse()
                    self.assertEqual(response.status, 429)
                    response.read()
                    busy.close()
                finally:
                    server.analysis_slots.release()
                    server.analysis_slots.release()
            finally:
                server.shutdown()
                thread.join(timeout=3)


if __name__ == "__main__":
    if "--benchmark" in sys.argv:
        parser = argparse.ArgumentParser()
        parser.add_argument("--benchmark", action="store_true")
        parser.add_argument("--count", type=int, choices=(25_000, 50_000, 60_000), default=50_000)
        parser.add_argument("--kind", choices=("realistic", "varied", "constraints"), default="realistic")
        parser.add_argument("--format", choices=("txt", "csv", "json", "html"), default="json")
        args = parser.parse_args()
        _, metrics = measure(args.count, args.kind, args.format)
        print(json.dumps(metrics, ensure_ascii=False, indent=2))
    else:
        unittest.main()
