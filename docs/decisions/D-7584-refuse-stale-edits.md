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
  - agent/backend/tests/test_edit_conflicts.py
  - agent/frontend/e2e/edit-conflicts.spec.ts
  - platform/packages/ui/tests/editable-form.test.tsx
  - platform/packages/system_settings_backend/tests/test_settings_edit_conflicts.py
  - agent/frontend/e2e/settings-edit-conflicts.spec.ts
  - rag/frontend/e2e/settings-edit-conflicts.spec.ts
  - nl2sql/frontend/tests/e2e/settings-edit-conflicts.spec.ts
  - rag/backend/tests/test_edit_conflicts_oracle.py
  - rag/frontend/e2e/structure-explainability.spec.ts
  - rag/frontend/e2e/document-processing-config.spec.ts
  - rag/frontend/e2e/extraction-fields.spec.ts
  - rag/frontend/e2e/parser-adapter-settings.spec.ts
  - rag/backend/tests/test_settings_edit_conflicts.py
  - rag/frontend/e2e/chunking-settings.spec.ts
  - rag/frontend/e2e/file-type-defaults-settings.spec.ts
  - rag/frontend/e2e/settings-pipeline-hub.spec.ts
  - rag/frontend/e2e/retrieval-settings.spec.ts
  - rag/frontend/e2e/answer-prompts.spec.ts
  - rag/frontend/e2e/answer-knowledge.spec.ts
  - nl2sql/backend/tests/test_nl2sql_incremental_state.py
  - nl2sql/frontend/tests/e2e/feedback-management.spec.ts
  - agent/backend/tests/test_feedback.py
  - platform/packages/ui/tests/feedback-controls.test.tsx
  - agent/backend/tests/test_edit_version_coverage.py
  - rag/backend/tests/test_edit_version_coverage.py
  - nl2sql/backend/tests/test_edit_version_coverage.py
---

# D-7584 編集を始めた後にほかの人が保存していたら、上書きせずに知らせる

## 決定

- **ナレッジベース・検索・回答プロファイル・業務 Agent の編集画面の保存と、業務 Agent の公開は、編集を始めたときの版を `If-Match` で送る。** 今の版と違えば保存せず、409（`error_code` は `EDIT_CONFLICT`）を返す。版の無い要求は 428 で断る。
- **複数の項目をまとめて保存する画面は、設定の画面も含めて、すべて同じ方法にする**（2027-01-01、利用者。#7588）。版を求めないのは、1 つの値だけを変える操作・本人だけのデータ・画面から呼んでいない API だけ。更新の API（PUT / PATCH）に版が無ければ CI で失敗させ、要らないものは理由を製品の `tests/test_edit_version_coverage.py` に書く。複数の管理者が付ける評価（NL2SQL の管理者レビュー・Agent の管理者の評価）も、設定と同じに扱う。
- **版は、その編集画面で変えられる項目の内容だけから作る**（応答の `etag`）。文書の追加・業務 Agent の有効 / 無効の切り替え・公開など、編集と重ならない操作では変わらず、編集中の人の保存を止めない。1 つの画面に別々に保存する区画があるとき（OCI 認証と Object Storage、データベースの接続と ADB のリージョン）は、版も区画ごとに分ける。
- **2 人が別々の項目を変えたときも、後の人に知らせる。** 画面が最新を読み直していて、利用者が変えた項目とほかの人が変えた項目が重ならないときだけ、最新を取り込んだ内容として保存する。
- **画面は入力を残し、理由と「最新の内容を読み込む」を確定の行の直上に出す。** 押して確認するまで、入力を最新で置き換えない。
- **保存先に書けなかった保存では、メモリの内容も版も変えない。** 変えると、同じ人の保存し直しが競合になる。秘密の値（パスワード・API キー）は版の計算に入れない。
- 一部の値だけを変える操作（業務 Agent の有効 / 無効、後継のモデルへの切り替え）は版を求めない。保存先の lock の中で今の値を読んで、その値だけを変える。

## 理由

利用者の決定（2027-01-01）。3 人が同じ対象を同時に保存すると、3 人とも「保存しました」と出るのに 1 人の内容しか残らず、変更が消えたことに誰も気付けなかった。質問テンプレートと NL2SQL の業務プロファイルは、すでに同じ考え方で断っている。

## 採らなかった案

- 「自分の内容で上書きする」ボタン: ほかの人の変更を、内容を見ないまま消せてしまう。
- 変更の差分の表示・自動の統合: 画面が複雑になる。
- 更新日時で比べる: 編集と関係のない変更（文書の追加など）でも断ってしまう。

## AI への指示

- 複数の人が編集する画面に保存を足すときは、`pr_backend_core.api.edit_version` と `SaveErrorBanner` の `onReloadLatest` を使い、保存先の lock の中で版を比べる。画面の入力・基準・版は `@production-ready/ui` の `useEditableForm` で 1 つに持つ（版だけが先に進むと、見ていない変更を上書きできる）。
- 409 の理由（名前の重複・競合など）は `error_code` で見分ける。状態コードや文では見分けない。

## 守るテスト

- `platform/packages/backend_core/tests/test_edit_version.py`（版の作り方・照合・版の無い要求）
- `rag/frontend/src/components/layout/use-entity-editor-draft.test.ts`（同じ項目を変えたときに版を進めないこと）
- `agent/backend/tests/test_agent_versions.py`（古い版の保存・公開を断り、有効 / 無効は編集を止めないこと）
- `agent/frontend/e2e/agent-edit-conflict.spec.ts`（入力を残して知らせ、最新を読み込めること）
- `agent/backend/tests/test_edit_conflicts.py`・`agent/frontend/e2e/edit-conflicts.spec.ts`（Agent のほかの 6 つの画面）
- `platform/packages/ui/tests/editable-form.test.tsx`（変更がある間は入力も版も進めないこと）
- `platform/packages/system_settings_backend/tests/test_settings_edit_conflicts.py`・3 製品の `settings-edit-conflicts.spec.ts`（共通の設定の画面: データベース・OCI・アップロード保存先・安全チェック・回答の注意書き）
- `rag/backend/tests/test_edit_conflicts_oracle.py`（2 人が同時に保存しても 1 人だけが保存できること。文書の分類・所属・レシピ・ナレッジベースの抽出項目）と、画面の `structure-explainability.spec.ts`・`document-processing-config.spec.ts`・`extraction-fields.spec.ts`・`parser-adapter-settings.spec.ts`
- `rag/backend/tests/test_settings_edit_conflicts.py` と、RAG の設定の画面の `chunking-settings.spec.ts`・`file-type-defaults-settings.spec.ts`・`settings-pipeline-hub.spec.ts`・`retrieval-settings.spec.ts`・`answer-prompts.spec.ts`・`answer-knowledge.spec.ts`
- `nl2sql/backend/tests/test_nl2sql_incremental_state.py`・`nl2sql/frontend/tests/e2e/feedback-management.spec.ts`・`agent/backend/tests/test_feedback.py`・`platform/packages/ui/tests/feedback-controls.test.tsx`（管理者の評価）
- 3 製品の `backend/tests/test_edit_version_coverage.py`（版を求めない更新の API が増えないこと）
