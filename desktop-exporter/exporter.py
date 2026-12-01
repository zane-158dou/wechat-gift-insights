"""Shili local chat exporter. Python 3.11+, standard library only."""
from __future__ import annotations
import argparse
import csv
import datetime as dt
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import sqlite3
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zipfile

VERSION = "0.2.0"
MAX_MEMBER = 128 * 1024 * 1024
MAX_TOTAL = 512 * 1024 * 1024
MAX_RESPONSE = 16 * 1024 * 1024
FIELDS = ("message_id", "conversation_id", "conversation_name", "is_group", "account_id", "sender_id", "sender", "is_self", "timestamp", "timestamp_unix", "type", "content", "voice_transcript", "source_message_id", "reply_to_server_id", "quoted_content", "source_file", "source_row")

class ExportError(Exception):
    pass

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

class LocalAPI:
    """Only calls the user's running, authorized upstream localhost API."""
    def __init__(self, port=10392):
        self.port = int(port)
        if not 1 <= self.port <= 65535:
            raise ExportError("Invalid local port.")
        self.base = f"http://127.0.0.1:{self.port}"
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())

    def _open(self, path, payload=None, method=None, timeout=45):
        if not path.startswith("/api/chat/") or path.startswith("//"):
            raise ExportError("Invalid local API path.")
        body = None if payload is None else json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(self.base + path, data=body, headers={"Accept": "application/json", "Content-Type": "application/json"}, method=method)
        try:
            return self.opener.open(req, timeout=timeout)
        except (urllib.error.URLError, TimeoutError, OSError) as e:
            if isinstance(e, urllib.error.HTTPError):
                raise ExportError(f"Local service returned HTTP {e.code}. Check upstream access and version; use manual ZIP import if needed.") from e
            raise ExportError("Cannot reach local WeChatDataAnalysis. Open its authorized local service first; check the port.") from e

    def request(self, path, payload=None, method=None):
        with self._open(path, payload, method) as resp:
            data = resp.read(MAX_RESPONSE + 1)
        if len(data) > MAX_RESPONSE:
            raise ExportError("Local API response exceeds size limit.")
        try:
            obj = json.loads(data)
        except (ValueError, UnicodeError) as e:
            raise ExportError("Unexpected local API response.") from e
        if not isinstance(obj, dict) or obj.get("status") != "success":
            raise ExportError("Local API operation did not succeed. Verify account access in the upstream application.")
        return obj

    def accounts(self):
        data = self.request("/api/chat/accounts")
        accounts = data.get("switchable_accounts", data.get("switchableAccounts", data.get("accounts", [])))
        return [str(a) for a in accounts if isinstance(a, str) and a]

    def targets(self, account):
        query = urllib.parse.urlencode({"account": account, "source": "auto", "include_hidden": "false", "include_official": "false"})
        data = self.request("/api/chat/exports/targets?" + query)
        return [{"id": str(t["username"]), "name": str(t.get("displayName") or t.get("name") or t["username"]), "group": bool(t.get("isGroup"))} for t in data.get("targets", []) if isinstance(t, dict) and t.get("username") and not t.get("isHidden")]

    def export_zip(self, account, usernames, target, start=None, end=None, transcribe=False, progress=lambda _: None, deadline=900):
        if not account or not usernames:
            raise ExportError("Choose an authorized account and at least one conversation.")
        if start is not None and end is not None and start > end:
            raise ExportError("Start date must precede end date.")
        payload = {"account": account, "scope": "selected", "usernames": list(dict.fromkeys(usernames)), "source": "auto", "format": "json", "output_mode": "zip", "include_hidden": False, "include_official": False, "include_media": False, "media_kinds": [], "download_remote_media": False, "allow_process_key_extract": False, "privacy_mode": False, "encrypt": False, "transcribe_voice": bool(transcribe), "start_time": start, "end_time": end}
        result = self.request("/api/chat/exports", payload)
        job = result.get("job", {})
        export_id = str(job.get("exportId") or "")
        if not export_id or len(export_id) > 160:
            raise ExportError("Upstream did not return a valid export ID.")
        path = "/api/chat/exports/" + urllib.parse.quote(export_id, safe="")
        until = time.monotonic() + deadline
        while True:
            status = str(job.get("status", "")).lower()
            p = job.get("progress") or {}
            progress(f"Upstream: {status}; conversations {p.get('conversationsDone', 0)}/{p.get('conversationsTotal', '?')}")
            if status == "done" and job.get("zipReady"):
                break
            if status in ("error", "failed", "cancelled", "canceled"):
                raise ExportError(f"Upstream export ended with status {status}. Inspect its task log.")
            if time.monotonic() >= until:
                raise ExportError("Export polling timed out. Inspect the task in the upstream app and import its ZIP manually.")
            time.sleep(0.6)
            job = self.request(path).get("job", {})
        target = Path(target)
        tmp = target.with_suffix(".partial")
        size = 0
        try:
            with self._open(path + "/download", timeout=90) as response, tmp.open("wb") as out:
                while True:
                    data = response.read(1024 * 1024)
                    if not data:
                        break
                    size += len(data)
                    if size > MAX_TOTAL:
                        raise ExportError("Downloaded archive exceeds 512 MiB; export a smaller date range.")
                    out.write(data)
            if not zipfile.is_zipfile(tmp):
                raise ExportError("Upstream returned an invalid or unsupported archive.")
            tmp.replace(target)
        finally:
            tmp.unlink(missing_ok=True)
        return target


def sha256_file(path):
    h = hashlib.sha256()
    with Path(path).open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def first(obj, *names, default=None):
    for k in names:
        if k in obj and obj[k] is not None and obj[k] != "":
            return obj[k]
    return default


def string(v):
    if v is None:
        return ""
    if isinstance(v, (dict, list)):
        return json.dumps(v, ensure_ascii=False, separators=(",", ":"))
    return str(v)


def bool_value(v):
    if isinstance(v, bool):
        return v
    if v in (0, 1):
        return bool(v)
    if isinstance(v, str):
        if v.strip().lower() in ("true", "1", "yes"): return True
        if v.strip().lower() in ("false", "0", "no"): return False
    return None


def time_values(v):
    if v is None or v == "":
        return "", None
    try:
        if isinstance(v, (int, float)) or (isinstance(v, str) and v.strip().replace(".", "", 1).isdigit()):
            n = float(v)
            if n > 1e12: n /= 1000
            if not 0 < n < 253402300799: return string(v), None
            return dt.datetime.fromtimestamp(n, dt.timezone.utc).isoformat(), n
        text = string(v)
        d = dt.datetime.fromisoformat(text.replace("Z", "+00:00"))
        # Do not invent a timezone for naive source timestamps.
        return text, d.timestamp() if d.tzinfo else None
    except (ValueError, OverflowError, OSError, TypeError):
        return string(v), None


def date_bound(text, end=False):
    if not text.strip(): return None
    d = dt.date.fromisoformat(text.strip())
    moment = dt.datetime.combine(d + dt.timedelta(days=1 if end else 0), dt.time.min)
    return int(moment.timestamp()) - int(end)


def normalized(row, meta, file_name, rownum):
    if not isinstance(row, dict):
        raise ExportError(f"Non-object message at {file_name}:{rownum}.")
    conv = meta.get("conversation") if isinstance(meta.get("conversation"), dict) else {}
    c_id = string(first(row, "conversation_id", "conversationId", "conversationUsername", "talker", "chat_id", "session", default=first(conv, "username", "id")))
    c_name = string(first(row, "conversation_name", "conversationName", "chat_name", default=first(conv, "displayName", "name", default=c_id)))
    account = string(first(row, "account_id", "account", default=meta.get("account")))
    sender_obj = first(row, "sender", default="")
    sender = string(first(row, "senderDisplayName", "senderName", "sender_name", "speaker", "nickname", "alias", default=sender_obj.get("name", "") if isinstance(sender_obj, dict) else sender_obj))
    sender_id = string(first(row, "senderUsername", "sender_id", "senderId", "senderWxid", "fromUser", default=sender_obj.get("id", "") if isinstance(sender_obj, dict) else ""))
    sender = sender or sender_id
    is_self = bool_value(first(row, "is_self", "isSelf", "isSent", "isSend", "is_sent", "is_send", "isMe"))
    timestamp, epoch = time_values(first(row, "timestamp_unix", "createTime", "timestamp", "time", "datetime", "createTimeText", "created_at", "date"))
    typ = string(first(row, "renderType", "type", "message_type", "msgType", default="unknown"))
    content = string(first(row, "content", "text", "message", "body", "title", "description", "fileName", default=""))
    transcript = string(first(row, "voiceTranscript", "voice_transcript", "transcript", default=""))
    # Without a message-shaped record, do not mistake manifest/contacts for chats.
    if not (sender or sender_id or timestamp or is_self is not None) or not any(k in row for k in ("content", "text", "message", "body", "title", "description", "fileName", "renderType", "type", "message_type", "msgType", "voiceTranscript", "voice_transcript")):
        raise ExportError(f"Unrecognized message schema at {file_name}:{rownum}. Use a supported JSON/JSONL/CSV chat export.")
    sid = string(first(row, "serverId", "server_id", "source_message_id", "message_id", "msgId", "id", default=""))
    if sid in ("0", "", "None"):
        sid = ""
    if not c_id: c_id = c_name or f"file:{file_name}"
    c_name = c_name or c_id
    group = bool_value(first(row, "is_group", "isGroup", "isChatRoom", default=conv.get("isGroup")))
    if c_id.endswith("@chatroom"): group = True
    identity = [account, c_id, sid, sender_id, sender, is_self, timestamp, typ, content, transcript]
    # Retain repeated messages when source does not provide reliable global ID.
    if not sid: identity += [meta.get("_source_digest", ""), file_name, rownum]
    msgid = hashlib.sha256(json.dumps(identity, ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()[:32]
    reply = string(first(row, "replyToServerId", "reply_to_server_id", "replyToMessageId", default=""))
    quoted = string(first(row, "quotedContent", "quoted_content", default=""))
    return {"message_id": msgid, "conversation_id": c_id, "conversation_name": c_name, "is_group": group, "account_id": account, "sender_id": sender_id, "sender": sender, "is_self": is_self, "timestamp": timestamp, "timestamp_unix": epoch, "type": typ, "content": content, "voice_transcript": transcript, "source_message_id": sid, "reply_to_server_id": reply, "quoted_content": quoted, "source_file": file_name, "source_row": rownum}


def rows_from_json(stream, name, digest=""):
    try:
        obj = json.load(stream)
    except (ValueError, UnicodeError) as e:
        raise ExportError(f"Invalid JSON in {name}.") from e
    if isinstance(obj, list):
        rows, meta = obj, {}
    elif isinstance(obj, dict) and isinstance(obj.get("messages"), list):
        rows, meta = obj["messages"], obj
    else:
        raise ExportError(f"Unsupported JSON structure in {name}; expected an array or a messages array.")
    meta = dict(meta, _source_digest=digest)
    for n, row in enumerate(rows, 1):
        yield normalized(row, meta, name, n)


def rows_from_jsonl(stream, name, digest=""):
    for n, line in enumerate(stream, 1):
        if not line.strip(): continue
        try: row = json.loads(line)
        except ValueError as e: raise ExportError(f"Invalid JSONL at {name}:{n}.") from e
        yield normalized(row, {"_source_digest": digest}, name, n)


def rows_from_csv(stream, name, digest=""):
    reader = csv.DictReader(stream)
    if not reader.fieldnames:
        raise ExportError(f"Missing CSV header: {name}")
    for n, row in enumerate(reader, 2):
        yield normalized(row, {"_source_digest": digest}, name, n)


def read_rows(path, digest=""):
    path = Path(path)
    if path.stat().st_size > MAX_TOTAL:
        raise ExportError("Input exceeds 512 MiB. Split by conversation or date.")
    suffix = path.suffix.lower()
    if suffix == ".zip":
        with zipfile.ZipFile(path) as z:
            # No archive extraction and no path traversal. WDA archives use per-session messages.json.
            members = [i for i in z.infolist() if not i.is_dir() and i.filename.rsplit("/", 1)[-1] == "messages.json"]
            if not members:
                raise ExportError("ZIP has no WeChatDataAnalysis messages.json. Export JSON format first.")
            if len(members) > 10000 or sum(i.file_size for i in members) > MAX_TOTAL or any(i.file_size > MAX_MEMBER or i.flag_bits & 1 for i in members):
                raise ExportError("ZIP contains encrypted or oversized message entries. Split export into smaller ranges.")
            for info in members:
                with z.open(info) as raw, io.TextIOWrapper(raw, encoding="utf-8-sig") as stream:
                    yield from rows_from_json(stream, info.filename, digest)
    elif suffix in (".json", ".jsonl", ".csv"):
        if suffix == ".json" and path.stat().st_size > MAX_MEMBER:
            raise ExportError("JSON exceeds 128 MiB; split the file or use JSONL.")
        with path.open("r", encoding="utf-8-sig", newline="") as stream:
            fn = {".json": rows_from_json, ".jsonl": rows_from_jsonl, ".csv": rows_from_csv}[suffix]
            yield from fn(stream, path.name, digest)
    elif suffix in (".sqlite", ".sqlite3", ".db"):
        # Independent, read-only adapter for an explicitly provided plaintext exchange database.
        # Not a reader for encrypted WeChat databases; never scans application directories.
        with path.open("rb") as f:
            if f.read(16) != b"SQLite format 3\x00":
                raise ExportError("Only plaintext SQLite exchange databases are supported; encrypted WeChat databases are not supported.")
        conn = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)
        conn.row_factory = sqlite3.Row
        try:
            conn.execute("PRAGMA query_only=ON")
            table = conn.execute("SELECT type FROM sqlite_master WHERE name='shili_messages'").fetchone()
            if not table or table[0] != "table":
                raise ExportError("SQLite input must contain a shili_messages exchange table (see README).")
            columns = {r[1] for r in conn.execute("PRAGMA table_info(shili_messages)")}
            required = {"conversation_id", "sender_id", "sender", "is_self", "is_group", "timestamp", "type", "content"}
            if not required <= columns:
                raise ExportError("SQLite exchange table is missing required columns.")
            for n, row in enumerate(conn.execute("SELECT * FROM shili_messages ORDER BY rowid"), 1):
                yield normalized(dict(row), {"_source_digest": digest}, path.name, n)
        finally:
            conn.close()
    else:
        raise ExportError("Supported files: WDA JSON ZIP, JSON, JSONL, CSV, plaintext exchange SQLite.")


def safe_csv_value(v):
    if isinstance(v, str) and v.lstrip().startswith(("=", "+", "-", "@", "\t", "\r")):
        return "'" + v
    return v



def write_shili_chats(db, stage):
    """Generate separate private-chat files matching the documented Memobase contract.

    Never infer A/B, never put group chats into a dual-person profile, and never
    silently truncate to fit Shili's current import limits.
    """
    result = []
    dest = stage / "shili-private-chats"
    for key, count in db.execute("SELECT conv_key, count(*) FROM records GROUP BY conv_key"):
        item = {"conversation_key": key, "source_rows": count}
        if count > 60000:
            result.append({**item, "status": "skipped", "reason": "over_60000_source_rows"}); continue
        dest.mkdir(exist_ok=True)
        path = dest / (key + ".json")
        roles = {}; role_senders = {}; emitted = 0; skipped = 0; error = ""; known_private = False
        with path.open("w", encoding="utf-8", newline="\n") as out:
            out.write('{"blob_type":"chat","blob_data":{"messages":[\n')
            for ordinal, (payload,) in enumerate(db.execute("SELECT payload FROM records WHERE conv_key=? ORDER BY seq", (key,)), 1):
                row = json.loads(payload)
                if row["is_group"] is True: error = "group_chat"; break
                known_private |= row["is_group"] is False
                item["conversation_name"] = row["conversation_name"]
                typ = row["type"].lower()
                if typ in ("system", "10000", "10002"): skipped += 1; continue
                content = row["voice_transcript"] if typ == "voice" and row["voice_transcript"] else row["content"]
                if not content.strip(): skipped += 1; continue
                if row["is_self"] is None or not (row["sender_id"] or row["sender"]): error = "unverified_sender_direction"; break
                identity = row["sender_id"] or row["sender"]
                role = "user" if row["is_self"] else "assistant"
                if (identity in roles and roles[identity] != role) or (role in role_senders and role_senders[role] != identity): error = "sender_conflict_or_multiple_senders"; break
                roles[identity] = role; role_senders[role] = identity
                # Limit is measured in UTF-16 code units in the existing web importer.
                if len(content.encode("utf-16-le")) // 2 > 256000: error = "message_over_shili_limit"; break
                record = {"role": role, "content": content, "alias": row["sender"] or identity, "sender_id": identity, "source_row": ordinal}
                if row["timestamp"]: record["created_at"] = row["timestamp"]
                if row["source_message_id"]: record["serverId"] = row["source_message_id"]
                if row["reply_to_server_id"]: record["replyToServerId"] = row["reply_to_server_id"]
                if row["quoted_content"]: record["quotedContent"] = row["quoted_content"]
                if typ not in ("text", "chat", "message", "1") and not (typ == "voice" and row["voice_transcript"]): record["type"] = "non_text"
                out.write((",\n" if emitted else "") + json.dumps(record, ensure_ascii=False, separators=(",", ":")))
                emitted += 1
            out.write("\n]}}\n")
        if not error and not known_private: error = "private_chat_not_confirmed_by_source"
        if not error and not emitted: error = "no_attributed_messages"
        if not error and path.stat().st_size > 32 * 1024 * 1024: error = "over_32_mib"
        if error:
            path.unlink(missing_ok=True); result.append({**item, "status": "skipped", "reason": error})
        else:
            result.append({**item, "status": "ready", "file": str(path.relative_to(stage)).replace(os.sep, "/"), "rows": emitted, "omitted_system_or_empty": skipped, "sha256": sha256_file(path)})
    return result


def convert(paths, output, progress=lambda _: None):
    paths = [Path(p) for p in paths]
    if not paths: raise ExportError("Choose at least one authorized export file.")
    output = Path(output).expanduser().resolve()
    output.mkdir(parents=True, exist_ok=True)
    token = dt.datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:8]
    final = output / ("shili-export-" + token)
    stage = Path(tempfile.mkdtemp(prefix=".shili-", dir=output))
    db = None
    try:
        db = sqlite3.connect(stage / "staging.sqlite3")
        db.execute("CREATE TABLE records (message_id TEXT PRIMARY KEY, seq INTEGER, epoch REAL, conv_key TEXT, payload TEXT)")
        read = kept = duplicate = unknown_sender = unknown_direction = unknown_time = 0
        sources = []
        for path in paths:
            digest = sha256_file(path)
            sources.append({"file": path.name, "sha256": digest, "size_bytes": path.stat().st_size})
            for row in read_rows(path, digest):
                read += 1
                payload = json.dumps(row, ensure_ascii=False, separators=(",", ":"))
                conv_key = hashlib.sha256(json.dumps([row["account_id"], row["conversation_id"]], ensure_ascii=False).encode("utf-8")).hexdigest()[:24]
                cursor = db.execute("INSERT OR IGNORE INTO records VALUES (?, ?, ?, ?, ?)", (row["message_id"], read, row["timestamp_unix"], conv_key, payload))
                if cursor.rowcount:
                    kept += 1
                    unknown_sender += not bool(row["sender"] or row["sender_id"])
                    unknown_direction += row["is_self"] is None
                    unknown_time += row["timestamp_unix"] is None
                else: duplicate += 1
                if read % 1000 == 0:
                    db.commit()
                    progress(f"Parsed {read:,} messages; retained {kept:,}.")
        db.commit()
        if not kept: raise ExportError("No messages were exported.")
        convs, types = {}, {}
        # Source order is retained rather than inventing time ordering for unknown timestamps.
        with (stage / "messages.jsonl").open("w", encoding="utf-8", newline="\n") as jl, (stage / "messages.json").open("w", encoding="utf-8", newline="\n") as jf, (stage / "messages.csv").open("w", encoding="utf-8-sig", newline="") as cf:
            writer = csv.DictWriter(cf, fieldnames=FIELDS)
            writer.writeheader()
            jf.write('{"schemaVersion":"shili.chat.v1","messages":[\n')
            for i, (payload,) in enumerate(db.execute("SELECT payload FROM records ORDER BY seq")):
                row = json.loads(payload)
                jl.write(payload + "\n")
                jf.write((",\n" if i else "") + payload)
                writer.writerow({k: safe_csv_value(row[k]) for k in FIELDS})
                conv_key = (row["account_id"], row["conversation_id"])
                convs[conv_key] = convs.get(conv_key, 0) + 1
                types[row["type"]] = types.get(row["type"], 0) + 1
            jf.write("\n]}\n")
        compatibility = write_shili_chats(db, stage)
        db.close(); db = None
        (stage / "staging.sqlite3").unlink()
        manifest = {"version": VERSION, "schema": "shili.chat.v1", "created_at": dt.datetime.now(dt.timezone.utc).isoformat(), "sources": sources, "input_rows": read, "exported_rows": kept, "exact_duplicate_rows": duplicate, "unknown_sender": unknown_sender, "unknown_is_self": unknown_direction, "unknown_absolute_time": unknown_time, "conversation_count": len(convs), "message_type_counts": types, "shili_private_chat_files": compatibility, "outputs": {n: {"sha256": sha256_file(stage/n), "bytes": (stage/n).stat().st_size} for n in ("messages.jsonl", "messages.json", "messages.csv")}, "notes": ["Source order retained; timestamps without timezone are not assumed to be UTC.", "No image or audio content downloaded by this exporter; text transcript included when provided.", "CSV formula-like cells are escaped; JSON/JSONL preserve content."]}
        (stage / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
        stage.rename(final)
        progress(f"Completed: {kept:,} messages in {len(convs)} conversations.")
        return final, manifest
    except (OSError, zipfile.BadZipFile, UnicodeError, sqlite3.Error, csv.Error) as e:
        raise ExportError(f"File processing failed: {type(e).__name__}. Verify export format and available disk space.") from e
    finally:
        if db is not None: db.close()
        if stage.exists(): shutil.rmtree(stage, ignore_errors=True)


def main():
    parser = argparse.ArgumentParser(description="Shili local WeChat export bridge and file normalizer")
    parser.add_argument("--version", action="version", version=VERSION)
    parser.add_argument("--self-test", metavar="RESULT_FILE", help="Write a synthetic local smoke-test result for packaged builds")
    subs = parser.add_subparsers(dest="command")
    c = subs.add_parser("convert", help="Convert authorized JSON ZIP, JSON, JSONL, CSV")
    c.add_argument("files", nargs="+"); c.add_argument("--output", required=True); c.add_argument("--confirm-authorized", action="store_true")
    l = subs.add_parser("list", help="List authorized local accounts or conversations")
    l.add_argument("--port", type=int, default=10392); l.add_argument("--account"); l.add_argument("--confirm-authorized", action="store_true")
    e = subs.add_parser("export", help="Export explicitly selected conversations via local WDA API")
    e.add_argument("--port", type=int, default=10392); e.add_argument("--account", required=True); e.add_argument("--conversation", action="append", required=True); e.add_argument("--output", required=True); e.add_argument("--start", default=""); e.add_argument("--end", default=""); e.add_argument("--transcribe", action="store_true"); e.add_argument("--confirm-authorized", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        result = Path(args.self_test).resolve()
        with tempfile.TemporaryDirectory() as temp:
            d = Path(temp)
            p = d / "demo.json"
            p.write_text(json.dumps({"conversation":{"username":"demo-peer","isGroup":False},"messages":[{"senderUsername":"demo","isSent":True,"renderType":"text","content":"test","serverId":"10000000000000001"},{"senderUsername":"peer","isSent":False,"renderType":"text","content":"reply"}]}), encoding="utf-8")
            _, manifest = convert([p], d / "exports")
            assert manifest["exported_rows"] == 2 and manifest["shili_private_chat_files"][0]["status"] == "ready"
        result.write_text(json.dumps({"version":VERSION,"status":"pass","messages":2}), encoding="utf-8")
        return
    if not args.command:
        from gui import launch
        launch(); return
    if not args.confirm_authorized: parser.error("Confirm you are authorized to export the selected data with --confirm-authorized.")
    try:
        if args.command == "convert":
            folder, m = convert(args.files, args.output, print); print(folder)
        elif args.command == "list":
            api = LocalAPI(args.port); print(json.dumps(api.targets(args.account) if args.account else api.accounts(), ensure_ascii=False, indent=2))
        else:
            api = LocalAPI(args.port)
            authorized = {x["id"] for x in api.targets(args.account)}
            if not set(args.conversation) <= authorized: raise ExportError("A selected conversation is not in the visible authorized target list.")
            with tempfile.TemporaryDirectory() as tmp:
                path = api.export_zip(args.account, args.conversation, Path(tmp)/"messages.zip", date_bound(args.start), date_bound(args.end, True), args.transcribe, print)
                folder, m = convert([path], args.output, print); print(folder)
    except (ExportError, ValueError) as exc:
        print(f"Error: {exc}", file=sys.stderr); sys.exit(1)

if __name__ == "__main__":
    main()
