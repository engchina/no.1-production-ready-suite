// @vitest-environment happy-dom
import { ConfirmProvider } from "@production-ready/ui";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { UserManagementPage, type SecurityRole, type SecurityUser, type UserManagementApi } from "../src";

// #6215: ユーザーへの操作（有効化・無効化・ロック解除・パスワードのリセット・削除）の失敗は、1 つの汎用の文ではなく
// 失敗した操作の文を見出しにして、ページの先頭ではなく起点の近く（一覧は表の直上、エディタは操作のあるカード）に出す。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const never = () => new Promise<never>(() => undefined);

const ROLE: SecurityRole = {
  role_id: "role-1",
  role_code: "ANALYST",
  display_name: "分析者",
  description: "",
  is_built_in: false,
  archived: false,
  version: 1,
};

function user(overrides: Partial<SecurityUser>): SecurityUser {
  return {
    user_uuid: "u-active",
    login_user_id: "active.user",
    display_name: "利用者 一郎",
    status: "ACTIVE",
    force_password_change: false,
    locked_until: null,
    version: 1,
    role_ids: ["role-1"],
    is_bootstrap_admin: false,
    ...overrides,
  };
}

const USERS = [
  user({}),
  user({ user_uuid: "u-disabled", login_user_id: "disabled.user", display_name: "利用者 二郎", status: "DISABLED" }),
  user({ user_uuid: "u-locked", login_user_id: "locked.user", display_name: "利用者 三郎", locked_until: "2026-12-31T00:00:00Z" }),
];

function apiWith(overrides: Partial<UserManagementApi>): UserManagementApi {
  return {
    users: () => Promise.resolve(USERS),
    roles: () => Promise.resolve([ROLE]),
    createUser: never,
    updateUser: never,
    deleteUser: never,
    resetPassword: never,
    unlockUser: never,
    setUserEnabled: never,
    ...overrides,
  };
}

async function render(node: ReactNode) {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <ConfirmProvider>{node}</ConfirmProvider>
      </MemoryRouter>,
    );
  });
  await act(async () => undefined);
}

function buttons(text: string, scope: ParentNode = document.body) {
  return Array.from(scope.querySelectorAll<HTMLElement>("button, [role='menuitem']")).filter(
    (element) => element.textContent?.trim() === text,
  );
}

async function click(element: HTMLElement | undefined) {
  if (!element) throw new Error("押す対象が無い");
  await act(async () => {
    element.click();
  });
  await act(async () => undefined);
}

async function runRowAction(userUuid: string, action: string, confirmLabel?: string) {
  await click(host.querySelector<HTMLElement>(`[data-testid="security-users-row-actions-${userUuid}-trigger"]`) ?? undefined);
  await click(buttons(action)[0]);
  if (confirmLabel) await click(buttons(confirmLabel).at(-1));
}

function failure() {
  return host.querySelector<HTMLElement>('[data-testid="security-users-action-error"]');
}

/** 失敗の面の、閉じた「詳細」を除いた文（見出し + 本文）。 */
function visibleText(element: HTMLElement | null | undefined): string {
  const clone = element?.cloneNode(true) as HTMLElement | undefined;
  clone?.querySelectorAll("details").forEach((details) => details.remove());
  return clone?.textContent ?? "";
}

describe("ユーザーへの操作の失敗の場所と文（#6215）", () => {
  it("一覧の行の操作の失敗は、操作ごとの文を見出しにして表の直上に出し、最後に失敗した操作だけを残す", async () => {
    const reject = (message: string) => () => Promise.reject(new Error(message));
    await render(
      <UserManagementPage
        api={apiWith({
          setUserEnabled: (_user, enabled) =>
            Promise.reject(new Error(enabled ? "有効化の条件を満たしていません。" : "最後の管理者は無効化できません。")),
          unlockUser: reject("ロックの状態が変わっています。"),
          resetPassword: reject("再発行の上限に達しました。"),
          deleteUser: reject("保護対象のユーザーです。"),
        })}
        canManage
      />,
    );

    await runRowAction("u-active", "無効化", "実行");
    expect(failure()?.querySelector('[role="alert"]')?.textContent).toBe(
      "ユーザーを無効化できませんでした。最後の管理者は無効化できません。",
    );
    // 一覧の区画の中の、ツールバーの後・表の前（ページの先頭ではない）。
    const list = host.querySelector<HTMLElement>('[data-testid="security-users-list"]');
    const toolbar = host.querySelector<HTMLElement>('[data-testid="security-users-toolbar"]');
    const grid = host.querySelector<HTMLElement>('[data-testid="security-users-grid"]');
    expect(list?.contains(failure())).toBe(true);
    expect(toolbar!.compareDocumentPosition(failure()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(failure()!.compareDocumentPosition(grid!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await runRowAction("u-disabled", "有効化");
    expect(failure()?.textContent).toBe("ユーザーを有効化できませんでした。有効化の条件を満たしていません。");

    await runRowAction("u-locked", "ロック解除");
    expect(failure()?.textContent).toBe("ユーザーのロックを解除できませんでした。ロックの状態が変わっています。");

    await runRowAction("u-active", "パスワードをリセット", "実行");
    expect(failure()?.textContent).toBe("パスワードをリセットできませんでした。再発行の上限に達しました。");

    await runRowAction("u-disabled", "削除", "削除");
    expect(failure()?.textContent).toBe("ユーザーを削除できませんでした。保護対象のユーザーです。");
    expect(host.querySelectorAll('[data-testid="security-users-action-error"]')).toHaveLength(1);
    expect(host.textContent).not.toContain("保存に失敗しました");
  });

  it("backend の文が無い失敗（組み込みの例外）は、操作の文に確かめる点を続け、英語の文は「詳細」にだけ出す", async () => {
    await render(
      <UserManagementPage
        api={apiWith({
          unlockUser: () => Promise.reject(new TypeError("Failed to fetch")),
          deleteUser: () => Promise.reject(new TypeError("Failed to fetch")),
        })}
        canManage
      />,
    );

    await runRowAction("u-locked", "ロック解除");
    expect(visibleText(failure())).toBe(
      "ユーザーのロックを解除できませんでした。接続状態と権限を確認して再試行してください。",
    );

    await runRowAction("u-disabled", "削除", "削除");
    expect(visibleText(failure())).toBe(
      "ユーザーを削除できませんでした。無効状態、保護対象、最新バージョンを確認して再試行してください。",
    );
    expect(failure()?.querySelector("details")?.textContent).toContain("Failed to fetch");
  });

  it("エディタの操作の失敗は、操作のあるカードの中に出す（保存の失敗の欄・ページの先頭に出さない）", async () => {
    await render(
      <UserManagementPage
        api={apiWith({ setUserEnabled: () => Promise.reject(new Error("最後の管理者は無効化できません。")) })}
        canManage
      />,
    );
    // 一覧の行の名前でエディタを開く（A 型。#4635）。
    await click(host.querySelector<HTMLElement>('[data-testid="security-users-row-u-active"] [data-row-title-button]') ?? undefined);
    const objectActions = host.querySelector<HTMLElement>('[data-testid="security-users-object-actions"]');
    expect(objectActions).not.toBeNull();
    const disable = buttons("無効化", objectActions ?? undefined)[0];
    if (disable) {
      await click(disable);
    } else {
      await click(buttons("その他の操作", objectActions ?? undefined)[0]);
      await click(buttons("無効化")[0]);
    }
    await click(buttons("実行").at(-1));

    expect(failure()?.textContent).toBe("ユーザーを無効化できませんでした。最後の管理者は無効化できません。");
    expect(failure()?.closest('[data-testid="security-users-editor"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="security-users-save-error"]')).toBeNull();
  });
});
