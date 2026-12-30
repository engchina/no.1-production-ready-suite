/**
 * CSV からのユーザーの取り込みと一時パスワードの一括発行の API の代わり（3 製品の e2e が共通で使う。#7233）。
 * 値はすべて合成。`@playwright/test` は import しない（`layout-checks.ts` と同じ理由）。
 */
interface MockRoute {
  request(): { url(): string; method(): string; postData(): string | null; postDataJSON(): unknown };
  fulfill(response: { json: unknown }): Promise<void>;
}
interface MockPage {
  route(url: string, handler: (route: MockRoute) => Promise<void>): Promise<unknown>;
}

export const USER_IMPORT_ROLE = {
  role_id: "role-general",
  role_code: "GENERAL",
  display_name: "一般利用",
  description: "",
  is_built_in: false,
  archived: false,
  version: 1,
  permissions: [],
};

const DEPARTMENTS = ["部門 A", "部門 B", "部門 C"];

function person(index: number, issued: boolean) {
  return {
    user_uuid: `user-${index}`,
    login_user_id: `S${String(index).padStart(5, "0")}`,
    display_name: `利用者 ${String(index).padStart(4, "0")}`,
    status: "ACTIVE",
    role_ids: [USER_IMPORT_ROLE.role_id],
    role_codes: [USER_IMPORT_ROLE.role_code],
    assigned_roles: [USER_IMPORT_ROLE],
    force_password_change: true,
    locked_until: null,
    last_login_at: null,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    version: 1,
    is_bootstrap_admin: false,
    department: DEPARTMENTS[index % DEPARTMENTS.length],
    group_name: `グループ ${(index % 4) + 1}`,
    registration_source: "CSV",
    password_issued: issued,
    delete_scheduled_at: null as string | null,
  };
}

function change(kind: "add" | "update" | "disable", index: number) {
  const { login_user_id, display_name, department, group_name } = person(index, false);
  const update = kind === "update";
  return {
    kind,
    login_user_id,
    display_name,
    department,
    group_name,
    previous_display_name: kind === "add" ? "" : display_name,
    previous_department: kind === "add" ? "" : update ? "部門 Z" : department,
    previous_group_name: kind === "add" ? "" : group_name,
  };
}

const range = (from: number, to: number) => Array.from({ length: to - from }, (_, index) => from + index);

/**
 * `invalid` を名前に含むファイルは誤りの一覧、ほかは 1,500 人のうち 200 人の無効化を含む変更を返す。
 * 反映した後の一覧は 1,500 人（うち 1 人は無効で自動削除の予定）。
 */
export async function mockUserImport(page: MockPage) {
  const received = { applied: [] as string[], issued: [] as string[][] };
  let users: ReturnType<typeof person>[] = range(0, 3).map((index) => person(index, true));
  await page.route("**/api/security/roles**", (route) =>
    route.fulfill({ json: { data: [USER_IMPORT_ROLE], error_messages: [], warning_messages: [] } }),
  );
  await page.route("**/api/security/users**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const json = (data: unknown) => route.fulfill({ json: { data, error_messages: [], warning_messages: [] } });
    if (pathname.endsWith("/import/preview")) {
      const invalid = request.postData()?.includes("invalid");
      await json({
        problems: invalid
          ? [
              { line: 3, column: "職員番号", message: "2 行目と同じ職員番号です。" },
              { line: 8, column: "氏名", message: "氏名が空です。" },
            ]
          : [],
        changes: invalid
          ? []
          : [
              ...range(3, 1303).map((index) => change("add", index)),
              ...range(0, 2).map((index) => change("update", index)),
              ...range(1303, 1503).map((index) => change("disable", index)),
            ],
        unchanged: invalid ? 0 : 1,
        active_imported: invalid ? 0 : 203,
        confirmation_required: !invalid,
        digest: invalid ? "" : "synthetic-digest",
      });
    } else if (pathname.endsWith("/import") && request.method() === "POST") {
      received.applied.push(request.postData() ?? "");
      users = range(0, 1500).map((index) => person(index, index < 3));
      users[1] = { ...users[1], status: "DISABLED", delete_scheduled_at: "2027-01-20T00:00:00Z" };
      await json({ added: 1300, updated: 2, disabled: 200, enabled: 0 });
    } else if (pathname.endsWith("/import")) {
      await json({
        columns: ["職員番号", "氏名", "所属部門", "所属グループ"],
        confirmation: "ADMIN_EXECUTE",
        disable_confirm_percent: 10,
        delete_after_days: 30,
      });
    } else if (pathname.endsWith("/issue-passwords")) {
      const { user_uuids: ids } = request.postDataJSON() as { user_uuids: string[] };
      received.issued.push(ids);
      users = users.map((user) => (ids.includes(user.user_uuid) ? { ...user, password_issued: true } : user));
      await json({
        issued: users
          .filter((user) => ids.includes(user.user_uuid))
          .map((user) => ({ ...user, temporary_password: `Synthetic-${user.login_user_id}` })),
      });
    } else {
      await json(users);
    }
  });
  return received;
}
