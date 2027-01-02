import { presentApiError } from "@production-ready/ui";
import { describe, expect, it } from "vitest";

import { ApiError as AgentApiError } from "../src/agent-chat/api";
import { ApiError as RagApiError } from "../src/rag-screens/lib/api";
import { ApiError as SqlApiError } from "../src/sql-screens/lib/api";

const EXPIRED = "ログインの期限が切れたため、完了できませんでした。もう一度お試しください。";

const products = {
  RAG: (status: number, message: string, errorCode: string) =>
    new RagApiError(status, [message], { errorCode, requestId: "req-1" }),
  Agent: (status: number, message: string, errorCode: string) =>
    new AgentApiError(status, [message], { errorCode, requestId: "req-1" }),
  NL2SQL: (status: number, message: string, errorCode: string) =>
    new SqlApiError(status, [message], errorCode, undefined, undefined, "req-1"),
};

describe.each(Object.entries(products))("%s の期限切れの 401 の文（#7944）", (_name, create) => {
  it("ログインし直した後の画面に残っても通じる文にする", () => {
    for (const message of ["ログインしてください。", "セッションの有効期限が切れました。再度ログインしてください。"]) {
      const error = create(401, message, "SECURITY_AUTHENTICATION_REQUIRED");
      expect(error.message).toBe(EXPIRED);
      expect(error.messages).toEqual([EXPIRED]);
      expect(presentApiError(error, "既定の文").summary).toBe(EXPIRED);
    }
  });

  it.each([
    [401, "ログインユーザー ID またはパスワードを確認してください。", "SECURITY_LOGIN_FAILED"],
    [429, "ログインの試行が多すぎます。しばらく待ってから、もう一度お試しください。", "SECURITY_RATE_LIMITED"],
    [400, "現在のパスワードを確認してください。", "SECURITY_REQUEST_INVALID"],
    [401, "API キーが無効です。", "SECURITY_API_KEY_INVALID"],
  ])("ほかの失敗の文は変えない（%i %s）", (status, message, code) => {
    expect(presentApiError(create(status, message, code), "既定の文").summary).toBe(message);
  });
});
