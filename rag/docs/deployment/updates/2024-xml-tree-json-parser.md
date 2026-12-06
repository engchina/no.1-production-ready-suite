# 既存環境の更新手順（#2024 XML ツリー JSON の解析エンジン）

> #2042 で、XML ツリー JSON は使用エンジンで選んだときだけ使うように変わった（上の節）。

XML の要素の木を `tag` / `attr` / `children` の JSON にした文書（対応するスキーマのもの）を、要素の階層のまま解析する
parser のサービス `parser-xml-tree-json`（`services/parsers/xml_tree_json`、`127.0.0.1:18021`）を足した。標準ライブラリの
`json` だけで動く軽いサービスで、統合 stack は既定で配備する。DB の migration は無い。

1. 本番（OCI Compute）: 新しい release の stack で再配備する（`rag_services` に `parser-xml-tree-json` が入り、`init_script.sh`
   が venv と unit を作る）。手で入れる場合は `rag/` で `scripts/rag-services.sh install parser-xml-tree-json`。
2. 開発: `scripts/rag-services.sh install parser-xml-tree-json`（`--cpu` にも含まれる）で登録して起動する。
3. backend・取込 worker を再起動する（新しい設定 `RAG_PARSER_XML_TREE_JSON_SERVICE_URL`（既定 `http://127.0.0.1:18021`）を読む）。
4. 取込済みの JSON の文書は今の解析結果のまま。XML ツリー JSON の解析で作り直すには、文書の処理レシピの使用エンジンで
   XML ツリー JSON を選んで再処理する。
5. 任意: 引用カードの「原典を開く」を出すには、`RAG_XML_TREE_JSON_SOURCE_URL_TEMPLATE` に `https://…/{document_id}` の
   形のひな形を書く（空なら出さない）。ひな形は取込（分割）のときに chunk の `xml_tree_source_url` へ入るので、変えたら再処理する。

読み方の要点:

- 番号つきの段落を子、その上の番号つきの単位を親にして分割する（親子階層 small-to-big。構造認識でも段落ごとに分ける）。
- 各 chunk に引用ラベル（番号の漢数字と算用数字の両方）と、本文 / 附属の区分を metadata（`xml_tree_*`）と検索の文に入れる。
- MCP の `rag_read_section` は `citation`（引用ラベル。漢数字でも算用数字でもよい）で段落を含む単位を読める。
- 文書のメタデータ（文書名・文書番号・種類など）は抽出の `fields` になり、検索の絞り込み（`extraction_fields`）に使える。
