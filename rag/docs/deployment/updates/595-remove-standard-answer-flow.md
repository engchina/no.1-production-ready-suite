# 既存環境の更新手順（#595 標準の回答フローの削除）

#594 で回答を回答フローだけにした後、#595 で標準の回答フロー（`standard`）だけが使っていたコード・画面・API・設定を削除した。回答の挙動は #594 から変わらない。旧名との互換は持たない。一覧は、保管した [archive/rag-engine-removed-features.md の「標準の回答フローの設定の削除」](../../archive/rag-engine-removed-features.md)。

- **画面**: 根拠確認（`/settings/grounding`）・回答スタイル（`/settings/generation`）・高度な検索（`/settings/agentic`）を削除した。ブックマークなどの古い URL は検索方法（`/settings/retrieval`）へ移す。検索方法は「回答の検索と生成」「回答の記録の保存期間」「質問履歴」の 3 カード、回答プロンプトは回答生成のプロンプトだけ（system prompt の版の作成・有効化は削除）。検索・回答プロファイルの検索モード・検索オプション・根拠確認・回答スタイル・回答プロンプト（system prompt / 既定の言語）の欄と、RAG 検索の検索モードのチップ・検索の内訳の診断も削除した。
- **API**: `GET/PATCH /api/settings/retrieval`・`/grounding`・`/generation`・`/agentic`、`GET/POST /api/settings/prompts`・`POST /api/settings/prompts/{version_id}/activate` を削除した。`POST /api/search` などの `mode`・`strategy`・`rerank_top_n`・`generation_profile` と、チャットの送信の `mode` は、送っても 422 にせず読み捨てる。
- **メニュー権限**: `menu.settings_grounding` / `menu.settings_generation` / `menu.settings_agentic` を削除した。ロールに保存済みの値は読み込み時に捨てる（権限管理の画面にも出ない）。DB の行は #596 で削除した（上の「既存環境の更新手順（#596）」）。
- **環境変数**: 次の `RAG_*` は読まなくなった。`backend/.env` に残っていても起動し、値は使わない。次に編集するときに消してよい。
  - `RAG_CONTEXT_WINDOW_CHARS`・`RAG_CONTEXT_NEIGHBOR_WINDOW`・`RAG_CONTEXT_DIVERSITY_LAMBDA`・`RAG_CONTEXT_GROUP_EXPANSION_ENABLED`・`RAG_CONTEXT_ADAPTIVE_*`・`RAG_CONTEXT_DEPENDENCY_*`・`RAG_CONTEXT_COMPRESSION_*`（`RAG_CONTEXT_GROUP_MAX_CHUNKS` は回答フローの small-to-big が使うので残る）
  - `RAG_GROUNDING_CRAG_CONFIDENCE_THRESHOLD`・`RAG_CRAG_*`・`RAG_QUERY_EXPANSION_*`・`RAG_STREAM_REALTIME_ENABLED`・`RAG_AGENT_MEMORY_*`
  - `RAG_RETRIEVAL_STRATEGY`・`RAG_RETRIEVAL_GAP_STOP_ENABLED`・`RAG_RETRIEVAL_BUSINESS_FIT_WEIGHTING_ENABLED`・`RAG_RETRIEVAL_CORRECTIVE_ENABLED`・`RAG_REASONING_TREE_MAX_SECTIONS`・`RAG_POST_RETRIEVAL_PIPELINE`
  - `RAG_GENERATION_*`（回答スタイル・system prompt の上書き・既定の言語・カスタムプロンプトと版・設定の保存先・サービスの接続）・`RAG_AGENTIC_*`・`RAG_GROUNDING_SERVICE_*`・`RAG_RETRIEVAL_SERVICE_*`

  ```bash
  # 残っている行を確かめる（消すときは backend/.env のバックアップを取ってから編集する）
  grep -nE '^RAG_(CONTEXT_(WINDOW_CHARS|NEIGHBOR_WINDOW|DIVERSITY_LAMBDA|GROUP_EXPANSION_ENABLED|ADAPTIVE_|DEPENDENCY_|COMPRESSION_)|GROUNDING_CRAG_|CRAG_|QUERY_EXPANSION_|STREAM_REALTIME_ENABLED|AGENT_MEMORY_|RETRIEVAL_(STRATEGY|GAP_STOP_ENABLED|BUSINESS_FIT_WEIGHTING_ENABLED|CORRECTIVE_ENABLED|SERVICE_)|REASONING_TREE_MAX_SECTIONS|POST_RETRIEVAL_PIPELINE|GENERATION_|AGENTIC_|GROUNDING_SERVICE_)' backend/.env
  ```

- **サービス**: 検索・根拠確認・高度な検索・回答生成の段のサービス（`services/pipeline/{retrieval,grounding,agentic,generation}`）を削除し、サービス管理の一覧からも外した。いずれも backend の中で動く段（`deployable=False`）で systemd の unit を持たず、配備の対象ではなかったので、Compute での作業は要らない。
- **データベース**: #595 の更新では DDL・データの移行は要らない。`rag_prompt_versions`・`rag_generation_settings`・`rag_agent_memories` のテーブルは #596 で削除した（上の「既存環境の更新手順（#596）」。`rag_agent_memories` は更新の前に書き出す）。`rag_search_audit` の検索・context の内訳の列（`memory_plan_id`・`agent_memory_*` など）は残し、既定値を書く。
- **手順**: コードを更新して backend と frontend を再起動する（上の環境変数は消さなくてもよい）。
