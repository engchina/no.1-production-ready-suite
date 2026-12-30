// @vitest-environment happy-dom
import { ConfirmProvider } from "@production-ready/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  UserManagementPage,
  type SecurityRole,
  type SecurityUser,
  type UserImportApi,
  type UserImportPreview,
  type UserManagementApi,
} from "../src";
import { csvBlob } from "../src/lists/csv";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROLE: SecurityRole = {
  role_id: "role-1",
  role_code: "GENERAL",
  display_name: "一般利用",
  description: "",
  is_built_in: false,
  archived: false,
  version: 1,
};

function user(index: number, overrides: Partial<SecurityUser> = {}): SecurityUser {
  return {
    user_uuid: `u-${index}`,
    login_user_id: String(index).padStart(6, "0"),
    display_name: `利用者 ${index}`,
    status: "ACTIVE",
    role_ids: ["role-1"],
    force_password_change: true,
    locked_until: null,
    version: 1,
    is_bootstrap_admin: false,
    department: "部門 A",
    group_name: "グループ 1",
    registration_source: "CSV",
    password_issued: false,
    ...overrides,
  } as SecurityUser;
}

const PREVIEW: UserImportPreview = {
  problems: [],
  changes: [
    {
      kind: "update",
      login_user_id: "000001",
      display_name: "利用者 1",
      department: "部門 B",
      group_name: "",
      previous_display_name: "利用者 1",
      previous_department: "部門 A",
      previous_group_name: "グループ 1",
    },
    {
      kind: "disable",
      login_user_id: "000002",
      display_name: "利用者 2",
      department: "部門 A",
      group_name: "",
      previous_display_name: "利用者 2",
      previous_department: "部門 A",
      previous_group_name: "",
    },
  ],
  unchanged: 3,
  active_imported: 5,
  confirmation_required: true,
  digest: "digest-1",
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  window.sessionStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

async function flush() {
  for (let i = 0; i < 10; i += 1) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

const never = () => Promise.reject(new Error("呼ばない"));

async function open(target: string | null, userImport: Partial<UserImportApi>, users: SecurityUser[] = [user(1)]) {
  // 読み直しに時間がかかる間も、画面の状態（発行した一時パスワード）を失わないことを確かめる。
  const list = vi.fn(() => new Promise<SecurityUser[]>((resolve) => setTimeout(() => resolve(users), 5)));
  const api: UserManagementApi = {
    users: list,
    roles: () => Promise.resolve([ROLE]),
    createUser: never,
    updateUser: never,
    deleteUser: never,
    resetPassword: never,
    unlockUser: never,
    setUserEnabled: never,
    userImport: {
      settings: () =>
        Promise.resolve({
          columns: ["職員番号", "氏名"],
          confirmation: "ADMIN_EXECUTE",
          disable_confirm_percent: 10,
          delete_after_days: 30,
        }),
      preview: never,
      apply: never,
      issuePasswords: never,
      ...userImport,
    },
  };
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[target ? `/?user=${target}` : "/"]}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <ConfirmProvider>
            <UserManagementPage api={api} canManage />
          </ConfirmProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    ),
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  await flush();
  return { list };
}

const byId = <T extends HTMLElement = HTMLElement>(testId: string) =>
  document.querySelector<T>(`[data-testid="${testId}"]`);

async function click(element: HTMLElement | null | undefined) {
  if (!element) throw new Error("押す対象が無い");
  await act(async () => element.click());
  await flush();
}

async function chooseFileAndRole() {
  const input = host.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("ファイルの欄が無い");
  Object.defineProperty(input, "files", { value: [new File(["x"], "users.csv", { type: "text/csv" })] });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  await click(host.querySelector<HTMLElement>('input[type="radio"]'));
}

async function type(element: HTMLInputElement | null, value: string) {
  if (!element) throw new Error("欄が無い");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("CSV からの取り込み（#7233）", () => {
  it("ファイルとロールを選ぶまで確認を送らず、欄にエラーを出す", async () => {
    const preview = vi.fn(never);
    await open("import", { preview });
    await click(byId("user-import-check"));
    expect(preview).not.toHaveBeenCalled();
    expect(host.textContent).toContain("CSV を選択してください。");
    expect(host.textContent).toContain("職員番号・氏名");
  });

  it("誤りがあれば行と理由を出し、取り込むボタンを出さない", async () => {
    await open("import", {
      preview: () =>
        Promise.resolve({
          ...PREVIEW,
          changes: [],
          problems: [{ line: 3, column: "職員番号", message: "2 行目と同じ職員番号です。" }],
          digest: "",
        }),
    });
    await chooseFileAndRole();
    await click(byId("user-import-check"));
    expect(byId("user-import-result")?.textContent).toContain("2 行目と同じ職員番号です。");
    expect(byId("user-import-apply")).toBeNull();
  });

  it("多くの無効化は確認の語を入れるまで取り込めず、確認した内容の印を添えて送る", async () => {
    const apply = vi.fn((_form: FormData) => Promise.resolve({ added: 0, updated: 1, disabled: 1, enabled: 0 }));
    const { list } = await open("import", { preview: () => Promise.resolve(PREVIEW), apply });
    await chooseFileAndRole();
    await click(byId("user-import-check"));
    expect(byId("user-import-result")?.textContent).toContain("変更前: 部門 A / グループ 1");
    expect(document.activeElement).toBe(byId("user-import-result"));
    expect(byId<HTMLButtonElement>("user-import-apply")?.disabled).toBe(true);
    await type(host.querySelector("#user-import-confirmation"), "ADMIN_EXECUTE");
    await click(byId("user-import-apply"));
    const form = apply.mock.calls[0]?.[0];
    expect([form?.get("role_id"), form?.get("digest"), form?.get("confirmation")]).toEqual([
      "role-1",
      "digest-1",
      "ADMIN_EXECUTE",
    ]);
    expect(list).toHaveBeenCalledTimes(2);
    expect(byId("security-users-list")).not.toBeNull();
  });

  it("ファイルかロールを変えたら、前の確認の結果を使わせない", async () => {
    await open("import", { preview: () => Promise.resolve(PREVIEW) });
    await chooseFileAndRole();
    await click(byId("user-import-check"));
    expect(byId("user-import-apply")).not.toBeNull();
    const input = host.querySelector<HTMLInputElement>('input[type="file"]');
    await act(async () => input?.dispatchEvent(new Event("change", { bubbles: true })));
    expect(byId("user-import-apply")).toBeNull();
  });
});

const selectPageAndIssue = async () => {
  await click(document.querySelector<HTMLElement>('input[aria-label="このページをすべて選択"]'));
  // 実際のブラウザと同じく、押したボタンにフォーカスを置く。
  byId("password-issue-submit")?.focus();
  await click(byId("password-issue-submit"));
  await click(document.querySelector<HTMLElement>('[role="alertdialog"] button:last-of-type, [role="dialog"] button:last-of-type'));
};

describe("一時パスワードの一括発行（#7233）", () => {
  const issuedRow = (userUuid: string) => ({
    user_uuid: userUuid,
    login_user_id: userUuid,
    display_name: "=1+1",
    department: "部門 A",
    group_name: "",
    temporary_password: `Pw-${userUuid}`,
  });

  it("50 人ずつ送り、途中で失敗しても発行した分を 1 回だけダウンロードできる", async () => {
    const calls: string[][] = [];
    const users = Array.from({ length: 60 }, (_, index) => user(index));
    users.push(user(100, { force_password_change: false, password_issued: true }), user(101, { status: "DISABLED" }), user(102, { is_bootstrap_admin: true }));
    await open(
      null,
      {
        issuePasswords: (ids) => {
          calls.push(ids);
          return calls.length === 1
            ? Promise.resolve({ issued: ids.map(issuedRow) })
            : Promise.reject(new Error("接続が切れました。"));
        },
      },
      users,
    );
    const blobs: Blob[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      blobs.push(blob as Blob);
      return "blob:synthetic";
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    await selectPageAndIssue();
    expect(calls.map((ids) => ids.length)).toEqual([50, 10]);
    expect(byId("password-issue-error")?.textContent).toContain("10 人に発行できませんでした。");
    expect(byId("password-issue-result")?.textContent).toContain("50 人に発行しました");
    // パスワードは画面に出さない。
    expect(host.textContent).not.toContain("Pw-u-1");
    // 自分のパスワードに変えた人・無効な人・初期管理者は選べない。
    expect([...document.querySelectorAll<HTMLInputElement>("tbody input[type=checkbox]:disabled")]).toHaveLength(3);
    // 続きを発行できるので、フォーカスはボタンのまま。
    expect(document.activeElement).toBe(byId("password-issue-submit"));

    // ダウンロードする前にほかの画面を開こうとすると止める。
    await click(document.querySelector('[data-testid="security-users-actions"] button:last-of-type'));
    expect(document.body.textContent).toContain("一覧をダウンロードせずに移動しますか");
    await click([...document.querySelectorAll("button")].find((button) => button.textContent === "キャンセル") ?? null);
    expect(byId("password-issue-result")).not.toBeNull();

    await click(byId("password-issue-download"));
    const text = await blobs[0]?.text();
    expect(text).toContain('"u-1","\'=1+1","部門 A","","Pw-u-1"');
    expect(byId("password-issue-result")).toBeNull();
    expect(document.activeElement).toBe(byId("password-issue-bar"));
  });

  it("発行し直しの応答を失ったら、使えなくなった前のパスワードを一覧に残さない", async () => {
    let calls = 0;
    await open(
      null,
      {
        issuePasswords: (ids) => {
          calls += 1;
          return calls === 1
            ? Promise.resolve({ issued: ids.map(issuedRow) })
            : Promise.reject(new Error("接続が切れました。"));
        },
      },
      [user(1)],
    );
    await selectPageAndIssue();
    expect(byId("password-issue-result")).not.toBeNull();
    // 全員に発行してボタンが消えたら、次の操作へフォーカスを移す。
    expect(document.activeElement).toBe(byId("password-issue-download"));
    await selectPageAndIssue();
    expect(calls).toBe(2);
    expect(byId("password-issue-error")).not.toBeNull();
    expect(byId("password-issue-result")).toBeNull();
  });

  it("発行しなかった人数の警告は、選べる人が居なくなっても残す", async () => {
    const users = [user(1)];
    await open(
      null,
      {
        issuePasswords: () => {
          users.splice(0, 1, user(1, { force_password_change: false }));
          return Promise.resolve({ issued: [] });
        },
      },
      users,
    );
    await selectPageAndIssue();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(host.textContent).toContain("1 人は、状態が変わったか管理する権限がないため、発行しませんでした。");
    expect(byId("password-issue-bar")?.textContent).toBe("");
  });

  it("処理中に利用者がほかへ移したフォーカスは、終わっても動かさない", async () => {
    let finish = () => {};
    await open(null, {
      issuePasswords: (ids) =>
        new Promise((resolve) => {
          finish = () => resolve({ issued: ids.map(issuedRow) });
        }),
    });
    await selectPageAndIssue();
    // 画面の外側（サイドバーなど）の要素。
    const outside = host.appendChild(document.createElement("button"));
    outside.focus();
    expect(document.activeElement).toBe(outside);
    finish();
    await flush();
    expect(byId("password-issue-result")).not.toBeNull();
    expect(document.activeElement).toBe(outside);
  });

  it("画面が外れたら、受け取れない人へ発行を続けない", async () => {
    const calls: string[][] = [];
    let finish = () => {};
    await open(
      null,
      {
        issuePasswords: (ids) => {
          calls.push(ids);
          return new Promise((resolve) => {
            finish = () => resolve({ issued: ids.map(issuedRow) });
          });
        },
      },
      Array.from({ length: 60 }, (_, index) => user(index)),
    );
    await selectPageAndIssue();
    expect(calls).toHaveLength(1);
    act(() => root.unmount());
    root = createRoot(host);
    finish();
    await flush();
    expect(calls.map((ids) => ids.length)).toEqual([50]);
  });
});

it("CSV は BOM つきで、数式として読まれる値と引用符を無害にし、番号の先頭の 0 を残す", async () => {
  const bytes = new Uint8Array(await csvBlob([['=A1', 'a"b', "000123"]]).arrayBuffer());
  expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  expect(new TextDecoder().decode(bytes)).toBe('"\'=A1","a""b","=""000123"""\r\n');
});
