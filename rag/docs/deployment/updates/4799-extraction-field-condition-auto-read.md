# 既存環境の更新手順（#4799 抽出項目の条件の自動読み取りと登録ルールの削除）

質問から抽出項目の条件を LLM で読み取る段と、検索・回答プロファイルの登録ルール（回答前の確認・回答への差し込み）を
削除した。絞り込みは利用者が画面・API・MCP で明示した条件（`filters.extraction_fields`）だけで行い、回答の規則は
回答プロンプトの「役割と回答の書き方」（`generation.role`）に書く（[回答の規則](../../confirmation-answer-rules.md)）。
用語・同義語（`RAG_RUNTIME_TERMS_*`）・業務ガイドの条件の確認・登録済みQ&Aの回答は変えない。

1. **データを削除する migration `20261110_4799_search_answer_profile_runtime_rules` を含むので、承認（CLI の
   `--allow-destructive`・画面の確認ダイアログ）が要る**（上の「既存環境の更新手順の共通の注意」）。
   `RAG_SEARCH_ANSWER_PROFILE_KNOWLEDGE` の `KIND = 'runtime_knowledge'` の行の `PAYLOAD_JSON` から登録ルール
   （`$.rules`。確認の質問と選択肢を含む）を消す。用語・同義語（`$.terms`）とほかの種別の行は変えない。
   ルールの文を残す場合は、適用の前に同列を書き出し、適用の後に「役割と回答の書き方」へ手で写す（読み替えはしない）。

   ```bash
   sudo -u ragsvc HOME=/var/lib/production-ready-rag .venv/bin/python -m app.rag.system_schema_cli initialize --allow-destructive
   ```

2. `backend/.env` の `RAG_AUTO_FIELD_FILTER_ENABLED`・`RAG_RUNTIME_RULES_CONFIRMATION_ENABLED`・
   `RAG_RUNTIME_RULES_ANSWER_ENABLED` は読まない（消してよい）。
3. MCP の出力の版は 43 になる。`rag_search`・`rag_retrieve_evidence` の入力から `skip_clarification` を外し、
   `conditions` の `rule:` の値・`rag_retrieve_evidence` の `clarifications`・`profile_knowledge` の
   `rules`・`rules_omitted` を外した。
