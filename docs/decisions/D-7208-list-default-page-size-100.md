---
id: D-7208
status: approved
decided: 2026-12-25
issue: 7208
guards:
  - platform/packages/backend_core/tests/test_pagination.py
  - platform/packages/ui/tests/pagination.test.tsx
---

# D-7208 一覧の既定の表示件数は 100 件、選択肢は 10 / 25 / 50 / 100

> [D-1952](./D-1952-list-default-page-size-25.md)（既定 25 件）を置き換える。

## 決定

- 3 製品と共通の画面のページ送りのある一覧は、既定の表示件数を 100 件にする。表示件数の選択肢は 10 / 25 / 50 / 100 のまま変えない。
- backend の一覧の `limit` の既定も 100 にそろえる（frontend の `DEFAULT_PAGE_SIZE`・backend の `DEFAULT_PAGE_LIMIT`）。
- 候補を続けて読み込む選択（権限の対象・ナレッジベース）も 1 回 100 件にする。

## 理由

利用者の指示（2026-12-25）。ページ送りを減らし、最後まで見やすくする。

## 採らなかった案

- 既定 25 件のまま（D-1952）: ページ送りが多い。
- 選択肢に 200 などを足す: 表の中のスクロールが長くなり、API の上限（100）も変えることになる。

## AI への指示

- 新しい一覧・ページング・backend の `limit` の既定は 100 にし、共通の定数を使う（製品ごとに数字を書かない）。
- 既定を 25 などへ戻す提案・選択肢に別の数を足す提案をしない。一覧の基準から外す画面は、製品の文書に理由つきで書く。
- 図に出すノードの件数（`PLATFORM_GRAPH_DISPLAY_*`・図内検索で足す件数）、NL2SQL の業務プロファイルとスキーマの候補の読み込み（50 件ずつ）、抽出結果・chunk の確認画面の読み込みの単位は、この決定の対象ではない。

## 守るテスト

- `platform/packages/backend_core/tests/test_pagination.py::test_default_page_limit_is_100`（D-7208）
- `platform/packages/ui/tests/pagination.test.tsx`（D-7208。`DEFAULT_PAGE_SIZE` と `PAGE_SIZE_OPTIONS`）
