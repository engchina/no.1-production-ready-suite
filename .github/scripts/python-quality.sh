#!/usr/bin/env bash
# プロジェクトの依存一式を取得せず、CI のサービス検査と同じ Ruff だけを使う。
set -euo pipefail
version="$(sed -n '/^name = "ruff"$/{n;s/^version = "\(.*\)"$/\1/p;}' rag/backend/uv.lock)"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
if [[ "${1:-}" = --test ]]; then
  set -- -m unittest discover -s scripts/tests -p test_python_quality.py -v
else
  set -- scripts/python_quality.py "$@"
fi
exec uv run --no-project --python 3.12 --with "ruff==${version}" python "$@"
