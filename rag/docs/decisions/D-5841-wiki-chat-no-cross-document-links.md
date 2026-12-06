---
id: D-5841
status: approved
decided: 2026-11-26
issue: 5841
guards:
  - rag/backend/tests/test_wiki_retrieval.py
---

# D-5841 チャットの Wiki 検索は別の文書への参照を辿らない

## 決定

チャットの Wiki 検索は、起点の単位から同じ文書の依存だけを辿る。別の文書への参照（`RAG_WIKI_REFERENCES`）は、出る向きも入る向きも辿らない。別の文書への参照は Wiki の図に出す。

## 理由

互いに参照する文書の集合では、起点から別の文書の単位が数百件足され、回答に渡す根拠が大きく増えて回答が時間切れになった（測定は #5841）。

## 採らなかった案

- 別の文書への参照を 1 段だけ辿る: #5880 で入り、回答に渡す根拠の 4 割ほどが別の文書の単位になった（測定は #5965）。#5965 で消した。
- 辿る件数の上限だけで抑える: 既定の上限は実質の上限にならず、根拠の増え方を抑えられなかった。

## AI への指示

- `rag/backend/app/rag/wiki_retrieval.py` の Wiki の依存の辿りに、別の文書の単位を足す処理を入れない。Wiki 検索の画面・図・API を変える作業でも、チャットの検索の経路は変えない。
- 別の文書の根拠が要る要求が出たら、この決定を変える Issue（影響度 HIGH）を先に作り、利用者の承認を得る。

## 守るテスト

- `rag/backend/tests/test_wiki_retrieval.py::test_references_to_other_documents_are_not_followed`（D-5841）
