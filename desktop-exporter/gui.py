"""Cross-platform local desktop UI; no embedded browser or external service."""
import queue
import tempfile
import threading
from pathlib import Path
import tkinter as tk
from tkinter import filedialog, messagebox, ttk
from exporter import LocalAPI, convert, date_bound, ExportError, VERSION

class App:
    def __init__(self, root):
        self.root = root; self.root.title("Shili | WeChat Exporter v" + VERSION)
        self.root.geometry("860x690"); self.root.minsize(690, 600)
        self.events = queue.Queue(); self.busy = False; self.targets = []; self.shown = []; self.selected = set(); self.files = []; self.api = None
        self.consent = tk.BooleanVar(); self.port = tk.StringVar(value="10392"); self.account = tk.StringVar(); self.start = tk.StringVar(); self.end = tk.StringVar(); self.transcribe = tk.BooleanVar(); self.search = tk.StringVar(); self.output = tk.StringVar(value=str(Path.home()/"Documents"/"ShiliExports")); self.status = tk.StringVar(value="Ready / \u5c31\u7eea")
        outer = ttk.Frame(root, padding=20); outer.pack(fill="both", expand=True)
        ttk.Label(outer, text="\u62fe\u793c | \u5fae\u4fe1\u804a\u5929\u8bb0\u5f55\u5bfc\u51fa", font=("TkDefaultFont", 17, "bold")).pack(anchor="w")
        ttk.Label(outer, text="Local processing only. No cloud upload, no key extraction.").pack(anchor="w", pady=(4,10))
        ttk.Checkbutton(outer, text="\u6211\u786e\u8ba4\u4ec5\u5904\u7406\u5df2\u83b7\u6388\u6743\u7684\u804a\u5929\u8bb0\u5f55 / I am authorized to export these conversations", variable=self.consent).pack(anchor="w", pady=5)
        tabs = ttk.Notebook(outer); tabs.pack(fill="both", expand=True, pady=5)
        live = ttk.Frame(tabs,padding=14); offline = ttk.Frame(tabs,padding=14); tabs.add(live,text="\u672c\u5730\u8fde\u63a5 / Local API"); tabs.add(offline,text="\u6587\u4ef6\u5bfc\u5165 / File import")
        ttk.Label(live,text="Open WeChatDataAnalysis and prepare your authorized account first.\nThe tool connects only to 127.0.0.1; it never accesses process keys.", justify="left").pack(anchor="w",pady=(0,8))
        top=ttk.Frame(live); top.pack(fill="x")
        ttk.Label(top,text="Port").pack(side="left"); ttk.Entry(top,textvariable=self.port,width=8).pack(side="left",padx=5)
        self.connect_button=ttk.Button(top,text="\u8fde\u63a5 / Connect",command=self.connect); self.connect_button.pack(side="left")
        ttk.Label(top,text="Account").pack(side="left",padx=(12,4)); self.accounts=ttk.Combobox(top,textvariable=self.account,state="readonly",width=22); self.accounts.pack(side="left",fill="x",expand=True); self.accounts.bind("<<ComboboxSelected>>",lambda _: self.load_targets())
        self.load_button=ttk.Button(top,text="\u5237\u65b0 / Refresh",command=self.load_targets); self.load_button.pack(side="left",padx=5)
        bar=ttk.Frame(live); bar.pack(fill="x",pady=8)
        ttk.Label(bar,text="\u641c\u7d22 / Search").pack(side="left"); ttk.Entry(bar,textvariable=self.search).pack(side="left",fill="x",expand=True,padx=5)
        self.selected_label=ttk.Label(bar,text="0 selected"); self.selected_label.pack(side="right")
        listframe=ttk.Frame(live); listframe.pack(fill="both",expand=True)
        self.listbox=tk.Listbox(listframe,selectmode="extended",exportselection=False,height=8); self.listbox.pack(side="left",fill="both",expand=True)
        sb=ttk.Scrollbar(listframe,command=self.listbox.yview); sb.pack(side="right",fill="y"); self.listbox.configure(yscrollcommand=sb.set); self.listbox.bind("<<ListboxSelect>>",self.selection_changed); self.search.trace_add("write",lambda *_:self.redraw())
        date=ttk.Frame(live); date.pack(fill="x",pady=8)
        ttk.Label(date,text="Start (YYYY-MM-DD)").pack(side="left"); ttk.Entry(date,textvariable=self.start,width=12).pack(side="left",padx=5); ttk.Label(date,text="End").pack(side="left"); ttk.Entry(date,textvariable=self.end,width=12).pack(side="left",padx=5)
        ttk.Checkbutton(live,text="Use upstream local voice transcription (if available)",variable=self.transcribe).pack(anchor="w")
        self.export_button=ttk.Button(live,text="\u5bfc\u51fa\u5df2\u9009\u4f1a\u8bdd / Export selected",command=self.export_selected); self.export_button.pack(anchor="e",pady=5)
        ttk.Label(offline,text="Import an authorized WeChatDataAnalysis JSON ZIP, JSON, JSONL, CSV, or plaintext exchange SQLite.\nZIP archives are read without extracting media. JSONL, CSV and plaintext SQLite are streamed.",justify="left").pack(anchor="w",pady=8)
        self.filelist=tk.Listbox(offline,height=8); self.filelist.pack(fill="both",expand=True)
        of=ttk.Frame(offline); of.pack(fill="x",pady=8)
        ttk.Button(of,text="\u9009\u62e9\u6587\u4ef6 / Choose files",command=self.choose_files).pack(side="left"); ttk.Button(of,text="Clear",command=self.clear_files).pack(side="left",padx=6)
        self.convert_button=ttk.Button(of,text="\u8f6c\u6362\u5bfc\u51fa / Convert",command=self.convert_selected); self.convert_button.pack(side="right")
        out=ttk.Frame(outer); out.pack(fill="x",pady=8); ttk.Label(out,text="\u5bfc\u51fa\u76ee\u5f55 / Output").pack(side="left"); ttk.Entry(out,textvariable=self.output).pack(side="left",fill="x",expand=True,padx=6); ttk.Button(out,text="Browse",command=self.choose_output).pack(side="right")
        self.progress=ttk.Progressbar(outer,mode="indeterminate"); self.progress.pack(fill="x",pady=(0,6)); ttk.Label(outer,textvariable=self.status,wraplength=790).pack(anchor="w")
        self.buttons=[self.connect_button,self.load_button,self.export_button,self.convert_button]
        root.after(100,self.poll); root.protocol("WM_DELETE_WINDOW",self.close)

    def close(self):
        if self.busy:
            messagebox.showwarning("Busy","An export is running. Closing now may interrupt it. Wait for it to finish."); return
        self.root.destroy()
    def auth(self):
        if not self.consent.get(): messagebox.showwarning("Authorization required","Confirm you have authorization first."); return False
        return True
    def run(self,fn,done):
        if self.busy: return
        self.busy=True; self.progress.start(12); self.status.set("Processing locally...")
        for b in self.buttons: b.state(["disabled"])
        self.accounts.configure(state="disabled")
        def worker():
            try: self.events.put(("done",done,fn(lambda s:self.events.put(("progress",s)))))
            except Exception as e: self.events.put(("error",str(e)))
        threading.Thread(target=worker,daemon=True).start()
    def poll(self):
        try:
            while True:
                ev=self.events.get_nowait()
                if ev[0]=="progress": self.status.set(ev[1]); continue
                self.busy=False; self.progress.stop()
                for b in self.buttons: b.state(["!disabled"])
                self.accounts.configure(state="readonly")
                if ev[0]=="done":
                    try: ev[1](ev[2])
                    except Exception as e: messagebox.showerror("Error",str(e))
                else: self.status.set("Failed. No partial result published."); messagebox.showerror("Export error",ev[1])
        except queue.Empty: pass
        self.root.after(100,self.poll)
    def connect(self):
        if not self.auth(): return
        try: api=LocalAPI(self.port.get())
        except (ValueError,ExportError) as e: messagebox.showerror("Invalid port",str(e)); return
        def done(result):
            self.api=api; self.accounts["values"]=result; self.targets=[];self.selected=set();self.redraw(); self.account.set(result[0] if result else "")
            self.status.set(f"Connected: {len(result)} authorized accounts.")
            if result: self.load_targets()
        self.run(lambda p:api.accounts(),done)
    def load_targets(self):
        if not self.auth(): return
        if not self.api or not self.account.get(): messagebox.showwarning("Connect first","Connect to the authorized local API first."); return
        api,account=self.api,self.account.get()
        self.targets=[]; self.selected=set(); self.redraw()
        def done(result):
            self.targets=result; self.selected=set();self.redraw();self.status.set(f"{len(result)} visible conversations. Select the intended conversations.")
        self.run(lambda p:api.targets(account),done)
    def redraw(self):
        q=self.search.get().casefold(); self.shown=[x for x in self.targets if q in (x["name"]+" "+x["id"]).casefold()]
        self.listbox.delete(0,"end")
        for i,x in enumerate(self.shown):
            self.listbox.insert("end",("[Group] " if x["group"] else "[Chat] ")+x["name"]+"  ("+x["id"]+")")
            if x["id"] in self.selected: self.listbox.selection_set(i)
        self.selected_label.config(text=f"{len(self.selected)} selected")
    def selection_changed(self,_):
        self.selected.difference_update(x["id"] for x in self.shown); self.selected.update(self.shown[i]["id"] for i in self.listbox.curselection()); self.selected_label.config(text=f"{len(self.selected)} selected")
    def export_selected(self):
        if not self.auth() or self.busy: return
        ids=list(self.selected); api=self.api; account=self.account.get(); out=self.output.get(); transcribe=self.transcribe.get()
        if not api or not ids or not account: messagebox.showwarning("Select conversations","Connect, then select at least one conversation."); return
        try:
            start,end=date_bound(self.start.get()),date_bound(self.end.get(),True)
            if start is not None and end is not None and start>end: raise ValueError("Start must precede end.")
        except (ValueError,OverflowError) as e: messagebox.showerror("Invalid dates",str(e)); return
        if not messagebox.askyesno("Confirm export",f"Export {len(ids)} selected conversations from account {account} to this computer?\nNo media files will be copied.\nOutput: {out}"):return
        def work(p):
            visible={t["id"] for t in api.targets(account)}
            if not set(ids)<=visible: raise ExportError("Selection no longer authorized or visible. Refresh and try again.")
            with tempfile.TemporaryDirectory() as tmp:
                path=api.export_zip(account,ids,Path(tmp)/"messages.zip",start,end,transcribe,p)
                return convert([path],out,p)
        self.run(work,self.finished)
    def choose_files(self):
        if self.busy:return
        paths=filedialog.askopenfilenames(filetypes=[("Chat exports","*.zip *.json *.jsonl *.csv *.sqlite *.sqlite3 *.db"),("All files","*.*")]); self.files=list(paths); self.filelist.delete(0,"end")
        for p in self.files:self.filelist.insert("end",p)
    def clear_files(self):
        if not self.busy:self.files=[];self.filelist.delete(0,"end")
    def choose_output(self):
        if self.busy:return
        d=filedialog.askdirectory();
        if d:self.output.set(d)
    def convert_selected(self):
        if not self.auth() or self.busy:return
        files=list(self.files); out=self.output.get()
        if not files:messagebox.showwarning("Select files","Choose authorized chat export files first.");return
        self.run(lambda p:convert(files,out,p),self.finished)
    def finished(self,result):
        path,m=result; self.status.set(f"Done: {m['exported_rows']:,} messages | {path}"); messagebox.showinfo("Export complete",f"{m['exported_rows']:,} messages exported.\nJSON, JSONL, CSV and integrity manifest saved to:\n{path}")

def launch():
    root=tk.Tk(); App(root); root.mainloop()
