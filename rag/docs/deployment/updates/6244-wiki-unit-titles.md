# 既存環境の更新手順（#6244 保存済みの Wiki の原文単位の題名を付け直す）

Wiki の原文単位の題名は、案内と一緒に `RAG_WIKI_PAGES` へ保存する。題名の決め方を「章節の見出し → 引用の位置 → 原文の冒頭」に変えた（#6127。ファイル名にしない）が、変える前に構築した案内は古い題名（文書のファイル名）のまま残り、Wiki 検索の結果・図・詳細で同じ文書の単位を区別できなかった。保存済みの題名を、今の決め方で付け直す。

- **migration**: `20261207_6244_wiki_unit_titles` が、題名が今の決め方と違う行の `PAGE_JSON` の `unit.title` と、検索の文（`SEARCH_TEXT`）の 1 行目（題名）を書き換える。保存済みのデータを書き換えるので破壊的の印があり、承認つきの更新（[deployment.md](../../deployment.md) の「既存環境の更新手順の共通の注意」）が要る。**承認するまで、RAG の画面はシステムテーブルの更新の案内で止まる。** 本番（OCI Compute）は `sudo platform/deploy/suite-update.sh` の後に次を実行し、もう一度 `suite-update.sh`（または `suite-restart.sh`）で確かめる。

  ```bash
  sudo -u ragsvc HOME=/var/lib/production-ready-rag .venv/bin/python -m app.rag.system_schema_cli initialize --allow-destructive
  ```

- **データ**: 書き換えるのは題名と検索の文の 1 行目だけ。案内の文（LLM が作った語境・質問の言い換え・参照）・同じ文書の依存・別の文書への参照・保存版の指紋・公開の状態・埋め込み・文書・chunk は変えない。行は消さない。Wiki の作り直し（LLM の呼び出し）は要らない。前の題名（ファイル名）は `RAG_DOCUMENTS.FILE_NAME` に残る。
- **埋め込み**: 作り直さない。埋め込みの入力の 1 行目が題名なので、書き換えた行は入力と少しずれるが、検索は埋め込みの近さと題名・章節・案内の文字の一致を合わせて順位を付けるので動く。次にその文書の Wiki を構築したときに入れ替わる。
- **時間**: 章節の無い案内を 1 行ずつ読んで書き換える（開発の DB で約 5,800 行の書き換えに約 11 分）。文書ごとに確定するので、途中で止まっても同じコマンドで流し直せる（付け直した行は変わらない）。
- **適用の前**: 戻す必要があるなら、先に `RAG_WIKI_PAGES` の `PAGE_ID`・`PAGE_JSON`・`SEARCH_TEXT` を書き出す。
- **確かめ方**: 適用の後、次の件数が 0 になる（題名がファイル名のままの案内が無い）。

  ```sql
  SELECT COUNT(*) FROM rag_wiki_pages p JOIN rag_documents d ON d.document_id = p.document_id
  WHERE JSON_VALUE(p.page_json, '$.unit.title') = d.file_name;
  ```

- **設定**: 変更なし。
