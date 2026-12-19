#!/usr/bin/env bash
set -euo pipefail
# 製品の仮想環境を使い、ブラウザーと検査用サーバーをまとめて終了する。
case "$1" in agent|rag|nl2sql) ;; *) exit 2 ;; esac
export PYTHONPATH="$PWD/scripts"
exec "$1/backend/.venv/bin/python" -m http_integration.browser "$@"
