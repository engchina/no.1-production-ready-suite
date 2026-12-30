---
id: D-7476
status: approved
decided: 2026-12-30
issue: 7476
guards:
  - rag/backend/tests/test_evaluation_testsets_retired_oracle.py
  - rag/backend/tests/test_evaluation_excel_flow.py
  - rag/frontend/e2e/evaluation-suite.spec.ts
---

# D-7476 RAG の品質評価の入力は Excel だけにし、「テストセット」を持たない

## 決定

- RAG の「品質評価」から「テストセット」を、画面・API・権限・監査・保存先ごと消す。評価の結果から質問を選んで作る機能と、1 問ずつ「確認済み」にする機能も持たない。
- 評価の入力は、Excel のテンプレートに書いてアップロードするだけにする。結果の Excel も、そのまま次の評価の入力に使える。
- 保存済みのテストセットは消す。テストセットで実行した過去の評価と、その結果・元の Excel は残す。
- Agent の「評価セット」は残す。NL2SQL は変えない（はじめから、評価のたびに Excel を選ぶ）。

[D-7456](./D-7456-evaluation-search-only.md) のうち、テストセットを残すことだけを変える。

## 理由

テストセットと Excel は同じ種類のデータで、テストセットも中では Excel に変えて評価していた。質問を画面で 1 問ずつ入れて確認するより、Excel に書く方が速い。

Agent の「評価セット」は役割が違う。評価を実行するには必ず要り、同じ評価セットの前回の結果と比べることと、フィードバックから質問を足すことにも使う。

## 採らなかった案

- テストセットの作成の画面だけを消し、保存と選択を残す: 用意する道が 2 つのまま残る。
- 保存済みのテストセットを読めるだけにして残す: 使わない表と画面が残る。
- Agent の「評価セット」も消す: 前回との比較と、フィードバックからの追加ができなくなる。

## AI への指示

RAG の「品質評価」に、質問を保存して選ぶ機能を戻さない。繰り返し使う質問は、利用者が Excel のファイルで持つ。

## 守るテスト

- `test_evaluation_testsets_retired_oracle.py` で、migration がテストセットの表だけを消し、過去の評価と元の Excel を残すことを、実際の Oracle で確かめる。
- `test_evaluation_excel_flow.py` で、Excel から評価を実行でき、結果の Excel を次の入力に使えることを確かめる。
- `evaluation-suite.spec.ts` で、画面にタブが無く、Excel だけで評価を始められることを確かめる。
