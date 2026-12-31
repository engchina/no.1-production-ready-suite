import expressions from "./correctness.mjs";
// 依存は呼び出し側のものを使い、製品単独の npm ci でも解決できるようにする。
import adherence from "./adherence.oxlintrc.json" with { type: "json" };
import designSystem from "./design-system-plugin.mjs";

import banners from "./banner-contract.mjs";
import buttons from "./button-contract.mjs";
import ranges from "./range-checks.mjs";

export const correctness = {
  plugins: { ranges, buttons, banners },
  rules: {
    "no-eval": "error",
    "no-caller": "error",
    "no-iterator": "error",
    "no-useless-rename": "error",
    "ranges/empty-range": "error",
    "ranges/inverted-clamp": "error",
  },
};

// 間隔の名前の規則（D-7515）は、画面を直し終わった package から有効にする。
const { "design-system/spacing": spacing, ...rules } = adherence.overrides[0].rules;
// `designRules` を使う製品は、画面の files と一緒にこの設定を足す。
export const namedSpacingRules = { plugins: { "design-system": designSystem }, rules: { "design-system/spacing": spacing } };
export function designRules(extra = []) {
  return {
    "buttons/appearance": "error",
    "banners/placement": "error",
    "banners/success": "error",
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
export function migratedConfig({ unicorn, tsconfigRootDir, js, ts, globals, hooks, correctnessFiles, componentLibrary = false, namedSpacing = false }) {
  return [
    { ignores: ["dist/**", "coverage/**", "playwright-report/**", "test-results/**"] },
    js.configs.recommended,
    ...ts.configs.recommended,
    correctness,
    // 従来の correctness 検査を行っていた NL2SQL は全体、システム設定は src に適用する。
    ...(unicorn ? [{
      ...(correctnessFiles ? { files: correctnessFiles } : {}),
      plugins: { unicorn, correctness: expressions },
      rules: {
        // typescript-eslint が型検査に委ねる規則も、コミット時の構文検査に残す。
        "constructor-super": "error",
        "getter-return": "error",
        "no-class-assign": "error",
        "no-const-assign": "error",
        "no-dupe-class-members": "error",
        "no-dupe-keys": "error",
        "no-func-assign": "error",
        "no-import-assign": "error",
        "no-new-native-nonconstructor": "error",
        "no-obj-calls": "error",
        "no-setter-return": "error",
        "no-this-before-super": "error",
        "no-unreachable": "error",
        "no-unsafe-negation": "error",
        "no-with": "error",
        "@typescript-eslint/no-unnecessary-parameter-property-assignment": "error",
        "@typescript-eslint/no-useless-empty-export": "error",
        "correctness/expressions": "error",
        "unicorn/no-await-in-promise-methods": "error",
        "unicorn/no-empty-file": "error",
        "unicorn/no-invalid-fetch-options": "error",
        "unicorn/no-invalid-remove-event-listener": "error",
        "unicorn/no-new-array": "error",
        "unicorn/no-single-promise-in-promise-methods": "error",
        "unicorn/no-thenable": "error",
        "unicorn/no-unnecessary-await": "error",
        "unicorn/no-useless-fallback-in-spread": "error",
        "unicorn/no-useless-length-check": "error",
        "unicorn/no-useless-spread": "error",
        "unicorn/prefer-set-size": "error",
        "unicorn/prefer-string-starts-ends-with": "error",
      },
    }] : []),
    {
      languageOptions: { parserOptions: { tsconfigRootDir }, globals: { ...globals.browser, ...globals.node } },
      rules: { "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }] },
    },
    {
      files: ["src/**/*.{ts,tsx}"],
      plugins: { "design-system": designSystem, ...(hooks && { "react-hooks": hooks }) },
      rules: {
        "banners/placement": "error",
        ...(componentLibrary ? { "design-system/ui-tokens": rules["design-system/ui-tokens"] } : { ...rules, "buttons/appearance": "error", "banners/success": "error" }),
        ...(namedSpacing && { "design-system/spacing": spacing }),
        ...hooks?.configs.recommended.rules,
      },
    },
  ];
}
