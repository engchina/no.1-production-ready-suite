// @vitest-environment happy-dom
import { ConfirmProvider } from "@production-ready/ui";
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

// #7425: ADB の起動・停止は OCI に受け付けられた後も数分かかる。その間（STARTING / STOPPING）に ADB の設定を
// 書き換えられると、別のリージョンへ問い合わせて状態を見失う。要求の送信中だけでなく、遷移が終わるまで止める。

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

function info(lifecycle: string): AdbInfoData {
  return { status: "success", message: "Autonomous Database の情報を取得しました。", lifecycle_state: lifecycle };
}

const never = () => new Promise<never>(() => undefined);

async function renderPage(lifecycle: string) {
  const api: DatabaseSettingsApi = {
    getDatabaseSettings: () => Promise.resolve(SETTINGS),
    updateDatabaseSettings: never,
    uploadDatabaseWallet: never,
    downloadDatabaseWallet: () => Promise.resolve({ status: "already_configured", settings: SETTINGS }),
    testDatabaseSettings: never,
    getAdbInfo: () => Promise.resolve(info(lifecycle)),
    updateAdbSettings: () => Promise.resolve(info(lifecycle)),
    startAdb: () => Promise.resolve(info("STARTING")),
    stopAdb: () => Promise.resolve(info("STOPPING")),
    getAidpIntegration: never,
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(DATABASE_SETTINGS_QUERY_KEY, SETTINGS);
  client.setQueryData(ADB_INFO_QUERY_KEY, info(lifecycle));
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
  return client;
}

function actionBar() {
  const bar = host.querySelector<HTMLElement>('[aria-label="Autonomous Database の操作"]');
  if (!bar) throw new Error("ADB の操作行が無い");
  return bar;
}

type ActionId = "save" | "discard" | "start" | "stop";

function action(id: ActionId) {
  const button = actionBar().querySelector<HTMLButtonElement>(`button[data-form-action-id="${id}"]`);
  if (!button) throw new Error(`ADB の操作 ${id} が無い`);
  return button;
}

/** 押せないか（ネイティブの disabled か、フォーカスを保つ aria-disabled）。 */
function blocked(element: HTMLElement) {
  return element.matches(":disabled") || element.getAttribute("aria-disabled") === "true";
}

function region() {
  const field = host.querySelector<HTMLElement>("#adb-region");
  if (!field) throw new Error("リージョンの欄が無い");
  return field;
}

function buttonByText(text: string) {
  const button = [...host.querySelectorAll("button")].find((item) => item.textContent === text);
  if (!button) throw new Error(`ボタン「${text}」が無い`);
  return button;
}

async function press(id: ActionId) {
  await act(async () => action(id).click());
  // mutation の結果が描画に反映されるまで待つ。
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

describe("Autonomous Database の遷移中の操作（#7425）", () => {
  it.each([
    ["STARTING", "start"],
    ["STOPPING", "stop"],
  ] as const)("%s の間は保存とリージョンを止め、スピナーは %s だけに出す", async (lifecycle, running) => {
    await renderPage(lifecycle);

    expect(blocked(action("save"))).toBe(true);
    expect(blocked(region())).toBe(true);
    const busy = [...actionBar().querySelectorAll('button[aria-busy="true"]')];
    expect(busy).toEqual([action(running)]);
    // 読み取りだけの取り直しと、リージョンを変えない「データベース設定」のカードは止めない。
    expect(blocked(buttonByText("ADB の最新情報を取得"))).toBe(false);
    expect(blocked(buttonByText("DB 接続テスト"))).toBe(false);
  });

  it("リージョンを選び直した後に別の所で起動が始まったら、変更を破棄も止める", async () => {
    const client = await renderPage("STOPPED");
    await act(async () => region().click());
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (item) => item.getAttribute("aria-selected") !== "true",
    );
    await act(async () => option?.click());
    expect(blocked(action("discard"))).toBe(false);

    await act(async () => {
      client.setQueryData(ADB_INFO_QUERY_KEY, info("STARTING"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(blocked(action("discard"))).toBe(true);
  });

  it.each(["AVAILABLE", "STOPPED", "BACKUP_IN_PROGRESS"])("%s では保存とリージョンを止めない", async (lifecycle) => {
    await renderPage(lifecycle);

    expect(blocked(action("save"))).toBe(false);
    expect(blocked(region())).toBe(false);
  });

  it.each([
    ["STOPPED", "start", "AVAILABLE"],
    ["AVAILABLE", "stop", "STOPPED"],
  ] as const)("%s から %s を押すと、受け付けられた後も完了の後もフォーカスがボタンに残る", async (before, id, after) => {
    const client = await renderPage(before);
    await press(id);

    expect(action(id).getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(action(id));
    expect(action(id).disabled).toBe(false);
    expect(blocked(action("save"))).toBe(true);

    // 定期の取り直しで遷移が終わる。
    await act(async () => {
      client.setQueryData(ADB_INFO_QUERY_KEY, info(after));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(blocked(action("save"))).toBe(false);
    expect(blocked(region())).toBe(false);
    expect(document.activeElement).toBe(action(id));
  });
});
