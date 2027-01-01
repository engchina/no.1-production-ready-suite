---
id: D-7644
status: approved
decided: 2027-01-02
issue: 7644
guards:
  - rag/backend/tests/test_support_guide_document_candidates.py
  - rag/backend/tests/test_support_guide_document_candidates_oracle.py
  - rag/frontend/e2e/support-guides.spec.ts
---

# D-7644 業務ガイドの資料は、プロファイルの画面の権限だけで選べるようにし、原文は見せない

## 決定

- 「資料を追加」の候補は、`GET /api/search-answer-profiles/{id}/document-candidates`（権限 `menu.search_answer_profiles`）から取る。文書を読む権限がある人も同じ API を使う。
- 返すのは、選ぶ画面に出す名前・分類・登録日時・状態と、選択に使う ID だけ。本文・原本・個人用の資料・登録者・大きさなどは返さない。
- 範囲はプロファイルのナレッジベースで、backend がプロファイルの設定から決める。画面からは受け取らない。利用者のデータの範囲（ロールに割り当てたナレッジベース）も、文書の一覧と同じに効く。ナレッジベースが無ければ 0 件にする。
- 「試す」の「根拠を表示」と、回答の引用から原文を開く操作は、原文を読む権限がある人にだけ出す。無い人にも抜粋は見せる（実行履歴と同じ判定。`canViewDocumentSource`）。
- `GET /documents` と原文の API の許可は広げない。

## 理由

プロファイルの画面の権限だけの利用者が「資料を追加」「根拠を表示」を押すと、403 で画面全体が権限なしの画面へ移り、編集中の内容を失っていた。業務ガイドを仕上げるのに要るのは、資料の名前を選ぶことだけで、文書の中身は要らない。

## 採らなかった案

- 文書の一覧を読めない人には「資料を追加」を使えなくする: 業務ガイドをこの権限だけで仕上げられない。
- `GET /documents` と原文の API の許可に `menu.search_answer_profiles` を足す: 選ぶのに要らない項目と、プロファイルの外の文書まで見える。
- 権限によって候補の API を切り替える: 同じ画面の結果が人によって変わり、権限の少ない人の不具合に気づけない。

## AI への指示

- この API の項目を増やさない。別の画面で文書を選ばせるときは、その画面の権限と範囲で別に決める。
- 共通の部品（文書の選択・根拠のカード）を別の画面で使うときは、その画面の権限だけで開けるかを確かめる。

## 守るテスト

- `test_support_guide_document_candidates.py`: 返す項目、画面が渡した範囲を使わないこと、ナレッジベースが無いときの 0 件、見えないプロファイルの 404、ほかの権限の 403、文書の API の許可が広がっていないこと
- `test_support_guide_document_candidates_oracle.py`: 実 DB で、プロファイルの外・利用者の範囲の外の文書が出ないこと
- `support-guides.spec.ts`: この権限だけの利用者が、編集中の内容を失わずに資料を選べること、「試す」から原文を開く操作が出ないこと
