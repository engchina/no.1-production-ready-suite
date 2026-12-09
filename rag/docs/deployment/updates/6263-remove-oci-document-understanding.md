# 既存環境の更新手順（#6263 OCI Document Understanding の解析エンジンの削除）

準備中（ロードマップ。#3374）で選べなかった解析エンジン OCI Document Understanding（`oci_document_understanding`・サービス `parser-oci-document-understanding`・port 18028）を削除した（[D-6263](../../decisions/D-6263-oci-document-understanding-removed.md)）。migration は無い。保存済みの値は読み込みで既定へ寄せる。

1. **本番（OCI Compute）**: `sudo platform/deploy/suite-update.sh` の再配備で、以前の配備が置いた unit `production-ready-rag-parser-oci-document-understanding.service` を止めて（`disable --now`）消し、サービス管理の sudoers からも外す。log に `Skipping RAG service that is no longer provided: parser-oci-document-understanding` が出る。`/u01/aipoc/props/rag_services.txt` も今の一覧に書き戻す。
2. **開発の機械**: `scripts/rag-services.sh` で unit を入れていた場合は、手で止めて消す。

   ```bash
   sudo systemctl disable --now production-ready-rag-parser-oci-document-understanding.service
   sudo rm -f /etc/systemd/system/production-ready-rag-parser-oci-document-understanding.service
   sudo systemctl daemon-reload
   ```

   `rag/services/parsers/oci_document_understanding/.venv` が残っていれば消してよい。
3. **保存済みの設定**: `parser-settings.json` の `adapter_backend` が `oci_document_understanding` なら、読み込みで既定の Docling へ寄せる（次の保存で消える）。処理レシピ・KB の構築設定・取込ジョブの上書きに残っていれば、全体の設定の継承へ寄せる。`file-type-defaults.json` の `parser_adapter_backend` がこの値の行は読み捨てる（警告 `rag_file_type_defaults_invalid_row`。全体の既定に従う）。`RAG_PARSER_ADAPTER_BACKEND=oci_document_understanding` も Docling として読む。
4. **環境変数**: `backend/.env` の `RAG_OCI_DOCUMENT_UNDERSTANDING_*` と `RAG_PARSER_OCI_DOCUMENT_UNDERSTANDING_SERVICE_URL` は読まない（消してよい）。
5. **Terraform**: 入力 `rag_enable_oci_cloud_parsers` を消した。既存の stack の変数に値が残っていても使わない（Terraform は宣言の無い変数を警告にするだけで、配備は止まらない。`rag_enable_parser_marker` の削除〔#270〕と同じ）。
6. **取込の停滞の判定**: 停滞の時間（`RAG_INGESTION_JOB_STALL_TIMEOUT_SECONDS`）の下限の計算から OCI Document Understanding の timeout（既定 600 秒）を外した。下限は解析サービスと Vision の LLM の長い方になる。既定の設定（解析サービス 1516 秒・Vision 2400 秒）では変わらない。
