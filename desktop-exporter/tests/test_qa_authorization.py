from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock

from exporter import ExportError, convert
from gui import App
from save_batch import save_batch


class AuthorizationTests(unittest.TestCase):
    def test_retry_rechecks_consent(self):
        app=Mock(busy=False,can_retry=True,last_job=('old scope',lambda:None,lambda:None))
        app.preflight.return_value=(False,'consent revoked')
        App.retry_export(app)
        app.run_job.assert_not_called();app.start_export.assert_not_called()

    def test_unlisted_private_file_is_not_copied(self):
        with TemporaryDirectory() as tmp:
            root=Path(tmp); out=root/'save';out.mkdir()
            source=Path(__file__).resolve().parents[1]/'examples/sample.json'
            batch,manifest=convert([source],root/'stage')
            (batch/'unrelated.txt').write_text('synthetic extra',encoding='utf-8')
            with self.assertRaises(ExportError):save_batch(batch,out,manifest=manifest)
            self.assertEqual(list(out.iterdir()),[]);self.assertTrue((batch/'messages.jsonl').is_file())
