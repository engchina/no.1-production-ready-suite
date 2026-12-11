#!/bin/bash
# Python のライブラリーを job の一時領域だけに置く。
set -euo pipefail
umask 077
if python3 -c 'import oracledb, oci' 2>/dev/null; then
  exec python3 paf/manage.py "$1"
fi
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
python3 -m venv "$work/env"
"$work/env/bin/pip" --disable-pip-version-check -q install 'oci==2.157.0' 'oracledb==3.3.0'
"$work/env/bin/python" paf/manage.py "$1"
