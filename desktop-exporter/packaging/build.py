"""Freeze on the target OS; release wrappers package the native output."""
import os
import platform
import struct
import subprocess
import sys
from pathlib import Path

from runtime_notices import collect, verify_bundle

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / 'dist'
NAME = 'ShiliWeChatExporter'


def build():
    machine = platform.machine().lower()
    if sys.platform == 'win32' and machine in ('amd64', 'x86_64'):
        arch = 'x64'
        options = ['--onefile']
    elif sys.platform == 'darwin' and machine in ('arm64', 'x86_64'):
        arch = machine
        if subprocess.check_output(['sysctl', '-in', 'sysctl.proc_translated'], text=True).strip() == '1':
            raise SystemExit('Refusing a Rosetta-translated build')
        options = ['--onedir', '--target-arch', arch, '--osx-bundle-identifier', 'com.shili.wechat-exporter']
    else:
        raise SystemExit(f'Unsupported build host: {sys.platform}/{machine}')
    expected = os.environ.get('EXPECTED_ARCH', arch)
    if struct.calcsize('P') != 8 or arch != expected:
        raise SystemExit(f'Wrong build interpreter: expected 64-bit {expected}, found {platform.platform()} / {arch}')

    notices = collect(ROOT / 'release')  # Already uploaded by CI's release/*.txt rule.
    subprocess.run([sys.executable, '-m', 'PyInstaller', '--noconfirm', '--clean', '--name', NAME,
                    '--windowed', '--distpath', str(DIST), '--workpath', str(ROOT / 'build'),
                    '--specpath', str(ROOT / 'build'), '--paths', str(ROOT), *options,
                    '--add-data', f'{notices}{os.pathsep}.',
                    str(ROOT / 'exporter.py')], check=True, cwd=ROOT)
    if sys.platform == 'win32':
        with (DIST / (NAME + '.exe')).open('rb') as binary:
            binary.seek(0x3c)
            binary.seek(int.from_bytes(binary.read(4), 'little'))
            if binary.read(6) != b'PE\0\0\x64\x86':
                raise SystemExit('Expected AMD64 PE executable')
    else:
        binary = DIST / (NAME + '.app') / 'Contents/MacOS' / NAME
        if subprocess.check_output(['lipo', '-archs', binary], text=True).strip() != arch:
            raise SystemExit(f'Expected a thin {arch} app executable')
    verify_bundle(DIST, NAME, notices, sys.platform)


if __name__ == '__main__':
    build()
