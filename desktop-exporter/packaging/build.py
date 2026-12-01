"""Build on the target OS (not a cross-compiler). Outputs unsigned beta binaries."""
import pathlib, platform, subprocess, sys, shutil
ROOT=pathlib.Path(__file__).resolve().parents[1]
DIST=ROOT/'dist'; DIST.mkdir(exist_ok=True)
name='ShiliWeChatExporter'
args=[sys.executable,'-m','PyInstaller','--noconfirm','--clean','--name',name,'--windowed','--distpath',str(DIST),'--workpath',str(ROOT/'build'),'--specpath',str(ROOT/'build'),'--paths',str(ROOT)]
if sys.platform=='win32':args+=['--onefile']
elif sys.platform=='darwin':args+=['--onedir','--osx-bundle-identifier','com.shili.wechat-exporter']
else:raise SystemExit('Build on Windows or macOS.')
subprocess.run(args+[str(ROOT/'exporter.py')],check=True,cwd=ROOT)
if sys.platform=='darwin':
    app=DIST/(name+'.app'); target=DIST/(name+'-macos-'+platform.machine()+'.dmg')
    if target.exists():target.unlink()
    subprocess.run(['hdiutil','create','-volname','Shili WeChat Exporter','-srcfolder',str(app),'-ov','-format','UDZO',str(target)],check=True)
