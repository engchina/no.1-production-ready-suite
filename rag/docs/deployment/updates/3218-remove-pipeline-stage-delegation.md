# 既存環境の更新手順（#3218 pipeline の段のサービスへの委譲を削除）

検索インデックス・文書構造索引の構築（#5484 で取込の段から外した）・安全チェック・評価の基準の段は、backend の中で実行する（`rag_pipeline_core` の決定論の解決）。段のサービス（`services/pipeline/{vector_index,graphrag,guardrail,evaluation}`）と、そこへ HTTP で委譲する仕組み（`app/clients/pipeline_stage.py`）を削除し、サービス管理の一覧からも外した。これらのサービスは配備の対象ではなく（systemd の unit も無い）、委譲の許可の既定が有効だったため、Chunk 作成の job ごとに接続に失敗して WARNING「pipeline stage service unavailable; falling back to in-process」を出していた。

- **環境変数**: 次は読まない（`backend/.env` に残っていても無視する。消さなくてもよい）。
  - `RAG_VECTOR_INDEX_SERVICE_ENABLED`・`RAG_VECTOR_INDEX_SERVICE_URL`・`RAG_GRAPH_SERVICE_ENABLED`・`RAG_GRAPH_SERVICE_URL`・`RAG_GUARDRAIL_SERVICE_ENABLED`・`RAG_GUARDRAIL_SERVICE_URL`・`RAG_EVALUATION_SERVICE_ENABLED`・`RAG_EVALUATION_SERVICE_URL`・`RAG_PIPELINE_STAGE_TIMEOUT_SECONDS`
- **サービス管理の API**: `GET /api/services/catalog` の各サービスから `deployable` を削除し、`systemd_unit` は常に unit 名を返す。稼働状態の `in_process` と、使用方針の `in_process_when_disabled`・`required_no_fallback` は返さない（どのサービスも使っていない）。
- **データベース**: DDL・データの移行は要らない。
- **手順**: コードを更新して backend・取込 worker・frontend を再起動する（`sudo platform/deploy/suite-update.sh`）。Compute で段のサービスを手で起動していた場合は止めてよい。
