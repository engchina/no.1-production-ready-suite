---
title: "参考 RAG プロジェクト一覧"
version: 1.2.0
status: approved
owner: rag
created: 2026-06-14
updated: 2026-12-09
---

# 参考 RAG プロジェクト一覧

> 本ドキュメントは **Production Ready RAG が参照する外部 OSS / 研究プロジェクトのカタログ** です。
> 目的は「各プロジェクトの優れた点を抽出し、本プロジェクトに統合する」こと。
> 技術選定の正本は [docs/agents/tech-stack.md](../../docs/agents/tech-stack.md)。本一覧はあくまで **着想・ベストプラクティスの調査源**であり、
> 採用する場合も本プロジェクトの確定スタック(OCI Enterprise AI / OCI Generative AI Cohere / Oracle AI Database / Vite + React Router)に
> 合わせて再実装する。外部ベクトル DB・別の基盤をそのまま導入しないこと(逸脱は理由を添えて利用者に確認する)。
>
> 「本プロジェクトへの再マップ」の欄は、今の実装にあるものは今の名前で書き、実装していない案は「案」「参考」と書く。2026-06 の時点の実装差分の一覧と未完了の点検は、保管した [archive/reference-rag-projects-implementation-notes-2026-06.md](./archive/reference-rag-projects-implementation-notes-2026-06.md) にある（今の仕様ではない）。

---

## 1. 優先 POC 候補:OSS RAG プロダクト / プラットフォーム

| プロジェクト | 種別 | 適合シナリオ | 評価メモ |
|---|---|---|---|
| **Dify** | 企業向け LLM アプリ / RAG / Agent プラットフォーム | 企業ナレッジベース、ワークフロー、Agent、可視化オーケストレーション | プロダクト化が最も進んだものの一つ。RAG 処理フロー・workflow・Agent・モデル管理・可観測性が一通り揃う。Knowledge Pipeline でデータソース→抽出→処理→ナレッジ保管の企業 RAG 運用チェーンを強化中。 |
| **RAGFlow** | RAG 特化のプロダクト級エンジン | PDF・Office・複雑フォーマット文書、引用付き QA | 「専門 RAG エンジン」寄り。deep document understanding・複雑フォーマット解析・引用トレーサビリティを重視。文書品質要求が高い場面向け。 |
| **AnythingLLM** | ローカル / プライベート RAG プロダクト | 個人・チーム・私有ナレッジベース | 導入が速い。ローカル/クラウド LLM、文書取込、マルチユーザ、Agent、ベクトル DB、文書パイプライン対応。 |
| **Open WebUI** | セルフホスト AI ポータル + RAG | Ollama、ローカルモデル、OpenAI 互換 API ポータル | 純 RAG ではないが、企業/チームのセルフホスト AI 入口として強力。RAG inference engine 内蔵。統一チャット入口向け。 |
| **FastGPT** | ナレッジベース + RAG + 可視化ワークフロー | 中国語企業ナレッジ、カスタマーサポート、社内 QA | データ処理・RAG 検索・visual workflow・hybrid search・rerank・OpenAPI 内蔵。**SaaS 形態へのライセンス制限に注意**。 |
| **MaxKB** | RAG + Workflow + MCP プラットフォーム | サポート、社内ナレッジ、研究/教育 | 文書/Web/テキスト取込、チャンク分割、ベクトル化、ワークフロー、MCP ツール呼び出しに対応。 |
| **QAnything** | ナレッジベース QA システム | 中国語文書 QA、多フォーマットナレッジ | Qwen 生態系ベース。PDF・Word・PPT・Markdown・メール・画像・Web など多形式対応。 |
| **Kotaemon** | 文書チャット RAG UI | 軽量文書 QA、UI の二次開発 | "clean & customizable RAG UI" という明快な立ち位置。"chat with documents" の素早い構築向け。 |
| **PrivateGPT** | ローカル/プライベート RAG | オフライン、データを外に出さない文書 QA | documents fully offline / no data leaves machine を強調。セキュリティ・プライバシー優先。 |
| **DocsGPT** | プライベート AI / 文書 Agent プラットフォーム | 文書アシスタント、私有デプロイ | 「文書 AI プラットフォーム」寄り。ローカル/クラウド API/ローカル推論の各デプロイ対応。 |
| **R2R** | RAG バックエンド / API プラットフォーム | REST API・ハイブリッド検索・ナレッジグラフ・文書管理が必要な場合 | 開発者がバックエンド能力を組む用途に最適。multimodal ingestion・hybrid search・knowledge graphs・document management 提供。 |
| **DB-GPT** | DB / データ資産 Agent + RAG | DB 問い合わせ、BI、DWH、CSV/Excel QA | 「データ + RAG + Agent」シナリオ向け。DB・CSV・Excel・DWH・ナレッジベースを接続。 |

### 1.1 文書の所属と処理の設定

| プロジェクト | 文書所属 | 構築設定の扱い | 本プロジェクトでの判断 |
|---|---|---|---|
| Dify | `Document.dataset_id` による単一 Dataset | Dataset の索引方式/embedding と文書 process rule を同じ Dataset 文脈で表示 | 単一所属はコピーしない。文書は複数のナレッジベースに所属できる |
| RAGFlow | `Document.kb_id` による単一 KB | KB 既定と文書の `parser_id / parser_config` を単一 KB 文脈で表示 | parser/chunk の説明粒度だけを参考にする |
| PowerRAG | RAGFlow の database / data model を共有 | RAGFlow 互換に構造抽出・複数 parser・検索能力を追加 | 単一 KB 所属は継承しない |

本プロジェクトは 1 文書を複数 KB が参照でき、ナレッジベースは所属（スコープ）だけを持つ。文書の処理の設定は文書のレシピ、検索・回答の設定は検索・回答プロファイルが持ち、KB ごとの構築設定は持たない（[knowledge-base-management.md](./knowledge-base-management.md)・[agents/settings-responsibility.md](./agents/settings-responsibility.md)）。

## 2. 重点トラッキング:GraphRAG / マルチモーダル / Agentic RAG

| プロジェクト | 種別 | 着目理由 |
|---|---|---|
| **Microsoft GraphRAG** | GraphRAG フレームワーク | LLM で非構造化テキストからナレッジグラフ・community summaries を構築し私有データ QA を強化。GraphRAG 方向の代表格。 |
| **LightRAG** | 軽量 GraphRAG | graph + vector の二層検索、増分更新対応。研究・二次開発向け。 |
| **RAG-Anything** (HKUDS) | マルチモーダル RAG | LightRAG ベース。text/image/table/equation/chart など多モーダル文書対応。論文・財務帳票・複雑文書向け。**重点トラッキング**。 |
| **PageIndex** (VectifyAI) | Vectorless / 推論ベース RAG | no vector DB・no chunking・file-level tree・reasoning-based retrieval。「次世代インデックス範式」として要注目。 |
| **Understand-Anything** (Egonex-AI) | コード/文書ナレッジグラフ | コードベース・文書をインタラクティブな knowledge graph 化。コード理解・アーキ QA・agent memory 向け。 |
| **Graphiti** (getzep) | リアルタイムナレッジグラフ / Agent Memory | AI Agent 向け temporal knowledge graph。事実の更新/失効、vector + 全文 + グラフ走査検索。 |
| **Cognee** (topoteretes) | Agent memory + KG + vector | vector embeddings・graph reasoning・ontology generation を統合。長期記憶・企業 Agent コンテキスト層向け。 |
| **OpenSPG / KAG** | 知識増強生成 | ナレッジグラフ増強・論理推論・専門領域 QA 寄り。高信頼・強構造化業務向け。 |
| **Neo4j GraphRAG** | Neo4j 公式 GraphRAG パッケージ | 既に Neo4j を使う企業向けの公式ルート。グラフ DB 駆動の RAG。 |
| **UR2** (Tsinghua-dhy) | RAG + 強化学習 研究 | ACL 2026 ORAL。検索と推論を RL で動的協調。プロダクトではないが研究価値高。 |
| **agentic-rag-for-dummies** | Agentic RAG 教材 / 雛形 | LangGraph・memory・human-in-the-loop・query clarification・self-correction・RAGAS・Langfuse を網羅。アーキ参考価値高。 |
| **ai-agents-for-beginners** (Microsoft) | Agent 教材 | Agent 入門。Agentic RAG の章を含む。チーム学習向け。 |
| **rag-zero-hallucinations** (FareedKhan-dev) | Zero-Hallucination RAG エンドツーエンド参照(チュートリアル + コード) | **near-zero hallucination を最優先にした end-to-end RAG**。hybrid 検索(dense + BM25 を RRF 融合)→ rerank(150→20)→ query routing / multi-hop 分解 → **文単位で引用必須の生成 or 棄権トークン** → **atomic claim 分解 + faithfulness judge** → **校正済み棄権** → **CRAG 自己修正ループ(証拠が弱ければ再検索)**。4 層のハルシネーション防止(正しい証拠を引く / 文脈のみで生成 / claim を検証 / 不確かなら棄権)が本プロジェクトの「安全チェック + 引用 lineage + 評価」志向と最も整合(取り込んだ範囲と取り込まない範囲は §2.1)。**重点トラッキング**。確定スタックへの詳細再マップは §2.1。 |
| **knowledge-navigator** (jsonlicn) | Vectorless / ファイル単位ナビゲーション型 RAG(チュートリアル + コード) | **チャンク分割を捨て、LLM に整備済み文書の「目録」を読ませ、自分で原文ファイルを開かせる**。文書を Markdown へ治理 → ファイル単位で 1 知識単元に整理 → 各ファイル要約を**階層マージ形式の Markdown インデックス**(`index_all.md`)に集約 → 質問時にインデックスを context へロード → LLM が ReAct で読むべきファイルパスを選択 → 原文全文を読んで**ファイルパス引用付き**で回答。外部ベクトル DB 不要(全量 / 分块モード)。PageIndex と同系統の vectorless・file-level・reasoning-based retrieval。**重点トラッキング**。再マップは §2.2。 |

> **本プロジェクトへの再マップ**: GraphRAG 系(Microsoft GraphRAG / LightRAG)は取り込まない。文書の間・章節の間のつながりは Wiki の案内と関連(#4941・#5492)で持ち、ナレッジベースの「Wiki の図」で見せる(#5502。[wiki-navigation.md](./wiki-navigation.md))。Agentic 系(agentic-rag-for-dummies / LangGraph 的な query rewriting・sub-question decomposition・iterative RAG)は RAG の中に持たない。RAG の回答フローは主検索 1 回で検索して回答し(#4749・#5159)、質問の言い換え・分解・HyDE・補正検索(CRAG)はしない。多段の質問は Agent が MCP のツール(`rag_search`・`rag_outline`・`rag_read_section` など)で読み進める([rag-architecture.md](./rag-architecture.md))。外部グラフ DB(Neo4j 等)はそのまま導入せず、確定スタック(Oracle AI Database + OCI Enterprise AI)へ再マップする。

### 2.1 Zero-Hallucination RAG 処理フロー(引用・検証・棄権・CRAG): FareedKhan-dev/rag-zero-hallucinations

> **near-zero hallucination を最優先に置いた end-to-end RAG チュートリアル**(語料は HotpotQA、回答不能セットに SQuAD v2 + 手書き false premise、verifier 評価に HaluBench)。
> 「完璧な生成」を狙わず、**唯一の安全な失敗モード=理由付きの棄権(refusal)** へ不確かな質問を寄せる設計思想が、本プロジェクトの安全チェック / 引用 lineage 志向と深く一致する。
> ただし原実装は **LanceDB(外部ベクトル DB)・Qwen3 + vLLM(別 LLM provider)・bm25s(別 sparse 実装)・datasketch(MinHash)・LangGraph** を使うため、**そのまま導入せず**確定スタック(Oracle AI Vector Search / OCI Enterprise AI / OCI Generative AI Cohere)へ必ず再マップする(技術選定は [tech-stack.md](../../docs/agents/tech-stack.md)。逸脱導入は不可、必要時は理由を添えて要確認)。

**4 層ハルシネーション防止アーキテクチャ(① 正しい証拠を引く → ② 文脈のみで生成 → ③ claim を検証 → ④ 不確かなら棄権)→ 本プロジェクトへの再マップ:**

> 回答は回答フロー(`app/rag/answer_engine.py`・`packages/rag_engine`。#594)だけで行う。下の表の再マップ先は、今の回答フローにある機能と、実装していない案を分けて書く。

| 原実装の段階 / 手法(参考) | 原実装の技術 | 本プロジェクトの確定スタックへの再マップ |
|---|---|---|
| **取込: 正規化 + 近似重複除去 + 構造認識 chunk** | NFKC 正規化 / MinHash LSH dedup(閾値 0.9・64 perm, datasketch) / 文単位 256-token・overlap 32 の chunk + **1 文 context prefix**(各 chunk を単独で曖昧でなくする) | NFKC の正規化は検索用の本文に適用済み(#1336)。重複は原本の SHA-256 と、抽出した本文の SHA-256(#5313)で判定する(MinHash LSH の近似重複除去は実装していない)。context prefix に当たるのは、検索用テキストへ文書名・章節パスのヘッダを足す設定(「文脈ヘッダを検索対象へ追加」。既定 OFF) |
| **索引: hybrid(dense + sparse)** | LanceDB(IVF_PQ on-disk)+ **bm25s** posting、10M+ vectors へスケール | **Oracle AI Vector Search(`VECTOR(1536, FLOAT32)`)+ Oracle Text** の既存 hybrid(RRF)。索引精度は `rag_vector_index_profile`。**LanceDB / bm25s は導入しない** |
| **検索: RRF 融合 + rerank 150→20** | reciprocal rank fusion(k=60, スコア正規化なし)+ cross-encoder rerank(Qwen3-Reranker-4B) | 回答フローの hybrid 検索の RRF 融合(原質問主軸の重み付き)+ **OCI Generative AI Cohere Rerank v4 fast**(候補 N→top-k)。rerank を別 provider にせず Cohere へ |
| **路由 + 分解** | LLM で no_retrieval / single_hop / multi_hop を分類、multi-hop を 2–3 sub-question へ分解、**false-premise(誤前提)検出** | 実装しない。RAG の回答フローは質問を言い換え・分解せず、主検索は 1 回(#4749・#5159)。検索の要らない発話(挨拶・雑談)の判定はチャットの履歴による書き換えの呼び出しで行う(#4787)。多段の質問は Agent が MCP のツールで読み進める。誤前提の検出の専用の工程は持たない |
| **引用付き生成 or 棄権** | 文ごとに inline citation 必須・passage ID 検証(無効引用は除去)、回答不能は **ABSTAIN_TOKEN(`INSUFFICIENT_EVIDENCE`)** | 回答フローの回答生成のプロンプト(取込・検索・回答設定 > 回答プロンプト)と、生成の後の引用の実在と形式の検査(コード。#4714)。citation は既存 traceable citation lineage、棄権は根拠が足りないときの理由(`insufficient_reason`)と人手確認の要否 |
| **claim 検証(faithfulness judge)** | 回答を **atomic claim へ分解**、各 claim を引用文脈に対し faithfulness judge(Qwen3-32B)が [0,1] でスコア、**最弱 claim 基準**(全 claim が τ=0.3 超で合格)、CoVe(Chain-of-Verification)で境界回答を修復 | 回答フローの回答文の生成と引用の確認(引用の実在と形式をコードで確かめる。主張と原文の意味の照合は生成のモデルが同じ呼び出しの中で行う)。品質評価は標準回答に照らした正確性(`answer_correctness`)だけを LLM で判定する。外部評価 SaaS / 追加 LLM-as-judge provider は増やさない |
| **校正済み棄権(calibrated abstention)** | 各シグナルを統合し risk-coverage 曲線で閾値調整、support 不足なら棄権 | 実装していない(参考)。根拠が足りないときは、候補 0 件の固定文と、生成のモデルが返す足りない理由(`insufficient_reason`)で扱う。語の重なりや点数の閾値で棄権を決めない |
| **CRAG 自己修正 agent** | LangGraph 状態機械、evidence grade(0–1)で routing(≥0.7 生成 / <0.4 棄権 / 0.4–0.7 はクエリ精緻化 + 再検索)、hop budget 上限 3 | 実装しない(#4749)。回答の流れは検索して回答する 1 本で、LLM による根拠の十分性の判定と補正検索はしない。rerank の関連度の下限に 1 件も届かないときだけ、下限を 1 回下げて判断し直す(#5443) |
| **評価: ハルシネーション採点 + 1000 万 vector ベンチ** | 200 問 golden set で hallucination 採点、HaluBench で verifier 評価(AUROC 0.702)、faithfulness 0.908 / context recall@20 0.97 / coverage 46% vs abstain 54%、10M index(p95 18.48ms / 38.8GB)→ 100M 外挿(p95 77.58ms / 388GB) | `rag_evaluation_suite`(`standard` / `strict`。#591)は、検索の `required_evidence_recall`・`mrr` と回答の `answer_correctness`(標準回答に照らした正確性。LLM の判定はこの 1 本。#4781)で測る([evaluation-observability-guardrails.md](./evaluation-observability-guardrails.md))。golden set は本プロジェクト評価ゴールデンの作り方の手本。大規模ベンチは Oracle AI Database の索引 scaling 検証観点として参照 |

> **本プロジェクトへの示唆**: ① **棄権を一級市民にする**(回答率を下げてでも誤答を出さない安全側設計)、② **文単位の引用必須 + 引用検証**(無効引用の除去)は、回答フローの引用の検査として取り込んでいる。③ claim 分解 + faithfulness 閾値の gate と ④ CRAG の三分岐は、生成の後の LLM の採点・補正検索を持たない方針(#4714・#4749)のため取り込まない。**外部ベクトル DB(LanceDB)・別 LLM provider(Qwen3 / vLLM)・bm25s は導入しない。**

### 2.2 Vectorless / ファイル単位ナビゲーション型 RAG: jsonlicn/knowledge-navigator

> **「チャンクを捨て、LLM に文書を人間のように翻させる」**ことを主張する vectorless RAG チュートリアル(Python 3.10+ / ReAct エージェント / `gpt-4o` 既定・**外部ベクトル DB なし**、`summarizer.py` で索引生成 → `chat.py` でナビゲーション + 回答)。
> 文書をファイル単位の知識単元に治理し、各ファイル要約を**階層マージ形式の Markdown インデックス**(`index_all.md`、共通パス前缀を見出し化して逐行フルパスより token を 15–20% 節約)へ集約 → 質問時にインデックスを context へロード → LLM が読むべき**ファイルパス**を ReAct で選択 → 原文全文を読んで**ファイルパス引用付き**で回答する。256K context で約 70% を索引に充てれば 600–700 ファイル相当を全量ロードでき、超過時は **分块索引(~500 件/バッチ)** / **分層ドリルダウン** で拡張する。
> 本プロジェクトは既に **vectorless / reasoning retrieval の PageIndex**(§2)と **navigation tree + node 要約 + progressive disclosure**(Knowhere 取込、§5)を追跡しており、本案はその「ファイル単位・索引主導・引用可検証」志向を**ひとつの完結したエージェント検索ループ**として具体化したもの。**外部ベクトル DB を増やさない方針とむしろ整合**するが、LLM=`gpt-4o`(と要約用 7B)は **OCI Enterprise AI** へ、文書治理は本プロジェクトの取込の工程(前処理 → 解析 → 分割 → 索引)へ再マップする。

| 原実装の設計(参考) | 本プロジェクトの確定スタック / 既存機能への再マップ |
|---|---|
| **文書治理 → Markdown、ファイル=1 知識単元** | 既存の取込の工程(前処理 → 解析 → 分割 → 索引。解析の結果は文書の詳細で確かめられる)と `StructuredExtraction`。原本は書き換えずに保持する(既存方針と一致) |
| **階層マージ形式の Markdown 索引(共通パス前缀を見出し化)+ 各ファイル要約** | 既存の **navigation tree + node 要約 + progressive disclosure**(`app/rag/navigation.py`。取込時に抽出結果の `navigation` へ保存する)を「ファイル単位の索引ビュー」へ拡張。要約生成は 7B ではなく **OCI Enterprise AI**。索引はキャッシュし、変更ファイルだけ増分更新 |
| **LLM が索引を読み、読むべきファイルパスを ReAct で選択** | Agent が MCP の `rag_outline`(章節の目録)を読み、`rag_read_section` / `rag_read_document` で必要な原文を読む。回答フローの中では、目次からの章節の選択(拡張の経路)が同じ考え方 |
| **原文全文を読んで生成(チャンクを混ぜない)** | 文脈の補完が、当たった根拠の章節・親の本文をまとめて読む([rag-engine.md の「文脈の補完」](./rag-engine.md#文脈の補完5168))。文書全体を読むのは Agent の `rag_read_document`。分割の方式 `page_level` はページ単位の粗い chunk |
| **ファイルパス引用(直接開いて検証可能)** | 引用は chunk・ページ・章節の場所(`locator`)で示し、画面と MCP の `rag_read_source` で原文を開いて確かめられる |
| **vector-assist(任意): ベクトル + パス + 要約のみ保存、切片原文は保存しない** | **Oracle AI Vector Search を「回答源」ではなく「ナビゲーション信号」として使う**設計。ベクトルは file-path への定位ヒントに留め、回答は常に原文ファイルから。外部ベクトル DB は導入しない |

> **本プロジェクトへの示唆**: ① **索引を「人間可読・LLM 可読の Markdown 目録」として一級資産にする**(共通パス前缀の見出し化で token 節約、キャッシュ + 増分更新)、② **ベクトル検索を回答源ではなくナビゲーション信号へ降格**して引用可検証性を担保、③ **粗粒度(ファイル / 文書単位)検索モード**を chunk 主導経路と並立させる、は確定スタック内で実装でき、既存の navigation と回答フロー(small-to-big)と PageIndex 追跡を補強する。適用境界(未治理の雑多ファイル堆、超大規模 Web 検索、リアルタイム流データ、純グラフ推理)は原文と同じく明示する。**外部ベクトル DB・別 LLM provider は導入しない。**

## 3. 自社 RAG 構築で避けて通れないフレームワーク / コンポーネント

| プロジェクト | 種別 | 価値 |
|---|---|---|
| **LlamaIndex** | RAG / document agent フレームワーク | データ接続・索引・document agent・解析・抽出・RAG に強い。複雑ナレッジベースのバックエンド向け。 |
| **LangChain / LangGraph** | Agent / LLM アプリフレームワーク | LangChain は LLM アプリ部品の合成、LangGraph は長期稼働・状態付き・復元可能・human-in-the-loop な Agent 向け。 |
| **Haystack** (deepset) | プロダクション級 LLM/RAG オーケストレーション | 工学的パイプライン寄り。retrieval/routing/memory/generation の制御要求が高いバックエンド向け。 |
| **txtai** | Embeddings / semantic search / workflow | 意味検索・LLM orchestration・workflow を網羅。text/文書/音声/画像/動画の embedding パイプライン対応。 |
| **llmware** | 企業 RAG 処理フロー | 企業文書の解析・取込・ナレッジ構築・小型モデル・ローカルデプロイに注力。 |
| **Pathway LLM App** | リアルタイムデータ RAG | live data / always-up-to-date RAG 向け。データソースが継続変化する企業検索に。 |
| **Ragbits** (deepsense-ai) | RAG building blocks | 20+ フォーマット取込、Docling/Unstructured、カスタム parser、表/画像/構造化コンテンツ、Ray 並列処理。 |
| **Cognita** (truefoundry) | 実験・デプロイ可能な RAG フレームワーク | 異なる RAG 構成のデバッグと結果観察 UI 提供。プラットフォーム/ML 工学チーム向け。 |
| **Canopy** (Pinecone) | Pinecone RAG フレームワーク | Pinecone 採用済みチーム向け。今後の更新頻度は要評価。 |

## 4. 文書解析・取込・評価:RAG の成否を分ける基盤

| プロジェクト | 種別 | 重要性 |
|---|---|---|
| **Docling** (IBM) | 文書解析 | PDF 等多形式を解析。企業 RAG ingestion パイプラインへの組込みに適す。 |
| **Marker** (datalab-to) | 文書 → Markdown/JSON/chunks | PDF・画像・PPTX・DOCX・XLSX・HTML・EPUB 対応。表・数式・コードも処理。 |
| **Unstructured** | 汎用文書前処理 | 企業 RAG の定番 ingestion 部品。PDF/HTML/Word/画像/テキストの非構造化処理。 |
| **Knowhere** (ontos-ai) | 文書解析 API / RAG-ready chunks | PDF・Office・画像などを構造化 JSON / Markdown / chunks へ変換。表・数式・layout・source traceability・階層 memory / progressive disclosure を重視。商用 API / オンプレ対応の位置づけのため、採用時は本プロジェクト schema と OCI/Oracle stack へ adapter として再マップする。 |
| **No.1-PdfParser-Free** (engchina) | PDF → ページ画像 → Markdown/OCR サンプル | PyMuPDF で PDF をページ画像化し、OpenAI 互換 VLM/OCR 呼び出しで Markdown を生成する Gradio ベースの軽量サンプル。ページ画像 artifact、OCR prompt、長文応答の継続取得、画像参照付き Markdown 出力は parser adapter の設計参考になる。採用時は VLM を OCI Enterprise AI へ再マップし、PyMuPDF/AGPL の扱いを法務確認する。 |
| **Ragas** | RAG 評価 | OSS の LLM アプリ評価フレームワーク。指標・合成テストデータ・品質監視。RAG 評価の定番。 |
| **AutoRAG** (Marker-Inc-Korea) | RAG 処理フロー自動最適化 | モジュール組合せを自動評価し、より良い RAG 処理フローを探索。本プロジェクトでは外部 stack は導入せず、parser adapter readiness と file-processing golden/staging 指標を使う `parser_adapter_scorecard`(`app/rag/file_processing_*`)として再実装した。 |
| **FlashRAG** (RUC-NLPIR) | RAG 研究再現ツールキット | RAG アルゴリズム再現・研究向け。多データセット・多アルゴリズム・多 reasoning 手法。 |
| **HaluBench / faithfulness judge**(rag-zero-hallucinations 由来) | ハルシネーション検証データ + claim 検証 | 回答不能セット(SQuAD v2 + 手書き false premise)と HaluBench で **verifier(faithfulness judge)自体を AUROC 評価**し運用閾値を選ぶ発想(参考)。本プロジェクトの評価は検索 2・回答 1 の指標(`required_evidence_recall`・`mrr`・`answer_correctness`)だけで、faithfulness の judge は持たない(#4781。詳細は §2.1)。外部評価 SaaS / 追加 LLM-as-judge provider は導入しない。 |

### 4.1 2026 追跡: 構造認識・マルチページ文書 chunking / 評価

| プロジェクト / 論文 | 種別 | 本プロジェクトへ取り込む観点 |
|---|---|---|
| **Graph-Aware Late Chunking / GraLC-RAG** | 構造認識検索・評価 | 通常の MRR / Recall だけでなく、文書内の structural section coverage を測る。Oracle AI Database の hybrid retrieval に section_path / content_kind / element lineage filter を重ね、SecCov 系指標を golden/staging gate に取り込む。 |
| **AutoRAGTuner** | 宣言的 RAG 自動最適化 | pipeline component を registry 化し、construction / execution / evaluation / optimization を宣言的に回す。外部 optimizer は導入せず、本プロジェクトでは parser adapter scorecard / staging promotion gate から始め、次段で chunk template / retrieval policy も file-processing 指標で自動推奨する。 |
| **Adaptive Chunking** | 指標駆動 chunking 選択 | References Completeness / Intrachunk Cohesion / Document Contextual Coherence / Block Integrity / Size Compliance のような intrinsic metrics で文書ごとに chunking 戦略を選ぶ。本プロジェクトの chunk_block_integrity / chunk_contextual_coherence / chunk_size_compliance / element_lineage_coverage を chunk template scorecard へ拡張する。 |
| **SCAR: Semantic Continuity-Aware Retrieval** | adaptive context expansion | 固定 window の token 増を避け、retrieved chunk の隣接 chunk を query relevance と構造連続性で必要時だけ展開する。parent-child chunk と chunk_group_id を使い、OCI Cohere embedding/rerank の範囲で再実装する。今は回答フローの small-to-big(親本文と前後の child。`RAG_NEIGHBOR_CHILD_COUNT`)が同じ役割を持つ。 |
| **M3DocDep** | マルチモーダル・マルチページ dependency chunking | cross-page parent-child、figure/table-caption、boundary cue を tree として復元してから chunk を作る。StructuredExtraction の parent_id / assets / tables / bbox / section_path を使い、依存関係 chunking の評価を追加する。今は回答フローの small-to-big が親子を復元する。 |
| **MultiDocFusion** | 階層・マルチモーダル chunking | vision parser → OCR → document hierarchy tree → hierarchical chunk の流れ。解析エンジン(Docling など)の抽出結果を本プロジェクト schema に再マップし、章節の木(章節ナビゲーション)と親子階層の chunk で扱う。 |
| **From PDF to RAG-Ready** | 文書変換フレームワーク評価 | Docling / Marker 等の比較では、変換ツール単体より metadata enrichment と hierarchy-aware chunking が支配的。adapter feature flag の採否も downstream QA / page hit / table QA / section coverage で判定する。 |

> これらは研究・設計参考であり、実装時は必ず OCI Enterprise AI / OCI Generative AI Cohere / Oracle AI Database に再マッピングする。

### 4.2 今の実装との対応

取込の品質の考え方（要素・表・図・章節・bbox を `StructuredExtraction` と chunk の metadata に残し、引用と画面の強調まで届かせる）は取り込み済みで、今の仕様はそれぞれの文書にある。

- 解析エンジン: Docling（既定）・Unstructured・構造化レコード・XML の木（Dots.OCR は準備中で、まだ選べない。#3374。OCI Document Understanding は #6263 で削除した）。parser のサービスへ HTTP で委ね、backend の中の解析と別の解析への切り替えは持たない。Marker の adapter・VLM に文書全体を読ませる解析は持たない（#270・#2042。[rag-architecture.md](./rag-architecture.md) の「2. 解析（本文の抽出）と索引」）。adapter の契約の検査は `app.rag.parser_adapter_contract_cli`（成果物 `rag/artifacts/parser-adapter-compatibility.json`）。
- 分割: 親子階層（既定）を含む 7 方式（[rag-architecture.md](./rag-architecture.md) の「3. チャンク分割」・[rag-engine.md](./rag-engine.md)）。
- 検索精度: Vector Index のプロファイル `accurate`（既定）/ `balanced` / `fast`（[oracle-hnsw-vector-index.md](./oracle-hnsw-vector-index.md)）。
- 評価: 評価の基準 `standard` / `strict`（検索 2・回答 1 の指標。[evaluation-observability-guardrails.md](./evaluation-observability-guardrails.md)）。
- 取込の品質の検査（golden / staging。`app/rag/file_processing_*`）: adapter の契約・表のセルの lineage・プレビューの位置の解決・chunk の品質の指標と、`parser_adapter_scorecard`・`chunk_template_scorecard`。

## 5. 個別ピックアップ(立ち位置の整理)

| プロジェクト | 注目度 | 立ち位置 |
|---|---|---|
| **agentic-rag-for-dummies** | 高 | Agentic RAG の学習/雛形。プロダクトではないがアーキ参考価値高。 |
| **microsoft/ai-agents-for-beginners** | 高 | Agent 教材。チーム研修向け。RAG プロダクトではない。 |
| **PageIndex** | 非常に高 | 新型 vectorless / 推論式インデックス。重点トラッキング対象。 |
| **jsonlicn/knowledge-navigator** | 高 | **vectorless / ファイル単位ナビゲーション型 RAG の参照(チュートリアル + コード)**。チャンクを捨て LLM に Markdown 目録(`index_all.md`)を読ませ原文ファイルを開かせる。PageIndex と同系統で、本プロジェクトの章節の目録を読む MCP のツール + 引用 lineage の参考。確定スタックへの再マップは §2.2(`gpt-4o` は OCI Enterprise AI へ、ベクトルは導入時もナビゲーション信号に限定)。 |
| **Dify Knowledge Pipeline** | 非常に高 | Dify が「アプリ基盤」から「企業級 RAG データガバナンス/運用フロー」へ進化中であることを示す。 |
| **UR2** | 中〜高 | RAG + RL 研究方向。論文/実験価値高、プロダクト成熟度はまだ早期。 |
| **Understand-Anything** | 高 | コード/ナレッジのグラフ化。codebase RAG・architecture Q&A・agent memory 向け。 |
| **nashsu/llm_wiki** | 高 | ローカルデスクトップナレッジベース。文書を永続 wiki に蓄積(都度 retrieve-and-answer ではない)。 |
| **nvk/llm-wiki** | 中 | Agent 研究/ナレッジ編纂ツール。Claude/Codex/OpenCode 等の Agent プラグイン流向け。 |
| **engchina/no.1-rag** | シナリオ型 | **Oracle/OCI 方向のサンプル**。コミュニティシグナルは弱いが、本プロジェクトの OCI シナリオに参考価値あり。 |
| **engchina/no.1-semantic-doc-search** | シナリオ型 | Oracle Cloud / ADB / Compute / Terraform 構成の semantic document search サンプル。大阪リージョン向け deploy 手順や OSS ライセンス棚卸しも含み、本プロジェクトの OCI 配備・文書検索 UI/API の比較参考になる。 |
| **engchina/No.1-PdfParser-Free** | シナリオ型(取込後に**削除**) | PDF をページ画像に変換して VLM/OCR で Markdown 化する解析サンプル。「先变换、再 parse」の手法を前処理(Preprocess)ステージの `pdf_to_page_images`(PyMuPDF でラスタライズ→画像 PDF→後段の OCR / VLM)として取り込んだが、#3347 で削除した。スキャンの PDF は既定の解析エンジン Docling が OCR(RapidOCR)で読み、ページの単位で検索したいときは分割方式「ページ単位」(`page_level`)を使う。backend の PDF の描画・文字の層の読み取りも pypdfium2 に置き換え(#3343)、AGPL の PyMuPDF への依存は無くなった。 |
| **hkuds/rag-anything** | 非常に高 | マルチモーダル RAG の重点プロジェクト。長期トラッキング推奨。 |
| **FareedKhan-dev/rag-zero-hallucinations** | 非常に高 | **near-zero hallucination RAG の end-to-end 参照(チュートリアル + コード)**。引用付き生成・claim faithfulness 検証・校正済み棄権・CRAG 自己修正を一通り通す。プロダクトではないが、本プロジェクトの引用の検査と棄権の扱いの参考(取り込んだ範囲は §2.1)。確定スタックへの再マップは §2.1(LanceDB / Qwen3+vLLM / bm25s は導入せず Oracle AI Database / OCI Enterprise AI / OCI Cohere へ)。 |
| **oceanbase/powerrag** | シナリオ型(**取込済**) | RAGFlow ベースの OceanBase 強化版。優点を確定スタックへ再マップ済み: scalar/日付/カテゴリ pre-filter(Oracle AI Database `JSON_VALUE`/`TIMESTAMP`/`IN`)、schema 駆動 field/entity 抽出(`extraction_field_adapter`、LangExtract→OCI Enterprise AI structured output)、Dots.OCR は解析エンジンの準備中の候補(まだ選べない。#3374)。prompt の版管理は持たず、回答は回答生成のプロンプト(`rag_answer_prompts`)で編集する。 |
| **ontos-ai/knowhere** | 高(**取込済**) | 文書解析 API / RAG-ready chunks。優点を再実装済み: 章節 navigation tree + node 要約 + progressive disclosure(`app/rag/navigation.py`。取込時に抽出結果の `navigation` へ保存する)、図表の VLM 要約は #497 で「図・画像を AI で読み取る(Vision)」(`rag_vision_enabled`、`app/rag/vision.py`)へ統合し、図の要素の本文を説明文にして検索可能な chunk に入れる。source traceability は既存 citation lineage を継続活用。外部 API 直接依存ではなく adapter として再マップ。 |

## 6. 用途別おすすめ短縮リスト

- **企業ナレッジベースのプロダクト化**: Dify / RAGFlow / AnythingLLM / Open WebUI / FastGPT / MaxKB / QAnything / R2R
- **高品質・複雑文書 RAG**: RAGFlow / Dify Knowledge Pipeline / RAG-Anything / Docling / Marker / Unstructured / Knowhere
- **PDF OCR / Parser 実装参考**: Docling / Marker / Unstructured / Knowhere / engchina/No.1-PdfParser-Free
- **GraphRAG / ナレッジグラフ増強**: Microsoft GraphRAG / LightRAG / RAG-Anything / KAG / Graphiti / Cognee / Neo4j GraphRAG / Understand-Anything
- **Agentic RAG**: LangGraph / LlamaIndex / agentic-rag-for-dummies / LangChain / Graphiti / Cognee
- **ハルシネーション抑止 / 引用・faithfulness 検証 / 棄権**: FareedKhan-dev/rag-zero-hallucinations / Ragas
- **評価・チューニング**: Ragas / AutoRAG / FlashRAG
- **次世代 RAG 方向の研究**: PageIndex / knowledge-navigator(vectorless・ファイル単位ナビゲーション) / UR2 / RAG-Anything / Graphiti / LightRAG / Understand-Anything
- **Oracle / OCI 参照実装**: engchina/no.1-rag / engchina/no.1-semantic-doc-search / engchina/No.1-PdfParser-Free

## 7. リスク・法務メモ

- **Flowise**: ローコード生態系は強いが、深刻な脆弱性が悪用された報道あり。公開デプロイ時は**必ず最新化し隔離**する。
- **Dify / Open WebUI / FastGPT** などソース利用可能プロジェクトは、**ライセンス/ブランド/商用制限**を企業商用前に法務確認する。
- **engchina/No.1-PdfParser-Free**: README 上では PyMuPDF の AGPL / 商用ライセンス注意が明記されている。PDF 画像化・OCR prompt・Markdown artifact 設計は参考に留め、商用採用時は PyMuPDF ライセンスを法務確認する(取り込んだ前処理 `pdf_to_page_images` は #3347 で削除し、backend の PyMuPDF も #3343 で pypdfium2 に置き換えた)。VLM/OCR 呼び出しは OpenAI 互換 chat API のまま導入せず、OCI Enterprise AI に置き換える。
- 本プロジェクトへ取り込む際は、確定スタック(OCI Enterprise AI / OCI Generative AI Cohere Embed v4・Rerank v4 fast / Oracle AI Vector Search / Vite + React Router)に**必ず再マッピング**する。外部ベクトル DB・別の基盤の直接導入は技術選定([tech-stack.md](../../docs/agents/tech-stack.md))に反するため不可(逸脱時は理由を添えて要確認)。

## 8. リンク集

- Dify — https://github.com/langgenius/dify
- RAGFlow — https://github.com/infiniflow/ragflow
- AnythingLLM — https://github.com/Mintplex-Labs/anything-llm
- Open WebUI — https://github.com/open-webui/open-webui
- FastGPT — https://github.com/labring/FastGPT
- MaxKB — https://github.com/1panel-dev/MaxKB
- QAnything — https://github.com/netease-youdao/qanything
- Kotaemon — https://github.com/Cinnamon/kotaemon
- PrivateGPT — https://github.com/zylon-ai/private-gpt
- DocsGPT — https://github.com/arc53/docsgpt
- R2R — https://github.com/SciPhi-AI/R2R
- DB-GPT — https://github.com/eosphoros-ai/DB-GPT
- Microsoft GraphRAG — https://github.com/microsoft/graphrag
- LightRAG — https://github.com/HKUDS/LightRAG
- RAG-Anything — https://github.com/hkuds/rag-anything
- PageIndex — https://github.com/VectifyAI/PageIndex
- Understand-Anything — https://github.com/Egonex-AI/Understand-Anything
- Graphiti — https://github.com/getzep/graphiti
- Cognee — https://github.com/topoteretes/cognee
- OpenSPG / KAG — https://github.com/OpenSPG/kag
- Neo4j GraphRAG — https://github.com/neo4j/neo4j-graphrag-python
- UR2 — https://github.com/Tsinghua-dhy/UR2
- agentic-rag-for-dummies — https://github.com/GiovanniPasq/agentic-rag-for-dummies
- ai-agents-for-beginners — https://github.com/microsoft/ai-agents-for-beginners
- LlamaIndex — https://github.com/run-llama/llama_index
- LangChain — https://github.com/langchain-ai/langchain
- Haystack — https://github.com/deepset-ai/haystack
- txtai — https://github.com/neuml/txtai
- llmware — https://github.com/llmware-ai/llmware
- Pathway LLM App — https://github.com/pathwaycom/llm-app
- Ragbits — https://github.com/deepsense-ai/ragbits
- Cognita — https://github.com/truefoundry/cognita
- Canopy — https://github.com/pinecone-io/canopy
- Docling — https://github.com/docling-project/docling
- Marker — https://github.com/datalab-to/marker
- Unstructured — https://github.com/Unstructured-IO/unstructured
- Knowhere — https://github.com/ontos-ai/knowhere
- Knowhere API — https://knowhereto.ai/
- Ragas — https://www.ragas.io/
- AutoRAG — https://github.com/Marker-Inc-Korea/AutoRAG
- FlashRAG — https://github.com/RUC-NLPIR/FlashRAG
- FareedKhan-dev/rag-zero-hallucinations — https://github.com/FareedKhan-dev/rag-zero-hallucinations
- jsonlicn/knowledge-navigator — https://github.com/jsonlicn/knowledge-navigator
- nashsu/llm_wiki — https://github.com/nashsu/llm_wiki
- nvk/llm-wiki — https://github.com/nvk/llm-wiki
- engchina/no.1-rag — https://github.com/engchina/no.1-rag
- engchina/no.1-semantic-doc-search — https://github.com/engchina/no.1-semantic-doc-search
- engchina/No.1-PdfParser-Free — https://github.com/engchina/No.1-PdfParser-Free
- oceanbase/powerrag — https://github.com/oceanbase/powerrag
- Flowise — https://github.com/FlowiseAI/Flowise
- Dify Knowledge Pipeline 解説 — https://langgenius.co.jp/article/post/dify-knowledge-pipeline/
