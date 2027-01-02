---
id: D-7674
status: approved
decided: 2027-01-02
issue: 7674
guards:
  - rag/backend/tests/test_language_pack_retired_fields.py
  - rag/packages/rag_parser_core/tests/test_language_pack_current_contract.py
---

# D-7674 保存済みの言語資源は、古い形のまま読まずに今の全項目へ直す

## 決定

- 言語資源の公開版・下書き・組み込みの hash は、どれも今の全項目から同じ計算で出す。中身が同じなら hash も同じにする。
- 項目の欠けた保存済みのデータを、読むときに組み込みの値で補わない。項目を足す・廃止する PR に、保存済みのデータを直す migration を入れる。
- 直した公開版で作った索引の取込 hash は付け替えない。その文書は「再処理を推奨」になる。文書は消さない。

## 理由

読むときに補う扱い（#5476）は、公開版の hash を保存していた項目だけから計算するので、全項目から計算する草稿と食い違い、差分が 0 件なのに「取込設定に差分があります」と出た。リリース前なので、過去の版との互換は要らない（利用者の決定、2027-01-02）。

## 採らなかった案

- 増えた項目を差分の表に出す: 利用者は何も変えていないのに、差分と警告が残る。
- 直した公開版の索引の取込 hash も付け替える: 足した取込の項目の効果が入っていない索引を、最新と見せる。

## AI への指示

- 項目を足すときに、読む側へ既定値の補いや、hash の計算の分岐を足さない。手順は `rag/docs/language-pack-current-contract.md`。

## 守るテスト

- `rag/backend/tests/test_language_pack_retired_fields.py::test_7674_missing_fields_are_saved_and_draft_and_release_share_one_hash`（D-7674）
- `rag/packages/rag_parser_core/tests/test_language_pack_current_contract.py::test_same_content_always_has_the_same_hash`（D-7674）
