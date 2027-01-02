import { mockAgentChat } from "../../../platform/packages/ui/e2e/agent-chat-scenario";
import { expectChatMenuKeyboard, expectNarrowChatLayout, openChatSettings } from "../../../platform/packages/ui/e2e/chat-narrow-scenario";
import { apiEnvelope, expectNoPageOverflow, mockAuthUser, mockDatabaseReady } from "./_helpers";
import { expect, test, type Page } from "./fixtures/test";

// #7352: RAG の「チャット」で、Agent のチャットと同じ画面を開く（D-7348）。

const FILES = { profileId: "p-A", files: [{ id: "doc-1", name: "合成の手引き.md" }, { id: "doc-2", name: "合成の規程.md" }] };

async function open(page: Page, options: Parameters<typeof mockAgentChat>[1] = {}, searchable = 0) {
  await mockDatabaseReady(page);
  await mockAuthUser(page, { permissions: ["menu.chat", "menu.personal_documents"], is_system_admin: false });
  await page.route("**/api/personal-documents/usage", (route) =>
    route.fulfill({ json: apiEnvelope({ files: searchable, total_bytes: 1, searchable_files: searchable, max_files: 200, max_bytes: 10 }) })
  );
  return mockAgentChat(page, options);
}

/** Wiki 検索・Graph 検索で選んだファイル（同じ作業状態）。 */
async function selectFiles(page: Page) {
  await page.addInitScript((value) => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    sessionStorage.setItem("production-ready-agent.workspace.v1:owner", "11111111-1111-1111-1111-111111111111");
    sessionStorage.setItem(
      "production-ready-agent.workspace.v1:chat.fileSelection",
      JSON.stringify({ value, expiresAt: Date.now() + 3_600_000 })
    );
  }, FILES);
}

async function send(page: Page, question: string) {
  await page.getByRole("textbox", { name: "質問", exact: true }).fill(question);
  await page.getByTestId("chat-send").click();
  await expect(page.getByTestId("chat-conversation").getByText(question)).toBeVisible();
}

for (const width of [1280, 375]) {
  for (const theme of ["light", "dark"] as const) {
    test(`選んだファイルの中だけの質問を、個人用の資料なしで続けて送れる（${width}px・${theme}）`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 812 });
      await page.addInitScript((value) => {
        window.localStorage.setItem("production-ready-suite.ui", JSON.stringify({ state: { theme: value }, version: 0 }));
      }, theme);
      await selectFiles(page);
      const chat = await open(page, {}, 3);
      await page.goto("/chat");
      const selected = page.getByTestId("chat-selected-files");
      await expect(selected.getByRole("listitem")).toHaveText(["合成の手引き.md", "合成の規程.md"]);
      await expect(selected.getByTestId("selected-sources-count")).toHaveText("2 件");
      await openChatSettings(page);
      await page.getByTestId("chat-personal-documents-switch").click();
      await send(page, "合成の質問 1");
      await expect(page.getByTestId("chat-file-scope")).toHaveText("選んだファイル 2 件の中だけを検索");
      await expectNoPageOverflow(page);
      await page.screenshot({ path: testInfo.outputPath(`agent-chat-${width}-${theme}.png`), fullPage: true });
      // 送った後も選択が残り、1 件外すと次の質問は残りの 1 件だけを探す（D-7188）。
      await selected.getByRole("button", { name: "合成の規程.mdを外す" }).click();
      await send(page, "合成の質問 2");
      expect(chat.sent.map((body) => [body.file_scope, body.include_personal_documents])).toEqual([
        [{ method: "only", selected: [{ document_id: "doc-1", file_name: "合成の手引き.md" }, { document_id: "doc-2", file_name: "合成の規程.md" }], search_answer_profile_id: "p-A" }, false],
        [{ method: "only", selected: [{ document_id: "doc-1", file_name: "合成の手引き.md" }], search_answer_profile_id: "p-A" }, false],
      ]);
      await selected.getByRole("button", { name: "すべて外す" }).click();
      await expect(selected).toHaveCount(0);
      await expect(page.getByRole("textbox", { name: "質問", exact: true })).toBeFocused();
    });
  }
}

test("個人用の資料が無ければ切り替えを出さず、何も選ばなければ範囲を付けない", async ({ page }) => {
  const chat = await open(page);
  await page.goto("/chat");
  await expect(page.locator("#chat-agent")).toContainText("既定の業務 Agent");
  await expect(page.getByTestId("chat-personal-documents-switch")).toHaveCount(0);
  await send(page, "合成の質問");
  expect(chat.sent).toEqual([{ goal: "合成の質問", agent_id: "default", client_request_id: expect.any(String) }]);
  // 会話が始まったら業務 Agent を変えられない（D-7715）。
  await expect(page.locator("#chat-agent")).toBeDisabled();
  await page.getByRole("button", { name: "新しい会話", exact: true }).click();
  await expect(page.locator("#chat-agent")).toBeEnabled();
});

// 会話で使っている検索・回答プロファイルと違うファイルの質問は、サーバーが 422 で断る（D-7716）。
for (const width of [1440, 375]) {
  test(`別のプロファイルで選んだファイルの質問は断り、新しい会話でそのまま送れる（${width}px）`, async ({ page }, testInfo) => {
    const reason = "選んだファイルは、この会話で使っている検索・回答プロファイルのものではありません。「新しい会話」で質問するか、選んだファイルを外してください。";
    await page.setViewportSize({ width, height: 812 });
    await selectFiles(page);
    const chat = await open(page);
    await page.goto("/chat");
    await send(page, "前の質問");
    await expect(page.getByTestId("chat-conversation").getByText("合成の回答です。")).toBeVisible();
    chat.refusal = reason;
    await send(page, "合成の質問");
    const failure = page.getByTestId("chat-send-failure");
    await expect(failure).toContainText(reason);
    await expectNoPageOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`refused-${width}.png`) });
    chat.refusal = "";
    await page.getByRole("button", { name: "新しい会話", exact: true }).click();
    await expect(failure).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "質問", exact: true })).toHaveValue("合成の質問");
    await expect(page.getByTestId("chat-selected-files").getByRole("listitem")).toHaveCount(2);
    await page.screenshot({ path: testInfo.outputPath(`new-conversation-${width}.png`) });
    await page.getByTestId("chat-send").click();
    await expect(page.getByTestId("chat-conversation").getByText("合成の回答です。").last()).toBeVisible();
    expect(chat.sent.map((body) => [body.goal, Boolean(body.thread_id)])).toEqual([
      ["前の質問", false],
      ["合成の質問", true],
      ["合成の質問", false],
    ]);
    expect(chat.sent[2].file_scope).toEqual(chat.sent[1].file_scope);
  });
}

test("過去の質問を編集すると、その質問の検索の範囲に戻り、やめると今の範囲に戻る（#7236）", async ({ page }) => {
  await selectFiles(page);
  await open(page, {}, 1);
  await page.goto("/chat");
  await send(page, "範囲つきの質問");
  const selected = page.getByTestId("chat-selected-files");
  await selected.getByRole("button", { name: "すべて外す" }).click();
  await page.getByTestId("chat-conversation").getByText("範囲つきの質問").hover();
  await page.getByRole("button", { name: "編集してやり直す" }).first().click();
  await expect(selected.getByRole("listitem")).toHaveText(["合成の手引き.md", "合成の規程.md"]);
  await page.getByRole("button", { name: "編集をやめる" }).click();
  await expect(selected).toHaveCount(0);
});

test("最後に使った業務 Agent から始まり、ほかのタブで別の業務 Agent を使っても変えない", async ({ page }) => {
  const chat = await open(page, { runs: [{ id: "run-1", goal: "前の質問", agent_id: "rag-chat", status: "completed" }] });
  await page.goto("/chat");
  await expect(page.locator("#chat-agent")).toContainText("資料への質問");
  await send(page, "続きの質問");
  // 会話を読み直した後も、前の往復と続きの質問が並ぶ。
  await expect(page.getByTestId("chat-conversation").getByText("合成の回答です。")).toBeVisible();
  chat.runs.push({ ...chat.runs[1], id: "run-other", goal: "ほかのタブの質問", agent_id: "default" });
  await page.reload();
  await expect(page.locator("#chat-agent")).toContainText("資料への質問");
});

test("狭い画面でも、回答を読む領域が画面の高さの 4 割以上ある（#7676）", { tag: "@responsive" }, async ({ page, isMobile }) => {
  test.skip(!isMobile, "タッチ端末の大きさで確かめる");
  await open(page, { runs: [{ id: "run-1", goal: "前の質問", agent_id: "default", status: "completed" }] }, 1);
  await page.goto("/chat");
  await send(page, "続きの質問");
  await expectNarrowChatLayout(page, expect);
  await expectChatMenuKeyboard(page, expect);
});

test("Agent に届かないときは理由と再試行を出し、復旧すると開く", async ({ page }) => {
  const chat = await open(page, { down: true });
  await page.goto("/chat");
  const error = page.getByTestId("chat-viewer-error");
  await expect(error).toBeVisible({ timeout: 30_000 });
  chat.down = false;
  await error.getByRole("button", { name: "再試行" }).click();
  await expect(page.getByRole("textbox", { name: "質問", exact: true })).toBeVisible();
});

test("Agent のチャットの権限が無ければ、付与の依頼を案内する", async ({ page }) => {
  await open(page, { permissions: [] });
  await page.goto("/chat");
  await expect(page.getByText("チャットを使えません")).toBeVisible();
});

test("修正した回答を付けた評価が RAG へ届かなければ知らせ、同じ評価をもう一度送れる", async ({ page }) => {
  const chat = await open(page, { undelivered: ["rag"] });
  await page.goto("/chat");
  await send(page, "合成の質問");
  await page.getByRole("button", { name: "解決しなかった" }).click();
  await page.getByRole("button", { name: "情報が足りない" }).click();
  await page.getByLabel("修正した回答").fill("合成の正しい回答");
  await page.getByRole("button", { name: "フィードバックを保存" }).click();
  const notice = page.getByTestId("chat-feedback-undelivered-run-1");
  await expect(notice).toContainText("RAG の「フィードバック」に送れませんでした");
  chat.undelivered = [];
  await notice.getByRole("button", { name: "もう一度送る" }).click();
  await expect(notice).toHaveCount(0);
  const rating = { rating: "not_helpful", reason: "incomplete", comment: "", corrected_answer: "合成の正しい回答" };
  expect(chat.rated).toEqual([rating, rating]);
});

test("SQL の回答に、RAG のメニューに無い「SELECT SQL を実行で開く」を出さない（D-7516）", async ({ page }) => {
  const sql = "SELECT COUNT(*) FROM SYNTHETIC_ORDERS";
  await mockDatabaseReady(page);
  await mockAuthUser(page, { permissions: ["menu.chat", "menu.direct_sql"], is_system_admin: false });
  await mockAgentChat(page, {
    answer: {
      steps: [{
        id: "s-1", index: 0, status: "completed", kind: "tool", title: "", started_at: "2026-06-01T09:00:00Z", completed_at: "2026-06-01T09:00:01Z",
        tool_call: { id: "c-1", name: "nl2sql__nl2sql_query", arguments: { question: "合成の質問" } },
        tool_result: { success: true, output: { status: "error", generated_sql: sql, is_safe: true }, error: null },
      }],
    },
  });
  await page.goto("/chat");
  await send(page, "合成の質問");
  const conversation = page.getByTestId("chat-conversation");
  await expect(conversation.getByText(sql)).toBeVisible();
  await expect(conversation.getByRole("button", { name: /コピー/ }).first()).toBeVisible();
  await expect(page.getByTestId("chat-open-direct-sql")).toHaveCount(0);
});
