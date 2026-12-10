
import { countIdentifiers, findIdentifierWrapViolations } from "../../../platform/packages/ui/e2e/identifier-checks";
import { expect, test } from "./fixtures/mock-api";
import { openSidebarNav } from "./fixtures/nav";
import { expectNoPageHorizontalOverflow } from "./fixtures/page-overflow";

// 運用設定 > システムテーブル（#751。RAG / NL2SQL と同じ共通のカード）。
// 旧版の DB（検索・回答プロファイルの割り当ての表が残る）は、削除される内容を確認ダイアログで承認してから更新する。

const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 800 },
  { name: "mobile-375", width: 375, height: 812 },
] as const;

test(
  "全再作成の削除範囲と保持範囲を操作前と最終確認で示し、キャンセルでは削除しない",
  { tag: "@responsive" },
  async ({ page, mockApi }, testInfo) => {
    await page.goto("/settings/system-tables");
    const recreateSection = page.locator('section[aria-labelledby="recreate-system-tables-title"]');
    const deletedData = [
      "実行履歴",
      "保存済みの定義（業務 Agent・スキル・外部接続など）",
      "利用状況の集計データ",
      "ロールの権限と利用できる業務 Agent の割り当て",
    ];
    const preservedData = "3 製品共通のユーザー・ロール（PLATFORM_*）と、RAG / NL2SQL のテーブルは削除しません。";
    for (const data of deletedData) await expect(recreateSection).toContainText(data);
    await expect(recreateSection).toContainText(preservedData);

    const confirmation = recreateSection.getByRole("textbox");
    const recreate = recreateSection.getByRole("button", { name: "すべて再作成", exact: true });
    await confirmation.fill("架空検証用・再作成しない");
    await expect(recreateSection.getByText("不一致", { exact: true })).toBeVisible();
    await expect(recreate).toBeDisabled();
    expect(mockApi.lastRequest("POST", "/api/settings/database/system-tables/initialize")).toBeUndefined();

    await confirmation.fill("RECREATE_AGENT_SYSTEM_TABLES");
    await expect(recreateSection.getByText("確認済み", { exact: true })).toBeVisible();
    await expect(recreate).toBeEnabled();
    await expectNoPageHorizontalOverflow(page);
    await recreateSection.screenshot({ path: testInfo.outputPath("recreate-warning.png") });
    await recreate.click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByRole("heading")).toHaveText("Agent の実行履歴・保存済みの定義・権限の割り当てを削除しますか？");
    for (const data of deletedData) await expect(dialog).toContainText(data);
    await expect(dialog).toContainText(preservedData);
    await expect(dialog).toContainText("復元できません");
    await expect(dialog.getByRole("button", { name: "キャンセル", exact: true })).toBeInViewport();
    await expect(dialog.getByRole("button", { name: "すべて再作成", exact: true })).toBeInViewport();
    await expectNoPageHorizontalOverflow(page);
    await dialog.screenshot({ path: testInfo.outputPath("recreate-confirmation.png") });
    expect(mockApi.lastRequest("POST", "/api/settings/database/system-tables/initialize")).toBeUndefined();
    await dialog.getByRole("button", { name: "キャンセル", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(mockApi.lastRequest("POST", "/api/settings/database/system-tables/initialize")).toBeUndefined();
  },
);

for (const viewport of VIEWPORTS) {
  test.describe(`システムテーブル (${viewport.name})`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
    });

    test("運用設定の先頭にあり、データを消す更新は確認ダイアログで承認してから実行する", async ({ page, mockApi }) => {
      await page.goto("/settings/system-tables");
      await expect(page.getByRole("heading", { name: "システムテーブル管理", level: 1 })).toBeVisible();
      await expect(page.getByText("一部不足").first()).toBeVisible();
      await expect(page.getByText("データを削除する更新があります")).toBeVisible();
      await expect(page.getByText("AGENT_ROLE_BUSINESS_VIEWS").first()).toBeVisible();
      await expectNoPageHorizontalOverflow(page);

      await page.getByRole("button", { name: "作成・更新" }).click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog.getByText("データを削除する更新を実行しますか？")).toBeVisible();
      await dialog.getByRole("button", { name: "削除して更新" }).click();

      await expect(page.getByText("初期化済み").first()).toBeVisible();
      const request = mockApi.lastRequest("POST", "/api/settings/database/system-tables/initialize");
      expect(request?.body).toMatchObject({ recreate: false, allow_destructive: true });
      await expectNoPageHorizontalOverflow(page);
    });
  });
}

test(
  "保存済みのデータを書き換えた後に再起動が要るプロセスは、作成・更新の行に接するカードの案内の枠に残す（#1844・#5183）",
  { tag: "@responsive" },
  async ({ page, mockApi }) => {
    const dispatcher = "実行の dispatcher（python -m app.features.agent.runtime_dispatcher）";
    mockApi.state.systemTablesRestartRequired = {
      message: "保存済みのデータを書き換える migration を適用しました。次のプロセスは再起動してください。",
      processes: [dispatcher],
    };
    await page.goto("/settings/system-tables");
    const initialize = page.getByRole("button", { name: "作成・更新" });
    await initialize.click();
    await page.getByRole("alertdialog").getByRole("button", { name: "削除して更新" }).click();

    const notice = page.getByRole("status").filter({ has: page.getByTestId("system-tables-restart-required") });
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("Agent のシステムテーブルを更新しました。再起動が必要なプロセスがあります");
    await expect(notice.getByRole("listitem")).toHaveText([dispatcher]);
    // 結果はカードの案内の枠 1 か所だけ（Toast と重ねない。messaging.md §10.1）。枠はカードに 1 つで、
    // 作成・更新の行の直前に接して置く（同じ区画の案内は 1 つの枠。messaging.md §3.4.3。#5183）。
    await expect(page.getByRole("region", { name: "通知" }).getByRole("status")).toHaveCount(0);
    await expect(page.locator("#system-tables").locator('[role="status"], [role="alert"]')).toHaveCount(1);
    const actionBox = await initialize.boundingBox();
    const noticeBox = await notice.boundingBox();
    expect(
      actionBox && noticeBox && noticeBox.y + noticeBox.height <= actionBox.y && actionBox.y - (noticeBox.y + noticeBox.height) < 64,
    ).toBeTruthy();
    await expectNoPageHorizontalOverflow(page);

    // 状態を取り直したら消す（次の操作まで残す。messaging.md §10.4）。
    await page.getByRole("button", { name: "最新情報を取得" }).click();
    await expect(notice).toHaveCount(0);
  },
);

test("サイドナビの運用設定は、システムテーブルから始まる（RAG / NL2SQL と同じ。#658）", async ({ page }) => {
  await page.goto("/settings/system-tables");
  // 375px（mobile-375 の project）ではナビはドロワーなので、開いてから見る（#823）。
  const nav = await openSidebarNav(page);
  const operations = nav.getByRole("link", { name: "システムテーブル" });
  await expect(operations).toBeVisible();
  await expect(operations).toHaveAttribute("aria-current", "page");
});

test(
  "台帳が最新でも既存の表に無い列を更新必要として並べ、更新で直らなければ列の名前で止める（#2458）",
  { tag: "@responsive" },
  async ({ page, mockApi }, testInfo) => {
    const missingColumns = [
      { table_name: "AGENT_RUN_FACTS", column_name: "DATA_TOOL_CALLS" },
      { table_name: "AGENT_RUNTIME_CHECKPOINTS", column_name: "WRITER_ID" },
    ];
    // 既定の旧版の DB の応答から、object がそろい台帳も最新の状態を作る。
    const legacy = mockApi.state.systemTables as Record<string, unknown>;
    const present = (rows: unknown) =>
      (rows as Array<Record<string, unknown>>).map((row) => ({ ...row, exists: true }));
    mockApi.state.systemTables = {
      ...legacy,
      status: "outdated",
      applied_versions: legacy.pending_versions,
      pending_versions: [],
      existing_object_count: legacy.expected_object_count,
      existing_table_count: legacy.expected_table_count,
      tables: present(legacy.tables),
      objects: present(legacy.objects),
      pending_destructive_migrations: [],
      missing_objects: [],
      retired_objects: [],
      missing_columns: missingColumns,
    };
    mockApi.state.systemTablesInitializeError = {
      status: 500,
      message:
        "システムテーブル操作後も必須の列が不足しています（AGENT_RUN_FACTS.DATA_TOOL_CALLS, " +
        "AGENT_RUNTIME_CHECKPOINTS.WRITER_ID）。更新を再試行しても直りません。" +
        "配備の手順の既存環境の更新手順を確認してください。",
      errorCode: "SCHEMA_POSTCONDITION_FAILED",
    };

    await page.goto("/settings/system-tables");
    const card = page.locator("#system-tables");
    await expect(card.getByText("更新必要", { exact: true }).first()).toBeVisible();
    const missing = card.getByTestId("system-tables-missing-columns");
    await expect(missing).toContainText("既存のテーブルに必須の列が 2 件ありません");
    await expect(missing.getByRole("listitem")).toHaveText([
      "AGENT_RUN_FACTS.DATA_TOOL_CALLS",
      "AGENT_RUNTIME_CHECKPOINTS.WRITER_ID",
    ]);
    await expectNoPageHorizontalOverflow(page);
    await missing.screenshot({
      path: testInfo.outputPath(`system-tables-missing-columns-${testInfo.project.name}.png`),
    });

    await card.getByRole("button", { name: "作成・更新" }).click();
    const operationAlert = card.getByRole("alert");
    await expect(operationAlert).toHaveCount(1);
    await expect(operationAlert).toContainText("AGENT_RUN_FACTS.DATA_TOOL_CALLS");
    await expect(operationAlert).toContainText("更新を再試行しても直りません");
    // 列は戻っていないので、一覧は残す。
    await expect(missing).toBeVisible();
    await expectNoPageHorizontalOverflow(page);
  },
);

for (const theme of ["light", "dark"] as const) {
  test(`取得エラー後の処理中解除と再試行・操作中の保護（4534・${theme}）`, { tag: "@responsive" }, async ({ page }, testInfo) => {

    await page.addInitScript((value) => { localStorage.setItem("theme", value); }, theme);
    let next: "error" | "ready" | "running" = "error";
    let release: (() => void) | undefined;
    let mutations = 0;
    const data = { status: "ready", schema_head: 1, applied_versions: [1], pending_versions: [], expected_object_count: 1, existing_object_count: 1, expected_table_count: 1, existing_table_count: 1, missing_objects: [], tables: [], operation_state: { status: "idle", operation_kind: null, lease_expires_at: null, last_error_code: null, schema_epoch: 1, updated_at: null } };
    await page.route("**/api/settings/database/system-tables", async (route) => {
      await new Promise<void>((resolve) => { release = resolve; });
      const mode = next;
      await route.fulfill({ status: mode === "error" ? 404 : 200, json: {
        data: mode === "error" ? null : { ...data, operation_state: { ...data.operation_state, status: mode === "running" ? "running" : "idle" } },
        error_messages: mode === "error" ? ["合成の状態取得エラー"] : [], warning_messages: [],
      } });
    });
    await page.route("**/api/settings/database/system-tables/initialize", async (route) => {
      mutations += 1;
      await new Promise<void>((resolve) => { release = resolve; });
      await route.fulfill({ status: 202, json: { data, error_messages: [], warning_messages: [] } });
    });
    const finish = async () => {
      await expect.poll(() => Boolean(release)).toBe(true);
      const resolve = release!; release = undefined; resolve();
    };
    await page.goto("/settings/system-tables");
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; document.documentElement.classList.toggle("dark", value === "dark"); }, theme);
    const card = page.locator("#system-tables");
    await expect(card).toHaveAttribute("aria-busy", "true");
    await finish();
    await expect(card.getByTestId("database-gate-retry")).toBeVisible();
    await card.screenshot({ path: testInfo.outputPath("4534-error.png") });
    await expect(card).toHaveAttribute("aria-busy", "false");
    await expect(card.getByRole("button", { name: "作成・更新", exact: true })).toHaveCount(0);
    next = "ready";
    await card.getByTestId("database-gate-retry").click();
    await expect(card).toHaveAttribute("aria-busy", "true");
    await finish();
    await expect(card).toHaveAttribute("aria-busy", "false");
    const initialize = card.getByRole("button", { name: "作成・更新", exact: true });
    await expect(initialize).toBeEnabled();
    await expect(card.getByRole("button", { name: "すべて再作成", exact: true })).toBeDisabled();
    next = "error";
    await card.getByRole("button", { name: "最新情報を取得", exact: true }).click();
    await expect(card).toHaveAttribute("aria-busy", "true");
    await expect(initialize).toBeDisabled();
    await finish();
    await expect(card).toHaveAttribute("aria-busy", "false");
    await expect(initialize).toBeDisabled();
    await expect(card.getByRole("textbox")).toBeDisabled();
    next = "running";
    await card.getByTestId("database-gate-retry").click();
    await finish();
    await expect(card.getByText("操作中", { exact: true })).toBeVisible();
    await expect(card).toHaveAttribute("aria-busy", "true");
    await expect(initialize).toBeDisabled();
    next = "ready";
    await card.getByRole("button", { name: "最新情報を取得", exact: true }).click();
    await finish();
    await expect(initialize).toBeEnabled();
    await initialize.click();
    await expect.poll(() => mutations).toBe(1);
    await expect(card).toHaveAttribute("aria-busy", "true");
    await expect(initialize).toBeDisabled();
    await finish();
    await expect(card).toHaveAttribute("aria-busy", "false");
    await expect(initialize).toBeEnabled();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    const notifications = page.getByRole("region", { name: "通知", exact: true });
    const closeNotices = notifications.getByRole("button", { name: "閉じる", exact: true });
    while (await closeNotices.count()) await closeNotices.first().click();
    await page.getByRole("heading", { level: 1 }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("4534-success.png") });
    expect(mutations).toBe(1); // すべて合成route、実DDLなし。
  });
}

// ---- 後台の作成・更新と止まった操作（#5278） --------------------------------------------------

test(
  "外で始まった作成・更新も「作成・更新」を回し、ボタンの行の直下に実行中と経過を出し、lease の期限を過ぎたら止まった可能性を出す（#5278）",
  { tag: "@responsive" },
  async ({ page, mockApi }, testInfo) => {
    const legacy = mockApi.state.systemTables as Record<string, unknown>;
    const operationState = legacy.operation_state as Record<string, unknown>;
    mockApi.state.systemTables = {
      ...legacy,
      operation_state: {
        ...operationState,
        status: "running",
        operation_kind: "initialize",
        started_at: new Date(Date.now() - 5_000).toISOString(),
        lease_expires_at: new Date(Date.now() + 900_000).toISOString(),
      },
    };
    await page.goto("/settings/system-tables");
    const card = page.locator("#system-tables");
    const initialize = card.getByRole("button", { name: "作成・更新", exact: true });
    await expect(initialize).toHaveAttribute("aria-busy", "true");
    await expect(initialize).toHaveAttribute("aria-disabled", "true");
    await expect(initialize).toHaveText("作成・更新");
    const progress = card.getByTestId("system-tables-operation-progress");
    await expect(progress).toHaveAttribute("data-processing-placement", "action");
    await expect(progress.locator("[data-processing-label]")).toHaveText("作成・更新を実行中");
    await expect(card.getByTestId("system-tables-operation-progress-timer")).toHaveText(/^経過時間00:0\d$/);
    await expect(card.locator("svg.animate-spin:visible")).toHaveCount(1);
    await expectNoPageHorizontalOverflow(page);
    await progress.screenshot({ path: testInfo.outputPath("running.png") });

    // 異常終了で lease の期限を過ぎた（状態は stale）。回さず、止まった可能性を出し、再実行できる。
    mockApi.state.systemTables = {
      ...legacy,
      operation_state: {
        ...operationState,
        status: "stale",
        operation_kind: "initialize",
        started_at: new Date(Date.now() - 20 * 60_000).toISOString(),
        lease_expires_at: new Date(Date.now() - 5 * 60_000).toISOString(),
      },
    };
    await card.getByRole("button", { name: "最新情報を取得", exact: true }).click();
    await expect(card.getByTestId("system-tables-stale-operation")).toContainText("前回の操作が止まった可能性があります");
    await expect(card.getByText("停止の可能性", { exact: true })).toBeVisible();
    await expect(initialize).not.toHaveAttribute("aria-busy", "true");
    await expect(initialize).toBeEnabled();
    await expect(progress).toHaveCount(0);
    await expectNoPageHorizontalOverflow(page);
    // HNSW 索引を持たない製品は vector memory の見積もりを出さない。
    await expect(card.getByTestId("system-tables-vector-memory")).toHaveCount(0);
  },
);

// #6299: 上段のカード・一覧の識別子（migration の名前・オブジェクト名）は、語の途中で折らない（合成の長い名前）。
for (const viewport of [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile-375", width: 375, height: 812 },
] as const) {
  test(`システムテーブルの識別子は区切りの位置でだけ折る (${viewport.name})`, async ({ page, mockApi }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const migration = "20261101_014_synthetic_long_migration_name_for_wrap_check";
    mockApi.state.systemTables = {
      ...mockApi.state.systemTables,
      schema_head: migration,
      pending_versions: ["20261101_013_synthetic_previous_migration", migration],
    };
    await page.goto("/settings/system-tables");
    const card = page.locator("#system-tables");
    await expect(card.getByText(migration, { exact: true }).first()).toBeVisible();
    await card.getByText(/管理オブジェクトの詳細を表示/).click();
    await expect(card.getByRole("table")).toBeVisible();
    const screenshotDir = process.env.IDENTIFIER_SCREENSHOT_DIR;
    if (screenshotDir) {
      await page.screenshot({ path: `${screenshotDir}/agent-system-tables-${viewport.name}.png`, animations: "disabled" });
    }
    expect(await countIdentifiers(page, "#system-tables")).toBeGreaterThanOrEqual(4);
    expect(await findIdentifierWrapViolations(page, "#system-tables")).toEqual([]);
    await expectNoPageHorizontalOverflow(page);
  });
}
