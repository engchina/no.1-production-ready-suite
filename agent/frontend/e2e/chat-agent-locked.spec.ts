import { mockChatModels } from "../../../platform/packages/ui/e2e/chat-model-scenario";
import { openChatSettings } from "../../../platform/packages/ui/e2e/chat-narrow-scenario";
import { expect, test, type MockApi } from "./fixtures/mock-api";
import { expectNoPageHorizontalOverflow } from "./fixtures/page-overflow";
import { chooseSelectFieldOption } from "./fixtures/select-field";

// D-7715: 会話が始まったら業務 Agent を変えられない。変えるときは「新しい会話」を使う。

const HINT = "変えるには「新しい会話」を押してください。";

function addSecondAgent(mockApi: MockApi) {
  mockApi.state.agents.push({ ...(mockApi.state.agents[0] as Record<string, unknown>), id: "agent-b", name: "業務 Agent B" });
}

test.describe("会話の業務 Agent の固定（#7715）", { tag: "@responsive" }, () => {
  test("最初の質問を送った時から変えられず、新しい会話で変えられる", async ({ page, mockApi }, testInfo) => {
    addSecondAgent(mockApi);
    await mockChatModels(page, 1);
    // 送信の応答を止めて、会話ができる前の状態を確かめる。
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/runs", async (route) => {
      if (route.request().method() === "POST") await held;
      await route.fallback();
    });
    await page.goto("/chat");
    const agent = page.locator("#chat-agent");
    const composer = page.getByRole("textbox", { name: "質問", exact: true });
    await expect(agent).toBeEnabled();
    await expect(page.getByText(HINT)).toHaveCount(0);
    await chooseSelectFieldOption(agent, "agent-b");
    await expect(agent).toContainText("業務 Agent B");

    await composer.fill("合成の質問 1");
    await composer.press("Enter");
    // 狭い画面では、変えられない間は「設定」の中に置く（#7676）。
    await openChatSettings(page);
    await expect(agent).toBeDisabled();
    await expect(agent).toHaveAccessibleDescription(HINT);

    release();
    await expect(page.getByTestId("chat-conversation").getByText("「合成の質問 1」への回答です。")).toBeVisible();
    await expect(agent).toBeDisabled();
    await expect(agent).toContainText("業務 Agent B");
    await expect(page.getByText(HINT)).toBeVisible();
    await expectNoPageHorizontalOverflow(page);
    await page.screenshot({ path: testInfo.outputPath("chat-agent-locked.png") });

    // 再読み込みの後も同じ。会話の途中で変えてよいものは、今までどおり操作できる。
    await page.reload();
    await expect(page.getByTestId("chat-conversation").getByText("「合成の質問 1」への回答です。")).toBeVisible();
    await openChatSettings(page);
    await expect(agent).toBeDisabled();
    await expect(page.getByTestId("chat-model-row").getByRole("combobox")).toBeEnabled();

    // 新しい会話では、同じ業務 Agent を選んだまま変えられ、書きかけの質問が残る。
    await composer.fill("書きかけの質問");
    await page.getByRole("button", { name: "新しい会話", exact: true }).click();
    await expect(agent).toBeEnabled();
    await expect(agent).toContainText("業務 Agent B");
    await expect(page.getByText(HINT)).toHaveCount(0);
    await expect(composer).toHaveValue("書きかけの質問");
    await chooseSelectFieldOption(agent, "default");
    await expect(composer).toHaveValue("書きかけの質問");

    // 実行の詳細の「会話を開く」から開いた会話も変えられない。
    await page.goto(`/chat?agent_id=agent-b&thread_id=${String(mockApi.state.runs.at(-1)?.thread_id)}`);
    await expect(page.getByTestId("chat-conversation").getByText("「合成の質問 1」への回答です。")).toBeVisible();
    await openChatSettings(page);
    await expect(agent).toContainText("業務 Agent B");
    await expect(agent).toBeDisabled();
  });

  test("会話を作れずに送信が失敗したら、変えられる", async ({ page, mockApi }) => {
    addSecondAgent(mockApi);
    await page.route("**/api/runs", (route) =>
      route.request().method() === "POST"
        ? route.fulfill({ status: 500, json: { data: null, error_messages: ["合成の失敗です。"], warning_messages: [] } })
        : route.fallback()
    );
    await page.goto("/chat");
    await page.getByRole("textbox", { name: "質問", exact: true }).fill("合成の質問 1");
    await page.getByTestId("chat-send").click();
    await expect(page.getByTestId("chat-conversation").getByRole("button", { name: "再送信" })).toBeVisible();
    await expect(page.locator("#chat-agent")).toBeEnabled();
    await expect(page.getByText(HINT)).toHaveCount(0);
  });
});
