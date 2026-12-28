---
title: "SQL 生成のジョブ"
version: 1.0.0
status: approved
owner: nl2sql
created: 2026-12-28
updated: 2026-12-28
---

# SQL 生成のジョブ

SQL 生成の画面（`/query`）・MCP の `nl2sql_query`・SQL 生成評価が共通で使う、生成と実行のジョブの設計。「AI 活用」の「チャット」（`/chat`）は 3 製品で同じ Agent のチャット（[D-7348](../../docs/decisions/D-7348-ai-use-one-set.md)）で、NL2SQL を MCP で呼ぶ。DB の管理の質問は「DB 管理チャット」（[db-admin-chat.md](./db-admin-chat.md)）。

- `POST /api/nl2sql/jobs` は、生成 → 安全性の確認 → 実行 → 結果の整形を 1 つのジョブで行う（権限は `nl2sql.query.generate` と `nl2sql.sql.execute`）。停止は `POST /api/nl2sql/jobs/{job_id}/cancel`。
- 正本は `NL2SQL_STATE_DOCUMENTS` の `jobs`。本人のジョブだけを見られ（ほかは 404）、system_admin は全員のジョブを見て停止できる。
- 実行は `Nl2SqlService._execute_generated_sql` の経路: 業務プロファイルの範囲 → 安全検査（`analyze_sql`）→ 読み取り専用の接続で実行。actor は `actor_scope` で明示し、system_admin と非 system_admin で別の接続 pool を使う（#904）。結果の行は実行履歴に残さない（件数と列だけ）。
- 生成方法は Select AI / Select AI Agent / OCI Enterprise AI。Select AI Agent は業務プロファイルの Agent の資産（SQL ツール・Agent・Task・Team）を使い、SQL ツールは `SHOWSQL` で SQL を作るだけで実行しない（`enable_human_tool` も無効）。Oracle がツールを選ぶ段階で失敗したとき（`ORA-20052`。SQL の生成も実行もしていない）だけ、新しい会話で同じ入力を 1 回だけ送り直す（#6481。最初の失敗は RUN_TEAM の span とログに残る。呼び出し元が会話を渡したとき・SQL 生成評価の 1 試行（再試行を切った呼び出し）・2 回目の失敗は再試行せず、RUN_TOOL や別の生成方法へは切り替えない）。
- `use_ontology_context: true`（既定）なら、業務プロファイルの公開版のオントロジーの文脈を SQL の生成に渡し、生成の後に接地確認をする。

## 生成の方式ごとの安全確認（#1523）

ユーザーの決定（2026-10-12）: Select AI と Select AI Agent が生成する SQL は既定で SELECT 文なので、安全確認をしない。LLM（OCI Enterprise AI。`enterprise_ai_direct`）で生成するときだけ安全確認をする。SQL 生成の画面・MCP（`nl2sql_query`）・SQL 生成評価で同じ（`Nl2SqlService.analyze_sql` の `engine`）。

| 生成の方式 | 安全確認 | ジョブの工程 `safety_check` |
|---|---|---|
| Select AI / Select AI Agent | しない（SELECT だけか・危険な関数・bind の placeholder・未承認の関数・他製品のシステムの表・業務プロファイルの表と列の範囲・LLM の解析の補強のすべて） | 「省略」（`skipped`。`SafetyReport.safety_checked=false`） |
| OCI Enterprise AI（`enterprise_ai_direct`） | 従来どおりすべて | 完了 / 失敗 |
| 生成の方式が無い経路（利用者が編集・入力した SQL の実行、SQL の解析の画面、SQL の論理構造からの再生成） | 従来どおりすべて（画面から受け取った SQL は、誰が作ったかを信頼できない） | — |

- 重複計数の検査（[D-6480](decisions/D-6480-fanout-check.md)）は安全確認とは別の層で、3 つの生成方式すべてに通す。一対多の結合のあとで一の側の値を重複して数える SQL は、理由を付けて 1 回だけ生成し直し、それでも違反なら実行しない（`SQL_BLOCKED`。工程 `safety_check` は失敗。SQL と理由は回答に出す）。強制されない一意制約だけで決まる形は警告、キーが分からない形は「未検査」として工程の詳細に出し、止めない。
- **制約: 業務プロファイルの列の制限（許可した列）は、Select AI / Select AI Agent では効かない。** Select AI の profile の `object_list` は表の単位で、列の制限を表せない。業務プロファイルの表の範囲も、Select AI に渡す `object_list` で生成の対象を絞るだけで、生成した SQL を照合しない。列・行の単位で業務データを守るときは、DeepSec の Data Grant（非 system_admin の実行は DeepSec の context 付きの接続）か、OCI Enterprise AI の生成方法を使う。
- 変えないもの: 実行の接続（読み取り専用。system_admin と非 system_admin で別の接続。#904）、行数の制限、空の条件の質問の遮断（`_apply_empty_filter_generation_guard`。質問の側の確認）、実行履歴の監査。
- MCP（`nl2sql_query`）の応答の `safety_check` は `checked` / `skipped`。SQL 生成評価の Excel の「SELECTのみ」は、省略したとき「省略」。

## 処理の経過（#3226）

処理の経過（`ChatProgress`）は実行の trace（span の木）の投影（3 製品共通。`platform/docs/ux-contracts/run-history.md`「実測 trace と処理の経過」）。SQL 生成（`OperationStatusStrip`）・実行履歴の詳細（`HistoryRunDetail`）・DB 管理チャットが同じ記録・同じ工程の定義で出し、「トレースの詳細」の 2 つ目の表示は置かない（Trace ID は「処理の詳細」に出す）。

- 記録（#3226 の案 A）: span は共通の span の表（`PLATFORM_TRACE_SPANS`。`platform/docs/backend-standard.md`「共通の span の表」）に書く。worker と API の process は起動の後に書き手（`app/features/nl2sql/trace_spans.py` の `start_trace_span_store`。接続は共通認証と同じ pool）を始め、`operation_trace("nl2sql.execute", listener=…)` の span の知らせを書き手の queue に積む（DB もジョブの保存も待たない）。実行の全体（root。画面は行にしない）の下に、開始待ち（`nl2sql.queue`。worker が受け取ったときに作成から受け取りまでの終わった span として `record_span` で記録）と 5 段階の span（`nl2sql.<段階>`。`pr.stage` と表示用のデータの `kind` = 段階の id）、その中のモデルの呼び出し（`gen_ai.chat`）・Select AI（`oracle.select_ai`）などの span が並ぶ。段の中の span も実行中から画面に出る（段の切り替えの保存を待たない）。実行しない SQL（遮断）の実行の段は未実行（`skipped`）の span で残す。worker が受け取る前は span が無く、画面は開始待ちの仮の行を出す（最初の span で木に置き換わる）。
- ジョブ（と実行履歴の行・DB 管理チャットのターン）に置くのは、trace id（`trace_id`）・書けなかった span の数（`trace_dropped_spans`。実行を確定する保存で入れる）・工程の詳細（`span_details`。span id → 段を開いて見る詳細。表には入れない内容）だけ。工程の詳細は段の切り替え・完了・失敗の保存で出す（保存の往復は増やさない。#904。`test_nl2sql_db_roundtrips.py`）。最終の状態（完了・失敗・停止）はジョブの状態が正本で、表で実行中のままの span は読むときにジョブの終端で閉じる。失敗は失敗した段の span が失敗、停止（`JOB_CANCELLED`）は段の span の中で確かめ、止めた段を停止（未実行と停止の印 `cancelled`）にする。
- 補足は span の表示用のデータ（`ObservedSpan.set_display`。`params` に値だけ、`details` に段を開いて見る詳細）に入れ、文言は画面が付ける: 生成の段に生成方法（`engine`）、安全性の確認の完了に参照した表（先頭 3 件の `tables` と `table_count`）、実行の完了に取得した行数（`rows`）。Select AI / Select AI Agent の SQL で安全性の確認を省略したときは、その段を未実行（`skipped`）にして省略の印（`safety_check_skipped`）と参照した表を付け、画面は「Select AI が生成した SELECT 文のため省略しました」を出す（#1523）。
- 試行（span の `ATTEMPT`）はジョブの `attempt` より 1 小さい（最初の実行が 0）。lease の切れたジョブを引き継いだ実行（2 回目以降の claim）は新しい試行で span の木を作り直し、読み出しは最新の試行の span だけを返す。画面は試行が変わったら一覧を作り直す（#1358）。
- trace: 画面の要求で作ったジョブは、ブラウザが送った traceparent を親にせず worker が新しい trace で実行する（要求の span は span link にだけ残す）。MCP の入口（`POST /api/mcp`。`app/features/mcp/router.py`）の `tools/call` は `mcp_server_trace` の server の span（`mcp.server`）の中で処理し、サービストークン（Agent の Run）の要求だけ来た traceparent（`params._meta` を優先）を親にする。ツールが作るジョブはその span の下で実行するので、Agent の木の `mcp.request` の下に NL2SQL の span がつながる（見えるのは Run の利用者と system_admin）。API キーの外部の MCP クライアントの traceparent は親にしない（新しい trace）。
- 画面（`OperationStatusStrip`・`HistoryRunDetail`）は `useNl2SqlTraceProgress`（共有の `useTraceProgressSnapshot`）で記録ごとの処理の経過の API を読み、処理中は 1 秒ごとに読み直す。`features/nl2sql/chatProgress.ts` は工程の定義（名前の i18n と補足）・開始待ちの仮の行・API の path と応答の検証だけを持つ。span の無い古い形式の記録は「この実行は古い形式の記録のため、処理の経過を表示できません。」、書けなかった span がある記録は「一部の処理だけを記録しています。」を出す（段の再構成はしない）。
- DB 管理チャットは同期の要求なので、生成と SQL の確認（`db_admin_check`。補足は文の分類ごとの数）の span をターンの ID の span として表に書き、送信中は生成の仮の行を出す。会話を開くときにターンの処理の経過を会話と一緒に読み（`prefetchDbAdminChatTurnTraces`）、ターンを 1 回で描く（後から高さが変わって会話の欄が末尾からずれないように）。
- API: `GET /api/nl2sql/jobs/{job_id}/trace`・`GET /api/nl2sql/history/{history_id}/trace`・`GET /api/nl2sql/db-admin-chat/conversations/{conversation_id}/turns/{turn_id}/trace`（`TraceProgressData`: span の表の snapshot。span ごとに最新の状態 1 件と、記録が終わっていれば終端。`dropped_spans` は書けなかった span の数）。権限・所有者・業務プロファイルの判定は記録の API（`GET /api/nl2sql/jobs/{job_id}`・`/history/{history_id}`・DB 管理チャットの会話）と同じで、画面から trace id を受け取らない。読むのはその記録の trace id の、その実行（ジョブ・ターン）の span だけで、system_admin 以外は記録の実行者の span だけ。span の表を読めなければ 503（画面は前の内容を残して読み直す）。

## 検証

- `backend/tests/test_nl2sql_job_progress.py`: 処理の経過の span の木（開始待ち・各段階・完了・失敗・停止・引き継いだ試行・終端の後）と権限。
- `backend/tests/test_nl2sql_db_roundtrips.py` の `test_business_sql_connection_follows_job_actor`: 実行の接続の種類。
- `frontend/tests/chat-progress.test.ts`: 工程の名前と補足・入れ子・古い形式。
- `frontend/tests/e2e/nl2sql-workflows.spec.ts`・`nl2sql-job-failure.spec.ts`: SQL 生成の画面の実行・停止・失敗。
