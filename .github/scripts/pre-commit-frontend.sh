#!/usr/bin/env bash
# pre-commit が未ステージの変更を退避した状態で実行する。
set -euo pipefail
root=$PWD
status=0
css=()
for path in "$@"; do
  if [[ "$path" == *.css ]]; then css+=("../$path"); fi
done
if (( ${#css[@]} )); then
  (cd platform && node_modules/.bin/stylelint --config stylelint.config.mjs --max-warnings 0 "${css[@]}") || status=1
fi
for dir in rag/frontend nl2sql/frontend agent/frontend platform/packages/ui platform/packages/system-settings; do
  files=()
  for path in "$@"; do
    if [[ "$path" == "$dir/"* && "$path" != *.css ]]; then files+=("./${path#"$dir"/}"); fi
  done
  if (( ${#files[@]} )); then
    (cd "$dir" && node "$root/platform/scripts/frontend-lint.mjs" "${files[@]}") || status=1
  fi
done
exit "$status"
