# 既存環境の更新手順（#5224 削除したファイル準備の変換方式が残る文書レシピの読み込み）

削除したファイル準備の変換方式「PDF を画像として読み直す」（`pdf_to_page_images`。#3347）と「PIIマスク」（`pii_redact`。#3358）が
文書レシピ・KB 構築設定・取込 job の `processing_config`・`RAG_PREPROCESS_PROFILE` に残っていると、読み込みの検証エラーで
文書詳細のレシピ・chunk_set の一覧・再取込・実体・別名索引の作り直しの CLI などが失敗していた。#2042 の 2 つの方式と同じく、
読み込み時に「変換なし」（`passthrough`）として扱うようにした（警告のログ `removed_preprocess_profile_normalized` を出し、
次に保存すると旧値は消える）。DDL・データの移行は要らない。

- 取込済みの chunk は今のまま。再処理すると「変換なし」で取り込み直す。PIIマスクの文書は、再処理するとマスクしないで取り込む
  （PIIマスクは #3358 で削除済み。回答の安全チェックは変わらない）。マスクした内容のまま残したいときは、マスクしたファイルを
  別の文書として取り込み直す。
- 本番（OCI Compute）: `sudo platform/deploy/suite-update.sh` だけでよい。実体・別名索引の作り直し（#5178）で失敗していた
  chunk_set は、`rag/backend` で次を実行すると対象に戻ったことを確かめられる。

  ```bash
  sudo -u ragsvc HOME=/var/lib/production-ready-rag .venv/bin/python -m app.rag.entity_index_cli rebuild --all --dry-run
  ```
