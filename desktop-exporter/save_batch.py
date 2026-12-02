"""Copy a completed batch off the Tk thread; expose the destination only at commit."""
import ctypes
import json
import os
import sys
from pathlib import Path
import shutil
import tempfile

from exporter import ExportError, _check_cancel, sha256_file


def publish_new(source, dest):
    if os.name == 'nt':
        source.rename(dest)  # Windows rename refuses an existing destination.
        return
    libc = ctypes.CDLL(None, use_errno=True)
    if sys.platform == 'darwin' and hasattr(libc, 'renamex_np'):
        rc = libc.renamex_np(os.fsencode(source), os.fsencode(dest), 4)  # RENAME_EXCL
    elif sys.platform.startswith('linux') and hasattr(libc, 'renameat2'):
        rc = libc.renameat2(-100, os.fsencode(source), -100, os.fsencode(dest), 1)  # RENAME_NOREPLACE
    else:
        raise ExportError('此平台不支持安全的无覆盖目录发布。')
    if rc:
        err = ctypes.get_errno(); raise OSError(err, os.strerror(err), str(dest))


def verify_copy(copy, manifest, cancel):
    with (copy/'manifest.json').open(encoding='utf-8') as stream:
        if json.load(stream) != json.loads(json.dumps(manifest)):
            raise ExportError('暂存清单已变更，未保存。')
    expected = dict(manifest['outputs'])
    for item in manifest['shili_private_chat_files']:
        if item['status'] == 'ready': expected[item['file']] = {'sha256':item['sha256']}
    for name, info in expected.items():
        path = copy/name
        if ('bytes' in info and path.stat().st_size != info['bytes']) or sha256_file(path, cancel) != info['sha256']:
            raise ExportError(f'暂存输出校验失败：{name}。未保存。')


def save_batch(source, parent, cancel=None, *, manifest=None):
    source, parent = Path(source).resolve(), Path(parent).resolve(strict=True)
    dest = parent / source.name
    if parent.is_relative_to(source) or dest.exists():
        raise ExportError('保存位置在源目录内或已有同名文件夹。')
    _check_cancel(cancel)
    with tempfile.TemporaryDirectory(prefix='.shili-save-', dir=parent) as staging:
        copy = Path(staging) / 'batch'

        def copy_file(src, dst):
            with open(src, 'rb') as inp, open(dst, 'xb') as out:
                while True:
                    _check_cancel(cancel)
                    block = inp.read(1024 * 1024)
                    if not block:
                        break
                    out.write(block)
            return dst

        shutil.copytree(source, copy, copy_function=copy_file)
        if manifest is not None: verify_copy(copy, manifest, cancel)
        _check_cancel(cancel)
        if dest.exists():
            raise ExportError('保存位置已出现同名文件夹，请选择其他目录。')
        publish_new(copy, dest)
    return dest
