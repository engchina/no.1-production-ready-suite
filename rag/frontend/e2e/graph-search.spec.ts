import { seedVisualLayout, stabilizeGraph, visualOptions, visualViewport, waitForGraphViewport } from "../../../platform/packages/ui/e2e/visual-cases";
import AxeBuilder from "@axe-core/playwright";
import { readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "./fixtures/test";
import { expandSidebarSections, openSidebarNav, LOCAL_CURRENT_USER, apiEnvelope, dbUser, expectNoPageOverflow, inspectorLayout, mockAuthUser, mockLocalAuth, pressEscapeIn, selectSearchAnswerProfile, expectedControlHeight } from "./_helpers";

/** 検索対象と検索方法は「詳細条件」の中（#7159）。ナレッジベース詳細の図は折りたたまない。 */
async function openConditions(page: Page) {
  const toggle = page.getByTestId("graph-advanced-toggle");
  await expect(toggle.or(page.locator("#graph-mode-input")).first()).toBeVisible();
  if (await toggle.count() && !await page.locator("#graph-mode-input").isVisible()) await toggle.click();
}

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
  const scenario = { planned: false, sourceName: "", largeCircle: false, otherCondition: false, missingCondition: false, assessed: false, description: false, multiSource: false, undirected: false, planReason: "start", identity: false, many: false, manyKinds: false, empty: false, error: false, partial: false, kbs };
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
    const more = path.endsWith("/neighbors") || (path.endsWith("/export") && !!body.items.n8);
    const source = { kb_id: kbs[0].id, kb_name: kbs[0].name, build_id: "build-a", evidence_ids: ["s_" + "1".repeat(64)] };
    const nodes = ["企画部", "担当者 A", "研修計画", "申請書", "運用手順", "承認者", "研修計画", "月次報告", "開催予定"].map((label, i) => ({
      ...source, id: "n" + i, label, ranks: i === 0 && body.mode === "question" ? { keyword: 1 } : {}, type_id: null, type_name: ["部署", "担当者", "資料", "資料", "資料", "担当者", "資料", "資料", "日程"][i],
      color_role: ["primary", "detail", "group", "group", "group", "detail", "technical", "technical", "technical"][i],
      ...(i > 5 && i < 8 ? { kb_id: kbs[1].id, kb_name: kbs[1].name, build_id: "build-b", evidence_ids: ["s_" + "2".repeat(64)] } : {}),
    })).filter((_, i) => i < 6 || (i < 8 ? second : more));
    const edges = [[0, 1], [1, 2], [1, 3], [2, 4], [5, 3], [6, 7], [0, 8]].map(([a, b], i) => ({
      ...source, id: "e" + i, source: "n" + a, target: "n" + b, type_id: null, type_name: ["所属", "作成", "提出", "参照", "承認", "参照", "開催"][i],
      ...(i === 0 && scenario.undirected ? { directed: false, manual: true } : {}),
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
    const identity = { ...source, id: "same", source: "n2", target: "n6", type_id: null,
      type_name: null, same_identity: true, evidence_ids: ["s_" + "1".repeat(64), "s_" + "2".repeat(64)] };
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
    const conditionId = "s_" + "4".repeat(64);
    if (scenario.otherCondition) {
      const extra = { ...evidence[0], id: conditionId, chunk_id: "04", text: "📕対象期間内のみ担当者 A は企画部に所属します。" };
      if (!scenario.missingCondition) evidence.push(extra);
      edges[0].evidence_ids = [...edges[0].evidence_ids, conditionId];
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
    if (scenario.assessed) evidence[0].text = "📕対象期間内のみ担当者 A は企画部に所属します。";
    const assessments = scenario.assessed || scenario.otherCondition ? {
      e0: { status: "verified", condition: { source_id: scenario.otherCondition ? conditionId : evidence[0].id, start: 1, end: 8 } },
      e1: { status: "unverified", condition: null },
    } : {};
    const range = { source_id: evidence[0].id, start: 0, end: 17 };
    const source_labels = scenario.sourceName ? Object.fromEntries(evidence.map((ref, i) => [
      ref.id, { file_name: scenario.sourceName, chunk_index: i },
    ])) : undefined;
    if (scenario.planned && body.strategy === "select_ai") {
      return ok({ nodes, edges, evidence, fingerprints, partial: false, truncated: false,
        paths: [{ nodes: ["n0", "n1"], edges: ["e0"] }, { nodes: ["n0", "n1", "n2"], edges: ["e0", "e1"] }],
        strategy: "select_ai", fallback_reason: null });
    }
    return ok({ source_labels, assessments, description_ranges: scenario.description ? { n0: range, e0: range } : {}, next_cursor: more && !body.cursor ? "continue" : null, fingerprints, elapsed_ms: 52, nodes: scenario.empty ? [] : nodes, edges: scenario.empty ? [] : scenario.identity && second ? [...edges, identity] : edges, evidence: scenario.empty ? [] : evidence,
      paths: scenario.empty ? [] : scenario.many ? Array.from({ length: 50 }, (_, i) =>
        ({ nodes: ["n0", "n1", "n2"], edges: ["e0", "extra-" + i] })) : [{ nodes: ["n0", "n1", "n2"], edges: ["e0", "e1"] }], partial: scenario.partial, truncated: false,
      fallback_reason: body.strategy === "select_ai" ? scenario.planReason : null,
      strategy: path.endsWith("search") ? body.mode === "browse" ? "browse" : "keyword" : "traversal" });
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
  expect(calls[0]).toMatchObject({ path: "/api/graph/search", body: { mode: "question", profile_id: "p-A", max_hops: 2 } });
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
  await openConditions(page);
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
  await expect(page.getByRole("button", { name: "検索", exact: true })).toBeDisabled();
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

test("Select AI は対象を一つに絞った質問だけで使い、選んだ方法を次の検索でも保つ", async ({ page }) => {
  const { calls, scenario } = await setupGraphSearch(page);
  Object.assign(scenario.kbs[0], { select_ai: true });
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  const select = page.locator("#graph-strategy");
  const option = page.getByRole("option", { name: "Select AI" });
  await openConditions(page);
  await select.click();
  await expect(option).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.locator("#graph-kb").click();
  await page.getByRole("option", { name: "ナレッジベース A" }).click();
  await select.click();
  await option.click();
  await page.locator("#graph-input").fill("合成の質問");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await expect(page.getByText(/起点を一つに/)).toBeVisible();
  expect(calls[0].body).toMatchObject({ strategy: "select_ai", kb_ids: ["kb-A"] });
  await expect(select).toContainText("Select AI");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await expect.poll(() => calls.filter((call) => call.body.strategy === "select_ai").length).toBe(2);
  await page.getByRole("button", { name: "全体を表示", exact: true }).click();
  await expect.poll(() => calls.at(-1)?.body.mode).toBe("browse");
  expect(calls.at(-1)?.body.strategy).toBe("keyword");
  expect(calls.filter((call) => call.body.strategy === "select_ai")).toHaveLength(2);
  await expect(select).toContainText("Select AI");
  // 閉じると、既定から変えていることを見出しに出す。
  const advanced = page.getByTestId("graph-advanced");
  await advanced.locator("summary").click();
  await expect(select).toHaveCount(0);
  await expect(advanced.getByText("設定中")).toBeVisible();
  // 単語の検索では使えない方法なので、使える既定の方法に戻す。
  await openConditions(page);
  await expect(advanced.getByText("設定中")).toHaveCount(0);
  await page.locator("#graph-mode-input").click();
  await page.getByRole("option").last().click();
  await expect(select).toContainText("キーワード");
});

for (const [reason, message] of [
  ["timeout", /待ち時間を超えました/],
  ["start_mismatch", /起点が指定と異なる/],
  ["start_invalid", /起点の有効期限が切れた.*AI は呼び出していません/],
] as const) {
  test(`Select AI の切り替え理由を示して自動で再試行しない ${reason}`, { tag: "@responsive" }, async ({ page }) => {
    const { calls, scenario } = await setupGraphSearch(page);
    scenario.planReason = reason;
    Object.assign(scenario.kbs[0], { select_ai: true });
    await page.goto("/graph-search");
    await selectSearchAnswerProfile(page, "検索設定 A");
    await page.locator("#graph-kb").click();
    await page.getByRole("option", { name: "ナレッジベース A" }).click();
    const method = page.locator("#graph-strategy");
    await openConditions(page);
    await expect(method).toContainText("キーワード");
    await method.click();
    await page.getByRole("option", { name: "Select AI" }).click();
    await page.locator("#graph-input").fill("合成の質問");
    await page.getByRole("button", { name: "検索", exact: true }).click();
    await expect(page.getByText(message)).toBeVisible();
    await expect(page.getByRole("region", { name: "Graph 検索", exact: true }).getByText(/検索方法：キーワード/)).toBeVisible();
    await expect(method).toContainText("Select AI");
    expect(calls.filter((call) => call.body.strategy === "select_ai")).toHaveLength(1);
  });
}

test("固定の SQL と SQL/PGQ ではモデルを選ばず検索する", async ({ page }) => {
  const { calls } = await setupGraphSearch(page);
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-input").fill("合成の質問");
  for (const [label, strategy] of [["固定 SQL", "sql"], ["固定 SQL/PGQ", "pgq"]]) {
    await openConditions(page);
    await page.locator("#graph-strategy").click();
    await page.getByRole("option", { name: label, exact: true }).click();
    await expect(page.getByText(/AI は呼び出しません/)).toBeVisible();
    await page.getByRole("button", { name: "検索", exact: true }).click();
    await expect.poll(() => calls.at(-1)?.body.strategy).toBe(strategy);
    await expect(page.getByTestId("semantic-graph-canvas")).toBeVisible();
  }
});

test("ベクトルと併用検索は選んだ方法を次の検索でも保つ", async ({ page }) => {
  const { calls } = await setupGraphSearch(page);
  await page.route("**/api/graph/profiles/*/scope", (route) => route.fulfill({ json: apiEnvelope({
    vector: true, knowledge_bases: [{ id: "kb-A", name: "ナレッジベース A" }],
  }) }));
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-input").fill("合成の質問");
  for (const [name, value] of [["ベクトル", "vector"], ["ベクトル＋キーワード", "hybrid"]]) {
    await openConditions(page);
    await page.locator("#graph-strategy").click();
    await page.getByRole("option", { name, exact: true }).click();
    await page.getByRole("button", { name: "検索", exact: true }).click();
    await expect.poll(() => calls.at(-1)?.body.strategy).toBe(value);
    await expect(page.locator("#graph-strategy")).toContainText(name);
  }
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

for (const full of [false, true]) test(`KB の訂正は下書きと公開を分け、古い図を消す${full ? "（全画面）" : ""}`, { tag: "@responsive" }, async ({ page }) => {
  await setupGraphSearch(page);
  const writes: Record<string, unknown>[] = [];
  const base = { item_id: "n0", kind: "node", build_id: "build-a", revision: 0, publication: "manual",
    identifier_sources: [{ source_id: "s_" + "f".repeat(64), document_id: "doc-A", text: "📘企画の担当部門は企画部です。" }],
    draft: null, published: null, history: [], types: [{ id: "t1", name: "組織" }] };
  await page.route("**/graph/governance**", (route) => {
    const req = route.request();
    if (req.method() === "GET") return route.fulfill({ json: apiEnvelope(base) });
    writes.push(req.postDataJSON());
    const draft = writes[0].edit;
    const result = writes.length === 1 ? { draft } : { published: draft };
    const history = ["合成管理者 A", null].map((actor_display_name, i) => ({
      revision: i + 1, actor_display_name, edit: draft, created_at: "2026-06-15T00:00:00Z", state: i ? "PUBLISHED" : "REVIEW",
    })).slice(0, writes.length);
    return route.fulfill({ json: apiEnvelope({ ...base, ...result, revision: writes.length, history }) });
  });
  await page.goto("/knowledge-bases/kb-A");
  const root = page.getByTestId("kb-published-graph");
  await root.locator("summary").click();
  await root.getByRole("button", { name: "全体を表示" }).click();
  if (full) {
    await root.getByTestId("graph-fullscreen").click();
    await expect(root.locator("[data-graph-screen]")).toBeVisible();
  }
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  await listItem(page, "企画部").click();
  await moreAction(page, "訂正と履歴");
  const dialog = page.getByRole("dialog", { name: "訂正と履歴" });
  await dialog.locator("#edit-name").fill("新しい企画部");
  await dialog.locator("#edit-aliases").fill("企画\n担当部門");
  await expect(dialog.getByRole("button", { name: "下書きに保存" })).toBeDisabled();
  await dialog.locator("#alias-source-0").click();
  await page.getByRole("option", { name: /原文 1・2 文字目/ }).click();
  await dialog.locator("#alias-source-1").click();
  await page.getByRole("option", { name: /原文 1・5 文字目/ }).click();
  await dialog.locator("#alias-scope-1").click();
  await page.getByRole("option", { name: "このナレッジベース全体" }).click();
  await dialog.getByRole("button", { name: "下書きに保存" }).click();
  await expectNoPageOverflow(page);
  expect(writes).toHaveLength(0);
  // 全画面では共通ダイアログの代わりに面の中で確認し、終わると長い編集の欄に戻る。
  await (full ? dialog : page.getByRole("alertdialog")).getByRole("button", { name: "キャンセル" }).click();
  const submit = async (name: string) => {
    await dialog.getByRole("button", { name }).click();
    await (full ? dialog.getByRole("button", { name: "実行", exact: true }) : page.getByRole("alertdialog").getByRole("button", { name })).click();
  };
  await submit("下書きに保存");
  await expect(dialog.getByText("下書きを保存しました。")).toBeVisible();
  // 結果は押したボタンの直下に出し、スクロールしなくても見える（#7068）。
  await expect(dialog.getByText("下書きを保存しました。")).toBeInViewport();
  expect(writes).toMatchObject([{ item_id: "n0", build_id: "build-a", expected_revision: 0, expected_publication: "manual",
    edit: { name: "新しい企画部", aliases: ["企画", "担当部門"], alias_proofs: [
      { value: "企画", source_id: "s_" + "f".repeat(64), start: 1, scope: "document" },
      { value: "担当部門", source_id: "s_" + "f".repeat(64), start: 4, scope: "kb" },
    ] } }]);
  // 保存の後に値を変えて戻しても、操作中の欄から結果の位置へ動かさない。
  await dialog.locator("#edit-name").fill("別の名前");
  await expect(dialog.getByText("下書きを保存しました。")).toHaveCount(0);
  await dialog.locator("#edit-name").fill("新しい企画部");
  await expect(dialog.getByText("下書きを保存しました。")).toBeVisible();
  await expect(dialog.locator("#edit-name")).toBeInViewport();
  await submit("下書きを公開");
  // 公開の後は次の操作の案内なので、緑ではない枠で残す（#7068）。
  await expect(dialog.getByRole("status").filter({ hasText: /公開しました。閉じて/ })).toHaveAttribute("data-surface-tint", "info");
  await expect(dialog.getByText(/公開しました。閉じて/)).toBeInViewport();
  await expect(dialog.getByText(/更新者 合成管理者 A/)).toBeVisible();
  await expect(dialog.getByText(/更新者 （削除済みのユーザー）/)).toBeVisible();
  expect(writes[1]).toEqual({ build_id: "build-a", item_id: "n0", expected_revision: 1 });
  await page.keyboard.press("Escape");
  await expect(root.getByRole("tab", { name: "図の一覧" })).toHaveCount(0);
});

test("非表示の関係を訂正一覧から開き直し、競合時に古い訂正を再送しない", async ({ page }) => {
  await setupGraphSearch(page);
  const row = { item_id: "e0", kind: "edge", label: "所属", revision: 1, hidden: true, has_draft: false };
  let writes = 0;
  await page.route("**/graph/governance**", (route) => {
    const req = route.request();
    if (req.url().endsWith("/changes")) return route.fulfill({ json: apiEnvelope({ items: [row], partial: false }) });
    if (req.method() === "GET") return route.fulfill({ json: apiEnvelope({ ...row, build_id: "build-a",
      publication: "automatic", types: [], history: [], published: { aliases: [], name: null, description: null, type_id: null, hidden: true } }) });
    expect(req.postDataJSON()).toMatchObject({ expected_publication: "automatic", edit: { hidden: false } });
    writes++;
    return route.fulfill({ status: 409, json: { data: null, error_messages: ["訂正の競合"], warning_messages: [] } });
  });
  await page.goto("/knowledge-bases/kb-A");
  const root = page.getByTestId("kb-published-graph");
  await root.locator("summary").click();
  await root.getByRole("button", { name: "訂正した項目" }).click();
  const dialog = page.getByRole("dialog", { name: "訂正と履歴" });
  await dialog.getByRole("button", { name: /非表示.*所属/ }).click();
  await expect(dialog.locator("#edit-name")).toHaveCount(0);
  await dialog.getByRole("switch").click();
  await dialog.getByRole("button", { name: "保存して公開" }).click();
  await expect(page.getByRole("alertdialog")).toContainText("この関係を表示する");
  await page.getByRole("alertdialog").getByRole("button", { name: "保存して公開" }).click();
  await dialog.getByRole("button", { name: "再試行" }).click();
  await expect(dialog.getByRole("switch")).toBeChecked();
  expect(writes).toBe(1);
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
  await page.getByRole("button", { name: "チャットで質問" }).click();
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

test("選択した原文だけで回答を生成し、選び直したら回答を消す", { tag: "@responsive" }, async ({ page }) => {
  const { calls, scenario } = await setupGraphSearch(page);
  scenario.sourceName = "合成資料-" + "x".repeat(90) + ".md";
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  const question = "研修計画の担当者は誰ですか";
  await page.locator("#graph-input").fill(question);
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await page.getByRole("button", { name: "回答を作成", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "選んだ原文から回答を作成" });
  const generate = sheet.getByRole("button", { name: "選んだ原文で回答を生成" });
  await expect(generate).toBeDisabled();
  const heading = sheet.locator("summary").filter({ hasText: /合成資料-.*#1.*ナレッジベース A/ });
  await expect(heading).toBeVisible();
  const identifiers = sheet.getByText(/文書 doc-A.*チャンク 01/);
  await expect(identifiers).toBeHidden();
  await heading.press("Enter");
  await expect(identifiers).toBeVisible();
  await expect(sheet.getByRole("checkbox", { name: /合成資料-.*#1.*ナレッジベース A/ })).not.toBeChecked();
  await heading.press("Enter");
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

test("訂正画面で統合先を確認して分離し、裏付けた識別子だけを保存する", { tag: "@responsive" }, async ({ page }) => {
  await setupGraphSearch(page);
  const writes: { edit: { merge_into: string | null; identifier: unknown } }[] = [];
  const source = "s_" + "a".repeat(64);
  const candidate = "n_" + "b".repeat(64);
  await page.route("**/graph/governance**", (route) => {
    if (route.request().method() === "POST") writes.push(route.request().postDataJSON());
    return route.fulfill({ json: apiEnvelope({
      item_id: "n0", kind: "node", build_id: "build-a", revision: writes.length, publication: "automatic",
      draft: null, published: writes.at(-1)?.edit ?? null, history: [], types: [],
      merge_choices: [{ label: "合成部門 B", item_id: candidate, excerpt: "合成の部門に関する原文" }],
      identifier_sources: [{ source_id: source, text: "📌 番号 DIV 021" }],
    }) });
  });
  await page.goto("/knowledge-bases/kb-A");
  const root = page.getByTestId("kb-published-graph");
  await root.locator("summary").click();
  await root.getByRole("button", { name: "全体を表示" }).click();
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  await listItem(page, "企画部").click();
  await moreAction(page, "訂正と履歴");
  const dialog = page.getByRole("dialog", { name: "訂正と履歴" });
  await dialog.getByText("エンティティの統合と識別子").click();
  const save = dialog.getByRole("button", { name: /保存して公開/ });
  const submit = async (summary: string) => {
    await save.click();
    const confirm = page.getByRole("alertdialog");
    await expect(confirm).toContainText(summary);
    await confirm.getByRole("button", { name: /保存して公開/ }).click();
    await expect(confirm).toHaveCount(0);
    await expect(save).toBeDisabled();
  };
  await dialog.locator("#identity-owner").click();
  await page.getByRole("option", { name: /合成部門 B/ }).click();
  // 全画面では共通ダイアログの代わりに図の中で統合先を再確認する。
  await root.evaluate((el) => el.setAttribute("data-graph-screen", ""));
  await save.click();
  await expect(dialog.locator("dl")).toContainText("合成部門 B");
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  expect(writes).toHaveLength(0);
  await root.evaluate((el) => el.removeAttribute("data-graph-screen"));
  await dialog.getByText("エンティティの統合と識別子").click();
  await submit("合成部門 B");
  expect(writes[0].edit.merge_into).toBe(candidate);
  await dialog.locator("#identity-owner").click();
  await page.getByRole("option", { name: /統合しない/ }).click();
  await submit("個別に表示");
  expect(writes[1].edit.merge_into).toBeNull();
  await dialog.getByText("原文で確認した識別子を登録する").click();
  await dialog.locator("#identity-namespace").fill("synthetic.division");
  await dialog.locator("#identity-value").fill("not-in-source");
  await expect(save).toBeDisabled();
  await dialog.locator("#identity-value").fill("");
  await dialog.locator("#identity-value").pressSequentially("DIV 021");
  await expect(dialog.locator("#identity-value")).toHaveValue("DIV 021");
  await expect(save).toBeDisabled();
  await dialog.getByText("強調した識別子がこの対象を一意に示すことを確認しました").click();
  await expectNoPageOverflow(page);
  await submit("DIV 021");
  expect(writes[2].edit.identifier).toEqual({
    namespace: "synthetic.division", value: "DIV 021", start: 5, source_id: source, confirmed: true,
  });
});

test("識別子が一致しても両方の所属先と根拠を残す", { tag: "@responsive" }, async ({ page }) => {
  const { scenario } = await setupGraphSearch(page);
  scenario.identity = true;
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-input").fill("研修計画");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await expect(page.getByTestId("semantic-graph-canvas")).toHaveAttribute("data-graph-nodes", "8");
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  await page.getByRole("button", { name: /同一の対象/ }).click();
  await page.getByRole("tab", { name: /根拠の原文/ }).click();
  await expect(page.getByText(/企画部の担当者 A は/)).toBeVisible();
  await expect(page.getByText(/研修計画は月次報告/)).toBeVisible();
  await expectNoPageOverflow(page);
});

async function setupEdge(page: Page, mode: "references" | "manual" | "automatic" | "entities" | "missing" | "conflict" | "empty" | "self" | "undirected" = "manual") {
  await setupGraphSearch(page);
  const writes: Record<string, unknown>[] = [];
  const proof = "s_" + "a".repeat(64);
  const target = "n_" + "b".repeat(64);
  // 保存の画面では、確認も結果も面の高さを超える長い原文にする。
  const text = "企画部は月次報告の内容を確認してから承認します。".repeat(mode === "manual" || mode === "automatic" ? 80 : 1);
  const publication = mode === "automatic" ? "automatic" : "manual";
  await page.route("**/graph/governance**", (route) => {
    const post = route.request().method() === "POST";
    if (post) {
      writes.push(route.request().postDataJSON());
      if (mode === "conflict") return route.fulfill({ status: 409, json: { data: null, error_messages: ["競合"], warning_messages: [] } });
    }
    return route.fulfill({ json: apiEnvelope({
      item_id: post ? "e1" : "n0", kind: post ? "edge" : "node", build_id: "build-a", revision: writes.length, publication,
      draft: null, published: null, history: [], types: [], entities_only: mode === "entities",
      manual: post, requires_proof: post && writes.at(-1)?.defer_proof === true, source_label: "企画部", target_label: "月次報告", relation_label: "承認",
      reference_suggestions: mode === "references",
      relation_choices: mode === "empty" ? [] : mode === "self" ? [{ label: "企画部", item_id: "n0", excerpt: "" }] : [
        { label: "月次報告", item_id: target, excerpt: "合成データの報告書", allowed_type_ids: mode === "automatic" ? [] : ["approve"] },
        { label: "対象外の組織", item_id: "n_" + "c".repeat(64), excerpt: "ほかの組織", allowed_type_ids: [] },
        { label: "合成部署", item_id: "n_" + "d".repeat(64), excerpt: "合成の部署", allowed_type_ids: null },
      ],
      relation_types: mode === "automatic" ? [] : [{ id: "approve", name: "承認", directed: mode !== "undirected" }, { id: "contains", name: "包含" }],
      identifier_sources: mode === "missing" ? [] : [{ source_id: proof, text }],
    }) });
  });
  await page.goto("/knowledge-bases/kb-A");
  const root = page.getByTestId("kb-published-graph");
  await root.locator("summary").click();
  await root.getByRole("button", { name: "全体を表示" }).click();
  if (mode === "automatic") {
    await root.getByTestId("graph-fullscreen").click();
    await expect(root.locator("[data-graph-screen]")).toBeVisible();
  }
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  await listItem(page, "企画部").click();
  await moreAction(page, "訂正と履歴");
  const dialog = page.getByRole("dialog", { name: "訂正と履歴" });
  const add = dialog.getByRole("button", { name: "関係を追加" });
  const review = dialog.getByRole("button", { name: "追加内容を確認" });
  async function fill() {
    await add.click();
    await expect(review).toBeDisabled();
    await dialog.locator("#edge-target").click();
    await page.getByRole("option", { name: /月次報告/ }).click();
    if (mode === "automatic") await dialog.getByLabel("関係名").fill(" 承認 ");
    else {
      await dialog.locator("#edge-type").click();
      await page.getByRole("option", { name: "承認" }).click();
    }
    await expect(review).toBeDisabled();
    await dialog.locator("#edge-source").click();
    await page.getByRole("option", { name: /企画部は月次報告/ }).click();
  }
  return { root, dialog, add, review, writes, text, fill, target, proof, publication };
}

test("直接参照の候補は起点で絞り、個別の確認後にだけ保存する", { tag: "@responsive" }, async ({ page }) => {
  const { dialog, add, writes, proof, target } = await setupEdge(page, "references");
  const lookups: unknown[] = [];
  await page.route("**/governance/reference-suggestions", (route) => {
    lookups.push(route.request().postDataJSON());
    if (lookups.length === 2) return route.fulfill({ status: 409, json: { data: null, error_messages: ["競合"], warning_messages: [] } });
    if (lookups.length === 3) return route.fulfill({ json: apiEnvelope({ items: [], unresolved: 0, ambiguous: 1, existing: 0 }) });
    const entry = { source: "n0", source_id: proof, target, target_source_id: "s_" + "b".repeat(64),
      target_title: "月次報告", target_text: "報告書は毎月提出します。", quote: "月次報告" };
    return route.fulfill({ json: apiEnvelope({ items: [entry, { ...entry, source: "other", target_title: "別の起点" }],
      unresolved: 1, ambiguous: 0, existing: 0 }) });
  });
  await add.click();
  await dialog.getByRole("button", { name: "原文から参照先を探す" }).click();
  const lookup = dialog.getByRole("button", { name: "候補を表示" });
  await expect(lookup).toBeDisabled();
  await dialog.locator("#reference-proof").click();
  await page.getByRole("option", { name: /企画部は月次報告/ }).click();
  await dialog.locator("#reference-kind").click();
  await page.getByRole("option", { name: "承認" }).click();
  await lookup.click();
  const choose = dialog.getByRole("button", { name: "この参照先で追加内容を確認" });
  await expect(choose).toHaveCount(1);
  await expect(dialog).not.toContainText("別の起点");
  expect(lookups).toEqual([{ build_id: "build-a", source_id: proof, type_id: "approve" }]);
  await expectNoPageOverflow(page);
  await dialog.locator("#reference-kind").click();
  await page.getByRole("option", { name: "包含" }).click();
  await expect(choose).toHaveCount(0);
  await dialog.locator("#reference-kind").click();
  await page.getByRole("option", { name: "承認" }).click();
  await lookup.click();
  await expect(dialog).toContainText("競合");
  await expect(choose).toHaveCount(0);
  await lookup.click();
  await expect(dialog).toContainText("この起点の候補 0 件");
  await expect(dialog).toContainText("複数該当 1 件");
  await expect(choose).toHaveCount(0);
  await lookup.click();
  await expect(choose).toBeVisible();
  await dialog.locator("#reference-proof").click();
  await page.getByRole("option", { name: "始点の原文を選択" }).click();
  await expect(choose).toHaveCount(0);
  await expect(lookup).toBeDisabled();
  await dialog.locator("#reference-proof").click();
  await page.getByRole("option", { name: /企画部は月次報告/ }).click();
  await lookup.click();
  await choose.click();
  await expect(dialog).toContainText("報告書は毎月提出します。");
  await expect(dialog).not.toContainText("合成データの報告書");
  await expect(dialog).toContainText("企画部 → 承認 → 月次報告");
  expect(writes).toEqual([]);
  await dialog.getByRole("button", { name: "下書きに保存" }).click();
  await expect(dialog.getByText(/下書きを保存しました/)).toBeVisible();
  expect(writes).toEqual([{ build_id: "build-a", source: "n0", target, source_id: proof, type_id: "approve",
    expected_publication: "manual", confirmed: true }]);
});

for (const mode of ["manual", "automatic"] as const) {
  test("手動の関係を両端と原文を確かめて保存する " + mode, { tag: "@responsive" }, async ({ page }) => {
    const { dialog, review, writes, fill, text, publication, target, proof } = await setupEdge(page, mode);
    await fill();
    await review.click();
    await expect(dialog).toContainText("企画部 → 承認 → 月次報告");
    await expect(dialog.getByRole("heading", { name: "終点の原文抜粋" })).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "関係の根拠となる原文" })).toBeVisible();
    await expect(dialog).toContainText(text);
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    expect(writes).toEqual([]);
    await review.click();
    await dialog.getByRole("button", { name: mode === "manual" ? "下書きに保存" : "保存して公開" }).click();
    await expect(dialog.getByText(mode === "manual" ? /下書きを保存しました/ : /公開しました/)).toBeInViewport();
    expect(writes).toEqual([{ build_id: "build-a", source: "n0", target, source_id: proof,
      expected_publication: publication, confirmed: true, ...(mode === "manual" ? { type_id: "approve" } : { label: "承認" }) }]);
    await expectNoPageOverflow(page);
  });
}

test("手動の関係は原文がなければ確認に進めない", async ({ page }) => {
  const { add, review, writes } = await setupEdge(page, "missing");
  await add.click();
  await expect(review).toBeDisabled();
  expect(writes).toEqual([]);
});

test("手動の関係はエンティティのみの場合に追加できない", async ({ page }) => {
  const { add, dialog } = await setupEdge(page, "entities");
  await expect(dialog.getByLabel("訂正後の名前")).toBeVisible();
  await expect(add).toHaveCount(0);
});

test("手動の関係は競合後に再送しない", async ({ page }) => {
  const { dialog, fill, review, writes } = await setupEdge(page, "conflict");
  await fill();
  await review.click();
  await dialog.getByRole("button", { name: "下書きに保存" }).click();
  await expect(dialog.getByRole("button", { name: "再試行" })).toBeVisible();
  expect(writes).toHaveLength(1);
});

for (const ai of [false, true]) test((ai ? "AI が提案した関係" : "手動の関係") + "を公開する前に方向と根拠を再確認する", { tag: "@responsive" }, async ({ page }) => {
  await setupGraphSearch(page);
  const row = { item_id: "e0", kind: "edge", label: "承認", revision: 1, hidden: false, has_draft: true };
  const proof = "合成の担当部署が合成文書の申請を承認します。";
  const writes: Record<string, unknown>[] = [];
  await page.route("**/graph/governance**", (route) => {
    const req = route.request();
    if (req.url().endsWith("/changes")) return route.fulfill({ json: apiEnvelope({ items: [row], partial: false }) });
    if (req.method() === "POST") writes.push(req.postDataJSON());
    const edit = { aliases: [], name: null, description: null, type_id: "approve", hidden: false };
    return route.fulfill({ json: apiEnvelope({ ...row, build_id: "build-a", revision: 1 + writes.length, publication: "manual",
      types: [{ id: "approve", name: "承認" }], history: [], published: writes.length ? edit : null, draft: writes.length ? null : edit,
      ai_suggested: ai && !writes.length, manual: !ai, source_label: "合成の担当部署", relation_label: ai ? null : "確認", target_label: "合成の申請",
      identifier_sources: [{ source_id: "s_" + "a".repeat(64), text: proof }],
    }) });
  });
  await page.goto("/knowledge-bases/kb-A");
  const root = page.getByTestId("kb-published-graph");
  await root.locator("summary").click();
  await root.getByRole("button", { name: "訂正した項目" }).click();
  const dialog = page.getByRole("dialog", { name: "訂正と履歴" });
  await dialog.getByRole("button", { name: /承認/ }).click();
  await expect(dialog).toContainText(ai ? "AI が提案した関係の型です" : "手動で追加した関係");
  expect(writes).toHaveLength(0);
  await dialog.getByRole("button", { name: "下書きを公開" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("合成の担当部署 → 承認 → 合成の申請");
  await expect(confirm).not.toContainText("合成の担当部署 → 確認 → 合成の申請");
  await expect(confirm).toContainText(proof);
  await confirm.getByRole("button", { name: "下書きを公開" }).click();
  await expect(dialog.getByText(/公開しました/)).toBeVisible();
  expect(writes).toEqual([{ build_id: "build-a", item_id: "e0", expected_revision: 1 }]);
});

test("手動の関係は終点の変更で種類を解除し、追加できない組み合わせを示す", async ({ page }) => {
  const { dialog, fill, review, writes } = await setupEdge(page);
  await fill();
  await expect(review).toBeEnabled();
  await dialog.locator("#edge-type").click();
  await expect(page.getByRole("option", { name: "承認" })).toBeVisible();
  await expect(page.getByRole("option", { name: "包含" })).toHaveCount(0);
  await page.getByRole("option", { name: "承認" }).click();
  await dialog.locator("#edge-target").click();
  await page.getByRole("option", { name: "対象外の組織" }).click();
  await expect(dialog.getByText(/この始点と終点に合う/)).toBeVisible();
  await expect(dialog.locator("#edge-type")).toBeDisabled();
  await expect(dialog.locator("#edge-label")).toHaveCount(0);
  await expect(review).toBeDisabled();
  await dialog.locator("#edge-target").click();
  await page.getByRole("option", { name: "合成部署" }).click();
  await expect(review).toBeDisabled();
  await dialog.locator("#edge-type").click();
  await expect(page.getByRole("option", { name: "包含" })).toBeVisible();
  expect(writes).toEqual([]);
});

for (const mode of ["empty", "self"] as const) {
  test("手動の関係は有効な終点がない場合に追加の入口を出さない " + mode, async ({ page }) => {
    const { dialog, add } = await setupEdge(page, mode);
    await expect(dialog.getByLabel("訂正後の名前")).toBeVisible();
    await expect(add).toHaveCount(0);
  });
}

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
  await expect(page.getByText("手動で追加した関係", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /関係する対象/ })).toHaveCount(2);
});

test("無向の種類で関係を追加する前に原文と向きのない表示を確認する", async ({ page }) => {
  const { dialog, fill, review, writes } = await setupEdge(page, "undirected");
  await fill();
  await expect(dialog.getByText(/この関係に向きはありません/)).toBeVisible();
  await review.click();
  await expect(dialog).toContainText("企画部 — 承認 — 月次報告 · 無向");
  await expect(dialog).not.toContainText("→");
  expect(writes).toEqual([]);
});

async function roleEditor(page: Page, role: string) {
  await setupGraphSearch(page);
  await mockAuthUser(page, dbUser({ permissions: ["menu.knowledge_bases", "rag.graph." + role], allowed_knowledge_base_ids: ["kb-A"] }));
  const row = { item_id: "n0", label: "合成組織", kind: "node", revision: 1, hidden: false, has_draft: true };
  const writes: { path: string; body: Record<string, unknown> }[] = [];
  const draft = { name: "合成組織 A", aliases: [], description: "新しい説明", type_id: null, hidden: false };
  await page.route("**/graph/governance**", (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path.endsWith("/changes")) return route.fulfill({ json: apiEnvelope({ items: [row], partial: false }) });
    if (req.method() === "POST") writes.push({ path, body: req.postDataJSON() });
    const publish = path.endsWith("/publish");
    return route.fulfill({ json: apiEnvelope({
      ...row, build_id: "build-a", revision: 1 + writes.length, publication: "automatic", history: [], types: [],
      draft: publish ? null : writes[0]?.body.edit ?? draft, published: publish ? draft : null,
    }) });
  });
  await page.goto("/knowledge-bases/kb-A");
  const root = page.getByTestId("kb-published-graph");
  await root.locator("summary").click();
  await root.getByRole("button", { name: "訂正した項目" }).click();
  const dialog = page.getByRole("dialog", { name: "訂正と履歴" });
  await dialog.getByRole("button", { name: /合成組織/ }).click();
  await expect(dialog.getByText("下書き", { exact: true }).or(dialog.getByText(/下書きに保存します|訂正内容を確認できます/)).first()).toBeVisible();
  return { dialog, writes };
}

for (const role of ["edit", "publish"] as const) {
  const name = role === "edit" ? "下書きに保存" : "下書きを公開";
  test(`訂正の「${name}」をオフラインで確定し、閉じてから再接続しても送信しない`, { tag: "@responsive" }, async ({ page }) => {
    const { writes, dialog } = await roleEditor(page, role);
    if (role === "edit") await dialog.locator("#edit-name").fill("合成組織 B");
    await dialog.getByRole("button", { name }).click();
    const confirm = page.getByRole("alertdialog").getByRole("button", { name });
    await expect(confirm).toBeVisible();
    await page.context().setOffline(true);
    try {
      await page.waitForFunction(() => !navigator.onLine);
      await confirm.click();
      await expect(dialog.getByText(/オフラインです/)).toBeVisible();
      expect(writes).toEqual([]);
      await pressEscapeIn(page, dialog);
      await expect(dialog).toHaveCount(0);
    } finally {
      await page.context().setOffline(false);
    }
    await page.waitForFunction(() => navigator.onLine);
    await expect(page.getByTestId("kb-published-graph")).toBeVisible();
    expect(writes).toEqual([]);
  });
}

test("編集担当者の訂正は自動公開の設定でも下書きと伝え、公開を要求しない", { tag: "@responsive" }, async ({ page }) => {
  const { writes, dialog } = await roleEditor(page, "edit");
  await expect(dialog.getByRole("button", { name: "下書きを公開" })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "保存して公開" })).toHaveCount(0);
  await dialog.locator("#edit-name").fill("合成組織 B");
  await dialog.getByRole("button", { name: "下書きに保存" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "下書きに保存" }).click();
  await expect(dialog.getByText("下書きを保存しました。")).toBeVisible();
  expect(writes).toMatchObject([{ path: "/api/knowledge-bases/kb-A/graph/governance",
    body: { expected_publication: "automatic", expected_revision: 1, edit: { name: "合成組織 B" } } }]);
});

test("公開担当者の訂正確認は読み取り専用で、下書きだけを公開できる", { tag: "@responsive" }, async ({ page }) => {
  const { writes, dialog } = await roleEditor(page, "publish");
  await expect(dialog.getByRole("textbox")).toHaveCount(0);
  await expect(dialog.getByText("新しい説明")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "保存して公開" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "下書きを公開" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "下書きを公開" }).click();
  await expect(dialog.getByText(/公開しました/)).toBeVisible();
  expect(writes).toEqual([{ path: "/api/knowledge-bases/kb-A/graph/governance/publish",
    body: { build_id: "build-a", item_id: "n0", expected_revision: 1 } }]);
});

async function setupAliasSearch(page: Page) {
  const { calls } = await setupGraphSearch(page);
  const docs = { items: [{ id: "doc-a", name: "合成の文書 A" }], partial: false };
  const reads: string[] = [];
  await page.route("**/graph/alias-documents**", (route) => {
    reads.push(route.request().url());
    return route.fulfill({ json: apiEnvelope(docs) });
  });
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await openConditions(page);
  const toggle = page.getByRole("button", { name: "文書内の別名を使う" });
  await expect(page.locator("#graph-input")).toBeVisible();
  await expect(toggle).toHaveCount(0);
  await page.locator("#graph-kb").click();
  await page.getByRole("option", { name: "ナレッジベース A" }).click();
  await toggle.click();
  await page.locator("#graph-alias-doc").click();
  await page.getByRole("option", { name: /合成の文書 A/ }).click();
  return { calls, reads, docs, toggle };
}

test("文書内の別名は選んだ KB でだけ使い、文書が見えなくなれば検索を止める", { tag: "@responsive" }, async ({ page }) => {
  const { calls, reads, docs, toggle } = await setupAliasSearch(page);
  expect(reads[0]).toContain("/api/graph/alias-documents?profile_id=p-A&kb_id=kb-A");
  await page.locator("#graph-input").fill("担当部門");
  const search = page.getByRole("button", { name: "検索", exact: true });
  await search.click();
  await expect.poll(() => calls.at(-1)?.body).toMatchObject({ alias_document_id: "doc-a", kb_ids: ["kb-A"] });
  await expect(page.getByTestId("semantic-graph-canvas")).toBeVisible();
  docs.items = [{ id: "doc-b", name: "合成の文書 B" }];
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByText(/別名を参照できません/)).toBeVisible();
  await expect(search).toBeDisabled();
  await expect(page.getByTestId("semantic-graph-canvas")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "文書の指定を解除" })).toBeVisible();
  await page.locator("#graph-alias-doc").click();
  await page.getByRole("option", { name: /合成の文書 B/ }).click();
  await expect(search).toBeEnabled();
  await toggle.click();
  await search.click();
  await expect.poll(() => calls.length).toBe(2);
  expect(calls.at(-1)?.body).not.toHaveProperty("alias_document_id");
});

test("KB では選んだ文書の別名を検索し、全体表示に引き継がない", { tag: "@responsive" }, async ({ page }) => {
  const { calls } = await setupGraphSearch(page);
  await page.route("**/api/knowledge-bases/kb-A/graph/alias-documents", (route) => route.fulfill({
    json: apiEnvelope({ items: [{ id: "doc-b", name: "合成の文書 B" }], partial: true }),
  }));
  await page.goto("/knowledge-bases/kb-A");
  const root = page.getByTestId("kb-published-graph");
  await root.locator("summary").click();
  await root.getByRole("button", { name: "文書内の別名を使う" }).click();
  await expect(root.getByText(/文書の一部を表示しています/)).toBeVisible();
  await root.locator("#graph-alias-doc").click();
  await page.getByRole("option", { name: /合成の文書 B/ }).click();
  await root.locator("#graph-input").fill("担当部門");
  await root.getByRole("button", { name: "検索", exact: true }).click();
  await expect.poll(() => calls.at(-1)?.body).toMatchObject({ alias_document_id: "doc-b" });
  await root.getByRole("button", { name: "全体を表示", exact: true }).click();
  await expect.poll(() => calls.at(-1)?.body).toMatchObject({ mode: "browse" });
  expect(calls.at(-1)?.body).not.toHaveProperty("alias_document_id");
});

test("旧版の根拠のない別名は残せるが、改名や重複は再確認が必要", async ({ page }) => {
  await setupGraphSearch(page);
  const row = { item_id: "n0", kind: "node", label: "組織", revision: 1, hidden: false, has_draft: false };
  await page.route("**/graph/governance**", (route) => {
    if (route.request().url().endsWith("/changes")) return route.fulfill({ json: apiEnvelope({ items: [row], partial: false }) });
    return route.fulfill({ json: apiEnvelope({ ...row, build_id: "build-a", publication: "manual", draft: null,
      published: { aliases: ["旧別名"], name: null, description: null, type_id: null, hidden: false },
      types: [], history: [], identifier_sources: [],
    }) });
  });
  await page.goto("/knowledge-bases/kb-A");
  const root = page.getByTestId("kb-published-graph");
  await root.locator("summary").click();
  await root.getByRole("button", { name: "訂正した項目" }).click();
  const dialog = page.getByRole("dialog", { name: "訂正と履歴" });
  await dialog.getByRole("button", { name: /組織/ }).click();
  await expect(dialog.getByText(/根拠が未設定/)).toBeVisible();
  await dialog.locator("#edit-name").fill("新しい名前");
  const save = dialog.getByRole("button", { name: "下書きに保存" });
  await expect(save).toBeEnabled();
  await dialog.locator("#edit-aliases").fill("旧別名\n旧別名");
  await expect(dialog.getByText(/重複しないように/)).toBeVisible();
  await expect(save).toBeDisabled();
  await dialog.locator("#edit-aliases").fill("新別名");
  await expect(dialog.getByText(/原文にこの別名が見つかりません/)).toBeVisible();
  await expect(save).toBeDisabled();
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
  await expect(page.getByRole("button", { name: /^開催予定/ })).toBeVisible();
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
  await expect(details.getByRole("tab")).toHaveText([/^概要/, /^関係/, /^根拠の原文/]);
  const layout = () => inspectorLayout(details);
  await expect.poll(async () => (await layout()).insets).toEqual([1, 1, 1, 1]);
  if (!isMobile) expect((await layout()).gap).toBeCloseTo(1, 1);
  // 操作は、どのタブでも下に見える。
  for (const name of [/^関係/, /^根拠の原文/, /^概要/]) {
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

test("公開済みの説明を表示する際に新しい検索を行わない", { tag: "@responsive" }, async ({ page }) => {
  const { calls, scenario } = await setupGraphSearch(page);
  scenario.description = true;
  scenario.sourceName = "合成資料-" + "x".repeat(90) + ".md";
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.getByRole("button", { name: "全体を表示", exact: true }).click();
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  await listItem(page, "企画部").click();
  await expect(page.getByText("公開済みの説明（原文から引用）")).toBeVisible();
  await expect(page.locator("summary").filter({ hasText: /合成資料-.*#1.*ナレッジベース A/ })).toBeVisible();
  const original = "企画部の担当者 A は研修計画を作成し、申請書を提出します。";
  const quote = Array.from(original).slice(0, 17).join("");
  await expect(page.getByText(quote, { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: /根拠の原文/ }).click();
  const title = page.locator("article summary").filter({ hasText: /合成資料-.*#1.*ナレッジベース A/ });
  await expect(title).toBeVisible();
  const ids = page.getByText(/文書 doc-A.*チャンク 01/);
  await expect(ids).toBeHidden();
  await title.press("Enter");
  await expect(ids).toBeVisible();
  await title.press("Enter");
  await expect(ids).toBeHidden();
  await expect(page.locator("article mark")).toHaveText(quote);
  await expect(page.locator("article mark").locator("..")).toHaveText(original);
  expect(calls).toHaveLength(1);
  await expectNoPageOverflow(page);
});

async function openGraphEvidence(page: Page) {
  await setupGraphSearch(page);
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-input").fill("研修計画の担当者は誰ですか");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  await listItem(page, "企画部").click();
  await page.getByRole("tab", { name: /根拠の原文/ }).click();
  return page.getByRole("button", { name: "原文の参照先を確認" });
}

const preview = {
  sources: [
    { index: 0, file_name: "合成資料 A", section_path: "第 1 節", text: "手続は第 2 節を参照します。" },
    { index: 1, file_name: "合成資料 A", section_path: "第 2 節", text: "提出方法は別紙を参照します。" },
    { index: 2, file_name: "合成資料 B", section_path: "別紙", text: "申請書は担当者に提出します。" },
  ],
  edges: [{ source: 0, target: 1, label: "第 2 節" }, { source: 1, target: 2, label: "別紙" }],
  unresolved: [{ source: 1, label: "付録" }], truncated: true,
};

test("原文で指定した参照を 2 段だけ開き、再確認で権限を失うと消す", { tag: "@responsive" }, async ({ page }) => {
  const open = await openGraphEvidence(page);
  const calls: unknown[] = [];
  await page.route("**/api/graph/references", (route) => {
    calls.push(route.request().postDataJSON());
    return calls.length === 1 ? route.fulfill({ json: apiEnvelope(preview) })
      : route.fulfill({ status: 404, json: { data: null, error_messages: ["対象がありません。"] } });
  });
  await expect(open).toBeVisible();
  expect(calls).toHaveLength(0);
  await open.focus();
  await page.keyboard.press("Enter");
  const second = page.getByText(/原文 2 の「別紙」/);
  await expect(second).toBeVisible();
  expect(calls).toEqual([{ profile_id: "p-A", kb_id: "kb-A", source_id: "s_" + "1".repeat(64) }]);
  await second.click();
  await expect(page.getByText("申請書は担当者に提出します。")).toBeVisible();
  await expect(page.getByText(/「付録」の参照先を確認できませんでした/)).toBeVisible();
  await expect(page.getByText("参照経路の一部を確認できませんでした。")).toBeVisible();
  await expectNoPageOverflow(page);
  await page.getByRole("button", { name: "参照先を閉じる" }).click();
  await expect(second).toHaveCount(0);
  await open.click();
  await expect(page.getByText(/原文の版や閲覧範囲/)).toBeVisible();
  await expect(page.getByText(/企画部の担当者 A は/)).toHaveCount(0);
  await expect(page.getByTestId("semantic-graph-canvas")).toHaveCount(0);
});

test("原文の参照がない場合と取得失敗を区別し、閉じた後の古い応答を捨てる", { tag: "@responsive" }, async ({ page }) => {
  const open = await openGraphEvidence(page);
  let calls = 0;
  let resume!: () => void;
  const paused = new Promise<void>((resolve) => { resume = resolve; });
  await page.route("**/api/graph/references", async (route) => {
    calls++;
    if (calls === 1) {
      await paused;
      return route.fulfill({ json: apiEnvelope(preview) });
    }
    if (calls === 2) return route.fulfill({ status: 500, json: { data: null, error_messages: [] } });
    return route.fulfill({ json: apiEnvelope({ sources: [preview.sources[0]], edges: [], unresolved: [], truncated: false }) });
  });
  await open.click();
  await expect.poll(() => calls).toBe(1);
  const close = page.getByRole("button", { name: "参照先を閉じる" });
  await close.click();
  await open.click();
  await expect(page.getByText(/参照先を取得できませんでした/)).toBeVisible();
  await close.click();
  await open.click();
  await expect(page.getByText(/この原文に明記された参照先はありません/)).toBeVisible();
  resume();
  await page.getByRole("tab", { name: "概要", exact: true }).click();
  await page.getByRole("tab", { name: /根拠の原文/ }).click();
  await expect(open).toBeVisible();
  await expect(page.getByText(/原文 2 の「別紙」/)).toHaveCount(0);
  expect(calls).toBe(3);
});

test("原文の失効後に遅れて届いた検索結果を破棄し、次の検索だけを表示する", async ({ page }) => {
  const open = await openGraphEvidence(page);
  let resume!: () => void;
  const paused = new Promise<void>((resolve) => { resume = resolve; });
  await page.route("**/api/graph/references", (route) =>
    route.fulfill({ status: 404, json: { data: null, error_messages: ["対象がありません。"] } }));
  await page.route("**/api/graph/search", async (route) => {
    await paused;
    await route.fallback();
  }, { times: 1 });
  const search = page.getByRole("button", { name: "検索", exact: true });
  const sheet = await page.getByRole("dialog").isVisible();
  if (sheet) await page.keyboard.press("Escape");
  const sent = page.waitForRequest("**/api/graph/search");
  await search.click();
  await sent;
  if (sheet) {
    await listItem(page, "企画部").click();
    await page.getByRole("tab", { name: /根拠の原文/ }).click();
  }
  await open.click();
  const expired = page.getByText(/原文の版や閲覧範囲/);
  await expect(expired).toBeVisible();
  const late = page.waitForResponse("**/api/graph/search");
  resume();
  await (await late).finished();
  await expect(search).toBeEnabled();
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await expect(expired).toBeVisible();
  const list = page.getByRole("tab", { name: "図の一覧", exact: true });
  await expect(list).toHaveCount(0);
  await search.click();
  await expect(list).toBeVisible();
  await expect(expired).toHaveCount(0);
});

test("確認状態で対象の関係と両端を残し、照合済みの適用条件を表示する", { tag: "@responsive" }, async ({ page }) => {
  const { scenario } = await setupGraphSearch(page);
  scenario.assessed = true;
  scenario.sourceName = "条件の合成資料.md";
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.getByRole("button", { name: "全体を表示" }).click();
  await page.getByRole("button", { name: /出典と関係で絞り込む/ }).click();
  await page.locator("#graph-review-status").click();
  await page.getByRole("option", { name: "人が確認済み" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("semantic-graph-canvas")).toHaveAttribute("data-graph-nodes", "2");
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  const list = page.getByTestId("graph-list");
  await expect(list.getByRole("button")).toHaveCount(3);
  await list.getByRole("button", { name: /人が確認済み/ }).click();
  await expect(page.getByText("適用条件（原文）", { exact: true })).toBeVisible();
  await expect(page.getByText("対象期間内のみ", { exact: true })).toBeVisible();
  await expect(page.locator("summary").filter({ hasText: /条件の合成資料.md.*#1/ })).toBeVisible();
  await expectNoPageOverflow(page);
});

test("条件の原文を絞り込んでも関係の確認状態を保ち、解除すると引用を戻す", { tag: "@responsive" }, async ({ page, isMobile }) => {
  const { scenario } = await setupGraphSearch(page);
  scenario.otherCondition = true;
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.getByRole("button", { name: "全体を表示" }).click();
  const filters = page.getByRole("button", { name: /出典と関係で絞り込む/ });
  await filters.click();
  await page.locator("#graph-source-chunk").click();
  await page.getByRole("option", { name: /原文 1.*ナレッジベース A/ }).click();
  await page.locator("#graph-review-status").click();
  await page.getByRole("option", { name: "人が確認済み" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  const list = page.getByTestId("graph-list");
  await expect(list.getByRole("button")).toHaveCount(3);
  const ready = page.waitForEvent("download");
  await exportAs(page.getByRole("button", { name: "出力", exact: true }), "JSON");
  const output = JSON.parse(await readFile(await (await ready).path(), "utf8"));
  expect(output.evidence.map((e: { chunk_id: string }) => e.chunk_id)).toEqual(["01"]);
  expect(JSON.stringify(output)).not.toContain("対象期間内のみ");
  const relation = list.getByRole("button", { name: /人が確認済み/ });
  await relation.click();
  await expect(page.getByText("適用条件の原文は絞り込みの対象外です。")).toBeVisible();
  await page.getByRole("tab", { name: /根拠の原文/ }).click();
  await expect(page.locator("body")).not.toContainText("対象期間内のみ");
  if (isMobile) await page.keyboard.press("Escape");
  await filters.click();
  await page.getByRole("button", { name: "出典と関係の絞り込みを解除" }).click();
  await page.keyboard.press("Escape");
  await relation.click();
  await expect(page.getByText("対象期間内のみ", { exact: true })).toBeVisible();
});

test("条件の原文が取得できない関係を確認済みや絞り込み対象外として扱わない", { tag: "@responsive" }, async ({ page }) => {
  const { scenario } = await setupGraphSearch(page);
  scenario.otherCondition = true;
  scenario.missingCondition = true;
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.getByRole("button", { name: "全体を表示" }).click();
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  const list = page.getByTestId("graph-list");
  await list.getByRole("button", { name: /→ 所属 →/ }).click();
  await expect(page.getByText(/関係の確認状況 · 記録なし・照合不可/)).toBeVisible();
  await expect(page.locator("body")).not.toContainText("人が確認済み");
  await expect(page.locator("body")).not.toContainText("対象期間内のみ");
  await expect(page.getByText("適用条件の原文は絞り込みの対象外です。")).toHaveCount(0);
});

async function openAssessment(page: Page, context: string | null = "b".repeat(64)) {
  await setupGraphSearch(page);
  const row = { item_id: "e0", kind: "edge", label: "承認", revision: 1, hidden: false, has_draft: true };
  const proof = "📕申請がある場合は承認します。";
  const writes: Record<string, unknown>[] = [];
  await page.route("**/graph/governance**", (route) => {
    const req = route.request();
    if (req.url().endsWith("/changes")) return route.fulfill({ json: apiEnvelope({ items: [row], partial: false }) });
    if (req.method() === "POST") writes.push(req.postDataJSON());
    const edit = { aliases: [], name: null, description: null, type_id: "approve", hidden: false };
    return route.fulfill({ json: apiEnvelope({ ...row, build_id: "build-a", revision: 1 + writes.length, publication: "manual", assessment_context: context,
      types: [{ id: "approve", name: "承認" }], published: null, draft: writes.at(-1)?.edit ?? edit,
      history: [null, { status: "verified", condition: { source_id: "s_" + "a".repeat(64), value: "失効した条件", start: 1 } },
        { status: "unverified", condition: null }, { status: "verified", condition: { source_id: "s_" + "a".repeat(64), value: "申請がある場合", start: 1 } },
      ].map((assessment, i) => ({ revision: i + 1, state: "PUBLISHED", actor_display_name: "合成担当者",
        created_at: "2026-06-15T00:00:00Z", edit: { ...edit, assessment } })),
      manual: true, source_label: "合成の担当部署", relation_label: "承認", target_label: "合成の申請",
      identifier_sources: [{ source_id: "s_" + "a".repeat(64), text: proof }],
    }) });
  });
  await page.goto("/knowledge-bases/kb-A");
  const root = page.getByTestId("kb-published-graph");
  await root.locator("summary").click();
  await root.getByRole("button", { name: "訂正した項目" }).click();
  const dialog = page.getByRole("dialog", { name: "訂正と履歴" });
  await dialog.getByRole("button", { name: /承認/ }).click();
  await expect(dialog.getByText(/訂正時の確認状況.*記録なし・照合不可/)).toHaveCount(2);
  await expect(dialog.getByText(/訂正時の確認状況.*人が確認済み/)).toContainText("申請がある場合");
  await expect(dialog.getByText(/訂正時の確認状況.*未確認/)).toHaveCount(1);
  await expect(dialog).not.toContainText("失効した条件");
  if (!context) return { dialog, writes };
  const area = dialog.locator("#review-original");
  await area.focus();
  await area.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 9));
  await dialog.getByRole("button", { name: "選択した箇所を適用条件にする" }).click();
  return { dialog, writes };
}

test("条件を原文から選んで明示的に確認し、再訂正で古い確認を引き継がない", { tag: "@responsive" }, async ({ page }) => {
  const { dialog, writes } = await openAssessment(page);
  const save = dialog.getByRole("button", { name: "下書きに保存" });
  await expect(save).toBeDisabled();
  await dialog.locator("#review-decision").click();
  await page.getByRole("option", { name: "人が確認済み" }).click();
  await save.click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("適用条件（原文 1）　申請がある場合");
  await confirm.getByRole("button", { name: "下書きに保存" }).click();
  await expect(save).toBeDisabled();
  expect(writes[0]).toMatchObject({ assess: true, assessment_context: "b".repeat(64), edit: { assessment: { status: "verified", condition: { start: 1, value: "申請がある場合" } } } });
  await dialog.locator("#edit-description").fill("説明を更新");
  await expect(save).toBeDisabled();
  await dialog.locator("#review-decision").click();
  await page.getByRole("option", { name: "確認状況と条件を記録しない" }).click();
  await save.click();
  await confirm.getByRole("button", { name: "下書きに保存" }).click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1]).not.toHaveProperty("assess");
  expect(writes[1].edit).not.toHaveProperty("assessment");
  await expectNoPageOverflow(page);
});

test("関係の照合情報がないときは新たな確認を禁止する", async ({ page }) => {
  const { dialog, writes } = await openAssessment(page, null);
  await expect(dialog.getByText(/確認に必要な情報を取得できません/)).toBeVisible();
  await expect(dialog.locator("#review-decision")).toHaveCount(0);
  expect(writes).toHaveLength(0);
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

test("Select AI の対象と操作は今の範囲で使えるときだけ案内する", { tag: "@responsive" }, async ({ page }) => {
  const { scenario, calls } = await setupGraphSearch(page);
  const name = "合成の長い名前".repeat(15);
  Object.assign(scenario.kbs[0], { select_ai: true, name });
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  const kb = page.locator("#graph-kb");
  const choose = page.getByText("Select AI を使うには、対応するナレッジベースを 1 つ選びます。");
  const ready = page.getByText("Select AI for Property Graphs は「詳細条件」の検索方法で選べます。");
  await expect(choose).toBeVisible();
  await kb.press("Enter");
  const enabled = page.getByRole("option").filter({ hasText: "Select AI 対応" });
  await expect(enabled).toHaveCount(1);
  await expect(enabled).toContainText(name);
  await expect(page.getByRole("option", { name: "ナレッジベース B" })).not.toContainText("Select AI");
  await kb.press("Home");
  await kb.press("ArrowDown");
  await kb.press("Enter");
  await expect(ready).toBeVisible();
  await expect(choose).toHaveCount(0);
  await openConditions(page);
  await expect(page.locator("#graph-strategy")).toContainText("キーワード");
  await page.locator("#graph-strategy").click();
  await expect(page.getByRole("option", { name: "Select AI", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  await kb.click();
  await page.getByRole("option", { name: "ナレッジベース B" }).click();
  await expect(ready).toHaveCount(0);
  await expect(choose).toHaveCount(0);
  expect(calls).toEqual([]);
});

test("Select AI に対応する対象がなければ案内しない", async ({ page }) => {
  await setupGraphSearch(page);
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await expect(page.locator("#graph-input")).toBeVisible();
  await page.locator("#graph-kb").click();
  // 検索画面とポータルの選択肢を確認する。
  const main = page.getByRole("main");
  await expect(main.locator("#graph-input")).toBeVisible();
  await expect(main.getByText(/Select AI/)).toHaveCount(0);
  await expect(page.getByRole("option", { name: "ナレッジベース B" })).toBeVisible();
  await expect(page.getByRole("option").filter({ hasText: /Select AI/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await openConditions(page);
  await page.locator("#graph-strategy").click();
  await expect(page.getByRole("option", { name: "キーワード", exact: true })).toBeVisible();
  await expect(page.getByRole("option", { name: /自動/ })).toHaveCount(0);
  await expect(page.getByRole("option").filter({ hasText: /Select AI/ })).toHaveCount(0);
});

test("訂正履歴の 51 件目と先頭を移動しても編集中の値は変えず、版が変われば伏せる", { tag: "@responsive" }, async ({ page }) => {
  await setupGraphSearch(page);
  const offsets: number[] = [];
  let changed = false;
  let updated = false;
  await page.route("**/graph/governance?item_id=**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    expect(route.request().method()).toBe("GET");
    const offset = Number(params.get("offset"));
    if (params.has("offset")) expect(params.get("expected_revision")).toBe("51");
    if (params.has("offset")) offsets.push(offset);
    if (changed && !params.has("offset")) updated = true;
    const history = Array.from({ length: Math.min(50, 51 - offset) }, (_, i) => ({
      revision: (updated ? 52 : 51) - offset - i, state: "PUBLISHED", created_at: "2026-06-15T00:00:00Z",
      actor_display_name: "合成の編集者", edit: { aliases: [], name: "合成の変更 #" + ((updated ? 52 : 51) - offset - i) },
    }));
    return route.fulfill({ json: apiEnvelope({
      item_id: "n0", kind: "node", build_id: changed && !updated ? "build-b" : "build-a", revision: updated ? 52 : 51,
      publication: "manual", types: [], history_total: updated ? 52 : 51, history, draft: null, published: null,
    }) });
  });
  await page.goto("/knowledge-bases/kb-A");
  const root = page.getByTestId("kb-published-graph");
  await root.locator("summary").click();
  await root.getByRole("button", { name: "全体を表示" }).click();
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  await listItem(page, "企画部").click();
  await moreAction(page, "訂正と履歴");
  const dialog = page.getByRole("dialog", { name: "訂正と履歴" });
  await dialog.locator("#edit-name").fill("編集中の名称");
  await expect(dialog.getByText("合成の変更 #51", { exact: true })).toBeVisible();
  const next = dialog.getByRole("button", { name: "次へ", exact: true });
  await next.click();
  await expect(dialog.getByText("合成の変更 #1", { exact: true })).toBeVisible();
  await expect(dialog.getByText("合成の変更 #51", { exact: true })).toHaveCount(0);
  await expect(next).toBeDisabled();
  await expectNoPageOverflow(page);
  await dialog.getByRole("button", { name: "前へ", exact: true }).click();
  await expect(dialog.getByText("合成の変更 #51", { exact: true })).toBeVisible();
  await expect(dialog.locator("#edit-name")).toHaveValue("編集中の名称");
  changed = true;
  await next.click();
  await expect(dialog.getByText("合成の編集者", { exact: false })).toHaveCount(0);
  await expect(dialog.locator("#edit-name")).toHaveCount(0);
  await dialog.getByRole("button", { name: "再試行" }).click();
  await expect(dialog.getByText("合成の変更 #52", { exact: true })).toBeVisible();
  expect(offsets).toEqual([50, 0, 50]);
});

test("一覧の補足と回答の原文はポインターを重ねても読み取れる", async ({ page }) => {
  const { scenario } = await setupGraphSearch(page);
  scenario.sourceName = "合成資料.md";
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.getByRole("button", { name: "全体を表示" }).click();
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  const checkContrast = async () => {
    const report = await new AxeBuilder({ page }).withRules(["color-contrast"]).analyze();
    expect(report.violations.flatMap((rule) => rule.nodes)).toEqual([]);
  };
  await listItem(page, "企画部").hover();
  await checkContrast();
  await page.getByRole("button", { name: "回答を作成", exact: true }).click();
  const source = page.getByRole("dialog", { name: "選んだ原文から回答を作成" }).locator("summary").first();
  await source.press("Enter");
  await source.hover();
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

async function startCandidates(page: Page, single = false, shared?: "ranges" | "ambiguous" | "partial") {
  const { scenario } = await setupGraphSearch(page);
  Object.assign(scenario.kbs[0], { select_ai: true });
  if (single) scenario.kbs = scenario.kbs.slice(0, 1);
  const calls: Record<string, unknown>[] = [];
  const state = { token: "synthetic-start-token", fail: false, expired: false, truncated: false, pause: Promise.resolve() };
  const nodes = ["研修計画", "研修計画", "担当者 A"].map((label, i) => ({
    id: "n_" + String(i).repeat(64), label, kb_id: "kb-A", kb_name: "ナレッジベース A", build_id: "build-a",
    type_id: null, type_name: i === 2 ? "担当者" : "資料", color_role: i === 2 ? "primary" : "group",
    ranks: { keyword: i + 1 }, evidence_ids: ["s_" + String(i).repeat(64)],
  }));
  const ids = nodes.slice(0, 2).map((n) => n.id);
  const evidence = nodes.map((n, i) => ({
    id: n.evidence_ids[0], kb_id: n.kb_id, build_id: n.build_id, document_id: "doc-" + i,
    chunk_set_id: "v" + i, chunk_id: "c" + i, element_ids: [String(i)],
    text: ["春の研修計画は企画部が作成します。", "秋の研修計画は担当者 A が作成します。", "担当者 A は企画部に所属します。"][i],
  }));
  const source = evidence[0];
  if (shared) {
    source.text = "🌸春の起点。秋の起点。";
    nodes[1].evidence_ids = [source.id];
    evidence.splice(1, 1);
  }
  await page.route("**/graph/alias-documents**", (r) => r.fulfill({ json: apiEnvelope({
    items: [{ id: "doc-a", name: "合成の文書 A" }], partial: false,
  }) }));
  await page.route("**/api/graph/search", async (route) => {
    const body = route.request().postDataJSON();
    calls.push(body);
    await state.pause;
    if (state.fail) return route.fulfill({ status: 503, json: { data: null, error_messages: ["一時的なエラーです。"], warning_messages: [] } });
    const complete = !!body.select_ai_start_id && !state.expired;
    return route.fulfill({ json: apiEnvelope({
      nodes, evidence, edges: nodes.slice(0, 2).map((n, i) => ({
        ...n, id: "e" + i, source: n.id, target: nodes[2].id, type_name: "担当",
      })), paths: [], partial: shared === "partial", truncated: state.truncated,
      ...(shared && {
        description_ranges: {
          [ids[0]]: { source_id: source.id, start: 1, end: shared === "ambiguous" ? 100 : 5 },
          [ids[1]]: { source_id: source.id, start: 6, end: 10 },
        },
        assessments: { e0: { status: "verified", condition: null }, e1: { status: "unverified", condition: null } },
      }),
      source_labels: Object.fromEntries(evidence.map((ref, i) => [ref.id, { file_name: "資料 " + (i + 1) + ".md", chunk_index: 0 }])),
      strategy: complete ? "select_ai" : "keyword", fallback_reason: complete ? null : state.expired ? "start_invalid" : "start",
      ...(!body.select_ai_start_id && { select_ai_start_ids: ids, select_ai_start_token: state.token }),
    }) });
  });
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  if (!single) {
    await page.locator("#graph-kb").click();
    await page.getByRole("option", { name: /ナレッジベース A/ }).click();
    await openConditions(page);
    await page.getByRole("button", { name: "文書内の別名を使う" }).click();
    await page.locator("#graph-alias-doc").click();
    await page.getByRole("option", { name: /合成の文書 A/ }).click();
  }
  const question = page.locator("#graph-input");
  await question.fill("研修計画の担当者は誰ですか");
  async function submit() {
    await openConditions(page);
    await page.locator("#graph-strategy").click();
    await page.getByRole("option", { name: "Select AI", exact: true }).click();
    await page.getByRole("button", { name: "検索", exact: true }).click();
  }
  return { calls, state, submit, question, ids, open: page.getByRole("button", { name: /起点を選ぶ/ }),
    sheet: page.getByRole("dialog", { name: "Select AI の起点を選ぶ" }),
    run: page.getByRole("button", { name: "この起点で Select AI を実行" }) };
}

test("Select AI の起点を選ぶ前に原文と出典を比較しても自動送信しない", { tag: "@responsive" }, async ({ page }) => {
  const { calls, submit, open, sheet, run } = await startCandidates(page, true);
  await submit();
  await open.click();
  const compare = sheet.locator("summary").filter({ hasText: "原文を見比べる" });
  await expect(sheet.getByText(/春の研修計画/)).toHaveCount(0);
  await compare.press("Enter");
  await expect(sheet.getByText(/質問に条件を追加/)).toBeVisible();
  const rows = sheet.getByRole("article");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText(/1 · 研修計画.*資料 1\.md.*春の研修計画/);
  await expect(rows.nth(1)).toContainText(/2 · 研修計画.*資料 2\.md.*秋の研修計画/);
  await expect(sheet.getByText(/企画部に所属します/)).toHaveCount(0);
  await expect(sheet.getByRole("radio", { checked: true })).toHaveCount(0);
  await expect(run).toBeDisabled();
  await expectNoPageOverflow(page);
  const second = sheet.getByRole("radio").nth(1);
  await second.check();
  await compare.click();
  await expect(second).toBeChecked();
  await expect(rows).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  expect(calls).toHaveLength(1);
});

test("Select AI の起点は原文を見比べ、同じ質問と文書で明示的に実行する", { tag: "@responsive" }, async ({ page }) => {
  const { calls, state, submit, open, sheet, run, ids } = await startCandidates(page);
  await submit();
  await open.click();
  await expect(run).toBeDisabled();
  await expect(sheet.getByRole("radio")).toHaveCount(2);
  await expect(sheet.getByRole("radio", { checked: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  await open.press("Enter");
  const first = sheet.getByRole("radio", { name: "1 · 研修計画" });
  await first.check();
  await expect(sheet.getByText(/春の研修計画/)).toBeVisible();
  await first.press("ArrowDown");
  await expect(sheet.getByText(/秋の研修計画/)).toBeVisible();
  await expect(sheet.getByText(/春の研修計画/)).toHaveCount(0);
  expect(calls).toHaveLength(1);
  await expectNoPageOverflow(page);
  expect(calls[0]).toMatchObject({ profile_id: "p-A", kb_ids: ["kb-A"], alias_document_id: "doc-a",
    mode: "question", strategy: "select_ai", question: "研修計画の担当者は誰ですか" });
  expect(calls[0]).not.toHaveProperty("select_ai_start_token");
  await run.click();
  await expect.poll(() => calls.length).toBe(2);
  expect(calls[1]).toEqual({ ...calls[0], select_ai_start_id: ids[1], select_ai_start_token: state.token });
  await expect(page.getByRole("region", { name: "Graph 検索", exact: true }).getByText(/検索方法：Select AI/)).toBeVisible();
  await expect(open).toHaveCount(0);
  expect(page.url()).not.toContain(state.token);
});

test("検索結果の案内は間隔を空けた 1 つの枠にまとめ、検索中は前の結果の案内を残さない（#7059）", { tag: "@responsive" }, async ({ page }) => {
  const { calls, state, submit, open, sheet, run } = await startCandidates(page, true, "partial");
  state.truncated = true;
  await submit();
  const card = page.locator('[role="tablist"][aria-label="エンティティと関係"]').locator("xpath=ancestor::*[@aria-busy][1]");
  const frames = card.locator(":scope > [data-surface-tint]");
  await expect(open).toBeVisible();
  // 起点・一部だけの範囲・件数の上限の 3 件が同じ枠に入る。
  await expect(frames).toHaveCount(1);
  await expect(frames.getByRole("listitem")).toHaveCount(3);
  await expect(frames.getByText("表示件数の上限に達しました。検索条件を絞ってください。")).toBeVisible();
  async function gaps(target: Locator) {
    const [frame, outer, header, content] = await Promise.all(
      [target, card, card.locator(":scope > *").first(), card.locator(".pr-graph-workspace")].map((item) => item.boundingBox()));
    // 左・右・上（タブの行）・下（図と詳細の欄）。
    return [frame!.x - outer!.x, outer!.x + outer!.width - frame!.x - frame!.width,
      frame!.y - header!.y - header!.height, content!.y - frame!.y - frame!.height];
  }
  for (const gap of await gaps(frames)) expect(gap).toBeGreaterThanOrEqual(8);
  await expectNoPageOverflow(page);

  await open.click();
  await sheet.getByRole("radio").first().check();
  let release!: () => void;
  state.pause = new Promise<void>((resolve) => { release = resolve; });
  await run.click();
  await expect.poll(() => calls.length).toBe(2);
  const running = card.getByTestId("graph-searching");
  await expect(running).toContainText("Select AI を実行しています");
  // 動くスピナーは押した検索ボタンの 1 つだけ。
  await expect(page.locator("svg.animate-spin:visible")).toHaveCount(1);
  for (const gap of await gaps(running)) expect(gap).toBeGreaterThanOrEqual(8);
  await expect(card.getByText(/キーワードで検索しました|起点を一つに/)).toHaveCount(0);
  await expect(frames).toHaveCount(0);
  release();
  await expect(running).toHaveCount(0);
  await expect(card.getByText(/検索方法：Select AI/)).toBeVisible();
  await expect(frames.getByRole("listitem")).toHaveCount(2);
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
  const none = page.getByText("表示できるエンティティがありません。");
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

test("Select AI の候補は署名なし・入力変更後・範囲変更後に復元しない", async ({ page }) => {
  const { state, submit, question, open, calls } = await startCandidates(page);
  state.token = "";
  await submit();
  await expect(page.getByText(/起点を一つに/)).toBeVisible();
  await expect(open).toHaveCount(0);
  state.token = "valid";
  let release!: () => void;
  state.pause = new Promise<void>((resolve) => { release = resolve; });
  await submit();
  await expect.poll(() => calls.length).toBe(2);
  await question.fill("別の質問");
  await question.fill("研修計画の担当者は誰ですか");
  release();
  await expect(page.getByRole("button", { name: "検索", exact: true })).toBeEnabled();
  await expect(open).toHaveCount(0);
  await submit();
  await expect(open).toBeVisible();
  await page.locator("#graph-kb").click();
  await page.getByRole("option", { name: "ナレッジベース B" }).click();
  await expect(open).toHaveCount(0);
  expect(calls).toHaveLength(3);
});

test("Select AI の単一 KB でも起点の失効と失敗を自動で再試行しない", async ({ page }) => {
  const { calls, state, submit, open, sheet, run } = await startCandidates(page, true);
  await submit();
  await open.click();
  expect(calls[0].kb_ids).toEqual(["kb-A"]);
  await sheet.getByRole("radio").first().check();
  state.expired = true;
  await run.click();
  await expect(page.getByText(/起点の有効期限が切れた/)).toBeVisible();
  await expect(open).toHaveCount(0);
  state.expired = false;
  await submit();
  await open.click();
  await expect(run).toBeDisabled();
  await sheet.getByRole("radio").last().check();
  state.fail = true;
  await run.click();
  await expect(page.getByText("一時的なエラーです。")).toBeVisible();
  await expect(open).toHaveCount(0);
  await expect(page.getByRole("button", { name: "再試行" })).toHaveCount(0);
  expect(calls).toHaveLength(4);
});

for (const manual of [false, true]) {
  test(`Select AI の${manual ? "起点を指定した要求" : "初回要求"}をオフライン後に旧対象へ送らない`, async ({ page }) => {
    const { calls, submit, open, sheet, run } = await startCandidates(page);
    if (manual) {
      await submit();
      await open.click();
      await sheet.getByRole("radio").first().check();
    } else {
      await openConditions(page);
      await page.locator("#graph-strategy").click();
      await page.getByRole("option", { name: "Select AI", exact: true }).click();
    }
    await page.context().setOffline(true);
    try {
      await page.waitForFunction(() => !navigator.onLine);
      await (manual ? run : page.getByRole("button", { name: "検索", exact: true })).click();
      await expect(page.getByText(/オフラインのため送信しませんでした/)).toBeVisible();
      expect(calls).toHaveLength(manual ? 1 : 0);
      await page.locator("#graph-kb").click();
      await page.getByRole("option", { name: "ナレッジベース B" }).click();
    } finally {
      await page.context().setOffline(false);
    }
    await page.waitForFunction(() => navigator.onLine);
    await expect(page.locator("#graph-kb")).toContainText("ナレッジベース B");
    await expect(open).toHaveCount(0);
    expect(calls).toHaveLength(manual ? 1 : 0);
  });
}

test("同名同型の起点が同じ原文にある場合、選択に合わせて該当箇所だけを示す", { tag: "@responsive" }, async ({ page }) => {
  const { calls, submit, open, sheet } = await startCandidates(page, false, "ranges");
  await submit();
  await open.click();
  const compare = sheet.locator("summary").filter({ hasText: "原文を見比べる" });
  await compare.click();
  await expect(sheet.getByRole("article").locator("mark")).toHaveText(["春の起点", "秋の起点"]);
  await compare.click();
  const radios = sheet.getByRole("radio");
  await radios.first().check();
  await expect(sheet.locator("mark")).toHaveText("春の起点");
  await expect(sheet.locator("p").filter({ hasText: /^春の起点$/ })).toBeVisible();
  await radios.first().press("ArrowDown");
  await expect(sheet.locator("mark")).toHaveText("秋の起点");
  await expect(sheet.locator("p").filter({ hasText: /^秋の起点$/ })).toBeVisible();
  await expect(sheet.getByText("🌸春の起点。秋の起点。")).toBeVisible();
  await expectNoPageOverflow(page);
  expect(calls).toHaveLength(1);
});

for (const shared of ["ambiguous", "partial"] as const) {
  test(`同じ原文の起点に無効な位置を使わず確認済みの関係だけを示す（${shared}）`, async ({ page }) => {
    const { calls, submit, open, sheet } = await startCandidates(page, false, shared);
    await submit();
    await open.click();
    await sheet.getByRole("radio").first().check();
    await expect(sheet.locator("mark")).toHaveCount(0);
    await expect(sheet.getByText(/図でつながりを確認/)).toBeVisible();
    await expect(sheet.getByText("研修計画 → 担当 → 担当者 A")).toHaveCount(shared === "partial" ? 0 : 1);
    await sheet.getByRole("radio").last().check();
    await expect(sheet.getByText(/人が確認済みの関係/)).toHaveCount(0);
    if (shared === "ambiguous") {
      await page.keyboard.press("Escape");
      await page.getByTestId("semantic-graph-edge-kinds").getByRole("button").first().click();
      await open.click();
      await sheet.getByRole("radio").first().check();
      await expect(sheet.getByText(/図でつながりを確認/)).toBeVisible();
      await expect(sheet.getByText(/人が確認済みの関係/)).toHaveCount(0);
    }
    expect(calls).toHaveLength(1);
  });
}

test("Select AI の経路順から手動で配置を変更しても再検索しない", { tag: "@responsive" }, async ({ page }) => {
  const { calls, scenario } = await setupGraphSearch(page);
  Object.assign(scenario.kbs[0], { select_ai: true });
  scenario.planned = true;
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-kb").click();
  await page.getByRole("option", { name: "ナレッジベース A" }).click();
  await openConditions(page);
  await page.locator("#graph-strategy").click();
  await page.getByRole("option", { name: "Select AI", exact: true }).click();
  await page.locator("#graph-input").fill("企画部の担当者が作る資料は何ですか");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  const layout = page.getByTestId("semantic-graph-layout");
  await expect(layout).toContainText("経路順");
  await layout.click();
  await page.getByRole("option", { name: "円形", exact: true }).click();
  await expect(layout).toContainText("円形");
  await layout.click();
  await page.getByRole("option", { name: "経路順", exact: true }).click();
  await expect(layout).toContainText("経路順");
  expect(calls.filter((call) => call.body.strategy === "select_ai")).toHaveLength(1);
});

test("自動公開でも根拠の原文を後から指定する関係は確認待ちにする", { tag: "@responsive" }, async ({ page }) => {
  const { dialog, review, writes, fill, target } = await setupEdge(page, "automatic");
  await fill();
  await dialog.locator("#edge-source").click();
  await page.getByRole("option", { name: "原文を後から指定する" }).click();
  await review.click();
  await expect(dialog.getByText(/原文が未指定/)).toBeVisible();
  await expect(dialog.getByRole("button", { name: "保存して公開" })).toHaveCount(0);
  expect(writes).toEqual([]);
  await dialog.getByRole("button", { name: "下書きに保存" }).click();
  await expect(dialog.getByText(/下書きを保存しました/)).toBeVisible();
  await expect(dialog).not.toContainText("企画部は月次報告の内容を確認してから承認します。");
  expect(writes).toEqual([{ build_id: "build-a", source: "n0", target, source_id: null, defer_proof: true,
    label: "承認", expected_publication: "automatic", confirmed: true }]);
  await expectNoPageOverflow(page);
});

async function setupPendingProof(page: Page, mode: "normal" | "empty" | "conflict") {
  await setupGraphSearch(page);
  const writes: Record<string, unknown>[] = [];
  const row = { item_id: "e0", kind: "edge", label: "企画部 → 月次報告", revision: 1, hidden: false, has_draft: true };
  const proof = { source_id: "s_" + "a".repeat(64), text: "企画部は月次報告の内容を確認してから承認します。" };
  await page.route("**/graph/governance**", (route) => {
    if (route.request().url().endsWith("/changes")) return route.fulfill({ json: apiEnvelope({ items: [row], partial: false }) });
    if (route.request().method() === "POST") {
      writes.push(route.request().postDataJSON());
      if (mode === "conflict") return route.fulfill({ status: 409, json: { data: null, error_messages: ["競合"], warning_messages: [] } });
    }
    return route.fulfill({ json: apiEnvelope({ ...row, build_id: "build-a", revision: 1 + writes.length, publication: "automatic",
      manual: true, source_label: "企画部", target_label: "月次報告", relation_label: "承認",
      draft: { aliases: [], name: null, type_id: null, description: null, hidden: false }, published: null, history: [], types: [],
      requires_proof: !writes.length, identifier_sources: writes.length ? [proof] : [], proof_sources: mode === "empty" || writes.length ? [] : [proof],
    }) });
  });
  await page.goto("/knowledge-bases/kb-A");
  const root = page.getByTestId("kb-published-graph");
  await root.locator("summary").click();
  await root.getByRole("button", { name: "訂正した項目" }).click();
  const dialog = page.getByRole("dialog", { name: "訂正と履歴" });
  await dialog.getByRole("button", { name: /企画部/ }).click();
  await expect(dialog.getByRole("heading", { name: "根拠の原文を指定" })).toBeVisible();
  return { dialog, writes, proof };
}

for (const mode of ["normal", "empty", "conflict"] as const) {
  test("確認待ちの関係に原文を指定しても公開は別の操作にする " + mode, { tag: "@responsive" }, async ({ page }) => {
    const { dialog, writes, proof } = await setupPendingProof(page, mode);
    const publish = dialog.getByRole("button", { name: "下書きを公開" });
    await expect(publish).toHaveCount(0);
    const check = dialog.getByRole("button", { name: "原文を確認", exact: true });
    if (mode === "empty") {
      await expect(check).toHaveCount(0);
      await expect(dialog.getByText(/原文を確認できません/)).toBeVisible();
      expect(writes).toEqual([]);
      return;
    }
    await expect(check).toBeDisabled();
    await dialog.locator("#edge-proof-source").click();
    await page.getByRole("option", { name: /企画部は月次報告/ }).click();
    await check.click();
    await expect(dialog.getByText(proof.text, { exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    expect(writes).toEqual([]);
    await check.click();
    await dialog.getByRole("button", { name: "原文を指定して下書きに保存" }).click();
    if (mode === "conflict") await expect(dialog.getByRole("button", { name: "再試行" })).toBeVisible();
    else await expect(publish).toBeEnabled();
    expect(writes).toEqual([{ build_id: "build-a", item_id: "e0", expected_revision: 1,
      expected_publication: "automatic", proof_source_id: proof.source_id, edit: {} }]);
    await expectNoPageOverflow(page);
  });
}

for (const action of ["確認待ちの保存", "公開", "原文の指定"] as const) {
  test(`オフラインで関係の${action}を押しても再接続で送信しない`, async ({ page }) => {
    const setup = action === "原文の指定" ? await setupPendingProof(page, "normal") : await setupEdge(page, "automatic");
    const { dialog, writes } = setup;
    if ("fill" in setup) {
      await setup.fill();
      if (action === "確認待ちの保存") {
        await dialog.locator("#edge-source").click();
        await page.getByRole("option", { name: "原文を後から指定する" }).click();
      }
      await setup.review.click();
    } else {
      await dialog.locator("#edge-proof-source").click();
      await page.getByRole("option", { name: /企画部は月次報告/ }).click();
      await dialog.getByRole("button", { name: "原文を確認", exact: true }).click();
    }
    const name = action === "原文の指定" ? "原文を指定して下書きに保存" : action === "公開" ? "保存して公開" : "下書きに保存";
    await page.context().setOffline(true);
    try {
      await page.waitForFunction(() => !navigator.onLine);
      await dialog.getByRole("button", { name, exact: true }).click();
      await expect(dialog.getByText(/オフラインです/)).toBeVisible();
      expect(writes).toEqual([]);
      await pressEscapeIn(page, dialog);
      await expect(dialog).toHaveCount(0);
    } finally {
      await page.context().setOffline(false);
    }
    await page.waitForFunction(() => navigator.onLine);
    await expect(page.getByTestId("kb-published-graph")).toBeVisible();
    expect(writes).toEqual([]);
  });
}

const citationSources = preview.sources.map((source) => ({
  ...source, kb_id: source.index === 2 ? "kb-B" : "kb-A", source_id: "s_" + String(source.index + 1).repeat(64),
}));

test("検索範囲全体から原文を選ぶ質問は検索を押したときだけ送る", { tag: "@responsive" }, async ({ page, isMobile }) => {
  const { scenario, calls } = await setupGraphSearch(page);
  await page.route("**/api/graph/profiles/*/scope", (route) => route.fulfill({
    json: apiEnvelope({ citation_select_ai: true, answer_limit: 1, knowledge_bases: scenario.kbs }),
  }));
  const sent: unknown[] = [];
  await page.route("**/api/graph/citations", (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: apiEnvelope({ ...preview, strategy: "select_ai",
      sources: citationSources }) });
  });
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await openConditions(page);
  await page.locator("#graph-strategy").click();
  await page.getByRole("option", { name: /原文の参照図/ }).click();
  const field = page.locator("#graph-input");
  await field.fill("合成資料 A 第 1 節");
  const submit = page.getByRole("button", { name: "検索", exact: true });
  await field.fill("合成資料 A 第 2 節");
  expect(sent).toHaveLength(0);
  await submit.click();
  await expect(page.getByTestId("citation-graph")).toBeVisible();
  expect(sent).toEqual([{ profile_id: "p-A", kb_ids: ["kb-A", "kb-B"], question: "合成資料 A 第 2 節" }]);
  const details = page.getByRole("complementary", { name: "詳細" });
  if (!isMobile) {
    // 見出し・タブ・本文の左端と、図との間は 1rem（#7143）。
    await expect.poll(async () => new Set((await inspectorLayout(details)).insets)).toEqual(new Set([1]));
    expect((await inspectorLayout(details)).gap).toBeCloseTo(1, 1);
  }
  await page.getByRole("tab", { name: /一覧/ }).click();
  await expect(page.getByRole("article").filter({ hasText: "ナレッジベース B" })).toContainText("申請書");
  await page.getByRole("button", { name: "回答を作成", exact: true }).press("Enter");
  const panel = page.getByRole("dialog", { name: "選んだ原文から回答を作成" });
  await expect(panel.getByRole("textbox")).toHaveValue("合成資料 A 第 2 節");
  const generate = panel.getByRole("button", { name: "選んだ原文で回答を生成" });
  await expect(generate).toBeDisabled();
  await panel.getByRole("checkbox", { name: /ナレッジベース B.*合成資料 B.*別紙/ }).press("Space");
  await expect(panel.getByRole("checkbox").first()).toBeDisabled();
  expect(calls).toHaveLength(0);
  await generate.click();
  await expect(panel.getByText(/月次報告も参照します/)).toBeVisible();
  expect(calls).toEqual([{ path: "/api/graph/answer", body: {
    profile_id: "p-A", question: "合成資料 A 第 2 節", source_ids: [citationSources[2].source_id],
  } }]);
  await expectNoPageOverflow(page);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "検索に戻る" }).click();
  await openConditions(page);
  await expect(page.locator("#graph-strategy")).toContainText("原文の参照図");
  await expect(field).toHaveValue("合成資料 A 第 2 節");
  expect(sent).toHaveLength(1);
});

test("手動の参照図で選択回答が拒否されたら再送しない", { tag: "@responsive" }, async ({ page }) => {
  await openGraphEvidence(page);
  await page.route("**/api/graph/citations", (route) => route.fulfill({
    json: apiEnvelope({ ...preview, strategy: "manual", sources: citationSources }),
  }));
  const sent: unknown[] = [];
  await page.route("**/api/graph/answer", (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 403, json: { ...apiEnvelope(null), error_messages: ["回答を利用できません。"] } });
  });
  await page.getByRole("button", { name: "この原文から参照図を開く" }).click();
  await expect(page.getByTestId("citation-graph")).toBeVisible();
  await page.getByRole("button", { name: "回答を作成", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "選んだ原文から回答を作成" });
  await expect(panel.getByRole("textbox")).toHaveValue("研修計画の担当者は誰ですか");
  await panel.getByRole("textbox").fill("  提出方法は？  ");
  await panel.getByRole("checkbox").nth(1).check();
  expect(sent).toHaveLength(0);
  await panel.getByRole("button", { name: "選んだ原文で回答を生成" }).click();
  await expect(page.getByRole("heading", { name: "この機能を利用する権限がありません" })).toBeVisible();
  expect(sent).toEqual([{ profile_id: "p-A", question: "提出方法は？", source_ids: [citationSources[1].source_id] }]);
});

for (const reason of ["識別子なし", "形式不正", "識別子重複", "回答無効", "権限なし"]) {
  test("参照図の回答を表示しない " + reason, async ({ page }) => {
    const { scenario } = await setupGraphSearch(page);
    if (reason === "権限なし") await mockAuthUser(page, dbUser({
      permissions: ["menu.graph_search"], allowed_search_answer_profile_ids: ["p-A"], allowed_knowledge_base_ids: ["kb-A", "kb-B"],
    }));
    await page.route("**/api/graph/profiles/*/scope", (route) => route.fulfill({
      json: apiEnvelope({ citation_select_ai: true, answer_limit: reason === "回答無効" ? 0 : 2, knowledge_bases: scenario.kbs }),
    }));
    const source_id = reason === "識別子なし" ? null : reason === "形式不正" ? "s_bad" :
      reason === "識別子重複" ? citationSources[0].source_id : citationSources[1].source_id;
    await page.route("**/api/graph/citations", (route) => route.fulfill({
      json: apiEnvelope({ ...preview, strategy: "select_ai",
        sources: citationSources.map((s) => s.index === 1 ? { ...s, source_id } : s) }),
    }));
    await page.goto("/graph-search");
    await selectSearchAnswerProfile(page, "検索設定 A");
    await openConditions(page);
    await page.locator("#graph-strategy").click();
    await page.getByRole("option", { name: /原文の参照図/ }).click();
    await page.locator("#graph-input").fill("合成資料 A 第 1 節");
    await page.getByRole("button", { name: "検索", exact: true }).click();
    await expect(page.getByTestId("citation-graph")).toBeVisible();
    await expect(page.getByRole("button", { name: "回答を作成", exact: true })).toHaveCount(0);
  });
}

test("原文から参照図を開くときは質問を送らず、失効した結果を残さない", { tag: "@responsive" }, async ({ page }) => {
  await openGraphEvidence(page);
  const sent: Record<string, unknown>[] = [];
  await page.route("**/api/graph/citations", (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 404, json: apiEnvelope(null) });
  });
  await page.getByRole("button", { name: "この原文から参照図を開く" }).click();
  await expect(page.getByText(/原文の版や閲覧範囲が変わった/)).toBeVisible();
  expect(sent).toEqual([{ profile_id: "p-A", kb_ids: ["kb-A", "kb-B"], kb_id: "kb-A", source_id: "s_" + "1".repeat(64) }]);
  await expect(page.getByTestId("citation-graph")).toHaveCount(0);
});

test("参照図の未送信と送信後の失敗を区別し、自動で再送しない", async ({ page }) => {
  const { scenario } = await setupGraphSearch(page);
  await page.route("**/api/graph/profiles/*/scope", (route) => route.fulfill({
    json: apiEnvelope({ citation_select_ai: true, knowledge_bases: scenario.kbs }),
  }));
  let count = 0;
  await page.route("**/api/graph/citations", (route) => {
    count++;
    return route.fulfill({ status: count === 1 ? 422 : 404, json: apiEnvelope(null) });
  });
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  for (const n of [0, 1, 2]) {
    await openConditions(page);
    await page.locator("#graph-strategy").click();
    await page.getByRole("option", { name: /原文の参照図/ }).click();
    await page.locator("#graph-input").fill("合成資料の第 1 節");
    await page.evaluate((online) => Object.defineProperty(navigator, "onLine", { configurable: true, value: online }), n > 0);
    await page.getByRole("button", { name: "検索", exact: true }).click();
    await expect(page.getByText([/オフラインのため送信しませんでした/, /原文を/, /原文の版や閲覧範囲が変わった/][n]).first()).toBeVisible();
    await page.getByRole("button", { name: "検索に戻る" }).click();
    expect(count).toBe(n);
  }
});

test("他のナレッジベースへの参照候補を開き引用箇所と両方の原文を照合する", { tag: "@responsive" }, async ({ page, isMobile }) => {
  await openGraphEvidence(page);
  const sent: unknown[] = [];
  const source = { kb_id: "kb-A", source_id: "s_" + "1".repeat(64), file_name: "合成資料 A", section_path: null, heading: "提出方法", text: "📘別紙を参照" };
  const target = { ...source, kb_id: "kb-B", source_id: "s_" + "2".repeat(64), file_name: "合成資料 B", heading: "別紙", text: "担当者に提出します。" };
  await page.route("**/api/graph/citations/suggestions", (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: apiEnvelope({ source, items: [{ target, quote: "別紙", start: 1, end: 3 }], ambiguous: 2, unresolved: 1 }) });
  });
  await page.getByRole("button", { name: "他のナレッジベースへの参照候補" }).click();
  await expect(page.getByTestId("citation-graph")).toBeVisible();
  await expect(page.getByText("複数該当 2 件 · 未解決 1 件")).toBeVisible();
  expect(sent).toEqual([{ profile_id: "p-A", kb_ids: ["kb-A", "kb-B"], kb_id: "kb-A", source_id: source.source_id }]);
  if (isMobile) await page.getByRole("button", { name: "詳細を表示" }).click();
  await page.getByRole("tab", { name: /^関係\s*1/ }).click();
  await page.getByRole("button", { name: /「別紙」.*ナレッジベース B/ }).click();
  await expect(page.locator("mark")).toHaveText("別紙");
  await expect(page.getByText(target.text, { exact: true })).toBeVisible();
  await expectNoPageOverflow(page);
  if (isMobile) await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "検索に戻る" }).click();
  await expect(page.getByTestId("citation-graph")).toHaveCount(0);
});

test("他のナレッジベースへの候補がない場合と閲覧範囲の失効を区別する", async ({ page }) => {
  await openGraphEvidence(page);
  const source = { kb_id: "kb-A", source_id: "s_" + "1".repeat(64), heading: "見出し", text: "原文" };
  await page.route("**/api/graph/citations/suggestions", (route) => route.fulfill({
    json: apiEnvelope({ source, items: [], ambiguous: 1, unresolved: 0 }),
  }));
  await page.getByRole("button", { name: "他のナレッジベースへの参照候補" }).click();
  await expect(page.getByText(/参照先を一つに特定できた箇所はありません/)).toBeVisible();
  await page.getByRole("button", { name: "検索に戻る" }).click();
  await page.route("**/api/graph/citations/suggestions", (route) => route.fulfill({ status: 404, json: apiEnvelope(null) }));
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  await listItem(page, "企画部").click();
  await page.getByRole("tab", { name: /根拠の原文/ }).click();
  await page.getByRole("button", { name: "他のナレッジベースへの参照候補" }).click();
  await expect(page.getByText(/原文の版や閲覧範囲が変わった/)).toBeVisible();
  await expect(page.getByTestId("citation-graph")).toHaveCount(0);
});

test("対象を一つに絞ったときは他のナレッジベースの候補を照会しない", async ({ page }) => {
  await setupGraphSearch(page);
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-kb").click();
  await page.getByRole("option", { name: "ナレッジベース A" }).click();
  await page.locator("#graph-input").fill("担当部署");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  await listItem(page, "企画部").click();
  await page.getByRole("tab", { name: /根拠の原文/ }).click();
  await expect(page.getByRole("button", { name: "この原文から参照図を開く" })).toBeVisible();
  await expect(page.getByRole("button", { name: "他のナレッジベースへの参照候補" })).toHaveCount(0);
});

for (const status of [422, 503]) {
  test("他のナレッジベースへの参照候補の失敗で自動で再送しない " + status, async ({ page }) => {
    await openGraphEvidence(page);
    let attempts = 0;
    await page.route("**/api/graph/citations/suggestions", (route) => {
      attempts++;
      return route.fulfill({ status, json: apiEnvelope(null) });
    });
    await page.getByRole("button", { name: "他のナレッジベースへの参照候補" }).click();
    await expect(page.getByText(status === 422 ? /参照候補の確認上限/ : /参照候補を取得できませんでした/)).toBeVisible();
    await page.getByRole("button", { name: "検索に戻る" }).click();
    expect(attempts).toBe(1);
  });
}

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

async function recommendSetup(page: Page, mode = "one") {
  const { scenario } = await setupGraphSearch(page);
  const ids = ["1", "2"].map((n) => "s_" + n.repeat(64));
  const sent: unknown[] = [];
  const manual: unknown[] = [];
  await page.route("**/api/graph/profiles/*/scope", (route) => route.fulfill({
    json: apiEnvelope({ source_recommendation: mode !== "off", answer_limit: 2, knowledge_bases: scenario.kbs }),
  }));
  await page.route("**/api/graph/citations/recommend", (route) => {
    sent.push(route.request().postDataJSON());
    if (mode === "stale") return route.fulfill({ status: 409, json: apiEnvelope(null) });
    if (mode === "limit") return route.fulfill({ status: 429, json: { ...apiEnvelope(null), error_messages: ["利用上限に達しました。"] } });
    if (mode === "error") return route.fulfill({ status: 503, json: apiEnvelope(null) });
    return route.fulfill({ json: apiEnvelope({ source_ids: mode === "none" ? [] : mode === "multiple" ? ids : [ids[0]] }) });
  });
  await page.route("**/api/graph/citations", (route) => {
    manual.push(route.request().postDataJSON());
    return route.fulfill({ json: apiEnvelope({ ...preview, strategy: "manual", sources: citationSources }) });
  });
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-input").fill("研修計画の担当者は誰ですか");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await expect(page.getByRole("button", { name: "回答を作成", exact: true })).toBeVisible();
  const open = page.getByRole("button", { name: "起点の提案", exact: true });
  const sheet = page.getByRole("dialog", { name: "参照図の起点を探す" });
  const confirm = sheet.getByRole("button", { name: "提案を依頼" });
  const boxes = sheet.getByRole("checkbox");
  async function select() {
    await open.click();
    await expect(confirm).toBeDisabled();
    await expect(boxes).toHaveCount(2);
    await boxes.first().check();
    await boxes.last().check();
  }
  return { open, select, sheet, confirm, sent, manual, ids };
}

for (const mode of ["one", "none", "multiple"]) {
  test("起点の提案は依頼したときに一度だけ送り、原文は手動で選ぶ " + mode, { tag: "@responsive" }, async ({ page }) => {
    const { select, sheet, confirm, sent, manual, ids } = await recommendSetup(page, mode);
    await select();
    const question = "申請書の提出者は誰ですか";
    await sheet.getByRole("textbox").fill(question);
    const body = { profile_id: "p-A", kb_ids: ["kb-A", "kb-B"], source_ids: ids, question };
    expect(sent).toEqual([]);
    await expectNoPageOverflow(page);
    await confirm.click();
    await expect(sheet.getByText(mode === "none" ? /候補はありません/ : mode === "multiple" ? /候補が複数/ : /候補が 1 件/)).toBeVisible();
    expect(sent).toEqual([body]);
    expect(manual).toEqual([]);
    await sheet.getByRole("button", { name: "この原文から参照図を開く" }).last().click();
    await expect(page.getByTestId("citation-graph")).toBeVisible();
    await expect(page.getByText(question, { exact: true })).toBeVisible();
    expect(manual).toEqual([{ profile_id: "p-A", kb_ids: ["kb-A", "kb-B"], kb_id: "kb-B", source_id: ids[1] }]);
  });
}

test("起点の提案は無効な場合に表示しない", async ({ page }) => {
  const { open } = await recommendSetup(page, "off");
  await expect(open).toHaveCount(0);
});

test("起点の提案は原文が変わると破棄する", async ({ page }) => {
  const { select, confirm, sent } = await recommendSetup(page, "stale");
  await select();
  await confirm.click();
  await expect(page.getByText(/原文の版や閲覧範囲が変わった/)).toBeVisible();
  expect(sent).toHaveLength(1);
});

test("起点の提案が利用上限に達したら選んだ原文を残して伝える", async ({ page }) => {
  const { select, sheet, confirm, sent } = await recommendSetup(page, "limit");
  await select();
  await confirm.click();
  await expect(sheet.getByText("利用上限に達しました。")).toBeVisible();
  await expect(sheet.getByRole("checkbox").first()).toBeChecked();
  expect(sent).toHaveLength(1);
});

test("起点の提案でオフライン、失敗後に自動送信しない", async ({ page }) => {
  const { select, sheet, confirm, sent } = await recommendSetup(page, "error");
  await select();
  await page.context().setOffline(true);
  try {
    await confirm.click();
    await expect(sheet.getByText(/オフラインのため/)).toBeVisible();
  } finally {
    await page.context().setOffline(false);
  }
  expect(sent).toEqual([]);
  await confirm.click();
  await expect(sheet.getByText(/提案を取得できませんでした/)).toBeVisible();
  await expect(sheet.getByRole("checkbox").first()).toBeChecked();
  expect(sent).toHaveLength(1);
});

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
  await openConditions(page);
  await row([page.locator("#graph-mode-input"), page.locator("#graph-strategy")]);
  await page.getByTestId("graph-advanced-toggle").click();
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
  const { calls, scenario } = await setupGraphSearch(page);
  scenario.kbs = scenario.kbs.map((kb) => kb.id === "kb-A" ? { ...kb, select_ai: true } : kb);
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-kb").click();
  await page.getByRole("option", { name: /ナレッジベース A/ }).click();
  await openConditions(page);
  await page.locator("#graph-strategy").click();
  await page.getByRole("option", { name: /Select AI/ }).click();
  // 同じ対象を選び直しても、選んだ検索方法は残る。
  await page.locator("#graph-kb").click();
  await page.getByRole("option", { name: /ナレッジベース A/ }).click();
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-input").fill("研修計画の担当者は誰ですか");

  const restored = async (strategy: string, mode = "質問") => {
    await openConditions(page);
    await expect(page.locator("#graph-mode-input")).toContainText(mode);
    await expect(page.locator("#graph-profile")).toContainText("検索設定 A");
    await expect(page.locator("#graph-kb")).toContainText("ナレッジベース A");
    await expect(page.locator("#graph-strategy")).toContainText(strategy);
    await expect(page.locator("#graph-input")).toHaveValue("研修計画の担当者は誰ですか");
  };
  // 画面の部品を外してから戻る（同じ文書の中の移動。再読込とは別の経路）。
  const sidebar = await openSidebarNav(page);
  await expandSidebarSections(sidebar);
  await sidebar.getByRole("link", { name: "RAG 検索", exact: true }).click();
  await expect(page.locator("#graph-input")).toHaveCount(0);
  await page.goBack();
  await restored("Select AI");
  await page.reload();
  await restored("Select AI");
  // 残した検索方法が使えなくなったら、既定の方法にする。
  scenario.kbs = scenario.kbs.map((kb) => ({ ...kb, select_ai: false }));
  await page.reload();
  await restored("キーワード");
  await openConditions(page);
  await page.locator("#graph-mode-input").click();
  await page.getByRole("option", { name: "エンティティ" }).click();
  await page.locator("#graph-strategy").click();
  await page.getByRole("option", { name: "固定 SQL", exact: true }).click();
  await page.reload();
  await restored("固定 SQL", "エンティティ");
  expect(calls).toHaveLength(0);
  // 対象を変えると、ナレッジベース・検索対象・検索方法は初めに戻り、質問は残る。
  await selectSearchAnswerProfile(page, "検索設定 B");
  await expect(page.locator("#graph-kb")).toContainText("すべて");
  await openConditions(page);
  await expect(page.locator("#graph-mode-input")).toContainText("質問");
  await expect(page.locator("#graph-strategy")).toContainText("キーワード");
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

for (const [single, status, message] of [
  [false, 422, /ナレッジベースを絞ってお試しください/],
  [true, 422, "このナレッジベースは原文が多いため、参照図を開けません。"],
  [true, 503, "参照図を取得できませんでした。"],
] as const) {
  test(`参照図を開けないときは、絞れる場合だけ絞る案内を出す（#7153） ${single ? "1 つ" : "複数"} ${status}`, async ({ page }) => {
    const { scenario } = await setupGraphSearch(page);
    if (single) scenario.kbs = scenario.kbs.slice(0, 1);
    await page.route("**/api/graph/citations", (route) => route.fulfill({ status, json: { data: null, error_messages: ["失敗"] } }));
    await page.goto("/graph-search");
    // ラベルを見せない欄は、何を選ぶ欄かを値の位置に出す。
    await expect(page.locator("#graph-profile")).toContainText("検索・回答プロファイルを選択");
    await selectSearchAnswerProfile(page, "検索設定 A");
    await expect(page.locator("#graph-kb")).toHaveText(/^ナレッジベース:\s*すべて$/);
    await page.locator("#graph-input").fill("研修計画");
    await page.getByRole("button", { name: "検索", exact: true }).click();
    await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
    await listItem(page, "企画部").click();
    await page.getByRole("tab", { name: /^根拠の原文/ }).click();
    await page.getByRole("button", { name: "この原文から参照図を開く" }).first().click();
    await expect(page.getByText(message)).toBeVisible();
  });
}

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
