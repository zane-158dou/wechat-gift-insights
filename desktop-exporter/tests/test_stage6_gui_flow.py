"""Stage 6: drive actual Tk buttons and workers using only synthetic local data."""
import hashlib
import json
import tempfile
import threading
import time
import tkinter as tk
import unittest
from pathlib import Path
from unittest.mock import patch

import gui


class FivePageFlow(unittest.TestCase):
    def setUp(self):
        try:
            self.root = tk.Tk()
        except tk.TclError as exc:
            self.skipTest(f'No Tk display: {exc}')
        self.root.withdraw()
        self.addCleanup(self.root.destroy)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name)
        self.app = gui.App(self.root)
        self.app._pending = self.work / 'staging'
        self.app._pending.mkdir()
        self.sample = Path(gui.__file__).parent / 'examples' / 'sample.json'

    def prepare_file(self, source):
        app = self.app
        self.assertEqual(list(gui.STEP_NAMES), ['首页','会话选择','导出设置','导出进度','导出结果'])
        self.assertEqual(len(app.pages), 5)
        app.route.set('file')
        app.btn_next.invoke()
        self.assertEqual(app.step, 0)  # No implicit consent.
        app.consent.set(True)
        app.btn_next.invoke()
        self.assertEqual(app.step, 1)
        app.btn_next.invoke()
        self.assertEqual(app.step, 1)  # No implicit file selection.
        with patch('gui.filedialog.askopenfilenames', return_value=(str(source),)):
            app.choose_files()
        app.btn_next.invoke()
        self.assertEqual(app.step, 2)
        app.btn_next.invoke()
        self.assertEqual(app.step, 3)

    def pump(self, until):
        deadline=time.monotonic()+8
        while not until() and time.monotonic()<deadline:
            # Aqua may continually enqueue native idle events; return to the deadline
            # and worker-state check after one event rather than draining forever.
            import _tkinter
            self.root.tk.dooneevent(_tkinter.DONT_WAIT); time.sleep(.001)
        self.assertTrue(until(), 'Tk event loop did not reach expected state')

    def test_buttons_export_then_save_verified_batch(self):
        app=self.app
        self.prepare_file(self.sample)
        with patch('gui.messagebox.askokcancel', return_value=True), patch('gui.messagebox.showerror') as error:
            app.btn_start.invoke()
            self.pump(lambda: not app.busy)
            self.assertEqual(app.step,4); self.assertIsNotNone(app.result)
            folder, manifest=app.result
            name,=manifest['website_import']['files']
            self.assertIn(name,app.result_text.get('1.0','end'))
            parent=self.work/'saved';parent.mkdir()
            with patch('gui.filedialog.askdirectory',return_value=str(parent)),patch('gui.messagebox.showinfo'):
                app.btn_save.invoke();self.pump(lambda: not app.busy)
            error.assert_not_called()
        dest=parent/folder.name
        self.assertFalse(folder.exists()); self.assertTrue(app.saved_to.samefile(dest))
        saved=json.loads((dest/'manifest.json').read_text(encoding='utf-8'))
        item,=saved['shili_private_chat_files']; data=(dest/name).read_bytes()
        self.assertEqual(hashlib.sha256(data).hexdigest(),item['sha256'])
        self.assertEqual((item['status'],json.loads(data)['messageCount']),('ready',2))

    def test_worker_cancel_then_retry_real_conversion(self):
        app=self.app
        self.prepare_file(self.sample)
        real_convert=gui.convert
        entered=threading.Event()
        def controlled(files, pending, progress, cancel, *args, **kwargs):
            if not entered.is_set():
                entered.set()
                if not cancel.wait(5): raise RuntimeError('No cancel signal')
                raise gui.ExportCancelled('已取消')
            return real_convert(files,pending,progress,cancel,*args,**kwargs)
        with patch('gui.convert',side_effect=controlled),patch('gui.messagebox.askokcancel',return_value=True),patch('gui.messagebox.showerror') as error:
            app.btn_start.invoke(); self.pump(entered.is_set)
            app.btn_cancel.invoke();self.pump(lambda:not app.busy)
            self.assertEqual(app.step,3);self.assertIsNone(app.result)
            self.assertEqual(list(app._pending.iterdir()),[])
            self.assertNotIn('disabled',app.btn_retry.state())
            app.btn_retry.invoke();self.pump(lambda:not app.busy)
            self.assertEqual(app.step,4);self.assertEqual(app.result[1]['exported_rows'],2)
            error.assert_not_called()
