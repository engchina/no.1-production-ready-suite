---
title: "NL2SQL データ準備 全機能テスト仕様・テストデータ"
version: 1.3.0
status: approved
owner: nl2sql
created: 2026-08-12
updated: 2026-12-11
---

# NL2SQL データ準備 全機能テスト仕様・テストデータ

この文書は、画面左ナビの **データ準備** セクションの機能を手動/E2E/API で検証するための Markdown 版テスト仕様です。テストデータ本体は [docs/test-data/nl2sql-data-preparation/README.md](./test-data/nl2sql-data-preparation/README.md) を起点に配置しています。

## 対象機能

並びと名前は `frontend/src/components/layout/nav-config.ts` の `nav.section.prepare` と `frontend/src/lib/i18n.ts` の文言。API の path は `/api/nl2sql` の下。

| メニュー | 主な検証範囲 | 主要 API |
|---|---|---|
| DB 管理チャット | **このテスト仕様の対象外**。仕様は [db-admin-chat.md](./db-admin-chat.md)、確かめるテストは `backend/tests/test_nl2sql_db_admin_chat*.py`・`test_db_admin_chat_corrections.py` と `frontend/tests/e2e/db-admin-chat.spec.ts` | `POST /db-admin-chat/generate`, `POST /db-admin-chat/execute`, `GET /db-admin-chat/conversations` |
| 管理 SQL を実行 | SELECT/WITH、確認済み DML/DDL/PLSQL、SQL ファイル読込、確認語、部分成功 | `POST /db-admin/execute` |
| テーブルの管理 | 一覧/検索/絞込/並び替え、詳細、DDL 後追い取得、正確件数、作成、表形式取込、列情報 Excel のダウンロード、削除 | `GET /db-admin/objects`, `GET /db-admin/tables/{table_name}`, `POST /db-admin/statements`, `POST /db-admin/import-tabular`, `POST /db-admin/drop-table` |
| ビューの管理 | 一覧/詳細/作成/削除、JOIN/WHERE 抽出、列情報 Excel のダウンロード | `GET /db-admin/views/{view_name}`, `POST /db-admin/extract-join-where`, `POST /db-admin/drop-view` |
| データの管理 | テーブル/ビュー表示、WHERE/limit、Excel のダウンロード、既存表 CSV 取込、合成データの生成・確認・適用・破棄 | `POST /db-admin/preview-data`, `POST /db-admin/upload-csv`, `POST /synthetic-data/runs`, `GET /synthetic-data/runs/{run_id}`, `POST /synthetic-data/runs/{run_id}/apply` |
| コメント管理 | 対象選択、構造/サンプル取得、COMMENT SQL 生成、実行、policy block | `POST /metadata-samples`, `POST /comments/generate-sql`, `POST /db-admin/statements` |
| アノテーション管理 | 対象選択、構造/サンプル取得、ANNOTATIONS SQL 生成、実行、policy block | `POST /annotations/generate-sql`, `POST /db-admin/statements` |
| ドメイン管理 | 対象選択、構造/サンプル/既存ドメイン取得、作成・更新・再作成・削除の SQL 生成、実行、policy block | `POST /domains/inventory`, `POST /domains/generate-sql`, `POST /db-admin/statements` |
| 用語・同義語 | Excel 取込/出力、プレビュー、ページング、エラー表示 | `GET /legacy-learning-material`, `POST /legacy-learning-material/terms/import`, `GET /legacy-learning-material/terms/export.xlsx` |
| 共通ルール | Excel 取込/出力、プレビュー、ページング、エラー表示 | `POST /legacy-learning-material/rules/import`, `GET /legacy-learning-material/rules/export.xlsx` |
| サンプルデータ管理 | サンプルの種類（人事・売上・問い合わせ）ごとの状態、tables/views/data/all 取込、削除、確認語 | `GET /sample-data`, `POST /sample-data/import`, `POST /sample-data/delete` |

DB 管理チャットを対象外にする理由: 会話・生成・文ごとの実行・確認語・止める文の仕様が [db-admin-chat.md](./db-admin-chat.md) にあり、専用の自動テストがある。この文書の fixture は DB 管理チャットの API の応答を持たないので、同じ確認を 2 か所に書かない。

**確かめた範囲（2026-12-07、#6192）**: 全部の項目（共通・各メニューの表の 73 項目）と「前提条件」「テストデータ準備」「後片付け」の手順を、今のコードと 1 件ずつ突き合わせた。正本にしたのは、画面の部品（`frontend/src/features/nl2sql/pages/*.tsx`・`components/`・`SyntheticReview.tsx`）、画面の文言の辞書（`frontend/src/lib/i18n.ts` と共有の `platform/packages/system-settings/src/**/messages.ts`）、backend の応答とエラー文（`backend/app/features/nl2sql/service.py`）。表の中の「」の語は画面の文言で、辞書の値と script で照らした（辞書に無い文言は 0 件）。backend が返す文（警告・エラー）は `コード` の形で書き、backend の文の値と照らした。画面を実際に操作して確かめてはいない。期待結果のうち、Oracle の実行結果（件数・作られる object）とモデルの出力（AI の生成・Select AI の SQL）は、コードでは確かめられないので、テストデータと backend の処理の形から書いた。e2e の spec（`frontend/tests/e2e/` の下）が同じ操作と期待を確かめる項目には、期待結果の末尾に spec のファイル名を添えた（spec は API を mock するので、Oracle の実行の結果は確かめない）。手順の文言が画面と違うときは、画面と各機能の仕様を正とする。

## 前提条件

- ローカル DEBUG または `SYSTEM_ADMIN` 相当のユーザーでログインしていること。
- 破壊的操作や更新操作は、画面に表示される確認語と完全一致する入力が必要。
- 汎用の管理 SQL、テーブル/ビュー作成カード、コメント/アノテーション実行カードは `ADMIN_EXECUTE` を要求する。
- テーブル削除/ビュー削除/CSV 既存表取込など、対象名確認を要求する操作は `ADMIN_EXECUTE` では代替できない。対象名そのものを入力する。
- 実 Oracle 実行を検証する場合は `NL2SQL_RUNTIME_MODE=oracle` が必要。未設定時は mutating 操作が `requires_oracle` 警告を返すことを確認する。
- DDL/COMMENT/ALTER 後は schema refresh job が投入され、一覧や詳細に反映されることを確認する。

## テストデータ準備

1. 再実行時だけ [00_cleanup.sql](./test-data/nl2sql-data-preparation/sql/00_cleanup.sql) を「管理 SQL を実行」から `ADMIN_EXECUTE` 付きで流す。
2. [01_create_base_schema.sql](./test-data/nl2sql-data-preparation/sql/01_create_base_schema.sql) を実行する。
3. [02_insert_base_data.sql](./test-data/nl2sql-data-preparation/sql/02_insert_base_data.sql) を実行する。
4. [03_create_views.sql](./test-data/nl2sql-data-preparation/sql/03_create_views.sql) を実行する。
5. 任意で [04_comments.sql](./test-data/nl2sql-data-preparation/sql/04_comments.sql) と [05_annotations.sql](./test-data/nl2sql-data-preparation/sql/05_annotations.sql) を実行する。
6. 「テーブルの管理」などの管理画面の「DB 構造を再取得」を実行する。
7. 「用語・同義語」に `learning/terms.xlsx`、「共通ルール」に `learning/rules.xlsx` を取り込む。

基準件数:

| オブジェクト | 期待件数 |
|---|---:|
| `TD_NL2SQL_DEPARTMENTS` | 4 |
| `TD_NL2SQL_CUSTOMERS` | 6 |
| `TD_NL2SQL_PRODUCTS` | 6 |
| `TD_NL2SQL_ORDERS` | 8 |
| `TD_NL2SQL_ORDER_LINES` | 12 |
| `TD_NL2SQL_AUDIT_EVENTS` | 2 |
| `V_TD_NL2SQL_ORDER_SUMMARY` | 8 |
| `V_TD_NL2SQL_CUSTOMER_SALES` | 6 |
| `V_TD_NL2SQL_OPEN_ORDERS` | 5 |

## 共通テスト観点

| ID | 観点 | 手順 | 期待結果 |
|---|---|---|---|
| DP-COM-001 | 権限 gate | `SYSTEM_ADMIN` で各メニューを開く | 「データ準備」のメニューが表示され、画面にアクセスできる |
| DP-COM-002 | DB 未設定 gate | DB 接続未設定状態でデータ準備画面を開く | 画面の代わりに「データベースの接続情報が未設定です」の案内（DatabaseGate）が表示され、画面の操作はできない。案内からデータベース設定を開ける（e2e: `database-gate.spec.ts`。開く画面は業務プロファイル） |
| DP-COM-003 | 更新確認語 | 更新系の操作で「実行確認語」を空・不一致にする | 実行ボタンが押せない。API に直接送ると `confirmation_required` の状態（画面の表示は「確認語待ち」）で実行しない |
| DP-COM-004 | 処理中表示 | 一覧の取得・取込・実行の最中に画面を見る | `ProcessingIndicator`（経過時間つき）または Skeleton が表示され、古い空状態と重ならない |
| DP-COM-005 | エラー表示 | 一覧の API（`GET /db-admin/objects`）を 400/500/timeout に mock する | 失敗の案内（例: 「テーブル一覧の読込に失敗しました。」）と「再試行」が表示され、再試行で取り直せる（e2e: `db-admin-object-list-height.spec.ts`） |
| DP-COM-006 | ファイル拡張子 | 「管理 SQL を実行」の SQL ファイルの欄へ対象外の拡張子をドロップする | 「このファイルは読み込めません。.sql または .txt ファイルを選択してください。」が表示され、入力済みの SQL は壊れない（e2e: `nl2sql-workflows.spec.ts`） |

## 管理 SQL を実行

| ID | データ | 手順 | 期待結果 |
|---|---|---|---|
| DP-SQL-001 | `sql/06_admin_select.sql` | 「SQL ファイル」で読み込み、「取得件数上限」のまま「SQL 実行」 | 単一の SELECT なので「実行確認語」の欄は出ない。結果の表に 8 行が出る（応答は `executed=true`・`committed=false`）（e2e: `nl2sql-workflows.spec.ts`） |
| DP-SQL-002 | `sql/07_admin_confirmed_dml_batch.sql` | 読み込んで、確認語を入れずに実行を試す | 「実行確認語」の欄（期待値 `ADMIN_EXECUTE`）が出て、「SQL 実行」は押せない（e2e: `nl2sql-workflows.spec.ts`） |
| DP-SQL-003 | 同上 | `ADMIN_EXECUTE` 入力後に「SQL 実行」 | DML だけの複数の文として実行され、「実行済み」「コミット済み」が表示される。`TD_NL2SQL_AUDIT_EVENTS` が 1 件増える（e2e: `nl2sql-workflows.spec.ts`） |
| DP-SQL-004 | `sql/08_admin_partial_success_dml.sql` | `ADMIN_EXECUTE` 付きで実行 | 「一部実行」「コミット済み」。1 文目は「成功」、重複 PK の 2 文目は「エラー」で、警告 `部分的に成功しました(1/2 件)。` が出る（成功した文だけ commit）（e2e: `nl2sql-workflows.spec.ts`） |
| DP-SQL-005 | `sql/negative_mixed_select_and_dml.sql` | `ADMIN_EXECUTE` 付きで実行 | 「ブロック」。各文に `複数 statement 実行に SELECT は含められません。` が出て、commit されない |
| DP-SQL-006 | 空 SQL | SQL を空のまま「SQL 実行」を押す | 欄の直下に「管理 SQL を入力してください。」が出て、API は呼ばれない（e2e: `nl2sql-workflows.spec.ts`） |
| DP-SQL-007 | `.md` ファイル | SQL ファイルの欄へドロップする | 「このファイルは読み込めません。.sql または .txt ファイルを選択してください。」が表示される（e2e: `nl2sql-workflows.spec.ts`。ドロップするのは `.csv`） |

## テーブルの管理

| ID | データ | 手順 | 期待結果 |
|---|---|---|---|
| DP-TBL-001 | setup 済み schema | 「テーブル一覧」の「検索」に `TD_NL2SQL` を入れる | `TD_NL2SQL_*` のテーブルが表示される（e2e: `db-admin-object-list-height.spec.ts`） |
| DP-TBL-002 | `TD_NL2SQL_ORDERS` | 一覧の名前を押して詳細を開く | 「列情報」のタブに列が出て、見出しに対象名・行数・コメントが表示される（e2e: `table-management-list-detail.spec.ts`） |
| DP-TBL-003 | 同上 | 「DDL」のタブを開く | 「列情報」では DDL を取得せず、「DDL」のタブを初めて開いたときに後追いで取得して表示する（e2e: `db-admin-object-list-height.spec.ts`） |
| DP-TBL-004 | 同上 | 「正確な件数を取得」 | `COUNT(*)` の行数 8 が表示される（e2e: `table-management-list-detail.spec.ts`） |
| DP-TBL-005 | 同上 | 「列情報 Excel をダウンロード」 | 列情報の `<所有者>_td_nl2sql_orders_columns.xlsx`（所有者が分からないときは `td_nl2sql_orders_columns.xlsx`）が download され、「ファイルをダウンロードしました。」が出る（e2e: `nl2sql-workflows.spec.ts`） |
| DP-TBL-006 | table create | 「テーブル作成」で `CREATE INDEX ...` を入れ、`ADMIN_EXECUTE` で「SQL 実行」 | policy `table_ddl` で「ブロック」。`禁止された操作です。CREATE TABLE / COMMENT ON / DROP TABLE のみ実行できます。` が出る |
| DP-TBL-007 | `import/td_nl2sql_table_import.csv` / `.xlsx` | 「Excel/CSV 取込(新規テーブル)」で「Oracle 表名」=`TD_NL2SQL_IMPORTED_QUOTES`、ファイルを選ぶ（`.xlsx` は「Sheet 名」も入れる）。「DDL とデータをプレビュー」の後、確認語 `ADMIN_EXECUTE` で「取込を実行」 | 新規の表が作成され、結果に表名が出る（e2e: `nl2sql-workflows.spec.ts`） |
| DP-TBL-008 | 同上 | 同じ表名でもう一度取り込む | ORA-00955 のエラーと復旧の手順が取込のフォームの中に出て、入力した表名は残る（e2e: `nl2sql-workflows.spec.ts`） |
| DP-TBL-009 | `TD_NL2SQL_IMPORTED_QUOTES` | 行の「削除」で開く「DROP TABLE の確認」の「実行確認語」に `ADMIN_EXECUTE` を入力 | 確認語は対象名（画面に出る `<所有者>.TD_NL2SQL_IMPORTED_QUOTES`）の完全一致なので、「Drop 実行」は押せないまま。API に直接送ると `ADMIN_EXECUTE では代替できません` を含む `confirmation_required` |
| DP-TBL-010 | 同上 | 「DROP TABLE の確認」の「実行確認語」に画面に出る対象名を入力し「Drop 実行」 | 「…を削除しました。」の通知が出て、一覧から消える（e2e: `nl2sql-workflows.spec.ts`） |

## ビューの管理

| ID | データ | 手順 | 期待結果 |
|---|---|---|---|
| DP-VIEW-001 | setup 済み views | 「ビュー一覧」の「検索」に `V_TD_NL2SQL` を入れる | 3 views が表示される（e2e: `db-admin-object-list-height.spec.ts`） |
| DP-VIEW-002 | `V_TD_NL2SQL_OPEN_ORDERS` | 詳細を開き「列情報」「DDL」のタブを見る | 列と DDL が表示される（e2e: `table-management-list-detail.spec.ts`） |
| DP-VIEW-003 | 同上 | 詳細の「JOIN・WHERE 条件」のタブで「AI で抽出」 | 「結合条件 (JOIN)」に JOIN 条件、「抽出条件 (WHERE)」に `STATUS IN (...)` / `TOTAL_AMOUNT > 0` が出て、「SQL構造解析結果」を開ける。Enterprise AI 未設定時は「規則ベース（AI 未使用）」で、警告 `OCI Enterprise AI が未設定のため deterministic 抽出を使用しました。` が出る（e2e: `nl2sql-workflows.spec.ts`） |
| DP-VIEW-004 | view create | 「ビュー作成」で `CREATE OR REPLACE VIEW V_TD_NL2SQL_REVIEW_QUEUE ...` を入れ、`ADMIN_EXECUTE` で「SQL 実行」 | policy `view_ddl` で view が作成され、DB 構造の同期の後に一覧へ出る（e2e: `nl2sql-workflows.spec.ts`） |
| DP-VIEW-005 | drop view | 「DROP VIEW の確認」の「実行確認語」に `ADMIN_EXECUTE` | 確認語は対象名の完全一致なので、「Drop 実行」は押せないまま |
| DP-VIEW-006 | drop view | 「DROP VIEW の確認」の「実行確認語」に画面に出る対象名を入れ「Drop 実行」 | 「…を削除しました。」の通知が出て、一覧から消える（e2e: `nl2sql-workflows.spec.ts`） |

## データの管理

| ID | データ | 手順 | 期待結果 |
|---|---|---|---|
| DP-DATA-001 | `TD_NL2SQL_ORDERS` | 「テーブル・ビューデータの表示」の一覧で対象を選び、「取得件数上限」を 5 にして「データを表示」 | 5 行まで表示（行数の上限は取得の fetch 上限で効かせ、SQL へ `FETCH FIRST` は付けない）（e2e: `data-management-list-detail.spec.ts`） |
| DP-DATA-002 | `TD_NL2SQL_ORDERS` | 画面に WHERE の欄は無い（画面は `where_clause` を空で送る）。API `POST /db-admin/preview-data` に `where_clause`=`STATUS = 'NEW'` を送る | 2 行が返る |
| DP-DATA-003 | `api/preview_invalid_where.json` | 同じく API に直接送る（`where_clause` に `;` を含む） | 400。`WHERE 句に複数 statement は指定できません。` |
| DP-DATA-004 | `V_TD_NL2SQL_ORDER_SUMMARY` | 表示して「Excel をダウンロード」 | `<所有者>_v_td_nl2sql_order_summary_preview.xlsx` に `data` と `query` の sheet（e2e: `nl2sql-workflows.spec.ts`。ファイル名だけ） |
| DP-DATA-005 | `import/td_nl2sql_orders_delta.csv` / `.xlsx` | 「Excel/CSV アップロード(既存テーブル)」で「アップロード先テーブル」=`TD_NL2SQL_ORDERS`、「アップロードモード」=「INSERT(追記)」、「実行確認語」に画面に出るテーブル名を入れ「アップロード実行」 | 2 行 inserted、件数が 10 になる（e2e: `nl2sql-workflows.spec.ts`。送る内容だけ） |
| DP-DATA-006 | `import/td_nl2sql_orders_delta_extra_column.csv` | 同じ手順でアップロード | 結果の「不一致列」に `MEMO_FOR_TEST` が出る（e2e: `nl2sql-workflows.spec.ts`） |
| DP-DATA-007 | `import/td_nl2sql_orders_bad_type.csv` | 同じ手順でアップロード | 数値/日付不正の行が「行エラー(先頭5件)」に表示される |
| DP-DATA-008 | 合成データ | 「合成データ生成」で「Profile」を選び「テーブル一覧を取得」、table を 1 つ選ぶ。確認語に table 名を入れて「生成開始」 | `POST /synthetic-data/runs` が 202 で生成の記録（run）を返し、「生成状況」が「受付済み・開始を待っています」→「生成中」→「合成データの生成が完了しました」に進む。完了の後、確認用データ（今回生成した行だけ）が表示され、確認語と確認ダイアログで「確認したデータを適用」、または「確認用データを破棄」できる。対象の表へは適用するまで書き込まない（[synthetic-data-generation.md](./synthetic-data-generation.md)）。Select AI の Credential が無いと受付の前に 409（e2e: `nl2sql-workflows.spec.ts`。確認と適用） |
| DP-DATA-009 | 合成データ複数 table | 2 tables 選択。confirmation=`ADMIN_EXECUTE` | 受付・適用とも、複数 table では `ADMIN_EXECUTE` が期待確認語になる（e2e: `nl2sql-workflows.spec.ts`。適用） |
| DP-DATA-010 | `DATE` の列に `01/05/2027` だけの CSV / `01/05/2027` と `01/31/2027` の CSV | 同じ手順でアップロード | 前者は日/月と月/日を決められないので行エラーになり、`YYYY-MM-DD` の形を案内する。後者は 2 行とも月/日として入る（`test_tabular_import_values.py`） |

## コメント管理

| ID | データ | 手順 | 期待結果 |
|---|---|---|---|
| DP-COMMENT-001 | `TD_NL2SQL_CUSTOMERS`, `V_TD_NL2SQL_CUSTOMER_SALES` | 「対象選択」で複数選択し「情報を取得」 | 「構造情報」「主キー情報」「外部キー情報」「サンプルデータ」が入力欄へ反映（e2e: `nl2sql-workflows.spec.ts`） |
| DP-COMMENT-002 | 同上 | 「入力確認・SQL生成」で「SQL 生成」 | policy `comment_sql` の文（`COMMENT ON TABLE` / `COMMENT ON COLUMN`。ビューも `COMMENT ON TABLE`、MV は `COMMENT ON MATERIALIZED VIEW`）だけが生成される（e2e: `nl2sql-workflows.spec.ts`） |
| DP-COMMENT-003 | 生成 SQL | 「SQL実行」で `ADMIN_EXECUTE` を入れ「SQL 実行」 | success、DB 構造の再取得の job が投入される（e2e: `nl2sql-workflows.spec.ts`。送る内容だけ） |
| DP-COMMENT-004 | `DROP TABLE TD_NL2SQL_CUSTOMERS` | 「SQL実行」の「SQL(セミコロン区切りで複数文を入力可能)」へ貼り付けて実行 | policy `comment_sql` で「ブロック」。`禁止された操作です。COMMENT ON TABLE/COLUMN/MATERIALIZED VIEW のみ実行できます。` |
| DP-COMMENT-005 | 行がなくコメントもない合成の表 | 「情報を取得」して「SQL 生成」 | 値の例が空でも、表・列の構造からコメントの SQL を生成できる |

## アノテーション管理

| ID | データ | 手順 | 期待結果 |
|---|---|---|---|
| DP-ANN-001 | `TD_NL2SQL_ORDERS` | 「対象選択」、「情報を取得」、「SQL 生成」 | `ALTER TABLE ... ANNOTATIONS` または `MODIFY (... ANNOTATIONS ...)`（e2e: `nl2sql-workflows.spec.ts`） |
| DP-ANN-002 | 生成 SQL | 「SQL実行」で `ADMIN_EXECUTE` を入れ「SQL 実行」 | success。素の `ADD` は `ADD IF NOT EXISTS` へ正規化され再実行安全（e2e: `nl2sql-workflows.spec.ts`。送る内容だけ） |
| DP-ANN-003 | 不正 annotation | 「SQL実行」に `ALTER TABLE TD_NL2SQL_ORDERS DROP COLUMN STATUS` を入れて実行 | policy `annotation_sql` で「ブロック」 |
| DP-ANN-004 | view annotation | `V_TD_NL2SQL_OPEN_ORDERS` を選び「SQL 生成」→「SQL 実行」 | `ALTER VIEW ... ANNOTATIONS` が実行できる |
| DP-ANN-005 | view 列 annotation | `V_TD_NL2SQL_OPEN_ORDERS` の列 | `ALTER VIEW ... MODIFY (<列> ANNOTATIONS (...))` が生成・実行できる(MV 列は生成されない) |
| DP-ANN-006 | 語彙 | `TD_NL2SQL_ORDERS` の STATUS 列(サンプルあり) | `"DESCRIPTION"` / `"ALIASES"` / `"VALUES"` / `"UNITS"` / `"JOIN COLUMN"` が生成され、`data_type` / `nullable` / `sample_*` は生成されない。ドメイン付き列には `"JOIN COLUMN"` 等の表固有情報だけ |
| DP-ANN-007 | Select AI 連携 | 業務プロファイルの「アノテーションを利用」をオンにして SQL 生成 | `DBMS_CLOUD_AI.GENERATE(action=>'showprompt')` に annotation が含まれ、コード値(例: `'A'`)の WHERE 条件が正しく生成される（実 Oracle と Select AI の環境でだけ確かめられる） |

## ドメイン管理

| ID | データ | 手順 | 期待結果 |
|---|---|---|---|
| DP-DOM-001 | `TD_NL2SQL_CUSTOMERS`, `TD_NL2SQL_ORDERS` | 「対象選択」、「情報を取得」、「操作」=「作成(新規ドメインと関連付け)」で「SQL 生成」 | 共通列(例: `CUSTOMER_ID`)の `CREATE DOMAIN IF NOT EXISTS ... ANNOTATIONS ("DESCRIPTION" ...)` と各表の `ALTER TABLE ... MODIFY (<列>) ADD DOMAIN <ドメイン>` |
| DP-DOM-002 | 生成 SQL | 「SQL実行」で `ADMIN_EXECUTE` を入れ「SQL 実行」 | success。`USER_TAB_COLS.DOMAIN_NAME` と `USER_ANNOTATIONS_USAGE` に継承 annotation が載る。CREATE DOMAIN 単独では DB 構造の再取得の job を投入しない |
| DP-DOM-003 | 列型変更だけの MODIFY | 「SQL実行」に `ALTER TABLE TD_NL2SQL_ORDERS MODIFY (STATUS VARCHAR2(40))` を入れて実行 | policy `domain_sql` で「ブロック」(DOMAIN 句が無い) |
| DP-DOM-004 | 単一テーブル | `TD_NL2SQL_ORDERS` のみ選択、Enterprise AI 未設定で「作成(新規ドメインと関連付け)」の「SQL 生成」 | 警告 `deterministic のドメイン候補はありません。` が出る。SQL 欄は空で実行不可 |
| DP-DOM-005 | 関連付け解除 | 「SQL実行」に `ALTER TABLE TD_NL2SQL_ORDERS MODIFY (CUSTOMER_ID) DROP DOMAIN` → `DROP DOMAIN CUSTOMER_ID_D` を入れて実行 | いずれも policy `domain_sql` で実行できる |
| DP-DOM-006 | 既存ドメイン | DP-DOM-002 の後に「情報を取得」 | 「構造情報」の列に `DOMAIN=<OWNER>.CUSTOMER_ID_D`、「既存ドメイン」に型・CHECK・ANNOTATIONS・COLUMNS(選択外の表を含む)が表示される。「作成(新規ドメインと関連付け)」では当該列は候補から外れ warning |
| DP-DOM-007 | 「更新(ALTER DOMAIN)」 | 「SQL 生成」→「SQL 実行」 | `ALTER DOMAIN ... ANNOTATIONS (ADD OR REPLACE ...)` だけが生成され、型・制約の変更は再作成を促す warning |
| DP-DOM-008 | 「再作成(DROP → CREATE → 再関連付け)」 | 「SQL 生成」→「SQL 実行」 | `DROP DOMAIN ... FORCE` → `CREATE DOMAIN`(型・STRICT・NOT NULL・CHECK・ANNOTATIONS を引き継ぎ)→ COLUMNS の全列へ `ADD DOMAIN`。`USER_ANNOTATIONS_USAGE` の継承 annotation が復元される |
| DP-DOM-009 | 「削除(関連付け解除 → DROP DOMAIN)」 | 一部の表だけ選択して「SQL 生成」 | 選択列の `MODIFY (<列>) DROP DOMAIN` のみ。他表で使用中なら `DROP DOMAIN` は生成されず warning。全ての関連付け先を選ぶと `DROP DOMAIN` が付く |

DP-DOM-001〜009 の実 DB 版は `backend/tests/test_domain_management_oracle_live.py` に自動化している(CI では実行しない)。`.env` の接続先で `cd backend && NL2SQL_RUN_ORACLE_INTEGRATION=1 uv run pytest tests/test_domain_management_oracle_live.py -s` を実行すると、一意な接頭辞の検証表を作成して作成 → 把握 → 更新 → 再作成 → CHECK/STRICT ドメインへの付け替え → 削除を `domain_sql` policy で流し、finally で削除する(Oracle AI Database 23.26.3.3.0 で確認済み)。

## 用語・同義語

| ID | データ | 手順 | 期待結果 |
|---|---|---|---|
| DP-TERM-001 | `learning/terms.xlsx` | 「用語・同義語 Excel 取込」でファイルを選び、確認ダイアログの「置き換えて取り込む」 | 「用語・同義語を … 件取り込みました。」（12 件）。一覧に TERM / DEFINITION の 12 行が出る |
| DP-TERM-002 | 同上 | 「表示件数」を 10 件にして「次へ」 | 11 件目以降が表示される（e2e: `glossary-rules-paging.spec.ts`。表示件数とページの移動） |
| DP-TERM-003 | export | 「用語・同義語 Excel をダウンロード」 | `terms.xlsx` を download し、「ファイルをダウンロードしました。」 |
| DP-TERM-004 | `learning/rules.xlsx` を誤投入 | 「用語・同義語 Excel 取込」で取り込む | backend が `取り込み可能な TERM/DEFINITION 列が見つかりません。` で拒否し、登録済みの用語・同義語は置き換えない |

## 共通ルール

| ID | データ | 手順 | 期待結果 |
|---|---|---|---|
| DP-RULE-001 | `learning/rules.xlsx` | 「共通ルール Excel 取込」でファイルを選び、確認ダイアログの「置き換えて取り込む」 | 「共通ルールを取り込みました。ルール … 件。」（12 件）。一覧に RULE の 12 行が出る |
| DP-RULE-002 | 同上 | 「表示件数」を 10 件にして「次へ」 | 11 件目以降が表示される（e2e: `glossary-rules-paging.spec.ts`。表示件数とページの移動） |
| DP-RULE-003 | export | 「共通ルール Excel をダウンロード」 | `rules.xlsx` を download し、「ファイルをダウンロードしました。」 |
| DP-RULE-004 | `learning/terms.xlsx` を誤投入 | 「共通ルール Excel 取込」で取り込む | backend が `取り込み可能な RULE 列が見つかりません。` で拒否し、登録済みの共通ルールは置き換えない |

## サンプルデータ管理

サンプルの種類は人事（`dataset=hr`。既定）で確かめる。売上（`sales`）・問い合わせ（`inquiries`）の対象と、同名のオブジェクトの扱いは [sample-data.md](./sample-data.md)。

| ID | データ | 手順 | 期待結果 |
|---|---|---|---|
| DP-SAMPLE-001 | なし | 画面を開く | 「サンプルデータの種類」（既定は「人事サンプルデータ」）、「導入済み数」、「対象オブジェクトと SQL」に対象と「SQL プレビュー」が表示される（e2e: `nl2sql-workflows.spec.ts`） |
| DP-SAMPLE-002 | 「取り込み対象」=「テーブル」 | 「実行確認語」を空・不一致のままにする | 「取り込み実行」は押せない（e2e: `nl2sql-workflows.spec.ts`。不一致の語） |
| DP-SAMPLE-003 | 「取り込み対象」=「テーブル」 | 確認語 `ADMIN_EXECUTE` で「取り込み実行」 | `DEPARTMENT`, `EMPLOYEE`, `PROJECT` が作成される |
| DP-SAMPLE-004 | 「取り込み対象」=「ビュー」 | 確認語 `ADMIN_EXECUTE` で「取り込み実行」 | `V_EMP_DEPT`, `V_DEPT_PROJECT` が作成される |
| DP-SAMPLE-005 | 「取り込み対象」=「データ」 | 確認語 `ADMIN_EXECUTE` で「取り込み実行」 | sample rows が inserted |
| DP-SAMPLE-006 | 「削除実行」のタブ | 確認語 `ADMIN_EXECUTE` で「削除実行」 | 選んだ種類の views/tables が削除され、「導入済み数」が 0（ほかの種類のサンプルは残る）（e2e: `nl2sql-workflows.spec.ts`） |

## 後片付け

テスト終了後は [00_cleanup.sql](./test-data/nl2sql-data-preparation/sql/00_cleanup.sql) を実行し、必要に応じて「サンプルデータ管理」の削除も行います。cleanup 後に「DB 構造を再取得」を実行し、`TD_NL2SQL_%` / `V_TD_NL2SQL_%` が一覧に残っていないことを確認します。
