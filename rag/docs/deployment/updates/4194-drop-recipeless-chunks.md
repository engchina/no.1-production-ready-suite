# 既存環境の更新手順（#4194 レシピの無い旧データの読み取りの廃止）

文書レシピの導入より前の形のデータを読む経路を削除した。migration は無く、保存済みのデータは変えない。

- **検索・件数・実体・別名索引の作り直し**: レシピの無い chunk_set と、chunk_set の印の無い chunk を対象にしない。
- **承認の API**（`POST /api/documents/{document_id}/recipes/{recipe_id}/approve`）: 本文全体を差し替える `raw_text` を廃止した。修正は `element_edits` / `table_cell_edits` で送る。確認中の修正を保存する API も同じで、定義に無い項目は 422 になる。
- **章節の修正**: 一覧だけの形（`{sections, removed_source_ids}` でない形）の保存値は、空として読まずにエラーにする。

## 更新の前（旧版のまま）

次がすべて 0 になることを確かめる。

```sql
SELECT COUNT(*) FROM rag_chunk_sets WHERE recipe_id IS NULL;
SELECT COUNT(*) FROM rag_chunks WHERE chunk_set_id IS NULL;
SELECT COUNT(*) FROM rag_document_sections WHERE NOT JSON_EXISTS(sections_json, '$.sections');
SELECT COUNT(*) FROM rag_document_section_revisions WHERE NOT JSON_EXISTS(sections_json, '$.sections');
```

- chunk_set・chunk が 0 でないときは、該当の文書を取り込み直してから更新する。取り込み直さないと、その chunk は検索に出なくなる。
- 章節が 0 でないときは、更新の前に、その文書の章節を画面で保存し直す（新しい形で保存される）。

## 更新

[共通の更新手順](../../deployment.md) に従う。追加の操作は無い。

## 戻し方

旧版のアプリケーションに戻すだけでよい（データは変えていない）。
