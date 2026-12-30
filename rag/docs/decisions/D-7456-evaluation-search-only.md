---
id: D-7456
status: approved
decided: 2026-12-30
issue: 7456
guards:
  - rag/backend/tests/test_evaluation_search_only_oracle.py
  - rag/backend/tests/test_oracle_schema_cli.py
  - rag/frontend/e2e/evaluation-suite.spec.ts
---

# D-7456 RAG の品質評価は RAG 検索だけを測り、チャットは Agent の品質評価で測る

## 決定

- RAG の品質評価は、RAG 検索と同じ基本の経路だけで答える。「回答の方法」の選択と、API・CLI の `answer_mode` は持たない。
- Agent と RAG を合わせた回答は、Agent の「品質評価」で測る。RAG の画面に Agent の評価へのリンクは置かない。Agent の評価に、RAG の根拠の取得率と MRR は足さない。
- 1 回の評価で 2 つの検索・回答プロファイルを比べる機能は持たず、代わりも用意しない。
- 往復のケースは、最初の質問と返答をつないだ 1 問として送る。会話の履歴で質問を書き換える処理と、挨拶・雑談への応答は持たない。評価セットの JSON の形は変えない。
- 回答の正確性の評価と、合格の基準は変えない。
- 過去の評価のうち、「チャット」と「未記録」のもの、プロファイルを比べたものは消す。残すのは、比べていない RAG 検索の評価・テストセット・回答の記録。
- 開発用の `evaluation_run_cli` だけは、`--expanded` で `rag_chat` の拡張の経路を測れる。`ablate` はいつも拡張の経路を使い、2 つの結果のファイルを比べる `compare` は残す。

## 理由

RAG のチャットは Agent のチャットに移り（[D-7348](../../../docs/decisions/D-7348-ai-use-one-set.md)）、RAG の「チャット」の評価は、利用者が実際に使う回答を測っていなかった。Agent は質問を作り直して検索し、答えも自分で作るので、RAG だけを流した結果とは一致しない。違う経路の結果が一覧に並ぶと、数字を比べられない。

## 採らなかった案

- 「チャット」を残して説明だけを直す: 使われない回答を測り続けることになる。
- 過去の評価に印を付けて残す: 経路の違う結果が一覧に残り、画面と API に古い形を読む処理が要る。
- プロファイルの比較の代わりに、過去の評価を 2 つ選んで比べる画面を作る: 利用者の決定で用意しない。

## AI への指示

品質評価に経路の選択を戻さない。拡張の経路で起きた問題を調べるときは、CLI の `--expanded` か、Agent の品質評価を使う。

## 守るテスト

- `test_evaluation_search_only_oracle.py` で、migration が消す行と残す行を実際の Oracle で確かめる。
- `test_oracle_schema_cli.py` で、migration の順と内容を固定する。
- `evaluation-suite.spec.ts` で、画面に回答の方法と比較が無いこと、送る要求に経路の項目が無いことを確かめる。
