---
id: D-5831
status: approved
decided: 2026-11-25
issue: 5831
guards:
  - rag/backend/tests/test_wiki_retrieval.py
  - rag/backend/tests/test_wiki_answer_sources.py
---

# D-5831 チャットの Wiki 検索は通常検索と同じ下限・rerank・件数で絞り、rerank の後に合わせる

## 決定

チャットの Wiki 検索は、原質問から通常検索と独立に探す。案内のベクトル検索だけを使い（全文検索は使わない。#5825）、件数・コサイン類似度の下限・rerank・関連度の下限・起点の数は、通常検索と同じ設定を使う（Wiki 専用の件数の設定は持たない）。通った単位を起点に同じ文書の依存を設定の段数まで辿り、原文を、通常検索の rerank と起点の切りが済んだ所で合わせる。合わせた後の処理は、Wiki の原文を通常検索の根拠と区別しない。rerank の順位は両方の起点を点数で 1 つの順にし、辿った単位は順位を持たない。Wiki の検索ではモデルを呼ばない。

## 理由

それまでは、案内のベクトルの順位の上位を関連の確認なしに辿りの起点にしていた。質問と関係の薄い単位が起点に混じり、起点ごとに辿るので回答の入力が大きくなった。通常検索と別の件数の設定も持っていた（#5831）。

## 採らなかった案

- ベクトルの順位の上位を、下限も rerank も掛けずに起点にする（#5831 より前の方式）。
- Wiki 専用の候補数・起点数の設定を持つ。
- 関連度の下限を既定より上げる実測: 利用者が取りやめた。

## AI への指示

- Wiki 専用の件数・下限の設定を足さない。Wiki の検索に、モデルによる選択の段を足さない。
- 辿る範囲は D-5841、選んだ原文で答える経路は D-5981、案内を根拠にしないことは D-4941。

## 守るテスト

- `rag/backend/tests/test_wiki_retrieval.py::test_roots_are_the_reranked_originals_above_the_relevance_floor`（D-5831）
- `rag/backend/tests/test_wiki_answer_sources.py`（D-5831。起点の由来と順位を回答へ渡す）
