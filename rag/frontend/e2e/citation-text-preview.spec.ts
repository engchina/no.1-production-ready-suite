import structuredSource from "./fixtures/structured-source-reader.json";
import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures/test";
import { expectNoPageOverflow, mockDatabaseReady, mockLocalAuth, selectSearchAnswerProfile } from "./_helpers";

// #2512: 抜粋の長い根拠で「抜粋と頁・章節」を開いても、原文のプレビューを画面の外へ押し出さない（Agent と同じ共通の
// `EvidenceSourceSheet`）。抜粋は要約の中の高さに上限のある領域でスクロールし（Tab で届き、下端のフェードで続きを
// 示す）、テキストの原本は引用した箇所へ移って強調する。内容はすべて合成のデータ。

const PROFILE = {
  id: "profile-a",
  name: "プロファイル A",
  description: null,
  status: "ACTIVE",
  knowledge_base_count: 1,
  created_at: "2026-10-18T00:00:00Z",
  updated_at: "2026-10-18T00:00:00Z",
  archived_at: null,
};

const LINES = Array.from({ length: 80 }, (_, index) => `合成の項目 ${index + 1} の本文です。`);
const DOCUMENT_TEXT = [
  "{",
  '  "items": [',
  ...LINES.map((line, index) => `    { "id": ${index + 1}, "text": "${line}" },`),
  "  ]",
  "}",
].join("\n");
const EXCERPT = LINES.slice(49, 79).join("\n");

const CITATIONS = [
  {
    document_id: "doc-a",
    chunk_id: "doc-a:cs-1:1",
    text: EXCERPT,
    score: 0.5,
    rerank_score: 0.7,
    file_name: "文書 A.json",
    category_name: null,
    metadata: { context_role: "evidence", vector_rank: 1, content_kind: "text", section_path: "第 1 章" },
  },
];

function searchStreamBody(citations: object[]): string {
  return [
    `event: metadata\ndata: ${JSON.stringify({
      trace_id: "trace-text",
      elapsed_ms: 12,
      guardrail_warnings: [],
      diagnostics: { retrieval_strategy: "hybrid", retrieval_strategy_adapter: "grounded" },
    })}\n\n`,
    `event: citations\ndata: ${JSON.stringify(citations)}\n\n`,
    `event: done\ndata: ${JSON.stringify({ trace_id: "trace-text" })}\n\n`,
  ].join("");
}

async function search(page: Page, citations: object[] = CITATIONS) {
  await page.addInitScript(() => localStorage.setItem("production-ready-rag.ui", JSON.stringify({state:{theme:matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"},version:0})));
  await mockDatabaseReady(page);
  await mockLocalAuth(page);
  await page.route("**/api/search-answer-profiles**", (route) =>
    route.fulfill({
      json: {
        data: { items: [PROFILE], total: 1, limit: 50, offset: 0, has_next: false },
        error_messages: [],
        warning_messages: [],
      },
    })
  );
  await page.route("**/api/search/stream", (route) =>
    route.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: searchStreamBody(citations) })
  );
  await page.route("**/api/documents/doc-a/content**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json; charset=utf-8", body: DOCUMENT_TEXT })
  );
  await page.route("**/api/documents/doc-a/reader?**", route => route.fulfill({ json: { data: readerWindow(EXCERPT, new URL(route.request().url()).searchParams) } }));
  await page.goto("/search");
  await selectSearchAnswerProfile(page, /プロファイル A/);
  await page.keyboard.press("Escape");
  await page.getByRole("textbox", { name: "RAG 検索" }).fill("合成の質問");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await expect(page.getByTestId("evidence-card")).toHaveCount(1);
}

test("抜粋の長い根拠を開いてもプレビューは画面に残り、テキストの原本は引用の箇所を強調する", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await search(page);
  await page.getByTestId("evidence-card").getByRole("button", { name: "文書 A.json の根拠を表示" }).click();
  const sheet = page.getByRole("dialog", { name: "検索で見つかった箇所" });
  const summary = sheet.getByTestId("evidence-source-summary");
  const toggle = summary.getByTestId("evidence-excerpt-toggle");
  await toggle.click();
  const scroll = summary.getByRole("region", { name: "抜粋と頁・章節" });
  await expect(scroll.getByTestId("citation-text")).toContainText(LINES[49]);
  // 抜粋は上限の高さの中でスクロールし、続きがあることを下端のフェードで示す。
  await expect(scroll).toHaveAttribute("data-overflowing", "true");
  await expect(scroll.getByTestId("evidence-excerpt-fade")).toHaveCSS("opacity", "1");
  const viewport = page.viewportSize()!;
  expect((await scroll.boundingBox())!.height).toBeLessThanOrEqual(viewport.height * 0.3);
  // プレビューは押し出されず、画面の中に十分な高さで残る。
  const preview = sheet.getByTestId("evidence-source-preview");
  const previewBox = (await preview.boundingBox())!;
  expect(previewBox.y + previewBox.height / 2).toBeLessThanOrEqual(viewport.height);
  expect(viewport.height - previewBox.y).toBeGreaterThanOrEqual(viewport.height * 0.35);
  const reader = preview.getByTestId("evidence-reader");
  await expect(reader.locator("mark")).toContainText(LINES[49]);
  await expect(reader.locator("mark")).toBeInViewport();
  await expect(reader).toContainText("追加の参考文脈");
  await expect(reader.getByRole("table", {name:"引用元の表"}).getByRole("columnheader").first()).toContainText("項目");
  await reader.getByRole("button", { name: "後文を読む", exact: true }).click();
  await expect(reader).toContainText("合成の続き");
  await reader.getByRole("button", { name: "引用位置に戻る", exact: true }).click();
  await expect(reader.locator("mark")).toContainText(LINES[49]);
  await expect(reader.locator("mark")).toBeInViewport();
  await expectNoPageOverflow(page);
  await page.screenshot({ path: testInfo.outputPath(`rag-long-excerpt-${testInfo.project.name}.png`) });
  // 抜粋の領域は Tab で届き、キーボードで最後まで読める（読み終えるとフェードを消す）。
  await toggle.focus();
  await page.keyboard.press("Tab");
  await expect(scroll).toBeFocused();
  await page.keyboard.press("End");
  await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await expect(scroll.getByTestId("evidence-excerpt-fade")).toHaveCSS("opacity", "0");
});

// #4092: 再索引で引用の版が無くなった根拠は、赤いエラーと再試行ではなく案内にする。本当の障害はエラーのまま。
test("引用の版が無い根拠は案内を出し、障害はエラーと再試行のまま", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await search(page);
  let failure = { status: 409, json: { data: null, error_messages: ["資料の版が変わりました。"], warning_messages: [], error_code: "source_stale" } as object };
  await page.route("**/api/documents/doc-a/reader?**", route => route.fulfill(failure));
  // 今の版に同じ本文が 1 件だけある、とは決まらなかった（#4169）。
  await page.route("**/api/documents/doc-a/chunks/**", route => route.fulfill(failure));
  await page.getByTestId("evidence-card").getByRole("button", { name: "文書 A.json の根拠を表示" }).click();
  const sheet = page.getByRole("dialog", { name: "検索で見つかった箇所" });
  const preview = sheet.getByTestId("evidence-source-preview");
  const notice = preview.getByTestId("source-version-stale-notice");
  await expect(notice).toContainText("資料が再処理されたため、回答時点の引用の版は表示できません。");
  await expect(notice.getByRole("status")).toBeVisible();
  await expect(notice).toBeInViewport();
  await expect(preview.getByRole("alert")).toHaveCount(0);
  await expect(preview.getByRole("button")).toHaveCount(0);
  // 保存した抜粋は要約で読める。
  await expect(sheet.getByTestId("evidence-source-summary")).toContainText("文書 A.json");
  await expectNoPageOverflow(page);
  await page.screenshot({ path: testInfo.outputPath(`rag-stale-citation-${testInfo.project.name}.png`) });
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();

  failure = { status: 500, json: { data: null, error_messages: ["合成の障害です。"], warning_messages: [] } };
  await page.getByTestId("evidence-card").getByRole("button", { name: "文書 A.json の根拠を表示" }).click();
  await expect(preview.getByRole("alert")).toContainText("合成の障害です。");
  await expect(preview.getByRole("button", { name: "再試行" })).toBeVisible();
  await expect(preview.getByTestId("source-version-stale-notice")).toHaveCount(0);
});

// #4169: 消えた版の引用は、今の版の同じ本文で開き、引用した版ではないことを必ず示す。
test("引用の版が消えても今の版の同じ本文を開いて案内を出し、確認の失敗は再試行できる", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await search(page);
  const old = CITATIONS[0].chunk_id;
  const current = "doc-a:cs-2:4";
  const stale = { status: 409, json: { data: null, error_messages: ["資料の版が変わりました。"], warning_messages: [], error_code: "source_stale" } };
  let failed = false;
  let currentStale = false;
  await page.route("**/api/documents/doc-a/reader?**", route => {
    const params = new URL(route.request().url()).searchParams;
    return route.fulfill(params.get("chunk_id") === old || currentStale ? stale : { json: { data: readerWindow(EXCERPT, params) } });
  });
  await page.route("**/api/documents/doc-a/chunks/**", route => {
    if (!failed) {
      failed = true;
      return route.fulfill({ status: 500, json: { data: null, error_messages: ["合成の障害です。"], warning_messages: [] } });
    }
    return route.fulfill({ json: { data: { ...CITATIONS[0], chunk_id: current, carried_over_from_chunk_id: old }, error_messages: [], warning_messages: [] } });
  });
  const open = page.getByTestId("evidence-card").getByRole("button", { name: "文書 A.json の根拠を表示" });
  await open.click();
  const sheet = page.getByRole("dialog", { name: "検索で見つかった箇所" });
  const preview = sheet.getByTestId("evidence-source-preview");
  await expect(preview.getByRole("alert")).toContainText("合成の障害です。");
  await preview.getByRole("button", { name: "再試行" }).click();
  await expect(preview.getByTestId("source-carried-over-notice")).toContainText("資料が再処理されたため、現在の版で本文が同じ箇所を表示しています。");
  await expect(preview.getByTestId("source-carried-over-notice").getByRole("status")).toBeInViewport();
  await expect(preview.locator("mark")).toContainText(LINES[49]);
  await expect(preview.getByTestId("source-version-stale-notice")).toHaveCount(0);
  await expect(preview.getByRole("alert")).toHaveCount(0);
  await expectNoPageOverflow(page);
  await page.screenshot({ path: testInfo.outputPath(`rag-carried-over-${testInfo.project.name}.png`) });
  // 開いている間に今の版も変わったら、失効の案内だけにする。
  currentStale = true;
  await preview.getByRole("button", { name: "後文を読む", exact: true }).click();
  await expect(preview.getByTestId("source-version-stale-notice")).toBeVisible();
  await expect(preview.getByTestId("source-carried-over-notice")).toHaveCount(0);
});

// Office の原本は reader ではなく変換の確認（preview-source）で失効が分かる。引き継いだ後は、今の版の頁を出す。
test("Office の引用の版が消えても今の版の頁を開いて案内を出す", { tag: "@responsive" }, async ({ page }) => {
  const old = { ...CITATIONS[0], file_name: "文書 A.docx", metadata: { ...CITATIONS[0].metadata, recipe_id: "r1", chunk_set_id: "cs-1", page_start: 1, page_end: 1 } };
  const current = { ...old, chunk_id: "doc-a:cs-2:4", metadata: { ...old.metadata, chunk_set_id: "cs-2", page_start: 2, page_end: 2 }, carried_over_from_chunk_id: old.chunk_id };
  await search(page, [old]);
  await page.route("**/api/documents/doc-a/recipes/r1/preview-source?**", route =>
    new URL(route.request().url()).searchParams.get("chunk_set_id") === "cs-1"
      ? route.fulfill({ status: 409, json: { data: null, error_messages: ["資料の版が変わりました。"], warning_messages: [], error_code: "source_stale" } })
      : route.fulfill({ json: { data: { file_name: "synthetic.pdf", content_type: "application/pdf", is_pdf: true, is_structured_records: false }, error_messages: [], warning_messages: [] } })
  );
  await page.route("**/api/documents/doc-a/chunks/**", route => route.fulfill({ json: { data: current, error_messages: [], warning_messages: [] } }));
  const versions = new Set<string | null>();
  await page.route(/\/api\/documents\/doc-a\/recipes\/r1\/preview-pages/, route => {
    const url = new URL(route.request().url());
    versions.add(url.searchParams.get("chunk_set_id"));
    return /preview-pages\/\d+$/.test(url.pathname)
      ? route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="612" height="792"/>' })
      : route.fulfill({ json: { data: { page_count: 3, pages: [1, 2, 3].map(page_number => ({ page_number, width: 612, height: 792 })) }, error_messages: [], warning_messages: [] } });
  });
  await page.getByTestId("evidence-card").getByRole("button", { name: "文書 A.docx の根拠を表示" }).click();
  const preview = page.getByRole("dialog", { name: "検索で見つかった箇所" }).getByTestId("evidence-source-preview");
  await expect(preview.getByTestId("source-carried-over-notice")).toContainText("現在の版で本文が同じ箇所を表示しています。");
  await expect(preview.getByText("2 / 3")).toBeVisible();
  await expect(preview.getByTestId("source-version-stale-notice")).toHaveCount(0);
  expect([...versions]).toEqual(["cs-2"]);
  await expectNoPageOverflow(page);
});

function readerWindow(quote: string, params: URLSearchParams) {
  const cursor = params.get("cursor");
  const scope = params.get("scope");
  const section = params.get("section_id");
  const continuation = cursor !== null;
  const body = section ? "目次で選んだ節の冒頭" : scope === "parent" ? "親章節の冒頭" : scope === "section" ? "本節の冒頭" : cursor === "before" ? "合成の前文" : continuation ? "合成の続き" : "前文。".repeat(400) + quote;
  return { revision: "v1", anchor_status: "exact", section_path: ["章 A", "節 A"], scope: scope ?? "paragraph",
    blocks: [{ id: continuation ? cursor : scope ?? "anchor", text: body, offset: 0, highlights: continuation || scope ? [] : [[1200, 1200 + quote.length]], cited: !continuation && !scope }, { id: "context", kind: "table", text: "<table><tr><th>項目</th><th>値</th></tr><tr><td>A</td><td>1</td></tr></table>", offset: 0, highlights: [], cited: false }],
    previous_cursor: scope ? null : "before", next_cursor: continuation ? null : "after",
    outline: Array.from({length:25}, (_,i) => ({id:`section-${i}`,title:`節 ${i+1}：合成の長い章節見出しを折り返して表示する`,parent_id:null,has_children:false})) };
}

test("長い目次は本文を押し出さず、五つの読み取り操作で選んだ範囲へ移る", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await search(page);
  await expect(page.locator("html")).toHaveClass(new RegExp(testInfo.project.use.colorScheme === "dark" ? "dark" : "^(?!.*dark)"));
  await page.getByTestId("evidence-card").getByRole("button", { name: "文書 A.json の根拠を表示" }).click();
  const reader = page.getByTestId("evidence-reader");
  const body = reader.getByRole("region", {name:"引用元の本文"});
  const outline = reader.getByTestId("evidence-reader-outline");
  await expect(body.locator("mark")).toBeInViewport();
  await reader.getByRole("button", {name:"前文を読む",exact:true}).click();
  await expect(body).toContainText("合成の前文");
  await expect(body.locator('[data-reader-current="true"]').locator("p").first()).toBeInViewport();
  await expect(reader.getByTestId("evidence-reader-location")).toHaveText("前文へ移動しました。");
  await reader.getByRole("button", {name:"本節を読む",exact:true}).click();
  await expect(body).toContainText("本節の冒頭");
  await expect(body.locator('[data-reader-current="true"]').locator("p").first()).toBeInViewport();
  await expect(body).toBeFocused();
  await expect.poll(() => body.evaluate(node => node.scrollTop)).toBe(0);
  await expect(reader.getByRole("button", {name:"前文を読む",exact:true})).toBeDisabled();
  await reader.getByRole("button", {name:"親章節を読む",exact:true}).click();
  await expect(body).toContainText("親章節の冒頭");
  await expect(body.locator('[data-reader-current="true"]').locator("p").first()).toBeInViewport();
  await reader.getByTestId("evidence-reader-outline-toggle").click();
  await expect(outline).toHaveAttribute("open", "");
  const nav = outline.getByRole("navigation", {name:"目次"});
  expect((await nav.boundingBox())!.height).toBeGreaterThan(page.viewportSize()!.height * .2);
  await expect(body).toBeInViewport();
  expect((await body.boundingBox())!.height).toBeGreaterThanOrEqual(page.viewportSize()!.height * .2);
  await page.screenshot({path:testInfo.outputPath(`reader-outline-${testInfo.project.name}.png`)});
  await nav.getByRole("button").last().focus();
  await page.keyboard.press("Enter");
  await expect(outline).not.toHaveAttribute("open", "");
  await expect(body).toContainText("目次で選んだ節の冒頭");
  await expect(body.locator('[data-reader-current="true"]').locator("p").first()).toBeInViewport();
  await page.screenshot({path:testInfo.outputPath(`reader-section-selected-${testInfo.project.name}.png`),animations:"disabled"});
  await expect(body).toBeFocused();
  await reader.getByRole("button", {name:"引用位置に戻る",exact:true}).click();
  await expect(body.locator("mark")).toBeInViewport();
  await reader.getByRole("button", {name:"後文を読む",exact:true}).click();
  await expect(body).toContainText("合成の続き");
  await expect(body.locator('[data-reader-current="true"]').locator("p").first()).toBeInViewport();
  await page.screenshot({path:testInfo.outputPath(`reader-after-selected-${testInfo.project.name}.png`),animations:"disabled"});
  await expect(reader.getByRole("button", {name:"後文を読む",exact:true})).toBeDisabled();
  await expectNoPageOverflow(page);
});


test("前後文の明示移動は新しい本文を表示し、四窓目でも取得が重複しない", {tag:"@responsive"}, async ({page}) => {
  await search(page);
  await page.route("**/api/documents/doc-a/reader?**", route => {
    const params = new URL(route.request().url()).searchParams;
    const number = Number(params.get("cursor") ?? "0");
    return route.fulfill({json:{data:{revision:"v1",anchor_status:"exact",section_path:[],scope:"paragraph",
      blocks:[{id:`window-${number}`,text:`窓 ${number} の本文。` + "合成の長い段落。\n".repeat(100),offset:0,highlights:[],cited:number===0}],
      previous_cursor:number>0?String(number-1):null,next_cursor:String(number+1),outline:[]}}});
  });
  await page.getByTestId("evidence-card").getByRole("button", {name:"文書 A.json の根拠を表示"}).click();
  const reader = page.getByTestId("evidence-reader");
  const body = reader.getByRole("region", {name:"引用元の本文"});
  for(let i=1;i<=2;i++) {
    await reader.getByRole("button",{name:"後文を読む",exact:true}).click();
    await expect(body.locator(`[data-reader-block="window-${i}:0"]`)).toHaveCount(1);
    await expect(body.locator(`[data-reader-block="window-${i}:0"]`).locator("p").first()).toBeInViewport();
  }
  const retained = body.locator('[data-reader-block="window-1:0"]');
  await retained.evaluate(node => node.scrollIntoView({block:"start"}));
  await expect(retained.locator("p").first()).toBeInViewport();
  await reader.getByRole("button",{name:"後文を読む",exact:true}).click();
  await expect(body.locator('[data-reader-block="window-3:0"]')).toHaveCount(1);
  await expect(body.locator("[data-reader-block]")).toHaveCount(3);
  await expect(body.locator('[data-reader-block="window-0:0"]')).toHaveCount(0);
  await expect(body.locator('[data-reader-block="window-3:0"]').locator("p").first()).toBeInViewport();
  await reader.getByRole("button",{name:"前文を読む",exact:true}).click();
  await expect(body.locator('[data-reader-block="window-0:0"]')).toHaveCount(1);
  await expect(body.locator("[data-reader-block]")).toHaveCount(3);
  await expect(body.locator('[data-reader-block="window-0:0"]').locator("p").first()).toBeInViewport();
});

test("前項を開き上部の操作で引用位置に戻る", {tag:"@responsive"}, async ({page},testInfo) => {
  await search(page);
  await page.route("**/api/documents/doc-a/reader?**", route => {
    const params = new URL(route.request().url()).searchParams;
    const target = params.get("cursor") === "first";
    const block = target
      ? {id:"first",text:"第一項の本文です。",cited:false,highlights:[]}
      : {id:"second",text:"😀前項を参照する。",cited:true,highlights:[[0,3]],references:[{start:1,end:3,cursor:"first"}]};
    return route.fulfill({json:{data:{...readerWindow(EXCERPT,params),blocks:[{...block,offset:0}]}}});
  });
  await page.getByTestId("evidence-card").getByRole("button",{name:"文書 A.json の根拠を表示"}).click();
  const reader = page.getByTestId("evidence-reader");
  const reference = reader.getByRole("button",{name:"前項",exact:true});
  const back = reader.getByRole("button",{name:"引用位置に戻る",exact:true});
  await expect(reference.locator("mark")).toHaveText("前項");
  await expect(reader.getByTestId("original-source-panel")).toHaveCount(0);
  await page.screenshot({path:testInfo.outputPath("reference.png")});
  await reference.click();
  await expect(reader.locator("[data-reader-current=true]")).toContainText("第一項の本文です。");
  await expect(reference).toHaveCount(0);
  await expect(back).toHaveCount(1);
  await page.screenshot({path:testInfo.outputPath("destination.png")});
  await back.click();
  await expect(reference).toBeVisible();
  await expectNoPageOverflow(page);
});

for (const extension of ["txt", "md", "markdown", "candidate.md", "unresolved.md", "csv", "xlsx", "docx", "json", "html", "htm"]) {
  test(`Chatの原文の段落を強調する (${extension})`, {tag:"@responsive"}, async ({page}, testInfo) => {
    await mockDatabaseReady(page); await mockLocalAuth(page);
    const name = `synthetic.${extension}`;
    const structured = extension === "csv" || extension === "xlsx" || extension === "docx" ? structuredSource[extension] : null;

    const cited = {document_id:"doc-text",chunk_id:"chunk-text",file_name:name,text:structured?.window.blocks.find(block=>block.cited)?.text ?? "見出し\n合成😀の本文です。",score:1,metadata:{recipe_id:"r1",chunk_set_id:"cs1",element_ids:structured ? [structured.element_id] : ["h","a"],context_role:"evidence",answer_citation_lines:extension.endsWith(".md") ? [] : [1],answer_citation_candidate_lines:extension.endsWith(".md") ? [1] : [],answer_citation_provenance:"child"}};
    await page.route("**/api/search-answer-profiles**", route => route.fulfill({json:{data:{items:[PROFILE],total:1,limit:50,offset:0,has_next:false},error_messages:[],warning_messages:[]}}));
    await page.route("**/api/chat/conversations**", route => {
      const detail = {id:"c-text",search_answer_profile_id:PROFILE.id,title:"合成の原文確認",status:"ACTIVE",owned:true,message_count:2,created_at:"2026-11-01T00:00:00Z",updated_at:"2026-11-01T00:00:00Z",messages:[
        {message_id:"u-text",conversation_id:"c-text",role:"USER",content:"合成の値を教えてください。",status:"COMPLETE",created_at:"2026-11-01T00:00:00Z",citations:[],guardrail_warnings:[]},
        {message_id:"a-text",reply_to_message_id:"u-text",model:"synthetic-model",conversation_id:"c-text",role:"ASSISTANT",content:`資料により確認できた事項\n・合成😀の本文です。\n根拠：${name}`,status:"COMPLETE",created_at:"2026-11-01T00:00:01Z",citations:[cited],guardrail_warnings:[]},
      ]};
      return route.fulfill({json:{data:new URL(route.request().url()).pathname.endsWith("/c-text") ? detail : {items:[{...detail,messages:undefined}],total:1,offset:0,limit:25,has_next:false},error_messages:[],warning_messages:[]}});
    });
    await page.route("**/api/documents/doc-text/reader?**", route => route.fulfill({json:{data:{revision:"v1",anchor_status:extension === "unresolved.md" ? "unresolved" : "exact",section_path:extension === "md" ? ["合成の章", "合成の節"] : [],blocks:[
      {id:"h",text:"見出し",offset:0,highlights:extension === "unresolved.md" ? [] : [[0,3]],cited:true},
      {id:"a",text:"合成😀の本文です。",offset:0,highlights:extension === "unresolved.md" ? [] : [[0,9]],cited:true},
      {id:"other",text:"別の文脈です。",offset:0,highlights:[],cited:false},
    ],outline:[],previous_cursor:extension === "md" ? "before" : null,next_cursor:extension === "md" ? "after" : null,scope:"paragraph"},error_messages:[],warning_messages:[]}}));
    if(structured) {
      await page.route("**/api/documents/doc-text/recipes/r1/preview-source?**",route=>route.fulfill({json:{data:{file_name:"synthetic.jsonl",content_type:"application/vnd.production-ready.structured-records+jsonl",is_pdf:false,is_structured_records:true}}}));
      await page.route("**/api/documents/doc-text/reader?**",route=>route.fulfill({json:{data:{...structured.window,revision:"cs1"}}}));
    }
    await page.goto(`/chat?conversation_id=c-text&search_answer_profile_id=${PROFILE.id}`);
    await page.getByTestId("chat-answer-body").getByRole("button").filter({hasText:name}).first().click();
    const reader=page.getByTestId("evidence-reader-content");
    if(structured) {
      await expect(reader.locator("[data-source-record]")).not.toHaveCount(0);
      // 引用した記録の表は項目と値の縦の一覧にして枠ごと強調し（値ごとの mark は付けない）、前後の記録は表のまま
      // （#5415）。Word の段落の文は従来どおり mark で強調する。
      const citedRecord = reader.locator("[data-source-record-cited]");
      await expect(citedRecord.first()).toBeVisible();
      await expect(citedRecord.first().locator("dt").first()).toBeVisible();
      await expect(citedRecord.locator("mark")).toHaveCount(0);
      await expect(citedRecord.getByRole("table")).toHaveCount(0);
      if (extension === "docx") await expect(reader.locator("mark").first()).toBeVisible();
      if (extension === "csv") await expect(reader.getByRole("table").last()).toBeVisible();
      await expectNoPageOverflow(page);
    } else if (extension === "unresolved.md") await expect(reader.locator("mark")).toHaveCount(0);
    else await expect(reader.locator("mark")).toHaveText(["見出し","合成😀の本文です。"]);
    await expect(reader.locator('[data-reader-cited="false"] mark')).toHaveCount(0);
    if (extension.endsWith(".md")) {
      await expect(page.getByTestId("evidence-source-notice")).toHaveCount(0);
      if (extension === "candidate.md") await expect(reader).not.toContainText("引用位置を確定できないため");
      else await expect(page.getByTestId("evidence-reader")).toContainText("引用位置を確定できないため");
    }
    if (extension === "md") {
      let release!: () => void;
      let fail = false;
      await page.route("**/api/documents/doc-text/reader?**", async route => {
        await new Promise<void>(resolve => { release = resolve; });
        if (fail) await route.fulfill({status:500,json:{error_messages:["合成の取得失敗"]}});
        else await route.fulfill({json:{data:readerWindow("合成😀の本文です。",new URL(route.request().url()).searchParams)}});
      });
      const root = page.getByTestId("evidence-reader");
      for (const direction of ["前文を読む", "後文を読む"]) {
        fail = direction === "後文を読む";
        await root.getByRole("button",{name:direction,exact:true}).click();
        const loading = root.getByTestId("evidence-reader-loading");
        await expect(loading).toBeVisible();
        // 本文を出したままの読み直しは 1 行の高さ（遅延の案内の予約の行を置かない。#5415）。
        await expect(loading.locator("[data-processing-slow]")).toHaveCount(0);
        const afterButton = root.getByRole("button",{name:"後文を読む",exact:true});
        const afterBox = (await afterButton.boundingBox())!;
        expect(afterBox.y + afterBox.height).toBeLessThanOrEqual(page.viewportSize()!.height);
        await expect(afterButton).toBeInViewport();
        await expect(reader).toHaveAttribute("aria-busy","true");
        await expect(reader).toHaveClass(/bg-surface-sunken/);
        await expect(loading.locator(".animate-pulse")).toHaveCount(0);
        await expect(loading.locator("[data-processing-label]")).toBeVisible();
        expect((await loading.boundingBox())!.height).toBeLessThan(120);
        await expect(loading).toContainText("00:01",{timeout:4000});
        await page.screenshot({path:testInfo.outputPath(`markdown-loading-${direction}-${testInfo.project.name}.png`)});
        release();
        await expect(reader).toHaveAttribute("aria-busy","false");
        await expect(reader).not.toHaveClass(/bg-surface-sunken/);
        if (fail) {
          await expect(root).toContainText("合成の取得失敗");
          fail = false;
          await root.getByRole("button",{name:"再試行",exact:true}).click();
          await expect(reader).toHaveAttribute("aria-busy","true");
          await expect(loading).toBeVisible();
        const afterButton = root.getByRole("button",{name:"後文を読む",exact:true});
        const afterBox = (await afterButton.boundingBox())!;
        expect(afterBox.y + afterBox.height).toBeLessThanOrEqual(page.viewportSize()!.height);
        await expect(afterButton).toBeInViewport();
          release();
          await expect(reader).toHaveAttribute("aria-busy","false");
          await expect(reader).toContainText("合成の続き");
        }
        else await expect(reader).toContainText("合成の前文");
      }
    }
    await expect(page.getByTestId("original-source-panel")).toHaveCount(0);
    await expectNoPageOverflow(page);
    await page.screenshot({path:testInfo.outputPath(`text-source-chat-${extension}.png`)});
  });
}


test("通常表は保存された範囲に対応する2つ目のセルだけを強調する", {tag:"@responsive"}, async ({page}, testInfo) => {
  await search(page);
  const text = '<table><tr><th>項目</th><th>値</th></tr><tr><td>合成A</td><td>同じ値😀 &amp; 前<br>後</td></tr><tr><td>合成B</td><td>同じ値😀 &amp; 前<br>後</td></tr></table>';
  const start = Array.from(text.slice(0,text.lastIndexOf("同じ値"))).length;
  await page.route("**/api/documents/doc-a/reader?**", route => route.fulfill({json:{data:{revision:"v1",anchor_status:"exact",section_path:[],scope:"paragraph",blocks:[{id:"table",kind:"table",text,offset:0,cited:true,highlights:[[start,start+3]]}],outline:[],previous_cursor:null,next_cursor:null}}}));
  await page.getByTestId("evidence-card").getByRole("button",{name:"文書 A.json の根拠を表示"}).click();
  const reader = page.getByTestId("evidence-reader-content");
  await expect(reader.getByRole("table")).toBeVisible();
  await page.screenshot({path:testInfo.outputPath(`table-initial-${testInfo.project.name}.png`),animations:"disabled"});
  await expect(reader.locator("mark")).toHaveText("同じ値😀 & 前\n後");
  await expect(reader.getByRole("cell").filter({hasText:"合成A"})).toBeVisible();
  await expect(reader.getByRole("row").filter({hasText:"合成A"}).locator("mark")).toHaveCount(0);
  await expect(reader).toContainText("セル単位で強調");
  await expectNoPageOverflow(page);
  await page.screenshot({path:testInfo.outputPath(`table-highlight-${testInfo.project.name}.png`),animations:"disabled"});
  if (testInfo.project.name === "desktop") {
    await page.setViewportSize({width:1920,height:1080});
    await expectNoPageOverflow(page);
    await page.screenshot({path:testInfo.outputPath("table-highlight-wide.png"),animations:"disabled"});
    await page.setViewportSize({width:1280,height:900});
    await page.evaluate(()=>document.documentElement.classList.add("dark"));
    await expectNoPageOverflow(page);
    await page.screenshot({path:testInfo.outputPath("table-highlight-dark.png"),animations:"disabled"});
  }
});


test("実解析の縦線表は同じ保存範囲からセルを強調し、参照文脈には付けない", {tag:"@responsive"}, async ({page}, testInfo) => {
  await search(page);
  const text='| 項目 | 値 |\n| 合成A | 同じ値😀 & 前 後 |\n| 合成B | 同じ値😀 & 前 後 |';
  const start=Array.from(text.slice(0,text.lastIndexOf('同じ値'))).length;
  await page.route("**/api/documents/doc-a/reader?**",route=>route.fulfill({json:{data:{revision:"v1",anchor_status:"exact",section_path:[],scope:"paragraph",blocks:[{id:"table",kind:"table",text,offset:0,cited:true,highlights:[[start,start+3]]},{id:"context",kind:"table",text,offset:0,cited:false,highlights:[[start,start+3]]}],outline:[],previous_cursor:null,next_cursor:null}}}));
  await page.getByTestId("evidence-card").getByRole("button",{name:"文書 A.json の根拠を表示"}).click();
  const reader=page.getByTestId("evidence-reader-content");
  const cited=reader.locator('[data-reader-cited="true"]');
  await expect(cited.getByRole("table")).toHaveCount(1);
  await expect(cited.locator("mark")).toHaveText("同じ値😀 & 前 後");
  await expect(cited.getByRole("row").filter({hasText:"合成A"}).locator("mark")).toHaveCount(0);
  await expect(reader.locator('[data-reader-cited="false"] mark')).toHaveCount(0);
  await expect(reader).toContainText("セル単位で強調");
  await expectNoPageOverflow(page);
  await page.screenshot({path:testInfo.outputPath(`pipe-table-${testInfo.project.name}.png`),animations:"disabled"});
  if(testInfo.project.name==="desktop"){
    await page.setViewportSize({width:1920,height:1080});await expectNoPageOverflow(page);
    await page.screenshot({path:testInfo.outputPath("pipe-table-wide.png"),animations:"disabled"});
    await page.setViewportSize({width:1280,height:900});await page.evaluate(()=>document.documentElement.dataset.theme="dark");await expectNoPageOverflow(page);
    await page.screenshot({path:testInfo.outputPath("pipe-table-dark.png"),animations:"disabled"});
  }
});

test("表の不完全な断片は文字位置を強調し、範囲を推測して表にしない", {tag:"@responsive"}, async ({page},testInfo)=>{
  await search(page);
  const text='途中😀 | 値 |\n| 合成B | 続き |';
  await page.route("**/api/documents/doc-a/reader?**",route=>route.fulfill({json:{data:{revision:"v1",anchor_status:"exact",section_path:[],scope:"paragraph",blocks:[{id:"fragment",kind:"table",text,offset:30,cited:true,highlights:[[2,3]]}],outline:[],previous_cursor:null,next_cursor:null}}}));
  await page.getByTestId("evidence-card").getByRole("button",{name:"文書 A.json の根拠を表示"}).click();
  const reader=page.getByTestId("evidence-reader-content");
  await expect(reader.getByRole("table")).toHaveCount(0);
  await expect(reader.locator("mark")).toHaveText("😀");
  await expect(reader).toContainText(text);
  await expect(reader).toContainText("原文の文字位置を強調");
  await expectNoPageOverflow(page);
  await page.screenshot({path:testInfo.outputPath(`table-fragment-${testInfo.project.name}.png`),animations:"disabled"});
});
