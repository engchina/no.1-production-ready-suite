---
title: "Agent のチャットと回答の流れ"
version: 1.0.0
status: approved
owner: agent
created: 2026-12-07
updated: 2026-12-07
---

# Agent のチャットと回答の流れ

> [agent-control-plane-design.md](./agent-control-plane-design.md) の §6 の本文。チャットの会話・処理の経過・支援タスクの状態・RAG の結果に足す案内・回答の確定を扱う（#6157 で、親の文書の旧「UI information architecture」の 1 つの段落から分けた。節番号は親の §6）。
> MCP 接続・回答前の確認・資料・データで確かめていない回答の設定は [agent-mcp-design.md](./agent-mcp-design.md) §4.1、守る規則は [agents/runtime.md](./agents/runtime.md)。
> 廃止した仕組み（業務ガイドの照合・回答の段落ごとの検証・図の確かめ直し・旧スキルの多段の手順）の記述は保管した（今の仕様ではない。保管した文書は [README.md](./README.md) の「保管した文書」からたどる）。
> 文中の質問・回答・台帳の値の例は、評価用の合成データ（`agent/backend/tests/`・`rag/evaluation/business-support/`）のもの。

## 6.1 チャットと会話（#768）

チャット（`/chat`。#768）は業務利用者の入口。使ってよい Agent を選び、会話の履歴（既定で閉じ、会話の欄の上端の行の左端の開閉ボタンで開く。lg 以上は左のパネル、未満は side sheet。#889）・会話・入力欄を出す（RAG のチャットと同じ型）。

- **会話と Run**: 1 往復が 1 Run で、`RunCreateRequest.thread_id` で会話を続ける（省略すると新しい会話。`RunState.thread_id` に入る）。前の Run の状態・履歴は、`RunState.thread_parent_run_id` でたどる、選んでいる分岐の祖先だけを使う（[D-7236](../../docs/decisions/D-7236-chat-question-retry-branches.md)）。会話の中の Run の順（最初の質問・会話の表示と名前・分岐の新しさ）は `RunState.thread_seq`（会話の中の番号。作るときに同じ会話の最大 + 1、新しい会話は 1。同じ番号なら run id の順）で決め、作成日時（OS の時計。時刻の同期で戻ることがある）を使わない。Oracle の保存先では、続ける会話の Run は別のプロセスの変更をそろえてから番号を決め、同じ transaction で書く。番号の無い既存の Run は、読み込みで会話ごとに作成日時の順に番号を振って書く（#5150）。
- **会話の履歴**: 組み込み Runtime は同じ分岐の完了した前の Run の質問と回答（`kind="answer"` の成果物）と使ったツールの名前（結果は渡さない）を、3 製品共通の予算（`PLATFORM_CHAT_HISTORY_*`。新しい往復からターン数と文字数に入るだけ。#1818）で、`<conversation_history untrusted="true">` の未信頼のデータとして質問の前の利用者のメッセージに付ける（assistant の発話としては渡さない）。
- **会話の API**: 会話の一覧・詳細は `GET /threads`・`GET /threads/{thread_id}`（会話の持ち主だけ。別の利用者・別の Agent の会話は 404 で、続けることもできない。system_admin は全員の会話を閲覧できるが、続きの質問は持ち主だけ。[security-rbac.md](./security-rbac.md) §4.1）。名前の変更は `PATCH /threads/{thread_id}`（`{"title"}`。1〜80 文字。最初の Run の `metadata.thread_title` に置く）、削除は `DELETE /threads/{thread_id}`（#1817。持ち主と、運用の操作として system_admin）。削除は Run を監査・フィードバック・評価・利用量のために残し、会話からの参照（`thread_id`）だけを外す（元の会話は `metadata.deleted_thread_id`）。回答の作成中・承認待ちの Run がある会話は 409。
- 実行中・承認待ちのあいだは次の質問を送れない（前の回答を履歴に含めるため）。Run は Agent とゴールだけを受け取る（実行先の選択は無い）。

## 6.2 処理の経過（Run の trace の投影。#1359・#3226）

回答の処理の経過（画面の `ChatProgress` と実行の詳細の処理の経過。#1359）は Run の trace（span の木）の投影で（#3226）、span は共通の span の表（`PLATFORM_TRACE_SPANS`。案 A）にある。組み込み Runtime の実行の区間（`agent.execute` / `agent.resume`）の `operation_trace(listener=...)` が span の開始・表示用のデータの変更・終了を知らせ、process の書き手（`features/agent/trace_spans.py`。保存先が Oracle なら共通の `TraceSpanWriter` を API の lifespan と runtime dispatcher の起動の後に始め、終了で止める。memory / file の保存先は同じ形の span を process の中に持つ）が、Run を実行した利用者を持ち主にして表に書く。主の処理は queue に積むだけで DB を待たない。表に入れないものだけを Run に残す（Run の lock の中。`record_builtin_span`）: 実行の全体の span の `trace_id`、工程の詳細 `span_details`（span id → ツールの内部名・引数と結果）、記録した待ちの回 `trace_wait_rounds`、実行の区切りを確定したときに書けなかった span の数 `trace_dropped_spans`。終わった Run・置き換わった実行の知らせ（停止の後に終わった span）は表に書かず、表で実行中のまま残った span は Run の終端に合わせて閉じる。

- **工程の種類**: 工程の span は表示用のデータ（`SpanDisplay`）で種類を持つ: モデルの呼び出し（`gen_ai.chat`）は応答がツールを求めたら `plan`、最終の回答なら `respond`（呼び出しの後に決める）、ツールの呼び出し（`gen_ai.execute_tool`）は `tool`（実行しなかったツール〔却下・方針で拒否・上限・引数の誤り〕も `skipped` で残す）、承認・回答前の確認の待ちは、待ちが終わって再開した区間で終わった区間の span（`agent.approval_wait` / `agent.confirmation_wait`）にする（待っている間は見出しの状態とカードで示す）。再開の区間は同じ trace の、前の区間の子。最終の状態（完了・失敗・停止）は Run の状態が正本。
- **画面の読み方**: 画面は `GET /runs/{run_id}/trace`（Run を今の判定で開き、その Run の trace id だけで表を読む。system_admin は同じ trace の全員の span、それ以外は Run を実行した利用者の span。工程の詳細は Run から足し、Run の終端のイベントで閉じる）を共通の `useTraceProgressSnapshot` で読み、実行中は読み直す。書けなかった span があれば「一部の処理だけを記録しています。」、表に書く前の Run（`trace_store` が無い）は古い形式の案内を出す。
- **製品をまたぐ trace（#3272）**: MCP の呼び出し（`mcp.request`）は traceparent を HTTP header と JSON-RPC の `params._meta` の両方で送り、呼び先（RAG / NL2SQL）がサービストークンの要求の traceparent を親にすると、呼び先の span（持ち主はサービストークンの `sub` = Run の利用者）が Agent の木の `mcp.request` の下に出る。`mcp.request` は OpenTelemetry の MCP の semantic conventions の `mcp.method.name`（`tools/call` なら `gen_ai.tool.name` も）を持ち、利用者向けの処理の経過の木は `tools/call` だけを行にする（`initialize`・通知・`tools/list` は出さない。技術の trace の一覧には残す。#3272）。Run の最初の区間（`agent.execute`）は、Run を受け付けた要求（画面・API キーの外部の MCP クライアント）の traceparent を親にせず新しい trace を始め、要求の span は span link（`trace_link_context`）にだけ残す（RAG / NL2SQL と同じ `operation_trace_parent` の規則。外部の要求が Run の trace id を決められないようにする。#3272）。呼び先（RAG / NL2SQL）の span は、呼び先が付けた工程の名前（`display_name`。呼び先の画面と同じ名前）で出し、製品の境目の行に製品名（「RAG · 文書の検索」）を添える（Agent の工程の定義では訳さない。#3272）。
- **手順の一覧（#7266・[D-7266](./decisions/D-7266-task-step-list.md)）**: 依頼を 2 つ以上の手順に分けたとき、モデルが作業を始める前に `task_steps_write` で手順の名前の一覧を書き、手順を変えたときだけ全体を書き直す。記録は Run の step の引数だけで、画面（`agent/frontend/src/lib/task-steps.ts`）は最後に受け付けた呼び出しから一覧を作り、チャットと実行の詳細の処理の経過の上に番号つきで出す。手順の状態は持たない（進みは処理の経過が示す）。この呼び出しは作業ではないので、処理の経過の行（span）にせず、支援タスクの予算・回答の経路・根拠の判定・会話の履歴の使ったツール・品質評価のツールの呼び出しに数えない（進展の無い呼び出しの判定は、間に作業を挟めば数え直す）。監査ログには残る。コードは一覧を読んで実行を進めない（D-5154）。

## 6.3 支援タスクの状態と予算（#1243）

組み込み Runtime は Run の終わり（承認待ちで止めるときも）に、ツールの呼び出しから支援タスクの状態を成果物（`kind="support_task"`・「支援タスクの状態」、`schema_version` 1）に残す。項目は会話・持ち主・目的（分岐の最初の質問）、分かっている条件（`rag_chat` に渡した `conditions` と、RAG の回答のツールの出力の `guide.known_conditions`。値・出所・時刻、上書きした古い値）、確かめ中の問い（`clarifications`）、使った業務ガイド（id・版）、残った不足（`gaps`）、根拠の参照（document_id・chunk_id・chunk_set_id・ファイル名。本文は持たない）、予算の消費（Run と分岐の通しのツール・RAG の呼び出し・NL2SQL の問い合わせの回数と時間）。同じ分岐の次の Run は、同じ持ち主の前の完了した Run の状態を読み、短い「支援タスクの状態」として指示の末尾に足す（条件は聞き直さず `conditions` に入れ、新しい発言の値で上書きする）。状態は補助で、正本は RAG の回答と根拠。ツールを呼ばず、引き継ぐ状態も無い Run には残さない。

予算は `AGENT_MAX_RAG_CALLS_PER_RUN`（既定 10。Run ごとの `rag_search`・`rag_chat` の合計。#5373。本文を読む `rag_read_source`・`rag_outline`・`rag_read_document`・`rag_read_section` は軽いので数えない）と `AGENT_MAX_NL2SQL_CALLS_PER_RUN`（既定 30。Run ごとの `nl2sql_query`。結果の取得 `nl2sql_get_job`・プロファイルの一覧・推薦は数えない）、`AGENT_MAX_TOOL_CALLS_PER_TASK`（既定 1000。同じ分岐の通しのツールの呼び出し。やり直した分岐には、元の分岐だけの消費を数えない〔#7236〕）。Run ごとの上限は予算の種類（`support_task.RUN_BUDGET_TOOLS`）ごとに同じ仕組みで数え、0 以下は上限なし。超える呼び出しは実行せず、ツールの結果（`error_code="budget_exceeded"`、step は失敗）でモデルに知らせ、Run は失敗にしない。消費は Run の step から数えるため、承認の後の再開で 0 に戻らない。失敗・取消の Run は状態を残さないが、その消費（実行したツールと、結果を受け取る前に止まった呼び出し）は、前の完了した Run の状態に足して次の Run の分岐の通しの予算に数える（#1277。失敗する Run を繰り返して上限を超えさせない）。

## 6.4 回答の経路（#1283）

RAG から Agent へは呼ばない・案内しない。RAG の回答のツール（`rag_search` / `rag_chat`）の結果の `outcome` が `needs_environment_data`（資料だけでは確定できず、現場の値・記録の確認が要る）のとき、Control Plane がモデルへの結果に `next_step` を足す（`rag_next_step`。記録する step の結果は RAG の結果のまま）。この Run に現場のデータを確かめる道具（RAG 以外の MCP 接続のツール）があれば `action="continue_with_tools"`（`tools` に名前）、無ければ `"answer_with_confirmations"`。スキルの指示は `next_step` に従うことを書く。支援タスクの状態の `route` に、この Run の経路（`rag` / `rag_then_tools` / `tools` / `none`）・理由（最後の RAG の回答のツールの対応）・`environment_data_required`・続けた道具（`continued_with`）を Run の step から決定的に残す（`run_route`）。`outcome` が `needs_clarification` のときは `action="ask_clarification"`（`questions` に確かめる問い）を足し、手順・分岐ごとの答えより先に問いを返させる（#1322）。単純な質問は 1 回の取得の根拠で答え、分解・追加の探索・図の確認は要るときだけにする（planner・grader を足さない）。

## 6.5 RAG の呼び出しと、結果に足す案内

どの案内もモデルへの結果に足すだけで、記録する step の結果は RAG の結果のまま。引くか・読むか・呼び直すかはモデルが決める（Control Plane が読み替えて実行はしない）。

- **引数**: RAG の回答のツール（`rag_search` / `rag_chat`）の 1 回の呼び出しは 1 つの質問で、何を調べるか（質問をどう分けるか）はモデルがスキルの手順で決める（#5125。planner・workflow engine は作らない。#756）。組み込み Runtime が引数に決定的に足す・直すのは、そのツールの入力の schema にある次のものだけで、モデルに任せない: 利用者の元の質問（`original_question`。Run の目標。モデルが検索文を短く言い換えても、回答の要求の単位を落とさない。#2261）、利用者に確認しない Run の `skip_clarification`（#5342。モデルに見せない）、登録済みQ&Aの選択（`approved_faq_id` / `skip_approved_faq`。[agent-mcp-design.md](./agent-mcp-design.md) §4.1）、データの範囲（[agent-control-plane-design.md](./agent-control-plane-design.md) §2）、件数の引き上げ（下の「段の検索の決定的な補助」の (1)）。図はモデルが `rag_read_source` の `include_image` で読む。画像を読めないモデルには `rag_read_source` の `include_image` を見せない（`support_task.image_input_schema`。本文は読める）。
- **多段の質問（#1345・#1351）**: RAG は部品を出し、組み立ては Agent が行う（planner・workflow engine は作らない。#756）。データつきのスキル（`rag-chat-and-data`・`rag-search-and-data`）は順序を決めない判断のループで、足りないものを判断してツールを呼び、結果を確かめて戻る（手順の正本は `skills/<name>/SKILL.md`。[agent-control-plane-design.md](./agent-control-plane-design.md) §2）。Control Plane は根拠を集める・読むツールの結果に、本文の「第 N 章を参照」「別表 N 参照」など同じ文書の別の箇所への参照（`references`。文書・参照・読み方。`text_references`）と、この Run で残る RAG の検索の回数（`rag_calls_remaining`）をモデルへの結果に足す（記録する step の結果は RAG の結果のまま）。根拠の `references` に別の文書（`document_title`）があれば、同じ文書の参照（`text_references`）と同じ形で、参照先の文書名と表記で引く手がかりを結果の `references` に足す。
- **章節を読み切る案内（#1438）**: RAG の根拠には属する章節（`section`。文書の詳細の章節ナビゲーションの章節の id・頁の範囲・文字数・親）が付く。Control Plane は、質問（Run の目標と検索の query）が手順・一覧・条件の語（「手順」「すべて」「項目」「条件」など）を含むとき、根拠を集めるツールの結果に、抜粋より長い章節（最大 3 つ。回答に使った根拠を先に）と読み方（`section_reads`。`section_read_note`）を足す。`rag_read_section` の結果には、続きがあれば `next_cursor` で続きを読む案内を、読み切ったら（階層 2 以上の章節で、質問がまとまりを求めるとき）親の章節へ上がる案内を足す。章節を読むかはモデルが決める（読み替えて実行はしない）。質問が手順・一覧・条件のまとまりを求めるとき、Control Plane は Run の step から章節ごとの読み取りの状態（`section_coverage`。同じ接続・文書・`section_id` の読み取りで `section_complete=true` に達したか、上の章節を読み切ったか。`cursor` の呼び出しは、その cursor を返した章節に対応付ける）を決定的に追跡し、回答に使った章節（回答が chunk の id を書いた・本文や題名と当たる。探索で読んだだけの章節は数えない）の続きが残っていれば（`rag_read_section` で読み始めず、根拠を集めるツールの抜粋だけを使った章節も、章節が抜粋より長く chunk をすべて得ていなければ読んでいないとして数える。文書を先頭から `rag_read_document` で終わりまで読めば読み切ったとみなす。#2503）、略号・別名と同じ 1 回の枠で、章節と `next_cursor` を挙げて差し戻す（経過の `tool_grounding` の `section_retry`）。続きの位置が古い（`source_stale` / `cursor_invalid`）ときは `rag_outline` から読み直す案内にし、取り込み直した文書の同じ題名の章節を読み切れば読んだとみなす。この実行のツールの呼び出しが上限に達していれば差し戻さず、取り消した Run も差し戻さない。章節を読む案内（`references`・`section_reads`）と網羅の判定（差し戻しと「読み切れていない章節」の注記）は、`rag_read_section` をモデルに渡した Run だけで行う（読むツールの無い Run には読めないことを求めない。判定は `section_coverage.reads_sections` の 1 か所。#5342・#5366）。

### 段の検索の決定的な補助（#1351）

きっかけは #1335 の評価（Agent が `evidence_limit=5` を選んで答えの chunk が上限で切れ、同じ話題の言い換えを繰り返して予算に達した）。

1. **件数の引き上げ**: モデルが `rag_search`・`rag_chat` の `evidence_limit` を既定（ツールの入力 schema の `default`。RAG の契約の `rag_search`・`rag_chat` はどちらも 12）より小さくしたら、Control Plane が既定に引き上げて呼ぶ（step には送った値を残す。既定より大きい値は変えない）。検索する件数の `top_k` も同じく（#1403。#1362 の再評価で、データの範囲で検索・回答プロファイルを固定した業務 Agent が `top_k` 5 / 10 を渡し、台帳の行が検索の結果に出ずに段を取りこぼした）、既定（契約の `rag_search` の `top_k` の `default` は 50〔#3512〕。`rag_chat` は `top_k` を持たない）より小さい値を既定に引き上げる。上限（入力 schema の `maximum`。`top_k` 100・`evidence_limit` 50）を超える値は上限に丸め、呼び先の入力検証で失敗させない。直したときはモデルへの結果に、直した値（`requested`・`sent`）と次から件数を省略する案内（`adjusted_limits`）を足し、モデルに見せるツールの schema の件数の説明に「多段の質問では省略する」を足す（`search_limit_schema`。実行の定義は契約のまま。`adjusted_search_limits`）。
2. **同じ検索の繰り返し**: 同じ Run で、同じツール・同じ範囲（検索・回答プロファイル・ナレッジベース・フィルター・条件）の成功した検索と query が同じかほぼ同じ（NFKC・大文字小文字・空白・句読点と記号・助詞を除いて、文字の 2-gram の Jaccard 係数が 0.8 以上。`repeated_query_note`）なら、モデルへの結果に繰り返しを止める案内（`repeated_query`。回数・似た query・次の手）を足す（記録する step の結果は RAG の結果のまま。呼び出しは止めない）。
3. **台帳の行の略号・区分（#1365）**: きっかけは #1335 の再評価の D（69 Run のうち 44 Run が 1 回の検索で答え、台帳の行の「担当部署: 経」の「経」を引く次の段をしなかった。略号の表は 1 回目の結果に前後の文脈として 21〜142 位にしか出ない）。根拠を集めた結果（`rag_search`・`rag_chat`）に、この呼び出しの query の実体（正式名・略称・ID。NFKC・大文字小文字・空白と記号を除いて比べる）が値に当たる台帳・一覧の行（表計算の 1 行の記録。根拠の `content_kind=record`、または表計算の 1 行の場所）があり、その行に略号・区分のような短い値（2 文字以下。数字だけの値は除く）があって、この Run の検索の query にまだ語として出ていなければ、モデルへの結果にその値と意味を引く次の段の案内（`record_codes`。項目・値・行の実体・根拠と `next_step`。5 件まで）を足す。案内だけで、呼び出しも回答も止めない。案内を足してもモデルが引かずに答えることがある（#1958。#1865 の base で「担当部署: 安」を「安部の承認者」と答えた）ため、回答を確定する前に Runtime が 1 回だけ確かめる（`support_task.unresolved_hops`・`builtin_runtime._require_hops`）: この Run の根拠の結果の `record_codes` の値のうち、どの検索の query にも出ず、根拠の資料の本文（記録でない根拠）にも意味が出ていないもの（2 文字は本文に含まれる、1 文字は「値」か「項目 値」の形）と、query の実体に当たる記録の略称・別表記の列の値（3 文字以上）が根拠の資料の本文に出ているのに回答に無いもの（「略称・別表記: HRM」と保守計画の「ＨＲＭ: 毎月第 2 土曜日」）があれば、その値を挙げて「意味が要るなら引いてから答え直す。要らなければそのまま答える」を利用者のメッセージとして足して Run を続ける（拒答のガード #1835 と同じ形。元の回答と差し戻しは経過の `tool_grounding` の `hop_retry` に残す）。確認の質問だけの回答・承認で止まった Run・拒答にした Run は対象外。挙げるのは回答が使っている値だけ（#1978。台帳の行の質問に関係しない列〔機密区分・重要度〕まで挙げると、ほとんどの Run で差し戻し、要らない区分を引き直して正しい回答を崩した）: 対象は回答か質問が指す記録（この Run の根拠の記録のうちその行だけにある 3 文字以上の値が出る記録）だけ。略号・区分は略称・別表記の列を除き、回答に出る値（半角英数は前後が英数でない語として、それ以外はその記録のほかの値を除いた回答に）で、質問が条件として挙げていないもの。意味の有無は `rag_search` の回答の文（台帳の行の引き写しを除く。根拠の一覧は件数で切られる）も見る。略称・別表記は、回答が名前を挙げた根拠の資料の本文に出るもの（回答がどの資料の名前も挙げなければ、どの資料でも）。同じ 1 回の枠で、業務データの照会（`nl2sql_query`）を渡した Run で、資料の根拠のツールだけを呼んで `nl2sql_query` を呼ばず、回答に資料に記載が無い・確かめられないと述べる段落（`answer_passages.is_absence_conclusion`）があれば（`support_task.missing_data_lookup`。#1979。#1865 の測り直しで「モニターの単価は資料からは確認できません」と答えた）、「業務の対象の値なら `nl2sql_query` で引いてから答え直す。業務データに無い値ならそのまま答える」を足して差し戻す（経過の `tool_grounding` の `data_retry`。略号・別名が残っていればそちらを先にし、重ねない。利用者が業務データの確認を取り消した Run は対象外）。
4. **旧版の年度・版（#1405）**: きっかけは #1362 の再評価の D（「定期保守計画の 2025 年度と 2026 年度では」の比較に `include_superseded` を渡さず、今の版だけで答えた）。`include_superseded` を渡さない根拠を集めた結果の `older_versions`（RAG が返す、当たった今の版の文書の旧版。文書名と先頭の見出しのタイトル）のうち、タイトル・文書名に利用者の質問かこの呼び出しの query の年度・版（西暦の年・和暦の年・第 N 版。NFKC で比べる）が当たる旧版があれば（質問が「旧版」「改定前」などを尋ねるなら全部）、モデルへの結果に旧版も含めた検索し直しの案内（`superseded_versions`。旧版・当たった語と `next_step`。5 件まで。`superseded_versions_note`）を足す。今の版の年度だけを尋ねる質問には出さない。案内だけで、旧版を既定で検索に含めない。

## 6.6 回答の確定

組み込み Runtime は、モデルの最終の回答を確定するときに、主に次を順に行う（`builtin_runtime._finish`。ほかに、根拠の出典・業務データの参照・識別子の表記の整形がある）。回答の中身と資料を照合する検査（生成後の確認）は持たない（#4714。根拠の ID の実在の確認と、決定的な照合での根拠の結び付けだけ）。

1. 調べるのに使ったツール・プロファイル・内部の ID だけを述べる行を外す（`answer_references.without_lookup_notes`。#2328。使ったツールと根拠は画面と MCP の `sources` が別に示す）。
2. 回答に使った章節を終わりまで読んだかを確かめ、読めていない章節は回答に「読み切れていない章節」として示す（`section_coverage`。#2492。§6.5 の差し戻しの後も残った分）。
3. 成果物「回答の根拠」（`answer_evidence`。AI に渡した根拠と回答で引用した根拠。#2328）を残す。根拠を返すツールを呼ばなかった Run には残さない（[agent-mcp-design.md](./agent-mcp-design.md) §4.1「回答の根拠」）。
4. 最終の回答に安全チェックを当てる（#5062。個人情報は伏せ、攻撃・不適切な内容は停止の文にする）。
5. 回答の対応（`outcome`。`answer_outcome.py`。#1305）と回答の注意書き（#2405・#5859）を成果物 `answer` に付ける。

**本人の回答の書き方（#7304。[D-7304](../../docs/decisions/D-7304-answer-style-profile.md)）**: 回答の検査と差し戻しがすべて終わり、上の 1〜5 に入る前に、本人がオンにしていれば、回答の文だけをツールを持たない別の 1 回で書き直す（`answer_style.with_answer_style`）。1 つのモデルがツールの選択と回答の両方を行うので、書き方は業務 Agent の指示に入れない。角括弧の印・URL・数字が元と違う、または失敗したら、元の回答を使う。使うのは、本人が自分の会話で、公開中の業務 Agent に送った質問だけ（自動実行・MCP・品質評価・再実行・下書きでは使わない）。出力の契約・構造化出力を持つ Run、RAG の回答をそのまま使う Run、確認の質問だけの回答も書き直さない。

この 5 つは、モデルが自分で回答を書いた通常の経路のもの。RAG の回答をそのまま最終の回答にした Run（`rag_answer`。#5342）と、出力の契約（`output_contract`）を持つ Run は、モデルの回答の整形にあたる 1 と 2 を当てず、3〜5 だけを行う（`rag_answer` の「回答の根拠」は、引用を RAG の `used_in_answer` から作る）。根拠・データのツールを呼ばずに作った回答を拒答にする設定（#1835）の Run は、拒答の文に回答の対応と注意書きだけを付ける。

回答の対応は、RAG の回答の記録と同じ 6 つの値（`answered` / `conditional` / `needs_clarification` / `needs_environment_data` / `needs_human` / `insufficient_evidence`）で、モデルを呼ばずに Run の step（ツールの引数と結果）と実行の成否から決定的に決める（回答の語の形では決めない。#4714。決め方の順と `basis` の値は `answer_outcome.py` の docstring が正本）。決められなければ `outcome` を付けずに回答を保存する。業務支援の評価（#1289 の D）はこれで採点する（`rag/evaluation/business-support/README.md`）。モデルに対応を申告させる（構造化出力）方式は、回答の形が Agent ごとに変わり、申告と本文の食い違いの扱いも要るため採らない。品質評価のケースの結果は回答の対応（`answer_outcome`・`answer_basis`）と、拒答が根拠・データのツールで調べる前か後か（`refusal_stage` の `before_tools` / `after_tools`）を持ち、集計は `refused_before_tools` / `refused_after_tools` で数える（調べた結果として根拠が無かった拒答と、調べずに拒答したものを分ける）。

## 6.7 根拠・データのツールを呼ばない回答・ツールの失敗・差し戻し

- **資料・データで確かめていない回答（#1835・#5859）**: 業務 Agent ごとの設定 `ungrounded_answer_policy`（`annotate` = 注意を付けて表示する〔既定〕/ `refuse` = 拒答する）で扱いを決める。設定の説明は [agent-mcp-design.md](./agent-mcp-design.md) §4.1「資料・データで確かめていない回答」、対象と例外の正本は `tool_grounding.py` の docstring。差し戻し・拒答と元の回答は Run の経過（イベントの `tool_grounding`）にだけ残す。呼んだかは Run の step で数え（失敗・承認の却下・評価の dry-run・自動実行で承認が要るため呼ばなかったものも数える）、Control Plane が自分で呼んだもの（確認の取り消し）は数えない。チャット・自動実行・品質評価の Run は同じ扱い。
- **根拠・データのツールの実行の失敗（#2475）**: モデルが根拠・データのツールを呼んだが 1 つも結果を得られず、呼び先で実行できずに失敗した呼び出し（`mcp.*` / `external_mcp.*` / `tool.unhandled_error`。`mcp.tool_error` は呼び先が 4xx〔引数・権限・対象が無い〕で返したものを除く）があるまま回答を確定したら、回答を出さずに Run を失敗（`runtime.grounding_tool_failed`。ツールの名前とツールが返した理由に「資料・業務データに根拠が無いという意味ではありません」を添える）にする（`tool_grounding.grounding_failure`）。検索を終えられなかった回答を、資料を調べた結果の根拠の不足と読ませないため。確認の質問だけの回答・NL2SQL の SQL の生成前の確認で止まった Run・承認で止まった Run は対象外。RAG は回答の pipeline の AI の API の失敗を、汎用の内部エラーではなく種類つきの 5xx（`RAG_ANSWER_AI_API_FAILED`。`details` は種類・例外の型・呼び先の status と error code・工程・呼び先が示した待ちの秒数だけ）で返す（REST の検索・業務ガイドの下書きの試答も同じ分類の status と文。#2667）。
- **差し戻しの文**: 差し戻しの文と本文の確認の質問は Run で分ける（`tool_grounding.retry_message`）: 確認のツール（`ask_user_confirmation`）を渡した Run は「先に資料・業務データのツールで調べ、決まらなければ確認のツールで聞く。本文に確認の質問を書かない」（#1881）、利用者に確認しない Run（方針 `assume` と「確認せずに回答」を選んだ Run と、無人の Run〔品質評価・自動実行。利用者に聞けない。#1959〕。#1903）は「確認の質問はせず、ツールで調べ、決まらない点は前提を示して答える（条件ごとに分ける）。業務プロファイルなどの推薦が null でも聞き返さず、推薦の候補か一覧の説明から最も合うものを選んで調べる」（どのプロファイルで調べたかは回答に書かない。使ったツールと根拠は回答とは別に示す。#2328）、それ以外（上限に達した Run）は「曖昧なら確認の質問だけを返してよい」。確認のツールを渡した Run と利用者に確認しない Run では、ツールを呼ばずに本文の確認の質問だけを返した回答も 1 回差し戻す（あいさつへの返事〔回答があいさつ・お礼の決まった文を含むか、質問があいさつ・お礼だけ〕と、用件を聞くだけの回答〔「社内の規程や手順について、知りたいことをお知らせください。」「何についてお調べしましょうか？」。対象を確かめる聞き返しは含めない。`answer_passages.asks_for_request`。組み込みのスキルの「入力の種類を分ける」で、あいさつ・お礼・質問でない入力に返す形。#1929〕は除く。#1879）。差し戻しの後も本文の聞き返しだけなら、拒答にはせずそのまま出し、経過に `text_clarification` を残す（拒答は範囲外・確かめられない質問のためのもの）。拒答した Run はフィードバックの「答えられなかった」（`unanswered`）に数える。

## 6.8 画面の出し方

回答の本文は、ツールが返した根拠に段落を結び付けられるとき、RAG と同じ「参考情報」の節（根拠の原文と「根拠：文書 p.N」）を付けて出し、本文の根拠の ID の印は文字で出さず根拠の行にする（`agent/frontend/src/lib/answer-structure.ts`。#2328・#2707。[agent-mcp-design.md](./agent-mcp-design.md) §4.1「回答の根拠」）。結び付けられないときは Markdown のまま描く。回答の上の処理の経過にツールの段（MCP のツールの表示名 `title` があれば表示名。開くと内部名・引数・結果。#2294 / #2324）、回答の下に RAG のチャットと同じ共通の並び（`AnswerFooter`: 回答の注意書き → 根拠の塊〔「AI に渡した N 件 ／ 回答で引用 M 件」。成果物 `answer_evidence`。#2328〕→ 評価。#2707）で畳んで出し（実行の詳細は根拠の塊を別の Section「回答の根拠」に置く）、承認待ちはその場で承認・却下する（`agent.approvals.decide` を持つ利用者だけ）。

画面の構成（ナビ・ページの型）は [agent-control-plane-design.md](./agent-control-plane-design.md) §7 と [frontend-page-archetypes-spec.md](./frontend-page-archetypes-spec.md)。
