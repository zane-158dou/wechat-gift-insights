# Windows 10/11 supply the Universal CRT as an OS component. Do not ship SDK
# redistributables accidentally collected from a runner's PATH. Keep VC runtime.
from pathlib import Path

project = Path(SPECPATH).parent
notices = project / 'release' / 'THIRD-PARTY-NOTICES.txt'
a = Analysis([str(project / 'exporter.py')], pathex=[str(project)], binaries=[],
             datas=[(str(notices), '.')], hiddenimports=[], hookspath=[],
             runtime_hooks=[], excludes=[], noarchive=False)

def supplied_by_windows(entry):
    leaf = Path(entry[0]).name.lower()
    return leaf == 'ucrtbase.dll' or (leaf.startswith(('api-ms-win-crt-', 'api-ms-win-core-')) and leaf.endswith('.dll'))

a.binaries = [item for item in a.binaries if not supplied_by_windows(item)]
pyz = PYZ(a.pure)
exe = EXE(pyz, a.scripts, a.binaries, a.datas, [], name='ShiliWeChatExporter',
          debug=False, bootloader_ignore_signals=False, strip=False, upx=False, console=False)
