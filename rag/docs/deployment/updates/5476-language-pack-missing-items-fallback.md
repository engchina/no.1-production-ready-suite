# 既存環境の更新手順（#5476 保存済みの言語資源の欠けた項目を組み込みの値で読む）

> **#7674 で取り消した。** 今は読み取りで補わず、保存済みのデータを migration で直す（[#7674 の手順](./7674-language-pack-all-fields.md)）。

組み込みの言語資源に項目を足しても、保存済みの公開版・下書きを「契約に合わない」として RAG の API を 409 で止めない。
欠けた項目は読み取りで組み込みの値を補い、`content_hash` / `ingest_hash` は保存していた項目だけから計算して照合する
（公開版の hash と文書の再処理の判定は変わらない）。値が今の検証に通らないときだけ、項目の名前つきで失敗する。

- migration・設定の追加は無い。本番（OCI Compute）は `sudo platform/deploy/suite-update.sh` だけ。
- 言語資源の修復 CLI（`app.rag.language_pack_repair_cli`）を消した。項目を足した変更の配備のあとに流す作業は無い。
- 詳細は [言語資源の保存契約](../../language-pack-current-contract.md)。
