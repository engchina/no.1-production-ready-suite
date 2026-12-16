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
  const scenario = { identity: false, empty: false, error: false, partial: false, kbs };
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
    const identity = { ...source, id: "same", source: "n2", target: "n6", type_id: null,
      type_name: null, same_identity: true, evidence_ids: ["ev-1", "ev-2"] };
    const evidence = [{ id: "ev-1", kb_id: "kb-A", build_id: "build-a", document_id: "doc-A", chunk_set_id: "v1", chunk_id: "01",
      element_ids: ["01"], text: "企画部の担当者 A は研修計画を作成し、申請書を提出します。" },
    { id: "ev-2", kb_id: "kb-B", build_id: "build-b", document_id: "doc-B", chunk_set_id: "v2", chunk_id: "02",
      element_ids: ["02"], text: "研修計画は月次報告を参照します。" }].slice(0, second ? 2 : 1);
    return ok({ nodes: scenario.empty ? [] : nodes, edges: scenario.empty ? [] : scenario.identity && second ? [...edges, identity] : edges, evidence: scenario.empty ? [] : evidence,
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

test("KB の訂正は下書きと公開を分け、古い図を消す", { tag: "@responsive" }, async ({ page }) => {
  await setupGraphSearch(page);
  const writes: Record<string, unknown>[] = [];
  const base = { item_id: "n0", kind: "node", build_id: "build-a", revision: 0, publication: "manual",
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
  await page.getByRole("tab", { name: "一覧", exact: true }).click();
  await page.getByRole("button", { name: /部署.*ナレッジベース A.*企画部/ }).click();
  await page.getByRole("button", { name: "訂正と履歴" }).click();
  const dialog = page.getByRole("dialog", { name: "訂正と履歴" });
  await dialog.locator("#edit-name").fill("新しい企画部");
  await dialog.locator("#edit-aliases").fill("企画\n担当部門");
  await dialog.getByRole("button", { name: "下書きに保存" }).click();
  await expectNoPageOverflow(page);
  expect(writes).toHaveLength(0);
  await page.getByRole("alertdialog").getByRole("button", { name: "キャンセル" }).click();
  await dialog.getByRole("button", { name: "下書きに保存" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "下書きに保存" }).click();
  await expect(dialog.getByText("下書きを保存しました。")).toBeVisible();
  expect(writes).toMatchObject([{ item_id: "n0", build_id: "build-a", expected_revision: 0, expected_publication: "manual",
    edit: { name: "新しい企画部", aliases: ["企画", "担当部門"] } }]);
  await dialog.getByRole("button", { name: "下書きを公開" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "下書きを公開" }).click();
  await expect(dialog.getByText(/公開しました。閉じて/)).toBeVisible();
  await expect(dialog.getByText(/更新者 合成管理者 A/)).toBeVisible();
  await expect(dialog.getByText(/更新者 （削除済みのユーザー）/)).toBeVisible();
  expect(writes[1]).toEqual({ build_id: "build-a", item_id: "n0", expected_revision: 1 });
  await page.keyboard.press("Escape");
  await expect(root.getByRole("tab", { name: "一覧" })).toHaveCount(0);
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
  await page.getByRole("tab", { name: "一覧", exact: true }).click();
  await page.getByRole("button", { name: /部署.*ナレッジベース A.*企画部/ }).click();
  await page.getByRole("button", { name: "訂正と履歴" }).click();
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
  await page.getByRole("tab", { name: "一覧", exact: true }).click();
  await page.getByRole("button", { name: /ナレッジベース A ↔ ナレッジベース B.*同一の対象/ }).click();
  await page.getByRole("tab", { name: /根拠の原文/ }).click();
  await expect(page.getByText(/企画部の担当者 A は/)).toBeVisible();
  await expect(page.getByText(/研修計画は月次報告/)).toBeVisible();
  await expectNoPageOverflow(page);
});
