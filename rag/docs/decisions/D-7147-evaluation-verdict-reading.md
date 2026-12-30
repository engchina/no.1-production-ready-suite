---
id: D-7147
status: approved
decided: 2026-12-24
issue: 7147
guards:
  - rag/backend/tests/test_evaluation_screens.py
  - rag/backend/tests/test_evaluation_verdict.py
  - rag/packages/rag_engine/tests/test_stated_verdict.py
---

# D-7147 品質評価の LLM の処理は、正確性の判定と、期待する判定があるときの判定の読み取りの 2 つだけにする

[D-4781](./D-4781-evaluation-single-llm-judge.md) を置き換える。

## 決定

- 回答を標準回答と比べる「正確性」（`evaluation.correctness`）の判定は 1 本のままにし、1 問の合否は正確性で決める。
- 「期待する判定」を書いた問だけ、別の 1 回の呼び出し（`evaluation.verdict`）で、回答がどの判定を述べているかを読み取る。渡すのは質問・回答・選べる判定の一覧だけで、標準回答と期待する判定は渡さない。一致はコードで比べる。
- どの判定も述べていない回答は、対象外にせず不一致に数える。読み取りの失敗は未測定にする。
- 判定の正解率・F1 は参考の値にし、合否と閾値には使わない。BLEU・ROUGE と平均した総合点は作らない。
- 判定の値の一覧はコードに持たない（評価の Excel に自由に書く）。一緒に入れた「分類」は外した（[D-7492](./D-7492-evaluation-no-category.md)）。
- 比較範囲・網羅・主張の裏付け・根拠の網羅・未記載の報告を別の呼び出しで判定することと、判定のぶれを人のラベルで測る較正の機能は、引き続き持たない。コードで計算する指標は残し、過去の評価結果は消さない。

## 理由

「正しい / 誤り」のように答えが決まった値の 1 つになる質問では、正確性（食い違う主張が 1 つでもあれば 0）は結論の正誤を表さず、BLEU・ROUGE は結論だけを逆にしても変わらない（#7147）。正確性の判定に項目を足すと、同じ入力の標準回答に引かれて、回答ではなく正解の方を読むおそれがあるので、呼び出しを分ける。

## 採らなかった案

- 正確性の判定の出力に、判定の項目を足す（標準回答が見えるため）。
- 回答に「判定: …」の行を出させ、コードで読む（測るために製品の回答の形が変わるため）。

## AI への指示

- 評価に、この 2 つのほかの LLM の処理・較正の仕組みを足さない。足す要求が出たら、この決定を変える Issue（影響度 HIGH）を先に作る。
- 読み取りの入力に、標準回答・期待する判定を足さない。

## 守るテスト

- `rag/backend/tests/test_evaluation_screens.py::test_case_scoring_records_outcome_and_scores_only_correctness`
- `rag/backend/tests/test_evaluation_verdict.py::test_reader_never_receives_the_expected_verdict_or_standard_answer`
- `rag/packages/rag_engine/tests/test_stated_verdict.py::test_input_has_only_the_question_the_choices_and_the_answer`
