---
title: "rag-engine.md から外した削除の経緯の節"
version: 1.0.0
status: archived
archived: 2026-12-07
reason: "削除した機能・規則の経緯の節（標準の回答フローの設定・#593 の取り込み・旧の分割方式・移植元との差分・外部 DomainProfile・削除した並びと切りの規則）。今の仕様は rag-engine.md にあり、今も正しい記述（モデルの比較・検索だけの経路・業務の語の置き場所など）はそちらへ移した"
owner: rag
created: 2026-09-25
updated: 2026-12-06
---

# rag-engine.md から外した削除の経緯の節

> [rag-engine.md](../rag-engine.md) から、削除した機能・規則の経緯の節を、保管した時点のまま移したもの（#6161）。設定名・関数名・画面の名前には、今のコードに無いものを含む。

## 冒頭（別の repo から移した機能のガイドという位置づけ）

題は「rag_poc から移植した機能のガイド（回答フロー・親子階層・Docling 解析）」。

sibling repo `../rag_poc` の、解析から回答生成までの実装を本リポジトリへ移植した機能の使い方と設定をまとめる。

> 用語: 画面と本書では、回答フロー・親子階層（small-to-big）・回答の記録など RAG の標準の用語で呼ぶ（#598）。コードの識別子・設定・API・DB の名前も、#599 で rag_poc から移したときの名前から RAG の標準の名前にした（旧名と新しい名前の対照は [既存環境の更新手順（#599）](../deployment/updates/599-rename-from-rag-poc-names.md)）。

- Gradio UI は移植していない。
- 回答は #594 でこの回答フロー（`AnswerEngine`）だけにした（回答エンジンの選択は削除。標準の回答フローのコード・画面・設定は #595 で削除した）。文書分割の既定も親子階層（`small_to_big`）にした。既存環境の更新手順は [既存環境の更新手順（#594）](../deployment/updates/594-single-answer-method.md) と [既存環境の更新手順（#595）](../deployment/updates/595-remove-standard-answer-flow.md)。
- 解析・分割の rag_poc の処理は選択肢として追加している（解析の既定は Docling）。

## 「rerank の後の並びと切り」から削除した規則

削除した規則（#5165。互換は持たない）: rerank の順と検索の順を枠で混ぜる並び（`RAG_RERANK_SLOT_RATIO`。#4664）、
全候補が下限未満のときに下限を 0.7 倍にしてやり直す処理、rerank の後の採用件数（`RAG_RERANK_TOP_N`）、
文書の選択（rerank の点数の低い文書の候補を後回しにする `RAG_ENGINE_DOCUMENT_SELECTION` /
`RAG_ENGINE_DOCUMENT_SELECTION_SCORE_RATIO`。#1028）と、根拠の不足のときに後回しの文書を戻す処理。

## 「補いの検索と 3 つの経路」から削除した規則

- 削除した規則: 要求の間で交互に選ぶ（`select_new_parents`）、手順の必須の対象の 1 件目の確保・手順ごとの上位の
  選択・参照の頁の根拠を手順の間で交互に選ぶ（`select_step_parents`。`RAG_GUIDE_REFERENCE_MAX_CHUNKS`）、
  検索ごとに文脈を補った根拠を `merge_evidence` で並びの最後に足す処理、後の段のために最初の章節の拡張が入力を
  残す予約（`RAG_SECTION_EXPANSION_FOLLOWUP_RESERVE_PERCENT`。章節の拡張は 1 回になった）。

## 「文脈の補完」から削除した規則

- 削除した規則: 前後の chunk をすべての起点の後ろにまとめて置く・章節の本文を根拠の並びの最後に足す・章節の
  対応がある起点にも前後の chunk を足す・前後の数 0（前後を足さない）。

## 設定一覧から消した行（今のコードに無い設定）

| `RAG_QUESTION_SUBJECT_ROLE_MODEL` | `xai.grok-4.7` | 段ごとのモデル（この行と下の 3 つ。`app/rag/step_models.py` の表 `STEP_MODEL_SETTINGS` と rag_engine の `STEP_LLM_PROVIDERS` が同じ段を持つ）の 1 つ目: 質問の対象の名前の役割（問い・前提・例）の判定の段（#4351）。値はシステム設定 › モデル に登録したモデルの ID で、空は回答のモデル。登録モデルの接続・推論の量・入出力の上限を `RAG_ENGINE_<段>_*` で rag_engine へ渡す。登録していないモデルは接続を渡さず（段の provider は model だけ）、その段は失敗・省略として扱って回答は続ける（回答のモデルへ暗黙に切り替えない。#3240 と同じ）。4 つとも検索方法の画面（回答の検索と生成 › 生成後の回答確認）で選べ、回答の診断の `models` に段ごとに残る。この段の失敗では名前の照合を飛ばす |

## 標準の回答フローの設定の削除（#300 / #594 / #595）

回答フロー（`AnswerEngine`）は回答の設定と回答生成のプロンプトで回答し、標準の回答フロー向けの設定は読まなかった（#300）。#594 で回答をこのフローだけにし、#595 で次の画面・欄・API を削除した。

| 削除した設定 | あった場所 | 今の回答フローでの扱い |
|---|---|---|
| 検索モード・検索オプション（クエリ拡張・LLM マルチクエリ生成・gap-stop・業務適合加重） | 検索・回答設定 > 検索方法、検索・回答プロファイル「検索方法」 | 検索方法の画面は「回答の検索と生成」「回答の記録の保存期間」「質問履歴」の 3 カードになった |
| 回答スタイル | 検索・回答設定 > 回答スタイル（`/settings/generation`）、検索・回答プロファイル「回答スタイル」 | 回答は回答生成のプロンプトの形で書く（回答の記録の保存期間と質問履歴は、#593 で検索方法の画面へ移した） |
| 高度な検索（検索の計画: 書き換え / HyDE / 分解） | 検索・回答設定 > 高度な検索（`/settings/agentic`） | 検索の計画は持たない（#4749） |
| system prompt の版（カスタム回答スタイル） | 検索・回答設定 > 回答プロンプト | 回答プロンプトの画面は回答生成のプロンプトだけになった |
| 回答の役割・口調・既定の回答言語 | 検索・回答プロファイル「回答プロンプト」 | 削除した（保存済みの値は読み込み時に捨て、次に保存すると消える） |

- 削除した画面の URL（`/settings/grounding`・`/settings/generation`・`/settings/agentic`）は検索方法（`/settings/retrieval`）へ移す。
- 削除した API は `GET/PATCH /api/settings/retrieval`・`/grounding`・`/generation`・`/agentic`、`GET/POST /api/settings/prompts`・`POST /api/settings/prompts/{version_id}/activate`。回答の設定は `/api/settings/answering`・`/answer-records`・`/answer-prompts` だけになった。
- 保存済みのロールのメニュー権限 `menu.settings_grounding` / `menu.settings_generation` / `menu.settings_agentic` は読み捨てる。DB の行は #596 のシステムテーブルの更新で削除した（[既存環境の更新手順（#596）](../deployment/updates/596-drop-standard-answer-flow-tables.md)）。

安全チェックは質問と回答の両方に適用する。

## 回答エンジンを 1 つにする前の取り込み（#593）

standard の回答エンジンを消す（#592）前に、standard だけが持っていた次の機能を用意した。standard の挙動と既定は変えていない。

- **チャットのモデル比較**: チャットは比較の列ごとのモデルを `RagPipeline(answer_model_id=...)` で渡し、`AnswerEngine` → `build_engine_settings(answer_model_id=...)` がそのモデル（とその接続）で回答する。以前は列がすべて既定のモデルで答えていた。Vision のモデルは比較の対象ではなく、常に既定の Vision モデルを使う。
- **検索だけの経路**: `SearchRequest.retrieval_only`（既定 `false`）が `true` のとき、`AnswerEngine.retrieve` が RAG 検索の基本の経路の回答と同じ流れ（`generate_answer=false`。主の検索 → rerank → 切る → 文脈の補完。#5173・#5332）で根拠を集め、引用として返す（回答は空）。回答の生成はせず、回答の LLM を呼ばない。図の画像は切り出さない。回答の記録・質問履歴も保存しない（検索の監査は残す）。進捗は `retrieval` の 1 工程。レシピの検索比較が使う。レシピの比較の `filters.chunk_set_id` は Oracle の検索条件（`_oracle_retrieval_where`）でそのまま効く。回答エンジンが standard のときは今までどおり回答していた（`retrieval_only` を無視する。#594 で standard は呼ばれなくなった）。
- **全体既定の画面**: 根拠の前後から加える数・Rerankの全体既定を、取込・検索・回答設定 > 検索方法「回答の検索と生成」で変えられる（`GET` / `PATCH /api/settings/answering`。権限は `menu.settings_retrieval`）。回答の記録の保存期間と質問履歴のカードも同じ画面へ移した（API の権限も `menu.settings_retrieval` に変えた）。
- **回答フローの進捗**: 回答フローの各工程（`rag_engine.generation.execution_record._execution_step`。質問の理解・文書検索（1回目）など）は工程の観測（`observe_call("stage", 工程名)`）の span で、開始で種類 `answer_step` と工程名、終わりで LLM の回数・結果の説明・工程の詳細を観測の `display` に渡す（画面の処理の経過は trace の投影。#3226）。開始と終了は `answer` の中の入れ子の工程の知らせ（`answer_step:<工程名>`。`ANSWER_STEP_STAGE_PREFIX`）にもし、時間切れの文言・MCP の進み具合に使う。
- **固定の同義語 14 組**（`query_transform.SYNONYM_GROUPS`）は既定の別名（aliases）へ移さない。会計・文書管理の一般語と英訳の組で、業務ごとの別名（検索・回答プロファイルの用語・同義語、domain profile の `aliases`）と重なり、移すと回答の検索語が今の挙動から変わるため。#595 で `query_transform.py` ごと削除した。

## 親子階層（`hierarchical_parent_child`）の削除（#271）

LlamaIndex AutoMerging 風の分割方式「親子階層」は削除し、一覧の同じ位置（再帰文字分割の次）に親子階層（small-to-big）を置いた。

- 保存済みの `hierarchical_parent_child`（`backend/.env` の `RAG_CHUNKING_STRATEGY`、文書・レシピの処理設定、KB の構築設定）は、読み込み時に `small_to_big` として扱う。子サイズ `chunk_child_size` / `RAG_CHUNK_CHILD_SIZE` は読まない。DB の移行は不要で、次に保存すると新しい値だけが残る（文書分割の設定を保存すると `.env` から `RAG_CHUNK_CHILD_SIZE` の行も消える）。
- 親子階層で作った配信中の chunk はそのまま検索対象に残り、自動では作り直さない。レシピ一覧の「再処理が必要」は設定の revision で判定するため、読み替えだけでは表示しない（文書単位の処理設定の保存 API と、その応答の差分（drift）は #488 で削除した）。親子階層（small-to-big）で作り直すには、その文書の Chunk を再作成する。
- 親子階層（small-to-big）はどの解析の結果でも親子に分割する（上の「使い方」2.。#3377。#300〜#3377 は Docling 以外の解析結果を構造認識へ縮退していた）。
- 既存環境の更新手順：`backend/.env` の `RAG_CHUNKING_STRATEGY=hierarchical_parent_child` と `RAG_CHUNK_CHILD_SIZE` は、そのままでも起動する（前者は親子階層（small-to-big）として読み、後者は無視する）。構造認識として扱いたい場合は `RAG_CHUNKING_STRATEGY` を `structure_aware` へ変えておく。

## rag_poc との差分

- 解析結果、チャンク、回答はファイル（`.runs/`）ではなく、本リポジトリの Oracle と Object Storage を使う。
- ADB の独自スキーマ（`rag_chunk_runs` / `rag_chunk_embeddings` など）は使わない。検索は backend の hybrid 検索を使う。「検索の実行方式」は Oracle 原生混合索引が既定で、ベクトル検索とOracle Textの個別SQL方式も明示選択できる。どちらも検索方式・検索文の重み付き RRF を一度だけ行う。旧独立 schema の adapter は原生方式を選ぶと明示エラーにし、暗黙に個別SQL方式へ戻さない。
- chicago / osaka の 2 系統 LLM 設定と、OCI SDK の LLM 経路は廃止した。
- 移植していないもの：
  - Gradio UI、PPT 資料、`verify/` の問題セット（データは移さない。検証 CLI `app.rag.answer_verify_cli` で rag_poc の `cases.json` / をそのまま使える）
  - `evaluate_crag_grader.py`（rag_poc 独自の ADB の保存先から候補を組み立てる設計のため）と、`run_answer_eval.py` の Excel 出力・LLM 呼び出し回数の集計
  - フィードバックから FAQ・評価データセットへの自動昇格（管理者がフィードバック画面の詳細から 1 件ずつ「Approved FAQ に登録」（質問と回答だけ。#5107）「品質評価のケースを書き出す」（評価リクエストの Excel の 1 行。#2065）する。FAQ の変換と除外の規則は `approved_faq_import_row_from_answer_feedback` を使う）

## 外部 DomainProfile の廃止（#3668）

外部 JSON の業務分類・別名・判定語を自動読込する機能は廃止した。文書に保存済みの分類と、その検索範囲から照合する業務名は引き続き使う。分類名を外部の一覧から補正したり、パスの語から大分類・中分類を決めたりしない。任意の手入力分類は保存した名前のまま復元する。

別名は検索・回答プロファイルの「用語・同義語」、検索で保護する語は「ドメインキーワード」、回答前の確認は業務ガイド、回答の指示は回答プロンプトの役割の文を使用する。一般的な日本語の質問理解・条件の読取り・言語資源は維持する。旧ファイルの内容をこれらの設定へ自動コピーしない。

SDK の `DomainProfile`、`Runtime.profile`、`create_oracle_application(profile=...)` は削除した。Runtime の Prompt 上書きは `prompt_overrides`、Prompt ファイルの保存先は `ResourcePaths.prompts` / `Settings.prompt_dir` で明示する。
