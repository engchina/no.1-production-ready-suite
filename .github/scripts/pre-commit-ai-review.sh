#!/usr/bin/env bash
# commit する差分を AI に読ませ、指摘を表示する（#6139）。**commit は止めない**（常に 0 で終わる）。
#
# 指示は docs/agents/review-rules.md の「## Step 1」より下（merge の前の AI のレビューと同じ）。
# 次のときは何もしない: PR_PRECOMMIT_AI_REVIEW=0、claude の CLI が無い、stage した差分が無い、
# 差分が PR_PRECOMMIT_AI_REVIEW_MAX_LINES 行（既定 1500）を超える（大きい差分は merge の前のレビューで読む）。
# lock のファイルは読ませない。時間の上限は 180 秒で、失敗・時間切れでも commit は続ける。
# 差分は claude の CLI 経由で外へ送るので、送る前に gitleaks で stage した差分を確かめ、シークレットを見つけた・
# gitleaks が無いときは送らない（gitleaks の hook を飛ばして実行しても、同じ差分を送らない。#6143）。
set -uo pipefail

[ "${PR_PRECOMMIT_AI_REVIEW:-1}" != "0" ] || exit 0
if ! command -v claude >/dev/null 2>&1; then
  echo "ai-review: claude の CLI が無いので飛ばします"
  exit 0
fi

root="$(git rev-parse --show-toplevel)"
rules="${root}/docs/agents/review-rules.md"
[ -f "${rules}" ] || exit 0

diff="$(git diff --cached --no-color -- . ':(exclude)*.lock' ':(exclude)*package-lock.json')"
[ -n "${diff}" ] || exit 0
max="${PR_PRECOMMIT_AI_REVIEW_MAX_LINES:-1500}"
lines="$(wc -l <<<"${diff}")"
if [ "${lines}" -gt "${max}" ]; then
  echo "ai-review: 差分が ${lines} 行（上限 ${max}）なので飛ばします。merge の前の AI のレビューで読みます"
  exit 0
fi

if ! (cd "${root}" && gitleaks git --pre-commit --staged --redact --no-banner --config .gitleaks.toml) >/dev/null 2>&1; then
  echo "ai-review: gitleaks が通らない（シークレットの疑いか、gitleaks が無い）ので、差分を送りません"
  exit 0
fi

prompt="$(sed -n '/^## Step 1/,$p' "${rules}")"
echo "ai-review: stage した差分（${lines} 行）を読んでいます（止めるには PR_PRECOMMIT_AI_REVIEW=0）"
# レビュー中に別のリポジトリで動く検査が、呼び出し元の index を変更しないようにする。
while IFS= read -r name; do
  unset "$name"
done < <(git rev-parse --local-env-vars)
if ! printf '%s\n' "${diff}" | timeout 180 claude -p "${prompt}"; then
  echo "ai-review: 実行できませんでした（commit は続けます）"
fi
exit 0
