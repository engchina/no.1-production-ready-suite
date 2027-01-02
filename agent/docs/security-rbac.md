---
title: "ログインと権限（#215 / #750）"
version: 2.1.0
status: approved
owner: agent
created: 2026-09-27
updated: 2027-01-03
---

# ログインと権限（#215 / #750）

Agent の画面は、RAG / NL2SQL と同じ共通認証（platform の `pr_system_settings.auth`）でログインします。
ユーザー・ロール・セッションは 3 製品で共有する `PLATFORM_*` テーブル、ロールに付ける Agent の権限と対象範囲（エージェント）は
`AGENT_ROLE_*` テーブルに保存します。ログインを省く構成（`local`）でも、ログインする構成（`authenticated`）でも同じ Oracle のテーブルを使います（#750）。
Agent 独自の header / JWT / 外部 policy の認可（旧 `AGENT_RBAC_*`）は #750 で削除しました。

## 1. 認証モード（`PLATFORM_AUTH_MODE`）

値は共通 `.env`（`platform/.env`）に書きます（3 製品で同じ値。正本は `platform/packages/backend_core/src/pr_backend_core/config/runtime.py` の `AuthMode`）。

| 値 | 画面と API | ユーザー・ロール | 用途 |
|---|---|---|---|
| `authenticated`（既定） | 共通認証のログインが必要（Cookie のセッション）。Cookie のないリクエストは **401**（`X-Agent-Roles` などの header は使わない） | Oracle の `PLATFORM_*` / `AGENT_ROLE_*`（RAG / NL2SQL と同じ） | 検証・本番（Resource Manager の stack は常にこちら） |
| `local` | ログインを省略し、全権限のローカル利用者として使う（DB セッションを作らない）。`PLATFORM_ENVIRONMENT=local` のときだけ使える | 同上 | ローカルの開発 |

- 実行環境（`PLATFORM_ENVIRONMENT`。既定 `staging`）が `staging` / `production` のときは `authenticated` と `PLATFORM_AUTH_COOKIE_SECURE=true` が必須で、
  違えば backend は起動しません（`RuntimeSettings.validate_runtime_security`）。ログインを省くのは `PLATFORM_ENVIRONMENT=local` かつ
  `PLATFORM_AUTH_MODE=local` のときだけです（`local_debug_enabled`）。この文書の「local」はこの構成、「authenticated」はログインする構成を指します。
- local でもユーザー管理・ロール管理・権限管理は共通 DB を読み書きします。共通 `.env` の `PLATFORM_ORACLE_*` が必要です
  （RAG / NL2SQL と同じ。旧版は local だけ InMemory で、画面が 0 件になり再起動で消えていました）。
- RAG / NL2SQL への呼出しはサービストークンです（§7）。

- 構成管理者（ログインユーザー ID は `system_admin` 固定）のパスワードは共通 `.env` の `PLATFORM_ADMIN_LOGIN_USER_PASSWORD`。
  3 製品で同じ値です。最初は構成管理者でログインし、ユーザー管理・ロール管理・権限管理で利用者を作ります。
- 認証ポリシー（セッションの有効期限・ロック・ログインの試行の回数の制限・パスワード長・Argon2 のコスト・`PLATFORM_AUTH_COOKIE_SECURE`）は共通 `.env` の `PLATFORM_AUTH_*`。
  ログインの失敗が多すぎる送信元（ログイン ID と送信元 IP の組・送信元 IP ごと）には、構成管理者を含めて `429 SECURITY_RATE_LIMITED` を返します（#1087。`PLATFORM_AUTH_LOGIN_ATTEMPT_*`）。
  失敗の回数は共通のテーブル `PLATFORM_LOGIN_ATTEMPTS` で 3 製品・全 worker が共有して数えます（#1173。ログイン ID・送信元 IP は HMAC だけを保存。
  テーブルが無い・DB の停止中はプロセス内で数える）。詳細と既存環境の更新手順は [terraform/README.md](../../terraform/README.md) の「ログインの試行の回数の共有（#1173）」。
- ログインのセッションは 3 製品で共通です（#1565）。Cookie 名は共通 `.env` の `PLATFORM_AUTH_SESSION_COOKIE_NAME`（既定 `pr_session`）/
  `PLATFORM_AUTH_CSRF_COOKIE_NAME`（既定 `pr_csrf`）で、1 台に配備した `/rag/`・`/nl2sql/`・`/agent/` は同じ Cookie を読むため、
  1 つの製品でログインすればほかの製品でもログイン済みになります（構成管理者 `system_admin` の token も 3 製品で共通）。
  ログアウトは共有のセッションを失効させ、開いているほかの製品・タブは `BroadcastChannel` で知らせを受けてログイン画面へ移ります
  （受けなくても次の API の 401 で移る）。ログインし直すと、ブラウザが持っていた古いセッションは失効します。
  期限切れの後のログインは元の画面（URL の `?` の後ろも含む）へ戻し、ログアウトの後と、その利用者が開けない画面のときは既定の画面を開きます
  （#7708。3 製品で共通の `LoginPage`）。
  権限はこれまでどおり製品ごとで、ロールに Agent の権限が無ければ 403（権限が無いことの画面）です。
- テーブルは 運用設定 > システムテーブル の「作成・更新」か、`cd agent/backend && uv run python -m app.cli.agent_system_schema --initialize` で作ります（`PLATFORM_ORACLE_*` で接続し、
  `PLATFORM_*` → `AGENT_ROLE_*` → 組み込み SYSTEM_ADMIN ロールの順に冪等に適用。ユーザーは作りません）。
  未適用のままログインすると `409 SECURITY_SCHEMA_MIGRATION_REQUIRED` になります。

## 2. 判定の順序

`/api` の全 route は `app.security.dependencies.authorize_api_request` を通ります。

1. local（ログインを省く構成）: ローカル利用者（全権限・対象範囲の制限なし）を `request.state.principal` に入れて通す。
2. authenticated の公開 path: `/health`・`/ready`・`/ready/database`（画面の DB ゲート。#325）・`/auth/login`。
3. authenticated で session Cookie あり: セッションを検証し、更新系（GET / HEAD / OPTIONS 以外）は `X-CSRF-Token` header と CSRF Cookie を照合し、
   強制パスワード変更中は `/auth/me`・`/auth/logout`・`/auth/password/change` 以外を 403 にし、権限 manifest の権限を確認します
   （manifest に登録のない API は 403）。Cookie が不正・期限切れなら 401。
4. authenticated で session Cookie なし: 401（RAG / NL2SQL と同じ。header の自己申告は使わない）。

その後、router の判定（`require_viewer` などのロール、エージェントの対象範囲）が同じ利用者で動きます。
利用者（Cookie のセッションの利用者か、local のローカル利用者）から `ActorPolicy(roles, agent_ids)` を作り、利用者がいなければ何も許可しません。

## 3. 権限カタログ

### capability（従来の 5 ロールに対応）

グループは NL2SQL / RAG と同じ「参照権限 / 実行権限 / 管理権限」で、権限管理ではナビのメニュー権限の後ろに並びます（#791）。

| グループ | capability | 名前（権限管理） | 従来のロール | 内容 | 暗黙に含むメニュー |
|---|---|---|---|---|---|
| 参照権限 | `agent.runs.view` | 実行履歴の参照 | viewer | 利用できる範囲の Run・イベント・成果物の閲覧。「実行履歴」（`menu.history`）が含む | （なし） |
| 参照権限 | `agent.audit.view` | 実行の監査記録の参照 | auditor | 実行履歴の詳細の「監査ログ」（ツールの判断・権限・承認と内部の記録）・trace event（閲覧を含む）。画面を開くには「実行履歴」を付ける | （なし） |
| 実行権限 | `agent.runs.operate` | 業務 Agent の実行 | operator | Run の作成・取消・再開・再実行（閲覧を含む）。「チャット」（`menu.chat`）が含む | （なし） |
| 実行権限 | `agent.approvals.decide` | 承認の判断 | approver | 自分の Run の承認・却下（閲覧を含む。ほかの利用者の Run の承認は system_admin だけ。#1889・#1928） | 承認 |
| 管理権限 | `agent.agents.build` | 自分の業務 Agent の作成 | （なし） | 自分の業務 Agent（個人の業務 Agent）の作成・編集・下書きで実行・評価・公開・削除と、共有の申請（#2523）。ほかの業務 Agent・スキル・設定は変えられない。持ち主の判定は router | 業務 Agent・品質評価（と、業務 Agent の実行） |
| 管理権限 | `agent.admin` | Agent 管理 | admin | 業務 Agent・スキル・運用設定の変更とすべての操作（システム設定のメニューも暗黙に含む）。対象範囲の制限なし | 「AI 活用」・権限管理・安全チェック・ユーザー管理・ロール管理以外のすべてのメニュー（API キーは含む。`permissions.py` の `_ADMIN_MENUS`） |

### メニュー権限（`agent/frontend` のナビと同じ並び）

グループ・名前・並びはサイドナビと同じです（#567。上に一般の利用者の画面、下に管理者の画面。#791。カタログ `PERMISSION_CATALOG` とナビの一致は `tests/test_permission_catalog_nav.py` が確かめる）。

| グループ | コード |
|---|---|
| AI 活用 | 3 製品で共通（下の節。#7350）。Agent の画面は `menu.chat`（チャット。`agent.runs.operate` を含む。#768）/ `menu.question_templates`（質問テンプレート。`menu.chat` が含む。「個人」の見え方は 3 製品共通の規則。#7273）/ `menu.history`（実行履歴。`agent.runs.view` を含む） |
| Agent 構築 | `menu.agents`（業務 Agent）/ `menu.skills`（スキル）/ `menu.automations`（自動実行。#784） |
| 改善・運用 | `menu.approvals`（承認。画面はナビに出さず URL `/approvals` で開く。#5834） / `menu.evaluation`（品質評価。#776。評価の Run は始めた利用者の Run なので、業務 Agent の対象範囲も確かめる。下書きの評価は下書きの実行と同じく `agent.admin` だけで、それ以外の利用者の既定は公開中の版。#2522） / `menu.feedback`（フィードバック。#774。集計は Run の一覧と同じく利用できる業務 Agent の Run だけ。チャットの回答の評価は `agent.runs.operate` を持つ会話の本人が付け、管理者の評価（`PUT /api/runs/{id}/admin-review`）は `agent.admin` がだれの回答にも本人の評価とは別に付ける） / `menu.usage`（利用状況。#772。集計は Run の一覧と同じく利用できる業務 Agent の Run だけ）|
| セキュリティ設定 | `menu.security_permissions`（権限管理）/ `menu.settings_guardrail`（安全チェック。3 製品で共通の設定。#5062） |
| ユーザーとロール（3 製品共通） | `menu.security_users`（ユーザー管理）/ `menu.security_roles`（ロール管理）/ `menu.security_api_keys`（API キー。全員の API キーの一覧と削除。#1874） |
| 運用設定 | `menu.settings_system_tables`（システムテーブル）/ `menu.audit_logs`（監査ログ。3 製品で共通。#7231。ツールの実行は「AI の実行」に 1 回 1 行で残し、引数・結果・エラーの本文は残さない。#7232）/ `menu.settings_trace_recording`（軌跡の記録）/ `menu.settings_chat_attachments`（チャットの添付。#2517・#2546）/ `menu.settings_answer_notice`（回答の注意書き。#2405・#2449・#2546）/ `menu.runtimes`（実行環境）/ `menu.settings_external_mcp`（外部接続。MCP と A2A の接続。#757・#5932。画面の名前を変えても権限コードは変えない） |
| システム設定（3 製品共通） | `menu.settings_oci` / `menu.settings_upload_storage` / `menu.settings_model` / `menu.settings_database` / `menu.settings_appearance` |

権限コードは保存値なので、ナビの名前・グループを変えてもコードは変えません（#791 で「Control Plane」グループを分けたときも同じ）。

画面の表示にはメニュー権限、実データの閲覧・操作には capability が必要です。「チャット」と「実行履歴」は、
画面に要る capability を暗黙に含みます。逆に、`agent.*` の capability は「AI 活用」を含みません（下の節）。それ以外の capability は
関連メニューを暗黙に含むため、capability だけを付けたロールでも画面を開けます。

ダッシュボード（`menu.dashboard`・グループ「概要」）は廃止しました（#262）。`/` は画面を持たず、ナビの並び順で最初に開ける画面へ移します
（未知の URL・ログイン後はチャットを開ければチャット。#791）。既存ロールに残る `menu.dashboard` はシステムテーブルの作成・更新（migration）が削除します（§8）。
削除前でも、カタログにないコードは実効権限・権限管理の表示から除かれ、権限管理で保存すると消えます。

### 「AI 活用」の権限（3 製品で共通。#7350・[D-7348](../../docs/decisions/D-7348-ai-use-one-set.md)）

- カタログは `pr_system_settings.auth.ai_use`、付与は共通の表 `PLATFORM_ROLE_AI_USE_PERMISSIONS`。どの製品の権限管理で保存しても 3 製品に効く。
- 画面の権限のほかに「チャットの共有」（`ai_use.chat.share`。[D-7303](../../docs/decisions/D-7303-share-chat-with-selected-people.md)）と「共通の質問テンプレートの管理」（`ai_use.question_templates.manage`。#7273）がある。
- **`agent.*` の権限（`agent.admin` を含む）から「AI 活用」の権限を含めない。** 含めると、Agent だけの管理者が、自分がほかの製品で持たない権限をロールに付けられる。
- 製品の表 `AGENT_ROLE_PERMISSIONS` に残る前のコード（`menu.runs`・`agent.chat.share` など）は読まない。そのロールを次に保存したときに消える。

### manifest（抜粋。正本は `backend/app/security/permissions.py`）

API は `(method, route template)` ごとに登録し、登録のない API は拒否します（前方一致では割り当てない。
共通のユーザー管理・ロール管理の API も同じ。#503）。

| API | 必要な権限（いずれか） | router の追加の判定 |
|---|---|---|
| `GET /run-history`（3 製品で共通の一覧。#7353） | `menu.history` | system_admin 以外は、自分が実行した Run と、自分の会話の Run だけ（§4.1）。業務 Agent の対象範囲は一覧では絞らず、詳細で判定する |
| `GET /approvals`・`GET /approvals/{id}`（#1897） | `menu.history` / `menu.approvals` | viewer 以上・対象範囲で絞る・system_admin 以外は自分の Run の承認だけ（§4.1。範囲外・ほかの利用者・無い承認の詳細は 404） |
| `POST /agents/draft-suggestion`（#2519。業務の説明から下書きを提案。保存しない） | `agent.admin` / `agent.agents.build` | 候補は有効なスキルと、編集者が使えるプロファイル（データの範囲の候補と同じく編集者のサービストークンで取得）。候補に無い ID・形の正しくない出力の項目はコードで外す |
| `POST /agents`・`PATCH`・`DELETE /agents/{id}`・`POST /agents/{id}/publish`・`POST /agents/{id}/versions/{version}/restore`（#770・#2523） | `agent.admin` / `agent.agents.build` | `agent.agents.build` だけの利用者は自分の個人の業務 Agent だけ（ほかは 403、見えない Agent は 404）。作った Agent の持ち主は作った人（Agent 管理が作れば組織の業務 Agent）。下書きで実行（`POST /runs` の `draft=true`）と下書きの評価、下書きの会話の一覧（`GET /threads?draft=true`。編集画面の「試す」。#2515）も Agent 管理と持ち主だけ。会話は始めた Run の種類（下書き / 公開中の版）に固定し、種類をまたぐ続きは 409。`DELETE` は、有効な自動実行か終わっていない Run があれば 409（自動実行の名前は Agent 管理にだけ返す。#7699） |
| `POST /agents/{id}/share-request`（#2523） | `agent.admin` / `agent.agents.build` | 持ち主だけ。公開した個人の業務 Agent の共有を、今の公開中の版で申請する |
| `POST /agents/{id}/share-request/approve`・`reject`（#2523） | `agent.admin` | 画面で読んだ版（`share_etag`）を `If-Match` で求める（無ければ 428、違えば 409）。承認は申請した版が今の公開中の版のときだけ。承認で組織の業務 Agent（持ち主なし）になる。却下は理由（必須）を持ち主に返す。承認前の個人の Agent はロールに割り当てられない（`PUT /security/roles/{id}/access` が 409） |
| `GET /runs/{id}`・`/artifacts*`（成果物のファイルの `/artifacts/{artifact_id}/download` を含む。#5837）・`/figure-url`・`/audit` | `menu.chat` / `menu.history` / `menu.approvals` / `agent.agents.build` / `agent.admin`（あとの 2 つは業務 Agent の「試す」用。#7350）（`/audit` は `menu.history` / `menu.approvals` / `agent.audit.view`） | viewer 以上（監査は auditor）・ほかの利用者の Run は 404（§4.1。自分の会話の Run は読める）・範囲外は 403（削除した業務 Agent の自分の会話は読める。§4.1） |
| `GET /mcp?file=…`（MCP の応答の `files[].download_url`。#6484・#6486） | なし（公開の操作。Cookie・API キーなし） | ID の記録・期限に加えて、発行した API キーが今も有効で、キーの持ち主が今も `agent.runs.view` / `agent.runs.operate` / `agent.admin` のどれかを持ち、Run を読めて業務 Agent がキーの範囲の中、成果物がその Run の渡せるファイルのときだけ返す（ほかは 404、期限を過ぎた記録は 410、キーの回数の上限は 429。[mcp.md](./agents/mcp.md)） |
| `GET /runs/{id}/events`（SSE） | `menu.history` / `menu.approvals` / `agent.audit.view` | viewer 以上・ほかの利用者の Run は 404・範囲外は 403 |
| `GET /runs/{id}/trace`（チャットと実行の詳細の処理の経過。共通の span の表の snapshot。#1359・#3226） | `menu.chat` / `menu.history` / `menu.approvals` / `agent.agents.build` / `agent.admin`（あとの 2 つは業務 Agent の「試す」用。#7350） | viewer 以上・ほかの利用者の Run は 404・範囲外は 403。span は Run を実行した利用者の span だけ（system_admin は同じ trace の全員の span） |
| `POST /runs`・`/runs/{id}/cancel`・`resume`・`replay`・`/runs/{id}/confirmations/{id}`・`PUT /runs/{id}/feedback` | `agent.runs.operate` / `agent.admin` | operator・ほかの利用者の Run・会話は 404（system_admin は全員。§4.1）・範囲外は 403・新しい Run は操作した利用者の Run |
| `GET /threads`・`GET`・`PATCH`・`DELETE /threads/{thread_id}`・`POST /threads/{thread_id}/branch`（チャットの会話。#768・#7236） | `menu.chat` / `agent.agents.build` / `agent.admin`（あとの 2 つは業務 Agent の「試す」用。#7350） | 会話の持ち主の会話だけ（別の利用者の会話は 404）。system_admin は全員の会話（利用者の表示名・送った人の表示名つき。§4.1）・範囲外の Agent の会話は出さない（削除した業務 Agent の自分の会話は、一覧に出さず、詳細・書き出し・削除だけできる。§4.1） |
| `POST /threads/search`（会話の検索。#7301） | `menu.chat` / `agent.agents.build` / `agent.admin`（あとの 2 つは業務 Agent の「試す」用。#7350） | 本人の会話だけ（system_admin も）。範囲外の Agent の会話は出さない。`draft=true`（下書きを試した会話）は一覧と同じく、Agent 管理か、自分の業務 Agent の作成の権限がある利用者だけ。検索語は監査ログに残さない |
| `GET /chat-shares/{conversation_id}*`・`POST …/users`・`…/refresh`・`DELETE …/users/{user_uuid}`（会話の共有。#7303） | `ai_use.chat.share` | 会話の持ち主の会話だけ（ほかの利用者の会話は 404、system_admin でも 403） |
| `GET /shared-chats`・`/shared-chats/{conversation_id}`・`…/runs/{run_id}/source-preview`（共有された会話。#7303） | `menu.chat` | 選ばれた人だけ（ほかは 404）。見る人の権限で見えない根拠は除き、ツールの結果・経過・成果物のファイルは返さない |
| `POST /approvals/{id}/decision` | `agent.approvals.decide` / `agent.admin` | approver・自分が実行した Run の承認だけ（ほかの利用者の Run は、自分の会話の Run でも 404。system_admin は全員。§4.1）・範囲外は 403・決定者は利用者 |
| `GET /agents` | `menu.agents` / `menu.history` / `menu.chat` / `menu.automations` / `menu.evaluation` / `menu.feedback` | 利用できるエージェントだけ。応答は要約（名前・説明・モデル・スキルの ID・状態）で、編集できない業務 Agent は公開中の版の内容（公開した版が無ければ名前だけ） |
| `GET /agents/{id}` | `agent.admin` / `agent.agents.build` | 詳細（指示・下書き・版の履歴）。編集できる人だけ（`agent.agents.build` だけの利用者は自分の個人の業務 Agent。ほかは 403、見えない Agent は 404） |
| `GET /agents/{id}/skill-updates`（#1867） | `menu.skills` / `menu.agents` | 利用できるエージェントだけ（ほかは 404）。権限は `GET /skills` と同じ |
| `GET /runtime/status` | `menu.runtimes` / `menu.agents` | 組み込み Runtime の状態（API key は出さない） |
| 業務 Agent・スキル・Agent 固有の設定（MCP 接続）の変更 | `agent.admin` | admin |
| システム設定（OCI 認証・アップロード保存先・モデル・データベース）の保存・接続テスト・ADB 操作 | 各メニュー（`menu.settings_oci` / `menu.settings_upload_storage` / `menu.settings_model` / `menu.settings_database`。RAG / NL2SQL と同じ割り当て） | 同じメニュー権限（`require_system_settings_write`） |
| 運用設定の製品ごとの設定（`GET`・`PUT /settings/trace-recording`・`/settings/chat-attachments`・`/settings/answer-notice`）と安全チェック（`GET`・`PATCH /settings/guardrail`） | それぞれのメニュー（`menu.settings_trace_recording` / `menu.settings_chat_attachments` / `menu.settings_answer_notice` / `menu.settings_guardrail`） | — |
| 全員の API キーの一覧・削除（`GET /security/api-keys`・`DELETE /security/api-keys/{key_id}`） | `menu.security_api_keys` | — |
| 設定の GET（MCP 接続（Skill の画面からも読む）・ツールの取得、システム設定） | 各メニュー（MCP 接続は `menu.settings_external_mcp`。`menu.settings_external_rag` / `menu.settings_external_nl2sql` は #757 で廃止し、migration 004 が既存ロールから消す） | — |
| `GET /tools` | `agent.admin` | — |
| `GET /observability/status`・`GET /settings/trace-policy` | `agent.audit.view` / `agent.admin`（画面からは使わない。運用スクリプトの確認用） | — |
| ナビに出さない設定（ツール権限） | `agent.admin` | — |
| ユーザー管理（`GET`・`POST /security/users`、`GET`・`PATCH`・`DELETE /security/users/{user_uuid}`、`POST /security/users/{user_uuid}/disable`・`enable`・`reset-password`・`unlock`） | `menu.security_users` | 共通の昇格防止 |
| ロールの参照（`GET /security/roles`・`GET /security/roles/{role_id}`） | `menu.security_users` / `menu.security_roles` / `menu.security_permissions` | — |
| ロールの変更（`POST /security/roles`、`PATCH`・`DELETE /security/roles/{role_id}`、`POST /security/roles/{role_id}/archive`・`restore`） | `menu.security_roles` | — |
| `GET /security/permissions`・`/security/access-targets/agents`、`PUT /security/roles/{id}/access` | `menu.security_permissions` | 昇格防止 |

## 4. 対象範囲（エージェント）

- ロールにエージェント ID を割り当てます。利用者の範囲は、有効なロールの割り当ての和集合です（割り当てがなければ何も見えない）。
- SYSTEM_ADMIN・構成管理者・`agent.admin` を持つ利用者は制限なし。`agent.admin` を含むロールの対象リストは保存時に空へ正規化します。
- エージェントを削除すると、全ロールの割り当て（`AGENT_ROLE_AGENTS`）からも外します。後始末に失敗して残った ID は、
  権限管理の保存で黙って外します（新しく足す未知の ID だけ 400。#750）。
- 検索・回答プロファイルは Agent の対象範囲にしません（#750）。RAG のツールは Run の利用者を `sub` にしたサービストークンで呼ぶため、
  検索・回答プロファイルの判定は RAG の権限管理（`RAG_ROLE_SEARCH_ANSWER_PROFILES`）がそのまま行います。旧版の `AGENT_ROLE_SEARCH_ANSWER_PROFILES` は使いません
  （テーブルの削除はシステムテーブルの Issue #751）。
- 対象範囲が制限された利用者の `GET /observability/events` は、範囲内の Run の event だけを返します。

### 4.1 「AI 活用」の Run・会話の見え方（#1889・#1954・#3244）

3 製品共通の規則（[backend-standard.md](../../platform/docs/backend-standard.md)「「AI 活用」の下の機能のデータの見え方」）:
**system_admin は全員のデータ、それ以外の利用者は自分のデータだけ**。判定は `pr_system_settings.auth.visibility`。

- Run の持ち主は Run を実行した利用者（actor。`RunState.created_by_user_uuid`）。自動実行の Run は実行する利用者（`run_as_user_uuid`）、品質評価の Run は評価を始めた利用者。持ち主の無い古い Run は system_admin だけが見られる。
- 会話の持ち主は会話を始めた利用者（`RunState.thread_owner_user_uuid`。記録の無い既存の Run は会話の最初の Run の `created_by_user_uuid`）。#3244 より前に system_admin が続けた往復があっても、会話の持ち主は変わらない。
- 「AI 活用」の API（実行履歴の `GET /run-history`、Run の詳細・監査・成果物・図の URL・イベント・処理の段階、取消・再開・再実行・回答前の確認への回答・評価、チャットの会話）は、自分が実行した Run・自分の会話の Run か system_admin だけ（system_admin が他の利用者のデータにできる操作は下の「system_admin の操作」）。ほかの利用者の Run は 404 で、存在を漏らさない。対象範囲（業務 Agent）の判定はその上に重ねてかかる（自分の Run でも範囲外は 403）。
- **削除した業務 Agent の会話（[D-7699](./decisions/D-7699-deleted-agent-own-conversations.md)）**: 業務 Agent を削除すると誰の対象範囲からも外れるが、持ち主本人は自分の会話・Run を読む・書き出す・消すことができる（`_require_agent_readable`）。続きの質問・名前の変更・分岐の選択・評価・再実行は 403 のまま（`_operable_run`・`_require_agent_access`）。残っている業務 Agent の範囲から外れた利用者は、自分の会話でも 403。共有された人は、削除した業務 Agent の会話を開けない（D-7303）。
- `agent.admin`（Agent 管理）・`agent.audit.view`・`agent.approvals.decide` は、「AI 活用」の画面で全員を見る理由にしない。
- **実行履歴（#1954。3 製品で同じ規則）**: 行は実行した人と会話の持ち主の両方に出る（system_admin は全件）。一般の利用者には、自分が実行した Run と、自分の会話で他の人（system_admin）が実行した Run だけ（判定は `can_access_run` と同じ範囲。一覧は 3 製品で共有する表を platform の `run_history` が絞り、詳細は router の `_run_visible_to` で判定する。#7353）。
  - API（`GET /runs/{id}`・会話の Run）: `executed_by_me`・`executor_display_name`（実行した人の表示名。見る人を問わず返す。引けなければ空）・`can_decide`（待ちの操作をできるか）。`owned_by_me`・`conversation_owner_display_name`（会話の無い Run は null）も返す（`RunViewer` / `RunView`。保存はしない）。
  - 絞り込み `GET /run-history?executor=all|mine|others`（既定 `all`。`total` も同じ条件、`unfiltered_total` は見られる全件）。
  - 画面: 「実行者」の列、実行した人が自分でない行の目標の下に「〈名前〉 が実行」、ツールバーに「実行者で絞り込み」（すべて / 自分が実行 / 他の人が実行。作業状態 `listFilter.runsExecutor`）、詳細に「実行者」「会話の持ち主」。
  - 利用量・API キーの上限・監査は実行した人（`created_by_user_uuid`）に数える。
- **承認（ユーザーの指示による設計の変更）**: 承認の権限（`agent.approvals.decide`）を持つ利用者は、自分が実行した Run の承認だけを見て判断する。以前は、業務 Agent の範囲のほかの利用者の Run も判断できた。ほかの利用者の Run の承認は system_admin だけが判断する。承認したツールは Run の利用者の権限（サービストークンの `sub`）で実行するため、自分の会話でも system_admin が実行した Run の承認は判断しない（一覧・詳細・決定は 404。画面は判断のボタンを出さない）。#3244 より前に system_admin が他の利用者の会話で始めた Run の承認は、system_admin の承認の一覧に出る（#1954）。
- **持ち主の側の待ち（#1954。#3244 より前のデータ）**: 再開・Agent 自身の確認への回答も承認と同じく実行した人と system_admin だけ（`can_decide=false`）。持ち主のチャット・実行の詳細は、system_admin が実行して承認・確認の待ちで止まった Run に「システム管理者（〈名前〉）の承認・回答を待っています」（info の Banner）を出し、操作のボタンは出さない（実行履歴の行メニューも承認・却下・再開を出さない）。チャットの「自分で質問し直す」は、その Run を止め（取消は持ち主もできる）、同じ質問を同じ会話で送る。新しい Run は持ち主の権限（`created_by_user_uuid`・業務 Agent の範囲・サービストークンの `sub`）で動く。持ち主の「再実行」（`POST /runs/{id}/replay`）も操作した持ち主の権限で、新しい会話の Run を作る。
- **system_admin の操作（ユーザーの指示による設計の変更。#3244。#1928 の「本人と同じすべての操作」を置き換えた）**: system_admin が他の利用者の会話・Run にできるのは、閲覧と運用の操作だけ。
  - 閲覧: 会話の一覧・詳細、Run の詳細・処理の経過（`GET /runs/{id}/trace`）・成果物・イベント、実行履歴。
  - 運用の操作（今どおり）: 取消（`POST /runs/{id}/cancel`。イベントの `cancelled_by`）、会話の削除（`DELETE /threads/{id}`）、承認の判断（`POST /approvals/{id}/decision`。`decided_by`）と再開（`POST /runs/{id}/resume`。ログ `agent_run_resume_requested` の `requested_by`）、回答前の確認をやめる（`POST /runs/{id}/confirmations/{cid}` の `action=cancel`）。承認・再開の続きは Run を実行した人の権限で動く（`_run_approvable_by`。実行した人と system_admin）。
  - 再実行（`POST /runs/{id}/replay`）は会話を引き継がず、操作した system_admin 自身の新しい会話の Run を作る（持ち主の会話には足さない）ので、今どおりできる。
  - **内容を足す操作は持ち主だけ**（403。`can_add_user_content`・`OTHERS_CONTENT_FORBIDDEN_MESSAGE`）: 続きの質問（`POST /runs` の `thread_id`。router の `_may_continue_thread`）、回答前の確認への答え・確認せずに回答（`POST /runs/{id}/confirmations/{cid}` の `answer` / `skip`）、評価（`PUT /runs/{id}/feedback`）、会話の名前の変更（`PATCH /threads/{id}`）、表示する分岐の選択（`POST /threads/{id}/branch`。#7236）。Run の持ち主は会話の持ち主（会話の無い Run は実行した人。`_run_content_addable_by`）。system_admin の権限・業務 Agent の範囲・サービストークンの `sub` で作った回答・ツールの出力が持ち主の会話に入り、持ち主が権限の外の内容を見るのを防ぐ。調べ直すときは system_admin が自分の会話で質問する。
  - 既存のデータ: #3244 より前に system_admin が持ち主の会話で続けた往復は消さない。会話の詳細は持ち主以外が送った往復に送った人の表示名（`ThreadData.sender_display_names`。Run の ID → 表示名）を返し、画面は質問の吹き出しの上に「〈名前〉 が送信」を出す（共有 UI の `ChatTurn` の `questionSender`）。持ち主はその往復も評価できる（自分の会話の内容）。
  - 画面: system_admin が他の利用者の会話（`ThreadData.owned=false`）を開くと、入力欄の代わりに閲覧だけの案内（3 製品共通の `ChatReadOnlyNotice`。info の Banner「他の利用者の会話です（閲覧のみ）」。文は `OTHERS_CONTENT_FORBIDDEN_MESSAGE` と同じ）を出し、回答の作成中・承認待ちなら案内の中に「停止」を置く。回答前の確認のカード・確認の取り消しの操作・評価・「自分で質問し直す」は出さない。承認の判断のボタンと会話の削除は出す。#1954 の送る前の案内（「この会話の持ち主にも…」）は外した。会話の履歴の行の「名前の変更」は出さない（共有 UI の `useChatHistoryActions` の `canRename`。削除は出す）。
  - 会話の添付（`/api/chat-attachments`。platform の共通の API）: 会話の添付の一覧とプレビューは閲覧なので返し、会話への添付（`POST` の `conversation_id`）は内容を足す操作なので 403（持ち主の分からない会話も 403）。
  - 外部の MCP（API キー）も同じ: キーの持ち主が system_admin なら他の利用者の Run を読め（`agent_get_run`・`agent_get_run_observation`）、止められる（`agent_cancel_run`。運用の操作。#3240）が、会話の続き（`agent_chat` の `thread_id`）と確認への答え（`agent_answer_confirmation`）は 403 の `OTHERS_CONTENT_FORBIDDEN`。キーの業務 Agent の範囲（`resource_scopes["agent"]`）と回数の上限はそのままかかる。
- チャット: 一般の利用者は自分の会話だけを見て続ける（他人の会話の詳細・送信・操作は 404）。system_admin の会話の一覧は利用者の表示名・`owned` を返す。
- 規則の外（「改善・運用」）: フィードバック（`GET /feedback*`・管理者の評価 `PUT /runs/{id}/admin-review`）・品質評価のケースへの追加（`GET /runs/{id}/evaluation-case`）・利用状況・trace event（`GET /observability/events`）は、従来どおり権限と業務 Agent の範囲で判定する。

### 4.2 保存した根拠の再表示（#3252）

Run は RAG から受け取った根拠（ツールの結果・`tool.completed` のイベント・成果物「検索の根拠」「回答の根拠」）を保存している。出すたびに、**画面を見ている利用者の今の権限**で確かめ直す（OWASP API1: 物を読むたびにその時点の権限で認可する。権限を外したら次に読むときから効く）。

- 対象の入口: `GET /runs/{id}`・`GET /threads/{id}`（会話の各 Run）・`GET /runs/{id}/events`（`follow` の無い保存したイベント）・`GET /runs/{id}/artifacts`・`/artifacts/{artifact_id}`・MCP の `agent_get_run`（`sources`）・`agent_get_run_observation`（`evidence`・`tool_calls[].evidence_count`。Run の状態・呼ばれた時期に関わらず毎回）。実行中の購読（`events?follow=true`）と、実行の直後の応答（`agent_chat`）は、見る人が今実行した結果なので確かめない。
- 確かめ方: Agent の backend が組み込みの接続 `rag` の内部のツール `rag_readable_documents`（`tools/list` に出さない。モデルには渡らない）を、`sub` = 見る人・claim `purpose=evidence_access` のサービストークンで呼び、根拠の文書のうち今見られる文書を受け取る（図・原文の URL と同じく Run の利用者の権限を借りない。system_admin が見るときは system_admin の権限）。根拠の無い Run と、見えない Run（404）では RAG を呼ばない。仕組みは `features/agent/evidence_access.py`。
- 見られない文書の根拠は、抜粋・場所・文書名・参考情報の原文（`references` の `quote`）を出さず、応答の `withheld_evidence_count`（`RunViewer`。MCP の `agent_get_run` / `agent_get_run_observation` は出力の `withheld_evidence_count`）に数だけを返す。画面は回答の根拠の折りたたみに「権限の無い根拠 N 件」（共有 UI の `EvidenceWithheldNote`。RAG と同じ）を出す。見られない文書 1 つを読んだツールの結果（`rag_read_source` など）は `{"evidence_withheld": true}` にする。保存した Run は変えない（応答の写しだけ）。
- 確かめられないとき（`rag` の接続が無い・サービストークンでない・RAG の失敗）は、RAG の根拠をすべて見られないものとして扱う（fail closed。ログ `agent_evidence_access_check_failed`）。会話の添付の根拠（`attachment:`）は RAG の文書ではないので確かめない。
- **既知の限界**: 回答の本文は保存した文のまま出す（その資料から作った文で、本文から該当の部分は消せない）。
- 入口 × 主体 × 範囲の行列は `tests/test_evidence_read_authz.py`（RAG は `rag/backend/tests/test_evidence_read_authz.py`）。

## 5. 権限昇格の防止

- `PUT /security/roles/{id}/access`: SYSTEM_ADMIN 以外は、自分が持たない権限・自分の範囲外のエージェントを
  ロールに足すと 403。新しく足す存在しないエージェント ID・未登録の権限コードは 400。組み込み / アーカイブ済みのロールは 409。
- ユーザーへのロールの割り当て・ロールの復元は、ロールの権限と対象範囲が操作者に収まる場合だけ（共通の判定と、他製品の権限テーブルの判定）。

## 6. Run のイベントの配信と承認の決定者

- Run のイベントの push は SSE（`GET /runs/{id}/events`）だけで、取消・再開・承認の判断は REST の API です。WebSocket は持ちません（#2260）。
  どちらも `/api` の HTTP の認可（Cookie のセッション・更新系の CSRF・manifest）を通ります。
- 承認の決定者（`decided_by`）は利用者の `login_user_id` です（HTTP の body の値は使わない。local は `local`）。
- 承認の「承認して今後は自動で実行」（`POST /api/approvals/{approval_id}/decision` の `always_allow=true`。#1832）はツール権限を変えるので、`agent.approvals.decide` に加えて `agent.admin` が要る（ない利用者は 403 で、承認もしない）。ツールのポリシーは全業務 Agent・全利用者に効く。Run のイベントとログ `agent_tool_policy_always_allow` に残す。
- MCP 接続の「ツールの注釈（readOnlyHint）を信頼する」（`trust_tool_annotations`。#1832・#1875）は、外部の接続では既定でオフです（新しい接続も、値を保存していない既存の接続も）。MCP の仕様どおり、信頼しないサーバーの注釈は untrusted として扱い、`readOnlyHint=true` のツールも承認を求めます（ツール権限で個別に指定しない限り）。オンにすると読み取り専用と申告したツールが承認なしで動くので、変えられるのは `agent.admin` だけで、画面は確認のダイアログでその注意を示します。標準の接続（RAG / NL2SQL）は常に信頼します（API でオフにすると 400）。

## 7. 画面以外からの呼出し

- 外部 Runtime からの呼出し（Binding の MCP）は #754 で削除しました（実行は組み込み Runtime）。
- 外部の MCP クライアント → Agent（#1874）: `POST /api/mcp` を共通の API キー（`Authorization: Bearer prak_…`。
  表 `PLATFORM_API_KEYS`、使える製品に `agent`）で呼びます。キーを発行した利用者として、画面と同じ capability
  （`agent_list` / `agent_get_run` / `agent_get_run_observation` は `agent.runs.view` / `agent.runs.operate` / `agent.admin`、`agent_chat` /
  `agent_answer_confirmation` / `agent_cancel_run` は `agent.runs.operate` / `agent.admin`）と対象範囲（使える業務 Agent）で判定し、キーに
  業務 Agent の範囲（`resource_scopes["agent"]`）があればさらに絞ります（範囲の外は 403 の `AGENT_OUT_OF_KEY_SCOPE`）。
  Run と会話は画面と同じ規則（§4.1）で、自分が実行した Run・自分の会話だけを読み、続け、答えられます（他人の Run は
  `RUN_NOT_FOUND`、他人の会話は `THREAD_NOT_FOUND`）。キーの持ち主が system_admin なら全員の Run を読めますが、他の利用者の
  会話の続きと確認への答えは 403 の `OTHERS_CONTENT_FORBIDDEN` です（#3244。キーの業務 Agent の範囲はそのまま）。MCP の Run は承認の要るツールを呼びません。
  キーの発行・一覧・削除は `/api/account/api-keys*`（ログインだけ）、全員のキーは `/api/security/api-keys*`（`menu.security_api_keys`。`agent.admin` が暗黙に含む）。
  Agent 独自の旧 API キー（`/api/settings/api-keys`・`menu.settings_api_keys`・`AGENT_CONTROL_PLANE_ITEMS` の kind
  `api_key`）は #1809 で削除し、使いません（migration `20261014_011_remove_agent_mcp_api_keys`）。
- Control Plane → RAG / NL2SQL: 呼び先の `POST /api/mcp` を、Run の利用者を `sub` にした短命のサービストークンで呼びます
  （[agent-mcp-design.md §4.1](./agent-mcp-design.md#41-mcp-接続rag--nl2sql--外部-mcp233--757)）。
- 旧版の `AGENT_RBAC_*`（`X-Agent-Roles` などの header・HMAC 署名 header・JWT bearer・外部 policy URL・
  `AGENT_RBAC_ACTOR_POLICIES_JSON`）は #750 で削除しました。設定が `.env` に残っていても読みません。

## 8. 既存環境の更新手順（#215）

配備済みの環境は 1 台の Compute に 3 製品をセットで置き、Nginx の site は `platform/deploy/suite-nginx.sh` が書く 1 つだけです（製品ごとの
Nginx の site と Basic 認証は持たない。#1316。[docs/agents/deploy.md](../../docs/agents/deploy.md)）。ログインは共通認証だけです。

1. 共通 `.env`（`platform/.env`）に `PLATFORM_ADMIN_LOGIN_USER_ID=system_admin` と `PLATFORM_ADMIN_LOGIN_USER_PASSWORD`
   （12〜30 文字、大文字・小文字・数字を含み、`admin` と `"` を含まない）、`PLATFORM_AUTH_MODE=authenticated`、
   `PLATFORM_AUTH_COOKIE_SECURE=true` があることを確認する（RAG / NL2SQL と共通。Resource Manager の stack が書く。
   `agent/backend/.env` には書かない）。
2. 再配備する: Compute の repo の直下で `sudo -n ./platform/deploy/suite-update.sh`。再配備の中で Agent の `init_script.sh` がシステムテーブルの
   作成・更新（`uv run python -m app.cli.agent_system_schema --initialize`。冪等）を行い、サービスの再起動と確認まで進む。開発の環境は
   `cd agent/backend && uv run python -m app.cli.agent_system_schema --initialize`（画面の 運用設定 > システムテーブル でもよい）の後、
   backend（と dispatcher）の `uv run` を起動し直す。
3. **データを消す migration は自動では承認しない。** 未承認のあいだ、再配備の最後の確認は `check: agent schema NG` で、画面は
   「システムテーブルの作成・更新が必要です」の案内になり、設定のページ以外は開けない（再配備に続けて承認する）。
   「運用設定 > システムテーブル」で内容を確認して承認する（CLI は `--allow-destructive`）。正本は
   `agent/backend/app/system_schema.py` の `MIGRATIONS` のうち `destructive_note` を持つ migration で、未適用の分が
   「運用設定 > システムテーブル」に説明つきで出る（初期化していない DB には出ない。実行しないため）。今ある 3 つ:
   - migration 003（`20261002_003_retire_role_business_views`）: 権限管理でロールに割り当てていた業務ビューの表
     （`AGENT_ROLE_BUSINESS_VIEWS`。#750 から使っていない）を消す。割り当てを控えるなら、承認の前に表を書き出す。
   - migration 010（#1803）: 導入済みのプラグイン（`AGENT_CONTROL_PLANE_ITEMS` の `ITEM_KIND = 'plugin'`）とメニュー権限 `menu.plugins` を消す。
     プラグインが配っていたスキル・MCP 接続を使い続けるなら、先にスキル（`AGENT_SKILLS_DIR` か画面）と MCP 接続として登録し直す。
   - migration 021（#6057）: 資料を選び直して回答し直した版の状態（`AGENT_ANSWER_REVIEWS`）を消す。資料を選んだ質問は同じ会話の
     新しい実行として送り直すので、この表は読まれない。以前の回答し直した版（回答 2 以降）は画面に出なくなり、実行・評価・
     フィードバックの集計は残る。版の内容が要るなら、承認の前に表を書き出す。

   Agent の台帳（`AGENT_SCHEMA_MIGRATIONS`）に記録の無い schema に、廃止した表と同じ名前の表が残るときも、その削除は同じ承認で
   止まる（`RETIRED_TABLES_APPROVAL`。#1648。Agent が作った表か確かめられないため。別のアプリケーションや旧版の表なら、Agent を
   専用の schema に配備する）。台帳に記録がある schema では、廃止した表は承認なしに消す。
4. 廃止した権限コード（`permissions.py` の `RETIRED_PERMISSION_CODES`。`menu.dashboard`〔#262〕など）は、手順 2 のシステムテーブルの
   作成・更新が既存ロールから消す（何度実行してもよい）。消す前でも、カタログにないコードは実効権限・権限管理の表示から除かれる。
5. `system_admin` でログインし、ロール管理でロールを作り、権限管理で Agent の権限・エージェントを割り当て、ユーザーに付ける。
   検索・回答プロファイルは RAG の権限管理で割り当てる（§4）。`backend/.env` に残る `AGENT_RBAC_*` は読まれないので削除してよい（§7）。

#215〜#1798 の時点の手順（製品ごとの Nginx の site の Basic 認証の削除・`menu.dashboard` の削除の出力・プラグインの配布元の migration 008）は
保管した（今の手順ではない。保管した文書は [README.md](./README.md) の「保管した文書」からたどる）。

## 9. 既知の制約

- 範囲が制限された利用者の `GET /observability/events` は、件数上限（limit）を適用した後に範囲で絞ります。
- local の Run は Run の利用者が `00000000-0000-0000-0000-000000000000`（ローカル利用者）です。authenticated の RAG / NL2SQL を呼ぶと、
  その利用者は呼び先に存在しないため拒否されます（local 同士で使う）。

## 自動実行（スケジュール。#784）

- メニュー権限 `menu.automations`（Agent 構築 /「自動実行」）。作成・変更・削除・今すぐ実行は `agent.admin`。
- 自動実行は作った利用者として Run を作る（実行のたびに利用者の現在の権限と対象範囲を確かめ、実行できなければ「開始できず」）。前回の Run が終わっていなければ、その回は飛ばす。
- 起動はスケジュール（毎日・平日・毎週・毎時）と、画面の「今すぐ実行」だけ。外から自動実行を起動する公開の入口は持たない（#1799）。
- 無人の実行なので、ツール権限で承認が要るツールは呼ばない（承認待ちで止めない。#1813）。モデルへは使えないことを返し、Run の監査に `automation.approval_required` の step を残す。自動実行で使うには、ツール権限でそのツールを「自動実行」（allow）にする（承認の画面の「承認して今後は自動で実行」でもよい。#1832）。NL2SQL の `nl2sql_query` は既定で承認なし（#1832）なので、ツール権限で ask にしていなければ自動実行でも使える。編集画面の警告は `GET /api/automations/agents/{agent_id}/approval-tools`（`menu.automations`）。
- 「前回」は自動実行に保存した結果（Run を作った・飛ばした・開始できず）ではなく、Run を作った回はその Run の今の状態を表示のときに引いて出す（#1812）。
