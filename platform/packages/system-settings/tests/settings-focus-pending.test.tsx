// @vitest-environment happy-dom
import { ConfirmProvider } from "@production-ready/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ADB_INFO_QUERY_KEY,
  DATABASE_SETTINGS_QUERY_KEY,
  DatabaseSettingsPage,
  OciSettingsPage,
  RoleManagementPage,
  UserManagementPage,
  type AdbInfoData,
  type DatabaseSettingsApi,
  type DatabaseSettingsData,
  type OciSettingsApi,
  type RoleManagementApi,
  type SecurityRole,
  type SecurityUser,
  type UserManagementApi,
} from "../src";

// #835: 処理中に押したボタンはネイティブの disabled にせず（loading の aria-disabled）、フォーカスを保つ（#355）。
// ページ全体を <fieldset disabled> で包んだり、押したボタンに disabled={busy} を重ねたりすると、押したボタンまで
// :disabled になり、Chromium ではフォーカスが body へ外れる。他の操作は部品ごとに disabled にする。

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

async function render(node: ReactNode, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <ConfirmProvider>{node}</ConfirmProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
}

/**
 * キーボードで押したのと同じく、フォーカスしてから押す。
 * TanStack Query は mutation の状態の通知を setTimeout(0) で配るので、押した後に 1 回まわして処理中の描き直しまで待つ（#6335）。
 */
async function press(button: HTMLButtonElement) {
  await act(async () => {
    button.focus();
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function buttonByText(text: string, scope: ParentNode = host) {
  const button = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(
    (element) => element.textContent?.trim() === text,
  );
  if (!button) throw new Error(`ボタン「${text}」が無い`);
  return button;
}

/** 読み上げ名（aria-label）でボタンを取る。同じ文言のボタンが 2 つある画面で使う。 */
function buttonByName(name: string, scope: ParentNode = host) {
  const button = Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(
    (element) => element.getAttribute("aria-label") === name,
  );
  if (!button) throw new Error(`読み上げ名「${name}」のボタンが無い`);
  return button;
}

/** 押したボタンの期待: loading（aria-busy / aria-disabled）で、ネイティブの disabled ではなく、フォーカスがある。 */
function expectPressedKeepsFocus(button: HTMLButtonElement) {
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(button.matches(":disabled")).toBe(false);
  expect(button.closest("fieldset:disabled")).toBeNull();
  expect(document.activeElement).toBe(button);
}

/** 押していない操作の期待: ネイティブの disabled で、スピナーを出さない。 */
function expectDisabledOnly(element: HTMLElement) {
  expect(element.matches(":disabled")).toBe(true);
  expect(element.getAttribute("aria-busy")).not.toBe("true");
}

const DB_SETTINGS: DatabaseSettingsData = {
  user: "app",
  dsn: "db_high",
  driver_mode: "thin",
  connection_security: "wallet_mtls",
  client_lib_dir: "",
  wallet_dir: "/wallet",
  wallet_uploaded: true,
  available_services: ["db_high"],
  has_password: true,
  has_wallet_password: false,
  readiness: "ok",
  embedding_dimension: 1536,
  vector_column: "EMBEDDING",
  adb_ocid: "ocid1.autonomousdatabase.oc1.ap-osaka-1.example",
  region: "ap-osaka-1",
  config_source: "runtime",
};

const ADB_AVAILABLE: AdbInfoData = {
  status: "success",
  message: "Autonomous Database の情報を取得しました。",
  lifecycle_state: "AVAILABLE",
};

function databaseApi(overrides: Partial<DatabaseSettingsApi> = {}): DatabaseSettingsApi {
  return {
    getDatabaseSettings: () => Promise.resolve(DB_SETTINGS),
    updateDatabaseSettings: never,
    uploadDatabaseWallet: never,
    downloadDatabaseWallet: never,
    testDatabaseSettings: never,
    getAdbInfo: () => Promise.resolve(ADB_AVAILABLE),
    updateAdbSettings: () => Promise.resolve(ADB_AVAILABLE),
    startAdb: never,
    stopAdb: never,
    getAidpIntegration: never,
    ...overrides,
  };
}

async function renderDatabasePage(api: DatabaseSettingsApi) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(DATABASE_SETTINGS_QUERY_KEY, DB_SETTINGS);
  client.setQueryData(ADB_INFO_QUERY_KEY, ADB_AVAILABLE);
  await render(<DatabaseSettingsPage api={api} />, client);
}

async function typeInto(selector: string, value: string) {
  const element = host.querySelector<HTMLInputElement>(selector);
  if (!element) throw new Error(`${selector} が無い`);
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function databaseFormButton(id: "save" | "test") {
  const button = host.querySelector<HTMLButtonElement>(`form button[data-form-action-id="${id}"]`);
  if (!button) throw new Error(`DB 接続の操作 ${id} が無い`);
  return button;
}

describe("データベース設定: 押したボタンがフォーカスを保つ（#835）", () => {
  it("データベース設定の「保存」の処理中は保存のボタンにフォーカスが残り、他の操作と入力欄は無効になる", async () => {
    await renderDatabasePage(databaseApi());
    const save = databaseFormButton("save");
    // 見える文言は「保存」で、読み上げ名は区画の見出しつき（同じ画面の ADB の「保存」と区別する。#6300）。
    expect(save.textContent?.trim()).toBe("保存");
    expect(save.getAttribute("aria-label")).toBe("データベース設定: 保存");
    expect(buttonByName("Autonomous Database 管理: 保存").textContent?.trim()).toBe("保存");
    // 変更が無いと保存は押せない（#6313）。ユーザー名を変えてから押す。
    expect(save.matches(":disabled")).toBe(true);
    await typeInto("#oracle-user", "app_user_2");

    await press(databaseFormButton("save"));

    expectPressedKeepsFocus(databaseFormButton("save"));
    expectDisabledOnly(databaseFormButton("test"));
    expect(host.querySelector<HTMLInputElement>("#oracle-user")?.matches(":disabled")).toBe(true);
    expect(host.querySelector<HTMLInputElement>("#oracle-password")?.matches(":disabled")).toBe(true);
    // ADB のカードの操作も無効にするだけ。
    expectDisabledOnly(buttonByText("ADB の最新情報を取得"));
    expect(host.querySelectorAll('button[aria-busy="true"]')).toHaveLength(1);
  });

  it("「DB 接続テスト」の処理中は接続テストのボタンにフォーカスが残り、保存は無効になる", async () => {
    await renderDatabasePage(databaseApi());

    await press(databaseFormButton("test"));

    expectPressedKeepsFocus(databaseFormButton("test"));
    expectDisabledOnly(databaseFormButton("save"));
    expect(host.querySelector<HTMLInputElement>("#oracle-user")?.matches(":disabled")).toBe(true);
  });

  it("ADB の「保存」に続く Wallet の取得中も、押したボタンにフォーカスが残る（ページの fieldset で無効にしない）", async () => {
    await renderDatabasePage(databaseApi());
    const adbSave = () => {
      const button = host.querySelector<HTMLButtonElement>(
        '[aria-label="Autonomous Database の操作"] button[data-form-action-id="save"]',
      );
      if (!button) throw new Error("ADB の「保存」が無い");
      return button;
    };

    await press(adbSave());
    // ADB の設定の保存は解決済み。Wallet の取得（downloadDatabaseWallet）が続いている。

    expectPressedKeepsFocus(adbSave());
    expectDisabledOnly(databaseFormButton("save"));
    expectDisabledOnly(databaseFormButton("test"));
    expect(host.querySelector<HTMLInputElement>("#oracle-user")?.matches(":disabled")).toBe(true);
    expect(host.querySelectorAll('button[aria-busy="true"]')).toHaveLength(1);
  });

  it("「OCI から Wallet を再取得」の取得中は、押したボタンにフォーカスが残り、DB 接続の操作は無効になる（#6257）", async () => {
    await renderDatabasePage(databaseApi());

    await press(buttonByText("OCI から Wallet を再取得"));

    expectPressedKeepsFocus(buttonByText("OCI から Wallet を再取得"));
    expectDisabledOnly(databaseFormButton("save"));
    expectDisabledOnly(databaseFormButton("test"));
    expect(host.querySelectorAll('button[aria-busy="true"]')).toHaveLength(1);
  });

  it("保存済みのパスワードの取得中は、表示の切り替えボタンにフォーカスが残る", async () => {
    await renderDatabasePage(databaseApi({ revealDatabasePassword: never }));
    const toggle = host.querySelector<HTMLButtonElement>("#oracle-password + button");
    if (!toggle) throw new Error("パスワードの表示の切り替えが無い");

    await press(toggle);

    const pending = host.querySelector<HTMLButtonElement>("#oracle-password + button");
    if (!pending) throw new Error("パスワードの表示の切り替えが無い");
    expectPressedKeepsFocus(pending);
    expect(host.querySelector<HTMLInputElement>("#oracle-password")?.matches(":disabled")).toBe(true);
    expectDisabledOnly(databaseFormButton("save"));
  });
});

describe("OCI 認証: 押したボタンがフォーカスを保つ（#835）", () => {
  it("「接続テスト」の処理中は接続テストのボタンにフォーカスが残り、保存と入力欄は無効になる", async () => {
    const api: OciSettingsApi = {
      getOciSettings: () =>
        Promise.resolve({
          config_file: "~/.oci/config",
          profile: "DEFAULT",
          user: "ocid1.user.oc1..example",
          fingerprint: "12:34:56:78:90:ab:cd:ef:12:34:56:78:90:ab:cd:ef",
          tenancy: "ocid1.tenancy.oc1..example",
          region: "ap-osaka-1",
          key_file: "~/.oci/key.pem",
          key_file_exists: true,
          config_file_exists: true,
          config_source: "runtime",
        }),
      getUploadStorageSettings: () =>
        Promise.resolve({
          backend: "local",
          local_storage_dir: "/data",
          object_storage_region: "ap-osaka-1",
          object_storage_namespace: "",
          object_storage_bucket: "",
          readiness: "ok",
          max_upload_bytes: 1,
          config_source: "runtime",
        }),
      updateOciSettings: never,
      updateOciObjectStorageSettings: never,
      readOciConfig: never,
      testOciConfig: never,
      readOciObjectStorageNamespace: never,
      uploadOciPrivateKey: never,
    };
    await render(<OciSettingsPage api={api} />);
    await act(async () => undefined);

    await press(buttonByText("接続テスト"));

    expectPressedKeepsFocus(buttonByText("接続テスト"));
    // 保存は 2 つとも見える文言が「保存」なので、読み上げ名（区画の見出しつき）で取る（#6300）。
    expect(buttonByName("OCI 認証設定: 保存").textContent?.trim()).toBe("保存");
    expect(buttonByName("Object Storage: 保存").textContent?.trim()).toBe("保存");
    expectDisabledOnly(buttonByName("OCI 認証設定: 保存"));
    expect(host.querySelector<HTMLInputElement>("#oci-user-ocid")?.matches(":disabled")).toBe(true);
    expect(host.querySelectorAll('button[aria-busy="true"]')).toHaveLength(1);
  });
});

const USER: SecurityUser = {
  user_uuid: "user-1",
  login_user_id: "alice",
  display_name: "Alice",
  status: "ACTIVE",
  force_password_change: false,
  locked_until: null,
  version: 1,
  role_ids: [],
  is_bootstrap_admin: false,
};

const ROLE: SecurityRole = {
  role_id: "role-1",
  role_code: "ANALYST",
  display_name: "分析者",
  description: "",
  is_built_in: false,
  archived: false,
  version: 1,
};

describe("ユーザー管理・ロール管理: 「最新情報を取得」がフォーカスを保つ（#835）", () => {
  it("ユーザー管理の再読込の間、「最新情報を取得」にフォーカスが残り、「新規作成」は無効になる", async () => {
    let calls = 0;
    const api: UserManagementApi = {
      users: () => (calls++ === 0 ? Promise.resolve([USER]) : never()),
      createUser: never,
      updateUser: never,
      deleteUser: never,
      resetPassword: never,
      unlockUser: never,
      setUserEnabled: never,
      roles: () => Promise.resolve([ROLE]),
    };
    await render(<UserManagementPage api={api} canManage />);
    await act(async () => undefined);

    await press(buttonByText("最新情報を取得"));

    expectPressedKeepsFocus(buttonByText("最新情報を取得"));
    expectDisabledOnly(buttonByText("新規作成"));
  });

  it("ロール管理の再読込の間、「最新情報を取得」にフォーカスが残り、「新規作成」は無効になる", async () => {
    let calls = 0;
    const api: RoleManagementApi = {
      roles: () => (calls++ === 0 ? Promise.resolve([ROLE]) : never()),
      createRole: never,
      updateRole: never,
      archiveRole: never,
      restoreRole: never,
      deleteRole: never,
    };
    await render(<RoleManagementPage api={api} canManage />);
    await act(async () => undefined);

    await press(buttonByText("最新情報を取得"));

    expectPressedKeepsFocus(buttonByText("最新情報を取得"));
    expectDisabledOnly(buttonByText("新規作成"));
  });
});
