# 既存環境の更新手順（#5502 KB 詳細の文書構造グラフを Wiki の図にする）

KB 詳細の「文書構造索引の構築」のカードを外し、図を「Wiki ナビゲーション」のカードの最下部の「Wiki の図」にした（[Wiki ナビゲーション](../../wiki-navigation.md)）。

- **migration・DDL・設定の変更は無い。** 本番（OCI Compute）は `sudo platform/deploy/suite-update.sh` だけでよい。
- **API**: `GET /api/knowledge-bases/{kb}/wiki/graph` と `…/wiki/graph/*`（読み取りだけ）を足した。画面は文書構造索引の `…/structure-index/*`・`…/graph/*` を呼ばない。
  これらの API・表（`rag_graph_*`・`rag_structure_index_*`）・構築済みの索引は #5511 で削除した（上の手順）。
- **見え方**: 図は保存済みの Wiki の案内だけを出す。案内の無い KB は「Wiki を構築すると、文書・章節・案内のつながりを図で見られます」を出す。
