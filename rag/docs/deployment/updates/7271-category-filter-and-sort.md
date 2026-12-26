# 既存環境の更新手順（#7271 分類の複数選択・文書の一覧の並べ替え・原本のダウンロード）

文書の分類を複数選んで検索できるようにし、文書の一覧に「分類」「更新日時」の列・並べ替え・分類の一括の変更を足した。根拠の画面では、どの形式でも原本をダウンロードできる。

- **migration**: `20261226_7271_document_info_updated_at` が `RAG_DOCUMENTS` に `INFO_UPDATED_AT`（空のまま）を足す。破壊的ではなく、承認は要らない。索引の作り直しも要らない。RAG と Agent の画面は、更新（下の「更新」）が済むまで使えない。
- **更新日時**: 文書の情報（分類・新しい版・ナレッジベースへの所属）か取り込みが最後に変わった時刻。更新の前の情報の変更は残っていないので、既存の文書は、アップロード・取り込み・置き換えのうち最後の時刻になる。
- **API**: `GET /api/documents` と `/api/documents/ids` に `sort`・`order`、応答に `classification`・`updated_at` を足した。`q` は分類の名前にも当たる。`POST /api/documents/classifications/bulk` と `POST /api/document-categories/outside` を足した。検索・チャット・Wiki 検索・Graph 検索の `filters` の分類は、名前 1 つか JSON の配列の文字列。今までの 1 つの名前は同じ結果になる。
- **MCP**: `rag_search` の `filters` の値に、名前の配列も渡せる。今までの文字列もそのまま使える。
- **権限**: 分類の一覧の読み取りを、チャット・Wiki 検索・Graph 検索の権限でもできるようにした。`document_count` は「文書の分類」の画面の権限があるときだけ返し、無ければ `null`。分類の一括の変更は、1 件の変更と同じ権限。
- **環境変数**: 変えない。

## 更新

[共通の更新手順](../../deployment.md) に従う。「作成・更新」で migration を当てる。Agent も根拠のダウンロードの位置が変わるので、3 製品を同時に更新する。

## 確認

1. 「文書インデックス」に「分類」「更新日時」の列が出て、見出しで並べ替えられる。
2. RAG 検索の「文書の分類で絞り込む」で大分類を 2 つ選ぶと、どちらかの文書が当たる。
3. 回答の「根拠を表示」で PDF を開くと、右上に「原本をダウンロード」が出る。

## 戻し方

RAG と Agent を旧版に戻し、次を実行する。分類だけで絞った質問の記録を旧版は読めず、その会話を開けないため。質問と回答は残り、分類の記録だけが消える。

```sql
UPDATE rag_messages SET file_scope_json = NULL
WHERE file_scope_json IS NOT NULL AND JSON_VALUE(file_scope_json, '$.method') IS NULL;
COMMIT;
```

足した列は残っていても旧版の動作に影響しない。実行履歴の分類の条件は、複数選んだものが旧版では JSON の文字のまま出る。
