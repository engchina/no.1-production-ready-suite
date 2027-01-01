import { MOCK_NOW, expect, test, type MockApi } from "./fixtures/mock-api";
import { expectNoPageHorizontalOverflow } from "./fixtures/page-overflow";

// #7584: ほかの人が先に保存した業務 Agent の下書きを、黙って上書き・公開しない。

function seedAgent(mockApi: MockApi) {
  const agent: Record<string, unknown> = {
    id: "agent-7584",
    name: "業務 Agent A",
    description: "合成の説明",
    instructions: "最初の指示",
    skill_ids: [],
    model_id: "",
    enabled: true,
    source: "runtime",
    versioned: true,
    versions: [],
    published_version: null,
    unpublished_changes: true,
    created_at: MOCK_NOW,
    updated_at: MOCK_NOW,
  };
  mockApi.state.agents.push(agent);
  return agent;
}

test("ほかの人が先に保存していたら、入力を残して知らせ、最新を読み込んで保存できる", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  const agent = seedAgent(mockApi);
  await page.goto("/agents?id=agent-7584");
  const instructions = page.getByRole("textbox", { name: "指示", exact: true });
  await expect(instructions).toHaveValue("最初の指示");
  await instructions.fill("後の人の指示");
  agent.instructions = "先の人の指示";
  // 開いている間に一覧を取り直しても、編集中の内容を最新で上書きしない。
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  const save = page.getByTestId("agent-form-actions").getByRole("button", { name: "保存", exact: true });
  await save.click();

  const banner = page.getByTestId("agent-save-error");
  await expect(banner.getByRole("alert")).toContainText("ほかの操作で変更されています。最新の内容を読み込んでください。");
  await expect(banner).toBeInViewport();
  await expect(instructions).toHaveValue("後の人の指示");
  expect(agent.instructions).toBe("先の人の指示");
  await expectNoPageHorizontalOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("edit-conflict.png") });

  await banner.getByRole("button", { name: "最新の内容を読み込む" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "破棄して読み込む" }).click();
  await expect(instructions).toHaveValue("先の人の指示");
  await expect(banner).toHaveCount(0);
  for (const text of ["読み直した後の指示", "続けて直した指示"]) {
    await instructions.fill(text);
    await save.click();
    await expect.poll(() => agent.instructions).toBe(text);
  }
  await expect(banner).toHaveCount(0);
});

test("編集中にほかの人が有効 / 無効を切り替えても、保存できる", async ({ page, mockApi }) => {
  const agent = seedAgent(mockApi);
  await page.goto("/agents?id=agent-7584");
  const instructions = page.getByRole("textbox", { name: "指示", exact: true });
  await instructions.fill("変更した指示");
  agent.enabled = false;
  await page.getByTestId("agent-form-actions").getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => agent.instructions).toBe("変更した指示");
  expect(agent.enabled).toBe(false);
});

test("見ていない変更は公開せず、最新を読み直す", async ({ page, mockApi }) => {
  const agent = seedAgent(mockApi);
  await page.goto("/agents?id=agent-7584");
  const instructions = page.getByRole("textbox", { name: "指示", exact: true });
  await expect(instructions).toHaveValue("最初の指示");
  agent.instructions = "先の人の指示";
  const publish = async () => {
    await page.getByRole("button", { name: "公開", exact: true }).first().click();
    await page.getByRole("alertdialog").getByRole("button", { name: "公開", exact: true }).click();
  };
  await publish();
  await expect(page.getByText("ほかの操作で変更されたため、公開しませんでした。最新の内容を確認してください。")).toBeVisible();
  expect(agent.published_version).toBeNull();
  await expect(instructions).toHaveValue("先の人の指示");
  await publish();
  await expect.poll(() => agent.published_version).toBe(1);
});
