---
id: D-3244
status: approved
decided: 2026-10-25
issue: 3244
guards:
  - rag/backend/tests/test_chat_visibility.py
  - nl2sql/backend/tests/test_nl2sql_ai_use_visibility.py
  - agent/backend/tests/test_admin_operates_others.py
---

# D-3244 system_admin が他の利用者の「AI 活用」のデータにできるのは閲覧と運用の操作だけ

## 決定

「AI 活用」の下の機能で、system_admin は全員のデータを見られ、運用の操作（停止・取り消し・削除、Agent の承認待ちの判断と再開）ができる。新しい実行・内容を足す操作（続きの質問・SQL の実行と再実行・確認や明確化への回答・評価・会話の名前の変更）は持ち主だけで、system_admin でも他の利用者のデータには 403。それ以外の利用者は自分のデータだけで、他人のデータは 404。3 製品で同じ規則にし、判定は `pr_system_settings.auth.visibility` の 1 か所に置く。

## 理由

system_admin が他の利用者の会話で実行すると、system_admin の権限・対象範囲で作った内容が持ち主の会話に入り、持ち主が自分の権限の外の資料・SQL・ツールの出力を見られる（#3244）。

## 採らなかった案

- system_admin は他の利用者のデータにも本人と同じすべての操作ができる: #1928 で決めた規則。上の理由で #3244 が置き換えた。
- 本人として操作する仕組み（同意・期限・表示・記録つき）: 作らない。必要になったら別の Issue にする。

## AI への指示

- system_admin に、他の利用者の会話・実行へ内容を足す操作を開けない。調べ直すときは system_admin が自分の会話で再現する。
- 運用の操作は操作した人を記録し、持ち主を変えない。#3244 より前に入った発言・実行は消さない。
- 見え方・操作の判定を製品ごとに書かず、`visibility` の関数を使う（`docs/agents/shared-features.md`）。

## 守るテスト

- `rag/backend/tests/test_chat_visibility.py`（D-3244）
- `nl2sql/backend/tests/test_nl2sql_ai_use_visibility.py`（D-3244）
- `agent/backend/tests/test_admin_operates_others.py`（D-3244）
