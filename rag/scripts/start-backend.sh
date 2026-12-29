#!/usr/bin/env bash
# バックエンド(FastAPI / Uvicorn)を開発モードで起動する。
# - 依存は uv sync で解決する(外部 parser は services/parsers/<name> の独立サービスで動くため、
#   backend には docling/unstructured 等の重い parser 依存を入れない)。
# - 共通の .env（platform/.env）に PLATFORM_ENVIRONMENT が無いと、実行環境は staging になる（認証あり・
#   Secure Cookie が必要）。ローカルの開発では PLATFORM_ENVIRONMENT=local を指定する。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
BACKEND_DIR="${ROOT_DIR}/backend"

HOST="${HOST:-0.0.0.0}"
PORT="${PORT:-8000}"

# 一括起動は依存準備を先に完了し、HTTP の待機時間に含めない。
mode="${1:-start}"
case "${mode}" in
  start|--prepare-only|--no-sync) ;;
  *) echo "使い方: $0 [--prepare-only|--no-sync]" >&2; exit 2 ;;
esac

if ! command -v uv >/dev/null 2>&1; then
  echo "[backend] uv が見つかりません。https://docs.astral.sh/uv/ を参照してインストールしてください。" >&2
  exit 1
fi

# 止める対象: 同じポートの listener と、この backend の uvicorn の親子（接続側の client は含めない）。
# worker の起動に失敗した --reload の親は、待ち受けないままポートを確保して残り、listener としては
# 見つからない。残すと server が二重になり、要求に応答しなくなる（#7406）。
backend_pids() {
  local port="$1" pid
  lsof -nP -t -a -iTCP:"${port}" -sTCP:LISTEN 2>/dev/null || true
  for pid in $(pgrep -f "^([^ ]*/)?(uv|python[0-9.]*) .*uvicorn app\.main:app .*--port ${port}( |\$)" || true); do
    if [ "/proc/${pid}/cwd" -ef "${BACKEND_DIR}" ]; then
      echo "${pid}"
      pgrep -P "${pid}" || true
    fi
  done
}

kill_port() {
  local port="$1" pids waited=0
  pids="$(backend_pids "${port}" | sort -un)"
  [ -n "${pids}" ] || return 0
  echo "[backend] ポート ${port} を使用中のプロセスを停止します (PID: ${pids//$'\n'/ })..."
  kill ${pids} 2>/dev/null || true
  # 終わる前に起動すると、古い worker が保存先やポートを持ったままになる。最大 10 秒待つ
  # （Z は終了済みで、親の回収を待つだけの process）。
  while [ "${waited}" -lt 50 ] && ps -o stat= -p "${pids//$'\n'/,}" | grep -qv '^Z'; do
    sleep 0.2
    waited=$((waited + 1))
  done
  if [ "${waited}" -ge 50 ]; then
    echo "[backend] 強制停止します (kill -9)..."
    kill -9 ${pids} 2>/dev/null || true
  fi
}

cd "${BACKEND_DIR}"

if [ "${mode}" != "--no-sync" ]; then
  echo "[backend] 依存を解決します (uv sync)..."
  uv sync
fi
if [ "${mode}" = "--prepare-only" ]; then
  exit 0
fi

kill_port "${PORT}"

# 環境のプロキシ（OCI のための HTTP_PROXY 等）を、同じマシンのサービス・MCP への呼び出しに使わない
# （#852）。backend のコードも内部の宛先ではプロキシを外す（pr_backend_core.internal_http）。
# ここは多重の防御として、既存の値を残したまま NO_PROXY / no_proxy に loopback を足す。
add_loopback_no_proxy() {
  local result="$1" host
  for host in localhost 127.0.0.1 ::1; do
    case ",${result}," in
      *",${host},"*) ;;
      *) result="${result:+${result},}${host}" ;;
    esac
  done
  printf '%s' "${result}"
}
NO_PROXY="$(add_loopback_no_proxy "${NO_PROXY:-${no_proxy:-}}")"
no_proxy="$(add_loopback_no_proxy "${no_proxy:-${NO_PROXY}}")"
export NO_PROXY no_proxy

echo "[backend] http://${HOST}:${PORT} で起動します（稼働確認: /api/health）..."
exec uv run --no-sync uvicorn app.main:app --reload --host "${HOST}" --port "${PORT}"
