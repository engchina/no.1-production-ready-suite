/**
 * 日本語文言: `categoryFilter.*`（チャット・Wiki 検索・Graph 検索の「分類」の絞り込み。#7271）。
 * `ja` への組み立てと、キーをどの module に足すかの規則は `../i18n.ts`。
 */
export const categoryFilterJa = {
  "categoryFilter.button": "分類: {value}",
  "categoryFilter.all": "すべて",
  "categoryFilter.helper": "同じ段は選んだどれかに、段の間はすべてに合う文書を探します。",
  "categoryFilter.close": "分類の絞り込みを閉じる",
  "categoryFilter.done": "完了",
  "categoryFilter.record": "分類「{value}」の中を検索",
  "categoryFilter.noResultHint": "選んだ分類の中では見つかりませんでした。分類を変えるか、外してください。",
} as const;
