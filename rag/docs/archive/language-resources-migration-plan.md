---
title: "言語資源へ移す順序（導入時の計画）"
version: 1.0.0
status: archived
archived: 2026-12-07
reason: "言語資源の導入（#2181〜#2203・#4784）の段ごとの計画で、すべて終わった。今ある節と効く時点は language-resources.md「節の一覧」へ移した。段の説明には、後で消した節（`inquiry_cues`・`operation_audit_cues`・`guide_check_cues`）を含む"
owner: rag
created: 2026-10-16
updated: 2026-11-19
---

# 言語資源へ移す順序（導入時の計画）

> [language-resources.md](../language-resources.md) の「4. 移す順序」を、保管した時点のまま移したもの（#6161）。

## 移す順序

| 段 | 内容 | 主な対象 |
|---|---|---|
| 1a | `rag_parser_core.language` の土台（スキーマ・組み込みのパック・重ね合わせ・束ね・保存・API・画面）と、**参照の解析**（#2157〜#2179 の設定 51 項目）の移行 | `reference_grammar.py`・`cross_references.py` |
| 1b | **数と単位**（漢数字・単位・元号・文末）の重複（約 10 か所）を言語資源の 1 つの関数にまとめる。解析・分割のサービスへ要求で渡す。chunk に言語資源の hash を残す | `section_rules.py`・`rag_engine/chunking/headings.py`・`rag_parser_core/extraction.py`・`xml_tree_json.py`・`rag_pipeline_core/chunking.py`・`pdf_segment_merge.py`・`enumeration.py`・`operation_audit.py`・`inquiry_conditions.py`・`value_grounding.py` |
| 2 | 取込の語: XML ツリー JSON の助数詞・止める字・検索の文の見出し、見出しの階層、定型文、ページの表記、装飾の画像の判定、表・図の内容のラベル（表の行のまとまりの見出し・表内画像・画像の説明の項目とまとまり・OCR の欄。書く側と回答の検査で読む側が同じ言語資源から作る） | `xml_tree_json.py`・`headings.py`・`layout.py`・`decorative_pictures.py` ほか |
| 3 | 全文検索の語: 止め語・一般語・語の端の助詞・丁寧語・英語の変化（検索だけの項目。言語資源に取込の項目だけの hash を足し、chunk にはそれを残すので、検索の語を変えても文書は古くならない） | `text_search_tokenizer.py` |
| 4 | 質問の理解の語（文書の種類・疑問・網羅・図の語）。業務に寄るものはドメインプロファイルと分ける。4a: 質問の区切りの字と小問の印（`question_cues`。task_contract は記号で分かる小問だけを扱い、語で質問の種類を判定しない。#4668）。4b: 問い合わせの条件（`inquiry_cues`。#4784 で節ごと消した）。4c: 根拠の選び方（`evidence_cues`。機能の見出し・番号の形など。語の一致による順位づけはしない）。LLM への指示の文はコードに残す | `inquiry_conditions.py`・`task_contract.py` ほか |
| 5 | 回答の検査の語・実体の索引の語。5a: 回答の表示（`answer_labels`。節の見出し・定型文・出典・引用と条件の型。回答の検査・評価・指標も同じ語で読む）。5b: 回答の検査の手がかり（`answer_check_cues`。grounded の確定の操作・限定・未説明・保証・推測・条件の句・但し書き・版の廃止など）。5c: 回答の操作の指示（`operation_audit_cues`。操作の指示・操作の語の族・削除の対象。製品をまたぐ契約の語は除く）。5d: 回答と根拠の照らし合わせ（`grounding_cues`。内部の番号の語・引用の番号の単位。数の規則・別名などの語は読む処理が無くなり #4784 で消した）。プロンプトの注入の検出（安全の検査）はコードに残す。5e: 実体の索引（`entity_cues`。取込）・項目抽出の値（`field_value_cues`。取込）・業務ガイドの照らし合わせ（`guide_check_cues`）・安全チェックの根拠との重なりの止め語（`grounding_cues.grounding_stopwords`）。機微情報のマスクとプロンプトの注入の検出はコードに残す | `grounded.py`・`value_grounding.py`・`entity_index.py` ほか |
| 6 | 履歴と前の版への戻し（#2202）、画面の整理（#2203）、検索・回答プロファイルの上書き（検索・回答の項目だけ） | — |

各段は「既定の言語資源で今のテストがすべて通る」ことを条件に merge する。コードに書き方が残っていないことは、段ごとに検査（日本語の字を含む文字列の定数の一覧。プロンプト・画面の文言・ログを除く）で確かめる。
