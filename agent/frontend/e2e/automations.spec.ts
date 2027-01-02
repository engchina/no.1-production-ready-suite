import { failDatabaseReads } from "./fixtures/read-failure";
import type { Page } from "@playwright/test";

import { LOCAL_CURRENT_USER, dbUser } from "./fixtures/auth";
import { MOCK_NOW, RUNTIME_STORAGE_MEMORY, expect, test, type MockApi } from "./fixtures/mock-api";
import { expandSidebarSections, openSidebarNav } from "./fixtures/nav";
import { chooseSelectFieldOption } from "./fixtures/select-field";
import { expectNoPageHorizontalOverflow } from "./fixtures/page-overflow";

// #784: 業務 Agent の自動実行（スケジュール。トリガーはスケジュールだけ。#1799）。

const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile-375", width: 375, height: 812 },
];

async function useTheme(page: Page, theme: "light" | "dark") {
  await page.addInitScript((value) => {
    window.localStorage.setItem("production-ready-suite.ui", JSON.stringify({ state: { theme: value }, version: 0 }));
  }, theme);
}

function seedAutomation(mockApi: MockApi, overrides: Record<string, unknown> = {}) {
  mockApi.state.automations.push({
    id: "auto-seeded",
    agent_id: "default",
    name: "毎朝の売上の要約",
    goal: "昨日の売上を要約してください。",
    enabled: true,
    schedule: { frequency: "daily", time: "09:00", weekdays: [0], minute: 0, timezone: "Asia/Tokyo" },
    run_as_user_uuid: "local",
    created_by_user_uuid: "local",
    next_run_at: MOCK_NOW,
    last_run_at: null,
    last_run_id: null,
    last_trigger: null,
    last_result: null,
    last_message: null,
    created_at: MOCK_NOW,
    updated_at: MOCK_NOW,
    ...overrides,
  });
}

for (const viewport of VIEWPORTS) {
  for (const theme of ["light", "dark"] as const) {
    test(`スケジュールの自動実行を作り、一覧に次回とスケジュールを出す (${viewport.name}, ${theme})`, { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await useTheme(page, theme);
      // 既定の時間帯はブラウザではなくシステムの設定の時間帯（/api/auth/me の timezone。#3265）。
      mockApi.setCurrentUser({ ...LOCAL_CURRENT_USER, timezone: "UTC" });
      await page.goto("/automations");
      await expect(page.getByRole("heading", { name: "自動実行", level: 1 })).toBeVisible();
      await expect(page.getByText("自動実行はまだありません")).toBeVisible();

      await page.getByRole("button", { name: "自動実行を作成" }).first().click();
      await expect(page).toHaveURL(/\/automations\?id=new$/);
      // トリガーはスケジュールだけなので、種類の選択は出さず、スケジュールの設定だけを出す（#1799）。
      await expect(page.getByRole("heading", { name: "スケジュール", level: 2 })).toBeVisible();
      await expect(page.getByRole("radio")).toHaveCount(0);
      // 必須の入力が無ければ保存しない。
      await page.getByRole("button", { name: "作成", exact: true }).first().click();
      await expect(page.getByText("名前を入力してください。")).toBeVisible();
      await expect(page.getByText("指示を入力してください。")).toBeVisible();

      await page.getByLabel("名前").fill("週次の品質の点検");
      await page.locator("#automation-goal").fill("先週の不良率を確認し、基準を超えたラインを報告してください。");
      await chooseSelectFieldOption(page.locator("#automation-frequency"), "weekly");
      await page.getByRole("checkbox", { name: "水" }).check();
      // 淡い面の印（data-surface-tint）は選んだ曜日だけ（未選択は白い面。#5522）。
      await expect(page.locator("label").filter({ has: page.getByRole("checkbox", { name: "水" }) })).toHaveAttribute("data-surface-tint", "accent");
      await expect(page.locator("label").filter({ has: page.getByRole("checkbox", { name: "火" }) })).not.toHaveAttribute("data-surface-tint");
      await page.getByLabel("時刻").fill("08:30");
      await page.screenshot({ path: testInfo.outputPath(`automation-editor-${viewport.name}-${theme}.png`), fullPage: true });
      await page.getByRole("button", { name: "作成", exact: true }).first().click();

      await expect(page.getByText("自動実行を作成しました")).toBeVisible();
      await expect(page).toHaveURL(/\/automations\?id=auto-1$/);
      const body = mockApi.lastRequest("POST", "/api/automations")?.body as Record<string, unknown>;
      expect(body).toMatchObject({
        agent_id: "default",
        name: "週次の品質の点検",
        enabled: true,
        schedule: { frequency: "weekly", time: "08:30", weekdays: [0, 2], minute: 0, timezone: "UTC" },
      });
      expect(body).not.toHaveProperty("trigger");
      await expect(page.getByTestId("automation-next")).toContainText("次回の実行");

      await page.getByRole("button", { name: "一覧へ戻る" }).last().click();
      const row = page.getByRole("table", { name: "自動実行の一覧" }).getByRole("row", { name: /週次の品質の点検/ });
      await expect(row).toContainText("毎週 月・水 08:30");
      await expect(row).toContainText("有効");
      await expectNoPageHorizontalOverflow(page);
      await page.screenshot({ path: testInfo.outputPath(`automations-${viewport.name}-${theme}.png`), fullPage: true });
    });
  }
}

test("保存したスケジュールを編集し、次回と一覧のスケジュールを更新する", async ({ page, mockApi }) => {
  seedAutomation(mockApi);
  await page.goto("/automations?id=auto-seeded");
  await expect(page.getByRole("heading", { name: "毎朝の売上の要約", level: 1 })).toBeVisible();
  await expect(page.getByTestId("automation-schedule")).toBeVisible();
  await expect(page.getByTestId("automation-next")).toContainText("次回の実行");

  await chooseSelectFieldOption(page.locator("#automation-frequency"), "hourly");
  await page.getByLabel("分", { exact: true }).fill("15");
  // 未保存の変更があるあいだは、保存済みの次回を出さない。
  await expect(page.getByTestId("automation-next")).toHaveCount(0);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("自動実行を保存しました")).toBeVisible();
  const body = mockApi.lastRequest("PUT", "/api/automations/auto-seeded")?.body as Record<string, unknown>;
  expect(body).toMatchObject({ schedule: { frequency: "hourly", minute: 15 } });
  expect(body).not.toHaveProperty("trigger");
  await expect(page.getByTestId("automation-next")).toContainText("次回の実行");

  await page.getByRole("button", { name: "一覧へ戻る" }).last().click();
  const row = page.getByRole("table", { name: "自動実行の一覧" }).getByRole("row", { name: /毎朝の売上の要約/ });
  await expect(row).toContainText("毎時 15 分");
  // 列は desktop で出し、狭い画面は名前の下の補足に「スケジュール 毎時 15 分」と畳む（#6297）。
  await expect(page.getByRole("table", { name: "自動実行の一覧" })).toContainText("スケジュール");
});

test("一覧から今すぐ実行し、実行履歴に出す。未保存の離脱を確かめ、削除できる", async ({ page, mockApi }) => {
  seedAutomation(mockApi);
  await page.goto("/automations");
  await page.getByTestId("automation-row-actions-auto-seeded").click();
  await page.getByRole("menuitem", { name: "今すぐ実行" }).click();
  await expect(page.getByText("実行を開始しました")).toBeVisible();
  expect(mockApi.lastRequest("POST", "/api/automations/auto-seeded/run")).toBeDefined();

  await page.getByRole("table", { name: "自動実行の一覧" }).getByRole("link", { name: /毎朝の売上の要約/ }).click();
  // 前回は「実行を作った」ことではなく、前回の Run の今の状態（#1812）。
  await expect(page.getByTestId("automation-last")).toContainText("待機中");
  await expect(page.getByTestId("automation-last")).toContainText("前回の実行");
  await expect(page.getByTestId("automation-last")).not.toContainText("実行を作りました。");
  const history = page.getByRole("table", { name: "実行履歴" });
  await expect(history).toContainText("今すぐ実行");
  await expect(history).toContainText("run-auto-1");
  // 件数は共有の ListToolbar の 1 か所（#4558）。
  await expect(page.getByTestId("automation-history-toolbar")).toContainText("全 1 件");

  await page.getByLabel("名前").fill("毎朝の売上の要約（改）");
  await page.getByRole("button", { name: "一覧へ戻る" }).last().click();
  const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
  await expect(dialog.getByText("変更を破棄しますか")).toBeVisible();
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await page.getByRole("button", { name: "変更を破棄" }).click();
  await expect(page.getByLabel("名前")).toHaveValue("毎朝の売上の要約");

  const actions = page.getByTestId("automation-actions");
  await expect(actions).toBeVisible();
  const deleteButton = actions.getByRole("button", { name: "削除" });
  if (await deleteButton.count()) {
    await deleteButton.click();
  } else {
    await page.getByTestId("automation-actions-more").click();
    await page.getByRole("menuitem", { name: "削除" }).click();
  }
  await expect(dialog.getByText("「毎朝の売上の要約」を削除しますか?")).toBeVisible();
  await dialog.getByRole("button", { name: "削除", exact: true }).click();
  await expect(page.getByText("自動実行を削除しました")).toBeVisible();
  await expect(page).toHaveURL(/\/automations$/);
});

test("詳細を開いたまま、実行の終わりが実行履歴と「前回」に出る。終わった後は取り直さない（#7680）", async ({ page, mockApi }) => {
  await page.clock.install();
  seedAutomation(mockApi);
  await page.goto("/automations?id=auto-seeded");
  await expect(page.getByLabel("名前")).toHaveValue("毎朝の売上の要約");
  const reads = () =>
    mockApi.requests.filter((request) => request.method === "GET" && request.path === "/api/automations/auto-seeded").length;
  // 実行が無いあいだは取り直さない。
  const idle = reads();
  await page.clock.runFor(20_000);
  expect(reads()).toBe(idle);

  await page.getByRole("button", { name: "今すぐ実行" }).click();
  const history = page.getByRole("table", { name: "実行履歴" });
  await expect(history).toContainText("待機中");
  await page.getByLabel("名前").fill("書きかけの名前");
  const [automation] = mockApi.state.automations;
  const [run] = mockApi.state.automationRuns["auto-seeded"];
  for (const [status, label] of [["waiting_approval", "承認待ち"], ["running", "実行中"], ["completed", "完了"]]) {
    run.status = status;
    automation.last_run_status = status;
    await page.clock.runFor(5_000);
    await expect(history).toContainText(label);
    await expect(page.getByTestId("automation-last")).toContainText(label);
  }
  // 取り直しで書きかけの入力を消さない。
  await expect(page.getByLabel("名前")).toHaveValue("書きかけの名前");
  const done = reads();
  await page.clock.runFor(20_000);
  expect(reads()).toBe(done);
});

test("削除の応答を待つ間に別の画面へ移っても、一覧へ引き戻さない（#7531）", async ({ page, mockApi }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "選択の持ち方は幅で変わらない");
  seedAutomation(mockApi);
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/automations/auto-seeded", async (route) => {
    if (route.request().method() === "DELETE") await held;
    return route.fallback();
  });
  await page.goto("/automations?id=auto-seeded");
  const actions = page.getByTestId("automation-actions");
  const deleteButton = actions.getByRole("button", { name: "削除" });
  const overflow = actions.getByRole("button", { name: "その他の操作" });
  await expect(deleteButton.or(overflow).first()).toBeVisible();
  if (await deleteButton.isVisible()) await deleteButton.click();
  else {
    await overflow.click();
    await page.getByRole("menuitem", { name: "削除" }).click();
  }
  await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: "削除", exact: true }).click();
  const sidebar = await openSidebarNav(page);
  await expandSidebarSections(sidebar);
  await sidebar.locator('a[href="/runs"]').click();
  await expect(page.getByRole("heading", { level: 1, name: "実行履歴" })).toBeVisible();
  release();
  await expect(page.getByText("自動実行を削除しました")).toBeVisible();
  await expect(page).toHaveURL(/\/runs$/);
});

test("今すぐ実行を開始できないときは、操作の見出しと backend の理由を出す（#6214）", async ({ page, mockApi }) => {
  seedAutomation(mockApi);
  // 開始できない回は、backend が 200 の応答の `result` と `message`（理由）で返す。
  await page.route("**/api/automations/auto-seeded/run", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        data: { run_id: null, result: "failed_to_start", message: "業務 Agent が無効のため、実行を開始できません。" },
        error_messages: [],
        warning_messages: [],
      }),
    }),
  );
  await page.goto("/automations");
  await page.getByTestId("automation-row-actions-auto-seeded").click();
  await page.getByRole("menuitem", { name: "今すぐ実行" }).click();
  // 行メニューの操作には固定の面が無いので danger の通知。見出しは失敗した操作、補足は応答の理由。
  const notice = page.getByRole("region", { name: "通知", exact: true }).getByRole("alert");
  await expect(notice).toContainText("今すぐ実行を開始できませんでした");
  await expect(notice).toContainText("業務 Agent が無効のため、実行を開始できません。");
  await expect(page.getByText("操作を完了できませんでした", { exact: false })).toHaveCount(0);
  await expect(page.getByText("実行を開始しました")).toHaveCount(0);
});

for (const viewport of VIEWPORTS) {
  test(`実行履歴は共有の件数を出し、10 件に切り詰めたときは全体の件数を添える（#4558） (${viewport.name})`, async ({ page, mockApi }, testInfo) => {
    seedAutomation(mockApi);
    mockApi.state.automationRuns["auto-seeded"] = Array.from({ length: 12 }, (_, index) => ({
      run_id: `run-auto-${12 - index}`,
      status: "completed",
      trigger: "schedule",
      created_at: MOCK_NOW,
      updated_at: MOCK_NOW,
    }));
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/automations?id=auto-seeded");
    const history = page.getByRole("table", { name: "実行履歴" });
    await expect(history.locator("tbody tr")).toHaveCount(10);
    const toolbar = page.getByTestId("automation-history-toolbar");
    await expect(toolbar).toContainText("10 件（全 12 件）");
    // 件数は表の上に置く。
    const toolbarBox = await toolbar.boundingBox();
    const tableBox = await history.boundingBox();
    expect(toolbarBox && tableBox && toolbarBox.y + toolbarBox.height <= tableBox.y).toBe(true);
    await expectNoPageHorizontalOverflow(page);
    await page.getByRole("heading", { name: "実行履歴" }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`automation-history-${viewport.name}.png`) });
  });
}

test("Agent 管理の権限が無い利用者は閲覧だけ", async ({ page, mockApi }) => {
  seedAutomation(mockApi, { last_result: "skipped", last_run_at: MOCK_NOW, last_message: "前回の実行が終わっていないため、この回は実行しませんでした。" });
  mockApi.setCurrentUser(dbUser({ permissions: ["menu.automations"] }));
  // 自動実行の一覧は利用者の対象範囲の業務 Agent のものだけ（backend の list_automations。#1113）。
  mockApi.state.auth.currentUser!.allowed_agent_ids = ["default"];
  await page.goto("/automations");
  await expect(page.getByRole("button", { name: "自動実行を作成" })).toHaveCount(0);
  const row = page.getByRole("table", { name: "自動実行の一覧" }).getByRole("row", { name: /毎朝の売上の要約/ });
  await expect(row).toContainText("飛ばした");
  await expect(page.getByTestId("automation-row-actions-auto-seeded")).toHaveCount(0);

  await row.getByRole("link", { name: /毎朝の売上の要約/ }).click();
  await expect(page.getByLabel("名前")).toBeDisabled();
  await expect(page.getByRole("button", { name: "保存", exact: true })).toHaveCount(0);
});

test("保存先が無いときは知らせ、読み込み中は経過時間を出す", async ({ page, mockApi }) => {
  mockApi.state.automationsPersistent = false;
  mockApi.state.runtimeStorage = { ...RUNTIME_STORAGE_MEMORY };
  await page.route("**/api/automations", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await route.fallback();
  });
  await page.goto("/automations");
  await expect(page.getByTestId("automations-loading")).toContainText("自動実行を読み込んでいます");
  await expect(page.getByTestId("storage-not-persistent-notice")).toContainText(
    "作成・変更した内容は、バックエンドの再起動で消えます"
  );
});

// #1812: 前回は Run を作ったことではなく、前回の Run の今の状態（実行履歴と同じ語）を出し、Run の詳細へ移れる。
const LAST_RESULTS = [
  { id: "auto-completed", name: "完了した自動実行", fields: { last_result: "created", last_run_id: "run-1812-completed", last_run_status: "completed" }, label: "完了" },
  { id: "auto-failed", name: "失敗した自動実行", fields: { last_result: "created", last_run_id: "run-1812-failed", last_run_status: "failed" }, label: "失敗" },
  { id: "auto-waiting", name: "承認待ちの自動実行", fields: { last_result: "created", last_run_id: "run-1812-waiting", last_run_status: "waiting_approval" }, label: "承認待ち" },
  { id: "auto-not-started", name: "開始できなかった自動実行", fields: { last_result: "failed_to_start", last_message: "実行する利用者に実行の権限がありません。" }, label: "開始できず" },
  { id: "auto-gone", name: "記録の無い自動実行", fields: { last_result: "created", last_run_id: "run-1812-gone", last_run_status: null }, label: "記録なし" },
];

for (const viewport of VIEWPORTS) {
  test(`前回に Run の最終の状態を出し、前回の実行を開ける (${viewport.name})`, async ({ page, mockApi }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    for (const item of LAST_RESULTS) {
      seedAutomation(mockApi, {
        id: item.id,
        name: item.name,
        last_run_at: MOCK_NOW,
        last_trigger: "schedule",
        last_message: "実行を作りました。",
        ...item.fields,
      });
    }
    await page.goto("/automations");
    await expect(page.getByRole("table", { name: "自動実行の一覧" })).toBeVisible();
    for (const item of LAST_RESULTS) {
      // 状態は色だけでなく語で出す（実行履歴と同じ語）。
      await expect(page.getByTestId(`automation-last-${item.id}`)).toContainText(item.label);
    }
    await expectNoPageHorizontalOverflow(page);

    await page.goto("/automations?id=auto-failed");
    const last = page.getByTestId("automation-last");
    await expect(last).toContainText("失敗");
    await expect(last).toContainText("前回の実行");
    await expect(last).not.toContainText("実行を作りました。");
    const link = page.getByTestId("automation-last-run-link");
    await expect(link).toHaveAttribute("href", /\/runs\?id=run-1812-failed$/);
    await expectNoPageHorizontalOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`automation-last-${viewport.name}.png`), fullPage: true });
    await link.click();
    await expect(page).toHaveURL(/\/runs\?id=run-1812-failed$/);

    // Run を作れなかった回は理由を出し、開く実行は無い。
    await page.goto("/automations?id=auto-not-started");
    await expect(page.getByTestId("automation-last")).toContainText("開始できず");
    await expect(page.getByTestId("automation-last")).toContainText("実行する利用者に実行の権限がありません。");
    await expect(page.getByTestId("automation-last-run-link")).toHaveCount(0);

    // Run の記録が無い（保存期間を過ぎた）回は「記録なし」で、開く実行は無い。
    await page.goto("/automations?id=auto-gone");
    await expect(page.getByTestId("automation-last")).toContainText("記録なし");
    await expect(page.getByTestId("automation-last-run-link")).toHaveCount(0);
  });
}

// #1813: 自動実行は無人なので承認が要るツールを呼ばない。編集画面で使えないツールを警告し、ツール権限へ案内する。
for (const viewport of VIEWPORTS) {
  test(`承認が要るツールを自動実行で使えないと警告し、ツール権限へ案内する (${viewport.name})`, async ({ page, mockApi }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    mockApi.state.automationApprovalTools.default = ["crm__update_order"];
    await page.goto("/automations?id=new");
    const notice = page.getByTestId("automation-approval-tools");
    await expect(notice).toContainText("自動実行ではこのツールは使えません");
    await expect(notice.getByRole("list", { name: "承認が要るツール" })).toContainText("crm__update_order");
    await expect(notice).toContainText("確かめられなかった点として回答します");
    const open = page.getByTestId("automation-open-tool-policy");
    await expect(open).toHaveAttribute("href", /\/settings\/tool-policy$/);
    await expectNoPageHorizontalOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`automation-approval-tools-${viewport.name}.png`), fullPage: true });
    await open.click();
    await expect(page).toHaveURL(/\/settings\/tool-policy$/);
  });
}

test("承認が要るツールが無い業務 Agent では警告を出さず、確かめられない接続は理由を出す", async ({ page, mockApi }) => {
  seedAutomation(mockApi);
  await page.goto("/automations?id=auto-seeded");
  await expect(page.getByLabel("名前")).toHaveValue("毎朝の売上の要約");
  expect(mockApi.lastRequest("GET", "/api/automations/agents/default/approval-tools")).toBeDefined();
  await expect(page.getByTestId("automation-approval-tools")).toHaveCount(0);

  mockApi.state.automationApprovalWarnings.default = ["MCP 接続「データ問い合わせ（NL2SQL）」のツールを取得できません: 接続できません"];
  await page.reload();
  const notice = page.getByTestId("automation-approval-tools");
  await expect(notice).toContainText("ツールを確かめられませんでした");
  await expect(notice).toContainText("MCP 接続「データ問い合わせ（NL2SQL）」のツールを取得できません");
  await expect(page.getByTestId("automation-open-tool-policy")).toHaveCount(0);
});

test("Agent 管理の権限が無い利用者には、ツール権限の変更を管理者に頼むよう案内する", async ({ page, mockApi }) => {
  seedAutomation(mockApi);
  mockApi.state.automationApprovalTools.default = ["crm__update_order"];
  mockApi.setCurrentUser(dbUser({ permissions: ["menu.automations"] }));
  mockApi.state.auth.currentUser!.allowed_agent_ids = ["default"];
  await page.goto("/automations?id=auto-seeded");
  const notice = page.getByTestId("automation-approval-tools");
  await expect(notice).toContainText("crm__update_order");
  await expect(notice).toContainText("管理者が変更できます");
  await expect(page.getByTestId("automation-open-tool-policy")).toHaveCount(0);
});

// #4571: 選択欄（業務 Agent・頻度。共有の SelectField のボタン）にキーボードで移ると、フォーカスの outline が出る
// （README §4「フォーカスの表示」。枠線の色が 1px 変わるだけにしない）。
for (const viewport of VIEWPORTS) {
  for (const theme of ["light", "dark"] as const) {
    test(`自動実行の詳細の選択欄はキーボードのフォーカスを outline で示す (${viewport.name}, ${theme})`, async ({ page, mockApi }, testInfo) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await useTheme(page, theme);
      seedAutomation(mockApi);
      await page.goto("/automations?id=auto-seeded");
      await expect(page.getByRole("heading", { name: "毎朝の売上の要約", level: 1 })).toBeVisible();

      const results = [];
      for (const [before, select] of [
        ["#automation-name", "#automation-agent"],
        ['[role="switch"]', "#automation-frequency"],
      ] as const) {
        // 前の欄から Tab で移る（キーボードの操作なので :focus-visible になる）。
        await page.locator(before).first().focus();
        await page.keyboard.press("Tab");
        const trigger = page.locator(select);
        await expect(trigger).toBeFocused();
        await page.screenshot({ path: testInfo.outputPath(`automation-focus${select.replace("#automation", "")}-${viewport.name}-${theme}.png`) });
        results.push(
          await trigger.evaluate((element) => {
            const style = getComputedStyle(element);
            return {
              id: element.id,
              focusVisible: element.matches(":focus-visible"),
              outline: style.outlineStyle !== "none" && parseFloat(style.outlineWidth) >= 2,
            };
          })
        );
      }
      expect(results).toEqual([
        { id: "automation-agent", focusVisible: true, outline: true },
        { id: "automation-frequency", focusVisible: true, outline: true },
      ]);
    });
  }
}


test("詳細の読み取り失敗を対象なしと見せず、再試行で回復する", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  mockApi.state.automations.push({ id: "synthetic-detail", agent_id: "default", name: "合成の自動実行 A", goal: "合成の確認", enabled: false, schedule: { frequency: "daily", time: "09:00", weekdays: [], minute: 0, timezone: "Asia/Tokyo" }, run_as_user_uuid: "local", created_by_user_uuid: "local", created_at: MOCK_NOW, updated_at: MOCK_NOW });
  const failure = await failDatabaseReads(page, "/api/automations/synthetic-detail");
  await page.goto("/automations?id=synthetic-detail");
  const panel = page.getByTestId("automationspage-detail-load-failed");
  await expect(panel).toBeVisible();
  // 失敗の間も画面の見出し（PageHeader）を保つ（#5522）。
  await expect(page.getByRole("heading", { name: "自動実行", level: 1 })).toBeVisible();
  await expect(page.getByText("見つかりません", { exact: false })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("detail-read-failure.png") });
  failure.recover();
  await panel.getByRole("button", { name: "再試行", exact: true }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "合成の自動実行 A", level: 1 })).toBeVisible();
  await expectNoPageHorizontalOverflow(page);
});

// #5937: 一覧の読み取りの失敗は、ほかの一覧と同じ領域の失敗の表示（帯・「再試行」・閉じた「詳細」）。
// 読めなかった一覧を 0 件と見せず、前回の一覧があれば残していつの内容かを示す（messaging.md §3.6.1）。
test("一覧を読めなかったときは 0 件と見せず再試行で回復し、前回の一覧があれば残す", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  seedAutomation(mockApi);
  const failure = await failDatabaseReads(page, "/api/automations");
  await page.goto("/automations");
  // 取得は自動の再試行（1 秒・2 秒）の後に失敗になる。
  const failed = page.getByTestId("automations-load-failed");
  await expect(failed).toBeVisible({ timeout: 15_000 });
  const alert = failed.getByRole("alert");
  await expect(alert).toHaveAttribute("data-failure-layout", "region");
  await expect(alert.locator("details")).not.toHaveAttribute("open", "");
  await expect(page.getByText("自動実行はまだありません")).toHaveCount(0);
  // 読み取れていない間は作らない。
  await expect(page.getByRole("button", { name: "自動実行を作成" })).toBeDisabled();
  await expectNoPageHorizontalOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("list-read-failure.png") });

  failure.recover();
  await failed.getByRole("button", { name: "再試行", exact: true }).click();
  await expect(failed).toHaveCount(0);
  const row = page.getByRole("link", { name: /毎朝の売上の要約/ });
  await expect(row).toBeVisible();

  // 画面に戻ったときの取り直し（window focus）が失敗しても、前回の一覧を残す。
  const refetchFailure = await failDatabaseReads(page, "/api/automations");
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  const stale = page.getByTestId("automations-load-stale");
  await expect(stale).toContainText("時点の内容を表示しています", { timeout: 15_000 });
  await expect(row).toBeVisible();
  await expect(failed).toHaveCount(0);
  await expectNoPageHorizontalOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("list-read-stale.png") });
  refetchFailure.recover();
  await stale.getByRole("button", { name: "再試行", exact: true }).click();
  await expect(stale).toHaveCount(0);
  await expect(row).toBeVisible();
});

test("業務 Agent への指示は、普通の欄とは別の全幅の区画に置く（#4847・#5851）", async ({ page }) => {
  for (const width of [1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/automations?id=new");
    const goal = page.locator("#automation-goal");
    await expect(goal).toBeVisible();
    const metrics = await goal.evaluate((node) => {
      const grid = node.closest<HTMLElement>("[data-form-grid]")!;
      const parent = grid.parentElement!;
      const style = getComputedStyle(parent);
      return {
        grid: grid.getAttribute("data-form-grid-width"),
        width: node.getBoundingClientRect().width,
        available: parent.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight),
      };
    });
    expect(metrics.grid, `${width}px`).toBe("full");
    expect(Math.abs(metrics.width - metrics.available), `${width}px`).toBeLessThanOrEqual(2);
    // 名前は普通の欄なので、60rem の FormGrid のまま。
    expect(await page.locator("#automation-name").evaluate((node) => node.closest("[data-form-grid]")?.getAttribute("data-form-grid-width"))).toBe("form");
  }
});
