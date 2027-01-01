import { editThreeLineProse } from "./_multiline-prose";
import { expect, type Page, type Route, test } from "./fixtures/test";

import { refetchInBackground, refusedAsStale, reloadAfterEditConflict, editVersion, expectNoPageOverflow, mockDatabaseReady, mockLocalAuth, selectSearchAnswerProfile } from "./_helpers";

/**
 * ナレッジベースごとの項目抽出の定義（#548）と、抽出項目の値による検索の絞り込み（#549）。
 */

const envelope = (data: unknown) => ({ json: { data, error_messages: [], warning_messages: [] } });

const DEFAULT_FIELDS = [{ name: "請求書番号", description: "", value_type: "string" }];
const CONTRACT_FIELDS = [
  { name: "契約番号", description: "", value_type: "string" },
  { name: "金額", description: "契約金額", value_type: "number" },
  { name: "契約日", description: "", value_type: "date" },
  { name: "自動更新", description: "", value_type: "bool" },
];

const KB = {
  id: "kb-1",
  name: "契約書",
  description: "契約書の文書",
  status: "ACTIVE",
  default_search_mode: "hybrid",
  document_count: 0,
  indexed_document_count: 0,
  error_document_count: 0,
  searchable_chunk_count: 0,
  created_at: "2026-06-15T00:00:00Z",
  updated_at: "2026-06-15T00:00:00Z",
  archived_at: null,
  retrieval_config: {},
  adapter_config: { version: 1, ingestion: {}, query: {} },
};

/** アプリの外観の設定（localStorage）でテーマを切り替える。 */
async function useTheme(page: Page, theme: "light" | "dark") {
  await page.addInitScript((value) => {
    window.localStorage.setItem(
      "production-ready-suite.ui",
      JSON.stringify({ state: { theme: value }, version: 0 })
    );
  }, theme);
}

test.beforeEach(async ({ page }) => {
  await mockDatabaseReady(page);
  await mockLocalAuth(page);
});

async function mockKnowledgeBase(
  page: Page,
  { delayMs = 0, onOwn }: { delayMs?: number; onOwn?: (save: (fields: typeof CONTRACT_FIELDS | null) => void) => void } = {}
) {
  let own: typeof CONTRACT_FIELDS | null = null;
  const puts: unknown[] = [];
  onOwn?.((fields) => {
    own = fields;
  });
  await page.route("**/api/documents**", (route) =>
    route.fulfill(envelope({ items: [], total: 0, limit: 10, offset: 0, has_next: false }))
  );
  await page.route("**/api/knowledge-bases**", (route) =>
    route.fulfill(envelope({ items: [KB], total: 1, limit: 20, offset: 0, has_next: false }))
  );
  await page.route("**/api/knowledge-bases/kb-1", (route) => route.fulfill(envelope(KB)));
  await page.route("**/api/knowledge-bases/kb-1/extraction-fields", async (route) => {
    if (route.request().method() === "PUT") {
      if (await refusedAsStale(route, own)) return;
      const body = route.request().postDataJSON() as { fields: typeof CONTRACT_FIELDS | null };
      puts.push(body);
      own = body.fields;
    } else if (delayMs) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    await route.fulfill(
      envelope({ etag: editVersion(own), inherits_default: own === null, fields: own ?? DEFAULT_FIELDS, default_fields: DEFAULT_FIELDS })
    );
  });
  return puts;
}

for (const theme of ["light", "dark"] as const) {
  test(`KB の抽出する項目: 既定を使い、KB の定義を作って編集し、既定に戻す（${theme}）`, async ({
    page,
  }) => {
    await useTheme(page, theme);
    const puts = await mockKnowledgeBase(page);
    await page.goto("/knowledge-bases/kb-1");

    const section = page.getByTestId("knowledge-base-extraction-fields");
    await expect(section.getByRole("heading", { name: "抽出する項目" })).toBeVisible();
    await expect(section).toContainText("全体の既定の項目（1 件）を使っています");
    await expect(section.getByRole("list", { name: "抽出する項目" })).toContainText("請求書番号");
    await expectNoPageOverflow(page);

    await section.getByRole("button", { name: "既定をもとに項目を定義" }).click();
    await expect(section.getByTestId("knowledge-base-extraction-fields-editor")).toBeVisible();
    expect(puts).toEqual([{ fields: DEFAULT_FIELDS }]);

    // KB の定義を編集して保存する（全体の既定の編集欄と同じ部品）。
    await section.getByRole("button", { name: "項目を追加" }).click();
    await section.getByRole("textbox", { name: /項目名/ }).last().fill("契約日");
    await section.getByRole("combobox", { name: "値の型" }).last().click();
    await page.getByRole("option", { name: "日付" }).click();
    await section.getByRole("button", { name: "項目の定義を保存" }).click();
    await expect(section).toContainText("項目の定義を保存しました。");
    expect(puts.at(-1)).toEqual({
      fields: [
        { name: "請求書番号", description: "", value_type: "string" },
        { name: "契約日", description: "", value_type: "date" },
      ],
    });
    await expectNoPageOverflow(page);
    await section.screenshot({ path: test.info().outputPath(`kb-extraction-fields-${theme}.png`) });

    // 並びは 保存 → 変更を破棄 → 全体の既定に戻す（#5458）。
    await expect(section.getByRole("group", { name: "項目の定義の操作" }).getByRole("button")).toHaveText([
      "項目の定義を保存",
      "変更を破棄",
      "全体の既定に戻す",
    ]);
    // 全体の既定に戻すは全体の既定の項目を編集欄に入れるだけで、確認も送信もしない（#5543）。
    const putCount = puts.length;
    await section.getByRole("button", { name: "全体の既定に戻す" }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    expect(puts).toHaveLength(putCount);
    await expect(section.getByRole("textbox", { name: /項目名/ })).toHaveCount(1);
    await expect(section.getByRole("textbox", { name: /項目名/ })).toHaveValue("請求書番号");
    await expect(section).toContainText("全体の既定の項目を入れました。「保存」でこのナレッジベースの定義を消し、全体の既定を使います。");
    // そのまま保存すると、写しではなく KB の定義の削除（fields: null）を送り、全体の既定を使う。
    await section.getByRole("button", { name: "項目の定義を保存" }).click();
    await expect(section).toContainText("全体の既定の項目（1 件）を使っています");
    expect(puts.at(-1)).toEqual({ fields: null });
  });
}

test("KB の抽出する項目: ほかの人が先に保存していたら知らせ、入力の途中で消さない", { tag: "@responsive" }, async ({ page }) => {
  let saveByOther: (fields: typeof CONTRACT_FIELDS | null) => void = () => undefined;
  const puts = await mockKnowledgeBase(page, { onOwn: (save) => { saveByOther = save; } });
  await page.goto("/knowledge-bases/kb-1");
  const section = page.getByTestId("knowledge-base-extraction-fields");
  const names = section.getByRole("textbox", { name: /項目名/ });
  const save = section.getByRole("button", { name: "項目の定義を保存" });

  // 定義を作る前に、ほかの人が先に定義していた。その定義を出す。
  const define = section.getByRole("button", { name: "既定をもとに項目を定義" });
  await expect(define).toBeVisible();
  saveByOther(CONTRACT_FIELDS.slice(0, 2));
  await define.click();
  await expect(names).toHaveCount(2);
  await expect(section.getByRole("alert")).toHaveCount(0);
  expect(puts).toHaveLength(0);

  // 裏の取り直しに失敗しても、編集欄を片付けない。
  await names.first().fill("自分の項目");
  await page.route("**/api/knowledge-bases/kb-1/extraction-fields", (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
  const failed = page.waitForResponse((response) => response.status() === 503);
  await refetchInBackground(page);
  await failed;
  await expect(names.first()).toHaveValue("自分の項目");

  // 編集の途中で、ほかの人が項目を足した。
  await names.first().fill("自分の項目");
  saveByOther(CONTRACT_FIELDS);
  await refetchInBackground(page);
  await save.click();
  await expect(names.first()).toHaveValue("自分の項目");
  await reloadAfterEditConflict(page, "knowledge-base-extraction-fields-editor-save-error");
  await expect(names).toHaveCount(4);

  // 編集の途中で、ほかの人が全体の既定に戻した。編集欄は片付けず、保存のときに知らせる。
  await names.first().fill("自分の項目");
  saveByOther(null);
  const refetched = page.waitForResponse("**/api/knowledge-bases/kb-1/extraction-fields");
  await refetchInBackground(page);
  await refetched;
  await expect(names.first()).toHaveValue("自分の項目");
  await save.click();
  await reloadAfterEditConflict(page, "knowledge-base-extraction-fields-editor-save-error");
  await expect(section).toContainText("全体の既定の項目（1 件）を使っています");
  expect(puts).toHaveLength(0);
});

test("KB の抽出する項目: 保存中は、どの欄も変えられない", async ({ page }) => {
  await mockKnowledgeBase(page, { onOwn: (save) => save(CONTRACT_FIELDS.slice(0, 1)) });
  await page.goto("/knowledge-bases/kb-1");
  const section = page.getByTestId("knowledge-base-extraction-fields");
  let finish: () => void = () => undefined;
  const held = new Promise<void>((resolve) => { finish = resolve; });
  await page.route("**/api/knowledge-bases/kb-1/extraction-fields", async (route) => {
    if (route.request().method() === "PUT") await held;
    await route.fallback();
  });
  await section.getByRole("textbox", { name: /項目名/ }).fill("自分の項目");
  await section.getByRole("button", { name: "項目の定義を保存" }).click();
  await expect(section.getByRole("combobox", { name: "値の型" })).toBeDisabled();
  await expect(section.getByRole("textbox", { name: /項目名/ })).toBeDisabled();
  finish();
  await expect(section).toContainText("項目の定義を保存しました。");
});

test("KB の抽出する項目: 読み込み中は経過時間と形の Skeleton を出す", async ({ page }) => {
  await mockKnowledgeBase(page, { delayMs: 1500 });
  await page.goto("/knowledge-bases/kb-1");
  await expect(page.getByTestId("knowledge-base-extraction-fields-loading")).toBeVisible();
  await expect(page.getByTestId("knowledge-base-extraction-fields")).toContainText(
    "全体の既定の項目"
  );
});

const VIEWS = [
  {
    id: "bv-1",
    name: "契約ビュー",
    description: null,
    status: "ACTIVE",
    knowledge_base_count: 1,
    created_at: "2026-06-19T00:00:00Z",
    updated_at: "2026-06-19T00:00:00Z",
    archived_at: null,
  },
];

async function mockSearchPage(page: Page) {
  await page.route("**/api/search-answer-profiles**", (route) =>
    route.fulfill(envelope({ items: VIEWS, total: 1, limit: 50, offset: 0, has_next: false }))
  );
  await page.route("**/api/search/answers**", (route) =>
    route.fulfill(envelope({ items: [], total: 0, limit: 10, offset: 0, has_next: false }))
  );
  await page.route("**/api/settings/answer-records", (route) =>
    route.fulfill(envelope({ retention_days: 30 }))
  );
  await page.route("**/api/feedback/current**", (route) => route.fulfill(envelope([])));
  await page.route("**/api/search/extraction-fields**", (route) =>
    route.fulfill(envelope({ fields: CONTRACT_FIELDS }))
  );
  const bodies: Array<{ filters?: Record<string, string> }> = [];
  await page.route("**/api/search/stream", async (route: Route) => {
    bodies.push(route.request().postDataJSON() as { filters?: Record<string, string> });
    await route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: [
        'event: metadata\ndata: {"trace_id":"t-1","elapsed_ms":10,"guardrail_warnings":[],"diagnostics":{}}',
        "event: citations\ndata: []",
        'event: delta\ndata: {"text":"回答"}',
        'event: done\ndata: {"trace_id":"t-1"}',
        "",
      ].join("\n\n"),
    });
  });
  return bodies;
}

async function openFieldFilters(page: Page) {
  await page.goto("/search");
  await selectSearchAnswerProfile(page, /契約ビュー/);
  await page.getByTestId("search-advanced-toggle").click();
  await page.getByTestId("search-extraction-toggle").click();
}

async function addCondition(page: Page, fieldLabel: RegExp) {
  await page.getByRole("button", { name: "条件を追加" }).click();
  await page.getByRole("button", { name: /^項目 / }).last().click();
  await page.getByRole("option", { name: fieldLabel }).click();
}

for (const theme of ["light", "dark"] as const) {
  test(`検索の詳細条件で抽出項目の値の条件を型に合った入力で足して検索する（${theme}）`, async ({
    page,
  }) => {
    await useTheme(page, theme);
    const bodies = await mockSearchPage(page);
    await openFieldFilters(page);

    await addCondition(page, /金額/);
    await page.getByRole("textbox", { name: "下限（以上）" }).fill("1000000");
    await addCondition(page, /契約日/);
    await page.getByLabel("開始日（この日を含む）").fill("2025-01-01");
    await page.getByLabel("終了日（この日を含む）").fill("2025-12-31");
    await addCondition(page, /自動更新/);
    await page.getByRole("combobox", { name: "値（一致）" }).last().click();
    await page.getByRole("option", { name: "はい" }).click();
    await addCondition(page, /契約番号/);
    await page.getByRole("textbox", { name: "値（一致）" }).fill("C-1");
    await expectNoPageOverflow(page);
    await page
      .getByTestId("search-extraction-field-filters")
      .screenshot({ path: test.info().outputPath(`search-extraction-fields-${theme}.png`) });

    await page.getByRole("textbox", { name: "RAG 検索" }).fill("更新条件は？");
    await page.getByRole("button", { name: "送信", exact: true }).click();
    await expect(page.getByText("回答", { exact: true }).first()).toBeVisible();

    expect(JSON.parse(bodies[0].filters?.extraction_fields ?? "[]")).toEqual([
      { name: "金額", value_type: "number", op: "gte", value: "1000000" },
      { name: "契約日", value_type: "date", op: "gte", value: "2025-01-01" },
      { name: "契約日", value_type: "date", op: "lte", value: "2025-12-31" },
      { name: "自動更新", value_type: "bool", op: "eq", value: "true" },
      { name: "契約番号", value_type: "string", op: "eq", value: "C-1" },
    ]);
    const applied = page.getByLabel("適用中の詳細条件");
    await expect(applied).toContainText("金額 ≥ 1000000");
    await expect(applied).toContainText("自動更新: はい");
  });
}

test("数値でない値の条件は誤りを出して検索しない", async ({ page }) => {
  const bodies = await mockSearchPage(page);
  await openFieldFilters(page);
  await addCondition(page, /金額/);
  await page.getByRole("textbox", { name: "上限（以下）" }).fill("百万");
  await expect(page.getByText("数値を入力してください")).toBeVisible();

  await page.getByRole("textbox", { name: "RAG 検索" }).fill("金額は？");
  await page.getByRole("button", { name: "送信", exact: true }).click();
  await expect(page.getByRole("button", { name: /^項目 / })).toBeFocused();
  expect(bodies).toEqual([]);
});

test("抽出する項目の説明は3行で編集し、Enterで保存せず内部改行を保存して再表示する", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const puts = await mockKnowledgeBase(page);
  await page.goto("/knowledge-bases/kb-1");
  const section = page.getByTestId("knowledge-base-extraction-fields");
  await section.getByRole("button", { name: "既定をもとに項目を定義" }).click();
  const description = section.getByRole("textbox", { name: "説明", exact: true }).first();
  const text = await editThreeLineProse(description);
  expect(puts).toHaveLength(1);
  await section.getByRole("button", { name: "項目の定義を保存" }).click();
  await expect.poll(() => puts.at(-1)).toMatchObject({ fields: [{ description: text }] });
  await page.reload();
  await expect(description).toHaveValue(text);
  await expectNoPageOverflow(page);
  await section.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("multiline-extraction-description.png") });
});
