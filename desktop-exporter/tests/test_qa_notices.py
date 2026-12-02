import sys
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'packaging'))
from runtime_notices import NAME, verify_bundle

class NoticeGate(unittest.TestCase):
    def test_changed_or_unreviewed_bundle_fails(self):
        with TemporaryDirectory() as tmp:
            d=Path(tmp); resources=d/'Test.app/Contents/Resources';resources.mkdir(parents=True)
            notice=d/NAME;notice.write_bytes(b'synthetic legal notice'); embedded=resources/NAME
            embedded.write_bytes(b'other')
            with self.assertRaisesRegex(RuntimeError,'differ'):verify_bundle(d,'Test',notice,'darwin')
            embedded.write_bytes(notice.read_bytes()); verify_bundle(d,'Test',notice,'darwin')
            (resources/'unreviewed.dylib').touch()
            with self.assertRaisesRegex(RuntimeError,'Unreviewed'):verify_bundle(d,'Test',notice,'darwin')
