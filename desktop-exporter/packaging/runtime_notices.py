"""Build-time only: resolve notices against the interpreter being frozen."""
import importlib.metadata as metadata
from pathlib import Path
import platform
import pyexpat
import re
import sqlite3
import ssl
import sys
import sysconfig
import tkinter
from urllib.request import urlopen
import zlib

NAME = 'THIRD-PARTY-NOTICES.txt'


def notice(paths, upstream=None):
    """Prefer the installed distribution's copy, never a neighbouring version."""
    for path in paths:
        if path.is_file():
            data = path.read_bytes()
            break
    else:
        if not upstream:
            raise RuntimeError('Required installed license file missing')
        url = 'https://raw.githubusercontent.com/' + upstream
        with urlopen(url, timeout=30) as response:
            data = response.read(2_000_001)
    if not data.strip() or len(data) > 2_000_000 or b'\x00' in data or data.lstrip().startswith(b'<'):
        raise ValueError('Invalid license text')
    return data.decode('utf-8-sig')


def runtime_sections():
    version = platform.python_version()
    base = Path(sys.base_prefix)
    stdlib = Path(sysconfig.get_path('stdlib'))
    yield 'CPython ' + version, notice([base/'LICENSE.txt', stdlib/'LICENSE.txt', base/'LICENSE'])
    # Source distributions also document licenses for code inside stdlib extensions.
    yield 'CPython third-party acknowledgements ' + version, notice([], f'python/cpython/v{version}/Doc/license.rst')
    root = tkinter.Tk()
    try:
        root.withdraw()
        for component, var in [('Tcl', 'tcl_library'), ('Tk', 'tk_library')]:
            ver = str(root.tk.call('package', 'provide', component))
            lib = Path(str(root.tk.call('set', var)))
            yield component + ' ' + ver, notice([lib/'license.terms'],
                f'tcltk/{component.lower()}/core-{ver.replace(".", "-")}/license.terms')
            for extra in sorted(lib.rglob('license.terms')):
                if extra.parent != lib:
                    yield f'{component} {extra.relative_to(lib).as_posix()}', notice([extra])
    finally:
        root.destroy()
    match = re.match(r'^OpenSSL (\d+\.\d+\.\d+[a-z]*)\b', ssl.OPENSSL_VERSION)
    if not match:
        raise RuntimeError('Unreviewed TLS runtime')
    ver = match[1]
    source = ('openssl-' + ver + '/LICENSE.txt' if int(ver.split('.')[0]) >= 3 else
              'OpenSSL_' + ver.replace('.', '_') + '/LICENSE')
    yield 'OpenSSL ' + ver, notice([], 'openssl/openssl/' + source)
    ver = zlib.ZLIB_RUNTIME_VERSION
    yield 'zlib ' + ver, notice([], f'madler/zlib/v{ver}/zlib.h').split('#ifndef ZLIB_H', 1)[0]
    ver = '.'.join(map(str, pyexpat.version_info))
    yield 'Expat ' + ver, notice([], f'libexpat/libexpat/R_{ver.replace(".", "_")}/expat/COPYING')
    yield 'SQLite ' + sqlite3.sqlite_version, 'Public domain dedication: https://sqlite.org/copyright.html'
    dist = metadata.distribution('pyinstaller')
    paths = [dist.locate_file(f) for f in dist.files or () if '.dist-info/' in str(f)
             and f.name.lower().startswith(('copying', 'license', 'notice'))]
    if not paths:
        raise RuntimeError('Missing PyInstaller distribution license / bootloader exception')
    for path in sorted(paths):
        yield f'PyInstaller {dist.version} / {path.name}', notice([path])


def collect(folder):
    # Resolve everything before opening the release file: partial notices must not ship.
    sections = ['Third-party notices — distribute this file with the matching binary.\n']
    for label, text in runtime_sections():
        sections.append(f'\n===== {label} =====\n{text}\n')
    folder.mkdir(parents=True, exist_ok=True)
    dest = folder / NAME
    dest.write_bytes(''.join(sections).encode('utf-8'))
    return dest


def verify_bundle(dist, product, notice_file, target):
    """Inspect actual output, not just arguments passed to the freezer."""
    if target == 'win32':
        from PyInstaller.archive.readers import CArchiveReader
        archive = CArchiveReader(str(dist / (product + '.exe')))
        embedded = archive.extract(NAME)
        names = archive.toc
    else:
        contents = dist / (product + '.app') / 'Contents'
        embedded = (contents / 'Resources' / NAME).read_bytes()
        names = (p.name for p in contents.rglob('*'))
    if embedded != notice_file.read_bytes():
        raise RuntimeError('Embedded notices differ from release sidecar')
    # Newly introduced standalone runtime libraries require a distribution review.
    known = r'(?:python\d+|vcruntime140(?:_1)?|lib(?:crypto|ssl)-[\d_-]+(?:-x64)?|libffi-\d+|sqlite3|t(?:cl|k)\d+t?|zlib1)\.dll|lib(?:crypto|ssl|tcl|tk|python)[\d.]+\.dylib'
    for name in names:
        leaf = name.replace('\\', '/').split('/')[-1].lower()
        if leaf.endswith(('.dll', '.dylib')) and not re.fullmatch(known, leaf):
            raise RuntimeError(f'Unreviewed bundled runtime: {leaf}')
        if leaf.startswith('libffi-') and b'libffi' not in embedded.lower():
            raise RuntimeError('Missing libffi notice from Python distribution')
        if leaf.startswith('vcruntime') and b'microsoft distributable code' not in embedded.lower():
            raise RuntimeError('Missing Microsoft runtime conditions from Python distribution')
