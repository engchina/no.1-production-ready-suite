// @vitest-environment happy-dom
import { ConfirmProvider } from "@production-ready/ui";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { RoleManagementPage, type RoleManagementApi, type SecurityRole } from "../src";

// #1038: ロール管理の読み込みの失敗を空の一覧と誤表示しない。編集の画面の操作の失敗を 2 回出さない。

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

function occurrences(text: string) {
  return (document.body.textContent ?? "").split(text).length - 1;
}

/** 失敗の面の、「詳細」を除いた文（見出し + 本文）。 */
function visibleText(element: HTMLElement | null | undefined): string {
  const clone = element?.cloneNode(true) as HTMLElement | undefined;
  clone?.querySelectorAll("details").forEach((details) => details.remove());
  return clone?.textContent ?? "";
}

describe("ロール管理の読み込みと操作の失敗（#1038）", () => {
  it("初回の読み込みに失敗したら、空の一覧と新規作成を出さず、再試行で読み込み直せる", async () => {
    let calls = 0;
    const api: RoleManagementApi = {
      roles: () => (calls++ === 0 ? Promise.reject(new Error("ロールを読み込めませんでした。")) : Promise.resolve([ROLE])),
      createRole: never,
      updateRole: never,
      archiveRole: never,
      restoreRole: never,
      deleteRole: never,
    };
    await render(<RoleManagementPage api={api} canManage />);

    expect(occurrences("ロールを読み込めませんでした。")).toBe(1);
    expect(host.textContent).not.toContain("対象データはありません");
    expect(host.querySelector('[data-testid="security-roles-grid"]')).toBeNull();
    expect(buttons("新規作成")).toHaveLength(0);

    await click(buttons("再試行")[0]);

    expect(host.textContent).not.toContain("ロールを読み込めませんでした。");
    expect(host.querySelector('[data-testid="security-roles-grid"]')?.textContent).toContain("分析者");
    expect(buttons("新規作成")).toHaveLength(1);
  });

  it("最新情報を取得したときの失敗は、前の一覧を残して失敗を出す", async () => {
    let calls = 0;
    const api: RoleManagementApi = {
      roles: () => (calls++ === 0 ? Promise.resolve([ROLE]) : Promise.reject(new Error("更新に失敗しました。"))),
      createRole: never,
      updateRole: never,
      archiveRole: never,
      restoreRole: never,
      deleteRole: never,
    };
    await render(<RoleManagementPage api={api} canManage />);
    await click(buttons("最新情報を取得")[0]);

    expect(occurrences("更新に失敗しました。")).toBe(1);
    expect(host.querySelector('[data-testid="security-roles-grid"]')?.textContent).toContain("分析者");
    expect(buttons("再試行")).toHaveLength(0);
  });

  it("編集の画面でアーカイブに失敗したら、失敗の文を 1 回だけ出す", async () => {
    const api: RoleManagementApi = {
      roles: () => Promise.resolve([ROLE]),
      createRole: never,
      updateRole: never,
      archiveRole: () => Promise.reject(new Error("アーカイブできません。")),
      restoreRole: never,
      deleteRole: never,
    };
    await render(<RoleManagementPage api={api} canManage />);
    // 一覧の行の名前でエディタを開く（A 型。#4635）。
    await click(host.querySelector<HTMLElement>('[data-testid="security-roles-grid"] [data-row-title-button]') ?? undefined);

    const objectActions = host.querySelector<HTMLElement>('[data-testid="security-roles-object-actions"]');
    expect(objectActions).not.toBeNull();
    const archive = buttons("アーカイブ", objectActions ?? undefined)[0];
    if (archive) {
      await click(archive);
    } else {
      await click(buttons("その他の操作", objectActions ?? undefined)[0]);
      await click(buttons("アーカイブ")[0]);
    }
    await click(buttons("実行")[0]);

    expect(occurrences("アーカイブできません。")).toBe(1);
    // 失敗した操作の文を見出しにして、操作のあるカード（見出しの右の ObjectActionBar）の中に出す（#6215）。
    const failure = host.querySelector<HTMLElement>('[data-testid="security-roles-action-error"]');
    expect(failure?.textContent).toBe("ロールをアーカイブできませんでした。アーカイブできません。");
    expect(failure?.closest('[data-testid="security-roles-editor"]')).not.toBeNull();
    // 保存の失敗の欄には重ねない。
    expect(host.querySelector('[data-testid="security-roles-save-error"]')).toBeNull();
  });
});

// #7795: 名前と説明に上限の字数を付け、backend の 422 は欄の直下に出す。
it("ロールの名前と説明に上限の字数があり、説明の誤りは欄の直下に出て、フォームの失敗には重ねない（#7795）", async () => {
  const message = "1000 文字以内で入力してください。";
  const api: RoleManagementApi = {
    roles: () => Promise.resolve([ROLE]),
    createRole: never,
    updateRole: () => Promise.reject(new Error(message)),
    archiveRole: never,
    restoreRole: never,
    deleteRole: never,
  };
  await render(
    <RoleManagementPage
      api={api}
      canManage
      describeError={() => ({ message, fieldErrors: [{ pointer: "/description", message }] })}
    />,
  );
  await click(host.querySelector<HTMLElement>('[data-testid="security-roles-grid"] [data-row-title-button]') ?? undefined);
  const description = host.querySelector<HTMLTextAreaElement>("#security-role-description")!;
  expect(host.querySelector<HTMLInputElement>("#security-role-name")?.maxLength).toBe(256);
  expect(description.maxLength).toBe(1000);
  expect(description.parentElement?.textContent).toContain("0 / 1,000");

  await act(async () => {
    description.form!.requestSubmit();
  });
  await act(async () => undefined);

  expect(description.getAttribute("aria-invalid")).toBe("true");
  expect(description.parentElement?.textContent).toContain(message);
  expect(occurrences(message)).toBe(1);
});

// #6215: 行のメニューの操作（アーカイブ・復元・削除）の失敗は、ページの先頭ではなく表の直上に、失敗した操作の文で出す。
describe("ロールの行の操作の失敗の場所と文（#6215）", () => {
  const ARCHIVED: SecurityRole = { ...ROLE, role_id: "role-2", role_code: "OLD", display_name: "旧分析者", archived: true };

  function apiWith(overrides: Partial<RoleManagementApi>): RoleManagementApi {
    return {
      roles: () => Promise.resolve([ROLE, ARCHIVED]),
      createRole: never,
      updateRole: never,
      archiveRole: never,
      restoreRole: never,
      deleteRole: never,
      ...overrides,
    };
  }

  async function runRowAction(roleId: string, action: string, confirmLabel: string) {
    await click(host.querySelector<HTMLElement>(`[data-testid="security-roles-row-actions-${roleId}-trigger"]`) ?? undefined);
    await click(buttons(action)[0]);
    await click(buttons(confirmLabel).at(-1));
  }

  function failure() {
    return host.querySelector<HTMLElement>('[data-testid="security-roles-action-error"]');
  }

  it("アーカイブの失敗は、アーカイブの文と backend の文を、ツールバーと表の間に出す", async () => {
    await render(
      <RoleManagementPage
        api={apiWith({ archiveRole: () => Promise.reject(new Error("割り当て中のユーザーがいます。")) })}
        canManage
      />,
    );
    await runRowAction("role-1", "アーカイブ", "実行");

    expect(failure()?.querySelector('[role="alert"]')?.textContent).toBe(
      "ロールをアーカイブできませんでした。割り当て中のユーザーがいます。",
    );
    // 一覧の区画の中の、ツールバーの後・表の前（ページの先頭ではない）。
    const list = host.querySelector<HTMLElement>('[data-testid="security-roles-list"]');
    const toolbar = host.querySelector<HTMLElement>('[data-testid="security-roles-toolbar"]');
    const grid = host.querySelector<HTMLElement>('[data-testid="security-roles-grid"]');
    expect(list?.contains(failure())).toBe(true);
    expect(toolbar!.compareDocumentPosition(failure()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(failure()!.compareDocumentPosition(grid!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(host.textContent).not.toContain("保存に失敗しました");
  });

  it("復元の失敗の後に削除が失敗したら、削除の文だけを出す（最後に失敗した操作）", async () => {
    await render(
      <RoleManagementPage
        api={apiWith({
          restoreRole: () => Promise.reject(new Error("復元の条件を満たしていません。")),
          deleteRole: () => Promise.reject(new Error("データ権限が残っています。")),
        })}
        canManage
      />,
    );
    await runRowAction("role-2", "復元", "実行");
    expect(failure()?.textContent).toBe("ロールを復元できませんでした。復元の条件を満たしていません。");

    await runRowAction("role-2", "削除", "削除");
    expect(failure()?.textContent).toBe("ロールを削除できませんでした。データ権限が残っています。");
    expect(host.textContent).not.toContain("復元できませんでした");
  });

  it("backend の文が無い失敗（組み込みの例外）は、操作の文に確かめる点を続け、英語の文は「詳細」にだけ出す", async () => {
    await render(
      <RoleManagementPage api={apiWith({ archiveRole: () => Promise.reject(new TypeError("Failed to fetch")) })} canManage />,
    );
    await runRowAction("role-1", "アーカイブ", "実行");

    expect(visibleText(failure())).toBe(
      "ロールをアーカイブできませんでした。接続状態と権限を確認して再試行してください。",
    );
    expect(failure()?.querySelector("details")?.textContent).toContain("Failed to fetch");
  });

  it("理由の無い API の失敗は、確かめる点を本文に、状態コードを「詳細」に出す（Issue 6228）", async () => {
    // 製品の ApiError と同じ形（`toApiErrorPresentation`）。理由が無いので要約は空。
    const reasonless = Object.assign(new Error("API エラー (502)"), {
      name: "ApiError",
      toApiErrorPresentation: () => ({ summary: "", details: [{ label: "状態コード", value: "502" }] }),
    });
    await render(<RoleManagementPage api={apiWith({ archiveRole: () => Promise.reject(reasonless) })} canManage />);
    await runRowAction("role-1", "アーカイブ", "実行");

    expect(visibleText(failure())).toBe(
      "ロールをアーカイブできませんでした。接続状態と権限を確認して再試行してください。",
    );
    expect(failure()?.querySelector("details")?.textContent).toContain("502");
  });
});
