import { expect, test, type Locator, type Page } from "./fixtures/test";
import { apiEnvelope, dbUser, expectNoPageOverflow, mockAuthUser, mockLocalAuth } from "./_helpers";
import { findOffCenterEmptyStates } from "../../../platform/packages/ui/e2e/layout-checks";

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
    schema_version: 1, mode: "typed",
    entity_types: [{ id: "entity-a", name: "組織" }],
    entity_mappings: [], language: null,
    extraction_model_ref: null, embedding_model_ref: null,
  };
  let saved = options.initial
    ? { revision: 0, display_revision: 0, config: { ...config, mode: "automatic", entity_types: [] }, display: { roles: [] } }
    : { revision: 3, display_revision: 1, config, display: { roles: [] } };
  const requests: string[] = [];
  const changes: Record<string, unknown>[] = [];
  const scenario = { countsVisible: true };
  await page.route("**/api/knowledge-bases?**", (route) => route.fulfill({ json: apiEnvelope({
    items: [kb, { ...kb, id: "kb-b", name: "ナレッジベース B" }], total: 2, offset: 0, limit: 50, has_next: false,
  }) }));
  await page.route("**/api/knowledge-bases/kb-a**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const ok = (data: unknown) => route.fulfill({ json: apiEnvelope(data) });
    if (path.includes("/graph/") && !path.endsWith("/estimates")) requests.push(req.method());
    if (path.endsWith("/overview")) return ok({
      published: options.initial ? null : { build_id: "build-a", generation: 2, config_revision: 2, published_at: now,
        document_count: 2, node_count: scenario.countsVisible ? 12 : null, edge_count: scenario.countsVisible ? 0 : null },
      active_build: null, document_count: 3, ready_count: 3, added_count: 1, removed_count: 0, changed_count: 1,
      change_reasons: options.initial ? [] : ["MEMBERSHIP", "CONTENT", "CONFIG"],
      diff_blocked: options.initial ? "NOT_BUILT" : "SETTINGS_CHANGED", failed_files: [], diff_unfinished: false,
    });
    if (path.endsWith("/estimates")) return ok({
      document_count: 3, ready_count: 3, blocked_document_ids: [], config_revision: saved.revision, generation: options.initial ? 0 : 2,
      manifest_digest: "a".repeat(64), policy_digest: null, extraction_model: "model-a", embedding_model: "model-b", input_characters: 100,
      can_start: false, blocking_reason: "WORKER_UNAVAILABLE", missing: [],
    });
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
        build_id: "build-" + i, kind: "full", diff: null, config_revision: 3 - i, attempt: 1, actor_display_name: i ? null : "合成管理者 A", state,
        created_at: now, started_at: now, finished_at: now, error_code: i ? "SOURCE_CHANGED" : null,
      }));
      return ok({ items, total: items.length });
    }
    if (path.endsWith("/extraction-fields")) return ok({ etag: "v1", fields: [], inherits_default: true });
    if (path.endsWith("/wiki")) return ok({ counts: {}, documents: { items: [], total: 0 } });
    return ok(kb);
  });
  await page.route("**/api/documents**", (route) => route.fulfill({ json: apiEnvelope({ items: [], total: 0, offset: 0, limit: 25 }) }));
  await page.goto("/knowledge-bases/kb-a");
  await expect(page.getByRole("heading", { level: 1, name: kb.name })).toBeVisible({ timeout: 15000 });
  return { root: page.getByTestId("knowledge-base-graph-settings"), requests, changes, scenario };
}

async function openTab(root: Locator, name: string) {
  await root.getByRole("tab", { name, exact: true }).click();
}

/** 最初に出るのは「構築」のタブ。設定を確かめるテストは「構築設定」へ移る。 */
async function openSettings(root: Locator) {
  await root.locator("summary").first().click();
  await openTab(root, "構築設定");
}

async function setupActions(page: Page, state = "QUEUED", role?: string, archived = false) {
  const { root } = await setupGraph(page, { role, archived });
  // 対象の確認は「構築」のタブを開くたびに送るので、利用者の操作とは分けて数える。
  const estimates: unknown[] = [];
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const scenario = { state, error: 0, reason: "", revision: 3, missing: [] as string[], delay: 0, estimate: {} as Record<string, unknown> };
  await page.route("**/api/knowledge-bases/kb-a/graph/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.split("/graph/")[1];
    const ok = (data: unknown) => route.fulfill({ json: apiEnvelope(data) });
    if (path === "estimates") estimates.push(req.postDataJSON());
    else if (req.method() === "POST") calls.push({ path, body: req.postDataJSON() });
    if (path === "estimates" && scenario.delay) await new Promise((resolve) => setTimeout(resolve, scenario.delay));
    if (path === "estimates") return ok({
      document_count: scenario.reason === "DOCUMENT_LIMIT" ? 1001 : 3, max_documents: 1000,
      ready_count: scenario.reason === "INCOMPLETE" ? 2 : scenario.reason === "DOCUMENT_LIMIT" ? 1001 : 3, blocked_document_ids: [],
      config_revision: scenario.revision, generation: 2, manifest_digest: "a".repeat(64), policy_digest: "b".repeat(64),
      extraction_model: "model-extract-a", embedding_model: "model-embed-b",
      input_characters: 12345, can_start: !scenario.reason, blocking_reason: scenario.reason || null,
      missing: scenario.missing, ...scenario.estimate,
    });
    if (!path.startsWith("builds")) return route.fallback();
    if (req.method() === "POST" && scenario.error) return route.fulfill({
      status: scenario.error, json: { data: null, error_messages: ["処理を確認してください。"], warning_messages: [] },
    });
    if (path.endsWith("/cancel")) scenario.state = "CANCELLED";
    const build = { build_id: "candidate-a", kind: "full", diff: null, state: scenario.state, created_at: "2026-06-15T00:00:00Z", config_revision: 3,
      attempt: 1, actor_uuid: "actor-a", started_at: null, finished_at: null, error_code: null };
    return ok(req.method() === "POST" ? build : { items: [build], total: 1 });
  });
  await openSettings(root);
  await expect(root.getByText("設定の版 3")).toBeVisible();
  return { root, scenario, calls, estimates, build: root.getByRole("tab", { name: "構築", exact: true }),
    start: root.getByRole("button", { name: "Graph を再構築" }) };
}

// 決定 D-7167（rag/docs/decisions/D-7167-graph-delete.md）を確かめる。
test("Graph を削除すると未構築に戻り、もう一度構築できる", { tag: "@responsive" }, async ({ page }) => {
  const { root, build, start } = await setupActions(page, "PUBLISHED");
  const server = { deleted: false, status: 409, remaining: 0, requests: 0 };
  await page.route("**/api/knowledge-bases/kb-a/graph", (route) => {
    expect(route.request().method()).toBe("DELETE");
    server.requests++;
    if (server.status !== 200) return route.fulfill({ status: server.status, json: { data: null, error_messages: ["競合"], warning_messages: [] } });
    server.deleted = true;
    return route.fulfill({ json: apiEnvelope({ remaining: server.remaining }) });
  });
  await page.route("**/api/knowledge-bases/kb-a/graph/overview", (route) => server.deleted ? route.fulfill({ json: apiEnvelope({
    published: null, active_build: null, document_count: 3, ready_count: 3, added_count: null, removed_count: null, changed_count: null,
    change_reasons: [], diff_blocked: "NOT_BUILT", failed_files: [], diff_unfinished: false,
  }) }) : route.fallback());
  await build.click();
  const remove = root.getByRole("button", { name: "Graph を削除" });
  const dialog = page.getByRole("alertdialog");
  await expect(start).toBeEnabled();
  await remove.click();
  await expect(dialog).toContainText("文書・構築設定・構築履歴は残ります");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(server.requests).toBe(0);
  await remove.click();
  await dialog.getByRole("button", { name: "Graph を削除" }).click();
  await expect(root.getByText(/構築中か反映中のため削除できません/)).toBeVisible();
  await expect(root.getByText("構築済み（第 2 版）")).toBeVisible();
  server.status = 200;
  server.remaining = 1;
  await remove.click();
  await dialog.getByRole("button", { name: "Graph を削除" }).click();
  await expect(root.getByText("未構築", { exact: true })).toBeVisible();
  await expect(root.getByText(/残った 1 件は、自動で続けて削除/)).toBeVisible();
  await expect(remove).toHaveCount(0);
  await expectNoPageOverflow(page);
});

test("Graph の型と色を版付きで保存し、履歴と切り替えても編集を保つ", { tag: "@responsive" }, async ({ page }) => {
  const { root, changes, requests } = await setupGraph(page);
  expect(requests).toEqual([]);
  await openSettings(root);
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
  await expectNoPageOverflow(page);
  await root.getByRole("tab", { name: "構築履歴" }).click();
  await expect(root.getByText("公開済み")).toBeVisible();
  await expect(root.getByText("SOURCE_CHANGED")).toBeVisible();
  await expect(root.getByText("合成管理者 A")).toBeVisible();
  await expect(root.getByText("（削除済みのユーザー）")).toBeVisible();
  await expectNoPageOverflow(page);
  await root.getByRole("tab", { name: "構築設定" }).click();
  await expect(name).toHaveValue("担当者");
  await save.click();
  await expect(root.getByText("Graph の設定を保存しました。")).toBeVisible();
  expect(changes).toMatchObject([{ expected_revision: 3, expected_display_revision: 1,
    display: { roles: [["entity-a", "group"]] },
    config: { entity_types: [{ name: "組織" }, { name: "担当者" }] },
  }]);
  expect(requests).not.toContain("POST");
});

test("設定の保存は、画面に無い型の説明と例をそのまま送り返す", async ({ page }) => {
  const { root, changes } = await setupGraph(page);
  await openSettings(root);
  await root.getByRole("textbox", { name: /型の名前/ }).fill("部署");
  await root.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => changes.length).toBe(1);
  // 余分な項目を送ると 422 になるので、設定の全体を確かめる（#7174）。
  expect(changes[0].config).toEqual({
    schema_version: 1, mode: "typed",
    entity_types: [{ id: "entity-a", name: "部署" }],
    entity_mappings: [], language: null,
    extraction_model_ref: null, embedding_model_ref: null,
  });
});

test("Graph の保存が競合したら下書きを残し、破棄で最新の設定へ戻る", async ({ page }) => {
  const { root } = await setupGraph(page, { conflict: true, empty: true });
  await openSettings(root);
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

test("構築履歴の再取得は一覧の右上に置き、空の表示は中央に出す（#7185）", { tag: "@responsive" }, async ({ page }) => {
  const { root } = await setupGraph(page, { empty: true });
  await openSettings(root);
  await root.getByRole("tab", { name: "構築履歴" }).click();
  const empty = root.locator("[data-empty-state]").filter({ hasText: "構築履歴はありません" });
  await expect(empty).toBeVisible();
  expect(await findOffCenterEmptyStates(page)).toEqual([]);
  const refresh = root.getByRole("button", { name: "構築履歴の最新情報を取得" });
  const [button, body] = [(await refresh.boundingBox())!, (await empty.boundingBox())!];
  expect(Math.abs(button.x + button.width - (body.x + body.width))).toBeLessThanOrEqual(2);
  expect(button.y + button.height).toBeLessThanOrEqual(body.y);
  // 検査そのものの確認: 以前の書き方（中を左に寄せる入れ物）に戻すと見つける。
  await empty.evaluate((el) => { el.parentElement!.style.justifyItems = "start"; });
  expect(await findOffCenterEmptyStates(page)).toHaveLength(1);
  await empty.evaluate((el) => { el.parentElement!.style.justifyItems = ""; });
});

test("再取得のボタンを押したら、成功を 1 回だけ通知する（#7185）", async ({ page }) => {
  const { root, build } = await setupActions(page);
  await build.click();
  const toast = page.getByText("最新の状態に更新しました。");
  for (const name of ["Graph の最新情報を取得", "構築対象の最新情報を取得"]) {
    await expect(toast).toHaveCount(0);
    await root.getByRole("button", { name, exact: true }).click();
    await expect(toast).toHaveCount(1);
    await page.getByRole("button", { name: "閉じる" }).last().click();
  }
  await root.getByRole("tab", { name: "構築履歴" }).click();
  await expect(toast).toHaveCount(0);
  await root.getByRole("button", { name: "構築履歴の最新情報を取得" }).click();
  await expect(toast).toHaveCount(1);
});

test("構築対象の再取得は、変わった設定の版で確かめてから通知し、設定の失敗では通知しない（#7185）", async ({ page }) => {
  const { root, scenario, build, start } = await setupActions(page);
  const refresh = root.getByRole("button", { name: "構築対象の最新情報を取得" });
  const toast = page.getByText("最新の状態に更新しました。");
  let failed = false;
  await page.route("**/api/knowledge-bases/kb-a/graph/config", async (route) => {
    if (failed) return route.fulfill({ status: 500, json: { data: null, error_messages: ["失敗"], warning_messages: [] } });
    if (scenario.revision === 4) await new Promise((resolve) => setTimeout(resolve, 600));
    return route.fulfill({ json: apiEnvelope({ revision: scenario.revision, display_revision: 1, display: { roles: [] }, config: {
      schema_version: 1, mode: "automatic", entity_types: [], entity_mappings: [], language: null,
      extraction_model_ref: null, embedding_model_ref: null,
    } }) });
  });
  await build.click();
  await expect(root.getByText("設定の版 3")).toBeVisible();
  // 別の利用者が設定を保存した。新しい版の見積もりは設定より遅れて返る。
  scenario.revision = 4;
  await page.route("**/api/knowledge-bases/kb-a/graph/estimates", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    await route.fallback();
  });
  await expect(start).toBeEnabled();
  await refresh.click();
  // 設定を待つ間も、古い見積もりのまま構築を始めさせない。
  await expect(start).toBeDisabled({ timeout: 300 });
  await expect(root.getByText("設定の版 4")).toBeVisible();
  await expect(toast).toHaveCount(1);
  await page.getByRole("button", { name: "閉じる" }).last().click();
  await expect(toast).toHaveCount(0);
  failed = true;
  await refresh.click();
  await expect(root.getByText("構築設定の読み込み状況を確認してください。")).toBeVisible();
  await expect(toast).toHaveCount(0);
});

test("KB の管理権限なしでは Graph 設定と履歴を読み込まない", async ({ page }) => {
  const { root, requests } = await setupGraph(page, { readOnly: true });
  await expect(root).toHaveCount(0);
  expect(requests).toEqual([]);
});

test("既定値の自動抽出を変更せずに初回の設定を作成できる", async ({ page }) => {
  const { root, changes } = await setupGraph(page, { initial: true });
  await openSettings(root);
  // 結果に効かない選択肢と欄を出さない（#7184）。
  await root.locator("#graph-mode").click();
  await expect(page.getByRole("option")).toHaveText(["型を指定しない", "型を指定"]);
  await page.keyboard.press("Escape");
  await expect(root.getByText("関係型")).toHaveCount(0);
  await expect(root.getByRole("switch")).toHaveCount(0);
  await root.getByRole("button", { name: "設定を作成" }).click();
  await expect(root.getByText("Graph の設定を保存しました。")).toBeVisible();
  expect(changes).toMatchObject([{ expected_revision: 0, expected_display_revision: 0, config: { mode: "automatic", entity_types: [] } }]);
});

test("対象が見つからない場合は再取得に成功するまで以前の設定や下書きを出さない", async ({ page }) => {
  const { root } = await setupGraph(page, { revoked: 404 });
  await openSettings(root);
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
  await openSettings(root);
  await root.getByRole("textbox", { name: /型の名前/ }).fill("下書き");
  await root.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("この機能を利用する権限がありません")).toBeVisible();
  await expect(root).toHaveCount(0);
});

test("公開中の版と変更点を併記し、試し抽出と設定の取り込みの欄を出さない", { tag: "@responsive" }, async ({ page }) => {
  const { root } = await setupGraph(page);
  await root.locator("summary").first().click();
  await expect(root.getByText("構築済み（第 2 版）")).toBeVisible();
  await expect(root.getByText(/追加 1 件・削除 0 件・更新 1 件/)).toBeVisible();
  await expect(root.getByText("0 件", { exact: true })).toBeVisible();
  await openTab(root, "構築設定");
  // #6998 で削除した。未保存の変更があっても、設定の途中に操作できない欄と警告を出さない。
  await root.getByRole("textbox", { name: /型の名前/ }).fill("下書き");
  await expect(root.getByText("未保存の変更があります。")).toBeVisible();
  await expect(root.getByText(/試し抽出|設定の取り込みと書き出し|破棄してから/)).toHaveCount(0);
  await expectNoPageOverflow(page);
});

test("非公開の件数は不明と表示する", async ({ page }) => {
  const { root, scenario } = await setupGraph(page);
  scenario.countsVisible = false;
  await root.locator("summary").first().click();
  await expect(root.getByText("不明", { exact: true })).toHaveCount(2);
});

test("全件の対象を示して構築し、通信失敗の再送では同じキーを使う", { tag: "@responsive" }, async ({ page }) => {
  const { root, scenario, calls, estimates, build, start } = await setupActions(page);
  await build.click();
  await expect(root.getByText("3 / 3 件")).toBeVisible();
  await expect(root.getByText("構築にはモデルの利用料金がかかります。")).toHaveCount(1);
  await expect(root.getByRole("checkbox")).toHaveCount(0);
  await expectNoPageOverflow(page);
  scenario.error = 503;
  await start.click();
  await expect(root.getByText(/受付状況を確認できません/)).toBeVisible();
  scenario.error = 0;
  await start.click();
  await expect(root.getByText("待機中")).toBeVisible();
  const starts = calls.filter((call) => call.path === "builds");
  expect(estimates[0]).toEqual({});
  expect(starts).toEqual(Array(2).fill({ path: "builds", body: { kind: "full",
    config_revision: 3, generation: 2, manifest_digest: "a".repeat(64), policy_digest: "b".repeat(64),
    request_key: expect.any(String),
  } }));
  expect(starts[0].body.request_key).toBe(starts[1].body.request_key);
  await root.getByRole("button", { name: "取り消す" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "取り消す" }).click();
  await expect(root.getByText("取消済み")).toBeVisible();
  expect(calls.at(-1)?.path).toBe("builds/candidate-a/cancel");
});

test("構築設定が未保存なら構築できない", async ({ page }) => {
  const { root, build, start, calls } = await setupActions(page);
  await root.getByRole("textbox", { name: /型の名前/ }).fill("下書き");
  await build.click();
  await expect(root.getByText(/構築設定の変更を保存/)).toBeVisible();
  await expect(start).toHaveCount(0);
  expect(calls).toEqual([]);
});

test("準備不足や競合を検出すると再確認まで開始できない", async ({ page }) => {
  const { root, scenario, build, start } = await setupActions(page);
  scenario.reason = "INCOMPLETE";
  await build.click();
  await expect(root.getByText("2 / 3 件")).toBeVisible();
  await expect(start).toBeDisabled();
  const refresh = root.getByRole("button", { name: "構築対象の最新情報を取得" });
  scenario.reason = "DOCUMENT_LIMIT";
  await refresh.click();
  await expect(root.getByText(/対象の文書が 1,001 件あり、1 回の文書数の上限（1,000 件）を超える/)).toBeVisible();
  await expect(start).toBeDisabled();
  await expectNoPageOverflow(page);
  scenario.reason = "CONCURRENCY_LIMIT";
  await refresh.click();
  await expect(root.getByText(/同時実行数の上限に達している/)).toBeVisible();
  await expect(root.getByText(/1 回の文書数の上限/)).toHaveCount(0);
  await expect(root.getByText("12,345 文字")).toBeVisible();
  await expect(start).toBeDisabled();
  scenario.reason = "WORKER_UNAVAILABLE";
  await refresh.click();
  await expect(root.getByText(/モデルを利用できません/)).toBeVisible();
  await expect(start).toBeDisabled();
  scenario.reason = "";
  await refresh.click();
  await expect(start).toBeEnabled();
  scenario.error = 409;
  await start.click();
  await expect(root.getByText(/実行環境が変わりました/)).toBeVisible();
  await expect(start).toBeDisabled();
  scenario.error = 0;
  await refresh.click();
  await expect(start).toBeEnabled();
});

test("構築できないときは足りないものと直し方を分けて出す（#7223）", { tag: "@responsive" }, async ({ page }) => {
  const { root, scenario, build, start } = await setupActions(page);
  Object.assign(scenario, { reason: "WORKER_UNAVAILABLE", missing: ["MISSING_CREDENTIAL"] });
  await build.click();
  await expect(root.getByText("足りないものがあるため、Graph を構築できません。")).toBeVisible();
  await expect(root.getByText("運用設定の「Graph Credential」で認証情報を作成してください。")).toBeVisible();
  await expect(root.getByRole("link", { name: "Graph Credential を開く" })).toHaveAttribute("href", "/settings/graph-credential");
  // 設定済みのモデル名と文字数は、構築できなくても出す。
  for (const text of ["model-extract-a", "model-embed-b", "12,345 文字"]) await expect(root.getByText(text, { exact: true })).toBeVisible();
  await expect(root.getByText("不明", { exact: true })).toHaveCount(0);
  await expect(start).toBeDisabled();
  await expect(start).toHaveAccessibleDescription(/「Graph Credential」で認証情報を作成してください。/);
  await expectNoPageOverflow(page);
  // 設定が無いモデルだけを「未設定」とし、直す画面へ進める。
  Object.assign(scenario, { missing: ["MISSING_MODEL"], estimate: { extraction_model: null, embedding_model: null, input_characters: 0 } });
  // 取り直しの間に回るのは、押した「再試行」だけ。
  scenario.delay = 800;
  await root.getByRole("button", { name: "再試行" }).click();
  await expect(root.locator("svg.animate-spin:visible")).toHaveCount(1);
  await expect(root.getByRole("button", { name: "構築対象の最新情報を取得" })).toBeDisabled();
  await expect(root.getByText("未設定", { exact: true })).toHaveCount(2);
  await expect(root.getByText("0 文字", { exact: true })).toBeVisible();
  await expect(root.getByText("取込・検索・回答設定の「Graph の構築」で抽出モデルを設定してください。")).toBeVisible();
  await expect(root.getByRole("link", { name: "Graph の構築を開く" })).toHaveAttribute("href", "/settings/graph-build");
  await expect(root.getByRole("link", { name: "モデル設定を開く" })).toHaveAttribute("href", "/settings/model");
  await expectNoPageOverflow(page);
});

test("設定画面を開けない担当者には、足りないものの依頼先を出す（#7223）", async ({ page }) => {
  const { root, scenario, build } = await setupActions(page, "QUEUED", "build");
  Object.assign(scenario, { reason: "WORKER_UNAVAILABLE", missing: ["MISSING_CREDENTIAL", "MISSING_MODEL"], estimate: { extraction_model: null } });
  await build.click();
  await expect(root.getByText(/^システム管理者に連絡して、運用設定の「Graph Credential」/)).toBeVisible();
  await expect(root.getByText(/^システム管理者に連絡して、取込・検索・回答設定の「Graph の構築」/)).toBeVisible();
  await expect(root.getByRole("link", { name: /を開く$/ })).toHaveCount(0);
});

/** 「Graph の図」を開き、一覧に項目が出るまで待つ。 */
async function openFigure(page: Page, label = () => "合成の項目") {
  const graph = page.getByTestId("kb-graph-figure");
  await page.route("**/api/knowledge-bases/kb-a/graph/search", (route) => route.fulfill({ json: apiEnvelope({
    nodes: [{ id: "n", kb_id: "kb-a", kb_name: "A", build_id: "old", label: label(), ranks: {},
      type_id: null, type_name: "属性", color_role: "detail", evidence_ids: [] }],
    edges: [], paths: [], evidence: [], strategy: "browse", partial: false, truncated: false, total: 1, next_limit: null, max_nodes: 1000,
  }) }));
  await graph.locator("summary").first().click();
  await graph.getByRole("tab", { name: "図の一覧", exact: true }).click();
  await expect(graph.getByText(label())).toBeVisible();
  return graph;
}

test("「構築」のタブで待っていても、構築の終わりが状況とボタンに反映される（#7167）", async ({ page }) => {
  const { root, scenario, build, start } = await setupActions(page);
  const server = { done: false };
  await page.route("**/api/knowledge-bases/kb-a/graph/overview", (route) => route.fulfill({ json: apiEnvelope({
    published: { build_id: server.done ? "build-b" : "build-a", generation: server.done ? 3 : 2, config_revision: 3,
      published_at: "2026-06-15T00:00:00Z", document_count: 3, node_count: 1, edge_count: 0 },
    active_build: server.done ? null : { build_id: "build-b", kind: "full", state: "RUNNING" },
    document_count: 3, ready_count: 3, added_count: 0, removed_count: 0, changed_count: 0, change_reasons: [],
    diff_blocked: "NO_CHANGE", failed_files: [], diff_unfinished: false,
  }) }));
  scenario.reason = "BUSY";
  await build.click();
  await expect(start).toBeDisabled();
  await expect(root.getByText("構築中", { exact: true })).toBeVisible();
  server.done = true;
  scenario.reason = "";
  await expect(root.getByText("構築済み（第 3 版）")).toBeVisible({ timeout: 9000 });
  await expect(start).toBeEnabled({ timeout: 9000 });
});

test("別のタブにいても、構築が終わったら図を新しい版に替える（D-7176）", { tag: "@responsive" }, async ({ page }) => {
  const { root } = await setupActions(page, "RUNNING");
  const server = { done: false };
  await page.route("**/api/knowledge-bases/kb-a/graph/overview", (route) => route.fulfill({ json: apiEnvelope({
    published: { build_id: server.done ? "build-b" : "build-a", generation: server.done ? 3 : 2, config_revision: 3,
      published_at: "2026-06-15T00:00:00Z", document_count: 3, node_count: 1, edge_count: 0 },
    active_build: server.done ? null : { build_id: "build-b", kind: "full", state: "RUNNING" },
    document_count: 3, ready_count: 3, added_count: 0, removed_count: 0, changed_count: 0, change_reasons: [],
    diff_blocked: "NO_CHANGE", failed_files: [], diff_unfinished: false,
  }) }));
  await openTab(root, "構築");
  await expect(root.getByText("構築中", { exact: true })).toBeVisible();
  await openTab(root, "構築設定");
  const figure = await openFigure(page, () => server.done ? "新しい項目" : "前の項目");
  server.done = true;
  // 開いたまま、前の版の図を捨てて新しい図を読む。
  await expect(figure.getByText("前の項目")).toHaveCount(0, { timeout: 9000 });
  await figure.getByRole("tab", { name: "図の一覧", exact: true }).click();
  await expect(figure.getByText("新しい項目")).toBeVisible();
  await expectNoPageOverflow(page);
});

test("公開中の Graph が無ければ、図を出さない（D-7176）", async ({ page }) => {
  const { root } = await setupGraph(page, { initial: true });
  await root.locator("summary").first().click();
  await expect(root.getByText("未構築", { exact: true })).toBeVisible();
  await expect(page.getByTestId("kb-graph-figure")).toHaveCount(0);
});

test("削除の応答を受け取れなくても、状況と下の図は未構築に変わる（#7167）", async ({ page }) => {
  const { root, build } = await setupActions(page, "PUBLISHED");
  const server = { deleted: false };
  await page.route("**/api/knowledge-bases/kb-a/graph", (route) => { server.deleted = true; return route.abort(); });
  await page.route("**/api/knowledge-bases/kb-a/graph/overview", (route) => server.deleted ? route.fulfill({ json: apiEnvelope({
    published: null, active_build: null, document_count: 3, ready_count: 3, added_count: null, removed_count: null, changed_count: null,
    change_reasons: [], diff_blocked: "NOT_BUILT", failed_files: [], diff_unfinished: false,
  }) }) : route.fallback());
  await build.click();
  await root.getByRole("button", { name: "Graph を削除" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Graph を削除" }).click();
  await expect(root.getByText("未構築", { exact: true })).toBeVisible();
  await expect(root.getByText(/削除の結果を確認できませんでした/)).toBeVisible();
});

test("構築が終わると、開いたままでも再構築できる（#7170）", async ({ page }) => {
  const { root, scenario, build, start } = await setupActions(page);
  scenario.reason = "BUSY";
  await build.click();
  await expect(root.getByText(/構築中です。構築履歴/)).toBeVisible();
  await expect(start).toBeDisabled();
  scenario.reason = "";
  await expect(start).toBeEnabled({ timeout: 9000 });
});

async function setupUsage(page: Page) {
  const { root, calls } = await setupActions(page, "FAILED", "build");
  const history = { reads: 0, row: {
    build_id: "build-a", kind: "full", diff: null, state: "FAILED", config_revision: 3, attempt: 1, created_at: "2026-06-15T00:00:00Z",
    started_at: null, finished_at: null, error_code: null, actor_display_name: "担当者 A",
    usage: { document_count: 0, input_characters: 12345,
      extraction_model: "model-" + "x".repeat(110), embedding_model: null },
  } as Record<string, unknown> };
  await page.route("**/api/knowledge-bases/kb-a/graph/builds?**", (route) => {
    history.reads++;
    return route.fulfill({ json: apiEnvelope({ items: [history.row], total: 1 }) });
  });
  await root.getByRole("tab", { name: "構築履歴" }).click();
  const open = root.getByRole("button", { name: /使用量を確認/ });
  const sheet = page.getByRole("dialog", { name: "構築の使用量" });
  return { root, calls, history, open, sheet };
}

test("構築の結果を検索に反映できなかったら、失敗と次の操作を示す（#7174）", { tag: "@responsive" }, async ({ page }) => {
  const { root, history } = await setupUsage(page);
  history.row = { ...history.row, error_code: "PUBLISH_FAILED" };
  await root.getByRole("button", { name: "構築履歴の最新情報を取得" }).click();
  await expect(root.getByText(/検索に反映できませんでした/)).toBeVisible();
  await expect(root.getByText("PUBLISH_FAILED", { exact: true })).toBeVisible();
  await expect(root.getByText("失敗", { exact: true })).toBeVisible();
  await expect(root.getByRole("button", { name: "取り消す" })).toHaveCount(0);
  await expectNoPageOverflow(page);
});

test("構築履歴で 0 と不明な使用量を区別する", { tag: "@responsive" }, async ({ page }) => {
  const { root, calls, history, open, sheet } = await setupUsage(page);
  const readsBeforeOpen = history.reads;
  await open.focus();
  await page.keyboard.press("Enter");
  await expect(sheet.getByText("0", { exact: true })).toBeVisible();
  await expect(sheet.getByText("12,345", { exact: true })).toBeVisible();
  await expect(sheet.getByText("確認できません", { exact: true })).toBeVisible();
  await expect(sheet.getByText(/model-xxx/)).toBeVisible();
  await expectNoPageOverflow(page);
  expect(await sheet.evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy();
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  expect(history.reads).toBe(readsBeforeOpen);
  history.row = { ...history.row, usage: null };
  await root.getByRole("button", { name: "構築履歴の最新情報を取得" }).click();
  await open.click();
  await expect(sheet.getByText("受付時の使用量を確認できません。")).toBeVisible();
  await expect(sheet.getByText(/model-xxx/)).toHaveCount(0);
  expect(calls).toHaveLength(0);
});

test("個別の Graph 権限があっても KB の対象外なら Graph を取得しない", async ({ page }) => {
  const { root, requests } = await setupGraph(page, { role: "edit", other: true });
  await expect(root).toHaveCount(0);
  await expect(page.getByTestId("kb-graph-figure")).toHaveCount(0);
  expect(requests).toEqual([]);
});

for (const role of ["manager", "edit", "display", "build", "publish"]) {
  test("Graph 担当ごとの操作と読み出しを分ける " + role, async ({ page }) => {
    const paths: string[] = [];
    page.on("request", (req) => {
      if (/\/api\/.*\/graph\//.test(req.url())) paths.push(new URL(req.url()).pathname.split("/graph/")[1]);
    });
    const { root, changes } = await setupGraph(page, { role });
    await root.locator("summary").first().click();
    await expect(root.getByText("構築済み（第 2 版）")).toBeVisible();
    await expect(root.getByRole("button", { name: "構築対象の最新情報を取得" })).toHaveCount(Number(role === "manager" || role === "build"));
    await expect(root.getByRole("button", { name: "Graph を削除" })).toHaveCount(Number(role === "manager" || role === "publish"));
    await openTab(root, "構築設定");
    await expect(root.getByText("設定の版 3")).toBeVisible();
    const can = (...keys: string[]) => role === "manager" || keys.includes(role);
    await expect(root.getByRole("tab", { name: "構築履歴" })).toHaveCount(Number(can("build", "publish")));
    await expect(root.locator("#graph-mode")).toBeEnabled({ enabled: can("edit") });
    await expect(root.locator("#graph-role-entity-a")).toBeEnabled({ enabled: can("display") });
    await expect(root.getByRole("button", { name: "保存", exact: true })).toHaveCount(Number(can("edit", "display")));
    expect(paths.filter((p) => !["overview", "config", ...(can("build") ? ["estimates"] : [])].includes(p))).toEqual([]);
    if (role === "display") {
      await root.locator("#graph-role-entity-a").click();
      await page.getByRole("option", { name: "詳細（青緑）" }).click();
      await root.getByRole("button", { name: "保存", exact: true }).click();
      await expect.poll(() => changes).toMatchObject([{ config: { mode: "typed" },
        display: { roles: [["entity-a", "detail"]] } }]);
    }
  });
}

for (const role of ["build", "publish"]) {
  test("Graph の構築と削除を別々に許可する " + role, async ({ page }) => {
    const { root, build, start, calls, estimates } = await setupActions(page, "RUNNING", role);
    await build.click();
    await expect(root.getByText("構築済み（第 2 版）")).toBeVisible();
    await expect(start).toHaveCount(Number(role === "build"));
    await expect(root.getByRole("button", { name: "Graph を削除" })).toHaveCount(Number(role === "publish"));
    await root.getByRole("tab", { name: "構築履歴" }).click();
    await expect(root.getByText("構築中", { exact: true })).toBeVisible();
    await expect(root.getByRole("button", { name: "取り消す" })).toHaveCount(Number(role === "build"));
    expect(calls).toEqual([]);
    expect(estimates.length > 0).toBe(role === "build");
  });
}

test("表示担当ごとの初期設定は読み取り専用で新規構築を許可しない", async ({ page }) => {
  const { root } = await setupGraph(page, { initial: true, role: "display" });
  await openSettings(root);
  await expect(root.locator("#graph-mode")).toBeDisabled();
  await expect(root.getByRole("button", { name: "設定を作成" })).toHaveCount(0);
});

test("アーカイブ後も構築権限があれば構築を明示的に取り消せる", { tag: "@responsive" }, async ({ page }) => {
  const { root, calls } = await setupActions(page, "RUNNING", "build", true);
  await root.getByRole("tab", { name: "構築履歴" }).click();
  const cancel = root.getByRole("button", { name: "取り消す" });
  await cancel.click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("に受け付けた構築（設定の版 3）を取り消します");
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

test("アーカイブ後も構築権限がなければ取消を表示しない", async ({ page }) => {
  const { root, calls } = await setupActions(page, "RUNNING", "publish", true);
  await root.getByRole("tab", { name: "構築履歴" }).click();
  await expect(root.getByText("構築中", { exact: true })).toBeVisible();
  await expect(root.getByRole("button", { name: "取り消す" })).toHaveCount(0);
  expect(calls).toEqual([]);
});

test("アーカイブ後も公開済みの履歴に取消を表示しない", async ({ page }) => {
  const { root, calls } = await setupActions(page, "PUBLISHED", "manager", true);
  await root.getByRole("tab", { name: "構築履歴" }).click();
  await expect(root.getByText("公開済み", { exact: true })).toBeVisible();
  await expect(root.getByRole("button", { name: "取り消す" })).toHaveCount(0);
  expect(calls).toEqual([]);
});

/** 公開中の Graph に対する差分の状態を変えて「構築」のタブを開く。 */
async function setupDiff(page: Page, state: Record<string, unknown>) {
  const actions = await setupActions(page);
  const overview: Record<string, unknown> = {
    published: { build_id: "build-a", generation: 2, config_revision: 3, published_at: "2026-06-15T00:00:00Z",
      document_count: 2, node_count: 12, edge_count: 8 },
    active_build: null, document_count: 3, ready_count: 3, added_count: 1, removed_count: 1, changed_count: 1,
    change_reasons: ["MEMBERSHIP", "CONTENT"], diff_blocked: null, failed_files: [], diff_unfinished: false, ...state,
  };
  await page.route("**/api/knowledge-bases/kb-a/graph/overview", (route) => route.fulfill({ json: apiEnvelope(overview) }));
  await actions.build.click();
  await expect(actions.root.getByText("構築済み（第 2 版）")).toBeVisible();
  return { ...actions, overview, apply: actions.root.getByRole("button", { name: "差分を反映" }) };
}

// 決定 D-7325（rag/docs/decisions/D-7325-graph-diff.md）を確かめる。
test("変わったファイルだけを 1 つのボタンで反映し、反映中は取り消しを出さない", { tag: "@responsive" }, async ({ page }) => {
  const { root, calls, apply, start } = await setupDiff(page, {});
  await expect(root.getByText(/差分は変わったファイルの分だけ/)).toBeVisible();
  await expect(start).toBeEnabled();
  await expectNoPageOverflow(page);
  await page.route("**/api/knowledge-bases/kb-a/graph/builds?**", (route) => route.fulfill({ json: apiEnvelope({ total: 2, items: [
    { build_id: "diff-a", kind: "diff", state: "RUNNING", diff: { added: 1, removed: 2, changed: 3 }, config_revision: 3, attempt: 1,
      created_at: "2026-06-15T00:00:00Z", started_at: null, finished_at: null, error_code: null, actor_display_name: "担当者 A" },
    { build_id: "full-a", kind: "full", state: "PUBLISHED", diff: null, config_revision: 3, attempt: 1,
      created_at: "2026-06-14T00:00:00Z", started_at: null, finished_at: null, error_code: null, actor_display_name: "担当者 A" },
  ] }) }));
  await apply.click();
  await expect(root.getByText("反映中", { exact: true })).toBeVisible();
  expect(calls.map(({ path, body }) => [path, body.kind])).toEqual([["builds", "diff"]]);
  await expect(root.getByText("追加 1・削除 2・更新 3")).toBeVisible();
  await expect(root.getByRole("cell", { name: "全体", exact: true })).toBeVisible();
  await expect(root.getByRole("button", { name: "取り消す" })).toHaveCount(0);
  await expectNoPageOverflow(page);
});

// 画面を開いた後に、ほかの人が先に構築を始めた（#7614）。
for (const kind of ["full", "diff"] as const) {
  test(`後から押した人には、対象の変更ではなく実行中と伝える（${kind}）`, { tag: "@responsive" }, async ({ page }) => {
    const { root, scenario, overview, start } = await setupDiff(page, {});
    await expect(start).toBeEnabled();
    Object.assign(scenario, { error: 409, reason: "BUSY" });
    overview.active_build = { build_id: "other", kind, diff: null, state: "RUNNING", config_revision: 3, attempt: 1,
      created_at: "2026-06-15T00:00:00Z", started_at: null, finished_at: null, error_code: null, actor_display_name: "担当者 B" };
    await start.click();
    await expect(root.getByText(kind === "diff" ? "差分を反映しています。構築履歴をご覧ください。" : "構築中です。構築履歴をご覧ください。")).toBeVisible();
    await expect(root.getByText(kind === "diff" ? "反映中" : "構築中", { exact: true })).toBeVisible();
    await expect(root.getByText(/実行環境が変わりました/)).toHaveCount(0);
    await expect(start).toBeDisabled();
    await expectNoPageOverflow(page);
    // 先の構築が終われば、読み直しを押さなくても構築できる。
    Object.assign(scenario, { error: 0, reason: "" });
    overview.active_build = null;
    await expect(start).toBeEnabled({ timeout: 10_000 });
    await expect(root.getByText(/実行環境が変わりました|受付状況を確認できませんでした/)).toHaveCount(0);
  });
}

test("ほかの構築で上限に達していたら、断られた後に上限の案内を出す（#7614）", async ({ page }) => {
  const { root, scenario, start } = await setupDiff(page, {});
  Object.assign(scenario, { error: 409, reason: "CONCURRENCY_LIMIT" });
  await start.click();
  await expect(root.getByText(/同時実行数の上限に達している/)).toBeVisible();
  await expect(root.getByText(/実行環境が変わりました/)).toHaveCount(0);
  await expect(start).toBeDisabled();
});

test("変更が無ければ、差分の反映を押せない理由を示す", async ({ page }) => {
  const { apply, start } = await setupDiff(page, { diff_blocked: "NO_CHANGE", change_reasons: [] });
  await expect(apply).toBeDisabled();
  await expect(apply).toHaveAccessibleDescription("反映する変更はありません。");
  await expect(start).toBeEnabled();
});

for (const [why, text] of [
  ["REBUILD_ONCE", "一度再構築すると、次から差分だけを反映できます。"],
  ["SETTINGS_CHANGED", "構築設定が変わったため、差分では反映できません。再構築してください。"],
  ["MODEL_CHANGED", "モデルか構築の条件が変わったため、差分では反映できません。再構築してください。"],
]) {
  test("差分を使えないときは、理由と再構築だけを出す " + why, { tag: "@responsive" }, async ({ page }) => {
    const { root, calls, apply, start } = await setupDiff(page, { diff_blocked: why });
    await expect(root.getByText(text)).toBeVisible();
    await expect(apply).toHaveCount(0);
    await expectNoPageOverflow(page);
    await start.click();
    await expect.poll(() => calls.map(({ body }) => body.kind)).toEqual(["full"]);
  });
}

test("取り込めなかったファイルの名前を示し、再試行できる", { tag: "@responsive" }, async ({ page }) => {
  const names = Array.from({ length: 12 }, (_, index) => `合成の資料 ${index + 1} ${"長い名前".repeat(12)}.md`);
  const { root, calls, start } = await setupDiff(page, { failed_files: names, change_reasons: [] });
  await expect(root.getByText("12 件のファイルで、一部の内容を取り込めませんでした。")).toBeVisible();
  await expect(root.getByText(names[9])).toBeVisible();
  await expect(root.getByText(names[10])).toHaveCount(0);
  await expect(root.getByText("ほか 2 件")).toBeVisible();
  await expect(start).toBeEnabled();
  await expectNoPageOverflow(page);
  await root.getByRole("button", { name: "再試行" }).click();
  await expect.poll(() => calls.map(({ body }) => body.kind)).toEqual(["diff"]);
});

test("途中で終わった反映は、変更の数が 0 でも続きから反映できる", async ({ page }) => {
  const { root } = await setupDiff(page, { diff_unfinished: true, change_reasons: [] });
  await expect(root.getByText(/前の反映が途中で終わりました/)).toBeVisible();
  await expect(root.getByRole("button", { name: "再試行" })).toBeEnabled();
});

test("差分の反映中は、どちらの構築も始められない", async ({ page }) => {
  const { root, scenario, apply, start } = await setupDiff(page, { active_build: { build_id: "diff-a", kind: "diff", state: "RUNNING" } });
  scenario.reason = "BUSY";
  await root.getByRole("button", { name: "構築対象の最新情報を取得" }).click();
  await expect(root.getByText("差分を反映しています。構築履歴をご覧ください。")).toBeVisible();
  await expect(root.getByText("反映中", { exact: true })).toBeVisible();
  await expect(apply).toBeDisabled();
  await expect(start).toBeDisabled();
});
