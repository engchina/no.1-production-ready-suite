import { expect, test, type Page } from "./fixtures/test";
import { FLOW_STAGES } from "./_prompt-stage-fixtures";
import { expectEditConflict, editVersion, apiEnvelope, expectNoPageOverflow, mockAuthUser, mockLocalAuth, openSidebarNav } from "./_helpers";
import { findObscuredFocus, readDocumentTitle } from "../../../platform/packages/ui/e2e/focus-checks";
import { findLoadingStandardViolations } from "../../../platform/packages/ui/e2e/loading-checks";

// 検索方法の画面。検索・回答の既定、検索関連プロンプトを持つ。
// 以前の検索モード・検索オプションと、根拠確認・回答スタイル・高度な検索の画面は削除した。

test.beforeEach(async ({ page }) => {
  await mockLocalAuth(page);
});

for (const viewport of [
  { name: "desktop", width: 1280, height: 900, collapse: false },
  { name: "mobile", width: 375, height: 812, collapse: true },
]) {
  test(`検索方法の画面は回答の設定と検索プロンプトを出す (${viewport.name})`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    if (viewport.collapse) await collapseSidebar(page);
    await mockRetrievalCards(page);
    const removedSettingRequests: string[] = [];
    page.on("request", (request) => { if (/\/api\/settings\/(answer-records|query-history)$/.test(request.url())) removedSettingRequests.push(request.method()); });

    await page.goto("/settings/retrieval");

    await expect(page.getByRole("heading", { name: "検索方法", exact: true, level: 1 })).toBeVisible();
    await expect(page.getByTestId("answering-settings-card")).toBeVisible();
    await expect(page.getByText("5～200 件（既定 100）。ベクトル・全文の検索ごとに取る候補の数で、回答に使う根拠の数とは別です。", { exact: true })).toBeVisible();
    await page.locator('[id^="answering-retrieval-query-limit-"][id$="-hint"]').screenshot({ path: testInfo.outputPath("retrieval-query-limit-hint.png") });
    await expect(page.getByRole("button", { name: "回答の設定を保存", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "保存期間を保存" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "質問履歴の設定を保存" })).toHaveCount(0);
    await expect(page.getByText("回答の記録の保存期間", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "保存期間", exact: true })).toHaveCount(0);
    await expect(page.getByText("質問履歴", { exact: true })).toHaveCount(0);
    expect(removedSettingRequests).toEqual([]);
    await page.getByTestId("answer-prompt-stages-card").scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("retrieval-without-history-settings.png") });
    // 削除した検索モード・検索オプション（#595）は出さない。
    await expect(page.getByRole("radiogroup", { name: "検索モード" })).toHaveCount(0);
    await expect(page.getByRole("switch", { name: "クエリ拡張" })).toHaveCount(0);
    await expect(page.getByTestId("answer-prompt-unused-note")).toHaveCount(0);
    // 画面の文言に移植元の呼び名（DocRAG）を出さない。
    await expect(page.locator("main")).not.toContainText("DocRAG");
    // 375px ではナビがドロワー（#367）。開いて現在地を確かめる。削除した画面はナビに出さない。
    const nav = await openSidebarNav(page);
    await expect(nav.getByRole("link", { name: "検索方法" })).toHaveAttribute("aria-current", "page");
    for (const removed of ["根拠確認", "回答スタイル", "高度な検索"]) {
      await expect(nav.getByRole("link", { name: removed })).toHaveCount(0);
    }
    await expectNoPageOverflow(page);
  });

  test(`検索方法の画面の読み込み中は各カードの先頭に経過時間を 1 か所ずつ出し、ページの先頭に重ねない (${viewport.name})`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    if (viewport.collapse) await collapseSidebar(page);
    // 回答の設定とプロンプトは別々に読む（読めたものから出す）。それぞれの応答を別々に止める。
    let releaseAnswering: () => void = () => undefined;
    let releasePrompts: () => void = () => undefined;
    const answeringGate = new Promise<void>((resolve) => (releaseAnswering = resolve));
    const promptsGate = new Promise<void>((resolve) => (releasePrompts = resolve));
    await page.route("**/api/settings/answering", async (route) => {
      await answeringGate;
      await route.fulfill({ json: apiEnvelope(ANSWERING_SETTINGS) });
    });
    await page.route("**/api/settings/answer-prompts", async (route) => {
      await promptsGate;
      await route.fulfill({ json: apiEnvelope({ prompts: [], stages: FLOW_STAGES }) });
    });

    await page.goto("/settings/retrieval");

    // ページの先頭の読み込み中の表示は無い（カードの表示と重ねない。#4649）。
    await expect(page.getByTestId("settings-retrieval-loading")).toHaveCount(0);
    const answering = page.getByTestId("answering-settings-loading");
    const prompts = page.getByTestId("settings-retrieval-prompts-loading");
    await expect(answering).toContainText("回答の検索と生成の設定を読み込んでいます");
    await expect(prompts).toContainText("プロンプトを読み込んでいます");
    // カードは読み込み中も枠を出し、保存のボタンはまだ出さない（寸法を予約する）。
    await expect(page.getByTestId("answering-settings-card")).toBeVisible();
    await expect(page.getByRole("button", { name: "回答の設定を保存", exact: true })).toHaveCount(0);
    // 縦に並ぶ 2 つのカードは別々の領域なので、経過時間は各カードに 1 つずつ（灰色の枠・全幅・Skeleton）。
    await expect(answering.getByRole("timer")).toHaveCount(1);
    await expect(prompts.getByRole("timer")).toHaveCount(1);
    expect(await findLoadingStandardViolations(page, { expectCount: 2, skeleton: true })).toEqual([]);

    // 回答の設定だけ読めたら、プロンプトのカードの表示だけが残る。
    releaseAnswering();
    await expect(answering).toHaveCount(0);
    await expect(page.getByRole("button", { name: "回答の設定を保存", exact: true })).toBeVisible();
    await expect(page.getByRole("timer")).toHaveCount(1);
    expect(await findLoadingStandardViolations(page, { expectCount: 1, skeleton: true })).toEqual([]);
    await prompts.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("loading-retrieval-prompts.png") });

    releasePrompts();
    await expect(prompts).toHaveCount(0);
    await expect(page.getByTestId("answer-prompt-stages-card")).toBeVisible();
    await expectNoPageOverflow(page);
  });

  test(`削除した設定の画面の URL は検索方法へ移す (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    if (viewport.collapse) await collapseSidebar(page);
    await mockRetrievalCards(page);

    for (const removed of ["/settings/grounding", "/settings/generation", "/settings/agentic"]) {
      await page.goto(removed);
      await expect(page).toHaveURL(/\/settings\/retrieval$/);
      await expect(page.getByRole("heading", { name: "検索方法", exact: true, level: 1 })).toBeVisible();
    }
  });
}

test("検索方法の権限が無い利用者は、削除した画面の URL から権限なしの画面へ移る", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 760 });
  await mockAuthUser(page, { permissions: ["menu.chat"] });

  await page.goto("/settings/grounding");

  await expect(page).toHaveURL(/\/forbidden/);
});




const ANSWERING_SETTINGS = {
  etag: "v1",
  hybrid_search_backend: "oracle_hybrid_index",
  rrf_method_ratio: [1, 1],
  runtime_terms_search_enabled: false,
  neighbor_child_count: 3,
  rerank_enabled: true,
  config_source: "runtime",
  entity_expansion_enabled: true,
  entity_expansion_max_chunks: 3,
  reference_outline_selection_enabled: false,
  reference_outline_selection_max_documents: 3,
  outline_selection_enabled: false,
  outline_selection_max_documents: 3,
  section_expansion_enabled: true,
  section_expansion_max_levels: 1,
  answer_timeout_seconds: 600,
};

async function mockAnsweringSettings(page: Page, saved: unknown[] = [], initial: Record<string, unknown> = {}) {
  let current = { ...ANSWERING_SETTINGS, ...initial };
  await page.route("**/api/settings/answering", async (route) => {
    if (route.request().method() === "PATCH") {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      saved.push(body);
      current = { ...current, ...body, etag: editVersion({ ...current, ...body, etag: undefined }) };
      await route.fulfill({
        json: { data: current, error_messages: [], warning_messages: [] },
      });
      return;
    }
    await route.fulfill({ json: { data: current, error_messages: [], warning_messages: [] } });
  });
}

test("回答の検索と生成の既定を読み込めないときは、その欄だけに理由を出す (#593)", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 760 });
  await mockRetrievalCards(page);
  await page.route("**/api/settings/answering", (route) =>
    route.fulfill({
      status: 503,
      json: { data: null, error_messages: ["読み込めません"], warning_messages: [] },
    })
  );

  await page.goto("/settings/retrieval");

  // 取得の失敗は API の理由と再試行をそのカードに出す（ApiErrorState。#906 / #1002）。
  const card = page.getByTestId("answering-settings-card");
  await expect(card.getByRole("alert")).toContainText("読み込めません");
  await expect(card.getByRole("button", { name: "再試行" })).toBeVisible();
  await expect(page.getByRole("button", { name: "回答の設定を保存" })).toHaveCount(0);
  // 検索プロンプトの欄はそのまま使える。
  await expect(page.getByRole("button", { name: "保存期間を保存" })).toHaveCount(0);
  await expect(page.getByTestId("answer-prompt-stages-card")).toBeVisible();
});



test("回答の検索と生成の保存に失敗しても入力を残して操作の行に出し、変更を破棄で保存値へ戻せる（#1002）", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mockRetrievalCards(page);
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/settings/answering", async (route) => {
    if (route.request().method() === "PATCH") {
      await gate;
      await route.fulfill({
        status: 500,
        json: {
          data: null,
          error_messages: ["回答の検索と生成の設定を backend/.env へ保存できませんでした。"],
          warning_messages: [],
        },
      });
      return;
    }
    await route.fulfill({ json: apiEnvelope(ANSWERING_SETTINGS) });
  });

  await page.goto("/settings/retrieval");
  const actions = page.getByRole("group", { name: "回答の検索と生成の設定の操作" });
  const termsSearch = page.getByRole("switch", { name: "用語・同義語による検索文の追加", exact: true });
  await termsSearch.click();
  const neighbor = page.getByRole("combobox", { name: "根拠の前後から加える数", exact: true });
  await neighbor.click();
  await page.getByRole("option", { name: "5", exact: true }).click();
  await actions.getByRole("button", { name: "回答の設定を保存" }).click();
  // 保存中は欄を変えられない（保存の後に保存値で作り直すため、保存中の変更は消える）。
  await expect(neighbor).toBeDisabled();
  await expect(termsSearch).toBeDisabled();
  release();

  await expect(actions).toContainText("回答の検索と生成の設定を backend/.env へ保存できませんでした。");
  await expect(neighbor).toContainText("5");
  await expect(neighbor).toBeEnabled();
  await expect(termsSearch).toBeChecked();
  await actions.getByRole("button", { name: "変更を破棄" }).click();
  await expect(neighbor).toContainText("3");
  await expect(termsSearch).not.toBeChecked();
  await expect(actions.getByRole("button", { name: "回答の設定を保存" })).toBeDisabled();
});


async function collapseSidebar(page: Page) {
  await page.addInitScript(() => {
    window.localStorage.setItem(
      "production-ready-suite.ui",
      JSON.stringify({ state: { sidebarCollapsed: true }, version: 0 })
    );
  });
}



/** 設定とプロンプトの取得（GET）を mock する。`gate` を渡すと、その間は応答を止める（読み込み中の確認）。 */
async function mockRetrievalCards(page: Page, gate?: Promise<void>, stages = FLOW_STAGES) {
  const cards: [string, unknown][] = [
    ["**/api/settings/answer-prompts", { prompts: [], stages }],
    ["**/api/settings/answering", ANSWERING_SETTINGS],
  ];
  for (const [url, data] of cards) {
    await page.route(url, async (route) => {
      if (gate) await gate;
      await route.fulfill({ json: apiEnvelope(data) });
    });
  }
}

for (const width of [1280, 375]) {
  test(`検索プロンプトは処理順・使用条件・読み取り専用で確認できる (${width}px)`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await mockAuthUser(page, { permissions: ["menu.settings_retrieval"] });
    const displayStages = FLOW_STAGES.map((stage) => stage.id === "reference_sections" ? {
      ...stage, prompts: [{ id: "system", content: "## 目的と手順\n\n- 合成の対象名を補います。\n- 質問だけを 1 行で返します。" }],
    } : stage);
    await mockRetrievalCards(page, undefined, displayStages);
    await page.goto("/settings/retrieval");
    const prompts = page.getByRole("region", { name: "検索に使うプロンプト", exact: true });
    const card = page.getByTestId("answer-prompt-stages-card");
    await expect(card).toBeVisible();
    const bounds = await card.boundingBox();
    const reference = await page.getByTestId("answering-settings-card").boundingBox();
    expect(Math.abs(bounds!.width-reference!.width)).toBeLessThanOrEqual(1);
    expect(await card.evaluate(node => parseFloat(getComputedStyle(node).borderTopWidth))).toBeGreaterThan(0);

    await expect(prompts.getByRole("heading", { level: 3 })).toHaveText(["検索"]);
    const expected = displayStages.filter((stage) => stage.id !== "support_guide_select" && ["question", "retrieval"].includes(stage.phase));
    await expect(prompts.locator("details")).toHaveCount(expected.length);
    for (const stage of expected) {
      const panel = prompts.getByTestId(`answer-prompt-stage-${stage.id}`);
      await expect(panel).toContainText("使われる条件:");
      await panel.locator("summary").click();
      const fields = panel.getByRole("textbox");
      expect(await fields.evaluateAll((elements) => elements.map((element) => (element as HTMLTextAreaElement).value))).toEqual(stage.prompts.map((part) => part.content));
      for (const field of await fields.all()) await expect(field).toHaveAttribute("readonly", "");
      await panel.locator("summary").click();
    }
    await expect(prompts.getByRole("button", { name: "プロンプトを保存" })).toHaveCount(0);
    await expect(prompts.getByTestId("answer-prompt-stage-generation")).toHaveCount(0);
    await expect(prompts.getByTestId("answer-prompt-stage-support_guide_select")).toHaveCount(0);
    await expect(prompts.getByTestId("answer-prompt-stage-reference_sections")).toContainText("文書の全体を参照しているとき");
    await expect(prompts.getByTestId("answer-prompt-stage-section_extraction")).toHaveCount(0);
    await expect(prompts.getByTestId("answer-prompt-stage-rule_selection")).toHaveCount(0);
    await expect(prompts.getByTestId("answer-prompt-stage-field_filter")).toHaveCount(0);
    const bullets = prompts.getByTestId("answer-prompt-stage-reference_sections");
    await bullets.locator("summary").click();
    await expect(bullets.getByRole("textbox")).toHaveValue(/\n- .+\n- /);
    await bullets.getByRole("textbox").scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("prompt-bullets.png") });
    await bullets.locator("summary").click();
    await prompts.getByRole("heading", { level: 2 }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("retrieval-prompts.png") });
    await expectNoPageOverflow(page);
  });

  test(`検索プロンプトの取得失敗は他の設定を妨げず再試行できる (${width}px)`, { tag: "@responsive" }, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await mockRetrievalCards(page);
    let failed = true;
    await page.route("**/api/settings/answer-prompts", (route) => failed
      ? route.fulfill({ status: 503, json: { data: null, error_messages: ["取得できませんでした"], warning_messages: [] } })
      : route.fulfill({ json: apiEnvelope({ prompts: [], stages: FLOW_STAGES }) }));
    await page.goto("/settings/retrieval");
    await expect(page.getByText("プロンプトを読み込めませんでした。", { exact: true })).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole("button", { name: "回答の設定を保存", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "保存期間を保存" })).toHaveCount(0);
    failed = false;
    await page.getByRole("button", { name: "再試行", exact: true }).click();
    await expect(page.getByRole("region", { name: "検索に使うプロンプト", exact: true })).toBeVisible();
    await expectNoPageOverflow(page);
  });
}

 test("根拠の前後から加える数に不要なゼロの説明を表示しない", {tag: "@responsive"}, async ({page}) => {
  await mockLocalAuth(page);
  await mockRetrievalCards(page);
  await page.goto("/settings/retrieval");
  await expect(page.getByText("1〜5。親子分割でない根拠に、前と後からそれぞれ最大この数のチャンクを加えます（章節で補った根拠には加えません）。", {exact:true})).toBeVisible();
  // 選択肢は 1〜5（0 で前後を加えない設定は無い。#5168）。
  await page.getByRole("combobox", { name: "根拠の前後から加える数", exact: true }).click();
  await expect(page.getByRole("listbox", { name: "根拠の前後から加える数" }).getByRole("option")).toHaveText(["1", "2", "3", "4", "5"]);
  await expect(page.getByText("0 は加えません。", {exact:false})).toHaveCount(0);
 });


// 選別は回答の全体設定で、監査・補検索を自動で有効にしない。


for (const width of [1280, 375]) {
  for (const theme of ["light", "dark"] as const) {
    test(`検索の全体スイッチを保存でき、生成用は独立して保存できる (${width}px, ${theme})`, { tag: "@responsive" }, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript((state) => window.localStorage.setItem("production-ready-suite.ui", JSON.stringify({ state, version: 0 })), { theme, sidebarCollapsed: width === 375 });
      await mockRetrievalCards(page);
      const saved: Record<string, unknown>[] = [];
      await mockAnsweringSettings(page, saved);
      let terms = { runtime_terms_answer_enabled: false };
      await page.route("**/api/settings/answer-terms", async (route) => {
        if (route.request().method() === "PATCH") {
          terms = route.request().postDataJSON() as typeof terms;
          saved.push(terms);
        }
        await route.fulfill({ json: apiEnvelope(terms) });
      });
      await page.goto("/settings/retrieval");
      const search = page.getByRole("switch", { name: "用語・同義語による検索文の追加", exact: true });
      await expect(search).not.toBeChecked();
      await expect(search).toHaveAccessibleDescription(/原質問.*検索文を追加します/);
      const area = page.getByRole("region", { name: "検索文の作成" });
      const card = page.getByTestId("answering-settings-card");
      // 登録ルールと抽出項目の条件の自動読み取りの欄は無い（#4799）。
      await expect(card.getByRole("region", { name: "回答前の確認", exact: true })).toHaveCount(0);
      await expect(page.getByRole("switch", { name: "登録ルールによる確認の使用", exact: true })).toHaveCount(0);
      await expect(page.getByRole("switch", { name: "質問から項目の条件を読み取る", exact: true })).toHaveCount(0);
      await search.click();
      await card.getByRole("button", { name: "変更を破棄", exact: true }).click();
      await expect(search).not.toBeChecked();
      await search.click();
      await page.getByTestId("answering-settings-card").getByRole("button", { name: "回答の設定を保存", exact: true }).click();
      await expect(page.getByTestId("answering-settings-card").getByRole("button", { name: "回答の設定を保存", exact: true })).not.toHaveAttribute("aria-busy", "true");
      await expect(card.getByRole("button", { name: "回答の設定を保存", exact: true })).toBeDisabled();
      await expect(search).toBeChecked();
      expect(saved.at(-1)).toMatchObject({ runtime_terms_search_enabled: true });
      expect(saved.at(-1)).not.toHaveProperty("runtime_terms_answer_enabled");
      expect(saved.at(-1)).not.toHaveProperty("runtime_rules_confirmation_enabled");
      expect(saved.at(-1)).not.toHaveProperty("auto_field_filter_enabled");
      await area.scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath(`search-expressions-${width}-${theme}.png`) });
      await expectNoPageOverflow(page);
      await page.goto("/settings/prompts");
      {
        const card = page.getByTestId("answer-term-settings-card");
        const toggle = card.getByRole("switch", { name: "回答生成での用語・同義語の使用", exact: true });
        await expect(toggle).not.toBeChecked();
        await toggle.click();
        const save = card.getByRole("button", { name: "用語・同義語の使用を保存", exact: true });
        await save.click();
        await expect(save).toBeDisabled();
        await expect(save).not.toHaveAttribute("aria-busy", "true");
        expect(saved.at(-1)).toEqual({ runtime_terms_answer_enabled: true });
        await expect(page.getByRole("switch", { name: "回答生成での登録ルールの使用", exact: true })).toHaveCount(0);
      }
      await page.getByTestId("answer-term-settings-card").scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath(`answer-knowledge-${width}-${theme}.png`) });
      await expectNoPageOverflow(page);
      await page.goto("/settings/retrieval");
      await expect(search).toBeChecked();
    });
  }
}

for (const theme of ["light", "dark"] as const) {
  test(`検索実行方式は共通のSudachi処理を説明し新しい設定値を保存する (${theme})`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    await page.addInitScript((theme) => window.localStorage.setItem("production-ready-suite.ui", JSON.stringify({ state: { theme, sidebarCollapsed: true }, version: 0 })), theme);
    await mockRetrievalCards(page);
    const saved: unknown[] = [];
    await mockAnsweringSettings(page, saved);
    await page.goto("/settings/retrieval");
    const section = page.locator("section", { has: page.getByRole("heading", { name: "検索の実行", exact: true }) });
    const method = section.getByRole("combobox", { name: "検索の実行方式", exact: true });
    const native = "Oracle Hybrid Vector Index（既定）";
    const individual = "ベクトル検索＋Oracle Text 個別実行";
    await expect(method).toContainText(native);
    await expect(section).toContainText("Hybrid Vector Index が未準備のときは検索を止め、個別実行へ自動で切り替えません。");
    await method.scrollIntoViewIfNeeded();
    await method.click();
    await expect(page.getByRole("option", { name: native, exact: true })).toBeVisible();
    await expect(page.getByRole("option", { name: individual, exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`hybrid-method-options-${theme}.png`) });
    await page.getByRole("option", { name: individual, exact: true }).click();
    await page.getByRole("button", { name: "回答の設定を保存", exact: true }).click();
    await expect.poll(() => saved.length).toBe(1);
    expect(saved[0]).toMatchObject({ hybrid_search_backend: "oracle_separate_sql" });
    await page.reload();
    await expect(method).toContainText(individual);
    await method.click();
    await page.getByRole("option", { name: native, exact: true }).click();
    await page.getByRole("button", { name: "回答の設定を保存", exact: true }).click();
    await expect.poll(() => saved.length).toBe(2);
    expect(saved[1]).toMatchObject({ hybrid_search_backend: "oracle_hybrid_index" });
    await page.reload();
    await expect(method).toContainText(native);
    await section.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`hybrid-method-description-${theme}.png`) });
    await expectNoPageOverflow(page);
  });

  test(`RRF の比重を検証して保存・再表示できる (${theme})`, {tag: "@responsive"}, async ({page}, testInfo) => {
    await page.addInitScript((theme) => window.localStorage.setItem("production-ready-suite.ui", JSON.stringify({state: {theme, sidebarCollapsed: true},version: 0})), theme);
    await mockRetrievalCards(page);
    const saved: unknown[] = [];
    await mockAnsweringSettings(page, saved);
    await page.goto("/settings/retrieval");
    const section = page.locator("section", {has: page.getByRole("heading", {name: "検索結果の統合（RRF）",exact:true})});
    for (const [name,value] of [["ベクトル検索の比重","1"],["全文検索の比重","1"]]) {
      await expect(section.getByRole("spinbutton", {name,exact:true})).toHaveValue(value);
    }
    await section.getByRole("spinbutton", {name:"ベクトル検索の比重",exact:true}).fill("0");
    await section.getByRole("spinbutton", {name:"全文検索の比重",exact:true}).fill("0");
    // 組の検証エラーは群の直下の共有の FieldError（群と各欄の説明に結ぶ。#6183）。
    const ratioError = section.getByRole("alert");
    await expect(ratioError).toHaveText("比重は 0 以上で指定し、各組の少なくとも一方を 0 より大きくしてください。");
    await expect(ratioError).toHaveAttribute("id", "rrf_method_ratio-error");
    await expect(section.getByRole("group", {name:"ベクトル検索と全文検索の比重"})).toHaveAttribute("aria-describedby", "rrf_method_ratio-error");
    await expect(section.getByRole("spinbutton", {name:"全文検索の比重",exact:true})).toHaveAttribute("aria-describedby", /rrf_method_ratio-error/);
    await expect(page.getByRole("button", {name:"回答の設定を保存",exact:true})).toBeDisabled();
    await section.getByRole("spinbutton", {name:"全文検索の比重",exact:true}).fill("3");
    await section.screenshot({path:testInfo.outputPath(`rrf-ratios-${theme}.png`)});
    await page.getByRole("button", {name:"回答の設定を保存",exact:true}).click();
    await expect.poll(() => saved.length).toBe(1);
    expect(saved[0]).toMatchObject({rrf_method_ratio:[0,3]});
    expect(saved[0]).not.toHaveProperty("rrf_source_ratio");
    await page.reload();
    await expect(page.getByRole("spinbutton", {name:"全文検索の比重",exact:true})).toHaveValue("3");
    // 原質問と追加検索文の比重は主検索が 1 回になり使わないので、画面に出さない（#5159）。
    await expect(section.getByRole("spinbutton", {name:"原質問の比重",exact:true})).toHaveCount(0);
    await expectNoPageOverflow(page);
  });
}


for (const theme of ["light", "dark"] as const) {
test(`RRF の比重が未指定の場合も新しい既定値と公式説明を表示する (${theme})`, {tag: "@responsive"}, async ({page}, testInfo) => {
  await page.addInitScript((theme) => window.localStorage.setItem("production-ready-suite.ui", JSON.stringify({state: {sidebarCollapsed: true, theme},version: 0})), theme);
  await mockRetrievalCards(page);
  await mockAnsweringSettings(page, [], {rrf_method_ratio: undefined});
  await page.goto("/settings/retrieval");
  const section = page.locator("section", {has: page.getByRole("heading", {name: "検索結果の統合（RRF）",exact:true})});
  for (const [name,value] of [["ベクトル検索の比重","7"],["全文検索の比重","3"]]) {
    await expect(section.getByRole("spinbutton", {name,exact:true})).toHaveValue(value);
  }
  await expect(section).toContainText("既定はベクトル 7・全文 3 です");
  await expect(section).toContainText("Oracle 公式 API の既定はベクトル 10・全文 1");
  await expect(section).not.toContainText("原質問と追加検索文");
  for (const [name, href] of [["Oracle 公式：検索 API の既定値", "https://docs.oracle.com/en/database/oracle/oracle-database/26/vecse/search.html"], ["Oracle 公式：重み付き RRF の計算", "https://docs.oracle.com/en/database/oracle/oracle-database/26/vecse/understand-hybrid-search.html"]]) {
    const link = section.getByRole("link", {name: new RegExp(name)});
    await expect(link).toHaveAttribute("href", href);
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  }
  await section.screenshot({path:testInfo.outputPath(`rrf-ratio-defaults-${theme}.png`), animations: "disabled"});
  await expectNoPageOverflow(page);
});

}

for (const theme of ["light", "dark"] as const) {
  test(`類似度と関連度の下限を独立して検証・保存し、失敗時の入力を保持する (${theme})`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    const width = page.viewportSize()?.width === 375 ? 375 : 1440;
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript((state) => window.localStorage.setItem("production-ready-suite.ui", JSON.stringify({ state, version: 0 })), { theme, sidebarCollapsed: width === 375 });
    await mockRetrievalCards(page);
    const saved: Record<string, unknown>[] = [];
    await mockAnsweringSettings(page, saved, { min_similarity: 0.18, rerank_min_relevance_score: 0.27 });
    let fail = false;
    await page.route("**/api/settings/answering", (route) => fail && route.request().method() === "PATCH"
      ? route.fulfill({ status: 503, json: { data: null, error_messages: ["設定を保存できません。"], warning_messages: [] } })
      : route.fallback());
    await page.goto("/settings/retrieval");
    const vector = page.getByRole("spinbutton", { name: "コサイン類似度の下限", exact: true });
    const rerank = page.getByRole("spinbutton", { name: "再ランキングの関連度スコア下限", exact: true });
    const save = page.getByRole("button", { name: "回答の設定を保存", exact: true });
    await expect(vector).toHaveValue("0.18");
    await expect(rerank).toHaveValue("0.27");
    await expect(vector).toHaveAccessibleDescription(/全文検索で一致した候補は残します/);
    await expect(rerank).toHaveAccessibleDescription(/関連度がこの下限以上の候補を使います/);
    await vector.fill("");
    await expect(vector).toHaveAttribute("aria-invalid", "true");
    await expect(save).toBeDisabled();
    await vector.fill("1.01");
    await expect(save).toBeDisabled();
    expect(saved).toHaveLength(0);
    await vector.fill("0.3");
    await rerank.fill("0.4");
    await save.click();
    await expect(save).toBeDisabled();
    expect(saved[0]).toEqual(expect.objectContaining({ min_similarity: 0.3, rerank_min_relevance_score: 0.4 }));
    await page.reload();
    await expect(vector).toHaveValue("0.3");
    await expect(rerank).toHaveValue("0.4");
    await vector.fill("0.5");
    fail = true;
    await save.click();
    await expect(page.getByTestId("answering-settings-card").getByRole("alert")).toContainText("設定を保存できません。");
    await expect(vector).toHaveValue("0.5");
    await expectNoPageOverflow(page);
    await page.screenshot({ path: testInfo.outputPath("threshold-save-error.png") });
    await page.getByRole("button", { name: "変更を破棄", exact: true }).click();
    await expect(vector).toHaveValue("0.3");
    fail = false;
    const enabled = page.getByRole("switch", { name: "Rerank で検索候補を並べ替える", exact: true });
    await enabled.click();
    await expect(rerank).toBeDisabled();
    await expect(rerank).toHaveValue("0.4");
    await save.click();
    await expect(save).toBeDisabled();
    await expect(save).not.toHaveAttribute("aria-busy", "true");
    await expect(rerank).toBeDisabled();
    await expect(rerank).toHaveValue("0.4");
    expect(saved.at(-1)).toEqual(expect.objectContaining({ rerank_enabled: false, min_similarity: 0.3, rerank_min_relevance_score: 0.4 }));
    await vector.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("threshold-vector-settings.png") });
    await rerank.scrollIntoViewIfNeeded();
    await expectNoPageOverflow(page);
    await page.screenshot({ path: testInfo.outputPath("threshold-rerank-settings.png") });
  });
}

// WCAG 2.2 の 2.4.11（#6303）: 見出し（PageHeader）が上端に貼り付く幅（lg 以上）で、Tab / Shift+Tab でフォーカスした部品が
// 貼り付いた見出しの下に入らない（AppShell の本文が見出しの高さだけスクロールの余白を空ける）。
// document の <title> は「画面の見出し - 製品の名前」（2.4.2）。
test("検索方法の画面はフォーカスした部品が貼り付いた見出しに隠れず、タイトルに画面の名前を出す (desktop)", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 760 });
  await mockRetrievalCards(page);
  await mockAnsweringSettings(page, []);
  await page.goto("/settings/retrieval");
  await expect(page.getByTestId("answering-settings-card")).toBeVisible();

  expect(await readDocumentTitle(page)).toEqual({ title: "検索方法 - Production Ready RAG", heading: "検索方法" });
  expect(await findObscuredFocus(page, { steps: 12 })).toEqual([]);
});

test("回答の検索と生成の設定は処理の順の群ごとに枠と見出しがあり、Rerank の下限は切り替えと同じ塊に入る (#4238・#5389)", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockRetrievalCards(page);
  await mockAnsweringSettings(page, []);
  await page.goto("/settings/retrieval");
  await expect(page.getByRole("switch", { name: "画面目録で操作画面を探す", exact: true })).toHaveCount(0);
  const card = page.getByTestId("answering-settings-card");
  // 群は回答の処理の順（検索 → 統合 → Rerank → 切った起点からの検索拡張 → 文脈の補完 → 生成）に並ぶ。
  const titles = ["検索文の作成", "検索の実行", "検索結果の統合（RRF）", "検索候補の並べ替え（Rerank）", "検索拡張", "根拠の文脈の補完", "回答の生成"];
  const tops: number[] = [];
  for (const title of titles) {
    const group = card.getByRole("region", { name: title, exact: true });
    await expect(group).toBeVisible();
    await expect(group).toHaveCSS("border-top-style", "solid");
    await expect(group).toHaveCSS("border-top-width", "1px");
    tops.push((await group.boundingBox())?.y ?? 0);
  }
  expect(tops).toEqual([...tops].sort((left, right) => left - right));
  await expect(card.getByRole("group", { name: "回答の検索のオプション", exact: true })).toHaveCount(0);
  // 検索拡張の群の中も処理の順（参照 → 起点の文書の目次 → 実体・別名）。
  const expansion = card.getByRole("region", { name: "検索拡張", exact: true });
  const switches = ["参照先の文書の目次から章節をモデルが選ぶ", "起点の文書の目次から章節をモデルが選ぶ", "実体・別名による検索拡張"];
  const switchTops: number[] = [];
  for (const name of switches) switchTops.push((await expansion.getByRole("switch", { name, exact: true }).boundingBox())?.y ?? 0);
  expect(switchTops).toEqual([...switchTops].sort((left, right) => left - right));
  await expect(expansion.getByRole("switch", { name: "文書構造による検索拡張" })).toHaveCount(0);
  // 拡張と章節で広げる根拠は、チャット・品質評価・MCP の経路だけに効く（backend の schemas/settings.py。#5332）。
  await expect(expansion.getByText(/チャット・品質評価・MCP だけに効きます。/)).toHaveCount(3);
  await expect(card.getByRole("region", { name: "根拠の文脈の補完", exact: true }).getByText(/チャット・品質評価・MCP だけに効きます。/)).toHaveCount(1);
  await expect(card.getByRole("region", { name: "根拠の文脈の補完", exact: true }).getByRole("switch", { name: "章節で広げる根拠", exact: true })).toBeVisible();
  // 区切りの線は切り替えの行の上にだけあり、下限の欄は切り替えの行の続きとして余白を持つ。
  const rerankBlock = card.getByRole("region", { name: "検索候補の並べ替え（Rerank）", exact: true }).getByTestId("answering-rerank-block");
  await expect(rerankBlock.locator("#answering-rerank-min-score")).toBeVisible();
  const label = page.getByText("再ランキングの関連度スコア下限", { exact: true });
  const [labelBox, rowBox] = await Promise.all([label.boundingBox(), rerankBlock.boundingBox()]);
  expect((labelBox?.y ?? 0) - (rowBox?.y ?? 0)).toBeGreaterThan(40);
  await expectNoPageOverflow(page);
  await rerankBlock.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("rerank-block.png") });
  await card.getByRole("region", { name: "検索文の作成", exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("groups.png") });
  await expansion.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("expansion-group.png") });
  await card.screenshot({ path: testInfo.outputPath("answering-card.png") });
});

test("実体・別名による検索拡張の上限は 1〜10 から選び、保存値を表示する (#5097)", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockRetrievalCards(page);
  await mockAnsweringSettings(page, [], { entity_expansion_max_chunks: 3 });
  await page.goto("/settings/retrieval");
  const card = page.getByTestId("answering-settings-card");
  const limit = card.getByRole("combobox", { name: "1 回の検索で加える根拠の上限", exact: true });
  await expect(limit).toContainText("3");
  await limit.scrollIntoViewIfNeeded();
  await limit.click();
  const options = page.getByRole("option");
  await expect(options).toHaveText(Array.from({ length: 10 }, (_, n) => String(n + 1)));
  await expectNoPageOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("entity-expansion-limit.png") });
  await page.keyboard.press("Escape");
});

for (const viewport of [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`1 つの文書から取る検索候補の上限を検証・保存する (#5854) (${viewport.name})`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.addInitScript(() => window.localStorage.setItem("production-ready-suite.ui", JSON.stringify({ state: { theme: "light", sidebarCollapsed: true }, version: 0 })));
    await mockRetrievalCards(page);
    const saved: Record<string, unknown>[] = [];
    await mockAnsweringSettings(page, saved);
    await page.goto("/settings/retrieval");
    const card = page.getByTestId("answering-settings-card");
    const field = card.getByRole("spinbutton", { name: "1 つの文書から取る検索候補の上限", exact: true });
    const save = card.getByRole("button", { name: "回答の設定を保存", exact: true });
    // 既定は 0（上限なし）。補足は欄の説明として読める。
    await expect(field).toHaveValue("0");
    await expect(field).toHaveAccessibleDescription(/0～200 件（既定 0 は上限なし）。/);
    const group = card.getByRole("region", { name: "検索の実行", exact: true });
    await group.scrollIntoViewIfNeeded();
    await group.screenshot({ path: testInfo.outputPath("candidates-per-document.png") });
    for (const invalid of ["", "-1", "1.5", "201"]) {
      await field.fill(invalid);
      await expect(save).toBeDisabled();
    }
    await expect(card.getByText("0～200 の整数を入力してください。", { exact: true })).toBeVisible();
    await field.fill("20");
    await expect(save).toBeEnabled();
    await save.click();
    await expect(save).toBeDisabled();
    expect(saved.at(-1)).toMatchObject({ retrieval_max_candidates_per_document: 20 });
    await page.reload();
    await expect(field).toHaveValue("20");
    await expectNoPageOverflow(page);
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`検索候補数を検証・保存し、並びの比率と Top-N の欄は出さない (${theme})`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    await page.addInitScript((theme) => window.localStorage.setItem("production-ready-suite.ui", JSON.stringify({ state: { theme, sidebarCollapsed: true }, version: 0 })), theme);
    await mockRetrievalCards(page);
    const saved: Record<string, unknown>[] = [];
    await mockAnsweringSettings(page, saved);
    await page.goto("/settings/retrieval");
    const card = page.getByTestId("answering-settings-card");
    const search = card.getByRole("spinbutton", { name: "検索候補数の上限", exact: true });
    const min = card.getByRole("spinbutton", { name: "コサイン類似度の下限", exact: true });
    const score = card.getByRole("spinbutton", { name: "再ランキングの関連度スコア下限", exact: true });
    const save = card.getByRole("button", { name: "回答の設定を保存", exact: true });
    const reset = card.getByRole("button", { name: "変更を破棄", exact: true });
    await expect(search).toHaveValue("100");
    await expect(min).toHaveValue("0.2");
    await expect(score).toHaveValue("0.3");
    // rerank の後は点数の順で並べ、件数は起点数で 1 回だけ切る（#5165）。並びの比率と Top-N の欄は無い。
    await expect(card.getByRole("spinbutton", { name: "再ランキング後の採用件数（Top-N）", exact: true })).toHaveCount(0);
    await expect(card.getByRole("spinbutton", { name: "再ランキングの順から取る件数", exact: true })).toHaveCount(0);
    await expect(card.getByRole("spinbutton", { name: "検索の順から取る件数", exact: true })).toHaveCount(0);
    await expect(score).toHaveAccessibleDescription(/1 回だけ下げて判断し直します/);
    const boxes = await Promise.all([search.boundingBox(), min.boundingBox()]);
    if ((page.viewportSize()?.width ?? 0) >= 1280) {
      expect(Math.abs(boxes[0]!.y - boxes[1]!.y)).toBeLessThanOrEqual(2);
      expect(boxes[0]!.x).toBeGreaterThan(boxes[1]!.x);
    } else {
      expect(boxes[0]!.y).toBeGreaterThan(boxes[1]!.y);
    }
    const group = card.getByRole("region", { name: "検索の実行", exact: true });
    await group.scrollIntoViewIfNeeded();
    await group.screenshot({ path: testInfo.outputPath("retrieval-count.png") });
    const rerankGroup = card.getByTestId("answering-rerank-block");
    await rerankGroup.scrollIntoViewIfNeeded();
    await rerankGroup.screenshot({ path: testInfo.outputPath("rerank-block.png") });
    for (const invalid of ["", "4", "1.5", "201"]) {
      await search.fill(invalid);
      await expect(save).toBeDisabled();
    }
    await search.fill("5");
    await expect(save).toBeEnabled();
    await save.click();
    expect(saved.at(-1)).toMatchObject({retrieval_query_limit: 5});
    expect(saved.at(-1)).not.toHaveProperty("rerank_top_n");
    expect(saved.at(-1)).not.toHaveProperty("rerank_slot_ratio");
    // 保存後のフォームの再作成が終わってから次の編集を始める。
    await expect(search).toBeEnabled();
    await expect(reset).toBeDisabled();
    await expect(search).toHaveAccessibleDescription(/5～200 件/);
    await search.fill("80");
    await save.click();
    await expect(save).toBeDisabled();
    expect(saved.at(-1)).toMatchObject({ retrieval_query_limit: 80 });
    await page.reload();
    await expect(search).toHaveValue("80");
    await page.route("**/api/settings/answering", async route => {
      if (route.request().method() !== "PATCH") return route.fallback();
      await route.fulfill({ status: 500, json: { data: null, error_messages: ["合成の保存失敗"], warning_messages: [] } });
    });
    await search.fill("90");
    await save.click();
    await expect(card).toContainText("合成の保存失敗");
    await expect(search).toHaveValue("90");
    await reset.click();
    await expect(search).toHaveValue("80");
    const rerank = card.getByRole("switch", { name: "Rerank で検索候補を並べ替える", exact: true });
    await rerank.click();
    await expect(score).toBeDisabled();
    await expect(search).toBeEnabled();
    await reset.click();
    await expect(score).toBeEnabled();
    await expectNoPageOverflow(page);

  });
}

for (const viewport of [
  { name: "desktop", width: 1280, height: 900, collapse: false },
  { name: "mobile", width: 375, height: 812, collapse: true },
]) {
  test(`回答の上限時間は 4 つの選択肢から選んで保存する（${viewport.name}。#5280）`, { tag: "@responsive" }, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    if (viewport.collapse) await collapseSidebar(page);
    await mockRetrievalCards(page);
    const saved: unknown[] = [];
    await mockAnsweringSettings(page, saved);

    await page.goto("/settings/retrieval");

    const select = page.getByRole("combobox", { name: "回答の上限時間", exact: true });
    await expect(select).toContainText("600 秒");
    await select.click();
    const listbox = page.getByRole("listbox", { name: "回答の上限時間", exact: true });
    await expect(listbox.getByRole("option")).toHaveText(["150 秒", "300 秒", "600 秒", "1200 秒"]);
    await listbox.getByRole("option", { name: "1200 秒" }).click();
    await page.getByRole("button", { name: "回答の設定を保存", exact: true }).click();

    await expect.poll(() => saved.length).toBe(1);
    expect(saved[0]).toMatchObject({ answer_timeout_seconds: 1200 });
    await expect(select).toContainText("1200 秒");
    await expectNoPageOverflow(page);
  });
}

for (const viewport of [
  { name: "desktop", width: 1280, height: 900, collapse: false },
  { name: "mobile", width: 375, height: 812, collapse: true },
]) {
  test(`参照先の文書の目次から章節を選ぶ設定をオンにして、目次を渡す文書の数と一緒に保存でき、字数の上限の欄は無い（${viewport.name}。#5263・#5816・#5817）`, { tag: "@responsive" }, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    if (viewport.collapse) await collapseSidebar(page);
    await mockRetrievalCards(page);
    const saved: unknown[] = [];
    await mockAnsweringSettings(page, saved);

    await page.goto("/settings/retrieval");

    const toggle = page.getByRole("switch", { name: "参照先の文書の目次から章節をモデルが選ぶ", exact: true });
    await expect(toggle).not.toBeChecked();
    // 目次を渡す文書の数は、起点の側と同じく切り替えがオンのときだけ、切り替えの下に出す（#5817）。
    const expansion = page.getByRole("region", { name: "検索拡張", exact: true });
    const documents = page.locator("#answering-reference_outline_selection_max_documents");
    await expect(documents).toHaveCount(0);
    await toggle.click();
    await expect(documents).toHaveAccessibleName("目次を渡す文書の数");
    await expect(documents).toContainText("3");
    // 起点の側の切り替えより上（参照先の切り替えの直下）に置く。
    const documentsBox = await documents.boundingBox();
    const originToggleBox = await expansion.getByRole("switch", { name: "起点の文書の目次から章節をモデルが選ぶ", exact: true }).boundingBox();
    expect(documentsBox!.y).toBeLessThan(originToggleBox!.y);
    // 目次の字数と読む章節の大きさは回答モデルの入力上限の 1/2 で決めるので、上限の欄は出さない（#5816）。
    for (const name of ["参照先の目次の字数の上限", "参照先ごとに読む章節の数", "参照先ごとに読むチャンクの上限"]) {
      await expect(page.getByRole("combobox", { name, exact: true })).toHaveCount(0);
    }
    await expect(page.getByText(/参照先の目次から要る章節をモデルに選ばせて根拠に加えます。チャット・品質評価・MCP だけに効きます。/)).toBeVisible();
    await documents.click();
    await page.getByRole("listbox", { name: "目次を渡す文書の数", exact: true }).getByRole("option", { name: "4", exact: true }).click();
    await expectNoPageOverflow(page);
    await page.getByRole("button", { name: "回答の設定を保存", exact: true }).click();

    await expect.poll(() => saved.length).toBe(1);
    expect(saved[0]).toMatchObject({ reference_outline_selection_enabled: true, reference_outline_selection_max_documents: 4 });
    expect(saved[0]).not.toHaveProperty("reference_outline_selection_max_sections");
    await expect(toggle).toBeChecked();
    await expect(documents).toContainText("4");
    await expectNoPageOverflow(page);
  });
}

for (const viewport of [
  { name: "desktop", width: 1280, height: 900, collapse: false },
  { name: "mobile", width: 375, height: 812, collapse: true },
]) {
  test(`番号で参照する節から読む数の欄は無く、参照先の目次の設定の説明に節の読み方がある（${viewport.name}。#5817）`, { tag: "@responsive" }, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    if (viewport.collapse) await collapseSidebar(page);
    await mockRetrievalCards(page);
    await mockAnsweringSettings(page, []);

    await page.goto("/settings/retrieval");

    const expansion = page.getByRole("region", { name: "検索拡張", exact: true });
    await expect(expansion.getByRole("switch", { name: "参照先の文書の目次から章節をモデルが選ぶ", exact: true })).toBeVisible();
    // 参照先の節は節の大きさ（回答モデルの入力上限の 1/2）で読むので、読む数の設定は無い。
    await expect(page.getByRole("combobox", { name: "番号で参照する節から読む数", exact: true })).toHaveCount(0);
    await expectNoPageOverflow(page);
  });

  test(`起点の文書の目次から章節を選ぶ設定をオンにして、目次を渡す文書の数と一緒に保存できる（${viewport.name}。#5324・#5816）`, { tag: "@responsive" }, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    if (viewport.collapse) await collapseSidebar(page);
    await mockRetrievalCards(page);
    const saved: unknown[] = [];
    await mockAnsweringSettings(page, saved);

    await page.goto("/settings/retrieval");

    const toggle = page.getByRole("switch", { name: "起点の文書の目次から章節をモデルが選ぶ", exact: true });
    await expect(toggle).not.toBeChecked();
    const documents = page.getByRole("combobox", { name: "目次を渡す文書の数", exact: true });
    await expect(documents).toHaveCount(0);
    await toggle.click();
    await expect(documents).toContainText("3");
    // 目次の字数と読む章節の大きさは回答モデルの入力上限の 1/2 で決めるので、上限の欄は出さない（#5816）。
    for (const name of ["目次の字数の上限", "読む章節の字数の上限"]) {
      await expect(page.getByRole("combobox", { name, exact: true })).toHaveCount(0);
    }
    await expect(page.getByText(/Rerank で選んだ文書の目次から、要る章節をモデルに選ばせて根拠に加えます（呼び出しが 1 回増えます）。チャット・品質評価・MCP だけに効きます。/)).toBeVisible();
    await documents.click();
    await page.getByRole("listbox", { name: "目次を渡す文書の数", exact: true }).getByRole("option", { name: "5", exact: true }).click();
    await expectNoPageOverflow(page);
    await page.getByRole("button", { name: "回答の設定を保存", exact: true }).click();

    await expect.poll(() => saved.length).toBe(1);
    expect(saved[0]).toMatchObject({ outline_selection_enabled: true, outline_selection_max_documents: 5 });
    expect(saved[0]).not.toHaveProperty("outline_selection_read_max_chars");
    await expect(toggle).toBeChecked();
    await expect(documents).toContainText("5");
    await expectNoPageOverflow(page);
  });
}

test("行に 1 つの欄の補足は、同じカードの切り替えの行の説明と同じくカードの行の幅で折り返し、2 つ並ぶ欄は 2 列のまま（1920px。#5817）", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await mockRetrievalCards(page);
  await mockAnsweringSettings(page, []);

  await page.goto("/settings/retrieval");

  const layout = (fieldId: string, switchDescriptionId: string) =>
    page.evaluate(
      ({ fieldId, switchDescriptionId }) => {
        const field = document.getElementById(fieldId)!;
        const control = field.closest(".relative") ?? field;
        const hint = document.getElementById((field.getAttribute("aria-describedby") ?? "").split(/\s+/)[0])!;
        const description = document.getElementById(switchDescriptionId)!;
        // 切り替えの行（SwitchRow の外枠。左右に余白を持つ）。
        const row = description.parentElement!.parentElement!;
        const rect = (element: Element) => element.getBoundingClientRect();
        const rootFont = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
        return {
          control: rect(control).width,
          hintLeft: rect(hint).left,
          hintRight: rect(hint).right,
          hintWidth: rect(hint).width,
          descriptionWidth: rect(description).width,
          rowLeft: rect(row).left + Number.parseFloat(getComputedStyle(row).paddingLeft),
          rowRight: rect(row).right - Number.parseFloat(getComputedStyle(row).paddingRight),
          formMax: 60 * rootFont,
          sm: 12 * rootFont,
          xs: 8 * rootFont,
        };
      },
      { fieldId, switchDescriptionId }
    );

  // 「再ランキングの関連度スコア下限」（sm）は Rerank の群に 1 つだけの欄。
  await expect(page.getByRole("spinbutton", { name: "再ランキングの関連度スコア下限", exact: true })).toBeVisible();
  const rerank = await layout("answering-rerank-min-score", "answering-rerank-description");
  // 欄は段の幅のまま。補足は 60rem で止めず、切り替えの行の説明と同じく行の端（左右の余白の内側）まで使う。
  expect(Math.abs(rerank.control - rerank.sm)).toBeLessThanOrEqual(1);
  expect(rerank.hintWidth).toBeGreaterThan(rerank.formMax);
  expect(rerank.hintWidth).toBeGreaterThanOrEqual(rerank.descriptionWidth);
  expect(Math.abs(rerank.hintLeft - rerank.rowLeft)).toBeLessThanOrEqual(1);
  expect(Math.abs(rerank.hintRight - rerank.rowRight)).toBeLessThanOrEqual(1);

  // 「根拠の文脈の補完」の「根拠の前後から加える数」（xs）も同じ。
  const neighbor = await layout("answering-neighbor-child-count", "answering-section-expansion-description");
  expect(Math.abs(neighbor.control - neighbor.xs)).toBeLessThanOrEqual(1);
  expect(neighbor.hintWidth).toBeGreaterThan(neighbor.formMax);
  expect(Math.abs(neighbor.hintRight - neighbor.rowRight)).toBeLessThanOrEqual(1);

  // 同じ行に 2 つ並ぶ欄（RRF の比重）は 2 列のまま。
  const vector = await page.getByRole("spinbutton", { name: "ベクトル検索の比重", exact: true }).boundingBox();
  const keyword = await page.getByRole("spinbutton", { name: "全文検索の比重", exact: true }).boundingBox();
  expect(Math.abs(vector!.y - keyword!.y)).toBeLessThanOrEqual(1);
  expect(keyword!.x).toBeGreaterThan(vector!.x + vector!.width);
  await expectNoPageOverflow(page);
});

test("用語・同義語の使用の保存の失敗は、操作の行に保存の文と理由で出す（#6212）", async ({ page }) => {
  await mockRetrievalCards(page);
  await page.route("**/api/settings/answer-terms", async (route) => {
    if (route.request().method() === "PATCH") {
      await route.fulfill({ status: 500, json: { data: null, error_messages: ["合成の保存の失敗の理由。"], warning_messages: [] } });
      return;
    }
    await route.fulfill({ json: apiEnvelope({ runtime_terms_answer_enabled: false }) });
  });
  await page.goto("/settings/prompts");
  const card = page.getByTestId("answer-term-settings-card");
  const toggle = card.getByRole("switch", { name: "回答生成での用語・同義語の使用", exact: true });
  await toggle.click();
  await card.getByRole("button", { name: "用語・同義語の使用を保存", exact: true }).click();
  await expect(card.getByRole("alert")).toHaveText("回答の検索と生成の設定を保存できませんでした。 合成の保存の失敗の理由。");
  // 入力は残す。
  await expect(toggle).toBeChecked();
  await expectNoPageOverflow(page);
});

test("ほかの人が先に保存していたら、回答の設定を上書きせず、最新を読み込む", { tag: "@responsive" }, async ({ page }) => {
  await mockRetrievalCards(page);
  await page.goto("/settings/retrieval");
  const neighbor = page.getByRole("combobox", { name: "根拠の前後から加える数", exact: true });
  await neighbor.click();
  await page.getByRole("option", { name: "5", exact: true }).click();
  await expectEditConflict(page, {
    url: "**/api/settings/answering",
    latest: apiEnvelope({ ...ANSWERING_SETTINGS, neighbor_child_count: 1, etag: "v2" }),
    version: "v2",
    save: page.getByRole("button", { name: "回答の設定を保存", exact: true }),
    testId: "answering-settings-save-error",
    kept: () => expect(neighbor).toContainText("5"),
    reloaded: () => expect(neighbor).toContainText("1"),
  });
});
