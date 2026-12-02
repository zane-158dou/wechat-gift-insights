# Shili WeChat Exporter v0.2.0

A local-only Windows/macOS desktop bridge and chat export normalizer for authorized records. Independent implementation; no upstream source code is bundled.

## 中文图形界面：导出至拾礼

Windows 双击 `start-windows.bat`；macOS 可运行 `python3 exporter.py`。源码启动需安装带 Tk 的 Python 3.11 或更新版本。首次试用可选择 `examples/sample.json`，无需微信账号或本地服务。

1. **首页**：选择「导入已导出的文件」或连接本机 WeChatDataAnalysis，确认授权后点击「导出至拾礼」。持久增量归档是独立入口，不用它也能导出。
2. **会话选择**：本地服务模式可选账户、搜索联系人、筛选单聊/群聊并限制日期。文件模式选择已导出的文件；处理范围是所选文件，不会自动扫描账号或在文件内按日期筛选。
3. **导出设置**：核对是否保留引用、已有语音转写和非文本元数据。不会下载媒体附件。通用 JSON、JSONL、CSV、清单和符合条件的单聊 JSON 作为同一批次输出。
4. **导出进度**：确认范围并开始导出，可取消和重试。未完成的任务不会发布结果。
5. **导出结果**：核对数量、预览和兼容文件状态，选择保存文件夹。网站每次导入一个 `shili-private-chats/*.json`；若被跳过，先看清单原因，不要改传整个归档。

**WeTrace 原有入口不被替换。** 带拾礼集成的 WeTrace Enhanced 版本，在聊天的「导出聊天记录」中已有「导出至拾礼 (JSON)」；原浏览、语音转写和其他导出格式仍在 WeTrace 中。没有该选项的版本可先用原导出功能生成支持的文件，再使用上述五页向导。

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

### Stage 3: private-profile integrity contract

- `ready` is a property of a **single private compatibility file**, not of the general archive. Before content filters or deduplication, every non-system source row must have an explicit direction and a stable sender ID, with one ID per direction and one direction per ID. Both parties must be represented. Nicknames may change or coincide; they never establish identity. Group or ambiguous conversations produce no compatibility file.
- General outputs retain source order. The private file uses absolute time with input order as the tie-breaker **only when every retained row is timed**; otherwise it retains input order and records `order:source_order`. Never treat a naive timestamp as UTC. Its increasing `source_row` is an export ordinal; `origin_sha256`, `origin_file`, and `origin_row` locate the actual input/member and record, also available in the general output (`source_sha256`, `source_file`, `source_row`). Server/reply IDs are strings, not floating-point numbers.
- Only the reply author's body is evidence; `quotedContent` and `replyToServerId` are separate. A verified transcript becomes `content` with `voice_transcript:true` and `transcript_source`; untranscribed voice/media cannot count as text evidence. `counts` counts emitted rows per side; `eligibleCount` counts eligible rows only. `source_rows` precedes filtering/deduplication; `retained_rows = total + omitted_system_or_empty` for ready files. At batch level `input_rows = exported_rows + exact_duplicate_rows + summary.missing.excluded_by_options`.
- Declared count/continuation mismatches and contradictory records with the same scoped native ID abort the batch without publishing a prefix. Compatibility limits (60,000 input rows, 32 MiB file, 256,000 UTF-16 units per body, 600 per quote) skip the file rather than clipping evidence. For a format without a declared count or continuation marker, a well-formed subset cannot be distinguished from a complete export; `ready` does not certify the source's entire history.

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

Windows 10/11 x64（使用系统 Universal CRT，不打包 Windows SDK 转发 DLL）：安装 Inno Setup 6.7+（6.x），在上面的冻结步骤后运行 `powershell -File packaging/windows_beta.ps1`。`dist/` 中带 `beta-windows-x64` 的 EXE、便携 ZIP 和 Setup 才是分发文件。脚本验证 PE 架构，分别执行独立 EXE、解压后的 EXE 和隔离安装后的 EXE，结果写入 `windows-smoke.json`。

macOS：在原生 ARM64 或 Intel x86_64 主机上，安装上述依赖后直接运行 `bash packaging/mac_beta.sh`（脚本内含冻结步骤）。`release/` 中的 `.app.zip` 用于保留 APP 可执行位与符号链接；也可选择同架构 DMG。两种容器分别解压/只读挂载，在对应平台运行包内 `--self-test`。不要把 Windows 上的交叉生成文件当作 Mac 实测产物。

所有包均为 **beta**，没有发行者的 Authenticode / Apple Developer ID 签名或 Apple 公证；macOS 的临时签名（ad hoc）不是发行者签名。系统策略不允许时请等待签名版，不建议关闭 SmartScreen 或 Gatekeeper。自检使用合成数据验证 5 页 Tk、兼容 JSON 和 SHA-256、增量归档重放；不能代替真实账号端到端验证。

The included GitHub Actions workflow is intended for the main Shili repository layout (`desktop-exporter/` and `.github/workflows/desktop-exporter.yml`). It runs Python tests, the actual checked-out browser importer against the exported synthetic conversation, native packaging and packaged smoke tests, and uploads successful artifacts. macOS Intel binary support applies to offline conversion only unless the upstream service is separately verified on Intel. Running CI is not evidence of real-account access.

```sh
python -m unittest discover -s tests -v
python exporter.py --self-test smoke.json
node tests/shili-contract.mjs ../hosted/public/chat-import.mjs
```

The last command requires the actual Shili repo checkout. It is a source-level integration test, not an interaction with the live deployed site.
