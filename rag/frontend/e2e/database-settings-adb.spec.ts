import { expect, type Page, test } from "./fixtures/test";

import { SYSTEM_TABLES_STATUS_OK, expectNoPageOverflow, mockLocalAuth } from "./_helpers";

type AdbStatus =
  | "success"
  | "not_configured"
  | "error"
  | "accepted"
  | "already_available"
  | "already_stopped"
  | "cannot_start"
  | "cannot_stop";

interface AdbInfoData {
  status: AdbStatus;
  message: string;
  id: string | null;
  display_name: string | null;
  lifecycle_state: string | null;
  db_name: string | null;
  cpu_core_count: number | null;
  data_storage_size_in_tbs: number | null;
  region: string | null;
}

const databaseSettings = {
  user: "rag_app",
  dsn: "adb.ap-osaka-1.oraclecloud.com/ragdb_high",
  wallet_dir: "/u01/aipoc/instantclient_23_26/network/admin",
  wallet_uploaded: true,
  available_services: ["ragdb_high"],
  has_password: true,
  has_wallet_password: false,
  readiness: "ok",
  embedding_dimension: 1536,
  vector_column: "VECTOR(1536, FLOAT32)",
  adb_ocid: "ocid1.autonomousdatabase.oc1..rag",
  region: "ap-osaka-1",
  driver_mode: "thick" as const,
  connection_security: "wallet_mtls" as const,
  client_lib_dir: "/u01/aipoc/instantclient_23_26",
  config_source: "runtime" as const,
};

function adbInfo(overrides: Partial<AdbInfoData> = {}): AdbInfoData {
  return {
    status: "success",
    message: "データベース情報を取得しました。",
    id: "ocid1.autonomousdatabase.oc1..rag",
    display_name: "RAG ADB",
    lifecycle_state: "STOPPED",
    db_name: "ragdb",
    cpu_core_count: 2,
    data_storage_size_in_tbs: 1,
    region: "ap-osaka-1",
    ...overrides,
  };
}

test.beforeEach(async ({ page }) => {
  await mockLocalAuth(page);
});

interface AdbMockHandlers {
  info: () => AdbInfoData;
  savedRegion?: () => string;
  onStart?: () => AdbInfoData;
  onStop?: () => AdbInfoData;
  onSaveSettings?: (payload: Record<string, unknown>) => AdbInfoData;
  /** 操作（起動・停止・保存）を失敗させるときの backend の文。null なら成功（#6215）。 */
  failure?: (operation: "start" | "stop" | "settings") => string | null;
}

async function mockDatabaseAndAdb(page: Page, handlers: AdbMockHandlers) {
  const envelope = (data: unknown) => ({
    json: { data, error_messages: [], warning_messages: [] },
  });

  await page.route("**/api/settings/database**", async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();

    const operation = url.pathname.match(/^\/api\/settings\/database\/adb\/(start|stop|settings)$/)?.[1] as
      | "start"
      | "stop"
      | "settings"
      | undefined;
    const failure = operation ? handlers.failure?.(operation) : null;
    if (failure) {
      await route.fulfill({ status: 409, json: { data: null, error_messages: [failure], warning_messages: [] } });
      return;
    }
    if (url.pathname === "/api/settings/database/adb/start") {
      await route.fulfill(envelope(handlers.onStart?.() ?? handlers.info()));
      return;
    }
    if (url.pathname === "/api/settings/database/adb/stop") {
      await route.fulfill(envelope(handlers.onStop?.() ?? handlers.info()));
      return;
    }
    if (url.pathname === "/api/settings/database/adb/settings") {
      const payload = JSON.parse(route.request().postData() || "{}");
      await route.fulfill(envelope(handlers.onSaveSettings?.(payload) ?? handlers.info()));
      return;
    }
    if (url.pathname === "/api/settings/database/wallet/download") {
      // ADB の保存 / 再取得のあとに Wallet の自動取得を試みる（共有画面。#108）。
      await route.fulfill(envelope({ status: "already_configured", settings: databaseSettings }));
      return;
    }
    if (url.pathname === "/api/settings/database/system-tables") {
      await route.fulfill({ json: SYSTEM_TABLES_STATUS_OK });
      return;
    }
    if (url.pathname === "/api/settings/database/adb") {
      await route.fulfill(envelope(handlers.info()));
      return;
    }
    if (url.pathname === "/api/settings/database" && method === "GET") {
      await route.fulfill(envelope({ ...databaseSettings, region: handlers.savedRegion?.() ?? databaseSettings.region }));
      return;
    }

    await route.fulfill(envelope(databaseSettings));
  });
}

test("ADB 管理パネルが情報を表示し起動操作できる", async ({ page }) => {
  let started = false;
  await mockDatabaseAndAdb(page, {
    info: () => adbInfo({ lifecycle_state: started ? "STARTING" : "STOPPED" }),
    onStart: () => {
      started = true;
      return adbInfo({
        status: "accepted",
        message: "データベース 'RAG ADB' の起動を開始しました。",
        lifecycle_state: "STARTING",
      });
    },
  });

  await page.goto("/settings/database");

  await expect(
    page.getByRole("heading", { name: "Autonomous Database 管理" })
  ).toBeVisible();
  await expect(page.getByLabel("ADB OCID")).toHaveValue("ocid1.autonomousdatabase.oc1..rag");
  await expect(page.getByText("OCI ADB: 停止済み")).toBeVisible();
  // 保存は 2 つとも見える文言が「保存」で、読み上げ名の区画の見出しで区別する（#6300）。
  for (const section of ["Autonomous Database 管理", "データベース設定"]) {
    const save = page.getByRole("button", { name: `${section}: 保存`, exact: true });
    await expect(save).toHaveCount(1);
    await expect(save).toHaveText("保存");
  }
  await expect(page.getByRole("button", { name: "DB 接続テスト", exact: true })).toBeVisible();
  // 欄の説明は用途だけ。設定の場所（.env の変数）とサーバーの中の保存先を出さない（#6301）。
  const main = page.getByRole("main");
  await expect(main).toContainText("起動・停止と Wallet の取得の対象にする Autonomous Database です。");
  await expect(main).not.toContainText(/\.env|PLATFORM_|保存先/);

  await page.getByRole("button", { name: "起動", exact: true }).click();

  await expect(page.getByText("OCI ADB: 起動中")).toBeVisible();
  await expect(page.getByText("操作履歴")).toBeVisible();
  // 操作履歴の状態は API の enum ではなく、日本語の StatusBadge で出す（#722）。
  await expect(
    page.locator('[data-status-variant="success"]').filter({ hasText: "受付済み" })
  ).toBeVisible();
  await expect(page.getByText("accepted", { exact: true })).toHaveCount(0);
  await expect(
    page.getByText("データベース 'RAG ADB' の起動を開始しました。")
  ).toBeVisible();
});

test("ADB の情報を取得している間は経過時間付きの読み込み表示を出す", async ({ page }) => {
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await mockDatabaseAndAdb(page, {
    info: () => adbInfo({ lifecycle_state: "AVAILABLE" }),
  });
  // 後から登録した route が先に当たる。ADB の情報の取得だけを止める。
  await page.route("**/api/settings/database/adb", async (route) => {
    await released;
    await route.fallback();
  });

  await page.goto("/settings/database");

  const loading = page.getByTestId("settings-adb-loading");
  await expect(loading).toContainText("Autonomous Database の情報を読み込んでいます");
  await expect(loading).toContainText("経過時間");
  await expect(page.getByRole("button", { name: "停止", exact: true })).toBeDisabled();
  await expectNoPageOverflow(page);

  release();
  await expect(loading).toHaveCount(0);
  await expect(page.getByText("OCI ADB: 起動済み")).toBeVisible();
  await expect(page.getByRole("button", { name: "停止", exact: true })).toBeEnabled();
});

test("ADB の情報の読み込み中は、枠を処理の名前と経過時間の 1 行の高さにする（#7341）", { tag: "@responsive" }, async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await mockDatabaseAndAdb(page, { info: () => adbInfo({ lifecycle_state: "AVAILABLE" }) });
  await page.route("**/api/settings/database/adb", async (route) => {
    await held;
    await route.fallback();
  });
  await page.goto("/settings/database");
  const loading = page.getByTestId("settings-adb-loading");
  await expect(loading).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const label = (await loading.locator("[data-processing-label]").boundingBox())!;
  const timer = (await loading.getByRole("timer").boundingBox())!;
  // 経過時間は処理の名前の右の同じ行。成功後に何も残らない場所なので、枠は 1 行の高さだけにする（375px は名前が 2 行まで）。
  expect(timer.y).toBeLessThan(label.y + label.height);
  expect(timer.x).toBeGreaterThanOrEqual(label.x + label.width);
  expect((await loading.boundingBox())!.height).toBeLessThanOrEqual(66);
  await expectNoPageOverflow(page);
  release();
  await expect(loading).toHaveCount(0);
});

test("ADB 管理パネルで Chicago を保存し再表示できる", async ({ page }, testInfo) => {
  let region = databaseSettings.region;
  let saveCalls = 0;
  let savedPayload: Record<string, unknown> | null = null;
  await mockDatabaseAndAdb(page, {
    savedRegion: () => region,
    info: () => adbInfo({ region }),
    onSaveSettings: (payload) => {
      saveCalls += 1;
      savedPayload = payload;
      region = String(payload.region);
      // 保存の API は保存したことが分かる文を返す（#6454）。
      return adbInfo({ region, message: "設定を保存し、データベース情報を取得しました。" });
    },
  });

  await page.goto("/settings/database");

  const select = page.locator("#adb-region");
  await select.scrollIntoViewIfNeeded();
  await select.click();
  await expect(page.getByRole("option")).toHaveText(["ap-tokyo-1", "ap-osaka-1", "us-chicago-1"]);
  await page.screenshot({ path: testInfo.outputPath("chicago-options.png") });
  await page.getByRole("option", { name: "us-chicago-1" }).click();
  await page.getByRole("button", { name: "Autonomous Database 管理: 保存" }).click();

  await expect.poll(() => saveCalls).toBe(1);
  expect(savedPayload).toEqual({
    adb_ocid: "ocid1.autonomousdatabase.oc1..rag",
    region: "us-chicago-1",
  });
  await expect(page.getByText("操作履歴")).toBeVisible();
  await expect(page.getByText("設定を保存し、データベース情報を取得しました。")).toBeVisible();
  await page.reload();
  await expect(select).toContainText("us-chicago-1");
  await expect(page.getByText(/はサポートしていません/)).toHaveCount(0);
  await select.scrollIntoViewIfNeeded();
  await expectNoPageOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("chicago-saved.png") });
});

test("起動後に lifecycle がポーリングで自動更新される(STARTING→AVAILABLE)", async ({
  page,
}) => {
  let started = false;
  let pollsSinceStart = 0;
  await mockDatabaseAndAdb(page, {
    info: () => {
      if (!started) return adbInfo({ lifecycle_state: "STOPPED" });
      pollsSinceStart += 1;
      // 起動後の最初のポーリングは起動中、その後 AVAILABLE へ遷移。
      return adbInfo({ lifecycle_state: pollsSinceStart >= 2 ? "AVAILABLE" : "STARTING" });
    },
    onStart: () => {
      started = true;
      return adbInfo({
        status: "accepted",
        message: "データベース 'RAG ADB' の起動を開始しました。",
        lifecycle_state: "STARTING",
      });
    },
  });

  await page.goto("/settings/database");

  await expect(page.getByText("OCI ADB: 停止済み")).toBeVisible();
  await page.getByRole("button", { name: "起動", exact: true }).click();
  await expect(page.getByText("OCI ADB: 起動中")).toBeVisible();
  // 起動が終わるまで ADB の設定は変えられない（#7425）。
  const card = page.locator("#adb-management");
  const save = card.getByRole("button", { name: "Autonomous Database 管理: 保存" });
  await expect(save).toBeDisabled();
  await expect(card.locator("#adb-region")).toBeDisabled();

  // クリックや「ADB の最新情報を取得」なしで、ポーリングにより起動済みへ更新される。
  await expect(page.getByText("OCI ADB: 起動済み")).toBeVisible({ timeout: 15000 });
  await expect(save).toBeEnabled();
  await expect(card.locator("#adb-region")).toBeEnabled();
});

test("起動済み ADB を停止操作できる", async ({ page }) => {
  let stopping = false;
  await mockDatabaseAndAdb(page, {
    info: () => adbInfo({ lifecycle_state: stopping ? "STOPPING" : "AVAILABLE" }),
    onStop: () => {
      stopping = true;
      return adbInfo({
        status: "accepted",
        message: "データベース 'RAG ADB' の停止を開始しました。",
        lifecycle_state: "STOPPING",
      });
    },
  });

  await page.goto("/settings/database");

  await expect(page.getByText("OCI ADB: 起動済み")).toBeVisible();

  await page.getByRole("button", { name: "停止", exact: true }).click();

  await expect(page.getByText("OCI ADB: 停止中")).toBeVisible();
  await expect(
    page.getByText("データベース 'RAG ADB' の停止を開始しました。")
  ).toBeVisible();
});

test("ADB の起動・停止・保存の失敗は、操作の行に失敗した操作の文で出し、ほかの操作の失敗を残さない（#6215）", { tag: "@responsive" }, async ({
  page,
}) => {
  let lifecycle = "STOPPED";
  let failing: "start" | "stop" | "settings" | null = "start";
  await mockDatabaseAndAdb(page, {
    info: () => adbInfo({ lifecycle_state: lifecycle }),
    failure: (operation) =>
      operation === failing ? `合成の失敗: ${operation} の要求を受け付けられません。` : null,
  });

  await page.goto("/settings/database");
  const card = page.locator("#adb-management");
  await expect(card.getByText("OCI ADB: 停止済み")).toBeVisible();
  const actions = card.getByRole("group", { name: "Autonomous Database の操作" });
  // 失敗は操作の行（FormActionBar）の status に出す（保存・起動・停止のボタンと同じ行。375px はボタンの直下）。
  const failureStatus = actions.getByRole("alert");

  // 起動の失敗: 起動の文と backend の文を出す。
  await actions.getByRole("button", { name: "起動", exact: true }).click();
  await expect(card.getByRole("alert")).toHaveCount(1);
  await expect(failureStatus).toContainText("Autonomous Database を起動できませんでした。");
  await expect(failureStatus).toContainText("合成の失敗: start の要求を受け付けられません。");
  await expect(card.getByText("ADB の操作に失敗しました。")).toHaveCount(0);
  const saveBox = await actions.getByRole("button", { name: "Autonomous Database 管理: 保存" }).boundingBox();
  const stopBox = await actions.getByRole("button", { name: "停止", exact: true }).boundingBox();
  const failureBox = await failureStatus.boundingBox();
  const actionsBox = await actions.boundingBox();
  expect(saveBox && stopBox && failureBox && actionsBox).toBeTruthy();
  // ボタンの行の中（右）か直下にあり、操作の行の枠からはみ出さない。
  expect(failureBox!.y).toBeGreaterThanOrEqual(saveBox!.y - 1);
  expect(failureBox!.y + failureBox!.height).toBeLessThanOrEqual(actionsBox!.y + actionsBox!.height + 1);
  if (page.viewportSize()!.width >= 640) expect(failureBox!.x).toBeGreaterThanOrEqual(stopBox!.x + stopBox!.width);
  else expect(failureBox!.y).toBeGreaterThanOrEqual(stopBox!.y + stopBox!.height);
  expect(failureBox!.x + failureBox!.width).toBeLessThanOrEqual(actionsBox!.x + actionsBox!.width + 1);
  await expectNoPageOverflow(page);

  // 別の操作（保存）が成功したら、起動の失敗を残さない。
  failing = null;
  lifecycle = "AVAILABLE";
  await actions.getByRole("button", { name: "Autonomous Database 管理: 保存" }).click();
  await expect(card.getByText("OCI ADB: 起動済み")).toBeVisible();
  await expect(card.getByText("Autonomous Database を起動できませんでした。")).toHaveCount(0);
  await expect(card.getByRole("alert")).toHaveCount(0);

  // 停止の失敗: 停止の文だけを出す（起動の文を出さない）。
  failing = "stop";
  await actions.getByRole("button", { name: "停止", exact: true }).click();
  await expect(failureStatus).toContainText("Autonomous Database を停止できませんでした。");
  await expect(failureStatus).toContainText("合成の失敗: stop の要求を受け付けられません。");
  await expect(card.getByText("Autonomous Database を起動できませんでした。")).toHaveCount(0);

  // 保存の失敗: 保存の文だけを出す（停止の文を残さない）。
  failing = "settings";
  await actions.getByRole("button", { name: "Autonomous Database 管理: 保存" }).click();
  await expect(failureStatus).toContainText("Autonomous Database の設定を保存できませんでした。");
  await expect(failureStatus).toContainText("合成の失敗: settings の要求を受け付けられません。");
  await expect(card.getByText("Autonomous Database を停止できませんでした。")).toHaveCount(0);
  await expect(card.getByRole("alert")).toHaveCount(1);
  await expectNoPageOverflow(page);
});

test("OCID 未入力では起動 / 停止できない", async ({ page }) => {
  await mockDatabaseAndAdb(page, {
    info: () =>
      adbInfo({
        status: "not_configured",
        message: "ADB OCID が設定されていません。",
        id: null,
        display_name: null,
        lifecycle_state: null,
        db_name: null,
        cpu_core_count: null,
        data_storage_size_in_tbs: null,
      }),
  });

  // OCID 空の DB 設定を返す
  await page.route("**/api/settings/database", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({
        json: {
          data: { ...databaseSettings, adb_ocid: "" },
          error_messages: [],
          warning_messages: [],
        },
      });
      return;
    }
    // 保存などは先に登録した mock に渡す（実 backend へは流さない）。
    await route.fallback();
  });

  await page.goto("/settings/database");

  await expect(
    page.getByRole("heading", { name: "Autonomous Database 管理" })
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "起動", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "停止", exact: true })).toBeDisabled();
  // 設定の場所（.env の変数）は、未設定で操作できないときの警告にだけ出す（#6301）。
  const adbCard = page.locator("#adb-management");
  await expect(adbCard.getByRole("status")).toContainText(
    "ADB OCID が未設定です。platform/.env の PLATFORM_ORACLE_ADB_OCID に設定してください"
  );
  await expect(adbCard.getByText(/PLATFORM_/)).toHaveCount(1);
  await expect(page.getByLabel("ADB OCID")).toHaveAttribute("placeholder", "未設定");
});
