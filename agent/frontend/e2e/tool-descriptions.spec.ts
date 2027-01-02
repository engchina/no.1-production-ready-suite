import type { Locator, Page } from "@playwright/test";

import { expect, test, type MockApi } from "./fixtures/mock-api";
import { expectNoPageHorizontalOverflow } from "./fixtures/page-overflow";

// #7681: モデルに渡すツールの説明（Markdown の全文）を、画面では一覧 2 行 + 全文は Markdown で出す。

const LONG = [
  "合成の資料を読んで、表の行を取り出すツールです。対象の資料の番号と、取り出す列の名前を渡してください。".repeat(3),
  "## Step 1: 資料を選ぶ",
  "- 番号は一覧のツールで確かめます。",
  "## Step 2: 列を選ぶ",
  "`columns` に列の名前を渡します。",
].join("\n\n");
const SHORT = "合成の短い説明です。";

function seed(mockApi: MockApi) {
  const [first] = mockApi.state.tools;
  mockApi.state.tools = [
    { ...first, name: "read_rows", title: "表の行を読む", description: LONG },
    { ...first, name: "ping", title: null, description: SHORT },
  ];
  mockApi.state.mcpConnectionTools.rag = [
    { name: "read_rows", title: "表の行を読む", description: LONG, input_schema: {}, output_schema: {}, read_only: true, metadata: {} },
  ];
  const rag = mockApi.state.mcpConnections.connections.find((item) => item.server_id === "rag");
  Object.assign(rag!, { base_url: "http://mcp.example.test/api/mcp", configured: true });
}

/** 一覧では 2 行まで・記号を出さず、開くと同じ場所に見出しと箇条書きで出る。 */
async function expectSummaryAndFull(page: Page, scope: Locator) {
  const summary = scope.locator("[data-clamped-text]");
  await expect(summary).toBeVisible();
  expect(await summary.evaluate((element) => element.clientHeight / parseFloat(getComputedStyle(element).lineHeight))).toBeLessThanOrEqual(2.1);
  await expect(summary).not.toContainText("##");
  await expect(scope.getByRole("heading", { name: "Step 1: 資料を選ぶ" })).toBeHidden();
  await scope.getByText("説明の全文", { exact: true }).click();
  await expect(scope.getByRole("heading", { name: "Step 1: 資料を選ぶ" })).toBeVisible();
  await expect(scope.getByRole("listitem").filter({ hasText: "番号は一覧のツールで確かめます。" })).toBeVisible();
  await expect(scope.getByText("## Step")).toHaveCount(0);
  await expectNoPageHorizontalOverflow(page);
}

test.describe("ツールの説明（#7681）", { tag: "@responsive" }, () => {
  test("ツール権限の一覧は 2 行までで、全文を同じ場所で開ける。短い説明には出さない", async ({ page, mockApi }) => {
    seed(mockApi);
    await page.goto("/settings/tool-policy");
    const row = page.getByRole("row").filter({ hasText: "表の行を読む" }).first();
    await expectSummaryAndFull(page, row);
    const short = page.getByRole("row").filter({ hasText: SHORT });
    await expect(short).toBeVisible();
    await expect(short.getByText("説明の全文")).toHaveCount(0);
  });

  test("外部接続のツールの一覧も同じ", async ({ page, mockApi }) => {
    seed(mockApi);
    await page.goto("/settings/mcp-connections?id=rag");
    await page.getByRole("button", { name: "ツールを取得" }).click();
    await expect(page.getByTestId("mcp-tools-result")).toHaveAttribute("data-tone", "success");
    await expect(page.getByText("表の行を読む", { exact: true }).filter({ visible: true })).toBeVisible();
    await expectSummaryAndFull(page, page.locator("[data-tool-description]").filter({ visible: true }).first());
  });

  test("ツールの詳細は全文を見出しつきで出す", async ({ page, mockApi }) => {
    seed(mockApi);
    await page.goto("/tools");
    await page.getByRole("button", { name: "read_rows" }).click();
    const description = page.getByTestId("tool-description");
    await expect(description.getByRole("heading", { name: "Step 2: 列を選ぶ" })).toBeVisible();
    await expect(description).not.toContainText("##");
    await expect(page.getByText("表の行を読む", { exact: true })).toBeVisible();
    await expectNoPageHorizontalOverflow(page);
  });
});
