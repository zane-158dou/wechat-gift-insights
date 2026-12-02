import csv
import io
import json
import tempfile
import threading
import unittest
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from exporter import LocalAPI, ExportError, convert, sha256_file, date_bound


def sample_archive():
    out = io.BytesIO()
    rows = [
        {"serverId":"10001", "senderUsername":"self", "senderDisplayName":"Alice", "isSent":True,"createTime":1765000000,"renderType":"text","content":"\u60f3\u4e70\u4e00\u672c\u4e66"},
        {"serverId":"10002", "senderUsername":"friend", "senderDisplayName":"Bob", "isSent":False,"createTime":1765000060,"renderType":"voice","content":"[voice]","voiceTranscript":"\u6211\u4e5f\u559c\u6b22\u8bfb\u4e66"},
        {"serverId":"10003", "senderUsername":"friend", "isSent":False,"createTime":1765000090,"renderType":"text","content":"=1+1"},
    ]
    for row in rows: row['type'] = 34 if row['renderType']=='voice' else 1
    rows[1]['voiceTranscriptStatus'] = 'success'
    meta = {'schemaVersion':1,'account':'demo','exportedAt':'2026-01-01','filters':{},'conversation':{'username':'friend','displayName':'Bob','isGroup':False},'messages':rows+[rows[0]]}
    with zipfile.ZipFile(out,"w",zipfile.ZIP_DEFLATED) as z:
        z.writestr('conversations/0001_Bob/messages.json',json.dumps(meta,ensure_ascii=False))
        z.writestr('manifest.json',json.dumps({'schemaVersion':1,'account':'demo','exportId':'demo','format':'json','stats':{'messages':4,'conversations':1}}))
    return out.getvalue()

class TestConvert(unittest.TestCase):
    def test_wda_zip_and_integrity(self):
        with tempfile.TemporaryDirectory() as t:
            root=Path(t); p=root/"sample.zip"; p.write_bytes(sample_archive())
            d,m=convert([p],root/"out")
            self.assertEqual((m["input_rows"],m["exported_rows"],m["exact_duplicate_rows"]),(4,3,1))
            rows=json.loads((d/"messages.json").read_text(encoding="utf-8"))["messages"]
            self.assertEqual(rows[0]["sender"],"Alice"); self.assertTrue(rows[0]["is_self"]); self.assertFalse(rows[1]["is_self"])
            self.assertEqual(rows[1]["voice_transcript"],"\u6211\u4e5f\u559c\u6b22\u8bfb\u4e66")
            self.assertEqual(rows[2]["content"],"=1+1")
            with (d/"messages.csv").open(encoding="utf-8-sig",newline="") as f: self.assertEqual(list(csv.DictReader(f))[2]["content"],"'=1+1")
            self.assertFalse((d/"staging.sqlite3").exists()); self.assertFalse((root/"untrusted.txt").exists())
            for name,info in m["outputs"].items():self.assertEqual(sha256_file(d/name),info["sha256"])
    def test_shili_private_contract(self):
        with tempfile.TemporaryDirectory() as t:
            root=Path(t); p=root/"sample.zip"; p.write_bytes(sample_archive())
            d,m=convert([p],root/"out")
            item=m["shili_private_chat_files"][0];self.assertEqual(item["status"],"ready")
            doc=json.loads((d/item["file"]).read_text(encoding="utf-8"));self.assertEqual(doc["blob_type"],"chat")
            rows=doc["blob_data"]["messages"]
            self.assertEqual([r["role"] for r in rows],["user","assistant","assistant"])
            self.assertEqual([r["source_row"] for r in rows],[1,2,3]);self.assertEqual(rows[1]["content"],"\u6211\u4e5f\u559c\u6b22\u8bfb\u4e66")
            self.assertEqual(rows[0]["serverId"],"10001")
    def test_group_never_exports_profile_file(self):
        with tempfile.TemporaryDirectory() as t:
            root=Path(t);p=root/"group.json";p.write_text(json.dumps({"conversation":{"username":"test@chatroom","isGroup":True},"messages":[{"senderUsername":"A","isSent":True,"content":"hello","type":"text"}]}),encoding="utf-8")
            d,m=convert([p],root/"out")
            self.assertEqual(m["exported_rows"],1);self.assertEqual(m["shili_private_chat_files"][0]["reason"],"group_chat")
            self.assertEqual(list((d/"shili-private-chats").glob("*.json")),[])
    def test_20000_jsonl(self):
        with tempfile.TemporaryDirectory() as t:
            root=Path(t); p=root/"large.jsonl"
            with p.open("w",encoding="utf-8") as f:
                for i in range(20000):
                    f.write(json.dumps({"id":str(i+1),"conversation_id":"test","sender":"A" if i%2 else "B","timestamp":1765000000+i,"content":"message "+str(i),"type":"text","is_self":i%2==1})+"\n")
            d,m=convert([p],root/"out")
            self.assertEqual(m["exported_rows"],20000)
            with (d/"messages.jsonl").open(encoding="utf-8") as f:self.assertEqual(sum(1 for _ in f),20000)
            self.assertEqual(m["unknown_is_self"],0)
    def test_unknown_and_repeated(self):
        with tempfile.TemporaryDirectory() as t:
            root=Path(t); p=root/"sample.json"
            p.write_text(json.dumps([{"sender":"A","time":"2026-12-01 10:00:00","text":"hello"}]*2),encoding="utf-8")
            _,m=convert([p],root/"out")
            self.assertEqual(m["exported_rows"],2); self.assertEqual(m["unknown_is_self"],2); self.assertEqual(m["unknown_absolute_time"],2)
    def test_invalid_atomic(self):
        with tempfile.TemporaryDirectory() as t:
            root=Path(t); p=root/"bad.jsonl";p.write_text('{"sender":"A","content":"hello"}\nBAD\n')
            with self.assertRaises(ExportError):convert([p],root/"out")
            self.assertEqual(list((root/"out").iterdir()),[])
    def test_invalid_archive(self):
        with tempfile.TemporaryDirectory() as t:
            root=Path(t);p=root/"bad.zip"
            with zipfile.ZipFile(p,"w") as z:z.writestr("contacts.json","[]")
            with self.assertRaises(ExportError):convert([p],root/"out")
            p.write_bytes(sample_archive())
            with zipfile.ZipFile(p,'a') as z:z.writestr('../../untrusted.txt','reject traversal')
            with self.assertRaises(ExportError):convert([p],root/'out')
    def test_csv(self):
        with tempfile.TemporaryDirectory() as t:
            root=Path(t);p=root/"input.csv";p.write_text('sender,content,timestamp,is_self\nA,"hi, friend",2026-12-01T10:00:00+08:00,0\n')
            d,m=convert([p],root/"out");self.assertEqual(m["exported_rows"],1)
            row=json.loads((d/"messages.jsonl").read_text(encoding="utf-8")); self.assertEqual(row["content"],"hi, friend"); self.assertFalse(row["is_self"]); self.assertIsNotNone(row["timestamp_unix"])
    def test_dates(self):
        self.assertEqual(date_bound("2026-12-01",True)-date_bound("2026-12-01"),86399)
        self.assertIsNone(date_bound(""))

class Handler(BaseHTTPRequestHandler):
    payload=None
    def log_message(self,*args):pass
    def sendj(self,x):
        raw=json.dumps(x).encode();self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(raw)));self.end_headers();self.wfile.write(raw)
    def do_GET(self):
        if self.path=="/api/chat/accounts":self.sendj({"status":"success","switchable_accounts":["demo"]})
        elif self.path.startswith("/api/chat/exports/targets?"):self.sendj({"status":"success","targets":[{"username":"friend","displayName":"Bob","isGroup":False},{"username":"hidden","isHidden":True}]})
        elif self.path=="/api/chat/exports/id1":self.sendj({"status":"success","job":{"status":"done","zipReady":True,"exportId":"id1"}})
        elif self.path=="/api/chat/exports/id1/download":
            raw=sample_archive();self.send_response(200);self.send_header("Content-Length",str(len(raw)));self.end_headers();self.wfile.write(raw)
        else:self.send_error(404)
    def do_POST(self):
        if self.path!="/api/chat/exports":self.send_error(404);return
        Handler.payload=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.sendj({"status":"success","job":{"status":"running","exportId":"id1"}})

class TestBridge(unittest.TestCase):
    def test_mock_end_to_end(self):
        s=ThreadingHTTPServer(("127.0.0.1",0),Handler);t=threading.Thread(target=s.serve_forever,daemon=True);t.start()
        try:
            api=LocalAPI(s.server_port);self.assertEqual(api.accounts(),["demo"]);self.assertEqual(api.targets("demo"),[{"id":"friend","name":"Bob","group":False}])
            with tempfile.TemporaryDirectory() as tmp:
                p=api.export_zip("demo",["friend"],Path(tmp)/"raw.zip",deadline=10)
                d,m=convert([p],Path(tmp)/"out");self.assertEqual(m["exported_rows"],3)
                self.assertEqual(Handler.payload["scope"],"selected");self.assertEqual(Handler.payload["usernames"],["friend"])
                for k in ("include_media","include_hidden","include_official","download_remote_media","allow_process_key_extract"):self.assertFalse(Handler.payload[k])
        finally:s.shutdown();s.server_close();t.join(2)
    def test_no_unselected(self):
        api=LocalAPI();self.assertRaises(ExportError,api.export_zip,"demo",[],Path("x.zip"))

if __name__=="__main__":unittest.main()
