import themeCSS from "./scripts/theme-css.mjs";

// 色の原値は共通のトークンで管理する。製品は参照だけを行う。
export default {
  plugins: [themeCSS],
  rules: {
    "color-no-invalid-hex": true,
    "block-no-empty": true,
    "declaration-block-no-duplicate-properties": [true, { ignore: ["consecutive-duplicates-with-different-values"] }],
  },
  overrides: [
    { files: ["packages/ui/src/**/*.css"], rules: { "suite/dark-theme-declaration": true } },
    {
      files: ["../*/frontend/src/**/*.css", "packages/system-settings/src/**/*.css"],
      rules: {
        // 製品のスタイルシートから共有ボタンを一括変更しない。
        "selector-disallowed-list": ["/\\.dark(?![\\w-])/", "/(?:^|[\\s>+~,(])button(?![\\w-])/i", "/\\[data-pr-button/"],
        "color-no-hex": true,
        "function-disallowed-list": ["/^(?:rgba?|hsla?|hwb|(?:ok)?l(?:ab|ch)|color)$/i"],
        "declaration-no-important": true,
        "property-disallowed-list": ["/^--(?:button|control|color|font|space|radius|shadow|z)-/"],
      },
    },
    {
      files: ["../*/frontend/src/**/*.css", "packages/system-settings/src/**/*.css"],
      excludedFiles: ["../*/frontend/src/fonts*.css"],
      rules: {
        "declaration-property-value-allowed-list": {
          "/^(?:font|font-family|font-size|box-shadow|border-radius|z-index)$/": ["/^(?:var\\(\\s*--[\\w-]+\\s*\\)|none|0|auto|inherit|initial|unset)$/"],
        },
      },
    },
  ],
};
