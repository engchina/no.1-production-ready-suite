---
title: "検索の段階別予算と比較（#3682）"
version: 1.1.0
status: approved
owner: rag
created: 2026-10-27
updated: 2026-12-07
---

# 検索の段階別予算と比較（#3682）

## 契約と互換性

検索範囲（権限・KB・基準日・active artifact）を確定し、各検索文の hybrid 検索、RRF、候補選択、Rerank、起点選択、原文の読取、回答入力の予算の順で適用する。KB の membership と文書レシピの成果物を変更しない。

| 段 | 全体設定 | 役割 |
|---|---|---|
| 検索経路ごとの取得 | `RAG_RETRIEVAL_QUERY_LIMIT` | ベクトル・全文の経路ごとの件数。取得した候補は重複を除いてすべて Rerank に渡す。起点数とは独立（#5443・#5829） |
| 検索経路ごとの文書の上限 | `RAG_RETRIEVAL_MAX_CANDIDATES_PER_DOCUMENT` | 経路ごとの一覧に 1 つの文書が占める数の上限。コードの既定は上限なしで、値は環境ごとに実測して設定で決める（決定 [D-5854](./decisions/D-5854-candidates-per-document-cap.md)） |
| Rerank の 1 回の要求の候補数 | `RAG_RERANK_MAX_DOCUMENTS_PER_REQUEST` | OCI の 1 回の要求の上限（超えると 400 を返す）。超える候補は分けて送り、点数は変わらない |
| Rerank 後の採用 | `RAG_RERANK_MIN_RELEVANCE_SCORE` / `RAG_RERANK_MIN_RELEVANCE_FALLBACK_RATIO` / `RAG_MAX_ANCHORS_PER_DOCUMENT` | 下限以上の候補を点数の順に採る。資料の候補が 1 件も下限に届かなければ下限に比を掛けて 1 回だけ下げる（比が 0 なら下げない。#5443）。文書ごとの上限（0 = 上限なし。#5443）の後に起点数 `top_k` で 1 回だけ切る（#5165。Top-N は削除） |
| 回答起点 | `top_k` / 省略時 `RAG_SEARCH_TOP_K_DEFAULT` | 親へ集約した原文は 1 枠とし、同じ親の子の引用位置を追加しても次の原文の枠を消費しない（#5443） |
| 回答本文 | 設定の項目なし（回答のモデルの入力の上限の 1/2。#5813）と、既存の record・モデルの入力の予算 | 採用前の取得と、モデルへ渡す原文を区別する（[reference-answer-flow.md](./reference-answer-flow.md)「原文の選択と分割読取」） |

既定の値と範囲は、`rag/backend/app/config.py` の同じ名前の項目（`rag_retrieval_query_limit` など）と `rag/backend/.env.example` を正とし、この表には写さない。段ごとの動作の説明は [rag-engine.md](./rag-engine.md) の「候補の集め方と文書ごとの候補の上限」「rerank の後の並びと切り」にある。既定はいずれも測定した最適値ではなく、候補の幅と根拠の量を抑えるために決めた値である。実サービスの品質・費用・時間の比較は別に行う。

Rerank の入力の件数では切らない（融合後の基本候補の上限・候補の多様化・Rerank の入力の合計上限は、主の検索が 1 つの検索文になった #5159 の後は働いていなかったため #5443 で削除した）。同じ成果物の同じ原文は 1 つにまとめる（`rag_engine/retrieval/candidate_budget.py`）。明示参照・実体・章節の検索拡張の chunk は rerank の候補に入らない（rerank と起点の選択の後に最後の根拠へ合わせる。#5162）。添付は rerank の候補に入る。

同じ chunk ID、および同じ文書・成果物・抽出元 ID・本文の重複だけを候補予算の前にまとめる。別版・レシピ・文書の同文、出所が不明な同文、別ページの繰り返しは統合しない。

原文読取は精排後の起点から行う。親子方式は保存済み親本文、その他は命中と同じ成果物の近傍（#3681）。既読の範囲は回答内で再利用する。検索拡張の chunk の本文は、最後の根拠へ合わせるときに使うため前もって読む。原文の読取に失敗したときは成功扱いせず既存の失敗経路へ伝える。

## 観測

回答の記録の `diagnostics.retrieval_stages` は各検索ごとに、段（`stage`）の名前を付けた記録を順番に残す: 融合の順位と外した候補（`candidate_fusion`）、Rerank の入力と出力・関連度の下限（`rerank_input`・`rerank_output`・`rerank_threshold`）、Rerank の後に残った候補（`post_rerank_policies`）、検索拡張の chunk（`search_expansion`）、ページ範囲で外した親（`context_page_scope`）、回答の文脈へ採った原文（`answer_context`）など。語の命中率や候補の件数を「回答に十分」の判定に読み替えない。追加の検索（主の検索の後に足す検索）は共有の回数の枠（`ExtraRetrievalBudget`）と期限の中で行い、生成の後に探し直して再生成する段は無い（[retrieval-overflow.md](./retrieval-overflow.md)）。

## 同一条件の比較

検索の工程（rerank・参照の展開・実体の拡張・章節の拡張）を 1 つずつ無効にして full と比べる除去実験は、`python -m app.rag.evaluation_run_cli ablate`（#2573。`app/rag/evaluation_ablation.py`）で実行できる。使い方と表の項目は [rag/evaluation/README.md](../evaluation/README.md)「検索の工程ごとの除去実験」にある。1 つの評価を流す入口は `backend/app/rag/evaluation_cli.py`（`python -m app.rag.evaluation_cli <EvaluationRunRequest.json>`）と `POST /api/evaluation/jobs/run`。認証済みの環境の権限・CSRF などは既存の API の要件に従う。CLI の接続先の指定だけで認証を迂回できるわけではない。

件数の予算の対照（下の表）を、通信せずに準備するのは `backend/app/rag/retrieval_budget_plan.py`。既存の `EvaluationRunRequest` の JSON を検証し、ケース・対象・範囲・既存の回答設定を保った対照ごとの JSON（`baseline`・`without-reference`・`without-entity`・`without-section`・`with-anchor-document-cap`）と環境の差分、manifest を新しいディレクトリへ書く。実サービスを呼ばず、設定も配備も変更しない。

```bash
# repo直下で、合成ケースの既存評価JSONを準備してから実行する。
cd rag/backend
uv run python -m app.rag.retrieval_budget_plan ../../tmp/retrieval-ab/input.json \
  --output-dir ../../tmp/retrieval-ab/prepared
```

`prepared/<対照名>.json` は `python -m app.rag.evaluation_run_cli run <対照名>.json --expanded` の入力になる。参照・実体・章節の拡張は 拡張の経路だけで動くので、`--expanded` を付けないと（画面では「拡張あり」、API と `evaluation_cli` では `"expanded": true` が無いと）、どの対照も同じ経路を測る（#7456）。今の対照はどれも要求の `rag_overrides` だけで切り替えるので、`<対照名>.env`（環境全体の差分）は空になる。環境の差分がある対照を足したときは、この CLI は backend の処理を自分のプロセスで流すので、その環境変数を付けて実行する。実行・費用・配備の承認を得るまで投入しない。manifestの `executed=false` は準備だけを表し、実行結果の代わりにはしない。入力JSONと出力には評価の原文が入るため、`tmp/` 等のローカル領域だけに置き、公開しない。

設定ごとに同じ合成ケース・索引・artifact・scope・モデル・採点版を固定し、プロファイルを含む実際の有効設定を別途snapshotする。manifestの入力hashは実際の索引・設定が同じことまでは証明しない。結果では記録の `retrieval_stages` と有効設定を照合する。

| 対照 | 変更する設定だけ | 判断対象 |
|---|---|---|
| 既定 | 既定の有効段 | 比較の基準 |
| 文書ごとの起点制限あり | 要求の `max_anchors_per_document=5` | 起点の文書分散の影響（既定の上限なしに上限 5 を付けたときの比較） |
| 各拡張を単独除去 | 参照・実体・章節を要求の `rag_overrides`（`reference_expansion_enabled`・`entity_expansion_enabled`・`section_expansion_enabled`）で OFF | 実際に適用した段だけの条件付き寄与。プロファイルの上書きがある場合は有効設定の照合が必要 |

実行には単一文書の複数手順、複数文書比較、親子/非親子、重複、別artifact、明示参照、権限外を含める。各段で必要根拠の ID の残存率/順位を測り、最終回答は正確性・必要事項・引用の支持で評価する。呼出数・使用量・p50/p95・キャッシュ条件・失敗/未完了の分母も残す。機能のための成果物が無いケースを「効果なし」に数えない。

決定論 stub の回帰（`rag/backend/tests/test_retrieval_budget_plan.py`）は、準備の契約を確かめるもので、品質を証明しない。起点の文書ごとの上限の既定は WeKnora と同じ上限なしである（#5443）。既定の値の見直しと各拡張の採否は、測定の結果を #3682 に記録して決める（決めた値は `decisions/` に置く）。

## 明示されたページ範囲（#3700）

件数・文字の予算は、利用者が明示した `page_ranges` を広げない。範囲を指定した検索では、親・近傍の全文がその範囲内であることを原文の位置から確認して渡す。範囲をまたぐ chunk や位置の不明な本文は、重なった一部を推測して全文採用しない。親の位置を証明できない既存成果物は命中子に戻し、診断に理由を残す。新しく取り込む親子成果物には親全文のページ開始・終了を保持する。

検索ごとに異なる範囲は既読キャッシュと近傍のグループを分離する。ページ範囲の外にある1ページ目の本文も背景として追加しない。範囲指定がない呼出は従来の父・近傍展開を維持し、PDFのプレビューで表示しているページから暗黙の範囲を作らない。この条件は文書へのアクセス権とは別に適用する。
