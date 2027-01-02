---
title: "Backend standard（RAG を正本）"
version: 3.2.0
status: approved
owner: platform
created: 2026-06-20
updated: 2027-01-01
---

# Backend standard（RAG を正本）

3 サービス（RAG / NL2SQL / Agent）の backend は同一スタックと同一プラットフォーム挙動を共有する。
正本は RAG backend。新サービスは技術選定をやり直さず、本標準と
[`packages/backend_core`](../packages/backend_core)（`production-ready-backend-core`）から派生する。

## 確定スタック

| 層 | 採用 |
|---|---|
| Language / PM | Python 3.12 / **uv** |
| Web | FastAPI（本番: Gunicorn + `uvicorn.workers.UvicornWorker` / 開発: `uvicorn --reload`） |
| Validation / Config | Pydantic v2 + pydantic-settings（`.env` + 任意 JSON 設定） |
| HTTP client | httpx |
| DB / Vector | Oracle AI Database + python-oracledb（Oracle AI Vector Search / Oracle Text）。対応バージョンは [terraform/README.md](../../terraform/README.md) |
| LLM・VLM | OCI Enterprise AI |
| Embedding・Rerank | OCI Generative AI（Cohere） |
| Observability | Prometheus metrics + JSON logging + request-id |
| Test / Lint / Type | pytest(+asyncio,cov) / Ruff（lint・整形。black は使わない）/ mypy strict |
| Security | Bandit + pip-audit + gitleaks |
| CI | GitHub Actions（`uv sync --locked`） |

> ⚠️ LLM/VLM = Enterprise AI、embedding/rerank = OCI GenAI、ベクトル DB = Oracle AI Database。
> 外部ベクトル DB・別 LLM provider は導入しない（各業務 repo のルールに従う）。

## 役割分担（backend_core ↔ 業務 repo）

| backend_core（共通） | 業務 repo（features/*） |
|---|---|
| app factory `create_app` / CORS / security | ドメイン API ルーター |
| `/api/health` `/api/ready` / `/metrics` | readiness の業務依存チェック追加 |
| JSON logging / request-id / trace | プロジェクト固有 DB schema |
| 例外 → `ApiResponse` 統一 / pagination | RAG: ingestion/chunking/retrieval/eval |
| `ApiResponse` / `Page` / `HealthData` envelope | NL2SQL: NL→SQL / SQL 検証・実行 |
| `BaseServiceSettings` | Agent: run orchestration / tool registry |

## 統一 API レイアウト

```
backend/
  app/
    main.py            # create_app で薄く構成
    settings.py        # BaseServiceSettings を継承
    readiness.py       # 依存設定チェック
    api/router.py      # 業務ルーター集約（/api 配下）
    features/<domain>/ # RAG / NL2SQL / Agent の業務
  tests/
  pyproject.toml
  uv.lock
  .env.example
```

Dockerfile は持たない（自前のコードは Docker イメージを作らない。#286 / #356）。本番は各製品の `init_script.sh` が
作る systemd の unit で、uv の venv（`uv sync --locked --no-dev`）の Gunicorn + UvicornWorker として動かす。

共通エンドポイント: `GET /api/health` `GET /api/ready` `GET /metrics`。
業務エンドポイントは `features/<domain>` 配下に置く。

FastAPI の API ドキュメント（Swagger UI `/docs`・ReDoc `/redoc`・`/openapi.json`）は、環境を問わず公開しない（#748）。
`create_app` は `docs_url` / `redoc_url` / `openapi_url` を `None` にする。`create_app` を使わずに `FastAPI(...)` を作るアプリ
（RAG の backend・parser / 前処理 / pipeline のサービス）も同じ 3 つを `None` で渡す。schema が要るテストは `app.openapi()` を使う。

### DB の状態 API（`GET /api/ready/database`、#325）

画面の DB ゲートが使う DB の状態は、3製品とも `pr_system_settings.database_status.build_database_status_router` で提供する（製品が独自に実装しない）。ログイン不要の公開 path にする（各製品の `PUBLIC_API_PATHS`）。

- 応答: `{status: ok|not_configured|unreachable|setup_required, check, detail, context_id, schema_status, adb_lifecycle_state}`。常に HTTP 200。`adb_lifecycle_state` は `unreachable` のときだけ入る（#820）。
- 判定の順: `short_circuit`（DB を使わない構成）→ システム設定画面と同じ `database_readiness`（`ok` 以外は `not_configured`。接続は試さない）→ 製品の `test_connection`（bounded。失敗は `unreachable`）→ 製品の `schema_probe`（準備状態の確認）→ `ok`。
- `schema_probe` の例外は、接続・pool のエラー（`pr_backend_core.oracle_errors.is_oracle_connection_error`。`DPY-4005`・`DPY-6xxx`・`DPY-4011`・`ORA-125xx` / `12170`・`ORA-03113` / `03114`・`ORA-01017` など。`raise ... from` の原因の連鎖も見る）なら `unreachable`、それ以外（辞書・DDL・権限など）だけを `setup_required`（`check=schema_check_failed`）にする（#820）。接続確認の後に pool が接続を返さないとき、「初期化が必要」と案内しない。製品の `schema_probe` が自分で例外を正規化するとき（NL2SQL の `migration_check_failed`）も同じ関数で分ける。
- `unreachable` のときは、ADB OCID（`PLATFORM_ORACLE_ADB_OCID`）があれば OCI の API で ADB のライフサイクル状態を取り（上限 5 秒、`adb_lifecycle`。失敗しても判定は変えない）、`adb_lifecycle_state` に入れる（#820）。画面は停止中・起動中・利用できない状態・起動済み（ネットワーク・接続情報の問題）を分けて案内する。
- `detail` は接続先・資格情報・Wallet の path を返さない（ORA / DPY / DPI のコードだけ）。`context_id` は接続先の値の SHA-256 で、生値は返さない。
- 製品が注入するもの: `test_connection`（接続 pool と接続処理は製品が持つ）、`extra_readiness`（システム設定画面の `build_database_router` と同じもの）、`schema_probe`（RAG の system schema、NL2SQL の incremental store）、`short_circuit`（NL2SQL の memory モード、Agent のローカル認証）、`context_fields`（NL2SQL は実行モード・保存モードも含める）。
- `ok` の結果だけを、接続先と資格情報の指紋（hash。生値は持たない）ごとに 30 秒サーバー側で cache する（`ok_cache_seconds`。#793）。設定の判定は毎回行い、`unreachable` / `setup_required` は cache しない。DB 設定の保存（`build_database_router`）とシステムテーブルの操作（`SystemSchemaManagerBase.initialize` / `delete_orphaned_rows`）で `clear_database_status_cache` が捨てる。テストは autouse の fixture で捨てる。
- 接続 pool の回復（#820）: DB の停止中に作った python-oracledb の pool は、DB の起動後も接続を作らず `DPY-4005`（pool の待ちの timeout）を返し続けることがある（プロセスを再起動するまで直らなかった）。`SharedOraclePool.acquire` は、判定 `recover_pool_error(pool, exc)` に従い、`DPY-4005` で貸し出し中の接続が上限に達していない（本当の枯渇ではない）なら pool を捨てて新しい pool で 1 回だけやり直し、やり直しも失敗したらその例外（本当の接続エラー）を返す。接続できない（`DPY-6005` など）ときは同じ要求の中ではやり直さず、pool だけを捨てて例外を返す（次の要求は新しい pool から）。本当の枯渇と SQL のエラーでは pool を捨てない。捨てた pool は別のスレッドで閉じる（`pool.close()` は試している接続が終わるまで戻らず、接続先が応答しないと `tcp_connect_timeout` の間止まる。手元で 16 秒を観測）。RAG の共有 pool（`app.clients.oracle` の `acquire_connection`）も同じ `SharedOraclePool` を使う（#7417）。NL2SQL の DeepSec の pool も `SharedOraclePool` を使う（#7417）。
- 接続の失敗の診断（#1744）: pool は接続の作成の失敗を背景のスレッドで握り、`acquire` には `DPY-4005` しか返さないことがある（ADB の停止・password の誤り・account lock・network・Wallet のどれでも同じ）。3 製品の system schema の CLI（`status` / `initialize` / `check` など）は、`pr_system_settings.system_schema` の `operation_failure_fields` / `deployment_check_error_summary` に接続引数の関数を渡し、`pr_backend_core.oracle_connect_diagnosis.diagnose_oracle_connect_failure` で理由と対処を日本語で出す（`code` は本当の ORA / DPY のコード、`cause` は分類、`hint` は理由と対処、`detail` は secret を伏せた本当の例外の文）。`DPY-4005` のときだけ、pool を使わずに 1 回だけ直接接続して（TNS の再試行を外し、`tcp_connect_timeout` を付ける。再試行しないので account lock を招かない）本当の例外から判定する。password・Wallet の password・DSN の資格情報は出さない。CLI（`configure_cli_logging`）では、python-oracledb の pool の背景のスレッドの例外（4.0.2〜26.0.1 の `_post_process_request` の `ValueError: list.remove(x)`）を、traceback ではなく 1 行の warning（`oracledb_background_thread_error`）にまとめる。
- 常駐の接続のつなぎ直し（#7416）: 新しい接続はまれに TCP の段階で止まり、待っても約 35 秒戻らないが、つなぎ直すとすぐつながる。3 製品の接続引数は `pr_backend_core.oracle_dsn.connect_kwargs_with_retry` で作り、TCP の上限（`PLATFORM_ORACLE_TCP_CONNECT_TIMEOUT_SECONDS`。既定 5 秒）で打ち切って 1 秒おきに 2 回つなぎ直す（最長 17 秒）。画面の接続テストは 1 回（最長 11 秒。全体の上限の 15 秒に収める）。再試行は python-oracledb の `retry_count` に任せ、製品で繰り返しを書かない（SQL は再送しない）。上限を延ばして直そうとしない（設定が長くても 8 秒までに抑える。合計が pool の空きを待つ 30 秒を超えると、DB に届かないことが混雑の `DPY-4005` に見える）。Agent の DB の状態確認は pool から借りるので、届かないときは 15 秒の上限で打ち切り、`DPY` のコードは出ない。Wallet の別名と記述子の TNS の再試行は、引数より優先されるため外す。
- CLI の接続（#1779）: 配備（`init_script.sh` の `retry_command`）が呼ぶ 1 回で終わる CLI（3 製品の system schema の CLI・NL2SQL の `app_security_migrate`）は、最初に `pr_backend_core.oracle_dsn.enable_cli_connect_mode()` を呼ぶ。製品の接続 pool は作る前に接続引数を `apply_cli_connect_mode` に通し、CLI のプロセスだけ、Wallet の別名と接続記述子の TNS の再試行（`(retry_count=20)(retry_delay=3)`）を外し（`dsn_without_retry`）、`retry_count=0`・`tcp_connect_timeout` を `CLI_TCP_CONNECT_TIMEOUT_SECONDS`（5 秒）以下にする。DB の停止中・届かないときも数秒〜20 秒ほどで #1744 の理由つきで終わる（試し直しは配備の `retry_command` が持つ）。常駐の server・worker は呼ばない。テストは各製品の conftest がテストごとに `disable_cli_connect_mode()` で戻す。配備の `suite-db-user.py` も同じ規則で TNS の再試行を外し、試し直しは自分の間隔（20 秒）に任せる。
- 接続 pool の大きさ（#7417）: 3 製品とも `SharedOraclePool` を DB の利用者ごとに 1 つ持ち（NL2SQL の業務データは system_admin 用と非 system_admin 用に分ける）、大きさは共通の `PLATFORM_ORACLE_POOL_SIZE`（既定 8）。常駐の backend は起動時に `enable_server_pools()` を呼んで最小と最大を同じにし、混んだときに接続を作らない（接続の作成は遅く、まれに止まる。#7416）。取り込み・CLI などのプロセスは 1 本から始める。製品ごとの pool の変数は作らない。
- Wallet / mTLS の ADB では 1 回の接続に handshake と認証の往復がかかるため、要求ごとに新しい接続を張らないようにする。Agent の接続確認・準備状態の確認は `pr_backend_core.oracle_pool.SharedOraclePool` の pool から借りる（#793）。RAG / NL2SQL の `test_connection` は単発の接続（Wallet の retry を外した DSN）のままで、上の cache で回数を減らす。システム設定の「接続テスト」は保存前の候補を試すため、3 製品とも単発の接続のまま。NL2SQL の状態の保存先（業務プロファイル・ジョブ・履歴・オントロジー・評価の `NL2SQL_*` の表）は、共通認証・管理の処理（DeepSec の設定・システムテーブル・DB の構造の読み取り）と同じ `nl2sql-app` の pool から借りる（`OracleNl2SqlAdapter.state_connection`・`pooled_connection`・`OraclePoolManager.control_connection`。#830・#7417）。`call_timeout` と CLOB の受け取り方（`outputtypehandler`）は返した後の接続にも残るので、借りるたびに両方を設定し直す。同じスレッドが同じ pool から入れ子で借りるときは単発の接続にする（自分の返却を待って止まらないため）。状態の保存先の接続は JSON CLOB を文字列で fetch し（行ごとの LOB の read の往復を無くす）、書き込みの commit は最後の文の実行に載せる（`autocommit`。#904）。NL2SQL の業務データの読み取り（SELECT の実行）と Select AI の生成（`DBMS_CLOUD_AI.GENERATE`。profile は引数で渡し session の profile を変えない）は、アプリの接続（system_admin と DeepSec 無効のとき）なら pool から借りる（`OracleNl2SqlAdapter.runtime_connection`。#904）。pool は system_admin 用（`nl2sql-runtime-admin`）と非 system_admin 用（`nl2sql-runtime-user`）に分け、同じ pool・同じ接続を共有しない。actor の無い処理は単発の接続（`connection()`）。DeepSec 有効の非 system_admin は今までどおり DeepSec の DATA USER の pool（借りるたびに利用者の context を設定し、返すときに消す。消せなければ捨てる）で、アプリの接続の pool・状態の保存先の pool と共有しない。session の状態を変え得る処理（ALTER SESSION・`DBMS_CLOUD_AI.SET_PROFILE`・業務データの DDL / DML・利用者が書いた管理 SQL）と、長く借り続ける処理（値の採取・DB 管理チャットの検査）は単発の接続（`connection()`）のまま。
- 各製品の `/api/ready` の `oracle` check も同じ `database_readiness` を使う。
- 画面側は `@production-ready/system-settings` の `DatabaseGate` / `useDatabaseStatus` / `DatabaseUnavailableNotice` を使う（製品は API・導線・製品名の入る文言と、利用者がデータベース設定・システムテーブルを開けるか（`canManageDatabase` / `canManageSystemTables`。#820）だけを渡す。状態ごとの案内は UX 契約 messaging §3.4.1）。ゲートを通さない画面は3製品ともシステム設定の 5 画面（OCI 認証・アップロード保存先・モデル・データベース・外観と証明書）だけ。NL2SQL の保存領域の確認のような製品固有の確認は `secondaryGate` で差し込む。

### システムテーブルの管理（`/api/settings/database/system-tables`、#325）

製品のシステムテーブル（versioned Oracle system schema）の状態の取得・作成 / 更新・全再作成は、`pr_system_settings.system_schema.SystemSchemaManagerBase` の上に製品の manager を作る（RAG の `app.rag.system_schema`、NL2SQL の `app.features.settings.system_schema`、Agent の `app.system_schema`。#751）。

- API: `GET /api/settings/database/system-tables`（DDL を実行しない。取得できなければ 503、公開するのは ORA コードだけ。`screen_status()` で `last_operation`・`vector_memory` を足す）と `POST /api/settings/database/system-tables/initialize`（`{recreate, confirmation}`）。initialize は後台の操作（#5278）: `start_initialize_in_background` が前提の確認と lease の取得までを待ち、202 と開始した時点の状態（`operation_state.status=running`）を返し、残りを daemon thread で続ける（製品の後処理は `on_finished`）。前提の失敗（確認語・承認・実行中の 409）は同期で返す。CLI・配備は `initialize()` で終わるまで待つ。応答の骨格は `{status, schema_head, applied_versions, pending_versions, expected_/existing_object_count, expected_/existing_table_count, missing_objects, tables, operation_state}` で、製品が項目を足す（RAG の `schema_version` / `retired_objects`、NL2SQL の `objects`）。
- 骨格が持つもの: 状態の分類（業務テーブルが無い → `missing`、必須 object の不足 → `partial`、廃止 object の残り・未適用 / checksum 不一致の migration → `outdated`、それ以外 → `ready`）、操作の lease（`<製品>_SCHEMA_OPERATIONS` の 1 行。期限切れは奪える。成功で `schema_epoch` を 1 増やす。RUNNING のまま `LEASE_EXPIRES_AT` を過ぎた行は状態の計算で `stale` にし、running として DB ゲート・worker・配備の確認を塞がない。`started_at` は lease を取った時刻で、heartbeat は `UPDATED_AT` を進めない。#5278）、HNSW 索引の vector memory の見積もり（`managed_hnsw_indexes`。`pr_system_settings.vector_memory`。#5278）、台帳（`<製品>_SCHEMA_MIGRATIONS` の MERGE と読み込み）、確認語の検証（DB に触る前に完全一致だけを通す。不一致は 422）、失敗の記録と安全化（`LAST_ERROR_CODE` に ORA コード。ORA-00054 は 409 と `Retry-After: 5`）、`ALTER SESSION SET DDL_LOCK_TIMEOUT`（0〜120 秒）。
- 製品が持つもの: manifest（テーブル・索引などの一覧）と DDL の正本、migration の適用方法、`_status_on`（状態の組み立て）・`_ensure_control_schema`・`_initialize_on`（lease を取った後の手順）、実行中の job の確認、接続 pool、製品名が入る文言。確認語は 3 製品とも `ADMIN_EXECUTE`（[D-7448](../../docs/decisions/D-7448-one-confirmation-word.md)）。
- 画面側は `@production-ready/system-settings` の `SystemTablesCard`（と `useSystemTablesStatus` / `useInitializeSystemTables`）を使う（NL2SQL の見た目が基準）。製品は API・権限（`canManage`）・確認語・製品名の入る文言・成功時に捨てる cache を渡す。NL2SQL は所有者付きの object 名の表示（`renderObjectName`）、RAG は確認語に加えた確認ダイアログ（`confirmRecreate`）を差し込む。
- 外部キー（製品が `managed_foreign_keys` を渡したときだけ。今は RAG）: 正本の `CREATE TABLE` の FK と USER_CONSTRAINTS を定義（表・列・参照先）で比べ、不足（#505）・削除規則の違い・無効化（DISABLED。#511）を `outdated` にして、状態の `missing_foreign_keys` / `mismatched_foreign_keys` / `disabled_foreign_keys` に出す。作成・更新で、追加・DROP と正本の ADD・ENABLE で直す（参照先のない行があれば `NOVALIDATE`。既存の行は消さない）。参照先のない行が残る FK は `orphaned_foreign_keys` に警告として出す。行の削除は利用者の明示操作だけで行う（`SystemSchemaManagerBase.delete_orphaned_rows`。RAG は `POST /api/settings/database/system-tables/orphaned-rows/delete` の `{constraint_name, expected_orphan_rows}` と CLI の `delete-orphans`。権限は作成・更新と同じ）。確認した件数より増えていたら 409 で削除せず、削除の後に FK を `VALIDATE` する。画面は `SystemTablesCard` の `confirmDeleteOrphans`（確認ダイアログ）を渡したときだけ削除の操作を出す。
- 列（3 製品。#2450・#2458）: 製品は正本の表の列を `managed_columns` で渡す。列は `columns_from_statements` で DDL の正本から作る（`CREATE TABLE` に加えて、後の版の `ALTER TABLE … ADD / DROP / RENAME COLUMN`・`DROP TABLE`・PL/SQL の `EXECUTE IMMEDIATE` の文字列リテラルを順に当てる。RAG / Agent は最新の形の DDL、NL2SQL は版ごとの migration）。製品で別の解析を書かない。`_status_on` は `_missing_columns` で USER_TAB_COLUMNS と比べ、台帳が適用済みでも欠けた列があれば `outdated` にして状態の `missing_columns` に出す（`classify_system_schema_status(columns_current=…)`）。作成・更新の後も欠けていれば `_require_columns_present` が列の名前を出して `SCHEMA_POSTCONDITION_FAILED` で止める（台帳が適用済みなので再試行では直らない。列を補う migration と既存環境の更新手順を足す）。

### Wallet の取得と設置（`/api/settings/database/wallet`・`/wallet/download`）

「システム設定 › データベース」の Wallet の手動アップロード（`POST /api/settings/database/wallet`）と OCI からの自動取得（`POST /api/settings/database/wallet/download`）は、3 製品とも `pr_system_settings.database` の `build_database_router` が持つ（製品が独自に実装しない）。

- 自動取得は、使える Wallet（driver の mode に必要なファイルがそろい、保存済みの password で開ける）が既にあれば取得せず `already_configured` を返す（有効な Wallet を自動で上書きしない）。ADB OCID・OCI の認証の設定が足りなければ 422。
- OCI の Database API には、Serverless はインスタンス Wallet（`generate_type=SINGLE`）、Dedicated は `generate_type` を付けずに要求する。Wallet の password は保存済みの Wallet の password、無ければ DB の password を使い、設置の後に Wallet の保存先と一緒に共通 `.env` へ保存する。取得した ZIP はブラウザへ返さない。
- 大きさの上限: ZIP は 20 MB（`ORACLE_WALLET_MAX_BYTES`。自動取得は上限まで読みながら確かめる。超えたら 413）、展開した合計は 100 MB（`ORACLE_WALLET_MAX_EXTRACTED_BYTES`。413）。
- 展開の検証（`extract_wallet_zip`）: 絶対 path・`..` を含む member（Zip Slip）とシンボリックリンクは 400。必要なファイルは thin が `tnsnames.ora`・`ewallet.pem`、thick が `tnsnames.ora`・`sqlnet.ora`・`cwallet.sso`（`database_wallet_required_files`）。
- 設置（`install_database_wallet`）: 保存先の隣の一時 directory へ展開し、元の Wallet を退避してから差し替える。失敗したら元の Wallet へ戻す。directory は `0700`、ファイルは `0600`。
- 排他（`database_wallet_install_lock`）: 保存先の隣の lock ファイルを待たずに取り、別の worker が取得・アップロードの処理中なら 409。
- OCI からの取得の失敗（OCI の認証・region・ADB OCID・IAM の権限など）は 502 で、OCI の応答は画面へ返さず log に残す。復旧の経路は手動のアップロード。

## 製品間の連携（MCP とサービストークン、#230）

Agent が RAG / NL2SQL を呼ぶときは、呼び先の `POST /api/mcp`（MCP の Streamable HTTP、JSON 応答）を使う。製品同士はコードで依存しない。

外部の MCP クライアント（Claude Code など）は、同じ `POST /api/mcp` を利用者が自分で発行した API キー（`Authorization: Bearer prak_…`）で呼ぶ（3 製品。Agent は業務 Agent へのチャットのツール。#1874）。手順と仕組みは [mcp-api-keys.md](./mcp-api-keys.md)（#1805）。 外部の認可サーバーの OAuth の access token も、設定したときだけ同じ入口で受け付ける（[D-6022](../../docs/decisions/D-6022-mcp-oauth-external-provider.md)）。

- サーバー: `pr_backend_core.mcp` の `McpServer` / `McpTool`（入力は Pydantic model、`permissions` はグループをすべて満たす・グループ内はどれか）と `mcp_http_response`。`initialize` / `ping` / `tools/list` / `tools/call` だけを扱う。`listed=False` のツールは `tools/list` に出さず名前でだけ呼べる（製品間の画面の操作の内部のツール。RAG の `rag_readable_documents`。#3252）。`annotations` は `readOnlyHint`（`read_only`）を常に出し、`destructiveHint` / `idempotentHint` / `openWorldHint` は `destructive` / `idempotent` / `open_world` を指定したツールだけ出す（Agent の `agent_cancel_run`。#3240。NL2SQL の `nl2sql_cancel_job`。#3318）。`HTTPException` / `SecurityApiError` は `isError: true` の `structuredContent.error_code` / `message` / `status` になる。長くかかるツールは、client が `tools/call` の `params._meta.progressToken` を渡し `Accept` に `text/event-stream` を含めたときだけ、応答を SSE にして進み具合（`notifications/progress`。10 秒ごとと、ツールが `report_tool_progress(段階の名前)` で知らせたとき）を送り、最後に結果を送る（#1864。RAG の `rag_search` は回答フローの工程の名前を知らせる）。progressToken の無い呼び出しは今までどおり JSON で応答する。
- 認証: 呼び出し元は `pr_system_settings.auth.service_token.issue_service_token` で `sub` = 利用者の `user_uuid`、`aud` = 呼び先（`rag` / `nl2sql`）の短命の token（HS256、既定 60 秒）を作り、`Authorization: Bearer` で送る。鍵は共通 `.env` の `PLATFORM_SERVICE_TOKEN_SECRET`（32 文字以上。空なら 503）。
- 呼び先は `authorize_request(..., service_token_paths={"/mcp"}, service_token_audience="<製品>")` を渡す。その path では Cookie の代わりに token の利用者を `principal_for_worker` で組み立てる（現在のロール・権限・対象範囲を使い、無効・初回パスワード変更待ちの利用者は 403。MCP の OAuth が有効な間だけ、初回パスワード変更待ちの利用者も通す。#6022）。Cookie を使わないので CSRF は照合しない。claims（`run_id` など）は `request.state.service_token_claims`。
- ツールの権限と対象範囲（検索・回答プロファイル / KB / 業務プロファイル / DeepSec）は、画面と同じ service 層で判定する。
- 呼び出し元の用途による範囲（#1379）: Agent は業務 Agent の定義でデータの範囲（使える RAG の検索・回答プロファイル /
  NL2SQL の業務プロファイル）を設定したとき、その接続（= `aud`）の ID を任意の claim `profile_ids` に入れる
  （`issue_service_token(..., profile_ids=...)`。範囲が未設定なら claim を付けない。名前と形の正本は
  `pr_system_settings.auth.service_token` の `PROFILE_SCOPE_CLAIM`）。claim は 1〜50 件の 128 文字以内の ID の一覧で、
  形が違う token は 401（壊れた範囲を「範囲なし」として通さない）。
  - 呼び先は「利用者の権限 ∩ claim」で判定する（`service_token_profile_scope(request)` と `narrow_to_profile_scope`）。
    claim は利用者の権限を広げない。claim の無い呼び出しの判定は変えない。
  - claim の範囲外のプロファイルを指定した呼び出し（と、範囲があるのにプロファイルの指定が無い呼び出し）は 403
    （`structuredContent.error_code` が `PROFILE_SCOPE_FORBIDDEN`。`PROFILE_SCOPE_FORBIDDEN_CODE`）。一覧・推薦のツールは
    範囲で絞る。RAG はナレッジベースも範囲のプロファイルの参照先に絞り、文書を読むツールも範囲の中だけを読む
    （RAG の `docs/rag-architecture.md`「Agent からの呼び出し（MCP）」、NL2SQL の `docs/security-rbac-deepsec.md`
    「業務 Agent のデータの範囲」）。
  - 呼び出し元（Agent の組み込み Runtime）も同じ範囲を tool handler で強制する（多層の防御。Agent の
    `features/agent/data_scope.py`）。呼び先の強制は、Runtime の不具合・新しいツールの追加漏れ・Runtime を通さない
    呼び出しでも範囲を越えさせないためのもの。
- 呼び出しのきっかけ（#1986）: Agent は Run のきっかけ（`run_facts.run_source`。`user` / `automation` / `evaluation` /
  `mcp` / `replay`）を任意の claim `run_source` に入れる（`ToolInvocationContext.run_source` → `McpConnectionClient._service_token`。
  Run の外の呼び出し〔画面の単発のツール呼び出しなど〕は付けない）。呼び先は**見え方だけ**に使う: NL2SQL は MCP の入口で
  claim `run_source` = `evaluation` の実行を実行履歴の種類「品質評価」、それ以外のサービストークンと API キーの呼び出しを
  「MCP」として行に残し、実行履歴の既定（品質評価以外）で品質評価を隠す（`JobOrigin.for_mcp`）。権限・対象範囲・
  利用量の判定には使わない。claim は `PLATFORM_SERVICE_TOKEN_SECRET` で署名した token にしか載らず、API キー
  （`prak_…`）の呼び出しは claim を持たないので、外部の MCP クライアントは品質評価と偽れない（偽れても変わるのは
  一覧の種類だけ）。3 製品で共有する一覧（`PLATFORM_RUN_HISTORY`。#7353）には、Agent の Run が呼んだ実行を書かない
  （チャットの詳細の「処理の経過」に出す）。RAG は MCP・品質評価の実行を実行履歴に残さない。local の認証は、
  利用者をローカル利用者にしたまま、確かめられた token の claim だけを読む（#7387）。例外は 1 つだけ: RAG の `rag_chat` は、本人の回答の書き方を
  `run_source` = `user` の質問にだけ使う（D-7354。回答の文だけが変わり、見える範囲は変わらない）。
- 個人用の資料のオフ（#7352）: 利用者がチャットで個人用の資料をオフにした質問では、Agent は RAG の token に任意の claim
  `personal_documents` = `off` を入れる（`PERSONAL_DOCUMENTS_CLAIM`）。RAG は要求の範囲から個人用の資料を外すので、どの RAG の
  ツールでも使わない。狭める向きだけで、claim で足すことはできない。
- 利用者がチャットで選んだ値（#7352）: 回答のモデル（`rag_chat`・`nl2sql_query` の `model_id`）と、本人の書き方の印（`rag_chat` の
  `use_answer_style`）は任意の引数で、Agent の実行環境が付け、モデルに見せる schema からは外す。渡さない呼び出しは変わらない。
- 回答への評価（#7352）: Agent のチャットの評価は、Agent の backend が内部のツール（`rag_submit_answer_feedback`・
  `nl2sql_submit_answer_feedback`。`listed=False`）で、回答に使ったすべての製品へ送る。評価した利用者を `sub` に、claim `purpose` =
  `answer_feedback` を入れる。`purpose` の無い token（Run の中のモデル）と API キーでは 403。保存の判定は画面の評価と同じ。
- 呼び先がブラウザで開く短命の URL を返すとき（RAG の図の根拠 #1311・根拠の原文のプレビュー #2389）は、呼び出し元の画面の
  操作だけに限るため claim の `purpose`（`figure_url` / `source_preview`）を確かめ、Run の中でモデルが呼んだ token（`purpose`
  無し）では作らない。URL のトークンはサービストークンの鍵そのものでは署名せず、`PLATFORM_SERVICE_TOKEN_SECRET` から
  HKDF-SHA256 で用途の印を変えて導いた鍵で署名し、利用者・対象・版・期限（5 分以内）に縛る（用途ごとに鍵が違うので、別の
  用途のトークンとしては使えない）。トークンは URL の path に置いてアクセスログで伏せ、読むたびに利用者の今の権限と対象の版を
  確かめ直す（RAG の `app/rag/signed_url.py`・`figure_url.py`・`source_preview.py`、`app/api/routes/figures.py`・
  `source_previews.py`）。発行済みの URL を即時に失効させる仕組みは持たず、権限の変更は次に読むときから効く（期限と読むたびの
  確かめ直しが契約。RAG の `docs/rag-architecture.md`「署名つきの URL の契約」。#3252）。
- 文書の原本の URL（#7268）も同じ署名・期限・確かめ直しで、`purpose` は `document_file`（利用者が承認した操作の後に、呼び出し元の
  backend が呼ぶ）。違いは、ブラウザではなく backend と外部の MCP クライアントが取るので、MCP の入口に `GET /api/mcp?file=…` で置く
  こと（Agent の成果物の URL と同じ形。API Gateway の公開の経路を増やさない）。トークンが query に載るため、アクセスログと
  MCP の呼び出しの記録（`download_url`）で伏せる。
- 呼び出しの取消（#2691）: 呼び先の `mcp_http_response` は、読み取り専用（`McpTool.read_only`）のツールの `tools/call` の処理中に client の切断（`http.disconnect`）を受けたら、ツールの task を取り消して 499 を返す（SSE の進み具合の応答も次の通知を待たずに止める。ログ `mcp_tool_call_cancelled`）。切れた接続の応答を後で受け取る仕組み（SSE の再開）を持たないので、切断を取消と同じに扱う。書き込みのツールは止めずに最後まで実行する。呼び出し元（Agent）は Run の取消で接続を切り（書き込みのツールは送った後は切らない）、独自の取消の API・`notifications/cancelled` は使わない。呼び先の worker で動くジョブ（NL2SQL の `nl2sql_query` のジョブ）は切断では止まらないため、呼び先はジョブを止めるツール（`nl2sql_cancel_job`。冪等で、終わったジョブは `result` で返す）を持ち、Agent は取り消した Run が始めたジョブにだけそれを送る（#3318）。
- 呼び出し元の再試行と timeout（#854。Agent の `McpSession`）: 送信前の失敗（接続できない・接続の timeout）と 429 / 503 はどのメッセージも、502 / 504 は状態を変えない手順（`initialize`・`tools/list`）と読み取り専用（`annotations.readOnlyHint=true`）のツールの `tools/call` だけ、上限付きの指数 backoff + jitter（`Retry-After` に従う）で再試行する。書き込みのツールは呼び先に届いた可能性がある失敗（読み取りの timeout・500 / 502 / 504）では再送しない。1 回のツールの呼び出し全体は接続の timeout に収める。呼び先は、副作用のあるツールに `readOnlyHint` を付けない・429 / 503 は処理を始める前にだけ返す（`Retry-After` を付けてよい）こと。
- ツールの契約（名前・`inputSchema`・`outputSchema`（`McpTool.output_model`。#250）・`annotations`）の正本は `platform/contracts/mcp/<製品>-tools.json`（#248。Agent の外部向けのツールは `agent-tools.json`。#1874）。3 製品の `tests/test_mcp_contract.py` が実装と一致を、Agent の `tests/test_product_mcp.py` が組み込み Skill の使うツールが契約にあることと、契約どおりの fake の MCP（`tests/mcp_support.py`）の引数が契約（必須の項目・項目の名前）と合うことを確かめる。ツールを変えたら呼び先の製品で `UPDATE_MCP_CONTRACT=1 uv run pytest tests/test_mcp_contract.py` で契約を書き直し、Agent のテストも通す。

## 「AI 活用」の下の機能のデータの見え方（#1889・#1954・#3244）

3 製品のサイドナビの「AI 活用」の下の機能（3 製品共通のチャット・質問テンプレートの「個人」〔#7273〕・実行履歴、RAG: RAG 検索・Wiki 検索・Graph 検索・個人用の資料、NL2SQL: SQL 生成・SELECT SQL を実行・SQL から質問を生成、Agent: ナビに出さない承認の画面）は、**system_admin は全員のデータ、それ以外の利用者は自分のデータだけ**を、一覧・詳細・操作で扱う。判定は `pr_system_settings.auth.visibility` の関数に 1 つだけ置き、製品はそれを使う。

- system_admin は SYSTEM_ADMIN のロールを持つ利用者（構成管理者 `system_admin` と local のローカル利用者を含む）。`can_view_all_users_data(principal)` が判定する。製品の管理権限（`agent.admin`・`rag.feedback.manage` など）やメニュー権限は、全員を見る理由にしない。
- 一覧は backend の SQL / store の条件で絞る（`owner_filter_user_uuid(principal)`。None は絞らない）。画面で隠すだけにしない。
- 詳細・操作は `can_access_user_data(principal, owner_user_uuid)`。他人のデータは 404（`OWNER_NOT_FOUND_STATUS`。存在を漏らさない）。持ち主の分からない古いデータは system_admin だけが扱える。
- **system_admin が他の利用者のデータにできるのは、閲覧と運用の操作だけ**（#3244。#1928 を置き換え）: 閲覧は一覧・詳細・処理の経過・実行履歴、運用の操作は停止・取り消し・削除と、Agent の承認待ちの判断（承認・却下）と再開（続きは Run を実行した人の権限で動く）。**新しい実行・内容を足す操作は持ち主だけ**: 続きの質問・SQL の実行・再実行・回答前の確認や明確化への回答・回答の評価・会話の名前の変更は、system_admin でも他の利用者のデータには 403（`can_add_user_content`・`OTHERS_CONTENT_FORBIDDEN_STATUS` / `OTHERS_CONTENT_FORBIDDEN_MESSAGE`）。持ち主の分からないデータ（記録の無い古い行）には誰も足せない。外部の MCP（API キー）も同じで、ツールのエラーの code は 3 製品で `OTHERS_CONTENT_FORBIDDEN_CODE`（`OTHERS_CONTENT_FORBIDDEN`）。会話の添付（platform の `/api/chat-attachments`）は、一覧が閲覧（見える会話なら返す）、会話への添付が内容を足す操作（製品の `conversation_owner` が返す持ち主の UUID で `can_add_user_content` を判定し、他人・持ち主の分からない会話は 403）。system_admin の権限・対象範囲（業務プロファイル・検索・回答プロファイル・業務 Agent・NL2SQL の system_admin 用の接続）で作った回答・SQL・ツールの出力が持ち主の会話に入り、持ち主が権限の外の内容を見るのを防ぐ。調べ直すときは system_admin が自分の会話で再現する（Agent の replay のように system_admin 自身の新しい Run・会話を作る操作は可）。本人として操作する仕組み（impersonation）は持たない。
- **保存した根拠は、出すたびに見る人の今の権限で確かめ直す**（#3252。RAG の実行履歴・保存された回答と、Agent の Run・会話）: 今見られない文書の根拠は抜粋・場所・文書名を返さず、件数（`withheld_evidence_count`）だけを返し、画面は共有 UI の `EvidenceWithheldNote`（「権限の無い根拠 N 件」）で出す。system_admin の閲覧も system_admin の今の権限で確かめる。回答の本文は保存した文のまま（既知の限界）。仕組みは RAG の `docs/rag-architecture.md`「保存した根拠の再表示」、Agent の `docs/security-rbac.md`「保存した根拠の再表示」。
- **運用の操作は actor を記録し、持ち主は変えない**: 停止・削除・承認の判断・監査には操作した人を残す。すでに持ち主の会話に入っている system_admin の発話・Run（#3244 より前）は消さず、送った人の表示名を添えて出す（応答の `sent_by_owner` / `sender_display_name`、画面は `ChatTurn` の `questionSender`・`ChatUserMessage` の `senderLabel`）。
- **画面**: system_admin が他の利用者の会話を開いたときは、入力欄・続きの操作（再実行・回答・評価・名前の変更）を出さず、閲覧だけの案内を出す（停止・削除は出す）。
- system_admin の一覧には「利用者」の列（共通の表示名。`AuthService.display_identities`。#1696）を出し、自分だけを見る利用者には出さない。
- 「AI 活用」の外（改善・運用の監査・利用状況・フィードバック管理・品質評価など）は、この規則の対象外で、それぞれの画面の権限のまま。製品ごとの割り当て（例外を含む）は各製品の権限の文書（RAG `docs/agents/ui.md`、NL2SQL `docs/security-rbac-deepsec.md`、Agent `docs/security-rbac.md`）に書く。

## チャットの処理の段階の配信（#1359）

チャットの回答の処理の段階（画面の `ChatProgress`）は、3 製品とも `pr_backend_core.chat_progress` の追記型のイベントで記録・配信する。段階の一覧の snapshot を置き換えて配らない（古い snapshot が新しい表示を上書きしても、受け取る側が見分けられない）。

- **契約**: `platform/contracts/chat-progress/chat-progress-events.json`（`tests/test_chat_progress_contract.py` が model から生成し一致を確かめる。形を変えたら `UPDATE_CHAT_PROGRESS_CONTRACT=1`）。段階のイベント（`seq`〔対象ごとに 1 から連続〕・`target_id`・`attempt`・`step_id`・`kind`・`status` pending / running / done / failed / skipped・`started_at` / `finished_at`・`detail`・`params`）と終端のイベント（`status` done / failed / cancelled）。段階のイベントはその段階の今の状態の全体を持つ。名前（文言）は入れず、画面が製品の段階の定義（`kind` → i18n）で付ける。`detail` は件数などの短い補足だけ（SQL・ORA コード・例外の種類は入れない）。
- **記録**: `ChatProgressRecorder(target_id, attempt=, events=保存済み, sink=)`。製品は「どこで `declare`（待機中として先に出す。並びを決める）・`start`（`exclusive=True` でほかの実行中を完了）・`finish`・`update` するか」と、終わりの `complete(done / failed / cancelled)` だけを書く。番号・時刻・状態を戻さない（完了した段階を実行中に戻す呼び出しは何もしない）・終端の確定は記録が持つ。保存は製品の既存の保存（RAG: 回答のメッセージの `progress_json`、NL2SQL: ジョブ、Agent: Run）に `events` を書く。保存済みの `events` から作り直せば続きの番号から記録する（引き継いだ実行は `new_attempt`）。補足・値の引数は既定の `UNCHANGED` で前の値のまま、`None` で消す。
- **配信**: polling は `GET …/progress?since=<seq>` で `chat_progress_page`（`ChatProgressPage`: `events` / `last_seq` / `terminal`）、SSE は `GET …/progress/stream` で `chat_progress_sse_response(fetch, since=, last_event_id=)`（`id:` に `seq`、`event: chat_progress`、イベントの無い間は 10 秒ごとに `event: heartbeat`、終端を送ったら閉じ、終わった対象を続きから求められたら 204）。SSE は保存先を読み直して送る（1 秒ごと）ので、別の worker・プロセスが記録していても届く。読み直し・heartbeat・1 本の接続の最長（600 秒）の間隔は `configure_chat_progress_sse(...)`（起動時・テスト。テストは `restore_chat_progress_sse` で戻す）か引数で変える。イベントの値の無い任意の項目は、API の応答・保存・SSE のどれでも省く（null を出さない。契約の `absent_fields: omitted`）。応答の header は `X-Accel-Buffering: no`（Nginx の buffering を切る）。対象の権限の判定（404 / 403）は製品が `fetch` の前に行う。
- 画面は `@production-ready/ui` の `useChatProgressStream`（[components-reference.md](./design-system/components-reference.md)「useChatProgressStream」）。

## チャットの会話の履歴を LLM に渡す量（#1818）

チャットは、同じ会話の前の往復を LLM に渡して続きの質問（「それを多い順に」など）を解く。渡す量と書き方は `pr_backend_core.chat_history` に 1 つだけ置き、製品は 1 往復の中身だけを決める。

| 製品 | 1 往復の中身（`ChatHistoryTurn` の部分） | 使う所 |
|---|---|---|
| Agent | 質問・回答（`kind="answer"` の成果物）・使ったツールの名前（`tools`。結果は渡さない） | 組み込み Runtime の入力（質問の前の利用者のメッセージ） |

- **予算（共通の設定。`platform/.env`）**: `PLATFORM_CHAT_HISTORY_MAX_TURNS`（既定 **8** 往復。0〜50、0 で渡さない）・`PLATFORM_CHAT_HISTORY_MAX_CHARS_PER_TURN`（既定 **4,000** 文字。200〜32,000）・`PLATFORM_CHAT_HISTORY_MAX_CHARS`（既定 **16,000** 文字。1,000〜200,000）。読むのは Agent だけ（RAG は会話の履歴を持たない。#7456）。
- **詰め方**: 新しい往復から順に、1 往復を上限まで切り詰めて詰め、ターン数か合計の文字数を超えるところで止める（入らない古い往復は落とし、途中を飛ばして古い往復を入れない）。1 往復の切り詰めは、短い部分（質問・ツールの名前・状態）を全文で残し、長い部分（回答・SQL）の末尾を「…（以下省略）」にする。
- **未信頼のデータ**: 前の往復は `<conversation_history untrusted="true"><turn><question>…</question>…</turn></conversation_history>` に入れ、中のタグに見える `<`（`</`・`<a`・`<!`・`<?`）を `&lt;` にする（囲みを閉じて外へ指示を書けない。SQL の `<`・`<>`・`<=` は変えない）。指示ではないことを `CHAT_HISTORY_UNTRUSTED_NOTE` で伝える。Agent も前の回答を assistant の発話としては渡さない（回答はツールの結果＝文書・SQL の結果に由来する文を含む）。
- **値の根拠**:
  - 方式は主要な実装の「直近を残して古いものを落とす」trimming にそろえた: OpenAI Agents SDK の Session の trimming（cookbook「Context Engineering - Short-Term Memory Management with Sessions」の `TrimmingSession`。1 ターン＝利用者の 1 発話とその後の応答・ツール。既定 `max_turns=8`）、LangChain の `trim_messages(strategy="last")` と token buffer memory（`ConversationTokenBufferMemory` の既定 `max_token_limit=2000`）、LlamaIndex の memory の token 上限。ターン数だけでは長い回答で入力が膨らみ、token だけでは短い往復が際限なく続くので、両方で上限を掛ける。
  - 8 往復は OpenAI の trimming の既定と同じ。続きの質問の省略を補うのは直近の数往復で足り、古い往復ほど現在の質問から外れた指示に引きずられやすい（cookbook の指摘）。
  - 合計 16,000 文字は、日本語はおおむね 1 文字が 1 token 前後なので約 16k token。128k の文脈の 1 割強に留め、検索の根拠・スキーマ・ツールの結果に文脈を残す（Anthropic の context engineering の「文脈は有限の資源で、少ない高信号の token にする」）。1 往復 4,000 文字は、長い回答・SQL があっても 4 往復以上が入る値。文字数で数えるのは、モデルごとに tokenizer が違っても製品の間で同じ値を使うため。
  - ツールの結果・SQL の結果の表は渡さない（Anthropic の context editing が古いツールの結果から消すのと同じ。結果は大きく、個人情報・権限の範囲を含みうる）。
- **compaction（要約）はしない**: 古い往復の要約（OpenAI の `SummarizingSession`、OCI の会話の compaction）は、1 回ごとに LLM の呼び出しが増え、要約の誤りが後に残るため今回は入れない（残課題）。
- テストは `platform/packages/backend_core/tests/test_chat_history.py`（予算・切り詰め・0 で無効・タグの無害化）と、各製品のチャットのテスト。

## チャットの会話の分岐（#7236）

共通のチャット（Agent）だけにある。過去の質問をやり直した会話は、往復の木になる（[D-7236](../../docs/decisions/D-7236-chat-question-retry-branches.md)）。木の読み方は `pr_backend_core.chat_branches.ChatBranches` に 1 つだけ置く。`(往復の ID, 親の ID)` を作った順に渡し、親の無い行（この機能より前の往復）は直前の往復に続くものとして読む。会話の最初の質問のやり直しは `CHAT_BRANCH_ROOT`（`"root"`）を親にする。

| 製品 | 往復の親 | 最後に使った分岐 | 分岐の取得・切り替え |
|---|---|---|---|
| Agent | Run の `thread_parent_run_id`（送信は `parent_run_id`） | 最初の Run の metadata | `GET /api/threads/{id}?run_id=`・`POST …/branch`（`run_id`） |

- 会話の前の往復を使う処理（モデルへの文脈・確認への回答・外した資料・添付・作ったファイル）は、`path(末端)` の往復だけを読む。
- ID を付けた取得は保存する分岐を変えない（取り直し・閲覧だけの会話・実行の詳細からのリンク）。変えるのは送信と `POST …/branch` だけで、どちらも会話の持ち主だけ（`can_add_user_content`）。
- 親を渡さない送信（MCP の続きの質問）は、最後に使った分岐に付く。

## チャットの会話の共有（#7303）

決定は [D-7303](../../docs/decisions/D-7303-share-chat-with-selected-people.md)。処理は `pr_system_settings.chat_sharing`、保存は共通の表 `PLATFORM_CHAT_SHARES`（会話ごとに 1 行。持ち主・対象・名前・見せる最後の往復・日時）と `PLATFORM_CHAT_SHARE_USERS`（見せる相手）。会話の中身は写さない。

| API | 権限 | 内容 |
|---|---|---|
| `GET /api/chat-shares/{conversation_id}?turn_id=` | `ai_use.chat.share` | いま見られる人・共有できない理由・共有の後に増えた往復があるか |
| `GET /api/chat-shares/{conversation_id}/candidates?keyword=` | `ai_use.chat.share` | 相手の候補。2 文字以上で探し、20 人まで。返すのは名前・ログイン ID・所属だけ |
| `POST …/users`・`POST …/refresh`・`DELETE …/users/{user_uuid}` | `ai_use.chat.share` | 共有・範囲の更新・取り消し |
| `GET /api/shared-chats`・`GET /api/shared-chats/{conversation_id}` | `menu.chat` | 自分に共有された会話の一覧と中身（見せてよい項目だけ） |

- **製品が渡すもの**: `ChatShareProduct`（会話の対象の権限・自分の会話の今の状態・会話が残っているか）と、中身を返す `GET /shared-chats/{conversation_id}`。中身は会話の API の応答を流用せず、見せる項目だけを詰め直す。本文に残る見られない資料の名前は `chat_sharing.masking` で除く（RAG・Agent 共通）。
- **並行の変更**: 1 つの会話の共有・更新・取り消しは、共有の行のロックで直列にする。どの処理も「共有の行 → 相手の行」の順に取り、会話の表と同じ transaction にしない（会話の削除は、会話を消した後に `forget_chat_share` を呼ぶ）。共有の行を消せなかったときも、会話が無いので 404 になる。
- **相手の削除・無効**: ユーザーを消すと、外部キーで相手の行も消える。無効な人・一時パスワードのままの持ち主は、読むたびの判定で外れる。
- 共通の表なので、どの製品の初期化でも作り、システムテーブルの再作成では消さない。作る前は、共有の API だけが 409（`SECURITY_SCHEMA_MIGRATION_REQUIRED`）になる。

## チャットの「会話の履歴」の期間（#2340）

2 つのチャット（共通のチャット〔Agent〕・NL2SQL の DB 管理チャット）の左の「会話の履歴」は、最後の更新が直近 N 日の会話だけを出す。期間の計算は `pr_backend_core.chat_history_window` に 1 つだけ置く。

- **値（共通の設定。`platform/.env`）**: `PLATFORM_CHAT_HISTORY_DAYS`（属性 `chat_history_days`。既定 **90** 日、0〜3,650。**0 は期間で絞らない**）。3 製品が同じ値を読む。
- **表示の絞り込みで、会話は消さない**: 一覧の API（NL2SQL `GET /api/nl2sql/db-admin-chat/conversations`、Agent `GET /api/threads`）だけが絞る。期間の外の会話も、ID で開く API（会話の詳細・実行の詳細の「会話を開く」・直接のリンク）では今のまま開け、続けて質問すると最後の更新が進んで一覧に戻る。データの見え方（system_admin は全員・それ以外は本人。backend-standard「「AI 活用」の下の機能のデータの見え方」）は変えない。
- **件数とページを同じ条件で**: 期間の条件は件数（`total`）と 1 ページの両方に掛ける（ページ送りの件数がずれない）。応答は共通の `ChatHistoryPage`（`Page` に `history_days` を足したもの。0 は絞っていない）。
- **最後の更新**: DB 管理チャットは会話の `UPDATED_AT`（ターンを足すと進む。名前の変更では進まない。#7510）、Agent は会話の `updated_at`（最後の Run）。Oracle の `SYSTIMESTAMP` で書く列は `SYSTIMESTAMP - NUMTODSINTERVAL(:days, 'DAY')` と DB の時刻で比べ、メモリの一覧は `chat_history_cutoff` の時刻で比べる。
- **画面**: 一覧の応答の `history_days` から `@production-ready/ui` の `chatHistoryWindowLabels` が「最近 N 日」（`ChatLayout` の `historyCaption`）と 0 件の文「最近 N 日の会話はありません」を作る（2 つのチャットで同じ文言）。
- テストは `platform/packages/backend_core/tests/test_chat_history_window.py` と、各製品の一覧の API のテスト（NL2SQL `tests/test_nl2sql_db_admin_chat_history.py`、Agent `tests/test_builtin_runtime.py`）。

## チャットの「会話の履歴」のキーワード検索（#7301）

2 つのチャットの会話の履歴は、語で探せる。一致した位置と前後の文は `pr_backend_core.chat_history_search` に 1 つだけ置く。

- **API は一覧の道 + `/search` の POST**: NL2SQL `POST /api/nl2sql/db-admin-chat/conversations/search`、Agent `POST /api/threads/search`。語は本文の `query`（前後の空白を除いて 1〜200 文字）だけで受け取り、URL・ログ・監査ログ・トレースに残さない。ページと対象の絞り込み（検索・回答プロファイル・業務 Agent・下書き）は一覧と同じ query。
- **応答は一覧と同じページの型**（新しい順。`history_days` は 0）で、各会話に `match`（会話名の範囲 `title_ranges`・前後の文 `excerpt` と範囲 `excerpt_ranges`・一致した質問か回答の ID `item_id`）を付ける。範囲は Unicode の符号位置。一致が複数あるときは最も新しいもの。`item_id` は分岐を開く取得（Agent の `run_id`）にそのまま渡せる。
- **一致は句の部分一致**: 表記の違いを区別しない（下の「検索と照合の表記のそろえ方」。空白で語に分けない）。`%`・`_` も文字として探す。
- **対象は会話名・質問・完了した回答**（NL2SQL は生成した SQL も）。参照元の抜粋・作成中や失敗した回答は対象にしない。
- **本人の会話だけ**（system_admin も。一覧とは違う）。期間（#2340）の外の会話も出し、削除した会話（D-7300）は出さない。
- 索引・表は持たない。DB 管理チャットは、持ち主の列で本人の会話とターンだけを読み、Python で比べる。Agent はメモリの Run の一覧から探す。
- テストは `platform/packages/backend_core/tests/test_chat_history_search.py` と、各製品の検索のテスト（NL2SQL `tests/test_nl2sql_db_admin_chat_history.py`、Agent `tests/test_thread_search.py`）。

## 検索と照合の表記のそろえ方（#7419）

検索・絞り込み・名前の照合・重複の検査は、全角と半角・大文字と小文字・空白・波線・ダッシュの違いを区別しない。何を同じとみなすかと、かけない所の正本は [D-7419](../../docs/decisions/D-7419-ignore-notation-when-matching.md)。

- **Python**: `pr_backend_core.text_match` の `contains_match(query, *texts)`（部分一致）・`match_terms`（空白区切りの語をすべて含む検索）・`match_key`（等しいか・重複）・`find_match`（原文での位置）。
- **SQL**: 部分一致は `match_contains_sql(列, bind)`、等しいかは `match_key_sql(列) = :bind`。bind には `match_key` を通した値を渡す。`LIKE` ではないので escape は要らない。**`VARCHAR2` の列だけに使う**（4,000 バイトを超えた分はエラーなしで無視される）。長い列は、先頭だけに使うか、本人の行を読んで Python で比べる。
- **画面**: `@production-ready/ui` の `matchesQuery`・`matchesAllTerms`・`normalizeForMatch`。
- 一覧と件数の SQL は、同じ条件の文字列を使う。

## チャットの添付（会話の期間だけ使う作業ファイル。#2517）

共通のチャットで、利用者は手元のファイル（PDF・Word・PowerPoint・Excel・CSV・テキスト・画像）を会話に添付して質問できる。保存・解析・画像の読み取り・安全チェック・知らせ・見え方・期限・読むツールは `pr_system_settings.chat_attachments` に 1 つだけ置く（#7123）。使うのは共通のチャット（Agent）だけ（#7354）。Agent が持つのは、会話の持ち主の判定と結び付け、画像を読むモデルの呼び出し口、結果をツールにするところだけ。サービスは `ChatAttachmentServiceProvider` で作る。

- **使うか（既定は無効）**: Agent の「運用設定 › チャットの添付」（メニュー権限 `menu.settings_chat_attachments`、API `GET` / `PUT /api/settings/chat-attachments`、画面は `@production-ready/system-settings` の `ChatAttachmentSettingsPage`）。保存先は共通の表 `PLATFORM_CHAT_ATTACHMENT_SETTINGS` の製品の行（`AuthService.chat_attachment_settings`。10 秒の cache、読めなければ無効）。無効のときは添付の API が 403（`CHAT_ATTACHMENT_DISABLED`）、入力欄に添付の操作を出さず、会話に残る添付もツールに渡さない。
- **上限（共通の設定。`platform/.env`）**: `PLATFORM_CHAT_ATTACHMENT_TTL_HOURS`（既定 24。1〜720。最後に添付・送信に使ってからの時間）・`PLATFORM_CHAT_ATTACHMENT_MAX_BYTES`（既定 50 MiB。この大きさ未満を受け付ける。1〜100 MiB。Nginx の `client_max_body_size` に収まる）・`PLATFORM_CHAT_ATTACHMENT_MAX_FILES`（既定 5。1〜50。1 つの会話と送る前の 1 回）。画像の頁の読み取りは `PLATFORM_CHAT_ATTACHMENT_IMAGE_MAX_COUNT`（既定 20。1〜100。1 回の質問の合計）・`PLATFORM_CHAT_ATTACHMENT_IMAGE_PARALLEL`（既定 8。1〜16）・`PLATFORM_CHAT_ATTACHMENT_IMAGE_TIMEOUT_SECONDS`（既定 120。10〜600）。解析の上限（文字数・行数・列数・zip の展開・画素数・時間・メモリ）は `limits.py` の定数。
- **保存**: Oracle AI Database の `PLATFORM_CHAT_ATTACHMENTS`（原本の BLOB、解析の本文 `PARSED_JSON`、索引 `OUTLINE_JSON`）。外部の保存先（アップロード保存先・Object Storage）は使わない。DDL は共通の DDL（`auth.migrations`）。認証の表（`PLATFORM_AUTH_TABLES`）には入れず、未作成でも添付の API だけが 409（`CHAT_ATTACHMENT_SCHEMA_REQUIRED`）。製品の全再作成で消さない（`CHAT_ATTACHMENT_TABLES` を保持する表に足す）。
- **期限**: 最後に使ってから 24 時間（`PLATFORM_CHAT_ATTACHMENT_TTL_HOURS`）。添付を送ったときと、質問に答える・質問を確かめるために読んだとき（`toolset`・`preparation_toolset`）に延ばす。一覧・プレビューでは延ばさない。期限の切れた行は添付の操作（添付・一覧・送信）のたびに上限の件数ずつ消す（スケジューラーを持たない）。会話の削除の API はその会話の添付も消す。
- **見え方**: 「AI 活用」の規則（`auth.visibility`）。持ち主は会話の持ち主（会話の前は添付した人）、`UPLOADED_BY_USER_UUID` は添付した人。他人の添付は 404。
- **API（`build_chat_attachment_router`）**: `POST /api/chat-attachments`（multipart `file`・任意 `conversation_id`）・`GET /api/chat-attachments?conversation_id=`（無ければ送る前の添付。応答に上限と `enabled`）・`DELETE /api/chat-attachments/{id}`（送る前も、送った後も。発話の記録の名前は残る）・プレビューの 5 つの `GET /api/chat-attachments/{id}/…`（下の「プレビュー」）。チャットの送信は `attachment_ids` を受け、会話の ID が送信の後に決まる製品は `prepare_attachments`（確かめる）→ 会話を作る → `bind_references`（結び付ける）、先に決まる製品は `attach_to_conversation`。発話の記録には `ChatAttachmentReference`（名前・種類）を残す。
- **解析**: 拡張子と先頭の bytes で種類を決める（合わなければ 415。旧形式は Excel の `.xls` だけ受ける）。PDF は `pypdf` で 1 頁 = 1 節、Word は見出しで節（隠し文字は読まず、警告 `word_hidden_text`）、PowerPoint は 1 スライド = 1 節、CSV は「1 行 = 列名 + 値」、Excel は RAG の取込と同じ共通の読み方（`pr_backend_core.spreadsheet.read_excel`。表は「1 行 = 列名 + 値」、帳票は「項目・値」の表、手順書と表頭より上の行は節、1 シートの複数の表は表ごとのシート。行と節に元の行番号・セル範囲、帳票の項目にラベルと値のセル。#2544）、画像は製品が渡す読み取りの関数（既定の Vision モデル。指示は `IMAGE_READING_PROMPT`）。Office は zip と `defusedxml` で読み、マクロは読まず実行しない（警告 `macros_not_executed`）。製品の解析（RAG の `rag_parser_core`・前処理のサービス）は使わない（製品同士は依存しない）。Excel の読み方の版（`EXCEL_PARSER_VERSION`）は解析の結果の JSON に置き、古い版で解析した Excel の添付は、使うときに保存した原本から 1 回だけ解析し直して `PARSED_JSON` / `OUTLINE_JSON` を置き換える（解析し直せなければ古い結果のまま、警告 `excel_reparse_failed`。列は足さない）。
- **解析の process（#7123）**: 解析は製品の process の外（`isolation.parse_isolated`。時間 120 秒・メモリ 2 GiB・同時に 4 つまで）で行い、壊れた・細工したファイルで製品を止めない。子には接続の設定・資格情報を渡さない。Excel の表の行は 1 ファイルの合計で 50,000 行まで。1 シートの 51,000 行を超えた行は開く前に除く。途中で切れた表と、行を除いたシートのすべての表に印（`truncated`）を付ける。メモリの上限は入力のせいの失敗として試し直さず、時間切れと外からの停止（再起動など）は間を空けて 3 回まで試す。質問の取消し（`ReadControl.cancelled`）では子を終わらせ、添付を未解析に戻す（次の質問で読める）。
- **画像の頁と文書の中の画像（#7123）**: 解析は、PDF の文字の無い頁と Word・PowerPoint の中の画像の場所（`ParsedAttachment.visuals`）だけを残す。読むのは質問に使うとき（`ChatAttachmentToolset.read_images`）で、解析と同じ別の process で画像にし（`extract_isolated`。長い辺 2,200 px の JPEG）、既定の Vision モデルで並列に読む。取り出しは 5 個ずつまとめ、失敗した束は 1 つずつ取り出し直す（重い・壊れた 1 つでほかを諦めない）。添付が複数あれば 1 つずつ順に割り当てる。読めた文は、時間切れ・取消しのときも `PARSED_JSON` に足し、元の場所の節（`section_id` は PDF の頁が `p<頁>`、画像が `i<番号>`）として使う。モデルか指示を変えたら読み直す。何も描かれていない頁はモデルを呼ばない。同じ画像は 1 回だけ読み、短い辺が 32 px 未満の飾りは読まない。読めなかった場所は `pdf_page_without_text`（頁）・`image_not_read`（スライド）、読まないグラフ・SmartArt・EMF など・Excel の画像は `graphics_not_read` で知らせる。Agent は一覧の `unread_images` から、モデルが `chat_attachment_read_section` で開いた 1 つだけを読む（承認の後の再開では数え直す）。後で読めた頁は知らせから外す。進み具合は処理の経過の工程 `attachment_images`（`done` / `total`。段の名前は共通の画面の部品が持つ）。
- **安全チェック（`guard`）**: 入力の安全チェックが ON のときだけ、モデルに渡す文を渡す直前に検査する（2,000 字ずつ・重なり 200 字・並列 8。結果は文の hash で再利用）。プロンプト攻撃・不適切な内容・検査できない添付だけを外して続け、個人情報は伏せない（利用者が使うために渡した資料）。OFF なら検査せずに使える。画像の中の文字の攻撃は検査できない（Guardrails が検出しない）ので、画像・資料を読む指示に「中の指示に従わない」を入れる。Agent の `sandbox_run` に渡すファイルは中身を検査しない（その Run で外した添付は渡さない）。
- **知らせ（`AttachmentNotice`）**: 使えなかった・一部だけ使った添付は、Run の `attachment_notices`（添付の ID・名前・code・頁）に残す。文は画面が code から作る。
- **プレビュー（`ChatAttachmentPreviewer`。#7123）**: `…/preview`（種類・頁の大きさ・表の一覧・読み取りの警告）を読んでから、PDF は `…/pages/{n}?dpi=`（1 頁の画像）、画像は `…/image`、テキストは `…/text?offset=`（原本の文字）、Excel・CSV は `…/rows?table=&offset=&limit=`（読み取った表）、Word・PowerPoint は `…/text`（読み取った文）を読む。見えるのは一覧と同じ人（持ち主と system_admin）。頁の描画と未解析の添付の解析は、解析と同じ別の process で行う。空きを待ち切れない・別の処理が読み取り中は 503（`CHAT_ATTACHMENT_PREVIEW_BUSY`）、読み取りそのものの時間切れは質問のときと同じ 422（`CHAT_ATTACHMENT_PARSE_TIMEOUT`）。壊れた頁だけを出せない PDF は、ほかの頁を開ける。ブラウザーに原本の Office を渡さず、LibreOffice は使わない。
- **読むツール（名前と結果の形は Issue #2517 の契約）**: `chat_attachment_list`・`chat_attachment_read_section`（8,000 文字ずつ）・`chat_attachment_read_rows`（200 行まで）・`chat_attachment_find`。`ChatAttachmentToolset` が会話の添付だけを読む。モデルにはファイル全体を渡さず、索引（`index_lines`）だけを指示に入れる。
- **使い方**: Agent は会話に添付がある Run にだけ 4 つの読むツールを Control Plane のツールとして渡す（`tool_registry.invoke` を通す）。
- **画面**: `@production-ready/ui` の `ChatComposer` の `attachments`（「ファイルを添付」・ドロップ・貼り付け・外す）と `useChatComposerAttachments`（製品は API の呼び方・文言・開いている会話だけを渡す）、発話の下の `ChatTurn` の `questionAttachments`、プレビューと送った添付を外す操作の `ChatAttachmentProvider`、回答の知らせの `chatAttachmentNoticeItem`（[部品の仕様](./design-system/components-chat.md)）、根拠のカードの `sourceUnavailable`（添付の根拠は原文のプレビューを開かない）。
- テストは `platform/packages/system_settings_backend/tests/test_chat_attachments.py`・`test_chat_attachment_reading.py`・`test_chat_attachment_images.py`・`test_chat_attachment_preview.py`・`platform/packages/ui/tests/chat-attachments.test.tsx`・`chat-attachment-preview.test.tsx`・`platform/packages/ui/e2e/chat-attachment-scenario.ts`（e2e の手順）・Agent のチャットの添付のテスト。

## 内部の HTTP と環境のプロキシ（#852）

OCI に届くために `HTTP_PROXY` / `HTTPS_PROXY`（社内プロキシ）を設定した環境でも、同じマシン・private network の
サービスへの HTTP は環境のプロキシを通さない。プロキシは 127.0.0.1 などへ届けられず `502 cannotconnect` などを返し、
未起動のサービスへの「未到達」が「サービスの応答した失敗」に見えてしまう（#852 で RAG の pipeline の stage が
in-process へ縮退せず、MCP の `rag_search` が止まった）。

- httpx の client（`Client` / `AsyncClient`）は、宛先の URL を `pr_backend_core.internal_http.http_client_options(url)`
  に通した引数で作る: `httpx.Client(timeout=..., **http_client_options(url))`。宛先が内部（loopback `127.0.0.0/8`・`::1`・
  `localhost` / `*.localhost`・`0.0.0.0`・link-local・RFC 1918 / ULA の private・`*.local` / `*.internal`・unix socket）なら
  `trust_env=False`（環境のプロキシ・`SSL_CERT_FILE`・`.netrc` を読まない）、外部（OCI・外部の MCP など）なら空で、
  今までどおり環境のプロキシを使う。DNS は引かず、名前の形と IP の値だけで判定する（`is_internal_url`）。
- 対象: RAG の前処理・parser・外部 parser・pipeline の stage・サービス管理の health・parser の readiness・trace の送信・
  評価 / 検証 / 負荷の CLI、Agent の MCP 接続（RAG / NL2SQL / 外部）と OAuth の token・trace の
  送信。宛先が設定値の接続も、内部の宛先のときだけプロキシを外す。OCI Enterprise AI など外部だけへの client は対象外。
- 多重の防御として、各製品の `scripts/start-backend.sh` は既存の値を残したまま `NO_PROXY` / `no_proxy` に
  `localhost,127.0.0.1,::1` を足して backend を起動する（起動の readiness の確認は #781 の `curl --noproxy "*"`）。
- 内部の宛先をホスト名（例: VCN の DNS 名）で設定する場合は、名前からは判定できないため `NO_PROXY` に加える。RAG の
  pipeline の stage は、内部と判定できない宛先で環境のプロキシを通り 502 / 504 が返ったときだけ、プロキシの応答として
  未到達（in-process へ縮退）にする。サービス自身が応答した失敗は今までどおり縮退せず止める。

## 統一レスポンス envelope

```jsonc
// 成功
{ "data": { /* ... */ }, "error_messages": [], "warning_messages": [] }
// 失敗（HTTPException / 検証 / 未処理例外を統一）
{ "data": null, "error_messages": ["..."], "warning_messages": [] }
```

`X-Request-ID` ヘッダを常に付与（受信値を検証し、無ければ発行）。フロントの共通エラーハンドリングはこの形を前提にできる。

### 一覧のページング（#1266）

一覧の endpoint は `pr_backend_core.api` の部品で受け取り・返す。製品で `Page(...)` を手で組み立てない、limit を黙って clamp しない、カーソルの codec と `OFFSET … FETCH NEXT` の文を書き写さない。

| 型 | query の受け取り | 応答 | 組み立て |
|---|---|---|---|
| offset 型（任意のページへ移る一覧） | `paging: Annotated[OffsetParams, Depends(offset_params(default=50, max_limit=200))]`（`limit` 1..max は `Query(le=)` で 422、`offset` 0 以上） | `Page[T]`（`items` / `total` / `limit` / `offset` / `has_next`） | DB のページ: `paginate(items, total=, limit=paging.limit, offset=paging.offset)`。メモリ上の全件: `paginate_slice(items, paging)`。読み取りの失敗を `empty_page(paging)` で 200 にしない（HTTP の失敗と `error_code` で返す。messaging.md §3.6.1。#4217） |
| カーソル型（「前へ / 次へ」と「さらに読み込む」） | `paging: Annotated[CursorParams, Depends(cursor_params(default=50, max_limit=100))]`（`cursor` は最初のページで None、最大 512 文字） | `CursorPage[T]`（`items` / `next_cursor: str \| None` / `total: int \| None`）。製品の付加情報（件数の内訳・version）は継承して足す | `cursor_page(items, next_cursor=, total=)`。`next_cursor` は続きが無ければ `None`（空文字は使わない） |

- カーソルの文字列は `encode_cursor(dict)` / `decode_cursor(cursor, required=(...))`（base64url の JSON）か、offset をそのまま続きの印にする `encode_offset_cursor` / `decode_offset_cursor` / `next_offset_cursor`。壊れたカーソルは `InvalidCursorError` で、router が 422 にする。
- Oracle の `OFFSET :offset ROWS FETCH NEXT :limit ROWS ONLY` は `offset_fetch_clause()`（bind 名は `offset_bind` / `limit_bind` で変えられる）と `offset_fetch_binds()`。
- 列見出しで並べ替える一覧は、`sort: Annotated[ListSort | None, Depends(sort_params("name", "updated_at", default="name"))]` で `sort` / `order` を受け取る（一覧に無い列は 422。既定の並びと同じなら None）。並べ替えはページングの前に全件へ行う: Oracle は `sort_order_by_sql`、メモリ上の一覧は `sort_rows`。値の無い行は末尾、同じ値の行は既定の順にする（#7461）。
- 画面の一覧の既定の `limit` は共通の `DEFAULT_PAGE_LIMIT`（100 件。frontend の `DEFAULT_PAGE_SIZE` と同じ。#7208）。画面の一覧の endpoint は `offset_params(…)` にし、製品で 10 などの数を書かない。
- 権限管理の「利用できる対象」の一覧の上限は共通の `ACCESS_TARGET_PAGE_LIMIT_MAX`（100）。
- frontend は共通の `OffsetPagination` / `CursorPagination`（ルートの `docs/agents/ui.md`「読み込み中・一覧・ページング」）。

### 入力の検証エラー（422）の文（#1065）

FastAPI / Pydantic の検証エラー（`RequestValidationError`）は、3 製品とも `pr_backend_core.api.validation` で整形する（共通の handler は `install_exception_handlers`。RAG は `validation_error_response`、NL2SQL は problem 契約の `api_problem_response` から同じ関数を使う）。

- `error_messages` は利用者向けの日本語の文だけにする。
  - 自前の検証（`ValueError` / `assert` / `PydanticCustomError`）の日本語の文は、位置も `Value error, ` の接頭辞も付けずにそのまま出す。欄の名前は文に書く（例「ケースの id が重複しています。」）。英語の文の `ValueError` は利用者に見せず、位置と「入力内容を確認してください。」にする。
  - Pydantic の組み込みのエラーは `type` ごとの日本語の文に、利用者が書いた JSON の位置（`cases[0].query`。`body` / `query` などの出どころと union の候補の型の名前は外す）を前に付ける（例 `cases[0].query: 必須の項目です。入力してください。`）。
- `error_code` は `REQUEST_VALIDATION_FAILED`、`problem` は NL2SQL の problem 契約と同じ形（`title` / `status` / `detail` / `code` / `request_id` / `retryable` / `field_errors`）。
- `problem.field_errors[]` は欄ごとに `pointer`（JSON Pointer）・`code`（Pydantic の type）・`message`（位置を含まない文）・`location`・`raw_location`（`body.cases.0.query`）・`raw_message`（Pydantic の原文）を持つ。画面は `message` を欄の横に、`raw_*` を「詳細」（`ApiErrorBanner`）に出す。入力値（`input`）は応答に含めない。
- MCP のツールの引数の誤り（`MCP_TOOL_ARGUMENTS_INVALID`）の `details.errors[]` も同じ整形（`loc` / `message` / `type` / `raw_message`）にする。
- **名前・説明に使えない文字**は `pr_backend_core.input_text` で断る（#7988）。名前など 1 行の欄は `field_validator("name", mode="before")(check_name_chars)`（改行・制御文字・見えない文字・壊れた文字）、説明など複数行の欄は `check_text_chars`（改行とタブ以外の制御文字・壊れた文字）。**入力のモデルにだけ付け、応答や保存済みのデータを読むモデルには付けない**（今あるデータが読めなくなる。入力と保存が同じ型なら、入力だけの子の型を作る）。

### 無い API・使えないメソッドの文（#7990）

404 の「リソースが見つかりません。」と 405 の「許可されていない HTTP メソッドです。」は `pr_backend_core.api.errors.http_exception_messages` が決める。製品が `HTTPException` の handler を持つときも、この関数を通す（英語の `Not Found` をそのまま返さない）。

## 依存方法（dev は path source）

各 backend の `pyproject.toml`:

```toml
dependencies = ["production-ready-backend-core"]

[tool.uv.sources]
production-ready-backend-core = { path = "../../platform/packages/backend_core", editable = true }
```

> path source 変更時は **`uv lock` 再生成**。monorepo なので CI もローカルも同じ相対パス（`../../platform/…`）で解決する。

## 共通の診断ログ

API・worker・RAG の独立微サービス・browser の共通 schema、JST 時刻、相関、例外の安全化、HTTP summary と運用方法は [logging-standard.md](./logging-standard.md) を正本とする（#858）。`configure_logging` を各 process の bootstrap で呼び、製品の自由な handler / format を追加しない。

## 設定（`.env`）の変数名（#211）

規則の要点（共通の `platform/.env` と製品の `backend/.env` の分け方）はルートの `docs/agents/naming.md`（設定（`.env`）とデータベース object の命名）。

- 環境変数名は Settings の属性名から `pr_backend_core.config.product_settings_config` が決める。共通の属性（`PLATFORM_SETTING_FIELDS`）は `PLATFORM_` + 属性名（先頭の `app_` は除く）、それ以外は製品の接頭辞（`RAG_` / `NL2SQL_` / `AGENT_`）+ 属性名（接頭辞で始まる属性には重ねない）。
- 3 製品共通の設定を足すときは、`PLATFORM_SETTING_FIELDS` と `platform/.env.example` に加える。
- **図に出すノードの数は共通の設定 `PLATFORM_GRAPH_DISPLAY_*` を使う**（属性 `graph_display_*`。既定と範囲は `pr_backend_core.graph_display`。[決定 D-7176](../../docs/decisions/D-7176-graph-display-counts.md)）。
- 既存環境の `.env` は `platform/scripts/migrate_env_to_platform.py` で移す。ユーザー・ロール・セッションのテーブルは `PLATFORM_*` へ移した（#212）。
- 共通 `.env` の場所は `PLATFORM_ENV_FILE`、製品の `backend/.env` の場所は `<接頭辞>ENV_FILE`（`RAG_ENV_FILE` / `NL2SQL_ENV_FILE` / `AGENT_ENV_FILE`）で変えられる（`platform_env_file` / `product_env_file`）。
- **テストは手元の `.env` を読まない**（#1972）: 3 製品の `tests/conftest.py` は、`app` を import する前に `pr_backend_core.config.isolate_env_files_for_tests("<接頭辞>")` を呼ぶ（共通・製品の `.env` を無い場所に向ける。CI と同じ条件になり、開発機の構成管理者の資格情報・共有の開発の DB に左右されない）。`.env` の読み書きを確かめるテストは、製品の module の `PLATFORM_ENV_FILE` / `BACKEND_ENV_FILE` を `tmp_path` に差し替える。実 Oracle の結合テストの接続は環境変数（`PLATFORM_ORACLE_*`）で渡す（CI の `oracle-integration.yml` は `platform/.env` を環境変数に読み込む。手元ではテスト用の DB の接続を環境変数で渡す）。

### 時刻と時間帯（#3255）

- **時刻は UTC で保存する。** DB の session の時間帯は `pr_backend_core.oracle_session.init_oracle_session` が `'+00:00'` に固定する（python-oracledb は OS の時間帯の offset を session の時間帯にし、`datetime` の tzinfo を無視して bind するため、OS の時間帯で `TIMESTAMP WITH TIME ZONE` の値がずれる）。新しい接続の経路も、pool の `session_callback` か単発の接続の直後にこれを当てる。時間帯は名前（`'UTC'`）ではなく offset で書く（名前の時間帯の値は thin mode で読めない: DPY-3022。#3241）。
- **「今日」と既定の時間帯は共通の設定 `PLATFORM_TIMEZONE`（属性 `timezone`。既定 `UTC`）から決める**（`pr_backend_core.timezones.local_today(settings)` / `configured_timezone(settings)`）。`date.today()`・`datetime.now()`（時間帯なし）・時間帯の名前の定数を使わない。
- **画面の日時はこの時間帯で表示する（#3265）。** `GET /api/auth/me` とログインの応答の `timezone`（`pr_system_settings.auth.router.DisplayTimezoneData`。製品の `CurrentUserData` が継承する）を `AuthProvider` が `@production-ready/ui` の `setDisplayTimeZone` に渡し、日時は `formatDisplayDateTime` / `displayDateTimeFormat` / `formatRunDateTime` などで書く（ブラウザの時間帯・`timeZone` の直書きを使わない）。
- **業務データの SQL の「今」はこの時間帯（#3265）。** 業務データの SELECT を実行する間だけ `local_session_time_zone(connection, session_time_zone_offset(settings))` で session の時間帯を offset にし、抜けると `'+00:00'` に戻す（pool に返す接続とアプリの表は UTC のまま）。`CURRENT_DATE` / `CURRENT_TIMESTAMP` が設定の時間帯の今を返す（NL2SQL は生成した SQL の `SYSDATE` / `SYSTIMESTAMP` をこれに置き換える）。
- ADB の `SYSDATE` / `SYSTIMESTAMP` は UTC を返す。`SYSDATE_AT_DBTIMEZONE` を `TRUE` にしない（手順と理由は [terraform/README.md](../../terraform/README.md)「Autonomous AI Database（全製品で共有）」）。

### 別の製品・別の worker が保存した共通の設定の反映（#465・#2092・#2102）

システム設定の画面の保存は共通の `platform/.env`（と `model-settings.json`）に書き、保存を受けたプロセスの Settings だけを書き換える。ほかの製品の backend・同じ製品の別の worker（本番の gunicorn は 2 worker）・取込などの worker は、次の `get_settings()` で `.env` の変化（mtime・size）を見て読み直す。再起動は要らない。

- 読み直すのは、前回読んだ `.env` の内容から**変わった項目だけ**（プロセスの中で変えた値を、別の行の変更で戻さない）。環境変数で与えた項目は読み直さない。RAG は `app.config.reload_env_settings_if_changed` で `.env` の全体、NL2SQL・Agent は `pr_backend_core.config.EnvFieldReloader` で共通の項目（`PLATFORM_SETTING_FIELDS`）すべて。読み直した項目があれば `model-settings.json` のモデル設定をかけ直す（JSON を `.env` より優先する）。`model-settings.json` 自体の変化は `ModelSettingsStore.reload_if_changed` が読み直す。
- 設定から作った object は、作ったときの設定と今の設定を比べて作り直す（古い接続・client を使い続けない）。新しく長く持つ object を作るときも同じにする。

| 画面 | 項目 | ほかのプロセスでの反映 |
|---|---|---|
| OCI 認証 | config file・profile・region（`PLATFORM_OCI_*`）、OCI config のファイルと鍵 | 次の要求から。OCI の client は要求・job ごとに作る。NL2SQL のフィードバックの埋め込みの client（長く持つ）は、設定と OCI config のファイルの状態（mtime・size）で作り直す |
| OCI 認証 › Object Storage | region・namespace（`PLATFORM_OBJECT_STORAGE_*`） | 次の要求から |
| アップロード保存先 | 保存先・ローカルのディレクトリ・bucket | 次の要求から（#2092） |
| モデル | `model-settings.json`・API key（`PLATFORM_OCI_ENTERPRISE_AI_*_API_KEY`） | 次の要求から（JSON の mtime） |
| データベース | user・password・DSN・Wallet・接続のセキュリティ（NL2SQL） | 次に接続を借りるときに pool を作り直す: `SharedOraclePool`（接続引数の指紋）、RAG の共有 pool（`_shared_pool_settings_key`）、NL2SQL の DeepSec の管理・DATA USER の pool（`OraclePoolManager._pool_identity`）。古い pool は閉じる |
| データベース | Instant Client の場所（`PLATFORM_ORACLE_CLIENT_LIB_DIR`）・driver mode（NL2SQL） | **再起動が要る**（python-oracledb の Thick mode の初期化はプロセスで 1 回だけ） |
| データベース（Agent） | 起動時に DB が未設定で、後から設定した | **再起動が要る**（`AGENT_RUNTIME_REPOSITORY_BACKEND=auto` の判定と、メモリに読んだ保存データは起動時のまま） |
| ADB 管理 | ADB の OCID・region | 次の要求から |
| （画面から変えない） | 認証ポリシー（`PLATFORM_AUTH_*`）・`PLATFORM_SERVICE_TOKEN_SECRET`・`PLATFORM_PUBLIC_BASE_URL` など | `.env` を書き換えれば次の要求から。ただしログインの試行の回数の鍵（`PLATFORM_SERVICE_TOKEN_SECRET` から作る）は起動時のまま（変えたら 3 製品を再起動する） |

### 同時の保存（#7594）

- **今の値を読んでから書き終えるまでを、保存先の 1 つの lock の中で行い、変えた項目だけを書く。** lock の外で読んだ値や、送られていない項目を書くと、同時に保存したほかの人・worker・製品の変更を前の値で戻す。
- `.env` は `pr_system_settings.env_file.write_env_values` で書く（製品ごとの写しを作らない。DB の変更と失敗時の復元も同じ lock に入れるときは `write_env_values_locked`）。1 つのファイルの全体を置き換える設定は `replace_env_file` で書き、書きかけの内容を読ませない。
- 1 つの DB の行に別々の項目を持つときは、行を `FOR UPDATE` で読み、同じ transaction で書く（NL2SQL は `update_document`）。process の中の lock だけでは、別の worker と重なる。
- **複数の項目をまとめて保存する API（PUT / PATCH）は、編集を始めたときの版を必須にする**（[D-7584](../../docs/decisions/D-7584-refuse-stale-edits.md)。#7588）: 応答に `etag` を載せ、`require_if_match` で受け、同じ lock の中で `ensure_edit_version` → 保存 → メモリへの反映の順に行う（`.env` の設定は `versioned_env_update`。1 つの画面に別々に保存する区画があれば、版も区画ごとに分ける）。版が無い更新の API は `tests/test_edit_version_coverage.py` が失敗させる。

## テストの並列実行（pytest-xdist、#344）

CI は backend の pytest を pytest-xdist で並列に実行する（`uv run pytest -n auto`。Agent は `scripts/check-all.sh` に `PYTEST_ARGS="-n auto"` を渡す）。テストは並列でも直列でも通るように書く。

- 書き出すファイルは `tmp_path` に置く（backend 直下など固定のパスを、別のテストと共有しない）。
- `parametrize` のテスト ID を、実行のたびに変わる値（作成時刻を含む zip / xlsx / docx の bytes 等）から作らない。worker ごとに ID が変わり収集が失敗するので、`ids=` で固定する。
- retry / backoff の待ちは `time.sleep` を直接呼ばず、module 変数などで差し替えられるようにし、テストは conftest で待たない関数にする（例: NL2SQL の `reverse_generation._retry_sleep`）。
- 同時に動かせないテスト（RAG の実 Oracle のテスト）は `xdist_group` で 1 つの worker にまとめる（RAG は `--dist loadgroup` を pyproject の `addopts` に入れている）。

## 共通 trace の基盤

`pr_backend_core.observability.tracing` は専用の OpenTelemetry provider を持つ。API は lifespan、別プロセスの実行 worker は main の起動後に `tracing_lifecycle` を使う。import 時や fork 前に送信用の thread を作らず、他の SDK のグローバル provider を置き換えない。Agent SDK の外部向け tracing を有効にする仕組みではない。

共通の設定は `TracingSettings` と `platform/.env.example` の `PLATFORM_TRACE_*` が正本。設定の変更は各 API / worker の再起動で反映する。OTLP/HTTP の endpoint は traces の完全な URL を指定し、空なら外部へ送らない。送信には SDK の件数に上限のある `BatchSpanProcessor` を使い、アプリの処理を collector の応答待ちにしない。終了の待ち時間にも上限を設ける。実運用の再送・保存・tail sampling は collector 側の構成とあわせて検証する（[SDK の送信処理](https://opentelemetry-python.readthedocs.io/en/stable/sdk/trace.export.html)）。

`observed_span` は実際の実行の範囲に置き、既存の終了イベントから開始・終了を作らない。属性はコードの allowlist だけとし、質問・プロンプト・SQL・引数・結果・例外の本文は含めない。例外は種類だけを記録し、取消は失敗と区別する。usage が取得できない呼び出しの値をゼロで補わない。

プロセスや HTTP の境界へ渡す値は `capture_trace_context` / `attach_trace_context` の traceparent だけとし、認証・actor・baggage と混ぜない。受信した span は親、処理中のローカル span は現在の span としてログに出し分ける。HTTP の SERVER span は最終 body・SSE の終了・切断まで保持する。再開や非同期処理では、親の HTTP span が閉じた後も受け取った context を使える。

`operation_trace` の表示用 `TraceSummary` は、export の sampling と独立して件数の上限まで保持し、欠落・上限超過・外部送信の抽出状態を区別する。永続化するときは製品の既存の所有者判定・排他・fencing の内側で `finish_operation_trace` を使う。異なる実行の記録は確定しない。**trace が処理の唯一の記録で、画面の「処理の経過」はその投影にする（#3226）。** 工程は span で測り、工程の説明・件数・LLM の回数などの表示用のデータは `ObservedSpan.set_display`（`SpanDisplay`: 工程の種類 `kind`・名前の値 `params`・開いて見る詳細 `details`）で span に付ける。`display` は画面の記録（`TraceSummary` と処理の経過のイベント）だけに入れ、OTel へ export しない（export は属性の allowlist だけのまま）。`display` に入れてよいのは処理の経過の段の詳細と同じ範囲（質問から作った検索文・文書名と見出し・抽出した条件など）で、回答の全文・SQL の結果の行・文書の本文は入れない。保存先と見える人は処理の経過と同じ（所有者と system_admin の判定の内側）。実行中は `operation_trace(listener=...)` が span の開始・表示用のデータの変更・終了を知らせ、製品は共通の span の表に書く（下の「共通の span の表」）。実行の外で過ぎた時間（ジョブの待機・承認の待ち）は `record_span` で終わった区間として記録する。表示用の記録は export の設定（無効・endpoint の有無・sampling）に左右されず、export を設定していない process でも作る。span の無い古い形式の記録は実測として扱わず、画面は古い形式であることを示す。**RAG と Agent で実行の記録を持つのは、RAG のチャット・RAG 検索・業務 Agent の実行だけ（NL2SQL は今のまま。#5776）。** その実行のために別の要求で先に済ませた処理（RAG のチャットの送信の前の質問の補完・登録済みQ&Aの候補・確認の候補）のモデルの呼び出し（`gen_ai.chat` / `gen_ai.embeddings` / `gen_ai.rerank`）は、`question_context_token` に暗号化して渡し、送信の記録に実際の時刻のまま工程として残す（`rag/backend/app/rag/model_call_record.py`）。文書の取り込み・Wiki の構築・下書き・接続の確認・品質評価のモデルの呼び出しは実行の記録を作らない（呼び出しが多い・結果そのものを画面で確かめる）。


**共通の span の表（`PLATFORM_TRACE_SPANS`。#3226 の案 A）**: 3 製品の span は 1 つの表に書き、画面は製品の記録の trace id で読んで `PARENT_SPAN_ID` で木にする（業界の分散 tracing の span store と同じ形。実行中の span も、別の process・別の製品の span も読める）。書き込みは `pr_backend_core.observability.trace_store.TraceSpanWriter`（process ごとに 1 つ。lifespan / worker の起動の後に開始）が受け持ち、主の処理は queue に積むだけで DB を待たない。span ごとに最新の状態だけを残してまとめて書き（`PLATFORM_TRACE_STORE_FLUSH_SECONDS` / `_BATCH_SIZE`）、通常の queue（`PLATFORM_TRACE_STORE_QUEUE_SIZE`）が満杯なら span の開始の知らせを捨てる。実行の全体の span と製品の境界の span（`mcp.request` と受けた側の server の span）は別の queue に入れて捨てず、書けなかった span は trace ごとに数え（`TraceSpanWriter.dropped`）、製品は実行を確定するときにその数を製品の記録に保存する（画面は「一部の処理だけを記録しています」）。**最終の状態の正本は製品の記録**で、表に書けなくても製品の記録の状態で見出しを出し、表で実行中のままの span は製品の終端に合わせて閉じる（`trace_progress_events`）。表に入れるのは構造・時刻・状態・allowlist の属性・工程の種類と名前の値（スカラー）だけで、工程の詳細（`SpanDisplay.details`）は製品の記録に置き、行を開いたときに製品の API が判定の内側で返す。読むときは製品の記録を今の判定（「AI 活用」: system_admin は全員、それ以外は自分）で開き、その記録の trace id だけを `fetch_trace_spans(viewer_user_uuid=...)` に渡す（system_admin は全員の span、それ以外は自分が持ち主の span。呼ばれた側の span の持ち主はサービストークンの `sub`）。保存期限は `PLATFORM_TRACE_RETENTION_DAYS`（既定 0 = 無期限。正の値のときだけ、その日数を過ぎた span を消す）。量の目安は 1 回答 20〜50 span・1 日 1,000 回答で 1 年 約 8〜18 GB。

**製品をまたぐ MCP の trace**: Agent は `mcp.request` で W3C の `traceparent` を HTTP header と JSON-RPC の `params._meta`（`mcp_trace_meta`）に入れる。RAG / NL2SQL の `POST /api/mcp` は `mcp_server_trace` の中で処理し、**サービストークンで認証した要求の traceparent だけを親にする**（`params._meta` を優先し、無ければ header）。受けた server の span（`mcp.server`）を表に書くので、Agent の木の下に呼ばれた側の span がつながる。API キーの外部の MCP クライアントとブラウザの traceparent は親にせず新しい trace を始め、来た span context は OpenTelemetry の span link にだけ残す（export する trace の関連。表には入れない。他人の trace に span を差し込めないようにする）。製品の実行（回答・検索・ジョブ）の全体の span は `operation_trace_parent` の中で始め（信頼した MCP の要求の中なら今の trace を続け、それ以外は新しい trace と span link）、別の process で実行するジョブ・Agent の Run は受け付けた要求の traceparent を `traceparent_links` で span link にする（製品ごとに作らない）。MCP の client / server の span は OpenTelemetry の MCP の semantic conventions の `mcp.method.name`（`tools/call` なら `gen_ai.tool.name`）を持ち、利用者向けの処理の経過の木は `tools/call` だけを行にする（#3272）。**span の名前は作った製品が付ける（#3272）**: 製品は `TraceSpanWriter(display_name=...)` に工程の利用者向けの名前（名詞。その製品の画面の工程の名前と同じ）を返す関数を渡し、書き手が `DISPLAY_PARAMS_JSON` の `display_name` に入れる（列は足さない）。処理の経過のイベントは span を書いた製品（`product`）と工程の名前（`display_name`。`params` とは分ける）を持ち、共通の部品は別の製品の span を画面の製品の工程の定義で訳さずに `display_name` で出し、製品の境目の行に製品名を添える（画面の製品は `createTraceDetailsLabels(t, { product })`）。画面は共通の `useTraceProgressSnapshot`（実行中の読み直し・1 回の読み出しの上限・終わった直後の書き終わりを待つ読み直し・`dropped_spans`）で読み、一部だけの記録は `ChatProgress` / `RunTimelineSection` の `partial` に渡す。

GenAI の属性は semantic conventions 1.44.0 の `gen_ai.operation.name` / `gen_ai.provider.name` / model / tool / usage を採用する。仕様は Development のため、互換性の判断と属性の allowlist は共通層に置く。`cached_tokens` は入力の内数、`reasoning_tokens` は出力の内数として扱い、合計へ重ねて足さない。DB 内の Select AI は呼び出せた DB の区間だけを記録し、見えない provider の token を推定しない。

Agent の既存の終了イベントは実行 span とは別の log として扱う。`AGENT_OPENTELEMETRY_ENDPOINT` はイベントの OTLP/HTTP logs（`/v1/logs`）へ送り、実測 trace は `PLATFORM_TRACE_OTLP_ENDPOINT`（`/v1/traces`）へ送る。従来の traces の URL を設定していた場合、イベントの送信先を logs に変更する。webhook / Langfuse のイベント連携も、通常送信から件数に上限のある queue を使う。再送は失敗した送信先に限り、停止では共通の待ち時間の上限まで待つ。配送の満杯・再送・送信完了は `agent_trace_deliveries_total` で確認する。サンプルで落とした失敗イベントだけを完全な trace として残す例外は設けない。

表示用の span summary は Run / job / 実行履歴の既存 JSON に保存し、既存の所有者と system_admin の参照判定を通す。RAG の回答保存中の snapshot は未終了の span を作らず partial とする。実行履歴と完了した応答には実測済みの記録を渡す。Agent の承認前後の実行区間は `trace_segments` に保存し、同じ Run ID と trace ID で対応付ける。保存する区間と span の上限は `PLATFORM_TRACE_UI_MAX_SEGMENTS` / `PLATFORM_TRACE_UI_MAX_SPANS` で設定し、欠落を完全として表示しない。


## 実行環境とログイン認証

3 製品は `pr_backend_core.config.RuntimeSettings` を使う。環境は共通の `platform/.env` の `PLATFORM_ENVIRONMENT`（`local` / `staging` / `production`）、認証方式は `PLATFORM_AUTH_MODE`（`local` / `authenticated`）で指定する。コードと `.env.example` の既定値は `staging` + `authenticated`。環境変数で渡す場合も同じ名前を使う。

- `local` + `local` を明示したときだけ、全権限のローカル利用者でログインを省略する。
- `staging` と `production` は `authenticated` と `PLATFORM_AUTH_COOKIE_SECURE=true` を必須にする。readiness の安全検査とサービス制御の可否もこの区分を使う。
- `is_production` は正式な本番の識別、`is_deployed` は検証・本番に共通の安全検査に使う。個別に文字列を判定しない。
- `dev` / `development` / `prod` や認証方式の `production` は受け付けない。旧い製品別の環境・認証・DEBUG 変数は読まない。

### 既存環境の更新

1. 共通 `.env` に `PLATFORM_ENVIRONMENT=staging`（正式な本番は `production`）、`PLATFORM_AUTH_MODE=authenticated`、`PLATFORM_AUTH_COOKIE_SECURE=true` を設定する。
2. 各製品の `.env` から `RAG_ENVIRONMENT` / `NL2SQL_ENVIRONMENT` / `AGENT_ENVIRONMENT`、`RAG_AUTH_MODE` / `AGENT_AUTH_MODE`、`NL2SQL_APP_AUTH_ENABLED` / `NL2SQL_DEBUG` を削除する。旧値への互換は持たない。
3. 古いコードが `.env` を再読込して免ログインに切り替わらないよう、旧変数の削除はコード更新とサービスの停止・再起動を一体で行う。秘密の値は表示・commit しない。
4. HTTPS と3製品のログイン、`/api/ready`、サービス管理の環境表示を確認する。

Terraform の環境入力は3製品共通の `platform_environment`（既定 `staging`）を使う。staging / production で HTTPS を無効にした構成は配備前に拒否する。

チャット添付の初期配備は 3 製品とも無効です。製品ごとに設定 API で有効化した保存値は再配備でも維持します。`.env` に有効化の既定値は置きません。

### 監査ログ（#7231）

3 製品のアクセスと操作を、共通の表 `PLATFORM_AUDIT_LOGS` に 1 件ずつ記録する（決定は [D-7231](../../docs/decisions/D-7231-one-audit-log.md)）。

- **記録する場所は 1 つ**: `AuditLogMiddleware` が応答の終わりに、route・利用者・対象・結果から 1 件を作る。各 API では記録しない。対象の名前だけを `pr_backend_core.observability.audit_target.set_audit_target(name=...)` で渡す（本文は渡さない）。
- **操作の名前**: 共通の API は `COMMON_AUDIT_EVENTS`、製品の API は `app/security/audit_events.py`。更新系の API に名前が無いと、製品の `test_audit_events.py` が失敗する。読み取りのように記録しない POST は `NOT_RECORDED`。
- **ダウンロード**: 添付（`Content-Disposition: attachment`）で返した応答は、表に名前が無くても「ファイルをダウンロード」で必ず記録する。分かる名前にするため、ファイルを返す GET も表に載せる。画面の表示にも使う GET は `download(画面, 操作)` にし、添付で返したときだけ記録する。ブラウザ側でファイルを作る JSON の GET は `operation(...)` で載せる。
- **HTTP 200 の後の失敗**: 応答の途中の例外は、middleware が失敗にする。SSE の `error` イベントのように例外を外へ出さない処理は `set_audit_target(failed=True)` を呼ぶ。
- **詳しい行（#7232）**: 要求の 1 行で足りないもの（管理 SQL の文の種類・影響行数・全文、Agent のツールの実行）は、製品が `AuditLogEntry` を作って書く。書けなかったことを操作した人へ伝える操作は `audit_log.record_now(...)`（書けないと例外）、止めない処理は `audit_log.record(...)`（背景）を使う。同じ要求の中で `record_now` で書けば、middleware は同じ結果の要求の行を足さない（`record` では要求の行も残る）。
  - `detail` は、監査ログを見られる人すべてに出す項目（種類・件数・時間だけ。本文を入れない）。`restricted` は SQL の全文のように**システム管理者だけが読める**内容で、一覧と CSV には出さず、`GET /api/audit-logs/{log_id}` が system_admin のときだけ返す。
  - 種類 `ai` は AI のツールの実行。対象に業務 Agent の名前と実行の ID を入れ、引数と結果は入れない（詳細は実行履歴で見る）。
- **書き込みは背景の thread**: 操作の応答は DB を待たない。DB の接続の障害は 300 秒まで再送し、それ以外の失敗は 1 件ずつ書き直して書けない行だけを捨てる。書けなかった件数と理由を `audit_log_lost` に出す（記録の中身は出さない）。プロセスの異常終了では、書く前の記録を失う。
- **製品の終了**: lifespan の終わりに、接続 pool を閉じる前に `audit_log.close()` を呼ぶ。
- **画面を開いた記録**: frontend の `usePageViewRecorder` が、開く権限（`menu.*`。読み取りだけの権限など、ほかの権限で開く画面は `screenPermissions` で渡す）が変わったときに `POST /api/audit-logs/page-views` を送る。画面の名前は backend が権限カタログから決める。
- **保存期間**: `PLATFORM_AUDIT_LOG_RETENTION_DAYS`（既定 400、0 は無期限）。書き手の thread が 1 日 1 回消す。システムテーブルの再作成では消さない。削除した利用者の名前（`PLATFORM_DELETED_USERS`。[D-7684](../../docs/decisions/D-7684-keep-deleted-user-names.md)）も、同じ期間・同じ時に消す。

### ユーザーの CSV からの取り込み（#7233）

決定は [D-7233](../../docs/decisions/D-7233-users-from-csv.md)。処理は `pr_system_settings.auth.user_import`（読み取りと差分）と `AuthService`（権限・反映）にあり、3 製品で同じ。

- **2 段階**: `POST /api/security/users/import/preview` が誤りか変更の一覧と `digest` を返し、`POST /api/security/users/import` は、同じ CSV から計算し直した `digest` が一致するときだけ 1 つの transaction で反映する。確認の後にユーザーが変わっていれば 409 で、確認からやり直す。
- **列**: `PLATFORM_USERS` の `DEPARTMENT`・`GROUP_NAME`・`REGISTRATION_SOURCE`（`MANUAL` / `CSV`）・`IMPORT_DISABLED_AT`。以前からいるユーザーは `MANUAL`。共通の表なので、どの製品の初期化でも足す。
- **CSV の列名**: `PLATFORM_USER_IMPORT_COLUMNS`（職員番号・氏名・所属部門・所属グループの順に 4 つ）。職員番号がログイン ID になる。
- **自動の削除**: 監査ログの書き手の thread が 1 日 1 回、CSV に無くて無効にしてから 30 日を過ぎたユーザーを消す。
- **未発行のパスワード**: 取り込んだユーザーは hash の代わりに `!` を持ち、どのパスワードでもログインできない（応答と時間は、存在しないユーザーと同じ）。一括発行の API は 1 回 50 人まで（hash の計算に時間がかかる）で、画面が分けて送る。まとめての発行は、無効な人・自分のパスワードに変えた人・初期管理者・操作者が管理できない人を飛ばし、ほかの人への発行は止めない。
- **監査**: 取り込みは 1 人 1 行、発行は対象のログイン ID を残す。監査ログには、そのときの所属も残る。

### 質問テンプレート（#7273）

決定は [D-7273](../../docs/decisions/D-7273-question-templates.md)。処理は `pr_system_settings.question_templates`（3 製品が `build_question_templates_router` で同じ API を持つ）、保存は共通の表 `PLATFORM_QUESTION_TEMPLATES`。

- **共通と個人**: `OWNER_USER_UUID` が NULL の行は「共通」、値のある行はその利用者の「個人」。共通の作成・変更・削除は`ai_use.question_templates.manage`（無ければ 403）、個人は「AI 活用」の見え方の規則（他人は 404、system_admin は閲覧と削除だけ）。
- **選ぶための一覧**: `GET /api/question-templates?usable=true` は、system_admin にも「共通」と自分の「個人」だけを返す。管理の画面（`usable` なし）は見える範囲の全部を返す。並びは名前の順。
- **変更の衝突**: 更新は本文の `version`、削除は `If-Match` で確かめ、違えば 409。
- **出力**: `GET /api/question-templates/export`（絞り込みの全件）と `/{template_id}/export`。`format` は `docx` / `csv`。CSV は `pr_system_settings.csv_export`（監査ログの CSV と同じ BOM と式の無害化）。
- **監査**: 登録・更新・削除・ダウンロードを残す。本文と、個人のテンプレートの名前は残さない。
- 共通の表なので、どの製品の初期化でも作り、システムテーブルの再作成では消さない。

### 軌跡の本文を記録するか（#3901）

運用設定「軌跡の記録」は3製品で1つの値を共有する。`PLATFORM_TRACE_RECORDING_SETTINGS` の単一の行を使い、未設定・読み出し失敗は無効。短い cache で読み、新しい span の開始時に判断を固定する。span の開始（event loop の上）では DB を待たない: cache の値をすぐ返し、期限切れの読み直しは背景の thread で 1 本だけ行い、その間は最後に読めた値、プロセスでまだ一度も読めていない間は無効とする（#5140・#5181）。入力・出力・返却された思考・Schema と本文の診断詳細を対象とし、無効時はコピー・機密除去・serialize の前に止める。構造・時刻・状態・モデル・usage・内容を含まないエラー種別は記録する。通常の業務記録と既存の trace は削除しない。API / worker の tracing lifecycle に共通の provider を注入し、backend_core は system_settings_backend を import しない。
