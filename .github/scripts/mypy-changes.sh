#!/usr/bin/env bash
set -euo pipefail
# 型を付けたテストのデコレータも解決する。比較元と変更後を同じ版で検査する。
locked_version() {
  local version
  version="$(sed -n '/^name = "'"$1"'"$/{n;s/^version = "\(.*\)"$/\1/p;}' rag/backend/uv.lock)"
  [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || return 1
  printf '%s' "$version"
}
mypy_version="$(locked_version mypy)"
pytest_version="$(locked_version pytest)"
exec uv run --no-project --python 3.12 --with "mypy==$mypy_version" --with "pytest==$pytest_version" \
  python -u -m scripts.mypy_changes "$@"
