---
id: D-7684
status: approved
decided: 2027-01-02
issue: 7684
guards:
  - platform/packages/system_settings_backend/tests/test_deleted_users.py
  - agent/backend/tests/test_deleted_users_oracle_live.py
  - agent/backend/tests/test_usage.py
  - agent/frontend/e2e/agent-versions.spec.ts
  - rag/frontend/e2e/personal-documents.spec.ts
---

# D-7684 削除した利用者の名前を、監査ログと同じ期間だけ残す

## 決定

- 利用者を削除するとき、UUID・表示名・ログイン ID・削除した日時を、別の表 `PLATFORM_DELETED_USERS` に残す。削除と同じ transaction で、残せなければ削除もしない。
- 利用者の名前が出る画面では、3 製品とも「名前（削除済み）」と出す。**見られる人の範囲は変えない**（名前を見られなかった人に新しく見せず、見えないことも知らせない）。
- 名前は監査ログと同じ保存期間（`PLATFORM_AUDIT_LOG_RETENTION_DAYS`。既定 400 日、0 は無期限）で消す。その後は「（削除済みのユーザー）」に戻る。
- 決定より前に削除した人は、監査ログに名前がある人だけ戻す。
- 同じログイン ID で作り直した人と混ぜない。UUID で引き、ログイン ID だけの記録（承認の判断者・版の公開者・取り消した人）は、記録の日時にその ID を使っていた人の名前を出す。
- 名前の無い削除済みの利用者・利用者の記録が無い項目・名前の読み取りの失敗を、別の表示にする。

## 理由

利用者の決定（2027-01-02）。削除した後も記録は残るのに、だれの記録かを追えなかった。監査ログには同じ期間だけ名前が残るので、それより長くは残さない。

## 採らなかった案

- 利用者の行に削除の印を付けて残す: パスワードの hash・所属・ロールまで残る。ログイン ID の一意の制約で作り直せず、認証・選択欄・件数のすべてに除外の条件が要る。
- 記録のたびに名前を写す: 3 製品の全部の記録に列が要り、名前を変えた人の表示が記録ごとに分かれる。
- 画面を開くたびに監査ログから引く: 監査ログを書けなかった人の名前が出ず、全件を読むので遅い。

## AI への指示

- 画面に出す名前は `AuthService.display_names`（UUID）・`display_names_by_login`（ログイン ID と記録の日時）で引く。今いる利用者だけが要る所（共有の相手・選択欄・削除済みの判定）は `display_identities` を使う。
- `PLATFORM_DELETED_USERS` を認証・権限の判定に使わない。列を足さない（所属・ロールは残さない）。
- 利用者を記録する項目を足すときは、ログイン ID ではなく UUID を保存する。

## 守るテスト

- `platform/packages/system_settings_backend/tests/test_deleted_users.py`（同じ transaction・保存期間・ログイン ID の見分け・読み取りの失敗）
- `agent/backend/tests/test_deleted_users_oracle_live.py`（実 Oracle での保存・掃除・監査ログからの復元と、同時の実行）
- `agent/backend/tests/test_usage.py`（名前の残っていない人だけを 1 行にまとめる）
- `agent/frontend/e2e/agent-versions.spec.ts`（同じログイン ID の前の人と次の人を、版ごとに分ける）
- `rag/frontend/e2e/personal-documents.spec.ts`（持ち主の名前と、持ち主が削除済みの資料の絞り込み）
