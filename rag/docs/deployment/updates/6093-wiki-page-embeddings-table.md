# 既存環境の更新手順（#6093 Wiki の案内の埋め込みを細い表 RAG_WIKI_PAGE_EMBEDDINGS へ分ける）

Wiki の案内の埋め込み（`VECTOR(1536, FLOAT32)`。約 6KB）を、案内の行（`RAG_WIKI_PAGES`）から埋め込みだけの表 `RAG_WIKI_PAGE_EMBEDDINGS`（`NOCOMPRESS`。1 行が 1 block に収まる）へ移す。chunk の埋め込み（#5241）と同じ形にする。案内の行に埋め込みを置くと 1 行が複数の block にまたがり、Wiki 検索の近い順の読取（索引を使わない全表走査）が行の続きをたどる。検証環境の Autonomous AI Database で、その読取が一時的に `ORA-01410` になり、Wiki 検索が HTTP 500 になった。

- **migration**: `20261202_6093_wiki_page_embeddings` が新しい表を作り、既存の埋め込みを主キーで 1 行ずつ写してから、`RAG_WIKI_PAGES` の `EMBEDDING` 列を削除する。列の削除があるので破壊的の印があり、承認つきの更新（下の「既存環境の更新手順の共通の注意」）が要る。**承認するまで、RAG の画面はシステムテーブルの更新の案内で止まる。** 本番（OCI Compute）は `sudo platform/deploy/suite-update.sh` の後に次を実行し、もう一度 `suite-update.sh`（または `suite-restart.sh`）で確かめる。

  ```bash
  sudo -u ragsvc HOME=/var/lib/production-ready-rag .venv/bin/python -m app.rag.system_schema_cli initialize --allow-destructive
  ```

- **データ**: 埋め込みの値は新しい表に残る。案内・同じ文書の依存・別の文書への参照・公開の状態は変わらない。Wiki の作り直し・再埋め込みは要らない。途中で止まっても、同じコマンドで流し直せる（写し済みの行は飛ばす）。
- **適用の前**: Wiki の構築が動いていないことを確かめる（列の削除は `RAG_WIKI_PAGES` の全行を書き換える）。戻す必要があるなら、先に `RAG_WIKI_PAGES` を書き出す。
- **確かめ方**: 適用の後、次の 2 つの件数が同じになる（公開済みの案内はすべて埋め込みを持つ）。

  ```sql
  SELECT COUNT(*) FROM rag_wiki_pages p JOIN rag_wiki_documents w
    ON w.document_id = p.document_id AND w.published_fingerprint = p.source_fingerprint;
  SELECT COUNT(*) FROM rag_wiki_page_embeddings e JOIN rag_wiki_pages p ON p.page_id = e.page_id
    JOIN rag_wiki_documents w
    ON w.document_id = p.document_id AND w.published_fingerprint = p.source_fingerprint;
  ```

- **設定**: 変更なし。
