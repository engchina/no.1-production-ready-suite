---
title: "Agent の MCP 接続・外部への公開・A2A の設計"
version: 1.0.3
status: approved
owner: agent
created: 2026-12-07
updated: 2027-01-02
---

# Agent の MCP 接続・外部への公開・A2A の設計

> [agent-control-plane-design.md](./agent-control-plane-design.md) の §4（製品の MCP）の本文（#6157 で分けた）。節番号は親の文書の §4 のままで、ほかの文書・コードのコメントの「設計 §4.1」「§4.3」はこの文書の同じ番号の節を指す。文中の「支援タスクの状態」「回答の対応」は [agent-chat-answer-flow.md](./agent-chat-answer-flow.md)（§6）、保存先は [agent-persistence-design.md](./agent-persistence-design.md)（§5）にある。
> どの作業でも守る規則は [agents/mcp.md](./agents/mcp.md)。

## 4.1 MCP 接続（RAG / NL2SQL / 外部 MCP。#233 / #757）

RAG / NL2SQL / 外部 MCP は「MCP 接続」（`config.McpConnectionConfig`、API `/api/settings/mcp-connections`）で
管理する。RAG / NL2SQL は標準の接続 `rag` / `nl2sql`（各製品の `POST /api/mcp`。認証はサービストークン、
aud は製品名。削除できない）。表示名は「ナレッジ検索（RAG）」「データ問い合わせ（NL2SQL）」で変えられない（#1325）。
URL は `AGENT_EXTERNAL_RAG_MCP_URL` / `AGENT_EXTERNAL_NL2SQL_MCP_URL` で、配備がこれを与えた接続は `base_url_locked`
になり、画面・API で URL を変えられない（PATCH は 400。保存した URL・名前は起動時の復元でも使わない）。環境変数が空の
構成（ローカルの開発・その製品を配備しない構成）だけ、画面で URL を設定して保存できる。外部の MCP は画面・`AGENT_EXTERNAL_MCP_SERVERS_JSON` で追加し、
認証方式は なし / API キー / OAuth client credentials / サービストークン。ツールは呼び先の契約（RAG / NL2SQL は
`platform/contracts/mcp/`）をそのまま使い、Agent は引数を作り変えない。

| ツール（モデルに渡す名前） | readOnlyHint | 既定の policy |
|---|---|---|
| `rag__rag_chat` / `rag__rag_search` / `rag__rag_list_search_answer_profiles` / `rag__rag_read_source` | true | 承認なし（`rag_chat`・`rag_search` は回答生成に LLM を使う） |
| `nl2sql__nl2sql_list_profiles` / `nl2sql__nl2sql_recommend_profile` / `nl2sql__nl2sql_get_job` | true | 承認なし |
| `nl2sql__nl2sql_query` | false | 承認なし（#1832。標準の接続の既定。呼び先は SELECT だけを実行し、見える範囲は業務プロファイル・Deep Data Security・利用者の権限で決まる。ツール権限で ask にすれば承認を求める） |
| `nl2sql__nl2sql_cancel_requirement` | false | 承認が必要 |

RAG の会話のチャットは MCP で提供しない（#787）。RAG の MCP の回答のツールは、基本の検索の `rag_search` と、RAG チャットと
同じ流れで 1 問に答える `rag_chat`（会話の履歴は使わない。#5339・#5352）で、ほかに根拠の読み取り（`rag_read_source` など）・
検索・回答プロファイルの一覧と推薦を持つ。回答のツールの根拠は `evidence[]`（場所 `locator` の節・頁、版 `chunk_set_id` /
`recipe_id`、回答に使ったか `used_in_answer`、切り詰めの有無 `truncated`）で返し、回答に使った根拠を先にして `evidence_limit`
件まで返す。切り詰めた本文と親の本文は `rag_read_source`（検索と同じ見え方の条件。見えない根拠は `source_not_found`、古い版は
`source_stale`）で読む（#1219）。

**回答の根拠（#2328）**: 組み込み Runtime は回答を確定するときに成果物 `answer_evidence`（「回答の根拠」。`features/agent/answer_evidence.py`）を作る。ほかに、本文の根拠の ID の印と引き当てた根拠（`markers`）と段落ごとの根拠（`passages`）を持ち、画面は印を根拠の行（「根拠：文書 p.N」）に置き換える。Agent には本文の箇所を開く画面が無い（RAG の画面用の API は呼ばない）ので、根拠の行はその根拠のカード（抜粋・場所・スコア）と原文のプレビュー（#2389）を右のシートで開く。画面は「資料により確認できた事項」を作らず、RAG と同じ「参考情報」の節（説明の文「以下は資料の原文です。本質問の条件への該当は確認できていません。」・根拠の原文（`references`。表の行は見出しの行と組にした Markdown の表で持ち、見出しの行だけの引用は作らない。#7682）・「根拠：文書 p.N」）で出し、根拠に結び付いた平文の出典の行（`citation_lines`）は本文に重ねない（#2707）。RAG の回答をそのまま最終の回答にした Run は、RAG が返した根拠の行と根拠の組（`citation_lines`）を `passages`（`chunk_ids`・位置が未確定の候補 `unresolved_chunk_ids`。保存した根拠に無い行は `chunk_ids` を持たない）と `citation_lines` に、本文の書式の語（`answer_format`）をそのまま写し、Agent は行を数え直さない（#7758）。画面は `answer_format` がある回答を RAG 検索と同じ部品（`AnswerText`）で描き、根拠の行を押せるようにする。今の権限で見られない根拠だけを指す行（空の `chunk_ids`）は出さない。保存した根拠に無い行と、`answer_format` の無い以前の回答の行は、保存した根拠が一部だけで別の頁を開きうるので、ファイル名と頁で探さず文字のまま出す。 段落への根拠の結び付けは、段落が書いた根拠の ID の印と決定的な照合で決める（#4714）。

ツール権限（`/settings/tool-policy`）は `<接続>__<ツール>` の名前で allow / ask / deny を上書きできる。
画面の一覧は `GET /api/settings/tool-policy/tools`（#1814。`tool_policy_catalog`）で、組み込みのツールに、URL を設定した
MCP 接続の `tools/list`（ログイン中の利用者として取る）を足し、「既定に従う」の判定（Run と同じ `ToolPolicy.decide`）を
添える。取れない接続は理由を出し、その接続のツールで保存したポリシーは「一覧にありません」の行として残す（保存し直しても
消さない）。各行に判定の理由（ツール権限で指定 / 標準の接続の既定 / 信頼した接続の外部の Agent〔§4.3〕/ 読み取り専用 /
注釈を信頼しない接続 / 既定の動作）を出す。

既定の判定（`ToolPolicy.explain`。#1832）は、ツール権限の個別の指定（deny → ask → allow）→ 標準の接続で Agent が承認なしと
決めたツール（`STANDARD_AUTO_APPROVED_TOOLS`。今は `nl2sql_query` だけ）→ 読み取り専用（Control Plane のツールの宣言、MCP の
ツールは注釈を信頼する接続の `readOnlyHint=true`）→ 未指定ツールの既定動作（承認を要求 / 拒否）の順。MCP 接続の
「ツールの注釈（readOnlyHint）を信頼する」（`trust_tool_annotations`）は、外部の接続（画面・API で追加した接続と
`AGENT_EXTERNAL_MCP_SERVERS_JSON` の宣言）では既定でオフ（#1875。新しい接続も、保存した値の無い既存の接続もオフ。
未リリースのため互換は持たない）。MCP の仕様は注釈を呼び先の自己申告とし、信頼しないサーバーの注釈を untrusted として
判断に使わないよう求めるため、オフの接続の `readOnlyHint=true` のツールは既定の動作（承認を要求 / 拒否）になる。管理者が
接続先とツールを確かめてから接続の画面でオンにし、オンにするときは確認のダイアログで「注釈を信頼すると、読み取り専用と申告した
ツールが承認なしで動く」ことを示す（オフに戻すのは確かめない）。標準の接続（RAG / NL2SQL）は Agent がツールの性質を知って
いるので常に使う（オフにできない）。`nl2sql_query` の `readOnlyHint` は false のまま（ジョブを作るので送信後の失敗では再送しない）。
既存の環境で `nl2sql__nl2sql_query` をツール権限の ask に入れていれば、その指定が優先する（消さない）。

承認の画面の「承認して今後は自動で実行」（#1832）は、その呼び出しを承認し、ツール権限でそのツールを allow にする（ask
から外す）。すべての業務 Agent・利用者の実行に効くので、確認のダイアログで示す。押せるのはツール権限を変えられる Agent 管理
（`agent.admin`）だけ（ほかは 403）。Run のイベント（`approval.decided` の `always_allow=true`）とログ
`agent_tool_policy_always_allow` に残す。同じ Run の再開から新しいポリシーで実行する。
NL2SQL の SQL に書き込みの文があれば `nl2sql.non_readonly_sql_returned_as_audit_only` の警告を残す（実行はしない）。

- **利用者**: Run の作成時に、ログイン中の利用者（Cookie のセッション。local mode ではローカル利用者）の
  `user_uuid` を `RunState.created_by_user_uuid` に記録する（checkpoint の JSON に入る。項目がない既存の Run は
  None）。Run からのツール呼び出し
  （承認後の再実行を含む）は `ToolInvocationContext.user_uuid` / `run_id` にこの値を入れるため、承認者ではなく
  Run を作った利用者として呼ぶ。再実行（replay）の Run は、再実行を指示した利用者になる。単発の
  `POST /tools/invoke` と画面の「ツールを取得」（`GET /settings/mcp-connections/{id}/tools`）は、ログイン中の利用者として呼ぶ。
- **token**（サービストークンの接続）: 呼び出しごとに `issue_service_token(PLATFORM_SERVICE_TOKEN_SECRET, subject=<Run の利用者 or
  ログイン中の利用者>, audience=<接続の audience>, issuer="agent", claims={"run_id", "agent_id", "run_source"})`（HS256、60 秒）を
  作り、`Authorization: Bearer` で送る。`run_source` は Run のきっかけ（`run_facts.run_source`。品質評価の Run は
  `evaluation`）で、呼び先（NL2SQL）の実行履歴が品質評価の実行を既定で隠すために使う（見え方だけ。#1986）。署名鍵は 3 製品の共通 `.env` で同じ値にする（32 文字以上。未設定なら
  `mcp.service_token_not_configured`）。利用者の無い呼び出しは別の主体に置き換えず `mcp.user_required` で失敗する
  （#3251。confused deputy を防ぐ）。サービスの主体で呼んでよい入口は無く、将来要るなら `sub` を替えず、呼び先に見える
  別の主体（RFC 8693 の `act` など）として足す。
- **MCP の手順**: 呼び出しごとに `initialize`（`2025-06-18`）→ `notifications/initialized` → `tools/call`。
  応答の `Mcp-Session-Id` を以降の request に付け、`Accept: application/json, text/event-stream` と
  `MCP-Protocol-Version` を送る。結果は `structuredContent`（無ければ text の `content`）、`isError: true` は
  `mcp.tool_error`（呼び先の `error_code` / `message` / `status` を `error_details` に入れる）。SSE の途中経過と
  paging は扱わない。すべての接続が同じ client（`McpConnectionClient`）を使う。固定の session id を設定した接続には
  `initialize` を送らず、`initialize` を持たない接続（`-32601`）はそのまま `tools/*` を呼ぶ。
- **再試行と期限（#854）**: 1 メッセージを `AGENT_EXTERNAL_MCP_MAX_RETRIES`（既定 3）回まで再試行する。分類は MCP の意味に合わせる。

  | 失敗 | 手順（`initialize`・`notifications/initialized`・`tools/list`） | 読み取り専用（`readOnlyHint=true`。注釈を信頼する接続だけ）の `tools/call` | それ以外の `tools/call` |
  |---|---|---|---|
  | 送信前（`ConnectError`・`ConnectTimeout`・`PoolTimeout`）・429・503 | 再試行 | 再試行 | 再試行 |
  | 502・504・通信の途中の切断 | 再試行 | 再試行 | しない |
  | 500・読み取りの timeout | 再試行 | しない | しない |

  書き込みのツール（`nl2sql_query` など）は、呼び先に届いた可能性がある失敗では再送しない（SQL の実行・LLM の呼び出しを
  重複させない）。読み取り専用のツールも、読み取りの timeout は再送しない（`rag_search` のように呼び先で LLM が動いている）。
  `readOnlyHint` を送信後の失敗の再送の根拠にするのは、注釈を信頼する接続（標準の接続か「注釈を信頼する」にした接続）だけで、
  承認の既定の判定と同じ境界にする。信頼しない接続のツールは、ツール権限で許可しても・利用者が承認しても「それ以外」として
  扱う（実行してよいことと、同じ操作を 2 回送ってよいことは別。`tools.retry_after_delivery_allowed`。#2595）。
  待ちは 0.5 秒から 2 倍ずつ（上限 8 秒、後半を jitter）、429 / 503 の `Retry-After`（秒・HTTP 日付）があればその値（上限 30 秒）。
  1 回のツールの呼び出し（`initialize` から `tools/call` まで）全体を接続の timeout で区切り、各 POST の timeout は残りの時間
  （接続の確立は 10 秒以下）、待つと期限まで 1 秒を切るときは再試行しない。待ちは `tools._retry_sleep` で差し替える（テストは
  待たない）。最後の失敗は利用者の言葉のメッセージ（例:「MCP 接続「RAG」に接続できません（RAG のサービスが起動しているか、
  接続の URL が正しいかを確認してください）。」）と code（送信前の失敗 `mcp.unreachable`、ほか `mcp.timeout` / `mcp.http_error` /
  `mcp.request_error`。`error_details` に `attempts`・`retryable`）のツールの失敗としてモデルへ返し、Run は続く（モデルが
  利用者に伝える）。ツールの一覧が取れない接続は従来どおり飛ばして warning を残す。
- **NL2SQL のジョブの完了を待つ（#848）**: 組み込みの接続 `nl2sql` の `nl2sql_query` / `nl2sql_get_job` の結果が
  `pending` / `running`（`job_id` あり）なら、ツールの handler の中で `nl2sql_get_job` を `wait_seconds`（最大 20 秒。
  接続の timeout から 15 秒引いた値以下）付きで繰り返し呼び、完了した結果をモデルに返す。待つ合計の上限は
  `AGENT_NL2SQL_JOB_WAIT_SECONDS`（既定 300 秒、0 で待たない）で、1 回の待ちごとに Run がキャンセル・終了していないかを
  確かめる。上限を超えた・Run が終わった・続きの取得に失敗したときは最後の結果（`running` と `job_id`）を返す。
  SDK の function tool の timeout は待つ分を足した値にする。外部の MCP 接続のツールは対象外。
- **NL2SQL の SQL の生成前の確認（#1441）**: `nl2sql_query` は SQL の生成前の確認で
  要件を確かめ、足りない・明確でない情報があれば SQL を作らずに `status=needs_clarification` と `requirement.question`
  （質問・候補・理由。使う表の候補は業務の名前が先で、物理名は説明。列は物理名）を 1 つだけ返す。確認はジョブの中で行う（#6030）ので、ツールの中の待ちを超えたときは
  モデルが呼んだ `nl2sql_get_job` の結果で返る。Agent はその結果を、ジョブを作った `nl2sql_query` の引数（`question`・
  `profile_id`）で読む（`support_task.nl2sql_query_calls`）。Agent はモデルへの結果に `next_step`（`ask_clarification`。RAG の確認と
  同じ形）を足し、確かめ中の問い（`kind=nl2sql`・`requirement_session_id`・候補）を支援タスクの状態に残す。利用者が答えた次の Run は、
  指示の「データベース（NL2SQL）の確かめ中の問い」に従い `requirement_session_id` と `answer` を付けて呼び直す。確認の要るものが
  無くなり SELECT・FROM が明確になると、NL2SQL が要件を反映してジョブで SQL を作る（確認が要らなければ聞かずに進む）。
  Agent のチャットに「SQL の生成前の確認」のボタンは置かない。回答の対応は `needs_clarification`（`basis=nl2sql_clarification`）。
- **確認の取り消し（#1441・#1445）**: 確かめ中の確認（NL2SQL の SQL の生成前の確認・RAG の `needs_clarification` / 業務ガイドの clarify）は、チャットの「データベースの検索は不要」「資料の検索は不要」（`POST /api/runs` の `clarification_cancel`。同じ部品）か、確かめ中の問いへの取り消しの文（「データベースは関係ない」「資料は関係ない」「確認はやめて」など。`clarification_cancel.message_cancel_kinds` の決定的な判定）で取り消せる。取り消した Run は、その種類のツール（`nl2sql_*` / `rag_*`）をモデルに渡さず、ほかの手段で続けるか意図を聞き直す指示を足す。NL2SQL は Control Plane が `nl2sql_cancel_requirement` で session を閉じる（step に残し、予算に数えない）。記録は Run の metadata`clarification_cancel`・イベント・支援タスクの状態の `clarification_cancellations` に同じ形（`{kind, trigger, run_id, at, questions, requirement_sessions}`）で残す。
- **回答前の確認（#1839）**: 3 製品共通の UX 契約（`platform/docs/ux-contracts/confirm-before-answer.md`）と部品
  （`ClarificationCard` / `ClarificationRecord`）で、Agent の確認を 2 つの出所から出す（実装は `features/agent/confirmation.py`）。
  - **ツールの結果の確認**（NL2SQL の SQL の生成前の確認・RAG の `needs_clarification`〔業務ガイドの条件と、検索・回答プロファイルの
    ルールの確認（`condition_id` が `rule:<id>`。RAG のチャットと同じ判定。#2117）〕/ 業務ガイドの clarify）: 確認事項・選択肢は呼び先が
    作ったまま受け渡す（Agent で二重に定義しない）。この Run で新しく確かめ中になった問いを、完了した Run の `confirmations`
    （`source=nl2sql` / `rag`）に出す。答え・スキップ（`POST /api/runs/{run_id}/confirmations/{confirmation_id}`。Run を作った利用者
    だけ）で同じ会話に次の Run を作り、metadata `clarification_response`（確認事項・選んだ選択肢の名前と ID・自由入力）と
    `clarification_round` を残す。次の Run の指示に答えを構造化して渡す（NL2SQL は `nl2sql_query` の `requirement_session_id` と
    `answer` の引数、RAG は `rag_chat` の `conditions`。RAG の答えは支援タスクの分かっている条件にも `user_answer` で入れる）。
    「確認せずに回答」は前提を示して答える指示を渡し、NL2SQL の確認なら `nl2sql_query` を `requirement_session_id` と
    `skip_clarification: true` で呼び直させる（NL2SQL が確認せずに SQL を作り、`requirement.status=skipped`）。会話に残す記録は
    `outcome=skipped`。会話が先へ進んだら、答えていない確認は `expired` にする。
    利用者に確認しない Run（「確認せずに回答」を選んだ Run・方針が `assume`・確認の上限に達した Run・自動実行）は、Control Plane が
    RAG の回答のツールの引数に `skip_clarification: true` を決定的に付け（入力の schema にあるときだけ＝今は `rag_chat`。モデルに任せない）、RAG に
    ルールの確認を出させずに回答させる。品質評価の Run は利用者のチャットと同じく確認を出させ、評価ケースの答えで答える
    （`ConfirmationBudget.skips_tool_clarification`。#2117）。複数選べる確認（`multiple`）はカードでも複数選べる。
  - **RAG の登録済みQ&Aの候補**（#5134・#5136・#5352）: `rag_chat` が候補だけを返したら（`status=approved_faq_candidates`。検索・回答は
    していない）、結果の次の手（`next_step.action=wait_for_approved_faq_choice`）でモデルに候補を並べさせず・選ばせずに終えさせ、
    候補の質問と「どれでもない（通常どおり回答）」を 1 件の確認事項にしたカード（出所 `rag`・「確認せずに回答」なし・候補の id は
    確認の `context` だけに持つ）を出す。回答の対応は `needs_clarification`（basis `approved_faq_candidates`。失敗・根拠不足に
    しない）。答えで作った次の Run は、Control Plane が `rag_chat` に、選んだ Q&A なら最初の 1 回だけ `approved_faq_id` と候補を
    返した検索・回答プロファイルを、「どれでもない」・自由入力だけの答えと 2 回目以降は `skip_approved_faq: true` を付ける
    （`confirmation.approved_faq_choice`。2 つの引数はモデルに見せず、モデルが渡した値は使わない）。利用者に確認しない Run も
    `skip_approved_faq: true` を付け、候補を返させない。Q&A の選択は業務ガイドの条件（支援タスクの分かっている条件）にしない。
    候補を返すのは `rag_chat` だけ（`support_task.RAG_APPROVED_FAQ_TOOLS`。`rag_search` の契約にはこの引数が無い）で、次の Run は候補を返したツール（同じ接続の同じ名前）の
    最初の呼び出しに `approved_faq_id` を、それ以外の呼び出しには `skip_approved_faq: true` を付ける（入力の schema にあるとき
    だけ）。RAG の回答をそのまま返すスキルでは、候補（回答は空。カードの問いの文にする）・選んだ Q&A の登録済みの回答で Run が
    終わる。根拠が登録済みQ&Aだったことは、回答の対応の印 `approved_faq` と、回答の根拠（成果物 `answer_evidence`）の項目
    （`document_id=approved_faq:<Q&A の ID>`・`approved_faq_id`・資料名「登録済みQ&A」・節は Q&A の質問・抜粋は登録済みの
    回答・回答で引用。画面は「登録済みQ&A」の印を付け、会話の添付と同じく原文のプレビューを開かない）に残す。
    利用者に確認しない Run は、RAG の回答のツールに `skip_clarification: true` も付け（モデルに見せない）、業務ガイドの残った
    条件を RAG が分岐で答える。
  - **Agent 自身の確認**（Control Plane のツール `ask_user_confirmation`。引数 `question`・`reason`・`options[{label, description}]`（2〜8 個）・`multiple`。「その他（自由入力）」は画面が必ず出す）: SDK の `needs_approval`（呼び出しごとの判定）で中断し、Run を`waiting_confirmation`（確認待ち）にして SDK の状態を保存する（承認待ちと同じ仕組み。承認と同時に中断したら承認待ち）。答え・スキップで `queued` に戻し、同じ Run を再開する（確認のツールは実行され、結果が利用者の答え `status=answered`（`selected`・`other_text`）か `status=skipped`（前提を示して答える指示））。処理の段階は `confirmation_wait`（kind `confirmation`）。**確認は Run の状態を変える中断**（#3352。LangGraph の `interrupt` と同じ考え方）: 利用者に聞ける確認は、どの経路（差し戻しの後を含む）でも Run を確認待ちにし、問いを画面と MCP（`agent_chat` の `confirmation`）に出す。中断の判断はツールを実行する前に応答ごとに 1 回決め（SDK の `on_llm_end`。`_ToolRecorder.hold_for_confirmation`）、確認で中断する応答のほかのツールの呼び出しは実行せず、承認にも回さない（結果は `error_code=tool.confirmation_pending`。答えの後にモデルが必要なら呼び直す）。中断しない呼び出し（下のツールの確認のカード・ツールの失敗の直後・`nl2sql_query` の前の表・列の確認・スキップ・上限）は、確認を出していないことと次にすることを結果で返す。**先に資料・業務データのツールで調べる**（#1917）: 根拠・データのツールを渡した Run で、モデルがまだ MCP 接続のツール（根拠・データのツールとプロファイルの一覧・推薦）を 1 つも呼んでいない確認は、モデルが作った選択肢を外した自由入力の確認にする（選択肢をツールの結果から作れないため。`ConfirmationBudget.tools_consulted`）。先に調べることは指示とツールの説明に置く（中断せずに「先に調べる」を返すと、モデルは確認を出したと取り違え、答えを待つと述べるだけの回答で完了した。#3352）。拒答のガード（`AGENT_TOOL_GROUNDING_REQUIRED`）と同じ設定で切れる。**ツールの確認に任せる**（#1934・#2726）: この Run のツールの結果が確認事項を返して止まっている（NL2SQL・RAG の回答のツールの `needs_clarification` と、最も新しい RAG の回答のツールの `guide` の判断が条件を確かめる `clarify`。答えた条件の問いは数えない）ときは中断せず、`status=tool_confirmation_pending` を返す。
  - **やめる**（API の `action: "cancel"`。画面は #2311 から出さず、確認を終えるのは「確認せずに回答」だけ。質問を取り消すのは入力欄の「停止」）: 確認を出した Run と、同じ質問の確認の往復の Run に metadata `clarification_withdrawn` を付けて会話・履歴・支援タスクの
    状態から外し、最初の質問を返す。Agent 自身の確認で待っている Run は取り消し、NL2SQL の session は
    `nl2sql_cancel_requirement` で閉じる。
  - **業務 Agent の方針**（`clarification_policy`: `confirm` = 確認してから回答する（既定）/ `assume` = 前提を示して回答する、
    `clarification_max_rounds`: 確認の上限（往復。1〜6 回、新しく作るときは 3 回。NL2SQL の業務プロファイルと同じ。#6455））: 確認できる Run にだけ `ask_user_confirmation` を渡す。前提を示す
    Run（方針が `assume`・上限に達した・「確認せずに回答」の次の Run・無人の Run（品質評価・自動実行））は、ツールを渡さず、RAG の
    確認の次の手を `answer_with_assumptions`（聞き返さずに前提を示す）に変え、RAG の確認のカードを出さない。往復は、答えで作った
    Run の始めの `clarification_round` と、その Run の Agent 自身の確認の数で数える。
  - **「確認せずに回答」を選んだ Run**（ツールの結果の確認のスキップで作った次の Run と、Agent 自身の確認のスキップで再開した
    Run。#1903。`ConfirmationBudget.skipped`）: その Run の残りでも確認しない。方針を `assume` 相当にし（新しい
    `ask_user_confirmation` の呼び出しは中断せず `status=skipped` を返す。再開のためにツールは渡したまま）、NL2SQL が確認事項を
    返したら結果の次の手を `retry_without_clarification`（`requirement_session_id` と `skip_clarification: true` の引数）にして
    聞かずに呼び直させ、RAG の確認は `answer_with_assumptions`。完了した Run の `confirmations` には NL2SQL・RAG の確認を出さず、
    支援タスクの状態にも確かめ中の問いを残さない（モデルが呼び直さなかったときも、カードで聞き直さない）。答えた（スキップ
    ではない）ときは今どおり。
- **資料・データで確かめていない回答（#5859）**: 根拠・データのツールを渡した Run で、モデルがどれも呼ばずに答えたときの扱いは、
  業務 Agent ごとの設定 `ungrounded_answer_policy`（版の項目。画面は「回答前の確認」の次の区画「資料・データで確かめていない
  回答」）で決める（利用者の決定、2026-11-26。それまでは常に拒答していた）。`annotate`（既定）= 注意を付けて表示する
  （回答の注意書きの先頭に「この回答は、資料・業務データで確かめていません。」。差し戻さない・本文を置き換えない。回答の対応の
  basis は `ungrounded_answer`）、`refuse` = 表示せず「お答えできません」と返す（1 回差し戻し、それでも呼ばなければ拒答の文。
  #1835。その Run でツールが作ったファイルも出さない。#5912）。判定はツールを呼んだかだけで、回答の中身は見ない。例外（確認の質問だけの回答・前の Run が
  ツールで答えた続きなど）は 2 つの設定で同じ。本文の確認の質問の差し戻し（#1881・#1903）は回答前の確認の方針で決まり、この設定とは別。正本は [agents/runtime.md](./agents/runtime.md) と `tool_grounding.py`。
- **設定**: `AGENT_EXTERNAL_RAG_MCP_URL` / `AGENT_EXTERNAL_NL2SQL_MCP_URL`（例 `http://rag-host/api/mcp`）、
  `AGENT_EXTERNAL_RAG_TIMEOUT_SECONDS`（既定 1500 秒。RAG の回答のツール〔`rag_chat`・`rag_search`〕は処理の全体を RAG の回答の上限
  （`RAG_ANSWER_TIMEOUT_SECONDS`、既定 1200 秒・画面で選べる最大も 1200 秒。#5280・#5862）の 1 つの期限で終える〔#5339〕ので、その外側の
  タイムアウト秒の上限と同じ値にする。#1425・#5352）/ `AGENT_EXTERNAL_NL2SQL_TIMEOUT_SECONDS`（既定 600 秒。NL2SQL の
  `nl2sql_query` / `nl2sql_get_job` は SQL の生成前の確認〔LLM。#1441〕と SQL の生成・実行をジョブにし、1 回の呼び出しでは結果を
  最大 45 秒（`wait_seconds`）だけ待って job_id を返す〔#6030〕。600 秒は確認を呼び出しの中で行っていたとき〔確認の 480 秒 +
  45 秒 + 余裕。#1432・#2240〕の値のまま。続きの `nl2sql_get_job` は 1 回 20 秒まで待つ。
  ジョブの完了は `AGENT_NL2SQL_JOB_WAIT_SECONDS` まで待つ。SQL の生成〔Select AI の 1 回〕と実行は NL2SQL の DB の呼び出しの
  上限〔120 秒〕で打ち切られる。#1430）は接続 `rag` / `nl2sql` の初期値（タイムアウト秒の上限は 1500 秒。SDK の function tool の
  timeout は、接続の timeout〔`nl2sql` はジョブを待つ分を足した値〕の 2 倍）。`backend/.env.example` は両方の値を明示する（#1430）。画面で保存済みの接続はその値のまま（#1425 より前に保存した `rag` の 60 秒は、
  画面の「MCP 接続」で 1500 秒に直す。#5280 より前に保存した `rag` の 630 秒・#5352 より前の 1230 秒も同じ）。画面の「MCP 接続」で URL・タイムアウトを変更でき（保存先に残り、.env の値より優先する。#764）、署名鍵は
  設定済みかどうかだけを表示する。旧「外部 MCP」の単一の設定（`AGENT_EXTERNAL_MCP_BASE_URL` 等）・
  既定のサーバー・NL2SQL の既定取得件数（`AGENT_EXTERNAL_NL2SQL_DEFAULT_LIMIT`）は #757 で削除した。
- **RAG の図の根拠を画面で開く（#1311）**: 画面の「図を開く」は #2462 で削除した（図は原文のプレビューの強調で確かめる）。
  backend の `GET /api/runs/{run_id}/figure-url`（実行の詳細と同じ権限・対象範囲）が、
  Run の `rag_evidence` の成果物にその図があることを確かめてから、組み込みの接続 `rag` の `rag_read_source` を
  `include_image_url=true` で呼ぶ。サービストークンの `sub` は **画面を見ている利用者**（Run を見られる管理者が Run の
  利用者の権限を借りないように）、claim に `purpose=figure_url` を入れる（RAG はこの印の無い呼び出し、つまり Run の中で
  モデルが呼んだときは URL を作らない）。画面の操作で Run のツール呼び出しではないので `tool_registry` を通さず、
  URL（トークンを含む）は保存・ログに残さない（応答も `Cache-Control: private, no-store`）。RAG は利用者・chunk・版に
  縛った 5 分の HMAC 署名の URL（`GET /api/figures/{token}`）を返し、読むたびに権限・版を確かめ直す。ブラウザから
  開く起点は `AGENT_EXTERNAL_RAG_PUBLIC_URL`（空なら RAG が返す URL。MCP の URL の host）で、画面は開くたびに
  URL を取り直し、画像を読めなければ（期限切れ・資料の更新・権限）取り直しの操作を出す。
- **RAG の根拠の原文のプレビュー（#2389）**: 根拠の右のサイドパネル（共通の `EvidenceSourceSheet`）の下部に、RAG と
  同じ共通の `DocumentPreview`（ページの画像・ツールバー・bbox の強調）を出す。`GET /api/runs/{run_id}/source-preview`
  （実行の詳細と同じ権限・対象範囲）が、Run の `rag_evidence` の成果物にその根拠があることを確かめてから、`rag` の
  `rag_read_source` を `include_preview=true`・`purpose=source_preview`（`sub` は画面を見ている利用者）で呼ぶ。RAG は
  プレビューの種類・ページの一覧・ページの画像と原文の URL（利用者・chunk・版・ファイルに縛った 5 分の HMAC 署名。
  `GET /api/source-previews/{token}/pages/{page}`・`…/content`）・強調に要る根拠の metadata を返し、読むたびに権限・版を
  確かめ直す。画面は期限の前に取り直し、出せない根拠（権限が無い・ファイルが無い・資料の更新）は理由と再試行を出す。
  図を開く（#1311）とは署名・検証の仕組み（RAG の `app/rag/signed_url.py`）を共有し、用途の印で鍵を分ける。

## 4.2 外部の MCP クライアントに業務 Agent を公開する（#1874）

外部の Agent（Claude Code・Codex など）が業務 Agent を「専門家」として呼べるよう、`POST /api/mcp`
（`features/agent/mcp_server.py`。共通の `pr_backend_core.mcp`、Streamable HTTP の JSON 応答）でチャットのツールを出す。
契約は `platform/contracts/mcp/agent-tools.json`（`tests/test_mcp_contract.py`）。

- 認証は共通の API キーだけ（`authorize_api_request` の `api_key_paths={"/mcp"}`。使える製品に `agent`）。キーを発行した
  利用者の capability と対象範囲（ロールの業務 Agent）で判定し、キーの範囲（`PLATFORM_API_KEYS.RESOURCE_SCOPES` の
  `agent`）があれば「利用者の範囲 ∩ キーの範囲」に絞る（外は 403 の `AGENT_OUT_OF_KEY_SCOPE`）。local の認証モードでも
  キーを付けた要求は検証し、付けない要求はローカル利用者になる。Run・会話の見え方は画面と同じで、キーの持ち主が
  system_admin なら他の利用者の Run を読めるが、他の利用者の会話の続きと確認への答えは 403 の
  `OTHERS_CONTENT_FORBIDDEN`（持ち主だけ。#3244）。
- ツール: `agent_list`（公開中の版の名前・説明・スキル）、`agent_chat`（`POST /runs` と同じ規則で Run を作る。下書きは
  使えない。`thread_id` で同じ会話を続ける）、`agent_get_run`（読める Run の状態・回答・RAG の根拠・回答前の確認・使った
  ツール）、`agent_answer_confirmation`（`decide_confirmation` と同じ。`answer` / `skip`。「確認をやめる」は出さない）、
  `agent_cancel_run`（`POST /runs/{id}/cancel` と同じ判定と取消。冪等で、終わった Run は `result` で返す。#3240）、
  `agent_get_run_observation`（評価・監査の観測。`agent_get_run` と同じ人が読め、Run の保存した記録から根拠の全件と場所・
  ツールの呼び出しの経過・利用量を返す。根拠は呼ぶたびに今の権限で確かめ直す。#3240。詳細は docs/agents/mcp.md）。
  回答は `wait_seconds` まで待ち（既定 50 秒・30 秒、最大 300 秒。in-process でもこのプロセスの Run を待つだけで、
  dispatcher の構成でも保存先を読み直して待つ）、終わらなければ `in_progress=true` を返す。
- MCP の Run の印は `metadata.source=mcp` とキーの ID・名前（`api_key_id` / `api_key_name`。予約の key）。回答前の確認の
  答えで作る次の Run にも引き継ぐ。印のある Run は、無人の実行（#1813）と同じく承認の要るツールを呼ばず、モデルへは
  「外部の MCP クライアントからの実行では使えない」と返す（step の `error_code` は `mcp.approval_required`）。
  Agent 自身の回答前の確認（`ask_user_confirmation`）は断らず、クライアントが答える。
- 上限: キーごとの 1 分あたりの呼び出し（共通の認証。`PLATFORM_API_KEY_CALLS_PER_MINUTE`、429 と `Retry-After`）と、
  直近 24 時間に作る Run の数（`PLATFORM_API_KEY_RUNS_PER_DAY`。`agent_chat` / `agent_answer_confirmation` が数え、
  超えたら `API_KEY_RUN_LIMIT`・`status` 429・`details.retry_after_seconds`）。
- スキルの書き出し（`agent_skill_export`）: 使える業務 Agent の公開中の版が使うスキルを、Agent Skills の形のファイル（`skill_export.export_skill`。画面の `GET /api/skills/{skill_id}/export` と同じ）で返す。
- 向きは「外部のクライアント → Agent → RAG / NL2SQL」。RAG / NL2SQL は Agent の MCP を呼ばない。A2A（Agent2Agent）
  は、client として外部の A2A の Agent を呼べる（§4.3。#5932）。server は持たない（自分を A2A の Agent として
  公開しない。外向けの公開はこの節の MCP だけ）。

## 4.3 外部の Agent を A2A で呼ぶ（#5932）

外部の Agent は「接続」（§4.1 の `McpConnectionConfig`）の 1 つのプロトコルとして扱う。接続の `protocol` は `mcp`（既定）か
`a2a`。保存の kind（`mcp_connection`）・API path（`/api/settings/mcp-connections`）・route・権限の名前は変えず、
画面の名前だけ「外部接続」にする。sub-agent / handoff の概念は足さない（業務 Agent → Skill → ツールのまま）。

- **1 つの Agent を 1 つのツールにする。** `a2a` の接続は Agent の endpoint の URL を持つ。`list_mcp_connection_tools`
  は Agent card（`a2a.agent_card_url`。指定が無ければ `<endpoint>/.well-known/agent-card.json`）を読み、その Agent に
  テキストのメッセージを送るツール `send_message`（モデルに渡す名前は `<接続>__send_message`）を返す。ツールの説明は
  Agent card の `name`・`description`・`skills` から作り（必須は `name` と `description`）、表示名は `name`。Skill は
  MCP のツールと同じ形（`mcp_requirements` の `<接続>:send_message`）で宣言し、呼び出しは `tool_registry.invoke` を通る。
  送り先は接続の endpoint だけで、Agent card の `url` へは送らない。
- **呼び出しは送信（非ストリーミング）だけで、呼び出しごとに独立**（`contextId`・`taskId` を引き継がない）。
  送る形は相手の版で選ぶ（#6473）。送る前に Agent card を読み、`supportedInterfaces` に JSON-RPC
  （`protocolBinding: "JSONRPC"`）の v1.x があれば v1.0 の形（header `A2A-Version: 1.0`・method `SendMessage`・role
  `ROLE_USER`・part は `{"text": ...}`。`returnImmediately` は送らず既定の「終わるまで待つ」）、無ければ v0.2 / v0.3 の
  形（`message/send`・camelCase の `messageId`・`configuration.blocking: true`。v0.2 で必須の `acceptedOutputModes` は空）。v0.3 の相手には `A2A-Version` を
  付けない（無ければ 0.3 と扱われる）。仕様と違う要求（v0.3 で snake_case を求めるなど）には合わせない。版で送り先を
  変えない（`supportedInterfaces[].url` に従わない）。v1.0 の結果（`{"task": ...}` / `{"message": ...}`・
  `TASK_STATE_*`・`ROLE_AGENT`・`kind` の無い part）も同じ規則で読む。
  結果は `status`（`completed` / `input_required` / `incomplete`）と `text`。応答が `message` ならその本文、`task` なら
  `completed` は成果物の text（無ければ状態の文）、`input-required` は相手の問い（聞き返しをツールの結果として返す）、
  `submitted` / `working` は `incomplete`（`tasks/get` で待たない）。`failed` / `rejected` / `canceled` /
  `auth-required` は失敗（`a2a.task_failed`）。text 以外の part は受け取らず、種類と数を `content_omitted` に残す。
  状態で変わる案内（聞き返しへの答え方・完了しなかったときにすること）は結果の `next_step` に置く。
- **認証**は なし / API キー / OAuth client credentials / OCI 署名（`oci_signature`）。OCI 署名は
  「システム設定 › OCI 認証」の API キーで httpx のリクエストに署名する（platform の
  `pr_system_settings.oci_signing`。Agent card の取得にも付ける。https の URL でだけ使う）。接続ごとの secret を持たない。
  instance principal は対象外。3 製品の間のサービストークン（Run の利用者の身元）は外部の Agent へ渡さない（`a2a` + `service_token` と
  `mcp` + `oci_signature` は API が 400）。利用者ごとの身元は渡さず、誰が使えるかは業務 Agent の権限で決める。
- **再送と取消**: 送信（`message/send` / `SendMessage`）は相手が書き込むことがあるので、書き込みのツールと同じ扱い（`McpRetryKind.UNSAFE`）。
  送信前の失敗と 429 / 503 だけ再試行し、届いた後の失敗（500 / 502 / 504・切断・読み取りの timeout）は再送せず
  結果不明にする（§4.1 の `external_writes` の規則。論理操作の ID はメッセージの `messageId` に入れる）。Run の取消の
  後は送らず、送った後は結果を待つ。締切は接続の timeout。
- **ツールの権限**: A2A のツールは注釈を持たないので、常に副作用のあるツール。信頼した接続（組み込みの `aidp` と、
  管理者が接続の画面で信頼にした接続。`trust_tool_annotations`）だけ既定で承認なしにする
  （`ToolDefinition.trusted_auto_approve`。理由は `trusted_connection`）。読み取り専用にはしないので、送信後の失敗で
  再送する対象にも、結果不明の後の呼び直しを素通しする対象にもならない。信頼しない接続は外部の MCP と同じ既定
  （承認を要求 / 拒否）。どちらもツール権限の個別の指定が優先する。
- **失敗の案内**（OCI 署名の接続。接続のテストとツールの失敗の両方。実環境の AIDP の gateway の応答で確かめた）:
  401 は署名が無い・受け付けられない応答なので、「システム設定 › OCI 認証」の API キーの設定を確かめる文にする。
  404 は、署名が通っても Agent が無いときと権限が無いときに同じ応答（`NotAuthorizedOrNotFound`）で区別できないので、
  endpoint の URL の誤り・Agent が未配備・権限の不足（署名に使う OCI ユーザーの IAM の `use ai-data-platforms` と、
  AIDP の中のその Agent の USE 権限）をすべて挙げる。403 は権限の不足。署名のヘッダー・鍵は log・結果に出さない。
- **Oracle AI Data Platform（AIDP）の既定**（`PLATFORM_AIDP_OCID` がある構成だけ。プロトコルの実装は汎用で、AIDP に
  固有なのは認証方式と次の既定値だけ）:
  - 組み込みの接続 `aidp`（名前は「AI Data Platform の Agent」。プロトコル A2A・認証 OCI 署名・名前・信頼は固定）。
    管理者が Agent の endpoint の URL（`https://gateway.aidp.<PLATFORM_AIDP_REGION>.oci.oraclecloud.com/agentendpoint/<agentId>/a2a`。
    この host の https だけを受ける）を入れる。Agent card は `<endpoint>/agent-card.json`。接続 ID `aidp` は予約。
  - 接続の追加の画面の既定値「AI Data Platform の Agent」（一覧の API の `presets`。プロトコル・認証・timeout と URL の雛形）。
  - 組み込みのスキル `aidp-agent`（`skills/aidp-agent/SKILL.md`。`aidp:send_message` を宣言する）。業務 Agent には
    自動で付けない。endpoint が未設定の間は、このスキルを使う Run は始まらない（§4.1 の取得できない接続と同じ
    `runtime.mcp_unavailable`。ツールをモデルに渡さない）。
  - `PLATFORM_AIDP_OCID` が空なら 3 つとも出さない（汎用の A2A の接続は使える）。保存済みの `aidp` の URL は消さない。
- 対象外: A2A の server、ストリーミング（`message/stream`）、多ターン、file / data の part、push 通知、完了しない task の
  ポーリング、AIDP の Agent・AI Compute の作成、逆向き（AIDP の Agent が 3 製品の MCP を呼ぶ）。
