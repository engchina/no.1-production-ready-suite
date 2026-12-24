---
id: D-4714
status: approved
decided: 2026-11-09
issue: 4714
guards:
  - rag/backend/tests/test_answer_validation_removed.py
  - rag/packages/rag_engine/tests/test_answer_flow_single_generation.py
  - agent/backend/tests/test_no_final_answer_validation.py
---

# D-4714 回答の生成後に採点・作り直しをしない（残すのは参照の実在の確認だけ）

## 決定

RAG と Agent の回答の流れに、LLM が回答や根拠を確かめる段を持たない。回答の生成は 1 回で、生成の後に残すのは、コードによる引用の実在と形式の確認・安全チェック・構造化出力の形の確認だけ（形が壊れたときだけ送り直す）。実在しない引用は印だけを消し、回答を作り直さない。回答の照合のツール（`rag_validate_answer`）・Agent の最終検証・手順の充足の採点・原文との比較・語の判定は持たない。回答の前の段も同じ方針で、CRAG・探し方の自動選択・小問の事前計画は消した（#4749。全文検索の語の上限を超えた質問の分割だけは D-3667 の例外）。回答の質は、正解つきの品質評価で測る。

## 理由

個別の誤りを生成後の確認を足して防いできた結果、確認どうしの依存と分岐が増え、1 つの誤判定が「答えられない」「未確認」として利用者に出ていた（#4714）。確認の段を減らすと、誤りがそのまま答えに出る可能性は増える。このことは利用者が承知のうえで決めた。

## 採らなかった案

- 生成後の監査（標準・詳細）と、判定に基づく作り直し。
- 確かめられなかった箇所に「未確認」の印を付けて出す。

## AI への指示

- 回答の誤りの対策として、生成後の採点・作り直し・確認の LLM の呼び出しを新しく足さない。誤りは指示・検索・評価で直す（root の `AGENTS.md`「モデルの誤りごとに規則を継ぎ足さない」）。
- 操作の記録（RAG の `app/rag/audit.py`）は別の機能で、この決定の対象外。

## 守るテスト

- `rag/backend/tests/test_answer_validation_removed.py`（D-4714）
- `rag/packages/rag_engine/tests/test_answer_flow_single_generation.py`（D-4714）
- `agent/backend/tests/test_no_final_answer_validation.py`（D-4714）
