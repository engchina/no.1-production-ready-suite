# 既存環境の更新手順（#2453 XML ツリー JSON の解析サービスを既定で停止にする）

XML ツリー JSON の解析サービス（`parser-xml-tree-json`）は、文書解析の使用エンジンに選んだときだけ使う（設定の既定
`RAG_PARSER_XML_TREE_JSON_ENABLED=false`）。統合 stack の配備・`suite-update.sh`・`scripts/rag-services.sh install` は、
このサービスの venv・unit・sudoers を今どおり作るが、初めて入れるときに `enable` も起動もしない（既定は停止のサービスの一覧は
[`scripts/rag-systemd.sh`](../../../scripts/rag-systemd.sh) の `RAG_DEFAULT_STOPPED_SERVICES`）。DB の migration・設定の追加は無い。

1. 新しい環境: 配備の後、「運用設定 › サービス管理 › 文書解析(CPU)」の XML ツリー JSON は「停止中」になる。XML ツリー JSON を
   使用エンジンに選ぶときは、この画面で「起動」する（`enable --now`。以後の再起動・再配備でも起動のまま）。
2. 既存の環境: 再配備は今の状態（最後に操作した enable / disable）を保つため、既に起動しているサービスは止めない。使わないなら
   サービス管理画面で「停止」する（`disable --now`。以後の再配備でも停止のまま）。
