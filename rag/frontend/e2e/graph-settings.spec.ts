import { expect, test, type Page } from "./fixtures/test";
import { apiEnvelope, dbUser, expectNoPageOverflow, mockAuthUser, mockLocalAuth } from "./_helpers";

async function setupGraph(page: Page, options: { conflict?: boolean; readOnly?: boolean; empty?: boolean; initial?: boolean; revoked?: 403 | 404 } = {}) {
  await mockLocalAuth(page);
  if (options.readOnly) await mockAuthUser(page, dbUser({ permissions: ["menu.knowledge_bases"], allowed_knowledge_base_ids: ["kb-a"] }));
  const now = "2026-06-15T00:00:00Z";
  const kb = {
    id: "kb-a", name: "ナレッジベース A", description: "合成データ", status: "ACTIVE", document_count: 3,
    indexed_document_count: 3, searchable_chunk_count: 6, error_document_count: 0, created_at: now, updated_at: now,
    archived_at: null, retrieval_config: {}, adapter_config: { version: 1, ingestion: {}, query: {} },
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
  await page.route("**/api/knowledge-bases/kb-a**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const ok = (data: unknown) => route.fulfill({ json: apiEnvelope(data) });
    if (path.includes("/graph/")) requests.push(req.method());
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
  await expect(page.getByRole("heading", { level: 1, name: kb.name })).toBeVisible();
  return { root: page.getByTestId("knowledge-base-graph-settings"), requests, changes };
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
