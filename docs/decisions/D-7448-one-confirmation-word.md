---
id: D-7448
status: approved
decided: 2026-12-30
issue: 7448
guards:
  - platform/packages/system_settings_backend/tests/test_user_import.py
  - rag/backend/tests/test_system_schema_manager.py
  - nl2sql/backend/tests/test_system_schema_manager.py
  - nl2sql/backend/tests/test_deepsec.py
  - agent/backend/tests/test_system_schema.py
  - nl2sql/frontend/tests/e2e/system-tables.spec.ts
---

# D-7448 固定の実行確認語は `ADMIN_EXECUTE` だけにする

[D-7233](./D-7233-users-from-csv.md) のうち、確認の語「無効化」を置き換える。

## 決定

- 入力して実行を確かめる語は、3 製品で次の 2 つだけにする。
  - **固定の語**: `ADMIN_EXECUTE`。システムテーブルの全再作成、NL2SQL の DeepSec 構成の解除、ユーザーの取り込みでの大量の無効化もこれにする。
  - **対象の名前**: 1 つの対象の名前を入れさせる操作（表・ビューの削除、1 つの対象の DROP / TRUNCATE、CSV の取込、1 つの表への合成データの適用）。`ADMIN_EXECUTE` では代替できない。
- システムテーブルの全再作成は、3 製品とも確認語の後に確認ダイアログで消す内容を示し、承認させる（画面）。
- 前の語（`RECREATE_<製品>_SYSTEM_TABLES`・`ADMIN_RESET`・`無効化`）は受け付けない。画面・backend・CLI は同じ語を使う。

## 理由

利用者の決定（2026-12-30）。操作ごとに語が違うと、そのたびに何を入れるかを読んで写す必要がある。何が起きるかは、語ではなく画面の説明が伝える。対象の名前は、対象の取り違えを防ぐ役目があるので残す。

## 採らなかった案

- 対象の名前を入れる操作も `ADMIN_EXECUTE` にする: 違う表を選んでいても気付けない。
- 日本語の「無効化」だけ残す: 規則に例外が 1 つ残る。

## AI への指示

- 確認語の要る操作を足すときは、上の 2 つから選ぶ。操作・製品ごとの新しい語を作らない。
- 前の語を互換のために受け付けない。

## 守るテスト

`guards` の D-7448 のテスト（backend は `ADMIN_EXECUTE` で実行でき、前の語では実行できない。NL2SQL の e2e は確認ダイアログをやめると実行しない）。RAG・Agent の確認ダイアログは、それぞれの `system-tables.spec.ts` が確かめる。対象の名前は、NL2SQL の表・ビューの管理の既存のテストが確かめる。
