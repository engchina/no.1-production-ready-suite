import assert from "node:assert/strict";
import test, { afterEach } from "node:test";

import { createSecurityApis, CSRF_COOKIE_NAME } from "@production-ready/system-settings";
import { ApiError, request } from "../src/lib/api";
import type { CurrentUser, SecurityRole, SecurityUser } from "../src/features/security/types";

// #7779: 共通の API（platform の createSecurityApis）を NL2SQL の通信の関数で送ったときの、送る形と失敗の届き方。
const { securityApi } = createSecurityApis<CurrentUser, SecurityRole>({
  request,
  requestBlob: () => Promise.reject(new Error("unused")),
  roleLists: ["allowed_profile_ids", "data_entitlements"],
});

const user = { user_uuid: "u1", version: 3 } as SecurityUser;
const role = { role_id: "r1", version: 7, display_name: "ロール", description: "" } as SecurityRole;

const originals = { fetch: globalThis.fetch, window: globalThis.window, document: globalThis.document };
afterEach(() => {
  Object.assign(globalThis, originals);
});

/** 応答を 1 つに決め、送った要求と、画面へ出した認証のイベントを集める。 */
function stub(status: number, payload: Record<string, unknown>) {
  const sent: { path: string; method: string; headers: Headers; init: RequestInit }[] = [];
  const events: string[] = [];
  Object.assign(globalThis, {
    document: { cookie: `${CSRF_COOKIE_NAME}=token-1` },
    window: { dispatchEvent: (event: Event) => events.push(event.type) },
    fetch: async (path: string, init: RequestInit = {}) => {
      sent.push({ path, method: init.method ?? "GET", headers: new Headers(init.headers), init });
      return new Response(JSON.stringify({ data: null, error_messages: [], warning_messages: [], ...payload }), {
        status,
        headers: { "Content-Type": "application/json", "X-Request-ID": "request-1" },
      });
    },
  });
  return { sent, events };
}

async function failure(call: Promise<unknown>): Promise<ApiError> {
  const cause = await call.then(() => undefined, (error: unknown) => error);
  // 認証の通知は応答の本文を読んでから出る。
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(cause instanceof ApiError);
  return cause;
}

test("更新は CSRF と JSON の header を付け、本文の無い POST でも Content-Type を送る", async () => {
  const { sent } = stub(200, { data: {} });
  await securityApi.unlockUser("u1");
  await securityApi.updateRole(role);
  await securityApi.deleteUser(user);
  await securityApi.userImport.preview(new FormData());
  await securityApi.me();

  assert.deepEqual(
    sent.map(({ path, method, headers }) => [
      method,
      path,
      headers.get("Accept"),
      headers.get("Content-Type"),
      headers.get("X-CSRF-Token"),
      headers.get("If-Match"),
    ]),
    [
      ["POST", "/api/security/users/u1/unlock", "application/json", "application/json", "token-1", null],
      ["PATCH", "/api/security/roles/r1", "application/json", "application/json", "token-1", null],
      ["DELETE", "/api/security/users/u1", "application/json", null, "token-1", '"3"'],
      // multipart の境界はブラウザーが付ける。
      ["POST", "/api/security/users/import/preview", "application/json", null, "token-1", null],
      ["GET", "/api/auth/me", "application/json", null, null, null],
    ],
  );
  assert.ok(sent.every(({ init }) => init.credentials === "include"));
});

test("取得の中止は signal のまま届く", async () => {
  const { sent } = stub(200, { data: [] });
  const { signal } = new AbortController();
  await securityApi.users({ signal });
  assert.equal(sent[0]?.init.signal, signal);
});

test("401 はログインへ戻すイベントを出し、ApiError を投げる", async () => {
  const { events } = stub(401, { error_messages: ["ログインが必要です。"], error_code: "SECURITY_LOGIN_REQUIRED" });
  const error = await failure(securityApi.me());
  assert.equal(error.status, 401);
  assert.deepEqual(error.baseMessages, ["ログインが必要です。"]);
  assert.equal(error.requestId, "request-1");
  assert.deepEqual(events, ["app-auth-unauthorized"]);
});

test("403 は経路の権限拒否だけ画面を移し、付与の制限は画面に理由を渡す", async () => {
  const route = stub(403, { error_messages: ["権限がありません。"], error_code: "SECURITY_ROUTE_FORBIDDEN" });
  assert.equal((await failure(securityApi.users())).status, 403);
  assert.deepEqual(route.events, ["app-auth-forbidden"]);

  const grant = stub(403, { error_messages: ["付けられない権限です。"], error_code: "SECURITY_PERMISSION_DENIED" });
  const error = await failure(securityApi.updateUser(user));
  assert.equal(error.errorCode, "SECURITY_PERMISSION_DENIED");
  assert.deepEqual(grant.events, []);
});

for (const status of [409, 412]) {
  test(`${status} の競合は problem・errorCode・fieldErrors を画面へ渡す`, async () => {
    const fieldError = { pointer: "/login_user_id", code: "conflict", message: "既に使われています。" };
    const problem = {
      type: "urn:nl2sql:problem:conflict",
      title: "保存できません",
      status,
      detail: "ほかの利用者が更新しました。",
      code: "SECURITY_CONFLICT",
      request_id: "request-2",
      retryable: false,
      field_errors: [fieldError],
    };
    const { events } = stub(status, { error_messages: [problem.detail], error_code: problem.code, problem });
    const error = await failure(securityApi.deleteRole(role));
    assert.equal(error.status, status);
    assert.deepEqual(error.problem, problem);
    assert.equal(error.requestId, "request-2");
    // 画面の describeSecurityApiError が読む 3 つ。
    assert.equal(error.message, problem.detail);
    assert.equal(error.errorCode, "SECURITY_CONFLICT");
    assert.deepEqual(error.fieldErrors, [fieldError]);
    assert.deepEqual(events, []);
  });
}
