---
id: D-4781
status: superseded
decided: 2026-11-10
issue: 4781
guards:
  - rag/backend/tests/test_evaluation_screens.py
---

# D-4781 品質評価の LLM 判定は正確性の 1 本だけにし、較正の機能は持たない

> この決定は [D-7147](./D-7147-evaluation-verdict-reading.md) に置き換えた（正確性の 1 本と較正を持たないことは D-7147 が引き継ぐ）。

## 決定

RAG の品質評価で LLM が判定するのは、回答を標準回答と比べる「正確性」（`evaluation.correctness`）の 1 本だけにする。合否は正確性で決める。比較範囲・網羅・主張の裏付け・根拠の網羅・未記載の報告の判定は持たない。コードで計算する指標（検索の順位の指標・文字の一致の指標）は残す。判定のぶれを人のラベルで測る較正の機能（画面・ラベル・繰り返しの実行・API）は持たない。過去の評価結果は消さない。

## 理由

回答の流れから LLM の確認を消した後（D-4714）も、評価に判定のプロンプトが 6 本残り、1 件の評価で多くの呼び出しをしていた（#4781）。日本語は言い換えが多く、文字の一致だけでは正しさを測れないので、正解との照合の 1 本は残す。

## 採らなかった案

- LLM の判定をすべて消し、コードの指標だけにする。
- 判定を観点ごとに分けたまま、較正で品質を保つ。

## AI への指示

- 評価に新しい LLM の判定・較正の仕組みを足さない。足す要求が出たら、この決定を変える Issue（影響度 HIGH）を先に作る。

## 守るテスト

- `rag/backend/tests/test_evaluation_screens.py::test_case_scoring_records_outcome_and_scores_only_correctness`（D-4781）
