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

// #6215: ADB の保存・起動・停止の失敗は、最後に失敗した操作だけを、失敗した操作の文で出す。
// 3 つの mutation の error を固定の順に並べると、起動が失敗した後の停止・保存で起動の失敗が残る・出る。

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
  etag: "v1",
  adb_etag: "a1",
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

/** 製品の API エラー（利用者向けの文を message に持つ）の代わり。 */
class DemoApiError extends Error {}

interface Behavior {
  lifecycle: string;
  region?: string;
  save?: () => Promise<AdbInfoData>;
  start?: () => Promise<AdbInfoData>;
  stop?: () => Promise<AdbInfoData>;
}

async function renderPage(behavior: Behavior) {
  const settings = { ...SETTINGS, region: behavior.region ?? SETTINGS.region };
  const api: DatabaseSettingsApi = {
    getDatabaseSettings: () => Promise.resolve(settings),
    updateDatabaseSettings: never,
    uploadDatabaseWallet: never,
    downloadDatabaseWallet: () => Promise.resolve({ status: "already_configured", settings: SETTINGS }),
    testDatabaseSettings: never,
    getAdbInfo: () => Promise.resolve(info(behavior.lifecycle)),
    updateAdbSettings: () => (behavior.save ? behavior.save() : Promise.resolve(info(behavior.lifecycle))),
    startAdb: () => (behavior.start ? behavior.start() : Promise.resolve(info("STARTING"))),
    stopAdb: () => (behavior.stop ? behavior.stop() : Promise.resolve(info("STOPPING"))),
    getAidpIntegration: never,
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(DATABASE_SETTINGS_QUERY_KEY, settings);
  client.setQueryData(ADB_INFO_QUERY_KEY, info(behavior.lifecycle));
  await act(async () => {
    root.render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <ConfirmProvider>
            <DatabaseSettingsPage
              api={api}
              errorMessage={(error) => (error instanceof DemoApiError ? error.message : undefined)}
            />
          </ConfirmProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
}

function actionBar() {
  const bar = host.querySelector<HTMLElement>('[aria-label="Autonomous Database の操作"]');
  if (!bar) throw new Error("ADB の操作行が無い");
  return bar;
}

async function press(id: "save" | "start" | "stop") {
  const button = actionBar().querySelector<HTMLButtonElement>(`button[data-form-action-id="${id}"]`);
  if (!button) throw new Error(`ADB の操作 ${id} が無い`);
  await act(async () => {
    button.click();
  });
  // mutation の結果と、続く Wallet の取得が描画に反映されるまで待つ。
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

/** 操作の行の失敗の表示（FormActionBar の status）。 */
function failureText() {
  return actionBar().querySelector('[role="alert"]')?.textContent ?? "";
}

describe("Autonomous Database 管理の操作の失敗（#6215）", () => {
  it("起動の失敗は起動の文と backend の文を操作の行に出し、保存が成功したら消す", async () => {
    const behavior: Behavior = {
      lifecycle: "STOPPED",
      start: () => Promise.reject(new DemoApiError("起動の要求を受け付けられません。")),
    };
    await renderPage(behavior);

    await press("start");
    expect(failureText()).toBe("Autonomous Database を起動できませんでした。起動の要求を受け付けられません。");

    await press("save");
    expect(failureText()).toBe("");
    expect(host.textContent).not.toContain("起動できませんでした");
  });

  it("起動が失敗した後に停止が失敗したら、停止の文だけを出す（起動の失敗を出さない）", async () => {
    const behavior: Behavior = {
      lifecycle: "STOPPED",
      start: () => Promise.reject(new DemoApiError("起動の要求を受け付けられません。")),
      stop: () => Promise.reject(new DemoApiError("停止の要求を受け付けられません。")),
    };
    await renderPage(behavior);
    await press("start");
    expect(failureText()).toContain("起動できませんでした");

    // 保存で状態を取り直して起動済みになり、停止が押せるようになる。
    behavior.lifecycle = "AVAILABLE";
    await press("save");
    await press("stop");

    expect(failureText()).toBe("Autonomous Database を停止できませんでした。停止の要求を受け付けられません。");
    expect(host.textContent).not.toContain("起動できませんでした");
  });

  it("停止の前の保存で失敗したら、押した操作（停止）の文で出す", async () => {
    await renderPage({
      lifecycle: "AVAILABLE",
      region: "", // リージョンが未設定なら、停止の前に保存する（設定済みで変えていなければ保存しない。#7588）。
      save: () => Promise.reject(new DemoApiError("リージョンを保存できません。")),
    });

    await press("stop");

    expect(failureText()).toBe("Autonomous Database を停止できませんでした。リージョンを保存できません。");
  });

  it("backend の文が無い失敗（組み込みの例外）は、操作の文に確かめる点を続ける（英語の文を出さない）", async () => {
    await renderPage({ lifecycle: "AVAILABLE", save: () => Promise.reject(new TypeError("Failed to fetch")) });

    await press("save");

    expect(failureText()).toBe(
      "Autonomous Database の設定を保存できませんでした。OCI 認証、リージョン、ADB OCID を確認して再試行してください。",
    );
    expect(host.textContent).not.toContain("Failed to fetch");
  });
});
