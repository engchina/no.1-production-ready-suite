import js from "@eslint/js";
import tsParser from "@typescript-eslint/parser";
import tsPlugin from "@typescript-eslint/eslint-plugin";
import reactHooks from "eslint-plugin-react-hooks";
// CI / ローカルとも platform repo を sibling に置く（package.json の file: リンクと同じ前提）。
import { correctness, designRules, namedSpacingRules } from "../../platform/docs/design-system/eslint.mjs";


const browserGlobals = {
  AbortController: "readonly",
  Blob: "readonly",
  File: "readonly",
  FormData: "readonly",
  Headers: "readonly",
  URLSearchParams: "readonly",
  console: "readonly",
  document: "readonly",
  fetch: "readonly",
  localStorage: "readonly",
  navigator: "readonly",
  process: "readonly",
  setTimeout: "readonly",
  window: "readonly",
};

export default [
  {
    ignores: ["dist/**", "node_modules/**", "coverage/**", "*.tsbuildinfo"],
  },
  js.configs.recommended,
  correctness,
  {
    files: ["src/**/*.{ts,tsx}", "e2e/**/*.{ts,tsx}", "*.config.ts"],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaFeatures: { jsx: true },
        ecmaVersion: "latest",
        sourceType: "module",
      },
      globals: browserGlobals,
    },
    plugins: {
      "@typescript-eslint": tsPlugin,
    },
    rules: {
      ...tsPlugin.configs.recommended.rules,
      "no-undef": "off",
      "no-unused-vars": "off",
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_" }],
    },
  },
  {
    files: ["src/**/*.{ts,tsx}", "vite.config.ts"],
    plugins: { "react-hooks": reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },
  // デザインシステムの adherence ルール。platform の正本をコピーせず参照する（platform AGENTS.md「lint」節）。
  // 共通ルール名 design-system/restricted-syntax と同じセレクタを、ESLint 標準の
  // no-restricted-syntax に渡す。アプリ固有のルールを足す場合は同じルール名で上書きしない（セレクタが消える）。
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: designRules(),
  },
  // 間隔と余白は段の名前で書く（D-7515）。テストは src の中にあるので外す。
  { files: ["src/**/*.{ts,tsx}"], ignores: ["src/**/*.test.{ts,tsx}"], ...namedSpacingRules },
];
