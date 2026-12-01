# Shili WeChat Exporter v0.2.0

A local-only Windows/macOS desktop bridge and chat export normalizer for authorized records. Independent implementation; no upstream source code is bundled.

## Requirements

- Python 3.11+ with Tkinter for the desktop GUI (the CLI uses the standard library only).
- Windows: install Python with Tcl/Tk from python.org, then double-click `start-windows.bat`.
- macOS: install Python 3.11+ with Tk support from python.org. In Terminal, navigate to this folder and run `python3 exporter.py`. `start-mac.command` is an optional launcher; macOS may require explicitly allowing the local script. No administrator privileges are requested by this tool.
- Direct local API mode needs a separately installed and running, user-authorized WeChatDataAnalysis service. The upstream public desktop release documents Windows x64 and macOS 15+ on Apple Silicon. Intel Mac native upstream support has not been confirmed.

## Mode A: local API

1. Open WeChatDataAnalysis and prepare your own or explicitly authorized account using its normal UI. Confirm the account and conversation appear there.
2. Open Shili exporter, check authorization, choose the Local API tab and Connect. Default port is 10392; adjust only if your own upstream service uses a different local port.
3. Choose an account, search/select the intended conversations, optionally specify dates in the local OS timezone, and choose an output directory.
4. Click Export selected and confirm the account and number of conversations. Default is text-oriented export with media downloads disabled. Local voice transcription is optional and depends on the upstream setup.
5. Review the output and manifest. Upstream API failure? Use Mode B.

API calls are restricted to 127.0.0.1; proxies and redirects are disabled. The adapter never extracts credentials, scans processes, bypasses authentication, or attempts to connect to remote services. It calls the upstream export endpoints only. A native packaged upstream edition may restrict these APIs; no such restrictions are bypassed. No live upstream client or real WeChat account was available in the development environment.

## Mode B: file conversion

In WeChatDataAnalysis, export the selected authorized conversation(s) in JSON format (ZIP). Choose the File import tab and select the ZIP. The converter also accepts JSON with a message array, flat JSONL, flat CSV with recognizable sender/content/time fields, or a plaintext SQLite exchange database. Arbitrary third-party formats, HTML, and encrypted archives are not supported. Select `examples/sample.json` for a synthetic test without connecting to WeChat.

For Moect or other tools, the flat JSON/JSONL/CSV adapter recognizes a common field subset; format-specific compatibility is not certified. Prefer a small test first.

## Output

A uniquely named folder contains `messages.json`, `messages.jsonl`, `messages.csv`, and `manifest.json`. Source evidence references, speaker IDs, direction when explicitly available, time, message type and transcript (when provided) are retained. A missing timezone/direction stays unknown. JSONL and CSV inputs are streamed via a temporary SQLite store; JSON arrays are loaded one file at a time (128 MiB cap); total ZIP message payload cap is 512 MiB. Non-message resources are not extracted. CSV formula-like values are escaped; JSON retains exact text. Duplicates with matching IDs and content are removed; repeat messages without stable IDs at different positions are retained. Source order is retained. Results are published atomically only after successful conversion. Manifest records file hashes, message counts, unknown fields and duplicate counts; it is not a cryptographic proof of upstream authenticity.

`shili-private-chats/` contains a separate Memobase-shaped JSON file for each explicitly identified private conversation with consistent sender identities and directions. The current Shili import contract is single conversation only; group chats remain in the general archive but do not receive a private-profile file. The adapter skips ambiguous direction, oversized private files, or conflicts rather than guessing or truncating. Review manifest `shili_private_chat_files` for ready/skipped status. A private export uses `role:user` for self, `role:assistant` for peer, `alias`, `sender_id`, `source_row`, `serverId`, `created_at`, `content` and `type:non_text` where needed. A voice transcript is used as analyzable text only if provided; other non-text messages remain non-text. System and empty entries are omitted only from the private compatibility file, with counts reported. The current Shili web import contract was reviewed; a full deployed-site acceptance test has not been performed.

## CLI

```sh
python exporter.py convert examples/sample.json --output ./exports --confirm-authorized
python exporter.py list --confirm-authorized
python exporter.py list --account ACCOUNT --confirm-authorized
python exporter.py export --account ACCOUNT --conversation CONTACT_ID --start 2026-01-01 --end 2026-12-01 --output ./exports --confirm-authorized
python -m unittest discover -s tests -v
```

Do not share private exports without authorization. Delete exports and upstream copies when no longer needed; ordinary deletion is not secure erasure. Output is unencrypted. The GUI's temporary file and staging data are cleaned after normal completion/failure, not guaranteed after process termination. There is no background synchronization. This tool is not endorsed by WeChat or Tencent.

## Verification and upstream references

- Local mocked API: accounts, visible conversation list, selected-only export task, polling, ZIP download, conversion. No real external API was called.
- 20,000 synthetic JSONL messages; count and direction preservation, duplicate handling, malformed input rollback, ZIP path safety, CSV formula escaping, checksums, and private-format contract tests.
- Upstream API inspected: https://github.com/LifeArchiveProject/WeChatDataAnalysis/blob/main/src/wechat_decrypt_tool/routers/chat_export.py
- Upstream format inspected: https://github.com/LifeArchiveProject/WeChatDataAnalysis/blob/main/src/wechat_decrypt_tool/chat_export_service.py
- Shili contract inspected: https://github.com/zane-158dou/wechat-gift-insights/blob/main/docs/import-contract-v1.md
- Native encrypted WeChat databases, credential acquisition and process-memory extraction are deliberately not implemented. True Windows/macOS client testing and signing/notarization are still required; CI builds are unsigned beta artifacts.


## v0.2.0: Independent offline exchange mode

Choose a user-authorized plaintext `.db`, `.sqlite` or `.sqlite3` file in the file import tab. The reader opens the selected database read-only and accepts only the documented exchange table below, not a native encrypted WeChat database. No application directories are scanned and no keys are acquired. This mode and JSON/JSONL/CSV conversion do not need WeChatDataAnalysis.

```sql
CREATE TABLE shili_messages (
  conversation_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  sender TEXT NOT NULL,
  is_self INTEGER,
  is_group INTEGER,
  timestamp TEXT,
  type TEXT,
  content TEXT,
  serverId TEXT,
  replyToServerId TEXT,
  quotedContent TEXT
);
```

Use `0`/`1` for boolean fields; `NULL` means unknown. Native IDs should be stored as TEXT to avoid precision loss. Optional `account_id`, `conversation_name`, `voice_transcript` and other documented flat aliases can be included. Supply a consistent authorized SQLite snapshot with its journal state already resolved. Rows are read in rowid order. Unknown schema is rejected.

## Native packaging and CI

On the target OS, install Python 3.11 with Tk, then:

```sh
python -m pip install pyinstaller==6.12.0
python packaging/build.py
```

Windows creates a portable EXE in `dist/`. Install Inno Setup 6 and compile `packaging/windows.iss` for the per-user installer. macOS creates an architecture-specific unsigned `.app` and `.dmg`. Run the builder on each target OS/architecture, not on Linux. No code-signing certificate is supplied; a production release needs Windows signing and Apple signing/notarization. Do not bypass operating-system security warnings.

The included GitHub Actions workflow is intended for the main Shili repository layout (`desktop-exporter/` and `.github/workflows/desktop-exporter.yml`). It runs Python tests, the actual checked-out browser importer against the exported synthetic conversation, native packaging and packaged smoke tests, and uploads successful artifacts. macOS Intel binary support applies to offline conversion only unless the upstream service is separately verified on Intel. Running CI is not evidence of real-account access.

```sh
python -m unittest discover -s tests -v
python exporter.py --self-test smoke.json
node tests/shili-contract.mjs ../hosted/public/chat-import.mjs
```

The last command requires the actual Shili repo checkout. It is a source-level integration test, not an interaction with the live deployed site.
