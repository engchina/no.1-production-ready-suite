import type { Page } from "@playwright/test";

import { MOCK_NOW, expect, test, type MockApi } from "./fixtures/mock-api";

// #1874: スキルを Agent Skills の形（<name>/SKILL.md と references/ の zip）で書き出す。

function seedRuntimeSkill(mockApi: MockApi) {
  mockApi.state.skills.push({
    id: "Keiri_Steps",
    name: "経理の手順",
    description: "経理の質問の手順",
    instructions: "",
    mcp_requirements: [],
    references: [],
    enabled: true,
    tags: [],
    source: "runtime",
    created_at: MOCK_NOW,
    updated_at: MOCK_NOW,
  });
}

test("一覧の行の操作からスキルを zip でダウンロードする", async ({ page, mockApi }) => {
  seedRuntimeSkill(mockApi);
  let requested = "";
  await page.route("**/api/skills/*/export", async (route) => {
    requested = new URL(route.request().url()).pathname;
    await route.fulfill({
      status: 200,
      contentType: "application/zip",
      headers: { "Content-Disposition": 'attachment; filename="keiri-steps.zip"' },
      body: Buffer.from("PK\u0005\u0006" + "\u0000".repeat(18), "binary"),
    });
  });
  await page.goto("/skills");
  await page.getByTestId("skill-row-actions-Keiri_Steps").click();
  const downloading = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Agent Skills 形式でダウンロード" }).click();
  const download = await downloading;
  // 名前は backend が決めた Agent Skills の name（フォルダ名）。
  expect(download.suggestedFilename()).toBe("keiri-steps.zip");
  expect(requested).toBe("/api/skills/Keiri_Steps/export");
  await expect(page.getByText("keiri-steps.zip をダウンロードしました")).toBeVisible();
});

test("書き出しに失敗したら理由を出す", async ({ page, mockApi }) => {
  seedRuntimeSkill(mockApi);
  await page.route("**/api/skills/*/export", (route) =>
    route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ data: null, error_messages: ["スキルが見つかりません。"], warning_messages: [] }),
    })
  );
  await page.goto("/skills");
  await page.getByTestId("skill-row-actions-Keiri_Steps").click();
  await page.getByRole("menuitem", { name: "Agent Skills 形式でダウンロード" }).click();
  await expect(page.getByText("スキルをダウンロードできませんでした。")).toBeVisible();
});

// #4537: 概要の見出しはタイトルと対象の操作だけ。説明は状態のバッジの下の本文に全文で、横にあふれずに出す。
async function expectDescriptionInOverviewBody(page: Page, description: string) {
  const overview = page.locator("[data-card]").filter({ has: page.getByTestId("skill-object-actions") });
  const header = overview.locator(":scope > div").first();
  await expect(header.getByRole("heading", { name: "概要", level: 2 })).toBeVisible();
  await expect(header.getByText(description, { exact: true })).toHaveCount(0);
  const body = overview.getByTestId("skill-overview-description");
  await expect(body).toHaveText(description);
  const badges = overview.locator(":scope > div").nth(1).locator(":scope > div").first();
  await expect(badges.getByText("有効", { exact: true })).toBeVisible();
  const [badgeBox, bodyBox] = await Promise.all([badges.boundingBox(), body.boundingBox()]);
  expect(bodyBox!.y).toBeGreaterThanOrEqual(badgeBox!.y + badgeBox!.height);
  expect(await body.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
}

test("実行時のスキルも説明を概要の本文に出し、説明が空なら何も出さない", { tag: "@responsive" }, async ({ page, mockApi }) => {
  const runtimeSkill = (id: string, name: string, description: string) => ({
    id,
    name,
    description,
    instructions: "",
    mcp_requirements: [],
    references: [],
    enabled: true,
    tags: [],
    source: "runtime",
    created_at: MOCK_NOW,
    updated_at: MOCK_NOW,
  });
  mockApi.state.skills.push(
    runtimeSkill("synthetic-runtime", "合成の実行時スキル", "合成の説明。概要の本文に出します。"),
    runtimeSkill("synthetic-empty", "説明のない合成スキル", "")
  );
  await page.goto("/skills?id=synthetic-runtime");
  await expectDescriptionInOverviewBody(page, "合成の説明。概要の本文に出します。");
  const button = page.getByTestId("skill-object-actions").getByRole("button", { name: "Agent Skills 形式でダウンロード", exact: true });
  await expect(button).toBeInViewport({ ratio: 1 });
  await page.goto("/skills?id=synthetic-empty");
  await expect(page.getByRole("heading", { name: "説明のない合成スキル", level: 1 })).toBeVisible();
  await expect(page.getByTestId("skill-object-actions")).toBeVisible();
  await expect(page.getByTestId("skill-overview-description")).toHaveCount(0);
});

const SYNTHETIC_SKILL_ID =`synthetic-skill-${"identifier".repeat(24)}`;
const SYNTHETIC_DESCRIPTION = `合成の長い説明です。${"説明を省略せず保持します。".repeat(28)} ${"synthetic_identifier_".repeat(20)}`;
const SYNTHETIC_INSTRUCTIONS = Array.from({length:80},(_,i)=>`## 合成段落 ${i+1}\n\n完全な説明 ${i+1}。利用者が最後まで読み、同じ内容を書き出せることを確認します。`).join("\n\n");
for (const theme of ["light","dark"] as const) {
  test(`長いスキル概要と指示を省略せず操作できる ${theme}`,{tag:"@responsive"},async({page,mockApi},testInfo)=>{
    await page.addInitScript(value=>localStorage.setItem("production-ready-suite.ui",JSON.stringify({state:{theme:value,sidebarCollapsed:true},version:0})),theme);
    mockApi.state.skills.push({id:SYNTHETIC_SKILL_ID,name:`合成スキル${"SyntheticName".repeat(14)}`,description:SYNTHETIC_DESCRIPTION,instructions:SYNTHETIC_INSTRUCTIONS,mcp_requirements:[],references:[],enabled:true,tags:[],source:"builtin",created_at:MOCK_NOW,updated_at:MOCK_NOW});
    const zip=Buffer.from("PK\u0005\u0006"+"\u0000".repeat(18),"binary");let requested="";
    await page.route("**/api/skills/*/export",route=>{requested=decodeURIComponent(new URL(route.request().url()).pathname);return route.fulfill({contentType:"application/zip",headers:{"Content-Disposition":'attachment; filename="synthetic-skill.zip"'},body:zip});});
    await page.goto(`/skills?id=${encodeURIComponent(SYNTHETIC_SKILL_ID)}`);
    const button=page.getByTestId("skill-object-actions").getByRole("button",{name:"Agent Skills 形式でダウンロード",exact:true});await expect(button).toBeVisible();
    const geometry=await page.getByTestId("skill-instructions-view").locator("..").evaluate(e=>({height:e.clientHeight,scroll:e.scrollHeight,max:getComputedStyle(e).maxHeight}));
    await testInfo.attach("instruction-geometry",{body:JSON.stringify(geometry),contentType:"application/json"});
    await testInfo.attach("export-geometry",{body:JSON.stringify(await button.boundingBox()),contentType:"application/json"});
    await button.scrollIntoViewIfNeeded();
    await page.screenshot({path:testInfo.outputPath(`skill-overview-${theme}.png`),fullPage:true});
    await expect.poll(()=>page.evaluate(()=>({document:document.documentElement.scrollWidth<=innerWidth,main:document.querySelector("main")!.scrollWidth<=document.querySelector("main")!.clientWidth}))).toEqual({document:true,main:true});
    const box=await button.boundingBox();expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    expect(await button.locator("span").first().evaluate(e=>e.scrollWidth<=e.clientWidth)).toBe(true);
    await expect(page.getByText(SYNTHETIC_DESCRIPTION,{exact:true})).toBeVisible();
    await expectDescriptionInOverviewBody(page,SYNTHETIC_DESCRIPTION);
    await expect(button).toBeInViewport({ratio:1});
    const region=page.getByRole("region",{name:"指示",exact:true});await expect(region).toBeVisible();expect(await region.evaluate(e=>e.scrollHeight>e.clientHeight)).toBe(true);
    await region.focus();await expect(region).toBeFocused();await page.keyboard.press("Control+End");
    await expect.poll(()=>region.evaluate(e=>e.scrollTop+e.clientHeight>=e.scrollHeight-2)).toBe(true);
    // 指示の欄は最後まで読める（欄の見える範囲に最後の見出しが入る）。フォーカスで欄の上端を貼り付いた見出しの下に出す
    // （WCAG 2.4.11。#6303）ので、欄（最大 42rem）と見出しの高さの和が画面の高さを超えると（1280×720 では見出しが
    // 40px を超えるだけで超える）欄の下端が画面の外に出る。画面の中に入れるのはページのスクロールで行う。
    const lastHeading=region.getByRole("heading",{name:"合成段落 80",exact:true});
    expect(await lastHeading.evaluate(h=>{const r=h.closest("[role=region]")!.getBoundingClientRect(),b=h.getBoundingClientRect();return b.top>=r.top&&b.bottom<=r.bottom;})).toBe(true);
    await lastHeading.scrollIntoViewIfNeeded();await expect(lastHeading).toBeInViewport();
    await page.screenshot({path:testInfo.outputPath(`skill-instructions-end-${theme}.png`)});
    await button.focus();await expect(button).toBeFocused();const downloading=page.waitForEvent("download");await page.keyboard.press("Enter");const download=await downloading;
    expect(requested).toBe(`/api/skills/${SYNTHETIC_SKILL_ID}/export`);expect(download.suggestedFilename()).toBe("synthetic-skill.zip");
    const saved=testInfo.outputPath("synthetic-skill.zip");await download.saveAs(saved);const {readFile}=await import("node:fs/promises");expect(await readFile(saved)).toEqual(zip);
    expect(mockApi.state.skills.find(s=>s.id===SYNTHETIC_SKILL_ID)!.instructions).toBe(SYNTHETIC_INSTRUCTIONS);
  });
  test(`短いスキル指示を上限高へ引き伸ばさない ${theme}`,{tag:"@responsive"},async({page,mockApi})=>{
    await page.addInitScript(value=>localStorage.setItem("production-ready-suite.ui",JSON.stringify({state:{theme:value},version:0})),theme);
    mockApi.state.skills.push({id:"synthetic-short",name:"短い合成スキル",description:"短い説明",instructions:"短い合成本文。",mcp_requirements:[],references:[],enabled:true,tags:[],source:"builtin",created_at:MOCK_NOW,updated_at:MOCK_NOW});
    await page.goto("/skills?id=synthetic-short");const region=page.getByTestId("skill-instructions-view").locator("..");await expect(region).toBeVisible();const size=await region.evaluate(e=>({height:e.clientHeight,scroll:e.scrollHeight,root:parseFloat(getComputedStyle(document.documentElement).fontSize)}));expect(size.scroll).toBeLessThanOrEqual(size.height);expect(size.height).toBeLessThan(26.25*size.root);
  });
}
