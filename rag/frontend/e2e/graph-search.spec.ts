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
    if (path.endsWith("/scope")) return ok({ knowledge_bases: scenario.kbs });
    const body = req.postDataJSON();
    calls.push({ path, body });
    if (scenario.error) return route.fulfill({ status: 404, json: { data: null, error_messages: ["対象がありません。"], warning_messages: [] } });
    const second = !!body.profile_id && !body.kb_ids;
    const more = path.endsWith("/neighbors");
    const source = { kb_id: kbs[0].id, kb_name: kbs[0].name, build_id: "build-a", evidence_ids: ["ev-1"] };
    const nodes = ["企画部", "担当者 A", "研修計画", "申請書", "運用手順", "承認者", "研修計画", "月次報告", "開催予定"].map((label, i) => ({
      ...source, id: "n" + i, label, ranks: i === 0 && body.mode === "question" ? { keyword: 1 } : {}, type_id: null, type_name: ["部署", "担当者", "資料", "資料", "資料", "担当者", "資料", "資料", "日程"][i],
      color_role: ["primary", "detail", "group", "group", "group", "detail", "technical", "technical", "technical"][i],
      ...(i > 5 && i < 8 ? { kb_id: kbs[1].id, kb_name: kbs[1].name, build_id: "build-b", evidence_ids: ["ev-2"] } : {}),
    })).filter((_, i) => i < 6 || (i < 8 ? second : more));
    const edges = [[0, 1], [1, 2], [1, 3], [2, 4], [5, 3], [6, 7], [0, 8]].map(([a, b], i) => ({
      ...source, id: "e" + i, source: "n" + a, target: "n" + b, type_id: null, type_name: ["所属", "作成", "提出", "参照", "承認", "参照", "開催"][i],
      ...(i === 5 ? { kb_id: kbs[1].id, kb_name: kbs[1].name, build_id: "build-b", evidence_ids: ["ev-2"] } : {}),
    })).filter((_, i) => i < 5 || (i === 5 ? second : more));
    const evidence = [{ id: "ev-1", kb_id: "kb-A", build_id: "build-a", document_id: "doc-A", chunk_set_id: "v1", chunk_id: "01",
      element_ids: ["01"], text: "企画部の担当者 A は研修計画を作成し、申請書を提出します。" },
    { id: "ev-2", kb_id: "kb-B", build_id: "build-b", document_id: "doc-B", chunk_set_id: "v2", chunk_id: "02",
      element_ids: ["02"], text: "研修計画は月次報告を参照します。" }].slice(0, second ? 2 : 1);
    if (more && body.cursor === "continue") {
      nodes.push({ ...nodes[0], id: "n9", label: "追加資料" });
      edges.push({ ...edges[0], id: "e9", target: "n9" });
    }
    return ok({ next_cursor: more && !body.cursor ? "continue" : null, nodes: scenario.empty ? [] : nodes, edges: scenario.empty ? [] : edges, evidence: scenario.empty ? [] : evidence,
      paths: scenario.empty ? [] : [{ nodes: ["n0", "n1", "n2"], edges: ["e0", "e1"] }], partial: scenario.partial, truncated: false,
      fallback_reason: body.strategy === "select_ai" ? "start" : null,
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
  await expect(page.getByTestId("semantic-graph-layout")).toContainText("階層");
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
  await page.getByRole("button", { name: "隣接の続きを表示" }).click();
  await expect(canvas).toHaveAttribute("data-graph-nodes", "8");
  expect(calls.at(-1)?.body).toMatchObject({ cursor: "continue", node_id: "n0" });
  if (await detail.isVisible()) await detail.click();
  await expect(page.getByRole("button", { name: "隣接の続きを表示" })).toHaveCount(0);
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

test("Select AI は対象を一つに絞った質問だけで一度使う", async ({ page }) => {
  const { calls, scenario } = await setupGraphSearch(page);
  Object.assign(scenario.kbs[0], { select_ai: true });
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  const select = page.locator("#graph-strategy");
  const option = page.getByRole("option", { name: "Select AI" });
  await select.click();
  await expect(option).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.locator("#graph-kb").click();
  await page.getByRole("option", { name: "ナレッジベース A" }).click();
  await select.click();
  await option.click();
  await expect(page.getByText(/料金がかかる場合/)).toBeVisible();
  await page.locator("#graph-input").fill("合成の質問");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await expect(page.getByText(/起点を一つに/)).toBeVisible();
  expect(calls[0].body).toMatchObject({ strategy: "select_ai", kb_ids: ["kb-A"] });
  await expect(page.getByText(/料金がかかる場合/)).toHaveCount(0);
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await expect.poll(() => calls.at(-1)?.body.strategy).toBe("auto");
  await select.click();
  await option.click();
  await page.getByRole("button", { name: "全体を表示", exact: true }).click();
  await expect.poll(() => calls.at(-1)?.body.mode).toBe("browse");
  expect(calls.at(-1)?.body.strategy).toBe("auto");
  expect(calls.filter((call) => call.body.strategy === "select_ai")).toHaveLength(1);
});

test("固定の SQL と SQL/PGQ ではモデルを選ばず検索する", async ({ page }) => {
  const { calls } = await setupGraphSearch(page);
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-input").fill("合成の質問");
  for (const [label, strategy] of [["固定 SQL", "sql"], ["固定 SQL/PGQ", "pgq"]]) {
    await page.locator("#graph-strategy").click();
    await page.getByRole("option", { name: label, exact: true }).click();
    await expect(page.getByText(/AI は呼び出しません/)).toBeVisible();
    await page.getByRole("button", { name: "検索", exact: true }).click();
    await expect.poll(() => calls.at(-1)?.body.strategy).toBe(strategy);
    await expect(page.getByTestId("semantic-graph-canvas")).toBeVisible();
  }
});

test("ベクトルと併用検索は質問ごとに選び直す", async ({ page }) => {
  const { calls } = await setupGraphSearch(page);
  await page.route("**/api/graph/profiles/*/scope", (route) => route.fulfill({ json: apiEnvelope({
    vector: true, knowledge_bases: [{ id: "kb-A", name: "ナレッジベース A" }],
  }) }));
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-input").fill("合成の質問");
  for (const [name, value] of [["ベクトル", "vector"], ["ベクトル＋キーワード", "hybrid"]]) {
    await page.locator("#graph-strategy").click();
    await page.getByRole("option", { name, exact: true }).click();
    await expect(page.getByText(/埋め込みモデルに送ります/)).toBeVisible();
    await page.getByRole("button", { name: "検索", exact: true }).click();
    await expect.poll(() => calls.at(-1)?.body.strategy).toBe(value);
    await expect(page.getByText(/埋め込みモデルに送ります/)).toHaveCount(0);
    await expect(page.locator("#graph-strategy")).toContainText("自動");
  }
});

test("表示の続きを取得し、範囲が変わると前の原文を消す", async ({ page }) => {
  await setupGraphSearch(page);
  await page.route("**/api/graph/search", (route) => {
    const body = route.request().postDataJSON();
    if (body.cursor === "back") return route.fulfill({ status: 409, json: { data: null, error_messages: ["表示範囲が変わりました。"] } });
    const number = body.cursor === "second" ? 2 : 1;
    return route.fulfill({ json: apiEnvelope({
      page: number, next_cursor: number === 1 ? "second" : null, previous_cursor: number === 1 ? null : "back",
      nodes: [{ id: "n" + number, label: "合成 " + number, kb_id: "kb-A", kb_name: "A", build_id: "v",
        type_name: "資料", color_role: "primary", ranks: {}, evidence_ids: [] }],
      evidence: [], paths: [], edges: [], strategy: "browse", truncated: false, partial: false,
    }) });
  });
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.getByRole("button", { name: "全体を表示", exact: true }).click();
  const controls = page.getByRole("navigation", { name: "検索結果のページ切り替え" });
  await expect(controls.getByText("1 ページ目")).toBeVisible();
  await controls.getByRole("button", { name: "次へ" }).click();
  await expect(controls.getByText("2 ページ目")).toBeVisible();
  await controls.getByRole("button", { name: "前へ" }).click();
  await expect(page.getByTestId("semantic-graph-canvas")).toHaveCount(0);
  await expect(controls).toHaveCount(0);
});
