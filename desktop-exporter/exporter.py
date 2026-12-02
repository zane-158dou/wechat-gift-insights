"""Shili local chat exporter. Python 3.11+, standard library only."""
from __future__ import annotations
import argparse
import csv
import datetime as dt
import hashlib
from contextlib import closing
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
import adapter_generic
from incremental import MAX_LINE_BYTES
import shili_contract as web_contract
import adapter_wetrace
import adapter_wda_moect
from adapter_core import CANONICAL_FIELDS, EXTRA_FIELDS, SCHEMA_VERSION, ChatSource, ImportAdapter, canonicalize, fingerprint

VERSION = "0.2.0"
MAX_MEMBER = 128 * 1024 * 1024
MAX_TOTAL = 512 * 1024 * 1024
MAX_RESPONSE = 16 * 1024 * 1024
FIELDS = CANONICAL_FIELDS + EXTRA_FIELDS
# Content options chosen by the user in the export settings step. All default to included.
DEFAULT_OPTIONS = {"include_quotes": True, "include_voice_transcripts": True, "include_non_text": True}
TEXT_TYPES = ('text', 'quote', 'reply')
SYSTEM_TYPES = ("system", "10000", "10002")


class ExportError(Exception):
    pass


class ExportCancelled(ExportError):
    """The user cancelled. No partial result is ever published."""


def _check_cancel(cancel):
    if cancel is not None and cancel.is_set():
        raise ExportCancelled("Export cancelled. No partial result was published.")


def _emit(progress, stage, message, processed=None, total=None):
    """Structured progress event: stage, human message, processed count, total (None if unknown)."""
    if progress is not None:
        progress({"stage": stage, "message": message, "processed": processed, "total": total})


def _sleep_cancellable(seconds, cancel):
    until = time.monotonic() + seconds
    while True:
        _check_cancel(cancel)
        left = until - time.monotonic()
        if left <= 0:
            return
        time.sleep(min(0.1, left))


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

    def export_zip(self, account, usernames, target, start=None, end=None, transcribe=False, progress=None, deadline=900, cancel=None):
        _check_cancel(cancel)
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
        target = Path(target)
        with tempfile.NamedTemporaryFile(dir=target.parent, suffix=".partial", delete=False) as staging:
            tmp = Path(staging.name)
        size = 0
        try:
            until = time.monotonic() + deadline
            while True:
                _check_cancel(cancel)
                status = str(job.get("status", "")).lower()
                p = job.get("progress") or {}
                done = p.get("conversationsDone", 0)
                total = p.get("conversationsTotal")
                _emit(progress, "fetch", f"Upstream: {status}; conversations {done}/{total if total is not None else '?'}", done, total)
                if status == "done" and job.get("zipReady"):
                    break
                if status in ("error", "failed", "cancelled", "canceled"):
                    raise ExportError(f"Upstream export ended with status {status}. Inspect its task log.")
                if time.monotonic() >= until:
                    raise ExportError("Export polling timed out. Inspect the task in the upstream app and import its ZIP manually.")
                _sleep_cancellable(0.6, cancel)
                job = self.request(path).get("job", {})
            _emit(progress, "download", "Downloading archive from the local service", 0, None)
            with self._open(path + "/download", timeout=90) as response, tmp.open("wb") as out:
                while True:
                    _check_cancel(cancel)
                    data = response.read(1024 * 1024)
                    if not data:
                        break
                    size += len(data)
                    if size > MAX_TOTAL:
                        raise ExportError("Downloaded archive exceeds 512 MiB; export a smaller date range.")
                    out.write(data)
            if not zipfile.is_zipfile(tmp):
                raise ExportError("Upstream returned an invalid or unsupported archive.")
            try:
                adapter_wda_moect.validate_download_scope(tmp, account, export_id, payload['usernames'], start, end, lambda: _check_cancel(cancel))
            except (ValueError, zipfile.BadZipFile) as exc:
                raise ExportError('Downloaded ZIP does not match the requested job, account, conversations or date range.') from exc
            _check_cancel(cancel)
            tmp.replace(target)
        except ExportCancelled:
            # Local cancellation only. WDA versions may expose DELETE for cancellation;
            # this client does not claim that the upstream job has stopped.
            raise ExportCancelled("Cancelled locally. The upstream WeChatDataAnalysis task may still be running; check it there. No partial file was kept.") from None
        finally:
            tmp.unlink(missing_ok=True)
        return target


def sha256_file(path, cancel=None):
    h = hashlib.sha256()
    with Path(path).open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            _check_cancel(cancel)
            h.update(block)
    return h.hexdigest()



def date_bound(text, end=False):
    if not text.strip(): return None
    d = dt.date.fromisoformat(text.strip())
    moment = dt.datetime.combine(d + dt.timedelta(days=1 if end else 0), dt.time.min)
    return int(moment.timestamp()) - int(end)


def snapshot_input(source, folder, cancel):
    if not source.is_file() or source.stat().st_size > MAX_TOTAL:
        raise ExportError('Expected a regular input of at most 512 MiB.')
    def check_sqlite():
        if source.suffix.lower() in adapter_generic.SQL_SUFFIX:
            try: adapter_generic.check_sqlite_snapshot(source)
            except ValueError as exc: raise ExportError(str(exc)) from exc
    check_sqlite()
    folder.mkdir(parents=True); target = folder / source.name
    digest = hashlib.sha256(); size = 0
    with source.open('rb') as inp, target.open('xb') as out:
        for block in iter(lambda: inp.read(1024 * 1024), b''):
            _check_cancel(cancel); size += len(block)
            if size > MAX_TOTAL: raise ExportError('Input grew beyond 512 MiB.')
            digest.update(block); out.write(block)
    check_sqlite()
    return target, digest.hexdigest()


def select_adapter(path: Path, requested: str) -> tuple[str, ImportAdapter]:
    if requested not in ('auto', *ChatSource): raise ExportError('Unsupported source selection.')
    if not path.is_file() or path.stat().st_size > MAX_TOTAL: raise ExportError('Expected a file of at most 512 MiB.')
    if path.suffix.lower() == '.json' and path.stat().st_size > MAX_MEMBER: raise ExportError('JSON exceeds 128 MiB.')
    matches = []
    for module, labels in ((adapter_wetrace, ('wetrace',)), (adapter_wda_moect, ('wda','moect'))):
        if requested != 'auto' and requested not in labels: continue
        found = module.detect(path)
        if found == 'wetrace' and path.suffix.lower() == '.zip':
            return found, module  # Validated root data.js and rejected mixed chat layouts.
        if found in labels and requested in ('auto', found): matches.append((found,module))
    if len(matches) == 1: return matches[0]
    if len(matches) > 1: raise ExportError('Ambiguous source; use --source to select the adapter.')
    if requested in ('auto','generic') and adapter_generic.detect(path): return 'generic', adapter_generic
    raise ExportError('No matching adapter for this file and source selection.')


def read_rows(path, digest, source, adapter, batch):
    with closing(adapter.iter_rows(path, source)) as rows:
        for raw in rows:
            yield canonicalize(raw, source, path.name, digest, batch)


def safe_csv_value(v):
    if isinstance(v, dict): return json.dumps(v, ensure_ascii=False, separators=(',', ':'))
    if isinstance(v, str) and v.lstrip().startswith(("=", "+", "-", "@", "\t", "\r")):
        return "'" + v
    return v


def is_text_like(row):
    typ = row["type"].lower()
    return typ in TEXT_TYPES or (typ == 'voice' and bool((row['voice_transcript'] or '').strip()))


def analysis_text(row):
    """Text that may enter analysis as evidence, or None. Placeholders and system rows are never evidence."""
    if not row['eligible_for_analysis']: return None
    return row['voice_transcript'] if row['type'] == 'voice' else row['content']


def normalize_options(options):
    opts = dict(DEFAULT_OPTIONS)
    for key, value in (options or {}).items():
        if key not in DEFAULT_OPTIONS:
            raise ExportError(f"Unknown export option: {key}")
        opts[key] = bool(value)
    return opts


def apply_options(row, opts):
    """Apply the user's content options. Returns None when the row is excluded."""
    if not opts["include_quotes"]:
        row["quoted_content"] = ""
        row["reply_to_server_id"] = ""
        row['reply_to_message_id'] = None
        row['null_reasons']['reply_to_message_id'] = 'excluded_by_option'
    if not opts["include_voice_transcripts"]:
        row["voice_transcript"] = ""
        row['transcript_source'] = None
        if row['type'] == 'voice': row['eligible_for_analysis'] = False
    if not opts["include_non_text"] and not is_text_like(row):
        return None
    return row


def audit_sender(state, row):
    """Validate original rows before options, content omission, or deduplication."""
    state['source_rows'] += 1
    state.setdefault('conversation_name', row['conversation_name'] or row['conversation_id'])
    if state.get('reason'): return
    if row['is_group'] is True: reason = 'group_chat'
    elif not row['conversation_id'] or row['is_group'] is None: reason = 'private_chat_not_confirmed_by_source'
    elif row['type'] in SYSTEM_TYPES: return
    else:
        sid, direction = row['sender_id'], row['is_self']
        if not sid or direction is None or sid != web_contract.web_trim(sid) or sid.lower() in ('unknown','0','未知'):
            reason = 'unverified_sender_direction'
        elif (sid == row['account_id'] and not direction) or (row['source'] != 'generic' and sid == row['conversation_id'] and direction):
            reason = 'sender_conflict_or_multiple_senders'
        elif row['source'] == 'wda' and direction and row['account_id'] and sid != row['account_id']:
            # WDA exports the account directory name, not necessarily its native wxid.
            # Do not guess aliases, and do not assert this proves a third party.
            reason = 'unverified_sender_direction'
        elif row['source'] in ('wda', 'wetrace') and (
                (direction and row['account_id'] and sid != row['account_id']) or
                (not direction and sid != row['conversation_id'])):
            reason = 'sender_conflict_or_multiple_senders'
        elif state.get(direction, sid) != sid or state.get(not direction) == sid:
            reason = 'sender_conflict_or_multiple_senders'
        else:
            state[direction] = sid
            return
    state['reason'] = reason


def write_shili_chats(db, stage, audits, progress=None, cancel=None):
    """Generate separate private-chat files matching the documented Memobase contract.

    Never infer A/B, never put group chats into a dual-person profile, and never
    silently truncate to fit Shili's current import limits.
    """
    result = []
    dest = stage / "shili-private-chats"
    seen = set()
    for key, count, timed in db.execute('SELECT conv_key,count(*),count(epoch) FROM records GROUP BY conv_key'):
        seen.add(key)
        audit = audits[key]
        order = 'epoch, seq' if timed == count else 'seq'
        item = {'conversation_key':key, 'source_rows':audit['source_rows'], 'retained_rows':count,
                'conversation_name':audit.get('conversation_name'),
                'order':'absolute_time' if timed == count else 'source_order'}
        reason = audit.get('reason') or ('over_60000_source_rows' if audit['source_rows'] > web_contract.LIMITS['max_messages'] else None)
        if reason:
            result.append({**item, 'status':'skipped', 'reason':reason}); continue
        dest.mkdir(exist_ok=True)
        path = dest / (key + ".json")
        role_alias = {}; emitted = 0; skipped = 0; error = ''
        counts = [0, 0]; eligible = [0, 0]
        with path.open('wb') as out:
            out.write(b'{"blob_type":"chat","blob_data":{"messages":[\n')
            for ordinal, (payload,) in enumerate(db.execute(f'SELECT payload FROM records WHERE conv_key=? ORDER BY {order}', (key,)), 1):
                _check_cancel(cancel)
                row = json.loads(payload)
                item["conversation_name"] = row["conversation_name"]
                typ = row["type"].lower()
                if typ in SYSTEM_TYPES: skipped += 1; continue
                content = row["voice_transcript"] if typ == "voice" and row["voice_transcript"] else row["content"]
                if not web_contract.web_trim(content or ''): skipped += 1; continue
                identity = row['sender_id']
                role = 'user' if row['is_self'] else 'assistant'
                role_alias.setdefault(role, row["sender"] or identity)
                # Limit is measured in UTF-16 code units in the existing web importer.
                if web_contract.utf16_len(content) > web_contract.LIMITS['max_message_chars']: error = 'message_over_shili_limit'; break
                if web_contract.utf16_len(row['quoted_content'] or '') > web_contract.LIMITS['max_quote_chars']: error = 'quote_over_shili_limit'; break
                record = {'role': role, 'content': content, 'alias': row['sender'] or identity, 'sender_id':identity,
                          'source_row':ordinal, 'origin_row':row['source_row'], 'origin_file':row['source_file'], 'message_id':row['message_id']}
                record['origin_sha256'] = row['source_sha256']
                if row['native_seq']: record['sortSeq'] = row['native_seq']
                if row['native_local_id']: record['localId'] = row['native_local_id']
                if typ == 'voice' and row['voice_transcript']:
                    record.update(voice_transcript=True, transcript_source=row['transcript_source'])
                if row["timestamp"]: record["created_at"] = row["timestamp"]
                if row["source_message_id"]: record["serverId"] = row["source_message_id"]
                if row["reply_to_server_id"]: record["replyToServerId"] = row["reply_to_server_id"]
                if row["quoted_content"]: record["quotedContent"] = row["quoted_content"]
                if not row['eligible_for_analysis']: record['type'] = 'non_text'
                side = int(role == 'assistant')
                counts[side] += 1; eligible[side] += row['eligible_for_analysis']
                encoded = web_contract.encode_record(record)
                if encoded is None: error = 'token_over_shili_limit'; break
                prefix = b',\n' if emitted else b''
                if out.tell()+len(prefix)+len(encoded)+len(web_contract.trailer(emitted+1)) > web_contract.LIMITS['max_file_bytes']:
                    error = 'over_32_mib'; break
                out.write(prefix); out.write(encoded)
                emitted += 1
            if not error: out.write(web_contract.trailer(emitted))
        if not error and not all(counts): error = 'both_parties_required'
        if not error and not all(eligible): error = 'both_parties_need_evidence'
        if error:
            path.unlink(missing_ok=True); result.append({**item, "status": "skipped", "reason": error})
        else:
            _emit(progress, "private", f"Compatibility file ready: {item.get('conversation_name', key)}", emitted, None)
            item.update(total=emitted, counts=counts, eligibleCount=sum(eligible), eligible_by_side=eligible,
                        party_ids={'user':audit[True], 'assistant':audit[False]}, omitted=0)
            item['bytes'] = path.stat().st_size
            result.append({**item, "status": "ready", "file": str(path.relative_to(stage)).replace(os.sep, "/"), "rows": emitted, "omitted_system_or_empty": skipped, "parties": {"user": role_alias.get("user"), "assistant": role_alias.get("assistant")}, "sha256": sha256_file(path)})
    for key in audits.keys() - seen:
        audit = audits[key]
        result.append(dict(conversation_key=key, conversation_name=audit.get('conversation_name'), source_rows=audit['source_rows'], retained_rows=0, status='skipped', reason=audit.get('reason') or 'all_rows_excluded'))
    for entry in result:
        if entry.get('reason') in web_contract.HINTS: entry['hint'] = web_contract.HINTS[entry['reason']]
    return result


def convert(paths, output, progress=None, cancel=None, options=None, source='auto'):
    """Convert authorized exports into standard outputs, atomically.

    progress: optional callable receiving {"stage", "message", "processed", "total"}.
    cancel: optional object with is_set() (e.g. threading.Event); raises ExportCancelled.
    options: optional dict of include_quotes / include_voice_transcripts / include_non_text.
    """
    paths = [Path(p) for p in paths]
    if not paths: raise ExportError("Choose at least one authorized export file.")
    opts = normalize_options(options)
    output = Path(output).expanduser().resolve()
    output.mkdir(parents=True, exist_ok=True)
    token = dt.datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:8]
    final = output / ("shili-export-" + token)
    stage = Path(tempfile.mkdtemp(prefix=".shili-", dir=output))
    db = None
    try:
        db = sqlite3.connect(stage / "staging.sqlite3")
        db.execute("CREATE TABLE records (message_id TEXT PRIMARY KEY, seq INTEGER, epoch REAL, conv_key TEXT, payload TEXT)")
        audits = {}
        db.execute('CREATE TABLE identities (id TEXT PRIMARY KEY, signature TEXT NOT NULL)')
        read = kept = duplicate = excluded = unknown_sender = unknown_direction = unknown_time = 0
        sources = []; inputs = []
        snapshots = stage / '.input-snapshots'
        for n, original in enumerate(paths):
            _check_cancel(cancel)
            path, digest = snapshot_input(original, snapshots / str(n), cancel)
            label, adapter = select_adapter(path, source)
            inputs.append((path, label, adapter, digest))
            sources.append({'file':path.name, 'source':label, 'sha256':digest, 'size_bytes':path.stat().st_size})
        batch = fingerprint([SCHEMA_VERSION, sorted(set((label,digest) for _,label,_,digest in inputs))])
        for index, (path, label, adapter, digest) in enumerate(inputs, 1):
            _check_cancel(cancel)
            _emit(progress, 'read', f'Reading {label} file {index}/{len(paths)}: {path.name}', read, None)
            rows = read_rows(path, digest, label, adapter, batch)
            try:
                for row in rows:
                    _check_cancel(cancel)
                    read += 1
                    conv_key = fingerprint([label, row['account_id'] or digest, row['conversation_id'] or [digest, row['source_file']]])[:24]
                    audit_sender(audits.setdefault(conv_key, {'source_rows':0}), row)
                    if row['native_message_id']:
                        signature = fingerprint([row[k] for k in (*CANONICAL_FIELDS, 'transcript_source','timestamp_raw','native_seq','native_local_id') if k not in ('source_row','import_batch_id')])
                        inserted = db.execute('INSERT OR IGNORE INTO identities VALUES (?,?)', (row['message_id'],signature))
                        if not inserted.rowcount and db.execute('SELECT signature FROM identities WHERE id=?',(row['message_id'],)).fetchone()[0] != signature:
                            raise ExportError('Conflicting records for the same native message ID; no export published.')
                    row = apply_options(row, opts)
                    if row is None:
                        excluded += 1
                    else:
                        payload = json.dumps(row, ensure_ascii=False, separators=(",", ":"))
                        if len(payload.encode('utf-8')) + 1 > MAX_LINE_BYTES:
                            raise ExportError(f"Standard JSONL row exceeds archive limit: {path.name}, row {row['source_row']}.")
                        cursor = db.execute("INSERT OR IGNORE INTO records VALUES (?, ?, ?, ?, ?)", (row["message_id"], read, row["timestamp_unix"], conv_key, payload))
                        if cursor.rowcount:
                            kept += 1
                            unknown_sender += not bool(row["sender"] or row["sender_id"])
                            unknown_direction += row["is_self"] is None
                            unknown_time += row["timestamp_unix"] is None
                        else:
                            duplicate += 1
                    if read % 1000 == 0:
                        db.commit()
                        _emit(progress, "parse", f"Parsed {read:,} messages; retained {kept:,}.", read, None)
            finally:
                rows.close()
            if sha256_file(paths[index-1], cancel) != digest:
                raise ExportError('Input changed during conversion; no export published.')
        shutil.rmtree(snapshots)
        db.execute('CREATE INDEX records_source ON records(conv_key, seq)')
        db.execute('CREATE INDEX records_time ON records(conv_key, epoch, seq)')
        db.commit()
        if not kept:
            if excluded:
                raise ExportError("All messages were excluded by the selected content options.")
            raise ExportError("No messages were exported.")
        convs, conv_names, types, participants = {}, {}, {}, {}
        analyzable = system_or_empty = 0
        min_ts = max_ts = None
        _emit(progress, "write", "Writing standard outputs", 0, kept)
        # Source order is retained rather than inventing time ordering for unknown timestamps.
        with (stage / "messages.jsonl").open("w", encoding="utf-8", newline="\n") as jl, (stage / "messages.json").open("w", encoding="utf-8", newline="\n") as jf, (stage / "messages.csv").open("w", encoding="utf-8-sig", newline="") as cf:
            writer = csv.DictWriter(cf, fieldnames=FIELDS)
            writer.writeheader()
            jf.write('{"schemaVersion":' + json.dumps(SCHEMA_VERSION) + ',"messages":[\n')
            for i, (payload, conv_id) in enumerate(db.execute('SELECT payload, conv_key FROM records ORDER BY seq')):
                _check_cancel(cancel)
                row = json.loads(payload)
                jl.write(payload + "\n")
                jf.write((",\n" if i else "") + payload)
                writer.writerow({k: safe_csv_value(row[k]) for k in FIELDS})
                conv_key = (row['account_id'], row['conversation_id'], conv_id)
                convs[conv_key] = convs.get(conv_key, 0) + 1
                conv_names.setdefault(conv_key, row["conversation_name"])
                types[row["type"]] = types.get(row["type"], 0) + 1
                if row['sender_id'] and row['type'] not in SYSTEM_TYPES:
                    person_key = (row['source'],row['account_id'] or row['source_sha256'],row['sender_id'])
                    person = participants.setdefault(person_key, {'name':row['sender'], 'sender_id':row['sender_id'], 'is_self':row['is_self'], 'messages':0})
                    if person['is_self'] != row['is_self']: person['is_self'] = None
                    person['messages'] += 1
                if row["timestamp_unix"] is not None:
                    if min_ts is None or row["timestamp_unix"] < min_ts[0]: min_ts = (row["timestamp_unix"], row["timestamp"])
                    if max_ts is None or row["timestamp_unix"] > max_ts[0]: max_ts = (row["timestamp_unix"], row["timestamp"])
                if analysis_text(row) is not None: analyzable += 1
                if row['type'].lower() in SYSTEM_TYPES or not any((row[k] or '').strip() for k in ('content','voice_transcript')): system_or_empty += 1
                if i and i % 5000 == 0:
                    _emit(progress, "write", f"Wrote {i:,} of {kept:,} messages", i, kept)
            jf.write("\n]}\n")
        compatibility = write_shili_chats(db, stage, audits, progress, cancel)
        db.close(); db = None
        (stage / "staging.sqlite3").unlink()
        ranked = sorted(participants.values(), key=lambda p: -p["messages"])
        summary = {
            "conversations": [{"account_id": k[0], "conversation_id": k[1], "name": conv_names[k], "messages": convs[k]} for k in convs],
            "participants": ranked[:50],
            "participant_count": len(participants),
            "date_range": {"start": min_ts[1] if min_ts else None, "end": max_ts[1] if max_ts else None},
            "analyzable_text_count": analyzable,
            "system_or_empty_count": system_or_empty,
            "missing": {"unknown_sender": unknown_sender, "unknown_is_self": unknown_direction, "unknown_absolute_time": unknown_time, "excluded_by_options": excluded, "exact_duplicate_rows": duplicate},
        }
        manifest = {"version": VERSION, "schema": "shili.chat.v1", "created_at": dt.datetime.now(dt.timezone.utc).isoformat(), "sources": sources, "options": opts, "input_rows": read, "exported_rows": kept, "exact_duplicate_rows": duplicate, "unknown_sender": unknown_sender, "unknown_is_self": unknown_direction, "unknown_absolute_time": unknown_time, "conversation_count": len(convs), "message_type_counts": types, "summary": summary, "shili_private_chat_files": compatibility, "outputs": {n: {"sha256": sha256_file(stage / n, cancel), "bytes": (stage / n).stat().st_size} for n in ("messages.jsonl", "messages.json", "messages.csv")}, "notes": ["Source order retained; timestamps without timezone are not assumed to be UTC.", "No image or audio content downloaded by this exporter; text transcript included when provided.", "CSV formula-like cells are escaped; JSON/JSONL preserve content."]}
        manifest.update(schema=SCHEMA_VERSION, schema_version=SCHEMA_VERSION, import_batch_id=batch, canonical_fields=CANONICAL_FIELDS)
        ready_files = [entry['file'] for entry in compatibility if entry['status']=='ready']
        manifest['website_import'] = dict(contract=web_contract.CONTRACT, format='memobase-chat', limits=web_contract.LIMITS,
                                         files=ready_files, skipped=len(compatibility)-len(ready_files), overflow_policy='skip_conversation_without_truncation')
        for entry in compatibility:
            if entry['status']=='skipped':
                _emit(progress, 'private', f"Skipped website file {entry.get('conversation_name') or entry['conversation_key']}: {entry.get('hint') or entry['reason']}")
        (stage / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
        _check_cancel(cancel)
        stage.rename(final)
        _emit(progress, "done", f"Completed: {kept:,} messages in {len(convs)} conversations.", kept, kept)
        return final, manifest
    except ValueError as e:
        raise ExportError('Invalid or unsupported source record. Verify the selected adapter and file format.') from e
    except (OSError, zipfile.BadZipFile, UnicodeError, sqlite3.Error, csv.Error) as e:
        raise ExportError(f"File processing failed: {type(e).__name__}. Verify export format and available disk space.") from e
    finally:
        if db is not None: db.close()
        if stage.exists(): shutil.rmtree(stage, ignore_errors=True)


def _cli_progress(event):
    print(event["message"])


def ingest_selected(source, archive, *, progress=None, cancel=None):
    from incremental import ImportCancelled, ingest_jsonl
    for value in (source, archive):
        path = str(value).replace('\\', '/')
        if path.startswith('//') or '://' in path:
            raise ExportError('请选择本机文件。')
    source, archive = Path(source), Path(archive)
    if source.name != 'messages.jsonl' or archive.suffix.lower() not in ('.sqlite', '.sqlite3', '.db'):
        raise ExportError('请选择标准 messages.jsonl 和独立的 SQLite 档案。')
    try:
        result = ingest_jsonl(source, archive, progress=progress, cancel=cancel)
    except ImportCancelled as exc:
        raise ExportCancelled('已取消。选择同一未修改的输入和档案可恢复。') from exc
    if result.get('status') != 'complete':
        raise ExportError(f"归档未完成：{result.get('status')}")
    return result


def main():
    parser = argparse.ArgumentParser(description="Shili local WeChat export bridge and file normalizer")
    parser.add_argument("--version", action="version", version=VERSION)
    parser.add_argument("--self-test", metavar="RESULT_FILE", help="Write a synthetic local smoke-test result for packaged builds")
    subs = parser.add_subparsers(dest="command")
    c = subs.add_parser("convert", help="Convert authorized JSON ZIP, JSON, JSONL, CSV")
    c.add_argument("files", nargs="+"); c.add_argument("--output", required=True); c.add_argument("--confirm-authorized", action="store_true")
    c.add_argument('--source', choices=['auto', *ChatSource], default='auto', help='Match the selected file schema (default: detect each file)')
    l = subs.add_parser("list", help="List authorized local accounts or conversations")
    l.add_argument("--port", type=int, default=10392); l.add_argument("--account"); l.add_argument("--confirm-authorized", action="store_true")
    e = subs.add_parser("export", help="Export explicitly selected conversations via local WDA API")
    e.add_argument("--port", type=int, default=10392); e.add_argument("--account", required=True); e.add_argument("--conversation", action="append", required=True); e.add_argument("--output", required=True); e.add_argument("--start", default=""); e.add_argument("--end", default=""); e.add_argument("--transcribe", action="store_true"); e.add_argument("--confirm-authorized", action="store_true")
    i = subs.add_parser('incremental', help='Merge or resume an authorized standard JSONL into a dedicated local archive')
    i.add_argument('source', metavar='messages.jsonl'); i.add_argument('--archive', required=True)
    i.add_argument('--confirm-authorized', action='store_true')
    i.add_argument('--confirm-plaintext', action='store_true', required=True, help='Allow persistent plaintext staging and archive')
    args = parser.parse_args()
    if args.self_test:
        result = Path(args.self_test).resolve()
        with tempfile.TemporaryDirectory() as temp:
            d = Path(temp)
            p = d / "demo.json"
            p.write_text(json.dumps({"conversation":{"username":"demo-peer","isGroup":False},"messages":[{"senderUsername":"demo","isSent":True,"renderType":"text","content":"test","serverId":"10000000000000001"},{"senderUsername":"peer","isSent":False,"renderType":"text","content":"reply"}]}), encoding="utf-8")
            folder, manifest = convert([p], d / 'exports')
            entry, = manifest['shili_private_chat_files']
            if manifest['exported_rows'] != 2 or entry['status'] != 'ready' or sha256_file(folder / entry['file']) != entry['sha256']:
                raise RuntimeError('Synthetic export or digest check failed')
            archive = d / 'archive.sqlite'
            initial = ingest_selected(folder / 'messages.jsonl', archive)
            replay = ingest_selected(folder / 'messages.jsonl', archive)
            if (initial['added'], replay['added'], replay['total']) != (2, 0, 2):
                raise RuntimeError('Synthetic incremental replay failed')
            import platform
            import tkinter as tk
            from gui import App
            root = tk.Tk(); root.withdraw()
            try:
                app = App(root); root.update_idletasks()
                if len(app.pages) != 5 or app.step != 0: raise RuntimeError('Five-page GUI unavailable')
                tk_version = str(root.tk.call('package', 'require', 'Tk'))
            finally:
                root.destroy()
        result.write_text(json.dumps(dict(version=VERSION, channel='unsigned-beta', status='pass', messages=2,
                                          architecture=platform.machine(), frozen=bool(getattr(sys,'frozen',False)),
                                          tk_version=tk_version, gui_pages=5, replay_added=0, sha256_verified=True)), encoding='utf-8')
        return
    if not args.command:
        from gui import launch
        launch(); return
    # Redirected Windows terminals may not encode Chinese progress messages. A
    # presentation error must not look like invalid input or roll back the batch.
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, 'reconfigure'):
            stream.reconfigure(errors='backslashreplace')
    if not args.confirm_authorized: parser.error("Confirm you are authorized to export the selected data with --confirm-authorized.")
    try:
        if args.command == 'incremental':
            try:
                result = ingest_selected(args.source, args.archive)
            except KeyboardInterrupt:
                sys.exit('Interrupted. Resume with the same input and archive.')
            except (OSError, sqlite3.Error, RuntimeError) as exc:
                raise ExportError(str(exc)) from exc
            print(json.dumps(result, ensure_ascii=False)); return
        if args.command == "convert":
            folder, m = convert(args.files, args.output, _cli_progress, source=args.source); print(folder)
        elif args.command == "list":
            api = LocalAPI(args.port); print(json.dumps(api.targets(args.account) if args.account else api.accounts(), ensure_ascii=False, indent=2))
        else:
            api = LocalAPI(args.port)
            authorized = {x["id"] for x in api.targets(args.account)}
            if not set(args.conversation) <= authorized: raise ExportError("A selected conversation is not in the visible authorized target list.")
            with tempfile.TemporaryDirectory() as tmp:
                path = api.export_zip(args.account, args.conversation, Path(tmp)/"messages.zip", date_bound(args.start), date_bound(args.end, True), args.transcribe, _cli_progress)
                folder, m = convert([path], args.output, _cli_progress, source='wda'); print(folder)
    except (ExportError, ValueError) as exc:
        print(f"Error: {exc}", file=sys.stderr); sys.exit(1)


if __name__ == "__main__":
    main()
