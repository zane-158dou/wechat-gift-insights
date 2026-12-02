#!/usr/bin/env bash
# Run with bash from a native macOS checkout. Keep the loose .app out of release/.
set -euxo pipefail
cd "$(dirname "$0")/.."
arch=${EXPECTED_ARCH:-$(uname -m)}
case "$arch" in arm64|x86_64) ;; *) exit 2 ;; esac
[[ $(uname -s) == Darwin && $(uname -m) == "$arch" ]]
name=ShiliWeChatExporter
base="$name-beta-macos-$arch"
out="$PWD/release"
mkdir -p "$out"
tmp=$(mktemp -d)
mounted=0
cleanup() {
    if [[ $mounted == 1 ]]; then hdiutil detach "$tmp/mounted" || return 1; fi
    rm -rf "$tmp"
}
trap cleanup EXIT
EXPECTED_ARCH="$arch" python packaging/build.py
mkdir "$tmp/stage" "$tmp/mounted" "$tmp/unzipped"
ditto "dist/$name.app" "$tmp/stage/$name.app"
ditto -c -k --sequesterRsrc --keepParent "$tmp/stage/$name.app" "$tmp/$base.app.zip"
ditto -x -k "$tmp/$base.app.zip" "$tmp/unzipped"
hdiutil create -volname "$name Beta" -srcfolder "$tmp/stage" -format UDZO "$tmp/$base.dmg"
hdiutil attach -readonly -nobrowse -mountpoint "$tmp/mounted" "$tmp/$base.dmg"
mounted=1
for source in mounted unzipped; do
    exe="$tmp/$source/$name.app/Contents/MacOS/$name"
    test -x "$exe"
    [[ $(lipo -archs "$exe") == "$arch" ]]
    # Enforce a real smoke test (including Tk initialization), but never wait for a GUI dialog.
    python - "$exe" "$tmp/$base-$source-self-test.json" "$arch" <<'PY'
import json, subprocess, sys
from pathlib import Path
exe, report, arch = sys.argv[1:]
subprocess.run([exe, '--self-test', report], check=True, timeout=120)
data = json.loads(Path(report).read_text(encoding='utf-8'))
expected = dict(status='pass', architecture=arch, frozen=True, messages=2,
                gui_pages=5, sha256_verified=True, replay_added=0)
if any(data.get(k) != v or type(data.get(k)) is not type(v) for k, v in expected.items()) or not data.get('tk_version'):
    raise SystemExit(f'Invalid packaged self-test: {data!r}')
PY
done
hdiutil detach "$tmp/mounted"
mounted=0
mv "$tmp/$base.dmg" "$tmp/$base.app.zip" "$tmp/$base-"*-self-test.json "$out/"
(cd "$out" && shasum -a 256 "$base.app.zip" "$base.dmg" > "$base-SHA256SUMS.txt" && shasum -a 256 -c "$base-SHA256SUMS.txt")
