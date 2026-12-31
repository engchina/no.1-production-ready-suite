import { stripBasePath } from "@production-ready/ui";

import { productPath } from "../../agent-chat/base-path";

/** NL2SQL の API の path（`/api/...`）に基点を付ける。NL2SQL で開いているときはその基点、ほかの製品では `/nl2sql/`。 */
export function appPath(path: string): string {
  return productPath("nl2sql", path);
}

/** `appPath` の逆。前置き付きの path を `/api/...` に戻す。 */
export function stripAppPath(path: string): string {
  return stripBasePath(path, appPath("/"));
}
