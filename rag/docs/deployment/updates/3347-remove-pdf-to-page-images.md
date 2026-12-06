# 既存環境の更新手順（#3347 ファイル準備「PDF を画像として読み直す」の削除）

ファイル準備の変換方式「PDF を画像として読み直す」（`pdf_to_page_images`。サービス `preprocess-pdf-to-page-images`、18011、
PyMuPDF）を削除した。スキャンの PDF は既定の解析エンジン Docling が OCR（RapidOCR）で読む。ページの単位で検索したいときは、
分割方式「ページ単位」（`page_level`）を使う。後方互換は持たない。

- **設定**: `RAG_PREPROCESS_PDF_TO_PAGE_IMAGES_SERVICE_URL` は読まない（`backend/.env` に残っていても無視する。消してよい）。
  `RAG_PREPROCESS_PROFILE=pdf_to_page_images` や、文書レシピ・KB 構築設定の `preprocess_profile` に `pdf_to_page_images`
  が残っていれば、読み込み時に「変換なし」として扱う（#5224。それまでは検証エラーだった）。
- **データベース**: DDL・データの移行は要らない。
- **本番（OCI Compute）**: `sudo platform/deploy/suite-update.sh` だけでよい。`rag/init_script.sh` は以前の stack が書いた
  `/u01/aipoc/props/rag_services.txt` の `preprocess-pdf-to-page-images` を読み飛ばして一覧を書き戻し、その unit を止めて
  （`disable --now`）消し、sudoers も今の unit だけで作り直す。
- **開発（`scripts/rag-services.sh install` で unit を入れた環境）**: `install` は今のサービスの unit しか探さないため、手で消す。

  ```bash
  sudo systemctl disable --now production-ready-rag-preprocess-pdf-to-page-images.service
  sudo rm -f /etc/systemd/system/production-ready-rag-preprocess-pdf-to-page-images.service
  sudo systemctl daemon-reload
  scripts/rag-services.sh install            # rag/ で実行。sudoers を今の unit で作り直す
  ```

  使っていなかった venv（`services/preprocess/pdf_to_page_images/.venv`）が残っていれば消してよい。
