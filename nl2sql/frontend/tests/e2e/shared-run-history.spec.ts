import { agentChatRun, mockAgentChat } from "../../../../platform/packages/ui/e2e/agent-chat-scenario";
import { mockRunHistory, runHistoryRows } from "../../../../platform/packages/ui/e2e/run-history-scenario";
import { measureHorizontalOverflow } from "../../../../platform/packages/ui/e2e/layout-checks";
import { mockDatabaseGateReady } from "./_helpers/database-gate";
import { expect, test, type Page } from "./_helpers/test";

// #7353: 3 製品で同じ実行履歴（D-7348）。チャットの実行は、この製品の中で同じ詳細の画面を開く。

async function open(page: Page) {
  await mockDatabaseGateReady(page);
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
      await expect(page.locator('a[data-run-id="run-002"]')).toHaveAttribute("href", /\/rag\/history\/run-002$/);
      await expect(page.locator('a[data-run-id="run-003"]')).toHaveAttribute("href", "/history?id=run-003");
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
      expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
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

  // Agent に届かなくても、一覧は開ける。
  chat.down = true;
  await page.goto("/history");
  await expect(page.locator("a[data-run-id]").first()).toBeVisible();
  await page.goto("/history?run=run-106");
  await expect(page.getByTestId("chat-viewer-error")).toBeVisible();
});
