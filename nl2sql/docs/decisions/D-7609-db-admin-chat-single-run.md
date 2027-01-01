---
id: D-7609
status: approved
decided: 2027-01-01
issue: 7609
guards:
  - nl2sql/backend/tests/test_nl2sql_db_admin_chat_active_run.py
---

# D-7609 DB 管理チャットの同じターンの SQL は、同時に 1 つだけ実行する

## 決定

- 実行中に重なった 2 つ目の実行は、SQL を実行せず 409 で断り、「実行中です」と知らせる。同じ対象の同時の実行の扱いは 3 製品で同じにする。
- 実行の途中で backend が落ちたら「結果を確認できません」と出す。自動ではやり直さず、もう一度実行するかは利用者が選ぶ。

## 理由

更新の SQL が 2 回走ると、加算や INSERT が二重に反映され、画面の要約は 1 回分なので気付きにくい。落ちた実行は commit まで進んだかが分からないので、やり直すと二重になりうる。

## 採らなかった案

- 後の実行を待たせて順に動かす: 利用者が意図しない 2 回目の更新が、後から走る。
- 落ちた実行を自動でやり直す: 上の理由。

## AI への指示

- 「結果を確認できません」は、その文を実行し直すか、その文の SQL が変わるまで消さない。
- 終わった後に利用者が選ぶ「もう一度実行」は止めない。
- ターンの保存は `DbAdminChatStore.update_turn` を通し、読んだターンの JSON をそのまま書き戻さない。

## 守るテスト

- 先頭の `guards`。実 Oracle での取り合いは `nl2sql/backend/tests/test_nl2sql_db_admin_chat_history_oracle_live.py`
