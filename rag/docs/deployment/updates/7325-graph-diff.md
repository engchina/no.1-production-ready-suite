# 既存環境の更新手順（#7325 Graph の「差分を反映」）

ナレッジベースの Graph に、変わったファイルだけを反映する「差分を反映」を足した。

- **migration**: 無い。画面は止まらない。
- **保存済みの Graph**: 変わらない。検索とチャットもそのまま使える。以前の Graph では「差分を反映」を使えないので、一度「Graph を再構築」を押す（全文書の抽出の料金がかかる）。次から差分だけを反映できる。
- **API**: `POST /api/knowledge-bases/{id}/graph/builds` に `kind`（`full` / `diff`。既定 `full`）、構築履歴に `kind` と `diff`、`GET …/graph/overview` に `diff_blocked`・`failed_files`・`diff_unfinished` を足した。差分の反映の取り消しは 409 になる。
- **DB**: 新しく構築した Graph 1 つにつき、スケジューラーのジョブ 2 つ（1 分間隔）・トリガー・キューが増える。Graph を削除するか再構築で置き換わると消える。
- **権限**: 既定の DB の利用者（`PDB_DBA`）では追加の作業は無い。権限を絞った利用者で `CREATE JOB`・`CREATE TRIGGER` が足りないと、更新した後は「Graph を構築」「Graph を再構築」も始められず、画面に理由が出る。Graph の作成に失敗したら、`DBMS_AQ`・`DBMS_AQADM` の実行権限も確かめる（[Graph の運用](../../graph-operations.md#データベースと権限を準備する)の手順 4）。今ある Graph の検索は続けられる。
- **システムテーブルの全再作成**: 先に全 KB の Graph を消す。使っていない残りから消し、構築中か、消せない Graph があるときは、使用中の Graph とテーブルを残して止まる。画面に理由が出る。[片付ける手順](../../graph-operations.md#削除できない-graph-を片付ける)。

## 更新

[共通の更新手順](../../deployment.md) に従う。実行中の構築が無いときに行う。

## 確認

1. 合成の文書だけの小さなナレッジベースで「Graph を再構築」を押し、終わると「差分を反映」が出る（変更が無い間は押せない）。
2. 文書を 1 件足して「差分を反映」を押す。2〜3 分で構築履歴の「種類」が「差分（追加 1・削除 0・更新 0）」、状態が「公開済み」になる。

## 戻し方

**旧版に戻す前に、この版で構築した Graph を削除する。** 旧版でも検索はできるが、置き換えた後や削除のときに DB の Graph を回収できず、1 分ごとのジョブと表が残り続ける。

1. 構築と反映が動いていないことを、構築履歴で確かめる。
2. この版で構築か再構築をした KB の「Graph」→「構築」で「Graph を削除」を押す。残りの件数が出たときは、定期の回収（5 分ごと）が終わるのを待つ。対象は次の SQL で分かる。

   ```sql
   SELECT knowledge_base_id FROM rag_kb_graph_builds b
   WHERE graph_name IS NOT NULL AND JSON_VALUE(usage_json, '$.result_digest') IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM rag_kb_graph_build_events e
       WHERE e.build_id = b.build_id AND e.step_code = 'CANDIDATE_RECLAIMED');
   ```

3. 上の SQL が 0 件になり、次の SQL も 0 件になったら、旧版に戻す。

   ```sql
   SELECT job_name FROM user_scheduler_jobs WHERE job_name LIKE 'AI$GRAPH$%RAG\_G\_%' ESCAPE '\';
   ```

4. 使う KB の Graph を、旧版でもう一度構築する。構築履歴と文書は残る。
