/** 製品の通信の関数（Cookie・CSRF・失敗の形式を持つ）。共通の API を作る関数（`create…Api`）が受け取る。 */
export type ApiRequest = <T>(path: string, init?: RequestInit) => Promise<T>;

/** JSON の本文を送る要求（本文が無ければ `Content-Type` を付けない）。 */
export function jsonRequest(
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  body?: unknown,
  headers?: Record<string, string>,
): RequestInit {
  return body === undefined
    ? { method, headers }
    : { method, headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) };
}

/** 版を `If-Match` で送る削除（古い版なら backend が断る）。 */
export function deleteRequest(version: number): RequestInit {
  return jsonRequest("DELETE", undefined, { "If-Match": `"${version}"` });
}
