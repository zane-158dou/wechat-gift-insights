"""拾礼微信聊天导出客户端：五步本地图形界面（Tkinter）。

不内嵌浏览器，不调用云端服务。业务逻辑在 exporter.py，纯函数在 gui_model.py。
"""
import platform
import queue
import shutil
import tempfile
import sys
import threading
import uuid
from pathlib import Path
import tkinter as tk
from tkinter import filedialog, messagebox, ttk
from tkinter.scrolledtext import ScrolledText

import gui_model as model
from exporter import ExportCancelled, ExportError, LocalAPI, VERSION, convert, date_bound
from exporter import ingest_selected
from save_batch import save_batch

ARCHIVE_JOB = '增量归档'

STEP_NAMES = ["首页", "会话选择", "导出设置", "导出进度", "导出结果"]
HOME, SELECT, OPTIONS, RUN, RESULT = range(len(STEP_NAMES))
CONSENT_TEXT = (
    "处理范围：只处理您本人或已取得明确授权的聊天记录。只导出您主动选择的会话和时间范围，不会默认导出全部聊天。\n"
    "本地存储：导出结果先暂存在本机临时目录。只有在结果页点击「保存到文件夹」后，才会写入您选择的位置；"
    "正常退出时会清理暂存内容；异常终止或文件被占用时可能遗留本地明文。\n"
    "隐私：全部处理在本机完成，不上传云端，不读取或提取数据库密钥，不绕过系统安全机制。媒体附件不会被下载。"
)
IMPORT_NOTE = (
    "拾礼导入说明：在拾礼网站的聊天导入入口，每次选择 shili-private-chats 中的一个单聊文件。"
    "群聊文件仅作归档，不能用于双人画像。网站的实际导入结果以网站解析器为准。"
)


def platform_name():
    system = platform.system()
    return {"Windows": "Windows", "Darwin": "macOS"}.get(system, system or "未知系统")


def set_text(widget, lines):
    widget.configure(state="normal")
    widget.delete("1.0", "end")
    widget.insert("1.0", "\n".join(lines))
    widget.configure(state="disabled")


class App:
    def __init__(self, root):
        self.root = root
        root.title(f"拾礼 | 微信聊天导出 v{VERSION}")
        root.geometry("940x760")
        root.minsize(800, 660)
        self.events = queue.Queue()
        self.busy = False
        self.step = 0
        self.api = None
        self.connected = False
        self.route = tk.StringVar(value="local")
        self.port = tk.StringVar(value="10392")
        self.connect_status = tk.StringVar(value="未连接")
        self.list_status = tk.StringVar(value="")
        self.account = tk.StringVar()
        self.consent = tk.BooleanVar(value=False)
        self.kind = tk.StringVar(value="all")
        self.query = tk.StringVar()
        self.start = tk.StringVar()
        self.end = tk.StringVar()
        self.date_error = tk.StringVar()
        self.targets = []
        self.shown = []
        self.selected = set()
        self.targets_account = None
        self._redrawing = False
        self.files = []
        self.opt_quotes = tk.BooleanVar(value=True)
        self.opt_voice = tk.BooleanVar(value=True)
        self.opt_non_text = tk.BooleanVar(value=True)
        self.opt_transcribe = tk.BooleanVar(value=False)
        self.stage_text = tk.StringVar(value="尚未开始")
        self.progress_text = tk.StringVar(value="")
        self.hint = tk.StringVar(value="")
        self.selected_text = tk.StringVar(value="已选 0 个")
        self.result = None
        self.saved_to = None
        self.saved_manifest = None
        self.result_current = False
        self.source_status = tk.StringVar()
        self.last_job = None
        self.can_retry = False
        self.job_label = ""
        self.job_on_success = None
        self.job_is_export = False
        self.cancel_event = None
        self._pending = None
        self.account.trace_add("write", lambda *_: self.on_account_change())
        self.start.trace_add("write", lambda *_: self.check_dates())
        self.end.trace_add("write", lambda *_: self.check_dates())
        self.route.trace_add("write", lambda *_: self.refresh_controls())
        self.consent.trace_add("write", lambda *_: self.refresh_controls())
        self.query.trace_add("write", lambda *_: self.redraw())
        self.kind.trace_add("write", lambda *_: self.redraw())

        self.outer = ttk.Frame(root, padding=16)
        self.outer.pack(fill="both", expand=True)
        ttk.Label(self.outer, text="拾礼 · 微信聊天记录导出", font=("TkDefaultFont", 16, "bold")).pack(anchor="w")
        ttk.Label(self.outer, text="全部处理在本机完成，不上传云端。导出结果在保存前只保存在暂存区。", foreground="#555").pack(anchor="w", pady=(2, 8))
        bar = ttk.Frame(self.outer)
        bar.pack(fill="x", pady=(0, 10))
        self.step_labels = [ttk.Label(bar, text="") for _ in STEP_NAMES]
        for label in self.step_labels:
            label.pack(side="left", padx=(0, 12))
        self.body = ttk.Frame(self.outer)
        self.pages = [self.build_source(), self.build_select(), self.build_options(), self.build_run(), self.build_result()]
        nav = ttk.Frame(self.outer)
        nav.pack(side="bottom", fill="x", pady=(8, 0))
        self.body.pack(fill="both", expand=True)
        self.btn_back = ttk.Button(nav, text="上一步", command=self.go_back)
        self.btn_back.pack(side="left")
        self.btn_next = ttk.Button(nav, text="下一步", command=self.go_next)
        self.btn_next.pack(side="right")
        ttk.Label(nav, textvariable=self.hint, foreground="#a33").pack(side="right", padx=12)
        root.protocol("WM_DELETE_WINDOW", self.close)
        self.show_step(0)
        self.poll_id = root.after(100, self.poll)
        root.bind("<Destroy>", self.stop_poll, add="+")

    # ---- pages -------------------------------------------------------

    def build_source(self):
        f = ttk.Frame(self.body)
        ttk.Label(f, text=f"数据来源  ·  {platform_name()}", font=("TkDefaultFont", 12, "bold")).pack(anchor="w")
        ttk.Radiobutton(f, text="WDA 联机导出　从本机 WeChatDataAnalysis 服务选择账户、会话和日期", value="local", variable=self.route).pack(anchor="w", pady=(4, 0))
        ttk.Radiobutton(f, text="导入聊天文件　支持 WeTrace、WDA、Moect 或通用交换格式", value="file", variable=self.route).pack(anchor="w")
        ttk.Label(f, textvariable=self.source_status, foreground="#235e65", wraplength=690).pack(anchor="w", pady=(2, 6))
        notice = Path(getattr(sys, '_MEIPASS', Path(__file__).parent / 'packaging')) / 'THIRD-PARTY-NOTICES.txt'
        if notice.is_file():
            ttk.Button(f, text='第三方软件声明', command=lambda: self.show_notices(notice)).pack(anchor='w')
        consent_box = ttk.LabelFrame(f, text="确认授权", padding=8)
        consent_box.pack(fill="x")
        ttk.Label(consent_box, text=CONSENT_TEXT, wraplength=690, justify="left").pack(anchor="w")
        ttk.Checkbutton(consent_box, text="我确认有权处理所选聊天记录，并了解上述处理范围。", variable=self.consent).pack(anchor="w", pady=(4, 0))
        box = ttk.LabelFrame(f, text='增量归档（独立于导出向导）', padding=8)
        box.pack(fill='x', pady=12)
        actions = ttk.Frame(box)
        actions.pack(anchor='w')
        self.archive_start = ttk.Button(actions, text='导入 / 恢复 messages.jsonl…', command=self.start_archive)
        self.archive_start.pack(side='left')
        self.archive_cancel = ttk.Button(actions, text='取消归档', command=self.cancel_job)
        self.archive_cancel.pack(side='left', padx=6)
        self.archive_status = tk.StringVar(value='选择本机专用 SQLite 档案；取消后可从已提交的检查点恢复。')
        ttk.Label(box, textvariable=self.archive_status, wraplength=780).pack(anchor='w')
        return f

    def show_notices(self, path):
        dialog = tk.Toplevel(self.root)
        dialog.title('第三方软件声明')
        view = ScrolledText(dialog, wrap='word')
        view.pack(fill='both', expand=True)
        set_text(view, path.read_text(encoding='utf-8').splitlines())

    def start_archive(self):
        if self.busy: return
        source = filedialog.askopenfilename(title='选择标准导出 messages.jsonl', filetypes=[('标准消息', 'messages.jsonl')])
        if not source: return
        archive = filedialog.asksaveasfilename(title='选择新建或已有的专用档案（不会覆盖原档案）', defaultextension='.sqlite', filetypes=[('SQLite', '*.sqlite *.sqlite3 *.db')], confirmoverwrite=False)
        if not archive: return
        if self._pending and Path(archive).resolve().is_relative_to(self._pending.resolve()):
            messagebox.showerror('不能使用暂存区', '请将持久档案放在导出暂存区以外。'); return
        if not messagebox.askokcancel('授权与明文存储', f'输入：{source}\n档案：{archive}\n\n确认有权处理这些记录？档案和恢复检查点均为本地持久明文，关闭程序不会删除。', default='cancel'): return
        self.archive_status.set('正在核验输入…')
        self.run_job(ARCHIVE_JOB, lambda progress, cancel: ingest_selected(source, archive, progress=progress, cancel=cancel), on_success=self.after_archive)

    def after_archive(self, result):
        if result.get('status') != 'complete':
            self.archive_status.set('归档未完成，请检查任务记录。'); return
        self.archive_status.set('归档已提交：新增 {added:,}，重复 {unchanged:,}，冲突 {conflicts:,}，共 {total:,} 条。'.format(**result))

    def build_select(self):
        f = ttk.Frame(self.body)
        # Local connection and conversation selection.
        self.select_local = ttk.Frame(f)
        conn = ttk.LabelFrame(self.select_local, text="1. 连接本地服务", padding=10)
        conn.pack(fill="x")
        row = ttk.Frame(conn)
        row.pack(fill="x")
        ttk.Label(row, text="端口").pack(side="left")
        ttk.Entry(row, textvariable=self.port, width=8).pack(side="left", padx=6)
        self.btn_connect = ttk.Button(row, text="连接", command=self.connect)
        self.btn_connect.pack(side="left")
        ttk.Label(row, text="账户").pack(side="left", padx=(14, 4))
        self.account_box = ttk.Combobox(row, textvariable=self.account, state="readonly", width=26)
        self.account_box.pack(side="left")
        ttk.Label(conn, textvariable=self.connect_status, wraplength=820, justify="left").pack(anchor="w", pady=(6, 0))

        pick = ttk.LabelFrame(self.select_local, text="2. 选择会话（点击选中，再次点击取消；切换筛选保留选择）", padding=10)
        pick.pack(fill="both", expand=True, pady=8)
        bar = ttk.Frame(pick)
        bar.pack(fill="x")
        ttk.Label(bar, text="搜索").pack(side="left")
        ttk.Entry(bar, textvariable=self.query).pack(side="left", fill="x", expand=True, padx=6)
        for value, label in (("all", "全部"), ("single", "单聊"), ("group", "群聊")):
            ttk.Radiobutton(bar, text=label, value=value, variable=self.kind).pack(side="left", padx=3)
        lf = ttk.Frame(pick)
        lf.pack(fill="both", expand=True, pady=6)
        self.listbox = tk.Listbox(lf, selectmode="multiple", exportselection=False, height=5, selectbackground="#216669")
        self.listbox.pack(side="left", fill="both", expand=True)
        sb = ttk.Scrollbar(lf, orient="vertical", command=self.listbox.yview)
        sb.pack(side="right", fill="y")
        self.listbox.configure(yscrollcommand=sb.set)
        self.listbox.bind("<<ListboxSelect>>", self.selection_changed)
        bb = ttk.Frame(pick)
        bb.pack(fill="x")
        self.btn_refresh = ttk.Button(bb, text="刷新会话列表", command=self.load_targets)
        self.btn_refresh.pack(side="left")
        ttk.Button(bb, text="选中当前筛选结果", command=self.select_visible).pack(side="left", padx=6)
        ttk.Button(bb, text="清空选择", command=self.clear_selection).pack(side="left")
        ttk.Label(bb, textvariable=self.selected_text).pack(side="right")
        ttk.Label(pick, textvariable=self.list_status, foreground="#555").pack(anchor="w")

        tr = ttk.LabelFrame(self.select_local, text="3. 时间范围（可选，格式 YYYY-MM-DD；留空表示不限定）", padding=10)
        tr.pack(fill="x")
        trow = ttk.Frame(tr)
        trow.pack(fill="x")
        ttk.Label(trow, text="开始").pack(side="left")
        ttk.Entry(trow, textvariable=self.start, width=12).pack(side="left", padx=6)
        ttk.Label(trow, text="结束").pack(side="left")
        ttk.Entry(trow, textvariable=self.end, width=12).pack(side="left", padx=6)
        ttk.Label(trow, textvariable=self.date_error, foreground="#a33").pack(side="left", padx=10)

        # File import.
        self.select_file = ttk.Frame(f)
        ttk.Label(self.select_file, text="选择已导出的文件（可多选）。文件中的全部消息都会被转换；只选择您有权处理的文件。", wraplength=820, justify="left").pack(anchor="w")
        self.filelist = tk.Listbox(self.select_file, height=9)
        self.filelist.pack(fill="both", expand=True, pady=6)
        fb = ttk.Frame(self.select_file)
        fb.pack(fill="x")
        ttk.Button(fb, text="选择文件", command=self.choose_files).pack(side="left")
        ttk.Button(fb, text="清空", command=self.clear_files).pack(side="left", padx=6)
        return f

    def build_options(self):
        f = ttk.Frame(self.body)
        ttk.Label(f, text="选择导出内容", font=("TkDefaultFont", 12, "bold")).pack(anchor="w")
        ttk.Label(f, text="以下选项只影响本次导出。默认包含文本、引用和已有语音转写。", foreground="#555").pack(anchor="w", pady=(2, 0))
        ttk.Label(f, text="✓ 文本消息（始终包含）").pack(anchor="w", pady=(12, 4))
        ttk.Checkbutton(f, text="引用回复（被引用的原话与回复关系，仅在有可靠依据时保留）", variable=self.opt_quotes).pack(anchor="w", pady=2)
        ttk.Checkbutton(f, text="已有的语音转写（来自导出数据；标记为语音转写，不与普通文字混同）", variable=self.opt_voice).pack(anchor="w", pady=2)
        ttk.Checkbutton(f, text="图片、视频、表情等非文本消息的类型与元数据（不含媒体文件）", variable=self.opt_non_text).pack(anchor="w", pady=2)
        ttk.Label(f, text="媒体附件（图片、视频原文件）：暂未支持，后续版本提供。", foreground="#555").pack(anchor="w", pady=(8, 2))
        self.transcribe_check = ttk.Checkbutton(f, text="请求上游进行本地语音转写（仅本地连接；需上游已配置，结果以上游为准）", variable=self.opt_transcribe)
        self.transcribe_check.pack(anchor="w", pady=2)
        ttk.Label(f, text="输出：通用 JSON / JSONL / CSV、每个单聊一个的拾礼兼容 JSON，以及 manifest 完整性清单。", wraplength=820, justify="left").pack(anchor="w", pady=(16, 0))
        return f

    def build_run(self):
        f = ttk.Frame(self.body)
        ttk.Label(f, text="本次导出范围", font=("TkDefaultFont", 12, "bold")).pack(anchor="w", pady=(0, 4))
        self.run_summary = tk.Text(f, height=6, wrap="word")
        self.run_summary.pack(fill="x")
        ttk.Label(f, textvariable=self.stage_text, font=("TkDefaultFont", 11, "bold")).pack(anchor="w", pady=(12, 4))
        self.pbar = ttk.Progressbar(f, mode="determinate", maximum=100)
        self.pbar.pack(fill="x")
        ttk.Label(f, textvariable=self.progress_text, wraplength=820, justify="left").pack(anchor="w", pady=6)
        btns = ttk.Frame(f)
        btns.pack(anchor="w", pady=6)
        self.btn_start = ttk.Button(btns, text="开始导出", command=self.start_export)
        self.btn_start.pack(side="left")
        self.btn_cancel = ttk.Button(btns, text="取消", command=self.cancel_job)
        self.btn_cancel.pack(side="left", padx=6)
        self.btn_retry = ttk.Button(btns, text="重试", command=self.retry_export)
        self.btn_retry.pack(side="left")
        ttk.Label(f, text="取消后不会发布任何部分结果。若上游 WeChatDataAnalysis 任务已经开始，它可能仍在运行，请在该应用中查看。", wraplength=820, justify="left", foreground="#555").pack(anchor="w", pady=(10, 0))
        return f

    def build_result(self):
        f = ttk.Frame(self.body)
        ttk.Label(f, text="核对文件与消息", font=("TkDefaultFont", 12, "bold")).pack(anchor="w", pady=(0, 4))
        self.result_text = ScrolledText(f, height=10, wrap="char")
        self.result_text.pack(fill="both", expand=True)
        ttk.Label(f, text="消息预览  ·  前 20 条，仅供核对").pack(anchor="w", pady=(6, 2))
        self.preview_text = ScrolledText(f, height=4, wrap="char")
        self.preview_text.pack(fill="both", expand=True)
        btns = ttk.Frame(f)
        btns.pack(anchor="w", pady=8)
        self.btn_save = ttk.Button(btns, text="保存到文件夹…", command=self.save_result)
        self.btn_save.pack(side="left")
        self.btn_cancel_save = ttk.Button(btns, text='取消保存', command=self.cancel_job)
        self.btn_cancel_save.pack(side='left')
        self.btn_discard = ttk.Button(btns, text="放弃结果", command=self.discard_with_confirm)
        self.btn_discard.pack(side="left", padx=6)
        ttk.Label(f, text=IMPORT_NOTE, wraplength=690, justify="left", foreground="#555").pack(anchor="w")
        return f

    # ---- navigation and gating --------------------------------------

    def show_step(self, index):
        self.step = index
        for page in self.pages:
            page.pack_forget()
        self.pages[index].pack(fill="both", expand=True)
        for i, label in enumerate(self.step_labels):
            mark = "▶" if i == index else ("✓" if i < index else "")
            label.configure(text=f"{mark} {i + 1}. {STEP_NAMES[i]}".strip(), foreground="#185c61" if i == index else "#58656a")
        self.enter_step(index)
        self.refresh_controls()

    def enter_step(self, index):
        if index in (HOME, SELECT, OPTIONS):
            # Revisiting scope/settings starts a new run; old output is kept until confirmed replacement.
            self.result_current = False
            self.last_job = None
            self.can_retry = False
            self.stage_text.set("核对范围后，点击「开始导出」。")
            self.progress_text.set("")
        if index == SELECT:
            self.update_select_view()
            if self.route.get() == "local":
                self.redraw()
                if self.connected and self.account.get() and self.targets_account != self.account.get() and not self.busy:
                    self.load_targets()
        elif index == OPTIONS:
            self.transcribe_check.state(["disabled"] if self.route.get() == "file" else ["!disabled"])
        elif index == RUN:
            set_text(self.run_summary, self.run_summary_lines())
        elif index == RESULT:
            self.render_result()

    def can_advance(self, step):
        if step == HOME:
            return self.consent.get(), "请先勾选「确认授权」。"
        if step == SELECT:
            if self.route.get() == "file":
                return bool(self.files), "请先选择至少一个导出文件。"
            if not (self.connected and self.account.get()):
                return False, "请先连接本地服务并选择账户。"
            if not self.selected:
                return False, "请至少选择一个会话。"
            if self.date_error.get():
                return False, self.date_error.get()
            return True, ""
        if step == RUN:
            return self.result_current and (self.result is not None or self.saved_to is not None), "请先完成本次导出。"
        if step == OPTIONS:
            return True, ""
        return False, ""

    def refresh_controls(self):
        busy = self.busy
        self.source_status.set("连接状态：" + self.connect_status.get() if self.route.get() == "local" else f"文件状态：已选 {len(self.files)} 个文件，在「会话选择」页管理。")
        self.btn_next.configure(text={HOME: "导出至拾礼", SELECT: "设置导出内容", OPTIONS: "核对并继续", RUN: "查看结果", RESULT: "已到最后一步"}[self.step])
        self.archive_start.state(['disabled'] if busy else ['!disabled'])
        self.archive_cancel.state(['!disabled'] if busy and self.job_label == ARCHIVE_JOB else ['disabled'])
        can, reason = self.can_advance(self.step)
        self.btn_back.state(["disabled"] if busy or self.step == 0 else ["!disabled"])
        self.btn_next.state(["disabled"] if busy or not can or self.step >= len(STEP_NAMES) - 1 else ["!disabled"])
        self.hint.set("" if (can or busy) else reason)
        self.btn_connect.state(["disabled"] if busy else ["!disabled"])
        self.btn_refresh.state(["disabled"] if busy or not self.connected else ["!disabled"])
        self.account_box.configure(state="disabled" if busy else "readonly")
        self.btn_start.state(["disabled"] if busy else ["!disabled"])
        self.btn_cancel.state(["!disabled"] if busy and self.job_is_export else ["disabled"])
        self.btn_retry.state(["!disabled"] if (not busy and self.can_retry and self.last_job) else ["disabled"])
        has_result = self.result is not None
        self.btn_save.state(["!disabled"] if (not busy and has_result) else ["disabled"])
        self.btn_cancel_save.state(['!disabled'] if busy and self.job_label == '保存' else ['disabled'])
        self.btn_discard.state(["!disabled"] if (not busy and has_result) else ["disabled"])

    def go_next(self):
        if self.busy:
            return
        can, _ = self.can_advance(self.step)
        if can and self.step < len(STEP_NAMES) - 1:
            self.show_step(self.step + 1)

    def go_back(self):
        if not self.busy and self.step > 0:
            self.show_step(self.step - 1)

    def update_select_view(self):
        if self.route.get() == "local":
            self.select_file.pack_forget()
            self.select_local.pack(fill="both", expand=True)
        else:
            self.select_local.pack_forget()
            self.select_file.pack(fill="both", expand=True)

    # ---- connection and conversation list ---------------------------

    def connect(self):
        if self.busy:
            return
        if not self.consent.get():
            messagebox.showwarning("需要授权确认", "请先在首页勾选确认授权，再连接本地服务。")
            return
        try:
            api = LocalAPI(int(self.port.get()))
        except (ValueError, ExportError):
            messagebox.showerror("端口无效", "端口应为 1–65535 之间的数字。")
            return
        self.api = api
        self.connected = False
        self.connect_status.set("正在连接…")
        self.run_job("连接", lambda progress, cancel: api.accounts(), on_success=self.after_connect)

    def after_connect(self, accounts):
        self.connected = True
        self.account_box.configure(values=accounts)
        if accounts:
            self.connect_status.set(f"已连接：{len(accounts)} 个账户。请选择要导出的账户。")
            self.account.set(accounts[0])
            if self.step == SELECT:
                self.load_targets()
        else:
            self.account.set("")
            self.connect_status.set("已连接，但没有可用账户。请先在 WeChatDataAnalysis 中准备账户。")
        self.refresh_controls()

    def on_account_change(self):
        self.targets = []
        self.shown = []
        self.selected = set()
        self.targets_account = None
        self.redraw()
        self.refresh_controls()

    def load_targets(self):
        if self.busy or not self.consent.get() or not (self.connected and self.api and self.account.get()):
            return
        api, account = self.api, self.account.get()

        def done(result):
            self.targets = result
            self.targets_account = account
            self.selected &= {t["id"] for t in result}
            self.list_status.set(f"已读取 {len(result)} 个可见会话。请选择要导出的会话。")
            self.redraw()
            self.refresh_controls()

        self.run_job("读取会话列表", lambda progress, cancel: api.targets(account), on_success=done)

    def redraw(self):
        if not hasattr(self, "listbox"):
            return
        self._redrawing = True
        self.shown = model.filter_targets(self.targets, self.query.get(), self.kind.get())
        self.listbox.delete(0, "end")
        for i, t in enumerate(self.shown):
            prefix = "[群聊] " if t.get("group") else "[单聊] "
            self.listbox.insert("end", f"{prefix}{t.get('name', '')}  ({t.get('id', '')})")
            if t["id"] in self.selected:
                self.listbox.selection_set(i)
        self._redrawing = False
        self.selected_text.set(f"已选 {len(self.selected)} 个")

    def selection_changed(self, _event=None):
        if self._redrawing:
            return
        visible = {t["id"] for t in self.shown}
        chosen = {self.shown[i]["id"] for i in self.listbox.curselection()}
        self.selected = (self.selected - visible) | chosen
        self.selected_text.set(f"已选 {len(self.selected)} 个")
        self.refresh_controls()

    def select_visible(self):
        self.selected |= {t["id"] for t in self.shown}
        self.redraw()
        self.refresh_controls()

    def clear_selection(self):
        self.selected = set()
        self.redraw()
        self.refresh_controls()

    def check_dates(self):
        self.date_error.set(model.validate_date_range(self.start.get(), self.end.get()) or "")
        self.refresh_controls()

    def choose_files(self):
        if self.busy:
            return
        paths = filedialog.askopenfilenames(filetypes=[("聊天导出文件", "*.zip *.json *.jsonl *.csv *.sqlite *.sqlite3 *.db"), ("所有文件", "*.*")])
        if paths:
            self.files = list(paths)
            self.filelist.delete(0, "end")
            for p in self.files:
                self.filelist.insert("end", p)
        self.refresh_controls()

    def clear_files(self):
        if self.busy:
            return
        self.files = []
        self.filelist.delete(0, "end")
        self.refresh_controls()

    # ---- export run -------------------------------------------------

    def current_options(self):
        return {
            "include_quotes": self.opt_quotes.get(),
            "include_voice_transcripts": self.opt_voice.get(),
            "include_non_text": self.opt_non_text.get(),
        }

    def run_summary_lines(self):
        o = self.current_options()
        if self.route.get() == "file":
            source = [f"来源：导入文件（{len(self.files)} 个）", "会话：以文件内容为准，不做会话筛选"]
        else:
            source = [f"来源：本地连接，账户 {self.account.get() or '未选择'}", f"会话：已选 {len(self.selected)} 个", f"时间范围：{model.range_label(self.start.get(), self.end.get())}"]
        return source + [
            f"内容：引用回复 {model.yes_no(o['include_quotes'])} · 已有语音转写 {model.yes_no(o['include_voice_transcripts'])} · 非文本消息 {model.yes_no(o['include_non_text'])}",
            "输出：先暂存在本机，预览后再选择是否保存",
        ]

    def preflight(self):
        if not self.consent.get():
            return False, "请先在首页勾选确认授权。"
        if self.route.get() == "file":
            return (True, "") if self.files else (False, "请先选择导出文件。")
        if not (self.connected and self.api and self.account.get()):
            return False, "请先连接本地服务并选择账户。"
        if not self.selected:
            return False, "请至少选择一个会话。"
        if self.date_error.get():
            return False, self.date_error.get()
        return True, ""

    def pending_dir(self):
        if self._pending is None:
            self._pending = Path(tempfile.mkdtemp(prefix="shili-pending-"))
        return self._pending

    def build_export_job(self):
        options = self.current_options()
        pending = self.pending_dir()
        if self.route.get() == "file":
            files = list(self.files)

            def work_file(progress, cancel):
                return convert(files, pending, progress, cancel, options)

            return work_file
        ids = sorted(self.selected)
        account = self.account.get()
        api = self.api
        transcribe = self.opt_transcribe.get()
        start = date_bound(self.start.get().strip())
        end = date_bound(self.end.get().strip(), True)

        def work_local(progress, cancel):
            visible = {t["id"] for t in api.targets(account)}
            if not set(ids) <= visible:
                raise ExportError("所选会话已不在可见列表中，请刷新列表后重新选择。")
            with tempfile.TemporaryDirectory() as tmp:
                path = api.export_zip(account, ids, Path(tmp) / "messages.zip", start, end, transcribe, progress, cancel=cancel)
                return convert([path], pending, progress, cancel, options, source='wda')

        return work_local

    def start_export(self):
        if self.busy:
            return
        ok, reason = self.preflight()
        if not ok:
            messagebox.showwarning("无法开始导出", reason)
            return
        extra = "\n\n注意：当前未保存的导出结果会被删除。" if self.result is not None else ""
        if not messagebox.askokcancel("确认导出", "确认开始导出？\n\n" + "\n".join(self.run_summary_lines()) + extra):
            return
        if self.result is not None:
            self.discard_result()
        try:
            convert_job = self.build_export_job()
            def job(progress, cancel):
                directory, manifest = convert_job(progress, cancel)
                try:
                    preview = model.format_preview(model.read_preview(directory/'messages.jsonl'))
                except Exception:
                    shutil.rmtree(directory)
                    raise
                return directory, manifest, preview
        except (ValueError, ExportError) as exc:
            messagebox.showerror("无法开始导出", str(exc))
            return
        self.run_job("导出", job, on_success=self.after_export, export=True)

    def retry_export(self):
        if self.busy or not self.can_retry or not self.last_job or not self.preflight()[0]:
            return
        self.start_export()  # Reconfirm current scope; never replay a stale authorization.

    @staticmethod
    def clear_tree(path):
        if not path.exists(): return
        trash = path.with_name('.discard-' + uuid.uuid4().hex)
        path.rename(trash)
        threading.Thread(target=shutil.rmtree, args=(trash,), kwargs={'ignore_errors':True}, daemon=False).start()

    def after_export(self, value):
        self.result = value[:2]
        self.preview_lines = value[2] if len(value) > 2 else None
        self.saved_to = None
        self.result_current = True
        self.saved_manifest = None
        self.stage_text.set("已完成，可查看本次导出结果。")
        self.show_step(RESULT)

    def cancel_job(self):
        if self.busy and self.cancel_event is not None:
            self.cancel_event.set()
            self.stage_text.set("正在取消…")
            if self.job_label == ARCHIVE_JOB:
                self.archive_status.set('正在取消，等待事务结束…')
                self.archive_cancel.state(['disabled'])
            self.btn_cancel.state(["disabled"])

    def run_job(self, label, fn, on_success=None, export=False):
        if self.busy:
            return False
        self.busy = True
        self.job_label = label
        self.job_on_success = on_success
        self.job_is_export = export
        self.can_retry = False
        if export:
            self.result_current = False
            self.last_job = (label, fn, on_success)
        self.cancel_event = threading.Event()
        cancel = self.cancel_event
        self.stage_text.set(f"{label}中…")
        self.progress_text.set("")
        self.pbar.configure(mode="indeterminate")
        self.pbar.start(12)
        self.refresh_controls()

        def worker():
            def progress(event):
                self.events.put(("progress", event))
            try:
                value = fn(progress, cancel)
            except ExportCancelled as exc:
                self.events.put(("cancelled", str(exc)))
            except Exception as exc:  # shown to the user without a stack trace
                self.events.put(("error", str(exc) or type(exc).__name__))
            else:
                self.events.put(("done", value))

        threading.Thread(target=worker, daemon=True).start()
        return True

    def finish_job(self):
        self.busy = False
        self.cancel_event = None
        self.pbar.stop()
        self.pbar.configure(mode="determinate", value=0)
        self.refresh_controls()

    def on_progress(self, event):
        if self.cancel_event is not None and self.cancel_event.is_set():
            return
        if self.job_label == ARCHIVE_JOB:
            self.archive_status.set(f"已处理 {event.get('processed', 0):,} 条，尚未发布。")
            return
        stage = model.STAGE_TEXT.get(event.get("stage"), event.get("stage", ""))
        self.stage_text.set(f"{self.job_label}：{stage}")
        processed = event.get("processed") or 0
        total = event.get("total")
        text = event.get("message", "")
        if processed:
            text += f"（已处理 {processed:,}" + (f" / {total:,}" if total else "") + "）"
        self.progress_text.set(text)
        if total:
            self.pbar.stop()
            self.pbar.configure(mode="determinate", maximum=total, value=min(processed, total))
        elif self.pbar.cget("mode") != "indeterminate":
            self.pbar.configure(mode="indeterminate")
            self.pbar.start(12)

    def on_cancelled(self, message):
        if self.job_label == ARCHIVE_JOB:
            self.archive_status.set(message); return
        self.stage_text.set(f"{self.job_label}已取消")
        self.progress_text.set(message)
        if self.job_is_export:
            self.can_retry = True
        self.refresh_controls()

    def on_error(self, message):
        if self.job_label == ARCHIVE_JOB:
            self.archive_status.set(f'未完成：{message}'); return
        if self.job_label == "连接":
            self.connected = False
            self.connect_status.set(f"连接失败：{message}")
        elif self.job_is_export:
            self.stage_text.set("导出失败，未发布任何结果")
            self.progress_text.set(message)
            self.can_retry = True
            messagebox.showerror("导出失败", message)
        else:
            self.list_status.set(f"{self.job_label}失败：{message}")
            messagebox.showerror(f"{self.job_label}失败", message)
        self.refresh_controls()

    def poll(self):
        for _ in range(64):  # Yield to Tk even if a fast batch has queued many events.
            try:
                kind, payload = self.events.get_nowait()
            except queue.Empty:
                break
            try:
                if kind == "progress":
                    self.on_progress(payload)
                elif kind == "done":
                    self.finish_job()
                    if self.job_on_success is not None:
                        self.job_on_success(payload)
                elif kind == "cancelled":
                    self.finish_job()
                    self.on_cancelled(payload)
                elif kind == "error":
                    self.finish_job()
                    self.on_error(payload)
            except Exception as exc:  # keep the event loop alive
                messagebox.showerror("界面错误", str(exc))
        self.poll_id = self.root.after(100, self.poll)

    def stop_poll(self, event):
        if event.widget is self.root:
            self.root.after_cancel(self.poll_id)

    # ---- result -----------------------------------------------------

    def render_result(self):
        if self.result is None:
            lines = ["暂无导出结果。请返回「导出进度」开始导出。"]
            if self.saved_to:
                lines = [f"已保存到：{self.saved_to}", "已按清单核对输出文件的 SHA-256。", *model.private_file_lines(self.saved_manifest or {}, self.saved_to)]
            set_text(self.result_text, lines)
            set_text(self.preview_text, [])
            return
        final, manifest = self.result
        lines = ["导出完成。结果暂存在本机，点击「保存到文件夹」后才会写入所选位置。", f"暂存位置：{final}", ""]
        lines += model.private_file_lines(manifest, final) or ["没有生成可上传的单聊文件。"]
        lines += ["保存时会按 manifest.json 核对文件的 SHA-256；此校验不代表消息身份或内容已获证实。", ""]
        lines += model.result_lines(manifest) + model.options_lines(manifest)
        lines += ["", "校验与缺失项："] + (model.missing_lines(manifest) or ["未发现缺失项。"])
        set_text(self.result_text, lines)
        try:
            preview = self.preview_lines if self.preview_lines is not None else model.format_preview(model.read_preview(final/'messages.jsonl'))
        except OSError:
            preview = ["无法读取预览。"]
        set_text(self.preview_text, preview or ["没有可预览的消息。"])

    def discard_result(self):
        if self.result is not None:
            self.clear_tree(self.result[0])
        self.result = None

    def discard_with_confirm(self):
        if self.busy or self.result is None:
            return
        if not messagebox.askyesno("放弃结果", "放弃后暂存的导出结果会被删除。确定吗？"):
            return
        self.discard_result()
        self.render_result()
        self.refresh_controls()

    def save_result(self):
        if self.busy or self.result is None:
            return
        final, manifest = self.result
        documents = Path.home() / "Documents"
        initial = str(documents if documents.exists() else Path.home())
        chosen = filedialog.askdirectory(title="选择保存位置", initialdir=initial, mustexist=True)
        if not chosen:
            return
        if self._pending and Path(chosen).resolve().is_relative_to(self._pending.resolve()):
            messagebox.showerror('保存失败', '不能保存到稍后会清理的暂存目录。'); return
        def save(progress, cancel):
            dest = save_batch(final, chosen, cancel, manifest=manifest)
            shutil.rmtree(final, ignore_errors=True)
            return dest
        self.run_job('保存', save, on_success=self.after_save)

    def after_save(self, dest):
        self.saved_manifest = self.result[1]
        self.result = None
        self.saved_to = dest
        self.render_result()
        self.refresh_controls()
        messagebox.showinfo("已保存", f"导出文件夹已保存到：\n{dest}")

    def close(self):
        if self.busy:
            messagebox.showwarning("正在处理", "导出仍在进行中。请先取消并等待结束后再关闭。")
            return
        if self.result is not None and not messagebox.askyesno("退出", "未保存的导出结果会被删除。确定退出吗？"):
            return
        self.discard_result()
        if self._pending is not None:
            self.clear_tree(self._pending)
        self.root.destroy()


def launch():
    root = tk.Tk()
    App(root)
    root.mainloop()


if __name__ == "__main__":
    launch()
