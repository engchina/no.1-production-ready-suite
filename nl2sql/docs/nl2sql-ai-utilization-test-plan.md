---
title: "NL2SQL AI 活用 全機能テスト仕様・テストデータ"
version: 1.3.0
status: approved
owner: nl2sql
created: 2026-08-12
updated: 2026-12-07
---

# NL2SQL AI 活用 全機能テスト仕様・テストデータ

## 1. 目的

本書は `Production Ready NL2SQL` のサイドナビ **AI 活用** 配下の機能を対象に、Markdown 版のテスト仕様、確認観点、テストデータ、入力ファイル fixture をまとめたものです。

対象メニュー（並びと名前は `frontend/src/components/layout/nav-config.ts` の `nav.section.use` と `frontend/src/lib/i18n.ts` の文言）:

| メニュー | 画面 URL | 主な対象 |
| --- | --- | --- |
| チャット | `/chat` | **このテスト仕様の対象外**（サイドナビの導線の AI-COM-001 だけ）。仕様と確かめるテストは [sql-chat.md](./sql-chat.md)「検証」（`backend/tests/test_sql_chat*.py`、`frontend/tests/e2e/sql-chat*.spec.ts`） |
| SQL 生成 | `/query` | 実行エンジン・業務プロファイルの選択と推薦、スキーマ参照からの挿入、用語の書き換え、参考履歴、回答前の確認、SQL の生成と実行の job、実行の中止、サンプルデータの投入、アプリ内フィードバック |
| SELECT SQL を実行 | `/direct-sql` | SELECT / WITH の直接実行、SQL ファイル読込、取得件数上限、SELECT-only 安全境界 |
| SQL から質問を生成 | `/sql-to-question` | SQL 分析・質問生成（deep 逆生成）、SQL 論理構造からの SQL の再生成、質問からの SQL の生成、業務プロファイル・スキーマ情報の参照 |
| 実行履歴 | `/history` | 一覧、検索、状態・種類・期間の絞り込み、詳細、SQL 生成で開く、再読込 |

チャットを対象外にする理由: チャットは会話・ジョブ・処理の経過の API を使い、専用の仕様（[sql-chat.md](./sql-chat.md)）と自動テストがある。この文書の fixture（`mock-responses/`）はチャットの API の応答を持たないので、同じ確認を 2 か所に書かない。

**確かめた範囲（2026-12-07、#6192）**: 3 章以降の全項目（AI-COM・QRY・DIR・REV・HIS）の手順・期待結果を、今のコードと 1 件ずつ突き合わせた。突き合わせた先は、route とサイドナビ（`frontend/src/App.tsx`・`lib/routes.ts`・`nav-config.ts`）、画面の部品（`frontend/src/features/nl2sql/Nl2SqlWorkbench.tsx`・`pages/{DirectSqlPage,SqlToQuestionPage,HistoryPage}.tsx`・`components/`）、画面の文言の辞書（`frontend/src/lib/i18n.ts`・`nl2sql-base-i18n.ts`、共有の UI 部品〔`platform/packages/ui`〕の既定の文言）、backend の API（`backend/app/features/nl2sql/router.py`・`ontology_router.py`・`models.py`・`app/security/permissions.py`）。表の「」で囲んだ画面の文言は、辞書の値と script で照らした（辞書に無い文言は 0 件）。辞書に無い backend の文は `` ` `` で囲む。各節の「対象 API」は、今の画面の呼び出し（`frontend/src` の `git grep`）で確かめた。画面を実際に操作してはいない。e2e の spec（`frontend/tests/e2e/` の下。API を mock する）が同じ操作と期待を確かめる項目は、期待結果の末尾に spec のファイル名を添えた（〔〕は spec が確かめる範囲）。モデルの出力（生成する SQL・質問・要件）と Oracle の実行の結果はコードでは確かめられないので、fixture の形のとおりに書いた。手順の文言が画面と違うときは、画面と各機能の仕様（[sql-structure-roundtrip.md](./sql-structure-roundtrip.md) など）を正とする。

テストデータ配置先:

`docs/test-data/nl2sql-ai-utilization/`

## 2. 共通前提

- UI 表示言語は日本語を前提にする。
- `AI 活用` のメニューは、メニュー権限（`menu.chat`・`menu.query`・`menu.direct_sql`・`menu.sql_to_question`・`menu.question_templates`〔`menu.chat`・`menu.query` が含む〕・`menu.history`）ごとに表示する。権限の無いメニューはサイドナビに出ず、URL を直接開くと権限なしの画面（`/forbidden`）へ移る。
- SQL の実行（`POST /api/nl2sql/execute`）は `nl2sql.sql.execute` が必要で、`menu.query` と `menu.direct_sql` が継承する（`menu.sql_to_question`・`menu.history` は継承しない）。
- 旧 action 権限の `search.view`・`search.execute` は、保存済みのロールの権限を読むときに今の `menu.*` へ正規化される（`app/security/permissions.py` の `LEGACY_PERMISSION_ALIASES`）。新しいロールには `menu.*` を付ける。
- `SELECT SQL を実行` は `/api/nl2sql/execute` を使う。管理 DDL/DML の `/api/nl2sql/db-admin/execute` とは別の SELECT-only 境界である。SQL 生成の画面は SQL を job（`POST /api/nl2sql/jobs`）で生成して実行し、`/api/nl2sql/preview`・`/api/nl2sql/execute` を呼ばない。
- 実 OCI / Oracle 接続がない環境では、mock response を使って UI 状態を検証する。
- fixture の SQL は検証用であり、本番 DB に対して破壊的 SQL を実行しない。
- DML / DDL / 複文 SQL は「ブロックされること」を確認するための入力データである。

## 3. 共通 UI / 非機能テスト

| ID | 観点 | 手順 | 期待結果 | テストデータ |
| --- | --- | --- | --- | --- |
| AI-COM-001 | サイドナビ導線 | AI 活用の 5 メニュー（「チャット」・「SQL 生成」・「SELECT SQL を実行」・「SQL から質問を生成」・「実行履歴」）を順にクリック | ページの見出し、サイドナビの選択状態、URL が一致する（e2e: `sidebar-grouping.spec.ts`〔セクションの構成と遷移〕） | - |
| AI-COM-002 | 権限制御 | `menu.sql_to_question`・`menu.history` だけのロールでログインし、`/query`・`/direct-sql` を直接開く | サイドナビに「SQL 生成」・「SELECT SQL を実行」が出ない。直接開くと「この機能を利用する権限がありません」の画面になり、SQL を実行できない（e2e: `security-rbac.spec.ts`〔SQL 生成だけのロールで `/direct-sql` を開く〕） | - |
| AI-COM-003 | persistence 未準備 | `/api/nl2sql/persistence` を失敗させる（または `ready: false` を返す） | 画面の代わりに「保存済みの業務データを復元できません」の案内（DatabaseGate）と「再試行」が表示され、画面全体は落ちない | `mock-responses/error.persistence-unavailable.json` |
| AI-COM-004 | loading | API 応答を 1 秒以上遅延 | `TimedLoadingState`（文言と経過時間）・Skeleton・`ProcessingIndicator` が表示され、処理中は実行のボタンが押せない（多重実行できない） | `mock-responses/*.json` |
| AI-COM-005 | API エラー | 各画面の実行の POST（`/api/nl2sql/jobs`・`/api/nl2sql/execute`・`/api/nl2sql/reverse/deep`）を 400/500 にする | 実行のボタンの直下にエラーの文が表示され、入力は残り、もう一度実行できる（e2e: `nl2sql-workflows.spec.ts`〔SQL 生成・SQL から質問を生成〕） | `mock-responses/error.validation.json` |
| AI-COM-006 | 長い SQL | 長い SELECT を入力 | textarea / code block / table が横崩れせず、必要箇所だけ横スクロール | `sql/long-select.sql` |
| AI-COM-007 | モバイル幅 | 375px 幅で各ページ主要導線を操作 | ボタン・表が重ならず、ページが横にあふれない（e2e: `nl2sql-workflows.spec.ts`〔SQL から質問を生成〕、`history-management.spec.ts`〔実行履歴〕） | - |
| AI-COM-008 | キーボード | Tab / Shift+Tab / Enter / Space で操作 | 入力、toggle、button、絞り込み、タブがキーボードで操作できる（e2e: `history-management.spec.ts`〔実行履歴の Tab の移動〕） | - |

## 4. SQL 生成

対象 API（今の画面が呼ぶもの）:

- `GET /api/nl2sql/profiles/search`
- `GET /api/nl2sql/profiles/{profile_id}`
- `GET /api/nl2sql/engines`
- `GET /api/nl2sql/select-ai/credential-readiness`
- `GET /api/schema/catalog/head`
- `GET /api/schema/objects`
- `GET /api/schema/objects/{owner}/{object_name}`
- `POST /api/nl2sql/recommend-profile`
- `POST /api/nl2sql/similar-history`
- `POST /api/nl2sql/rewrite`
- `POST /api/nl2sql/jobs`
- `GET /api/nl2sql/jobs/{job_id}`
- `POST /api/nl2sql/jobs/{job_id}/cancel`
- `GET /api/nl2sql/history`
- `POST /api/nl2sql/feedback`
- `POST /api/nl2sql/sample-data/import`
- `POST /api/nl2sql/ontology/profile-recommendations`
- `POST /api/nl2sql/ontology/profile-recommendations/{recommendation_id}/confirm`
- `POST /api/nl2sql/query-sessions`
- `GET /api/nl2sql/query-sessions/{session_id}`
- `POST /api/nl2sql/query-sessions/{session_id}/clarification-answers`
- `POST /api/nl2sql/query-sessions/{session_id}/apply`
- `POST /api/nl2sql/query-sessions/{session_id}/cancel`

`jobs`・`recommend-profile`・`similar-history`・`rewrite`・`query-sessions`・`ontology/profile-recommendations` とその `confirm` は `nl2sql.query.generate`（`menu.query` が継承する）を要求する（`app/security/permissions.py`。#6196）。
`/api/nl2sql/preview`・`/api/nl2sql/select-ai/feedback/add`・`query-sessions/{session_id}/intent`・`generate-sql`・`confirm-sql`・`execute` は route があるが、今の SQL 生成の画面からは呼ばない。

| ID | 機能 | 手順 | 期待結果 | テストデータ |
| --- | --- | --- | --- | --- |
| QRY-001 | 初期表示 | `/query` を開く | 「実行エンジン」、「業務プロファイル」と「プロファイルを自動判定」、「質問」、「回答前の確認」、「スキーマ参照」、「実行オプション」、「SQL を生成して実行」・「新しい質問を開始」が表示される | `mock-responses/profiles-search.success.json`、`mock-responses/schema-objects.success.json` |
| QRY-002 | profile 自動選択 | profile list 取得後、既定 profile が選択される | 一覧の先頭の業務プロファイルが選ばれ、「実行エンジン」はその業務プロファイルの既定の生成方式になり、「スキーマ参照」はその業務プロファイルの表に絞られる（e2e: `nl2sql-workflows.spec.ts`〔profile id の確定を待って詳細とスキーマを取る〕、`nl2sql-execution-options.spec.ts`〔既定の生成方式〕） | `mock-responses/profile-detail.default.json` |
| QRY-003 | profile 推薦 | 質問を 4 文字以上入力し 500ms 待つ。次に「プロファイルを自動判定」を押す | `POST /api/nl2sql/recommend-profile` が呼ばれ、信頼度が閾値以上で別の業務プロファイルなら「推薦: … に切替できます（信頼度 …%）」と「切替」が出る。「プロファイルを自動判定」は信頼度が閾値以上ならその業務プロファイルを選び、閾値未満なら選択を変えずに警告を出す（e2e: `nl2sql-workflows.spec.ts`〔自動判定・低信頼度〕） | `api/recommend-profile.request.json`、`mock-responses/recommend-profile.success.json` |
| QRY-004 | schema 参照挿入 | 「スキーマ参照」の表を開き、表・列をクリック | 「質問」のカーソル位置へ日本語論理名が挿入され、続けて挿入すると改行で区切られる（e2e: `nl2sql-workflows.spec.ts`〔表名の挿入・連続挿入〕） | `mock-responses/schema-object-detail.orders.json` |
| QRY-005 | engine 切替 | 「実行エンジン」で「Select AI」・「Select AI Agent」・「Enterprise AI Direct」を選び、「SQL を生成して実行」 | `POST /api/nl2sql/jobs` の payload の `engine` が選択値（`select_ai` / `select_ai_agent` / `enterprise_ai_direct`）になる（e2e: `nl2sql-workflows.spec.ts`〔3 つの選択肢と既定〕、`nl2sql-execution-options.spec.ts`〔`select_ai_agent` の payload〕） | `api/job-create.request.json` |
| QRY-006 | Select AI override | 「Select AI」で「今回だけの生成条件」を開き、「今回の追加条件」と「ロールを上書き」の「アシスタントロール」を入力して「SQL を生成して実行」 | job の payload に `select_ai_overrides`（`role`・`additional_instructions`）が含まれ、「条件あり」が表示される（e2e: `nl2sql-workflows.spec.ts`） | `api/preview-select-ai-overrides.request.json`（`select_ai_overrides` の形） |
| QRY-007 | override 不正組合せ | 「Select AI」で生成条件を入力した後に「Enterprise AI Direct」へ切り替える。別に、`engine=enterprise_ai_direct` と `select_ai_overrides` を付けた payload を `POST /api/nl2sql/jobs` へ直接送る | 画面は「今回だけの生成条件は Select AI 実行時のみ適用されます。」を出し、job の payload の `select_ai_overrides` は `null` になる。API へ直接送ると 422 で `select_ai_overrides は engine=select_ai の場合のみ指定できます。` を返す（e2e: `nl2sql-execution-options.spec.ts`〔画面の案内〕） | `api/preview-invalid-overrides.request.json`（`engine` と `select_ai_overrides` の組合せ） |
| QRY-008 | 質問 rewrite(用語置換のみ) | 「実行オプション」の「用語・同義語を使う」を ON にして「SQL を生成して実行」 | `POST /api/nl2sql/rewrite` の後に job を投入する。用語の置換が起きたときだけ書き換えカード（「変更前の質問」・「生成に使用される質問」・「変更を適用」）が出る。無変換ならカードは出ず、件数表現などは追加されない。job には元の質問と `use_glossary: true` を送る（e2e: `nl2sql-execution-options.spec.ts`、`nl2sql-workflows.spec.ts`〔原文と glossary flag で投入〕） | `api/rewrite.request.json`、`mock-responses/rewrite.success.json` |
| QRY-009 | similar history | 「Enterprise AI Direct」を選び、質問を 4 文字以上入力して 650ms 待つ | 「参考履歴」に件数、「管理者レビュー結果: 良いのみ」、管理者レビューが良い履歴だけの「類似度 …%」・理由・SQL が表示される。「Select AI」・「Select AI Agent」では参考履歴を検索・表示しない（e2e: `nl2sql-workflows.spec.ts`） | `api/similar-history.request.json`、`mock-responses/similar-history.success.json` |
| QRY-011 | 生成 SQL のブロック | DML を誘導する質問で「SQL を生成して実行」し、job が安全検査で止まる（`error_code=SQL_BLOCKED`） | 進行状況に失敗とブロックの理由が表示され、実行していない SQL の結果を「0 件」として表示しない（e2e: `nl2sql-workflows.spec.ts`〔安全検査での遮断〕） | `mock-responses/preview.blocked.json`（`safety` の形） |
| QRY-013 | 非同期 run | 「SQL を生成して実行」を押す | `POST /api/nl2sql/jobs` で job を作成し、`GET /api/nl2sql/jobs/{job_id}` の polling 中は段階ごとの進行状況（`OperationStatusStrip`）と「実行を中止」が表示され、done で生成 SQL（「安全」）・「実行結果（… 行）」と「アプリ内フィードバック」が表示される（e2e: `nl2sql-workflows.spec.ts`〔job の流れ・段階別の進捗〕） | `mock-responses/jobs.created.json`、`mock-responses/job.running.json`、`mock-responses/job.done.json` |
| QRY-014 | job error | job が error で返る | 進行状況（`OperationStatusStrip`）に失敗した段階とエラーの文が出て、結果表は表示されない。「質問」は残り、「SQL を生成して実行」をもう一度押せる（e2e: `nl2sql-workflows.spec.ts`〔失敗段階・入力の保持〕） | `mock-responses/job.error.json` |
| QRY-015 | reset | 入力、結果、生成条件がある状態で「新しい質問を開始」 | 「未保存の入力を破棄しますか？」の確認の後に、質問・結果・生成条件・実行オプションが初期値に戻り、追跡中の job も消える（e2e: `nl2sql-workflows.spec.ts`〔AI 活用の 4 画面のリセット・生成条件の消去〕） | - |
| QRY-016 | sample data import | catalog empty の状態で job が失敗し、進行状況の「サンプルデータを投入」を押す（サンプルデータの管理の権限があるとき） | `POST /api/nl2sql/sample-data/import` が `step=all`・confirmation `ADMIN_EXECUTE` で呼ばれ、「サンプルデータを投入しました。」の後に参照スキーマを読み直す。権限が無いと「サンプルデータを投入」は出ない（e2e: `nl2sql-workflows.spec.ts`、`security-rbac.spec.ts`〔権限が無いとき〕） | `api/sample-data-import.request.json` |
| QRY-017 | feedback good | 実行結果ありで「アプリ内フィードバック」の「良い」を押す | `POST /api/nl2sql/feedback`（`rating: good`）が呼ばれ、「フィードバックを保存しました。」の通知が出る（e2e: `nl2sql-workflows.spec.ts`） | `api/feedback-good.request.json`、`mock-responses/feedback-good.success.json` |
| QRY-018 | feedback bad 必須 | 「アプリ内フィードバック」で「利用者コメント（feedback_content）」を空のまま「違う」を押す | API を呼ばず、利用者コメントの欄に必須の文（`nl2sql.selectAiFeedbackAdd.requiresContent`）が出る（e2e: `nl2sql-workflows.spec.ts`） | `api/feedback-bad.request.json` |
| QRY-019 | 回答前の確認 profile 推薦 | 質問を入力し「回答前の確認」を押す | 「質問に合う業務プロファイルを確認しています」→「利用する業務プロファイルを確定しています」の順に進み、`POST /api/nl2sql/ontology/profile-recommendations` と、選択中の業務プロファイルでの `.../{recommendation_id}/confirm` が呼ばれる（e2e: `nl2sql-ontology.spec.ts`〔開始中の案内〕、`nl2sql-execution-options.spec.ts`） | `api/ontology-profile-recommendation.request.json`、`mock-responses/ontology-profile-recommendation.success.json`、`mock-responses/ontology-profile-confirm.success.json` |
| QRY-020 | query session 作成 | QRY-019 の続き | 確認のトークンつきで `POST /api/nl2sql/query-sessions`（`clarification_mode: guided`）が作成され、「SQL の要件（AI の理解）」と「この内容で SQL を生成して実行」・「確認せずに SQL を生成」の確認のカードが表示される。「この内容で SQL を生成して実行」で job の payload に `requirement_session_id` が入る（e2e: `nl2sql-execution-options.spec.ts`、`nl2sql-ontology.spec.ts`） | `api/query-session-create.request.json`、`mock-responses/query-session-created.json` |
| QRY-021 | query session 版競合 | 確認のカードで答えを「この内容で回答」で送り、`clarification-answers` が 409 を返す | 確認の内容を `GET /api/nl2sql/query-sessions/{session_id}` で取り直して表示し、409 の応答の文をカードに出す（e2e: `nl2sql-ontology.spec.ts`〔409 の期限切れ〕） | `mock-responses/query-session-conflict.error.json` |

## 5. SELECT SQL を実行

対象 API:

- `POST /api/nl2sql/execute`

| ID | 機能 | 手順 | 期待結果 | テストデータ |
| --- | --- | --- | --- | --- |
| DIR-001 | 初期表示 | `/direct-sql` を開く | 「SQL」の入力欄、「SQL ファイル読込 (.sql/.txt)」、取得件数上限（既定 100）、「SQL 実行」、「SQL 入力・結果をリセット」（入力が無い間は押せない）が表示される（e2e: `nl2sql-workflows.spec.ts`） | - |
| DIR-002 | 権限なし | `menu.direct_sql` の無いロールで `/direct-sql` を開く | サイドナビに出ず、直接開くと「この機能を利用する権限がありません」の画面になり、実行フォームは出ない（e2e: `security-rbac.spec.ts`） | - |
| DIR-003 | SELECT 実行 | SELECT SQL を入力し「SQL 実行」 | `/api/nl2sql/execute` の payload に SQL と `row_limit` が入り、「実行結果（… 行）」の結果表が表示される。管理 SQL の API は呼ばない（e2e: `nl2sql-workflows.spec.ts`） | `sql/direct-select.sql`、`mock-responses/execute.success.json` |
| DIR-004 | WITH 実行 | WITH SQL を入力し実行 | SELECT-only として許可される | `sql/direct-with.sql` |
| DIR-005 | DML ブロック | UPDATE / DELETE を入力し実行 | 400 のエラーの文が表示され、結果表は表示されない（e2e: `nl2sql-workflows.spec.ts`〔UPDATE〕） | `sql/blocked-dml.sql`、`mock-responses/error.select-only.json` |
| DIR-006 | 複文ブロック | SELECT; DELETE; を入力 | 400 で複文が拒否され、結果表は表示されない | `sql/blocked-multiple-statements.sql` |
| DIR-007 | SQL ファイル読込 | `.sql` / `.txt` を drop または選択 | textarea に内容が反映される | `sql/direct-select.sql`、`sql/direct-select.txt` |
| DIR-008 | クリア | 実行後に「SQL 入力・結果をリセット」 | SQL、結果、エラー、file input が初期化され、取得件数上限が 100 に戻る（e2e: `nl2sql-workflows.spec.ts`） | - |

## 6. SQL から質問を生成

対象 API（今の画面が呼ぶもの）:

- `GET /api/nl2sql/profiles/search`
- `GET /api/nl2sql/profiles/{profile_id}/usage-context`
- `GET /api/schema/objects`
- `GET /api/schema/objects/{owner}/{object_name}`
- `POST /api/nl2sql/reverse/deep`
- `POST /api/nl2sql/reverse/sql`
- `POST /api/nl2sql/reverse/question-sql`

`POST /api/nl2sql/analyze`・`POST /api/nl2sql/reverse` は route があるが、今の画面〔`SqlToQuestionPage.tsx`〕からは呼ばない。画面の流れは [sql-structure-roundtrip.md](./sql-structure-roundtrip.md)。画面は `use_glossary` を常に `false` で送り、切り替える欄を持たない。

| ID | 機能 | 手順 | 期待結果 | テストデータ |
| --- | --- | --- | --- | --- |
| REV-001 | 初期表示 | `/sql-to-question` を開く | 「業務プロファイル」、「対象 SQL」、「スキーマ情報」、「SQL 分析・質問生成」、2 つのタブとステップ（「SQL入力・生成」・「SQL分析・質問候補」）が表示される。用語・同義語の欄は無い（e2e: `nl2sql-workflows.spec.ts`） | `mock-responses/profiles-search.success.json` |
| REV-002 | 参照データ読込 | profile を選択 | 業務プロファイルの利用の情報と schema object detail が読み込まれ、「スキーマ情報」に参照できる表が表示される（e2e: `nl2sql-workflows.spec.ts`） | `mock-responses/profile-detail.default.json`、`mock-responses/schema-object-detail.orders.json` |
| REV-004 | deep 逆生成 | SQL を入力し「SQL 分析・質問生成」を押す | `POST /api/nl2sql/reverse/deep` が呼ばれ、「SQL分析・質問候補」のタブへ移り、「SQL 論理構造」と「質問候補」の「自然言語の質問」が表示される（e2e: `nl2sql-workflows.spec.ts`） | `api/reverse-deep.request.json`、`mock-responses/reverse.deep.success.json` |
| REV-007 | reference load error | profile/schema GET を 500 にする | 「プロファイルまたはスキーマ情報を読み込めませんでした。」と「再試行」が表示され、「SQL 分析・質問生成」は押せない。「再試行」で取り直せる（e2e: `nl2sql-workflows.spec.ts`） | `mock-responses/error.persistence-unavailable.json` |
| REV-008 | 論理構造から SQL の再生成 | REV-004 の後、「SQL 論理構造」を編集して「論理構造から SQL を生成」を押す | `POST /api/nl2sql/reverse/sql` が呼ばれ、「再生成 SQL」に SQL と生成日時（未実行）が表示される。SQL は実行しない（e2e: `nl2sql-workflows.spec.ts`） | `mock-responses/reverse.deep.success.json`（`logical_structure` の形） |
| REV-009 | 質問から SQL の生成 | REV-004 の後、「自然言語の質問から SQL を生成」を押す | `POST /api/nl2sql/reverse/question-sql` が呼ばれ、「自然言語の質問から生成した SQL」に SQL と生成日時（未実行）が表示される。SQL は実行しない（e2e: `nl2sql-workflows.spec.ts`） | `mock-responses/reverse.deep.success.json`（`question` の形） |

## 7. 実行履歴

対象 API:

- `GET /api/nl2sql/history`（検索・状態・種類・期間・実行者・ページをサーバーへ渡す）
- `GET /api/nl2sql/history/{history_id}`

| ID | 機能 | 手順 | 期待結果 | テストデータ |
| --- | --- | --- | --- | --- |
| HIS-001 | 初期表示 | `/history` を開く | 「実行履歴を検索」、「状態」・「種類」（既定は「品質評価以外」）・「期間」の絞り込み、件数、共通の表（質問・状態・種類・開始日時・所要時間など）、「最新情報を取得」が表示される（e2e: `history-management.spec.ts`） | `mock-responses/history.success.json` |
| HIS-002 | 空状態 | history が空 | 「まだ実行がありません」と「SQL 生成を開く」が表示される（e2e: `history-management.spec.ts`） | `mock-responses/history.empty.json` |
| HIS-003 | 検索 filter | 「実行履歴を検索」に語を入力 | 検索語が `GET /api/nl2sql/history` へ渡り、サーバーが返した行だけ表示される。0 件なら「条件に一致する実行がありません」と「条件をクリア」が出る（e2e: `history-management.spec.ts`） | `mock-responses/history.success.json` |
| HIS-005 | 状態の絞り込み | 「状態」で「完了」・「ブロック」・「停止」を切り替える | 条件が API へ渡り、ブロックした実行が分けて表示される（e2e: `history-management.spec.ts`） | `mock-responses/history.success.json` |
| HIS-007 | 詳細 | 一覧の質問のリンクを押す | `?id=` の全幅の「実行の詳細」が開き、概要（業務プロファイル・生成の方式・結果の行数など）→「処理の経過」→「SQL と結果」（実行した SQL）→「フィードバック」の順に表示される。「一覧へ戻る」で条件とページが戻る（e2e: `history-management.spec.ts`） | `mock-responses/history.success.json` |
| HIS-008 | SQL 生成で開く | 自分の SQL 生成の実行の詳細で「SQL 生成で開く」を押す | `/query` に遷移し、質問・実行エンジン・業務プロファイルが入る。SQL の生成と実行はしない。他の人の実行とチャットの実行には出ない（e2e: `nl2sql-workflows.spec.ts`） | `mock-responses/history.success.json` |
| HIS-009 | refresh | 「最新情報を取得」を押す | 押したボタンが処理中になり、取得の後に「最新の状態に更新しました。」の通知が出る | `mock-responses/history.success.json` |
| HIS-010 | load error | history GET を 500 にする | 一覧の位置に「実行履歴を読み込めませんでした。」と「再試行」が表示され、前の一覧があれば残す（e2e: `history-management.spec.ts`） | `mock-responses/error.persistence-unavailable.json` |

## 8. 推奨 Playwright fixture 利用例

```ts
import { test, expect } from "@playwright/test";
import executeSuccess from "../../docs/test-data/nl2sql-ai-utilization/mock-responses/execute.success.json";

test("SELECT SQL を実行して結果を表示できる", async ({ page }) => {
  await page.route("**/api/nl2sql/execute", async (route) => {
    await route.fulfill({ json: executeSuccess });
  });

  await page.goto("/direct-sql");
  await page.locator("#direct-sql-input").fill("SELECT ORDER_ID, CUSTOMER_ID, TOTAL_AMOUNT FROM ORDERS");
  await page.getByRole("button", { name: "SQL 実行" }).click();
  await expect(page.getByRole("heading", { name: "実行結果（2 行）" })).toBeVisible();
});
```

## 9. 後片付け

- 実 Oracle で検証した場合は、履歴と feedback が検証用 profile に保存されていることを確認する。
- DML / DDL fixture は実行禁止。安全境界でブロックされることだけを確認する。
- アプリ内フィードバックは実行履歴に評価を保存するため、専用検証 profile で実施する。
- 回答前の確認（query session）は versioned state を作成するため、検証後に対象 session をアーカイブするか検証 DB を破棄する。
