# 既存環境の更新手順（#4739 解析エンジン MinerU の対応の削除）

使っていなかった解析エンジン MinerU の対応（接続設定・ライセンスの確認・画面のカード）を削除した。保存値の読み替えと migration は持たない（未リリース）。

1. 更新の前に `parser-settings.json` を確かめる。`adapter_backend` が `mineru` のままだと、`RAG_PARSER_SETTINGS_FILE` の読み込みが検証のエラーになり、backend が起動しない。`docling` などへ書き換えてから更新する。ファイルに残っている `mineru_*` の項目は読み捨て、次の保存で消える。
2. `file-type-defaults.json` の `parser_adapter_backend` が `mineru` の行は、読み込みで捨てる（警告 `rag_file_type_defaults_invalid_row`。全体の既定に従う）。
3. `backend/.env` の `RAG_PARSER_MINERU_*` は読まない（消してよい）。`RAG_PARSER_ADAPTER_BACKEND=mineru` は起動時の検証のエラーになる。
4. `RAG_DOCUMENT_RECIPES.PROCESSING_CONFIG` に `mineru` が残るレシピは読み込みで検証のエラーになるので、「処理レシピ」で解析エンジンを選び直す（または該当行を直す）。件数は次で確かめる。

   ```sql
   SELECT COUNT(*) FROM RAG_DOCUMENT_RECIPES
    WHERE JSON_SERIALIZE(PROCESSING_CONFIG RETURNING CLOB) LIKE '%"mineru"%'
       OR JSON_EXISTS(PROCESSING_CONFIG, '$.parser_mineru_enabled');
   ```
