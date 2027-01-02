---
title: "Agent Platform 設計"
version: 1.1.1
status: approved
owner: agent
created: 2026-06-28
updated: 2027-01-03
---

# Agent Platform 設計

> Agent の全体の設計の親の文書。§4（MCP）・§5（dispatcher と保存先）・§6（チャットと回答の流れ）の本文は、節番号をそのままにして子の文書へ分けた（#6157）。この文書には各節の概要と子の文書へのリンクを置く。
>
> | 節 | 本文のある文書 |
> |---|---|
> | §1〜§3・§7〜§9 | この文書 |
> | §4 製品の MCP（MCP 接続・外部への公開・A2A） | [agent-mcp-design.md](./agent-mcp-design.md) |
> | §5 Dispatcher and persistence（保存先・読み込み・Run の事実と集計） | [agent-persistence-design.md](./agent-persistence-design.md) |
> | §6 チャットと回答の流れ（会話・処理の経過・支援タスクの状態・回答の確定） | [agent-chat-answer-flow.md](./agent-chat-answer-flow.md) |

## 1. Positioning

業務・業界の Agent を作り、Skill と MCP（RAG・NL2SQL・その他）を安全に使わせる製品。業務 Agent の定義と、
その実行（組み込み Runtime）、共通の Run・Event・Artifact・Approval・Audit を 1 つの製品で持つ。

#754 で、外部の Runtime（OpenClaw / Hermes / DeerFlow）への Binding による配置をやめ、Control Plane の中の
組み込み Runtime（OpenAI Agents SDK + OCI Enterprise AI の Responses API）で実行する形にした。

```mermaid
flowchart TD
  K["Skill（SKILL.md・references/・宣言・画面）"] --> R["Registry"]
  R --> S["Skill"]
  S --> T["ツール（RAG / NL2SQL / 外部 MCP）"]
  A["業務 Agent（指示・Skill・モデル）"] --> S
  A --> X["Run"]
  X --> B["組み込み Runtime（OpenAI Agents SDK）"]
  B --> O["OCI Enterprise AI（Responses API）"]
  B --> T
```

## 2. Domain contracts

### Business Agent

`AgentProfile` の正式な編集対象は `name / description / instructions / skill_ids / model_id / data_scopes / enabled`。

データの範囲（`data_scopes`。#1378）: 標準の MCP 接続（`nl2sql` / `rag`）ごとに、使えるプロファイルの ID の一覧と既定
（`AgentDataScope`: `profile_ids` / `default_profile_id`。1 つなら既定はそれ、複数なら一覧の中の 1 つ）を持つ。一覧が空の
接続は「範囲なし」で、今までどおり Run の利用者が使えるすべてのプロファイルからモデルが選ぶ。範囲は版に入る（下書き → 公開）。
保存は Agent と同じく snapshot（`AGENT_RUNTIME_CHECKPOINTS`）で、システムテーブルの DDL は変えない（古い snapshot は空の範囲で
読める）。

- 編集画面の候補は `GET /agent-data-scopes/{接続}/candidates`（Agent 管理）。MCP の `nl2sql_list_profiles` /
  `rag_list_search_answer_profiles` を**編集者**のサービストークン（`sub` = 編集者）で上限の件数まで呼ぶので、編集者が
  使えるものだけが出る。`POST /agents`・`PATCH /agents/{id}` は、範囲に**新しく加えた** ID を同じ一覧で確かめ、
  無ければ 400（`agent_data_scope_forbidden`）、一覧を取れなければ 409 / 502（保存しない）。既に範囲にある ID と範囲を
  外す変更は確かめない（別の編集者が加えた ID を残したまま、ほかの項目を保存できる）。
- 組み込み Runtime の強制（`features/agent/data_scope.py`。tool handler で、モデルの指示に頼らない）:
  - 1 つ: `nl2sql_query` の `profile_id`・`rag_search` / `rag_chat` の
    `search_answer_profile_id` を Runtime が埋め、モデルが渡した値は上書きする。モデルに見せる schema からその引数を除く
    （`tool_registry.invoke` に渡す定義は呼び先の契約のまま）。
  - 複数: 範囲外の値はツールのエラー（`agent_data_scope_violation`。使える ID と既定を返す）で、呼び先へ送らず予算にも
    数えない。値が無ければ Agent の既定（NL2SQL の `"default"` には落とさない）。schema の説明に使える ID を足す。
  - 一覧（`nl2sql_list_profiles` / `rag_list_search_answer_profiles`）は呼び先に上限の件数を求め、範囲で絞ってから
    モデルが求めた件数に切る。推薦（`nl2sql_recommend_profile` / `rag_recommend_search_answer_profile`。#1850）は
    候補の `profile_ids` を範囲で埋め、推薦が範囲外なら `null`、候補も範囲で絞る。
  - 会話の固定（#7716。[D-7716](./decisions/D-7716-thread-profile-fixed.md)）: 会話で最初に使ったプロファイルを Run の
    metadata `thread_profiles`（接続 → ID）に残し、次の Run から範囲を「1 つ」に狭める（Agent の範囲は広げない）。固定は
    `bind_thread_profile` が会話の全部の Run を見て決め、同時に動く質問でも 1 つになる。固定するまでは、同じ Run の
    プロファイルを使う呼び出しを接続ごとに 1 つずつ動かす（固定しないと分かっている呼び出しは待たせない）。範囲の無い Agent では、RAG の claim に入れない。使えなくなったら
    `agent_thread_profile_unavailable`、同時の質問に負けた結果は `agent_thread_profile_conflict` を返す。
  - RAG で範囲を設定したら `knowledge_base_ids` を使わない（schema から除き、渡されたら外す）。
  - 記録: step の `tool_call.data_scope`（接続・使える ID・使った ID・モデルが求めた ID・`filled` / `overridden` /
    `kept` / `rejected` / `filtered`・使わなかったナレッジベース）と、絞った件数（`tool_result.audit_metadata.data_scope`）。
    承認待ちの呼び出しも、実行するときと同じ（範囲を当てた）引数で承認に出す。モデルへの指示に「データの範囲」の節を足す。
  - Agent の範囲は利用者の権限を広げない（呼び先は Run の利用者の権限で判定する。積で効く）。
  - 推薦（`nl2sql_recommend_profile`）の候補の一覧（`profile_ids`）は Runtime が範囲で埋める（モデルが範囲の中の候補を
    渡していれば、その中に絞る。schema から除く）。
- RAG / NL2SQL は「利用者の権限 ∩ claim」で判定し、範囲外は 403（`PROFILE_SCOPE_FORBIDDEN`）にする（platform の `docs/backend-standard.md`「製品間の連携」）。
- 範囲の無い Agent でモデルが `nl2sql_query` の `profile_id` を渡さない・使えない ID を渡したとき、`rag_search` /
  `rag_chat` に見つからない `search_answer_profile_id` を渡したときは、呼び先が選ぶ（使えるものが 1 つなら
  それ、そうでなければ質問の推薦。結果の `auto_selected_profile` / `auto_selected_search_answer_profile`。決まらなければ
  候補つきのエラー。NL2SQL は `"default"` には切り替えない。#1379・#2355）。

一覧と詳細: `GET /agents` は選ぶ・名前で示す・状態を示すための要約（`AgentListItem`）で、編集できない業務 Agent は公開中の
版の内容を返す。指示・データの範囲・版の中身は、編集できる人が `GET /agents/{id}`（`AgentDetailData`）で読む。画面の query の
key は一覧が `["agents"]`、詳細が `["agents", "detail", id]`（`["agents"]` の invalidate で両方を読み直す）。

版（#770）: 名前・説明・指示・Skill・モデルは「下書き」で、`POST /agents/{id}/publish` で版（`AgentVersion`: 版の番号・
内容・公開日時・公開者・メモ）を作り、`published_version` にする。通常の Run は公開中の版の内容で実行し
（`RunState.metadata.agent_version`）、公開していない Agent の Run は 409（`agent_unpublished`）。Agent 管理
（admin）は `RunCreateRequest.draft=true` で下書きを試せる（`agent_version="draft"`）。
下書きの保存（`PATCH /agents/{id}`）と公開は、応答の `etag`（下書きの版）を `If-Match` で送る。無ければ 428、ほかの人が先に
変えていれば 409（`EDIT_CONFLICT`。D-7584）。`enabled` だけの変更は版を求めない。
スキル・自動実行・評価セット・MCP 接続・ツール権限・Sandbox の保存も同じ（#7588）。承認の「今後は自動で実行」と
「評価ケースに追加」は版を求めないが、同じ項目を変えるので、編集中の人の保存は競合になる。実行の結果の記録は版に入らない。
`POST /agents/{id}/versions/{version}/restore` はその版を公開し直し、下書きもその内容にする（ロールバック）。
画面・API で作る Agent は下書きから始め、#770 より前の Agent（`versioned=false`）は読み込み時に現在の内容を
v1 として公開する。
公開の版は使うスキルの中身（`AgentVersion.skills` の `PinnedSkill`: 名前・説明・指示・MCP のツール・有効・参照文書の
索引と本文の hash・中身の hash `content_hash`）を固定する（#1855）。公開中の版の Run（評価の「公開中の版」を含む）は
固定した中身で動き（`runtime.agent_for_run` が `pinned_skills` を入れ、組み込み Runtime が `use_pinned_skills` /
`resolve_skill` で指示・ツール・参照文書の索引を引く）、下書きの Run は今のスキルで動く。参照文書の本文は固定せず、
今の本文を読む。固定した後に中身が変わった・消えたスキルは `skill_updates` に出し（「スキルが更新されています」）、
公開していない変更に数える（再公開で取り込む）。組み込みのスキル（`skills/<name>/SKILL.md`）も同じく固定する
（配備で更新されたら、評価してから再公開する）。固定していない版（#1855 より前・起動時に作った v1。`skills=None`）は
今のスキルで動き、画面で公開して固定することを案内する。
スキルの更新の取り込み（#1867）: `GET /agents/{id}/skill-updates` が固定したスキルと今のスキルの差（指示の unified diff・
説明・ツール・参照文書）を返す。`POST /agent-skill-updates/publish`（Agent 管理）は選んだ業務 Agent に、公開中の版の項目のまま
スキルの今の中身を固定し直した新しい版を公開する（下書きの変更は公開しない。取り込めない業務 Agent は `skipped` と理由）。
`POST /agent-skill-updates/rollback` は公開中の版だけを前の版に戻す（下書きは変えない。画面は Toast の「取り消す」）。
業務 Agent の `skill_policy`（版の項目）は `pinned`（既定。公開の版に固定）か `latest`（公開中の版でも今のスキルで動き、
更新の印を出さない。開発・検証用）。画面は業務 Agent の一覧の「スキルの更新があります（N 件）」と確かめて選んで再公開する
side sheet、詳細の差分・「スキルの更新だけを公開」・品質評価への導線（`/evaluation?agent=<id>`）。
利用者の Run を作る入口（チャットの選択肢・自動実行の作成と実行）は、
公開した版の無い Agent を出さず・選ばせない（`runtime.agent_unavailable_reason`。#792）。品質評価は下書きでも評価できる。
品質評価（#810）は評価の開始で「公開中の版」か「下書き」を選ぶ（`EvaluationRequest.agent_version`。省略時は公開して
いない変更があれば下書き、なければ公開中の版。公開した版が無ければ下書きだけ）。job は `agent_version`（版の番号か
`"draft"`）を残し、公開中の版は始めたときの版に固定して Run を作る（`create_builtin_run(agent_version=...)`。Run の
`metadata.agent_version` は #770 のまま）。前回との比較は同じ評価セット・同じ評価ケース（質問・期待・期待するツール）の
完了した job とだけ行い、比べた版（`previous_agent_version`）と日時を返す。
評価ケースは期待するツールの順（`expected_tools_in_order`。各ツールの最初の呼び出しの順で比べ、先頭が最初に呼ぶツール）を
任意で持ち、ツールの選択の判定に使う（`tool_order_correct`。#1845）。判定のモデルの応答が出力の上限で止まったら、上限を
広げて（広げられなければ同じ上限で）1 回だけ送り直し、それでも止まれば「判定できなかった」（`judge_failed`）にする。
判定できなかったケースは回答の誤りではないので、合格率の分母から除く（`summary.unjudged`）。
評価セットは評価セットの業務 Agent 以外でも評価できる（`EvaluationRequest.agent_id`。対象範囲・実行できる状態は評価する
業務 Agent で確かめる。#1845）。前回との比較は同じ評価セット・同じ業務 Agent・同じ評価ケースの job だけで、業務 Agent・版を
またいだ比較は `GET /evaluations/compare?base_job_id=&target_job_id=`（同じ質問のケースどうしで並べ、合否で改善・悪化・
変化なし、片方にしか無いケースは `base_only` / `target_only`）。
評価ケースは問い返し（回答前の確認）への答え（`clarification_answers`。共通の `ClarificationCard` の
`{ itemId, optionIds, otherText }` と同じ形の `item_id` / `option_ids` / `other_text`）を任意で持つ。Run が問い返しで
止まったら（支援タスクの状態の `pending_clarifications`）、確認事項ごとに同じ `item_id` の答え、無ければ `item_id` の
空の答えを順に当て、利用者がチャットで答えるのと同じ文を同じ会話（`thread_id`）の次の Run で送る（NL2SQL の
`requirement_session_id`・`answer`、RAG の `conditions` への写しは組み込み Runtime の確認の扱いに任せる）。往復は
3 回まで（`EVALUATION_CLARIFICATION_ROUNDS_MAX`。回答前の確認の往復の上限の既定と同じ）で、最後の Run の回答を、送った答えを添えて判定する。結果は
`clarification_rounds`（往復ごとの Run・確認事項・答え・送った文）と `ended_with_clarification` に残す。確認事項には
当てた答え（`selected` は選んだ候補の表示名、`other_text`）も残し、ケースの詳細は 1 往復を共通の `ClarificationRecord`
（`variant="disclosure"`。回答前の確認の履歴と同じ表示）で出して、送った文をその下に添える（#1861）。
業種テンプレートから作った Agent は `template_id` を持ち（#810。以前の Agent は空のまま読める）、
`POST /evaluation-sets/from-template` でテンプレートの評価ケースの評価セットを作れる。フィードバック・Run の詳細の
「評価ケースに追加」は `GET /runs/{id}/evaluation-case`（質問・管理者のコメント・呼んだツールの下書き）と
`POST /evaluation-sets/{id}/cases`（同じ質問・50 件の上限は 409。出どころの `source_run_id` を残す）を使う。
MCP、Tool、Runtime を Agent に埋め込まない。業務 Agent はツールの項目を持たず、作成・変更の API はツールの直接の指定
（`tool_names` など）を 422 で拒む（#3240。保存済みの旧い値は読むときに無視する。`command_allowed_prefixes` は #756 で削除した）。

### Skill

Skill は AgentSkills 互換の指示本体であり、次の内部依存を持つ。

```json
{
  "id": "rag-chat",
  "instructions": "...",
  "mcp_requirements": [
    {"server_id": "rag", "tool_names": ["rag_chat", "rag_recommend_search_answer_profile", "rag_list_search_answer_profiles"]}
  ],
  "final_answer_tools": [{"server_id": "rag", "tool_name": "rag_chat"}],
  "references": [{"path": "references/guide.md", "characters": 1200}]
}
```

`server_id` は MCP 接続の ID（`control-plane` は Control Plane のツール）。`tool_names` が空なら接続のすべての
ツールを使う。組み込み Runtime は、Agent の選択 Skill が要求するツールの和集合だけをモデルに渡す（指示への列挙だけで
権限を表現せず、渡すツールの一覧を実体として絞る）。

組み込みの Skill と初期の業務 Agent（#1573・#5342・#5837・#5867・#7197・#7198・#7265・#7267）:

| Skill の ID | 名前 | 使うツール |
|---|---|---|
| `rag-chat` | RAG チャット | `rag_chat`（回答をそのまま返す）と検索・回答プロファイルの推薦・一覧 |
| `rag-search` | RAG 検索 | `rag_search`（回答をそのまま返す）と検索・回答プロファイルの推薦・一覧 |
| `rag-chat-and-data` | RAG チャット＋データ | `rag_chat` と `nl2sql` の照会 |
| `rag-search-and-data` | RAG 検索＋データ | `rag_search` と `nl2sql` の照会 |
| `structured-data-query` | 構造化データ照会 | `nl2sql` の照会・ジョブ・業務プロファイル |
| `xlsx-create` | Excel 作成 | Control Plane のツール `xlsx_create`（#5837。Excel のファイルを新しく作る。MCP 接続を使わないので、外部の Agent では使えない） |
| `docx-create` | Word 作成 | Control Plane のツール `docx_create`（#5837。Word のファイルを新しく作る。MCP 接続を使わないので、外部の Agent では使えない） |
| `pptx-create` | PowerPoint 作成 | Control Plane のツール `pptx_create`（#5837。PowerPoint のファイルを新しく作る。MCP 接続を使わないので、外部の Agent では使えない） |
| `markdown-create` | Markdown 作成 | Control Plane のツール `markdown_create`（#5867。Markdown のファイル（.md）を新しく作る。MCP 接続を使わないので、外部の Agent では使えない） |
| `pdf-create` | PDF 作成 | Control Plane のツール `docx_create`・`pptx_create`・`pdf_create`（#7197。Word・PowerPoint のファイルを作り、PDF に変換する。サーバーに LibreOffice と字体があるときだけ `pdf_create` が渡る。外部の Agent では使えない） |
| `pdf-edit` | PDF 編集 | Control Plane のツール `pdf_edit`（#7198。会話に添付された PDF か、同じ会話で作った PDF を加工して、新しい PDF を作る。サーバーに LibreOffice と字体が無いときは透かしだけ使えない。外部の Agent では使えない） |
| `command-run` | コマンドの実行 | Control Plane のツール `sandbox_run`（#5128。OCI の Sandboxes でコマンドを実行する。会話の添付と登録済みの Excel・CSV を渡し、作ったファイルを受け取れる〔#5130・#7268〕。管理者が「実行環境」で Sandbox をオンにしているときだけ渡る。外部の Agent では使えない） |
| `deep-research` | 深い調査 | `rag_search`・`rag_grep`・`rag_read_section` と検索・回答プロファイルの推薦・一覧（#7265。問いを分けて繰り返し調べ、モデルが 1 つの回答にまとめる）と、Control Plane のツール `task_steps_write`（手順の一覧。#7266。外部の Agent では使わない） |
| `document-review` | 資料レビュー | 会話の添付を読むツール（`chat_attachment_list` など。#7265。添付があるときに Runtime が渡す）と `task_steps_write`（手順の一覧。#7266）。外部の Agent では使えない |
| `data-analysis` | データ分析 | Control Plane のツール `sandbox_run` と、会話の添付を読むツール（#7267。添付の Excel・CSV をプログラムで集計し、同じ値の表とグラフで示す。Sandbox がオンのときだけ集計する。外部の Agent では使えない） |
| `registered-files` | 登録済みの資料 | `rag` の `rag_find_documents`・`rag_outline`・`rag_read_document`（#7268。名前で指定された資料を探して読む。Excel・CSV は `sandbox_run` の `registered_files` で渡す。RAG の接続が要るので、資料レビュー・データ分析とは分ける。外部の Agent では使えない） |
| `aidp-agent` | AI Data Platform の Agent | 接続 `aidp` の `send_message`（#5932。Oracle AI Data Platform に配備した Agent に依頼を送る。`PLATFORM_AIDP_OCID` がある構成にだけ登録し、組み込みの業務 Agent・業種テンプレートは使わない。[agent-mcp-design.md](./agent-mcp-design.md) §4.3） |

`business-rag-research`・`rag-and-structured-data`・`article-catalog-lookup` は #5342 で消した（互換なし。選んでいた
業務 Agent は `unavailable_skill_ids` で画面が示し、下書き・常に最新の版の Run は `runtime.skill_unavailable` で失敗する）。
RAG の回答をそのまま返すスキル（`rag-chat`・`rag-search`）は metadata `production-ready-final-answer-tools` で回答のツールを宣言し、組み込み Runtime はその回答を
そのまま Run の回答にする（`docs/agents/runtime.md`「RAG の回答をそのまま返す」。回答の書き方は RAG の検索・回答
プロファイルで設定する）。回答のツールを宣言せずにツールを使うスキル（データつき・深い調査・ファイルを作るスキル）も選んだ業務
Agent では、モデルが回答を書く（#5867）。

組み込みの Skill は Agent Skills の形式（agentskills.io）で、repo 直下の `skills/<name>/`（3 製品のどれにも属さない）に
置く（#1816）。Agent は起動時に `skills.register_builtin_skills()` でこのフォルダを読み（コードに指示・説明・ツールを
持たない。正本は `SKILL.md`）、同じフォルダを Claude Code・Codex などの外部の Agent にもそのまま入れる。

- `SKILL.md` の frontmatter は仕様のフィールドだけ: `name`（ID。小文字・数字・ハイフン、フォルダ名と同じ）・
  `description`（何をするか＋いつ使うか。外部の Agent がスキルを選ぶ手がかり）・`compatibility`（要る MCP 接続）・
  `license`。本プロダクトの拡張は `metadata`（文字列 → 文字列）に置く:
  `production-ready-display-name`（画面の名前）・`production-ready-mcp-tools`（`<接続>:<ツール>` の空白区切り。
  `mcp_requirements` になる）・`production-ready-final-answer-tools`（回答をそのまま返すツール。`final_answer_tools`）・
  `production-ready-tags`。`AGENT_SKILLS_DIR` のスキルも同じ読み方をする。
- 本文は 500 行以内。目的の文（MCP サーバー名と、ツールは素の名前で書くこと。Agent によって前置きが付く）の後の見出しは
  すべて処理順の `## Step N: …`（1 から連番。入れ子の Step を置かない。root の `docs/agents/prompts.md`。#3830）で、
  `入力の種類を分ける` → 手順の Step → `結果ごとの対応` → `回答の書き方` → `してはいけないこと` の順。使う Step だけを
  置く。`入力の種類を分ける`（#1929）は入力をあいさつ・お礼・その他の質問でない入力と質問に分け、質問でなければツールを
  呼ばずに用件（スキルの対象について何を知りたいか）を聞き、質問（範囲外を含む）とあいさつの混ざる質問は手順の Step に進める
  （用件を聞く返事は組み込み Runtime の拒答・差し戻しの対象外。`answer_passages.asks_for_request`）。長い参照は
  `references/*.md` に出し、本文から 1 段の深さでリンクする（Agent は索引だけを指示に入れ、`skill_reference_read` で
  読ませる）。毎回の手順で要る短い内容は本文に置く（根拠の読み方を参照文書に出すと #1816 の評価の 120 Run で 1 度も
  読まれなかった。#1846）。
- 仕様の検証は公式の `skills-ref`（`tests/test_skill_md_spec.py`）。`metadata` のツールが RAG / NL2SQL の MCP の契約
  （`platform/contracts/mcp/`）にあることも確かめる。Control Plane のツールを宣言するスキル（`control-plane:<ツール>`。
  `xlsx-create`・`docx-create`・`pptx-create`・`markdown-create`・`pdf-create`・`pdf-edit`・`command-run`・
  `document-review`・`deep-research`）は、ツールが `tool_registry` に登録済み（会話の添付を読むツールは `CHAT_ATTACHMENT_TOOL_SPECS` に
  あること。#7265）で、本文の `code` の識別子がそのツールの定義（引数・結果の
  schema）にあることを確かめる。`description` に MCP サーバーの名前は要らず、`compatibility` に業務 Agent 専用であることを
  書く。第三者の資料を元にするスキルは、許諾の全文（`LICENSE.txt`）と出典・変更点（`NOTICE`）をフォルダに置く
  （読み込みは無視し、書き出しの zip には入れる）。
- 外部の Agent へ配る形: repo 直下の `.claude-plugin/marketplace.json`（marketplace `production-ready-suite`）が
  `skills/` を plugin `production-ready-skills`（`skills/.claude-plugin/plugin.json`）として載せる。入れ方・MCP の設定
  （名前は `rag` / `nl2sql`、API キー）・つまずく所は [skills/README.md](../../skills/README.md)（#1846 で通しで確かめた
  手順）。配った後にスキルを変えたら `plugin.json` の `version` を上げる。
- 旧 ID（`business_rag_research` など。#1573 の `rag_then_structured_data` も）の保存済みの業務 Agent は、システム
  テーブルの migration `20261014_013_rename_builtin_skill_ids` が新しい ID にする（読み込みで読み替えるコードは持たない）。
- 手順の形は作業に合わせる: `rag-chat`・`rag-search` は回答のツールを 1 回呼ぶ一直線の Step、データつきのスキルと `deep-research` は順序を
  決めない判断のループ（足りないものを判断 → ツールを呼ぶ → 結果を確かめて戻る）の Step、`structured-data-query` は短い
  番号付きの手順を 1 つの Step に置き、`status` ごとの対応を `結果ごとの対応` の Step に置く。
- ツールの結果の値（`outcome` / `status`）→ すること の対応を `結果ごとの対応` の Step の箇条書きに
  まとめ、ツール名・フィールド名は `code` にする（組み込み Runtime は `code` の中の素のツール名も
  `<接続>__<ツール>` に書き直す）。
- 書き方は root の `docs/agents/prompts.md`（プロンプト（LLM への指示・skill・ツールの説明）の書き方）に従う（#2269）。使うツールの
  一覧は metadata とモデルに渡すツールの定義にあるので本文に節を置かず、引数の規則は MCP の引数の説明に任せる。
  スキルは外部の Agent にも配るので、本文の `code` の識別子は MCP の契約（`platform/contracts/mcp/`）のツール・引数・
  結果のフィールドと値だけにする。組み込み Runtime だけが結果に足すもの（`next_step` とその中の案内・
  `rag_calls_remaining`）は個別に説明せず（各案内が `next_step` に次の手を持つ）、「組み込みの Agent では」の行に
  まとめる（`tests/test_skill_md_spec.py` の契約のテスト）。
- 規則の文を書き直すときは、前後の規則を突き合わせて意味を落とさない・足さない。スキルの詳細画面は指示を Markdown
  として表示する。

データつきのスキルは順序を決めない。各ステップで、資料が要るなら RAG の回答のツール、業務データの値が要るなら
`nl2sql_query` を選び、一方の結果で分かった事実・条件・識別子で、もう一方や同じツールを繰り返し呼ぶ。RAG の回答は
言い換えずに使い、業務データの値と出所を分けて示す。

| 業務 Agent の ID | 名前 | Skill |
|---|---|---|
| `default`（既定） | RAG チャット＋データアシスタント | `rag-chat-and-data` |
| `rag-chat` | RAG チャットアシスタント | `rag-chat` |
| `rag-search` | RAG 検索アシスタント | `rag-search` |
| `rag-search-data` | RAG 検索＋データアシスタント | `rag-search-and-data` |
| `data-query` | データ照会アシスタント | `structured-data-query` |
| `file-create` | ファイル作成アシスタント | `xlsx-create`・`docx-create`・`pptx-create`・`markdown-create`・`pdf-create`・`pdf-edit` |
| `research-analysis` | 調査・分析アシスタント | `deep-research`・`document-review`・`data-analysis`・`registered-files`・`command-run` と、ファイルを作る 6 つ |

ファイル作成アシスタント（#5837・#5867・#7197・#7198）は、ファイルを作る 6 つのスキル（Excel・Word・PowerPoint・Markdown・PDF 作成・PDF 編集）を
すべて持ち、どの形式で作るかはモデルが選ぶ（コードで振り分けない）。MCP 接続（RAG・NL2SQL）を使わず、ファイルの
内容を会話と添付だけから取る。調べるスキル（RAG・データ）とファイルを作るスキルのほかの組み合わせは、
利用者がスキルを選んで業務 Agent を作る（RAG だけのスキルと組み合わせると、RAG の回答で Run を終えずにモデルが
回答を書き、調べた内容をファイルにできる。`builtin_runtime.final_answer_tool_names`。#5867）。

調査・分析アシスタント（#7265）は、1 つの依頼で「調べて、レビューして、計算して、報告のファイルにする」を続けられるように、
次のスキルをまとめて持つ。業務データ（NL2SQL）は使わない（要るなら既定の業務 Agent を使う）。

- `deep-research`（深い調査）: 質問を問いに分け、`rag_search` で調べ、`rag_grep`・`rag_read_section` で確かめることを
  繰り返す。RAG の回答をそのまま返す宣言（`production-ready-final-answer-tools`）はせず、モデルが 1 つの回答にまとめる
  （D-2651 の例外）。1 回で速く答える `rag-chat`・`rag-search` とは別の用途。検索の回数は今の上限（1 Run の RAG の回答の
  ツールの回数）に従い、調べ切れなかった問いは「確認できなかった」と書く。
- `document-review`（資料レビュー）: 会話の添付か、ほかの手順で使える資料を観点に沿って読み、指摘の表（重大度・位置・観点・指摘・理由・改善案）と、
  読んだ範囲・読めなかった範囲を返す。観点は 質問 → 添付の基準 → スキルの一般的な観点 の順に使う（登録する画面は
  持たない）。添付を読むツールを宣言する（モデルが回答を書くスキルとして扱うため）。渡すのは、会話に添付があるときの Runtime。
- `data-analysis`（データ分析。#7267）: Excel・CSV を `sandbox_run` で調べて集計し、結果の CSV を値の参照の対象
  （`answer_tables`）にして、表・画面のグラフ・Excel のグラフが同じ値を参照する。モデルは値を書かない。Sandbox が使え
  ないときは、集計せずに伝える。
- `registered-files`（登録済みの資料。#7268）: 名前で指定された登録済みの資料を RAG で探し、本文を読むか、Excel・CSV を
  Sandbox に渡す（D-7268）。スキルの MCP の宣言は必須なので、上の 2 つに入れると、RAG が無い・使えない利用者の添付の
  依頼まで失敗する。そのため分けて、「調査・分析アシスタント」に付ける。
- スキルは Agent だけに置く。RAG・NL2SQL の側にスキルを持たせない（要る機能は MCP のツール・API にする）。

作ったファイル（成果物の kind `file`）は、Run が `completed` になってから利用者に渡す（#5950。`runtime.files_delivered`・
`delivered_artifacts`・`delivered_run`）。実行中・承認や確認の待ち・失敗・取消の Run は、Run の詳細・会話・成果物の一覧と
1 件・MCP の `RunOutput.files` に出さず、ダウンロードは 409。拒答の設定に関わらず全部の Run で同じ。渡さないファイルも
保存先からは消さない（監査に残す。拒答の Run は #5912 のとおり成果物から除く）。判定は外へ返す境界だけで使い、Runtime の中
（モデルへの入力・監査の記録）には使わない。

- 7 個とも、モデルは既定（`model_id` は空）、データの範囲（`data_scopes`）は空（利用者が使えるすべての
  プロファイルから選ぶ）。Agent 管理が変えた内容は残る。

7 個は builtin（`runtime.BUILTIN_AGENT_IDS`）で、削除できず、保存済みの snapshot に無ければ読み込みで足す（v1 を公開
した状態。前の分だけを保存した環境にも、足りない分が入る。Oracle の保存先では、読み込みで足した業務 Agent の行は
内容を変えたときに書く）。保存済みの `file-create` が、PDF のスキルを足す前の内容のままなら、新しい
内容を次の版として公開する（#7197・#7198）。それより新しい内容の版が既にあれば、利用者が前の版へ戻したものとして変えない。組み込みの内容を
変えるときは、前の値を `runtime._PREVIOUS_BUILTIN_FIELDS` に古い順で足す。保存済みの `default` が前の組み込みの内容（名前が「汎用業務 Agent」のまま、か #5342 より前の「資料・データ横断
アシスタント」の内容）のままなら、新しい内容を次の版として公開する（前の版は残す。冪等。利用者が変えた内容は残す）。
廃止した `rag-research`（資料調査アシスタント。#5342）は、下書きとすべての版が前の組み込みの内容のままなら読み込みで
外して削除の印を付け、変えていたら組織の業務 Agent（由来 `runtime`）として残す（`runtime._migrate_builtin_agent`）。

### Skill の参照文書（#862 / #1803）

Agent はプラグインを持たず、スキルだけを持つ（#1798 でマーケットプレイス、#1803 でプラグインを削除）。
スキルは Agent Skills の形（ディレクトリ + `SKILL.md`）で、`AGENT_SKILLS_DIR/<id>/SKILL.md` と同じディレクトリの
`references/**` のテキスト / Markdown（`.md` / `.markdown` / `.txt`）を参照文書（`references`）として読む
（`skills_loader.load_skill_references`）。

- symlink（ファイル・ディレクトリ・`references/` 自体）は辿らず、解決したパスが `references/` の外なら読まない。
- 上限は 1 スキルで 100 ファイル・1 ファイル 1 MiB・合計 4 MiB。超えた分は読まずに warning を出す。
- `scripts/` などの同梱のコード・その他のファイルは読まない・実行しない。
- API の応答・保存にはパスと文字数だけを出す（本文は `exclude`）。
- 組み込み Runtime は本文を指示へ詰めず、パスの索引だけを入れ、その Skill を割り当てた Run にだけ
  `skill_reference_read`（`skill_id`・`path`・`offset`）を渡して 8,000 文字ずつ読ませる。読み取りも
  `tool_registry.invoke` のポリシー・監査を通す。
- 画面・API・`AGENT_SKILLS_DEFINITIONS_JSON` で作るスキルは参照文書を持たない。

### 組み込み Runtime（#754）

- `features/agent/builtin_runtime.py`。SDK は `openai-agents`（`pyproject.toml` で版を固定）。
- モデル: Agent の `model_id`（空なら「システム設定 > モデル」の既定のテキストモデル）と、その接続（Endpoint・API key・
  Project OCID）。`OpenAIResponsesModel` に OCI の OpenAI 互換の base URL を渡す。xAI のモデルは空の `tools` を
  拒否するため、ツールが無い呼び出しでは `tools` / `tool_choice` を送らない（`OciResponsesModel`）。
- 指示: 共通の前置き（日本語・根拠・推測しない）＋ Agent の指示 ＋ 割り当てた Skill の指示。
  Skill の指示は MCP のツールを素の名前（`rag_search`）で書いてよい。Run を作るときに、Skill の requirement が
  名前で宣言し、この Run でモデルに渡すツールの名前（`rag__rag_search`）へ書き直す（Agent の指示・支援タスクの指示も同じ。
  同じ素の名前が複数の接続にあって 1 つに決まらないものは書き換えない。#1303）。
- 無いツールの呼び出し: モデルが渡していない名前のツールを呼んでも Run を落とさない（SDK の
  `tool_not_found_behavior="return_error_to_model"`）。モデルへは「呼ぶときの名前は `<接続>__<ツール>`」
  （候補が複数なら候補の一覧）を返して呼び直させる。Control Plane が素の名前を別のツールへ読み替えて実行することは
  しない（呼び出し・承認・監査はモデルが呼んだ名前のまま。#1303）。
- 失敗したツールの結果: モデルへは `error`・`error_code` に加えて、MCP の呼び先の誤りの code（`tool_error_code`。
  `cursor_invalid`・`MCP_TOOL_ARGUMENTS_INVALID` など）と、引数の検証の違反（`argument_errors`。呼び先が返した
  場所と文だけ、最大 5 件・文字数に上限）を返し、引数を直して呼び直せるようにする（`tool_failure_payload`。#2498）。
  型の名前・元の文・入力の値・接続の情報は渡さない（step には呼び先の詳細をそのまま残す）。
- ツール: Skill の requirement が要求するツールを `FunctionTool` にする。`control-plane` は `tool_registry` の
  ツール、それ以外は MCP 接続の `tools/list`（Run の利用者として取得。名前は `<接続>__<ツール>`、英数字・`_`・`-`
  で 64 文字以内）。文字の置き換えで同じ接続の別のツールと同じ名前になるもの（`read.item` と `read_item`）は、置き換えた
  側に元の名前の hash を付けて分ける（置き換えの要らない名前は変えない。一覧の順に依らない）。それでも別の出自のツールが
  同じ名前になれば、どれも渡さずに Run に warning を残す（一覧の順で呼べる対象を変えない。#2596）。取得できない接続は飛ばして Run に `runtime.event`（warning）を残す（#757）。
  実行は `tool_registry.invoke`（ポリシー・ガードレール・監査・成果物、サービストークン）。
  ポリシーの「拒否」は渡さず、「承認」は `needs_approval=True`（MCP のツールは `readOnlyHint` が無ければ既定で承認）。
- 承認: SDK の中断（`result.interruptions`）で承認待ちの step と ApprovalRequest を作り、`result.to_state().to_string()`
  を Run の metadata（`_builtin_sdk_state`）に保存して `waiting_approval` にする。すべて決まると `queued` に戻り、
  状態を復元して承認・却下を反映し再開する。承認済みのツールは中断時の step を実行中にして結果を記録する。
  無人の Run は承認待ちにしない（`_unattended_approvals`）: 品質評価の Run（`evaluation_dry_run`。#776）は承認が要る
  ツールを実行せずに dry-run の step を残し、自動実行の Run（`metadata.automation_id`。スケジュールも今すぐ実行も。#1813）は
  承認が要るツールを呼ばない（無人の実行は事前に許可したツールだけを使う）。どちらも SDK の却下（`rejection_message`）で
  モデルへ理由を返して回答まで続ける。自動実行では「自動実行では承認の要るツール（名前）を使えません。管理者がツールの
  ポリシーで許可すると使えます。」を返し、取り消しの step（`error_code=automation.approval_required`、監査ログに出る）と
  Run の経過のイベント（warning）を残す。自動実行の編集画面は `GET /api/automations/agents/{agent_id}/approval-tools`
  （公開中の版のスキルのツールを Run と同じ `ToolPolicy.decide` で判定）で使えないツールを警告する。
  `_` で始まる key と Control Plane の予約の key（`RESERVED_RUN_METADATA_KEYS`。評価・自動実行・MCP・再実行の印）は、
  利用者が `POST /api/runs` の `metadata` で付けると 422 にする（再開の状態や出所を偽らせない。#1130）。
- Run 全体の実行予算（#2599。`run_budget.py`）: 1 回の SDK 実行の `max_turns`・ツールの回数（`SupportTaskBudget`）・
  通信の timeout とは別に、最初の実行・差し戻し（根拠・手順・章節・出力の項目）・承認や確認の後の再開を通した
  モデルの呼び出しの回数・token・稼働時間を 1 つの予算で数える（`AGENT_RUN_MAX_MODEL_CALLS` /
  `AGENT_RUN_MAX_TOTAL_TOKENS` / `AGENT_RUN_MAX_ACTIVE_SECONDS`。0 以下は数えない＝既定）。
  - 予約と精算: `call_model_input_filter` で呼ぶ前に 1 回と入力の見積もりを予約し、`on_llm_end` で usage の実測に
    精算する。usage の無い呼び出しは見積もりを消費にし、`unmeasured_calls`・`tokens_exact=false` で区別する。
    出力の分は予約しないので、token は最後の 1 回の出力の分まで上限を超えうる。料金の上限は扱わない。
    RAG / NL2SQL の内部のモデルの消費はこの Run の usage に入らない（二重に数えない）。
  - 稼働時間は実行（開始・再開）ごとの計算・通信の時間だけを足す（承認・確認の待ちは数えない）。消費は
    Run の metadata `run_budget`（予約の key。利用者は書けない）に残し、再開で 0 に戻さない。
  - 上限に達したら、新しいツールの呼び出しを実行せず（step を作らず未実行として経過に残す。結果を読むモデルの
    呼び出しが残らない場合も含む）、次のモデルの呼び出しの前に `runtime.run_budget_exceeded` で失敗にする。
    失敗の文は決まった文で、そのためにモデルを呼ばない。実行中の呼び出しは中断しない。
  - 報告（`run_budget`）: `limits`・`consumed`（実測・見積もり・欠測の回数・稼働・実行の回数）・`remaining`・
    `exceeded`（scope・limit・used・止めた所 `model_call` / `tool_call`）・`operations`
    （`not_executed`＝予算で実行しなかった呼び出し、`unknown_result`＝結果の無い step。取り消されたとはみなさない）。
- tracing: `set_tracing_disabled(True)`（業務データを外部へ送らない）。
- テスト: SDK の `agents.testing.ScriptedModel` でモデルを台本にする（`tests/test_builtin_runtime.py`）。

### RunState

共通 Run は状態/Event/Artifact/Approval/Audit と `runtime_id`（新しい Run は `builtin`）を持つ。
`POST /api/runs` は `agent_id` と `goal`（会話の続きは `thread_id`）を受け取り、組み込み Runtime で実行する。モデルの最終回答は
`kind="answer"` の Artifact に残す。

## 3. ツールとポリシー

Control Plane のツール（`echo`）は `tool_registry` に登録する。MCP 接続のツールは登録せず、
Run ごとに `tools/list` から作ったツール定義を `tool_registry.invoke` に渡し、ToolPolicy、PII/secret masking、
audit metadata、成果物の保存を再利用する（#757）。外部 Runtime 向けの Binding MCP（`/api/mcp/{binding_id}`）
と adapter 契約（`probe_capabilities / sync_binding / submit_run / ...`）は #754 で削除した。

## 4. 製品の MCP

本文は [agent-mcp-design.md](./agent-mcp-design.md)（節番号は同じ）。守る規則は [agents/mcp.md](./agents/mcp.md)。

### 4.1 MCP 接続（RAG / NL2SQL / 外部 MCP。#233 / #757）

RAG / NL2SQL / 外部 MCP は「MCP 接続」（`config.McpConnectionConfig`、API `/api/settings/mcp-connections`）1 つの仕組みで管理する。
RAG / NL2SQL は標準の接続 `rag` / `nl2sql`（各製品の `POST /api/mcp`。認証は Run の利用者を `sub` にした短命のサービストークン）で、
ツールは呼び先の契約（`platform/contracts/mcp/`）をそのまま使う。ツール権限（allow / ask / deny）と既定の判定、MCP の手順・再試行と
期限、書き込みの重複の防止、NL2SQL のジョブの待ち、回答前の確認（ツールの結果の確認・Agent 自身の確認・方針）、資料・データで
確かめていない回答の設定、回答の根拠と原文のプレビュー、接続の設定は
[agent-mcp-design.md §4.1](./agent-mcp-design.md#41-mcp-接続rag--nl2sql--外部-mcp233--757) にある。

### 4.2 外部の MCP クライアントに業務 Agent を公開する（#1874）

外部の Agent（Claude Code・Codex など）へ、`POST /api/mcp`（`features/agent/mcp_server.py`。契約は
`platform/contracts/mcp/agent-tools.json`）で業務 Agent へのチャットのツールを出す。認証は共通の API キーだけで、キーを発行した
利用者の権限・対象範囲で判定する。向きは「外部のクライアント → Agent → RAG / NL2SQL」。ツール・Run の印・上限は
[agent-mcp-design.md §4.2](./agent-mcp-design.md#42-外部の-mcp-クライアントに業務-agent-を公開する1874) にある。

### 4.3 外部の Agent を A2A で呼ぶ（#5932）

外部の Agent は「接続」の 1 つのプロトコル（`a2a`）として扱い、1 つの Agent を 1 つのツール（`send_message`）にする。A2A の server は
持たず、sub-agent / handoff の概念は足さない。Agent card の読み方・認証・結果の扱い・AIDP の既定値は
[agent-mcp-design.md §4.3](./agent-mcp-design.md#43-外部の-agent-を-a2a-で呼ぶ5932) にある。

## 5. Dispatcher and persistence

本文は [agent-persistence-design.md](./agent-persistence-design.md)（節番号は同じ）。守る規則は [agents/runtime.md](./agents/runtime.md)。

- **Dispatcher**: 開発時は API のプロセスで実行し（`AGENT_RUNTIME_DISPATCH_MODE=in_process`）、別プロセスにする構成は
  `runtime-dispatcher` が Oracle の保存先の queued の Run を期限付きの lease で claim して実行・再開する（claim と実行の世代の
  fencing。#2606）。別の queue の製品は足さない。
- **5.1 保存先（#764）**: `AGENT_RUNTIME_REPOSITORY_BACKEND`（既定 `auto`）が memory / file / `oracle_checkpoint` / `oracle_normalized` を
  決める。Oracle は Run・業務 Agent を 1 件 = 1 行（`AGENT_RUNTIME_ENTITIES`）で持ち、テーブルはシステムテーブルが作る（アプリは DDL を
  実行しない）。
- **5.1.1 保存先の読み込みと再試行（#853 / #1212）**: DB に接続できないあいだも起動し、接続できた時点で読み込む。1 件の不整合で
  読み込みを止めず、直すか退避する。snapshot の形（`agent-control-plane.snapshot.v2`）もここにある。
- **5.2 Run の事実と集計（#794）**: Oracle の構成は Run の事実（`AGENT_RUN_FACTS`。1 Run = 1 行）を SQL で集計する（利用状況・
  フィードバック・確かめるべき実行）。品質評価の job と反復・評価者の校正・実行構成の指紋・実行補助の除去実験もここにある。

## 6. チャットと回答の流れ

本文は [agent-chat-answer-flow.md](./agent-chat-answer-flow.md)（§6.1〜§6.8）。

- チャットは 1 往復が 1 Run で、`thread_id` で会話を続ける。処理の経過は Run の trace（共通の span の表）の投影。
- 組み込み Runtime は Run の終わりに支援タスクの状態（分かっている条件・確かめ中の問い・根拠の参照・予算の消費）を成果物に残し、
  同じ分岐の次の Run の指示に足す。Run ごとの RAG / NL2SQL の呼び出しと、分岐（#7236）の通しのツールの呼び出しに予算がある。
- RAG の結果には、決定的に作った案内（次の手・同じ文書の参照・章節の読み方・件数の引き上げ・繰り返しの検索・台帳の行の略号・
  旧版）をモデルへの結果にだけ足す。引くか・読むかはモデルが決める（planner・workflow engine は作らない）。
- 依頼を複数の手順に分けたら、モデルが手順の一覧を書き、画面が処理の経過の上に出す（#7266。
  [D-7266](./decisions/D-7266-task-step-list.md)）。一覧は見せるためのもので、状態を持たず、コードはそれを読んで実行を進めない。
- 回答の中身と資料を照合する検査（生成後の確認）は持たない（#4714）。回答の対応（`outcome`）は Run の step から決定的に決める。

## 7. UI information architecture

サイドナビは上に一般の利用者の画面（AI 活用：チャット、RAG と NL2SQL の画面へのリンク、質問テンプレート、実行履歴。承認の画面はナビに出さず URL で開く。#5834）、その下に管理者の画面（Agent 構築：業務 Agent / スキル / 自動実行、改善・運用、セキュリティ設定、ユーザーとロール、運用設定、システム設定）を置く（#791。ナビの規則は [agents/ui.md](./agents/ui.md)、画面ごとのページの型は [frontend-page-archetypes-spec.md](./frontend-page-archetypes-spec.md)）。業務 Agent の編集画面では指示・スキル・モデル・データの範囲を選ぶ。

チャットの画面（会話の履歴・処理の経過・回答の節と根拠・承認）の出し方は [agent-chat-answer-flow.md](./agent-chat-answer-flow.md) §6.1・§6.2・§6.8 にある。

実行環境の画面（運用設定 > 実行環境）は組み込み Runtime の状態（SDK の版・既定のモデル・選べるモデル・実行できるか）と、モデル未設定のときの理由と「システム設定 > モデル」への導線を出す。

## 8. Authentication and RBAC

画面は RAG / NL2SQL と同じ共通認証（`PLATFORM_*` のユーザー・ロール・セッション）でログインする。ロールに付ける
Agent の権限（`AGENT_ROLE_PERMISSIONS`）と対象範囲（`AGENT_ROLE_AGENTS`）は
システムテーブル（`app.system_schema`。#751）が作る。capability は従来の viewer / operator / approver / auditor / admin に対応し、
利用者（Cookie のセッション、local はローカル利用者）から `ActorPolicy` を作って Run・監査・承認・成果物・SSE・
`GET /agents` の絞り込みに流す。Cookie のないリクエストは 401（#750 で header / JWT / 外部 policy の認可を削除した）。
検索・回答プロファイルの判定は RAG が Run の利用者のサービストークンで行うため、Agent は検索・回答プロファイルの対象範囲を持たない（#750）。
「AI 活用」（チャット・実行履歴・承認）の Run と会話は、system_admin は全員、それ以外は自分の物だけ（3 製品共通。#1889）。
承認の権限（approver）を持つ利用者も自分が実行した Run の承認だけを判断し、ほかの利用者の Run の承認は system_admin が判断する。
system_admin が他の利用者の会話・Run にできるのは閲覧と運用の操作（停止・削除・承認の判断・再開）だけで、続きの質問・
確認への答え・評価・名前の変更は持ち主だけ（403。#3244。#1928 を置き換え）。
詳細は [security-rbac.md](security-rbac.md)（§4.1）。

## 9. Non-goals

- プラグイン（Skill・MCP・resource の配布単位）の登録・宣言（#1803 で削除。スキルだけを持つ）
- 外部の Agent Runtime（OpenClaw / Hermes / DeerFlow など）への配置と adapter（#754 で削除）
- 独立した planner / workflow engine（モデルが手順の一覧を書いて見せるのは別。[D-7266](./decisions/D-7266-task-step-list.md)）
- プラグインの配布元（マーケットプレイス）の登録・取り込みと、外部 archive からの install（#1798 で削除）
