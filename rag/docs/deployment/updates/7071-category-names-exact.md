# 既存環境の更新手順（#7071 文書の分類を名前の完全一致で比べる）

先頭の番号だけが違う分類の名前（`10_A` と `20_A`、`10_A` と `A`）を別の分類として扱う。migration は無く、保存した値は変えない。文書の再取込は要らない。

## 影響

- 分類の一覧の名前と、文書に保存した名前の番号が違うと、一覧から選んだ絞り込みにその文書が出なくなる。
- 業務ガイドの適用範囲の「業務」に番号なしの名前を書いていると、番号つきの大分類で絞り込んだ検索では使われなくなる。

## 確認

文書の大分類のうち、一覧に同じ名前が無いものを数える。0 件なら何もしない。

```sql
SELECT JSON_VALUE(d.classification, '$.large_category') AS large_category, COUNT(*) AS documents
FROM rag_documents d
WHERE JSON_VALUE(d.classification, '$.large_category') IS NOT NULL
  AND NOT EXISTS (
      SELECT 1 FROM rag_document_categories c
      WHERE c.category_level = 1
        AND c.name = JSON_VALUE(d.classification, '$.large_category')
  )
GROUP BY JSON_VALUE(d.classification, '$.large_category');
```

出た文書は、文書の詳細で分類を一覧から選び直す。中分類・小分類も、選択欄で一覧の名前と違えば選び直す。業務ガイドは、適用範囲の「業務」を大分類と同じ名前に直して公開し直す。
