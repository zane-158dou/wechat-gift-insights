import json
import subprocess
import sys
import tempfile
import threading
import time
import tkinter as tk
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import exporter
import gui
from save_batch import save_batch

ROOT = Path(exporter.__file__).parent


class EntryPoints(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(); self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)

    def test_cli_replay_and_failure_status(self):
        batch, manifest = exporter.convert([ROOT/'examples/sample.json'], self.base)
        archive = self.base/'archive.sqlite'
        cmd = [sys.executable, str(ROOT/'exporter.py'), 'incremental', str(batch/'messages.jsonl'), '--archive', str(archive)]
        rejected = subprocess.run(cmd, capture_output=True)
        self.assertNotEqual(rejected.returncode, 0); self.assertFalse(archive.exists())
        cmd += ['--confirm-plaintext', '--confirm-authorized']
        for added in (manifest['exported_rows'], 0):
            run = subprocess.run(cmd, capture_output=True, check=True)
            result = json.loads(run.stdout)
            self.assertEqual((result['status'],result['added'],result['total']), ('complete',added,manifest['exported_rows']))
        with (batch/'messages.jsonl').open('ab') as f: f.write(b'{')
        failed = subprocess.run(cmd, capture_output=True)
        self.assertNotEqual(failed.returncode, 0); self.assertFalse(failed.stdout.strip())

    def test_cancel_copy_never_publishes_prefix(self):
        source=self.base/'batch'; dest=self.base/'saved'; source.mkdir(); dest.mkdir()
        (source/'fixture').write_bytes(b'x'*(2<<20))
        signal=Mock(); signal.is_set.side_effect=[False, False, True]
        with self.assertRaises(exporter.ExportCancelled): save_batch(source, dest, signal)
        self.assertEqual(list(dest.iterdir()), []); self.assertTrue((source/'fixture').exists())
        self.assertEqual((save_batch(source,dest)/'fixture').stat().st_size,2<<20)
        with self.assertRaises(exporter.ExportError): save_batch(source,dest)

    def test_changed_input_never_publishes_batch(self):
        source = self.base/'input.json'; source.write_bytes((ROOT/'examples/sample.json').read_bytes()); out=self.base/'out'
        def change(event):
            if event['stage']=='read':
                with source.open('ab') as f: f.write(b'\n')
        with self.assertRaisesRegex(exporter.ExportError, 'changed'):
            exporter.convert([source], out, progress=change)
        self.assertEqual(list(out.iterdir()), [])

    def test_manifest_rejects_whole_line_truncation_and_count_mismatch(self):
        from incremental import ingest_jsonl, task_status
        batch, manifest = exporter.convert([ROOT/'examples/sample.json'], self.base)
        source = batch/'messages.jsonl'; original = source.read_bytes(); dest = self.base/'archive.db'
        source.write_bytes(original.splitlines(keepends=True)[0])
        with self.assertRaisesRegex(ValueError, 'manifest'): ingest_jsonl(source,dest)
        self.assertEqual(task_status(dest)['status'], 'failed')
        source.write_bytes(original); manifest['exported_rows'] += 1
        (batch/'manifest.json').write_text(json.dumps(manifest), encoding='utf-8')
        with self.assertRaisesRegex(ValueError, 'count'): ingest_jsonl(source,dest)
        self.assertIsNone(task_status(dest)['manifest'])


    def test_real_tk_timer_runs_while_archive_worker_waits(self):
        try: root=tk.Tk()
        except tk.TclError as exc: self.skipTest(str(exc))
        root.withdraw(); self.addCleanup(root.destroy); app=gui.App(root)
        entered=threading.Event(); pulses=[]; main_thread=threading.get_ident(); worker_threads=[]
        def work(source, archive, *, progress, cancel):
            worker_threads.append(threading.get_ident()); entered.set(); progress({'processed':500})
            if not cancel.wait(2): raise AssertionError('GUI did not process cancellation')
            raise exporter.ExportCancelled('已取消')
        def heartbeat():
            if not entered.is_set(): root.after(5,heartbeat); return
            pulses.append(app.busy); app.cancel_job()
        with patch('gui.filedialog.askopenfilename',return_value=str(self.base/'messages.jsonl')), patch('gui.filedialog.asksaveasfilename',return_value=str(self.base/'archive.sqlite')), patch('gui.messagebox.askokcancel',return_value=True), patch('gui.ingest_selected',side_effect=work):
            root.after(5,heartbeat); app.start_archive()
            limit=time.monotonic()+4
            while app.busy and time.monotonic()<limit: root.update(); time.sleep(.005)
        self.assertEqual(pulses,[True]); self.assertNotIn(main_thread,worker_threads)
        self.assertFalse(app.busy); self.assertEqual(app.archive_status.get(),'已取消'); self.assertIsNone(app.result)
