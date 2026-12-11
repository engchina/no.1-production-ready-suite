---
title: "no.1-sql-assist 旧版機能吸収メモ"
version: 1.1.0
status: approved
owner: nl2sql
created: 2026-06-22
updated: 2026-12-07
---

# no.1-sql-assist 旧版機能吸収メモ

## 追加された管理 API

主要な旧版吸収 API は `/api/nl2sql` 配下に集約する。

- `POST /classifier/training-data/import`: CSV/XLSX の `CATEGORY,TEXT` または `CATEGORY,QUESTION` を取り込む。
- `POST /classifier/train`: 取り込み済みデータを OCI GenAI embedding 1536 次元に変換し、LogisticRegression を学習する。
- `POST /classifier/predict`: 学習済み分類器で profile category を予測する。
- `GET /classifier`: training data と classifier artifact の状態を確認する。
- `POST /classifier/model/import`: JSON の artifact（`.json`）で唯一の classifier model を置き換える。pickle / joblib の artifact は安全上の理由で受け付けない（422）。旧 `/classifier/models/import` は互換 alias として `activate=true` の場合だけ受理する。
- `POST /rewrite`: glossary(用語・同義語)の置換だけを決定論で行う。**LLM による自由な書き換えはしない**(件数・抽出条件など質問の意味を変える追加を裏で行わないため)。`use_glossary=false` は無変換、`extra_prompt` は未使用(client 互換のため field のみ存置)。
- `GET /select-ai/db-profiles`: Oracle DBMS_CLOUD_AI profile 一覧を表示する。
- `POST /select-ai/db-profiles/{profile_name}/drop`: profile 名と確認語を指定して drop を実行する。
- `POST /select-ai-agent/run-team`: Select AI Agent team を実行する。
- `POST /comments/suggest`, `POST /comments/apply`: COMMENT ON 候補生成と確認後の実行。
- `POST /annotations/generate`, `POST /annotations/apply`: Oracle annotations 候補生成と確認後の実行。
- `POST /synthetic-data/generate`: DBMS_CLOUD_AI synthetic data の生成の旧 endpoint（deprecated）。今の受付と同じ永続の記録（run）を作って 202 を返し、状態は応答の `engine_meta.status_url`（`GET /synthetic-data/runs/{run_id}`）で確かめる。今の API（`/synthetic-data/runs` の受付・確認・適用・破棄）は [synthetic-data-generation.md](./synthetic-data-generation.md)「API」。

LLM/VLM は OCI Enterprise AI のみ、embedding は OCI GenAI のみ、永続 state と SQL/DB 操作は Oracle に集約する。外部 LLM provider や外部 vector DB は使わない。

Classifier model は `classifier_artifact` 1 件のみを保存する。学習または artifact import が成功すると
現在の model を置き換え、model registry・version 切替・個別削除 API は提供しない。旧 snapshot に
`classifier_model_registry` が残っていても active な `classifier_artifact` だけを引き継ぎ、履歴 version は
次回保存時に破棄する（`backend/tests/test_database_persistence.py` の
`test_legacy_classifier_registry_migration_keeps_only_the_active_model`・
`test_legacy_classifier_registry_does_not_reactivate_an_archived_model` が確かめる）。

## 今の画面との対応

旧版から取り込んだ機能は、今のサイドナビ（`frontend/src/components/layout/nav-config.ts`）の次の画面で使う。画面を持たない API は、API と手動の結合確認の CLI（下の「Live Smoke」）からだけ使う。

| 旧版の機能 | 今の画面 | 画面が呼ぶ API |
|---|---|---|
| 質問の分類器（学習データの取込・編集・学習・予測・状態） | 改善・運用 › 質問分類モデル管理（`/question-classifier-models`） | `/classifier`・`/classifier/training-data*`・`/classifier/training-candidates`・`/classifier/train`・`/classifier/predict` |
| フィードバックの一覧・レビュー・削除・設定、Select AI のフィードバックとベクトルの索引 | 改善・運用 › フィードバック管理（`/feedback-management`） | `/feedback`・`/feedback/{history_id}`・`/feedback/admin-review`・`/feedback-config`・`/select-ai/feedback`・`/select-ai/feedback/delete`・`/select-ai/feedback/vector-index`・`GET /select-ai/db-profiles` |
| 用語・同義語を使うかの切替 | AI 活用 › SQL 生成（`/query`）の実行オプション「用語・同義語を使う」 | `/rewrite`（`use_glossary`） |
| SQL の逆生成（SQL から論理構造と質問を作り、質問から SQL を作り直す） | AI 活用 › SQL から質問を生成（`/sql-to-question`） | `/reverse/deep`・`/reverse/sql`・`/reverse/question-sql`（[sql-structure-roundtrip.md](./sql-structure-roundtrip.md)） |
| Select AI の DB profile の一覧と Oracle への反映 | 改善・運用 › 業務プロファイル（`/profiles`） | `GET /select-ai/db-profiles`・`/select-ai/db-profiles/refresh-jobs`・`/select-ai/db-profile-refresh-jobs/{job_id}`・`/profiles/{profile_id}/oracle-sync-jobs`・`/oracle-sync-jobs/{job_id}` |
| Excel / CSV の取込と出力 | データ準備 › テーブルの管理（`/table-management`）・ビューの管理（`/view-management`）・データの管理（`/data-management`） | `/db-admin/import-tabular`・`/db-admin/tables/{table_name}/export.xlsx`（テーブルの管理）、`/db-admin/views/{view_name}/export.xlsx`（ビューの管理）、`/db-admin/upload-csv`・`/db-admin/preview-data/export.xlsx`（データの管理） |
| COMMENT ON・annotations の SQL の生成と実行 | データ準備 › コメント管理（`/comment-management`）・アノテーション管理（`/annotation-management`） | `/metadata-samples`・`/comments/generate-sql`・`/annotations/generate-sql`、実行は `/db-admin/statements` |
| DBMS_CLOUD_AI の合成データの生成 | データ準備 › データの管理（`/data-management`） | `GET /select-ai/db-profiles`・`/select-ai/db-profiles/{profile_name}`・`/select-ai/db-profiles/refresh-jobs`・`/select-ai/db-profile-refresh-jobs/{job_id}`（生成に使う profile の選択と一覧の更新）、`/synthetic-data/runs*`・`/synthetic-data/results`（[synthetic-data-generation.md](./synthetic-data-generation.md)） |

「画面が呼ぶ API」は、`nl2sql/frontend/src` の呼び出し（`git grep '/api/nl2sql/'`）で確かめたもの（route があるだけの API は入れない。2026-12-07、#6157）。

画面から呼ばない API（API と CLI だけ。frontend の呼び出しは 0 件）: `/classifier/model/import`・`/classifier/models/import`、`/select-ai/db-profiles/{profile_name}/drop`、`/select-ai-agent/run-team`、`/comments/suggest`・`/comments/apply`、`/annotations/generate`・`/annotations/apply`、`/synthetic-data/generate`、決定論の解析・逆生成の `/analyze`・`/reverse`。

DB を変更する画面の操作は、通常の SQL の生成と実行の導線から分け、実行確認語（`ADMIN_EXECUTE`。対象の名前の確認を求める操作は対象の名前）の入力を求める（共有の `ExecutionConfirmationField`）。

## 環境変数

最小構成:

```bash
NL2SQL_RUNTIME_MODE=oracle
NL2SQL_PERSISTENCE_MODE=oracle
PLATFORM_ORACLE_USER=...
PLATFORM_ORACLE_PASSWORD=...
PLATFORM_ORACLE_DSN=...
```

Enterprise AI:

```bash
PLATFORM_OCI_ENTERPRISE_AI_ENDPOINT=...
PLATFORM_OCI_ENTERPRISE_AI_API_KEY=...
PLATFORM_OCI_ENTERPRISE_AI_DEFAULT_TEXT_MODEL=...
```

OCI GenAI embedding:

```bash
PLATFORM_OCI_REGION=...
PLATFORM_OCI_COMPARTMENT_ID=...
PLATFORM_OCI_GENAI_EMBEDDING_REGION=ap-osaka-1
PLATFORM_OCI_GENAI_EMBED_MODEL_ID=...
NL2SQL_FEEDBACK_EMBEDDING_ENABLED=true
```

Select AI:

```bash
NL2SQL_SELECT_AI_CREDENTIAL_NAME=...
NL2SQL_SELECT_AI_MODEL=...
```

## Live Smoke

旧版吸収の本番 smoke は backend から実行する。destructive DB 操作は明示実行フラグが無い場合はスキップする。

```bash
cd backend
uv run python scripts/nl2sql_manual_integration.py \
  --check-legacy-absorption \
  --require-oracle \
  --require-oracle-persistence \
  --require-feedback-embedding \
  --require-classifier-oracle-state \
  --engines select_ai_agent,select_ai \
  --allowed-table YOUR_TABLE \
  --question "YOUR_QUESTION" \
  --json-report reports/nl2sql-legacy-absorption.json
```

実行を伴う個別オプション:

- `--execute-db-profile-drop --db-profile-drop-name <DISPOSABLE_PROFILE>`: 指定した DB profile を drop する。実行時は profile 名の明示が必須。
- `--execute-comments`: COMMENT ON を実行する。
- `--execute-annotations`: `ALTER ... ANNOTATIONS` を実行する。
- `--execute-synthetic-data`: `DBMS_CLOUD_AI.GENERATE_SYNTHETIC_DATA` を実行する。
- `--execute-feedback-index`: feedback vector index rebuild を実行する。

Destructive smoke の table mutation (`--execute-comments`, `--execute-annotations`,
`--execute-synthetic-data`) は `--allowed-table NL2SQL_<DISPOSABLE_TABLE>` が必須。
COMMENT / ANNOTATION 候補も allowed table に絞るため、既存業務表を誤更新しない。
Synthetic data は Oracle 環境差異に合わせ、function 型の operation id 返却と
procedure 型 signature の両方をサポートする。

## 危険操作ポリシー

- destructive/live DB 操作はすべて確認後に直接実行し、事前実行モードは提供しない。
- CLI では `--execute-*` または `--confirm-cleanup` が無い限り対象ステップをスキップし、DB 変更を行わない。
- DB profile drop の実行は `--db-profile-drop-name` で disposable profile を明示した場合のみ許可する。
- table mutation の実行は `NL2SQL_` prefix の disposable allowed table に限定する。
- 画面では、実行確認語が一致するまで実行のボタンを押せない（上の「今の画面との対応」）。
- API の応答は `executed`、`status`、`runtime`、`warning`、対象 asset/table/object を返す。

### Select AI の文字列比較（#6415・#6418）

Oracle の `case_sensitive_values` は、省略すると `false` になり、文字列を大文字・小文字の違いを無視して比較するようモデルに指示する。製品が作成・同期する Oracle プロファイルでは `true` を指定する。通常の Select AI では生成と Show Prompt の呼び出しにも同じ値を渡す。Oracle 側で個別に設定した値は、呼び出し自体では書き換えない。次の管理操作による同期では製品の値を使う。

通常の Select AI と Select AI Agent は、指定した名称で対象を特定するときは値全体を照合する。包含・前方一致・後方一致を求める質問や業務プロファイルでは、指定された範囲で照合する。通常の生成と Show Prompt はこの基準を呼び出し属性で渡す。

Select AI Agent の既存の SHOWSQL ツールは保存済みの Oracle プロファイルを使うため、質問には、値の一致は格納値のまま比較し、質問や業務プロファイルで大文字・小文字を区別しない照合が求められていればその指定に従うという指示を添える。生成済み SQL を文字列置換せず、Oracle が返した SQL は通常の検証・実行経路で扱う。[Oracle DBMS_CLOUD_AI プロファイル属性](https://docs.oracle.com/en/cloud/paas/autonomous-database/serverless/adbsb/dbms-cloud-ai-package.html)
