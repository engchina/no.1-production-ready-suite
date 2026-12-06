# 既存環境の更新手順（#2457 構造化レコード JSONL の解析エンジン）

parser のサービス `parser-structured-records-jsonl`（`services/parsers/structured_records_jsonl`、`127.0.0.1:18023`）を足した。
`rag_parser_core` だけで動く軽いサービスで、CSV / Excel の前処理と同じく既定で配備・起動する。DB の migration は無い。
新しい設定は `RAG_PARSER_STRUCTURED_RECORDS_JSONL_ENABLED`（既定 `false`。画面で選ぶと有効になる）と
`RAG_PARSER_STRUCTURED_RECORDS_JSONL_SERVICE_URL`（既定 `http://127.0.0.1:18023`）で、既定のままなら `.env` に書かなくてよい。

1. 本番（OCI Compute）: `sudo platform/deploy/suite-update.sh` で再配備する。`init_script.sh` が必ず配備する parser として
   `/u01/aipoc/props/rag_services.txt` に足し、venv と unit を作って起動する（`enable --now`）。
2. 開発: `scripts/rag-services.sh install parser-structured-records-jsonl`（`--cpu` にも含まれる）で登録して起動する。
3. backend・取込 worker を再起動する。
4. 使うときは「取込・検索・回答設定 › 文書解析」の既定か、文書の処理レシピの使用エンジンで「構造化レコード JSONL」を選び、ファイル準備を
   「CSV→JSON」「Excel→JSON」（後の #2457 の段 ③ で「CSV→JSONL」「Excel→JSONL」に改名）、分割方式を「固定分割」にする。既存の文書・レシピの設定は変わらない（Docling / Unstructured で
   JSONL を受けたときの今の経路も残る）。
