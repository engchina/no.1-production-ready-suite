---
id: D-6022
status: approved
decided: 2026-12-29
issue: 6022
guards:
  - platform/packages/system_settings_backend/tests/test_auth_oauth.py
  - platform/packages/system_settings_backend/tests/test_chat_sharing.py
  - platform/deploy/tests/suite-nginx.test.sh
---

# D-6022 MCP の入口の OAuth は外部の認可サーバーを信頼し、登録済みの利用者を今のロールで動かす

## 決定

- 対象は 3 製品の `POST /api/mcp` だけ。画面のサインイン（SSO）には使わない。
- **Suite は token を発行しない。** OpenID Connect に従う外部の認可サーバー 1 つを `platform/.env` で指定する。空なら無効で、画面には設定を置かない。
- **token の項目（既定 `preferred_username`）と、ログインユーザー ID が同じ有効な利用者だけを通す。** 自動では登録しない。合わなければ 401。
- **権限とデータの範囲は、Suite の今のロールだけで決める。** token の scope・group からは決めない。
- 宛先（`aud`）は製品ごと。`PLATFORM_PUBLIC_BASE_URL` の `/<製品>/api/mcp` と、設定に書いた値だけを認める。
- 固定の管理者 `system_admin` は OAuth では使えない。
- パスワードが未発行・初回の変更前の利用者も使える。API キーの規則（変更が済むまで使えない）は変えない。
- `client_credentials` の token も同じ規則で、名前の合う利用者を登録したときだけ使える。
- 署名・発行元・宛先・期限で確かめ、呼び出しごとの問い合わせはしない。
- 上限の値は API キーと同じで、利用者とクライアントの組ごとに数える。監査ログには「OAuth（クライアントの名前）」と残す。
- API キーとサービストークンの経路は変えない。
- 仕様どおりのクライアントが URL だけで始められるよう、案内（RFC 9728）と 401 の `WWW-Authenticate` を出す。

## 知っておくこと

- 認可サーバーの側だけで利用者を止めても、token の期限まで使える。すぐ止めるときは Suite の利用者を無効にする。期限は 1 時間以内をすすめる。
- `system_admin` を通すと、認可サーバーに同じ名前の人を作るだけで最も強い権限を取れる。
- 認可サーバーの URL と token の発行元が違うもの（OCI IAM の Identity Domains）は、発行元を設定に書いたときだけ認める。案内の値を無条件に信じない。
- 公開鍵の取得は、ほかの要求を待たせない。認証の処理は同じスレッドの枠を使うので、待たせると API キーや画面のサインインも止まる。
- 宛先を要求の Host から決めると、別の宛先の token を通す。案内の URL も設定から決める。
- 手順と応答は [platform/docs/mcp-api-keys.md](../../platform/docs/mcp-api-keys.md) の「OAuth」。
