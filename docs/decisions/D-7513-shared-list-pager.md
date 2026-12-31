---
id: D-7513
status: approved
decided: 2026-12-31
issue: 7513
guards:
  - platform/packages/ui/tests/pagination.test.tsx
  - platform/packages/ui/tests/paged-data-table.test.tsx
  - platform/packages/ui/tests/server-paged-data-table.test.tsx
  - rag/frontend/e2e/feedback.spec.ts
  - agent/frontend/e2e/feedback-signals.spec.ts
---

# D-7513 一覧のページ送りは、1 件以上なら 1 ページでも出し、表と一緒に共通の部品が持つ

## 決定

- 3 製品のページ送りのある一覧は、1 件以上なら 1 ページしかなくても表の下にページ送りを出す。左に「1–4 / 4 件」、右に「前へ・1 / 1 ページ・次へ」を出し、移る先の無いボタンは押せない。表示件数の選択は、今までどおり 11 件以上のときだけ。
- 0 件では出さず、案内だけにする。検索・回答プロファイルの知識の 3 つの一覧（#3719）だけは 0 件でも出す。
- 例外は狭い置き場所の一覧（会話の履歴・添付ファイルのプレビュー・図の詳細）で、2 ページ以上のときだけ出す。
- 表とページ送りの組み合わせは `@production-ready/ui` の `PagedDataTable`（手元に全件）と `ServerPagedDataTable`（サーバーの 1 ページ）が持ち、文言も部品の既定の 1 つにする。出す・出さないの規則は部品だけが持つ。
- フィードバックの件数は、一覧の見出しと同じ行の右端に出す。

## 理由

利用者の決定（2026-12-31）。部品は共通でも「10 件以下は隠す」規則だったため、一覧によってページ送りが有ったり無かったりして見えた。表・ページ送り・文言の組み立ても画面ごとに書いていた。

## 採らなかった案

- フィードバックの一覧だけに出す: ほかの一覧との違いが残る。
- 0 件でも出す: 案内の下に、使えない操作が並ぶ。
- 狭い一覧にも出す: 数行の一覧の下で本文の場所が減る。

## AI への指示

- 新しい表の一覧は `PagedDataTable` か `ServerPagedDataTable` を使い、画面で件数を見てページ送りを出し分けない。文言の写しを製品に作らない。
- 1 ページのときに隠す提案をしない。`hideSinglePage` を使う一覧を足すときは、page-archetypes.md の例外の表に理由を書く。
- 既定の表示件数（[D-7208](./D-7208-list-default-page-size-100.md)）は変えない。

## 守るテスト

`guards` の D-7513（#7513）のテスト。単体テストは 0 件・1 ページ・例外の出し分けを、e2e は件数が見出しと同じ行にあることを確かめる。
