# 既存環境の更新手順（#3358 取込時の「PIIマスク」の削除）

ファイル準備の変換方式「PIIマスク」（`pii_redact`。サービス `preprocess-pii-redact`、18016、Presidio と spaCy の日本語モデル
`ja_core_news_lg`）を削除した。配備はこのサービスの venv に spaCy のモデルを取得しなくなる（`uv sync --inexact` の例外も
外した）。回答の安全チェック（OCI の個人情報の検出）は変わらない。後方互換は持たない。

- **設定**: `RAG_PREPROCESS_PII_REDACT_SERVICE_URL` は読まない（`backend/.env` に残っていても無視する。消してよい）。
  `RAG_PREPROCESS_PROFILE=pii_redact` や、文書レシピ・KB 構築設定の `preprocess_profile` に `pii_redact` が残っていれば、
  読み込み時に「変換なし」として扱う（#5224。それまでは検証エラーだった）。PIIマスクで取り込んだ文書の chunk は今のまま
  （再処理すると、レシピで選んだ方式で取り込み直す）。
- **データベース**: DDL・データの移行は要らない。
- **本番（OCI Compute）**: `sudo platform/deploy/suite-update.sh` だけでよい。`rag/init_script.sh` は以前の stack が書いた
  `/u01/aipoc/props/rag_services.txt` の `preprocess-pii-redact` を読み飛ばして一覧を書き戻し、その unit を止めて
  （`disable --now`）消し、sudoers も今の unit だけで作り直す。
- **開発（`scripts/rag-services.sh install` で unit を入れた環境）**: `install` は今のサービスの unit しか探さないため、手で消す。

  ```bash
  sudo systemctl disable --now production-ready-rag-preprocess-pii-redact.service
  sudo rm -f /etc/systemd/system/production-ready-rag-preprocess-pii-redact.service
  sudo systemctl daemon-reload
  scripts/rag-services.sh install            # rag/ で実行。sudoers を今の unit で作り直す
  ```

  使っていなかった venv（`services/preprocess/pii_redact/.venv`。spaCy のモデルを含む）が残っていれば消してよい。
