# 既存環境の更新手順（#5841・#5965 Wiki の検索で別の文書への参照を辿らない）

Wiki の検索（チャット）は、起点の単位から同じ文書の依存だけを辿る。別の文書への参照は、出る向きも入る向きも辿らない（[Wiki ナビゲーション](../../wiki-navigation.md)）。

- **migration・DDL・設定の変更は無い。** `RAG_WIKI_LINK_DEPTH`・`RAG_WIKI_LINK_MAX_UNITS` は同じ文書の依存の辿りの設定として残る。案内の作り直しも要らない。
- **変えないもの**: Wiki の構築が記録する別の文書への参照（`RAG_WIKI_REFERENCES`）と、Wiki の図の文書をまたぐ関係の表示。
- **回答の診断**: `wiki.link_hops` の段ごとの値は `depth`・`dependency_units` だけになる（`link_units` は無い）。`wiki.source_chunk_ids_by_origin` は `selected`・`dependency` だけになり、根拠の `wiki_origin` は `root`・`dependency` だけになる（保存済みの回答の `link` はそのまま読める）。段の名前は「Wiki: 依存の辿り」になる。
- **#5965**: #5880 の変更でこの辿りが戻り、起点が直接つながる別の文書の単位を 1 段だけ足していた（根拠の `wiki_origin` の `link`、診断の `wiki.link_units` と `wiki.source_chunk_ids_by_origin` の `link`）。#5965 で消し、上の状態に戻した。migration・DDL・設定の変更は無く、案内の作り直しも要らない。その間に保存した回答の `link` はそのまま読める。「Wiki 検索」の画面と Wiki の図の文書をまたぐ関係、Wiki 検索で選んだ原文をチャットへ渡す流れは変えない。
