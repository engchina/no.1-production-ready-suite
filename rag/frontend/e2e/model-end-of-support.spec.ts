import { mockModelEndOfSupport } from "../../../platform/packages/ui/e2e/model-end-of-support-scenario";

import { mockLocalAuth } from "./_helpers";
import { expect, test } from "./fixtures/test";

test.beforeEach(async ({ page }) => {
  await mockLocalAuth(page);
});

test("サポート終了日を保存し、使っている検索・回答プロファイルを後継に切り替える (#7235)", { tag: "@responsive" }, async ({ page }) => {
  const received = await mockModelEndOfSupport(page, {
    usages: [
      {
        kind: "search_answer_profile",
        kind_label: "検索・回答プロファイル",
        id: "p1",
        name: "プロファイル A",
        model_id: "model-a",
        registered: true,
        blocked_reason: "",
        switch_note: "",
      },
    ],
  });
  await page.goto("/settings/model");
  await page.getByLabel("モデル 3 のサポート終了日").fill("2027-01-01");
  await expect(page.getByText("今日で終了", { exact: true })).toBeVisible();
  // 保存していない変更があるあいだは、一覧だけを見られる。
  const open = page.getByRole("button", { name: "モデル A を使っている所" });
  await open.click();
  const sheet = page.getByRole("dialog", { name: "モデル A を使っている所" });
  await expect(sheet.getByText(/未保存の変更があります/)).toBeVisible();
  await sheet.getByRole("button", { name: "閉じる" }).click();
  await page.getByRole("button", { name: "登録モデル: 保存" }).click();
  await expect.poll(() => received.saved.length).toBe(1);
  expect(received.saved[0]).toMatchObject({
    enterprise_ai: { models: [{}, {}, { model_id: "model-c", end_of_support_date: "2027-01-01" }] },
  });

  await open.click();
  await sheet.getByRole("checkbox", { name: "既定のテキストモデル を選択" }).uncheck();
  await sheet.getByRole("combobox", { name: "後継のモデル" }).click();
  await page.getByRole("option", { name: "モデル C" }).click();
  await sheet.getByRole("button", { name: "1 件を切り替え" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "切り替え" }).click();
  await expect(sheet.getByRole("row", { name: /プロファイル A/ })).toContainText("切り替え済み");
  expect(received.switches[0]).toEqual({
    model_id: "model-a",
    successor_model_id: "model-c",
    items: [{ kind: "search_answer_profile", id: "p1", model_id: "model-a" }],
  });
});

test("下書きを残して切り替えた後にプロファイルを開き直しても、保存で旧モデルに戻さない (#7235)", { tag: "@responsive" }, async ({ page }) => {
  const received = await mockModelEndOfSupport(page, {
    usages: [
      {
        kind: "search_answer_profile",
        kind_label: "検索・回答プロファイル",
        id: "p1",
        name: "プロファイル A",
        model_id: "model-a",
        registered: true,
        blocked_reason: "",
        switch_note: "",
      },
    ],
  });
  const profile = {
    id: "p1",
    name: "プロファイル A",
    description: "合成の設定",
    status: "ACTIVE",
    knowledge_base_count: 1,
    knowledge_bases: [{ id: "kb-1", name: "ナレッジベース A" }],
    created_at: "2026-06-19T00:00:00Z",
    updated_at: "2026-06-19T00:00:00Z",
    archived_at: null,
  };
  const saved: { config: { answer_model_id?: string } }[] = [];
  const release: (() => void)[] = [];
  await page.route("**/api/search-answer-profiles**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const json = (data: unknown) => route.fulfill({ json: { data, error_messages: [], warning_messages: [] } });
    if (pathname.endsWith("/answer-models")) {
      return json(["a", "b", "c"].map((id) => ({ model_id: `model-${id}`, display_name: `モデル ${id.toUpperCase()}`, kind: "text" })));
    }
    if (pathname.endsWith("/p1")) {
      if (request.method() === "PATCH") saved.push(request.postDataJSON());
      // 切り替えの後の取得は、応答を待たせて、その間に前の値で開かないことを確かめる。
      else if (received.switches.length > 0 && saved.length === 0) await new Promise<void>((resolve) => release.push(resolve));
      const model = received.switches.length > 0 ? "model-c" : "model-a";
      return json({ ...profile, config: { version: 1, knowledge_base_ids: ["kb-1"], query: {}, answer_model_id: model } });
    }
    return json(pathname.endsWith("/search-answer-profiles") ? { items: [profile], total: 1, limit: 100, offset: 0 } : {});
  });
  // 再読込せずに画面を移る（React Query の cache を残す）。
  const openPath = (path: string) =>
    page.evaluate((next) => {
      window.history.pushState(null, "", next);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }, path);
  const model = page.locator("#search-answer-profile-answer-model");

  await page.goto("/search-answer-profiles?id=p1");
  await expect(model).toContainText("モデル A");
  // 説明だけを変えた、保存していない下書きを残して移る。
  await page.getByRole("textbox", { name: "説明", exact: true }).fill("合成の設定（変更）");
  await page.getByTestId("editor-back").click();
  await page.getByRole("alertdialog", { name: "保存していない変更があります" }).getByRole("button", { name: "移動する" }).click();
  await expect(page).toHaveURL(/\/search-answer-profiles$/);
  await openPath("/settings/model");
  await page.getByRole("button", { name: "モデル A を使っている所" }).click();
  const sheet = page.getByRole("dialog", { name: "モデル A を使っている所" });
  await sheet.getByRole("combobox", { name: "後継のモデル" }).click();
  await page.getByRole("option", { name: "モデル C" }).click();
  await sheet.getByTestId("model-usage-submit").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "切り替え" }).click();
  await expect(sheet.getByRole("row", { name: /プロファイル A/ })).toContainText("切り替え済み");

  await openPath("/search-answer-profiles?id=p1");
  await expect.poll(() => release.length).toBe(1);
  await expect(page.getByTestId("search-answer-profile-detail-loading")).toBeVisible();
  await expect(model).toHaveCount(0);
  release[0]();
  await expect(model).toContainText("モデル C");
  await expect(page.getByRole("textbox", { name: "説明", exact: true })).toHaveValue("合成の設定（変更）");
  await page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => saved.length).toBe(1);
  expect(saved[0].config.answer_model_id).toBe("model-c");
});

test("開いたままの間に別の画面で切り替わっても、説明だけの保存で旧モデルに戻さない (#7235)", { tag: "@responsive" }, async ({ page }) => {
  let stored = {
    description: "合成の設定",
    config: { version: 1, knowledge_base_ids: ["kb-1"], query: {}, answer_model_id: "model-a" },
  };
  const saved: (typeof stored)[] = [];
  let reads = 0;
  await page.route("**/api/search-answer-profiles**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const json = (data: unknown) => route.fulfill({ json: { data, error_messages: [], warning_messages: [] } });
    if (pathname.endsWith("/answer-models")) {
      return json(["a", "c"].map((id) => ({ model_id: `model-${id}`, display_name: `モデル ${id.toUpperCase()}`, kind: "text" })));
    }
    if (!pathname.endsWith("/p1")) return json({});
    if (route.request().method() === "PATCH") {
      stored = route.request().postDataJSON();
      saved.push(stored);
    } else reads += 1;
    return json({
      id: "p1",
      name: "プロファイル A",
      status: "ACTIVE",
      knowledge_base_count: 1,
      knowledge_bases: [{ id: "kb-1", name: "ナレッジベース A" }],
      created_at: "2026-06-19T00:00:00Z",
      updated_at: "2026-06-19T00:00:00Z",
      archived_at: null,
      ...stored,
    });
  });
  // 別のタブから戻ったときの取り直し。
  const returnToTab = () => page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  const model = page.locator("#search-answer-profile-answer-model");
  const description = page.getByRole("textbox", { name: "説明", exact: true });

  await page.goto("/search-answer-profiles?id=p1");
  await expect(model).toContainText("モデル A");
  await description.fill("合成の設定（変更）");
  // カーソルを途中に置いたまま取り直す。
  await description.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(2, 2));
  stored = { ...stored, config: { ...stored.config, answer_model_id: "model-c" } };
  await returnToTab();
  await expect(model).toContainText("モデル C");
  await expect(description).toBeFocused();
  await page.keyboard.type("X");
  await expect(description).toHaveValue("合成Xの設定（変更）");

  const before = reads;
  await page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => saved.length).toBe(1);
  expect(saved[0]).toMatchObject({ description: "合成Xの設定（変更）", config: { answer_model_id: "model-c" } });
  // 保存の後の取り直しで、未保存に戻らない（一覧へ戻るときに確認が出ない）。
  await expect.poll(() => reads).toBeGreaterThan(before);
  await returnToTab();
  await expect(description).toHaveValue("合成Xの設定（変更）");
  await page.getByTestId("editor-back").click();
  await expect(page).toHaveURL(/\/search-answer-profiles$/);
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
});
