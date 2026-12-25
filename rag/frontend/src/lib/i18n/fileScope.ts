/**
 * 日本語文言: `fileScope.*`（Graph 検索と Wiki 検索の「ファイル」の絞り込み。#7187）。
 * `ja` への組み立てと、キーをどの module に足すかの規則は `../i18n.ts`。
 */
export const fileScopeJa = {
  "fileScope.label": "ファイル",
  "fileScope.askChat": "チャットで質問する",
  "fileScope.chatLabel": "選んだファイル",
  "fileScope.chatNote": "選んだファイルの中だけを探して回答します。",
  "fileScope.chatRecord": "選んだファイル {count} 件の中だけを検索",
  "fileScope.clear": "すべて外す",
  "fileScope.all": "すべてのファイル",
  "fileScope.search": "ファイル名で探す…",
  "fileScope.unnamed": "ファイル名なし",
  "fileScope.count": "{count} 件",
  "fileScope.selected": "{count} / {limit} 件",
  "fileScope.selectedFull": "{count} / {limit} 件（上限）",
  "fileScope.limit": "一度に選べるファイルは {count} 件までです。別のファイルを選ぶときは、どれかを外してください。",
  "fileScope.outside": "選んでいないファイル",
  "fileScope.add": "このファイルを選ぶ",
  "fileScope.remove": "このファイルを外す",
  "fileScope.addNamed": "このファイルを選ぶ（{name}）",
  "fileScope.removeNamed": "このファイルを外す（{name}）",
  "fileScope.noResultHint": "選んだファイルの中では見つかりませんでした。ファイルを変えるか、外してください。",
} as const;
