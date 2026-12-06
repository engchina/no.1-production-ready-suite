# 既存環境の更新手順（#5170 1 つの文書から採る根拠の上限の既定を 5 に戻す）

文書ごとの上限（`RAG_MAX_ANCHORS_PER_DOCUMENT`）の既定を、#5165 の 0（上限なし）から **5** に戻した（backend の
`rag_max_anchors_per_document` と engine の `DEFAULT_MAX_ANCHORS_PER_DOCUMENT` の両方）。`.env` で設定できること・検索・
回答プロファイルの `query.max_anchors_per_document` で上書きできること・超えた候補を外すことは #5165 のまま変えていない。
表・migration・API path は変えていない。

1. `backend/.env` に `RAG_MAX_ANCHORS_PER_DOCUMENT` が無ければ、既定の 5 になる（`.env.example` は
   `RAG_MAX_ANCHORS_PER_DOCUMENT=5`）。
2. **既存の環境の `backend/.env` に `RAG_MAX_ANCHORS_PER_DOCUMENT=0` が書かれていれば、0（上限なし）のまま扱う**（既定は
   `.env` の値で上書きされる）。既定の 5 にしたいときは、その行を `5` にするか消す。
3. backend（と取込 worker）を再起動する。検索・回答プロファイルで値を保存していればその値が優先される。
