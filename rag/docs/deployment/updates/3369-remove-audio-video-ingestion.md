# 既存環境の更新手順（#3369 音声・動画の取込の削除）

音声のファイル（`.mp3` / `.wav` / `.m4a` / `.flac` / `.ogg` / `.aac`）の取込（backend が OCI AI Speech の transcription job で
文字起こしする経路）を削除した。#2042 は GPU の ASR の解析エンジン（`parser-asr`）だけを外し、OCI AI Speech の経路が残っていた。
音声・動画は製品として対応しない形式と決めた（利用者の判断。2026-10-26）。音声・動画のファイルは、アップロードの画面（送る前）と
API（415）で「音声・動画のファイル（MP3・WAV・OGG・MP4 など）は対応していません。…」と止める。表の変更（migration）は無い。
抽出の ID（`extraction_recipe_id`）は変わらない（削除した設定の既定値を hash の入力に固定で残す）ので、ほかの文書の再処理は要らない。

- 未リリースのため互換は持たない。`backend/.env` の `RAG_PARSER_ASR_ENABLED`・`RAG_OCI_SPEECH_*`（compartment・namespace・
  入力 / 出力の bucket・prefix・言語・poll の間隔・timeout）は読まない（残っていても害は無い）。
- 取り込み済みの音声の文書（文字起こしで索引を作ったもの）は検索に残るが、原本は未知の形式（`unknown_file_type`）として扱われ、
  再処理できない。

1. `backend/.env` から `RAG_PARSER_ASR_ENABLED`・`RAG_OCI_SPEECH_*` を消す（任意）。
2. 音声の文書が残っていれば、文書インデックスから削除する（内容をテキストに書き起こしたファイルを取り込み直す）。
3. tenancy に OCI AI Speech のための IAM policy（`ai-service-speech-family` など）を足していれば、RAG では使わなくなったので外してよい。
