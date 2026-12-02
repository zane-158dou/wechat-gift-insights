"""Apply this source snapshot to a clean, pinned WeTrace checkout; never read chat data."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess


def restore(target):
    here = Path(__file__).resolve().parent
    manifest = json.loads((here / 'snapshot.json').read_text(encoding='utf-8'))
    root = target.resolve(strict=True)
    def git(*args):
        return subprocess.check_output(['git', '-C', str(root), *args], text=True).strip()
    if (Path(git('rev-parse', '--show-toplevel')).resolve() != root or
            git('rev-parse', 'HEAD') != manifest['wetrace_base'] or git('status', '--porcelain', '--untracked-files=all')):
        raise SystemExit('Requires a clean repository root checked out at ' + manifest['wetrace_base'])
    files = []
    for name, sha in manifest['sha256'].items():
        dest = root / name
        if any(x in ('..', '.git') for x in Path(name).parts) or dest.resolve() != dest or not dest.is_relative_to(root):
            raise SystemExit('Unexpected destination: ' + name)
        if dest.exists() and not git('ls-files', '--', name):
            raise SystemExit('Refusing to replace a local file: ' + name)
        data = (here / 'overlay' / name).read_bytes()
        if hashlib.sha256(data).hexdigest() != sha:
            raise SystemExit('Source checksum mismatch: ' + name)
        files.append((dest, data))
    for dest, data in files:
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
    print(f'Restored {len(files)} source files at {root}.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('checkout', type=Path)
    restore(parser.parse_args().checkout)
