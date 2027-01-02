import { expect, test, type Locator, type Page, type Route } from "./_helpers/test";
import { mockDatabaseGateReady } from "./_helpers/database-gate";
import { dropFiles } from "./_helpers/file-dropzone";
import { chooseSelectFieldOption, expectSelectFieldValue } from "./_helpers/select-field";
import { findClippedPlaceholders, jumpToPage, measureHorizontalOverflow, measureRowTitleOffset } from "../../../../platform/packages/ui/e2e/layout-checks";
import { FONT_MONO_FAMILY } from "../../../../platform/packages/ui/e2e/font-checks";

const basePath = "/api/nl2sql/quality-evaluations";

test.beforeEach(async ({ page }) => {
  await mockDatabaseGateReady(page);
});

function envelope(route: Route, data: unknown, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify({ data }),
  });
}

function createRequestGate() {
  let release: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

async function visibleBox(locator: Locator) {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

async function expectVerticalOrder(locators: Locator[]) {
  if (locators.length === 0) return;
  let previous = await visibleBox(locators[0]!);
  for (const locator of locators.slice(1)) {
    const current = await visibleBox(locator);
    expect(current.y).toBeGreaterThanOrEqual(previous.y + previous.height - 1);
    previous = current;
  }
}

/** Excel の検証で読み込んだ合成のケース。 */
const importedCases = [1, 2].map((number) => ({
  case_no: number,
  case_id: `CASE-00${number}`,
  excel_row: number + 1,
  question: `合成の質問 ${number}`,
  expected_sql: "SELECT 1 FROM DUAL",
}));

const capabilities = {
  generation: { available: true, reason: "" },
  judge: { available: true, reason: "", provider: "OCI Enterprise AI" },
  limits: {
    max_file_bytes: 10 * 1024 * 1024,
    max_cases: 100,
    max_attempts: 1000,
    min_repeat_count: 1,
    max_repeat_count: 10,
    attempt_timeout_seconds: 300,
  },
};

const summary = {
  total_attempts: 4,
  generation_successes: 3,
  generation_success_rate: 0.75,
  correct: 2,
  incorrect: 1,
  uncertain: 0,
  not_analyzed: 1,
  normalized_sql_consistency: 0.5,
  error_count: 1,
};

const longEvaluationQuestion =
  '対象テーブル："部署情報を管理するテーブル" 抽出項目："DEPARTMENT_ID", "DEPARTMENT_NAME", "LOCATION", "CREATED_AT" 抽出条件：未入金の請求金額を確認し、VERY_LONG_UNBROKEN_EVALUATION_QUERY_IDENTIFIER_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ を含めて取得してください';

type MockQualityEvaluationStatus =
  | "pending"
  | "running"
  | "completed"
  | "completed_with_errors"
  | "failed"
  | "cancelled";

function job(
  status: MockQualityEvaluationStatus,
  overrides: Partial<{
    job_id: string;
    profile_name: string;
    profile_category: string;
    created_at: string;
    updated_at: string;
    finished_at: string | null;
    current_attempt_started_at: string | null;
    current_attempt_deadline_at: string | null;
    heartbeat_at: string | null;
    lease_expires_at: string | null;
    attempt_no: number;
    attempt_timeout_seconds: number;
  }> = {}
) {
  const terminal =
    status === "completed" ||
    status === "completed_with_errors" ||
    status === "failed" ||
    status === "cancelled";
  const createdAt = overrides.created_at ?? "2026-07-22T08:00:00Z";
  const finishedAt =
    overrides.finished_at === undefined
      ? terminal
        ? "2026-07-22T08:00:04Z"
        : null
      : overrides.finished_at;
  return {
    job_id: overrides.job_id ?? "job-001",
    profile_id: "default",
    profile_name: overrides.profile_name ?? "標準プロファイル",
    profile_category: overrides.profile_category ?? "品質評価",
    repeat_count: 2,
    case_count: 2,
    total_attempts: 4,
    completed_attempts: terminal ? 4 : status === "running" ? 1 : 0,
    success_count: terminal ? 3 : status === "running" ? 1 : 0,
    error_count: terminal ? 1 : 0,
    status,
    current_case_id: status === "running" ? "CASE-001" : "",
    current_repetition: status === "running" ? 2 : 0,
    current_attempt_started_at:
      overrides.current_attempt_started_at ??
      (status === "running" ? "2026-07-22T08:00:01Z" : null),
    current_attempt_deadline_at:
      overrides.current_attempt_deadline_at ??
      (status === "running" ? "2026-07-22T08:10:01Z" : null),
    // 試行は上限つきの並行で実行する（#2059）。current_* は最も前に始めた試行。
    running_attempts:
      status === "running"
        ? [
            {
              case_no: 1,
              case_id: "CASE-001",
              repetition_no: 2,
              started_at: overrides.current_attempt_started_at ?? "2026-07-22T08:00:01Z",
              deadline_at: overrides.current_attempt_deadline_at ?? "2026-07-22T08:10:01Z",
            },
            {
              case_no: 2,
              case_id: "CASE-002",
              repetition_no: 1,
              started_at: "2026-07-22T08:00:03Z",
              deadline_at: "2026-07-22T08:10:03Z",
            },
          ]
        : [],
    concurrency: 2,
    // 中止・失敗でも、完了した試行の集計を返す（#7366）。
    result_summary: terminal ? summary : null,
    correct_rate: terminal ? 0.5 : null,
    actor_display_name: "合成の利用者" as string | null,
    error_message:
      status === "failed"
        ? "worker の初期化に失敗しました。"
        : status === "cancelled"
          ? "利用者の操作で品質評価を中止しました。"
          : "",
    heartbeat_at:
      overrides.heartbeat_at ?? (status === "running" ? "2026-07-22T08:00:02Z" : null),
    lease_expires_at:
      overrides.lease_expires_at ?? (status === "running" ? "2099-07-22T08:05:31Z" : null),
    attempt_no: overrides.attempt_no ?? (status === "running" ? 1 : 0),
    attempt_timeout_seconds: overrides.attempt_timeout_seconds ?? 300,
    created_at: createdAt,
    started_at: "2026-07-22T08:00:01Z",
    finished_at: finishedAt,
    updated_at: overrides.updated_at ?? finishedAt ?? createdAt,
  };
}

const results = [
  {
    result_id: "result-1",
    job_id: "job-001",
    case_no: 1,
    case_id: "CASE-001",
    excel_row: 2,
    question: longEvaluationQuestion,
    expected_sql: "SELECT TOTAL_AMOUNT FROM INVOICES WHERE STATUS = 'UNPAID'",
    repetition_no: 1,
    generated_sql: "SELECT TOTAL_AMOUNT FROM INVOICES WHERE STATUS = 'UNPAID'",
    normalized_sql: "SELECT TOTAL_AMOUNT FROM INVOICES WHERE STATUS = 'UNPAID'",
    deterministic_analysis: {
      is_safe: true,
      is_select_only: true,
      // Select AI の SQL は安全確認を省略する（#1523）。
      safety_checked: false,
      referenced_objects: ["APP.INVOICES"],
      structure_summary: "INVOICES を STATUS で絞り込み",
      risk_findings: [],
    },
    generation_elapsed_ms: 120,
    judge_elapsed_ms: 240,
    total_elapsed_ms: 360,
    verdict: "correct",
    judge: {
      verdict: "correct",
      confidence: 0.96,
      summary: "質問と期待 SQL の意味に一致します。",
      differences: ["期待 SQL と生成 SQL は同じ未入金条件を参照しています。"],
      risks: ["行数制限を追加すると応答時間が安定します。"],
      correction_suggestion: "必要に応じて FETCH FIRST 100 ROWS ONLY を追加してください。",
    },
    generation_error: "",
    judge_error: "",
    created_at: "2026-07-22T08:00:02Z",
  },
  {
    result_id: "result-2",
    job_id: "job-001",
    case_no: 1,
    case_id: "CASE-001",
    excel_row: 2,
    question: longEvaluationQuestion,
    expected_sql: "SELECT TOTAL_AMOUNT FROM INVOICES WHERE STATUS = 'UNPAID'",
    repetition_no: 2,
    generated_sql: "",
    normalized_sql: "",
    deterministic_analysis: {
      is_safe: false,
      is_select_only: false,
      referenced_objects: [],
      structure_summary: "",
      risk_findings: [],
    },
    generation_elapsed_ms: 500,
    judge_elapsed_ms: 0,
    total_elapsed_ms: 500,
    verdict: "not_analyzed",
    judge: null,
    generation_error: "OCI Enterprise AI timeout",
    judge_error: "",
    created_at: "2026-07-22T08:00:03Z",
  },
];

function repeatedResults(count: number) {
  return Array.from({ length: count }, (_, index) => {
    const source = results[index % results.length]!;
    return {
      ...source,
      result_id: `result-${index + 1}`,
      case_no: index + 1,
      case_id: `CASE-${String(index + 1).padStart(3, "0")}`,
      excel_row: index + 2,
      repetition_no: (index % 2) + 1,
      created_at: `2026-07-22T08:${String(index).padStart(2, "0")}:03Z`,
    };
  });
}

function repeatedJobs(count: number) {
  return Array.from({ length: count }, (_, index) =>
    job(index % 2 === 0 ? "completed" : "completed_with_errors", {
      job_id: `job-${String(index + 1).padStart(3, "0")}`,
      created_at: `2026-07-22T08:${String(index).padStart(2, "0")}:00Z`,
    })
  );
}

async function mockQualityApi(
  page: Page,
  options: {
    judgeAvailable?: boolean;
    fixedStatus?: "completed" | "completed_with_errors" | "failed";
    generation?: typeof capabilities.generation;
    importErrors?: { row: number | null; column: string; message: string }[];
    resultItems?: typeof results;
    currentJob?: ReturnType<typeof job>;
    recentJobs?: ReturnType<typeof job>[];
    recentStatusSequence?: MockQualityEvaluationStatus[];
    startValidationErrors?: string[];
  } = {}
) {
  let jobReads = 0;
  let recentReads = 0;
  let submittedBody = "";
  let recentJobs = options.recentJobs ? [...options.recentJobs] : null;
  const deletedJobIds: string[] = [];
  const cancelledJobIds: string[] = [];
  const cancelledJobs = new Map<string, ReturnType<typeof job>>();
  await page.route("**/api/nl2sql/profiles**", (route) =>
    envelope(route, {
      items: [
        {
          id: "default",
          name: "標準プロファイル",
          category: "品質評価",
          description: "",
          allowed_tables: [],
          allowed_views: [],
          glossary: {},
          sql_rules: [],
          default_row_limit: 100,
          safety_policy: "select_only",
          few_shot_examples: [],
          select_ai_config: {
            profile_name: "",
            region: "",
            model: "",
            embedding_model: "",
            max_tokens: 32000,
            enforce_object_list: true,
            comments: true,
            annotations: false,
            constraints: false,
            role: "",
            additional_instructions: "",
          },
          archived: false,
        },
      ],
      next_cursor: null,
      total: 1,
    })
  );
  await page.route("**/api/nl2sql/quality-evaluations**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (path.endsWith("/capabilities")) {
      return envelope(route, {
        ...capabilities,
        generation: options.generation ?? capabilities.generation,
        judge:
          options.judgeAvailable === false
            ? {
                available: false,
                reason: "OCI Enterprise AI Judge が未構成です。",
                provider: "OCI Enterprise AI",
              }
            : capabilities.judge,
      });
    }
    if (path.endsWith("/cases/import")) {
      const errors = options.importErrors ?? [];
      return envelope(route, {
        file_name: "quality-cases.xlsx",
        cases: errors.length ? [] : importedCases,
        error_count: errors.length,
        errors,
      });
    }
    if (path.endsWith("/template.xlsx")) {
      return route.fulfill({
        status: 200,
        contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers: {
          "Content-Disposition": 'attachment; filename="nl2sql_quality_evaluation_template.xlsx"',
        },
        body: Buffer.from("template"),
      });
    }
    if (path.endsWith("/results.xlsx")) {
      return route.fulfill({
        status: 200,
        contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers: {
          "Content-Disposition":
            'attachment; filename="nl2sql_quality_evaluation_20260722_job-001.xlsx"',
        },
        body: Buffer.from("result workbook"),
      });
    }
    if (request.method() === "DELETE" && path.startsWith(`${basePath}/`)) {
      const jobId = decodeURIComponent(path.slice(basePath.length + 1));
      const target = recentJobs?.find((item) => item.job_id === jobId);
      if (!target) {
        return route.fulfill({
          status: 404,
          contentType: "application/json",
          body: JSON.stringify({ detail: "指定された品質評価が見つかりません。" }),
        });
      }
      deletedJobIds.push(jobId);
      recentJobs = recentJobs?.filter((item) => item.job_id !== jobId) ?? null;
      return envelope(route, target);
    }
    if (request.method() === "POST" && path.startsWith(`${basePath}/`) && path.endsWith("/cancel")) {
      const encodedId = path.slice(basePath.length + 1, -"/cancel".length);
      const jobId = decodeURIComponent(encodedId);
      const target =
        cancelledJobs.get(jobId) ??
        options.currentJob ??
        recentJobs?.find((item) => item.job_id === jobId) ??
        job("running", { job_id: jobId });
      const cancelled = {
        ...target,
        status: "cancelled" as const,
        current_case_id: "",
        current_repetition: 0,
        current_attempt_started_at: null,
        heartbeat_at: "2026-07-22T08:06:01Z",
        lease_expires_at: null,
        finished_at: "2026-07-22T08:06:01Z",
        updated_at: "2026-07-22T08:06:01Z",
        // 中止した時点の結果（results の 1 件目だけ）の集計（#7366）。
        result_summary: {
          ...summary,
          total_attempts: 1,
          generation_successes: 1,
          correct: 1,
          incorrect: 0,
          normalized_sql_consistency: 1,
        },
        correct_rate: 1,
        error_message: "利用者の操作で品質評価を中止しました。",
      };
      if (!cancelledJobIds.includes(jobId)) cancelledJobIds.push(jobId);
      cancelledJobs.set(jobId, cancelled);
      recentJobs =
        recentJobs?.map((item) => (item.job_id === jobId ? cancelled : item)) ?? null;
      return envelope(route, cancelled);
    }
    if (path.endsWith("/results")) {
      const items = options.resultItems ?? results;
      return envelope(route, { items, next_cursor: null, total: items.length });
    }
    if (path === basePath && request.method() === "POST") {
      submittedBody = request.postData() ?? "";
      if (options.startValidationErrors?.length) {
        return route.fulfill({
          status: 422,
          contentType: "application/json",
          body: JSON.stringify({
            detail: {
              code: "QUALITY_EVALUATION_VALIDATION_ERROR",
              errors: options.startValidationErrors,
            },
          }),
        });
      }
      return envelope(route, job("pending"), 202);
    }
    if (path === basePath) {
      if (recentJobs) {
        return envelope(route, {
          items: recentJobs,
          next_cursor: null,
          total: recentJobs.length,
        });
      }
      if (options.recentStatusSequence?.length) {
        const status =
          options.recentStatusSequence[
            Math.min(recentReads, options.recentStatusSequence.length - 1)
          ]!;
        recentReads += 1;
        return envelope(route, { items: [job(status)], next_cursor: null, total: 1 });
      }
      const recent = options.fixedStatus ? job(options.fixedStatus) : job("completed_with_errors");
      return envelope(route, { items: [recent], next_cursor: null, total: 1 });
    }
    if (path.endsWith("/job-001")) {
      const cancelled = cancelledJobs.get("job-001");
      if (cancelled) return envelope(route, cancelled);
      if (options.currentJob) return envelope(route, options.currentJob);
      if (options.fixedStatus) return envelope(route, job(options.fixedStatus));
      jobReads += 1;
      return envelope(route, job(jobReads < 2 ? "running" : "completed_with_errors"));
    }
    return route.fallback();
  });
  return {
    submittedBody: () => submittedBody,
    deletedJobIds: () => deletedJobIds,
    cancelledJobIds: () => cancelledJobIds,
  };
}

test("品質評価の読込状態は利用者向けの日本語ラベルを表示する", async ({ page }) => {
  await mockQualityApi(page);
  const capabilitiesGate = createRequestGate();
  await page.route("**/api/nl2sql/quality-evaluations/capabilities**", async (route) => {
    await capabilitiesGate.promise;
    return envelope(route, capabilities);
  });

  await page.goto("/evaluation");

  const loading = page.getByRole("region", { name: "評価の条件を読み込んでいます", exact: true });
  await expect(loading).toBeVisible();
  await expect(page.getByText("common.loading", { exact: true })).toHaveCount(0);

  capabilitiesGate.release();
  await expect(loading).toBeHidden();
});

// 区画の順と見出しは 3 製品の品質評価で同じ（D-7494）。
const SECTIONS = [
  ["quality-evaluation-conditions", "評価の条件"],
  ["quality-evaluation-recent", "過去の評価"],
  ["quality-evaluation-progress", "実行状況"],
  ["quality-evaluation-summary", "評価結果"],
  ["quality-evaluation-details", "ケース別結果"],
] as const;

const section = (page: Page, title: (typeof SECTIONS)[number][1]) =>
  page.getByRole("region", { name: title, exact: true });

test("区画は 評価の条件 → 過去の評価 → 実行状況 → 評価結果 → ケース別結果 の順に並ぶ (D-7494)", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockQualityApi(page, { fixedStatus: "completed_with_errors", recentJobs: repeatedJobs(3) });
  await page.goto("/evaluation?job=job-001");
  await expect(page.getByRole("heading", { level: 1, name: "品質評価", exact: true })).toBeVisible();
  await expect(page.getByTestId("quality-evaluation-results-count")).toBeVisible();

  await expect(page.getByRole("heading", { level: 2 })).toHaveText(SECTIONS.map(([, title]) => title));
  await expectVerticalOrder(SECTIONS.map(([, title]) => section(page, title)));
  for (const [id, title] of SECTIONS) {
    await expect(section(page, title)).toHaveAttribute("aria-labelledby", id);
  }
  // 区画の間は PageBody の既定の 1.5rem。
  const rem = await page.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).fontSize));
  const boxes = await Promise.all(SECTIONS.map(([, title]) => visibleBox(section(page, title))));
  for (const [index, box] of boxes.slice(1).entries()) {
    expect(Math.abs(box.y - boxes[index]!.y - boxes[index]!.height - rem * 1.5)).toBeLessThanOrEqual(1);
  }
  // 画面の文言に内部の語を出さない。
  await expect(page.locator("main")).not.toContainText(/heartbeat|worker|lease|\bjob\b/i);
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: testInfo.outputPath("evaluation-sections.png"), fullPage: true });
});

test("空の案内は 1 つだけで、空の区画を並べない (D-7494)", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockQualityApi(page, { recentJobs: [] });
  await page.goto("/evaluation");
  await expect(section(page, "過去の評価").getByText("閲覧できる評価はまだありません。")).toBeVisible();
  await expect(page.getByText("まだ評価結果がありません。")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 2 })).toHaveText(["評価の条件", "過去の評価"]);
  await page.screenshot({ path: testInfo.outputPath("evaluation-empty.png"), fullPage: true });

  // 評価があり、まだ選んでいないときは、結果の案内だけ。
  await page.unrouteAll({ behavior: "wait" });
  await mockDatabaseGateReady(page);
  await mockQualityApi(page, { recentJobs: repeatedJobs(1) });
  await page.reload();
  await expect(page.getByText("まだ評価結果がありません。")).toBeVisible();
  await expect(page.getByText("閲覧できる評価はまだありません。")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 2 })).toHaveText(["評価の条件", "過去の評価"]);
});

test("過去の評価は表で、正解率・実行者を出し、並べ替えはサーバーに送って 1 ページ目に戻る (D-7494)", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "表の列は広い幅だけ");
  await mockQualityApi(page, { fixedStatus: "completed" });
  const jobs = [
    job("running", { job_id: "job-running", created_at: "2026-07-22T09:00:00Z" }),
    { ...job("completed", { job_id: "job-gone" }), actor_display_name: null },
    ...repeatedJobs(118),
  ];
  const requested: Array<[string | null, string | null, string | null]> = [];
  await page.route(`**${basePath}?**`, (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const params = new URL(route.request().url()).searchParams;
    requested.push([params.get("sort"), params.get("order"), params.get("offset")]);
    const offset = Number(params.get("offset"));
    const limit = Number(params.get("limit"));
    return envelope(route, { items: jobs.slice(offset, offset + limit), total: jobs.length, limit, offset, has_next: offset + limit < jobs.length });
  });
  await page.goto("/evaluation");

  const table = section(page, "過去の評価").getByRole("table");
  await expect(table.getByRole("columnheader")).toHaveText([
    "実行日時", "業務プロファイル", "繰り返し回数", "状態", "件数", "判定の正解率", "実行者", "操作",
  ]);
  const cells = (jobId: string) => page.getByTestId(`quality-evaluation-recent-job-${jobId}`).getByRole("cell");
  await expect(cells("job-gone").nth(2)).toHaveText("完了");
  await expect(cells("job-gone").nth(4)).toHaveText("50%");
  await expect(cells("job-gone").nth(5)).toHaveText("—");
  await expect(cells("job-running").nth(4)).toHaveText("—");
  await expect(cells("job-running").nth(5)).toHaveText("合成の利用者");
  await expect(cells("job-running").nth(3)).toHaveCSS("text-align", "right");

  // 既定は新しい順。
  expect(requested[0]).toEqual([null, null, "0"]);
  const header = (name: string) => table.getByRole("columnheader", { name });
  await expect(header("実行日時")).toHaveAttribute("aria-sort", "descending");
  await expect(table.locator("th[aria-sort]")).toHaveCount(5);
  const pagination = page.getByTestId("quality-evaluation-recent-jobs-pagination");
  await pagination.getByRole("button", { name: "次へ" }).click();
  await expect(pagination).toContainText("101–120 / 120 件");
  await header("判定の正解率").getByRole("button").click();
  await expect(pagination).toContainText("1–100 / 120 件");
  await expect(header("判定の正解率")).toHaveAttribute("aria-sort", "ascending");
  await expect.poll(() => requested.at(-1)).toEqual(["correct_rate", "asc", "0"]);
  // 並べ替えは再読込しても残る。
  await page.reload();
  await expect(header("判定の正解率")).toHaveAttribute("aria-sort", "ascending");
});

test("過去の評価の日時を選ぶと URL に残り、実行状況と結果を下に出す (D-7494)", { tag: "@responsive" }, async ({ page }) => {
  await mockQualityApi(page, { fixedStatus: "completed", recentJobs: repeatedJobs(2) });
  await page.goto("/evaluation");
  const row = page.getByTestId("quality-evaluation-recent-job-job-001");
  const open = row.getByRole("link", { name: /の評価の結果を開く/ });
  await expect(open).toHaveAttribute("href", /\/evaluation\?job=job-001$/);
  await expect(section(page, "実行状況")).toHaveCount(0);
  await open.click();
  await expect(page).toHaveURL(/\?job=job-001$/);
  await expect(open).toHaveAttribute("aria-current", "true");
  await expect(section(page, "実行状況")).toContainText("実行者: 合成の利用者");
  await expect(section(page, "評価結果").getByText("50%").first()).toBeVisible();
  await expect(section(page, "ケース別結果")).toBeVisible();
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
});

test("初めて開いたときは何も選ばず、別の画面から戻ると同じタブで見ていた評価を出し、消えていれば外す (D-7494)", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "選択の持ち方は幅で変わらない");
  await mockQualityApi(page, { fixedStatus: "completed", recentJobs: repeatedJobs(2) });
  let deleted = false;
  await page.route(`**${basePath}/job-001`, (route) =>
    deleted
      ? route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ detail: "指定された品質評価が見つかりません。" }) })
      : route.fallback()
  );
  const go = async (name: string, url: RegExp) => {
    await page.getByRole("navigation").getByRole("link", { name, exact: true }).click();
    await expect(page).toHaveURL(url);
  };
  await page.goto("/evaluation");
  const empty = page.getByText("まだ評価結果がありません。");
  await expect(empty).toBeVisible();
  const open = page.getByTestId("quality-evaluation-recent-job-job-001").getByRole("link", { name: /の評価の結果を開く/ });
  // 日時は年から出す。
  await expect(open).toContainText(/\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}/);
  await open.click();
  await expect(section(page, "評価結果")).toBeVisible();

  await go("実行履歴", /\/history/);
  await go("品質評価", /\/evaluation$/);
  await expect(section(page, "評価結果")).toBeVisible();
  await expect(open).toHaveAttribute("aria-current", "true");

  await go("実行履歴", /\/history/);
  deleted = true;
  await go("品質評価", /\/evaluation$/);
  await expect(empty).toBeVisible();
  await expect(section(page, "実行状況")).toHaveCount(0);
  await expect(section(page, "評価結果")).toHaveCount(0);

  // URL で開いた、消えた評価は、手元に残る前の結果を出さない。
  await page.goBack();
  await page.goBack();
  await page.goBack();
  await page.goBack();
  await expect(page).toHaveURL(/\?job=job-001$/);
  await expect(page.getByText("品質評価データを読み込めませんでした。")).toBeVisible();
  await expect(section(page, "評価結果")).toHaveCount(0);
});

test("始まる前に別の画面へ移っても引き戻さず、戻ると始めた評価を出す (D-7494)", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "選択の持ち方は幅で変わらない");
  await mockQualityApi(page, { fixedStatus: "completed" });
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`**${basePath}`, async (route) => {
    if (route.request().method() === "POST") await held;
    return route.fallback();
  });
  await page.goto("/evaluation");
  await page.getByTestId("quality-evaluation-file").locator('input[type="file"]').setInputFiles({
    name: "synthetic.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from("synthetic"),
  });
  const started = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith(basePath));
  await page.getByRole("button", { name: "評価を開始" }).click();
  await started;
  await page.getByRole("navigation").getByRole("link", { name: "実行履歴", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "実行履歴" })).toBeVisible();
  release();
  await expect(page.getByText("評価を開始しました")).toBeVisible();
  await expect(page).toHaveURL(/\/history/);
  await page.getByRole("navigation").getByRole("link", { name: "品質評価", exact: true }).click();
  await expect(section(page, "実行状況")).toBeVisible();
  await expect(page).toHaveURL(/\/evaluation$/);
});

test("削除の応答を待つ間に開いた評価は閉じない (D-7494)", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "選択の持ち方は幅で変わらない");
  const state = await mockQualityApi(page, { fixedStatus: "completed", recentJobs: repeatedJobs(2) });
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`**${basePath}/job-001`, async (route) => {
    if (route.request().method() === "DELETE") await held;
    return route.fallback();
  });
  await page.route(`**${basePath}/job-002`, (route) => envelope(route, job("completed", { job_id: "job-002" })));
  await page.goto("/evaluation?job=job-001");
  await expect(section(page, "評価結果")).toBeVisible();
  await (await openJobActions(page, "job-001")).getByRole("menuitem", { name: "削除" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "削除" }).click();
  const other = page.getByTestId("quality-evaluation-recent-job-job-002").getByRole("link", { name: /の評価の結果を開く/ });
  await other.click();
  await expect(other).toHaveAttribute("aria-current", "true");
  release();
  await expect.poll(() => state.deletedJobIds()).toEqual(["job-001"]);
  await expect(page.getByText("評価を削除しました。")).toBeVisible();
  await expect(page).toHaveURL(/\?job=job-002$/);
  await expect(section(page, "評価結果")).toBeVisible();
});

test("「評価を開始」はカードの末尾に左寄せ、「中止」は実行状況の見出しの右に普通の大きさで出す (D-7494)", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const running = job("running");
  await mockQualityApi(page, { currentJob: running, recentJobs: [running] });
  await page.goto("/evaluation?job=job-001");
  const start = await visibleBox(page.getByRole("button", { name: "評価を開始" }));
  const footer = await visibleBox(page.getByTestId("quality-evaluation-action-footer"));
  expect(Math.abs(start.x - footer.x)).toBeLessThanOrEqual(1);
  const heading = await visibleBox(section(page, "実行状況").getByRole("heading", { name: "実行状況" }));
  const cancel = await visibleBox(section(page, "実行状況").getByRole("button", { name: "中止" }));
  expect(cancel.x).toBeGreaterThan(heading.x + heading.width);
  expect(Math.abs(cancel.y + cancel.height / 2 - heading.y - heading.height / 2)).toBeLessThanOrEqual(2);
  expect(cancel.height).toBe(start.height);
  // 実行中は、空の「評価結果」「ケース別結果」を並べない。
  await expect(page.getByRole("heading", { level: 2 })).toHaveText(["評価の条件", "過去の評価", "実行状況"]);
  await page.screenshot({ path: testInfo.outputPath("evaluation-running.png"), fullPage: true });
});

test("desktop runs each case twice, restores the job URL and downloads Excel", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop flow");
  const state = await mockQualityApi(page);
  await page.goto("/evaluation");

  await expect(page.getByRole("heading", { name: "評価の条件" })).toBeVisible();
  const inputRow = page.getByTestId("quality-evaluation-input-row");
  const profileField = page.getByTestId("quality-evaluation-profile-field");
  const fileField = page.getByTestId("quality-evaluation-file");
  const repeatLabel = page.getByTestId("quality-evaluation-repeat-field").locator("label");
  const repeatInput = page.getByLabel("繰り返し回数");
  const estimateSummary = page.getByTestId("quality-evaluation-estimate-summary");
  const estimateLabel = page.getByTestId("quality-evaluation-estimate-label");
  const estimateValue = page.getByTestId("quality-evaluation-estimate-value");
  const actionFooter = page.getByTestId("quality-evaluation-action-footer");
  const [
    inputRowBox,
    profileBox,
    fileBox,
    repeatLabelBox,
    repeatInputBox,
    estimateBox,
    estimateLabelBox,
    estimateValueBox,
    footerBox,
  ] =
    await Promise.all([
      visibleBox(inputRow),
      visibleBox(profileField),
      visibleBox(fileField),
      visibleBox(repeatLabel),
      visibleBox(repeatInput),
      visibleBox(estimateSummary),
      visibleBox(estimateLabel),
      visibleBox(estimateValue),
      visibleBox(actionFooter),
    ]);
  // 業務プロファイル → 全幅の Excel の欄 → 繰り返し回数の順（RAG の品質評価と同じ。D-7500）。
  expect(fileBox.y).toBeGreaterThanOrEqual(profileBox.y + profileBox.height - 1);
  expect(fileBox.width).toBeGreaterThanOrEqual(inputRowBox.width - 1);
  expect(repeatLabelBox.y).toBeGreaterThanOrEqual(fileBox.y + fileBox.height - 1);
  expect(Math.abs(repeatLabelBox.y - estimateLabelBox.y)).toBeLessThanOrEqual(3);
  expect(Math.abs(repeatInputBox.y - estimateValueBox.y)).toBeLessThanOrEqual(3);
  expect(estimateValueBox.height).toBeLessThanOrEqual(repeatInputBox.height + 8);
  expect(estimateBox.height).toBeLessThanOrEqual(repeatInputBox.height + repeatLabelBox.height + 16);
  const estimateSurface = await estimateSummary.evaluate((element) => {
    const styles = window.getComputedStyle(element);
    return {
      backgroundColor: styles.backgroundColor,
      borderTopWidth: styles.borderTopWidth,
      borderRightWidth: styles.borderRightWidth,
      borderBottomWidth: styles.borderBottomWidth,
      borderLeftWidth: styles.borderLeftWidth,
    };
  });
  expect(estimateSurface.backgroundColor).toBe("rgba(0, 0, 0, 0)");
  expect(estimateSurface.borderTopWidth).toBe("0px");
  expect(estimateSurface.borderRightWidth).toBe("0px");
  expect(estimateSurface.borderBottomWidth).toBe("0px");
  expect(estimateSurface.borderLeftWidth).toBe("0px");
  expect(footerBox.y).toBeGreaterThanOrEqual(estimateBox.y + estimateBox.height - 1);
  const profileSelect = page.locator("#quality-evaluation-profile");
  await expectSelectFieldValue(profileSelect, "default");
  await expect(profileSelect).toContainText("標準プロファイル（品質評価）");
  await expect(
    page.getByText("標準プロファイル（品質評価）").filter({ visible: true }).first()
  ).toBeVisible();
  await expect(page.getByRole("tab")).toHaveCount(0);
  // 方式は Select AI だけなので、選ぶ欄を置かない（D-7429）。
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await page.getByLabel("繰り返し回数").fill("2");
  await dropFiles(page, page.getByTestId("quality-evaluation-file-dropzone"), [
    {
      name: "quality-cases.xlsx",
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      content: "mock xlsx",
    },
  ]);
  // 選んだ時点で検証し、読み込んだケースと実行見込み（2 件 × 2 回）を出す。
  const ready = page.getByTestId("quality-evaluation-import-ready");
  await expect(ready).toContainText("quality-cases.xlsx: 2 件のケースを評価できます。");
  await expect(ready.getByRole("row", { name: /合成の質問 2/ })).toContainText("SELECT 1 FROM DUAL");
  await expect(estimateValue).toHaveText("SQL 生成 4 回 / LLM 分析最大 4 回");
  await page.getByRole("button", { name: "評価を開始" }).click();

  await expect(page).toHaveURL(/\?job=job-001/);
  await expect(page.getByText("CASE-001").first()).toBeVisible();
  await expect(section(page, "実行状況").getByText("一部エラーで完了").first()).toBeVisible({ timeout: 8_000 });
  await expect(page.getByRole("heading", { name: "評価結果" })).toBeVisible();
  await expect(
    page.getByTestId("quality-evaluation-timing").getByRole("timer")
  ).toHaveAccessibleName("処理時間 00:03");
  await expect(page.getByRole("progressbar", { name: "実行状況" })).toHaveAttribute(
    "aria-valuemax",
    "4",
  );
  await expect(
    page.getByText("質問と期待 SQL の意味に一致します。").filter({ visible: true }).first()
  ).toBeVisible();
  const analysisToggle = page
    .getByTestId("quality-evaluation-analysis-toggle")
    .filter({ visible: true })
    .first();
  const analysisChevron = analysisToggle.locator("svg");
  await expect.poll(() => analysisChevron.evaluate((icon) => getComputedStyle(icon).rotate)).toBe("-90deg");
  await analysisToggle.click();
  await expect.poll(() => analysisChevron.evaluate((icon) => getComputedStyle(icon).rotate)).toBe("0deg");
  const tableBox = await visibleBox(page.getByTestId("quality-evaluation-results-table"));
  // 評価ケースの ID は等幅（#5522）。
  await expect(
    page.getByTestId("quality-evaluation-results-table").getByText("CASE-001", { exact: true }).first()
  ).toHaveCSS("font-family", FONT_MONO_FAMILY);
  const analysisCellBox = await visibleBox(analysisToggle.locator("xpath=ancestor::td[1]"));
  const analysisToggleBox = await visibleBox(analysisToggle);
  const analysisBox = await visibleBox(
    page.getByTestId("quality-evaluation-analysis-detail").filter({ visible: true }).first()
  );
  expect(analysisToggleBox.y - analysisCellBox.y).toBeGreaterThanOrEqual(6);
  expect(analysisBox.width).toBeGreaterThan(tableBox.width * 0.85);
  expect(analysisBox.x).toBeLessThanOrEqual(tableBox.x + 24);
  expect(analysisBox.x + analysisBox.width).toBeGreaterThanOrEqual(
    tableBox.x + tableBox.width - 40
  );
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
  ).toBe(true);
  expect(state.submittedBody()).not.toContain('name="engines"');
  expect(state.submittedBody()).toContain("repeat_count");

  // テンプレートのダウンロード中は、押したテンプレートのボタンだけが回り、結果のボタンは無効にするだけ。
  // 結果のダウンロードの処理中の表示も出さない（押したボタンだけが loading を持つ。#819）。
  const templateGate = createRequestGate();
  await page.route("**/api/nl2sql/quality-evaluations/template.xlsx", async (route) => {
    await templateGate.promise;
    await route.fallback();
  });
  const templateButton = page.getByRole("button", { name: "テンプレートをダウンロード" });
  const resultsButton = page.getByRole("button", { name: "結果 Excel をダウンロード" });
  const templateDownload = page.waitForEvent("download");
  await templateButton.click();
  await expect(templateButton).toHaveAttribute("aria-busy", "true");
  await expect(resultsButton).toBeDisabled();
  await expect(resultsButton).not.toHaveAttribute("aria-busy", /.*/);
  await expect(page.getByTestId("quality-evaluation-download-processing")).toHaveCount(0);
  templateGate.release();
  await templateDownload;
  await expect(templateButton).not.toHaveAttribute("aria-busy", /.*/);
  await expect(resultsButton).toBeEnabled();

  const downloadPromise = page.waitForEvent("download");
  await resultsButton.click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe(
    "nl2sql_quality_evaluation_20260722_job-001.xlsx"
  );
});

test("ケース別結果と過去の評価は、offset 型の API を共通の Pagination で送り、読み込み中は経過時間と Skeleton を出す", { tag: "@responsive" }, async ({
  page,
}) => {
  await mockQualityApi(page, { fixedStatus: "completed_with_errors", recentJobs: repeatedJobs(3) });
  // offset 型の API（offset / limit / total。#1891）を返す。後から登録した route が優先される。
  const allResults = repeatedResults(210);
  const allJobs = repeatedJobs(102);
  const resultGate = createRequestGate();
  const jobGate = createRequestGate();
  const requestedResultLimits: string[] = [];
  const offsetPage = <T,>(items: T[], url: URL) => {
    const limit = Number(url.searchParams.get("limit") ?? 100);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const page = items.slice(offset, offset + limit);
    return { items: page, total: items.length, limit, offset, has_next: offset + page.length < items.length };
  };
  await page.route(`**${basePath}/job-001/results**`, async (route) => {
    const url = new URL(route.request().url());
    requestedResultLimits.push(url.searchParams.get("limit") ?? "");
    await resultGate.promise;
    return envelope(route, offsetPage(allResults, url));
  });
  await page.route(`**${basePath}?**`, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await jobGate.promise;
    return envelope(route, offsetPage(allJobs, new URL(route.request().url())));
  });

  await page.goto("/evaluation?job=job-001");

  const recentLoading = page.getByTestId("quality-evaluation-recent-jobs-loading");
  await expect(recentLoading).toContainText("過去の評価を読み込んでいます");
  await expect(recentLoading.getByRole("timer")).toBeVisible();
  await expect(recentLoading.locator('[data-skeleton="table"]')).toBeVisible();
  const resultsLoading = page.getByTestId("quality-evaluation-results-loading");
  await expect(resultsLoading).toContainText("ケース別結果を読み込んでいます");
  await expect(resultsLoading.getByRole("timer")).toBeVisible();
  resultGate.release();
  jobGate.release();
  await expect(recentLoading).toHaveCount(0);
  await expect(resultsLoading).toHaveCount(0);
  expect(requestedResultLimits[0]).toBe("100");

  const results = page.getByTestId("quality-evaluation-results-pagination");
  await expect(results).toHaveAttribute("aria-label", "ケース別結果のページ");
  await expect(results).toContainText("1–100 / 210 件");
  await expect(results).toContainText("1 / 3 ページ");
  await expect(results.getByRole("button", { name: "前へ" })).toBeDisabled();
  await results.getByRole("button", { name: "次へ" }).click();
  await expect(results).toContainText("101–200 / 210 件");
  await results.getByRole("button", { name: "次へ" }).click();
  await expect(results).toContainText("201–210 / 210 件");
  await expect(results).toContainText("3 / 3 ページ");
  await expect(results.getByRole("button", { name: "次へ" })).toBeDisabled();
  await results.getByRole("button", { name: "前へ" }).click();
  await expect(results).toContainText("101–200 / 210 件");
  // ページ番号を入れて移り、件数は一覧の上の 1 か所（ListCount。#1891）。
  await jumpToPage(results, 3);
  await expect(results).toContainText("201–210 / 210 件");
  await expect(page.getByTestId("quality-evaluation-results-count")).toHaveText("全 210 件");
  // 表示件数を変えると 1 ページ目に戻る。
  await chooseSelectFieldOption(results.getByRole("combobox", { name: "表示件数" }), "50");
  await expect(results).toContainText("1–50 / 210 件");
  expect(requestedResultLimits.at(-1)).toBe("50");
  // 結果表（min-w 74rem）があっても、ページ送りはセクションの枠の中に収まる（横に押し出さない）。
  const contained = await results.evaluate((nav) => {
    const section = nav.closest("[role=region]")!;
    const sectionBox = section.getBoundingClientRect();
    const navBox = nav.getBoundingClientRect();
    return navBox.left >= sectionBox.left - 1 && navBox.right <= sectionBox.right + 1 && section.scrollWidth <= section.clientWidth + 1;
  });
  expect(contained).toBe(true);

  const jobs = page.getByTestId("quality-evaluation-recent-jobs-pagination");
  await expect(jobs).toContainText("1–100 / 102 件");
  await expect(page.getByTestId("quality-evaluation-recent-jobs-count")).toHaveText("全 102 件");
  await jobs.getByRole("button", { name: "次へ" }).click();
  await expect(jobs).toContainText("101–102 / 102 件");
  await expect(page.getByTestId("quality-evaluation-recent-jobs-scroll-region").locator("tbody tr")).toHaveCount(2);
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
  expect(await findClippedPlaceholders(page)).toEqual([]);
});

test("ケース別結果は見出しで並べ替え、サーバーに sort / order を送って 1 ページ目に戻る (#7461)", { tag: "@responsive" }, async ({
  page,
}, testInfo) => {
  await mockQualityApi(page, { fixedStatus: "completed_with_errors" });
  const allResults = repeatedResults(120);
  const requested: Array<[string | null, string | null, string | null]> = [];
  await page.route(`**${basePath}/job-001/results**`, (route) => {
    const params = new URL(route.request().url()).searchParams;
    requested.push([params.get("sort"), params.get("order"), params.get("offset")]);
    const limit = Number(params.get("limit"));
    const offset = Number(params.get("offset"));
    const items = allResults.slice(offset, offset + limit);
    return envelope(route, { items, total: 120, limit, offset, has_next: offset + items.length < 120 });
  });
  await page.goto("/evaluation?job=job-001");
  const pagination = page.getByTestId("quality-evaluation-results-pagination");
  await expect(pagination).toContainText("1–100 / 120 件");
  expect(requested.at(-1)).toEqual([null, null, "0"]);
  await pagination.getByRole("button", { name: "次へ" }).click();
  await expect(pagination).toContainText("101–120 / 120 件");

  if (testInfo.project.name === "mobile-375") {
    // カードには見出しが無いので並べ替えない（選択欄も置かない）。
    await expect(page.getByRole("combobox", { name: "並べ替え" })).toHaveCount(0);
  } else {
    const table = page.getByTestId("quality-evaluation-results-table");
    await expect(table.locator('th[aria-sort="none"]')).toHaveCount(4);
    const header = table.locator("th[aria-sort]").last();
    await header.getByRole("button").click();
    await expect(pagination).toContainText("1–100 / 120 件");
    await expect(header).toHaveAttribute("aria-sort", "ascending");
    await expect.poll(() => requested.at(-1)).toEqual(["elapsed", "asc", "0"]);
    await header.getByRole("button").click();
    await expect.poll(() => requested.at(-1)).toEqual(["elapsed", "desc", "0"]);
    await page.reload();
    await expect(header).toHaveAttribute("aria-sort", "descending");
    await expect.poll(() => requested.at(-1)).toEqual(["elapsed", "desc", "0"]);
  }
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
  await pagination.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("evaluation-sort.png"), fullPage: true });
});

test("desktop constrains result details and recent jobs to internal scroll regions", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop scroll regions");
  await mockQualityApi(page, {
    fixedStatus: "completed_with_errors",
    resultItems: repeatedResults(12),
    recentJobs: repeatedJobs(12),
  });
  await page.goto("/evaluation?job=job-001");

  const resultRegion = page.getByTestId("quality-evaluation-results-table");
  await expect(resultRegion).toHaveAttribute("role", "region");
  await expect(resultRegion).toHaveAttribute(
    "aria-label",
    "ケース別結果の一覧"
  );
  await expect(resultRegion.locator("tbody tr").first()).toBeVisible();
  const resultMetrics = await resultRegion.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
    const computed = window.getComputedStyle(node);
    const rootFontSize = Number.parseFloat(
      window.getComputedStyle(document.documentElement).fontSize
    );
    const header = node.querySelector("thead");
    if (!header) throw new Error("result table header is missing");
    const regionRect = node.getBoundingClientRect();
    const headerRect = header.getBoundingClientRect();
    return {
      clientHeight: node.clientHeight,
      scrollHeight: node.scrollHeight,
      scrollTop: node.scrollTop,
      maxHeight: Number.parseFloat(computed.maxHeight),
      overflowX: computed.overflowX,
      overflowY: computed.overflowY,
      expectedMaxHeight: rootFontSize * 30.5,
      headerOffset: Math.abs(headerRect.top - regionRect.top),
      headerPosition: window.getComputedStyle(header).position,
    };
  });
  expect(resultMetrics.maxHeight).toBeGreaterThanOrEqual(
    resultMetrics.expectedMaxHeight - 2
  );
  expect(resultMetrics.maxHeight).toBeLessThanOrEqual(resultMetrics.expectedMaxHeight + 2);
  expect(resultMetrics.scrollHeight).toBeGreaterThan(resultMetrics.clientHeight);
  expect(resultMetrics.scrollTop).toBeGreaterThan(0);
  expect(resultMetrics.overflowX).toBe("auto");
  expect(resultMetrics.overflowY).toBe("auto");
  expect(resultMetrics.headerPosition).toBe("sticky");
  expect(resultMetrics.headerOffset).toBeLessThanOrEqual(1);

  const recentRegion = page.getByTestId("quality-evaluation-recent-jobs-scroll-region");
  await expect(recentRegion).toHaveAttribute("role", "region");
  await expect(recentRegion).toHaveAttribute(
    "aria-label",
    "過去の評価の一覧"
  );
  // 3 製品の表と同じ 10 行まで。11 行目からは表の中でスクロールする。
  await expect(recentRegion.locator("tbody tr")).toHaveCount(12);
  expect(await recentRegion.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);

  await recentRegion.focus();
  await expect(recentRegion).toBeFocused();
  await page.keyboard.press("PageDown");
  await expect.poll(() => recentRegion.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
});

test("recent active quality evaluation jobs keep polling until terminal", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop polling");
  await mockQualityApi(page, { recentStatusSequence: ["pending", "completed"] });
  await page.goto("/evaluation");

  const recentRegion = page.getByTestId("quality-evaluation-recent-jobs-scroll-region");
  await expect(recentRegion.getByText("待機中", { exact: true })).toBeVisible();
  await expect(recentRegion.getByText("完了", { exact: true })).toBeVisible({ timeout: 6_000 });
});

test("quality evaluation job detail stops polling after the job is deleted", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop polling");
  await mockQualityApi(page);
  let jobReads = 0;
  await page.route("**/api/nl2sql/quality-evaluations/job-001", (route) => {
    jobReads += 1;
    if (jobReads === 1) return envelope(route, job("running"));
    return route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ detail: "指定された品質評価が見つかりません。" }),
    });
  });

  await page.goto("/evaluation?job=job-001");

  await expect(section(page, "実行状況").getByText("実行中", { exact: true })).toBeVisible();
  await expect.poll(() => jobReads, { timeout: 6_000 }).toBe(2);
  await expect(page.getByText("品質評価データを読み込めませんでした。")).toBeVisible();
  await page.waitForTimeout(2_200);
  expect(jobReads).toBe(2);
});

test("desktop shows stale attempt diagnostics and cancels a running job", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop stale cancel flow");
  const staleJob = job("running", {
    job_id: "job-001",
    profile_name: "Agent停滞",
    current_attempt_started_at: "2026-07-22T08:00:00Z",
    heartbeat_at: "2026-07-22T08:00:02Z",
    lease_expires_at: "2026-07-22T08:05:30Z",
    attempt_timeout_seconds: 300,
  });
  const state = await mockQualityApi(page, {
    currentJob: staleJob,
    recentJobs: [staleJob],
    resultItems: results.slice(0, 1),
  });
  await page.goto("/evaluation?job=job-001");

  await expect(page.getByText("時間の上限を超えた試行があります")).toBeVisible();
  await expect(page.getByText("300 秒を超えたため、タイムアウトとして記録し、次の試行に進みます。")).toBeVisible();
  await expect(page.getByTestId("quality-evaluation-job-diagnostics")).toContainText("1 試行の上限 300 秒");
  // 並行の試行の数と上限（#2059）。
  await expect(page.getByTestId("quality-evaluation-running-attempts")).toHaveText(
    "同時に実行中 2 / 2 試行"
  );
  const cancel = section(page, "実行状況").getByRole("button", { name: "中止" });
  await cancel.click();
  const dialog = page.getByRole("alertdialog", { name: "評価を中止しますか？" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await expect(dialog).toBeHidden();
  expect(state.cancelledJobIds()).toEqual([]);
  await cancel.click();
  await dialog.getByRole("button", { name: "中止する" }).click();

  await expect.poll(() => state.cancelledJobIds()).toEqual(["job-001"]);
  await expect(page.getByText("評価を中止しました。", { exact: true })).toBeVisible();
  await expect(
    page.getByText("利用者の操作で品質評価を中止しました。", { exact: true }).first()
  ).toBeVisible();
  await expect(section(page, "実行状況").getByText("中止", { exact: true }).first()).toBeVisible();
  // 中止した時点までの集計を、開き直さずに評価結果へ出す（#7366）。
  const overview = section(page, "評価結果");
  await expect(overview.getByTestId("quality-evaluation-result-summary")).toBeVisible();
  await expect(overview.getByText("100%").first()).toBeVisible();
  // 評価結果の件数とケース別結果の件数が合う。
  await expect(overview.getByText("正しい 1", { exact: true })).toBeVisible();
  await expect(overview.getByText("誤り 0", { exact: true })).toBeVisible();
  await expect(page.getByTestId("quality-evaluation-results-count")).toHaveText("全 1 件");
});

async function openJobActions(page: Page, jobId: string) {
  // 削除は行内に並べず、行メニュー（その他の操作）にまとめる（platform/docs/ux-contracts/buttons.md §5.1）。
  await page.getByTestId(`quality-evaluation-job-actions-${jobId}-trigger`).click();
  return page.getByRole("menu");
}

test("削除は行メニューだけに置き、実行中は理由を示し、キャンセルなら API を呼ばない", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop delete action layout");
  const state = await mockQualityApi(page, {
    recentJobs: [
      job("completed", {
        job_id: "delete-me",
        profile_name: "削除対象",
        created_at: "2026-07-22T08:01:00Z",
      }),
      job("running", {
        job_id: "running-job",
        profile_name: "実行中対象",
        created_at: "2026-07-22T08:00:00Z",
      }),
    ],
  });
  await page.goto("/evaluation");

  const recentRegion = page.getByTestId("quality-evaluation-recent-jobs-scroll-region");
  const completedRow = recentRegion.locator("tbody tr").filter({ hasText: "削除対象" });
  const runningRow = recentRegion.locator("tbody tr").filter({ hasText: "実行中対象" });
  const trigger = page.getByTestId("quality-evaluation-job-actions-delete-me-trigger");
  await expect(completedRow.getByRole("button", { name: "削除" })).toHaveCount(0);
  await expect(runningRow.getByRole("button", { name: "中止" })).toHaveCount(0);

  const runningMenu = await openJobActions(page, "running-job");
  await expect(runningMenu.getByRole("menuitem")).toHaveCount(1);
  await expect(runningMenu.getByRole("menuitem", { name: "削除" })).toBeDisabled();
  await expect(runningMenu).toContainText("実行中の評価は、中止してから削除します。");
  await page.keyboard.press("Escape");
  await expect(runningMenu).toHaveCount(0);

  await trigger.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "削除" })).toBeFocused();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("alertdialog", { name: "評価を削除しますか？" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("の評価の結果を削除します。元に戻せません。");
  await dialog.getByRole("button", { name: "キャンセル" }).click();

  await expect(dialog).toBeHidden();
  expect(state.deletedJobIds()).toEqual([]);
  await expect(completedRow).toHaveCount(1);
});

test("desktop confirms delete, removes the current job URL and clears the page state", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop delete confirmation");
  const state = await mockQualityApi(page, {
    fixedStatus: "completed",
    recentJobs: [
      job("completed", {
        job_id: "job-001",
        profile_name: "現在の評価",
        created_at: "2026-07-22T08:02:00Z",
      }),
    ],
  });
  await page.goto("/evaluation?job=job-001");

  const recentRegion = page.getByTestId("quality-evaluation-recent-jobs-scroll-region");
  const currentRow = recentRegion.locator("tbody tr").filter({ hasText: "現在の評価" });
  await (await openJobActions(page, "job-001")).getByRole("menuitem", { name: "削除" }).click();
  const dialog = page.getByRole("alertdialog", { name: "評価を削除しますか？" });
  await dialog.getByRole("button", { name: "削除" }).click();

  await expect.poll(() => state.deletedJobIds()).toEqual(["job-001"]);
  await expect(page.getByText("評価を削除しました。")).toBeVisible();
  await expect(page).not.toHaveURL(/\?job=/);
  await expect(currentRow).toHaveCount(0);
  await expect(page.getByText("閲覧できる評価はまだありません。")).toBeVisible();
  await expect(section(page, "実行状況")).toHaveCount(0);
  await expect(section(page, "ケース別結果")).toHaveCount(0);
});

test("mobile recent job delete actions do not create horizontal overflow", { tag: "@responsive" }, async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-375", "mobile delete actions");
  await mockQualityApi(page, {
    recentJobs: [
      job("completed", {
        job_id: "mobile-delete",
        profile_name: "モバイル削除",
      }),
      job("pending", {
        job_id: "mobile-pending",
        profile_name: "モバイル待機",
      }),
    ],
  });
  await page.goto("/evaluation");

  const recentRegion = page.getByTestId("quality-evaluation-recent-jobs-scroll-region");
  const completedRow = recentRegion.locator("tbody tr").filter({ hasText: "モバイル削除" });
  const rowBox = await visibleBox(completedRow);
  const viewBox = await visibleBox(completedRow.getByRole("link", { name: /の評価の結果を開く/ }));
  const triggerBox = await visibleBox(page.getByTestId("quality-evaluation-job-actions-mobile-delete-trigger"));
  expect(viewBox.x).toBeGreaterThanOrEqual(rowBox.x - 1);
  expect(triggerBox.x + triggerBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 1);
  const pendingMenu = await openJobActions(page, "mobile-pending");
  await expect(pendingMenu.getByRole("menuitem", { name: "削除" })).toBeDisabled();
  const menuBox = await visibleBox(pendingMenu);
  const viewport = page.viewportSize()!;
  expect(menuBox.x).toBeGreaterThanOrEqual(0);
  expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(viewport.width + 1);
  await page.keyboard.press("Escape");
  const noHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth
  );
  expect(noHorizontalOverflow).toBe(true);
});

test("start validation errors stay in the action footer", { tag: "@responsive" }, async ({ page }) => {
  const validationError = "行 3: ケースID「CASE-001」が重複しています。";
  await mockQualityApi(page, { startValidationErrors: [validationError] });
  await page.goto("/evaluation");

  await dropFiles(page, page.getByTestId("quality-evaluation-file-dropzone"), [
    {
      name: "quality-cases.xlsx",
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      content: "mock xlsx",
    },
  ]);
  await page.getByRole("button", { name: "評価を開始" }).click();

  const actionFooter = page.getByTestId("quality-evaluation-action-footer");
  const actionError = actionFooter.getByRole("alert").filter({ hasText: validationError });
  await expect(actionError).toBeVisible();
  await expect(actionError).not.toContainText("QUALITY_EVALUATION_VALIDATION_ERROR");
  const footerBox = await visibleBox(actionFooter);
  const errorBox = await visibleBox(actionError);
  expect(errorBox.y).toBeGreaterThanOrEqual(footerBox.y);
  await expect(
    page.locator("main > [role='alert']").filter({ hasText: validationError })
  ).toHaveCount(0);
  await expect(page).not.toHaveURL(/\?job=/);
  const noHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth
  );
  expect(noHorizontalOverflow).toBe(true);
});

test("Excel の誤りは選んだ時点で行・列・内容の表に出し、評価を始めない (D-7500)", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const state = await mockQualityApi(page, {
    importErrors: [
      { row: 3, column: "期待SQL", message: "期待SQLは必須です。" },
      { row: null, column: "", message: "ケース数が上限 100 件を超えています。" },
    ],
  });
  await page.goto("/evaluation");
  await page.getByTestId("quality-evaluation-file-input").setInputFiles({
    name: "quality-cases.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from("mock xlsx"),
  });
  const errors = page.getByTestId("quality-evaluation-import-errors");
  await expect(errors).toContainText("quality-cases.xlsx に 2 件の誤りがあります。");
  await expect(errors.getByRole("row", { name: /3 行目・期待SQL/ })).toContainText("期待SQLは必須です。");
  await expect(errors.getByRole("row", { name: /ファイル全体/ })).toBeVisible();
  await expect(page.getByTestId("quality-evaluation-estimate-value")).toContainText("Excel 検証後に確定");
  await page.getByRole("button", { name: "評価を開始" }).click();
  await expect(page.getByTestId("quality-evaluation-file-input")).toHaveAccessibleDescription(
    /Excel の誤りを直して、もう一度アップロードしてください。/
  );
  await expect(page.getByTestId("quality-evaluation-file-input")).toBeFocused();
  expect(state.submittedBody()).toBeFalsy();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("evaluation-import-errors.png"), fullPage: true });
});

test("受け付けないファイルに選び直したら、前の Excel では評価を始めない (D-7500)", async ({ page }) => {
  const state = await mockQualityApi(page);
  await page.goto("/evaluation");
  const input = page.getByTestId("quality-evaluation-file-input");
  const mimeType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  await input.setInputFiles({ name: "quality-cases.xlsx", mimeType, buffer: Buffer.from("mock xlsx") });
  await expect(page.getByTestId("quality-evaluation-file")).toContainText("quality-cases.xlsx を選択中");
  await input.setInputFiles({ name: "too-large.xlsx", mimeType, buffer: Buffer.alloc(10 * 1024 * 1024 + 1) });
  await expect(input).toHaveAccessibleDescription(/上限 10 MiB を超えています/);
  await expect(page.getByTestId("quality-evaluation-file")).not.toContainText("quality-cases.xlsx");
  // 形式の違うファイルでも同じ。
  await input.setInputFiles({ name: "quality-cases.xlsx", mimeType, buffer: Buffer.from("mock xlsx") });
  await expect(page.getByTestId("quality-evaluation-file")).toContainText("quality-cases.xlsx を選択中");
  await input.setInputFiles({ name: "cases.csv", mimeType: "text/csv", buffer: Buffer.from("a") });
  await expect(page.getByTestId("quality-evaluation-file")).not.toContainText("quality-cases.xlsx");
  await page.getByRole("button", { name: "評価を開始" }).click();
  await expect(input).toBeFocused();
  expect(state.submittedBody()).toBeFalsy();
});

test("SQL を生成できない環境では理由を示して開始を止める", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop unavailable generation state");
  await mockQualityApi(page, { generation: { available: false, reason: "SQL の生成が未構成です。" } });
  await page.goto("/evaluation");

  await expect(page.getByText("SQL を生成できません", { exact: true })).toBeVisible();
  await expect(page.getByText("SQL の生成が未構成です。")).toBeVisible();
  await expect(page.getByRole("button", { name: "評価を開始" })).toBeDisabled();
});

test("mobile restores completed results as cards without page overflow", { tag: "@responsive" }, async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-375", "mobile flow");
  await mockQualityApi(page, { fixedStatus: "completed_with_errors" });
  await page.goto("/evaluation?job=job-001");

  await expectVerticalOrder([
    page.getByTestId("quality-evaluation-profile-field"),
    page.getByTestId("quality-evaluation-file"),
    page.getByTestId("quality-evaluation-repeat-field"),
    page.getByTestId("quality-evaluation-estimate-summary"),
    page.getByTestId("quality-evaluation-judge-note"),
    page.getByTestId("quality-evaluation-action-footer"),
  ]);
  await expect(
    page
      .locator("article")
      .filter({ hasText: "対象テーブル", visible: true })
      .first()
  ).toBeVisible();
  await expect(page.getByTestId("quality-evaluation-results-table")).toBeHidden();
  await expect(
    page.getByText("OCI Enterprise AI timeout").filter({ visible: true }).first()
  ).toBeVisible();
  const mobileAnalysisToggle = page
    .getByTestId("quality-evaluation-analysis-toggle")
    .filter({ visible: true })
    .first();
  const mobileAnalysisChevron = mobileAnalysisToggle.locator("svg");
  await expect.poll(() => mobileAnalysisChevron.evaluate((icon) => getComputedStyle(icon).rotate)).toBe("-90deg");
  await mobileAnalysisToggle.click();
  await expect.poll(() => mobileAnalysisChevron.evaluate((icon) => getComputedStyle(icon).rotate)).toBe("0deg");
  await expect(
    page.getByTestId("quality-evaluation-analysis-detail").filter({ visible: true }).first()
  ).toBeVisible();
  // 確かめていない SQL に「安全」を付けない（#7686）。
  await expect(page.getByText("安全確認を省略", { exact: true }).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText("安全", { exact: true })).toHaveCount(0);
  const noHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth
  );
  expect(noHorizontalOverflow).toBe(true);
});

test("mobile constrains result cards to an internal vertical scroll region", { tag: "@responsive" }, async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-375", "mobile scroll region");
  await mockQualityApi(page, {
    fixedStatus: "completed_with_errors",
    resultItems: repeatedResults(8),
  });
  await page.goto("/evaluation?job=job-001");

  await expect(page.getByTestId("quality-evaluation-results-table")).toBeHidden();
  const cardRegion = page.getByTestId("quality-evaluation-results-cards-scroll-region");
  await expect(cardRegion).toHaveAttribute("role", "region");
  await expect(cardRegion).toHaveAttribute(
    "aria-label",
    "ケース別結果の一覧"
  );
  await expect(cardRegion.locator("article")).toHaveCount(8);
  // 評価ケースの ID は等幅（#5522）。
  await expect(cardRegion.locator("article h3").first()).toHaveCSS("font-family", FONT_MONO_FAMILY);
  const cardMetrics = await cardRegion.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
    const computed = window.getComputedStyle(node);
    const rootFontSize = Number.parseFloat(
      window.getComputedStyle(document.documentElement).fontSize
    );
    return {
      clientHeight: node.clientHeight,
      scrollHeight: node.scrollHeight,
      scrollTop: node.scrollTop,
      maxHeight: Number.parseFloat(computed.maxHeight),
      overflowY: computed.overflowY,
      expectedMaxHeight: rootFontSize * 37.5,
    };
  });
  expect(cardMetrics.maxHeight).toBeGreaterThanOrEqual(cardMetrics.expectedMaxHeight - 2);
  expect(cardMetrics.maxHeight).toBeLessThanOrEqual(cardMetrics.expectedMaxHeight + 2);
  expect(cardMetrics.scrollHeight).toBeGreaterThan(cardMetrics.clientHeight);
  expect(cardMetrics.scrollTop).toBeGreaterThan(0);
  expect(cardMetrics.overflowY).toBe("auto");
  const noHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth
  );
  expect(noHorizontalOverflow).toBe(true);
});

test("form errors, Judge readiness and failed jobs are explicit", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop validation states");
  await mockQualityApi(page);
  await page.goto("/evaluation");
  await page.getByRole("button", { name: "評価を開始" }).click();
  await expect(page.getByText(".xlsx ファイルを選択してください。")).toBeVisible();
  await expect(page.getByTestId("quality-evaluation-file-input")).toHaveAttribute(
    "accept",
    ".xlsx"
  );
  await expect(page.getByTestId("quality-evaluation-file-input")).toBeFocused();
  await expect(page.getByTestId("quality-evaluation-file-dropzone")).toContainText(/\.xlsx・\d+ 行・\d+MB まで/);
  await dropFiles(page, page.getByTestId("quality-evaluation-file-dropzone"), [
    {
      name: "invalid.csv",
      type: "text/csv",
      content: "QUESTION,EXPECTED_SQL",
    },
  ]);
  await expect(page.getByText(".xlsx ファイルのみ使用できます。")).toBeVisible();

  await page.unrouteAll({ behavior: "wait" });
  await mockDatabaseGateReady(page);
  await mockQualityApi(page, { judgeAvailable: false, fixedStatus: "failed" });
  await page.goto("/evaluation?job=job-001");
  await expect(page.getByText("LLM Judge を利用できません", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "評価を開始" })).toBeDisabled();
  await expect(
    page.getByText("worker の初期化に失敗しました。").filter({ visible: true }).first()
  ).toBeVisible();
});

test("evaluation submission locks conditions and preserves them after rejection", async ({ page }, testInfo) => {
  await mockQualityApi(page);
  const gate = createRequestGate();
  let calls = 0;
  await page.route(`**${basePath}`, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    calls += 1;
    await gate.promise;
    await route.fulfill({ status: 503, json: { detail: "評価の開始に失敗しました" } });
  });
  await page.goto("/evaluation");
  const repeat = page.getByLabel("繰り返し回数");
  await repeat.fill("2");
  await dropFiles(page, page.getByTestId("quality-evaluation-file-dropzone"), [{
    name: "pending-cases.xlsx", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    content: "mock xlsx",
  }]);
  const start = page.getByRole("button", { name: "評価を開始", exact: true });
  await start.click();
  await expect(repeat).toBeDisabled();
  await expect(page.locator("#quality-evaluation-profile")).toBeDisabled();
  await expect(page.getByTestId("quality-evaluation-file-input")).toBeDisabled();
  await expect(start).toBeDisabled();
  gate.release();
  await expect(start).toBeEnabled();
  await expect(repeat).toBeEnabled();
  await expect(repeat).toHaveValue("2");
  await expect(page.getByText("pending-cases.xlsx", { exact: false }).first()).toBeVisible();
  expect(calls).toBe(1);
  await start.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => calls).toBe(2);
  await expect(start).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath("evaluation-submission-recovery.png"), fullPage: true });
});

test("業務プロファイルを切り替えても評価の条件のフォームを出したままにし、取り直しの間は開始させない (#995)", async ({
  page,
}) => {
  await mockQualityApi(page);
  const profile = (id: string, name: string) => ({ id, name, category: "品質評価", description: "", archived: false });
  await page.route("**/api/nl2sql/profiles/search**", (route) =>
    envelope(route, {
      items: [profile("default", "標準プロファイル"), profile("sales", "売上プロファイル")],
      next_cursor: null,
      total: 2,
    })
  );
  const salesGate = createRequestGate();
  await page.route("**/api/nl2sql/quality-evaluations/capabilities**", async (route) => {
    if (new URL(route.request().url()).searchParams.get("profile_id") === "sales") await salesGate.promise;
    return envelope(route, capabilities);
  });
  await page.goto("/evaluation");

  const inputRow = page.getByTestId("quality-evaluation-input-row");
  const profileSelect = page.locator("#quality-evaluation-profile");
  await expect(inputRow).toBeVisible();
  await dropFiles(page, page.getByTestId("quality-evaluation-file-dropzone"), [{
    name: "cases.xlsx",
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    content: "mock xlsx",
  }]);
  const start = page.getByRole("button", { name: "評価を開始", exact: true });
  await expect(start).toBeEnabled();

  await profileSelect.click();
  await page.getByRole("option", { name: /売上プロファイル/ }).click();
  // 取り直しの間もフォームを出したまま（読み込み中の表示に置き換えない）。前の profile の実行可否では開始させない。
  await expect(inputRow).toBeVisible();
  await expect(page.getByTestId("quality-evaluation-conditions-loading")).toHaveCount(0);
  await expect(profileSelect).toBeFocused();
  await expect(start).toBeDisabled();

  salesGate.release();
  await expect(start).toBeEnabled();
  await expect(page.getByText("cases.xlsx", { exact: false }).first()).toBeVisible();
});

test("業務プロファイルは説明の文字で絞り込んで選べ、並べ替えても最初の選択は変わらない（#7501）", { tag: "@responsive" }, async ({ page }) => {
  await mockQualityApi(page);
  const profile = (id: string, name: string, category: string, description: string) => ({ id, name, category, description, archived: false });
  await page.route("**/api/nl2sql/profiles/search**", (route) =>
    envelope(route, {
      items: [
        profile("synthetic-a", "合成プロファイル A", "", "在庫の数を調べる"),
        profile("synthetic-b", "合成プロファイル B", "分類 1", "売上を月ごとに集計する"),
        profile("default", "標準プロファイル", "", ""),
      ],
      next_cursor: null,
      total: 3,
    })
  );
  await page.goto("/evaluation");
  const field = page.locator("#quality-evaluation-profile");
  await expect(field).toContainText("合成プロファイル A");
  await field.click();
  const options = page.getByRole("listbox").getByRole("option");
  await expect(options).toHaveText([/標準プロファイル/, /合成プロファイル A/, /合成プロファイル B（分類 1）/]);
  await expect(options.nth(1)).toContainText("在庫の数を調べる");
  await page.getByRole("dialog").getByRole("combobox").fill("月ごと");
  await expect(options).toHaveCount(1);
  await options.click();
  await expect(field).toContainText("合成プロファイル B（分類 1）");
});

test("評価の削除・中止の失敗は backend の理由を起点の近くに残す (#995)", async ({ page }, testInfo) => {
  await mockQualityApi(page, {
    currentJob: job("running", { job_id: "job-001", profile_name: "実行中の評価" }),
    recentJobs: [
      job("completed", {
        job_id: "other-user-job",
        profile_name: "他の利用者の評価",
        created_at: "2026-07-22T08:01:00Z",
      }),
    ],
  });
  // backend の problem 応答（app/api/problems.py）と同じ形。403 は経路の権限拒否ではない error_code。
  const apiFailure = (route: Route, status: number, code: string, message: string) =>
    route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify({ data: null, error_messages: [message], warning_messages: [], error_code: code }),
    });
  await page.route("**/api/nl2sql/quality-evaluations/other-user-job", (route) =>
    route.request().method() === "DELETE"
      ? apiFailure(route, 403, "FORBIDDEN", "他のユーザーの品質評価を操作する権限がありません。")
      : route.fallback()
  );
  await page.route("**/api/nl2sql/quality-evaluations/job-001/cancel", (route) =>
    apiFailure(route, 409, "CONFLICT", "この品質評価はすでに終わっているため中止できません。")
  );
  await page.goto("/evaluation?job=job-001");

  await (await openJobActions(page, "other-user-job"))
    .getByRole("menuitem", { name: "削除" })
    .click();
  await page
    .getByRole("alertdialog", { name: "評価を削除しますか？" })
    .getByRole("button", { name: "削除" })
    .click();
  const recentSection = section(page, "過去の評価");
  await expect(
    recentSection.getByText("他のユーザーの品質評価を操作する権限がありません。")
  ).toBeVisible();
  await expect(page.getByText("評価を削除できませんでした。", { exact: false })).toHaveCount(0);

  const progress = section(page, "実行状況");
  await progress.getByRole("button", { name: "中止" }).click();
  await page
    .getByRole("alertdialog", { name: "評価を中止しますか？" })
    .getByRole("button", { name: "中止する" })
    .click();
  await expect(progress.getByText("この品質評価はすでに終わっているため中止できません。")).toBeVisible();
  // 次の操作を始めたので、一覧の削除の失敗は消す。
  await expect(page.getByText("他のユーザーの品質評価を操作する権限がありません。")).toHaveCount(0);
  await progress.screenshot({ path: testInfo.outputPath("evaluation-cancel-failure.png") });
});

test("Select AI Credential が無いと評価の開始を止めて事前条件を示し、作成後は開始できる (#1688)", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const state = await mockQualityApi(page);
  const readiness = { exists: false };
  await page.route("**/api/nl2sql/select-ai/credential-readiness", (route) =>
    envelope(route, {
      credential_required: true,
      credential_name: "NL2SQL_OCI_CRED",
      credential_exists: readiness.exists,
    })
  );
  await page.goto("/evaluation");
  await dropFiles(page, page.getByTestId("quality-evaluation-file-dropzone"), [
    {
      name: "quality-cases.xlsx",
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      content: "mock xlsx",
    },
  ]);
  const precondition = page.getByTestId("quality-evaluation-credential-precondition");
  const start = page.getByRole("button", { name: "評価を開始" });
  await expect(precondition).toContainText("Select AI Credential が作成されていません");
  await expect(precondition).toContainText("作成するまで評価を開始できません。");
  await expect(start).toBeDisabled();
  await expect(start).toHaveAttribute("aria-describedby", "quality-evaluation-credential-precondition");
  // LLM Judge の案内と同じ 1 つの枠の項目（同じ区画の案内の枠は 1 つ。messaging.md §3.4.3。#5226）。
  const notice = page.getByTestId("quality-evaluation-judge-note");
  await expect(notice.getByTestId("quality-evaluation-credential-precondition")).toBeVisible();
  await expect(notice.locator('[role="alert"], [role="status"]')).toHaveCount(1);
  await expect(notice.getByRole("status")).toHaveAttribute("data-surface-tint", "warning");
  await expect(page.locator("#quality-evaluation-credential-precondition")).toContainText("Select AI Credential が作成されていません");
  await expect(precondition.getByRole("button", { name: "再試行" })).toBeVisible();
  // 開始の操作の行（区切り線の上）の直前に出す。
  const noticeBox = await visibleBox(precondition);
  const footerBox = await visibleBox(page.getByTestId("quality-evaluation-action-footer"));
  expect(noticeBox.y + noticeBox.height).toBeLessThanOrEqual(footerBox.y);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
  ).toBe(true);
  await precondition.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("evaluation-credential-missing.png") });
  if (process.env.NL2SQL_E2E_SCREENSHOT_DIR) {
    await notice.screenshot({
      path: `${process.env.NL2SQL_E2E_SCREENSHOT_DIR}/nl2sql-evaluation-notice-${testInfo.project.name}.png`,
    });
  }

  // Credential を作った後に「再試行」すると開始できる。
  readiness.exists = true;
  await precondition.getByRole("button", { name: "再試行" }).click();
  await expect(precondition).toHaveCount(0);
  await expect(start).toBeEnabled();
  await start.click();
  await expect.poll(() => state.submittedBody()).toContain("repeat_count");
});

test("過去の評価の実行日時は、同じ行のほかの列と文字の大きさと縦の中心がそろう", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockQualityApi(page, { fixedStatus: "completed", recentJobs: repeatedJobs(3) });
  await page.goto("/evaluation");
  const row = page.getByTestId("quality-evaluation-recent-job-job-001");
  await expect(row).toBeVisible();
  const offset = await measureRowTitleOffset(row);
  expect(offset.fontSize).toBe(0);
  expect(offset.center).toBeLessThanOrEqual(1);
});
