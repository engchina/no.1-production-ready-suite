#!/usr/bin/env bash
set -euo pipefail
version="$(sed -n '/^name = "mypy"$/{n;s/^version = "\(.*\)"$/\1/p;}' rag/backend/uv.lock)"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
exec uv run --no-project --python 3.12 --with "mypy==${version}" python -u -m scripts.mypy_changes "$@"
