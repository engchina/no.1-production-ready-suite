import { mockRunDetails, RUN_DETAIL_PROGRESS, runDetailRows } from "../../../platform/packages/ui/e2e/run-detail-scenario";
import { expect, test } from "./fixtures/mock-api";
import { expectNoPageHorizontalOverflow } from "./fixtures/page-overflow";

// #7520: どの製品が持つ実行の詳細も、開いている製品の実行履歴の中で開く（D-7516）。
for (const width of [1280, 375]) {
  test(`どの種類の実行も、詳細を Agent の中で開く（${width}px）`, async ({ page, mockApi }, testInfo) => {
    await page.setViewportSize({ width, height: 812 });
    mockApi.state.runHistory.push(...runDetailRows());
    const details = await mockRunDetails(page);
    await page.goto("/runs");
    const origin = new URL(page.url()).origin;
    for (const [id, path, question] of [
      ["rag-run", "/runs?rag=rag-run", "合成の検索の質問"],
      ["wiki-run", "/runs?rag=wiki-run", "合成の Wiki の質問"],
      ["graph-run", "/runs?rag=graph-run", "合成の Graph の質問"],
      ["sql-run", "/runs?sql=sql-run", "合成の SQL の質問"],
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
      await expectNoPageHorizontalOverflow(page);
      await page.screenshot({ path: testInfo.outputPath(`${id}-${width}.png`), fullPage: true });
      // RAG 検索と SQL 生成は Agent のメニューにもあるので、Agent の中で開く。フィードバックの管理は RAG だけにある。
      if (id === "rag-run") {
        await expect(page.getByRole("link", { name: /RAG 検索で開く/ })).toHaveAttribute("href", /^\/search\?/);
        await expect(page.getByTestId("run-history-feedback-place")).toContainText("Production Ready RAG の「フィードバック」");
      }
      if (id === "sql-run") await expect(page.getByRole("link", { name: /SQL 生成で開く/ })).toHaveAttribute("href", /^\/query\?/);
      await page.getByRole("button", { name: /一覧へ戻る/ }).first().click();
      await expect(page).toHaveURL(`${origin}/runs`);
      await expect(link).toBeFocused();
    }
    expect(details.calls.filter((path) => !path.endsWith("/trace")).slice(0, 4)).toEqual([
      "/rag/api/history/runs/rag-run", "/rag/api/history/runs/wiki-run", "/rag/api/history/runs/graph-run", "/nl2sql/api/nl2sql/history/sql-run",
    ]);
  });
}

test("見られない実行と、持ち主の製品に届かないときは、その詳細だけに理由を出す", async ({ page, mockApi }) => {
  mockApi.state.runHistory.push(...runDetailRows());
  const details = await mockRunDetails(page);
  for (const path of ["/runs?rag=missing", "/runs?sql=missing"]) {
    await page.goto(path);
    await expect(page.locator("#pr-main").getByText(/見つかりません/).first()).toBeVisible();
  }
  await page.route("**/nl2sql/api/ready/database", (route) => route.fulfill({ status: 502, json: {} }));
  details.down = true;
  for (const path of ["/runs?rag=missing", "/runs?sql=missing"]) {
    await page.goto(path);
    await expect(page.locator("#pr-main").getByRole("button", { name: "再試行" }).first()).toBeVisible({ timeout: 20_000 });
  }
  await page.goto("/runs");
  await expect(page.locator("a[data-run-id]")).toHaveCount(5);
  await expect(page.getByTestId("run-row-blocked-run")).toContainText("（質問の記録なし）");
});
