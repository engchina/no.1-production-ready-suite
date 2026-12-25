# 既存環境の更新手順（#6545 Graph の修正履歴）

> **廃止**: 訂正の履歴は #7174 で削除した。新しい版では[廃止の手順](./7174-retire-graph-extras.md)に従う。以下は当時の版の記録。

[共通の更新手順](../../deployment.md) に従い、RAG システムテーブルの「作成・更新」を実行する。移行 `20261216_6545_graph_edits` は公開版に対する修正を履歴として記録する表を追加する。既存の公開先、原文と構築結果は変更しない。中断した場合は同じ処理を再実行する。

次の SQL が 1 を返すことを確認する。

```sql
SELECT COUNT(*) FROM user_objects WHERE object_type='TABLE'
AND object_name='RAG_KB_GRAPH_EDITS' AND status='VALID';
```

以前のアプリは非表示にした関係を含め、修正を適用しない。切り戻す場合は先に Graph の閲覧を停止する。履歴の表は削除しない。
