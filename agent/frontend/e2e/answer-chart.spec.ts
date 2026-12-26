import { readFile } from "node:fs/promises";

import type { Locator, Page } from "@playwright/test";

import { MOCK_NOW, expect, test, type MockApi } from "./fixtures/mock-api";
import { expectNoPageHorizontalOverflow } from "./fixtures/page-overflow";

// #7267: 回答の表の直前の印（`<!-- chart:… -->`）を、その表の値のグラフ（SVG）にして表と並べる。
// 値は表だけが持つ。描けない印は文字として見せず、表と本文は残す。
// #7298: グラフは、見出し・凡例・値の入った PNG（画面の配色に関わらず、白い地に明るい配色）で保存できる。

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

    const column = page.getByRole("img", { name: "部門ごとの売上（円）の縦棒グラフ。値は、続く表にあります。" });
    await expect(column).toBeVisible();
    // 空の値は棒にしない。棒の高さは値に比例する（0 から始める）。
    const bars = column.locator("rect:not([fill=transparent])");
    await expect(bars).toHaveCount(3);
    const heights = await bars.evaluateAll((items) => items.map((item) => Number(item.getAttribute("height"))));
    expect(heights[0] / heights[1]).toBeCloseTo(7980592 / 7273080, 3);
    expect(heights[2] / heights[1]).toBeCloseTo(5564992 / 7273080, 3);
    await expect(column.locator("title").last()).toHaveText("新規開拓を担当する法人向けの窓口\n売上（円）: 値なし");

    // 縦棒の値は丸めない。全部が入る幅でだけ出す。
    await expect(column.getByText("7,980,592", { exact: true })).toHaveCount(viewport.width >= 1024 ? 1 : 0);
    await expect(column.getByText("798.1万", { exact: true })).toHaveCount(0);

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

test("狭い画面で、斜めの項目名と目盛りがグラフの左右で切れない", { tag: "@responsive" }, async ({ page, mockApi }) => {
  // 名前は全角 8 文字。最も左の項目が、目盛りの字の短いグラフ（左の余白が狭い）で切れやすい。
  const rows = (values: number[]) => values.map((value, index) => `| 第${"一二三四五六"[index]}営業推進本部 | ${value} |`).join("\n");
  const table = (values: number[]) => `| 部門 | 件数 |\n|---|---|\n${rows(values)}`;
  seedRun(
    mockApi,
    [
      `<!-- chart:column -->\n${table([3, 5, 2, 4, 6, 1])}`,
      `<!-- chart:column -->\n${table([3, 5])}`,
      `<!-- chart:line -->\n${table([51_800, 52_300, 51_900, 52_100])}`,
    ].join("\n\n")
  );
  await page.setViewportSize({ width: 375, height: 812 });
  await openThread(page);
  const charts = page.locator("figure svg[role=img]");
  await expect(charts).toHaveCount(3);
  await expect(charts.first().locator("text[transform]")).toHaveCount(6);
  const outside = await charts.evaluateAll((items) =>
    items.flatMap((svg) => {
      const frame = svg.getBoundingClientRect();
      return Array.from(svg.querySelectorAll("text"))
        .filter((text) => {
          const box = text.getBoundingClientRect();
          return box.left < frame.left || box.right > frame.right || box.bottom > frame.bottom;
        })
        .map((text) => text.textContent);
    })
  );
  expect(outside).toEqual([]);
  // 0 から始めない折れ線の目盛りは、丸めで同じ文字にならない。
  for (const tick of ["5.18万", "5.2万", "5.22万", "5.24万"]) {
    await expect(charts.last().getByText(tick, { exact: true })).toBeVisible();
  }
});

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

/** 保存した PNG の大きさ・名前と、決めた位置（画面の px）の色。 */
async function savePng(page: Page, button: Locator, points: readonly { x: number; y: number }[] = []) {
  const downloading = page.waitForEvent("download");
  await button.click();
  const download = await downloading;
  const data = (await readFile(await download.path())).toString("base64");
  const image = await page.evaluate(
    async ({ source, at }) => {
      const picture = new Image();
      picture.src = source;
      await picture.decode();
      const canvas = document.createElement("canvas");
      canvas.width = picture.width;
      canvas.height = picture.height;
      const context = canvas.getContext("2d")!;
      context.drawImage(picture, 0, 0);
      const color = (x: number, y: number) => Array.from(context.getImageData(x, y, 1, 1).data).slice(0, 3).join(",");
      return { width: picture.width, corner: color(2, 2), colors: at.map(({ x, y }) => color(Math.round(x * 2), Math.round(y * 2))) };
    },
    { source: `data:image/png;base64,${data}`, at: points }
  );
  return { ...image, name: download.suggestedFilename() };
}

for (const viewport of VIEWPORTS) {
  test(`暗い配色の画面から、4 種のグラフを見出し・凡例・値の入った明るい画像で保存する (${viewport.name})`, { tag: "@responsive" }, async ({ page, mockApi }) => {
    // 画像に描いた文字を控える（文字は canvas に直接描く）。
    await page.addInitScript(() => {
      window.localStorage.setItem("production-ready-agent.ui", JSON.stringify({ state: { theme: "dark" }, version: 0 }));
      const drawn: { text: string; color: string }[] = [];
      Object.assign(window, { drawnTexts: drawn });
      const fillText = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (text, ...rest) {
        drawn.push({ text, color: String(this.fillStyle) });
        return fillText.call(this, text, ...rest);
      };
    });
    const takeTexts = () =>
      page.evaluate(() => (window as unknown as { drawnTexts: { text: string; color: string }[] }).drawnTexts.splice(0));
    seedRun(
      mockApi,
      [`<!-- chart:column -->\n${SALES}`, `<!-- chart:bar -->\n${SALES}`, `<!-- chart:line -->\n${MONTHS}`, `<!-- chart:pie -->\n${SHARE}`].join("\n\n")
    );
    await page.setViewportSize(viewport);
    await openThread(page);
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);

    const expected = [
      ["部門ごとの売上（円）", "800万", "第三営業部", ...(viewport.width >= 1024 ? ["7,980,592"] : [])],
      ["部門ごとの売上（円）", "800万", "新規開拓を担当する法人向けの窓口", "7,980,592"],
      ["件数", "平均の対応時間（分）", "200", "2026/01"],
      ["分類ごとの売上（円）", "1", "保守", "60.0%", "3", "部品", "10.0%"],
    ];
    const figures = page.locator("figure");
    await expect(figures).toHaveCount(4);
    for (const [index, texts] of expected.entries()) {
      const figure = figures.nth(index);
      const image = await savePng(page, figure.getByRole("button", { name: "画像をダウンロード" }));
      expect(image.name).toMatch(/^agent-chart-\d{8}-\d{6}\.png$/);
      expect(image.corner).toBe("255,255,255");
      // 画面の 2 倍の大きさ（左右に余白が付く）。円は中身の幅まで。
      if (index < 3) expect(image.width).toBeGreaterThan((await figure.evaluate((item) => item.clientWidth)) * 2);
      const drawn = await takeTexts();
      expect(drawn.map((item) => item.text)).toEqual(expect.arrayContaining(texts));
      // 文字は濃い色（暗い配色の明るい字のままにしない）。
      for (const { color } of drawn) expect(Number.parseInt(color.slice(1, 3), 16)).toBeLessThan(0x80);
      // 見えない写しは残さない。
      await expect(page.locator("figcaption")).toHaveCount(4);
    }

    // 凡例の印は、画面と同じ並びの位置に、明るい配色の系列の色で入る。
    const line = figures.nth(2);
    const marks = await line.locator("figcaption").evaluate((caption) => {
      const base = caption.getBoundingClientRect();
      const padding = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      return Array.from(caption.querySelectorAll("svg")).map((mark) => {
        const box = mark.getBoundingClientRect();
        return { x: padding + box.left - base.left + box.width / 2, y: padding + box.top - base.top + box.height / 2 };
      });
    });
    expect((await savePng(page, line.getByRole("button", { name: "画像をダウンロード" }), marks)).colors).toEqual(["37,125,224", "212,86,15"]);
    await expectNoPageHorizontalOverflow(page);
  });
}

test("画像にできないときは理由を出し、キーボードでやり直せる", async ({ page, mockApi }) => {
  seedRun(mockApi, `<!-- chart:column -->\n${SALES}`);
  await openThread(page);
  await page.evaluate(() => {
    const toBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback) {
      HTMLCanvasElement.prototype.toBlob = toBlob;
      callback(null);
    };
  });
  const figure = page.locator("figure");
  const button = figure.getByRole("button", { name: "画像をダウンロード" });
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(figure.getByRole("alert")).toContainText("画像をダウンロードできませんでした。");
  await expect(figure.getByRole("alert")).toContainText("もう一度ダウンロードしてください。");
  await expect(button).toBeFocused();
  const downloading = page.waitForEvent("download");
  await page.keyboard.press("Enter");
  await downloading;
  await expect(figure.getByRole("alert")).toHaveCount(0);
});
