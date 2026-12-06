# 既存環境の更新手順（#1701 文書解析の設定を parser-settings.json へ分ける）

「取込・検索・回答設定 › 文書解析」で保存する解析エンジンと外部接続（Endpoint・モデル）を、3 製品で共有する
`platform/model-settings.json` の `parser_adapters` から、RAG 専用の `rag/backend/parser-settings.json`
（`RAG_PARSER_SETTINGS_FILE` で変えられる。相対パスは `backend/` 基準）へ移した。NL2SQL / Agent が先にモデル設定を
保存すると `parser_adapters` の無いファイルになり、RAG の設定の読み込み・システムテーブルの CLI・backend が失敗していた
（`ValueError: v2 以降の設定には parser_adapters が必要です。`）。表の変更（migration）は無い。

1. 更新後の RAG は `model-settings.json` の `parser_adapters` を読まない（移行・読み替えはしない。残っていても害は無い）。
   `parser-settings.json` が無いうちは `backend/.env` の `RAG_PARSER_*` と既定値（Docling）で動く。
2. 画面で既定以外の解析エンジン（Unstructured・Dots.OCR など）や接続を保存していた環境は、更新後に
   「取込・検索・回答設定 › 文書解析」で選び直して保存する（`parser-settings.json` が作られる）。parser の API key は今までどおり
   `backend/.env`（`RAG_PARSER_DOTS_OCR_API_KEY` など）にあるので入れ直さなくてよい。
3. Compute では `init_script.sh` が `parser-settings.json`（と `.lock`）の所有者をサービスのユーザーへ戻す。SELinux の
   context は repository の `usr_t` を受け継ぐので追加の設定は無い。`backend/.env` と同じく、Compute の中だけにあるファイル
   なので、作り直す前に残す場合は写しておく。
4. システムテーブルの CLI（`app.rag.system_schema_cli`。NL2SQL・Agent の CLI も同じ）は、ORA ではない失敗（設定の
   読み込みなど）で、secret を含まない原因の手がかり（`hint`。例外の型と message の 1 行目）を出す。
