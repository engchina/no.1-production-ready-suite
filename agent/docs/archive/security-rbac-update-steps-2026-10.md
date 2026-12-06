---
title: "ログインと権限の既存環境の更新手順（#215〜#6057 の時点の記録）"
version: 1.0.0
status: archived
archived: 2026-12-07
reason: "security-rbac.md の旧 §8。製品ごとの Nginx の site（/etc/nginx/sites-available/production-ready-agent）と Basic 認証を前提にする手順 4 は、3 製品を 1 台にセットで配備する形（#1316）で無くなった。手順 7 の出力 retired_permission_rows はコードに無い"
owner: agent
created: 2026-09-27
updated: 2026-12-06
---

# ログインと権限の既存環境の更新手順（#215〜#6057 の時点の記録）

> **今の手順ではない。** `agent/docs/security-rbac.md` の旧 §8「既存環境の更新手順（#215）」を、保管した時点の文のまま移した（#6157）。今の手順は [../security-rbac.md](../security-rbac.md) §8 と [docs/agents/deploy.md](../../../docs/agents/deploy.md)。
> 手順 10（migration 010）・手順 11（migration 021）の、データを消す migration の承認は今の §8 にもある。

1. 共通 `.env`（`platform/.env`）に `PLATFORM_ADMIN_LOGIN_USER_ID=system_admin` と `PLATFORM_ADMIN_LOGIN_USER_PASSWORD`
   （12〜30 文字、大文字・小文字・数字を含み、`admin` と `"` を含まない）があることを確認する（RAG / NL2SQL と共通）。
   HTTPS で配信している場合は `PLATFORM_AUTH_COOKIE_SECURE=true`。
2. `agent/backend/.env` に `PLATFORM_AUTH_MODE=authenticated` を書く。
3. テーブルを作る: `cd agent/backend && uv sync --locked --no-dev && uv run python -m app.cli.agent_system_schema --initialize`（画面の 運用設定 > システムテーブル でもよい）。
4. Nginx の Basic 認証を廃止する（Resource Manager の stack で配備した instance）。`/etc/nginx/sites-available/production-ready-agent` から
   `auth_basic` / `auth_basic_user_file` を削除し、`location /api/` の `proxy_set_header Host` を `$http_host` にして
   `sudo nginx -t && sudo systemctl reload nginx`。`/etc/nginx/production-ready-agent.htpasswd` と
   `/u01/aipoc/props/basic_auth_*` は削除してよい（`init_script.sh` を再実行しても同じ設定になる）。
5. `sudo systemctl restart production-ready-agent-backend`（開発は backend の `uv run` を起動し直す）。
6. `system_admin` でログインし、ロール管理でロールを作り、権限管理で Agent の権限・エージェントを割り当て、ユーザーに付ける。
7. （#262 以降に更新する環境）手順 3 のシステムテーブルの作成・更新を再実行し、既存ロールに残る廃止した権限コード
   `menu.dashboard` を削除する（何度実行してもよい。出力の `retired_permission_rows` が削除した行数）。削除しないと、RAG / NL2SQL の
   ユーザー管理から非 SYSTEM_ADMIN の管理者がそのロールを割り当てるとき、他製品の権限の判定（生のコードで比べる）で 403 になることがあります。
8. （#750 以降に更新する環境）`backend/.env` の `AGENT_RBAC_*` は読まれないので削除してよい。header / JWT で API を呼んでいた
   クライアントは 401 になるため、画面のログインに移す。local の開発環境も共通 `.env` の `PLATFORM_ORACLE_*` が必要。
   権限管理で検索・回答プロファイルを割り当てていたロールは、RAG の権限管理で検索・回答プロファイルを割り当てる。
9. （#1798 以降に更新する環境）手順 3 のシステムテーブルの作成・更新を再実行する。migration 008 が、プラグインの配布元の
   画面のメニュー権限を持つロールに `menu.plugins`（プラグイン）を付け直し、使われなくなった配布元の定義の行
   （`AGENT_CONTROL_PLANE_ITEMS`）を消す。導入済みのプラグインはそのまま残る。
10. （#1803 以降に更新する環境）手順 3 のシステムテーブルの作成・更新を再実行する。migration 010 は導入済みの
   プラグイン（`AGENT_CONTROL_PLANE_ITEMS` の `ITEM_KIND = 'plugin'`）とメニュー権限 `menu.plugins` を消す破壊的な
   migration なので、「運用設定 > システムテーブル」で内容を確認して承認する（CLI は `--allow-destructive`）。
   プラグインが配っていたスキル・MCP 接続を使い続けるなら、先にスキル（`AGENT_SKILLS_DIR` か画面）と MCP 接続として登録し直す。
11. （#6057 以降に更新する環境）手順 3 のシステムテーブルの作成・更新を再実行する。migration 021 は、資料を選び直して回答し直した
   版の状態（`AGENT_ANSWER_REVIEWS`）を消す破壊的な migration なので、「運用設定 > システムテーブル」で内容を確認して承認する
   （CLI は `--allow-destructive`）。資料を選んだ質問は同じ会話の新しい実行として送り直すので、この表は読まれない。以前の回答し直した
   版（回答 2 以降）は画面に出なくなり、実行・評価・フィードバックの集計は残る。承認するまで、再配備の最後の確認は `agent schema NG` で、
   画面は「システムテーブルの作成・更新が必要です」の案内になり、設定のページ以外は開けない（再配備に続けて承認する）。版の内容が要るなら、
   承認の前に表を書き出す。
