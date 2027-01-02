import { expect, test, type Page } from "./fixtures/test";
import { apiEnvelope, expectNoPageOverflow, mockLocalAuth, selectSearchAnswerProfile } from "./_helpers";

// Wiki 検索の結果と「下の階層」の一覧の抜粋（#7767）。表は「セル / セル」の行、表でない文は続けて出す。
const TABLE = "当番の表\n| 係 | 担当曜日 |\n| --- | --- |\n| 受付 | 月曜 |\n| 点検 | 火";
const TEXT = "受付は月曜に行います。\n点検は火曜に行います。";
const doc = { document_id: "doc-a", document_name: "合成の当番表" };

async function openWikiSearch(page: Page) {
  await mockLocalAuth(page);
  const ok = (data: unknown) => ({ json: apiEnvelope(data) });
  const units = [["u1", "当番"], ["u2", "受付の案内"]].map(([id, label]) => ({ id, label, path: [label], ...doc }));
  const hits = {
    items: units.map((unit, index) => ({ ...unit, knowledge_base_ids: ["kb-a"], vector_rank: index + 1, keyword_rank: null, excerpt: [TABLE, TEXT][index], relation_count: 1 })),
    total: 2, offset: 0, hit_ids: ["u1", "u2"], candidate_limit: null, files: [], run_id: null,
  };
  await page.route("**/api/search-answer-profiles**", (route) => route.fulfill(ok({
    items: [{ id: "p-a", name: "検索設定 A", description: null, status: "ACTIVE", knowledge_base_count: 1 }], total: 1, offset: 0, limit: 50, has_next: false,
  })));
  await page.route("**/api/document-categories", (route) => route.fulfill(ok([])));
  await page.route("**/api/wiki-search/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/scope")) return route.fulfill(ok({ knowledge_bases: [{ id: "kb-a", name: "ナレッジベース A" }], file_limit: 50, graph_display: { initial_nodes: 100, expand_nodes: 50, max_nodes: 300 } }));
    if (path.endsWith("/search/stream")) return route.fulfill({ contentType: "text/event-stream", body: `event: result\ndata: ${JSON.stringify(hits)}\n\nevent: done\ndata: {}\n\n` });
    if (path.endsWith("/search")) return route.fulfill(ok(hits));
    if (path.endsWith("/neighborhood")) return route.fulfill(ok({
      nodes: [...units.map((unit) => ({ ...unit, kind: "unit", owner_id: null })), { id: "doc-a", label: doc.document_name, path: [], ...doc, kind: "document", owner_id: "u1" }],
      connections: [{ source_id: "u1", target_id: "doc-a", relation: "reference", scope: "document" }],
    }));
    if (path.endsWith("/tree")) return route.fulfill(ok({
      items: units.map((unit, index) => ({ ...unit, kind: "unit", parent_id: null, child_count: 0, unit_count: 1, outgoing_links: 0, incoming_links: 0, outgoing: [], summary: "", excerpt: [TABLE, TEXT][index], page: null, line: null })),
      total: 2, offset: 0,
    }));
    return route.fulfill(ok({ connections: [], document_links: [], items: [], preview: [], counts: {}, total: 0, has_more: false }));
  });
  await page.goto("/wiki-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.getByRole("textbox", { name: "Wiki 検索" }).fill("受付の担当曜日は？");
  await page.getByRole("button", { name: "検索", exact: true }).click();
}

test("Wiki の一覧の抜粋は、表を「セル / セル」の行で出し、表でない文は続けて出す", async ({ page }) => {
  await openWikiSearch(page);
  await page.getByRole("tab", { name: /^検索結果/ }).click();
  const results = page.getByTestId("wiki-result-list");
  await expect(results).toContainText("受付は月曜に行います。 点検は火曜に行います。");
  await expect(results).toContainText("係 / 担当曜日");
  await expect(results).not.toContainText("|");
  await expect(results).not.toContainText("---");
  // 列の名前だけでなく、値の行まで見える。
  const clamped = results.getByText("受付 / 月曜");
  expect(await clamped.evaluate((element) => Math.round(element.clientHeight / parseFloat(getComputedStyle(element).lineHeight)))).toBe(3);
  await expectNoPageOverflow(page);

  await page.getByRole("tab", { name: /^図の一覧/ }).click();
  await page.getByTestId("wiki-node-list").getByRole("button", { name: /^合成の当番表/ }).click();
  const children = page.getByTestId("wiki-children-list");
  await expect(children).toContainText("受付は月曜に行います。 点検は火曜に行います。");
  await expect(children).toContainText("係 / 担当曜日");
  await expect(children).not.toContainText("|");
  await expect(children).not.toContainText("---");
});
