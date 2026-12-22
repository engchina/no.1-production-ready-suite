# 既存環境の更新手順（#7004 Graph の費用の許可・上限額と、検索方法「自動」の廃止）

Graph の共通設定から「金額を事前に確定できない場合も実行を許可する」と「費用の上限（米ドル）」を、構築の前の同意、Select AI・ベクトル検索・起点の推薦の料金の確認とともに削除した。Graph 検索の方法「自動」も削除し、既定を同じ動きの「キーワード」にした。回数・文書数・文字数・時間枠の上限と、使用量の記録は変えない。

- **migration**: `20261222_7004_graph_cost_settings` は `RAG_GLOBAL_GRAPH_POLICY` の設定から 2 つの値を削除し、`RAG_RUN_HISTORY` の Graph 検索の方法 `auto` を `keyword` に直す。破壊的の印があり、**承認つきの更新が済むまで RAG と Agent の画面は使えない**。
- **止めていた環境**: 許可していないか上限額（0 を含む）がある環境は、更新の後も構築できないように、保存済みの抽出モデル ID を空にする。構築するときは、モデル設定で抽出モデル ID を入力し直す。
- **設定を DB に保存していない環境**: 環境変数の初期値を使い続ける。`RAG_GRAPH_ALLOW_UNKNOWN_COST` は読まれなくなる。`false` で構築を止めていた場合は、**更新の前に `RAG_GRAPH_GENERATION_MODEL` を空にする**。空にしないと、更新の後に構築できるようになる。
- **API**: `POST /api/graph/search` の `strategy` は `auto` を受け付けない（422）。`POST /api/graph/citations/recommend/preview` は削除した。`confirm_cost`・`token`・`accept_unknown_cost`・`accept_relation_mapping` を送ると 422 になる。

## 更新の前（旧版のまま）

1. 実行中の全件構築が無いことを確認する（0 件）。設定の版が上がるため、実行中の構築は受付時の条件と合わなくなって失敗する。終わるまで待つ。

```sql
SELECT COUNT(*) AS active_builds FROM rag_kb_graph_builds
WHERE state IN ('QUEUED', 'RUNNING', 'CANCELLING');
```

2. 元の設定に戻す可能性があるなら、`GET /api/settings/graph-policy` の応答を控える。

## 更新

[共通の更新手順](../../deployment.md) に従い、「作成・更新」で破壊的な変更を承認する。OCI Compute では `sudo platform/deploy/suite-update.sh` の後に次を実行し、`sudo platform/deploy/suite-restart.sh` で確かめる。

```bash
sudo -u ragsvc HOME=/var/lib/production-ready-rag .venv/bin/python -m app.rag.system_schema_cli initialize --allow-destructive
```

環境設定に `RAG_GRAPH_ALLOW_UNKNOWN_COST` があれば行を消す。

## 確認

次がどちらも 0 になる。`GET /api/settings/graph-policy` の `can_start` が、構築を許す環境では `true`、止めておく環境では `false` になる。

```sql
SELECT COUNT(*) FROM rag_global_graph_policy WHERE JSON_EXISTS(policy_json, '$.allow_unknown_cost');
SELECT COUNT(*) FROM rag_run_history WHERE surface = 'graph'
  AND JSON_VALUE(stages_json, '$.conditions.requested_strategy') = 'auto';
```

## 戻し方

migration の適用前なら、旧版のアプリケーションに戻すだけでよい。適用後に旧版へ戻すと、保存済みの設定に 2 つの値が無いため、旧版は Graph の設定を読めない。控えた値を使って設定の行に 2 つの値を足し、版を 1 つ上げる。

```sql
UPDATE rag_global_graph_policy
SET policy_json = JSON_TRANSFORM(policy_json,
      SET '$.allow_unknown_cost' = 'false' FORMAT JSON,
      SET '$.hard_cost_limit_usd' = 'null' FORMAT JSON),
    revision = revision + 1, updated_at = SYSTIMESTAMP;
DELETE FROM rag_schema_migrations WHERE migration_name = '20261222_7004_graph_cost_settings';
COMMIT;
```

履歴の `keyword` は `auto` に戻らない。動きは同じなので、表示の名前だけが変わる。
