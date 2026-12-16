# 既存環境の更新手順（#6494 KB ごとの Graph 構築の保存先）

[共通の更新手順](../../deployment.md) に従い、RAG システムテーブルの「作成・更新」を実行する。移行 `20261216_6494_graph_builds` は、未作成の表と索引だけを追加する。既存の KB・文書・Wiki・プロファイルは書き換えず、モデルの呼び出しも発生しない。

更新後にシステムテーブルの状態が正常であることと、次の SQL が 4 を返すことを確認する。

```sql
SELECT COUNT(*) FROM user_tables
WHERE table_name IN ('RAG_KB_GRAPH_CONFIGS', 'RAG_KB_GRAPH_BUILDS',
                     'RAG_KB_GRAPH_HEADS', 'RAG_KB_GRAPH_BUILD_EVENTS');
```

中断時は同じ更新を再実行する。アプリケーションを以前の版に戻す場合も、追加した表は削除しない。今回の更新だけでは構築は開始されない。
