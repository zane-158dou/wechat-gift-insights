import json
import tempfile
import threading
import unittest
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from exporter import LocalAPI, ExportError, ExportCancelled, convert
from test_exporter import sample_archive


def write_rows(path, rows):
    path.write_text(json.dumps(rows, ensure_ascii=False), encoding="utf-8")


def stage1_rows():
    # Synthetic rows covering quotes, voice transcripts and non-text placeholders.
    return [
        {"serverId": "1", "senderUsername": "me", "senderDisplayName": "Alice", "isSent": True, "createTime": 1765000000, "renderType": "text", "content": "hello"},
        {"serverId": "2", "senderUsername": "peer", "senderDisplayName": "Bob", "isSent": False, "createTime": 1765000060, "renderType": "text", "content": "reply", "quotedContent": "hello", "replyToServerId": "1"},
        {"serverId": "3", "senderUsername": "peer", "senderDisplayName": "Bob", "isSent": False, "createTime": 1765000120, "renderType": "voice", "content": "[voice]", "voiceTranscript": "spoken words"},
        {"serverId": "4", "senderUsername": "peer", "senderDisplayName": "Bob", "isSent": False, "createTime": 1765000180, "renderType": "image", "content": "[image]"},
    ]


class TestProgressAndCancel(unittest.TestCase):
    def test_progress_events_are_structured(self):
        events = []
        with tempfile.TemporaryDirectory() as t:
            root = Path(t); p = root / "sample.zip"; p.write_bytes(sample_archive())
            convert([p], root / "out", progress=events.append)
        self.assertTrue({"read", "write", "done"} <= {e["stage"] for e in events})
        for e in events:
            self.assertEqual(set(e), {"stage", "message", "processed", "total"})
        self.assertEqual(events[-1]["stage"], "done")

    def test_cancel_before_start_publishes_nothing(self):
        ev = threading.Event(); ev.set()
        with tempfile.TemporaryDirectory() as t:
            root = Path(t); p = root / "sample.zip"; p.write_bytes(sample_archive())
            with self.assertRaises(ExportCancelled):
                convert([p], root / "out", cancel=ev)
            self.assertEqual(list((root / "out").iterdir()), [])

    def test_cancel_midway_removes_staging(self):
        ev = threading.Event()
        def stop_on_parse(event):
            if event["stage"] == "parse":
                ev.set()
        with tempfile.TemporaryDirectory() as t:
            root = Path(t); p = root / "big.jsonl"
            with p.open("w", encoding="utf-8") as f:
                for i in range(3000):
                    f.write(json.dumps({"id": str(i + 1), "conversation_id": "c", "sender": "A", "timestamp": 1765000000 + i, "content": "m" + str(i), "type": "text", "is_self": True}) + "\n")
            with self.assertRaises(ExportCancelled):
                convert([p], root / "out", progress=stop_on_parse, cancel=ev)
            self.assertEqual(list((root / "out").iterdir()), [])


class TestContentOptions(unittest.TestCase):
    def run_convert(self, options, rows=None):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        root = Path(t.name); p = root / "rows.json"
        write_rows(p, rows or stage1_rows())
        return convert([p], root / "out", options=options)

    def test_defaults_keep_everything(self):
        d, m = self.run_convert(None)
        self.assertEqual(m["exported_rows"], 4)
        rows = json.loads((d / "messages.json").read_text(encoding="utf-8"))["messages"]
        self.assertEqual(rows[1]["quoted_content"], "hello")
        self.assertEqual(rows[2]["voice_transcript"], "spoken words")

    def test_exclude_quotes_and_transcripts(self):
        d, m = self.run_convert({"include_quotes": False, "include_voice_transcripts": False})
        self.assertEqual(m["exported_rows"], 4)
        rows = json.loads((d / "messages.json").read_text(encoding="utf-8"))["messages"]
        self.assertEqual(rows[1]["quoted_content"], "")
        self.assertEqual(rows[1]["reply_to_server_id"], "")
        self.assertEqual(rows[2]["voice_transcript"], "")

    def test_exclude_non_text_counts_exclusions(self):
        d, m = self.run_convert({"include_non_text": False})
        self.assertEqual(m["exported_rows"], 3)
        self.assertEqual(m["summary"]["missing"]["excluded_by_options"], 1)
        self.assertEqual(m["input_rows"], m["exported_rows"] + m["summary"]["missing"]["excluded_by_options"] + m["exact_duplicate_rows"])

    def test_voice_without_transcript_is_non_text(self):
        d, m = self.run_convert({"include_voice_transcripts": False, "include_non_text": False})
        self.assertEqual(m["exported_rows"], 2)
        self.assertEqual(m["summary"]["missing"]["excluded_by_options"], 2)

    def test_all_excluded_is_an_error(self):
        t = tempfile.TemporaryDirectory(); self.addCleanup(t.cleanup)
        root = Path(t.name); p = root / "only-image.json"
        write_rows(p, [stage1_rows()[3]])
        with self.assertRaises(ExportError):
            convert([p], root / "out", options={"include_non_text": False})
        self.assertEqual(list((root / "out").iterdir()), [])

    def test_unknown_option_rejected(self):
        t = tempfile.TemporaryDirectory(); self.addCleanup(t.cleanup)
        root = Path(t.name); p = root / "sample.zip"; p.write_bytes(sample_archive())
        with self.assertRaises(ExportError):
            convert([p], root / "out", options={"include_everything": True})


class TestValidationSummary(unittest.TestCase):
    def test_summary_for_synthetic_archive(self):
        t = tempfile.TemporaryDirectory(); self.addCleanup(t.cleanup)
        root = Path(t.name); p = root / "sample.zip"; p.write_bytes(sample_archive())
        _, m = convert([p], root / "out")
        s = m["summary"]
        self.assertEqual({x["name"] for x in s["participants"]}, {"Alice", "Bob"})
        self.assertEqual(s["participant_count"], 2)
        start = datetime.fromisoformat(s["date_range"]["start"]); end = datetime.fromisoformat(s["date_range"]["end"])
        self.assertEqual((end - start).total_seconds(), 90)
        self.assertEqual(s["analyzable_text_count"], 3)
        self.assertEqual(s["system_or_empty_count"], 0)
        self.assertEqual(s["missing"]["exact_duplicate_rows"], 1)
        self.assertEqual(s["missing"]["unknown_sender"], 0)
        self.assertEqual(s["missing"]["unknown_is_self"], 0)
        self.assertEqual(m["shili_private_chat_files"][0]["parties"], {"user": "Alice", "assistant": "Bob"})

    def test_naive_timestamps_have_no_date_range(self):
        t = tempfile.TemporaryDirectory(); self.addCleanup(t.cleanup)
        root = Path(t.name); p = root / "sample.json"
        write_rows(p, [{"sender": "A", "time": "2026-12-01 10:00:00", "text": "hello"}] * 2)
        _, m = convert([p], root / "out")
        self.assertEqual(m["summary"]["date_range"], {"start": None, "end": None})
        self.assertEqual(m["summary"]["missing"]["unknown_is_self"], 2)


class RunningHandler(BaseHTTPRequestHandler):
    """Upstream stub whose export job never finishes, so only local cancel can end polling."""
    def log_message(self, *args):
        pass

    def _send(self, obj):
        raw = json.dumps(obj).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_POST(self):
        self.rfile.read(int(self.headers["Content-Length"]))
        self._send({"status": "success", "job": {"status": "running", "exportId": "run1"}})

    def do_GET(self):
        self._send({"status": "success", "job": {"status": "running", "exportId": "run1", "progress": {"conversationsDone": 0, "conversationsTotal": 1}}})


class TestLocalAPICancel(unittest.TestCase):
    def test_cancel_before_request_makes_no_call(self):
        ev = threading.Event(); ev.set()
        with self.assertRaises(ExportCancelled):
            LocalAPI(1).export_zip("demo", ["friend"], Path("unused.zip"), cancel=ev)

    def test_cancel_during_polling_keeps_no_partial_file(self):
        server = ThreadingHTTPServer(("127.0.0.1", 0), RunningHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        ev = threading.Event()
        timer = threading.Timer(0.5, ev.set)
        events = []
        try:
            timer.start()
            with tempfile.TemporaryDirectory() as tmp:
                target = Path(tmp) / "raw.zip"
                with self.assertRaises(ExportCancelled) as ctx:
                    LocalAPI(server.server_port).export_zip("demo", ["friend"], target, progress=events.append, deadline=30, cancel=ev)
                self.assertIn("may still be running", str(ctx.exception))
                self.assertFalse(target.exists())
                self.assertFalse(target.with_suffix(".partial").exists())
        finally:
            timer.cancel()
            server.shutdown(); server.server_close(); thread.join(2)
        self.assertIn("fetch", {e["stage"] for e in events})


if __name__ == "__main__":
    unittest.main()
