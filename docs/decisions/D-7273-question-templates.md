---
id: D-7273
status: approved
decided: 2026-12-26
issue: 7273
guards:
  - platform/packages/system_settings_backend/tests/test_question_templates.py
  - platform/packages/system-settings/tests/question-templates.test.tsx
  - agent/backend/tests/test_question_templates_oracle_live.py
  - agent/frontend/e2e/question-templates.spec.ts
  - rag/frontend/e2e/question-templates.spec.ts
  - nl2sql/frontend/tests/e2e/question-templates.spec.ts
---

# D-7273 質問テンプレートは 3 製品で 1 つにする

> [D-7348](./D-7348-ai-use-one-set.md) の後も保つ。共通を作る権限は 3 製品で 1 つにする（#7350）。

## 決定

- 名前は「質問テンプレート」。項目は名前・説明・本文・使う製品（1 つ以上）。
- 種類は 2 つ。**共通**は管理の権限を持つ人が作り、全員が使える。**個人**は作った本人だけが使える。共通は引用して個人用に保存できる。種類は作った後に変えない。
- 個人のテンプレートの見え方は「AI 活用」のデータと同じ（system_admin は閲覧と削除だけ。ほかの人には 404）。
- 入力欄の「質問テンプレート」から選ぶと、本文が入力欄に入る。利用者が編集してから送り、自動では送らない。入力中の文があれば、置き換える前に確かめる。
- 出力は Word と CSV。1 件は行のメニュー、まとめては一覧の右上から、今の絞り込みの結果の全件。見える範囲だけを出し、監査ログに残す。
- 保存・API・画面は platform に 1 セット。NL2SQL の穴埋めの固定テンプレートは「組み込み」として同じ部品に入れ、選ぶ場所を 1 つにする。
- 共通を作る権限（`ai_use.question_templates.manage`。3 製品で 1 つ。[D-7348](./D-7348-ai-use-one-set.md)）は、既定では管理者だけ。

## 理由

利用者の決定（2026-12-26）。同じ形の質問を毎回書いていて、うまくいった書き方を共有できない。3 製品で同じ質問を使うので、製品ごとに分けると同じ物を 3 回登録することになる。

## 採らなかった案

- 製品ごとの保存と画面: 同じ機能が 3 つでき、製品をまたいで使えない。
- 選んだらすぐ送る: 対象や期間を書き換える前に実行される。
- ファイルからの取り込み・変数の差し込み・版の管理・共有の申請・Markdown と JSON の出力: 今回の範囲に入れない。

## AI への指示

- 質問テンプレートの表・API・画面を製品に作らない。足りない項目は `pr_system_settings.question_templates` と `packages/system-settings` に足す。
- 入力欄の文を、利用者の操作と確認なしに置き換えない（D-1727 と同じ）。
- 監査ログに本文を残さない。個人のテンプレートの名前も残さない（監査ログを見る人に、見えないはずの名前が見えるため）。
- 表計算で開く CSV は、共通の `pr_system_settings.csv_export` で書く（BOM と、式に見える値の無害化）。

## 守るテスト

- `platform/packages/system_settings_backend/tests/test_question_templates.py`（見え方・権限・CSV と Word・監査ログ）
- `platform/packages/system-settings/tests/question-templates.test.tsx`（置き換えの確認・読み取り専用）
- `agent/backend/tests/test_question_templates_oracle_live.py`（実 Oracle の SQL）
- 3 製品の `question-templates.spec.ts`（選ぶ → 編集 → 送る。PC と 375px）
