import { expect, type Page, test } from "./fixtures/test";

import { expectBelowOrigin, expectNoPageOverflow, mockAuthUser, mockDatabaseReady, mockLocalAuth } from "./_helpers";

// #302: 検索・回答プロファイルの参照 KB の警告（アーカイブ済み・見つからない）と、KB の名前・説明の編集。

type KnowledgeBaseStatus = "ACTIVE" | "ARCHIVED";

interface KnowledgeBaseFixture {
  id: string;
  name: string;
  description: string | null;
  status: KnowledgeBaseStatus;
}

const envelope = (data: unknown) => ({ json: { data, error_messages: [], warning_messages: [] } });

test.beforeEach(async ({ page }) => {
  await mockDatabaseReady(page);
  await mockLocalAuth(page);
});

test("検索・回答プロファイルの一覧は、参照 KB にアーカイブ済み・見つからないものがある行を要確認で示す", async ({
  page,
}) => {
  await mockKnowledgeBases(page, defaultKnowledgeBases());
  await mockSearchAnswerProfiles(page, [
    searchAnswerProfile("bv-1", "経理ビュー", ["kb-1", "kb-old", "kb-gone"]),
    searchAnswerProfile("bv-2", "人事ビュー", ["kb-1"]),
  ]);

  await page.goto("/search-answer-profiles");

  await expect(
    page.getByText("参照するナレッジベースにアーカイブ済み・見つからないものがある検索・回答プロファイルがあります")
  ).toBeVisible();
  const issueRow = page.getByTestId("search-answer-profile-row-bv-1");
  await expect(issueRow.getByText("要確認")).toBeVisible();
  await expect(issueRow.getByText("参照 KB 3 件のうち、アーカイブ済み 1 件・見つからない 1 件")).toBeAttached();
  await expect(page.getByTestId("search-answer-profile-row-bv-2").getByText("要確認")).toHaveCount(0);
  await expectNoPageOverflow(page);
});

test("検索・回答プロファイルの編集画面は、検索されない参照 KB を名前付きで警告し、外すと警告が消える", async ({
  page,
}) => {
  await mockKnowledgeBases(page, defaultKnowledgeBases());
  let patchBody: Record<string, unknown> | null = null;
  await mockSearchAnswerProfiles(
    page,
    [searchAnswerProfile("bv-1", "経理ビュー", ["kb-1", "kb-old", "kb-gone"])],
    (body) => {
      patchBody = body;
    }
  );

  await page.goto("/search-answer-profiles?id=bv-1");

  const banner = page.getByTestId("search-answer-profile-kb-issues");
  await expect(page.getByText("参照するナレッジベースの一部が検索対象になっていません")).toBeVisible();
  await expect(banner.getByText("アーカイブ済み（1 件）: 旧規程")).toBeVisible();
  await expect(banner.getByText(/見つからない（1 件。.*）: kb-gone/)).toBeVisible();
  // チップにも状態を文字で添える（色だけに頼らない）。
  const archivedChip = page.getByLabel("旧規程 を選択から外す").locator("..");
  await expect(archivedChip).toContainText("アーカイブ済み");
  const missingChip = page.getByLabel("不明なナレッジベース（kb-gone） を選択から外す").locator("..");
  await expect(missingChip).toContainText("見つかりません");
  await expectNoPageOverflow(page);

  await page.getByLabel("旧規程 を選択から外す").click();
  await page.getByLabel("不明なナレッジベース（kb-gone） を選択から外す").click();
  await expect(page.getByTestId("search-answer-profile-kb-issues")).toHaveCount(0);

  await page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true }).click();
  await expect
    .poll(() => (patchBody?.config as { knowledge_base_ids?: string[] })?.knowledge_base_ids)
    .toEqual(["kb-1"]);
});

test("参照 KB がすべて検索されない検索・回答プロファイルは、結果が 0 件になることを伝える", async ({ page }) => {
  await mockKnowledgeBases(page, defaultKnowledgeBases());
  await mockSearchAnswerProfiles(page, [searchAnswerProfile("bv-1", "旧ビュー", ["kb-old"])]);

  await page.goto("/search-answer-profiles?id=bv-1");

  await expect(
    page.getByText(
      "参照するすべてのナレッジベースが検索対象外のため、この検索・回答プロファイルの検索・回答は結果が 0 件になります。"
    )
  ).toBeVisible();
});

// #555: 名前・説明は詳細の「基本情報」の欄でそのまま編集し、PageHeader の「保存する」で保存する（検索・回答プロファイルと同じ）。
test("ナレッジベースの詳細で名前と説明を編集でき、同名は名前の欄に理由を出す", async ({ page }) => {
  const knowledgeBases = defaultKnowledgeBases();
  const patches: Record<string, unknown>[] = [];
  await mockKnowledgeBases(page, knowledgeBases, patches);
  await mockDocuments(page);

  await page.goto("/knowledge-bases/kb-1");
  await expect(page.getByRole("heading", { name: "社内規程", level: 1 })).toBeVisible();

  const form = page.getByTestId("knowledge-base-form");
  const name = form.getByLabel("名前");
  await expect(name).toHaveValue("社内規程");
  await expectNoPageOverflow(page);

  // 同じ名前の KB があるときは 409 の理由を名前の欄に出し、編集を続けられる。
  await name.fill("製品 FAQ");
  await page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    form.getByText("同じ名前のナレッジベース（アーカイブ済みを含む）がすでにあります。", {
      exact: false,
    })
  ).toBeVisible();
  await expect(name).toHaveAttribute("aria-invalid", "true");

  await name.fill("就業規則");
  await form.getByLabel("説明").fill("人事・経費の規程");
  await page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true }).click();

  await expect(page.getByText("ナレッジベースを更新しました。")).toBeVisible();
  await expect(page.getByRole("heading", { name: "就業規則", level: 1 })).toBeVisible();
  await expect(page.locator("header[data-page-header]").getByText("人事・経費の規程")).toBeVisible();
  expect(patches.at(-1)).toEqual({ name: "就業規則", description: "人事・経費の規程" });
  // 取込で使わない構築設定は送らない（adapter_config は 422 で拒否される）。
  expect(patches.every((patch) => !("adapter_config" in patch))).toBe(true);
  // 保存した値が基準になり、確認なしで一覧へ戻れる。
  await page.getByTestId("editor-back").click();
  await expect(page).toHaveURL(/\/knowledge-bases$/);
});

test("DEFAULT は名前を変えられず、説明だけを保存する", async ({ page }) => {
  const patches: Record<string, unknown>[] = [];
  await mockKnowledgeBases(page, defaultKnowledgeBases(), patches);
  await mockDocuments(page);

  await page.goto("/knowledge-bases/kb-default");
  const form = page.getByTestId("knowledge-base-form");
  await expect(form.getByLabel("名前")).toHaveAttribute("readonly", "");
  await expect(form.getByText("DEFAULT の名前は変更できません。説明だけを編集できます。")).toBeVisible();
  await form.getByLabel("説明").fill("未分類の文書");
  await page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true }).click();

  await expect(page.getByText("ナレッジベースを更新しました。")).toBeVisible();
  expect(patches.at(-1)).toEqual({ description: "未分類の文書" });
});

for (const viewport of [
  { name: "desktop", width: 1280, height: 800 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`説明が空のナレッジベースは保存するときに説明を求め、空白だけでは送らない (${viewport.name})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const patches: Record<string, unknown>[] = [];
    await mockKnowledgeBases(page, defaultKnowledgeBases(), patches);
    await mockDocuments(page);

    // 説明が必須になる前に作った KB（説明なし）も読み込める（#521）。
    await page.goto("/knowledge-bases/kb-2");
    await expect(page.getByRole("heading", { name: "製品 FAQ", level: 1 })).toBeVisible();

    const form = page.getByTestId("knowledge-base-form");
    const description = form.getByLabel("説明");
    const save = page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true });
    await expect(description).toHaveAttribute("aria-required", "true");
    // 変更しなくても、説明が空なら送らずに入力を求める。
    await save.click();
    await expect(form.getByText("説明を入力してください。")).toBeVisible();
    await expect(description).toHaveAttribute("aria-invalid", "true");
    await expect(description).toBeFocused();

    await description.fill("  ");
    await save.click();
    await expect(form.getByText("説明を入力してください。")).toBeVisible();
    expect(patches).toEqual([]);

    await description.fill(" 製品の問い合わせ ");
    await save.click();
    await expect(page.getByText("ナレッジベースを更新しました。")).toBeVisible();
    expect(patches.at(-1)).toEqual({ name: "製品 FAQ", description: "製品の問い合わせ" });
    await expectNoPageOverflow(page);
  });
}

test("アーカイブ済みのナレッジベースは名前・説明を読み取り専用にし、保存できない", async ({ page }) => {
  await mockKnowledgeBases(page, defaultKnowledgeBases());
  await mockDocuments(page);

  await page.goto("/knowledge-bases/kb-old");
  await expect(page.getByRole("heading", { name: "旧規程", level: 1 })).toBeVisible();
  const form = page.getByTestId("knowledge-base-form");
  await expect(form.getByLabel("名前")).toHaveAttribute("readonly", "");
  await expect(form.getByLabel("説明")).toHaveAttribute("readonly", "");
  await expect(page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true })).toBeDisabled();
});

test("Wiki は「Wiki を構築」を押したときだけ、未構築・要更新・失敗の文書を構築する（#7162）", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockKnowledgeBases(page, defaultKnowledgeBases());
  await mockDocuments(page);
  const row = (id: string, status: string, failure_code: string | null = null) => ({ document_id: `doc-${id}`, file_name: `synthetic-${id}.pdf`, status, failure_code, updated_at: "2026-01-01T00:00:00Z" });
  const documents = [row("a", "READY"), row("b", "NOT_BUILT"), row("c", "STALE"), { ...row("d", "FAILED", "timeout"), file_name: "synthetic-d-with-a-very-long-file-name-for-wrapping.pdf" }];
  const writes: string[] = [];
  let release: () => void = () => undefined;
  await page.route("**/api/knowledge-bases/kb-1/wiki**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    let queued: number | undefined;
    if (route.request().method() === "POST") {
      writes.push(`${route.request().method()} ${path}`);
      // 押した直後はボタンが loading になることを確かめてから応答する。
      await new Promise<void>((resolve) => { release = resolve; });
      queued = documents.filter((document) => document.status !== "READY").length;
      for (const document of documents) if (document.status !== "READY") Object.assign(document, { status: "QUEUED", failure_code: null });
    }
    await route.fulfill(envelope({ ...wikiBody(documents, route.request().url()), queued_count: queued }));
  });
  await page.clock.install();
  await page.goto("/knowledge-bases/kb-1");
  const panel = page.getByTestId("knowledge-base-wiki");
  const build = panel.getByRole("button", { name: "Wiki を構築" });
  const progress = panel.getByTestId("knowledge-base-wiki-progress");
  const rows = panel.getByTestId("knowledge-base-wiki-document");
  await expect(panel.getByRole("switch")).toHaveCount(0);
  await expect(panel).toContainText("未構築・要更新・失敗の 3 件を構築します。");
  await expect(progress).toContainText("準備済み 1 / 4 件（失敗 1 件）");
  await expect(progress.locator("progress")).toHaveAttribute("value", "1");
  // 色の指定が外れると、ブラウザの既定の濃い灰色の地になり、0% でも全部塗られて見える（#7219）。
  await expect(progress.locator("progress")).toHaveCSS("appearance", "none");
  await expect(progress.getByRole("list", { name: "構築状態ごとの件数" })).toContainText("要更新 1 件");
  // 失敗があるときは文書ごとの一覧が開き、失敗の理由を日本語で出す。
  await expect(rows.nth(3)).toContainText("時間内に案内を 1 件も作れませんでした");
  await expectNoPageOverflow(page);
  await panel.scrollIntoViewIfNeeded();
  await testInfo.attach("wiki-before-build", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  // 取込を終えた文書は対象の件数に入るだけで、構築は始まらない。
  documents.push(row("e", "NOT_BUILT"));
  await page.clock.runFor(31_000);
  await expect(panel).toContainText("未構築・要更新・失敗の 4 件を構築します。");
  expect(writes).toEqual([]);

  await build.click();
  await expect(build).toHaveAttribute("aria-busy", "true");
  release();
  await expect(panel).toContainText("4 件の構築を開始しました。");
  await expect(panel).toContainText("構築を進めています。");
  await expect(rows.nth(3)).toContainText("待機");
  await expect(progress).not.toContainText("失敗");
  await expect(build).toBeDisabled();
  await expectNoPageOverflow(page);
  await testInfo.attach("wiki-queued", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });

  // 構築中は短い間隔で状態を読み直す。
  for (const document of documents) document.status = "READY";
  await page.clock.runFor(6_000);
  await expect(progress).toContainText("準備済み 5 / 5 件");
  await expect(panel).toContainText("構築が必要な文書はありません。");
  await expect(build).toBeDisabled();
  expect(writes).toEqual(["POST /api/knowledge-bases/kb-1/wiki/build"]);
});

test("Wiki の構築の権限が無い利用者は、状態を見られるが構築を始められない（#7048）", { tag: "@responsive" }, async ({ page }) => {
  await mockAuthUser(page, { permissions: ["menu.knowledge_bases"], allowed_knowledge_base_ids: ["kb-1"] });
  await mockKnowledgeBases(page, defaultKnowledgeBases());
  await mockDocuments(page);
  const documents = [{ document_id: "doc-a", file_name: "synthetic-a.pdf", status: "FAILED", failure_code: "timeout", updated_at: "2026-01-01T00:00:00Z" }];
  await page.route("**/api/knowledge-bases/kb-1/wiki**", (route) => route.fulfill(envelope(wikiBody(documents, route.request().url()))));
  await page.goto("/knowledge-bases/kb-1");
  const panel = page.getByTestId("knowledge-base-wiki");
  const build = panel.getByRole("button", { name: "Wiki を構築" });
  await expect(build).toBeDisabled();
  await expect(build).toHaveAccessibleDescription(/利用料金がかかります。.*「Wiki の構築の実行」の権限が必要です。/);
  await expect(panel.getByTestId("knowledge-base-wiki-progress")).toContainText("失敗 1 件");
  await expectNoPageOverflow(page);
});

test("Wiki の構築状態の読込の失敗を再試行でき、アーカイブ済みでは構築を始められない", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockKnowledgeBases(page, defaultKnowledgeBases());
  await mockDocuments(page);
  let failing = true;
  await page.route("**/api/knowledge-bases/kb-old/wiki**", (route) => failing
    ? route.fulfill({ status: 503, json: { data: null, error_messages: ["合成の読込失敗"], warning_messages: [] } })
    : route.fulfill(envelope(wikiBody([{ status: "NOT_BUILT" }], route.request().url()))));
  await page.goto("/knowledge-bases/kb-old");
  const panel = page.getByTestId("knowledge-base-wiki");
  await expect(panel).toContainText("合成の読込失敗", { timeout: 15000 });
  failing = false;
  await panel.getByRole("button", { name: "再試行", exact: true }).click();
  await expect(panel).toContainText("未構築・要更新・失敗の 1 件");
  await expect(panel.getByRole("button", { name: "Wiki を構築" })).toBeDisabled();
  await expectNoPageOverflow(page);
  await panel.scrollIntoViewIfNeeded();
  await testInfo.attach("wiki-archived", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
});

test("Wiki の文書ごとの状態は server 側で名前の順にページングし、件数は KB 全体で数える", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockKnowledgeBases(page, defaultKnowledgeBases());
  await mockDocuments(page);
  // 合成の 130 件。103 件目だけ失敗（2 ページ目に入る）。
  const documents = Array.from({ length: 130 }, (_, index) => {
    const n = String(index + 1).padStart(2, "0");
    const failed = index === 102;
    return { document_id: `doc-${n}`, file_name: `synthetic-${n}.md`, status: failed ? "FAILED" : "READY", failure_code: failed ? "build_failed" : null, updated_at: "2026-01-01T00:00:00Z" };
  });
  const requested: string[] = [];
  await page.route("**/api/knowledge-bases/kb-1/wiki**", async (route) => {
    const url = new URL(route.request().url());
    requested.push(`${url.searchParams.get("offset")}/${url.searchParams.get("limit")}`);
    await route.fulfill(envelope(wikiBody(documents, route.request().url())));
  });
  await page.goto("/knowledge-bases/kb-1");
  const panel = page.getByTestId("knowledge-base-wiki");
  const progress = panel.getByTestId("knowledge-base-wiki-progress");
  // 進捗と失敗の件数は表示中のページではなく KB 全体。
  await expect(progress).toContainText("準備済み 129 / 130 件（失敗 1 件）");
  const list = panel.getByTestId("knowledge-base-wiki-documents");
  await expect(list).toContainText("130 件");
  const rows = panel.getByTestId("knowledge-base-wiki-document");
  await expect(rows).toHaveCount(100);
  await expect(rows.first()).toContainText("synthetic-01.md");
  const pagination = panel.getByRole("navigation", { name: "文書ごとの構築状態のページ" });
  await expect(pagination).toContainText("1–100 / 130 件");
  await panel.scrollIntoViewIfNeeded();
  await testInfo.attach("wiki-page-1", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  await pagination.getByRole("button", { name: "次へ" }).click();
  await expect(pagination).toContainText("101–130 / 130 件");
  await expect(rows).toHaveCount(30);
  await expect(rows.first()).toContainText("synthetic-101.md");
  await expect(rows.nth(2)).toContainText("synthetic-103.md");
  await expect(rows.nth(2)).toContainText("失敗");
  await expect(progress).toContainText("準備済み 129 / 130 件（失敗 1 件）");
  await expectNoPageOverflow(page);
  await testInfo.attach("wiki-page-2", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  // 表示件数を変えると 1 ページ目に戻る。
  await pagination.getByRole("combobox", { name: "表示件数" }).click();
  await page.getByRole("option", { name: "10 件" }).click();
  await expect(pagination).toContainText("1–10 / 130 件");
  await expect(rows).toHaveCount(10);
  expect(requested).toEqual(expect.arrayContaining(["0/100", "100/100", "0/10"]));
});

/** Wiki の API の応答（`offset` / `limit` の 1 ページ分と、KB 全体の件数）。 */
function wikiBody(documents: { status: string }[], url: string) {
  const params = new URL(url).searchParams;
  const offset = Number(params.get("offset") ?? 0);
  const limit = Number(params.get("limit") ?? 100);
  const items = documents.slice(offset, offset + limit);
  return {
    counts: documents.reduce<Record<string, number>>((all, row) => ({ ...all, [row.status]: (all[row.status] ?? 0) + 1 }), {}),
    documents: { items, total: documents.length, limit, offset, has_next: offset + items.length < documents.length },
  };
}

function defaultKnowledgeBases(): KnowledgeBaseFixture[] {
  return [
    { id: "kb-default", name: "DEFAULT", description: null, status: "ACTIVE" },
    { id: "kb-1", name: "社内規程", description: "経費・人事", status: "ACTIVE" },
    { id: "kb-2", name: "製品 FAQ", description: null, status: "ACTIVE" },
    { id: "kb-old", name: "旧規程", description: null, status: "ARCHIVED" },
  ];
}

function summary(item: KnowledgeBaseFixture) {
  return {
    ...item,
    default_search_mode: "hybrid",
    document_count: 1,
    indexed_document_count: 1,
    error_document_count: 0,
    searchable_chunk_count: 2,
    created_at: "2026-06-15T00:00:00Z",
    updated_at: "2026-06-15T00:00:00Z",
    archived_at: item.status === "ARCHIVED" ? "2026-06-16T00:00:00Z" : null,
  };
}

function detail(item: KnowledgeBaseFixture) {
  return {
    ...summary(item),
    retrieval_config: {},
    adapter_config: { version: 1, ingestion: {}, query: {} },
  };
}

async function mockKnowledgeBases(
  page: Page,
  knowledgeBases: KnowledgeBaseFixture[],
  patches: Record<string, unknown>[] = []
) {
  await page.route("**/api/knowledge-bases**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const parts = url.pathname.split("/").filter(Boolean);
    const id = parts[2];
    if (request.method() === "GET" && url.pathname === "/api/knowledge-bases") {
      const status = url.searchParams.get("status");
      const q = url.searchParams.get("q");
      const ids = url.searchParams.getAll("ids");
      const items = knowledgeBases.filter(
        (item) =>
          (ids.length === 0 || ids.includes(item.id)) &&
          (!status || item.status === status) &&
          (!q || item.name.includes(q))
      );
      await route.fulfill(
        envelope({ items: items.map(summary), total: items.length, limit: 50, offset: 0, has_next: false })
      );
      return;
    }
    const knowledgeBase = knowledgeBases.find((item) => item.id === id);
    if (!knowledgeBase) {
      await route.fulfill({ status: 404, json: { data: null, error_messages: ["not found"], warning_messages: [] } });
      return;
    }
    if (request.method() === "PATCH" && parts.length === 3) {
      const body = request.postDataJSON() as { name?: string; description?: string | null };
      patches.push(body);
      if (
        body.name &&
        knowledgeBases.some(
          (item) => item.id !== id && item.name.toLowerCase() === body.name?.toLowerCase()
        )
      ) {
        await route.fulfill({
          status: 409,
          json: {
            data: null,
            error_messages: [
              "同じ名前のナレッジベース（アーカイブ済みを含む）がすでにあります。別の名前を指定してください。",
            ],
            warning_messages: [],
          },
        });
        return;
      }
      if (body.name !== undefined) knowledgeBase.name = body.name;
      if ("description" in body) knowledgeBase.description = body.description ?? null;
      await route.fulfill(envelope(detail(knowledgeBase)));
      return;
    }
    if (request.method() === "GET" && parts.length === 3) {
      await route.fulfill(envelope(detail(knowledgeBase)));
      return;
    }
    await route.fulfill({ status: 404, json: { detail: "not found" } });
  });
}

async function mockDocuments(page: Page) {
  await page.route("**/api/documents**", async (route) => {
    await route.fulfill(envelope({ items: [], total: 0, limit: 10, offset: 0, has_next: false }));
  });
}

function searchAnswerProfile(id: string, name: string, knowledgeBaseIds: string[]) {
  return { id, name, knowledgeBaseIds };
}

async function mockSearchAnswerProfiles(
  page: Page,
  views: { id: string; name: string; knowledgeBaseIds: string[] }[],
  onPatch?: (body: Record<string, unknown>) => void
) {
  const known = new Map(defaultKnowledgeBases().map((item) => [item.id, item]));
  const toDetail = (view: { id: string; name: string; knowledgeBaseIds: string[] }) => {
    const refs = view.knowledgeBaseIds
      .map((kbId) => known.get(kbId))
      .filter((item): item is KnowledgeBaseFixture => Boolean(item))
      .map((item) => ({ id: item.id, name: item.name, status: item.status }));
    const missing = view.knowledgeBaseIds.filter((kbId) => !known.has(kbId));
    return {
      id: view.id,
      name: view.name,
      description: `${view.name}の用途`,
      status: "ACTIVE",
      knowledge_base_count: view.knowledgeBaseIds.length,
      archived_knowledge_base_count: refs.filter((ref) => ref.status === "ARCHIVED").length,
      missing_knowledge_base_count: missing.length,
      created_at: "2026-06-19T00:00:00Z",
      updated_at: "2026-06-19T00:00:00Z",
      archived_at: null,
      config: {
        version: 1,
        knowledge_base_ids: view.knowledgeBaseIds,
        query: {
          guardrail_policy: null,
          evaluation_suite: null,
        },
      },
      knowledge_bases: refs,
      missing_knowledge_base_ids: missing,
    };
  };
  await page.route("**/api/search-answer-profiles**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const id = pathname.split("/")[3];
    if (pathname.endsWith("/approved-faq")) {
      await route.fulfill(envelope({ search_answer_profile_id: id, records: [] }));
      return;
    }
    if (pathname.endsWith("/runtime-knowledge")) {
      await route.fulfill(envelope({ search_answer_profile_id: id, terms: [] }));
      return;
    }
    const view = views.find((item) => item.id === id);
    if (id && view) {
      if (request.method() === "PATCH") {
        const body = request.postDataJSON() as Record<string, unknown>;
        onPatch?.(body);
        view.knowledgeBaseIds =
          (body.config as { knowledge_base_ids?: string[] })?.knowledge_base_ids ?? view.knowledgeBaseIds;
      }
      await route.fulfill(envelope(toDetail(view)));
      return;
    }
    const items = views.map(toDetail);
    await route.fulfill(envelope({ items, total: items.length, limit: 20, offset: 0, has_next: false }));
  });
}

test("先に別の利用者が構築を始めていたら、開始の文は出さずに今の状態を出す（#7162）", { tag: "@responsive" }, async ({ page }) => {
  await mockKnowledgeBases(page, defaultKnowledgeBases());
  await mockDocuments(page);
  const document = { document_id: "doc-a", file_name: "synthetic-a.pdf", status: "NOT_BUILT", failure_code: null, updated_at: null };
  await page.route("**/api/knowledge-bases/kb-1/wiki**", (route) => {
    const post = route.request().method() === "POST";
    if (post) document.status = "RUNNING";
    return route.fulfill(envelope({ ...wikiBody([document], route.request().url()), queued_count: post ? 0 : null }));
  });
  await page.goto("/knowledge-bases/kb-1");
  const panel = page.getByTestId("knowledge-base-wiki");
  await panel.getByRole("button", { name: "Wiki を構築" }).click();
  await expect(panel).toContainText("構築を進めています。");
  await expect(panel).not.toContainText("構築を開始しました");
});

test("Wiki の構築を始められなかったことは、押したボタンの直下に出す（#6212）", { tag: "@responsive" }, async ({ page }) => {
  await mockKnowledgeBases(page, defaultKnowledgeBases());
  await mockDocuments(page);
  const documents = [{ document_id: "doc-a", file_name: "synthetic-a.pdf", status: "NOT_BUILT", failure_code: null, updated_at: null }];
  await page.route("**/api/knowledge-bases/kb-1/wiki**", (route) => route.request().method() === "POST"
    ? route.fulfill({ status: 500, json: { data: null, error_messages: ["合成の開始の失敗"], warning_messages: [] } })
    : route.fulfill(envelope(wikiBody(documents, route.request().url()))));
  await page.goto("/knowledge-bases/kb-1");
  const panel = page.getByTestId("knowledge-base-wiki");
  const build = panel.getByRole("button", { name: "Wiki を構築" });
  await build.click();
  const failure = panel.getByText("構築を開始できませんでした。");
  await expect(panel.getByText("合成の開始の失敗")).toBeVisible();
  await expectBelowOrigin(failure, build);
  await expectBelowOrigin(panel.getByTestId("knowledge-base-wiki-progress"), failure);
  // もう一度押せる。
  await expect(build).toBeEnabled();
  await expectNoPageOverflow(page);
});
