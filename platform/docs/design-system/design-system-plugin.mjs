// 共通のセレクタを ESLint の規則ごとにまとめ、部品の実装と利用で適用範囲を分ける。
const restrictedSyntax = {
  meta: {
    type: "problem",
    docs: { description: "ESLint の no-restricted-syntax 相当（esquery セレクタで構文を禁止する）" },
    schema: false,
  },
  create(context) {
    const visitor = {};
    for (const { selector, message } of context.options) {
      const previous = visitor[selector];
      visitor[selector] = (node) => {
        previous?.(node);
        context.report({ node, message });
      };
    }
    return visitor;
  },
};

export default {
  meta: { name: "design-system" },
  // list-height は一覧の高さの規則（#4636）。同じ実装を別名で公開し、restricted-syntax の設定を上書きせずに
  // ファイルごとに外せるようにする（ESLint の製品は同じオプションを no-restricted-syntax に足す）。
  // ui-tokens は packages/ui 自身にも掛ける規則（生の hex・px の余白・outline-none・text-lg・接尾辞なしの rounded と font-bold・スクロールする <pre> の tabIndex / role / 名前。#5522・#6164）。
  // packages/ui はこの規則だけを有効にする（packages/ui/eslint.config.mjs）。
  // spacing は間隔と余白の数値を止める規則（#7515）。直し終わった package から順に有効にする（eslint.mjs の namedSpacing）。
  rules: { "restricted-syntax": restrictedSyntax, "list-height": restrictedSyntax, "ui-tokens": restrictedSyntax, spacing: restrictedSyntax },
};
