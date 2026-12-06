# 安全チェックの設定を 3 製品共通の platform/.env へ移す（#5061）

安全チェックの有効化は `platform/.env` の `PLATFORM_GUARDRAILS_INPUT_ENABLED` / `PLATFORM_GUARDRAILS_OUTPUT_ENABLED` になり、
`RAG_GUARDRAILS_*` は読まない。再配備（`sudo -n ./platform/deploy/suite-update.sh`）の `init_script.sh` がサービスの起動前に
`python -m app.rag.guardrail_settings_migration --env-file .env --platform-env-file <platform/.env>` を実行し、`backend/.env` の値を
`platform/.env` へ移して旧い行を消す（`platform/.env` に値があればそちらを残す）。手で更新する環境は同じコマンドを実行してから
backend を再起動する。`RAG_OCI_GUARDRAILS_*`（compartment・endpoint・閾値・timeout）は廃止し、compartment は `PLATFORM_OCI_COMPARTMENT_ID` を使う。
設定・障害時の扱いは [安全チェック](../../evaluation-observability-guardrails.md) を参照してください。
