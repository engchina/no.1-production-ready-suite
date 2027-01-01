---
id: D-7584
status: approved
decided: 2027-01-01
issue: 7584
guards:
  - platform/packages/backend_core/tests/test_edit_version.py
  - rag/frontend/src/components/layout/use-entity-editor-draft.test.ts
  - agent/backend/tests/test_agent_versions.py
  - agent/frontend/e2e/agent-edit-conflict.spec.ts
---

# D-7584 編集を始めた後にほかの人が保存していたら、上書きせずに知らせる

## 決定

- **ナレッジベース・検索・回答プロファイル・業務 Agent の編集画面の保存と、業務 Agent の公開は、編集を始めたときの版を `If-Match` で送る。** 今の版と違えば保存せず、409（`error_code` は `EDIT_CONFLICT`）を返す。版の無い要求は 428 で断る。
- **版は、その編集画面で変えられる項目の内容だけから作る**（応答の `etag`）。文書の追加・業務 Agent の有効 / 無効の切り替え・公開など、編集と重ならない操作では変わらず、編集中の人の保存を止めない。
- **2 人が別々の項目を変えたときも、後の人に知らせる。** 画面が最新を読み直していて、利用者が変えた項目とほかの人が変えた項目が重ならないときだけ、最新を取り込んだ内容として保存する。
- **画面は入力を残し、理由と「最新の内容を読み込む」を確定の行の直上に出す。** 押して確認するまで、入力を最新で置き換えない。
- 一部の値だけを変える操作（業務 Agent の有効 / 無効、後継のモデルへの切り替え）は版を求めない。保存先の lock の中で今の値を読んで、その値だけを変える。

## 理由

利用者の決定（2027-01-01）。3 人が同じ対象を同時に保存すると、3 人とも「保存しました」と出るのに 1 人の内容しか残らず、変更が消えたことに誰も気付けなかった。質問テンプレートと NL2SQL の業務プロファイルは、すでに同じ考え方で断っている。

## 採らなかった案

- 「自分の内容で上書きする」ボタン: ほかの人の変更を、内容を見ないまま消せてしまう。
- 変更の差分の表示・自動の統合: 画面が複雑になる。
- 更新日時で比べる: 編集と関係のない変更（文書の追加など）でも断ってしまう。

## AI への指示

- 複数の人が編集する画面に保存を足すときは、`pr_backend_core.api.edit_version` と `SaveErrorBanner` の `onReloadLatest` を使い、保存先の lock の中で版を比べる。
- 409 の理由（名前の重複・競合など）は `error_code` で見分ける。状態コードや文では見分けない。

## 守るテスト

- `platform/packages/backend_core/tests/test_edit_version.py`（版の作り方・照合・版の無い要求）
- `rag/frontend/src/components/layout/use-entity-editor-draft.test.ts`（同じ項目を変えたときに版を進めないこと）
- `agent/backend/tests/test_agent_versions.py`（古い版の保存・公開を断り、有効 / 無効は編集を止めないこと）
- `agent/frontend/e2e/agent-edit-conflict.spec.ts`（入力を残して知らせ、最新を読み込めること）
