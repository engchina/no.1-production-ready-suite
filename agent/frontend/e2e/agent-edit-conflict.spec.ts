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
  // 開いている間に取り直しても、編集中の内容を最新で上書きしない。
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

test("続けて保存しても、取り直しが届くまでの間に 1 つ前の内容へ戻らない", async ({ page, mockApi }) => {
  const agent = seedAgent(mockApi);
  await page.goto("/agents?id=agent-7584");
  const instructions = page.getByRole("textbox", { name: "指示", exact: true });
  await expect(instructions).toHaveValue("最初の指示");
  const actions = page.getByTestId("agent-form-actions");
  const save = actions.getByRole("button", { name: "保存", exact: true });
  const discard = actions.getByRole("button", { name: "変更を破棄" });
  // 詳細の取り直しを 1 回ずつ待たせる。
  const waiting: (() => void)[] = [];
  await page.route("**/api/agents/agent-7584", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await new Promise<void>((resolve) => waiting.push(resolve));
    await route.fallback();
  });
  await instructions.fill("2 つ目の指示");
  await save.click();
  await expect.poll(() => waiting.length).toBe(1);
  // 次の入力を始めた後に、1 回目の保存の後の内容が届く。
  await instructions.fill("3 つ目の指示");
  const refetched = page.waitForResponse(
    (response) => response.request().method() === "GET" && response.url().endsWith("/api/agents/agent-7584"),
  );
  waiting[0]();
  await (await refetched).finished();
  await expect(discard).toBeEnabled();
  await save.click();
  await expect.poll(() => waiting.length).toBe(2);
  await expect(discard).toBeDisabled();
  await expect(instructions).toHaveValue("3 つ目の指示");
  await instructions.fill("4 つ目の指示");
  await save.click();
  await expect.poll(() => agent.instructions).toBe("4 つ目の指示");
  await expect(page.getByTestId("agent-save-error")).toHaveCount(0);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("ほかの人が元の内容に戻していても、最新を読み込んで保存できる", async ({ page, mockApi }) => {
  const agent = seedAgent(mockApi);
  await page.goto("/agents?id=agent-7584");
  const instructions = page.getByRole("textbox", { name: "指示", exact: true });
  await expect(instructions).toHaveValue("最初の指示");
  const save = page.getByTestId("agent-form-actions").getByRole("button", { name: "保存", exact: true });
  const original = structuredClone(agent);
  // 自分の保存の後の取り直しだけが失敗し、画面は保存の前の内容のまま残る。
  await page.route("**/api/agents/agent-7584", (route) =>
    route.request().method() === "GET" ? route.abort() : route.fallback(),
  );
  await instructions.fill("自分の指示");
  await save.click();
  await expect.poll(() => agent.instructions).toBe("自分の指示");
  await page.waitForTimeout(300);
  await page.unroute("**/api/agents/agent-7584");
  for (const key of Object.keys(agent)) delete agent[key];
  Object.assign(agent, original);
  await instructions.fill("続きの指示");
  await save.click();
  const banner = page.getByTestId("agent-save-error");
  await banner.getByRole("button", { name: "最新の内容を読み込む" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "破棄して読み込む" }).click();
  await expect(instructions).toHaveValue("最初の指示");
  await instructions.fill("読み直した後の指示");
  await save.click();
  await expect.poll(() => agent.instructions).toBe("読み直した後の指示");
});

test("読み込みの確認を開いている間に最新が届いても、ほかの人の変更を古い内容に戻さない", async ({ page, mockApi }) => {
  const agent = seedAgent(mockApi);
  await page.goto("/agents?id=agent-7584");
  const instructions = page.getByRole("textbox", { name: "指示", exact: true });
  await expect(instructions).toHaveValue("最初の指示");
  const actions = page.getByTestId("agent-form-actions");
  await instructions.fill("自分の指示");
  agent.instructions = "先の人の指示";
  await actions.getByRole("button", { name: "保存", exact: true }).click();
  const reload = page.getByTestId("agent-save-error").getByRole("button", { name: "最新の内容を読み込む" });
  await expect(reload).toBeVisible();
  await actions.getByRole("button", { name: "変更を破棄" }).click();
  await reload.click();
  const confirm = page.getByRole("alertdialog").getByRole("button", { name: "破棄して読み込む" });
  await expect(confirm).toBeVisible();
  // ほかのタブから戻ったときの取り直し。
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByRole("textbox", { name: "指示", exact: true, includeHidden: true })).toHaveValue("先の人の指示");
  await confirm.click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(page.getByTestId("agent-save-error")).toHaveCount(0);
  await expect(instructions).toHaveValue("先の人の指示");
});
