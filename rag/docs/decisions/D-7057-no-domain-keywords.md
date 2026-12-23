---
id: D-7057
status: approved
decided: 2026-12-23
issue: 7057
guards:
  - rag/backend/tests/test_domain_keywords_7057_migration.py
  - rag/backend/tests/test_text_search_priority_terms.py
---

# D-7057 ドメインキーワードの機能を持たない

## 決定

検索・回答プロファイルに、全文検索で優先する語だけを登録する機能（ドメインキーワード）を持たない。画面・Excel 取込・API・候補の生成・対照評価と、保存した語を削除する。代わりの機能は作らない。業務の語は「用語・同義語」に登録する。

`RAG_RUNTIME_TERMS_SEARCH_ENABLED`（用語・同義語を全文検索に足す）の既定 off は変えない。語を守る必要がある環境で有効にする。

## 理由

効果は、語の上限を超えた質問で登録した語を落ちにくくすることだけで、重みは主の語と同じ（#5157）だった。用語・同義語も同じ優先を持つ（#2163）ので、2 つの登録先は役割が重なり、利用者がどちらに登録するかを迷う。

## 採らなかった案

- `RAG_RUNTIME_TERMS_SEARCH_ENABLED` の既定を on にする。すべてのプロファイルの検索結果が変わるため、変えるなら別に評価する。
- 画面だけを消して API と保存した語を残す。使えない機能の保守が続く。
- 保存した語を用語・同義語へ移す。用語には説明と別名があり、語だけを移すと意味の無い登録になる。

## AI への指示

全文検索で語が落ちる問題を、語の登録欄や語の一覧の追加で直さない。語の上限の扱い（#3667）か、用語・同義語の側で直す。質問に明示された識別子・数値・日付の保護と、用語・同義語の優先（`rag_engine/retrieval/priority_terms.py`）は残す。

## 守るテスト

- `rag/backend/tests/test_domain_keywords_7057_migration.py`: 破壊的な migration として登録し、ほかの種別の行を変えない。新しい環境の表にも種別が無い。
- `rag/backend/tests/test_text_search_priority_terms.py`: API が無く、用語・同義語の優先が働く。
