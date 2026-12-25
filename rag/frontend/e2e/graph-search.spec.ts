import { seedVisualLayout, stabilizeGraph, visualOptions, visualViewport, waitForGraphViewport } from "../../../platform/packages/ui/e2e/visual-cases";
import AxeBuilder from "@axe-core/playwright";
import { readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "./fixtures/test";
import { expandSidebarSections, openSidebarNav, LOCAL_CURRENT_USER, apiEnvelope, dbUser, expectNoPageOverflow, inspectorLayout, mockAuthUser, mockLocalAuth, selectSearchAnswerProfile, expectedControlHeight } from "./_helpers";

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
  const scenario = { sourceName: "", largeCircle: false, multiSource: false, undirected: false, many: false, manyKinds: false, empty: false, error: false, partial: false, truncated: false, kbs };
  await page.route("**/api/search-answer-profiles**", (route) => route.fulfill({ json: apiEnvelope({
    items: profiles, total: 2, offset: 0, limit: 50, has_next: false,
  }) }));
  await page.route("**/api/documents**", (route) => route.fulfill({ json: apiEnvelope({ items: [], total: 0, offset: 0, limit: 25 }) }));
  await page.route("**/api/knowledge-bases/kb-A**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/wiki")) return route.fulfill({ json: apiEnvelope({ counts: {}, documents: { items: [], total: 0 } }) });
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
    const more = path.endsWith("/neighbors") || (path.endsWith("/export") && !!body.items.n8);
    const source = { kb_id: kbs[0].id, kb_name: kbs[0].name, build_id: "build-a", evidence_ids: ["s_" + "1".repeat(64)] };
    const nodes = ["企画部", "担当者 A", "研修計画", "申請書", "運用手順", "承認者", "研修計画", "月次報告", "開催予定"].map((label, i) => ({
      ...source, id: "n" + i, label, ranks: i === 0 && body.mode === "question" ? { graph: 1 } : {}, type_id: null, type_name: ["部署", "担当者", "資料", "資料", "資料", "担当者", "資料", "資料", "日程"][i],
      color_role: ["primary", "detail", "group", "group", "group", "detail", "technical", "technical", "technical"][i],
      ...(i > 5 && i < 8 ? { kb_id: kbs[1].id, kb_name: kbs[1].name, build_id: "build-b", evidence_ids: ["s_" + "2".repeat(64)] } : {}),
    })).filter((_, i) => i < 6 || (i < 8 ? second : more));
    const edges = [[0, 1], [1, 2], [1, 3], [2, 4], [5, 3], [6, 7], [0, 8]].map(([a, b], i) => ({
      ...source, id: "e" + i, source: "n" + a, target: "n" + b, type_id: null, type_name: ["所属", "作成", "提出", "参照", "承認", "参照", "開催"][i],
      ...(i === 0 && scenario.undirected ? { directed: false } : {}),
      ...(i === 5 ? { kb_id: kbs[1].id, kb_name: kbs[1].name, build_id: "build-b", evidence_ids: ["s_" + "2".repeat(64)] } : {}),
    })).filter((_, i) => i < 5 || (i === 5 ? second : more));
    if (scenario.largeCircle) {
      while (nodes.length < 300) {
        const id = "extra" + nodes.length;
        nodes.push({ ...nodes[1], id, label: id });
        edges.push({ ...edges[0], id: "edge" + id, target: id });
      }
    }
    if (scenario.manyKinds) for (let i = 0; i < 24; i++) {
      nodes.push({ ...nodes[0], id: "t" + i, label: "合成ノード " + i, type_name: "分類項目 " + i });
      edges.push({ ...edges[0], id: "r" + i, target: "t" + i, type_name: "関係分類 " + i });
    }
    const evidence = [{ id: "s_" + "1".repeat(64), kb_id: "kb-A", build_id: "build-a", document_id: "doc-A", chunk_set_id: "v1", chunk_id: "01",
      element_ids: ["01"], text: "企画部の担当者 A は研修計画を作成し、申請書を提出します。" },
    { id: "s_" + "2".repeat(64), kb_id: "kb-B", build_id: "build-b", document_id: "doc-B", chunk_set_id: "v2", chunk_id: "02",
      element_ids: ["02"], text: "研修計画は月次報告を参照します。" }].slice(0, second ? 2 : 1);
    if (scenario.multiSource && second) {
      evidence[0].document_id = evidence[1].document_id;
      const extra = { ...evidence[1], id: "s_" + "3".repeat(64), chunk_id: "03", text: "別の原文" };
      evidence.push(extra);
      nodes[6].evidence_ids = [...nodes[6].evidence_ids, extra.id];
    }
    if (more && (body.cursor === "continue" || body.items?.n9)) {
      // 続きのページでは最初のページだけにある点と線を返さない。
      if (body.cursor === "continue") {
        nodes.pop();
        edges.pop();
      }
      nodes.push({ ...nodes[0], id: "n9", label: "追加資料" });
      edges.push({ ...edges[0], id: "e9", target: "n9" });
    }
    if (scenario.many) for (let i = 0; i < 50; i++) edges.push({ ...edges[1], id: "extra-" + i });
    if (path.endsWith("/export")) {
      const visible = [...nodes, ...edges].filter((item) => Object.hasOwn(body.items, item.id));
      const refs = new Set(visible.flatMap((row) => row.evidence_ids));
      return ok({ nodes: nodes.filter((n) => visible.includes(n)), edges: edges.filter((e) => visible.includes(e)),
        paths: [], evidence: evidence.filter((ref) => refs.has(ref.id)), strategy: "browse", partial: false, truncated: false });
    }
    const fingerprints = Object.fromEntries([...nodes, ...edges].map((item) => [item.id, "a".repeat(64)]));
    const source_labels = scenario.sourceName ? Object.fromEntries(evidence.map((ref, i) => [
      ref.id, { file_name: scenario.sourceName, chunk_index: i },
    ])) : undefined;
    return ok({ source_labels, next_cursor: more && !body.cursor ? "continue" : null, fingerprints, elapsed_ms: 52, nodes: scenario.empty ? [] : nodes, edges: scenario.empty ? [] : edges, evidence: scenario.empty ? [] : evidence,
      paths: scenario.empty ? [] : scenario.many ? Array.from({ length: 50 }, (_, i) =>
        ({ nodes: ["n0", "n1", "n2"], edges: ["e0", "extra-" + i] })) : [{ nodes: ["n0", "n1", "n2"], edges: ["e0", "e1"] }], partial: scenario.partial, truncated: scenario.truncated,
      sources: body.mode === "question" && !scenario.empty ? evidence.map((ref) => ref.id) : [],
      strategy: path.endsWith("search") ? body.mode === "browse" ? "browse" : "graph" : "traversal" });
  });
  return { calls, scenario };
}

/** 「図の一覧」のエンティティの行（関係の行は「A → 種類 → B」なので除く）。 */
const listItem = (page: Page, name: string) => page.getByTestId("graph-list").getByRole("button", { name: new RegExp("^" + name + "(?! [→—])") });
/** 「出力」を押して形式を選ぶ。 */
async function exportAs(button: Locator, format: string) {
  await button.click();
  await button.page().getByRole("menuitem", { name: format, exact: true }).click();
}

/** 詳細の下の「その他の操作」から選ぶ（#7153）。 */
async function moreAction(page: Page, name: string) {
  await page.getByTestId("graph-node-actions").click();
  await page.getByRole("menuitem", { name, exact: true }).click();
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
  // 余分な項目を送ると 422 になる（#7174）。
  expect(calls[0]).toEqual({ path: "/api/graph/search", body: { mode: "question", question: "研修計画の担当者は誰ですか", profile_id: "p-A", max_hops: 2, limit: 50 } });
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  await listItem(page, "企画部").click();
  await page.getByRole("tab", { name: /根拠の原文/ }).click();
  await expect(page.getByText(/企画部の担当者 A は/)).toBeVisible();
  await expect(page.locator("article mark")).toHaveCount(0);
  await expect(page.getByText(/研修計画は月次報告を/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("tab", { name: "経路", exact: true }).click();
  await expect(page.getByText("経路 1", { exact: true })).toBeVisible();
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
  await page.locator("#graph-input").fill("企画部");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await expect(canvas).toHaveAttribute("data-graph-nodes", "6");
  expect(calls.at(-1)?.body).toMatchObject({ profile_id: "p-B", kb_ids: ["kb-A"], mode: "question", question: "企画部" });
  scenario.kbs = scenario.kbs.slice(1);
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByText(/対象を選び直してください/)).toBeVisible();
  await expect(canvas).toHaveCount(0);
  await expect(page.getByRole("button", { name: "検索", exact: true })).toBeDisabled();
});

test("KB の中で原文だけが見つかっても、見出しに KB の ID を出さない", async ({ page }) => {
  await setupGraphSearch(page);
  await page.route("**/api/knowledge-bases/kb-A/graph/search", async (route) => {
    const ref = { id: "s_" + "c".repeat(64), kb_id: "kb-A", build_id: "b1", document_id: "doc-A", chunk_set_id: "v1", chunk_id: "c1", text: "合成の原文です。", element_ids: [] };
    await route.fulfill({ json: apiEnvelope({ nodes: [], edges: [], paths: [], evidence: [ref], sources: [ref.id], fingerprints: {},
      source_labels: { [ref.id]: { file_name: "合成資料.md", chunk_index: 0 } }, partial: false, truncated: false, strategy: "graph", elapsed_ms: 1 }) });
  });
  await page.goto("/knowledge-bases/kb-A");
  const root = page.getByTestId("kb-published-graph");
  await root.locator("summary").click();
  await root.locator("#graph-input").fill("合成の質問");
  await root.getByRole("button", { name: "検索", exact: true }).click();
  await expect(root.getByText(/合成資料\.md/).first()).toBeVisible();
  await expect(root.getByText(/kb-A/)).toHaveCount(0);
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
  const download = root.getByRole("button", { name: "出力", exact: true });
  if (!await download.isVisible()) await root.locator(".pr-graph-tools-toggle").click();
  const downloaded = page.waitForEvent("download");
  await exportAs(download, "JSON");
  await expect(download).toBeFocused();
  const data = JSON.parse(await readFile(await (await downloaded).path(), "utf8"));
  expect(data.nodes).toEqual(expect.arrayContaining([expect.objectContaining({ id: "n8" }), expect.objectContaining({ id: "n9" })]));
  expect(data.edges).toEqual(expect.arrayContaining([expect.objectContaining({ id: "e6" }), expect.objectContaining({ id: "e9" })]));
  if (await detail.isVisible()) await detail.click();
  await expect(page.getByRole("button", { name: "隣接の続きを表示" })).toHaveCount(0);
  await moreAction(page, "展開を折りたたむ");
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
  await expect(page.getByText("該当する原文とエンティティがありません。")).toBeVisible();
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

test("表示の続きを取得し、範囲が変わると前の原文を消す", async ({ page, isMobile }) => {
  await setupGraphSearch(page);
  await page.route("**/api/graph/search", (route) => {
    const body = route.request().postDataJSON();
    if (body.cursor === "back") return route.fulfill({ status: 409, json: { data: null, error_messages: ["表示範囲が変わりました。"] } });
    const number = body.cursor === "second" ? 2 : 1;
    return route.fulfill({ json: apiEnvelope({
      page: number, next_cursor: number === 1 ? "second" : null, previous_cursor: number === 1 ? null : "back",
      nodes: [{ id: "n" + number, label: "合成 " + number, kb_id: "kb-A", kb_name: "A", build_id: "v",
        type_name: "資料", color_role: "primary", ranks: {}, evidence_ids: ["s"] }],
      evidence: [{ id: "s", kb_id: "kb-A", build_id: "v", document_id: "d", chunk_set_id: "c", chunk_id: "x", text: "合成の原文", element_ids: [] }],
      source_labels: number === 1 ? { s: { file_name: "旧表示名.md", chunk_index: 4 } } : undefined,
      paths: [], edges: [], strategy: "browse", truncated: false, partial: false,
    }) });
  });
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.getByRole("button", { name: "全体を表示", exact: true }).click();
  const controls = page.getByRole("navigation", { name: "検索結果のページ切り替え" });
  await expect(controls.getByText("1 ページ目")).toBeVisible();
  // ページ送りだけの段を作らず、件数と同じ段に置く（#7153）。
  const middle = async (target: Locator) => { const box = (await target.boundingBox())!; return box.y + box.height / 2; };
  if (!isMobile) expect(Math.abs(await middle(controls) - await middle(page.locator(".pr-graph-hint")))).toBeLessThan(2);
  const checkTitle = async (first: boolean) => {
    await page.getByRole("button", { name: /出典と関係で絞り込む/ }).click();
    await page.locator("#graph-source-chunk").click();
    await expect(page.getByRole("option", { name: first ? /旧表示名.md.*#5/ : /原文 1.*合成の原文/ })).toBeVisible();
    if (!first) await expect(page.getByRole("option", { name: /旧表示名.md/ })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
  };
  await checkTitle(true);
  await controls.getByRole("button", { name: "次へ" }).click();
  await expect(controls.getByText("2 ページ目")).toBeVisible();
  await checkTitle(false);
  await controls.getByRole("button", { name: "前へ" }).click();
  await expect(page.getByTestId("semantic-graph-canvas")).toHaveCount(0);
  await expect(controls).toHaveCount(0);
});

test("Graph の原文を新しいチャットに持ち込み、解除できる", { tag: "@responsive" }, async ({ page }) => {
  const { scenario } = await setupGraphSearch(page);
  scenario.sourceName = "合成資料.md";
  await page.route("**/api/chat/conversations**", (route) => route.fulfill({
    json: apiEnvelope({ items: [], total: 0, offset: 0, limit: 25 }),
  }));
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-input").fill("研修計画の担当者は誰ですか");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  await listItem(page, "企画部").click();
  await page.getByRole("tab", { name: /根拠の原文/ }).click();
  await page.getByRole("button", { name: "この原文だけで質問する" }).click();
  await expect(page).toHaveURL(/chat[?]search_answer_profile_id=p-A/);
  const source = page.getByTestId("chat-graph-source");
  await expect(source.getByText("Graph で選んだ原文だけを使用")).toBeVisible();
  await expect(page.getByTestId("chat-wiki-sources")).toHaveCount(0);
  await expectNoPageOverflow(page);
  // 内部の ID ではなく、Graph 検索で見ていた原文の見出しを出す（#7152）。
  await expect(source.getByText(/合成資料\.md · #1 · ナレッジベース A/)).toBeVisible();
  await expect(source.getByText(/doc-A|chunk/)).toHaveCount(0);
  await source.getByRole("button", { name: /合成資料\.md.*を外す/ }).click();
  await expect(source).toHaveCount(0);
});

test("表示中の図を照合して出力し、権限の失効時は図を閉じる", { tag: "@responsive" }, async ({ page }) => {
  const { scenario, calls } = await setupGraphSearch(page);
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.getByRole("button", { name: "全体を表示" }).click();
  const canvas = page.getByTestId("semantic-graph-canvas");
  await expect(canvas).toHaveAttribute("data-graph-nodes", "8");
  const download = page.getByRole("button", { name: "出力", exact: true });
  if (!await download.isVisible()) await page.locator(".pr-graph-tools-toggle").click();
  await page.getByRole("button", { name: "検索の詳細", exact: true }).click();
  await expect(page.getByRole("dialog").getByText(/52 ミリ秒/)).toBeVisible();
  await page.keyboard.press("Escape");
  for (const format of ["png", "csv", "json"]) {
    const downloaded = page.waitForEvent("download");
    await exportAs(download, format.toUpperCase());
    const file = await downloaded;
    expect(file.suggestedFilename()).toBe("graph." + format);
    const bytes = await readFile(await file.path());
    if (format === "png") expect(bytes.subarray(1, 4).toString()).toBe("PNG");
    if (format === "csv") expect(bytes.toString()).toContain("研修計画");
    if (format === "json") expect(JSON.parse(bytes.toString()).nodes).toHaveLength(8);
    expect(calls.at(-1)?.body).toMatchObject({ profile_id: "p-A", format });
    expect(JSON.stringify(calls.at(-1)?.body)).not.toContain("研修計画");
  }
  await page.route("**/graph/export", (route) => route.fulfill({ status: 503, json: apiEnvelope(null) }), { times: 1 });
  await exportAs(download, "JSON");
  await expect(page.getByText(/出力できませんでした/)).toBeVisible();
  await expect(canvas).toBeVisible();
  await page.route("**/graph/export", (route) => route.fulfill({ json: apiEnvelope({ nodes: [], edges: [] }) }), { times: 1 });
  await exportAs(download, "JSON");
  await expect(canvas).toHaveCount(0);
  await page.getByRole("button", { name: "全体を表示" }).click();
  await expect(canvas).toBeVisible();
  if (!await download.isVisible()) await page.locator(".pr-graph-tools-toggle").click();
  scenario.error = true;
  await exportAs(download, "JSON");
  await expect(page.getByText(/出力対象を確認できませんでした/)).toBeVisible();
  await expect(canvas).toHaveCount(0);
  await expectNoPageOverflow(page);
});

test("経路が多いときは検索条件を残して一覧だけを送れる", async ({ page }) => {
  const { scenario } = await setupGraphSearch(page);
  scenario.many = true;
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.getByRole("button", { name: "全体を表示" }).click();
  await page.getByRole("tab", { name: "経路", exact: true }).click();
  const list = page.getByRole("region", { name: "経路", exact: true });
  await expect(list.getByText("経路 50")).toBeAttached();
  expect(await list.evaluate((node) => node.scrollHeight > node.clientHeight && node.clientHeight < 1100)).toBe(true);
});

test("無向の関係は片方向の矢印と始点・終点を使わずに表示する", { tag: "@responsive" }, async ({ page }) => {
  const { scenario } = await setupGraphSearch(page);
  scenario.undirected = true;
  await page.goto("/knowledge-bases/kb-A");
  const root = page.getByTestId("kb-published-graph");
  await root.locator("summary").click();
  await root.getByRole("button", { name: "全体を表示" }).click();
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  await expect(page.getByRole("button", { name: /担当者 A → 作成 → 研修計画/ })).toBeVisible();
  await page.getByRole("button", { name: /企画部 — 所属 — 担当者 A/ }).click();
  await expect(page.getByText("無向", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /関係する対象/ })).toHaveCount(2);
});

/** 図のノードの、画面の上の中心。 */
const nodeOnScreen = (canvas: Locator, id: string) => canvas.evaluate((el, target) => {
  type Core = { container(): HTMLElement; getElementById(id: string): { renderedPosition(): { x: number; y: number } } };
  const cy = [el, ...el.querySelectorAll("*")].map((item) => (item as unknown as { _cyreg?: { cy: Core } })._cyreg?.cy).find(Boolean)!;
  const box = cy.container().getBoundingClientRect();
  const at = cy.getElementById(target).renderedPosition();
  return { x: box.left + at.x, y: box.top + at.y };
}, id);
/** 画布を画面の中央に出し、ノードが止まってからの位置。続くクリックを前のクリックとのダブルクリックにしない間も空ける。 */
async function settledNode(canvas: Locator, id: string) {
  await canvas.evaluate((el) => el.scrollIntoView({ block: "center" }));
  let last = { x: 0, y: 0 };
  await expect.poll(async () => {
    const at = await nodeOnScreen(canvas, id);
    const still = Math.hypot(at.x - last.x, at.y - last.y) < 0.5;
    last = at;
    return still;
  }, { intervals: [300] }).toBe(true);
  return last;
}
/** 図ごと左右に動かして、ノードを画布の左端から x の所に置く。 */
async function panNodeTo(canvas: Locator, id: string, x: number) {
  await canvas.evaluate((el, to) => {
    type Core = { getElementById(id: string): { renderedPosition(): { x: number } }; panBy(by: { x: number; y: number }): void };
    const cy = [el, ...el.querySelectorAll("*")].map((item) => (item as unknown as { _cyreg?: { cy: Core } })._cyreg?.cy).find(Boolean)!;
    cy.panBy({ x: to.x - cy.getElementById(to.id).renderedPosition().x, y: 0 });
  }, { id, x });
}
async function searchedGraph(page: Page) {
  const setup = await setupGraphSearch(page);
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-input").fill("研修計画の担当者は誰ですか");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  const canvas = page.getByTestId("semantic-graph-canvas");
  await expect(canvas).toHaveAttribute("data-graph-nodes", "8");
  await settledNode(canvas, "n1");
  return { ...setup, canvas };
}

test("詳細を閉じたままノードをダブルクリックすると、図を動かさずに隣接を展開する（#7142）", async ({ page, isMobile }) => {
  test.skip(isMobile, "狭い幅の詳細は図に重なるシートで、画布の幅を変えない");
  const { calls, canvas } = await searchedGraph(page);
  const details = page.getByRole("complementary", { name: "詳細" });
  await expect(details).toHaveCount(0);
  const before = await nodeOnScreen(canvas, "n1");
  await page.mouse.click(before.x, before.y);
  await expect(details).toBeVisible();
  await expect.poll(async () => {
    const at = await nodeOnScreen(canvas, "n1");
    return Math.hypot(at.x - before.x, at.y - before.y);
  }).toBeLessThan(1.5);
  await page.getByRole("button", { name: "詳細を閉じる" }).click();
  await expect(details).toHaveCount(0);
  // 閉じるボタンを押すためのページのスクロールは除き、左右だけを比べる。
  expect(Math.abs((await nodeOnScreen(canvas, "n1")).x - before.x)).toBeLessThan(1.5);
  const closed = await settledNode(canvas, "n1");
  // 選んだままのノードを 1 回押しても、詳細を開き直す。
  await page.mouse.click(closed.x, closed.y);
  await expect(details).toBeVisible();
  await page.getByRole("button", { name: "詳細を閉じる" }).click();
  await expect(details).toHaveCount(0);
  // 詳細を閉じた状態からのダブルクリック。1 回目で詳細が開いても、2 回目が同じノードに当たる。
  const last = await settledNode(canvas, "n1");
  await page.mouse.dblclick(last.x, last.y, { delay: 40 });
  await expect.poll(() => calls.filter((call) => call.path.endsWith("/neighbors")).map((call) => call.body.node_id)).toEqual(["n1"]);
  await expect(details).toBeVisible();
});

test("詳細が開くと隠れる右端のノードも、閉じたままのダブルクリックで展開する（#7142）", async ({ page, isMobile }) => {
  test.skip(isMobile, "狭い幅の詳細は図に重なるシートで、画布の幅を変えない");
  const { calls, canvas } = await searchedGraph(page);
  const box = (await canvas.boundingBox())!;
  // 詳細のパネルの下になる所と、名前だけが詳細に掛かる所。
  for (const [index, gap] of [60, 330].entries()) {
    await panNodeTo(canvas, "n1", box.width - gap);
    const at = await nodeOnScreen(canvas, "n1");
    await page.mouse.dblclick(at.x, at.y, { delay: 40 });
    await expect.poll(() => calls.filter((call) => call.path.endsWith("/neighbors")).length).toBe(index + 1);
    const close = page.getByRole("button", { name: "詳細を閉じる" });
    await close.click();
    await expect(close).toHaveCount(0);
    await settledNode(canvas, "n1");
  }
});

test("狭い幅でシートを閉じた後も、選んだままのノードをダブルクリックで展開する（#7142）", { tag: "@responsive" }, async ({ page, isMobile }) => {
  test.skip(!isMobile, "狭い幅だけの動き");
  const { calls, canvas } = await searchedGraph(page);
  const at = await nodeOnScreen(canvas, "n1");
  await page.mouse.click(at.x, at.y);
  const sheet = page.getByRole("dialog", { name: "詳細" });
  await sheet.getByRole("button", { name: "詳細を閉じる" }).click();
  await expect(sheet).toHaveCount(0);
  // 1 回だけ押すと、詳細を開き直す。
  const again = await settledNode(canvas, "n1");
  await page.mouse.click(again.x, again.y);
  await sheet.getByRole("button", { name: "詳細を閉じる" }).click();
  await expect(sheet).toHaveCount(0);
  const last = await settledNode(canvas, "n1");
  await page.mouse.dblclick(last.x, last.y, { delay: 40 });
  await expect.poll(() => calls.filter((call) => call.path.endsWith("/neighbors")).map((call) => call.body.node_id)).toEqual(["n1"]);
  // 展開した図を、シートで覆わない。
  await expect(canvas).toHaveAttribute("data-graph-nodes", "9");
  await expect(sheet).toHaveCount(0);
});

test("一覧で隣接を展開してから関係図に戻ると、足したノードも収め直す（#7142）", async ({ page, isMobile }) => {
  test.skip(isMobile, "狭い幅は読める縮尺を優先し、全体が収まらない");
  const { canvas } = await searchedGraph(page);
  await expect(canvas).toHaveAttribute("data-graph-contained", "true");
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  await listItem(page, "企画部").click();
  await page.getByRole("complementary", { name: "詳細" }).getByRole("button", { name: "隣接を展開" }).click();
  await expect(listItem(page, "開催予定")).toBeVisible();
  await page.getByRole("tab", { name: "関係図", exact: true }).click();
  await expect(canvas).toHaveAttribute("data-graph-nodes", "9");
  await expect(canvas).toHaveAttribute("data-graph-contained", "true");
});

test("詳細を閉じたままノードを右クリックしても、開いたメニューを閉じない（#7142）", async ({ page, isMobile }) => {
  test.skip(isMobile, "狭い幅の詳細は図に重なるシートで、画布の幅を変えない");
  const { canvas } = await searchedGraph(page);
  const at = await nodeOnScreen(canvas, "n1");
  await page.mouse.click(at.x, at.y, { button: "right" });
  await expect(page.getByRole("complementary", { name: "詳細" })).toBeVisible();
  await page.waitForTimeout(300); // 画布の幅の変化が図に届くまで。
  await expect(page.getByRole("menuitem", { name: "位置を固定", exact: true })).toBeVisible();
});

test("詳細に隠れるノードを選んだときだけ、見えるところまで図を動かす（#7142）", async ({ page, isMobile }) => {
  test.skip(isMobile, "狭い幅の詳細は図に重なるシートで、画布の幅を変えない");
  const { canvas } = await searchedGraph(page);
  const box = (await canvas.boundingBox())!;
  // n1 を画布の右端の近く（詳細が開くと隠れる所）へ、図ごと動かす。
  await panNodeTo(canvas, "n1", box.width - 80);
  const before = await nodeOnScreen(canvas, "n1");
  await page.mouse.click(before.x, before.y);
  const details = page.getByRole("complementary", { name: "詳細" });
  await expect(details).toBeVisible();
  await expect.poll(async () => (await nodeOnScreen(canvas, "n1")).x).toBeLessThan((await details.boundingBox())!.x);
  expect(Math.abs((await nodeOnScreen(canvas, "n1")).y - before.y)).toBeLessThan(1.5);
});

test("詳細の見出しは選んだ対象の名前で、見出し・タブ・本文・操作の左端がそろう（#7143）", { tag: "@responsive" }, async ({ page, isMobile }) => {
  const { canvas } = await searchedGraph(page);
  const at = await nodeOnScreen(canvas, "n1");
  await page.mouse.click(at.x, at.y);
  const details = page.getByRole(isMobile ? "dialog" : "complementary", { name: "詳細" });
  await expect(details.getByRole("heading", { level: 2, name: "担当者 A" })).toBeVisible();
  await expect(details.getByRole("tab")).toHaveText([/^関係/, /^根拠の原文/]);
  const layout = () => inspectorLayout(details);
  await expect.poll(async () => (await layout()).insets).toEqual([1, 1, 1, 1]);
  if (!isMobile) expect((await layout()).gap).toBeCloseTo(1, 1);
  // 操作は、どのタブでも下に見える。
  for (const name of [/^根拠の原文/, /^関係/]) {
    await details.getByRole("tab", { name }).click();
    await expect(details.getByRole("button", { name: "隣接を展開" })).toBeInViewport();
  }
  await expectNoPageOverflow(page);
  if (isMobile) return;
  // 選択を外しても開いたままで、タブの無い案内だけになる。
  await canvas.focus();
  await page.keyboard.press("Escape");
  await expect(details.getByRole("heading", { level: 2, name: "詳細" })).toBeVisible();
  await expect(details.getByRole("tab")).toHaveCount(0);
});

test("種類が多い場合も図の高さを保ち、凡例の最後までキーボードで操作できる", { tag: "@responsive" }, async ({ page, isMobile }) => {
  const { scenario } = await setupGraphSearch(page);
  scenario.manyKinds = true;
  await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1366, height: 768 });
  await page.goto("/knowledge-bases/kb-A");
  const root = page.getByTestId("kb-published-graph");
  await root.locator("summary").click();
  await root.getByRole("button", { name: "全体を表示" }).click();
  const surface = root.locator(".pr-graph-surface");
  const height = () => surface.evaluate((el) => el.getBoundingClientRect().height);
  await expect.poll(height).toBeGreaterThanOrEqual(isMobile ? 360 : 720);
  const full = root.getByTestId("graph-fullscreen");
  await full.click();
  await expect(root.locator("[data-graph-screen]")).toBeVisible();
  const toggle = root.locator(".pr-graph-tools-toggle");
  if (await toggle.isVisible()) await toggle.click();
  const last = root.getByTestId("semantic-graph-edge-kinds").getByRole("button").last();
  await last.focus();
  await expect(last).toBeInViewport();
  await last.press("Space");
  await expect(last).toHaveAttribute("aria-pressed", "false");
  await expect.poll(height).toBeGreaterThan(240);
  await expect(full).toBeInViewport();
  await full.click();
  await expect(full).toBeFocused();
  await expectNoPageOverflow(page);
});
test("全画面の一覧と経路では右の詳細と下端をそろえ、長い結果だけをスクロールする", { tag: "@responsive" }, async ({ page, isMobile }) => {
  const { scenario } = await setupGraphSearch(page);
  scenario.many = true;
  await page.setViewportSize(isMobile ? { width: 390, height: 844 } : { width: 1440, height: 1080 });
  await page.goto("/knowledge-bases/kb-A");
  const root = page.getByTestId("kb-published-graph");
  await root.locator("summary").click();
  await root.getByRole("button", { name: "全体を表示" }).click();
  const full = root.getByTestId("graph-fullscreen");
  await full.click();
  await expect(root.locator("[data-graph-screen]")).toBeVisible();
  for (const title of ["図の一覧", "経路"]) {
    await root.getByRole("tab", { name: title, exact: true }).click();
    await expect(root.locator("#graph-type")).toBeVisible();
    const list = root.locator(".pr-graph-workspace [data-list-scroll-region], [data-testid=graph-list]");
    // 一覧の下にはページ送りがあるので、結果の枠の下端で確かめる。
    const pane = root.locator(".pr-graph-main");
    await expect.poll(() => pane.evaluate((el) => Math.abs(window.innerHeight - el.getBoundingClientRect().bottom))).toBeLessThan(36);
    expect(await pane.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    if (!isMobile) {
      // 選んだものが無い間は閉じている。開いた後は、表示を切り替えても開いたまま。
      const show = root.getByRole("button", { name: "詳細を表示", exact: true });
      if (await show.isVisible()) await show.click();
      const details = root.locator(".pr-graph-inspector");
      await expect.poll(() => details.evaluate((el) => Math.abs(window.innerHeight - el.getBoundingClientRect().bottom))).toBeLessThan(36);
    }
    await list.focus();
    await list.press("End");
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await expect(full).toBeInViewport();
  }
  await full.click();
  await expect(root.locator("[data-graph-screen]")).toHaveCount(0);
  await expect(full).toBeFocused();
  const list = root.locator(".pr-graph-workspace [data-list-scroll-region]");
  await expect.poll(() => list.evaluate((el) => el.clientHeight)).toBeLessThan(480);
  await expectNoPageOverflow(page);
});

test("出典と関係の絞り込みを図・一覧・経路・詳細で共有する", { tag: "@responsive" }, async ({ page, isMobile }) => {
  const { calls, scenario } = await setupGraphSearch(page);
  scenario.multiSource = true;
  scenario.sourceName = "合成資料.md";
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-input").fill("合成の質問");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  const graph = page.getByTestId("semantic-graph-canvas");
  const relations = page.getByTestId("semantic-graph-edge-kinds");
  const legend = relations.getByRole("button", { name: /所属/ });
  await expect(graph).toHaveAttribute("data-graph-nodes", "8");
  await legend.press("Space");
  await expect(legend).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("tab", { name: "経路", exact: true }).click();
  await expect(page.getByText("経路 1", { exact: true })).toHaveCount(0);
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  const list = page.getByTestId("graph-list");
  await expect(list.getByText(/所属/)).toHaveCount(0);
  await list.getByRole("button", { name: /企画部/ }).first().click();
  await expect(page.getByRole("tab", { name: /関係.*0/ })).toBeVisible();
  if (isMobile) await page.keyboard.press("Escape");
  const filters = page.getByRole("button", { name: /出典と関係で絞り込む/ });
  await filters.click();
  await page.locator("#graph-source-document").click();
  await page.getByRole("option", { name: /合成資料.md.*ナレッジベース B/ }).click();
  const source = page.getByRole("dialog");
  await source.locator("summary").filter({ hasText: /合成資料.md.*ナレッジベース B/ }).click();
  await expect(source.getByText("文書 doc-B", { exact: true })).toBeVisible();
  await page.locator("#graph-source-chunk").click();
  await page.getByRole("option", { name: /合成資料.md.*#2.*ナレッジベース B/ }).click();
  await page.keyboard.press("Escape");
  await expect(list.getByRole("button")).toHaveCount(3);
  await expect(list).not.toContainText("ナレッジベース A");
  const ready = page.waitForEvent("download");
  await exportAs(page.getByRole("button", { name: "出力", exact: true }), "JSON");
  const output = JSON.parse(await readFile(await (await ready).path(), "utf8"));
  expect(output.evidence.map((e: { chunk_id: string }) => e.chunk_id)).toEqual(["02"]);
  expect(output.nodes.find((n: { id: string }) => n.id === "n6").evidence_ids).toEqual([output.evidence[0].id]);
  await page.getByRole("tab", { name: "関係図", exact: true }).click();
  await expect(graph).toHaveAttribute("data-graph-nodes", "2");
  await filters.click();
  await page.getByRole("button", { name: "出典と関係の絞り込みを解除" }).click();
  await page.keyboard.press("Escape");
  await expect(graph).toHaveAttribute("data-graph-nodes", "8");
  await expect(legend).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("tab", { name: "経路", exact: true }).click();
  await expect(page.getByText("経路 1", { exact: true })).toBeVisible();
  await expectNoPageOverflow(page);
  expect(calls.map((call) => call.path)).toEqual(["/api/graph/search", "/api/graph/export"]);
});

test("根拠の原文の出典の ID は、見出しを開いたときだけ出す", { tag: "@responsive" }, async ({ page }) => {
  const { calls, scenario } = await setupGraphSearch(page);
  scenario.sourceName = "合成資料-" + "x".repeat(90) + ".md";
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.getByRole("button", { name: "全体を表示", exact: true }).click();
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  await listItem(page, "企画部").click();
  await page.getByRole("tab", { name: /根拠の原文/ }).click();
  const title = page.locator("article summary").filter({ hasText: /合成資料-.*#1.*ナレッジベース A/ });
  await expect(title).toBeVisible();
  await expect(page.getByText("企画部の担当者 A は研修計画を作成し、申請書を提出します。", { exact: true })).toBeVisible();
  const ids = page.getByText(/文書 doc-A.*チャンク 01/);
  await expect(ids).toBeHidden();
  await title.press("Enter");
  await expect(ids).toBeVisible();
  await title.press("Enter");
  await expect(ids).toBeHidden();
  expect(calls).toHaveLength(1);
  await expectNoPageOverflow(page);
});

test("出力の照合で失効した後に遅れて届いた検索結果を破棄し、次の検索だけを表示する", async ({ page }) => {
  await searchedGraph(page);
  const pause = () => {
    let resume!: () => void;
    return { wait: new Promise<void>((resolve) => { resume = resolve; }), resume };
  };
  const exporting = pause(), searching = pause();
  await page.route("**/api/graph/export", async (route) => {
    await exporting.wait;
    await route.fulfill({ status: 404, json: { data: null, error_messages: ["対象がありません。"] } });
  });
  await page.route("**/api/graph/search", async (route) => {
    await searching.wait;
    await route.fallback();
  }, { times: 1 });
  const list = page.getByRole("tab", { name: "図の一覧", exact: true });
  await list.click();
  const exported = page.waitForRequest("**/api/graph/export");
  await exportAs(page.getByRole("button", { name: "出力", exact: true }), "JSON");
  await exported;
  const search = page.getByRole("button", { name: "検索", exact: true });
  const sent = page.waitForRequest("**/api/graph/search");
  await search.click();
  await sent;
  exporting.resume();
  const expired = page.getByText(/出力対象を確認できませんでした/);
  await expect(expired).toBeVisible();
  const late = page.waitForResponse("**/api/graph/search");
  searching.resume();
  await (await late).finished();
  await expect(search).toBeEnabled();
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await expect(expired).toBeVisible();
  await expect(list).toHaveCount(0);
  await search.click();
  await expect(list).toBeVisible();
  await expect(expired).toHaveCount(0);
});

test("大きい円形の図を収めた後も手動で縮める下限を守る", { tag: "@responsive" }, async ({ page }) => {
  const { scenario, calls } = await setupGraphSearch(page);
  scenario.largeCircle = true;
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.getByRole("button", { name: "全体を表示" }).click();
  const canvas = page.getByTestId("semantic-graph-canvas");
  await expect(canvas).toHaveAttribute("data-graph-nodes", "300");
  await page.getByTestId("semantic-graph-layout").click();
  await page.getByRole("option", { name: "円形", exact: true }).click();
  const zoom = async () => Number(await canvas.getAttribute("data-graph-zoom"));
  const fit = page.getByRole("button", { name: "図全体を収める", exact: true });
  await expect.poll(zoom).toBeGreaterThanOrEqual(0.65);
  await fit.click();
  await expect(canvas).toHaveAttribute("data-graph-contained", "true");
  const overview = await zoom();
  expect(overview).toBeGreaterThan(0);
  expect(overview).toBeLessThan(0.1);
  await page.getByRole("button", { name: "拡大", exact: true }).click();
  await expect.poll(zoom).toBeGreaterThan(overview);
  const back = page.getByRole("button", { name: "前の表示に戻る" });
  await back.click();
  await expect.poll(zoom).toBeGreaterThanOrEqual(0.65);
  await fit.click();
  await page.getByRole("button", { name: "自動配置に戻す" }).click();
  await expect.poll(zoom).toBeGreaterThanOrEqual(0.65);
  await back.click();
  await expect.poll(zoom).toBe(overview);
  await back.click();
  await expect.poll(zoom).toBeGreaterThanOrEqual(0.65);
  await canvas.focus();
  for (let i = 0; i < 12; i++) await page.keyboard.press("-");
  await expect.poll(zoom).toBe(0.1);
  expect(calls).toHaveLength(1);
});

test("図から一覧と経路に移っても固定位置と視野を保ち、再検索で破棄する", { tag: "@responsive" }, async ({ page, isMobile }) => {
  const { calls } = await setupGraphSearch(page);
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  const browse = page.getByRole("button", { name: "全体を表示", exact: true });
  await browse.click();
  const canvas = page.getByTestId("semantic-graph-canvas");
  const menu = page.getByTestId("semantic-graph-selection-menu");
  const tab = (name: string) => page.getByRole("tab", { name, exact: true });
  const snapshot = () => canvas.evaluate((el) => {
    const cy = (el.firstElementChild as HTMLElement & { _cyreg: { cy: import("cytoscape").Core } })._cyreg?.cy;
    if (!cy || cy.destroyed()) return null;
    return {
      zoom: cy.zoom(),
      center: [(cy.width() / 2 - cy.pan().x) / cy.zoom(), (cy.height() / 2 - cy.pan().y) / cy.zoom()],
      fixed: cy.nodes(":locked").map((node) => ({ id: node.id(), position: node.position() })),
    };
  });
  await expect(canvas).toHaveAttribute("data-graph-nodes", "8");
  await canvas.press("ArrowRight");
  if (isMobile) await page.keyboard.press("Escape");
  await menu.click();
  await page.getByRole("menuitem", { name: "位置を固定", exact: true }).click();
  await canvas.press("+");
  const before = await snapshot();
  expect(before?.fixed).toHaveLength(1);
  for (const label of ["図の一覧", "経路"]) {
    await tab(label).click();
    await expect(canvas).toBeHidden();
    await expect(page.getByRole("tabpanel", { name: label, exact: true })).toBeVisible();
    await tab("関係図").click();
    await expect(canvas).toBeVisible();
    await expect.poll(snapshot).toEqual(before);
  }
  expect(calls).toHaveLength(1);
  await browse.click();
  await expect.poll(async () => (await snapshot())?.fixed.length).toBe(0);
  expect(calls).toHaveLength(2);
});


test("非表示のグラフの高さと表示設定を一覧や経路に適用しない", { tag: "@responsive" }, async ({ page, isMobile }) => {
  await setupGraphSearch(page);
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.getByRole("button", { name: "全体を表示", exact: true }).click();
  const canvas = page.getByTestId("semantic-graph-canvas");
  await expect(canvas).toBeVisible();
  if (isMobile) await page.getByTestId("graph-fullscreen").first().click();
  for (const name of ["図の一覧", "経路"]) {
    await page.getByRole("tab", { name, exact: true }).click();
    await expect(canvas).toBeHidden();
    if (isMobile) {
      await expect(page.locator(".pr-graph-tools-toggle")).toBeHidden();
    } else {
      const workspace = page.locator(".pr-graph-workspace");
      await expect.poll(() => workspace.evaluate((el) => getComputedStyle(el).minHeight)).toBe("0px");
    }
  }
});

test("一覧の補足と検索した原文はポインターを重ねても読み取れる", async ({ page }) => {
  const { scenario } = await setupGraphSearch(page);
  scenario.sourceName = "合成資料.md";
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-input").fill("研修計画の担当者は誰ですか");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  const checkContrast = async () => {
    const report = await new AxeBuilder({ page }).withRules(["color-contrast"]).analyze();
    expect(report.violations.flatMap((rule) => rule.nodes)).toEqual([]);
  };
  await listItem(page, "企画部").hover();
  await checkContrast();
  await page.getByRole("tab", { name: /^原文/ }).click();
  await page.getByRole("tabpanel", { name: /^原文/ }).getByRole("article").first().hover();
  await checkContrast();
});

test("Graph 検索で対象を一つに絞っても、配置は公開済み Graph と利用者ごとに分かれる", async ({ page }) => {
  const { calls } = await setupGraphSearch(page);
  const layout = page.getByTestId("semantic-graph-layout");
  const show = async (inKb: boolean, expected: string) => {
    if (inKb) {
      await page.goto("/knowledge-bases/kb-A");
      await page.getByTestId("kb-published-graph").locator("summary").click();
    } else {
      await page.goto("/graph-search");
      await selectSearchAnswerProfile(page, "検索設定 A");
      await page.locator("#graph-kb").click();
      await page.getByRole("option", { name: "ナレッジベース A" }).click();
    }
    await page.getByRole("button", { name: "全体を表示" }).click();
    await expect(layout).toContainText(expected);
  };
  const change = async (name: string) => {
    const count = calls.length;
    await layout.click();
    await page.getByRole("option", { name, exact: true }).click();
    await expect(layout).toContainText(name);
    expect(calls).toHaveLength(count);
  };
  await show(false, "階層");
  await change("円形");
  await show(true, "階層");
  await change("力学");
  await show(false, "円形");
  await show(true, "力学");
  await mockAuthUser(page, { ...LOCAL_CURRENT_USER, user_uuid: "00000000-0000-0000-0000-000000000002" });
  await show(true, "階層");
  await show(false, "階層");
});

test("経路が空なら旧ラベルを消し、同じ端点で方向を変えて再検索できる", { tag: "@responsive" }, async ({ page }) => {
  const { calls, scenario } = await setupGraphSearch(page);
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-input").fill("合成の質問");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await page.getByRole("tab", { name: "経路", exact: true }).click();
  for (const [id, label] of [["graph-from", "企画部"], ["graph-to", "研修計画"], ["graph-direction", "入る関係"]]) {
    await page.locator("#" + id).click();
    await page.getByRole("option", { name: new RegExp(label) }).first().click();
  }
  const run = page.getByRole("button", { name: "経路を検索", exact: true });
  const retry = page.getByText(/同じ 2 点の経路を再検索/);
  scenario.empty = true;
  await run.click();
  await expect(retry).toBeVisible();
  await expect(page.getByText(/企画部|研修計画/)).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "表示できる経路がありません。" })).toHaveCount(1);
  await expect(page.locator("#graph-direction")).toContainText("入る関係");
  await expectNoPageOverflow(page);
  await page.locator("#graph-direction").click();
  await page.getByRole("option", { name: "出る関係" }).click();
  scenario.empty = false;
  await run.click();
  await expect(page.getByText("経路 1", { exact: true })).toBeVisible();
  expect(calls.map((call) => call.path)).toEqual(["/api/graph/search", "/api/graph/paths", "/api/graph/paths"]);
  expect(calls[2].body).toEqual({ ...calls[1].body, direction: "out" });
  expect(calls[1].body).toMatchObject({ direction: "in", source_id: "n0", target_id: "n2" });
  scenario.empty = true;
  await run.click();
  await expect(retry).toBeVisible();
  await selectSearchAnswerProfile(page, "検索設定 B");
  await expect(run).toHaveCount(0);
  await expect(retry).toHaveCount(0);
});

test("経路の一時障害は経路だけを再試行し、失効時は端点を破棄して元の検索に戻る", async ({ page }) => {
  const { calls, scenario } = await setupGraphSearch(page);
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-input").fill("合成の質問");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await page.getByRole("tab", { name: "経路", exact: true }).click();
  for (const [id, label] of [["graph-from", "企画部"], ["graph-to", "研修計画"]]) {
    await page.locator("#" + id).click();
    await page.getByRole("option", { name: new RegExp(label) }).first().click();
  }
  const run = page.getByRole("button", { name: "経路を検索", exact: true });
  scenario.empty = true;
  await run.click();
  await expect(page.getByText(/同じ 2 点の経路を再検索/)).toBeVisible();
  const retry = page.getByRole("button", { name: "再試行", exact: true });
  await page.route("**/api/graph/paths", (route) => route.fulfill({
    status: 503, json: { data: null, error_messages: ["一時的なエラーです。"], warning_messages: [] },
  }), { times: 1 });
  await run.click();
  await expect(retry).toBeVisible();
  await expect(run).toHaveCount(0);
  scenario.error = true;
  await retry.click();
  await expect(page.getByText("対象がありません。")).toBeVisible();
  expect(calls.at(-1)).toEqual(calls[1]);
  await expect(run).toHaveCount(0);
  await expect(page.getByText(/企画部|研修計画/)).toHaveCount(0);
  scenario.error = false;
  scenario.empty = false;
  await retry.click();
  await expect(page.getByTestId("semantic-graph-canvas")).toBeVisible();
  expect(calls.at(-1)).toEqual(calls[0]);
});

test("検索結果の案内は間隔を空けた 1 つの枠にまとめ、検索中は前の結果の案内を残さない（#7059）", { tag: "@responsive" }, async ({ page }) => {
  const { scenario } = await setupGraphSearch(page);
  Object.assign(scenario, { partial: true, truncated: true });
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-input").fill("合成の質問");
  const run = page.getByRole("button", { name: "検索", exact: true });
  await run.click();
  const card = page.locator('[role="tablist"][aria-label="エンティティと関係"]').locator("xpath=ancestor::*[@aria-busy][1]");
  const frames = card.locator(":scope > [data-surface-tint]");
  // 一部だけの範囲・件数の上限の 2 件が同じ枠に入る。
  await expect(frames).toHaveCount(1);
  await expect(frames.getByRole("listitem")).toHaveCount(2);
  await expect(frames.getByText("表示件数の上限に達しました。検索条件を絞ってください。")).toBeVisible();
  async function gaps(target: Locator) {
    const [frame, outer, header, content] = await Promise.all(
      [target, card, card.locator(":scope > *").first(), card.locator(".pr-graph-hint")].map((item) => item.boundingBox()));
    // 左・右・上（タブの行）・下（件数の行）。
    return [frame!.x - outer!.x, outer!.x + outer!.width - frame!.x - frame!.width,
      frame!.y - header!.y - header!.height, content!.y - frame!.y - frame!.height];
  }
  for (const gap of await gaps(frames)) expect(gap).toBeGreaterThanOrEqual(8);
  await expectNoPageOverflow(page);

  let release!: () => void;
  const pause = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/graph/search", async (route) => { await pause; await route.fallback(); });
  await run.click();
  const running = card.getByTestId("graph-searching");
  await expect(running).toContainText("Graph を検索しています");
  // 動くスピナーは押した検索ボタンの 1 つだけ。
  await expect(page.locator("svg.animate-spin:visible")).toHaveCount(1);
  for (const gap of await gaps(running)) expect(gap).toBeGreaterThanOrEqual(8);
  await expect(frames).toHaveCount(0);
  release();
  await expect(running).toHaveCount(0);
  await expect(frames.getByRole("listitem")).toHaveCount(2);
});

test("検索した原文を近い順に並べ、質問とプロファイルだけをチャットへ渡す（#7171）", { tag: "@responsive" }, async ({ page }) => {
  const { calls } = await setupGraphSearch(page);
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  // 検索対象・検索方法の選択は無い。
  await expect(page.getByTestId("graph-advanced-toggle")).toHaveCount(0);
  await page.locator("#graph-input").fill("研修計画の担当者は誰ですか");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await page.getByRole("tab", { name: /^原文/ }).click();
  const sources = page.getByRole("tabpanel", { name: /^原文/ });
  await expect(sources.getByText(/企画部の担当者 A は/)).toBeVisible();
  await expect(sources.getByText(/研修計画は月次報告を/)).toBeVisible();
  await expectNoPageOverflow(page);
  expect(calls).toHaveLength(1);
  await page.getByRole("button", { name: "チャットで質問する", exact: true }).click();
  await expect(page).toHaveURL(/chat[?]search_answer_profile_id=p-A/);
  await expect(page.getByRole("textbox", { name: /質問/ }).first()).toHaveValue("研修計画の担当者は誰ですか");
  // 原文を選んでいないので、通常の検索と Graph 検索の両方で答える。
  await expect(page.getByTestId("chat-graph-source")).toHaveCount(0);
});

test("検索中の表示は、案内と「ありません」にはすぐ入れ替わり、案内の無い結果では 300ms 待つ（#7059）", async ({ page }) => {
  const { calls, scenario } = await setupGraphSearch(page);
  await page.clock.install();
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-input").fill("合成の質問");
  const run = page.getByRole("button", { name: "検索", exact: true });
  const searching = page.getByTestId("graph-searching");
  const stats = page.locator(".pr-graph-hint");
  const none = page.getByText("該当する原文とエンティティがありません。");
  await run.click();
  await expect(stats).toBeVisible();
  let release!: () => void;
  let pause = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/graph/search", async (route) => { await pause; await route.fallback(); });

  // 案内の無い結果: 早く終わる検索で点滅させない。待つ間も前の図は残す。
  await page.clock.pauseAt(Date.now() + 60_000);
  await run.click();
  await page.clock.runFor(100);
  await expect(run).toBeDisabled();
  await expect(searching).toHaveCount(0);
  await expect(stats).toBeVisible();
  await page.clock.runFor(300);
  await expect(searching).toContainText("Graph を検索しています");
  scenario.empty = true;
  await page.clock.resume();
  release();
  await expect(none).toBeVisible();

  // 0 件: 「ありません」の代わりにすぐ出す。
  pause = new Promise<void>((resolve) => { release = resolve; });
  await page.clock.pauseAt(Date.now() + 120_000);
  await run.click();
  await page.clock.runFor(100);
  await expect(searching).toBeVisible();
  await expect(none).toHaveCount(0);
  scenario.empty = false;
  scenario.partial = true;
  await page.clock.resume();
  release();
  const notice = page.getByRole("alert").or(page.getByRole("status")).filter({ hasText: "一部のナレッジベースの結果を取得できませんでした。" });
  await expect(notice).toBeVisible();

  // 案内のある結果: 案内の代わりにすぐ出す。
  pause = new Promise<void>((resolve) => { release = resolve; });
  await page.clock.pauseAt(Date.now() + 180_000);
  await run.click();
  await page.clock.runFor(100);
  await expect(searching).toBeVisible();
  await expect(notice).toHaveCount(0);
  await page.clock.resume();
  release();
  await expect(notice).toBeVisible();
  expect(calls).toHaveLength(4);
});

for (const inKnowledgeBase of [false, true]) {
  test("別の原文を優先する展開だけが 2 段と同じ方向を続きにも指定する " + (inKnowledgeBase ? "公開図" : "検索"), { tag: "@responsive" }, async ({ page, isMobile }) => {
    const { calls } = await setupGraphSearch(page);
    if (inKnowledgeBase) {
      await page.goto("/knowledge-bases/kb-A");
      const root = page.getByTestId("kb-published-graph");
      await root.locator("summary").click();
      await root.getByRole("button", { name: "全体を表示" }).click();
    } else {
      await page.goto("/graph-search");
      await selectSearchAnswerProfile(page, "検索設定 A");
      await page.getByRole("button", { name: "全体を表示" }).click();
    }
    const canvas = page.getByTestId("semantic-graph-canvas");
    const initial = inKnowledgeBase ? 6 : 8;
    await expect(canvas).toHaveAttribute("data-graph-nodes", String(initial));
    await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
    const item = listItem(page, "企画部");
    await item.click();
    const direction = page.locator("#graph-direction");
    await direction.click();
    await page.getByRole("option", { name: "出る関係" }).click();
    await moreAction(page, "別の原文を優先して 2 段展開");
    const path = inKnowledgeBase ? "/api/knowledge-bases/kb-A/graph/neighbors" : "/api/graph/neighbors";
    const body = { node_id: "n0", direction: "out", max_hops: 2, limit: 20, prefer_new_evidence: true,
      ...(!inKnowledgeBase && { profile_id: "p-A" }) };
    await expect.poll(() => calls.at(-1)).toEqual({ path, body });
    if (isMobile) await item.click();
    const more = page.getByRole("button", { name: "2 段展開の続きを表示" });
    await expect(more).toBeVisible();
    await direction.click();
    await page.getByRole("option", { name: "入る関係" }).click();
    await expect(more).toHaveCount(0);
    await direction.click();
    await page.getByRole("option", { name: "出る関係" }).click();
    await more.click();
    await expect.poll(() => calls.at(-1)).toEqual({ path, body: { ...body, cursor: "continue" } });
    if (isMobile) await item.click();
    await page.getByRole("button", { name: "隣接を展開", exact: true }).click();
    await expect.poll(() => calls.at(-1)?.body.max_hops).toBe(1);
    expect(calls.at(-1)?.body).not.toHaveProperty("prefer_new_evidence");
    expect(calls.at(-1)?.body).not.toHaveProperty("cursor");
    await expectNoPageOverflow(page);
  });
}

test.describe("図の画像比較", { tag: ["@responsive", "@visual"] }, () => {
  test.use({ deviceScaleFactor: 2, reducedMotion: "reduce" });
  test.describe.configure({ retries: 0 });
  for (const theme of ["light", "dark"] as const) {
    test(`graph ${theme}`, async ({ page, isMobile }) => {
      await page.setViewportSize(visualViewport(isMobile));
      await page.addInitScript((value) => {
        localStorage.setItem("production-ready-rag.ui", JSON.stringify({ state: { theme: value }, version: 0 }));
        Element.prototype.requestFullscreen = () => Promise.reject(new Error());
      }, theme);
      await setupGraphSearch(page);
      await page.goto("/graph-search");
      await selectSearchAnswerProfile(page, "検索設定 A");
      await page.locator("#graph-input").fill("研修計画の担当者は誰ですか");
      // 初回描画で代替フォントが残らないよう、合成データの節点名を先に読み込む。
      await page.evaluate(async () => {
        const family = getComputedStyle(document.body).fontFamily;
        await document.fonts.load("500 14px " + family, "企画部 担当者 A 研修計画 申請書 運用手順 承認者 月次報告 開催予定");
        await document.fonts.ready;
      });
      await page.evaluate(seedVisualLayout);
      await page.getByRole("button", { name: "検索", exact: true }).click();
      const canvas = page.getByTestId("semantic-graph-canvas");
      // 通常表示の初回描画と全画面への拡大が競合すると、節点の初期描画倍率が変わる。
      if (!isMobile) {
        await expect(canvas).toHaveAttribute("data-graph-nodes", "8");
        await canvas.evaluate(waitForGraphViewport);
      }
      await page.getByTestId("graph-fullscreen").first().click();
      await expect(canvas).toHaveAttribute("data-graph-nodes", "8");
      await canvas.focus();
      await canvas.press("Enter");
      await expect.poll(() => page.locator("html").evaluate((el) => getComputedStyle(el).colorScheme)).toBe(theme);
      await expect(page.locator("[data-graph-screen]")).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await page.mouse.move(0, 0);
      await canvas.evaluate(waitForGraphViewport);
      // 初回の描画倍率が異なると、同じ座標でも節点と文字のテクスチャが異なる。
      // 最終倍率より高い 1.2 倍で描き、拡大時の高精細な再描画が撮影と競合するのを防ぐ。
      if (!isMobile) {
        await canvas.evaluate((el) => {
          type Core = { zoom(value: number): void; center(): void; forceRender(): void };
          const host = el.firstElementChild as HTMLElement & { _cyreg?: { cy: Core } };
          const cy = host?._cyreg?.cy;
          if (!cy) throw new Error("図の描画先が見つかりません");
          cy.zoom(1.2);
          cy.center();
          cy.forceRender();
        });
        await canvas.evaluate(waitForGraphViewport);
      }
      await canvas.evaluate(stabilizeGraph);
      await expect(page).toHaveScreenshot(`graph-${theme}.png`, visualOptions);
    });
  }
});

test("経路の検索中も前の案内と「ありません」を残さず、動くスピナーは 1 つにする（#7059）", async ({ page }) => {
  const { scenario } = await setupGraphSearch(page);
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-input").fill("合成の質問");
  scenario.partial = true;
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await page.getByRole("tab", { name: "経路", exact: true }).click();
  for (const [id, label] of [["graph-from", "企画部"], ["graph-to", "研修計画"]]) {
    await page.locator("#" + id).click();
    await page.getByRole("option", { name: new RegExp(label) }).first().click();
  }
  const run = page.getByRole("button", { name: "経路を検索", exact: true });
  const searching = page.getByTestId("graph-searching");
  const notice = page.getByRole("alert").or(page.getByRole("status")).filter({ hasText: "一部のナレッジベースの結果を取得できませんでした。" });
  const none = page.getByText("表示できる経路がありません。");
  const spinners = page.locator("svg.animate-spin:visible");
  let release!: () => void;
  let pause = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/graph/paths", async (route) => { await pause; await route.fallback(); });
  await expect(notice).toBeVisible();
  scenario.empty = true;
  await run.click();
  await expect(searching).toContainText("経路を検索しています");
  await expect(notice).toHaveCount(0);
  await expect(page.getByText(/^経路がありません。/)).toHaveCount(0);
  await expect(run).toBeFocused();
  await expect(run).toHaveAttribute("aria-disabled", "true");
  await expect(spinners).toHaveCount(1);
  release();
  await expect(none.first()).toBeVisible();
  await expect(notice).toBeVisible();

  // 経路 0 件の画面からの再検索: 押したボタンは残り、フォーカスを保つ。
  pause = new Promise<void>((resolve) => { release = resolve; });
  await run.click();
  await expect(searching).toBeVisible();
  await expect(none).toHaveCount(0);
  await expect(notice).toHaveCount(0);
  await expect(spinners).toHaveCount(1);
  await expect(run).toBeFocused();
  release();
  await expect(none.first()).toBeVisible();
});

test("開いた直後から質問の欄と案内を出し、足りない欄は「検索」を押したときに欄の下で知らせる（#7146・#7159）", { tag: "@responsive" }, async ({ page }) => {
  const { calls } = await setupGraphSearch(page);
  await page.goto("/graph-search");
  const input = page.locator("#graph-input");
  const run = page.getByRole("button", { name: "検索", exact: true });
  await expect(page.getByText("質問を入力して「検索」を押してください。")).toBeVisible();
  const noProfile = page.getByText("対象の検索・回答プロファイルを選択してください。");
  const noQuestion = page.getByText("質問を入力してください。");
  await expect(noProfile.or(noQuestion)).toHaveCount(0);
  // ラベルを見せない欄は、何を選ぶ欄かを値の位置に出す（#7153）。
  await expect(page.locator("#graph-profile")).toContainText("検索・回答プロファイルを選択");
  // 両方とも足りなければ両方に出し、先の欄へフォーカスを移す。
  await run.click();
  await expect(noProfile).toBeVisible();
  await expect(noQuestion).toBeVisible();
  await expect(page.locator("#graph-profile")).toBeFocused();
  await expect(page.locator("#graph-profile")).toHaveAttribute("aria-invalid", "true");
  await expectNoPageOverflow(page);
  // 理由の文を足しても、押したボタンと欄の下端はそろったまま。
  const bottom = async (target: Locator) => { const box = (await target.boundingBox())!; return Math.round(box.y + box.height); };
  if ((page.viewportSize()?.width ?? 0) >= 640) expect(await bottom(run)).toBe(await bottom(input));
  await input.fill("研修計画");
  await expect(noQuestion).toHaveCount(0);
  await expect(noProfile).toBeVisible();
  // 書き直そうと消しただけでは、もう一度出さない。
  await input.fill("");
  await expect(noQuestion).toHaveCount(0);
  await input.fill("研修計画");
  const height = async () => Math.round((await run.boundingBox())!.height);
  // Wiki 検索のボタンと同じ大きさ。対象を選ぶ前後で変わらない。
  expect(await height()).toBe(await expectedControlHeight(page, "lg"));
  const card = page.locator(".pr-graph-question");
  await expect(card).toHaveCount(1);
  await expect(card.locator("#graph-input")).toBeVisible();
  await expect(card.getByRole("button", { name: /検索・回答プロファイル/ })).toBeVisible();
  await input.press("Enter");
  await expect(page.locator("#graph-profile")).toBeFocused();
  expect(calls).toHaveLength(0);
  // 先に書いた質問は、対象を選んでも変えても残る。
  await selectSearchAnswerProfile(page, "検索設定 A");
  await expect(noProfile).toHaveCount(0);
  await expect(run).toBeEnabled();
  await expect(page.locator("#graph-kb")).toHaveText(/^ナレッジベース:\s*すべて$/);
  expect(await height()).toBe(await expectedControlHeight(page, "lg"));
  await expect(input).toHaveValue("研修計画");
  await input.fill("  ");
  await run.click();
  await expect(noQuestion).toBeVisible();
  await expect(input).toBeFocused();
  expect(calls).toHaveLength(0);
  // 「全体を表示」は質問が要らない。
  await page.getByRole("button", { name: "全体を表示", exact: true }).click();
  await expect(page.getByTestId("semantic-graph-canvas")).toBeVisible();
  await expect(noQuestion).toHaveCount(0);
  calls.length = 0;
  await input.fill("研修計画");
  await page.locator("#graph-kb").click();
  await page.getByRole("option", { name: "ナレッジベース A" }).click();
  await expect(input).toHaveValue("研修計画");
  await input.press("Enter");
  await expect(page.getByTestId("semantic-graph-canvas")).toBeVisible();
  expect(calls[0].body).toMatchObject({ question: "研修計画", profile_id: "p-A", kb_ids: ["kb-A"] });
  await expectNoPageOverflow(page);
});

test("入力と図の上の操作はそれぞれ 1 段に並び、詳細は Wiki 検索と同じ幅で開く（#7146）", async ({ page, isMobile }) => {
  test.skip(isMobile, "狭い幅では折り返し、詳細はシートで開く");
  const { canvas } = await searchedGraph(page);
  const middle = async (target: Locator) => { const box = (await target.boundingBox())!; return box.y + box.height / 2; };
  const row = async (targets: Locator[]) => {
    const at = await Promise.all(targets.map(middle));
    expect(Math.max(...at) - Math.min(...at)).toBeLessThan(2);
  };
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await row([page.locator("#graph-profile"), page.locator("#graph-kb"), button("全体を表示")]);
  await row([page.locator("#graph-type"), button("出典と関係で絞り込む"), page.getByTestId("semantic-graph-layout"), button("検索の詳細"), button("出力")]);
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  await expect(page.getByTestId("semantic-graph-layout")).toBeHidden();
  await listItem(page, "企画部").click();
  await expect(page.getByTestId("graph-list").getByRole("row", { name: /企画部/ }).first()).toHaveAttribute("aria-current", "true");
  const details = page.getByRole("complementary", { name: "詳細" });
  // 26rem（ルートは 14px）。
  expect(Math.round((await details.boundingBox())!.width)).toBe(364);
  // 関係は向き・種類・相手の名前の 1 行で、押すとその関係の詳細を開く。
  await details.getByRole("tab", { name: /^関係/ }).click();
  await expect(details.getByRole("listitem")).toHaveText(/出る関係\s*所属\s*担当者 A/);
  await details.getByRole("listitem").getByRole("button", { name: "担当者 A" }).click();
  await expect(details.getByRole("heading", { level: 2 })).toHaveText("企画部 → 所属 → 担当者 A");
  await button("出力").click();
  await expect(page.getByRole("menuitem")).toHaveText(["JSON", "CSV"]);
  await page.keyboard.press("Escape");
  await expect(button("出力")).toBeFocused();
  await page.getByRole("tab", { name: "関係図", exact: true }).click();
  await expect(canvas).toBeVisible();
  await button("出力").click();
  await expect(page.getByRole("menuitem")).toHaveText(["JSON", "CSV", "PNG"]);
});

test("画面の往復と再読込の後も入力が残り、検索は送り直さない（#7155）", { tag: "@responsive" }, async ({ page }) => {
  const { calls } = await setupGraphSearch(page);
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-kb").click();
  await page.getByRole("option", { name: /ナレッジベース A/ }).click();
  // 同じ対象を選び直しても、絞り込みは残る。
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-input").fill("研修計画の担当者は誰ですか");

  const restored = async () => {
    await expect(page.locator("#graph-profile")).toContainText("検索設定 A");
    await expect(page.locator("#graph-kb")).toContainText("ナレッジベース A");
    await expect(page.locator("#graph-input")).toHaveValue("研修計画の担当者は誰ですか");
  };
  // 画面の部品を外してから戻る（同じ文書の中の移動。再読込とは別の経路）。
  const sidebar = await openSidebarNav(page);
  await expandSidebarSections(sidebar);
  await sidebar.getByRole("link", { name: "RAG 検索", exact: true }).click();
  await expect(page.locator("#graph-input")).toHaveCount(0);
  await page.goBack();
  await restored();
  await page.reload();
  await restored();
  expect(calls).toHaveLength(0);
  // 対象を変えると、ナレッジベースは初めに戻り、質問は残る。
  await selectSearchAnswerProfile(page, "検索設定 B");
  await expect(page.locator("#graph-kb")).toContainText("すべて");
  await expect(page.locator("#graph-input")).toHaveValue("研修計画の担当者は誰ですか");
});

test("結果が 0 件のページからも前のページへ戻れる（#7153）", { tag: "@responsive" }, async ({ page }) => {
  await setupGraphSearch(page);
  await page.route("**/api/graph/search", (route) => {
    const second = route.request().postDataJSON().cursor === "second";
    return route.fulfill({ json: apiEnvelope({
      page: second ? 2 : 1, next_cursor: second ? null : "second", previous_cursor: second ? "first" : null,
      nodes: second ? [] : [{ id: "n1", label: "合成 1", kb_id: "kb-A", kb_name: "A", build_id: "v", type_name: "資料", color_role: "primary", ranks: {}, evidence_ids: [] }],
      evidence: [], paths: [], edges: [], strategy: "browse", truncated: false, partial: false,
    }) });
  });
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.getByRole("button", { name: "全体を表示", exact: true }).click();
  const controls = page.getByRole("navigation", { name: "検索結果のページ切り替え" });
  await controls.getByRole("button", { name: "次へ" }).click();
  await expect(controls.getByText("2 ページ目")).toBeVisible();
  await expect(page.getByTestId("semantic-graph-canvas")).toHaveCount(0);
  await controls.getByRole("button", { name: "前へ" }).click();
  await expect(controls.getByText("1 ページ目")).toBeVisible();
  await expect(page.getByTestId("semantic-graph-canvas")).toHaveAttribute("data-graph-nodes", "1");
});

test("詳細の下は主な操作とメニューだけにし、関係の詳細には「関係」のタブを出さない（#7153）", { tag: "@responsive" }, async ({ page, isMobile }) => {
  await searchedGraph(page);
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  await listItem(page, "企画部").click();
  const details = page.getByRole(isMobile ? "dialog" : "complementary", { name: "詳細" });
  const more = details.getByRole("button", { name: "その他の操作（企画部）" });
  await more.focus();
  await page.keyboard.press("Enter");
  // 図以外の表示では、中心に置く操作を出さない。
  await expect(page.getByRole("menuitem")).toHaveText(["別の原文を優先して 2 段展開", "経路を検索"]);
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  await expect(details.getByText("構築 ID")).toHaveCount(0);
  await details.getByRole("tab", { name: /^関係/ }).click();
  await details.getByRole("listitem").getByRole("button", { name: "担当者 A" }).click();
  await expect(details.getByRole("tab")).toHaveText([/^概要/, /^根拠の原文/]);
  await expect(details.getByRole("button", { name: "企画部" })).toBeVisible();
  await expect(more).toHaveCount(0);
});

test("全画面の間に対象が範囲から外れたら、理由と選び直す欄を全画面の中に出す（#7146）", { tag: "@responsive" }, async ({ page }) => {
  const { scenario } = await setupGraphSearch(page);
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-kb").click();
  await page.getByRole("option", { name: "ナレッジベース A" }).click();
  await page.locator("#graph-input").fill("研修計画");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await expect(page.getByTestId("semantic-graph-canvas")).toBeVisible();
  await page.getByTestId("graph-fullscreen").click();
  const screen = page.locator("[data-graph-screen]");
  await expect(screen).toBeVisible();
  await expect(page.locator("#graph-kb")).toHaveCount(0);
  scenario.kbs = scenario.kbs.slice(1);
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect(screen.getByText(/対象を選び直してください/)).toBeVisible();
  await expect(screen.locator("#graph-kb")).toBeVisible();
  await expect(page.locator("#graph-input")).toHaveValue("研修計画");
  await expect(page.getByText("質問を入力して「検索」を押してください。")).toHaveCount(0);
});
