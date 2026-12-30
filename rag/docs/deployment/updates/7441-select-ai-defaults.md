# 既存環境の更新手順（#7441 Select AI の既定リージョンと既定モデルを 1 か所にまとめる）

NL2SQL の「Select AI 既定リージョン」の欄と、変数 `NL2SQL_SELECT_AI_REGION`・`NL2SQL_SELECT_AI_MODEL` を消した。業務プロファイルの既定は、Region が `us-chicago-1`、LLM Model が `xai.grok-4.7`。migration は無く、保存済みの業務プロファイルの値は変わらない。

## 更新

1. [共通の更新手順](../../deployment.md) に従って更新する（`suite-update.sh`）。
2. `nl2sql/backend/.env` に `NL2SQL_SELECT_AI_REGION`・`NL2SQL_SELECT_AI_MODEL` があれば消す（読まれない。残すと `python -m app.cli.config_audit` が知らないキーとして失敗する）。
3. Region か LLM Model を空のまま保存した業務プロファイルがあれば、画面で開き、値を確かめて保存する。新しい既定は、Oracle へ反映し直した時から使われる。反映し直すまでは、前に作った AI profile のまま動く。大阪（`ap-osaka-1`）を使い続けるときは「Region」で選ぶ。

## 確認

- 「運用設定 › Select AI Credential」に「Select AI 既定リージョン」の欄が無い。
- 業務プロファイルの新規作成で、Region が `us-chicago-1`、LLM Model が `xai.grok-4.7` で始まる。

## 戻し方

前の版へそのまま戻せる。消した 2 つの変数は、前の版の既定（`us-chicago-1` と空）で動く。
