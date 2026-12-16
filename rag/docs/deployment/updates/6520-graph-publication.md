# 既存環境の更新手順（#6520 Graph の公開データ）

[共通の更新手順](../../deployment.md) に従い、RAG システムテーブルの「作成・更新」を実行する。移行 `20261216_6520_graph_publication` は公開用の実体・関係の表と、端点を引く索引を追加する。既存の構築・文書・公開先は変更しない。中断時は同じ更新を再実行する。

更新後にシステムテーブルの状態が正常であり、次の SQL が 4 を返すことを確認する。

```sql
SELECT COUNT(*) FROM user_objects WHERE status = 'VALID' AND object_name IN
('RAG_KB_GRAPH_NODES', 'RAG_KB_GRAPH_EDGES',
 'IX_RAG_KB_GRAPH_EDGE_SOURCE', 'IX_RAG_KB_GRAPH_EDGE_TARGET');
```

アプリケーションを以前の版に戻す場合も表と索引を残す。公開履歴と現行版を保つため、公開先を手動で書き換えない。
