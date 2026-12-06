---
id: D-1952
status: approved
decided: 2026-10-15
issue: 1952
guards:
  - platform/packages/backend_core/tests/test_pagination.py
  - platform/packages/ui/tests/pagination.test.tsx
---

# D-1952 一覧の既定の表示件数は 25 件、選択肢は 10 / 25 / 50 / 100

## 決定

3 製品と共通の画面の一覧は、既定の表示件数を 25 件にする。表示件数の選択肢は 10 / 25 / 50 / 100 のまま変えない。backend の一覧の `limit` の既定も 25 にそろえる（frontend の `DEFAULT_PAGE_SIZE`・backend の `DEFAULT_PAGE_LIMIT`）。

## 理由

1 ページが短いとページ送りが多くなる。既定は今ある選択肢の中から選び、選択肢を増やさない。

## 採らなかった案

- 既定 10 件（#1891 の最初の値）: ページ送りが多い。
- 既定 20 件: 選択肢に 20 を足すことになる。同じ日に 25 件へ訂正した。

## AI への指示

- 新しい一覧・ページング・backend の `limit` の既定は 25 にし、共通の定数を使う（製品ごとに数字を書かない）。
- 既定を 10 や 20 に変える提案・選択肢に別の数を足す提案をしない。一覧の基準から外す画面は、製品の文書に理由つきで書く。

## 守るテスト

- `platform/packages/backend_core/tests/test_pagination.py::test_default_page_limit_is_25`（D-1952）
- `platform/packages/ui/tests/pagination.test.tsx`（D-1952。`DEFAULT_PAGE_SIZE` と `PAGE_SIZE_OPTIONS`）
