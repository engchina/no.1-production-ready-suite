import { productPath } from "../../agent-chat/base-path";

/** RAG の API の path（`/api/...`）に基点を付ける。RAG で開いているときはその基点、ほかの製品では `/rag/`。 */
export function appPath(path: string): string {
  return productPath("rag", path);
}
