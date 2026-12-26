import type { Page } from "@playwright/test";

import { MOCK_NOW, expect, test, type MockApi } from "./fixtures/mock-api";
import { expectNoPageHorizontalOverflow } from "./fixtures/page-overflow";

// #7267: 回答の表の直前の印（`<!-- chart:… -->`）を、その表の値のグラフ（SVG）にして表と並べる。
// 値は表だけが持つ。描けない印は文字として見せず、表と本文は残す。

const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile-375", width: 375, height: 812 },
];
const SALES = [
  "| 部門 | 売上（円） |",
  "|---|---|",
  "| 第三営業部 | 7980592 |",
  "| 第一営業部 | 7273080 |",
  "| 直販窓口 | 5564992 |",
  "| 新規開拓を担当する法人向けの窓口 | NULL |",
].join("\n");
const MONTHS = [
  "| 月 | 件数 | 平均の対応時間（分） |",
  "|---|---|---|",
  "| 2026/01 | 152 | 58.3 |",
  "| 2026/02 |  | 63.3 |",
  "| 2026/03 | 184 | 64.2 |",
].join("\n");
const SHARE = ["| 分類 | 売上（円） |", "|---|---|", "| 保守 | 60 |", "| 機器 | 30 |", "| 部品 | 10 |"].join("\n");

function seedRun(mockApi: MockApi, text: string) {
  mockApi.state.runs.push({
    id: "run-chart",
    goal: "部門別の売上は？",
    agent_id: "default",
    runtime_id: "builtin",
    status: "completed",
    steps: [],
    events: [],
    approvals: [],
    artifacts: [{ id: "answer", name: "回答", kind: "answer", content: { text }, created_at: MOCK_NOW }],
    pending_tool_calls: [],
    metadata: {},
    created_by_user_uuid: "local",
    thread_id: `thread_${"c".repeat(32)}`,
    created_at: MOCK_NOW,
    updated_at: MOCK_NOW,
  });
}

async function openThread(page: Page) {
  await page.goto("/chat");
  await page.getByTestId("chat-history-toggle").click();
  if (page.viewportSize()!.width >= 1024) {
    await page.getByTestId("chat-history").getByRole("button", { name: /^部門別の売上は？/ }).click();
  } else {
    await page.getByRole("dialog", { name: "会話の履歴" }).getByText("部門別の売上は？").click();
  }
}

for (const viewport of VIEWPORTS) {
  test(`回答の表の値を 4 種のグラフにして表と並べる (${viewport.name})`, { tag: "@responsive" }, async ({ page, mockApi }) => {
    seedRun(
      mockApi,
      [
        "部門別の売上です。",
        `<!-- chart:column -->\n${SALES}`,
        `<!-- chart:bar -->\n${SALES}`,
        `<!-- chart:line -->\n${MONTHS}`,
        `<!-- chart:pie -->\n${SHARE}`,
      ].join("\n\n")
    );
    await page.setViewportSize(viewport);
    await openThread(page);

    const column = page.getByRole("img", { name: "部門ごとの売上（円）の縦棒グラフ。値はすぐ下の表にあります。" });
    await expect(column).toBeVisible();
    // 空の値は棒にしない。棒の高さは値に比例する（0 から始める）。
    const bars = column.locator("rect:not([fill=transparent])");
    await expect(bars).toHaveCount(3);
    const heights = await bars.evaluateAll((items) => items.map((item) => Number(item.getAttribute("height"))));
    expect(heights[0] / heights[1]).toBeCloseTo(7980592 / 7273080, 3);
    expect(heights[2] / heights[1]).toBeCloseTo(5564992 / 7273080, 3);
    await expect(column.locator("title").last()).toHaveText("新規開拓を担当する法人向けの窓口\n売上（円）: 値なし");

    await expect(page.getByRole("img", { name: /横棒グラフ/ }).getByText("7,980,592", { exact: true })).toBeVisible();
    // 系列が 2 つなら凡例を出し、空の値で線を切る。
    const line = page.getByRole("img", { name: /^月ごとの件数・平均の対応時間（分）の折れ線グラフ/ });
    await expect(line).toBeVisible();
    const paths = await line.locator("path[fill=none]").evaluateAll((items) => items.map((item) => item.getAttribute("d") ?? ""));
    expect(paths.map((path) => path.match(/M/g)?.length)).toEqual([2, 1]);
    // 円の凡例は、番号・名前・割合を文字で持つ。
    await expect(page.getByRole("img", { name: /円グラフ/ })).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: "保守" })).toHaveText("1保守60.0%");

    // 表は 4 つとも残り、印は文字として出ない。
    await expect(page.getByRole("table")).toHaveCount(4);
    await expect(page.getByText("chart", { exact: false }).filter({ hasText: "<!--" })).toHaveCount(0);
    await expectNoPageHorizontalOverflow(page);
    // グラフは、置かれた枠の中に収まる（1.4.10）。
    const overflow = await page.locator("figure").evaluateAll((items) => items.map((item) => item.scrollWidth - item.clientWidth));
    expect(overflow.every((value) => value <= 1)).toBe(true);
  });
}

test("描けないグラフは、印を見せずに表と理由だけを出す", async ({ page, mockApi }) => {
  seedRun(
    mockApi,
    [
      `<!-- chart:column -->\n${SALES.replace("7980592", "[伏せ字]")}`,
      `${SHARE}\n\nグラフは表示していません（数値でない値が含まれています）。`,
      "<!-- chart:pie -->\n表の無い本文です。",
    ].join("\n\n")
  );
  await openThread(page);
  await expect(page.getByText("グラフは表示していません（数値でない値が含まれています）。")).toBeVisible();
  await expect(page.getByText("表の無い本文です。")).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(2);
  await expect(page.locator("figure")).toHaveCount(0);
  await expect(page.getByText("<!--")).toHaveCount(0);
});
