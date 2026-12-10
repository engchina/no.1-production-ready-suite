import { apiErrorMessage } from "@production-ready/ui";

import { ApiError } from "@/lib/api";

/**
 * 操作の失敗の面で、失敗した操作の文（要約）の次の行に出す理由（#6212）。
 *
 * API が返した利用者向けの文（timeout・通信断は「何が起きたか + 次の操作」の文）を返す。理由の無い応答（既定の
 * 「API エラー (状態コード)」）・組み込みの例外（英語の文）・要約と同じ文は返さない（状態コードなどは「詳細」に出る）。
 */
export function operationErrorReason(error: unknown, operation: string): string | undefined {
  if (error instanceof ApiError && error.isFallbackMessage) return undefined;
  const reason = (error instanceof ApiError ? error.messages.join(" ") : apiErrorMessage(error, "")).trim();
  return reason && reason !== operation ? reason : undefined;
}

/**
 * 1 つの文しか出せない所（`FormStatus`）向けの、操作の失敗の文。失敗した操作の文を先頭に、理由があれば続ける
 * （文書詳細の「〈工程〉を開始できませんでした。〈理由〉」と同じ形）。
 */
export function operationErrorMessage(error: unknown, operation: string): string {
  return [operation, operationErrorReason(error, operation)].filter(Boolean).join(" ");
}
