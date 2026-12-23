# 既存環境の更新手順（#7043 Graph の 1 日の実行回数・1 回と 1 日の文字数の上限の廃止）

Graph の構築の「1 日の実行回数」「1 回の文字数」「1 日の文字数」の上限を、画面・API・受付の判定から削除した。同時実行数・タイムアウト・1 回の文書数の上限と、構築の履歴に出る文書数・文字数は変えない。

- **migration**: `20261223_7043_graph_limits` は `RAG_GLOBAL_GRAPH_POLICY` の設定から 3 つの値を削除し、当日の合計を数えるための表 `RAG_GLOBAL_GRAPH_RESERVATIONS` を行ごと削除する。破壊的の印があり、**承認つきの更新が済むまで RAG と Agent の画面は使えない**。
- **料金**: 1 日の合計の上限が無くなる。構築を止めておく環境では、抽出モデル ID を空にする。
- **API**: `PATCH /api/settings/graph-policy` へ `max_daily_runs`・`max_characters`・`max_daily_characters` を送ると 422 になる。

## 更新の前（旧版のまま）

1. 実行中の全件構築が無いことを確認する（0 件）。設定の版が上がるため、実行中の構築は受付時の条件と合わなくなって失敗する。終わるまで待つ。

```sql
SELECT COUNT(*) AS active_builds FROM rag_kb_graph_builds
WHERE state IN ('QUEUED', 'RUNNING', 'CANCELLING');
```

2. 元の設定に戻す可能性があるなら、`GET /api/settings/graph-policy` の応答を控える。日ごとの消費の記録が必要なら `RAG_GLOBAL_GRAPH_RESERVATIONS` を export する。削除後は復元できない。

## 更新

[共通の更新手順](../../deployment.md) に従い、「作成・更新」で破壊的な変更を承認する。OCI Compute では `sudo platform/deploy/suite-update.sh` の後に次を実行し、`sudo platform/deploy/suite-restart.sh` で確かめる。

```bash
sudo -u ragsvc HOME=/var/lib/production-ready-rag .venv/bin/python -m app.rag.system_schema_cli initialize --allow-destructive
```

## 確認

次がどちらも 0 になる。

```sql
SELECT COUNT(*) FROM user_tables WHERE table_name = 'RAG_GLOBAL_GRAPH_RESERVATIONS';
SELECT COUNT(*) FROM rag_global_graph_policy WHERE JSON_EXISTS(policy_json, '$.max_daily_runs')
  OR JSON_EXISTS(policy_json, '$.max_characters') OR JSON_EXISTS(policy_json, '$.max_daily_characters');
```

## 戻し方

migration の適用前なら、旧版のアプリケーションに戻すだけでよい。適用後に旧版へ戻すと、システムテーブルの不足と判定され、RAG と Agent の画面が止まる。旧版の「作成・更新」を実行すると、空の予約の表と索引が作り直される。続けて、控えた値（控えが無ければ次の初期値）を設定の行に足し、適用の記録からこの migration の行を消す。設定の行が無い環境では UPDATE は 0 件でよい。

```sql
UPDATE rag_global_graph_policy
SET policy_json = JSON_TRANSFORM(policy_json,
      SET '$.max_daily_runs' = 100,
      SET '$.max_characters' = 10000000,
      SET '$.max_daily_characters' = 100000000),
    revision = revision + 1, updated_at = SYSTIMESTAMP;
DELETE FROM rag_schema_migrations WHERE migration_name = '20261223_7043_graph_limits';
COMMIT;
```

消した予約の記録は戻らない。戻した日の合計は 0 から数え直す。
