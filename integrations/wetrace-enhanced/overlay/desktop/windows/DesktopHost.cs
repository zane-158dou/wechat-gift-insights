using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class DesktopHost : Form {
    readonly bool demo;
    readonly WebView2 view = new WebView2 { Dock = DockStyle.Fill, Visible = false };
    readonly Label status = new Label { Dock=DockStyle.Fill, TextAlign=ContentAlignment.MiddleCenter, Font=new Font("Microsoft YaHei UI",12), Text="正在准备本机聊天工作台…" };
    Process service; Uri origin; bool closing;
    DesktopHost(bool demoMode) {
        demo=demoMode; Text="WeTrace Enhanced · 拾礼" + (demo ? "（合成演示）" : "");
        AutoScaleDimensions=new SizeF(96F,96F); AutoScaleMode=AutoScaleMode.Dpi;
        StartPosition=FormStartPosition.CenterScreen; ClientSize=new Size(1220,810); MinimumSize=new Size(700,500);
        Controls.Add(view);Controls.Add(status); Shown+=async delegate { await StartHost(); };
    }
    async Task StartHost() {
        try {
            string here=AppDomain.CurrentDomain.BaseDirectory;
            string work=demo ? Path.Combine(here,"demo") : Environment.GetEnvironmentVariable("WETRACE_CLIENT_HOME");
            if (String.IsNullOrEmpty(work)) work=@"D:\WeTrace-Enhanced";
            if (!demo && !File.Exists(Path.Combine(work,".env"))) {
                using(var picker=new FolderBrowserDialog {Description="选择原 WeTrace Enhanced 工作目录（包含 .env 配置），不是微信账号目录", ShowNewFolderButton=false}) {
                    if(picker.ShowDialog(this)!=DialogResult.OK){Close();return;} work=picker.SelectedPath;
                }
                if(!File.Exists(Path.Combine(work,".env"))) throw new InvalidOperationException("所选目录没有 WeTrace 的 .env 配置。请使用原增强版工作目录，或打开合成演示。");
            }
            if(demo && !File.Exists(Path.Combine(work,"data","session.db")))throw new InvalidOperationException("合成演示数据不完整，请保留整个客户端目录。");
            string profile=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"WeTrace-Shili-Client",demo?"Demo":"WebView");
            var env=await CoreWebView2Environment.CreateAsync(null,profile); if(closing)return;
            await view.EnsureCoreWebView2Async(env); if(closing)return;
            var ready=new TaskCompletionSource<Uri>(TaskCreationOptions.RunContinuationsAsynchronously);
            var info=new ProcessStartInfo(Path.Combine(here,"runtime","WeTrace-Desktop-Service.exe")){WorkingDirectory=work,UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true};
            info.EnvironmentVariables["LISTEN_ADDR"]="127.0.0.1:0";info.EnvironmentVariables["WETRACE_DESKTOP_HOST"]="1";
            if(demo)info.EnvironmentVariables["WORK_DIR"]=Path.Combine(work,"data");
            service=new Process {StartInfo=info,EnableRaisingEvents=true};
            service.OutputDataReceived+=(s,e)=>{const string tag="WETRACE_DESKTOP_READY ";Uri u;if(e.Data!=null && e.Data.StartsWith(tag,StringComparison.Ordinal) && Uri.TryCreate(e.Data.Substring(tag.Length),UriKind.Absolute,out u) && u.Scheme=="http" && u.Host=="127.0.0.1" && u.Port>0)ready.TrySetResult(u);};
            service.ErrorDataReceived+=(s,e)=>{}; // Drain the backend pipe without persisting account or chat data.
            service.Exited+=(s,e)=>{if(!ready.TrySetException(new InvalidOperationException("本机服务未能启动，请确认原工作目录及数据可读。")) && !closing && IsHandleCreated) {try {BeginInvoke((Action)(()=>{if(!closing){view.Visible=false;status.Text="本机服务已退出。请关闭并重新打开客户端。";status.Visible=true;}}));}catch(InvalidOperationException){} }};
            status.Text="正在建立本机会话索引…";service.Start();service.BeginOutputReadLine();service.BeginErrorReadLine();
            if(await Task.WhenAny(ready.Task,Task.Delay(TimeSpan.FromMinutes(3)))!=ready.Task)throw new TimeoutException("等待本机服务超时。请确认工作目录后重新打开。");
            origin=await ready.Task; if(closing)return;
            view.CoreWebView2.Settings.IsStatusBarEnabled=false;
            view.CoreWebView2.NavigationStarting+=(s,e)=>{if(!SameOrigin(e.Uri))e.Cancel=true;};
            view.CoreWebView2.NewWindowRequested+=async(s,e)=>{e.Handled=true;if(!SameOrigin(e.Uri))return;var defer=e.GetDeferral();try {var child=new Form{Text="WeTrace · 预览与导出",Width=900,Height=650,StartPosition=FormStartPosition.CenterParent};var v=new WebView2{Dock=DockStyle.Fill};child.Controls.Add(v);child.Show(this);await v.EnsureCoreWebView2Async(env);v.CoreWebView2.NavigationStarting+=(sender,args)=>{if(!SameOrigin(args.Uri))args.Cancel=true;};v.CoreWebView2.NewWindowRequested+=(sender,args)=>{args.Handled=true;};e.NewWindow=v.CoreWebView2;}catch(Exception){if(!closing)MessageBox.Show(this,"无法打开预览窗口。","WeTrace");}finally{defer.Complete();}};
            view.CoreWebView2.NavigationCompleted+=(s,e)=>{if(!closing && !e.IsSuccess){status.Text="加载本机界面失败："+e.WebErrorStatus;status.Visible=true;status.BringToFront();}};
            view.Visible=true;status.Visible=false;view.Source=new Uri(origin,"/chat");
        }catch(Exception ex){if(!closing){StopService();view.Visible=false;status.Text="客户端未能启动\n\n"+(ex is WebView2RuntimeNotFoundException?"缺少 Microsoft Edge WebView2 Runtime，请安装微软官方运行时。":ex.Message);status.Visible=true;}}
    }
    bool SameOrigin(string url){Uri u;return origin!=null && Uri.TryCreate(url,UriKind.Absolute,out u) && u.Scheme==origin.Scheme && u.Host==origin.Host && u.Port==origin.Port;}
    void StopService(){var p=service;service=null;if(p==null)return;try{if(!p.HasExited){p.StandardInput.Close();if(!p.WaitForExit(6000))p.Kill();}}catch(InvalidOperationException){}finally{p.Dispose();}}
    protected override void OnFormClosing(FormClosingEventArgs e){closing=true;StopService();base.OnFormClosing(e);}
    [STAThread]static void Main(string[] args){Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);Application.Run(new DesktopHost(Array.IndexOf(args,"--demo")>=0 || Path.GetFileNameWithoutExtension(Application.ExecutablePath).Contains("演示")));}
}
