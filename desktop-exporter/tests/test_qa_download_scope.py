"""A local stub returning a valid but unrelated WDA archive must never publish it."""
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import zipfile
from exporter import LocalAPI, ExportError


def response(account='account', job='job', conversation='peer', stamp=101):
    data=io.BytesIO()
    with zipfile.ZipFile(data,'w') as z:
        m=dict(schemaVersion=1,format='json', exportId=job, account=account,stats={'conversations':1,'messagesExported':1})
        doc=dict(schemaVersion=1,account=account,exportedAt='2030-01-01',filters={},conversation=dict(username=conversation,displayName='fixture',isGroup=False),messages=[dict(type=1,isSent=True,createTime=stamp,content='fixture')])
        z.writestr('manifest.json',json.dumps(m));z.writestr('conversations/one/messages.json',json.dumps(doc))
    return data.getvalue()


class DownloadScope(unittest.TestCase):
    def test_archive_must_match_request_before_publication(self):
        api=LocalAPI()
        for fields in ({'account':'other'}, {'job':'unrelated'}, {'conversation':'unselected'}, {'stamp':103}, {}):
            with self.subTest(fields=fields), TemporaryDirectory() as tmp:
                target=Path(tmp)/'selected.zip'
                target.write_bytes(b'previous file')
                with patch.object(api,'request',return_value={'job':{'exportId':'job','status':'done','zipReady':True}}),patch.object(api,'_open',return_value=io.BytesIO(response(**fields))):
                    if fields:
                        with self.assertRaises(ExportError):api.export_zip('account',['peer'],target,start=100,end=102)
                        self.assertEqual(target.read_bytes(),b'previous file')
                    else:
                        api.export_zip('account',['peer'],target,start=100,end=102)
                        self.assertTrue(zipfile.is_zipfile(target))
                self.assertEqual(list(Path(tmp).iterdir()),[target])
