# 画面目録による検索の廃止後の更新（#4845）

専用の開閉・prompt・検索処理は削除した。原文・chunk の章節パスと交差参照は保持する。保存済み prompt の `screen_linking.system` は既存の `20261110_4782_generation_prompt_overrides` migration が削除するため、適用済み migration は書き換えない。言語資源の旧フィールドは既存の退役処理に残し、未更新の資源からも除けるようにする。

旧い `.env` の行を消してから通常の更新を実行する。設定の値は表示しない。以下は repo の直下で実行する。

```bash
mkdir -p tmp/remove-screen-linking-env
sudo -n cp -a rag/backend/.env "tmp/remove-screen-linking-env/rag.env.$(date -u +%Y%m%dT%H%M%SZ)"
sudo -n sed -i -E '/^[[:space:]]*(export[[:space:]]+)?(RAG_DOCRAG_SCREEN_LINKING_ENABLED|RAG_SCREEN_LINKING_ENABLED|RAG_ENGINE_SCREEN_LINKING|RAG_ENGINE_SCREEN_LINKING_RESERVE_RANK)[[:space:]]*=/d' rag/backend/.env
sudo -n ./platform/deploy/suite-update.sh
```

独立して rag_engine の `.env` を用意した環境では、そのファイルからも `RAG_ENGINE_SCREEN_LINKING` と `RAG_ENGINE_SCREEN_LINKING_RESERVE_RANK` の行を除く。新しいコードには旧キーを受ける互換動作はない。この手順は配備の承認後に行う。
