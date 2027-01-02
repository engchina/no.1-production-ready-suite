import { measureMainList } from "../../../platform/packages/ui/e2e/layout-checks";
import { seedVisualLayout, stabilizeGraph, visualOptions, visualViewport, waitForGraphViewport } from "../../../platform/packages/ui/e2e/visual-cases";
import { mockAgentChat } from "../../../platform/packages/ui/e2e/agent-chat-scenario";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "./fixtures/test";
import { chooseCategories, mockCategories, expandSidebarSections, openSidebarNav, LOCAL_CURRENT_USER, apiEnvelope, dbUser, expectNoPageOverflow, inspectorLayout, mockAuthUser, mockLocalAuth, selectSearchAnswerProfile, expectedControlHeight } from "./_helpers";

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
  const scenario = { sourceName: "", sourceText: "企画部の担当者 A は研修計画を作成し、申請書を提出します。", largeCircle: false, multiSource: false, many: false, manyKinds: false, empty: false, error: false, credential: false, partial: false, truncated: false, unbuilt: [] as string[], noPaths: false, kbs };
  await page.route("**/api/search/file-scope", (route) => route.fulfill({ json: apiEnvelope({ selection_limit: 50 }) }));
  await page.route("**/api/search-answer-profiles**", (route) => route.fulfill({ json: apiEnvelope({
    items: profiles, total: 2, offset: 0, limit: 50, has_next: false,
  }) }));
  await page.route("**/api/documents**", (route) => route.fulfill({ json: apiEnvelope({ items: [], total: 0, offset: 0, limit: 25 }) }));
  await page.route("**/api/knowledge-bases/kb-A**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/wiki")) return route.fulfill({ json: apiEnvelope({ counts: {}, documents: { items: [], total: 0 } }) });
    if (path.endsWith("/extraction-fields")) return route.fulfill({ json: apiEnvelope({ etag: "v1", fields: [], inherits_default: true }) });
    return route.fulfill({ json: apiEnvelope(kb) });
  });
  await page.route("**/api/**/graph/**", (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const ok = (data: unknown) => route.fulfill({ json: apiEnvelope(data) });
    if (path.endsWith("/scope")) return ok({ knowledge_bases: scenario.kbs, file_limit: 50 });
    if (path.endsWith("/graph/overview")) return ok({
      published: { build_id: "build-a", generation: 1, config_revision: 1, published_at: now, document_count: 3, node_count: 6, edge_count: 5 },
      active_build: null, document_count: 3, ready_count: 3, added_count: 0, removed_count: 0, changed_count: 0, change_reasons: [],
      diff_blocked: "NO_CHANGE", failed_files: [], diff_unfinished: false,
    });
    if (path.endsWith("/graph/config")) return ok({ revision: 1, display_revision: 1, display: { roles: [] }, config: {
      schema_version: 1, mode: "automatic", entity_types: [], entity_mappings: [],
      language: null, extraction_model_ref: null, embedding_model_ref: null } });
    if (path.endsWith("/graph/estimates")) return ok({
      document_count: 3, max_documents: 1000, ready_count: 3, blocked_document_ids: [], config_revision: 1, generation: 1,
      manifest_digest: "a".repeat(64), policy_digest: "b".repeat(64), extraction_model: "model-a", embedding_model: "model-b",
      input_characters: 100, can_start: true, blocking_reason: null });
    const body = req.postDataJSON();
    calls.push({ path, body });
    if (scenario.credential) return route.fulfill({ status: 503, json: { data: null, error_code: "GRAPH_CREDENTIAL_UNAVAILABLE",
      error_messages: ["Graph の認証情報を使えないため、質問を検索できません。"], warning_messages: [] } });
    if (scenario.error) return route.fulfill({ status: 404, json: { data: null, error_messages: ["対象がありません。"], warning_messages: [] } });
    const second = !!body.profile_id && !body.kb_ids;
    const more = path.endsWith("/neighbors");
    const source = { kb_id: kbs[0].id, kb_name: kbs[0].name, build_id: "build-a", evidence_ids: ["s_" + "1".repeat(64)] };
    const nodes = ["企画部", "担当者 A", "研修計画", "申請書", "運用手順", "承認者", "研修計画", "月次報告", "開催予定"].map((label, i) => ({
      ...source, id: "n" + i, label, ranks: i === 0 && body.mode === "question" ? { graph: 1 } : {}, type_id: null, type_name: ["部署", "担当者", "資料", "資料", "資料", "担当者", "資料", "資料", "日程"][i],
      color_role: ["primary", "detail", "group", "group", "group", "detail", "technical", "technical", "technical"][i],
      ...(i > 5 && i < 8 ? { kb_id: kbs[1].id, kb_name: kbs[1].name, build_id: "build-b", evidence_ids: ["s_" + "2".repeat(64)] } : {}),
    })).filter((_, i) => i < 6 || (i < 8 ? second : more));
    const edges = [[0, 1], [1, 2], [1, 3], [2, 4], [5, 3], [6, 7], [0, 8]].map(([a, b], i) => ({
      ...source, id: "e" + i, source: "n" + a, target: "n" + b, type_id: null, type_name: ["所属", "作成", "提出", "参照", "承認", "参照", "開催"][i],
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
      element_ids: ["01"], text: scenario.sourceText },
    { id: "s_" + "2".repeat(64), kb_id: "kb-B", build_id: "build-b", document_id: "doc-B", chunk_set_id: "v2", chunk_id: "02",
      element_ids: ["02"], text: "研修計画は月次報告を参照します。" }].slice(0, second ? 2 : 1);
    if (scenario.multiSource && second) {
      evidence[0].document_id = evidence[1].document_id;
      const extra = { ...evidence[1], id: "s_" + "3".repeat(64), chunk_id: "03", text: "別の原文" };
      evidence.push(extra);
      nodes[6].evidence_ids = [...nodes[6].evidence_ids, extra.id];
    }
    // 隣は、件数を増やした要求（続き）で残りの 1 件も返す。
    if (more && body.limit) {
      nodes.push({ ...nodes[0], id: "n9", label: "追加資料" });
      edges.push({ ...edges[0], id: "e9", target: "n9" });
    }
    if (scenario.many) for (let i = 0; i < 50; i++) edges.push({ ...edges[1], id: "extra-" + i });
    const source_labels = scenario.sourceName ? Object.fromEntries(evidence.map((ref, i) => [
      ref.id, { file_name: scenario.sourceName, chunk_index: i },
    ])) : undefined;
    // 当たったファイルは、選択に関係なく返す（検索だけ）。
    const files = path.endsWith("/search") && !scenario.empty ? [...new Set(evidence.map((ref) => ref.document_id))].map((id) => (
      { id, name: id === "doc-A" ? "合成の手引き.md" : null, count: id === "doc-A" ? 6 : 2 })) : [];
    return ok({ source_labels, files, max_nodes: 1000, total: more ? nodes.length - (body.limit ? 1 : 0) : body.mode === "browse" ? nodes.length : null, next_limit: more && !body.limit ? 200 : null, nodes: scenario.empty ? [] : nodes, edges: scenario.empty ? [] : edges, evidence: scenario.empty ? [] : evidence,
      paths: scenario.empty || scenario.noPaths ? [] : scenario.many ? Array.from({ length: 50 }, (_, i) =>
        ({ nodes: ["n0", "n1", "n2"], edges: ["e0", "extra-" + i] })) : [{ nodes: ["n0", "n1", "n2"], edges: ["e0", "e1"] }], partial: scenario.partial, truncated: scenario.truncated, unbuilt_kb_ids: scenario.unbuilt,
      sources: body.mode === "question" && !scenario.empty ? evidence.map((ref) => ref.id) : [],
      strategy: path.endsWith("search") ? body.mode === "browse" ? "browse" : "graph" : "traversal" });
  });
  return { calls, scenario };
}

/** 「図の一覧」のエンティティの行（関係の行は「A → 種類 → B」なので除く）。 */
const listItem = (page: Page, name: string) => page.getByTestId("graph-list").getByRole("button", { name: new RegExp("^" + name + "(?! [→—])") });
/** ナレッジベース詳細の「Graph の図」を開く。開くだけで全体を読む（D-7176）。 */
async function openKbGraph(page: Page) {
  await page.goto("/knowledge-bases/kb-A");
  await page.getByTestId("knowledge-base-graph-settings").locator("summary").first().click();
  const root = page.getByTestId("kb-graph-figure");
  await root.locator("summary").first().click();
  return root;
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
  await expect(page.getByTestId("semantic-graph-layout")).toContainText("力学");
  await expectNoPageOverflow(page);
  // 余分な項目を送ると 422 になる（#7174）。
  expect(calls[0]).toEqual({ path: "/api/graph/search", body: { mode: "question", question: "研修計画の担当者は誰ですか", profile_id: "p-A", max_hops: 2 } });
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

// 決定 D-7176（docs/decisions/D-7176-graph-display-counts.md）を確かめる。
test("Graph の図は開くだけで全体を出し、隣接の展開・続き・折りたたみと全画面の切り替えを行う", { tag: "@responsive" }, async ({ page }) => {
  const { calls } = await setupGraphSearch(page);
  await page.goto("/knowledge-bases/kb-A");
  await page.getByTestId("knowledge-base-graph-settings").locator("summary").first().click();
  const root = page.getByTestId("kb-graph-figure");
  await expect(root).toBeVisible();
  // 閉じている間は読まない。
  expect(calls).toHaveLength(0);
  await root.locator("summary").first().click();
  const canvas = root.getByTestId("semantic-graph-canvas");
  await expect(canvas).toHaveAttribute("data-graph-nodes", "6");
  expect(calls[0]).toEqual({ path: "/api/knowledge-bases/kb-A/graph/search", body: { mode: "browse", question: "", max_hops: 2 } });
  await expect(root.locator("#graph-input")).toHaveCount(0);
  await expect(root.getByRole("button", { name: /^(検索|全体を表示|出力|検索の詳細)$/ })).toHaveCount(0);
  await expect(root.getByRole("link", { name: /質問|チャット/ })).toHaveCount(0);
  await root.getByTestId("graph-fullscreen").click();
  await expect(root.locator("[data-graph-screen]")).toBeVisible();
  if (!await root.getByTestId("semantic-graph-node-kinds").isVisible()) await root.locator(".pr-graph-tools-toggle").click();
  await root.getByTestId("semantic-graph-node-kinds").getByRole("button", { name: /部署/ }).click();
  await page.getByRole("button", { name: "隣接を展開", exact: true }).click();
  await expect(canvas).toHaveAttribute("data-graph-nodes", "7");
  expect(calls.at(-1)?.body).toEqual({ node_id: "n0", direction: "both", max_hops: 1 });
  const detail = root.getByRole("button", { name: "詳細を表示" });
  if (await detail.isVisible()) await detail.click();
  await page.getByRole("button", { name: "さらに展開（残り 1 件）" }).click();
  await expect(canvas).toHaveAttribute("data-graph-nodes", "8");
  expect(calls.at(-1)?.body).toEqual({ node_id: "n0", direction: "both", max_hops: 1, limit: 200 });
  if (await detail.isVisible()) await detail.click();
  await expect(page.getByRole("button", { name: /さらに展開/ })).toHaveCount(0);
  await moreAction(page, "展開を折りたたむ");
  await expect(canvas).toHaveAttribute("data-graph-nodes", "6");
  await page.keyboard.press("Escape");
  if (await root.locator("[data-graph-screen]").isVisible()) await root.getByTestId("graph-fullscreen").click();
  await expect(root.locator("[data-graph-screen]")).toHaveCount(0);
  await expectNoPageOverflow(page);
});

test("Graph の図を読めなければ「再試行」で読み直す（D-7176）", async ({ page }) => {
  const { scenario } = await setupGraphSearch(page);
  scenario.error = true;
  const root = await openKbGraph(page);
  const retry = root.getByRole("button", { name: "再試行" });
  await expect(retry).toBeVisible();
  scenario.error = false;
  await retry.click();
  await expect(root.getByTestId("semantic-graph-canvas")).toHaveAttribute("data-graph-nodes", "6");
});

/** 隣と経路の応答を、版が替わった後のもの（渡した ID が見つからない 0 件）にする。 */
const nothing = { nodes: [], edges: [], evidence: [], paths: [], partial: false, truncated: false, strategy: "traversal",
  total: null, next_limit: null, max_nodes: 1000 };

test("Graph の図で経路を検索しても、全体の図に戻れる（D-7176）", { tag: "@responsive" }, async ({ page }) => {
  const { calls, scenario } = await setupGraphSearch(page);
  const root = await openKbGraph(page);
  const canvas = root.getByTestId("semantic-graph-canvas");
  await expect(canvas).toHaveAttribute("data-graph-nodes", "6");
  const back = root.getByRole("button", { name: "全体の図に戻る" });
  await expect(back).toHaveCount(0);
  for (const empty of [false, true]) {
    await root.getByRole("tab", { name: "経路", exact: true }).click();
    for (const [id, label] of [["graph-from", "企画部"], ["graph-to", "申請書"]]) {
      await page.locator("#" + id).click();
      await page.getByRole("option", { name: new RegExp(label) }).click();
    }
    scenario.empty = empty;
    await root.getByRole("button", { name: "経路を検索", exact: true }).click();
    await expect(back).toBeVisible();
    // 経路が 0 件なら、タブも図も無い。
    await expect(root.getByRole("tab", { name: "関係図", exact: true })).toHaveCount(empty ? 0 : 1);
    await expectNoPageOverflow(page);
    scenario.empty = false;
    await back.focus();
    await back.press("Enter");
    await expect(canvas).toHaveAttribute("data-graph-nodes", "6");
    await expect(canvas).toBeVisible();
    await expect(back).toHaveCount(0);
    await expect(page.locator("#graph-stats")).toBeFocused();
    expect(calls.at(-1)?.body).toMatchObject({ mode: "browse" });
  }
  // 経路の検索が通信の失敗で終わっても戻れる。
  await root.getByRole("tab", { name: "経路", exact: true }).click();
  for (const [id, label] of [["graph-from", "企画部"], ["graph-to", "申請書"]]) {
    await page.locator("#" + id).click();
    await page.getByRole("option", { name: new RegExp(label) }).click();
  }
  await page.route("**/graph/paths", (route) => route.fulfill({
    status: 503, json: { data: null, error_messages: ["一時的なエラーです。"], warning_messages: [] } }));
  await root.getByRole("button", { name: "経路を検索", exact: true }).click();
  await expect(root.getByRole("button", { name: "再試行" })).toBeVisible();
  await back.click();
  await expect(canvas).toBeVisible();
});

test("Graph の図は、版が替わった後の展開と名前の検索で全体を読み直す（D-7176）", async ({ page, isMobile }) => {
  test.skip(isMobile, "幅によって変わらない。狭い幅の名前の検索は次のテストで確かめる");
  const { calls } = await setupGraphSearch(page);
  let version = "build-a";
  await page.route("**/graph/{search,neighbors,find}", async (route) => {
    const path = new URL(route.request().url()).pathname.split("/").at(-1)!;
    const body = route.request().postDataJSON();
    calls.push({ path, body });
    const item = (n: number) => ({ id: version + n, label: version + " の項目 " + n, kb_id: "kb-A", kb_name: "A", build_id: version,
      type_id: null, type_name: "資料", color_role: "primary", ranks: {}, evidence_ids: [] });
    const known = path !== "neighbors" || body.node_id.startsWith(version);
    return route.fulfill({ json: apiEnvelope({ ...nothing, strategy: path === "neighbors" ? "traversal" : "browse",
      nodes: !known ? [] : path === "find" ? [item(9)] : [1, 2, 3].map(item), hits: path === "find" ? [version + 9] : [],
      total: path === "find" ? 1 : 4 }) });
  });
  const root = await openKbGraph(page);
  const canvas = root.getByTestId("semantic-graph-canvas");
  await expect(canvas).toHaveAttribute("data-graph-nodes", "3");
  calls.length = 0;
  version = "build-b";
  await root.getByRole("tab", { name: "図の一覧", exact: true }).click();
  await listItem(page, "build-a の項目 1").click();
  await root.getByRole("button", { name: "隣接を展開", exact: true }).click();
  await expect(canvas).toHaveAttribute("data-graph-nodes", "3");
  await root.getByRole("tab", { name: "図の一覧", exact: true }).click();
  await expect(listItem(page, "build-b の項目 2")).toBeVisible();
  expect(calls.map((call) => call.path)).toEqual(["neighbors", "search"]);
  await root.getByRole("tab", { name: "関係図", exact: true }).click();
  version = "build-c";
  await root.getByRole("searchbox").fill("項目");
  // 全体を読み直し、探していた名前の当たりを足す。
  await expect(canvas).toHaveAttribute("data-graph-nodes", "4");
  await expect(root.getByTestId("graph-find-nav")).toContainText("1 / 1");
  await expect(root.getByRole("searchbox")).toHaveValue("項目");
  await expect(root.getByRole("searchbox")).toBeFocused();
  await expect(root.getByRole("complementary", { name: "詳細" })).toContainText("build-c の項目 9");
});

test("絞り込みや「図から外す」で隠れた当たりは、隠しているものだけを解いて見せる（D-7176）", async ({ page, isMobile }) => {
  test.skip(isMobile, "右クリックのメニューで確かめる");
  await setupGraphSearch(page);
  await page.route("**/graph/find", (route) => {
    const name = route.request().postDataJSON().name;
    const id = { 企画: "n0", 研修: "n2" }[name as string]!;
    return route.fulfill({ json: apiEnvelope({ ...nothing, strategy: "browse", hits: [id], total: 1, nodes: [{ id,
      label: id === "n0" ? "企画部" : "研修計画", kb_id: "kb-A", kb_name: "ナレッジベース A", build_id: "build-a", type_id: null,
      type_name: id === "n0" ? "部署" : "資料", color_role: id === "n0" ? "primary" : "group", ranks: {}, evidence_ids: ["s_" + "1".repeat(64)] }] }) });
  });
  const root = await openKbGraph(page);
  const canvas = root.getByTestId("semantic-graph-canvas");
  const detail = root.getByRole("complementary", { name: "詳細" });
  const find = root.getByRole("searchbox");
  await expect(canvas).toHaveAttribute("data-graph-nodes", "6");
  await page.locator("#graph-type").click();
  await page.getByRole("option", { name: /担当者/ }).click();
  await expect(canvas).toHaveAttribute("data-graph-nodes", "2");
  await find.fill("企画");
  await expect(detail).toContainText("企画部");
  await expect(canvas).toHaveAttribute("data-graph-nodes", "6");
  await expect(page.locator("#graph-type")).toContainText("すべて");
  // 図から外したものは、当たったものだけを戻す。
  for (const id of ["n0", "n4"]) {
    await root.getByRole("button", { name: "図全体を収める" }).click();
    await canvas.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const at = await settledNode(canvas, id);
    await page.mouse.click(at.x, at.y, { button: "right" });
    await page.getByRole("menuitem", { name: "このノードを外す" }).click();
  }
  await expect(canvas).toHaveAttribute("data-graph-nodes", "4");
  await root.getByTestId("graph-find-nav").getByRole("button", { name: "次の一致へ" }).click();
  await expect(canvas).toHaveAttribute("data-graph-nodes", "5");
  await expect(detail).toContainText("企画部");
  // 絞り込みを替えて選択を外した後は、戻しても前の当たりを選び直さない。
  await page.locator("#graph-type").click();
  await page.getByRole("option", { name: /担当者/ }).click();
  await page.locator("#graph-type").click();
  await page.getByRole("option", { name: "すべて" }).click();
  await expect(canvas).toHaveAttribute("data-graph-nodes", "5");
  await expect(detail).toContainText("図または一覧でエンティティや関係を選んでください。");
  expect(await canvas.evaluate((el) => (el.firstElementChild as HTMLElement & { _cyreg: { cy: import("cytoscape").Core } })._cyreg.cy.$(":selected").length)).toBe(0);
});

test("上限で戻せない当たりは選ばず、理由を出す（D-7176）", async ({ page, isMobile }) => {
  test.skip(isMobile, "右クリックのメニューで確かめる");
  await setupGraphSearch(page);
  const item = (id: string) => ({ id, label: "合成 " + id, kb_id: "kb-A", kb_name: "A", build_id: "v1", type_id: null, type_name: id === "s0" ? "部署" : "資料",
    color_role: "group", ranks: {}, evidence_ids: [] });
  await page.route("**/graph/{search,neighbors,find}", (route) => {
    const path = new URL(route.request().url()).pathname.split("/").at(-1)!;
    const nodes = { search: ["s0", "s1", "s2"], neighbors: ["s1", "far"], find: ["s0"] }[path]!.map(item);
    return route.fulfill({ json: apiEnvelope({ ...nothing, strategy: path === "neighbors" ? "traversal" : "browse", nodes, max_nodes: 3,
      total: { search: 4, neighbors: 1, find: 1 }[path], hits: path === "find" ? ["s0"] : [] }) });
  });
  const root = await openKbGraph(page);
  const canvas = root.getByTestId("semantic-graph-canvas");
  await expect(canvas).toHaveAttribute("data-graph-nodes", "3");
  await canvas.evaluate((el) => el.scrollIntoView({ block: "center" }));
  for (const [id, name, count] of [["s0", "このノードを外す", "2"], ["s1", "隣接を展開", "3"]]) {
    const at = await settledNode(canvas, id);
    await page.mouse.click(at.x, at.y, { button: "right" });
    await page.getByRole("menuitem", { name, exact: true }).click();
    await expect(canvas).toHaveAttribute("data-graph-nodes", count);
  }
  await page.locator("#graph-type").click();
  await page.getByRole("option", { name: /資料/ }).click();
  await root.getByRole("searchbox").fill("s0");
  await expect(root.getByTestId("graph-find-nav")).toContainText("1 / 1");
  await expect(root.getByText(/図に出せるのは 3 件まで/)).toBeVisible();
  // 見せられないものは選ばず、絞り込みも解かない。
  await expect(page.locator("#graph-type")).toContainText("資料");
  await expect(root.getByRole("complementary", { name: "詳細" })).toContainText("図または一覧でエンティティや関係を選んでください。");
});

test("続きが通信障害で失敗しても図と選択を残し、「再試行」で足せる（D-7176）", { tag: "@responsive" }, async ({ page, isMobile }) => {
  await setupGraphSearch(page);
  let status = 200;
  const sent: unknown[] = [];
  await page.route("**/graph/search", (route) => {
    const body = route.request().postDataJSON();
    sent.push(body.limit);
    if (status !== 200) return route.fulfill({ status, json: { data: null, error_messages: ["合成のエラーです。"], warning_messages: [] } });
    const nodes = Array.from({ length: body.limit ?? 3 }, (_, i) => ({ id: "s" + i, label: "合成 " + i, kb_id: "kb-A", kb_name: "A",
      build_id: "v1", type_id: null, type_name: i % 2 ? "資料" : "部署", color_role: i % 2 ? "group" : "primary", ranks: {}, evidence_ids: [] }));
    return route.fulfill({ json: apiEnvelope({ ...nothing, strategy: "browse", nodes, total: 9, next_limit: nodes.length < 9 ? nodes.length + 3 : null }) });
  });
  const root = await openKbGraph(page);
  const list = root.getByRole("tab", { name: "図の一覧", exact: true });
  await list.click();
  await page.locator("#graph-type").click();
  await page.getByRole("option", { name: /部署/ }).click();
  await listItem(page, "合成 2").click();
  if (isMobile) await page.getByRole("dialog", { name: "詳細" }).getByRole("button", { name: "詳細を閉じる" }).click();
  const more = root.getByRole("button", { name: /^さらに表示/ });
  const retry = root.getByRole("button", { name: "再試行" });
  status = 503;
  sent.length = 0;
  await more.click();
  await expect(retry).toBeVisible();
  await expect(list).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#graph-type")).toContainText("部署");
  await expect(listItem(page, "合成 2")).toBeVisible();
  if (!isMobile) await expect(root.getByRole("complementary", { name: "詳細" })).toContainText("合成 2");
  await expectNoPageOverflow(page);
  status = 200;
  await retry.focus();
  await retry.press("Enter");
  await expect(listItem(page, "合成 4")).toBeVisible();
  await expect(retry).toHaveCount(0);
  await expect(page.locator("#graph-stats")).toBeFocused();
  expect(sent).toEqual([6, 6]);
  // 続きが無くなってボタンが消えるときは、件数の行へフォーカスを移す。
  await more.focus();
  await more.press("Enter");
  await expect(more).toHaveCount(0);
  await expect(page.locator("#graph-stats")).toBeFocused();
  // 対象の範囲外になったら、図を消す（画面そのものの権限を失ったときは、アプリが「権限がありません」の画面へ移す）。
  await list.click();
  await listItem(page, "合成 2").click();
  await page.route("**/graph/neighbors", (route) => route.fulfill({
    status: 403, json: { data: null, error_code: "RAG_SCOPE_FORBIDDEN", error_messages: ["対象の範囲外です。"], warning_messages: [] } }));
  await page.getByRole("button", { name: "隣接を展開", exact: true }).click();
  await expect(retry).toBeVisible();
  await expect(root.getByTestId("graph-list")).toHaveCount(0);
});

test("力学の配置では、固定したノードがあっても足したノードの位置がずれない（D-7176）", async ({ page, isMobile }) => {
  test.skip(isMobile, "右クリックのメニューで確かめる");
  const { canvas } = await searchedGraph(page);
  await page.getByTestId("semantic-graph-layout").click();
  await page.getByRole("option", { name: "力学", exact: true }).click();
  const menu = async (name: string) => {
    const at = await settledNode(canvas, "n0");
    await page.mouse.click(at.x, at.y, { button: "right" });
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  const place = () => canvas.evaluate((el) => {
    const cy = (el.firstElementChild as HTMLElement & { _cyreg: { cy: import("cytoscape").Core } })._cyreg.cy;
    const { x, y } = cy.getElementById("n8").position();
    return [Math.round(x), Math.round(y)];
  });
  const expanded = async () => {
    await menu("隣接を展開");
    await expect(canvas).toHaveAttribute("data-graph-nodes", "9");
    return place();
  };
  const free = await expanded();
  await menu("展開を折りたたむ");
  await expect(canvas).toHaveAttribute("data-graph-nodes", "8");
  await menu("位置を固定");
  expect(await expanded()).toEqual(free);
});

test("隣を出し終えたエンティティを「展開できます」と案内しない（D-7176）", async ({ page, isMobile }) => {
  test.skip(isMobile, "右クリックのメニューで確かめる");
  const { canvas } = await searchedGraph(page);
  const menu = async () => {
    const at = await settledNode(canvas, "n0");
    await page.mouse.click(at.x, at.y, { button: "right" });
    return page.getByRole("menuitem", { name: "隣接を展開", exact: true });
  };
  await (await menu()).click();
  await expect(canvas).toHaveAttribute("data-graph-nodes", "9");
  // 続きがある間は出す。
  await (await menu()).click();
  await expect(canvas).toHaveAttribute("data-graph-nodes", "10");
  await expect(await menu()).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "展開を折りたたむ", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  // 向きを変えれば、まだ展開していない。
  await page.locator("#graph-direction").click();
  await page.getByRole("option", { name: "入る関係" }).click();
  await expect(await menu()).toBeVisible();
});

test("Graph の図の中で名前を探し、図に無いエンティティも足して寄せる（D-7176）", { tag: "@responsive" }, async ({ page }) => {
  await setupGraphSearch(page);
  const sent: Record<string, unknown>[] = [];
  await page.route("**/api/knowledge-bases/kb-A/graph/find", (route) => {
    const body = route.request().postDataJSON();
    sent.push(body);
    const item = (id: string, label: string) => ({ id, label, kb_id: "kb-A", kb_name: "ナレッジベース A", build_id: "build-a",
      type_id: null, type_name: "資料", color_role: "group", ranks: {}, evidence_ids: [] });
    const none = body.name === "該当なし";
    const hits = none ? [] : ["n1", "h1", ...(body.limit ? ["h2"] : [])];
    return route.fulfill({ json: apiEnvelope({
      nodes: none ? [] : [item("n1", "担当者 A"), item("h1", "担当の合成 1"), ...(body.limit ? [item("h2", "担当の合成 2")] : []), item("z", "つながる相手")],
      edges: none ? [] : [{ ...item("x1", ""), source: "h1", target: "n0" }, { ...item("x2", ""), source: "h1", target: "z" }],
      evidence: [], paths: [], partial: false, truncated: false, strategy: "browse", hits,
      total: none ? 0 : 3, next_limit: none || body.limit ? null : 100, max_nodes: 1000,
    }) });
  });
  const root = await openKbGraph(page);
  const canvas = root.getByTestId("semantic-graph-canvas");
  await expect(canvas).toHaveAttribute("data-graph-nodes", "6");
  const find = root.getByTestId("graph-find").getByRole("searchbox");
  if (!await find.isVisible()) await root.locator(".pr-graph-tools-toggle").click();
  await find.fill("担当");
  const nav = root.getByTestId("graph-find-nav");
  await expect(nav).toContainText("1 / 3");
  // 図に無い当たりは足し、当たっていない相手は足さない。
  await expect(canvas).toHaveAttribute("data-graph-nodes", "7");
  await nav.getByRole("button", { name: "次の一致へ" }).click();
  await expect(nav).toContainText("2 / 3");
  // 読んでいない当たりは、続きを読んでから移る。
  const next = nav.getByRole("button", { name: "次の一致へ" });
  await next.focus();
  await next.press("Enter");
  await expect(nav).toContainText("3 / 3");
  await expect(canvas).toHaveAttribute("data-graph-nodes", "8");
  await expect(next).toBeFocused();
  expect(sent).toEqual([{ name: "担当" }, { name: "担当", limit: 100 }]);
  await expect(page.getByRole("dialog", { name: "詳細" })).toHaveCount(0);
  await find.fill("該当なし");
  await expect(nav).toContainText("一致なし");
  // 名前を消したら、足した分も外す。
  await find.fill("");
  await expect(canvas).toHaveAttribute("data-graph-nodes", "6");
  await expectNoPageOverflow(page);
});

/** 全部で 9 件・最初 3 件・続き 2 件・上限 7 件の図を開き、1 件の隣を展開する（合わせて 4 件）。 */
async function openLimitedGraph(page: Page) {
  await setupGraphSearch(page);
  const sent: Record<string, unknown>[] = [];
  const server = { version: "v1" };
  await page.route("**/api/graph/search", (route) => {
    const body = route.request().postDataJSON();
    sent.push(body);
    const count = body.limit ?? 3;
    return route.fulfill({ json: apiEnvelope({
      nodes: Array.from({ length: count }, (_, i) => ({ id: "s" + i, label: "合成 " + i, kb_id: "kb-A", kb_name: "A", build_id: server.version,
        type_name: "資料", color_role: "primary", ranks: {}, evidence_ids: ["s"] })),
      edges: Array.from({ length: count - 1 }, (_, i) => ({ id: "l" + i, source: "s0", target: "s" + (i + 1), kb_id: "kb-A", kb_name: "A",
        build_id: server.version, type_name: "参照", evidence_ids: ["s"] })),
      evidence: [{ id: "s", kb_id: "kb-A", build_id: server.version, document_id: "d", chunk_set_id: "c", chunk_id: "x", text: "合成の原文", element_ids: [] }],
      paths: [], strategy: "browse", truncated: false, partial: false, total: 9, max_nodes: 7, next_limit: count < 7 ? count + 2 : null,
    }) });
  });
  await page.route("**/api/graph/neighbors", (route) => route.fulfill({ json: apiEnvelope({
    nodes: ["s1", "far"].map((id) => ({ id, label: id === "far" ? "合成の隣" : "合成 1", kb_id: "kb-A", kb_name: "A", build_id: "v1",
      type_name: "資料", color_role: "primary", ranks: {}, evidence_ids: [] })),
    edges: [{ id: "f", source: "s1", target: "far", kb_id: "kb-A", kb_name: "A", build_id: "v1", type_name: "参照", evidence_ids: [] }],
    evidence: [], paths: [], strategy: "traversal", truncated: false, partial: false, total: 1, max_nodes: 7, next_limit: null,
  }) }));
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.getByRole("button", { name: "全体を表示", exact: true }).click();
  const canvas = page.getByTestId("semantic-graph-canvas");
  const stats = page.locator(".pr-graph-hint");
  await expect(stats).toHaveText("エンティティ 9 件中 3 件 ・ 関係 2 件 ・ 原文 1 件");
  const more = page.getByRole("button", { name: /^さらに表示/ });
  await expect(more).toHaveText("さらに表示（残り 6 件）");
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  await listItem(page, "合成 1").click();
  await page.getByRole("button", { name: "隣接を展開", exact: true }).click();
  await expect(listItem(page, "合成の隣")).toBeVisible();
  await page.getByRole("tab", { name: "関係図", exact: true }).click();
  await expect(canvas).toHaveAttribute("data-graph-nodes", "4");
  return { canvas, more, stats, sent, server };
}

test("続きは件数を増やして図に足し、展開した枝と前からあるノードの位置を保つ（D-7176）", { tag: "@responsive" }, async ({ page, isMobile }) => {
  const { canvas, more, stats, sent } = await openLimitedGraph(page);
  // 続きのボタンだけの段を作らず、件数と同じ段に置く。
  const middle = async (target: Locator) => { const box = (await target.boundingBox())!; return box.y + box.height / 2; };
  if (!isMobile) expect(Math.abs(await middle(more) - await middle(stats))).toBeLessThan(2);
  // 力学の配置でも、足した後に前からあるノードを動かさない。
  await page.getByTestId("semantic-graph-layout").click();
  await page.getByRole("option", { name: "力学", exact: true }).click();
  await settledNode(canvas, "far");
  const positions = () => canvas.evaluate((el) => {
    const cy = (el.firstElementChild as HTMLElement & { _cyreg: { cy: import("cytoscape").Core } })._cyreg.cy;
    return ["s0", "s1", "s2", "far"].map((id) => ({ ...cy.getElementById(id).position() }));
  });
  const before = await positions();
  await more.click();
  await expect(stats).toContainText("9 件中 6 件");
  await expect(canvas).toHaveAttribute("data-graph-nodes", "6");
  expect(await positions()).toEqual(before);
  expect(sent.at(-1)).toMatchObject({ mode: "browse", limit: 5 });
});

test("図の上限までの空きの分だけ足し、理由を出す。枝を折りたたむかノードを外すと続けられる（D-7176）", { tag: "@responsive" }, async ({ page, isMobile }) => {
  const { canvas, more, stats, server } = await openLimitedGraph(page);
  await more.click();
  await expect(canvas).toHaveAttribute("data-graph-nodes", "6");
  await more.click();
  const limit = page.getByText("図に出せるのは 7 件までです。枝を折りたたむかノードを外すと、続きを表示できます。");
  await expect(limit).toBeVisible();
  await expect(page.getByText("一部を読み切れなかったため")).toHaveCount(0);
  await expect(canvas).toHaveAttribute("data-graph-nodes", "7");
  await expect(more).toHaveText("さらに表示（残り 2 件）");
  await expect(more).toBeDisabled();
  await expect(more).toHaveAccessibleDescription(/図に出せるのは 7 件まで/);
  await expect(page.locator("#graph-stats")).toBeFocused();
  if (!isMobile) {
    const at = await settledNode(canvas, "far");
    await page.mouse.click(at.x, at.y, { button: "right" });
    await page.getByRole("menuitem", { name: "このノードを外す" }).click();
    await expect(limit).toHaveCount(0);
    await expect(more).toBeEnabled();
    await page.getByRole("button", { name: "非表示の項目を戻す" }).click();
    await expect(more).toBeDisabled();
  }
  // 版が替わったら混ぜずに作り直す。
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  await listItem(page, "合成 1").click();
  await moreAction(page, "展開を折りたたむ");
  if (isMobile) await page.getByRole("dialog", { name: "詳細" }).getByRole("button", { name: "詳細を閉じる" }).click();
  await page.getByRole("tab", { name: "関係図", exact: true }).click();
  await expect(more).toBeEnabled();
  server.version = "v2";
  await more.click();
  await expect(canvas).toHaveAttribute("data-graph-nodes", "7");
  await expect(stats).toContainText("9 件中 7 件");
  await expect(more).toHaveCount(0);
  await expectNoPageOverflow(page);
});

test("ファイルを選ぶと検索し直し、選んでいないファイルの隣を見分けて、画面を行き来しても残す（D-7187）", { tag: "@responsive" }, async ({ page, isMobile }) => {
  const { calls, scenario } = await setupGraphSearch(page);
  scenario.sourceName = "合成資料.md";
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-input").fill("合成の質問");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  const field = page.locator("#file-scope");
  await expect(field).toHaveText(/すべてのファイル/);
  await field.click();
  // 名前の順。名前を出せないファイルも選べる。
  const options = page.getByRole("listbox", { name: "ファイル" }).getByRole("option");
  await expect(options).toHaveText([/ファイル名なし.*2 件/, /合成の手引き\.md.*6 件/]);
  await options.nth(1).click();
  await options.nth(0).click();
  await options.nth(0).click();
  // 選び終えるまで検索しない。
  expect(calls).toHaveLength(1);
  await page.getByRole("button", { name: "完了", exact: true }).click();
  await expect.poll(() => calls.length).toBe(2);
  expect(calls[1].body).toMatchObject({ mode: "question", question: "合成の質問", document_ids: ["doc-A"] });
  await expect(field).toHaveText(/合成の手引き\.md/);
  await expect(field).toBeFocused();
  // 何も変えずに閉じたら、検索し直さない。
  await field.click();
  await page.keyboard.press("Escape");
  await expect(field).toBeFocused();
  expect(calls).toHaveLength(2);
  // 別のファイルの隣は、凡例・種類の絞り込み・一覧で見分けられる。
  await expect(page.getByTestId("semantic-graph-node-kinds")).toContainText("選んでいないファイル 2");
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  await expect(page.getByTestId("graph-list").getByText(/選んでいないファイル/).first()).toBeAttached();
  await expectNoPageOverflow(page);
  // 詳細から、隣のファイルも選べる。
  await page.locator("#graph-type").click();
  await page.getByRole("option", { name: "選んでいないファイル" }).click();
  await page.getByTestId("graph-list").getByRole("button").first().click();
  await page.getByRole("tab", { name: /根拠の原文/ }).click();
  await page.getByRole("button", { name: /^このファイルを選ぶ/ }).last().click();
  await expect.poll(() => calls.length).toBe(3);
  expect(calls[2].body.document_ids).toEqual(["doc-A", "doc-B"]);
  if (isMobile) await expect(page.getByRole("dialog")).toHaveCount(0);
  // 画面を離れて戻っても選択は残り、次の検索に使う。
  await page.goto("/wiki-search");
  await page.goto("/graph-search");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await expect.poll(() => calls.length).toBe(4);
  expect(calls[3].body.document_ids).toEqual(["doc-A", "doc-B"]);
  // プロファイルを変えると外れ、戻しても戻らない。
  await selectSearchAnswerProfile(page, "検索設定 B");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await expect.poll(() => calls.length).toBe(5);
  expect(calls[4].body).not.toHaveProperty("document_ids");
});

test("選んだファイルで見つからない・失敗したときも、ファイルの欄から選び直せる（D-7187）", async ({ page }) => {
  const { calls, scenario } = await setupGraphSearch(page);
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.getByRole("button", { name: "全体を表示" }).click();
  const field = page.locator("#file-scope");
  const choose = async () => {
    await field.click();
    await page.getByRole("option", { name: /合成の手引き/ }).click();
    await page.keyboard.press("Escape");
  };
  await expect(page.getByTestId("semantic-graph-canvas")).toBeVisible();
  scenario.empty = true;
  await choose();
  await expect(page.getByText("選んだファイルの中では見つかりませんでした。ファイルを変えるか、外してください。")).toBeVisible();
  expect(calls[1].body).toMatchObject({ mode: "browse", document_ids: ["doc-A"] });
  scenario.empty = false;
  scenario.error = true;
  await page.getByRole("button", { name: "全体を表示" }).click();
  await expect(page.getByText("対象がありません。")).toBeVisible();
  scenario.error = false;
  await page.getByTestId("file-scope").getByRole("button", { name: /合成の手引き.*外す/ }).click();
  await expect(page.getByTestId("semantic-graph-canvas")).toBeVisible();
  expect(calls.at(-1)!.body).not.toHaveProperty("document_ids");
});

test("前の対象の応答が遅れて届いても、いまの対象のファイルの候補を替えない（D-7187）", async ({ page }) => {
  await setupGraphSearch(page);
  let release!: () => void;
  const pause = new Promise<void>((resolve) => { release = resolve; });
  let first = true;
  await page.route("**/graph/search", async (route) => {
    if (!first) return route.fallback();
    first = false;
    await pause;
    return route.fulfill({ json: apiEnvelope({ source_labels: {}, files: [{ id: "old", name: "前の対象.md", count: 9 }], max_nodes: 1000, total: 0,
      next_limit: null, nodes: [], edges: [], evidence: [], paths: [], partial: false, truncated: false, sources: [], strategy: "graph" }) });
  });
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.getByRole("button", { name: "全体を表示" }).click();
  await selectSearchAnswerProfile(page, "検索設定 B");
  await page.getByRole("button", { name: "全体を表示" }).click();
  await expect(page.getByTestId("semantic-graph-canvas")).toBeVisible();
  const late = page.waitForResponse((response) => response.url().endsWith("/graph/search"));
  release();
  await late;
  await page.locator("#file-scope").click();
  await expect(page.getByRole("option", { name: /合成の手引き/ })).toBeVisible();
  await expect(page.getByRole("option", { name: /前の対象/ })).toHaveCount(0);
});

test("最後のファイルを外した検索が失敗しても、ファイルの欄とフォーカスが残る（D-7187）", async ({ page }) => {
  const { scenario } = await setupGraphSearch(page);
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.getByRole("button", { name: "全体を表示" }).click();
  const field = page.locator("#file-scope");
  await field.click();
  await page.getByRole("option", { name: /合成の手引き/ }).click();
  await page.keyboard.press("Escape");
  await expect(field).toHaveText(/合成の手引き/);
  scenario.error = true;
  await page.getByTestId("file-scope").getByRole("button", { name: /合成の手引き.*外す/ }).click();
  await expect(page.getByText("対象がありません。")).toBeVisible();
  await expect(field).toHaveText(/すべてのファイル/);
  await expect(field).toBeFocused();
  // 失敗した画面で選び直して、もう一度失敗しても同じ。
  await field.click();
  await page.getByRole("option", { name: /合成の手引き/ }).click();
  const again = page.waitForResponse((response) => response.url().endsWith("/graph/search"));
  await page.keyboard.press("Escape");
  await again;
  await expect(field).toHaveText(/合成の手引き/);
  await expect(field).toBeEnabled();
  await expect(field).toBeFocused();
});

test("上限に達すると別のファイルを選べず、理由を出す（D-7187）", async ({ page }) => {
  const { calls } = await setupGraphSearch(page);
  await page.route("**/graph/profiles/**/scope", (route) => route.fulfill({ json: apiEnvelope({ knowledge_bases: [{ id: "kb-A", name: "ナレッジベース A" }, { id: "kb-B", name: "ナレッジベース B" }], file_limit: 1 }) }));
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.getByRole("button", { name: "全体を表示" }).click();
  await page.locator("#file-scope").click();
  await page.getByRole("option", { name: /合成の手引き/ }).click();
  await expect(page.getByText("1 / 1 件（上限）")).toBeVisible();
  await page.getByRole("option", { name: /ファイル名なし/ }).click();
  await expect(page.getByRole("option", { name: /ファイル名なし/ })).toHaveAttribute("aria-selected", "false");
  await page.keyboard.press("Escape");
  await expect(page.getByText("一度に選べるファイルは 1 件までです。別のファイルを選ぶときは、どれかを外してください。")).toBeVisible();
  await expect.poll(() => calls.length).toBe(2);
  expect(calls[1].body.document_ids).toEqual(["doc-A"]);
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

test("認証情報が原因の失敗は、開ける人には導線を、開けない人には依頼を案内する（D-7199）", { tag: "@responsive" }, async ({ page }) => {
  const { scenario } = await setupGraphSearch(page);
  scenario.credential = true;
  const search = async () => {
    await page.goto("/graph-search");
    await selectSearchAnswerProfile(page, "検索設定 A");
    await page.locator("#graph-input").fill("研修計画の担当者は誰ですか");
    await page.getByRole("button", { name: "検索", exact: true }).click();
  };
  await search();
  const failure = page.getByRole("alert").filter({ hasText: "Graph の認証情報を使えないため" });
  await expect(failure.getByRole("link", { name: "Graph Credential を開く" })).toHaveAttribute("href", "/settings/graph-credential");
  await expectNoPageOverflow(page);
  // 連絡に使う技術的な情報は、閉じた「詳細」に残す。
  const code = failure.getByText("GRAPH_CREDENTIAL_UNAVAILABLE");
  await expect(code).toBeHidden();
  await failure.getByText("詳細", { exact: true }).click();
  await expect(code).toBeVisible();
  scenario.credential = false;
  await failure.getByRole("button", { name: "再試行" }).click();
  await expect(page.getByRole("tab", { name: /^原文/ })).toBeVisible();

  scenario.credential = true;
  await mockAuthUser(page, dbUser({ permissions: ["menu.graph_search"] }));
  await search();
  await expect(failure).toContainText("Production Ready RAG");
  await expect(failure.getByRole("link")).toHaveCount(0);
});

test("Wiki の権限だけでは Graph 検索を開けない", async ({ page }) => {
  const { calls } = await setupGraphSearch(page);
  await mockAuthUser(page, dbUser({ permissions: ["menu.wiki_search"] }));
  await page.goto("/graph-search");
  await expect(page.getByRole("link", { name: "Graph 検索" })).toHaveCount(0);
  await expect(page.locator("#graph-input")).toHaveCount(0);
  expect(calls).toEqual([]);
});

test("Graph で選んだファイルを新しいチャットに持ち込み、外せる（D-7188）", { tag: "@responsive" }, async ({ page }) => {
  const { scenario } = await setupGraphSearch(page);
  scenario.sourceName = "合成資料.md";
  await mockAgentChat(page);
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-input").fill("研修計画の担当者は誰ですか");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await page.locator("#file-scope").click();
  await page.getByRole("listbox", { name: "ファイル" }).getByRole("option", { name: /合成の手引き\.md/ }).click();
  await page.getByRole("button", { name: "完了", exact: true }).click();
  await expect(page.locator("#file-scope")).toHaveText(/合成の手引き\.md/);
  await page.getByRole("button", { name: "チャットで質問する" }).click();
  await expect(page).toHaveURL(/\/chat$/);
  await expect(page.locator("#chat-agent")).toContainText("資料への質問");
  const selected = page.getByTestId("chat-selected-files");
  await expect(selected.getByRole("listitem")).toHaveText(["合成の手引き.md"]);
  await expect(selected.getByTestId("selected-sources-count")).toHaveText("1 件");
  await expectNoPageOverflow(page);
  await selected.getByRole("button", { name: "合成の手引き.mdを外す" }).click();
  await expect(selected).toHaveCount(0);
});

test("過去の質問の編集の途中でも、書きかけの質問と選んだファイルで新しいチャットを始める（#7236）", async ({ page }) => {
  const { scenario } = await setupGraphSearch(page);
  scenario.sourceName = "合成資料.md";
  await mockAgentChat(page);
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.getByRole("button", { name: "全体を表示", exact: true }).click();
  // チャットで過去の質問を編集している途中で、この画面に来ている。
  await page.evaluate(() => {
    const save = (field: string, value: unknown) =>
      sessionStorage.setItem(`production-ready-agent.workspace.v1:${field}`, JSON.stringify({ value, expiresAt: Date.now() + 3_600_000 }));
    save("chat.draft", "編集中の質問");
    save("chat.questionEdit", {
      conversationId: "conv-1", turnId: "q-1", parentId: null, attachments: [], previousDraft: "書きかけの質問",
      previousAttachments: [], previousModel: { conversationId: "", modelId: "", carried: false }, notes: [],
      previousExtras: { includePersonal: true },
    });
    save("chat.includePersonalDocuments", false);
  });
  await page.locator("#file-scope").click();
  await page.getByRole("listbox", { name: "ファイル" }).getByRole("option", { name: /合成の手引き\.md/ }).click();
  await page.getByRole("button", { name: "完了", exact: true }).click();
  await page.getByRole("button", { name: "チャットで質問する" }).click();
  await expect(page.getByRole("textbox", { name: "質問", exact: true })).toHaveValue("書きかけの質問");
  await expect(page.getByTestId("chat-selected-files").getByRole("listitem")).toHaveText(["合成の手引き.md"]);
  // 「個人用の資料も検索」も、編集の前（オン＝既定なので保存しない）に戻す（#7274）。
  expect(await page.evaluate(() => sessionStorage.getItem("production-ready-agent.workspace.v1:chat.includePersonalDocuments"))).toBeNull();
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

test("放射状は中心が決まるまで並びを保って右の説明で待ち、1 つ選ぶと並べる（D-7176）", { tag: "@responsive" }, async ({ page, isMobile }) => {
  const { canvas } = await searchedGraph(page);
  const layout = page.getByTestId("semantic-graph-layout");
  const hint = page.getByTestId("semantic-graph-layout-hint");
  const positions = () => canvas.evaluate((el) => {
    const cy = (el.firstElementChild as HTMLElement & { _cyreg: { cy: import("cytoscape").Core } })._cyreg.cy;
    return cy.nodes().map((node) => [node.id(), Math.round(node.position().x), Math.round(node.position().y)]);
  });
  const pick = async () => {
    await layout.click();
    const option = page.getByRole("option", { name: "放射状", exact: true });
    // 一覧には名前だけを出し、いつでも選べる。
    await expect(option).toHaveText("放射状");
    await expect(option).toBeEnabled();
    await option.click();
  };
  const select = async (id: string) => {
    const at = await settledNode(canvas, id);
    await page.mouse.click(at.x, at.y);
    if (!isMobile) return;
    const sheet = page.getByRole("dialog", { name: "詳細" });
    await sheet.getByRole("button", { name: "詳細を閉じる" }).click();
    await expect(sheet).toHaveCount(0);
  };
  const before = await positions();
  await pick();
  await expect(layout).toContainText("放射状");
  await expect(hint).toBeVisible();
  await expect(page.getByRole("status").filter({ has: hint })).toHaveCount(1);
  await expect(layout).toHaveAccessibleDescription(await hint.innerText());
  expect(await positions()).toEqual(before);
  if (!isMobile) {
    const [field, text] = [(await layout.boundingBox())!, (await hint.boundingBox())!];
    expect(text.x).toBeGreaterThan(field.x + field.width);
    expect(Math.abs(text.y + text.height / 2 - field.y - field.height / 2)).toBeLessThan(3);
  }
  await expectNoPageOverflow(page);
  await select("n1");
  await expect(hint).toHaveCount(0);
  await expect.poll(positions).not.toEqual(before);
  await settledNode(canvas, "n1");
  const first = await positions();
  // 並んだ後は、ほかを選んでも中心を変えない。「放射状」を選び直すと替わる。
  await select("n0");
  await settledNode(canvas, "n0");
  expect(await positions()).toEqual(first);
  await pick();
  await expect.poll(positions).not.toEqual(first);
  await expect(hint).toHaveCount(0);
  // 開き直したときも、中心が決まるまで同じ説明で待つ。
  await page.reload();
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await expect(layout).toContainText("放射状");
  await expect(hint).toBeVisible();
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
  const root = await openKbGraph(page);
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
  const root = await openKbGraph(page);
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
  // 全画面を閉じると、共通の行リストの上限（35rem）に戻る。
  await expect.poll(() => list.evaluate((el) => el.clientHeight / parseFloat(getComputedStyle(document.documentElement).fontSize))).toBeLessThanOrEqual(35);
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
  // ファイルは結果の上の欄で絞る（#7187）。ここでは原文と関係だけを絞る。
  await expect(page.locator("#graph-source-document")).toHaveCount(0);
  await page.locator("#graph-source-chunk").click();
  await page.getByRole("option", { name: /合成資料.md.*#2.*ナレッジベース B/ }).click();
  await page.keyboard.press("Escape");
  await expect(list.getByRole("button")).toHaveCount(3);
  await expect(list).not.toContainText("ナレッジベース A");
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
  expect(calls.map((call) => call.path)).toEqual(["/api/graph/search"]);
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
  // 力学の並びは毎回変わり、「→」の先にノードが無いことがあるので、乱数をそろえる。
  await page.addInitScript(seedVisualLayout);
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

test("原文の Markdown の表を、原文の一覧と根拠の原文で表として出す（#7682）", { tag: "@responsive" }, async ({ page }) => {
  const { scenario } = await setupGraphSearch(page);
  scenario.sourceText = "3 章 連絡先\n| 係 | 担当曜日 | 内線 |\n| --- | --- | --- |\n| 受付 | 月曜 | 1201 |\n| 点検 | 火曜 | 1302 |";
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-input").fill("点検の担当曜日は");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await page.getByRole("tab", { name: /^原文/ }).click();
  const source = page.getByRole("tabpanel", { name: /^原文/ }).getByRole("article").first();
  await expect(source.getByRole("row")).toHaveText(["係担当曜日内線", "受付月曜1201", "点検火曜1302"]);
  await expect(source).toContainText("3 章 連絡先");
  await expect(source).not.toContainText(/\||---/);
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  await listItem(page, "企画部").click();
  await page.getByRole("tab", { name: /根拠の原文/ }).click();
  await expect(page.getByRole("tabpanel", { name: /根拠の原文/ }).getByRole("row")).toHaveCount(3);
  await expectNoPageOverflow(page);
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
  test.setTimeout(90_000); // 画面を 6 回開く。
  const { calls } = await setupGraphSearch(page);
  const layout = page.getByTestId("semantic-graph-layout");
  const show = async (inKb: boolean, expected: string) => {
    if (inKb) await openKbGraph(page);
    else {
      await page.goto("/graph-search");
      await selectSearchAnswerProfile(page, "検索設定 A");
      await page.locator("#graph-kb").click();
      await page.getByRole("option", { name: "ナレッジベース A" }).click();
      await page.getByRole("button", { name: "全体を表示" }).click();
    }
    await expect(layout).toContainText(expected);
  };
  const change = async (name: string) => {
    const count = calls.length;
    await layout.click();
    await page.getByRole("option", { name, exact: true }).click();
    await expect(layout).toContainText(name);
    expect(calls).toHaveLength(count);
  };
  const saved = () => page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith("graph.layout.")).map(([, value]) => value));
  // 既定は力学（D-7176）。既定のままなら、選んだ値として保存しない。
  await show(false, "力学");
  expect(await saved()).toEqual([]);
  await change("円形");
  await show(true, "力学");
  // 前の既定と同じ「階層」も、選んだものなら残す。
  await change("階層");
  expect((await saved()).sort()).toEqual(["circle", "hierarchy"]);
  await show(false, "円形");
  await show(true, "階層");
  await mockAuthUser(page, { ...LOCAL_CURRENT_USER, user_uuid: "00000000-0000-0000-0000-000000000002" });
  await show(true, "力学");
  await show(false, "力学");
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

test("Graph が未構築のナレッジベースは、失敗の警告ではなく案内で名前を出す（#7672）", { tag: "@responsive" }, async ({ page }) => {
  const { scenario } = await setupGraphSearch(page);
  scenario.kbs.push(...["C", "D", "E"].map((key) => ({ id: "kb-" + key, name: "ナレッジベース " + key })));
  // 画面に名前の無いものは、案内に出さない。
  scenario.unbuilt = ["kb-B", "kb-unknown"];
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.getByRole("button", { name: "全体を表示", exact: true }).click();
  await expect(page.getByText("Graph が未構築のナレッジベースは含みません: ナレッジベース B", { exact: true })).toBeVisible();
  await expect(page.getByText("一部のナレッジベースの結果を取得できませんでした。")).toHaveCount(0);
  await expectNoPageOverflow(page);
  // 取得の失敗が重なったら、警告と案内の両方を 1 つの枠に出す。多い名前は件数にまとめる。
  Object.assign(scenario, { partial: true, unbuilt: ["kb-B", "kb-C", "kb-D", "kb-E"] });
  await page.getByRole("button", { name: "全体を表示", exact: true }).click();
  await expect(page.getByText("一部のナレッジベースの結果を取得できませんでした。")).toBeVisible();
  await expect(page.getByText("Graph が未構築のナレッジベースは含みません: ナレッジベース B、ナレッジベース C、ナレッジベース D ほか 1 件", { exact: true })).toBeVisible();
  await expectNoPageOverflow(page);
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
  const frames = card.locator(":scope > div > [data-surface-tint]");
  // 一部だけの範囲・読み切れなかった分の 2 件が同じ枠に入る。
  await expect(frames).toHaveCount(1);
  await expect(frames.getByRole("listitem")).toHaveCount(2);
  await expect(frames.getByText("一部を読み切れなかったため、途中までを表示しています。")).toBeVisible();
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

test("検索した原文を近い順に並べ、質問だけをチャットへ渡す（#7171）", { tag: "@responsive" }, async ({ page }) => {
  const { calls } = await setupGraphSearch(page);
  await mockAgentChat(page);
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
  await expect(page).toHaveURL(/\/chat$/);
  await expect(page.locator("#chat-agent")).toContainText("資料への質問");
  await expect(page.getByRole("textbox", { name: /質問/ }).first()).toHaveValue("研修計画の担当者は誰ですか");
  // ファイルを選んでいないので、通常の検索と Graph 検索の両方で答える。
  await expect(page.getByTestId("chat-selected-files")).toHaveCount(0);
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

test("隣の続きは、展開したときと同じ方向のときだけ出す（D-7176）", { tag: "@responsive" }, async ({ page, isMobile }) => {
  const { calls } = await searchedGraph(page);
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  const item = listItem(page, "企画部");
  const direction = page.locator("#graph-direction");
  const choose = async (name: string) => {
    await direction.click();
    await page.getByRole("option", { name, exact: true }).click();
  };
  await item.click();
  await choose("出る関係");
  await page.getByRole("button", { name: "隣接を展開", exact: true }).click();
  const body = { node_id: "n0", direction: "out", max_hops: 1, profile_id: "p-A" };
  await expect.poll(() => calls.at(-1)).toEqual({ path: "/api/graph/neighbors", body });
  if (isMobile) await item.click();
  const more = page.getByRole("button", { name: "さらに展開（残り 1 件）" });
  await expect(more).toBeVisible();
  await choose("入る関係");
  await expect(more).toHaveCount(0);
  await choose("出る関係");
  await more.click();
  await expect.poll(() => calls.at(-1)?.body).toEqual({ ...body, limit: 200 });
  await expectNoPageOverflow(page);
});

test.describe("図の画像比較", { tag: ["@responsive", "@visual"] }, () => {
  test.use({ deviceScaleFactor: 2, reducedMotion: "reduce" });
  test.describe.configure({ retries: 0 });
  for (const theme of ["light", "dark"] as const) {
    test(`graph ${theme}`, async ({ page, isMobile }) => {
      await page.setViewportSize(visualViewport(isMobile));
      await page.addInitScript((value) => {
        localStorage.setItem("production-ready-suite.ui", JSON.stringify({ state: { theme: value }, version: 0 }));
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
      await canvas.evaluate(stabilizeGraph, false);
      await expect(page).toHaveScreenshot(`graph-${theme}.png`, visualOptions);
    });
  }
});

// #7697: 経路を検索する前に「ありません」と出していた。
test("経路は、検索する前は選び方を、検索して無ければ無いことを出す", async ({ page }) => {
  const { scenario } = await setupGraphSearch(page);
  scenario.noPaths = true;
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-input").fill("合成の質問");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await page.getByRole("tab", { name: "経路", exact: true }).click();
  const panel = page.getByRole("tabpanel", { name: "経路" });
  await expect(panel.getByText("始点と終点を選んで検索してください。")).toBeVisible();
  await expect(panel.getByText(/経路がありません。/)).toHaveCount(0);
  for (const [id, label] of [["graph-from", "企画部"], ["graph-to", "研修計画"]]) {
    await page.locator("#" + id).click();
    await page.getByRole("option", { name: new RegExp(label) }).first().click();
  }
  await panel.getByRole("button", { name: "経路を検索", exact: true }).click();
  // 検索すると結果の最初のタブに戻る。
  await page.getByRole("tab", { name: "経路", exact: true }).click();
  await expect(panel.getByText("表示できる経路がありません。")).toBeVisible();
  await expect(panel.getByText("始点と終点を選んで検索してください。")).toHaveCount(0);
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
  await expect(page.getByText("始点と終点を選んで検索してください。")).toHaveCount(0);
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
  await row([page.locator("#graph-type"), button("出典と関係で絞り込む"), page.getByTestId("semantic-graph-layout")]);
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
  await page.getByRole("tab", { name: "関係図", exact: true }).click();
  await expect(canvas).toBeVisible();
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

test("詳細の下は主な操作とメニューだけにし、関係の詳細には「関係」のタブを出さない（#7153）", { tag: "@responsive" }, async ({ page, isMobile }) => {
  await searchedGraph(page);
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  await listItem(page, "企画部").click();
  const details = page.getByRole(isMobile ? "dialog" : "complementary", { name: "詳細" });
  const more = details.getByRole("button", { name: "その他の操作（企画部）" });
  await more.focus();
  await page.keyboard.press("Enter");
  // 図以外の表示では、中心に置く操作を出さない。
  await expect(page.getByRole("menuitem")).toHaveText(["経路を検索"]);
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

test("分類で絞ると検索と図に効き、分類の外の隣のファイルは見分けられる（D-7271）", { tag: "@responsive" }, async ({ page }) => {
  const { calls } = await setupGraphSearch(page);
  await mockCategories(page);
  await page.route("**/api/document-categories/outside", (route) => route.fulfill({ json: apiEnvelope({ document_ids: ["doc-B"] }) }));
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  const button = page.getByTestId("graph-category-button");
  await expect(button).toHaveText("分類: すべて");
  await button.click();
  const sheet = page.getByRole("dialog", { name: "文書の分類で絞り込む" });
  await chooseCategories(sheet, "大分類", "経理", "人事");
  await chooseCategories(sheet, "中分類", "経理 > 申請");
  await sheet.getByRole("button", { name: "完了", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await expect(button).toHaveText("分類: 経理、人事 / 申請");
  await expect(button).toBeFocused();
  await page.getByRole("button", { name: "全体を表示" }).click();
  await expect(page.getByTestId("semantic-graph-canvas")).toBeVisible();
  expect(calls.at(-1)!.body.filters).toEqual({ large_category: '[["経理"],["人事"]]', middle_category: '[["経理","申請"]]' });
  await expect(page.getByTestId("semantic-graph-node-kinds")).toContainText("選んでいないファイル");
  await expectNoPageOverflow(page);
  // 分類を外すと、次の検索から全体に戻る。
  await button.click();
  await sheet.getByRole("button", { name: "すべて外す" }).click();
  await sheet.getByRole("button", { name: "完了", exact: true }).click();
  await page.getByRole("button", { name: "全体を表示" }).click();
  await expect.poll(() => calls.at(-1)!.body.filters ?? {}).toEqual({});
});

test("「図の一覧」は広い画面で下端まで伸び、詳細を開いても高さが変わらない（#7524）", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "広い画面だけを見る");
  await page.setViewportSize({ width: 1440, height: 1500 });
  const { scenario } = await setupGraphSearch(page);
  scenario.manyKinds = true;
  await page.goto("/graph-search");
  await selectSearchAnswerProfile(page, "検索設定 A");
  await page.locator("#graph-input").fill("研修計画の担当者は誰ですか");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await page.getByRole("tab", { name: "図の一覧", exact: true }).click();
  await expect(page.getByTestId("graph-list")).toHaveAttribute("data-table-height", "viewport");
  await page.screenshot({ path: testInfo.outputPath("long.png") });
  await expect.poll(async () => (await measureMainList(page))?.contentHeight ?? 0).toBeGreaterThan(400);
  const list = (await measureMainList(page))!;
  expect(list.contentHeight, "表の中でスクロールする").toBeGreaterThan(list.height);
  expect(list.belowTable, "表の下の余白").toBeLessThanOrEqual(88);
  expect(list.belowPager, "ページ送りが画面の中にある").toBeGreaterThanOrEqual(0);
  await page.getByTestId("graph-list").getByRole("button").first().click();
  await expect.poll(async () => Math.abs((await measureMainList(page))!.height - list.height)).toBeLessThanOrEqual(2);
});
