# 既存環境の更新手順（#6998 Graph の型の提案と試し抽出、設定の取り込みと書き出しの廃止）

ナレッジベースの Graph から「型の提案と試し抽出」と「設定の取り込みと書き出し」を削除した。全件構築、公開、訂正、Graph 検索は変えない。

- **migration**: `20261221_6998_retire_graph_trials` は `RAG_KB_GRAPH_TRIALS`・`RAG_KB_GRAPH_TRIAL_EVENTS` を行ごと削除し、`RAG_ROLE_PERMISSIONS` から `rag.graph.suggest`・`rag.graph.preview` を削除する。破壊的の印があり、**承認つきの更新が済むまで RAG と Agent の画面は使えない**。
- **権限**: この 2 つの権限だけで Graph を開いていた利用者は、設定を見られなくなる。必要なら `rag.graph.edit` などを付ける。
- **利用量**: 過去の試行の回数・文字数は `RAG_GLOBAL_GRAPH_RESERVATIONS` に残り、更新した日の上限にも数える。この表は[後の更新（#7043）](./7043-graph-limits.md)で削除する。

## 更新の前（旧版のまま）

試行が抽出用のオブジェクトを作っている場合、その名前は試行の表にしか無い。旧版の保守処理が回収を終えてから更新する。

1. 実行中の全件構築が無いことを確認する（0 件）。次の手順で設定を変えると、実行中の構築は受付時の条件と合わなくなって失敗し、抽出の費用が無駄になる。終わるまで待つ。

```sql
SELECT COUNT(*) AS active_builds FROM rag_kb_graph_builds
WHERE state IN ('QUEUED', 'RUNNING', 'CANCELLING');
```

2. 新しい試行を止める。モデル設定で Graph の「金額を事前に確定できない場合も実行を許可する」を外し、`GET /api/settings/graph-policy` の `can_start` が `false` になったことを確認する。この間は全件構築も始められない。更新の後に元の設定へ戻す（KB 管理者は試行の権限を引き継ぐので、2 つの権限を外すだけでは止まらない）。
3. アプリケーション用の DB ユーザーで次を実行し、0 を確認する。0 でなければ、旧版の API を動かしたまま 5 分以上待って確認し直す。何度待っても減らないときは、下の「回収できない試行が残るとき」に従う。

```sql
SELECT COUNT(*) AS pending_trials FROM rag_kb_graph_trials t
WHERE (t.state = 'RUNNING' AND t.lease_until > SYSTIMESTAMP)
   OR (t.graph_name IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM rag_kb_graph_trial_events e
        WHERE e.knowledge_base_id = t.knowledge_base_id AND e.build_id = t.build_id
          AND e.step_code = 'CANDIDATE_RECLAIMED'));
```

4. 記録が必要なら 2 つの表を export する。削除後は復元できない。

### 回収できない試行が残るとき

旧版の保守処理は、所有関係か DB 側の処理の終了を確かめられないオブジェクトを自動で回収しない（作成の途中で失敗した場合など）。次の順に確かめ、1 件ずつ処理する。**確かめられない項目があれば削除せずに止め、旧版のまま使う。**

1. 残った行を調べる。`graph_name` が `RAG_G_` と 16 進 20 文字で、`CANDIDATE_RESERVED` の記録があることを確認する。この SQL は終わった試行だけを返す。`RUNNING` の試行は手で処理せず、終わるか、期限切れとして記録されるまで待つ。

```sql
SELECT t.knowledge_base_id, t.build_id, t.state, t.graph_name,
       (SELECT LISTAGG(e.step_code, ',') WITHIN GROUP (ORDER BY e.event_no)
        FROM rag_kb_graph_trial_events e
        WHERE e.knowledge_base_id = t.knowledge_base_id AND e.build_id = t.build_id) AS steps
FROM rag_kb_graph_trials t
WHERE t.state IN ('DONE', 'FAILED') AND t.lease_token IS NULL
  AND t.graph_name IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM rag_kb_graph_trial_events e
  WHERE e.knowledge_base_id = t.knowledge_base_id AND e.build_id = t.build_id
    AND e.step_code = 'CANDIDATE_RECLAIMED');
```

2. 同じ名前を全件構築が使っていないこと（0 件）と、その名前を含むオブジェクトの一覧を確認する。

```sql
SELECT COUNT(*) FROM rag_kb_graph_builds WHERE graph_name = :graph_name;
SELECT object_name, object_type, created FROM user_objects WHERE INSTR(object_name, :graph_name) > 0;
```

3. Graph の状態を確認する。`does not exist` なら 5 へ進む。処理が続いている状態なら、終わるまで待つ。

```sql
SELECT DBMS_AI_GRAPHRAG.GET_KNOWLEDGE_GRAPH_STATUS(kg_name => :graph_name) FROM dual;
```

4. 処理が終わっていれば Graph を削除し、3 と 2 の一覧で消えたことを確認する。

```sql
BEGIN DBMS_AI_GRAPHRAG.DROP_KNOWLEDGE_GRAPH(kg_name => :graph_name); END;
/
```

5. 原文の写しの表（`<graph_name>_S`）が一覧に残っていれば、列が抽出用の原文（`CONTENT` を含む）であることを確認して `DROP TABLE "<graph_name>_S" PURGE` を実行する。ほかのオブジェクトが残る場合は、ここで止める。
6. 2 の一覧が 0 件になったら、回収済みと記録して、上の件数を確認し直す。

```sql
INSERT INTO rag_kb_graph_trial_events
  (knowledge_base_id, build_id, event_no, actor_uuid, step_code)
SELECT :kb, :build, NVL(MAX(event_no), 0) + 1, 'graph-maintenance', 'CANDIDATE_RECLAIMED'
FROM rag_kb_graph_trial_events WHERE knowledge_base_id = :kb AND build_id = :build;
COMMIT;
```

## 更新

[共通の更新手順](../../deployment.md) に従い、「作成・更新」で破壊的な変更を承認する。OCI Compute では `sudo platform/deploy/suite-update.sh` の後に次を実行し、`sudo platform/deploy/suite-restart.sh` で確かめる。

```bash
sudo -u ragsvc HOME=/var/lib/production-ready-rag .venv/bin/python -m app.rag.system_schema_cli initialize --allow-destructive
```

未回収の試行が残っていると、migration は何も削除せずに `ORA-20001` で止まる。旧版に戻して回収を終えてから（上の「更新の前」）、更新をやり直す。オブジェクトを名前だけで手動削除しない。

## 確認

次がどちらも 0 になる。

```sql
SELECT COUNT(*) FROM user_tables
WHERE table_name IN ('RAG_KB_GRAPH_TRIALS', 'RAG_KB_GRAPH_TRIAL_EVENTS');
SELECT COUNT(*) FROM rag_role_permissions
WHERE permission_code IN ('rag.graph.suggest', 'rag.graph.preview');
```

## 戻し方

migration の適用前なら、旧版のアプリケーションに戻すだけでよい。適用後に旧版へ戻すと、システムテーブルの不足と判定され、RAG と Agent の画面が止まる。旧版の「作成・更新」を実行すると、空の試行の表と索引が作り直される。必要な権限は付け直す。続けて、適用の記録からこの migration の行を消す。残したまま新しい版へ更新し直すと、未回収の試行の確認も承認も無しに表が消える。

```sql
DELETE FROM rag_schema_migrations WHERE migration_name = '20261221_6998_retire_graph_trials';
COMMIT;
```

消した試行の記録と権限の付与は戻らない。
