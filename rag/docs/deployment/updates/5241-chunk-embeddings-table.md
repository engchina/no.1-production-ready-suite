# 既存環境の更新手順（#5241 埋め込みを細い表 RAG_CHUNK_EMBEDDINGS へ分ける）

chunk の埋め込み（`VECTOR(1536, FLOAT32)`。1 行約 6KB）を `RAG_CHUNKS.EMBEDDING` から新しい表 `RAG_CHUNK_EMBEDDINGS`
（`chunk_id`・`embedding`。`NOCOMPRESS`）へ移した。範囲の解決は `RAG_CHUNKS_DOCUMENT_IDX`
（`document_id, chunk_index, chunk_set_id, native_scope_id, chunk_id`）だけで、距離順の読み（`vector_exact`）は
`RAG_CHUNKS_NATIVE_SCOPE_IDX`（`native_scope_id, chunk_index, chunk_id, document_id`）と埋め込みの表の行だけで済み、
chain した chunk の行の全 piece を読まない。原生 hybrid 索引（`RAG_CHUNKS_HYBRID_IDX`）の JSON（本文と埋め込み）は
変えず、埋め込みの表の trigger（`RAG_CHUNK_EMBEDDINGS_HYBRID_SYNC`）が以後の書き込みを同期する。

1. **適用の前に vector memory の空きと必要量を確かめる**（#5261）。更新の最後に作り直す HNSW 索引
   （`RAG_CHUNKS_EMBEDDING_HNSW_IDX`）は vector memory（Vector Pool）に載り、同じ DB のほかの
   schema の HNSW 索引と空きを分け合う。足りないと、表・列・範囲の索引の更新と台帳の記録が済んだ後に `ORA-51995` で止まり、
   `status` は `partial` のまま残る。ADMIN（`V$` を読める DB ユーザー）で次を確かめる。

   ```sql
   -- Vector Pool の大きさと使用量（MB）。空き = ALLOC - USED
   SELECT pool, ROUND(alloc_bytes / 1048576) AS alloc_mb, ROUND(used_bytes / 1048576) AS used_mb, populate_status
   FROM v$vector_memory_pool;
   -- vector memory に載っている HNSW 索引（ほかの schema の分も出る）
   SELECT owner, index_name, ROUND(allocated_bytes / 1048576) AS allocated_mb, ROUND(used_bytes / 1048576) AS used_mb
   FROM v$vector_index;
   ```

   必要量は、RAG のアプリ用の DB ユーザーで、更新の前の表と列から `DBMS_VECTOR.INDEX_VECTOR_MEMORY_ADVISOR` で見積もる
   （`neighbors` は今の索引のビルド。既定は 48。式と件数からの見積もりは [oracle-hnsw-vector-index.md](../../oracle-hnsw-vector-index.md)
   「Vector Pool メモリ設計」）。運用設定 › システムテーブルの画面も、HNSW 索引ごとの「見込みの必要量 / 今の空き」を
   同じ advisor と `V$VECTOR_MEMORY_POOL`・`V$VECTOR_INDEX` で出す（#5278。権限・ビューが無い環境では「取得できません」）。

   ```sql
   VARIABLE response_json CLOB;
   EXEC DBMS_VECTOR.INDEX_VECTOR_MEMORY_ADVISOR(USER, 'RAG_CHUNKS', 'EMBEDDING', 'HNSW', '{"neighbors":48}', :response_json);
   PRINT response_json;
   ```

   更新は旧い表の HNSW 索引を消してから新しい表に作るので、旧い索引が `v$vector_index` に載っていればその分は空く。
   空き（旧い索引の分を含む）が見積もりより少なければ、適用の前に次のどれかを選ぶ。Autonomous Database Serverless では
   SGA のパラメータ（`vector_memory_size` を含む）を明示的に設定できず、Vector Pool は HNSW 索引に合わせて SGA の中で
   自動で増減する（[Vector Memory Management](https://docs.oracle.com/en/database/oracle/oracle-database/26/nfcoa/vector-memory-management.html)）。
   そのため `vector_memory_size` を上げる方法は使えない。
   - ECPU を増やす（SGA が増え、Vector Pool に使える上限も増える）。ECPU の数と Vector Pool の大きさの対応は公式文書に
     記載が無い。観測（公式ではない）: 配備環境で 2 ECPU では `ORA-51995` で作れなかった HNSW 索引が、4 ECPU にしたら作れた。
   - 同じ DB の使っていない HNSW 索引を消す（ほかの schema の検証用の索引など。消す前に使っていないことを確かめる）。
   - HNSW 索引を作らずに、既定の検索の実行方式（Oracle Hybrid Vector Index）で使う。この方式は HNSW 索引を使わないので
     検索は動く。ただし HNSW 索引は schema の必須の object のままで、`status` は `partial`、配備の確認は schema の NG を
     出し続ける。「ベクトル検索＋Oracle Text個別実行」の距離順（`FETCH APPROX`）は厳密な距離の計算になり遅くなる。
     空きができたら `initialize` を流し直して HNSW 索引を作る。

   `ORA-51995` で止まったときは、CLI の `initialize` の `error_message`・`status` の `operation_state.last_error_detail`・
   配備の確認の要約・システムテーブル管理の画面の「前回の操作が完了していません」に、作れなかった索引と既定の検索への影響が
   出る（`missing_objects` は HNSW 索引だけ）。上のどれかで空きを作ってから、`initialize`（台帳は記録済みなので
   `--allow-destructive` は要らない）を流し直す。
2. **取込を止めてから更新する**（取込 job・業務ガイドの取込が無いことを確かめる）。migration
   `20261117_5241_chunk_embeddings` は `RAG_CHUNKS` の列を削除するので承認（CLI の `--allow-destructive`・画面の確認ダイアログ）が
   要る（上の「既存環境の更新手順の共通の注意」）。適用の前に `RAG_CHUNKS` を書き出す（Data Pump など）。

   ```bash
   sudo -u ragsvc HOME=/var/lib/production-ready-rag .venv/bin/python -m app.rag.system_schema_cli initialize --allow-destructive
   ```

   更新は次の順に進む（再取込・再埋め込みは要らない。埋め込みの値は SQL でそのまま写す）。
   1. 表 `RAG_CHUNK_EMBEDDINGS` と trigger を作る。
   2. 埋め込みを `INSERT ... SELECT` で写す（写す間は `RAG_CHUNK_EMBEDDINGS_HYBRID_SYNC` を止め、原生索引の JSON を書き換えない）。
   3. `RAG_CHUNKS_EMBEDDING_HNSW_IDX` を消し、`ALTER TABLE rag_chunks DROP COLUMN embedding` で列を消す（全行を書き換える）。
   4. trigger を作り直し、範囲の 2 つの索引を新しい定義で作り直す。
   5. 検索の索引（`RAG_CHUNKS_EMBEDDING_HNSW_IDX`）を新しい表に作り直す（同じ名前。既定の検索精度の推奨ビルド。
      画面で別のビルドにしていた環境は、「取込・検索・回答設定 > 検索インデックス」の再作成の SQL を当て直す）。
   途中で止まっても、同じコマンドを流し直せば続きから進む（写した行は二重に入れない）。

   所要時間の目安: テスト専用の DB ユーザー（合成の約 3.4 万 chunk、開発の ADB・OCPU 1）で、更新全体が 12.5 分と 21 分
   （2 回）。2・3 の写しと列の削除は 23 秒で、大半は 5 の HNSW の作成（2 回目は原生索引の整理の job と CPU を取り合った）。
   chunk の数にほぼ比例すると見込む（未確認）。HNSW の作成中も検索は原生索引（既定）で動く。
3. 確かめる: `system_schema_cli status` が `ready`、次の 2 つの件数が同じ（埋め込みのある chunk の数）。

   ```sql
   SELECT COUNT(*) FROM rag_chunk_embeddings;
   SELECT COUNT(*) FROM rag_chunks c WHERE JSON_EXISTS(c.hybrid_payload, '$.embedding');
   ```

4. 列の削除は表の領域を返さず、既存の chunk の行の chain も残る（範囲の解決と距離順の読みは chunk の行を読まないので、
   この 2 つの速さには影響しない。全文の命中など、行を ID で読む数百行には残る）。更新の後に取り込む行は chain しない。
   領域を返すには、取込を止めて `ALTER TABLE rag_chunks MOVE NOCOMPRESS` と全索引の作り直し（原生索引・全文索引の再作成を
   含む）が要る。この PR の更新は行わない（必要なら別に計画する）。
5. 失敗したときに戻す（旧版の backend に戻す前に、取込を止めて流す。埋め込みは新しい表から書き戻す）:

   ```sql
   ALTER TABLE rag_chunks ADD (embedding VECTOR(1536, FLOAT32));
   UPDATE rag_chunks c
   SET c.embedding = (SELECT e.embedding FROM rag_chunk_embeddings e WHERE e.chunk_id = c.chunk_id)
   WHERE EXISTS (SELECT 1 FROM rag_chunk_embeddings e WHERE e.chunk_id = c.chunk_id);
   COMMIT;
   DROP INDEX rag_chunks_embedding_hnsw_idx;
   DROP TABLE rag_chunk_embeddings PURGE;
   DELETE FROM rag_schema_migrations WHERE migration_name = '20261117_5241_chunk_embeddings';
   COMMIT;
   ```

   その後、旧版の backend を配置して `system_schema_cli initialize` を流す（旧版の trigger と `RAG_CHUNKS` の HNSW 索引を作り直す）。
   書き戻しの `UPDATE` は、commit で原生索引（`RAG_CHUNKS_HYBRID_IDX`）の全行の再同期を起こす（`rag_chunks` の行の更新は、
   更新した列によらず原生索引の同期の対象になる）。上のテスト専用の DB ユーザーでは、書き戻しと再同期で 1 時間を超え、
   旧版の `initialize` に 21 分かかった。速く戻したいときは、適用の前に書き出したデータから復元する。
   列の削除の前に止まった場合（`RAG_CHUNKS.EMBEDDING` が残っている）は、`DROP TABLE rag_chunk_embeddings PURGE` と台帳の行の
   削除だけでよい。
