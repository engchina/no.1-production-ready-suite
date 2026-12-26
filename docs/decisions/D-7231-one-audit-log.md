---
id: D-7231
status: approved
decided: 2026-12-26
issue: 7231
guards:
  - platform/packages/system_settings_backend/tests/test_audit_log.py
  - platform/packages/system-settings/tests/audit-log.test.tsx
  - rag/backend/tests/test_audit_events.py
  - nl2sql/backend/tests/test_audit_events.py
  - agent/backend/tests/test_audit_events.py
  - nl2sql/backend/tests/test_nl2sql_db_admin_management.py
---

# D-7231 監査ログは 3 製品で 1 つにする

## 決定

- アクセスログと操作ログは、共通の表 `PLATFORM_AUDIT_LOGS` 1 つに記録し、3 製品とも同じ画面（運用設定 › 監査ログ）で見る。どの製品から開いても 3 製品分が見える。
- **アクセス**: ログインの成功と失敗・ログアウト・画面を開いたこと・権限による拒否・外部からの MCP の利用。**操作**: 登録・更新・削除・実行・設定の変更・質問の送信・ダウンロード。
- 質問・回答・文書の本文は記録しない。ログインの失敗で入力された、存在しないログイン ID も記録しない。
- 結果（成功 / 失敗）は、その要求の結果。受け付けた後に背景で進む処理（NL2SQL の実行・Agent の Run・取込など）の成否は、それぞれの実行履歴で見る。
- 閲覧は専用の権限（`menu.audit_logs`）。CSV は絞り込みの条件に合う全件を出す。
- 保存期間は `PLATFORM_AUDIT_LOG_RETENTION_DAYS`（既定 400 日。0 は無期限）で、過ぎた記録は 1 日 1 回自動で消す。
- 監査ログを書けなくても、利用者の操作は止めない（失った件数をアプリのログに出す）。NL2SQL の管理 SQL も、実行した後は取り消せないので結果を返し、記録できなかったことを操作した人へ警告で出す（警告を出せない操作は失敗として返す。#7232）。
- **AI の実行**（#7232）: Agent のツールの実行も、この監査ログの 3 つ目の種類として残す。ツール・業務 Agent・実行の ID・結果・時間だけを持ち、引数と結果は持たない。実行の中身は実行履歴で見る。
- **管理 SQL の全文はシステム管理者だけ**（#7232）: 監査ログの権限だけの人には、文の種類・対象・結果・影響行数・時間を出す。CSV に全文は出さない。
- 製品ごとの監査の表・API・画面は持たない。Agent の `agent.audit.view` は、実行履歴の詳細で内部の記録を見る権限として残す（#7232 で、Agent のツール実行の記録・NL2SQL の管理 SQL の監査・RAG の検索と取込の監査を廃止した。NL2SQL の以前の行だけ共通の表へ移した）。

## 理由

利用者の指示（2026-12-26）。製品ごとに別の監査を持つと、同じ人の操作を 3 か所で調べることになり、機能も重なる。

## 採らなかった案

- 製品ごとの監査の表と画面: 機能が重なり、製品をまたいで調べられない。
- アプリのログ（ファイル）だけ: 画面で検索できず、保存期間を管理できない。
- 各 API の中で 1 件ずつ記録する: 書き忘れに気付けない。

## AI への指示

- 監査の記録・画面・表を製品に作らない。足りない項目は共通の `pr_system_settings.audit_log` に足す。
- 更新系の API（POST / PUT / PATCH / DELETE）を足したら、製品の `app/security/audit_events.py` に操作の名前を足す。記録しない API は `NOT_RECORDED` にする。どちらも無いとテストが失敗する。
- 対象の名前は `set_audit_target(name=...)` で渡す。質問や文書の本文を渡さない。
- 要求の 1 行で足りない記録は `audit_log.record_now(...)`（書けないと例外。呼び出し側が利用者へ伝える）か `record(...)` で書く。全員に見せてよい項目だけを `detail` に、システム管理者だけの内容を `restricted` に入れる。

## 守るテスト

- `platform/packages/system_settings_backend/tests/test_audit_log.py`（記録する内容・権限・CSV・期限・書き込みの失敗）
- `platform/packages/system-settings/tests/audit-log.test.tsx`（画面と、画面を開いた記録）
- 3 製品の `backend/tests/test_audit_events.py`（操作の名前の網羅）
- `nl2sql/backend/tests/test_nl2sql_db_admin_management.py`（管理 SQL の行と、記録できないときの警告）
