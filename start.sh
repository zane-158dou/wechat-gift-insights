#!/bin/sh
cd -- "$(dirname -- "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  printf '%s\n' '请先安装包含 npm 的 Node.js 22 或更新版本，再重新启动。'
  exit 1
fi
exec node ./scripts/start-local.mjs "$@"
