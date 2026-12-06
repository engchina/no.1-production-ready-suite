---
title: "非モデル照合の導入時の棚卸しと測定（2026-10）"
version: 1.0.0
status: archived
archived: 2026-12-07
reason: "rag_engine.matching の導入時（2026-10-27）の全製品の棚卸しと 1 回の測定の記録。表の「接続済み」のルールの照合（ラベルで順位を付ける rank_rules）と測定の module（benchmarks.text_matching）は今のコードに無い。今の契約と利用者は text-matching.md にある"
owner: rag
created: 2026-10-27
updated: 2026-11-15
---

# 非モデル照合の導入時の棚卸しと測定（2026-10）

> `rag/docs/text-matching.md` の「全製品の棚卸しと段階的な移行」「基線・評価・性能」の 2 節を、保管した時点の本文のまま分けたもの（#6161）。

## 全製品の棚卸しと段階的な移行

調査基点は `7f8649a2b5`。Python の `NFKC` / `casefold` / `match` / `similarity` と既存テストを確認し、検索の候補取得と、照合結果を使う最終判断を分けました。
UI の検索欄や認可の filter、SQL の文法解析を同じ照合器で置換する調査ではありません。

| 製品・経路 | 入出力・言語・規模 / 上限 | 既存の正規化と最終責務 | 状態・理由 / 主な回帰 |
| --- | --- | --- | --- |
| RAG `runtime_knowledge._matched_rules` | 質問と業務ガイドのルール（`pinned`）。各 32 trigger、通常 6 候補 | NFKC・casefold・空白、ASCII 語境界と部分一致。適用・権限は呼出側 | **接続済み**。`test_rule_matching` / `test_runtime_knowledge*` |
| RAG `_matched_terms` | 最大 1000 用語、各 32 別名、通常 8 候補 | 正式名と別名で重みが異なる。検索語の展開が目的 | **正規化キーだけ共通化**。順位の移行は別評価が必要。`test_runtime_knowledge*` |
| RAG `domain_keywords._keyword_matches` | 管理語最大 1000、抽出上限 16 | 語境界・長い語優先、包含語の抑制 | **保留**。抽出契約をルールの候補順位へ変えない。`test_domain_keywords` |
| RAG `approved_faq._similarity_score` | 質問と FAQ の質問、候補数と下限は既存設定（`RAG_APPROVED_FAQ_MIN_SCORE`・`RAG_APPROVED_FAQ_MAX_SUGGESTIONS`） | lower・空白除去・末尾句読点・包含比・n-gram。任意の embedding は別層 | **保留**。候補の下限と意味照合を維持。`test_approved_faq*` |
| RAG `support_guide_runtime.score_guide` / `support_guide_query` | 許可された公開ガイドの語・別名・質問例と質問。例の類似度・任意の embedding | 空白除去の NFKC・casefold。公開版・条件・分岐・既知条件で最終決定 | **保留**。空白除去と例の類似度を同じ語照合に置換しない。`test_support_guide_matching` |
| RAG `text_search_tokenizer` / `OracleClient` | 検索文・言語資源から Oracle Text の問い合わせと順位付き chunk | 既存 Sudachi / stemming / 検索文 escaping、ACL・KB・active chunk_set の絞り込み | **変更なし**。DB 索引と検索文は既存基盤。`test_text_search_tokenizer` / Oracle の統合テスト |
| Agent `evidence_match.matched_features` / `order_weights` | 回答の ID・コード・引用・章節と、今回許可された根拠 | NFKC・空白除去、型別に特徴を集めて出典の順を決める | **対象外**。ルール候補と異なる証拠契約。`test_answer_evidence` / `test_validation_evidence_order` |
| Agent `guide_steps` / `support_task` | RAG MCP のガイド・手順・確認結果と現在の Run | 条件・版・構造化した選択肢の対応。自由文の取消も専用処理 | **対象外**。MCP の境界・既知条件・承認を維持。`test_guide_steps` / `test_clarification_cancel` |
| Agent `output_fields.output_value_matches` | 型付きの期待値と実際の出力 | 日付・数値・文字列の型別の正規化 | **対象外**。出力評価を単語の命中に変えない。`test_agent_output_fields` |
| NL2SQL `object_identity.object_match_key` / `catalog_match_key` | 引用付き owner / object / column の名前とカタログ | 引用符・大文字小文字の区別。権限とは別 | **対象外**。破壊的な正規化は不可。`test_nl2sql_object_identity` |
| NL2SQL `service._profile_recommendation_tokens` / 類似履歴 | 利用可能なプロファイルと質問、所有者で絞った履歴 | NFKC・n-gram・template 除去と相対スコア。候補提示だけ | **保留**。既存の精度評価が先。`test_recommend_confidence` / `test_nl2sql_similar_history_pool` |
| 各製品 security router / 一覧 filter | 利用可能な対象の ID・状態・検索欄 | 名前の部分一致は UI の絞込。ACL・所有者・状態の判定は backend | **統合対象外**。候補照合を認可へ昇格させない。各製品の security テスト |

ガイド・FAQ の任意のモデルによる意味照合は残します。この移行で無断停止・非モデルへの fallback の成功扱いをしません。
今後同じ契約を必要とする製品が増えた時点で、必要な公開型だけ platform に抽出します。製品同士を import しません。

## 基線・評価・性能

再実行: `cd rag/packages/rag_engine && uv run --locked python -m benchmarks.text_matching`。
基線は benchmark 内の移行前の選択関数です。実行時は import しません。13 組の合成入力で選択と順位を同じ条件で比較します。
文字幅、別名、語境界、日中英、重複、無効、同点、top-k、多数候補に加え、否定・比較・話題切替は「非モデルの語検出の限界」を期待値にします。
これらの場面で語の存在は検出しても、意図や対象が確定したとは主張しません。

2026-10-27 の同一ローカルプロセス、warmup 後 9 回、時間計測とは別の 1 回を tracemalloc で測定した結果:

| 合成入力 | 基線 p95 / peak | 理由付き p95 / peak | 選択・順位 |
| --- | --- | --- | --- |
| 1000 条・各 1 trigger・同点 | 84.1 ms / 299.7 KiB | 51.5 ms / 2764.4 KiB | 同一 |
| 1000 条・各 32 trigger | 1883.5 ms / 332.9 KiB | 466.8 ms / 2772.8 KiB | 同一 |

13 組すべて順位が同一、合成の期待値に対する誤命中・漏れは 0 件でした。これは意味上の適用精度の向上を示す測定ではありません。
初版は後者で p95 2254 ms / 22210 KiB だったため、そのまま採用せず、反復する正規表現のコンパイルと不命中条件の診断の保持を削減して再測定しました。
理由付きのメモリ増加は残ります。候補数は既存の上限で抑え、原文を一般ログへ出さず、モデルの呼出も増やさない初期移行として採用します。
速度は実行環境に依存するため CI の絶対時間の合否条件にはしません。多言語の単語区切りの一般的な精度や、実業務の正解率は未評価です。

設計参考: [bool query](https://www.elastic.co/docs/reference/query-languages/query-dsl/query-dsl-bool-query) の組合せと最低一致数、
[dis_max](https://www.elastic.co/docs/reference/query-languages/query-dsl/query-dsl-dis-max-query) の同じ意味の最大寄与。
検索サービスや新しい DB は導入していません。
