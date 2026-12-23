# 既存環境の更新手順（#7071 文書の分類を名前の完全一致で比べる）

先頭の番号だけが違う分類の名前（`10_A` と `20_A`、`10_A` と `A`）を別の分類として扱う。migration は無く、保存した値は変えない。文書の再取込は要らない。

## 影響

- 分類の一覧の名前と、文書に保存した名前の番号が違うと、一覧から選んだ絞り込みにその文書が出なくなる。
- 業務ガイドの適用範囲の「業務」に番号なしの名前を書いていると、番号つきの大分類で絞り込んだ検索では使われなくなる。
- 大分類の名前に番号があると、質問に番号なしの名前だけを書いても業務を名指ししたとは扱わない。今まで外れていた別の業務のガイドが、「質問から確かめられていない」として使われることがある。大分類で絞り込めば外れる。

## 確認

1. 文書の分類のうち、一覧に同じ名前が無いものを段ごとに数える。

   ```sql
   WITH docs AS (
       SELECT JSON_VALUE(classification, '$.large_category') AS l,
              JSON_VALUE(classification, '$.middle_category') AS m,
              JSON_VALUE(classification, '$.small_category') AS s
       FROM rag_documents
       WHERE classification IS NOT NULL
   ), cats AS (
       SELECT c1.name AS l, c2.name AS m, c3.name AS s
       FROM rag_document_categories c1
       LEFT JOIN rag_document_categories c2 ON c2.parent_id = c1.category_id
       LEFT JOIN rag_document_categories c3 ON c3.parent_id = c2.category_id
       WHERE c1.category_level = 1
   )
   SELECT l, m, s, COUNT(*) AS documents
   FROM docs d
   WHERE (l IS NOT NULL OR m IS NOT NULL OR s IS NOT NULL)
     AND NOT EXISTS (
         SELECT 1 FROM cats c
         WHERE c.l = d.l
           AND (d.m IS NULL OR c.m = d.m)
           AND (d.s IS NULL OR c.s = d.s)
     )
   GROUP BY l, m, s;
   ```

   出た文書は、文書の詳細で分類を一覧から選び直す。0 件なら直す文書は無い。
2. 1 の件数に関係なく、業務ガイドの適用範囲の「業務」を見て、大分類と名前が違えば同じ名前に直して公開し直す。
