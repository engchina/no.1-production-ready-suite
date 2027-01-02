import { expect, test, type Page, type Route } from "./_helpers/test";
import { mockDatabaseGateReady } from "./_helpers/database-gate";

const safety = {
  is_safe: true,
  is_select_only: true,
  row_limit_applied: 0,
  blocked_reason: "",
  warnings: [],
  referenced_tables: ["APP.INVOICES"],
  referenced_columns: ["APP.INVOICES.TOTAL_AMOUNT"],
};

const timing = {
  created_at: "2026-08-16T00:00:00.000Z",
  started_at: "2026-08-16T00:00:00.010Z",
  finished_at: "2026-08-16T00:00:00.160Z",
  elapsed_ms: 150,
  stage_timings: [
    { stage: "prepare_context", elapsed_ms: 10 },
    { stage: "generate_sql", elapsed_ms: 40 },
    { stage: "safety_check", elapsed_ms: 20 },
    { stage: "execute_sql", elapsed_ms: 50 },
    { stage: "format_results", elapsed_ms: 30 },
  ],
};

const profile = {
  id: "default",
  name: "既定プロファイル",
  category: "既定",
  description: "請求を扱うプロファイル",
  allowed_tables: ["APP.INVOICES"],
  allowed_views: [],
  glossary: { 請求金額: "INVOICES.TOTAL_AMOUNT" },
  sql_rules: ["SELECT のみ"],
  default_row_limit: 100,
  safety_policy: "select_only",
  few_shot_examples: [],
  select_ai_config: {
    profile_name: "NL2SQL_DEFAULT_PROFILE",
    region: "ap-osaka-1",
    model: "cohere.command-r-plus",
    embedding_model: "cohere.embed-v4.0",
    max_tokens: 32000,
    enforce_object_list: true,
    comments: true,
    annotations: false,
    constraints: false,
    role: "",
    additional_instructions: "",
  },
  archived: false,
  version: 1,
  etag: "profile-etag",
  updated_at: "2026-08-16T00:00:00.000Z",
};

const schemaTable = {
  table_name: "INVOICES",
  qualified_name: "APP.INVOICES",
  logical_name: "請求情報を管理するテーブル",
  owner: "APP",
  table_type: "TABLE",
  comment: "請求情報",
  row_count: 2,
  columns: [
    {
      column_name: "TOTAL_AMOUNT",
      logical_name: "請求金額",
      data_type: "NUMBER",
      nullable: false,
      comment: "税込請求金額",
      sample_values: ["1200000"],
    },
  ],
  constraints: [],
};

async function fulfillJson(route: Route, data: unknown) {
  await route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ data }),
  });
}

async function mockNl2SqlWorkbenchApi(page: Page) {
  const state: {
    jobPayload: Record<string, unknown> | null;
    rewritePayload: Record<string, unknown> | null;
  } = { jobPayload: null, rewritePayload: null };
  await mockDatabaseGateReady(page);
  await page.route("**/api/nl2sql/profiles/search?*", (route) =>
    fulfillJson(route, {
      items: [
        {
          id: profile.id,
          name: profile.name,
          category: profile.category,
          description: profile.description,
          archived: false,
          allowed_table_count: 1,
          allowed_view_count: 0,
          glossary_count: 1,
          few_shot_count: 0,
          version: 1,
          etag: profile.etag,
          updated_at: profile.updated_at,
        },
      ],
      next_cursor: null,
      total: 1,
      change_token: 1,
    })
  );
  await page.route("**/api/nl2sql/profiles/default", (route) => fulfillJson(route, profile));
  await page.route("**/api/nl2sql/profiles/default/usage-context", (route) =>
    fulfillJson(route, {
      id: profile.id,
      name: profile.name,
      category: profile.category,
      description: profile.description,
      allowed_tables: profile.allowed_tables,
      allowed_views: profile.allowed_views,
      archived: profile.archived,
      object_scope_version: 1,
      version: profile.version,
      etag: profile.etag,
      updated_at: profile.updated_at,
    })
  );
  await page.route("**/api/schema/catalog/head", (route) =>
    fulfillJson(route, {
      catalog_version: 1,
      schema_fingerprint: "schema-fixture",
      refreshed_at: "2026-08-16T00:00:00.000Z",
      object_count: 1,
      column_count: 1,
      change_token: 1,
      etag: "schema-etag",
    })
  );
  await page.route("**/api/schema/objects?*", (route) =>
    fulfillJson(route, {
      items: [
        {
          owner: "APP",
          object_name: "INVOICES",
          object_type: "TABLE",
          logical_name: schemaTable.logical_name,
          comment: schemaTable.comment,
          row_count: schemaTable.row_count,
          column_count: schemaTable.columns.length,
          last_ddl_at: "",
        },
      ],
      next_cursor: null,
      total: 1,
      catalog_version: 1,
    })
  );
  await page.route("**/api/schema/objects/APP/INVOICES", (route) =>
    fulfillJson(route, {
      table: schemaTable,
      dependencies: [],
      catalog_version: 1,
      etag: "schema-etag",
    })
  );
  await page.route("**/api/nl2sql/history**", (route) =>
    fulfillJson(route, { items: [], total: 0 })
  );
  await page.route("**/api/nl2sql/rewrite", (route) => {
    state.rewritePayload = route.request().postDataJSON() as Record<string, unknown>;
    return fulfillJson(route, {
      original_question: "請求金額を確認したい",
      rewritten_question: "書き換え後の請求金額",
      source: "deterministic",
      model: "",
      warnings: [],
    });
  });
  await page.route("**/api/nl2sql/jobs", (route) => {
    state.jobPayload = route.request().postDataJSON() as Record<string, unknown>;
    return fulfillJson(route, {
      job_id: "job-options-001",
      status: "pending",
      created_at: timing.created_at,
      steps: [],
    });
  });
  await page.route("**/api/nl2sql/jobs/job-options-001", (route) =>
    fulfillJson(route, {
      job_id: "job-options-001",
      status: "done",
      created_at: timing.created_at,
      started_at: timing.started_at,
      finished_at: timing.finished_at,
      elapsed_ms: timing.elapsed_ms,
      error_message: null,
      timing,
      steps: timing.stage_timings.map((item) => ({
        stage: item.stage,
        status: "done",
        elapsed_ms: item.elapsed_ms,
      })),
      result: {
        engine_meta: { runtime: "oracle", select_ai_profile: "NL2SQL_DEFAULT_PROFILE" },
        original_question: "請求金額を確認したい",
        rewritten_question: "書き換え後の請求金額",
        generated_sql: "SELECT TOTAL_AMOUNT FROM INVOICES",
        executable_sql: "SELECT TOTAL_AMOUNT FROM INVOICES",
        explanation: "SQL を生成しました。",
        safety,
        recommendations: [],
        repaired_sql: "",
        optimization_hints: [],
        results: {
          columns: ["TOTAL_AMOUNT"],
          rows: [{ TOTAL_AMOUNT: 1200000 }],
          total: 1,
        },
        timing,
        interpretation: {
          available: true,
          question: {
            available: true,
            source: "deterministic",
            original_question: "請求金額を確認したい",
            rewritten_question: "書き換え後の請求金額",
            profile_id: "default",
            profile_name: "既定プロファイル",
            target_objects: ["APP.INVOICES"],
            filters: [],
            group_by: [],
            order_by: [],
            aggregations: ["SUM"],
            row_limit: null,
            confidence: 0.9,
            warnings: [],
          },
          sql: {
            available: true,
            source: "sql_semantics",
            summary: "APP.INVOICES を参照し、SELECT 操作を行います。",
            statement_type: "SELECT",
            tables: ["APP.INVOICES"],
            columns: ["APP.INVOICES.TOTAL_AMOUNT"],
            joins: [],
            filters: [],
            aggregations: ["SUM"],
            group_by: [],
            order_by: [],
            limit: null,
            logical_steps: [
              "APP.INVOICES を参照し、SELECT 操作を行います。",
              "集計: SUM",
            ],
            logical_step_details: [
              {
                kind: "summary",
                business: "請求情報を対象に、一覧の取得・集計を行います。",
                technical: "APP.INVOICES を参照し、SELECT 操作を行います。",
              },
              { kind: "aggregation", business: "合計を計算します", technical: "集計: SUM" },
            ],
            semantic_graph: {},
            warnings: [],
          },
          warnings: [],
        },
        show_prompt: {
          available: true,
          action: "showprompt",
          prompt: "Select AI prompt body\nUse APP.INVOICES only.",
          unavailable_reason: "",
          warnings: [],
        },
      },
    })
  );
  return state;
}

async function expectNoHorizontalOverflow(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const element = document.scrollingElement ?? document.documentElement;
        return element.scrollWidth - element.clientWidth;
      })
    )
    .toBeLessThanOrEqual(2);
}

test("unified execute button runs SQL and renders execution artifacts", async ({ page }) => {
  const api = await mockNl2SqlWorkbenchApi(page);
  await page.goto("/query");

  await expect(page.getByRole("button", { name: "SQL プレビュー" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "質問を解釈" })).toHaveCount(0);
  await expect(page.getByText("履歴 0 件")).toHaveCount(0);
  const executionOptionsDisclosure = page.getByRole("button", { name: /実行オプション/ });
  const executionOptionsChevron = executionOptionsDisclosure.locator('svg[data-state]');
  await expect(executionOptionsDisclosure).toHaveAttribute("aria-expanded", "false");
  await expect(executionOptionsChevron).toHaveAttribute("data-state", "collapsed");
  await expect(executionOptionsChevron).toHaveClass(/rotate-90/);
  await expect(page.getByLabel("公開版オントロジーを使う")).toBeHidden();
  await executionOptionsDisclosure.focus();
  await page.keyboard.press("Enter");
  await expect(executionOptionsDisclosure).toHaveAttribute("aria-expanded", "true");
  await expect(executionOptionsChevron).toHaveAttribute("data-state", "expanded");
  await expect(executionOptionsChevron).toHaveClass(/rotate-0/);
  const glossaryOption = page.getByLabel("用語・同義語を使う");
  // 用語・同義語は既定 off。ON にしたときだけ「条件あり」バッジが出る。
  await expect(glossaryOption).not.toBeChecked();
  await expect(page.getByLabel("Schema を使う")).toHaveCount(0);
  await expect(page.getByLabel("公開版オントロジーを使う")).toBeChecked();
  await expect(page.getByLabel("処理手順を表示")).toBeChecked();
  // Show Prompt は追加の Select AI 呼び出しを伴うため既定 off。
  const showPromptOption = page.getByLabel("Show Prompt を表示");
  await expect(showPromptOption).not.toBeChecked();
  await expect(executionOptionsDisclosure).not.toContainText("条件あり");
  await glossaryOption.check();
  await expect(executionOptionsDisclosure).toContainText("条件あり");
  await glossaryOption.uncheck();
  await expect(executionOptionsDisclosure).not.toContainText("条件あり");
  // 以降の rewrite / Show Prompt 呼び出し検証のため ON にする。
  await glossaryOption.check();
  await showPromptOption.check();
  await expect(page.getByTestId("nl2sql-execution-options")).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await page.locator("#nl2sql-question-input").fill("請求金額を確認したい");
  await page.getByRole("button", { name: "SQL を生成して実行" }).click();

  await expect.poll(() => api.rewritePayload).not.toBeNull();
  expect(api.rewritePayload).toEqual({
    question: "請求金額を確認したい",
    profile_id: "default",
    use_glossary: true,
  });
  await expect.poll(() => api.jobPayload).not.toBeNull();
  expect(api.jobPayload).toMatchObject({
    question: "請求金額を確認したい",
    use_glossary: true,
    use_ontology_context: true,
    include_interpretation: true,
    include_show_prompt: true,
  });
  await expect(page.getByRole("textbox", { name: "生成 SQL" })).toHaveValue(
    /SELECT TOTAL_AMOUNT FROM INVOICES/
  );
  await expect(page.getByTestId("nl2sql-interpretation-panel")).toHaveCount(0);
  // 処理手順パネルは semantic graph が無くても logical_steps だけで表示できる。
  const logicalStepsPanel = page.getByTestId("nl2sql-logical-steps-panel");
  await expect(logicalStepsPanel).toBeVisible();
  await expect(logicalStepsPanel).toContainText("SQL の処理手順");
  // 各手順は業務者向けの説明を主、技術詳細(SQL 断片)を副として併記する。
  await expect(logicalStepsPanel).toContainText("請求情報を対象に、一覧の取得・集計を行います。");
  await expect(logicalStepsPanel).toContainText("合計を計算します");
  await expect(logicalStepsPanel).toContainText("集計: SUM");
  await expect(logicalStepsPanel).not.toContainText("先頭 100 件だけ取り出します");
  await expect(logicalStepsPanel).not.toContainText("件数制限: 上位100件");
  await expect(logicalStepsPanel.locator("ol > li")).toHaveCount(2);
  await expect(logicalStepsPanel.getByText("技術詳細").first()).toBeAttached();
  await expect(page.getByText("入力と生成 SQL の対応")).toHaveCount(0);
  await expect(page.getByText("入力テンプレート")).toHaveCount(0);
  await expect(page.getByText("生成 SQL の意味")).toHaveCount(0);
  // summary 文は旧「生成 SQL の意味」パネルではなく処理手順パネルの手順 1 としてのみ現れる。
  await expect(page.getByText("APP.INVOICES を参照し、SELECT 操作を行います。")).toHaveCount(1);
  await expect(page.getByText("1200000")).toBeVisible();

  const showPromptPanel = page.getByTestId("nl2sql-show-prompt-panel");
  const showPromptSummary = showPromptPanel.locator("summary");
  // 共有の Disclosure（#397）の Chevron。開閉の状態は data-state と回転で示す。
  const showPromptChevron = showPromptSummary.locator("svg[data-state]");
  const showPromptBody = showPromptPanel.getByText("Select AI prompt body");
  await expect(showPromptPanel).toBeVisible();
  await expect(showPromptBody).toBeHidden();
  await expect(showPromptChevron).toHaveAttribute("data-state", "collapsed");
  await expect(showPromptChevron).toHaveClass(/rotate-90/);

  await showPromptSummary.click();
  await expect(showPromptBody).toBeVisible();
  await expect(showPromptChevron).toHaveAttribute("data-state", "expanded");
  await expect(showPromptChevron).toHaveClass(/rotate-0/);

  await showPromptSummary.click();
  await expect(showPromptBody).toBeHidden();
  await expect(showPromptChevron).toHaveAttribute("data-state", "collapsed");
  await expect(showPromptChevron).toHaveClass(/rotate-90/);

  await showPromptSummary.focus();
  await page.keyboard.press("Enter");
  await expect(showPromptBody).toBeVisible();
  await expect(showPromptChevron).toHaveAttribute("data-state", "expanded");
  await expect(showPromptChevron).toHaveClass(/rotate-0/);

  await showPromptSummary.focus();
  await page.keyboard.press("Space");
  await expect(showPromptBody).toBeHidden();
  await expect(showPromptChevron).toHaveAttribute("data-state", "collapsed");
  await expect(showPromptChevron).toHaveClass(/rotate-90/);

  const ontologyOption = page.getByLabel("公開版オントロジーを使う");
  await ontologyOption.focus();
  await expect(ontologyOption).toBeFocused();
  await page.keyboard.press("Space");
  await expect(ontologyOption).not.toBeChecked();
  api.jobPayload = null;
  await page.getByRole("button", { name: "SQL を生成して実行" }).click();
  await expect.poll(() => api.jobPayload).not.toBeNull();
  expect(api.jobPayload).toMatchObject({
    use_ontology_context: false,
  });
  await expect(executionOptionsDisclosure).toContainText("条件あり");
  const resetButton = page.getByRole("button", { name: "新しい質問を開始", exact: true });
  await expect(resetButton).toBeEnabled();
  await resetButton.click();
  await page.getByRole("alertdialog", { name: "未保存の入力を破棄しますか？" }).getByRole("button", { name: "新しい質問を開始" }).click();
  await expect(executionOptionsDisclosure).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByLabel("公開版オントロジーを使う")).toBeHidden();
  await executionOptionsDisclosure.click();
  await expect(page.getByLabel("公開版オントロジーを使う")).toBeChecked();
  // リセットで用語・同義語は既定の off に戻る。
  await expect(page.getByLabel("用語・同義語を使う")).not.toBeChecked();
  await expect(page.getByLabel("Schema を使う")).toHaveCount(0);
  await expect(page.getByLabel("処理手順を表示")).toBeChecked();
  await expect(page.getByLabel("Show Prompt を表示")).not.toBeChecked();
  await expectNoHorizontalOverflow(page);
});

test("glossary option off skips rewrite and sends the original question", async ({ page }) => {
  const api = await mockNl2SqlWorkbenchApi(page);
  await page.goto("/query");

  await page.locator("#nl2sql-question-input").fill("請求金額を確認したい");
  await page.getByRole("button", { name: "SQL を生成して実行" }).click();

  await expect.poll(() => api.jobPayload).not.toBeNull();
  expect(api.rewritePayload).toBeNull();
  expect(api.jobPayload).toMatchObject({
    question: "請求金額を確認したい",
    use_glossary: false,
  });
  await expect(page.getByText("生成に使用される質問")).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
});

test("editing the question clears the previous rewrite card", async ({ page }) => {
  await mockNl2SqlWorkbenchApi(page);
  await page.goto("/query");

  await page.getByRole("button", { name: /実行オプション/ }).click();
  await page.getByLabel("用語・同義語を使う").check();
  const questionInput = page.locator("#nl2sql-question-input");
  await questionInput.fill("請求金額を確認したい");
  await page.getByRole("button", { name: "SQL を生成して実行" }).click();

  const rewriteCard = page.getByTestId("nl2sql-rewrite-card");
  await expect(rewriteCard.getByText("生成に使用される質問")).toBeVisible();
  await expect(rewriteCard.getByText("書き換え後の請求金額")).toBeVisible();

  await questionInput.fill("社員の一覧");

  await expect(page.getByTestId("nl2sql-rewrite-card")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "適用" })).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
});

test("Select AI への今回だけの指示を job に渡し、ロールの欄は畳める", async ({
  page,
}) => {
  const api = await mockNl2SqlWorkbenchApi(page);
  await page.goto("/query");

  const overridesDisclosure = page.getByRole("button", { name: /今回だけの生成条件/ });
  await overridesDisclosure.click();
  await page.getByLabel("今回の追加条件").fill("最新月だけを対象にする。");
  const roleDisclosure = page.getByRole("button", { name: /ロールを上書き/ });
  await roleDisclosure.click();
  await page.getByLabel("アシスタントロール").fill("財務 SQL アシスタントとして回答する。");
  await expect(roleDisclosure).toHaveAttribute("aria-expanded", "true");

  await roleDisclosure.click();
  await expect(roleDisclosure).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByLabel("アシスタントロール")).toBeHidden();

  await page.locator("#nl2sql-question-input").fill("請求金額を確認したい");
  await page.getByRole("button", { name: "SQL を生成して実行" }).click();
  await expect.poll(() => api.jobPayload).not.toBeNull();
  expect(api.jobPayload).toMatchObject({
    select_ai_overrides: {
      role: "財務 SQL アシスタントとして回答する。",
      additional_instructions: "最新月だけを対象にする。",
    },
  });
  await expectNoHorizontalOverflow(page);
});

test("execution options keep ontology toggle usable at mobile width", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 900 });
  await mockNl2SqlWorkbenchApi(page);
  await page.goto("/query");

  const options = page.getByTestId("nl2sql-execution-options");
  const executionOptionsDisclosure = page.getByRole("button", { name: /実行オプション/ });
  const ontologyOption = page.getByLabel("公開版オントロジーを使う");
  await expect(options).toBeVisible();
  await expect(executionOptionsDisclosure).toHaveAttribute("aria-expanded", "false");
  await expect(ontologyOption).toBeHidden();
  await executionOptionsDisclosure.focus();
  await page.keyboard.press("Space");
  await expect(executionOptionsDisclosure).toHaveAttribute("aria-expanded", "true");
  await expect(ontologyOption).toBeVisible();
  await expect(ontologyOption).toBeChecked();
  await ontologyOption.focus();
  await page.keyboard.press("Space");
  await expect(ontologyOption).not.toBeChecked();
  await expectNoHorizontalOverflow(page);
});

test("用語置換が起きないときは書き換えカードを表示せず、入力そのままで実行する", async ({
  page,
}) => {
  const api = await mockNl2SqlWorkbenchApi(page);
  // 後から登録した route が優先される。無変換（= 入力と同一）の応答を返す。
  const question =
    'SELECT "e"."EMPLOYEE_ID","e"."DEPARTMENT_ID" FROM "ADMIN"."EMPLOYEE" "e"';
  await page.route("**/api/nl2sql/rewrite", (route) =>
    fulfillJson(route, {
      original_question: question,
      rewritten_question: question,
      source: "deterministic",
      model: "",
      warnings: [],
    })
  );
  await page.goto("/query");

  // 用語・同義語は既定 off のため、書き換え経路を通すには明示的に ON にする。
  await page.getByRole("button", { name: /実行オプション/ }).click();
  await page.getByLabel("用語・同義語を使う").check();

  await page.locator("#nl2sql-question-input").fill(question);
  await page.getByRole("button", { name: "SQL を生成して実行" }).click();

  await expect.poll(() => api.jobPayload).not.toBeNull();
  // 「先頭100件」のような件数表現を足さず、入力そのままが job へ渡る。
  expect(api.jobPayload).toMatchObject({ question, use_glossary: true });
  await expect(page.getByText("生成に使用される質問")).toHaveCount(0);
  await expect(page.getByText("変更前の質問")).toHaveCount(0);
});

test("Select AI Credential が無いと生成の前に事前条件を示して実行を止め、作成後は実行できる (#1688)", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const api = await mockNl2SqlWorkbenchApi(page);
  const readiness = { exists: false };
  await page.route("**/api/nl2sql/select-ai/credential-readiness", (route) =>
    fulfillJson(route, {
      credential_required: true,
      credential_name: "NL2SQL_OCI_CRED",
      credential_exists: readiness.exists,
    })
  );
  await page.goto("/query");
  await page.locator("#nl2sql-question-input").fill("請求金額を確認したい");

  const precondition = page.getByTestId("nl2sql-credential-precondition");
  const run = page.getByRole("button", { name: "SQL を生成して実行" });
  await expect(precondition).toContainText("Select AI Credential が作成されていません");
  await expect(precondition).toContainText(
    "SQL の生成には Select AI Credential（NL2SQL_OCI_CRED）が必要で、作成するまでSQL を生成して実行できません。"
  );
  await expect(precondition.getByRole("link", { name: "Select AI Credential を開く" })).toHaveAttribute(
    "href",
    /\/settings\/select-ai-credential$/u
  );
  await expect(run).toBeDisabled();
  await expect(run).toHaveAttribute("aria-describedby", "nl2sql-credential-precondition");
  // 案内は実行の操作の行の直前に、同じ幅で出す。
  const [noticeBox, runBox] = await Promise.all([precondition.boundingBox(), run.boundingBox()]);
  expect(noticeBox!.y + noticeBox!.height).toBeLessThanOrEqual(runBox!.y);
  await expectNoHorizontalOverflow(page);
  await precondition.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("query-credential-missing.png") });

  // Credential を作った後に「再試行」すると、実行できる。
  readiness.exists = true;
  await precondition.getByRole("button", { name: "再試行" }).click();
  await expect(precondition).toHaveCount(0);
  await run.click();
  await expect.poll(() => api.jobPayload).not.toBeNull();
});

test("公開版のオントロジーが使えない業務プロファイルは、実行の前に選択欄の直下で知らせる（#7701）", { tag: "@responsive" }, async ({ page }) => {
  await mockNl2SqlWorkbenchApi(page);
  let status = "changed";
  await page.unroute("**/api/nl2sql/profiles/search?*");
  await page.route("**/api/nl2sql/profiles/search?*", (route) =>
    fulfillJson(route, {
      items: [{ ...profile, allowed_table_count: 1, allowed_view_count: 0, ontology_status: status }],
      next_cursor: null,
      total: 1,
      change_token: 1,
    })
  );
  await page.goto("/query");
  const notice = page.getByTestId("nl2sql-profile-notice");
  await expect(notice).toContainText("公開版のオントロジーが今の範囲と合わず、SQL を生成できません。");

  status = "unresolved";
  await page.reload();
  await expect(notice).toContainText("使えるか確定できません");

  // オントロジーを使わない生成は止まらないので、外すと消える。
  await page.getByRole("button", { name: /実行オプション/ }).click();
  const ontologyOption = page.getByLabel("公開版オントロジーを使う");
  await ontologyOption.uncheck();
  await expect(notice).toHaveCount(0);
  await ontologyOption.check();
  await expect(notice).toBeVisible();

  status = "current";
  await page.reload();
  await expect(page.locator("#nl2sql-profile-select")).toContainText(profile.name);
  await expect(notice).toHaveCount(0);
});
