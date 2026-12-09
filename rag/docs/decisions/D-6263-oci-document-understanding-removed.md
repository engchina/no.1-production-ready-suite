---
id: D-6263
status: approved
decided: 2026-12-09
issue: 6263
guards:
  - rag/backend/tests/test_settings_api.py
  - rag/backend/tests/test_kb_adapter_config.py
  - rag/backend/tests/test_service_management.py
  - rag/backend/tests/test_deployment_contract.py
  - rag/scripts/tests/init-script-deployment.test.sh
---

# D-6263 解析エンジン OCI Document Understanding の対応は持たない

## 決定

RAG の文書解析から、解析エンジン OCI Document Understanding（`oci_document_understanding`・サービス `parser-oci-document-understanding`・port 18028）をコードごと削除した。サービス・client・設定（`RAG_OCI_DOCUMENT_UNDERSTANDING_*`・`RAG_PARSER_OCI_DOCUMENT_UNDERSTANDING_SERVICE_URL`）・画面の選択肢・Terraform の入力 `rag_enable_oci_cloud_parsers` を消した。これだけが使っていた仕組み（サービスの準備中〔ロードマップ〕の扱い・サービスの「OCI」の区分・service 系の解析エンジンの型と API の `service_backends`）も消した。

保存済みの値は、削除した解析エンジンとして既定へ寄せる（`REMOVED_PARSER_ADAPTER_BACKENDS`。全体の設定は Docling、処理レシピ・KB の構築設定・取込ジョブは全体の設定の継承。ファイル種別の既定の行は読み捨てる）。以前の配備の unit は、再配備で「提供しなくなったサービス」として止めて消す。

## 理由

#3374 から「準備中」のまま利用者が選べないのに、サービス・client・設定・配備・画面の専用の仕組みが多くのファイルに残っていた（#6263。MinerU の削除〔D-4739〕と同じ判断）。スキャンの PDF・画像の OCR は Docling が行う（#3347）。

## 採らなかった案

- 準備中のまま残す（#6263 より前の状態）。
- 解析エンジンの準備中の仕組み（Dots.OCR が使う `ROADMAP_PARSER_ADAPTER_BACKENDS`）も消す。Dots.OCR は準備中のまま残すので、その仕組みは残した。

## AI への指示

- OCI Document Understanding を解析エンジンの候補として提案しない。対応を戻す要求が出たら、この決定を変える Issue（影響度 HIGH）を先に作る。
- 新しいサービスに「準備中」の表示が要るときは、消したサービスの準備中の仕組みを戻すのではなく、そのとき必要な最小の形を Issue で決める。
- 既存の環境の更新は [6263 の更新手順](../deployment/updates/6263-remove-oci-document-understanding.md)。

## 守るテスト

- `rag/backend/tests/test_settings_api.py`（選ぶと 422・保存済みの値は Docling へ寄せる・API に `service_backends` が無い）
- `rag/backend/tests/test_kb_adapter_config.py`（処理レシピ・取込ジョブの保存済みの値は継承へ寄せる）
- `rag/backend/tests/test_service_management.py`（カタログ・allowlist に無い。操作は 404）
- `rag/backend/tests/test_deployment_contract.py`（unit のスクリプト・init_script.sh の配備の一覧に無い）
- `rag/scripts/tests/init-script-deployment.test.sh`（以前の配備の unit を再配備で止めて消す）
