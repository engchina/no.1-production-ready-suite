# 既存環境の更新手順（#5484 文書構造索引を取込で作らず KB の画面の手動の構築だけにする）

文書構造索引は取込のときに作らず、ナレッジベースの詳細の「文書構造索引の構築」の「既存文書に構築」で手動で構築するだけにした。
構築の有無の設定（設定のナビの「文書構造索引」・`RAG_GRAPH_PROFILE`・文書レシピの `graph_profile`・KB ごとの「構築する / 構築しない」）を削除した。

- **migration・DDL は無い。** 表（`rag_graph_*`・`rag_structure_index_*`）と構築済みの索引はそのまま残り、文書構造グラフでそのまま見られる。
- **環境変数**: `backend/.env` の `RAG_GRAPH_PROFILE` は読まない（残っていても起動は止まらない。消してよい）。
- **保存済みの値**: 文書レシピ・KB・取込ジョブの `graph_profile` と、KB の `retrieval_config.structure_index_enabled` は読み込みで捨てる（次の保存で消える）。
- **API**: `GET` / `PATCH /api/settings/graph` と、KB の `GET` / `PUT /api/knowledge-bases/{kb}/structure-index`（構築の有無の設定）を削除した。構築の計画・ジョブ（`…/structure-index/plan`・`…/structure-index/job`）と文書構造グラフ（`…/graph/*`）は変わらない。
- **権限**: メニュー権限 `menu.settings_graph` を削除した。保存済みのロールの値はカタログに無い code として読み捨てる。
- **動作**: KB を編集できる利用者は、設定に関わらず「既存文書に構築」を実行できる。取込の後に索引が要るときは、KB の画面から構築する（取込のたびには作らない）。
- 本番（OCI Compute）は `sudo platform/deploy/suite-update.sh` だけ。
