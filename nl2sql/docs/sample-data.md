---
title: "業務別サンプルデータ"
version: 1.0.1
status: approved
owner: nl2sql
created: 2026-09-13
updated: 2027-01-02
---

# 業務別サンプルデータ

「データ準備 → サンプルデータ管理」で、試したい業務を選びます。画面に表示される対象 SQL を確認し、実行確認語 `ADMIN_EXECUTE` を入力して取り込みを実行してください。種類や操作を変えると確認語は解除されます。

| 種類 | 内容 | 質問の例 |
|---|---|---|
| 人事サンプルデータ | 部署10件・社員30件（上司つき）・プロジェクト12件・参加35件（社員とプロジェクトの多対多）、ビュー2個 | 2 つ以上のプロジェクトに参加している社員と参加の数を知りたい |
| 売上サンプルデータ | 担当者8件・顧客40件・商品30件・受注状況4件・受注1,250件・受注明細5,000行、ビュー2個 | 2025 年の売上金額は 2024 年と比べて何パーセント増えたか知りたい |
| 問い合わせサンプルデータ | 顧客12件・分類10件（2 階層）・対応者6件・対応履歴360件、ビュー1個 | 受付経路ごとに、解決までにかかった日数の平均を知りたい |

データはすべて架空です。日付は 2024〜2025 年の固定の値で、何度入れ直しても同じ行になります（受注・明細・対応履歴は行番号からの計算で作ります）。NL2SQL の機能を試せるよう、次を含めています。

- 表・列・ビューのコメント、UNIQUE・CHECK・外部キー（自己参照と複合主キーを含む）、表と列の ANNOTATIONS、サンプルごとに 1 つの DOMAIN（`HR_EMAIL_ADDRESS` / `SALES_RATE` / `INQUIRY_PRIORITY`）。
- NULL（上司・メールアドレス・所在地・出荷日・解決日・満足度など）、長い自由記述（備考・本文）、同じ名前で ID の違う行（社員「佐藤 太郎」・顧客「サンプル商事」）、コードと名前（雇用区分・受付経路・契約プランのコードは列のコメントに名前を書き、受注状況は名前の表を持つ）。
- 売上: 小数の単価と値引率、返品（数量と金額が負）、同じ 2 つの表を結ぶ 2 つの経路（受注の担当者 `ORDER_STAFF_ID` と顧客の担当営業 `ACCOUNT_STAFF_ID`）、外部キーを宣言しない結合（`SALES_ORDER.STATUS_CODE` → `SALES_ORDER_STATUS`）。

## 品質評価の問題集

各サンプルに、品質評価にそのまま取り込める問題集（12 問。ケースID・質問・期待SQL）を付けています。期待行は評価のときに期待SQLを実行して得ます。

- 人事: `backend/app/features/nl2sql/sample_data/sql_assist_sample/quality_evaluation.xlsx`
- 売上: `backend/app/features/nl2sql/sample_data/sales/quality_evaluation.xlsx`
- 問い合わせ: `backend/app/features/nl2sql/sample_data/inquiries/quality_evaluation.xlsx`

サンプルを取り込み、業務プロファイルに対象の表・ビューを追加してから、「品質評価」で読み込んでください。期待SQLは現在のスキーマの名前（所有者なし）で書いています。

- 質問には、出す列・丸め・NULL や 0 件の扱い・同じ値のときの並びを書いています。判定は期待SQLとの意味の一致で、書いていない列を足すと不一致になります。
- 人事の HR-04・HR-06 は人名（架空）を含みます。安全チェック（入力）が有効だと人名を含む文が `[機微情報]` に置き換わり、正しく生成できません（#6462）。この 2 問は安全チェックを無効にして評価してください。
- 業務プロファイルを「Oracle 反映」してから評価してください。LLM Model が空のものは、反映のときに既定の `xai.grok-4.7` を使います。

## 複数のスキーマ・大きなデータで試す

複数のスキーマや大きなデータは、このサンプルではなく、Autonomous AI Database に最初から入っている読み取り専用のサンプルのスキーマを使います（取り込みは不要です）。

- `SH`（販売の履歴。`SALES` 約 92 万行・`CUSTOMERS`・`PRODUCTS`・`TIMES` など 9 表）: 別のスキーマの表を業務プロファイルに追加して、スキーマをまたぐ SQL を試せます。
- `SSB`（Star Schema Benchmark。`LINEORDER` 約 60 億行など 5 表）: 行数の上限・切り詰め・時間切れを試せます。全件を数える SQL は時間がかかります。

どちらも全員に読み取りの権限があります（`PUBLIC` への `READ` / `SELECT`）。「データ準備 → DB 構造」で対象の所有者に `SH` / `SSB` を加えて DB 構造を取り込み、業務プロファイルに `SH.SALES` のように所有者つきで追加してください。

取り込み対象は「すべて」「テーブル」「ビュー」「データ」から選べます。ビュー・データだけを取り込む場合は、先に同じ種類のテーブルを作成してください。Oracle では既存オブジェクト・主キーの重複をスキップする既存の動作を使います。

削除は選択した種類のテーブル・ビューおよび格納データ全体を対象とします。別の種類のサンプルは保持します。サンプル表に追記したデータも削除対象です。対象は現在の接続スキーマで、別スキーマの同名オブジェクトは対象外です。

取り込み後は「業務プロファイル管理」で対象の表・ビューをプロファイルに追加し、SQL 生成画面から選択してください。プロファイルは自動作成しません。Oracle では取り込み・削除の後に対象のスキーマ情報を更新するジョブを投入し、完全更新が必要な場合は画面で案内します。

## API と互換性

- `GET /api/nl2sql/sample-data?dataset=hr|sales|inquiries`：選択したサンプルの SQL・対象・確認語・導入状態。
- `POST /api/nl2sql/sample-data/import` / `POST /api/nl2sql/sample-data/delete`：既存 body に `dataset` を追加。`step`、`confirmation`、`reason` は従来どおり。
- `dataset` の省略は `hr`。人事は `DEPARTMENT` / `EMPLOYEE` / `PROJECT` / `EMPLOYEE_PROJECT` / `V_EMP_DEPT` / `V_DEPT_PROJECT` です。
- 実行確認語は種類によらず `ADMIN_EXECUTE` です（他の管理 SQL 操作と同じ規則）。以前の `SQL_ASSIST_SAMPLE` / `NL2SQL_SALES_SAMPLE` / `NL2SQL_INQUIRY_SAMPLE` は受け付けず、`confirmation_required` を返します。未定義の `dataset` は `422` です。
- 売上は `SALES_STAFF` / `SALES_CUSTOMER` / `SALES_PRODUCT` / `SALES_ORDER_STATUS` / `SALES_ORDER` / `SALES_ORDER_LINE` / `V_SALES_DETAIL` / `V_SALES_MONTHLY`、問い合わせは `INQUIRY_CUSTOMER` / `INQUIRY_CATEGORY` / `INQUIRY_AGENT` / `INQUIRY_TICKET` / `V_INQUIRY_DETAIL` です。人事と同じく接頭辞のない業務名で、システム内部用 `NL2SQL_` の非表示・操作禁止ルールの対象外です。

### 同名オブジェクトの扱い

接頭辞がないため、利用者のテーブル・ビューと名前が重なる場合があります。サンプル由来かどうかは名前ではなく、**現在のスキーマにある同名オブジェクトの種類（テーブル / ビュー）と列名の集合が、そのサンプルの `manifest.json` と完全に一致するか**で判定します。サンプルが作る DOMAIN（各 1 つ）も、同名の DOMAIN の型が manifest と違えば利用者のものとみなします。

- 一致するものは導入済み（`imported_objects`）として扱い、取り込み時の重複はスキップ、削除時は DROP します。
- 一致しないものは利用者のオブジェクトとみなし `conflicting_objects` と警告で示します。この場合、その種類のサンプルの取り込み・削除は実行前に停止し（statement status `blocked`）、DROP / INSERT を一切発行しません。
- 取り込み・削除の直前に Oracle のメタデータを確認できない場合も実行しません（fail closed）。
- 判定はコメントや管理表に依存しないため、コメント管理でサンプル表のコメントを書き換えても変わりません。サンプル表に列を追加した場合は利用者のオブジェクトとみなされるため、手動で削除してください。

### 以前のバージョンのサンプルが残っているとき

以前のバージョンのサンプル（列の少ない `DEPARTMENT` / `EMPLOYEE` / `SALES_ORDER` など）は、今の manifest と構成が違うため利用者のオブジェクトとして扱い、取り込み・削除を止めます。旧名の `SAMPLE_NL2SQL_*` はサンプルの対象外で、画面から消しません。どちらも SQL ワークシートなどで消してから、取り込み直してください。

### manifest の作り直し

`sample_data/<種類>/manifest.json` は、サンプルの SQL を開発の ADB の空のスキーマに入れ、その目録（DOMAIN の型、表・ビュー・列の型と NULL 可否・コメント・制約・行数）から作ります。判定とローカルの決定論ランタイムの目録はこの manifest を使い、DDL を解析しません。SQL を変えたら manifest と問題集の期待SQLの結果を確かめ直してください（`tests/test_nl2sql_sample_datasets.py` が SQL と manifest の食い違いを検査します）。

- 操作権限は `nl2sql.sample_data.manage`。API と domain service で認可を強制します。
- Oracle ランタイムの取り込み・削除は、DB 構造の一覧を直接書き換えず、差分同期の job だけが更新します（#7705）。
- ローカルの決定論ランタイムは従来どおりカタログ状態を更新します。実テーブルへの SQL 適用は Oracle ランタイムで実施します。

固定定義は `backend/app/features/nl2sql/sample_datasets.py`、SQL・manifest・問題集は隣接する `sample_data/`、日本語の表示は `frontend/src/lib/i18n.ts` で管理します。
