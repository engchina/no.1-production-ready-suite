# 既存環境の更新手順（#5827 Wiki の案内の全文検索の索引を消す）

Wiki の検索は案内のベクトル検索だけで起点を決める（#5825）。読む経路が無くなった Oracle Text の索引 `RAG_WIKI_PAGE_TEXT_IDX` を消す。

- **migration**: `20261125_5827_drop_wiki_page_text_index` が索引を消す（索引が無ければ何もしない）。表・列・行は消さないので破壊的の印は無く、通常の更新（`sudo platform/deploy/suite-update.sh`）で当たる。
- **データ**: `RAG_WIKI_PAGES` の案内・`SEARCH_TEXT`（埋め込みの入力）・埋め込み・公開の状態は変わらない。案内の作り直しは要らない。
- **設定**: 変更なし。
