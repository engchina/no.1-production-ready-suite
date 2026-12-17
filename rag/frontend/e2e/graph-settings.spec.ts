import { expect, test, type Page } from "./fixtures/test";
import { apiEnvelope, dbUser, expectNoPageOverflow, mockAuthUser, mockLocalAuth } from "./_helpers";

async function setupGraph(page: Page, options: { role?: string; archived?: boolean; other?: boolean; conflict?: boolean; readOnly?: boolean; empty?: boolean; initial?: boolean; revoked?: 403 | 404 } = {}) {
  await mockLocalAuth(page);
  if (options.role) await mockAuthUser(page, dbUser({
    permissions: ["menu.knowledge_bases", options.role === "manager" ? "rag.knowledge_bases.manage" : "rag.graph." + options.role],
    allowed_knowledge_base_ids: options.role === "manager" ? null : [options.other ? "kb-b" : "kb-a"],
  }));
  if (options.readOnly) await mockAuthUser(page, dbUser({ permissions: ["menu.knowledge_bases"], allowed_knowledge_base_ids: ["kb-a"] }));
  const now = "2026-06-15T00:00:00Z";
  const kb = {
    id: "kb-a", name: "ナレッジベース A", description: "合成データ", status: options.archived ? "ARCHIVED" : "ACTIVE", document_count: 3,
    indexed_document_count: 3, searchable_chunk_count: 6, error_document_count: 0, created_at: now, updated_at: now,
    archived_at: options.archived ? now : null, retrieval_config: {}, adapter_config: { version: 1, ingestion: {}, query: {} },
  };
  const config = {
    schema_version: 1, mode: "guided", publication: "automatic", map_relations: true, normalize_entities: true,
    entity_types: [{ id: "entity-a", name: "組織", examples: [], description: null }],
    relation_types: [], entity_mappings: [], relation_mappings: [], language: null,
    extraction_model_ref: null, embedding_model_ref: null,
  };
  let saved = options.initial
    ? { revision: 0, display_revision: 0, config: { ...config, mode: "automatic", entity_types: [] }, display: { roles: [] } }
    : { revision: 3, display_revision: 1, config, display: { roles: [] } };
  const requests: string[] = [];
  const changes: Record<string, unknown>[] = [];
  const scenario = { stale: false, countsVisible: true, previews: [] as Record<string, unknown>[] };
  await page.route("**/api/knowledge-bases?**", (route) => route.fulfill({ json: apiEnvelope({
    items: [kb, { ...kb, id: "kb-b", name: "ナレッジベース B" }], total: 2, offset: 0, limit: 50, has_next: false,
  }) }));
  await page.route("**/api/knowledge-bases/kb-a**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const ok = (data: unknown) => route.fulfill({ json: apiEnvelope(data) });
    if (path.includes("/graph/")) requests.push(req.method());
    if (path.endsWith("/overview")) return ok({
      published: options.initial ? null : { build_id: "build-a", generation: 2, config_revision: 2, published_at: now,
        document_count: 2, node_count: scenario.countsVisible ? 12 : null, edge_count: scenario.countsVisible ? 0 : null },
      active_build: null, document_count: 3, ready_count: 3, added_count: 1, removed_count: 0, changed_count: 1,
      change_reasons: options.initial ? [] : ["MEMBERSHIP", "CONTENT", "CONFIG"], publication: "automatic",
    });
    if (path.endsWith("/config/export")) return ok({ config, display: { roles: [] } });
    if (path.endsWith("/config/preview")) {
      scenario.previews.push(req.postDataJSON());
      return ok({
        update: { expected_revision: scenario.stale ? 4 : 3, expected_display_revision: 1,
          config: { ...config, publication: "manual", entity_types: [{ ...config.entity_types[0], name: "部署" },
            { id: "entity-b", name: "担当者", description: null, examples: [] }] }, display: { roles: [] } },
        changed_fields: ["publication", "entity_types"],
        entity_types: { added: ["担当者"], removed: [], changed: ["部署"] },
        relation_types: { added: [], removed: [], changed: [] },
      });
    }
    if (path.endsWith("/config")) {
      if (req.method() === "PUT") {
        const body = req.postDataJSON();
        changes.push(body);
        if (options.revoked) return route.fulfill({ status: options.revoked, json: { data: null, error_messages: ["アクセス拒否"], warning_messages: [] } });
        if (options.conflict) {
          saved = { ...saved, revision: 4 };
          return route.fulfill({ status: 409, json: { data: null, error_messages: ["競合"], warning_messages: [] } });
        }
        saved = { revision: 4, display_revision: 2, config: body.config, display: body.display };
      }
      return ok(saved);
    }
    if (path.endsWith("/builds")) {
      const items = options.empty ? [] : ["PUBLISHED", "FAILED"].map((state, i) => ({
        build_id: "build-" + i, config_revision: 3 - i, attempt: 1, actor_display_name: i ? null : "合成管理者 A", state,
        created_at: now, started_at: now, finished_at: now, error_code: i ? "SOURCE_CHANGED" : null,
        relation_mapping_calls: 0, relation_mapping_status: "NOT_REQUESTED", relation_mapping_proposed: 0,
        actual_amount: i ? null : 0, currency: "JPY",
      }));
      return ok({ items, total: items.length });
    }
    if (path.endsWith("/extraction-fields")) return ok({ fields: [], inherits_default: true });
    if (path.endsWith("/wiki")) return ok({ enabled: false, counts: {}, documents: { items: [], total: 0 } });
    return ok(kb);
  });
  await page.route("**/api/documents**", (route) => route.fulfill({ json: apiEnvelope({ items: [], total: 0, offset: 0, limit: 25 }) }));
  await page.goto("/knowledge-bases/kb-a");
  await expect(page.getByRole("heading", { level: 1, name: kb.name })).toBeVisible({ timeout: 15000 });
  return { root: page.getByTestId("knowledge-base-graph-settings"), requests, changes, scenario };
}

async function setupActions(page: Page, state = "QUEUED", role?: string, archived = false) {
  const { root } = await setupGraph(page, { role, archived });
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const scenario = { state, mapping: undefined as 0 | 1 | undefined, candidates: 24 as number | undefined, redacted: false, hidden: false, drafts: false, invalidReview: false, incomplete: false, error: 0, reason: "", revision: 3 };
  await page.route("**/api/knowledge-bases/kb-a/graph/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.split("/graph/")[1];
    const ok = (data: unknown) => route.fulfill({ json: apiEnvelope(data) });
    if (req.method() === "POST") calls.push({ path, body: req.postDataJSON() });
    if (path === "estimates") return ok({
      relation_mapping_max_calls: scenario.mapping, relation_mapping_max_candidates: scenario.candidates,
      document_count: 3, ready_count: scenario.reason === "INCOMPLETE" ? 2 : 3, blocked_document_ids: [],
      config_revision: scenario.revision, generation: 2, manifest_digest: "a".repeat(64), policy_digest: "b".repeat(64),
      extraction_model: "model-extract-a", embedding_model: "model-embed-b", estimated_amount: null,
      input_characters: 12345, can_start: !scenario.reason, blocking_reason: scenario.reason || null,
    });
    if (!path.startsWith("builds")) return route.fallback();
    if (req.method() === "POST" && scenario.error) return route.fulfill({
      status: scenario.error, json: { data: null, error_messages: ["処理を確認してください。"], warning_messages: [] },
    });
    if (path.endsWith("/cancel")) scenario.state = "CANCELLED";
    if (path.endsWith("/publish") && (scenario.hidden || scenario.drafts) && !Object.keys(req.postDataJSON()).length) {
      return ok({ build_id: "candidate-a", state: "REVIEW", all_hidden: scenario.incomplete, incomplete: scenario.incomplete,
        restore_confirmation: scenario.hidden ? "b".repeat(64) : null,
        draft_confirmation: scenario.invalidReview ? "" : scenario.drafts ? "d".repeat(64) : null });
    }
    if (path.endsWith("/publish")) scenario.state = "PUBLISHED";
    const build = { build_id: "candidate-a", state: scenario.state, created_at: "2026-06-15T00:00:00Z", config_revision: 3,
      ...(scenario.mapping && { relation_mapping_status: scenario.redacted ? "REDACTED" : "PROPOSED", relation_mapping_proposed: 2, relation_mapping_calls: 1 }),
      attempt: 1, actor_uuid: "actor-a", actual_amount: null, currency: null, started_at: null, finished_at: null, error_code: null };
    return ok(req.method() === "POST" ? build : { items: [build], total: 1 });
  });
  await root.locator("summary").first().click();
  await expect(root.getByText("設定の版 3")).toBeVisible();
  return { root, scenario, calls, build: root.getByRole("tab", { name: "全件構築" }),
    check: root.getByRole("checkbox", { name: /金額が未確定/ }), start: root.getByRole("button", { name: "構築を開始" }) };
}

test("Graph の型と色を版付きで保存し、履歴と切り替えても編集を保つ", { tag: "@responsive" }, async ({ page }) => {
  const { root, changes, requests } = await setupGraph(page);
  expect(requests).toEqual([]);
  await root.locator("summary").first().click();
  const save = root.getByRole("button", { name: "保存", exact: true });
  await expect(save).toBeDisabled();
  await root.getByRole("button", { name: "エンティティ型を追加" }).click();
  const name = root.getByRole("textbox", { name: /型の名前/ }).nth(1);
  await expect(name).toBeFocused();
  await name.fill("組織");
  await expect(root.getByText("型の名前が重複しています。")).toBeVisible();
  await name.fill("担当者");
  await root.locator("#graph-role-entity-a").click();
  await page.getByRole("option", { name: /グループ/ }).click();
  await root.getByRole("button", { name: "関係型を追加" }).click();
  await root.getByRole("textbox", { name: /型の名前/ }).last().fill("所属");
  await root.getByRole("group", { name: "始点" }).getByRole("button", { name: "担当者" }).click();
  await expectNoPageOverflow(page);
  await root.getByRole("tab", { name: "構築履歴" }).click();
  await expect(root.getByText("公開済み")).toBeVisible();
  await expect(root.getByText("SOURCE_CHANGED")).toBeVisible();
  await expect(root.getByText("合成管理者 A")).toBeVisible();
  await expect(root.getByText("（削除済みのユーザー）")).toBeVisible();
  await expect(root.getByText("0 JPY")).toBeVisible();
  await expect(root.getByText("依頼なし", { exact: true })).toHaveCount(2);
  await expect(root.getByText("不明")).toBeVisible();
  await expectNoPageOverflow(page);
  await root.getByRole("tab", { name: "構築設定" }).click();
  await expect(name).toHaveValue("担当者");
  await save.click();
  await expect(root.getByText("Graph の設定を保存しました。")).toBeVisible();
  expect(changes).toMatchObject([{ expected_revision: 3, expected_display_revision: 1,
    display: { roles: [["entity-a", "group"]] },
    config: { entity_types: [{ name: "組織" }, { name: "担当者" }], relation_types: [{ name: "所属", source_types: [expect.any(String)] }] },
  }]);
  expect(requests).not.toContain("POST");
});

test("Graph の保存が競合したら下書きを残し、破棄で最新の設定へ戻る", async ({ page }) => {
  const { root } = await setupGraph(page, { conflict: true, empty: true });
  await root.locator("summary").first().click();
  const name = root.getByRole("textbox", { name: /型の名前/ });
  await name.fill("下書き");
  await root.getByRole("button", { name: "保存", exact: true }).click();
  await expect(root.getByText(/他の操作で設定が更新/)).toBeVisible();
  await expect(name).toHaveValue("下書き");
  await root.getByRole("button", { name: "変更を破棄して再読み込み" }).click();
  await expect(root.getByText("設定の版 4")).toBeVisible();
  await expect(name).toHaveValue("組織");
  await root.getByRole("tab", { name: "構築履歴" }).click();
  await expect(root.getByText("構築履歴はありません")).toBeVisible();
});

test("KB の管理権限なしでは Graph 設定と履歴を読み込まない", async ({ page }) => {
  const { root, requests } = await setupGraph(page, { readOnly: true });
  await expect(root).toHaveCount(0);
  await expect(page.getByTestId("graph-quality")).toHaveCount(0);
  expect(requests).toEqual([]);
});

test("既定値の自動抽出を変更せずに初回の設定を作成できる", async ({ page }) => {
  const { root, changes } = await setupGraph(page, { initial: true });
  await root.locator("summary").first().click();
  await root.getByRole("button", { name: "設定を作成" }).click();
  await expect(root.getByText("Graph の設定を保存しました。")).toBeVisible();
  expect(changes).toMatchObject([{ expected_revision: 0, expected_display_revision: 0, config: { mode: "automatic", entity_types: [] } }]);
});

test("対象が見つからない場合は再取得に成功するまで以前の設定や下書きを出さない", async ({ page }) => {
  const { root } = await setupGraph(page, { revoked: 404 });
  await root.locator("summary").first().click();
  const name = root.getByRole("textbox", { name: /型の名前/ });
  await name.fill("下書き");
  await root.getByRole("button", { name: "保存", exact: true }).click();
  const retry = root.getByRole("button", { name: "再試行" });
  await expect(retry).toBeVisible();
  await expect(name).toHaveCount(0);
  await retry.click();
  await expect(name).toHaveValue("組織");
});

test("保存の権限が失われた場合は共通の権限エラー画面に切り替える", async ({ page }) => {
  const { root } = await setupGraph(page, { revoked: 403 });
  await root.locator("summary").first().click();
  await root.getByRole("textbox", { name: /型の名前/ }).fill("下書き");
  await root.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("この機能を利用する権限がありません")).toBeVisible();
  await expect(root).toHaveCount(0);
});

test("公開中の版と変更点を併記し、別の KB の設定は確認して編集にだけ反映する", { tag: "@responsive" }, async ({ page }) => {
  const { root, changes, scenario } = await setupGraph(page);
  await root.locator("summary").first().click();
  await expect(root.getByText("第 2 版を公開中")).toBeVisible();
  await expect(root.getByText(/追加 1 件、除外 0 件、更新 1 件/)).toBeVisible();
  await expect(root.getByText("0 件", { exact: true })).toBeVisible();
  await root.locator("summary").filter({hasText: "設定の取り込みと書き出し"}).click();
  await root.locator("#graph-transfer").click();
  await page.getByRole("option", { name: "コピー元のナレッジベース" }).click();
  await root.locator("#graph-copy-source").click();
  await expect(page.getByRole("option", { name: "ナレッジベース A" })).toHaveCount(0);
  await page.getByRole("option", { name: "ナレッジベース B" }).click();
  await root.getByRole("button", { name: "変更点を確認" }).click();
  await expect(root.getByText(/追加 1 件 担当者/)).toBeVisible();
  await expectNoPageOverflow(page);
  expect(scenario.previews).toEqual([{ source_knowledge_base_id: "kb-b" }]);
  await root.getByRole("button", { name: "編集画面に反映" }).click();
  expect(changes).toHaveLength(0);
  await expect(root.getByRole("textbox", { name: /型の名前/ }).first()).toHaveValue("部署");
  await expect(root.getByText(/編集内容を保存するか破棄/)).toBeVisible();
  await root.getByRole("button", { name: "保存", exact: true }).click();
  await expect(root.getByText("Graph の設定を保存しました。")).toBeVisible();
  expect(changes).toMatchObject([{ expected_revision: 3, expected_display_revision: 1, config: { publication: "manual" } }]);
});

test("非公開の件数は不明と表示し、JSON の構文エラーと版の競合では設定を変えない", async ({ page }) => {
  const { root, scenario, changes } = await setupGraph(page);
  scenario.countsVisible = false;
  await root.locator("summary").first().click();
  await expect(root.getByText("不明", { exact: true })).toHaveCount(2);
  await root.locator("summary").filter({hasText: "設定の取り込みと書き出し"}).click();
  const download = page.waitForEvent("download");
  await root.getByRole("button", { name: "保存済みの設定を書き出す" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("graph-settings.json");
  const input = root.locator("#graph-settings-file");
  await input.setInputFiles({ name: "invalid.json", mimeType: "application/json", buffer: Buffer.from("{") });
  const preview = root.getByRole("button", { name: "変更点を確認" });
  await preview.click();
  await expect(root.getByText(/JSON の形式とファイル/)).toBeVisible();
  expect(scenario.previews).toHaveLength(0);
  scenario.stale = true;
  await input.setInputFiles(await file.path());
  await preview.click();
  await expect(root.getByText(/確認中に設定が更新/)).toBeVisible();
  await expect(root.getByRole("button", { name: "編集画面に反映" })).toHaveCount(0);
  expect(scenario.previews).toMatchObject([{ settings: { config: { schema_version: 1 }, display: { roles: [] } } }]);
  expect(changes).toHaveLength(0);
});

test("全件の費用に同意した場合のみ構築し、通信失敗の再送では同じキーを使う", { tag: "@responsive" }, async ({ page }) => {
  const { root, scenario, calls, build, check, start } = await setupActions(page);
  await build.click();
  await expect(start).toBeDisabled();
  await expect(root.getByText("3 / 3 件")).toBeVisible();
  await expectNoPageOverflow(page);
  await check.check();
  scenario.error = 503;
  await start.click();
  await expect(root.getByText(/受付状況を確認できません/)).toBeVisible();
  scenario.error = 0;
  await start.click();
  await expect(root.getByText("待機中")).toBeVisible();
  const starts = calls.filter((call) => call.path === "builds");
  expect(calls[0]).toEqual({ path: "estimates", body: {} });
  expect(starts).toEqual(Array(2).fill({ path: "builds", body: {
    config_revision: 3, generation: 2, manifest_digest: "a".repeat(64), policy_digest: "b".repeat(64),
    request_key: expect.any(String), accept_unknown_cost: true,
  } }));
  expect(starts[0].body.request_key).toBe(starts[1].body.request_key);
  await root.getByRole("button", { name: "取り消す" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "取り消す" }).click();
  await expect(root.getByText("取消済み")).toBeVisible();
  expect(calls.at(-1)?.path).toBe("builds/candidate-a/cancel");
});

test("構築設定が未保存なら確認要求も送らない", async ({ page }) => {
  const { root, build, calls } = await setupActions(page);
  await root.getByRole("textbox", { name: /型の名前/ }).fill("下書き");
  await build.click();
  await expect(root.getByText(/構築設定の変更を保存/)).toBeVisible();
  expect(calls).toEqual([]);
});

test("関係の型の提案には別途同意し、再確認で同意を取り直す", { tag: "@responsive" }, async ({ page }) => {
  const { root, scenario, calls, build, start, check } = await setupActions(page, "PUBLISHED");
  scenario.mapping = 1;
  await build.click();
  const extra = root.getByRole("checkbox", { name: /最大 1 回モデルを呼び出す/ });
  await expect(root.getByText(/最大 24 件/)).toBeVisible();
  await check.check();
  await expect(start).toBeDisabled();
  await extra.check();
  await expect(start).toBeEnabled();
  scenario.candidates = undefined;
  await root.getByRole("button", { name: "対象を再確認" }).click();
  await expect(root.getByText(/関係の一部に AI が型を提案/)).toBeVisible();
  await expect(root.getByText(/最大 24 件/)).toHaveCount(0);
  await expect(check).not.toBeChecked();
  await expect(extra).not.toBeChecked();
  await extra.check();
  await expect(start).toBeDisabled();
  expect(calls.some((call) => call.path === "builds")).toBe(false);
  await check.check();
  await start.click();
  await expect(root.getByText("追加呼び出し 1 回・提案 2 件")).toBeVisible();
  expect(calls.filter((call) => call.path === "builds").map((call) => call.body)).toEqual([
    expect.objectContaining({ accept_unknown_cost: true, accept_relation_mapping: true }),
  ]);
  await expectNoPageOverflow(page);
  scenario.redacted = true;
  await root.getByRole("button", { name: "履歴を更新" }).click();
  await expect(root.getByText(/原文または閲覧権限/)).toBeVisible();
  await expect(root.getByText(/追加呼び出し 1 回/)).toHaveCount(0);
  await expect(root.getByText("提案あり")).toHaveCount(0);
  await expect(root.getByText(/提案 2 件/)).toHaveCount(0);
});

test("追加呼び出しがない場合は提案への同意を送らない", async ({ page }) => {
  const { root, scenario, calls, build, start, check } = await setupActions(page);
  scenario.mapping = 0;
  await build.click();
  await check.check();
  await expect(root.getByRole("checkbox", { name: /最大 1 回モデルを呼び出す/ })).toHaveCount(0);
  await start.click();
  await expect(root.getByText("待機中")).toBeVisible();
  expect(calls.find((call) => call.path === "builds")!.body).not.toHaveProperty("accept_relation_mapping");
});

test("準備不足や競合を検出すると再確認まで開始できない", async ({ page }) => {
  const { root, scenario, build, start, check } = await setupActions(page);
  scenario.reason = "INCOMPLETE";
  await build.click();
  await expect(root.getByText("2 / 3 件")).toBeVisible();
  await expect(start).toBeDisabled();
  const refresh = root.getByRole("button", { name: "対象を再確認" });
  scenario.reason = "RESOURCE_LIMIT";
  await refresh.click();
  await expect(root.getByText(/Graph の実行上限を超える/)).toBeVisible();
  await expect(root.getByText("12,345 文字")).toBeVisible();
  await expect(start).toBeDisabled();
  await expect(check).toHaveCount(0);
  scenario.reason = "WORKER_UNAVAILABLE";
  await refresh.click();
  await expect(root.getByText(/モデルを利用できません/)).toBeVisible();
  await expect(start).toBeDisabled();
  scenario.reason = "";
  await refresh.click();
  await check.check();
  scenario.error = 409;
  await start.click();
  await expect(root.getByText(/実行環境が変わりました/)).toBeVisible();
  await expect(start).toBeDisabled();
  scenario.error = 0;
  await refresh.click();
  await expect(check).not.toBeChecked();
  await expect(start).toBeDisabled();
});

async function openPublishedGraph(page: Page) {
  const graph = page.getByTestId("kb-published-graph");
  let reads = 0;
  await page.route("**/api/knowledge-bases/kb-a/graph/search", (route) => {
    reads++;
    return route.fulfill({ json: apiEnvelope({
      nodes: [{ id: "n", kb_id: "kb-a", kb_name: "A", build_id: "old", label: "旧版の項目", ranks: {},
        type_id: null, type_name: "属性", color_role: "detail", evidence_ids: [] }],
      edges: [], paths: [], evidence: [], strategy: "browse", partial: false, truncated: false,
    }) });
  });
  await graph.locator("summary").click();
  await graph.getByRole("button", { name: "全体を表示" }).click();
  await graph.getByRole("tab", { name: "一覧", exact: true }).click();
  const old = graph.getByText("旧版の項目");
  await expect(old).toBeVisible();
  return { old, reads: () => reads };
}

test("履歴の更新で自動公開を確認したら旧版の図だけを消す", { tag: "@responsive" }, async ({ page }) => {
  const { root, scenario } = await setupActions(page, "RUNNING");
  await root.getByRole("tab", { name: "構築履歴" }).click();
  const { old, reads } = await openPublishedGraph(page);
  scenario.state = "PUBLISHED";
  await root.getByRole("button", { name: "履歴を更新" }).click();
  await expect(root.getByText("公開済み")).toBeVisible();
  await expect(old).toHaveCount(0);
  expect(reads()).toBe(1);
});

test("確認待ちの履歴から明示的に公開すると履歴を再取得する", { tag: "@responsive" }, async ({ page }) => {
  const { root, calls } = await setupActions(page, "REVIEW");
  await root.getByRole("tab", { name: "構築履歴" }).click();
  const { old, reads } = await openPublishedGraph(page);
  const publish = root.getByRole("button", { name: "公開する" });
  await publish.click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  expect(calls).toEqual([]);
  await expect(old).toBeVisible();
  await publish.click();
  await page.getByRole("alertdialog").getByRole("button", { name: "公開する" }).click();
  await expect(root.getByText("公開済み")).toBeVisible();
  await expect(publish).toHaveCount(0);
  await expect(old).toHaveCount(0);
  expect(reads()).toBe(1);
  await expectNoPageOverflow(page);
  expect(calls).toEqual([{ path: "builds/candidate-a/publish", body: {} }]);
});

async function setupUsage(page: Page) {
  const { root, calls } = await setupActions(page, "FAILED", "build");
  const history = { reads: 0, row: {
    build_id: "build-a", state: "FAILED", config_revision: 3, attempt: 1, created_at: "2026-06-15T00:00:00Z",
    started_at: null, finished_at: null, error_code: null, actor_display_name: "担当者 A",
    actual_amount: 0, currency: "USD", relation_mapping_status: "NOT_REQUESTED", relation_mapping_calls: null,
    relation_mapping_proposed: null,
    usage: { document_count: 0, input_characters: 12345, accepted_unknown_cost: false,
      extraction_model: "model-" + "x".repeat(110), embedding_model: null },
  } as Record<string, unknown> };
  await page.route("**/api/knowledge-bases/kb-a/graph/builds?**", (route) => {
    history.reads++;
    return route.fulfill({ json: apiEnvelope({ items: [history.row], total: 1 }) });
  });
  await root.getByRole("tab", { name: "構築履歴" }).click();
  const open = root.getByRole("button", { name: /使用量を確認/ });
  const sheet = page.getByRole("dialog", { name: "構築の費用と使用量" });
  return { root, calls, history, open, sheet };
}

test("構築履歴で受付時の概算と実費を分け、0 と不明な使用量を区別する", { tag: "@responsive" }, async ({ page }) => {
  const { root, calls, history, open, sheet } = await setupUsage(page);
  await expect(root.getByText("0 USD")).toBeVisible();
  await expect(root.getByText(/追加呼び出し 0 回/)).toHaveCount(0);
  const mapping = root.getByRole("cell", { name: /依頼なし/ });
  await expect(mapping).toHaveText("依頼なし");
  const readsBeforeOpen = history.reads;
  await open.focus();
  await page.keyboard.press("Enter");
  await expect(sheet.getByText("0 USD")).toBeVisible();
  await expect(sheet.getByText("0", { exact: true })).toBeVisible();
  await expect(sheet.getByText("12,345", { exact: true })).toBeVisible();
  await expect(sheet.getByText("なし", { exact: true })).toBeVisible();
  await expect(sheet.getByText("確認できません", { exact: true })).toBeVisible();
  await expect(sheet.getByText(/model-xxx/)).toBeVisible();
  await expectNoPageOverflow(page);
  expect(await sheet.evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy();
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  expect(history.reads).toBe(readsBeforeOpen);
  history.row = { ...history.row, relation_mapping_status: "REDACTED", relation_mapping_calls: 1, relation_mapping_proposed: 2 };
  await root.getByRole("button", { name: "履歴を更新" }).click();
  await expect(root.getByText(/原文または閲覧権限/)).toBeVisible();
  await expect(root.getByText(/追加呼び出し 1 回/)).toHaveCount(0);
  await open.click();
  await expect(sheet.getByText("0 USD")).toBeVisible();
  await expect(sheet.getByText("受付時の使用量を確認できません。")).toBeVisible();
  await expect(sheet.getByText(/model-xxx/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  history.row = { ...history.row, relation_mapping_status: null, usage: null, actual_amount: null };
  await root.getByRole("button", { name: "履歴を更新" }).click();
  await expect(root.getByText("0 USD")).toHaveCount(0);
  await open.click();
  await expect(sheet.getByText("受付時の使用量を確認できません。")).toBeVisible();
  await expect(sheet.getByText("不明", { exact: true })).toBeVisible();
  await expect(sheet.getByText(/model-xxx/)).toHaveCount(0);
  expect(calls).toHaveLength(0);
});

test("再構築で非表示を引き継げないときは再表示に同意するまで公開しない", { tag: "@responsive" }, async ({ page }) => {
  const { root, calls, scenario } = await setupActions(page, "REVIEW");
  scenario.hidden = true;
  await root.getByRole("tab", { name: "構築履歴" }).click();
  const dialog = page.getByRole("alertdialog");
  const { old, reads } = await openPublishedGraph(page);
  const allow = dialog.getByRole("button", { name: "再表示を許可して公開する" });
  for (const accepted of [false, true]) {
    scenario.incomplete = accepted;
    await root.getByRole("button", { name: "公開する" }).click();
    await dialog.getByRole("button", { name: "公開する" }).click();
    await expect(allow).toBeVisible();
    await expect(dialog).toContainText(accepted ? "照合の上限" : "照合できた関係");
    await expectNoPageOverflow(page);
    if (accepted) await allow.click();
    else {
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(root.getByText("確認待ち", { exact: true })).toBeVisible();
      expect(calls).toHaveLength(1);
      await expect(old).toBeVisible();
    }
  }
  await expect(root.getByText("公開済み")).toBeVisible();
  await expect(old).toHaveCount(0);
  expect(reads()).toBe(1);
  expect(calls.map(({ body }) => body)).toEqual([{}, {}, { restore_unmatched: "b".repeat(64) }]);
});

for (const hidden of [false, true]) {
  test(`未公開の訂正${hidden ? "と関係の再表示" : "のみ"}を再確認してから公開する`, { tag: "@responsive" }, async ({ page }) => {
    const { root, calls, scenario } = await setupActions(page, "REVIEW");
    scenario.drafts = true;
    scenario.hidden = hidden;
    await root.getByRole("tab", { name: "構築履歴" }).click();
    const dialog = page.getByRole("alertdialog");
    for (const accept of [false, true]) {
      await root.getByRole("button", { name: "公開する" }).click();
      await dialog.getByRole("button", { name: "公開する" }).click();
      await expect(dialog).toContainText("前の版で審査を続けられなくなります");
      await expect(dialog).not.toContainText("d".repeat(64));
      if (hidden) await expect(dialog).toContainText("照合できた関係");
      else await expect(dialog).not.toContainText("非表示");
      await expectNoPageOverflow(page);
      if (accept) await dialog.getByRole("button", { name: "確認して公開する" }).click();
      else {
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
        expect(calls).toHaveLength(1);
      }
    }
    await expect(root.getByText("公開済み")).toBeVisible();
    expect(calls.map(({ body }) => body)).toEqual([{}, {}, {
      acknowledge_drafts: "d".repeat(64), ...(hidden && { restore_unmatched: "b".repeat(64) }),
    }]);
  });
}

async function setupOutdated(page: Page, role: "manager" | "publish") {
  const state = await setupActions(page, "REVIEW", role);
  const { root, calls } = state;
  await page.route("**/graph/builds/candidate-a/{publish,inspection}", (route) => {
    const req = route.request();
    if (req.method() === "POST") calls.push({ path: "builds/candidate-a/publish", body: req.postDataJSON() });
    return route.fulfill({ status: 409, json: {
      data: null, error_code: "graph_review_outdated", error_messages: ["確認してください。"], warning_messages: [],
    } });
  });
  const history = root.getByRole("tab", { name: "構築履歴" });
  const dialog = page.getByRole("alertdialog");
  const cancel = root.getByRole("button", { name: "取り消す", exact: true });
  const publish = async () => {
    await root.getByRole("button", { name: "公開する", exact: true }).click();
    await dialog.getByRole("button", { name: "公開する", exact: true }).click();
  };
  return { ...state, history, dialog, cancel, publish };
}

test("公開条件が変わったときは公開担当者に構築担当者への依頼を案内する", { tag: "@responsive" }, async ({ page }) => {
  const { root, history, cancel, calls, publish } = await setupOutdated(page, "publish");
  await history.click();
  const inspect = root.getByRole("button", { name: "抽出内容を確認" });
  await inspect.click();
  await expect(page.getByRole("dialog").getByText(/構築権限を持つ担当者/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(inspect).toBeFocused();
  await publish();
  await expect(root.getByText(/構築権限を持つ担当者/)).toBeVisible();
  await expect(cancel).toHaveCount(0);
  await expect(root.getByRole("tab", { name: "全件構築" })).toHaveCount(0);
  await expectNoPageOverflow(page);
  expect(calls.map(c => c.path)).toEqual(["builds/candidate-a/publish"]);
});

test("公開条件が変わった候補は明示的に取り消し、再申請には費用を再確認する", { tag: "@responsive" }, async ({ page }) => {
  const { root, scenario, check, build, start, calls, history, dialog, cancel, publish } = await setupOutdated(page, "manager");
  scenario.mapping = 1;
  const extra = root.getByRole("checkbox", { name: /最大 1 回モデル/ });
  await build.click();
  await check.check();
  await extra.check();
  await expect(start).toBeEnabled();
  await history.click();
  await publish();
  await expect(root.getByText(/対象と費用を改めて確認/)).toBeVisible();
  await cancel.click();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(calls.filter(c => c.path.endsWith("/cancel"))).toHaveLength(0);
  await cancel.click();
  await dialog.getByRole("button", { name: "取り消す", exact: true }).click();
  await expect(root.getByText("取消済み", { exact: true })).toBeVisible();
  await expect(root.getByText(/対象と費用を改めて確認/)).toHaveCount(0);
  const before = calls.filter(c => c.path === "estimates").length;
  await build.click();
  await expect(check).toBeVisible();
  await expect(check).not.toBeChecked();
  await expect(extra).not.toBeChecked();
  await expect(start).toBeDisabled();
  expect(calls.filter(c => c.path === "estimates").length).toBeGreaterThan(before);
  expect(calls.filter(c => c.path !== "estimates").map(c => c.path)).toEqual(["builds/candidate-a/publish", "builds/candidate-a/cancel"]);
});

test("公開前の確認エラーと版競合では自動で再送しない", { tag: "@responsive" }, async ({ page }) => {
  const { root, calls, scenario } = await setupActions(page, "REVIEW");
  scenario.drafts = true;
  await root.getByRole("tab", { name: "構築履歴" }).click();
  const dialog = page.getByRole("alertdialog");
  for (const step of ["invalid", "conflict"]) {
    scenario.invalidReview = step === "invalid";
    await root.getByRole("button", { name: "公開する" }).click();
    await dialog.getByRole("button", { name: "公開する" }).click();
    if (scenario.invalidReview) {
      await expect(root.getByText(/操作の結果を確認できませんでした/)).toBeVisible();
      expect(calls).toHaveLength(1);
    } else {
      await expect(dialog).toContainText("未公開の訂正");
      scenario.error = 409;
      await dialog.getByRole("button", { name: "確認して公開する" }).click();
      await expect(root.getByText(/もう一度公開内容を確認/)).toBeVisible();
      await expect(root.getByText(/対象と費用を改めて確認/)).toHaveCount(0);
      expect(calls).toHaveLength(3);
    }
    await expect(root.getByText("確認待ち", { exact: true })).toBeVisible();
    await expect(dialog).toHaveCount(0);
  }
});

async function setupTrial(page: Page, role?: string) {
  const state = await setupGraph(page, { role });
  const { root } = state;
  const runs: Record<string, unknown>[] = [];
  const response = { stale: false, fail: false, duplicates: false };
  const docs = ["A", "B", "C", "D"].map((document_id) => ({ document_id, title: `合成文書 ${document_id}` }));
  let plan = {};
  await page.route("**/api/knowledge-bases/kb-a/graph/*", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const ok = (data: unknown) => route.fulfill({ json: apiEnvelope(data) });
    if (path.endsWith("/trial-documents")) return ok({ items: docs, total: docs.length, has_next: false });
    if (path.endsWith("/trial-estimates")) {
      plan = { ...req.postDataJSON(), chunk_count: 1, characters: 100, config_revision: response.stale ? 4 : 3,
        extraction_model: "model-a", embedding_model: null, sampled: true, digest: "a".repeat(64) };
      return ok(plan);
    }
    if (path.endsWith("/suggestions") || path.endsWith("/previews")) {
      runs.push(req.postDataJSON());
      if (response.fail) return route.fulfill({ status: 503, json: { data: null, error_messages: ["合成"], warning_messages: [] } });
      if (response.duplicates) return ok({
        estimate: plan, truncated: true, cleanup_pending: false,
        entities: ["合成組織Ａ", "合成組織a", "合成組織a", "合成組織a"].map((title, i) => ({
          id: i + 1, title, type_name: i === 2 ? "役割" : "組織", allowed: i !== 3, refs: [i % 2 + 1],
        })),
        relations: [], sources: ["A", "B"].map((document_id, i) => ({ id: i + 1, document_id, text: "合成原文 " + document_id })),
      });
      return ok({ estimate: plan, truncated: false, cleanup_pending: false,
        entities: ["組織", "役割", "役割", "製品"].map((type_name, id) => ({ id, title: `合成項目 ${id}`, type_name, allowed: true, refs: [1] })),
        relations: [{ id: 1, source: 0, target: 1, type_name: "担当", allowed: true, refs: [1] }],
        sources: [{ id: 1, document_id: "A", text: "合成原文の例です。" }] });
    }
    return route.fallback();
  });
  await root.locator("summary").first().click();
  const trial = root.getByTestId("graph-trials");
  await trial.locator("summary").first().click();
  const button = (name: string) => trial.getByRole("button", { name, exact: true });
  const accept = trial.getByRole("switch");
  const run = button("試行を開始");
  return { ...state, runs, response, trial, button, accept, run };
}

test("試し抽出の同名候補は原文を比較するだけで統合も追加の試行もしない", { tag: "@responsive" }, async ({ page }) => {
  const { response, runs, trial, button, accept, run, changes } = await setupTrial(page, "preview");
  response.duplicates = true;
  for (const name of ["A", "B"]) await button("合成文書 " + name).click();
  await button("保存済みの設定で試す").click();
  await accept.click();
  await run.click();
  const compare = trial.getByTestId("graph-trial-duplicates");
  await expect(compare.getByText("統合の候補 1 組")).toBeVisible();
  await compare.locator("summary").press("Enter");
  await expect(compare.getByText("組織 ・ 2 件")).toBeVisible();
  await expect(compare.getByText("合成文書 B ・ 試行内の原文 2")).toBeVisible();
  for (const name of ["A", "B"]) await expect(compare.getByText("合成原文 " + name)).toBeVisible();
  await expectNoPageOverflow(page);
  await compare.locator("summary").press("Space");
  await button("合成文書 B").click();
  await expect(compare).toHaveCount(0);
  expect(runs).toHaveLength(1);
  expect(changes).toHaveLength(0);
});

test("試し抽出の権限が外れたら型の提案ができても原文と統合候補を残さない", { tag: "@responsive" }, async ({ page }) => {
  const { root, response, trial, button, accept, run, runs } = await setupTrial(page, "preview");
  response.duplicates = true;
  for (const name of ["A", "B"]) await button("合成文書 " + name).click();
  await button("保存済みの設定で試す").click();
  await accept.click();
  await run.click();
  await trial.getByTestId("graph-trial-duplicates").locator("summary").click();
  await expect(trial.getByText("合成原文 B").first()).toBeVisible();

  await mockAuthUser(page, dbUser({
    permissions: ["menu.knowledge_bases", "rag.graph.suggest"], allowed_knowledge_base_ids: ["kb-a"],
  }));
  await page.evaluate(() => {
    const channel = new BroadcastChannel("production-ready-auth");
    channel.postMessage({ type: "login" });
    channel.close();
  });
  await expect(trial.getByTestId("graph-trial-results")).toHaveCount(0);
  // 認証を読み直すと KB のキャッシュも消え、折りたたみが初期状態に戻る。
  await root.locator("summary").first().click();
  await trial.locator("summary").first().click();
  await expect(button("型の候補を探す")).toBeVisible();
  await expect(button("保存済みの設定で試す")).toHaveCount(0);
  await expect(trial.getByTestId("graph-trial-results")).toHaveCount(0);
  await expect(trial.getByTestId("graph-trial-duplicates")).toHaveCount(0);
  await expect(trial.getByText("合成原文 B")).toHaveCount(0);
  expect(runs).toHaveLength(1);
});

test("Graph の型を費用の確認後だけ提案し、選んだ型だけを保存する", { tag: "@responsive" }, async ({ page }) => {
  const { root, changes, trial, runs, button, accept, run } = await setupTrial(page);
  const suggest = button("型の候補を探す");
  await expect(suggest).toBeDisabled();
  for (const name of ["A", "B", "C"]) await button(`合成文書 ${name}`).click();
  await expect(button("合成文書 D")).toBeDisabled();
  await suggest.click();
  await expect(run).toBeDisabled();
  await accept.click();
  await button("キャンセル").click();
  await expect(run).toHaveCount(0);
  expect(runs).toHaveLength(0);
  await suggest.click();
  await expect(run).toBeDisabled();
  await accept.click();
  await run.click();
  const apply = button("選んだ型を設定に反映");
  await expect(apply).toBeDisabled();
  expect(runs).toEqual([{ document_ids: ["A", "B", "C"], digest: "a".repeat(64), request_key: expect.any(String), accept_unknown_cost: true }]);
  await expect(button("組織")).toHaveCount(0);
  await expect(button("役割")).toHaveCount(1);
  await button("役割").click();
  await button("担当").click();
  await trial.getByTestId("graph-trial-results").locator("summary").first().click();
  await expect(trial.getByText("合成原文の例です。").first()).toBeVisible();
  await expectNoPageOverflow(page);
  await apply.click();
  expect(changes).toHaveLength(0);
  await root.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => changes.length).toBe(1);
  expect(changes[0]).toMatchObject({ config: {
    entity_types: [{ name: "組織" }, { name: "役割" }], relation_types: [{ name: "担当", directed: true }],
  } });
});

test("Graph の試行で版と対象の変更時には再確認し、通信エラーでは再送しない", { tag: "@responsive" }, async ({ page }) => {
  const { response, runs, trial, button, accept, run } = await setupTrial(page);
  const preview = button("保存済みの設定で試す");
  await button("合成文書 A").click();
  response.stale = true;
  await preview.click();
  await expect(trial.getByText(/設定が変わりました/)).toBeVisible();
  await expect(run).toHaveCount(0);
  response.stale = false;
  await preview.click();
  await accept.click();
  await button("合成文書 B").click();
  await expect(run).toHaveCount(0);
  await preview.click();
  await expect(run).toBeDisabled();
  response.fail = true;
  await accept.click();
  await run.click();
  await expect(trial.getByText(/試行結果を取得できません/)).toBeVisible();
  await expect(run).toHaveCount(0);
  expect(runs).toHaveLength(1);
});

async function setupQuality(page: Page) {
  await setupGraph(page);
  const scenario = { corrected: false, denied: false, changed: false, unpublished: false, calls: 0 };
  const quality = page.getByTestId("graph-quality");
  await page.route("**/api/knowledge-bases/kb-a/graph/governance**", (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    const ok = (data: unknown) => route.fulfill({ json: apiEnvelope(data) });
    const offset = Number(searchParams.get("offset"));
    const limit = Number(searchParams.get("limit"));
    scenario.calls++;
    if (scenario.denied) return route.fulfill({ status: 404, json: { data: null, error_messages: ["対象がありません"], warning_messages: [] } });
    if (pathname.endsWith("/sources")) {
      const build_id = scenario.changed ? "build-b" : "build-a";
      return ok({ offset, limit, build_id, total: 11, items: Array.from({ length: 11 }, (_, i) => ({
        id: "s_" + i, kb_id: "kb-a", build_id, document_id: "合成文書 A", chunk_set_id: "set-a",
        chunk_id: String(i + 1), element_ids: [], text: "合成の根拠 " + (i + 1) + "。対象の名称と所属を原文で確認できます。",
      })).slice(offset, offset + limit) });
    }
    if (pathname.endsWith("/governance")) {
      const body = route.request().method() === "POST" ? route.request().postDataJSON() : null;
      if (body) scenario.corrected = true;
      return ok({
        build_id: "build-a", item_id: body?.item_id ?? searchParams.get("item_id"), kind: "node", revision: body ? 1 : 0,
        types: [], publication: "automatic", published: body?.edit ?? null, draft: null, history: [], merge_choices: [], identifier_sources: [],
      });
    }
    const category = searchParams.get("category") ?? "nodes";
    const counts = { nodes: 28, edges: 12, duplicates: scenario.corrected ? 0 : 26, similar_names: 2, unclassified_nodes: 2, unclassified_edges: 1,
      missing_evidence: null, isolated: 0, pending: 1 };
    const metrics = Object.entries(counts).map(([key, count]) => ({
      category: key, count: scenario.unpublished ? null : count,
      reason: scenario.unpublished ? "NO_PUBLICATION" : count == null ? "UNVERIFIABLE" : null,
    }));
    const total = metrics.find((m) => m.category === category)?.count ?? 0;
    return ok({ category, metrics, limit, offset, total, build_id: scenario.unpublished ? null : "build-a",
      items: Array.from({ length: total }, (_, i) => ({
        item_id: "n_" + String(i).padStart(64, "0"), kind: "node",
        label: category === "similar_names" ? (i ? "合成部所" : "合成部署") : i === 1 ? "長い名称" + "abc123".repeat(14) : "合成組織 " + (i + 1), type_name: "組織", evidence_count: 11,
        ...(category === "similar_names" && { similar_to: { item_id: "n_" + String(1 - i).padStart(64, "0"), label: i ? "合成部署" : "合成部所", type_name: "組織" } }),
      })).slice(offset, offset + limit) });
  });
  return { quality, scenario };
}

test("Graph の品質で不明とゼロを区別し、一覧から根拠と訂正へ進める", async ({ page }) => {
  const { quality, scenario } = await setupQuality(page);
  expect(scenario.calls).toBe(0);
  await quality.locator("summary").click();
  await expect(quality.getByText(/原文を確認できないため/)).toBeVisible();
  await expectNoPageOverflow(page);
  await quality.getByRole("button", { name: /孤立したエンティティの一覧を表示（0 件）/ }).click();
  await expect(quality.getByText("該当する項目はありません。")).toBeVisible();
  await quality.getByRole("button", { name: /重複の候補の一覧を表示/ }).click();
  await quality.getByRole("button", { name: "次へ" }).click();
  await quality.getByRole("button", { name: "合成組織 26", exact: true }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText(/合成の根拠 1。/)).toBeVisible();
  await sheet.getByRole("button", { name: "次へ" }).click();
  await expect(sheet.getByText(/合成の根拠 11。/)).toBeVisible();
  await sheet.getByRole("button", { name: "訂正と履歴" }).click();
  await expect(sheet.getByRole("textbox").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
});

test("Graph の品質で版が変わった原文や権限を失った一覧は表示しない", async ({ page }) => {
  const { quality, scenario } = await setupQuality(page);
  scenario.unpublished = true;
  await quality.locator("summary").click();
  await expect(quality.getByText("公開中の Graph はありません。")).toBeVisible();
  scenario.unpublished = false;
  await quality.getByRole("button", { name: "品質情報を更新" }).click();
  scenario.changed = true;
  await quality.getByRole("button", { name: "合成組織 1", exact: true }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText(/対象の版や閲覧範囲/)).toBeVisible();
  await expect(sheet.getByText(/合成の根拠/)).toHaveCount(0);
  scenario.denied = true;
  await sheet.getByRole("button", { name: "品質情報を更新" }).click();
  await expect(quality.getByText(/合成組織/)).toHaveCount(0);
});

test("Graph の品質で訂正した対象が一覧から外れても保存結果を読める", async ({ page }) => {
  const { quality } = await setupQuality(page);
  await quality.locator("summary").click();
  await quality.getByRole("button", { name: /重複の候補の一覧を表示/ }).click();
  await quality.getByRole("button", { name: "合成組織 1", exact: true }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("button", { name: "訂正と履歴" }).click();
  await sheet.getByLabel("訂正後の名前").fill("訂正した組織");
  await sheet.getByRole("button", { name: "保存して公開" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "保存して公開" }).click();
  await expect(sheet.getByText(/公開しました。閉じてから/)).toBeVisible();
  await sheet.getByRole("button", { name: "詳細を閉じる" }).click();
  await expect(quality.getByText("該当する項目はありません。")).toBeVisible();
});

async function setupConflicts(page: Page) {
  const { quality, scenario } = await setupQuality(page);
  const response = {
    build_id: "build-a", partial: false, review_incomplete: false,
    items: [{ label: "自動適用の対象", request: { edit: { name: "以前の修正" } } }],
    conflicts: [
      { kind: "node", label: "合成組織 A", reason: "AMBIGUOUS", candidates: [
        { item_id: "n_1", label: "同名の組織" }, { item_id: "n_2", label: "同名の組織" },
      ] },
      { kind: "edge", label: "合成組織 A", reason: "MISSING", candidates: [] },
      { kind: "edge", label: "長い名称" + "abc123".repeat(18), reason: "CONFIG_CHANGED", candidates: [] },
    ],
  };
  let reads = 0;
  await page.route("**/graph/governance/rematch", (route) => {
    reads++;
    return route.fulfill({ json: apiEnvelope(response) });
  });
  await quality.locator("summary").click();
  const open = quality.getByRole("button", { name: "再構築後の要確認項目" });
  await expect(open).toBeVisible();
  expect(reads).toBe(0);
  return { quality, response, scenario, open, sheet: page.getByRole("dialog") };
}

test("再構築後の同名候補は現行版の原文を開き、以前の訂正は適用しない", { tag: "@responsive" }, async ({ page }) => {
  const { open, sheet, scenario } = await setupConflicts(page);
  await open.click();
  await expect(sheet.getByText("合成組織 A")).toHaveCount(2);
  await expect(sheet.getByText(/長い名称/)).toBeVisible();
  await expect(sheet.getByText(/以前の修正|自動適用の対象/)).toHaveCount(0);
  await expectNoPageOverflow(page);
  const read = page.waitForRequest((req) => req.url().includes("sources?item_id=n_2"));
  await sheet.getByRole("button", { name: /候補 2 の原文/ }).click();
  expect((await read).method()).toBe("GET");
  await expect(sheet.getByText(/合成の根拠 1。/)).toBeVisible();
  await sheet.getByRole("button", { name: "訂正と履歴" }).click();
  await expect(sheet.getByLabel("訂正後の名前")).toHaveValue("");
  expect(scenario.corrected).toBe(false);
  await page.keyboard.press("Escape");
  await expect(sheet.getByText(/長い名称/)).toBeVisible();
});

test("再構築後の確認で照合漏れと空を区別し、版の変更時は以前の名前を表示しない", async ({ page }) => {
  const { open, sheet, response } = await setupConflicts(page);
  response.build_id = "changed";
  await open.click();
  await expect(sheet.getByText(/対象の版や閲覧範囲/)).toBeVisible();
  await expect(sheet.getByText(/合成組織/)).toHaveCount(0);
  await sheet.getByRole("button", { name: "品質情報を更新" }).click();
  response.build_id = "build-a";
  response.conflicts = [];
  response.review_incomplete = true;
  await open.click();
  await expect(sheet.getByText(/すべての項目を照合/)).toBeVisible();
  await expect(sheet.getByText(/必要な項目はありません/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  response.review_incomplete = false;
  await open.click();
  await expect(sheet.getByText(/必要な項目はありません/)).toBeVisible();
});

test("再構築後の確認で候補の権限を失うと原文も訂正ボタンも出さない", async ({ page }) => {
  const { open, sheet, scenario } = await setupConflicts(page);
  await open.click();
  scenario.denied = true;
  await sheet.getByRole("button", { name: /候補 1 の原文/ }).click();
  await expect(sheet.getByRole("button", { name: "品質情報を更新" })).toBeVisible();
  await expect(sheet.getByText(/合成の根拠|同名の組織|訂正と履歴/)).toHaveCount(0);
});

test("再構築後の一覧を取得できない場合は閉じずに再試行する", async ({ page }) => {
  const { open, sheet, response } = await setupConflicts(page);
  await page.route("**/graph/governance/rematch", (route) => route.fulfill({
    status: 409, json: { data: null, error_messages: ["照合が更新されました。"], warning_messages: [] },
  }));
  await open.click();
  const retry = sheet.getByRole("button", { name: "再試行" });
  await expect(retry).toBeVisible();
  await page.unroute("**/graph/governance/rematch");
  await page.route("**/graph/governance/rematch", (route) => route.fulfill({ json: apiEnvelope(response) }));
  await retry.click();
  await expect(sheet.getByRole("button", { name: /候補 2 の原文/ })).toBeVisible();
});

test("個別の Graph 権限があっても KB の対象外なら Graph を取得しない", async ({ page }) => {
  const { root, requests } = await setupGraph(page, { role: "edit", other: true });
  await expect(root).toHaveCount(0);
  await expect(page.getByTestId("graph-quality")).toHaveCount(0);
  await expect(page.getByTestId("kb-published-graph")).toHaveCount(0);
  expect(requests).toEqual([]);
});

for (const role of ["manager", "edit", "display", "build", "publish", "suggest", "preview"]) {
  test("Graph 担当ごとの操作と読み出しを分ける " + role, async ({ page }) => {
    const paths: string[] = [];
    page.on("request", (req) => {
      if (req.url().includes("/graph/")) paths.push(new URL(req.url()).pathname.split("/graph/")[1]);
    });
    const { root, changes } = await setupGraph(page, { role });
    await root.locator("summary").first().click();
    await expect(root.getByText("設定の版 3")).toBeVisible();
    const can = (...keys: string[]) => role === "manager" || keys.includes(role);
    await expect(root.getByRole("tab", { name: "全件構築" })).toHaveCount(Number(can("build")));
    await expect(root.getByRole("tab", { name: "構築履歴" })).toHaveCount(Number(can("build", "publish")));
    await expect(page.getByTestId("graph-quality")).toHaveCount(Number(can("edit", "publish")));
    await expect(root.getByTestId("graph-trials")).toHaveCount(Number(can("suggest", "preview")));
    await expect(root.getByText("設定の取り込みと書き出し")).toHaveCount(Number(can("edit")));
    await expect(root.locator("#graph-mode")).toBeEnabled({ enabled: can("edit") });
    await expect(root.locator("#graph-publication")).toBeEnabled({ enabled: role === "manager" });
    await expect(root.locator("#graph-role-entity-a")).toBeEnabled({ enabled: can("display") });
    await expect(root.getByRole("button", { name: "保存", exact: true })).toHaveCount(Number(can("edit", "display")));
    expect(paths.filter((p) => !["overview", "config"].includes(p))).toEqual([]);
    if (role === "display") {
      await root.locator("#graph-role-entity-a").click();
      await page.getByRole("option", { name: "詳細（青緑）" }).click();
      await root.getByRole("button", { name: "保存", exact: true }).click();
      await expect.poll(() => changes).toMatchObject([{ config: { publication: "automatic", mode: "guided" },
        display: { roles: [["entity-a", "detail"]] } }]);
    }
    await page.getByTestId("kb-published-graph").locator("summary").click();
    await expect(page.getByRole("button", { name: "訂正した項目" })).toHaveCount(Number(can("edit", "publish")));
  });
}

for (const role of ["suggest", "preview"]) {
  test("Graph の試験のみの担当者は許可した操作だけを実行する " + role, async ({ page }) => {
    const { button, trial, run, accept, runs } = await setupTrial(page, role);
    const suggest = role === "suggest";
    await expect(button(suggest ? "保存済みの設定で試す" : "型の候補を探す")).toHaveCount(0);
    await button("合成文書 A").click();
    await button(suggest ? "型の候補を探す" : "保存済みの設定で試す").click();
    await accept.click();
    await run.click();
    await expect(trial.getByTestId("graph-trial-results")).toBeVisible();
    await expect(trial.getByTestId("graph-trial-duplicates")).toHaveCount(suggest ? 0 : 1);
    await expect(button("選んだ型を設定に反映")).toHaveCount(0);
    expect(runs).toHaveLength(1);
  });
}

for (const role of ["build", "publish"]) {
  test("Graph の構築と公開を別々に許可する " + role, async ({ page }) => {
    const { root, build, calls } = await setupActions(page, "REVIEW", role);
    if (role === "build") {
      await build.click();
      await expect(root.getByText(/自動では公開されません/)).toBeVisible();
    }
    await root.getByRole("tab", { name: "構築履歴" }).click();
    await expect(root.getByRole("button", { name: role === "publish" ? "公開する" : "取り消す" })).toBeVisible();
    await expect(root.getByRole("button", { name: role === "publish" ? "取り消す" : "公開する" })).toHaveCount(0);
    expect([...new Set(calls.map((c) => c.path))]).toEqual(role === "build" ? ["estimates"] : []);
  });
}

test("表示担当ごとの初期設定は読み取り専用で新規構築を許可しない", async ({ page }) => {
  const { root } = await setupGraph(page, { initial: true, role: "display" });
  await root.locator("summary").first().click();
  await expect(root.locator("#graph-mode")).toBeDisabled();
  await expect(root.getByRole("button", { name: "設定を作成" })).toHaveCount(0);
});

test("アーカイブ後も構築権限があれば確認待ちの候補を明示的に取り消せる", { tag: "@responsive" }, async ({ page }) => {
  const { root, calls } = await setupActions(page, "REVIEW", "build", true);
  await root.getByRole("tab", { name: "構築履歴" }).click();
  const cancel = root.getByRole("button", { name: "取り消す" });
  await cancel.click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("公開済みの図は残ります");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(calls).toEqual([]);
  await cancel.click();
  await dialog.getByRole("button", { name: "取り消す" }).click();
  await expect(root.getByText("取消済み")).toBeVisible();
  await expect(cancel).toHaveCount(0);
  expect(calls.map((call) => call.path)).toEqual(["builds/candidate-a/cancel"]);
  await expectNoPageOverflow(page);
});

for (const role of ["manager", "publish"]) {
  test(`アーカイブ後は公開できず構築権限がある場合のみ取り消せる（${role}）`, async ({ page }) => {
    const { root, calls } = await setupActions(page, "REVIEW", role, true);
    await root.getByRole("tab", { name: "構築履歴" }).click();
    await expect(root.getByText("確認待ち", { exact: true })).toBeVisible();
    await expect(root.getByRole("button", { name: "公開する" })).toHaveCount(0);
    await expect(root.getByRole("button", { name: "取り消す" })).toHaveCount(role === "manager" ? 1 : 0);
    expect(calls).toEqual([]);
  });
}

test("アーカイブ後も公開済みの履歴に取消を表示しない", async ({ page }) => {
  const { root, calls } = await setupActions(page, "PUBLISHED", "manager", true);
  await root.getByRole("tab", { name: "構築履歴" }).click();
  await expect(root.getByText("公開済み", { exact: true })).toBeVisible();
  await expect(root.getByRole("button", { name: "取り消す" })).toHaveCount(0);
  expect(calls).toEqual([]);
});

test("公開待ちの抽出内容と原文は明示して開き、再確認できなければ残さない", { tag: "@responsive" }, async ({ page }) => {
  const { root, calls } = await setupActions(page, "REVIEW", "publish");
  const item = {
    title: "合成の担当部門", type_name: "部門", reason: null, excerpt: "合成の原文 A",
    source_row: 2, source_count: 3, excerpt_truncated: true,
  };
  // 開発モードの再マウントや中断した GET を、次の画面操作と取り違えない。
  let attempt = 1;
  let reads = 0;
  await page.route("**/graph/builds/candidate-a/inspection", async (route) => {
    expect(route.request().method()).toBe("GET");
    reads++;
    if (attempt === 3) return route.fulfill({ status: 409, json: { data: null, error_messages: ["確認期限切れ"], warning_messages: [] } });
    return route.fulfill({ json: apiEnvelope({
      build_id: attempt === 2 ? "changed" : "candidate-a",
      entity_count: 21, entities: [item], relation_count: 2,
      relations: [{ ...item, title: "担当部門 → 研修計画", reason: "endpoint_type", type_name: "担当", excerpt: "関係の原文 B" }, null],
    }) });
  });
  await root.getByRole("tab", { name: "構築履歴" }).click();
  const open = root.getByRole("button", { name: "抽出内容を確認" });
  await expect(open).toBeVisible();
  expect(reads).toBe(0);
  await open.press("Enter");
  const dialog = page.getByRole("dialog", { name: "公開前の抽出内容" });
  await expect(dialog.getByText(/全 21 件のうち先頭の 1 件/)).toBeVisible();
  await dialog.getByText("合成の担当部門").click();
  await expect(dialog.getByText("合成の原文 A")).toBeVisible();
  await expect(dialog.getByText(/原文番号 2/)).toBeVisible();
  await expect(dialog.getByText(/先頭部分だけ/)).toBeVisible();
  await dialog.getByRole("tab", { name: /関係/ }).click();
  await expect(dialog.getByText(/端点の型が条件/)).toBeVisible();
  await expect(dialog.getByText(/名称または原文を確認/)).toBeVisible();
  await dialog.getByText("担当部門 → 研修計画").click();
  await expect(dialog.getByText("関係の原文 B")).toBeVisible();
  await expectNoPageOverflow(page);
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  for (attempt of [2, 3]) {
    const before = reads;
    await open.click();
    await expect(dialog.getByText(/抽出内容を確認できません|確認期限切れ/).first()).toBeVisible();
    await expect(dialog.getByText("合成の担当部門")).toHaveCount(0);
    expect(reads).toBeGreaterThan(before);
    await page.keyboard.press("Escape");
  }
  expect(calls).toEqual([]);
});

for (const [state, role, archived] of [["REVIEW", "build", false], ["REVIEW", "publish", true], ["PUBLISHED", "publish", false]] as const) {
  test(`公開待ちと公開権限を満たさないと抽出内容を開けない ${state} ${role} ${archived}`, async ({ page }) => {
    const { root } = await setupActions(page, state, role, archived);
    await root.getByRole("tab", { name: "構築履歴" }).click();
    await expect(root.getByRole("table")).toBeVisible();
    await expect(root.getByRole("button", { name: "抽出内容を確認" })).toHaveCount(0);
  });
}

test("Graph の品質で名前が近い候補から比較先の原文を開く", { tag: "@responsive" }, async ({ page }) => {
  const { quality } = await setupQuality(page);
  await quality.locator("summary").click();
  await expect(quality.getByRole("button", { name: /重複の候補の一覧を表示（26 件）/ })).toBeVisible();
  await quality.getByRole("button", { name: /名前が近い候補の一覧を表示（2 件）/ }).click();
  const response = page.waitForRequest((req) => req.url().includes("/quality/sources?"));
  await quality.getByRole("button", { name: "比較先の原文 · 合成部所" }).click();
  expect(new URL((await response).url()).searchParams.get("item_id")).toBe("n_" + "1".padStart(64, "0"));
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "合成部所" })).toBeVisible();
  await expect(dialog.getByText(/合成の根拠 1。/)).toBeVisible();
  await expectNoPageOverflow(page);
});
