# 既存環境の更新手順（#2457 ファイル準備 Word→JSONL の追加）

ファイル準備に Word→JSONL（`word_to_jsonl`。サービス `preprocess-word-to-jsonl`、unit `production-ready-rag-preprocess-word-to-jsonl.service`、
port 18017、URL の設定 `RAG_PREPROCESS_WORD_TO_JSONL_SERVICE_URL`）を足した。DB の表・列・migration は増えない（保存値の移行も無い）。

1. 本番（OCI Compute）: `sudo platform/deploy/suite-update.sh` で再配備する。`init_script.sh` が、以前の stack の `rag_services.txt` に
   無くても必ず配備するサービスとして足し、`libreoffice-core`・`libreoffice-writer` を入れて unit を作って起動する。
2. 開発（このマシンの worktree・主の checkout）: `scripts/rag-services.sh install preprocess-word-to-jsonl`（LibreOffice が無ければ
   注意を出す。.docx・.docm・.dotx・.dotm は LibreOffice なしで読める）。backend の `.env` は既定（`127.0.0.1:18017`）なら書かなくてよい。
3. backend・取込 worker を再起動する。「運用設定 › サービス管理」に Word→JSONL が出て、起動していることを確かめる。
