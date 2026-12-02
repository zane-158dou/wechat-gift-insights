import tempfile
import threading
import tkinter as tk
import unittest
from pathlib import Path

import gui
from test_exporter import sample_archive


class TestGuiSmoke(unittest.TestCase):
    """Builds the real window. Skipped automatically where no display is available."""

    def setUp(self):
        try:
            self.root = tk.Tk()
        except tk.TclError as exc:
            self.skipTest(f"no display available: {exc}")
        self.root.withdraw()
        self.addCleanup(self._destroy)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def _destroy(self):
        try:
            self.root.destroy()
        except tk.TclError:
            pass

    def test_five_steps_gate_navigation(self):
        app = gui.App(self.root)
        self.assertEqual(gui.STEP_NAMES, ["首页", "会话选择", "导出设置", "导出进度", "导出结果"])
        self.assertEqual(len(app.pages), 5)
        self.assertEqual(app.btn_next.cget("text"), "导出至拾礼")
        self.assertEqual(app.step, 0)
        app.go_next()
        self.assertEqual(app.step, 0, "consent is required before selection")
        app.consent.set(True)
        app.go_next()
        self.assertEqual(app.step, 1)
        app.go_back()
        self.assertEqual(app.step, 0)

    def test_local_route_needs_connection_and_selection(self):
        app = gui.App(self.root)
        app.consent.set(True)
        app.show_step(gui.SELECT)
        self.assertFalse(app.can_advance(gui.SELECT)[0])
        app.connected = True
        app.account.set("demo")
        self.assertFalse(app.can_advance(gui.SELECT)[0], "still needs at least one selected conversation")
        app.selected = {"friend"}
        self.assertTrue(app.can_advance(gui.SELECT)[0])
        app.start.set("2026-02-01"); app.end.set("2026-01-01")
        self.assertFalse(app.can_advance(gui.SELECT)[0], "reversed date range must block")

    def test_export_preflight_requires_consent_and_files(self):
        app = gui.App(self.root)
        ok, reason = app.preflight()
        self.assertFalse(ok)
        self.assertIn("确认授权", reason)
        app.consent.set(True)
        app.route.set("file")
        self.assertFalse(app.preflight()[0])
        app.files = [str(Path(self.tmp.name) / "missing.zip")]
        self.assertTrue(app.preflight()[0])

    def test_file_export_path_produces_reviewable_result(self):
        app = gui.App(self.root)
        archive = Path(self.tmp.name) / "sample.zip"
        archive.write_bytes(sample_archive())
        app.consent.set(True)
        app.route.set("file")
        app.files = [str(archive)]
        job = app.build_export_job()
        cancel = threading.Event()
        final, manifest = job(lambda event: None, cancel)
        self.assertTrue((final / "messages.jsonl").exists())
        app.after_export((final, manifest))
        self.assertEqual(app.step, 4)
        text = app.result_text.get("1.0", "end")
        self.assertIn("导出消息：3 条", text)
        self.assertIn("暂存在本机", text)
        preview = app.preview_text.get("1.0", "end")
        self.assertIn("想买一本书", preview)
        self.assertIn("SHA-256", text)
        app.go_back()
        app.go_back()
        app.go_back()
        self.assertEqual(app.step, gui.SELECT)
        app.clear_files()
        app.go_next()
        self.assertEqual(app.step, gui.SELECT)
        app.files = [str(archive)]
        app.go_next()
        app.go_next()
        app.go_next()
        self.assertEqual(app.step, gui.RUN, "reselected scope requires a fresh export")
        self.assertTrue(app.btn_next.instate(["disabled"]))
        app.discard_result()
        self.assertFalse(final.exists())
        app.render_result()
        self.assertIn("暂无导出结果", app.result_text.get("1.0", "end"))


if __name__ == "__main__":
    unittest.main()
