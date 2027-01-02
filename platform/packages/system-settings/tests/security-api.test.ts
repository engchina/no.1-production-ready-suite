import { describe, expect, it } from "vitest";

import { createSecurityApis, type BaseCurrentUser, type PermissionRole, type SecurityUser } from "../src";

// #7779: 認証・ユーザー・ロール・API キー・監査ログ・質問テンプレートの API は 3 製品で 1 つ。
// 送る method・path・本文・If-Match を 1 か所で確かめる（守る決定: D-7231・D-7233・D-7273・D-7584）。

interface Role extends PermissionRole {
  target_ids: string[];
}

interface Sent {
  path: string;
  method: string;
  body?: unknown;
  ifMatch?: string;
  contentType?: string;
}

function setup(response: unknown = {}) {
  const calls: [string, RequestInit | undefined][] = [];
  const apis = createSecurityApis<BaseCurrentUser, Role>({
    request: async <T,>(path: string, init?: RequestInit) => {
      calls.push([path, init]);
      return response as T;
    },
    requestBlob: async (path) => {
      calls.push([path, undefined]);
      return new Blob(["csv"]);
    },
    roleLists: ["target_ids"],
  });
  return { ...apis, calls };
}

type Apis = ReturnType<typeof setup>;

function sent([path, init]: [string, RequestInit | undefined]): Sent {
  const headers = new Headers(init?.headers);
  const result: Sent = { path, method: init?.method ?? "GET" };
  if (init?.body instanceof FormData) result.body = init.body;
  else if (init?.body != null) result.body = JSON.parse(String(init.body));
  const ifMatch = headers.get("If-Match");
  const contentType = headers.get("Content-Type");
  if (ifMatch) result.ifMatch = ifMatch;
  if (contentType) result.contentType = contentType;
  return result;
}

const user: SecurityUser = {
  user_uuid: "user/1",
  login_user_id: "user01",
  display_name: "利用者 1",
  status: "ACTIVE",
  force_password_change: false,
  locked_until: null,
  version: 3,
  role_ids: ["role-1"],
  is_bootstrap_admin: false,
};
const role: Role = {
  role_id: "role/1",
  role_code: "ROLE_1",
  display_name: "ロール 1",
  description: "説明",
  is_built_in: false,
  archived: false,
  version: 7,
  permissions: ["menu.a"],
  target_ids: ["t1"],
};
const form = new FormData();
const JSON_TYPE = "application/json";
const USER = "/api/security/users/user%2F1";
const ROLE = "/api/security/roles/role%2F1";
const CREATED_KEY = { name: "キー 1", products: ["rag" as const], expires_in_days: null };

const OPERATIONS: [string, (apis: Apis) => Promise<unknown>, Sent][] = [
  ["me", (a) => a.securityApi.me(), { path: "/api/auth/me", method: "GET" }],
  [
    "login",
    (a) => a.securityApi.login("user01", "pw"),
    { path: "/api/auth/login", method: "POST", body: { login_user_id: "user01", password: "pw" }, contentType: JSON_TYPE },
  ],
  ["logout", (a) => a.securityApi.logout(), { path: "/api/auth/logout", method: "POST" }],
  [
    "changePassword",
    (a) => a.securityApi.changePassword("old", "new"),
    {
      path: "/api/auth/password/change",
      method: "POST",
      body: { current_password: "old", new_password: "new" },
      contentType: JSON_TYPE,
    },
  ],
  [
    "createUser",
    (a) => a.securityApi.createUser({ login_user_id: "user02", display_name: "利用者 2", role_ids: [] }),
    {
      path: "/api/security/users",
      method: "POST",
      body: { login_user_id: "user02", display_name: "利用者 2", role_ids: [] },
      contentType: JSON_TYPE,
    },
  ],
  [
    "updateUser",
    (a) => a.securityApi.updateUser(user),
    {
      path: USER,
      method: "PATCH",
      body: { version: 3, display_name: "利用者 1", status: "ACTIVE", role_ids: ["role-1"] },
      contentType: JSON_TYPE,
    },
  ],
  ["deleteUser", (a) => a.securityApi.deleteUser(user), { path: USER, method: "DELETE", ifMatch: '"3"' }],
  [
    "resetPassword（指定あり）",
    (a) => a.securityApi.resetPassword("user/1", "temp"),
    { path: `${USER}/reset-password`, method: "POST", body: { temporary_password: "temp" }, contentType: JSON_TYPE },
  ],
  [
    "resetPassword（空は null）",
    (a) => a.securityApi.resetPassword("user/1", ""),
    { path: `${USER}/reset-password`, method: "POST", body: { temporary_password: null }, contentType: JSON_TYPE },
  ],
  ["unlockUser", (a) => a.securityApi.unlockUser("user/1"), { path: `${USER}/unlock`, method: "POST" }],
  [
    "setUserEnabled（有効）",
    (a) => a.securityApi.setUserEnabled(user, true),
    { path: `${USER}/enable`, method: "POST", body: { version: 3 }, contentType: JSON_TYPE },
  ],
  [
    "setUserEnabled（無効）",
    (a) => a.securityApi.setUserEnabled(user, false),
    { path: `${USER}/disable`, method: "POST", body: { version: 3 }, contentType: JSON_TYPE },
  ],
  ["userImport.settings", (a) => a.securityApi.userImport.settings(), { path: "/api/security/users/import", method: "GET" }],
  [
    "userImport.preview",
    (a) => a.securityApi.userImport.preview(form),
    { path: "/api/security/users/import/preview", method: "POST", body: form },
  ],
  [
    "userImport.apply",
    (a) => a.securityApi.userImport.apply(form),
    { path: "/api/security/users/import", method: "POST", body: form },
  ],
  [
    "userImport.issuePasswords",
    (a) => a.securityApi.userImport.issuePasswords(["u1", "u2"]),
    {
      path: "/api/security/users/issue-passwords",
      method: "POST",
      body: { user_uuids: ["u1", "u2"] },
      contentType: JSON_TYPE,
    },
  ],
  [
    "createRole",
    (a) => a.securityApi.createRole({ role_code: "ROLE_2", display_name: "ロール 2", description: "" }),
    {
      path: "/api/security/roles",
      method: "POST",
      body: { role_code: "ROLE_2", display_name: "ロール 2", description: "" },
      contentType: JSON_TYPE,
    },
  ],
  [
    "updateRole（権限と対象は送らない。#206）",
    (a) => a.securityApi.updateRole(role),
    {
      path: ROLE,
      method: "PATCH",
      body: { version: 7, display_name: "ロール 1", description: "説明" },
      contentType: JSON_TYPE,
    },
  ],
  [
    "archiveRole",
    (a) => a.securityApi.archiveRole(role),
    { path: `${ROLE}/archive`, method: "POST", body: { version: 7 }, contentType: JSON_TYPE },
  ],
  [
    "restoreRole",
    (a) => a.securityApi.restoreRole(role),
    { path: `${ROLE}/restore`, method: "POST", body: { version: 7 }, contentType: JSON_TYPE },
  ],
  ["deleteRole", (a) => a.securityApi.deleteRole(role), { path: ROLE, method: "DELETE", ifMatch: '"7"' }],
  ["permissions", (a) => a.securityApi.permissions(), { path: "/api/security/permissions", method: "GET" }],
  ["自分の API キーの一覧", (a) => a.myApiKeysApi.list(), { path: "/api/account/api-keys", method: "GET" }],
  [
    "自分の API キーの発行",
    (a) => a.myApiKeysApi.create(CREATED_KEY),
    { path: "/api/account/api-keys", method: "POST", body: CREATED_KEY, contentType: JSON_TYPE },
  ],
  ["自分の API キーの失効", (a) => a.myApiKeysApi.revoke("k/1"), { path: "/api/account/api-keys/k%2F1", method: "DELETE" }],
  ["全員の API キーの一覧", (a) => a.apiKeysAdminApi.list(), { path: "/api/security/api-keys", method: "GET" }],
  ["全員の API キーの失効", (a) => a.apiKeysAdminApi.revoke("k/1"), { path: "/api/security/api-keys/k%2F1", method: "DELETE" }],
  ["監査ログの一覧", (a) => a.auditLogApi.list("/api/audit-logs?limit=1", {}), { path: "/api/audit-logs?limit=1", method: "GET" }],
  ["監査ログの詳細", (a) => a.auditLogApi.get("/api/audit-logs/l1", {}), { path: "/api/audit-logs/l1", method: "GET" }],
  ["監査ログの CSV", (a) => a.auditLogApi.exportCsv("/api/audit-logs/export.csv"), { path: "/api/audit-logs/export.csv", method: "GET" }],
  [
    "画面を開いた記録",
    (a) => a.recordPageView("menu.a"),
    { path: "/api/audit-logs/page-views", method: "POST", body: { permission: "menu.a" }, contentType: JSON_TYPE },
  ],
  ["質問テンプレートの取得", (a) => a.questionTemplatesApi.get("/api/question-templates", {}), { path: "/api/question-templates", method: "GET" }],
  [
    "質問テンプレートの作成",
    (a) => a.questionTemplatesApi.create("/api/question-templates", { name: "n" }),
    { path: "/api/question-templates", method: "POST", body: { name: "n" }, contentType: JSON_TYPE },
  ],
  [
    "質問テンプレートの更新",
    (a) => a.questionTemplatesApi.update("/api/question-templates/q1", { name: "n", version: 2 }),
    { path: "/api/question-templates/q1", method: "PATCH", body: { name: "n", version: 2 }, contentType: JSON_TYPE },
  ],
  [
    "質問テンプレートの削除",
    (a) => a.questionTemplatesApi.remove("/api/question-templates/q1", 5),
    { path: "/api/question-templates/q1", method: "DELETE", ifMatch: '"5"' },
  ],
  [
    "質問テンプレートの書き出し",
    (a) => a.questionTemplatesApi.download("/api/question-templates/q1/file"),
    { path: "/api/question-templates/q1/file", method: "GET" },
  ],
];

describe("createSecurityApis", () => {
  it.each(OPERATIONS)("%s", async (_name, call, expected) => {
    const apis = setup();
    await call(apis);
    expect(apis.calls.map(sent)).toEqual([expected]);
  });

  it("取得は signal を渡す", async () => {
    const apis = setup([]);
    const { signal } = new AbortController();
    await apis.securityApi.me({ signal });
    await apis.securityApi.users({ signal });
    await apis.securityApi.roles(true, { signal });
    await apis.securityApi.permissions({ signal });
    await apis.securityApi.userImport.settings({ signal });
    await apis.auditLogApi.list("/api/audit-logs", { signal });
    await apis.questionTemplatesApi.get("/api/question-templates", { signal });
    expect(apis.calls.map(([path]) => path)).toEqual([
      "/api/auth/me",
      "/api/security/users",
      "/api/security/roles?include_archived=true",
      "/api/security/permissions",
      "/api/security/users/import",
      "/api/audit-logs",
      "/api/question-templates",
    ]);
    for (const [, init] of apis.calls) expect(init?.signal).toBe(signal);
  });

  it("ロールの一覧・更新の応答は、欠けた配列を補い、ほかの項目は変えない", async () => {
    const { permissions: _permissions, target_ids: _targets, ...partial } = role;
    const filled = { ...partial, permissions: [], target_ids: [] };
    expect(await setup([partial, role]).securityApi.roles()).toEqual([filled, role]);
    const apis = setup(partial);
    expect(await apis.securityApi.createRole(role)).toEqual(filled);
    expect(await apis.securityApi.updateRole(role)).toEqual(filled);
    expect(await apis.securityApi.archiveRole(role)).toEqual(filled);
    expect(await apis.securityApi.restoreRole(role)).toEqual(filled);
  });

  it("失敗は製品の通信の関数が投げたものをそのまま渡す", async () => {
    const conflict = Object.assign(new Error("競合"), { status: 409, errorCode: "SECURITY_VERSION_CONFLICT" });
    const { securityApi } = createSecurityApis<BaseCurrentUser, Role>({
      request: () => Promise.reject(conflict),
      requestBlob: () => Promise.reject(conflict),
      roleLists: ["target_ids"],
    });
    await expect(securityApi.updateRole(role)).rejects.toBe(conflict);
    await expect(securityApi.deleteUser(user)).rejects.toBe(conflict);
  });
});
