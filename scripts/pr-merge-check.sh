#!/usr/bin/env bash
# PR を main へ merge してよいかを判定する（merge はしない。merge は `gh pr merge <PR> --merge` で明示的に行う）。
#
# 使い方（リポジトリの中で）:
#   scripts/pr-merge-check.sh <PR>             # PR の最新 commit の CI を待ってから判定する
#   scripts/pr-merge-check.sh --update <PR>    # needs-update-branch なら `gh pr update-branch` も行う
#   scripts/pr-merge-check.sh --no-wait <PR>   # CI を待たない（実行中なら ci-pending）
#
# 判定（標準出力の 1 行目と終了コード）:
#   ready-to-merge        0  CI OK が成功し、CI の開始後の main の変更が PR と重ならない（変わっていないときを含む）
#   ci-failed             1  CI の run が成功しなかった、または CI OK が成功ではない
#   needs-update-branch   3  CI の開始後の main の変更が PR と重なる。main を取り込んで CI をやり直す
#   ci-pending            4  --no-wait で、CI がまだ終わっていない（または run がまだ無い）
#   needs-impact-label    5  影響度の label（impact:low / impact:medium / impact:high）がちょうど 1 つ付いていない
#   needs-ai-review       6  影響度が MEDIUM 以上なのに、PR 本文の「## AI レビュー」に記録が無い
#   needs-human-approval  7  影響度が HIGH で CI は通ったが、利用者の承認の label（human-approved）が無い、
#                            または label を付けた後に commit が足されている
#   needs-decision-check  8  決定を確かめるテスト（決定の guards）を変えたのに本文がその決定の id に触れていない、
#                            または決定のファイルを変えたのに impact:high が無い
#   (エラー)              2  使い方の誤り・PR が OPEN でない・待ちの時間切れ
#
# 影響度・レビューの段階・決定の正本の基準は docs/agents/change-control.md（#6139）。label・本文・決定の検査は CI を
# 待つ前に行い、利用者の承認だけは CI が通った後に確かめる（承認を求める前に CI の結果が要るため）。
# 決定の正本は origin/main の docs/decisions/ と <製品>/docs/decisions/ の D-<番号>-*.md で、先頭の guards: の
# 一覧がその決定を確かめるテストのファイル。
#
# 「重なる」（AGENTS.md「main の取り込み」。#1581）: CI の開始の時点の main（ci_base）から origin/main までに
# 変わったファイルと、PR の変更（merge-base..PR の head）を比べ、次のどちらかなら重なるとする。
#   (a) 同じファイルが両方で変わっている。
#   (b) main で全体に効くファイル（下の GLOBAL_PATTERNS）が変わっている。
# それ以外の main の変更は、merge の後の main の push の CI（失敗すれば ci-failure の Issue）で確かめる。
# 「CI の開始」は PR の最新 commit の CI の run の createdAt で、その時点の main（first-parent）を ci_base とする。
#
# 環境変数: PR_MERGE_CHECK_INTERVAL（待ちの間隔の秒。既定 30）、PR_MERGE_CHECK_TIMEOUT（待ちの上限の秒。既定 5400）、
#           PR_MERGE_CHECK_REPO_DIR（git を実行するディレクトリ。既定はこのリポジトリ）。
set -euo pipefail

# main で変わると、PR が触らないファイルでも PR の CI の結果が変わりうるファイル（bash の [[ == ]] のパターン。
# `*` は `/` もまたぐ）。ここに当たる変更が main にあれば、PR の変更と重ならなくても取り込んでやり直す。
GLOBAL_PATTERNS=(
  # 依存の解決（npm / uv / Python の版）。依存や lock が変わると、build・型・テストの前提が変わる。
  # platform/packages/*/package.json（共有 UI などの依存と exports）も "*/package.json" に含まれる。
  "package.json" "*/package.json"
  "package-lock.json" "*/package-lock.json"
  "uv.lock" "*/uv.lock"
  "pyproject.toml" "*/pyproject.toml"
  ".python-version" "*/.python-version"
  # CI の定義そのもの。job の選び方・手順・共有の action が変わると、PR の CI の検査の範囲が変わる。
  ".github/workflows/*"
  ".github/actions/*"
  # frontend の build・型・テストの設定。製品のすべてのファイルの検査に効く。
  "*/playwright.config.*"
  "*/vite.config.*"
  "*/vitest.config.*"
  "*/tsconfig*.json"
  # e2e の fixture・共通の helper。製品のすべての spec が読む。
  "rag/frontend/e2e/fixtures/*"
  "agent/frontend/e2e/fixtures/*"
  "nl2sql/frontend/tests/e2e/_helpers/*"
  # PR の e2e の spec の選び方（e2e-impact）。変わると、PR で流すべき spec の集合が変わる。
  "platform/scripts/e2e_impact.py"
  "platform/scripts/e2e-impact/*"
)

# 製品の下の依存のファイル（その製品のその部分だけに効く。#1634）。
PRODUCT_DEP_PATTERNS=(
  "rag/*/package.json" "rag/*/package-lock.json" "rag/*/uv.lock" "rag/*/pyproject.toml"
  "nl2sql/*/package.json" "nl2sql/*/package-lock.json" "nl2sql/*/uv.lock" "nl2sql/*/pyproject.toml"
  "agent/*/package.json" "agent/*/package-lock.json" "agent/*/uv.lock" "agent/*/pyproject.toml"
)

# is_global <path> <PR の変更の一覧>: 全体に効くなら 0。
# 製品の下の依存のファイル（例: agent/backend/uv.lock）は、PR がそのディレクトリの下を触るときだけ全体に効くとみなす
# （別の製品・別の backend の lock は、その PR の build・テストの前提を変えない。#1634）。
is_global() {
  local file="$1" touched="$2" pattern dir
  for pattern in "${PRODUCT_DEP_PATTERNS[@]}"; do
    # shellcheck disable=SC2053 # 右辺はパターンとして照合する。
    if [[ "${file}" == ${pattern} ]]; then
      dir="${file%/*}/"
      awk -v d="${dir}" 'index($0, d) == 1 { found = 1 } END { exit !found }' <<<"${touched}" && return 0
      return 1
    fi
  done
  for pattern in "${GLOBAL_PATTERNS[@]}"; do
    # shellcheck disable=SC2053 # 右辺はパターンとして照合する。
    [[ "${file}" == ${pattern} ]] && return 0
  done
  return 1
}

usage() {
  sed -n '2,9p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

wait_ci=1
update=0
pr=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --update) update=1 ;;
    --no-wait) wait_ci=0 ;;
    -h | --help) usage ;;
    -*)
      echo "不明なオプションです: $1" >&2
      usage
      ;;
    *)
      [ -z "${pr}" ] || usage
      pr="$1"
      ;;
  esac
  shift
done
[[ "${pr}" =~ ^[0-9]+$ ]] || usage

interval="${PR_MERGE_CHECK_INTERVAL:-30}"
timeout="${PR_MERGE_CHECK_TIMEOUT:-5400}"
repo_dir="${PR_MERGE_CHECK_REPO_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"

log() { echo "[pr-merge-check] $*" >&2; }

info="$(gh pr view "${pr}" --json state,headRefName,headRefOid -q '"\(.state) \(.headRefName) \(.headRefOid)"')"
read -r state branch head_sha <<<"${info}"
if [ "${state}" != "OPEN" ]; then
  log "PR #${pr} は ${state} です"
  echo "not-open"
  exit 2
fi
log "PR #${pr} ${branch} ${head_sha}"

# PR の変更（merge-base..PR の head）。head を取得できなければ、GitHub の PR の差分（同じ範囲）を使う。
# 決定の検査と main との重なりの判定の両方で使うので、1 回だけ求める。
touched=""
touched_ready=0
load_touched() {
  [ "${touched_ready}" = 1 ] && return 0
  if git -C "${repo_dir}" fetch -q origin "${head_sha}" 2>/dev/null; then
    touched="$(git -C "${repo_dir}" diff --no-renames --name-only "origin/main...${head_sha}")"
  else
    log "PR の head（${head_sha:0:12}）を取得できないため、gh pr diff の一覧で比べます"
    touched="$(gh pr diff "${pr}" --name-only)"
  fi
  touched_ready=1
}

# --- 影響度の label（#6139）。
labels="$(gh pr view "${pr}" --json labels -q '.labels[].name')"
impact="$(grep -E '^impact:(low|medium|high)$' <<<"${labels}" || true)"
if [ "$(sed '/^$/d' <<<"${impact}" | wc -l)" != 1 ]; then
  log "影響度の label（impact:low / impact:medium / impact:high）を 1 つだけ付けてください（今: ${impact//$'\n'/ }）"
  echo "needs-impact-label"
  exit 5
fi
impact="${impact#impact:}"
log "影響度: ${impact}"

body="$(gh pr view "${pr}" --json body -q .body)"

# --- AI のレビューの記録（MEDIUM 以上）。HTML のコメントと空行だけの節は記録が無いとみなす。
# レビューの前は節を空にするか「未実施」で始める決まりなので、「未実施」で始まる節も記録が無いとみなす
# （書式の決まり。文の意味は判定しない。#6168）。
if [ "${impact}" != "low" ]; then
  review="$(perl -0pe 's/<!--.*?-->//gs' <<<"${body}" |
    awk '/^## AI レビュー[[:space:]]*$/ { found = 1; next } /^## / { found = 0 } found')"
  first="$(grep -m1 '[^[:space:]]' <<<"${review}" || true)"
  # 行頭の Markdown の記号（箇条書き・引用・強調）は読み飛ばして比べる。
  not_yet='^[[:space:]>*+-]*未実施'
  if [ -z "${first}" ] || [[ "${first}" =~ ${not_yet} ]]; then
    log "影響度 ${impact} の PR は、本文の「## AI レビュー」に AI のレビューの結果を書いてください"
    echo "needs-ai-review"
    exit 6
  fi
fi

# --- 決定の正本。決定のファイルを変えるなら impact:high、決定の guards のファイルを変えるなら本文にその id。
git -C "${repo_dir}" fetch -q origin main
decisions="$(git -C "${repo_dir}" ls-tree -r --name-only origin/main |
  grep -E '(^|/)docs/decisions/D-[0-9]+[^/]*\.md$' || true)"
if [ -n "${decisions}" ]; then
  load_touched
  missing=""
  while IFS= read -r decision; do
    id="$(sed -E 's#.*/(D-[0-9]+)[^/]*$#\1#' <<<"${decision}")"
    if grep -qxF -- "${decision}" <<<"${touched}" && [ "${impact}" != "high" ]; then
      log "決定 ${id}（${decision}）を変える PR は impact:high にしてください"
      missing+="${id} "
      continue
    fi
    # 先頭の --- から --- までの guards: の下の「  - <path>」。
    guards="$(git -C "${repo_dir}" show "origin/main:${decision}" |
      awk 'NR == 1 && $0 == "---" { fm = 1; next } fm && $0 == "---" { exit }
           fm && /^guards:/ { g = 1; next } fm && g && /^[[:space:]]+-[[:space:]]+/ { sub(/^[[:space:]]+-[[:space:]]+/, ""); print; next }
           { g = 0 }')"
    [ -n "${guards}" ] || continue
    hit="$(comm -12 <(sort -u <<<"${guards}") <(sort -u <<<"${touched}") | sed '/^$/d')"
    # 語の境界は byte で見る（UTF-8 の locale では「D-7を保つ」の「を」が語の字になり、id を書いていても当たらない）。
    if [ -n "${hit}" ] && ! LC_ALL=C grep -qw -- "${id}" <<<"${body}"; then
      log "決定 ${id} を確かめるテスト（${hit//$'\n'/ }）を変えています。本文の「関連する決定」に ${id} と、保つか変えるかを書いてください"
      missing+="${id} "
    fi
  done <<<"${decisions}"
  if [ -n "${missing}" ]; then
    echo "needs-decision-check"
    exit 8
  fi
fi

# ready: CI と main との重なりの判定が済んだ後の最後の段。HIGH は利用者の承認の label を確かめる。
ready() {
  if [ "${impact}" = "high" ]; then
    if ! grep -qxF "human-approved" <<<"${labels}"; then
      log "影響度 high: CI は通りました。利用者の明示の承認の後に label human-approved を付けてください"
      echo "needs-human-approval"
      exit 7
    fi
    # 承認の label を付けた後に commit が足されていたら、承認は古い（時刻は ISO 8601 の UTC なので文字列で比べる）。
    approved_at="$(gh api "repos/{owner}/{repo}/issues/${pr}/events" --paginate \
      -q '.[] | select(.event == "labeled" and .label.name == "human-approved") | .created_at' | tail -1)"
    head_at="$(gh pr view "${pr}" --json commits -q '.commits[-1].committedDate')"
    if [ -z "${approved_at}" ] || [[ "${head_at}" > "${approved_at}" ]]; then
      log "影響度 high: 承認（${approved_at:-時刻が不明}）の後に commit（${head_at}）が足されています。label human-approved を外し、変えた点を利用者へ伝えて承認を取り直してください"
      echo "needs-human-approval"
      exit 7
    fi
  fi
  echo "ready-to-merge"
  exit 0
}

# PR の最新 commit の CI の run（push の直後はまだ無く、ブランチの最新の run が前の commit のことがある）。
find_run() {
  gh run list --workflow CI --branch "${branch}" --limit 20 \
    --json databaseId,headSha,createdAt,status,conclusion \
    -q ".[] | select(.headSha==\"${head_sha}\") | \"\(.databaseId) \(.createdAt) \(.status) \(.conclusion)\"" |
    head -1
}

deadline=$((SECONDS + timeout))
while :; do
  run="$(find_run)"
  run_status=""
  if [ -n "${run}" ]; then
    read -r run_id created_at run_status conclusion <<<"${run}"
    [ "${run_status}" = "completed" ] && break
  fi
  if [ "${wait_ci}" = 0 ]; then
    log "CI はまだ終わっていません（${run_status:-run がまだありません}）"
    echo "ci-pending"
    exit 4
  fi
  if [ "${SECONDS}" -ge "${deadline}" ]; then
    log "CI の待ちが ${timeout} 秒を超えました（${run_status:-run がまだありません}）"
    echo "timeout"
    exit 2
  fi
  sleep "${interval}"
done
log "CI の run ${run_id}（${created_at} 開始）: ${conclusion}"

ci_ok="$(gh pr view "${pr}" --json statusCheckRollup \
  -q '.statusCheckRollup[] | select(.name=="CI OK") | .conclusion' | sort -u | tr '\n' ' ')"
if [ "${conclusion}" != "success" ] || [ "${ci_ok}" != "SUCCESS " ]; then
  log "CI OK: ${ci_ok:-無し}"
  latest="$(gh pr view "${pr}" --json headRefOid -q .headRefOid)"
  if [ "${latest}" != "${head_sha}" ]; then
    log "待っている間に新しい commit（${latest:0:12}）が push されました。もう一度実行してください"
  fi
  echo "ci-failed"
  exit 1
fi

# CI を待つ間に main が進んでいることがあるので、重なりの判定の前に取り直す。
git -C "${repo_dir}" fetch -q origin main
ci_base="$(git -C "${repo_dir}" rev-list -1 --first-parent --before="${created_at}" origin/main)"
# rename は削除と追加に分け、旧名と新名の両方で比べる。
changed="$(git -C "${repo_dir}" diff --no-renames --name-only "${ci_base}..origin/main")"
if [ -z "${changed}" ]; then
  log "CI の開始後に main は変わっていません（${ci_base:0:12}..origin/main）"
  ready
fi

load_touched

same="$(comm -12 <(sort -u <<<"${changed}") <(sort -u <<<"${touched}") | sed '/^$/d')"
global=""
while IFS= read -r file; do
  if is_global "${file}" "${touched}"; then
    global+="${file}"$'\n'
  fi
done <<<"${changed}"
global="${global%$'\n'}"

count="$(wc -l <<<"${changed}")"
if [ -z "${same}" ] && [ -z "${global}" ]; then
  log "CI の開始後に main は変わったが重ならない（${count} ファイル。${ci_base:0:12}..origin/main）"
  ready
fi

log "CI の開始後の main の変更が PR と重なります（main の ${count} ファイル。${ci_base:0:12}..origin/main）"
if [ -n "${same}" ]; then
  log "PR と同じファイル:"
  head -20 <<<"${same}" | sed 's/^/  /' >&2
fi
if [ -n "${global}" ]; then
  log "全体に効くファイル:"
  head -20 <<<"${global}" | sed 's/^/  /' >&2
fi
if [ "${update}" = 1 ]; then
  gh pr update-branch "${pr}" >&2
  log "main を取り込みました。新しい commit の CI を待って、もう一度実行してください"
fi
echo "needs-update-branch"
exit 3
