# 既存環境の更新手順（#214 共通認証と権限管理）

RAG のログインは、`.env` の単一アカウント（`RAG_AUTH_USERNAME` / `RAG_AUTH_PASSWORD` / `RAG_AUTH_SESSION_SECRET`）から、
3製品共通の認証（構成管理者 `system_admin` と DB ユーザー）に変わった。`PLATFORM_AUTH_MODE=authenticated` の環境は、更新時に次を行う。

1. 共通 `.env` に構成管理者を設定する（NL2SQL と同じ値を共有する）。

   ```bash
   PLATFORM_ADMIN_LOGIN_USER_ID=system_admin
   PLATFORM_ADMIN_LOGIN_USER_PASSWORD=<12〜30 文字、大文字・小文字・数字を含み、admin と " を含まない>
   ```

   HTTPS で配信している場合は `PLATFORM_AUTH_COOKIE_SECURE=true` にする。`backend/.env` の
   `RAG_AUTH_USERNAME` / `RAG_AUTH_PASSWORD` / `RAG_AUTH_SESSION_SECRET` / `RAG_AUTH_SESSION_TIMEOUT_SECONDS` /
   `RAG_AUTH_COOKIE_NAME` / `RAG_AUTH_COOKIE_SECURE` はもう読まないので削除する。
2. 更新した版で起動し、システムテーブルを初期化する（`PLATFORM_*` がなければ作り、`RAG_ROLE_*` を追加する。冪等）。

   ```bash
   cd /u01/aipoc/no.1-production-ready-suite/rag/backend
   sudo -u ragsvc HOME=/var/lib/production-ready-rag .venv/bin/python -m app.rag.system_schema_cli initialize
   ```

   画面の「システム設定 > データベース > RAG システムテーブル」からでもよい。
3. `system_admin` でログインし、「ユーザーとロール」でロールとユーザーを作り、「セキュリティ設定 > 権限管理」で
   ロールごとのメニュー・検索・回答プロファイル・ナレッジベースを設定する。NL2SQL と同じ Oracle schema を使う場合、ユーザーとロールは NL2SQL と共有される。
4. 注意:
   - 会話と回答履歴の持ち主は、ログインしたユーザー（`user_uuid`）になる。旧方式で作った会話（持ち主は共通の `admin-user-id`）は、新しいユーザーからは見えない（移行はしない）。
   - 保存済みの回答（`rag_answer_records`）は #304 から持ち主（`user_id_hash`）で分ける。システムテーブルの初期化（migration `20260928_002_answer_record_owner`）で列を足し、既存の行はチャットの回答・検索の監査から利用者が 1 人に決まるものだけ持ち主を補う。補えなかった行は SYSTEM_ADMIN と `rag.feedback.manage` を持つ利用者だけが一覧・詳細・評価・削除できる（不要なら管理者が削除する。保存期間を設定していれば、その経過でも消える）。
   - 利用者フィードバック（`rag_citation_feedback`）は #408 から送った利用者（`user_id_hash`）で分ける。一覧・件数・集計・詳細（評価ケースの作成・登録済みQ&Aへの反映を含む）は、SYSTEM_ADMIN（構成管理者・local の利用者を含む）だけがすべての利用者の分を扱い、ほかのロールは自分が送った分だけを扱う（`rag.feedback.manage` を持っていても同じ。NL2SQL の実行履歴と同じ規則）。他人のフィードバックの ID を指定すると 403 になる。列は以前から保存しているので schema の変更はない。送信者の記録がない古い行は SYSTEM_ADMIN だけに見える。
   - Cookie 名が `production_ready_rag_session` から `rag_session` / `rag_csrf` に変わるため、利用者は一度ログインし直す（その後 #1565 で 3 製品共通の `pr_session` / `pr_csrf` になった。[terraform/README.md](../../../../terraform/README.md)「ログインのセッションの共有（#1565）」）。
   - 評価・負荷試験の CLI（`app.rag.evaluation_cli` など）が `PLATFORM_AUTH_MODE=authenticated` の API を呼ぶ場合は、ログインしたセッションが必要になる。
