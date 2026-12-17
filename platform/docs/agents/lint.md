---
title: "デザインシステムの lint"
version: 1.0.0
status: approved
owner: platform
created: 2026-11-02
updated: 2026-11-19
---

# デザインシステムの lint

> platform/AGENTS.md「lint」の詳細。platform/AGENTS.md の規則と同じ強さで守る。

`docs/design-system/adherence.oxlintrc.json` がデザインシステムの遵守ルールの正本。新しいコードにこの lint を通すことで、デザインシステムからのずれを止める。

- 対象は各製品の `frontend/src/**/*.{ts,tsx}` と `packages/system-settings/src`（`packages/system-settings/.oxlintrc.json`。#1891）。`packages/ui/src` には製品と共通の規則 `design-system/ui-tokens` だけを掛ける（`packages/ui/.oxlintrc.json` がほかの規則を off にする。#5522）。platform は `npm run lint` で両方を検査する（CI は `Platform / UI`）。検出する規則の一覧と理由は、adherence の各ルールの `message` と README の表（§0）にある。
- 規則のテストは RAG の `frontend/src/design-system-adherence.test.ts`（ESLint の `lintText` で検出と許容の例を確かめる）。規則を足すときは同じテストに例を足す。
- prop の妥当性は TypeScript の型チェックに任せ、lint では検査しない。
- oxlint にはネイティブの `no-restricted-syntax` が無いため、同じ `{selector, message}` を受け取る JS プラグイン `docs/design-system/design-system-plugin.mjs` を置き、adherence 設定から相対パスで読み込む。
- **各製品はルールもプラグインもコピーせず、相対パス（`../../platform/docs/design-system/…`）で参照する**（コピーすると変更が届かない）。

```jsonc
// oxlint（frontend/.oxlintrc.json）
{
  "extends": ["../../platform/docs/design-system/adherence.oxlintrc.json"]
}
```

```js
// ESLint（frontend/eslint.config.mjs）— 同じセレクタを ESLint 標準の no-restricted-syntax に渡す
import adherence from "../../platform/docs/design-system/adherence.oxlintrc.json" with { type: "json" };
const { rules } = adherence.overrides[0];
export default [
  // …
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": rules["design-system/restricted-syntax"],
      "no-restricted-imports": rules["no-restricted-imports"],
    },
  },
];
```

- adherence 設定は oxlint と ESLint の両方が読むため、コメントや独自キーの無い純粋な JSON に保つ（未知のキーがあると oxlint が読み込みに失敗する）。
- ルールを変えるときは、NL2SQL（oxlint）と RAG / Agent（ESLint）の `src` で違反件数を確かめて PR の `検証結果` に書く。違反が残るなら、同じ PR で製品を直すか、製品ごとの追従 Issue を作ってから merge する。
- `packages/ui` にも当てはまる規則（部品の実装でも守る値の規則）は `design-system/ui-tokens` に、部品を使う側の規則は `design-system/restricted-syntax` に足す。ESLint の製品（RAG / Agent）は両方を `no-restricted-syntax` に並べる。
- 製品固有のルールは各製品の設定に足してよいが、同じルール名（`design-system/restricted-syntax` / `no-restricted-syntax`）は上書きしない（adherence のセレクタが消える）。
- class の規則は文字列リテラルを見るので、class ではない文（英語の文の中の `rounded` など）も検出する。class 以外の文字列に当たったら、文を言い換えるか、その行だけ `oxlint-disable-next-line` / `eslint-disable-next-line` に理由を添える（規則を外さない）。

## ESLint への移行（D-6852）

3 製品と共有 2 パッケージの `npm run lint` は各パッケージから `platform/scripts/frontend-lint.mjs` を呼ぶ。共通設定は `platform/docs/design-system/eslint.mjs`。移行中は CI で従来の Oxlint も実行する。CSS は `platform/` で `npm run lint:css`。各製品の frontend と platform で事前に `npm ci` を実行する。

`platform/scripts/frontend-debt.json` は移行前からの違反をパス・規則・重大度と診断文と該当行のハッシュで照合する。同じ違反が複数あれば件数分の記録を使う。解消すると古い記録がエラーになるので該当する行を削除する。履歴を一括で作り直さない。追加は利用者による確認が必要。

共通の検出例は repo 直下で `node platform/scripts/frontend-rules.test.mjs rag/frontend agent/frontend nl2sql/frontend platform/packages/ui platform/packages/system-settings` を実行する。
