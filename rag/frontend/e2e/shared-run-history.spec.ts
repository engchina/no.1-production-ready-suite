import { agentChatRun, mockAgentChat } from "../../../platform/packages/ui/e2e/agent-chat-scenario";
import { mockRunHistory, runHistoryRows } from "../../../platform/packages/ui/e2e/run-history-scenario";
import { mockRunDetails, RUN_DETAIL_PROGRESS, runDetailRows, traceStep } from "../../../platform/packages/ui/e2e/run-detail-scenario";
import { expectNoPageOverflow, mockAuthUser, mockDatabaseReady } from "./_helpers";
import { expect, test, type Page } from "./fixtures/test";

// #7353: 3 製品で同じ実行履歴（D-7348）。チャットの実行は、この製品の中で同じ詳細の画面を開く。

async function open(page: Page) {
  await mockDatabaseReady(page);
  await mockAuthUser(page, { permissions: ["menu.history"], is_system_admin: false });
  await mockRunHistory(page, runHistoryRows(150));
  return mockAgentChat(page, { runs: [agentChatRun("run-106")] });
}

for (const width of [1280, 375]) {
  for (const theme of ["light", "dark"] as const) {
    test(`3 製品の実行を 1 つの一覧に出し、チャットの詳細をこの製品の中で開く（${width}px・${theme}）`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 812 });
      await page.addInitScript((value) => {
        window.localStorage.setItem("production-ready-suite.ui", JSON.stringify({ state: { theme: value }, version: 0 }));
      }, theme);
      await open(page);
      await page.goto("/history");
      const pagination = page.getByTestId("run-history-pagination");
      await expect(pagination).toContainText("1–100 / 150 件");
      await expect(page.locator('a[data-run-id="run-003"]')).toHaveAttribute("href", "/history?sql=run-003");
      await expect(page.locator('a[data-run-id="run-002"]')).toHaveAttribute("href", "/history?id=run-002");
      await page.screenshot({ path: testInfo.outputPath(`run-list-${width}-${theme}.png`) });
      await pagination.getByRole("button", { name: "次へ", exact: true }).click();
      await expect(pagination).toContainText("101–150 / 150 件");

      const link = page.locator('a[data-run-id="run-106"]');
      await expect(link).toHaveAttribute("href", "/history?run=run-106");
      await link.click();
      await expect(page).toHaveURL(/\/history\?run=run-106$/);
      await expect(page.getByRole("heading", { level: 1, name: "実行の詳細" })).toBeVisible();
      await expect(page.getByText("合成の回答です。", { exact: true })).toBeVisible();
      await expect(page.getByTestId("run-summary")).toContainText("合成の質問");
      await expectNoPageOverflow(page);
      await page.screenshot({ path: testInfo.outputPath(`run-detail-${width}-${theme}.png`), fullPage: true });
      await page.getByRole("button", { name: "一覧へ戻る", exact: true }).click();
      await expect(pagination).toContainText("101–150 / 150 件");
      await expect(link).toBeFocused();
    });
  }
}

test("見られないチャットの実行と、Agent に届かないときは、それぞれの理由を出す", async ({ page }) => {
  const chat = await open(page);
  await page.goto("/history?run=run-missing");
  await expect(page.getByText("対象が見つかりません")).toBeVisible();
  await page.getByRole("button", { name: "一覧へ戻る", exact: true }).last().click();
  await expect(page).toHaveURL(/\/history$/);

  // 実行履歴だけの利用者も詳細を見られる。会話は開けない。
  chat.permissions = ["menu.history", "agent.runs.view"];
  await page.goto("/history?run=run-106");
  await expect(page.getByTestId("run-summary")).toBeVisible();
  await expect(page.getByRole("link", { name: /会話を開く/ })).toHaveCount(0);

  // 使ったツールの名前は、Agent で開いたときと同じに出す。
  chat.runs[0].trace_store = true;
  await page.route(/\/agent\/api\/runs\/[^/]+\/trace$/, (route) =>
    route.fulfill({ json: { data: { events: [traceStep("run-106", "agent", 1, "tool", "ツールの実行", { title: "合成の検索" })], dropped_spans: 0 }, error_messages: [], warning_messages: [] } })
  );
  await page.reload();
  await page.locator("#pr-main summary").filter({ hasText: /ステップ/ }).click();
  await expect(page.getByText("「合成の検索」を実行しました", { exact: true }).first()).toBeVisible();

  // Agent に届かなくても、一覧は開ける。
  chat.down = true;
  await page.goto("/history");
  await expect(page.locator("a[data-run-id]").first()).toBeVisible();
  await page.goto("/history?run=run-106");
  await expect(page.getByTestId("chat-viewer-error")).toBeVisible();
});

// #7520: どの製品が持つ実行の詳細も、開いている製品の実行履歴の中で開く（D-7516）。
for (const width of [1280, 375]) {
  test(`どの種類の実行も、詳細を RAG の中で開く（${width}px）`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 812 });
    await mockDatabaseReady(page);
    await mockAuthUser(page, { permissions: ["menu.history", "menu.search", "menu.query", "menu.feedback"], is_system_admin: false });
    await mockRunHistory(page, runDetailRows());
    const details = await mockRunDetails(page);
    await page.goto("/history");
    const origin = new URL(page.url()).origin;
    for (const [id, path, question] of [
      ["rag-run", "/history?id=rag-run", "合成の検索の質問"],
      ["wiki-run", "/history?id=wiki-run", "合成の Wiki の質問"],
      ["graph-run", "/history?id=graph-run", "合成の Graph の質問"],
      ["sql-run", "/history?sql=sql-run", "合成の SQL の質問"],
    ]) {
      const link = page.locator(`a[data-run-id="${id}"]`);
      await expect(link).toHaveAttribute("href", path);
      await link.click();
      await expect(page).toHaveURL(`${origin}${path}`);
      await expect(page.getByRole("heading", { level: 1, name: "実行の詳細" })).toBeFocused();
      await expect(page.locator("#pr-main").getByText(question).first()).toBeVisible();
      // 工程の名前・補足は、どの製品で開いても持ち主の製品と同じ。
      const progress = page.locator("#pr-main summary").filter({ hasText: /ステップ/ });
      if (RUN_DETAIL_PROGRESS[id]) await progress.click();
      for (const [step, note] of RUN_DETAIL_PROGRESS[id] ?? []) {
        await page.getByRole("button", { name: step }).click();
        await expect(page.locator("#pr-main").getByText(note, { exact: true }).first()).toBeVisible();
      }
      await expectNoPageOverflow(page);
      await page.screenshot({ path: testInfo.outputPath(`${id}-${width}.png`), fullPage: true });
      // RAG のメニューに SQL 生成は無いので、開くボタンを出さない。
      await expect(page.getByRole("link", { name: /SQL 生成で開く/ })).toHaveCount(0);
      if (id === "rag-run") {
        await expect(page.getByRole("link", { name: /RAG 検索で開く/ })).toHaveAttribute("href", /^\/search\?/);
        await expect(page.getByRole("link", { name: "フィードバックを開く" })).toHaveAttribute("href", /^\/feedback\?/);
      }
      await page.getByRole("button", { name: /一覧へ戻る/ }).first().click();
      await expect(page).toHaveURL(`${origin}/history`);
      await expect(link).toBeFocused();
    }
    expect(details.calls.filter((path) => !path.endsWith("/trace")).slice(0, 4)).toEqual([
      "/api/history/runs/rag-run", "/api/history/runs/wiki-run", "/api/history/runs/graph-run", "/nl2sql/api/nl2sql/history/sql-run",
    ]);
  });
}

test("見られない実行と、持ち主の製品に届かないときは、その詳細だけに理由を出す", async ({ page }) => {
  await mockDatabaseReady(page);
  await mockAuthUser(page, { permissions: ["menu.history", "menu.search", "menu.query", "menu.feedback"], is_system_admin: false });
  await mockRunHistory(page, runDetailRows());
  const details = await mockRunDetails(page);
  for (const path of ["/history?id=missing", "/history?sql=missing"]) {
    await page.goto(path);
    await expect(page.locator("#pr-main").getByText(/見つかりません/).first()).toBeVisible();
  }
  // 前の形の URL（`/history/<run_id>`）も同じ詳細を開く。
  await page.goto("/history/rag-run");
  await expect(page).toHaveURL(/\/history\?id=rag-run$/);
  await expect(page.locator("#pr-main").getByText("合成の検索の質問").first()).toBeVisible();
  details.down = true;
  for (const path of ["/history?id=missing", "/history?sql=missing"]) {
    await page.goto(path);
    await expect(page.locator("#pr-main").getByRole("button", { name: "再試行" }).first()).toBeVisible({ timeout: 20_000 });
  }
  await page.goto("/history");
  await expect(page.locator("a[data-run-id]")).toHaveCount(5);
  await expect(page.getByTestId("run-row-blocked-run")).toContainText("（質問の記録なし）");
});
