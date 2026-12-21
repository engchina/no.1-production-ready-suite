# 既存環境の更新手順（#6576 Graph の試行）

> **廃止**: 型の提案と試し抽出は #6998 で削除した。新しい版では[廃止の手順](./6998-retire-graph-trials.md)に従う。以下は当時の版の記録。

[共通の更新手順](../../deployment.md) に従い、RAG システムテーブルの「作成・更新」を実行する。移行 `20261216_6576_graph_trials` は試行とその回収記録の表、同じ KB での重複実行を防ぐ索引を追加する。既存の文書や公開版に変更は加えない。中断時は同じ更新を再実行する。

次の SQL が 3 を返すことを確認する。

```sql
SELECT COUNT(*) FROM user_objects WHERE status = 'VALID' AND object_name IN
('RAG_KB_GRAPH_TRIALS', 'RAG_KB_GRAPH_TRIAL_EVENTS', 'UX_RAG_KB_GRAPH_TRIAL_ACTIVE');
```

試行の実行には構築と同じモデル設定と費用の承認が必要。型の提案では DBMS_VECTOR_CHAIN を呼び出し、埋め込みは行わない。試行中の障害で回収を確認できない場合は、実行者と記録されたオブジェクトの所有関係を確認する。名前だけで手動削除しない。旧版に戻すときは追加した表と索引を残す。
