---
id: D-1727
status: approved
decided: 2026-10-14
issue: 1727
guards:
  - nl2sql/backend/tests/test_nl2sql_guided_clarification.py
  - nl2sql/backend/tests/test_mcp.py
---

# D-1727 利用者が入力した質問を、明示の操作なしに書き換えない

## 決定

利用者が入力した質問（入力欄の値・チャットの吹き出し・保存する質問の文）を、AI の書き直しなどの機械の処理で、利用者の明示の操作（ボタンなど）なしに書き換えない。3 製品・すべての画面で同じにする。AI が作った書き直し・要件は入力欄とは別の表示に出し、生成にだけ使う。入力欄へ反映するのは、利用者が反映の操作をしたときだけ。

## 理由

NL2SQL の回答前の確認が、質問の欄を確認なしに別の文へ書き換えた（#1727）。利用者の入力を確認なしに変えてはいけないと、利用者が決めた。

## 採らなかった案

- 書き直した質問で入力欄を置き換え、元の質問を別に見せる: 利用者の入力が正本でなくなる。

## AI への指示

- 質問の補い・言い換え・要件の確認を足すときは、利用者の質問の文と、生成に使う文を別の項目で持つ（NL2SQL は `question` と `generation_question`）。
- UI の自動化を設計するときは、利用者の入力を上書きしないことを確かめる。
- 今のテストが確かめているのは NL2SQL の経路。RAG・Agent に同じ型の処理を足すときは、その製品のテストで入力が変わらないことを確かめ、`guards` に足す。

## 守るテスト

- `nl2sql/backend/tests/test_nl2sql_guided_clarification.py::test_mcp_query_asks_one_question_then_generates_after_answer`（D-1727）
- `nl2sql/backend/tests/test_mcp.py::test_query_with_sql_statement_runs_requirement_check_like_any_question`（D-1727）
