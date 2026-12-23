---
id: D-7071
status: approved
decided: 2026-12-23
issue: 7071
guards:
  - rag/backend/tests/test_document_categories.py
  - rag/backend/tests/test_document_classification.py
  - rag/backend/tests/test_support_guide_runtime.py
  - rag/frontend/e2e/structure-explainability.spec.ts
---

# D-7071 文書の分類は名前の完全一致で比べる

## 決定

先頭の番号だけが違う名前（`10_A` と `20_A`、`10_A` と `A`）は別の分類として扱う。大分類・中分類・小分類とも同じ。重複の判定、名前の変更・削除・文書の件数、検索の絞り込み、画面の選択欄、業務ガイドの適用範囲（業務）のすべてで同じにする。

全角と半角・前後と連続する空白をそろえる正規化（`normalize_category_value`）は残す。

質問の文が番号なしの名前（`A`）だけを書いても、番号つきの業務（`10_A`）を名指ししたとは扱わない。業務の手がかりが無いので、業務を指定したガイドは「質問から確かめられていない」として使う（別の業務のガイドも外れない）。

## 理由

番号は利用者が付けた名前の一部である。番号を無視する比べ方は、分類が自由入力だったときの表記の揺れの対策（#547）で、分類を一覧から選ぶ形（#2131）では要らない。利用者は求めておらず、別の分類を登録できない・別の分類の文書が検索に混ざる原因になった。

## 採らなかった案

- 重複の判定だけを直す。`10_A` の名前の変更が `20_A` の文書の分類も書き換える。
- 業務ガイドだけ番号を無視する。同じ名前が、機能によって同じになったり別になったりする。

## AI への指示

分類の名前から番号・記号を外して比べる処理を足さない。絞り込みから漏れる文書は、文書の分類の値を直す。

## 守るテスト

- `rag/backend/tests/test_document_categories.py`: 番号だけが違う名前を作れ、名前の変更・削除・件数が互いに及ばない。
- `rag/backend/tests/test_document_classification.py`: 絞り込みが完全に同じ名前だけに一致する。
- `rag/backend/tests/test_support_guide_runtime.py`: 業務ガイドの適用範囲が、番号の違う業務を区別する。
- `rag/frontend/e2e/structure-explainability.spec.ts`: 選択欄が、番号の違う大分類の下の中分類を区別する。
