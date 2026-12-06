---
title: "非モデル照合の基礎機能"
version: 1.1.0
status: approved
owner: rag
created: 2026-10-27
updated: 2026-12-07
---

# 非モデル照合の基礎機能

## 責務と今の利用者

`rag_engine.matching` は、解析・条件・順位・理由の四層を持つプロセス内の純粋な部品です。
LLM・embedding・reranker・DB・外部 API を呼びません。呼出側が先に権限と対象範囲を確かめた候補だけを渡します。
一致は語の検出であり、規則の適用、条件の確定、同意、承認、事実の裏付けではありません。

製品のコードが今使うのは解析の層の 2 つだけです（検索・回答プロファイルの知識の層。KB の membership と文書レシピには影響しません）。

- `analysis.normalize_text`: 用語・同義語とルールの照合のキー（`rag_engine/knowledge/runtime_knowledge.py` の `_key`）。
- `analysis.ANALYSIS_VERSION`: 業務ガイドのルールの選択の記録に残す解析版（`rag_engine/knowledge/rule_matching.py`）。

条件（`evaluate`）と順位（`rank_candidates`）の層は、製品の経路からの呼び出しが今はありません。利用者が登録するルールをラベルで照合する経路を #4799 で削除し、業務ガイドのルールは語の照合をせずに選ぶようになったためです（下の「業務ガイドのルールの選択」）。四層の契約は `rag/packages/rag_engine/tests/test_text_matching.py` が確かめます。
Agent / NL2SQL に同じ入力・出力・最終判断の契約が必要とは確認できなかったため、platform へ抽出しません。同じ契約を必要とする製品が増えた時点で、必要な公開型だけ platform に抽出します（製品同士を import しません）。

## 四層の契約

| 層 | 型と入口 | 保証 |
| --- | --- | --- |
| 解析 | `AnalysisPolicy` / `AnalyzedText` / `analyze` | 原文と解析文字の対応、解析版、方式を保持 |
| 条件 | `Clause` / `Condition` / `evaluate` | exact・term・phrase・明示した substring、must・should・exclude・最低一致数 |
| 順位 | `CandidateMatch` / `rank_candidates` | 同義語グループの最大寄与、有限の非負の重み、入力順・キーによる安定同点順、上限 |
| 理由 | `ClauseMatch` / `ConditionMatch` / `RankedMatch.explanation` | 原文範囲、フィールド、条件名、寄与、未充足条件、候補上限による除外 |

`score_kind=ranking_only` は信頼度でも指示の優先度でもありません。除外条件は寄与を加算しません。
同じグループの別名・同じ語の反復・複数フィールドへの重複登録は最大の一票です。
最低一致数も異なるグループを数えます。独立した要件は別グループとして明示します。
フィールドの重要度や phrase の重みは `Clause.weight` で用途が決めます。識別力による重みや BM25 は導入していません。
小規模の規則へ全文検索の計算方式を自動適用しません。

肯定条件なし、条件名の重複、空の語、最低一致数の範囲外、非有限・負の重みは設定エラーです。
`must` に対象を置き、同じ `Clause.alternatives` に操作の別名を設定した `should` を置けば、対象 AND 操作のいずれかを表現できます。
自然文の否定を `exclude` が理解するという意味ではありません。自由文の意味上の確定結果は型にありません。

## 言語・位置・識別子

- 既定は NFKC、casefold、空白統合です。位置は入力した原文の Python codepoint による半開区間です。UTF-8 byte・JavaScript UTF-16 の位置ではありません。
- 全角・半角の展開、濁点・結合文字・Hangul の合成、casefold の展開、空白の統合後も原文位置を返します。変換が一対一でないときは元の文字群の範囲を返します。
- 解析版は Unicode データの版と、正規化・casefold・空白・分詞方式を含みます。同じ入力・方式・版で決定論的に処理します。
- `unicode_words` は Unicode の文字列のまとまり、`cjk_characters` は日中の文字単位です。形態素・意味の解析ではありません。無空白の日中文中の語を探す用途は、明示した phrase を使います。任意の部分文字列は substring として区別します。
- phrase は英数字の途中を切り出しません。term は選んだ解析方式の完全な token、exact は解析後の値全体です。
- コードや ID は `normalization=literal, casefold=False, whitespace=preserve` と exact を呼出側が指定できます。Oracle の引用付き識別子などへ NFKC を一律に適用しません。
- 一つの条件が返す範囲は既定 8 件までです。原文自体を説明 payload や一般ログへ複製しません。保存と表示は既存の権限・保存期間に従います。

## 業務ガイドのルールの選択

回答で使うルールは、呼び出し元が質問に合うと決めて渡した業務ガイドのルール（`pinned` の印）だけです。質問との語の一致では選びません（`rag_engine/knowledge/rule_matching.py` の `select_guide_rules`）。

- 対象は、有効（`active`）で `pinned` の印を持つルール。入力の順のまま、上限（`runtime_knowledge.MAX_RULES`）まで選びます。上限が 0 以下でも 1 件は選びます。
- 選択の記録は `expansion_decisions`（`source=rule`）に残します。この段の `reason` は `caller_selected`（選んだ）か `limit`（上限で外した）で（選んだルールを回答の指示に使わなかったときは、下の理由に置き換わる）、語が命中したとは記録しません（`matched_labels`・`contributions`・`conditions`・`unmet` は空）。`score_kind=ranking_only`・`rank`・`analysis_version` を添えます。印は認可・同意の根拠ではありません。
- 選んだルールのうち回答の指示に使うものは、`rule_application.select_rule_applications` が入力の順で決めます（上限は `runtime_knowledge.MAX_MATCHED_RULES`）。本文の無いルール（`no_generation_instruction`）・同じ本文のルール（`duplicate_instruction`）・上限を超えた分（`application_budget`）は使いません。使ったかどうかは選択の記録の `accepted` に入り、選択の段の結果は `matching_eligible`・`match_reason` に残ります。

用語・同義語の照合（`runtime_knowledge._matched_terms`）は、条件・順位の層を使いません。同じ正規化のキーで、英数字とアンダースコアだけのラベルは ASCII の語境界、それ以外は部分一致で照合し、正式名の一致 3 点・別名の一致 2 点・説明との共通語 1 点（ラベルが一致したときだけ）で並べて、上限（`runtime_knowledge.MAX_MATCHED_TERMS`）まで採ります。検索語の展開が目的で、ルールの選択とは別の契約です。

設計の参考: [bool query](https://www.elastic.co/docs/reference/query-languages/query-dsl/query-dsl-bool-query) の組合せと最低一致数、
[dis_max](https://www.elastic.co/docs/reference/query-languages/query-dsl/query-dsl-dis-max-query) の同じ意味の最大寄与。
検索サービスや新しい DB は導入していません。
