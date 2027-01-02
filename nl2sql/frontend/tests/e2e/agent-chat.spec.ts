import { mockAgentChat } from "../../../../platform/packages/ui/e2e/agent-chat-scenario";
import { expectChatMenuKeyboard, expectNarrowChatLayout } from "../../../../platform/packages/ui/e2e/chat-narrow-scenario";
import { mockDatabaseGateReady } from "./_helpers/database-gate";
import { expect, test } from "./_helpers/test";

// #7352: NL2SQL の「チャット」で、Agent のチャットと同じ画面を開く（D-7348）。

const SQL = "SELECT COUNT(*) FROM SYNTHETIC_ORDERS";
const step = (output: Record<string, unknown>) => ({
  steps: [{
    id: "s-1", index: 0, status: "completed", kind: "tool", title: "", started_at: "2026-06-01T09:00:00Z", completed_at: "2026-06-01T09:00:01Z",
    tool_call: { id: "c-1", name: "nl2sql__nl2sql_query", arguments: { question: "合成の質問" } },
    tool_result: { success: true, output, error: null },
  }],
});

for (const width of [1280, 375]) {
  test(`失敗した SQL を示し、SELECT SQL を実行で開ける（${width}px）`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 812 });
    await mockDatabaseGateReady(page);
    await mockAgentChat(page, {
      answer: step({ status: "error", generated_sql: SQL, is_safe: true, safety_check: "skipped" }),
    });
    await page.goto("/chat");
    await page.getByRole("textbox", { name: "質問", exact: true }).fill("合成の質問");
    await page.getByTestId("chat-send").click();
    const conversation = page.getByTestId("chat-conversation");
    await expect(conversation.getByText(SQL)).toBeVisible();
    // Select AI の SQL は安全検査をしないので、「安全検査済み」と出さない（#7686）。
    await expect(conversation.getByText("安全確認を省略・実行に失敗")).toBeVisible();
    // 会話が始まったら業務 Agent を変えられない（D-7715）。
    await expect(page.locator("#chat-agent")).toBeDisabled();
    await page.screenshot({ path: testInfo.outputPath(`agent-chat-${width}.png`), fullPage: true });
    await conversation.getByTestId("chat-open-direct-sql").click();
    await expect(page).toHaveURL(/\/direct-sql$/);
    await expect(page.locator("textarea").first()).toHaveValue(SQL);
    // 受け取った SQL は 1 回で消え、開き直しても書きかけを上書きしない。
    expect(await page.evaluate(() => sessionStorage.getItem("production-ready-agent.workspace.v1:directSql"))).toBeNull();
  });
}

test("狭い画面でも、回答を読む領域が画面の高さの 4 割以上ある（#7676）", { tag: "@responsive" }, async ({ page, isMobile }) => {
  test.skip(!isMobile, "タッチ端末の大きさで確かめる");
  await mockDatabaseGateReady(page);
  await mockAgentChat(page, { runs: [{ id: "run-1", goal: "前の質問", agent_id: "default", status: "completed" }] });
  await page.goto("/chat");
  await page.getByRole("textbox", { name: "質問", exact: true }).fill("続きの質問");
  await page.getByTestId("chat-send").click();
  await expect(page.getByTestId("chat-conversation").getByText("続きの質問")).toBeVisible();
  await expectNarrowChatLayout(page, expect);
  await expectChatMenuKeyboard(page, expect);
});
