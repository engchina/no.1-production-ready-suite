---
title: "デザインシステムの lint"
version: 1.0.0
status: approved
owner: platform
created: 2026-11-02
updated: 2026-12-31
---

# デザインシステムの lint

> platform/AGENTS.md「lint」の詳細。platform/AGENTS.md の規則と同じ強さで守る。

`docs/design-system/adherence.oxlintrc.json` がデザインシステムの遵守ルールの正本。新しいコードにこの lint を通すことで、デザインシステムからのずれを止める。

- 規則とプラグインはコピーせず、各製品から `platform/docs/design-system/eslint.mjs` を相対パスで参照する。共通のセレクタは既存の検査との互換性のためファイル名を保った JSON に置く。ESLint が読み込むデータであり、別の lint エンジンは不要。
- 製品の `frontend/src/**/*.{ts,tsx}` とシステム設定には利用側の規則も適用する。共有 UI は部品の実装を許し、共通の `design-system/ui-tokens` を適用する。規則を足すときは RAG の `frontend/src/design-system-adherence.test.ts` または共通の `platform/scripts/frontend-rules.test.mjs` で違反と許容の両方を確かめる。
- 構文の並びを見る規則は、セレクタの一覧ではなく専用のファイルに置く: ボタンの外観は `button-contract.mjs`（`buttons/appearance`）、案内の枠の置き方は `banner-contract.mjs`（`banners/placement`。共有 UI にも適用。#7059）、緑の枠を状態・保存の結果に使わない規則も同じファイル（`banners/success`。製品とシステム設定に適用。#7068）。
- NL2SQL とシステム設定の従来の検査範囲では、推奨設定に加えて `eslint-plugin-unicorn` と `correctness.mjs` で誤った比較・配列操作などを検出する。これは構文の検査で、式の型や実行結果の判定は行わない。
- Tailwind の余白・文字サイズは静的な文字列とテンプレートの固定部分で任意のバリアントも検査する。分割した文字列の組み立てや外部のスタイルまで検出できるとは限らない。
- ルールを変えるときは、3 製品の `src` で違反件数を確かめて PR の `検証結果` に書く。違反が残るなら、同じ PR で製品を直すか、製品ごとの追従 Issue を作ってから merge する。
- `packages/ui` にも当てはまる規則（部品の実装でも守る値の規則）は `design-system/ui-tokens` に、部品を使う側の規則は `design-system/restricted-syntax` に足す。RAG / Agentは両方を `no-restricted-syntax` に並べる。
- 間隔と余白の数値を止める `design-system/spacing`（#7515、D-7515）は、`migratedConfig({ namedSpacing: true })` で有効にする（`designRules` を使う製品は `namedSpacingRules` を足す）。`packages/ui`・`packages/system-settings`・3 製品の画面で有効。`packages/ui` は、D-7515 の対象外（チャットの会話の流れ、ボタンと入力欄の内側、表のセル、図の中）のファイルだけを `eslint.config.mjs` で外す。RAG のテストは `src` の中にあるので対象から外す。
- 製品固有のルールは各製品の設定に足してよいが、同じルール名（`design-system/restricted-syntax` / `no-restricted-syntax`）は上書きしない（adherence のセレクタが消える）。
- class の規則は文字列リテラルを見るので、class ではない文（英語の文の中の `rounded` など）も検出する。class 以外の文字列に当たったら、文を言い換えるか、その行だけ `eslint-disable-next-line` に理由を添える（規則を外さない）。

## ESLint への移行（D-6852）

3 製品と共有 2 パッケージの `npm run lint` は各パッケージから `platform/scripts/frontend-lint.mjs` を呼ぶ。共通設定は `platform/docs/design-system/eslint.mjs`。CSS は `platform/` で `npm run lint:css`。各製品の frontend と platform で事前に `npm ci` を実行する。

`platform/scripts/frontend-debt.json` は移行前からの違反をパス・規則・重大度と診断文と該当行のハッシュで照合する。同じ違反が複数あれば件数分の記録を使う。解消すると古い記録がエラーになるので該当する行を削除する。履歴を一括で作り直さない。追加は利用者による確認が必要。

共通の検出例は repo 直下で `node platform/scripts/frontend-rules.test.mjs rag/frontend agent/frontend nl2sql/frontend platform/packages/ui platform/packages/system-settings` を実行する。
