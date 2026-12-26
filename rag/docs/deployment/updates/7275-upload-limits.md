# 既存環境の更新手順（#7275 アップロードの上限）

`RAG_MAX_UPLOAD_BYTES` の既定を 200 MiB から 100 MiB（`104857600`）に下げ、一度に送るファイルの合計にも使うようにした。
一度に送れる件数の `RAG_MAX_UPLOAD_FILES`（既定 100）を足した。migration は無い。

1. `rag/backend/.env` の `RAG_MAX_UPLOAD_BYTES` を見る。前の `.env.example` を写した環境には `209715200` が残っている。
   行を消すか `104857600` にする。200 MiB のまま使う環境は変えない（合計の上限も 200 MiB になる）。
2. 件数を変えたいときだけ、`RAG_MAX_UPLOAD_FILES` を足す。
3. 本番（OCI Compute）: `sudo platform/deploy/suite-update.sh` で再配備する。Nginx の本文の上限も同じ値から作り直す。
   開発は backend を再起動する。
4. 「文書アップロード」の案内の件数と MB が、設定した値になっていることを確かめる（画面の数字は設定から出る）。
