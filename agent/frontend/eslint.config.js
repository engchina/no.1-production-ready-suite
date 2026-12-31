import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

import { correctness, designRules, namedSpacingRules } from "../../platform/docs/design-system/eslint.mjs";

export default tseslint.config(
  { ignores: ["dist", "node_modules", "playwright-report", "test-results"] },
  js.configs.recommended,
  correctness,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{js,mjs,cjs,ts,tsx}"],
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
    },
  },
  // デザインシステムの adherence ルール。正本は platform の docs/design-system/adherence.oxlintrc.json で、
  // ルールをコピーせず同じセレクタを ESLint 標準の no-restricted-syntax / no-restricted-imports に渡す
  // （platform AGENTS.md「lint」節）。CI は platform を sibling に checkout するので同じ相対パスで解決できる。
  // アプリ固有のルールを足す場合は、同じルール名で上書きせず別のルール名にする（adherence のセレクタが消える）。
  // react-hooks 7 の recommended（React Compiler 系の set-state-in-effect / refs / purity 等を含む）をそのまま使う
  // （#179。RAG #154 と同じ方針）。
  {
    files: ["src/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: designRules(),
  },
  // 間隔と余白は段の名前で書く（D-7515）。
  { files: ["src/**/*.{ts,tsx}"], ...namedSpacingRules },
);
