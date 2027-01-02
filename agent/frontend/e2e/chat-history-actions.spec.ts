import { MOCK_NOW, expect, test, type MockApi } from "./fixtures/mock-api";
import type { Locator, Page } from "@playwright/test";

/**
 * チャットの会話の履歴の「名前の変更」「削除」（3 製品共通の useChatHistoryActions。#1817）。
 * 行の操作は sm 以上でホバー・フォーカスの間だけ出す（タッチ端末は常に出す）ので、desktop と mobile-375 の
 * 2 project で確かめる。
 */

function seedThread(mockApi: MockApi, index: number, goal: string, status = "completed") {
  mockApi.state.runs.push({
    id: `run-history-actions-${index}`,
    goal,
    agent_id: "default",
    runtime_id: "builtin",
    status,
    steps: [],
    events: [],
    approvals: [],
    artifacts: [],
    pending_tool_calls: [],
    metadata: {},
    created_by_user_uuid: "local",
    thread_id: `thread_${String(index).padStart(32, "a")}`,
    created_at: MOCK_NOW,
    updated_at: MOCK_NOW,
  });
}

async function openHistory(page: Page): Promise<Locator> {
  await page.goto("/chat");
  const toggle = page.getByTestId("chat-history-toggle");
  await expect(toggle).toBeEnabled();
  await toggle.click();
  const history = page.getByTestId("chat-history");
  await expect(history.getByTestId("chat-thread-list")).toBeVisible();
  return history;
}

async function revealRow(history: Locator, title: string, isMobile: boolean) {
  // sm 以上は行のホバーで操作を出す（タッチ端末は常に出ている）。
  if (!isMobile) await history.getByRole("listitem").filter({ hasText: title }).hover();
}

test.describe("会話の履歴の名前の変更・削除", { tag: "@responsive" }, () => {
  test("名前をその場で変え、空の名前は保存せず、Esc で取り消せる", async ({ page, mockApi, isMobile }) => {
    seedThread(mockApi, 1, "今月の売上は？");
    const history = await openHistory(page);

    await revealRow(history, "今月の売上は？", isMobile);
    await history.getByRole("button", { name: "「今月の売上は？」の名前を変更" }).click();
    const input = history.getByRole("textbox", { name: "会話名" });
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("今月の売上は？");

    await input.fill("   ");
    await input.press("Enter");
    await expect(history.getByText("会話名を入力してください。")).toBeVisible();

    await input.fill("売上の確認");
    await input.press("Enter");
    await expect(history.locator(`[title="売上の確認"]`)).toBeVisible();
    expect(mockApi.state.runs[0].metadata).toMatchObject({ thread_title: "売上の確認" });

    await revealRow(history, "売上の確認", isMobile);
    await history.getByRole("button", { name: "「売上の確認」の名前を変更" }).click();
    await history.getByRole("textbox", { name: "会話名" }).fill("保存しない名前");
    await history.getByRole("textbox", { name: "会話名" }).press("Escape");
    await expect(history.locator(`[title="売上の確認"]`)).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test("削除は確認のダイアログを通し、Run は残して会話から外す", async ({ page, mockApi, isMobile }) => {
    seedThread(mockApi, 1, "今月の売上は？");
    seedThread(mockApi, 2, "作成中の会話", "running");
    const history = await openHistory(page);

    await revealRow(history, "今月の売上は？", isMobile);
    const remove = history.getByRole("button", { name: "「今月の売上は？」を削除" });
    await remove.click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("会話を削除しますか？");
    await expect(dialog).toContainText("「今月の売上は？」を会話の履歴から削除します。");
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    await expect(history.getByRole("listitem")).toHaveCount(2);

    await revealRow(history, "今月の売上は？", isMobile);
    await remove.click();
    await dialog.getByRole("button", { name: "削除", exact: true }).click();
    await expect(page.getByText("会話を削除しました。")).toBeVisible();
    await expect(history.getByRole("listitem")).toHaveCount(1);
    // Run は残る（会話からの参照だけを外す）。
    const kept = mockApi.state.runs.find((run) => run.id === "run-history-actions-1");
    expect(kept?.thread_id).toBeNull();

    // 回答の作成中の会話は backend が消さない（理由を Toast で出す）。
    await revealRow(history, "作成中の会話", isMobile);
    await history.getByRole("button", { name: "「作成中の会話」を削除" }).click();
    await dialog.getByRole("button", { name: "削除", exact: true }).click();
    await expect(page.getByText("回答の作成中・承認待ちの会話は削除できません。", { exact: false })).toBeVisible();
    await expect(history.getByRole("listitem")).toHaveCount(1);
  });
});

test("会話の履歴の行は、日時と往復の数を 1 行で出す（#7510）", { tag: "@responsive" }, async ({ page, mockApi }) => {
  seedThread(mockApi, 1, "とても長い質問".repeat(12));
  const history = await openHistory(page);
  const meta = history.getByText("・1 往復");
  await expect(meta).toBeVisible();
  expect(await meta.evaluate((node) => node.getClientRects().length)).toBe(1);
});

test.describe("ホバーの無い広い端末", () => {
  test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true });

  test("操作を常に出し、会話名は操作の手前まで出す（#7677）", async ({ page, mockApi }) => {
    const title = "とても長い質問".repeat(12);
    seedThread(mockApi, 1, title);
    const history = await openHistory(page);
    const rename = history.getByRole("button", { name: `「${title}」の名前を変更` });
    await expect(rename.locator("xpath=..")).toHaveCSS("opacity", "1");
    const name = (await history.getByRole("listitem").locator(`[title="${title}"]`).boundingBox())!;
    expect(name.x + name.width).toBeLessThanOrEqual((await rename.boundingBox())!.x);
    await rename.tap();
    await expect(history.getByRole("textbox", { name: "会話名" })).toBeFocused();
  });
});

test("操作が見えない行は、会話名を行の幅いっぱいに出し、行の高さを変えない（#7677）", { tag: "@responsive" }, async ({ page, mockApi, isMobile }) => {
  const title = "とても長い質問".repeat(12);
  seedThread(mockApi, 1, title);
  const history = await openHistory(page);
  const row = history.getByRole("listitem");
  const name = row.locator(`[title="${title}"]`);
  const meta = row.getByText("・1 往復");
  const rename = row.getByRole("button", { name: `「${title}」の名前を変更` });
  const box = async (locator: Locator) => (await locator.boundingBox())!;
  const rowRight = async () => {
    const { x, width } = await box(row.getByRole("button").first());
    return x + width;
  };
  const nameRight = async () => {
    const { x, width } = await box(name);
    return x + width;
  };
  await expect(meta).toBeVisible();

  if (isMobile) {
    // タッチ端末は操作を常に出すので、会話名は操作の手前まで。
    expect(await nameRight()).toBeLessThanOrEqual((await box(rename)).x);
    await rename.tap();
    await expect(history.getByRole("textbox", { name: "会話名" })).toBeFocused();
    return;
  }

  await page.mouse.move(0, 0);
  const actions = rename.locator("xpath=..");
  await expect(actions).toHaveCSS("opacity", "0");
  await expect(actions).toHaveCSS("pointer-events", "none");
  // 右の余白（本文の字下げと同じ 1 段）だけを残す。
  expect((await rowRight()) - (await nameRight())).toBeLessThanOrEqual(20);
  const height = (await box(row)).height;

  await row.hover();
  await expect(actions).toHaveCSS("opacity", "1");
  expect(await nameRight()).toBeLessThanOrEqual((await box(rename)).x);
  expect((await box(row)).height).toBe(height);

  // キーボードで移った行でも操作が見えて使える。
  await page.mouse.move(0, 0);
  await expect(actions).toHaveCSS("opacity", "0");
  await row.getByRole("button").first().focus();
  await expect(actions).toHaveCSS("opacity", "1");
  expect((await box(row)).height).toBe(height);
  await page.keyboard.press("Tab");
  await expect(rename).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(history.getByRole("textbox", { name: "会話名" })).toBeFocused();
});
