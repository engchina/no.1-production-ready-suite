---
id: D-7501
status: approved
decided: 2026-12-31
issue: 7501
guards:
  - platform/packages/ui/tests/target-select-field.test.tsx
  - rag/frontend/e2e/evaluation-suite.spec.ts
  - nl2sql/frontend/tests/e2e/quality-evaluation.spec.ts
  - agent/frontend/e2e/evaluation.spec.ts
  - agent/frontend/e2e/agent-data-scope.spec.ts
  - nl2sql/frontend/tests/e2e/security-rbac.spec.ts
---

# D-7501 検索・回答プロファイル・業務プロファイル・業務 Agent を選ぶ欄は、3 製品で幅と候補をそろえる

## 決定

- 幅は使う場所で決める。フォームは大（`lg`）、質問の入力欄のすぐ上は全幅の小さい欄、一覧の絞り込みは中（`md`）。NL2SQL の「SQL 生成」は、隣に操作があるのでフォームの幅。
- 候補には名前と説明を出し、どちらの文字でも探せる。並びは名前の順で、既定のものを先頭にする。RAG のナレッジベースの件数は右端に残す。
- 幅・並び・候補の中身は `@production-ready/ui` の `TargetSelectField` と `targetOptions` が決め、製品は対象の一覧と文言だけを渡す。
- 業務 Agent の「データの範囲」の既定のプロファイルと、NL2SQL のデータ権限の条件で使う業務プロファイルも、フォームの幅と同じ並びにする。データ権限の候補の API は説明を返さないので、そこだけ説明を出さない。
- 選べる範囲・権限・画面が最初に選ぶ対象・選んだ後の動きは変えない。
- **そろえないもの**: Select AI の DB プロファイル（別の対象）と、モデル・版・ナレッジベースなどほかの選択欄。

## 理由

利用者の決定（2026-12-31）。土台の部品は同じでも、幅・並び・候補の中身を画面ごとに書いていたため、同じ「評価の条件」でも製品ごとに幅が違い、説明の文字で探せる画面と探せない画面があった。

## 採らなかった案

- どこでも同じ幅にする: 質問の入力欄のすぐ上では入力欄と端がそろわず（#635）、一覧の絞り込みでは検索欄と同じ行に収まらない。
- 共通部品を作らず画面ごとに直す: 次に画面を足すときに、また違いが出る。

## AI への指示

- これらの対象を選ぶ欄を足すときは `TargetSelectField`（一覧の絞り込みは `FilterSelect` と `targetOptions`）を使い、並び・候補の中身を画面に書かない。先頭に「未選択」が要るフォームの欄は、`SearchableSelectField`（`width="lg"`）の `options` に `targetOptions` を入れる。
- 並べ替えた候補の先頭を、最初の選択に使わない。

## 守るテスト

`guards` の D-7501（#7501）のテスト。単体テストは並び・説明での絞り込み・置き場所ごとの幅を、3 製品の e2e は説明の文字で絞り込んで選べることを確かめる。
