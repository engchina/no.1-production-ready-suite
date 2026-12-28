// @vitest-environment happy-dom
import { ConfirmProvider, useToastStore } from "@production-ready/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ADB_INFO_QUERY_KEY,
  DATABASE_SETTINGS_QUERY_KEY,
  DatabaseSettingsPage,
  type AdbInfoData,
  type DatabaseSettingsApi,
  type DatabaseSettingsData,
} from "../src";

// #819: スピナー（loading）は押したボタンだけが出す。押していない側は disabled にするだけで回さない。
// #6257: 「ADB の最新情報を取得」は ADB の情報を読み直すだけ（保存も Wallet の取得もしない）。
// Wallet を取り直して置き換えるのは DB 接続のカードの「OCI から Wallet を再取得」（force）。

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  useToastStore.setState({ toasts: [] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const SETTINGS: DatabaseSettingsData = {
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

const AVAILABLE: AdbInfoData = {
  status: "success",
  message: "Autonomous Database の情報を取得しました。",
  lifecycle_state: "AVAILABLE",
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const never = () => new Promise<never>(() => undefined);

function apiWith(overrides: Partial<DatabaseSettingsApi> = {}): DatabaseSettingsApi {
  return {
    getDatabaseSettings: () => Promise.resolve(SETTINGS),
    updateDatabaseSettings: never,
    uploadDatabaseWallet: never,
    // 「保存」の後半（Wallet の取得）を待ったままにする。
    downloadDatabaseWallet: never,
    testDatabaseSettings: never,
    getAdbInfo: () => Promise.resolve(AVAILABLE),
    updateAdbSettings: never,
    startAdb: never,
    stopAdb: never,
    getAidpIntegration: never,
    ...overrides,
  };
}

async function renderPage(api: DatabaseSettingsApi, adbInfo: AdbInfoData | null = AVAILABLE) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(DATABASE_SETTINGS_QUERY_KEY, SETTINGS);
  if (adbInfo) client.setQueryData(ADB_INFO_QUERY_KEY, adbInfo);
  await act(async () => {
    root.render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <ConfirmProvider>
            <DatabaseSettingsPage api={api} />
          </ConfirmProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
}

function adbButtons() {
  const bar = host.querySelector('[aria-label="Autonomous Database の操作"]');
  if (!bar) throw new Error("ADB の操作行が無い");
  const button = (id: string) => {
    const element = bar.querySelector<HTMLButtonElement>(`button[data-form-action-id="${id}"]`);
    if (!element) throw new Error(`ADB の操作 ${id} が無い`);
    return element;
  };
  const refresh = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
    (element) => element.textContent?.trim() === "ADB の最新情報を取得",
  );
  if (!refresh) throw new Error("「ADB の最新情報を取得」が無い");
  return { refresh, save: button("save"), start: button("start"), stop: button("stop") };
}

/** 共通 Button の loading は aria-busy="true" とスピナーで出る。 */
function isLoading(button: HTMLButtonElement) {
  return button.getAttribute("aria-busy") === "true";
}

/** disabled（ネイティブ・fieldset による無効化）か aria-disabled。 */
function isUnavailable(button: HTMLButtonElement) {
  return (
    button.disabled ||
    button.matches(":disabled") ||
    button.closest("fieldset:disabled") !== null ||
    button.getAttribute("aria-disabled") === "true"
  );
}

function buttonByText(text: string) {
  const button = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
    (element) => element.textContent?.trim() === text,
  );
  if (!button) throw new Error(`「${text}」が無い`);
  return button;
}

describe("Autonomous Database 管理の操作のスピナー（#819）", () => {
  it("「ADB の最新情報を取得」は ADB の情報を読み直すだけで、保存と Wallet の取得をしない（#6257）", async () => {
    const info = deferred<AdbInfoData>();
    let infoCalls = 0;
    const calls: string[] = [];
    await renderPage(
      apiWith({
        getAdbInfo: () => {
          infoCalls += 1;
          return infoCalls === 1 ? Promise.resolve(AVAILABLE) : info.promise;
        },
        updateAdbSettings: () => {
          calls.push("updateAdbSettings");
          return never();
        },
        downloadDatabaseWallet: () => {
          calls.push("downloadDatabaseWallet");
          return never();
        },
      }),
    );
    const before = infoCalls;

    await act(async () => {
      adbButtons().refresh.click();
    });

    const buttons = adbButtons();
    expect(infoCalls).toBe(before + 1);
    expect(calls).toEqual([]);
    expect(isLoading(buttons.refresh)).toBe(true);
    expect(isLoading(buttons.save)).toBe(false);
    expect(isUnavailable(buttons.save)).toBe(true);
    expect(isUnavailable(buttons.start)).toBe(true);
    // 読み直すだけなので、処理中の文は出さない（スピナーは押したボタンだけ）。
    expect(host.querySelector('[data-testid="settings-adb-processing"]')).toBeNull();
    expect(host.querySelectorAll('button[aria-busy="true"]')).toHaveLength(1);

    await act(async () => {
      info.resolve(AVAILABLE);
    });
    for (let i = 0; i < 20 && isLoading(adbButtons().refresh); i += 1) {
      await act(async () => {
        await new Promise((done) => setTimeout(done, 0));
      });
    }
    expect(isLoading(adbButtons().refresh)).toBe(false);
    expect(calls).toEqual([]);
    // #6454: 読み取りだけの操作なので操作履歴に残さず、ほかの「最新情報を取得」と同じ完了の Toast を出す。
    expect(host.textContent).not.toContain("操作履歴");
    expect(useToastStore.getState().toasts.map((item) => item.message)).toContain(
      "最新の状態に更新しました。",
    );
  });

  it("「保存」は設定の保存と続く Wallet の取得の間だけ回り、「ADB の最新情報を取得」は無効にするだけ", async () => {
    const update = deferred<AdbInfoData>();
    await renderPage(apiWith({ updateAdbSettings: () => update.promise }));

    await act(async () => {
      adbButtons().save.click();
    });

    // 前半: ADB の設定の保存。
    let buttons = adbButtons();
    expect(isLoading(buttons.save)).toBe(true);
    expect(isLoading(buttons.refresh)).toBe(false);
    expect(isUnavailable(buttons.refresh)).toBe(true);
    expect(isUnavailable(buttons.start)).toBe(true);
    expect(isUnavailable(buttons.stop)).toBe(true);
    expect(host.textContent).toContain("Autonomous Database の設定を保存し、情報と Wallet を確認しています");
    // 動くスピナーは押したボタンの 1 つだけ（処理中の表示は activityIcon="none"）。
    expect(host.querySelectorAll('button[aria-busy="true"]')).toHaveLength(1);

    // 後半: Wallet の取得（使える Wallet が無いときだけ取得する）。押したボタンはフォーカスを保つ（#835）。
    await act(async () => {
      update.resolve(AVAILABLE);
    });
    buttons = adbButtons();
    expect(isLoading(buttons.save)).toBe(true);
    expect(isUnavailable(buttons.refresh)).toBe(true);
    expect(host.querySelectorAll('button[aria-busy="true"]')).toHaveLength(1);
  });
});

describe("OCI から Wallet を再取得（#6257）", () => {
  it("DB 接続のカードの見出しのボタンは、使える Wallet があっても取り直す force で呼ぶ", async () => {
    const options: unknown[] = [];
    await renderPage(
      apiWith({
        downloadDatabaseWallet: (option) => {
          options.push(option);
          return never();
        },
      }),
    );

    await act(async () => {
      buttonByText("OCI から Wallet を再取得").click();
    });

    expect(options).toEqual([{ force: true }]);
    expect(isLoading(buttonByText("OCI から Wallet を再取得"))).toBe(true);
    // 実行中は Wallet の欄に出す。
    expect(host.textContent).toContain("OCI から Wallet を取得し、サーバーへ安全に設定しています");
  });

  it("Wallet を使わない接続（walletless TLS）と、ADB OCID が無いときは出さない", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    for (const settings of [
      { ...SETTINGS, connection_security: "walletless_tls" as const },
      { ...SETTINGS, adb_ocid: "" },
    ]) {
      client.setQueryData(DATABASE_SETTINGS_QUERY_KEY, settings);
      client.setQueryData(ADB_INFO_QUERY_KEY, AVAILABLE);
      await act(async () => {
        root.render(
          <MemoryRouter>
            <QueryClientProvider client={client}>
              <ConfirmProvider>
                <DatabaseSettingsPage
                  api={apiWith({ getDatabaseSettings: () => Promise.resolve(settings) })}
                  connectionSecurity
                />
              </ConfirmProvider>
            </QueryClientProvider>
          </MemoryRouter>,
        );
      });
      const found = Array.from(host.querySelectorAll("button")).some(
        (element) => element.textContent?.trim() === "OCI から Wallet を再取得",
      );
      expect(found).toBe(false);
    }
  });
});

describe("Autonomous Database の情報の読み込み中", () => {
  it("ADB の情報を取得している間は経過時間付きで示し、取得後は消す", async () => {
    const info = deferred<AdbInfoData>();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(DATABASE_SETTINGS_QUERY_KEY, SETTINGS);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <QueryClientProvider client={client}>
            <ConfirmProvider>
              <DatabaseSettingsPage api={apiWith({ getAdbInfo: () => info.promise })} />
            </ConfirmProvider>
          </QueryClientProvider>
        </MemoryRouter>,
      );
    });

    const loading = host.querySelector('[data-testid="settings-adb-loading"]');
    expect(loading?.textContent).toContain("Autonomous Database の情報を読み込んでいます");
    expect(loading?.textContent).toContain("経過時間");

    await act(async () => {
      info.resolve(AVAILABLE);
    });
    // TanStack Query は結果の通知を setTimeout(0) で次の tick に送る。その timer は queryFn の
    // Promise の解決から数 microtask 後に登録されるため、こちらの setTimeout(0) を 1 回待つだけ
    // では先に回って通知の前に検査することがある（負荷のある CI で失敗した）。消えるまで tick を
    // 進める（上限付き）。
    for (let i = 0; i < 20; i += 1) {
      if (!host.querySelector('[data-testid="settings-adb-loading"]')) break;
      await act(async () => {
        await new Promise((done) => setTimeout(done, 0));
      });
    }
    expect(host.querySelector('[data-testid="settings-adb-loading"]')).toBeNull();
    // 取得した状態（見出しの StatusBadge）へ置き換わる。
    expect(host.textContent).toContain("起動済み");
  });

  it("ADB の情報の読み込み中は 1 行だけを出す（届いた内容は見出しの状態に出るので Skeleton を置かない。#7341）", async () => {
    await renderPage(apiWith({ getAdbInfo: never }), null);
    const loading = host.querySelector('[data-testid="settings-adb-loading"]')!;
    expect(loading.textContent).toContain("Autonomous Database の情報を読み込んでいます");
    expect(loading.querySelector(".animate-pulse")).toBeNull();
  });
});
