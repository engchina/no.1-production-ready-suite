#!/usr/bin/env bash
# CI・手元で同じ構成の画面検査を流す。影響分析・開発サーバーの調査は通常の Playwright で行う。
set -euo pipefail

product=${1:-}
specs=(a11y.nightly.spec.ts)
pattern='SCREENS は|主操作は通知の置き場所|画像確認'
case "$product" in
  rag) specs+=(graph-search.spec.ts knowledge-base-graph.spec.ts) ;;
  nl2sql) specs+=(nl2sql-ontology-graph.spec.ts) ;;
  agent) ;;
  *) echo '対象製品（agent / rag / nl2sql）を指定してください。' >&2; exit 2 ;;
esac
if [[ $product != agent ]]; then
  pattern="図の画像比較|$pattern"
fi

cd "$(dirname "$0")/../../$product/frontend"
# #6890: dev のモジュール読み込み中断・別サーバーの再利用を避け、CI と同じビルドを検査する。
unset E2E_IMPACT_DIR PLAYWRIGHT_SKIP_WEB_SERVER PLAYWRIGHT_BASE_URL RAG_E2E_BASE_PATH
export CI=true PLAYWRIGHT_WEB_SERVER=preview
export E2E_NIGHTLY_ONLY=run E2E_MOBILE_SCOPE=all E2E_RETRIES=0
export PLAYWRIGHT_JSON_OUTPUT_FILE=test-results/layout-report.json
node_modules/.bin/playwright test "${specs[@]}" --grep "$pattern" \
  --update-snapshots=none --retries=0 --reporter=line,json
node ../../platform/scripts/check-layout-report.mjs "$product" "$PLAYWRIGHT_JSON_OUTPUT_FILE"
