# 既存環境の更新手順（#499 既定のモデルの変数名）

#499 で既定のモデルを「既定のテキストモデル」と「既定の Vision モデル」の 2 つに分け（#566 で 2 つとも必須にした）、
共通 `.env` の `PLATFORM_OCI_ENTERPRISE_AI_DEFAULT_MODEL` / `_LLM_MODEL` / `_VLM_MODEL` を
`PLATFORM_OCI_ENTERPRISE_AI_DEFAULT_TEXT_MODEL` / `PLATFORM_OCI_ENTERPRISE_AI_DEFAULT_VISION_MODEL` に改名した（旧名は読まない）。
`platform/.env` に既定のモデルを書いている環境は、backend と worker を止めてから
`platform/scripts/migrate_model_env_names.py`（確認 → `--apply`）で書き換え、起動し直す。OCI の parser は、backend が書き直す実行用の env を読むよう「サービス管理」画面から再起動する。旧名と新名の対応、`model-settings.json` の
扱い（旧 key は読み込み時に移す）は [platform/README.md の「既存環境の更新手順（#499）」](../../../../platform/README.md#既存環境の更新手順499-既定のモデルの変数名)を参照。
