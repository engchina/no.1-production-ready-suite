# 既存環境の更新手順（#5173 補いの検索を主の検索と同じ切りと合わせ込みにし、3 つの経路の根拠の流れを 1 つにする）

語数上限の要求別の補完・業務ガイドの手順ごとの検索を、検索ごとに「検索 → rerank → 関連度の下限 → `top_k` で切る」に
し、切った根拠を検索拡張と同じ規則で主の検索の根拠へ合わせてから文脈を補うようにした。回答・検索だけ（レシピの
検索比較）・RAG 検索の画面・MCP の `rag_retrieve_evidence` は同じ 1 つの流れで根拠を集める
（[rag-engine.md の「補いの検索と 3 つの経路」](../../rag-engine.md#補いの検索と-3-つの経路5173)）。表・migration・API path は
変えていない。未リリースのため互換は持たない。

削除した設定（`backend/.env` に残っていても読まない。起動は止まらない）:

| 設定 | 内容 | 代わり |
|---|---|---|
| `RAG_GUIDE_REFERENCE_MAX_CHUNKS` | 参照の頁に絞った検索の根拠を手順の間で交互に選ぶ合計の上限 | 検索ごとに上位 `RAG_GUIDE_STEP_CHUNKS_PER_STEP` 件 |
| `RAG_SECTION_EXPANSION_FOLLOWUP_RESERVE_PERCENT` | 後の段（業務ガイドの手順）のために最初の章節の拡張が残す入力の割合 | 無し（章節の拡張は補いの根拠を合わせた後に 1 回） |

変えた動き:

- 検索だけ（`retrieval_only`）が rerank・補いの検索・文脈の補完（章節の拡張を含む）を行う。根拠の件数と並びは
  RAG 検索の画面（回答を作らない検索）と同じになる。図の画像は今までどおり切り出さない。
- MCP の `rag_retrieve_evidence` は主の文書の検索の後で止めず、章節の拡張・要求別の補完・業務ガイドの手順の検索まで
  行う（応答は遅くなることがある）。`evidence` の並びは回答と同じ根拠の並びのまま（`evidence_limit` を超えるときは
  当たった根拠を先に残す）。契約 `platform/contracts/mcp/rag-tools.json` の説明を更新した。
- 要求別の補完は、足す根拠の合計（`RAG_REQUEST_COVERAGE_MAX_CHUNKS`）を要求の数で割った件数で検索ごとに切る。
- 章節の拡張が起点の所有の章節を読めなかったときは、その起点を前後 N 件（親子分割は親）で補う。

1. `backend/.env` の `RAG_GUIDE_REFERENCE_MAX_CHUNKS`・`RAG_SECTION_EXPANSION_FOLLOWUP_RESERVE_PERCENT` の行を消す
   （残しても読まないが、意味の無い行を残さない）。
2. backend を再起動する。
