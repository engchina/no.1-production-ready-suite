import type { Page, Route } from "@playwright/test";

import { expect, test } from "./fixtures/test";
import { findClippedPlaceholders } from "../../../platform/packages/ui/e2e/layout-checks";
import { expectNoPageOverflow, mockDatabaseReady, mockLocalAuth } from "./_helpers";

// #5107: 登録済み Q&A は質問と回答だけ。プロファイルの権限で全員が見られる。選んだら回答をそのまま返す。
// 内容は合成。

const envelope = (data: unknown) => ({ data, error_messages: [], warning_messages: [] });

const summary = {
  id: "bv-1",
  name: "プロファイル A",
  description: null,
  status: "ACTIVE",
  knowledge_base_count: 1,
  created_at: "2026-09-25T00:00:00Z",
  updated_at: "2026-09-25T00:00:00Z",
  archived_at: null,
};

const detail = {
  ...summary,
  config: { version: 1, knowledge_base_ids: ["kb-1"], query: { answer_engine: "grounded" } },
  knowledge_bases: [{ id: "kb-1", name: "ナレッジベース A" }],
};

const records = [
  { id: "faq-1", question: "合成の設定 A はどこで変えますか？", answer: "合成の画面 A の設定タブで変えます。" },
  { id: "faq-2", question: "合成の手続き B の期限は？", answer: "合成の手続き B は申請から 5 日以内です。" },
];

function faqList(items: unknown[] = records, settings: Record<string, unknown> = {}) {
  return { search_answer_profile_id: "bv-1", records: items, enabled: true, min_score: 0.92, max_suggestions: 3, ...settings };
}

async function mockFaqApi(page: Page, items: unknown[] = records) {
  await mockDatabaseReady(page);
  await mockLocalAuth(page);
  await page.route("**/api/knowledge-bases**", (route) =>
    route.fulfill({ json: envelope({ items: [], total: 0, limit: 50, offset: 0, has_next: false }) }),
  );
  await page.route("**/api/search-answer-profiles**", async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/approved-faq") && route.request().method() === "GET") {
      return route.fulfill({ json: envelope(faqList(items)) });
    }
    if (path.endsWith("/runtime-knowledge")) {
      return route.fulfill({ json: envelope({ search_answer_profile_id: "bv-1", terms: [] }) });
    }
    if (path.endsWith("/bv-1")) {
      return route.fulfill({ json: envelope(detail) });
    }
    return route.fulfill({
      json: envelope({ items: [summary], total: 1, limit: 50, offset: 0, has_next: false }),
    });
  });
}

test.describe("登録済み Q&A の管理（質問と回答だけ）", { tag: "@responsive" }, () => {
  test("見える範囲・提示の説明・2 列の取込を示し、そのまま返す設定・対象のナレッジベース・当てはめない質問は無い", async ({
    page,
  }, testInfo) => {
    await mockFaqApi(page);
    await page.goto("/search-answer-profiles?id=bv-1");

    await expect(page.getByTestId("approved-faq-visibility")).toHaveText(
      /この検索・回答プロファイルの権限を持つ人は、全員ここの Q&A を見られます。/,
    );
    await expect(page.getByTestId("approved-faq-visibility")).toContainText("文書としてナレッジベースに登録してください");
    await expect(page.locator("#approved-faq-enabled-help")).toContainText("一致度 92% 以上・最大 3 件");
    await expect(page.locator("#approved-faq-enabled-help")).toContainText("選んだ Q&A の回答をそのまま返し");
    await expect(page.locator("#approved-faq-enabled-help")).not.toContainText("LLM に渡します");
    await expect(page.getByTestId("approved-faq-direct-enabled")).toHaveCount(0);
    await expect(page.getByRole("rowheader", { name: records[0].question })).toBeVisible();

    // 追加・取込のフォームは一覧の下に常に出さず、一覧の右上のボタンから開く（#7066）。
    await expect(page.locator("#approved-faq-question")).toBeHidden();
    await expect(page.locator("#approved-faq-import-file")).toBeHidden();
    await expectNoPageOverflow(page);
    await page.getByRole("tabpanel").screenshot({ path: testInfo.outputPath("approved-faq-tab.png") });

    // 追加の欄は質問と回答だけ。開いたら質問の欄へ、閉じたら開いたボタンへフォーカスが移る。
    const addOpen = page.getByRole("button", { name: "Q&A を追加", exact: true });
    await addOpen.click();
    const addSheet = page.getByRole("dialog", { name: "Q&A を追加" });
    await expect(addSheet).toBeVisible();
    await expect(page.locator("#approved-faq-question")).toBeFocused();
    await expect(page.locator("#approved-faq-answer")).toBeVisible();
    await expect(page.locator("#approved-faq-negative")).toHaveCount(0);
    await expect(page.locator("#approved-faq-targets")).toHaveCount(0);
    await expect(page.locator("#approved-faq-import-targets")).toHaveCount(0);

    expect(await findClippedPlaceholders(page)).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath("approved-faq-add-sheet.png") });
    // 入力が無ければ確認なしで閉じる。
    await page.keyboard.press("Escape");
    await expect(addSheet).toBeHidden();
    await expect(addOpen).toBeFocused();

    const importOpen = page.getByRole("button", { name: "Excel 取込", exact: true });
    await importOpen.click();
    const importSheet = page.getByRole("dialog", { name: "Excel 取込" });
    await expect(importSheet).toBeVisible();
    await expect(page.getByTestId("approved-faq-file")).toContainText("ほかの列は無視します");
    await expect(page.getByTestId("approved-faq-template")).toHaveText("テンプレートをダウンロード");

    expect(await findClippedPlaceholders(page)).toEqual([]);
    await expectNoPageOverflow(page);
    await page.screenshot({ path: testInfo.outputPath("approved-faq-import-sheet.png") });
    await importSheet.getByRole("button", { name: "キャンセル" }).click();
    await expect(importSheet).toBeHidden();
    await expect(importOpen).toBeFocused();
  });

  test("追加の入力があるときだけ、シートを閉じる前に確認する（#7066）", async ({ page }) => {
    await mockFaqApi(page);
    await page.goto("/search-answer-profiles?id=bv-1");
    await page.getByTestId("approved-faq-add-open").click();
    const sheet = page.getByRole("dialog", { name: "Q&A を追加" });
    const question = page.locator("#approved-faq-question");
    await question.fill("合成の質問 C");
    const discard = page.getByRole("alertdialog", { name: "変更を破棄しますか" });

    await sheet.getByRole("button", { name: "キャンセル" }).click();
    await discard.getByRole("button", { name: "キャンセル" }).click();
    await expect(sheet).toBeVisible();
    await expect(question).toHaveValue("合成の質問 C");

    await sheet.getByRole("button", { name: "閉じる" }).click();
    await discard.getByRole("button", { name: "破棄して閉じる" }).click();
    await expect(sheet).toBeHidden();
    // 破棄した入力は、開き直しても残らない。
    await page.getByTestId("approved-faq-add-open").click();
    await expect(question).toHaveValue("");
  });
});

test("追加は質問と回答だけを送る", async ({ page }) => {
  await mockFaqApi(page, []);
  const added: unknown[] = [];
  await page.route("**/api/search-answer-profiles/bv-1/approved-faq", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    added.push(route.request().postDataJSON());
    await route.fulfill({ json: envelope({ ...faqList([records[0]]), inserted_count: 1, deleted_count: 0 }) });
  });

  await page.goto("/search-answer-profiles?id=bv-1");
  await page.getByTestId("approved-faq-add-open").click();
  await page.locator("#approved-faq-question").fill(records[0].question);
  await page.locator("#approved-faq-answer").fill(records[0].answer);
  await page.getByRole("button", { name: "追加", exact: true }).click();
  await expect.poll(() => added.length).toBe(1);
  expect(added[0]).toEqual({ question: records[0].question, answer: records[0].answer });
  await expect(page.getByRole("dialog", { name: "Q&A を追加" })).toBeHidden();
  await expect(page.getByText("Q&A を追加しました。")).toBeVisible();
  await expect(page.getByRole("rowheader", { name: records[0].question })).toBeVisible();
});

test("提示のオン / オフは enabled だけを保存する", async ({ page }) => {
  await mockFaqApi(page);
  const saved: unknown[] = [];
  await page.route("**/api/search-answer-profiles/bv-1/approved-faq/settings", async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    saved.push(body);
    await route.fulfill({ json: envelope(faqList(records, body)) });
  });

  await page.goto("/search-answer-profiles?id=bv-1");
  const toggle = page.getByTestId("approved-faq-enabled");
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect.poll(() => saved.length).toBe(1);
  expect(saved[0]).toEqual({ enabled: false });
  await expect(toggle).not.toBeChecked();
});

test("テンプレートをダウンロードし、取込は取込モードだけを送る", async ({ page }) => {
  await mockFaqApi(page, []);
  let templateRequests = 0;
  await page.route("**/api/search-answer-profiles/bv-1/approved-faq/import/template", async (route) => {
    templateRequests += 1;
    await route.fulfill({
      status: 200,
      headers: {
        "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "content-disposition": 'attachment; filename="approved_faq_template.xlsx"',
      },
      body: Buffer.from("synthetic template"),
    });
  });
  await page.route("**/api/search-answer-profiles/bv-1/approved-faq/import/preview", (route) =>
    route.fulfill({ json: envelope({ total: 1, rows: [{ question: "合成の質問 A", answer: "合成の回答 A", row: 2 }] }) }),
  );
  const imported: string[] = [];
  await page.route("**/api/search-answer-profiles/bv-1/approved-faq/import", async (route) => {
    imported.push(route.request().postData() ?? "");
    await route.fulfill({ json: envelope({ ...faqList([]), inserted_count: 1, deleted_count: 0 }) });
  });

  await page.goto("/search-answer-profiles?id=bv-1");
  await page.getByTestId("approved-faq-import-open").click();
  const download = page.waitForEvent("download");
  await page.getByTestId("approved-faq-template").click();
  expect((await download).suggestedFilename()).toBe("approved_faq_template.xlsx");
  expect(templateRequests).toBe(1);

  await page.getByLabel("取込む Excel ファイル").setInputFiles({
    name: "synthetic.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from("mocked preview"),
  });
  await expect(page.getByText("合成の質問 A", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "取込", exact: true }).click();
  await expect.poll(() => imported.length).toBe(1);
  expect(imported[0]).toContain('name="mode"');
  expect(imported[0]).not.toContain("target_knowledge_base_ids");
  // 取り込めたら閉じ、開き直すと前のファイルは残らない（#7066）。
  await expect(page.getByRole("dialog", { name: "Excel 取込" })).toBeHidden();
  await page.getByTestId("approved-faq-import-open").click();
  await expect(page.getByTestId("approved-faq-file-dropzone")).not.toContainText("synthetic.xlsx");
  await expect(page.getByRole("button", { name: "取込", exact: true })).toBeDisabled();
});

test("取り込みの実行中はシートを閉じず、終わったら閉じる（#7066）", async ({ page }) => {
  await mockFaqApi(page, []);
  await page.route("**/api/search-answer-profiles/bv-1/approved-faq/import/preview", (route) =>
    route.fulfill({ json: envelope({ total: 1, rows: [{ question: "合成の質問 A", answer: "合成の回答 A", row: 2 }] }) }),
  );
  let finish = () => {};
  const held = new Promise<void>((resolve) => { finish = resolve; });
  await page.route("**/api/search-answer-profiles/bv-1/approved-faq/import", async (route) => {
    await held;
    await route.fulfill({ json: envelope({ ...faqList([]), inserted_count: 1, deleted_count: 0 }) });
  });
  await page.goto("/search-answer-profiles?id=bv-1");
  await page.getByTestId("approved-faq-import-open").click();
  const sheet = page.getByRole("dialog", { name: "Excel 取込" });
  await page.getByLabel("取込む Excel ファイル").setInputFiles({
    name: "synthetic.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from("mocked preview"),
  });
  await sheet.getByRole("button", { name: "取込", exact: true }).click();
  await expect(page.getByTestId("approved-faq-import-processing")).toBeVisible();
  await sheet.getByRole("button", { name: "閉じる" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(sheet).toBeVisible();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  finish();
  await expect(sheet).toBeHidden();
  await expect(page.getByText("取込みました（追加 1 件 / 置換で削除 0 件）")).toBeVisible();
});

test("テンプレートのダウンロード中に閉じたら、失敗は閉じたシートに残さず通知する（#7066）", async ({ page }) => {
  await mockFaqApi(page, []);
  let finish = () => {};
  const held = new Promise<void>((resolve) => { finish = resolve; });
  await page.route("**/api/search-answer-profiles/bv-1/approved-faq/import/template", async (route) => {
    await held;
    await route.fulfill({ status: 500, json: { data: null, error_messages: ["合成のダウンロードの失敗。"], warning_messages: [] } });
  });
  await page.goto("/search-answer-profiles?id=bv-1");
  await page.getByTestId("approved-faq-import-open").click();
  const sheet = page.getByRole("dialog", { name: "Excel 取込" });
  await page.getByTestId("approved-faq-template").click();
  await sheet.getByRole("button", { name: "キャンセル" }).click();
  await expect(sheet).toBeHidden();
  finish();
  await expect(page.getByText("合成のダウンロードの失敗。")).toBeVisible();
  await page.getByTestId("approved-faq-import-open").click();
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText("合成のダウンロードの失敗。")).toHaveCount(0);
});
