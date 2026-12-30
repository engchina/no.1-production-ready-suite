import AxeBuilder from "@axe-core/playwright";

import { expect, type Page, test } from "./fixtures/test";

import {
  enableSearchAnswer,
  expectedControlHeight,
  expectNoPageOverflow,
  mockDatabaseReady,
  mockLocalAuth,
  selectSearchAnswerProfile,
} from "./_helpers";

/**
 * RAG 検索・回答の不足の回帰テスト（#304）。
 * 参照 KB が 0 件の検索・回答プロファイルでは検索しない。
 */

const envelope = (data: unknown) => ({ json: { data, error_messages: [], warning_messages: [] } });

const view = (id: string, name: string, knowledgeBaseCount: number) => ({
  id,
  name,
  description: null,
  status: "ACTIVE",
  knowledge_base_count: knowledgeBaseCount,
  created_at: "2026-06-19T00:00:00Z",
  updated_at: "2026-06-19T00:00:00Z",
  archived_at: null,
});

const VIEWS = [view("bv-1", "経理ビュー", 1), view("bv-empty", "準備中ビュー", 0)];
const NO_KB_MESSAGE =
  "このプロファイルにナレッジベースを追加してください。";

const summary = (index: number) => ({
  trace_id: `trace-${index}`,
  search_answer_profile_id: "bv-1",
  surface: "search",
  answer_engine: "grounded",
  question: `質問 ${index} 番`,
  confidence: null,
  created_at: "2026-09-25T01:00:00Z",
});

test.beforeEach(async ({ page }) => {
  await mockDatabaseReady(page);
  await mockLocalAuth(page);
  await page.route("**/api/search-answer-profiles**", (route) =>
    route.fulfill(envelope({ items: VIEWS, total: VIEWS.length, limit: 50, offset: 0, has_next: false }))
  );
  await page.route("**/api/settings/answer-records", (route) =>
    route.fulfill(envelope({ retention_days: 30 }))
  );
  await page.route("**/api/feedback/current**", (route) => route.fulfill(envelope([])));
});

async function mockAnswerHistory(page: Page, total: number) {
  const offsets: number[] = [];
  await page.route("**/api/search/answers**", async (route) => {
    const url = new URL(route.request().url());
    const limit = Number(url.searchParams.get("limit"));
    const offset = Number(url.searchParams.get("offset"));
    offsets.push(offset);
    const items = Array.from(
      { length: Math.max(0, Math.min(limit, total - offset)) },
      (_, index) => summary(offset + index + 1)
    );
    await route.fulfill(
      envelope({ items, total, limit, offset, has_next: offset + items.length < total })
    );
  });
  return offsets;
}

test("対象の検索・回答プロファイルは 1 つを選ぶ欄で、検索・参照 KB の件数・キーボードで選べる（#635）", async ({
  page,
}) => {
  await mockAnswerHistory(page, 0);
  await page.goto("/search");

  const trigger = page.getByRole("button", { name: /検索・回答プロファイル/ });
  // ラベルを見せない欄は、何を選ぶ欄かを値の位置に出す（#7153）。
  await expect(trigger).toContainText("検索・回答プロファイルを選択");
  // 必須はラベルの「必須」のタグで読み上げる（ボタンは aria-required を持てない。#1595。compact は値の後ろに必須を置く。#6115）。
  await expect(trigger).not.toHaveAttribute("aria-required");
  await expect(trigger).toHaveAccessibleName(/検索・回答プロファイル.*必須/);
  // 欄の下に説明文（helper）は出さない（#664）。
  await expect(page.getByText("選んだ検索・回答プロファイルが参照するナレッジベースを検索し")).toHaveCount(0);
  // 閉じたボタンに虫眼鏡は無く、値と開閉の印だけ（#1771）。
  await expect(trigger.locator("svg.lucide-search")).toHaveCount(0);
  await expect(trigger.locator("svg.lucide-chevron-down")).toBeVisible();

  await trigger.click();
  // 欄のラベルは RAG 検索・チャットで同じ「検索・回答プロファイル」（#860）。検索欄の名前は「<ラベル>を検索」。
  const search = page.getByRole("combobox", { name: "検索・回答プロファイルを検索" });
  const listbox = page.getByRole("listbox", { name: /検索・回答プロファイル/ });
  await expect(search).toBeFocused();
  await expect(search).toHaveAttribute("placeholder", "検索・回答プロファイルの名前・説明で検索…");
  // 虫眼鏡は開いたパネルの検索欄だけ（ボタンと検索欄で 2 つ並ばない。#1771）。
  await expect(page.locator("[data-searchable-select-popover] svg.lucide-search")).toHaveCount(1);
  await expect(trigger.locator("svg.lucide-search")).toHaveCount(0);
  // 参照 KB が 0 件の検索・回答プロファイルも隠さず、件数を出して後ろに並べる。
  await expect(listbox.getByRole("option")).toHaveText([/経理ビュー.*参照 KB 1 件/, /準備中ビュー.*参照 KB 0 件/]);
  await expect(page.getByRole("checkbox", { name: "参照 KB なしを隠す" })).toHaveCount(0);

  await search.fill("経理");
  await expect(listbox.getByRole("option")).toHaveCount(1);
  await search.press("Enter");
  await expect(listbox).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(trigger).toContainText("経理ビュー");
  // 選択済みの chip は出さない（単一選択）。
  await expect(page.getByLabel("経理ビュー を選択から外す")).toHaveCount(0);

  // 別の検索・回答プロファイルへ置き換える（追加にならない）。Esc で閉じるとボタンへ戻る。
  await trigger.press("ArrowDown");
  await expect(search).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(listbox).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await selectSearchAnswerProfile(page, /準備中ビュー/);
  await expect(trigger).toContainText("準備中ビュー");
  await expect(trigger).not.toContainText("経理ビュー");
  await expectNoPageOverflow(page);
});

test("参照 KB が 0 件の検索・回答プロファイルでは理由を示し、検索を送らない", async ({ page }) => {
  let streamRequests = 0;
  await mockAnswerHistory(page, 0);
  await page.route("**/api/search/stream", async (route) => {
    streamRequests += 1;
    await route.fulfill({ status: 500, json: { data: null, error_messages: [], warning_messages: [] } });
  });

  await page.goto("/search");
  await selectSearchAnswerProfile(page, /準備中ビュー/);
  await expect(page.getByRole("alert").filter({ hasText: NO_KB_MESSAGE })).toBeVisible();
  await page.getByRole("textbox", { name: "RAG 検索" }).fill("交通費の上限は？");
  await page.getByRole("button", { name: "送信", exact: true }).click();
  // 送信せず、検索前の案内のまま（回答の生成を始めない）。
  await expect(page.getByText("質問を入力して「送信」を押してください。")).toBeVisible();
  await expect(page.getByRole("button", { name: "停止" })).toHaveCount(0);
  expect(streamRequests).toBe(0);
  await expectNoPageOverflow(page);

  // KB のある検索・回答プロファイルを足せば理由は消える（KB のある検索・回答プロファイルの KB だけを検索する）。
  await selectSearchAnswerProfile(page, /経理ビュー/);
  await expect(page.getByText(NO_KB_MESSAGE)).toHaveCount(0);
});

test("backend が参照 KB のない検索・回答プロファイルを 409 で断ったら、その理由を表示する", async ({ page }) => {
  await mockAnswerHistory(page, 0);
  await page.route("**/api/search/stream", (route) =>
    route.fulfill({
      status: 409,
      json: { data: null, error_messages: [NO_KB_MESSAGE], warning_messages: [] },
    })
  );

  await page.goto("/search");
  await selectSearchAnswerProfile(page, /経理ビュー/);
  await page.getByRole("textbox", { name: "RAG 検索" }).fill("交通費の上限は？");
  await page.getByRole("button", { name: "送信", exact: true }).click();
  await expect(page.getByText(NO_KB_MESSAGE)).toBeVisible();
});

test("RAG 検索画面には回答履歴の一覧を出さない（#444）", async ({ page }) => {
  await mockAnswerHistory(page, 4);

  await page.goto("/search");
  await selectSearchAnswerProfile(page, /経理ビュー/);
  await expect(page.getByRole("textbox", { name: "RAG 検索" })).toBeVisible();
  await expect(page.getByText("DocRAG の回答履歴")).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "回答履歴のページ" })).toHaveCount(0);
});

// 検索の対象はフォームの幅で選ぶ（#3918）。
for (const viewport of [
  { name: "1280", width: 1280, height: 800 },
  { name: "1920", width: 1920, height: 1000 },
  { name: "375", width: 375, height: 812 },
]) {
  test(`検索の対象はフォームに置く (${viewport.name})`, {tag: "@responsive"}, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockAnswerHistory(page, 0);

    const measure = async (placeholder: string) => {
      const trigger = page.getByRole("button", { name: /検索・回答プロファイル/ });
      await expect(trigger).toBeVisible();
      await expect(trigger).toContainText(placeholder);
      await expect(trigger).not.toHaveAttribute("aria-required");
      // compact は「ラベル 値 必須」（#4560）。
      await expect(trigger).toHaveAccessibleName(new RegExp(`^検索・回答プロファイル\\s*${placeholder}\\s*必須$`));
      await expect(page.getByText("選んだ検索・回答プロファイルが参照するナレッジベースを検索し")).toHaveCount(0);
      const box = await trigger.evaluate((button) => {
        const container = button.parentElement!.parentElement!;
        const style = getComputedStyle(container);
        const inner =
          container.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        const rect = button.getBoundingClientRect();
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
        return { width: rect.width, left: rect.left, inner, height: rect.height, rem };
      });
      await trigger.click();
      const panel = page.locator("[data-searchable-select-popover]");
      await expect(panel).toBeVisible();
      const menu = (await panel.boundingBox())!;
      const expected = Math.min(viewport.width - 2 * box.rem, Math.max(20 * box.rem, box.width));
      expect(Math.abs(menu.width - expected)).toBeLessThanOrEqual(1);
      if (box.width >= 20 * box.rem) expect(Math.abs(menu.x - box.left)).toBeLessThanOrEqual(1);
      await page.keyboard.press("Escape");
      return box;
    };

    await page.goto("/search");
    const search = await measure("検索・回答プロファイルを選択");
    // 未選択の「必須」は値の直後に共有の間隔で置き、矢印だけを右端に残す（値と矢印の中ほどに浮かせない。#5384）。
    const badgeLayout = await page.getByRole("button", { name: /検索・回答プロファイル/ }).evaluate((button) => {
      const badge = button.querySelector<HTMLElement>("[id$='-required']")!;
      const value = badge.previousElementSibling as HTMLElement;
      const chevron = button.lastElementChild as SVGElement;
      const gap = parseFloat(getComputedStyle(badge.parentElement!).columnGap);
      const [b, v, c] = [badge, value, chevron].map((node) => node.getBoundingClientRect());
      return { valueGap: b.left - v.right, gap, chevronGap: c.left - b.right };
    });
    expect(Math.abs(badgeLayout.valueGap - badgeLayout.gap)).toBeLessThanOrEqual(0.5);
    expect(badgeLayout.chevronGap).toBeGreaterThanOrEqual(badgeLayout.gap);
    expect(Math.abs(search.width - Math.min(search.inner, 40 * search.rem))).toBeLessThanOrEqual(1);

    await selectSearchAnswerProfile(page, "経理ビュー");
    await expect(page.getByRole("button", { name: /検索・回答プロファイル/ })).toContainText("経理ビュー");
    await expectNoPageOverflow(page);
  });
}

// #4560: 対象の選択欄の placeholder は欄の幅に収め（375px でも 1 行の高さ）、見えている文字を
// 読み上げ名に同じ並びで含める（WCAG 2.5.3 Label in Name。axe の label-content-name-mismatch）。
for (const viewport of [
  { name: "1280", width: 1280, height: 800 },
  { name: "375", width: 375, height: 812 },
]) {
  test(`対象の選択欄の placeholder は欄に収まり、読み上げ名は見えている文字を含む (${viewport.name})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockAnswerHistory(page, 0);
    await page.goto("/search");
    const trigger = page.getByRole("button", { name: /検索・回答プロファイル/ });
    await expect(trigger).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`profile-select-search-${viewport.name}.png`) });
    const box = await trigger.evaluate((button) => {
      const value = button.querySelector('[id$="-value"]') as HTMLElement;
      const lineHeight = parseFloat(getComputedStyle(value).lineHeight);
      return {
        height: button.getBoundingClientRect().height,
        clipped: value.scrollWidth > value.clientWidth + 1,
        lines: Math.round(value.getBoundingClientRect().height / lineHeight),
      };
    });
    const axe = await new AxeBuilder({ page })
      .include(`#${await trigger.getAttribute("id")}`)
      .withRules(["label-content-name-mismatch"])
      .analyze();
    expect({
      clipped: box.clipped,
      lines: box.lines,
      tooTall: box.height > (await expectedControlHeight(page)) + 0.5,
      axe: axe.violations.map((violation) => violation.id),
    }).toEqual({ clipped: false, lines: 1, tooTall: false, axe: [] });
    await expectNoPageOverflow(page);
  });
}

test("回答の生成がオンのときだけ、チャットと同じ「回答するモデル」を出して選んだモデルで検索する（#7469）", { tag: "@responsive" }, async ({ page }) => {
  const bodies: Record<string, unknown>[] = [];
  let models = [{ model_id: "model-a", display_name: "モデル A" }, { model_id: "model-b", display_name: "モデル B" }];
  await mockAnswerHistory(page, 0);
  await page.route("**/api/search/models*", (route) => route.fulfill(envelope({ models, default_model_name: "モデル C" })));
  await page.route("**/api/search/stream", async (route) => {
    bodies.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({ status: 500, json: { data: null, error_messages: [], warning_messages: [] } });
  });
  const send = async (question: string) => {
    await page.getByRole("textbox", { name: "RAG 検索" }).fill(question);
    await page.getByRole("button", { name: "送信", exact: true }).click();
  };

  await page.goto("/search");
  await selectSearchAnswerProfile(page, /経理ビュー/);
  const row = page.getByTestId("chat-model-row");
  await expect(row).toHaveCount(0);
  await enableSearchAnswer(page);
  await expect(row.getByRole("combobox")).toContainText("既定（モデル C）");
  // 並びは「拡張あり」→「LLM で回答を生成する」→「回答するモデル」で、入力欄のすぐ上に置く。
  const options = page.getByTestId("search-options");
  await expect(options).toHaveText(/拡張あり.*LLM で回答を生成する.*回答するモデル/s);
  const [optionsBox, inputBox] = await Promise.all([options.boundingBox(), page.locator("#search-query").boundingBox()]);
  expect(inputBox!.y - (optionsBox!.y + optionsBox!.height)).toBeLessThan(16);
  await expectNoPageOverflow(page);
  await send("合成の質問 A");
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0]).not.toHaveProperty("model_id");

  await row.getByRole("combobox").click();
  await page.getByRole("option", { name: "モデル B", exact: true }).click();
  // 送る直前に選べなくなったモデル。失敗で選択肢を読み直し、選び直すまで送らない（「再試行」も同じ）。
  models = [models[0]];
  await send("合成の質問 B");
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1]).toMatchObject({ generate_answer: true, model_id: "model-b" });
  await expect(row).toContainText("前に選んだモデルは使えなくなりました");
  await page.getByRole("button", { name: "再試行" }).click();
  await expect(row.getByRole("combobox")).toBeFocused();
  // 回答の生成をオフにした後の「再試行」も、選択欄を出して選び直しを求める。
  await page.getByTestId("search-generate-answer").click();
  await expect(row).toHaveCount(0);
  await page.getByRole("button", { name: "再試行" }).click();
  await expect(row.getByRole("combobox")).toBeFocused();
  // 開き直しても、残した選択を黙って「既定」に戻さない。
  await page.reload();
  await expect(row).toContainText("前に選んだモデルは使えなくなりました");
  await send("合成の質問 C");
  await expect(row.getByRole("combobox")).toBeFocused();
  expect(bodies).toHaveLength(2);
  // 回答を作らない検索は、モデルを使わないので止めない。
  await page.getByTestId("search-generate-answer").click();
  await expect(row).toHaveCount(0);
  await send("合成の質問 D");
  await expect.poll(() => bodies.length).toBe(3);
  expect(bodies[2]).not.toHaveProperty("model_id");
  // 選び直した後の「再試行」は、同じ質問を、選び直したモデルで送る。
  await enableSearchAnswer(page);
  await row.getByRole("combobox").click();
  await page.getByRole("option", { name: "モデル A", exact: true }).click();
  models = [{ model_id: "model-b", display_name: "モデル B" }];
  await send("合成の質問 E");
  await expect.poll(() => bodies.length).toBe(4);
  await expect(row).toContainText("前に選んだモデルは使えなくなりました");
  await row.getByRole("combobox").click();
  await page.getByRole("option", { name: "モデル B", exact: true }).click();
  await page.getByRole("button", { name: "再試行" }).click();
  await expect.poll(() => bodies.length).toBe(5);
  expect(bodies[4]).toMatchObject({ query: "合成の質問 E", model_id: "model-b" });
});

test("チャットで選べるモデルが無ければ「回答するモデル」を出さない（#7469）", async ({ page }) => {
  await mockAnswerHistory(page, 0);
  await page.route("**/api/search/models*", (route) => route.fulfill(envelope({ models: [], default_model_name: "モデル C" })));
  await page.goto("/search");
  await selectSearchAnswerProfile(page, /経理ビュー/);
  const loaded = page.waitForResponse("**/api/search/models*");
  await enableSearchAnswer(page);
  await loaded;
  await expect(page.getByTestId("chat-model-row")).toHaveCount(0);
});

// #3739: プロファイルの選択は後続ページも検索対象にする。
test("RAG検索で51件目以降のプロファイルを検索し、再読込後も選択を保持する", async ({ page }, testInfo) => {
  const profiles = Array.from({ length: 50 }, (_, i) => view(`profile-${i}`, `検証用_候補${i + 1}`, 1));
  const target = view("profile-last", "検証用_最後の候補", 1);
  const offsets: number[] = [];
  await page.route("**/api/search-answer-profiles?**", async (route) => {
    const offset = Number(new URL(route.request().url()).searchParams.get("offset") ?? 0);
    offsets.push(offset);
    await route.fulfill(envelope({
      items: offset === 0 ? profiles : [target], total: 51, limit: 50, offset, has_next: offset === 0,
    }));
  });
  await page.goto("/search");
  await selectSearchAnswerProfile(page, target.name);
  await expect(page.getByRole("button", { name: new RegExp(target.name) })).toBeVisible();
  expect(offsets).toContain(50);
  await page.reload();
  await expect(page.getByRole("button", { name: new RegExp(target.name) })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("search-profile-after-first-page.png") });
});
