import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from "@production-ready/ui";
/**
 * Wiki の図の操作の決め（#5922）。利用者の判断（2026-11-27）で決めた値を 1 か所に置き、変えるときはここだけを直す。
 *
 * 図に出すノードの数は、ここではなく共通の設定（`PLATFORM_GRAPH_DISPLAY_*`）を範囲の応答で受け取る（#7177）。
 *
 * - `resultPage`: 検索の結果・一覧の 1 ページの既定の件数（3 製品の一覧の既定）。
 * - `figureFind`: 図内検索で図に足す（強調する）原文の件数。一覧の件数とは別に持つ。
 * - `knowledgeBaseSearch`: ナレッジベース詳細の図内検索の結果を今の図に足す（add）か置き換える（replace）か。
 * - `activate`: ダブルクリックと Enter で隣接を展開する（expand）か詳細を開く（details）か。
 */
export interface WikiGraphSettings {
  resultPage: number;
  figureFind: number;
  knowledgeBaseSearch: "add" | "replace";
  activate: "expand" | "details";
}

export const WIKI_GRAPH_SETTINGS: Readonly<WikiGraphSettings> = {
  resultPage: DEFAULT_PAGE_SIZE,
  figureFind: 25,
  knowledgeBaseSearch: "add",
  activate: "expand",
};

export const WIKI_PAGE_SIZE_OPTIONS = PAGE_SIZE_OPTIONS;
