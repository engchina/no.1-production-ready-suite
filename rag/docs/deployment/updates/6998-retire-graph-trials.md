# 既存環境の更新手順（#6998 Graph の型の提案と試し抽出、設定の取り込みと書き出しの廃止）

ナレッジベースの Graph から「型の提案と試し抽出」と「設定の取り込みと書き出し」を削除した。全件構築、公開、訂正、Graph 検索は変えない。

- **migration**: `20261221_6998_retire_graph_trials` は `RAG_KB_GRAPH_TRIALS`・`RAG_KB_GRAPH_TRIAL_EVENTS` を行ごと削除し、`RAG_ROLE_PERMISSIONS` から `rag.graph.suggest`・`rag.graph.preview` を削除する。破壊的の印があり、**承認つきの更新が済むまで RAG と Agent の画面は使えない**。
- **権限**: この 2 つの権限だけで Graph を開いていた利用者は、設定を見られなくなる。必要なら `rag.graph.edit` などを付ける。
- **利用量**: 過去の試行の回数・文字数は `RAG_GLOBAL_GRAPH_RESERVATIONS` に残り、更新した日の上限にも数える。

## 更新の前（旧版のまま）

試行が抽出用のオブジェクトを作っている場合、その名前は試行の表にしか無い。旧版の保守処理が回収を終えてから更新する。

1. 新しい試行を止める（対象ロールから上の 2 つの権限を外す）。
2. アプリケーション用の DB ユーザーで次を実行し、0 を確認する。0 でなければ、旧版の API を動かしたまま 5 分以上待って確認し直す。

```sql
SELECT COUNT(*) AS pending_trials FROM rag_kb_graph_trials t
WHERE (t.state = 'RUNNING' AND t.lease_until > SYSTIMESTAMP)
   OR (t.graph_name IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM rag_kb_graph_trial_events e
        WHERE e.knowledge_base_id = t.knowledge_base_id AND e.build_id = t.build_id
          AND e.step_code = 'CANDIDATE_RECLAIMED'));
```

3. 記録が必要なら 2 つの表を export する。削除後は復元できない。

## 更新

[共通の更新手順](../../deployment.md) に従い、「作成・更新」で破壊的な変更を承認する。OCI Compute では `sudo platform/deploy/suite-update.sh` の後に次を実行し、`sudo platform/deploy/suite-restart.sh` で確かめる。

```bash
sudo -u ragsvc HOME=/var/lib/production-ready-rag .venv/bin/python -m app.rag.system_schema_cli initialize --allow-destructive
```

未回収の試行が残っていると、migration は何も削除せずに `ORA-20001` で止まる。旧版に戻して回収を終えてから、更新をやり直す。オブジェクトを名前だけで手動削除しない。

## 確認

次がどちらも 0 になる。

```sql
SELECT COUNT(*) FROM user_tables
WHERE table_name IN ('RAG_KB_GRAPH_TRIALS', 'RAG_KB_GRAPH_TRIAL_EVENTS');
SELECT COUNT(*) FROM rag_role_permissions
WHERE permission_code IN ('rag.graph.suggest', 'rag.graph.preview');
```

## 戻し方

migration の適用前なら、旧版のアプリケーションに戻すだけでよい。適用後に旧版へ戻すと、旧版は試行の表を参照する構築の見積もりと保守処理で失敗する。先に旧版の `20261216_6576_graph_trials` の SQL で空の表を作り直し、必要な権限を付け直す。消した試行の記録と権限の付与は戻らない。
