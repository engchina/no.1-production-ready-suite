# 既存環境の更新手順（#5107 登録済みQ&Aを質問と回答だけにする）

登録済みQ&Aの項目を質問と回答だけにし、当てはめない質問・対象のナレッジベース・引用した文書の状態・
承認の記録と、一致度が高いときに回答を自動で返す設定を削除した。「回答の前に関連するQ&Aを提示する」がオンのプロファイルは、
一致度が下限以上の Q&A を候補に出し、利用者が選んだ Q&A の回答をそのまま返す（LLM と検索を呼ばない）。選んだ Q&A を
LLM に渡して回答を作る経路と、その指示（`faq_answer.system`）も削除した。

1. **データを削除する migration `20261115_5107_approved_faq_fields`・`20261115_5107_faq_answer_prompt` を含むので、
   承認（CLI の `--allow-destructive`・画面の確認ダイアログ）が要る**（下の「既存環境の更新手順の共通の注意」）。
   `RAG_SEARCH_ANSWER_PROFILE_KNOWLEDGE` の `KIND = 'approved_faq'` の行の `PAYLOAD_JSON` から、FAQ ごとの
   `negative_questions`・`target_knowledge_base_ids`・`source_documents`・`approval` と、`direct_answer_enabled`・
   `semantic_index_cache`（次の照合で作り直す）を消し、`RAG_ANSWER_PROMPTS` の `faq_answer.system` の行を消す。
   質問・回答・提示の設定（`enabled`）は変えない。消す値を残す場合は、適用の前に同列を書き出す。

   ```bash
   sudo -u ragsvc HOME=/var/lib/production-ready-rag .venv/bin/python -m app.rag.system_schema_cli initialize --allow-destructive
   ```

2. `backend/.env` の `RAG_APPROVED_FAQ_SUGGESTION_MIN_SCORE`・`RAG_APPROVED_FAQ_SUGGESTION_MAX_GAP`・
   `RAG_APPROVED_FAQ_NEGATIVE_MIN_SCORE`・`RAG_APPROVED_FAQ_DIRECT_ANSWER_MIN_SCORE` は読まない（消してよい）。
   候補の一致度の下限は `RAG_APPROVED_FAQ_MIN_SCORE`（既定 `0.92`。0.90〜0.99）、最大件数は
   `RAG_APPROVED_FAQ_MAX_SUGGESTIONS`（既定 `3`）に書く。
3. MCP の登録済みQ&Aの候補と、選んだ Q&A の回答は `rag_search` と `rag_retrieve_evidence` が返す
   （#5134 で専用のツール `rag_approved_faq` を削除して `rag_search` に統合し、#5136 で
   `rag_retrieve_evidence` にも入れた。MCP の出力の版は 46）。
