import { readFileSync } from "node:fs";

/** 「AI 活用」の 3 画面と、NL2SQL のほかの画面と共有する部品の置き場所（platform。#7519）。 */
export const SQL_SCREENS_ROOT = new URL("../../../platform/packages/system-settings/src/sql-screens/", import.meta.url);

/** 一部を platform へ分けたファイルのソース（`src/` の側と `sql-screens/` の側をつないだもの）。 */
export function readWithShared(own: string, shared = own.replace(/^features\/nl2sql\//u, "")): string {
  return [new URL(`../src/${own}`, import.meta.url), new URL(shared, SQL_SCREENS_ROOT)]
    .map((url) => readFileSync(url, "utf8"))
    .join("\n");
}
