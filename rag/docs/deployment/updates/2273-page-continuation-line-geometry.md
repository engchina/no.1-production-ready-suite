# 既存環境の更新手順（#2273 ページの境目の段落の続きの判定に行の位置を足す）

ページの境目で切れた段落の続きの判定（文書全体の整理。#2001。Docling の段の境目）を次のように変えた。表の続きの
判定・API・表の変更は無い。

- 前のページの末尾・次のページの先頭の図・表・caption・脚注・ページの定型を読み飛ばして、段落の続きの元・続きを探す
  （ページ下端の図・表の後ろに続く段落もつなぐ）。見出し・数式などほかの record で探すのをやめる。
- 文の終わりの規則（言語資源）に加えて、PDF の文字の層の行の位置で確かめる。
  - 前の段落が 2 行以上なら、最後の行の右端が段落の右端まで届く（差が行の高さ × `RAG_PAGE_CONTINUATION_RIGHT_EDGE_TOLERANCE`
    未満。既定 1.0）。
  - 次の段落が 2 行以上なら、最初の行に字下げが無い（差が行の高さ × `RAG_PAGE_CONTINUATION_INDENT_TOLERANCE` 未満。既定 0.5）。
  - 両方が 2 行以上なら、幅が近い（差が狭いほうの幅 × `RAG_PAGE_CONTINUATION_WIDTH_DIFFERENCE_RATIO` 未満。既定 1.0）。
  - 文字の層の無いページ（スキャン）・縦書き・回転したページ・行の取れない record は、今までどおり文の終わりの規則だけで
    判定する。`RAG_PAGE_CONTINUATION_GEOMETRY_ENABLED=false` で行の位置の確認を切れる。
  - 行の位置で続きにしなかった数は、抽出結果の `parser_artifacts.document_consolidation.continuations_rejected_by_geometry`。
- 同じページの中の段・図をまたぐ続き（段組みの段の境目）は扱わない（Docling の読み順への依存が強く、誤りの影響が大きいため）。
- 既に取り込んだ文書の抽出結果・chunk は変わらない（再取込して解析し直したときに変わる）。設定の値は抽出結果の使い回しの鍵に
  含めないため、値を変えたら対象の文書を解析し直す。

1. 必要なら `rag/backend/.env` に `RAG_PAGE_CONTINUATION_*`（雛形 `rag/backend/.env.example`）を設定し、backend・取込 worker を
   再起動する（既定のままなら設定は要らない）。
