import { expect, test, type Page } from "./fixtures/test";
import { apiEnvelope, dbUser, expectNoPageOverflow, mockAuthUser, mockLocalAuth, selectSearchAnswerProfile } from "./_helpers";

async function setupGraphSearch(page: Page) {
  await mockLocalAuth(page);
  const profiles = ["A", "B"].map((key) => ({
    id: "p-" + key, name: "検索設定 " + key, description: null, status: "ACTIVE", knowledge_base_count: 2,
  }));
  const kbs = ["A", "B"].map((key) => ({ id: "kb-" + key, name: "ナレッジベース " + key }));
  const now = "2026-06-15T00:00:00Z";
  const kb = { ...kbs[0], description: "合成データ", status: "ACTIVE", document_count: 3,
    indexed_document_count: 3, searchable_chunk_count: 6, error_document_count: 0, created_at: now, updated_at: now,
    archived_at: null, retrieval_config: {}, adapter_config: { version: 1, ingestion: {}, query: {} } };
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const scenario = { empty: false, error: false, partial: false, kbs };
  await page.route("**/api/search-answer-profiles**", (route) => route.fulfill({ json: apiEnvelope({
    items: profiles, total: 2, offset: 0, limit: 50, has_next: false,
  }) }));
  await page.route("**/api/documents**", (route) => route.fulfill({ json: apiEnvelope({ items: [], total: 0, offset: 0, limit: 25 }) }));
  await page.route("**/api/knowledge-bases/kb-A**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/wiki")) return route.fulfill({ json: apiEnvelope({ enabled: false, counts: {}, documents: { items: [], total: 0 } }) });
    if (path.endsWith("/extraction-fields")) return route.fulfill({ json: apiEnvelope({ fields: [], inherits_default: true }) });
    return route.fulfill({ json: apiEnvelope(kb) });
  });
  await page.route("**/graph/**", (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const ok = (data: unknown) => route.fulfill({ json: apiEnvelope(data) });
    if (path.endsWith("/scope")) return ok({ answer_limit: 2, knowledge_bases: scenario.kbs });
    const body = req.postDataJSON();
    calls.push({ path, body });
    if (path.endsWith("/answer")) return ok({
      answer: "企画部の担当者 A が研修計画を作成します。月次報告も参照します。",
      guardrail_warnings: [], trace_id: "synthetic", citations: [], elapsed_ms: 5, diagnostics: {},
    });
    if (scenario.error) return route.fulfill({ status: 404, json: { data: null, error_messages: ["対象がありません。"], warning_messages: [] } });
    const second = !!body.profile_id && !body.kb_ids;
    const more = path.endsWith("/neighbors");
    const source = { kb_id: kbs[0].id, kb_name: kbs[0].name, build_id: "build-a", evidence_ids: ["s_" + "1".repeat(64)] };
    const nodes = ["企画部", "担当者 A", "研修計画", "申請書", "運用手順", "承認者", "研修計画", "月次報告", "開催予定"].map((label, i) => ({
      ...source, id: "n" + i, label, ranks: i === 0 && body.mode === "question" ? { keyword: 1 } : {}, type_id: null, type_name: ["部署", "担当者", "資料", "資料", "資料", "担当者", "資料", "資料", "日程"][i],
      color_role: ["primary", "detail", "group", "group", "group", "detail", "technical", "technical", "technical"][i],
      ...(i > 5 && i < 8 ? { kb_id: kbs[1].id, kb_name: kbs[1].name, build_id: "build-b", evidence_ids: ["s_" + "2".repeat(64)] } : {}),
    })).filter((_, i) => i < 6 || (i < 8 ? second : more));
    const edges = [[0, 1], [1, 2], [1, 3], [2, 4], [5, 3], [6, 7], [0, 8]].map(([a, b], i) => ({
      ...source, id: "e" + i, source: "n" + a, target: "n" + b, type_id: null, type_name: ["所属", "作成", "提出", "参照", "承認", "参照", "開催"][i],
      ...(i === 5 ? { kb_id: kbs[1].id, kb_name: kbs[1].name, build_id: "build-b", evidence_ids: ["s_" + "2".repeat(64)] } : {}),
    })).filter((_, i) => i < 5 || (i === 5 ? second : more));
    const evidence = [{ id: "s_" + "1".repeat(64), kb_id: "kb-A", build_id: "build-a", document_id: "doc-A", chunk_set_id: "v1", chunk_id: "01",
      element_ids: ["01"], text: "企画部の担当者 A は研修計画を作成し、申請書を提出します。" },
    { id: "s_" + "2".repeat(64), kb_id: "kb-B", build_id: "build-b", document_id: "doc-B", chunk_set_id: "v2", chunk_id: "02",
      element_ids: ["02"], text: "研修計画は月次報告を参照します。" }].slice(0, second ? 2 : 1);
    return ok({ nodes: scenario.empty ? [] : nodes, edges: scenario.empty ? [] : edges, evidence: scenario.empty ? [] : evidence,
      paths: scenario.empty ? [] : [{ nodes: ["n0", "n1", "n2"], edges: ["e0", "e1"] }], partial: scenario.partial, truncated: false,
      strategy: path.endsWith("search") ? body.mode === "browse" ? "browse" : "keyword" : "traversal" });
  });
  return { calls, scenario };
}

test("検索範囲を越えて同名のエンティティを統合せず、根拠と経路を確認する", { tag: "@responsive" }, async ({ page }) => {
  const { calls, scenario } = await setupGraphSearch(page);
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-input").fill("研修計画の担当者は誰ですか");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  const canvas = page.getByTestId("semantic-graph-canvas");
  await expect(canvas).toHaveAttribute("data-graph-nodes", "8");
  await expectNoPageOverflow(page);
  expect(calls[0]).toMatchObject({ path: "/api/graph/search", body: { mode: "question", profile_id: "p-A", max_hops: 2 } });
  await page.getByRole("tab", { name: "一覧", exact: true }).click();
  await page.getByRole("button", { name: /部署.*ナレッジベース A.*企画部/ }).click();
  await page.getByRole("tab", { name: /根拠の原文/ }).click();
  await expect(page.getByText(/企画部の担当者 A は/)).toBeVisible();
  await expect(page.getByText(/研修計画は月次報告を/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("tab", { name: "経路", exact: true }).click();
  await expect(page.getByText("経路 1")).toBeVisible();
  for (const [id, label] of [["graph-from", "企画部"], ["graph-to", "申請書"]]) {
    await page.locator("#" + id).click();
    await page.getByRole("option", { name: new RegExp(label) }).click();
  }
  await page.getByRole("button", { name: "経路を検索", exact: true }).first().click();
  await expect.poll(() => calls.at(-1)?.path).toBe("/api/graph/paths");
  expect(calls.at(-1)?.body).toMatchObject({ source_id: "n0", target_id: "n3", max_hops: 4 });
  await selectSearchAnswerProfile(page, "検索設定 B");
  await expect(canvas).toHaveCount(0);
  await page.locator("#graph-kb").click();
  await page.getByRole("option", { name: "ナレッジベース A" }).click();
  await page.locator("#graph-mode-input").click();
  await page.getByRole("option", { name: "エンティティ" }).click();
  await page.locator("#graph-input").fill("企画部");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await expect(canvas).toHaveAttribute("data-graph-nodes", "6");
  expect(calls.at(-1)?.body).toMatchObject({ profile_id: "p-B", kb_ids: ["kb-A"], mode: "entity", question: "企画部" });
  scenario.kbs = scenario.kbs.slice(1);
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByText(/対象を選び直してください/)).toBeVisible();
  await expect(canvas).toHaveCount(0);
  await expect(page.locator("#graph-input")).toHaveCount(0);
});

test("KB の中ではプロファイルを渡さずに閲覧し、隣接の展開・折りたたみと全画面の切り替えを行う", { tag: "@responsive" }, async ({ page }) => {
  const { calls } = await setupGraphSearch(page);
  await page.goto("/knowledge-bases/kb-A");
  const root = page.getByTestId("kb-published-graph");
  await root.locator("summary").click();
  await root.getByRole("button", { name: "全体を表示" }).click();
  const canvas = root.getByTestId("semantic-graph-canvas");
  await expect(canvas).toHaveAttribute("data-graph-nodes", "6");
  expect(calls[0].path).toBe("/api/knowledge-bases/kb-A/graph/search");
  expect(calls[0].body).not.toHaveProperty("profile_id");
  await root.getByTestId("graph-fullscreen").click();
  await expect(root.locator("[data-graph-screen]")).toBeVisible();
  if (!await root.getByTestId("semantic-graph-node-kinds").isVisible()) await root.locator(".pr-graph-tools-toggle").click();
  await root.getByTestId("semantic-graph-node-kinds").getByRole("button", { name: /部署/ }).click();
  await page.getByRole("button", { name: "隣接を展開", exact: true }).click();
  await expect(canvas).toHaveAttribute("data-graph-nodes", "7");
  expect(calls.at(-1)?.body).toMatchObject({ node_id: "n0", max_hops: 1 });
  const detail = root.getByRole("button", { name: "詳細を表示" });
  if (await detail.isVisible()) await detail.click();
  await page.getByRole("button", { name: "展開を折りたたむ" }).click();
  await expect(canvas).toHaveAttribute("data-graph-nodes", "6");
  await page.keyboard.press("Escape");
  if (await root.locator("[data-graph-screen]").isVisible()) await root.getByTestId("graph-fullscreen").click();
  await expect(root.locator("[data-graph-screen]")).toHaveCount(0);
  await expectNoPageOverflow(page);
});

test("取得失敗と検索結果なしで前の原文を残さない", async ({ page }) => {
  const { scenario } = await setupGraphSearch(page);
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  const browse = page.getByRole("button", { name: "全体を表示" });
  await browse.click();
  await expect(page.getByTestId("semantic-graph-canvas")).toBeVisible();
  scenario.empty = true;
  await browse.click();
  await expect(page.getByText("表示できるエンティティがありません。")).toBeVisible();
  scenario.error = true;
  await browse.click();
  await expect(page.getByRole("button", { name: "再試行" })).toBeVisible();
  await expect(page.getByTestId("semantic-graph-canvas")).toHaveCount(0);
});

test("Wiki の権限だけでは Graph 検索を開けない", async ({ page }) => {
  const { calls } = await setupGraphSearch(page);
  await mockAuthUser(page, dbUser({ permissions: ["menu.wiki_search"] }));
  await page.goto("/graph-search");
  await expect(page.getByRole("link", { name: "Graph 検索" })).toHaveCount(0);
  await expect(page.locator("#graph-input")).toHaveCount(0);
  expect(calls).toEqual([]);
});

test("Graph の原文を新しいチャットに持ち込み、解除できる", { tag: "@responsive" }, async ({ page }) => {
  await setupGraphSearch(page);
  await page.route("**/api/chat/conversations**", (route) => route.fulfill({
    json: apiEnvelope({ items: [], total: 0, offset: 0, limit: 25 }),
  }));
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-input").fill("研修計画の担当者は誰ですか");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await page.getByRole("tab", { name: "一覧", exact: true }).click();
  await page.getByRole("button", { name: /部署.*ナレッジベース A.*企画部/ }).click();
  await page.getByRole("tab", { name: /根拠の原文/ }).click();
  await page.getByRole("button", { name: "この原文でチャットに質問" }).click();
  await expect(page).toHaveURL(/chat[?]search_answer_profile_id=p-A/);
  const source = page.getByTestId("chat-graph-source");
  await expect(source.getByText("Graph で選んだ原文だけを使用")).toBeVisible();
  await expect(page.getByTestId("chat-wiki-sources")).toHaveCount(0);
  await expectNoPageOverflow(page);
  await source.getByRole("button", { name: /doc-A.*を外す/ }).click();
  await expect(source).toHaveCount(0);
});

test("選択した原文だけで回答を生成し、選び直したら回答を消す", { tag: "@responsive" }, async ({ page }) => {
  const { calls } = await setupGraphSearch(page);
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  const question = "研修計画の担当者は誰ですか";
  await page.locator("#graph-input").fill(question);
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await page.getByRole("button", { name: "回答を作成", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "選んだ原文から回答を作成" });
  const generate = sheet.getByRole("button", { name: "選んだ原文で回答を生成" });
  await expect(generate).toBeDisabled();
  await sheet.getByRole("checkbox").first().check();
  await sheet.getByRole("checkbox").last().check();
  expect(calls.map(({ path }) => path)).toEqual(["/api/graph/search"]);
  await generate.click();
  const answer = sheet.getByText(/月次報告も参照します/);
  await expect(answer).toBeVisible();
  expect(calls.at(-1)).toEqual({ path: "/api/graph/answer", body: {
    profile_id: "p-A", question, source_ids: ["s_" + "1".repeat(64), "s_" + "2".repeat(64)],
  } });
  await expectNoPageOverflow(page);
  await sheet.getByRole("checkbox").first().uncheck();
  await expect(answer).toHaveCount(0);
});
