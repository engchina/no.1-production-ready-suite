---
id: D-6466
status: approved
decided: 2026-12-15
issue: 6466
guards:
  - nl2sql/backend/tests/test_nl2sql_ontology_semantic_layer.py
  - nl2sql/backend/tests/test_nl2sql_markdown_unification.py
---

# D-6466 意味層の下書きと公開版は JSON を正本にする

## 決定

[D-6347](D-6347-auto-ontology.md) の「構築の結果は Markdown の下書きになり」を変える。同文書のそれ以外の決定（人が確認して公開する流れ、公開時の検証、管理情報の分離など）と [D-6394](D-6394-ontology-rollout.md) を引き継ぐ。

- 下書きと公開版の正本は意味層（`SemanticLayer`）の JSON とし、見出しとコードブロックの殻を付けない。
- 下書きの保存で JSON の構文を確かめ、誤りは行と列、項目の誤りは項目の位置で示して保存しない。公開の準備でも同じ確認をする。
- API のパス・項目・エラーのコード、画面と i18n の文言で、意味層の下書きを「Markdown」と呼ばない。保存の種類（`ontology_markdown_*` の artifact・job の種類）とコードの識別子は内部の名前として変えない。
- 互換は残さない。殻つきの古い下書きは保存・公開の準備で構文の誤りになるため、再構築する。公開版は保存済みの意味層から読み、作り直さずに使える。

## 理由

auto の方式では正本はすでに JSON で、`parse_layer` は殻の外の文を受け付けなかった。Markdown と呼ぶと自由に書ける文書に見え、JSON の誤りは公開の準備まで分からなかった。

## 採らなかった案

- 殻を残して呼び名だけ変える（殻の外に書いた文が公開で失敗する問題が残る）。
- 下書きを表やフォームで編集する画面（必要になったら別の Issue）。
- 保存の種類の名前も変える（保存済みの公開版が読めなくなり、全プロファイルの再公開が要る）。

## AI への指示

意味層の下書きを指す文言・API に「Markdown」を足さない。下書きの形式を変えるときはこの決定を変える。

## 守るテスト

- `nl2sql/backend/tests/test_nl2sql_ontology_semantic_layer.py` は、下書きが殻の無い JSON で、構文の誤りを行と列で示すことを確かめる。
- `nl2sql/backend/tests/test_nl2sql_markdown_unification.py` は、構文・項目の誤りを含む下書きを保存せず、保存済みの下書きを変えないことを確かめる。
