# 既存環境の更新手順（#3377 親子階層の分割をどの解析の結果でも行う）

文書分割の親子階層（`small_to_big`。既定）を、Docling のレイアウトの記録（`layout_records`）を持つ文書に限らず、どの解析の結果でも行うようにした（[rag-engine.md の「使い方」2.](../../rag-engine.md)）。これまでは、それ以外の文書（標準の解析の Markdown・テキスト、Unstructured・OCI などの解析の結果、構造化レコード JSONL の CSV・Word など）を構造認識（`structure_aware`）へ縮退していた（#300）。

- 変わるもの: 親子階層を選んだ、レイアウトの記録・Excel の行の記録・XML ツリー JSON 以外の文書の分割。子は構造認識と同じ要素の分割を子の目標文字数（`RAG_CHUNK_CHILD_TARGET_CHARS`。表は `RAG_CHUNK_TABLE_CHILD_TARGET_CHARS`）で行い、親は節をまたがずに `RAG_CHUNK_PARENT_TARGET_CHARS` / `RAG_CHUNK_PARENT_MAX_CHILDREN` / `RAG_CHUNK_PARENT_MAX_PAGES` の中でまとめる。構造化レコード JSONL は 1 記録 = 1 子。新しい chunk には `chunk_strategy_fallback_reason` を付けない。取込の trace は `chunk_parent_source` に親子を作った入力を残す。
- 変わらないもの: Docling のレイアウトの文書（Office→PDF を含む）・Excel の行の記録（1 行 = 1 子。#1349）・XML ツリー JSON（#2024）の親子、親子階層以外の分割方式（`fixed_delimiter` の 1 記録 = 1 chunk を含む）。
- 構造認識などの本文の分割で、文の途中の chunk の境目に収まらなかった文だけの小さな chunk を作らず、次の chunk の先頭にするようにした（同じ本文の chunk の数と境目が変わることがある）。

schema の変更・migration・DDL は無い。解析の結果（抽出）は変わらないので、再解析は要らない。

1. backend を更新して再起動すると、それ以降に作る Chunk から新しい分割になる。
2. 既存の chunk は自動では作り直さない（今の chunk のまま検索の対象に残る）。以前に縮退して作った chunk（`chunk_strategy_fallback_reason=layout_missing`）は、文書詳細の Chunk タブに「親子階層で分割されていない Chunk です」と表示する。親子階層にするには、文書の詳細のレシピで Chunk の工程から処理し直す（抽出は使い回す）。chunk が変わるので embedding をやり直す（OCI Generative AI の利用が増える）。
