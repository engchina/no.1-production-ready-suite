// 依存は呼び出し側のものを使い、製品単独の npm ci でも解決できるようにする。
import adherence from "./adherence.oxlintrc.json" with { type: "json" };
import designSystem from "./design-system-plugin.mjs";

import buttons from "./button-contract.mjs";
import ranges from "./range-checks.mjs";

export const correctness = {
  plugins: { ranges, buttons },
  rules: {
    "no-eval": "error",
    "no-caller": "error",
    "no-iterator": "error",
    "no-useless-rename": "error",
    "ranges/empty-range": "error",
    "ranges/inverted-clamp": "error",
  },
};

const { rules } = adherence.overrides[0];
export function designRules(extra = []) {
  return {
    "buttons/appearance": "error",
    "no-restricted-syntax": [
      ...rules["design-system/restricted-syntax"],
      ...rules["design-system/ui-tokens"].slice(1),
      ...rules["design-system/list-height"].slice(1),
      ...extra,
    ],
    "no-restricted-imports": rules["no-restricted-imports"],
  };
}

// 旧設定の局所除外は規則ごとに維持する。UI 自身は基礎部品を実装する側。
export function migratedConfig({ tsconfigRootDir, js, ts, globals, hooks, componentLibrary = false }) {
  return [
    { ignores: ["dist/**", "coverage/**", "playwright-report/**", "test-results/**"] },
    js.configs.recommended,
    ...ts.configs.recommended,
    correctness,
    {
      languageOptions: { parserOptions: { tsconfigRootDir }, globals: { ...globals.browser, ...globals.node } },
      rules: { "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }] },
    },
    {
      files: ["src/**/*.{ts,tsx}"],
      plugins: { "design-system": designSystem, ...(hooks && { "react-hooks": hooks }) },
      rules: {
        ...(componentLibrary ? { "design-system/ui-tokens": rules["design-system/ui-tokens"] } : { ...rules, "buttons/appearance": "error" }),
        ...hooks?.configs.recommended.rules,
      },
    },
  ];
}
