---
id: D-6172
status: approved
decided: 2026-12-07
issue: 6172
guards:
  - rag/packages/rag_engine/tests/test_answer_language_and_structure.py
  - rag/packages/rag_engine/tests/test_generation_prompt_parts.py
---

# D-6172 回答は質問が書かれた言語で書く

## 決定

RAG の回答は、質問に回答の言語の明示が無ければ、質問が書かれた言語で書く。質問が回答の言語を明示したときは、その言語で書く。質問の言語が決まらないとき（記号・識別子だけなど）は、言語資源の locale から決まる既定の言語で書く。引用した原文と逐語で示す語句は、原文の表記と言語のままにする。

## 理由

前の指示は「明示が無ければ既定の言語で答える」だったが、明示の無い英語の質問に、既定の言語で答える回と英語で答える回が混じった（#6172。同じ入力 65 回で英語が 10 回）。どちらを求める動作にするかを利用者が決めた（2026-12-07）。雑談の応答と履歴による質問の補完は、前から質問と同じ言語で書く。

## 採らなかった案

- 明示が無ければ常に既定の言語で答える（前の指示）。
- コードで質問の言語を判定して、回答の言語を指定する（語・文字の種類による判定はコードに書かない。言語の判断はモデルに置く）。

## AI への指示

- 回答の生成の指示に「明示が無ければ既定の言語で答える」向きの文を戻さない。
- 回答の言語をそろえるために、質問の言語を正規表現・文字の種類で判定する処理を足さない。
- 「引用原文と逐語で示す語句は原文の表記と言語のままにする」の文は、回答の言語を決める行と同じ行に置く。応答 schema の項目の説明へ移さない・重ねない（説明の側にあると、別の言語の本文で資料の画面の名前を訳して示す回が増えた。#6172 の実測）。
- 回答に付く見出し・定型文（言語資源）の言語は、この決定の対象ではない（D-2181）。
- 応答 schema の `response_language.selection` は、回答の言語の明示指定の有無と原文だけを記録する。質問が何語で書かれたかの分類の欄にしない。

## 守るテスト

- `rag/packages/rag_engine/tests/test_answer_language_and_structure.py::test_generation_prompt_answers_in_the_language_of_the_question`（D-6172）
- `rag/packages/rag_engine/tests/test_generation_prompt_parts.py::test_rules_moved_to_the_schema_reach_the_model`（D-6172。原文の表記を保つ文が schema の説明に無く、system に 1 回だけあること）
