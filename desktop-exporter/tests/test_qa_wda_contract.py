"""Synthetic WDA v1 source-contract regressions. No live service or account."""
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from adapter_wda_moect import iter_rows
from exporter import ExportError, LocalAPI


def archive(count):
    stream = io.BytesIO()
    doc = dict(schemaVersion=1, exportedAt='2030-01-01', account='fixture', filters={},
               conversation=dict(username='selected', displayName='Fixture', isGroup=False),
               messages=[dict(type=1, isSent=True, createTime=1, content='synthetic')])
    with ZipFile(stream, 'w') as z:
        z.writestr('manifest.json', json.dumps(dict(schemaVersion=1, format='json', account='fixture',
                   exportId='fixture-job', stats=dict(conversations=1, messagesExported=count))))
        z.writestr('conversations/selected/messages.json', json.dumps(doc))
    return stream.getvalue()


class TestWdaContract(unittest.TestCase):
    def test_manifest_tally(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'test.zip'
            path.write_bytes(archive(1))
            self.assertEqual(next(iter_rows(path, 'wda'))['content'], 'synthetic')
            for invalid in (2, True, '1'):
                with self.subTest(invalid=invalid):
                    path.write_bytes(archive(invalid))
                    with self.assertRaisesRegex(ValueError, 'count mismatch'):
                        list(iter_rows(path, 'wda'))

    def test_failed_download_preserves_other_file(self):
        api = LocalAPI()
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder) / 'selected.zip'
            partial = target.with_suffix('.partial')
            partial.write_bytes(b'pre-existing')
            with patch.object(api, 'request', return_value={'job': {'exportId': 'fixture-job', 'status': 'done', 'zipReady': True}}), patch.object(api, '_open', return_value=io.BytesIO(b'not zip')):
                with self.assertRaisesRegex(ExportError, 'invalid or unsupported'):
                    api.export_zip('fixture', ['selected'], target)
            self.assertEqual(set(Path(folder).iterdir()), {partial})
            self.assertEqual(partial.read_bytes(), b'pre-existing')
