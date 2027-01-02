import { withoutFields } from "./_fixture-fields";
/**
 * 品質評価の過去の評価の一覧と URL での再表示（#4811）。合成の評価で、新しい browser context から
 * 一覧と URL の両方で保存済みの結果を開けること、見えない ID では中身を出さないことを確かめる。
 */
import { expect, type Browser, type Page, test, type TestInfo } from "./fixtures/test";

import {
  chooseEvaluationProfile,
  evaluationImportResult,
  evaluationJobPage,
  isEvaluationJobListUrl,
  mockEvaluationImport,
  mockEvaluationProfiles,
  prepareEvaluationRun,
  uploadEvaluationExcel,
} from "./_evaluation-jobs";
import { measureRowTitleOffset } from "../../../platform/packages/ui/e2e/layout-checks";
import { expectNoPageOverflow, mockDatabaseReady, mockLocalAuth } from "./_helpers";

const envelope = (data: unknown) => ({ data, error_messages: [], warning_messages: [] });

function metrics(passed: boolean) {
  const base = {
    trace_id: "trace-1",
    status: "success",
    retrieved_document_ids: ["doc-1"],
    relevant_document_ids: ["doc-1"],
    hit_document_ids: ["doc-1"],
    required_evidence_recall: 1,
    mrr: 1,
    answer_correctness: passed ? 1 : 0.5,
    guardrail_warnings: [],
    missing_evidence: [],
    failure_reasons: [],
    diagnostics: {},
    elapsed_ms: 1,
    error_type: null,
    error_message: null,
  };
  return {
    case_count: 2,
    error_count: 0,
    evaluation_suite: "standard",
    passed,
    required_evidence_recall: 1,
    mrr: 1,
    answer_correctness: passed ? 1 : 0.5,
    metric_case_counts: { required_evidence_recall: 2, mrr: 2, answer_correctness: 2 },
    threshold_failures: passed ? [] : ["answer_correctness"],
    failure_reason_counts: {},
    case_results: [
      { ...base, case_id: "row-2" },
      { ...base, case_id: "row-3", trace_id: "trace-2" },
    ],
  };
}

interface SyntheticJob {
  job_id: string;
  status: "RUNNING" | "SUCCEEDED";
  passed: boolean | null;
  profile: string | null;
  actor: string | null;
  owned: boolean;
  created_at: string;
}

const JOBS: SyntheticJob[] = [
  { job_id: "jobmine", status: "SUCCEEDED", passed: true, profile: "プロファイル A", actor: "利用者 A", owned: true, created_at: "2026-11-09T03:00:00Z" },
  { job_id: "jobother", status: "SUCCEEDED", passed: false, profile: "プロファイル A", actor: "利用者 B", owned: false, created_at: "2026-11-09T02:00:00Z" },
  { job_id: "jobrunning", status: "RUNNING", passed: null, profile: "プロファイル A", actor: "利用者 B", owned: false, created_at: "2026-11-09T01:00:00Z" },
  { job_id: "joblegacy", status: "SUCCEEDED", passed: true, profile: null, actor: null, owned: true, created_at: "2026-11-08T01:00:00Z" },
  { job_id: "jobdeleted", status: "SUCCEEDED", passed: true, profile: "プロファイル A", actor: "", owned: false, created_at: "2026-11-07T01:00:00Z" },
];

function summary(job: SyntheticJob) {
  return {
    job_id: job.job_id,
    status: job.status,
    total_cases: 2,
    completed_cases: job.status === "SUCCEEDED" ? 2 : 1,
    created_at: job.created_at,
    // 開始と違う時刻にし、「実行日時」に終わった日時を出す誤りを見つける（#7490）。
    finished_at: job.status === "SUCCEEDED" ? job.created_at.replace(":00:00Z", ":45:00Z") : null,
    passed: job.passed,
    search_answer_profile_id: job.profile ? "profile-base" : null,
    search_answer_profile_name: job.profile,
    // 他の利用者の評価だけ「拡張あり」で実行した（#7456）。
    expanded: job.job_id === "jobother",
    // この評価だけ、回答を生成しないで実行した（#7469）。
    generate_answer: job.job_id !== "jobother",
    // 生成しない評価とモデルの分からない古い評価は無い（#7472）。
    answer_model_name: { jobmine: "回答モデル A", jobrunning: "synthetic.answer-model-b" }[job.job_id] ?? null,
    actor_display_name: job.actor,
    owned: job.owned,
    can_manage: job.owned,
  };
}

function detail(job: SyntheticJob) {
  const rest = withoutFields(summary(job), "passed");
  return {
    ...rest,
    kind: "run",
    current_case_id: job.status === "RUNNING" ? "row-3" : null,
    current_case_started_at: job.status === "RUNNING" ? job.created_at : null,
    time_limit_seconds: 3600,
    error_message: null,
    started_at: job.created_at,
    heartbeat_at: job.created_at,
    run_result: job.status === "SUCCEEDED" ? metrics(job.passed ?? true) : null,
    partial_result: null,
    source_workbook_id: null,
  };
}

/** 評価の画面の API の mock（見えない ID は 404。一覧・詳細の要求を記録する）。 */
async function mockEvaluationScreen(page: Page) {
  const detailRequests: string[] = [];
  await mockDatabaseReady(page);
  await mockLocalAuth(page);
  await mockEvaluationProfiles(page);
  await page.route("**/api/settings/evaluation-suite", (route) =>
    route.fulfill({
      json: envelope({
        suite: "standard",
        thresholds: { answer_correctness: 0.9 },
        suites: [{ name: "standard", thresholds: { answer_correctness: 0.9 }, origin: "x", recommended_for: [], selected: true }],
        config_source: "runtime",
      }),
    })
  );
  await page.route(isEvaluationJobListUrl, (route) =>
    route.fulfill({ json: envelope(evaluationJobPage(JOBS.map(summary))) })
  );
  await page.route("**/api/evaluation/jobs/*", async (route) => {
    const jobId = decodeURIComponent(new URL(route.request().url()).pathname.split("/").at(-1) ?? "");
    detailRequests.push(jobId);
    const job = JOBS.find((item) => item.job_id === jobId);
    if (!job) {
      await route.fulfill({ status: 404, json: { data: null, error_messages: ["品質評価が見つかりません。"] } });
      return;
    }
    await route.fulfill({ json: envelope(detail(job)) });
  });
  return { detailRequests };
}

async function newPage(browser: Browser, testInfo: TestInfo, width: number, height: number) {
  const context = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    viewport: { width, height },
  });
  return context.newPage();
}

for (const viewport of [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(
    `別の browser context から一覧と URL で保存済みの結果を開き、見えない ID は中身を出さない (${viewport.name})`,
    { tag: "@responsive" },
    async ({ browser }, testInfo) => {
      // 1 つ目の context: 一覧から選ぶ（作業状態は空）。
      const page = await newPage(browser, testInfo, viewport.width, viewport.height);
      await mockEvaluationScreen(page);
      await page.goto("/evaluation");
      const history = page.getByTestId("evaluation-history");
      await expect(history.getByRole("heading", { name: "過去の評価" })).toBeVisible();
      await expect(history.getByTestId("evaluation-history-toolbar")).toContainText("全 5 件");
      const rows = history.getByRole("row");
      await expect(rows).toHaveCount(6);
      if (viewport.name === "desktop") {
        const header = history.getByRole("row").first();
        for (const column of ["実行日時", "検索・回答プロファイル", "拡張あり", "回答の生成", "回答するモデル", "状態", "件数", "全体の判定", "実行者", "操作"]) {
          await expect(header.getByRole("columnheader", { name: column })).toBeVisible();
        }
        // 列の順は 3 製品でそろえる（D-7494）。
        await expect(header.getByRole("columnheader").first()).toContainText("実行日時");
        await expect(header.getByRole("columnheader").last()).toHaveText("操作");
        await expect(page.getByTestId("evaluation-history-row-jobother")).toContainText("不合格");
        // 「拡張あり」「回答の生成」の順。
        for (const [job, values] of [["jobother", ["オン", "オフ"]], ["jobmine", ["オフ", "オン"]]] as const) {
          await expect(page.getByTestId(`evaluation-history-row-${job}`).getByRole("cell", { name: /^オ[ンフ]$/ })).toHaveText([...values]);
        }
        await expect(page.getByTestId("evaluation-history-row-jobother")).toContainText("利用者 B");
        // 「回答するモデル」は「回答の生成」と「状態」の間（D-7472）。
        for (const [job, model] of [["jobmine", "回答モデル A"], ["jobrunning", "synthetic.answer-model-b"], ["jobother", "—"], ["joblegacy", "—"]] as const) {
          await expect(page.getByTestId(`evaluation-history-row-${job}`).locator("th, td").nth(4)).toHaveText(model);
        }
        // 実行者もプロファイルも分からない古い評価は「—」。
        await expect(page.getByTestId("evaluation-history-row-joblegacy")).toContainText("—");
        // 実行した利用者が削除済みなら、記録の無い評価と分ける（#7684）。
        await expect(page.getByTestId("evaluation-history-row-jobdeleted")).toContainText("（削除済みのユーザー）");
        // 前の「回答の方法」の列と、比べた条件の判定は出さない（#7456）。
        await expect(header.getByRole("columnheader", { name: "回答の方法" })).toHaveCount(0);
        await expect(history).not.toContainText("比較");
      } else {
        // 375px は列を畳み、日時の下にプロファイル・状態・判定をまとめる。
        await expect(page.getByTestId("evaluation-history-row-jobother")).toContainText(
          "プロファイル A · 拡張あり · 回答の生成なし · 完了 · 不合格"
        );
        await expect(page.getByTestId("evaluation-history-row-jobmine")).toContainText("プロファイル A · 回答モデル A · 完了 · 合格");
      }
      await expectNoPageOverflow(page);
      // 区画の順（D-7494）。評価を選ぶ前は、実行状況と結果の表を出さない。
      const headings = page.locator("main").getByRole("heading", { level: 2 });
      await expect(headings).toHaveText(["評価の基準", "評価の条件", "過去の評価"]);
      await expect(page.getByText("まだ評価結果がありません。")).toBeVisible();
      // 条件の欄と同じ入力（検索・回答プロファイル）を選ぶように案内する（#3597）。
      await expect(
        page.getByText("検索・回答プロファイルと Excel を選び、評価を実行してください。")
      ).toBeVisible();

      // 他の利用者の評価を選ぶ: URL が変わり、指標・全体の判定・ケース別の結果を出す。中止は出さない。
      await page.getByTestId("evaluation-history-row-jobother").getByRole("link").click();
      await expect(page).toHaveURL(/\/evaluation\?job=jobother$/);
      const panel = page.getByTestId("evaluation-run-job");
      await expect(panel).toContainText("実行者: 利用者 B");
      // 一覧の「実行日時」と同じ、開始した日時を出す（#7490）。
      const rowText = await page.getByTestId("evaluation-history-row-jobother").getByRole("link").innerText();
      const executedAt = rowText.match(/\d{4}\/\d\d\/\d\d \d\d:\d\d/)?.[0];
      expect(executedAt).toMatch(/:00$/);
      await expect(panel).toContainText(`実行日時 ${executedAt}`);
      await expect(panel).toContainText("検索・回答プロファイル: プロファイル A");
      await expect(panel).toContainText("拡張あり: オン");
      await expect(panel).toContainText("回答の生成: オフ");
      await expect(panel).toContainText("回答するモデル: —");
      await expect(page.getByRole("button", { name: "中止" })).toHaveCount(0);
      const result = page.getByRole("region", { name: "評価結果", exact: true });
      await expect(result.getByText("不合格", { exact: true })).toBeVisible();
      const cases = page.getByTestId("evaluation-case-scroll-region");
      await expect(cases.getByText("2 行目")).toBeVisible();
      await expect(cases.getByText("3 行目")).toBeVisible();
      await expect(page.getByTestId("evaluation-history-row-jobother").getByRole("link")).toHaveAttribute("aria-current", "true");
      await expectNoPageOverflow(page);
      await page.screenshot({ path: testInfo.outputPath(`history-selected-${viewport.name}.png`), fullPage: true });

      // 他の利用者の実行中の評価も中止を出さない。
      await page.getByTestId("evaluation-history-row-jobrunning").getByRole("link").click();
      await expect(page).toHaveURL(/job=jobrunning$/);
      await expect(page.getByTestId("evaluation-run-job")).toContainText("実行中");
      await expect(page.getByTestId("evaluation-run-job")).toContainText("回答するモデル: synthetic.answer-model-b");
      await expect(page.getByRole("button", { name: "中止" })).toHaveCount(0);
      await page.context().close();

      // 2 つ目の context: URL で直接開く（作業状態に job id は無い）。
      const shared = await newPage(browser, testInfo, viewport.width, viewport.height);
      const sharedApi = await mockEvaluationScreen(shared);
      await shared.goto("/evaluation?job=jobmine");
      await expect(shared.getByTestId("evaluation-run-job")).toContainText("完了");
      await expect(
        shared.getByRole("region", { name: "評価結果", exact: true }).getByText("合格", { exact: true })
      ).toBeVisible();
      await expect(shared.getByTestId("evaluation-case-scroll-region").getByText("2 行目")).toBeVisible();
      await expect(shared.getByTestId("evaluation-history-row-jobmine").getByRole("link")).toHaveAttribute("aria-current", "true");
      // 自分の評価の結果は中止でなく、完了なので中止は出ない（実行中だけ）。
      await expect(shared.getByRole("button", { name: "中止" })).toHaveCount(0);

      // 見えない・無い ID: 「見つからない」だけを出し、結果を出さない。
      await shared.goto("/evaluation?job=jobhidden");
      await expect(shared.getByText("評価が見つかりません。")).toBeVisible();
      await expect(shared.getByTestId("evaluation-run-job")).toHaveCount(0);
      await expect(shared.getByTestId("evaluation-case-scroll-region")).toHaveCount(0);
      // ID の形でない値は問い合わせずに「見つからない」にする。
      await shared.goto(`/evaluation?job=${encodeURIComponent("../jobmine")}`);
      await expect(shared.getByText("評価が見つかりません。")).toBeVisible();
      await expect(shared.getByTestId("evaluation-run-job")).toHaveCount(0);
      expect(sharedApi.detailRequests).not.toContain("../jobmine");
      await expectNoPageOverflow(shared);
      await shared.context().close();
    }
  );
}

test("過去の評価の一覧は 100 件ずつページを送れる", async ({ page }) => {
  await mockEvaluationScreen(page);
  const many = Array.from({ length: 130 }, (_, index) =>
    summary({
      job_id: `jobpage${index}`,
      status: "SUCCEEDED",
      passed: true,
      profile: "プロファイル A",
      actor: "利用者 A",
      owned: true,
      created_at: new Date(Date.UTC(2026, 10, 9, 0, 59 - index)).toISOString(),
    })
  );
  const offsets: string[] = [];
  await page.route(isEvaluationJobListUrl, (route) => {
    const url = new URL(route.request().url());
    offsets.push(`${url.searchParams.get("offset")}:${url.searchParams.get("limit")}`);
    return route.fulfill({
      json: envelope(evaluationJobPage(many, Number(url.searchParams.get("offset")), Number(url.searchParams.get("limit")))),
    });
  });
  await page.goto("/evaluation");
  const history = page.getByTestId("evaluation-history");
  await expect(history.getByRole("row")).toHaveCount(101);
  await page.getByTestId("evaluation-history-pagination").getByRole("button", { name: /次/ }).click();
  await expect(history.getByRole("row")).toHaveCount(31);
  expect(offsets).toEqual(["0:100", "100:100"]);
});

test("過去の評価とケース別の結果を列見出しで並べ替える（#7461）", async ({ page, isMobile }) => {
  test.skip(isMobile, "見出しは広い画面だけに出る（狭い画面の選択は feedback.spec）");
  await mockEvaluationScreen(page);
  const requests: URLSearchParams[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (isEvaluationJobListUrl(url)) requests.push(url.searchParams);
  });
  await page.goto("/evaluation?job=jobmine");
  const history = page.getByTestId("evaluation-history");
  const header = (name: string) => history.getByRole("columnheader", { name });
  await expect(header("実行日時")).toHaveAttribute("aria-sort", "descending");
  expect(requests.every((params) => !params.has("sort"))).toBe(true);
  for (const name of ["拡張あり", "回答の生成"]) await expect(header(name).getByRole("button")).toHaveCount(0);
  await header("件数").getByRole("button").click();
  await expect.poll(() => requests.at(-1)?.toString()).toContain("sort=case_count&order=asc");
  await page.reload();
  await expect(header("件数")).toHaveAttribute("aria-sort", "ascending");

  // ケース別の結果は手元の全件を並べる。既定（評価リクエストの順）では、どの見出しにも今の並びを出さない。
  const cases = page.getByTestId("evaluation-case-scroll-region");
  const question = cases.getByRole("columnheader", { name: "質問" });
  await expect(question).toHaveAttribute("aria-sort", "none");
  await question.getByRole("button").click();
  await expect(cases.getByRole("rowheader").first()).toContainText("2 行目");
  await question.getByRole("button").click();
  await expect(cases.getByRole("rowheader").first()).toContainText("3 行目");
});

test("過去の評価を確認してから削除し、表示中の評価を消したら結果を閉じる（D-7494）", async ({ page }) => {
  await mockEvaluationScreen(page);
  const deleted: string[] = [];
  await page.route(isEvaluationJobListUrl, (route) =>
    route.fulfill({
      json: envelope(evaluationJobPage(JOBS.filter((job) => !deleted.includes(job.job_id)).map(summary))),
    })
  );
  let readsAfterDelete = 0;
  await page.route("**/api/evaluation/jobs/jobmine", async (route) => {
    if (route.request().method() !== "DELETE") {
      if (deleted.length) readsAfterDelete += 1;
      return route.fallback();
    }
    deleted.push("jobmine");
    return route.fulfill({ json: envelope({ deleted_source_workbook_id: null }) });
  });
  await page.goto("/evaluation?job=jobmine");
  const history = page.getByTestId("evaluation-history");
  await expect(page.getByTestId("evaluation-run-job")).toContainText("完了");
  await expect(page.locator("main").getByRole("heading", { level: 2 })).toHaveText([
    "評価の基準",
    "評価の条件",
    "過去の評価",
    "実行状況",
    "評価結果",
  ]);
  // 他の利用者の評価には、削除を出さない。
  await expect(page.getByTestId("evaluation-history-actions-jobother")).toHaveCount(0);

  const remove = async (button: string) => {
    await page.getByTestId("evaluation-history-actions-jobmine-trigger").click();
    await page.getByRole("menuitem", { name: "削除" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("この評価だけが使う Excel を削除します。");
    await dialog.getByRole("button", { name: button }).click();
    await expect(dialog).toHaveCount(0);
  };
  await remove("キャンセル");
  expect(deleted).toEqual([]);
  await remove("削除");
  await expect(history.getByRole("row")).toHaveCount(JOBS.length);
  await expect(page).toHaveURL(/\/evaluation$/);
  await expect(page.getByTestId("evaluation-run-job")).toHaveCount(0);
  await expect(page.getByText("評価が見つかりません。")).toHaveCount(0);
  // 消した評価を読みに行かない。
  expect(readsAfterDelete).toBe(0);
});

test("別の評価を見ている間に消した評価は「戻る」で結果を出さず、一緒に消えた Excel は選び直す（D-7494）", async ({ page }) => {
  await mockEvaluationScreen(page);
  let deleted = false;
  await page.route("**/api/evaluation/jobs/jobmine", (route) => {
    if (route.request().method() === "DELETE") {
      deleted = true;
      return route.fulfill({ json: envelope({ deleted_source_workbook_id: "book-1" }) });
    }
    if (deleted) return route.fulfill({ status: 404, json: { data: null, error_messages: ["品質評価が見つかりません。"] } });
    return route.fallback();
  });
  const imports = await mockEvaluationImport(page, () =>
    evaluationImportResult({ source_workbook_id: deleted ? "book-2" : "book-1" })
  );
  await page.goto("/evaluation?job=jobmine");
  await chooseEvaluationProfile(page);
  await uploadEvaluationExcel(page);
  await expect(page.getByTestId("evaluation-import-ready")).toBeVisible();
  await expect(page.getByTestId("evaluation-run-job")).toContainText("完了");
  await page.getByTestId("evaluation-history-row-jobother").getByRole("link").click();
  await expect(page.getByTestId("evaluation-run-job")).toContainText("利用者 B");

  const remove = async () => {
    await page.getByTestId("evaluation-history-actions-jobmine-trigger").click();
    await page.getByRole("menuitem", { name: "削除" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "削除" }).click();
  };
  // 選んだファイルが手元にあれば、検証し直して新しい Excel で評価できる。
  await remove();
  await expect.poll(() => imports.requests.length).toBe(2);
  await expect(page.getByTestId("evaluation-import-ready")).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/job=jobmine$/);
  await expect(page.getByText("評価が見つかりません。")).toBeVisible();
  await expect(page.getByTestId("evaluation-run-job")).toHaveCount(0);
  await expect(page.getByTestId("evaluation-case-scroll-region")).toHaveCount(0);

  // 再読込の後はファイルが無いので、検証の結果を外して選び直してもらう。
  deleted = false;
  await page.unroute("**/api/evaluation/jobs/jobmine");
  await page.route("**/api/evaluation/jobs/jobmine", (route) =>
    route.request().method() === "DELETE"
      ? route.fulfill({ json: envelope({ deleted_source_workbook_id: "book-2" }) })
      : route.fallback()
  );
  await page.goto("/evaluation?job=jobother");
  await expect(page.getByTestId("evaluation-import-ready")).toBeVisible();
  await remove();
  await expect(page.getByText("評価と一緒に Excel を削除しました。もう一度アップロードしてください。")).toBeVisible();
  await expect(page.getByTestId("evaluation-import-ready")).toHaveCount(0);
});

test("初めて開いたときは何も選ばず、別の画面から戻ると同じタブで見ていた評価を出し、消えていれば外す（D-7494）", async ({ page, isMobile }) => {
  test.skip(isMobile, "選択の持ち方は幅で変わらない");
  await mockEvaluationScreen(page);
  let deleted = false;
  await page.route("**/api/evaluation/jobs/jobmine", (route) =>
    deleted
      ? route.fulfill({ status: 404, json: { data: null, error_messages: ["品質評価が見つかりません。"] } })
      : route.fallback()
  );
  const leaveAndReturn = async () => {
    for (const [name, url] of [["RAG 検索", /\/search/], ["品質評価", /\/evaluation$/]] as const) {
      await page.getByRole("navigation").getByRole("link", { name, exact: true }).click();
      await expect(page).toHaveURL(url);
    }
  };
  await page.goto("/evaluation");
  const empty = page.getByText("まだ評価結果がありません。");
  await expect(empty).toBeVisible();

  await page.getByTestId("evaluation-history-row-jobmine").getByRole("link").click();
  await expect(page.getByTestId("evaluation-run-job")).toContainText("完了");
  await leaveAndReturn();
  await expect(page.getByTestId("evaluation-run-job")).toContainText("完了");

  await page.getByRole("navigation").getByRole("link", { name: "RAG 検索", exact: true }).click();
  await expect(page).toHaveURL(/\/search/);
  deleted = true;
  await page.reload();
  await page.getByRole("navigation").getByRole("link", { name: "品質評価", exact: true }).click();
  await expect(empty).toBeVisible();
  await expect(page.getByText("評価が見つかりません。")).toHaveCount(0);
  await expect(page.getByTestId("evaluation-run-job")).toHaveCount(0);
});

test("削除の応答を待つ間に開いた評価は閉じず、別の画面へ移っても引き戻さない（D-7494）", async ({ page, isMobile }) => {
  test.skip(isMobile, "選択の持ち方は幅で変わらない");
  await mockEvaluationScreen(page);
  let release = () => {};
  await page.route("**/api/evaluation/jobs/jobmine", async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    await new Promise<void>((resolve) => { release = resolve; });
    return route.fulfill({ json: envelope({ deleted_source_workbook_id: null }) });
  });
  const startDelete = async () => {
    await page.goto("/evaluation?job=jobmine");
    await expect(page.getByTestId("evaluation-run-job")).toContainText("完了");
    await page.getByTestId("evaluation-history-actions-jobmine-trigger").click();
    await page.getByRole("menuitem", { name: "削除" }).click();
    const sent = page.waitForRequest((request) => request.method() === "DELETE");
    await page.getByRole("alertdialog").getByRole("button", { name: "削除" }).click();
    await sent;
  };
  await startDelete();
  const other = page.getByTestId("evaluation-history-row-jobother").getByRole("link");
  await other.click();
  await expect(other).toHaveAttribute("aria-current", "true");
  release();
  await expect(page.getByText("評価を削除しました")).toBeVisible();
  await expect(page).toHaveURL(/job=jobother$/);
  await expect(page.getByTestId("evaluation-run-job")).toContainText("利用者 B");

  await startDelete();
  await page.getByRole("navigation").getByRole("link", { name: "RAG 検索", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "RAG 検索" })).toBeVisible();
  release();
  await expect(page.getByText("評価を削除しました")).toBeVisible();
  await expect(page).toHaveURL(/\/search/);
});

test("削除の応答の前に画面を離れたら、一緒に消した Excel を検証し直さない（D-7494・#7499）", async ({ page, isMobile }) => {
  test.skip(isMobile, "選択の持ち方は幅で変わらない");
  await mockEvaluationScreen(page);
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/evaluation/jobs/jobmine", async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    await held;
    return route.fulfill({ json: envelope({ deleted_source_workbook_id: "book-1" }) });
  });
  const imports = await mockEvaluationImport(page, () => evaluationImportResult({ source_workbook_id: "book-1" }));
  await page.goto("/evaluation?job=jobmine");
  await chooseEvaluationProfile(page);
  await uploadEvaluationExcel(page);
  await expect(page.getByTestId("evaluation-import-ready")).toBeVisible();
  await page.getByTestId("evaluation-history-actions-jobmine-trigger").click();
  await page.getByRole("menuitem", { name: "削除" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "削除" }).click();
  await page.getByRole("navigation").getByRole("link", { name: "RAG 検索", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "RAG 検索" })).toBeVisible();
  const deleted = page.waitForResponse((response) => response.request().method() === "DELETE");
  release();
  await deleted;
  await expect(page.getByText("評価を削除しました")).toBeVisible();
  // 送るなら通知と同時なので、画面に出た後の要求の数で確かめる。
  expect(imports.requests).toHaveLength(1);
});

test("始まる前に別の画面へ移っても引き戻さず、戻ると始めた評価を出す（D-7494・#7499）", async ({ page, isMobile }) => {
  test.skip(isMobile, "選択の持ち方は幅で変わらない");
  await mockEvaluationScreen(page);
  await page.goto("/evaluation");
  await prepareEvaluationRun(page);
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/evaluation/jobs/run", async (route) => {
    await held;
    return route.fulfill({ json: envelope(detail(JOBS.find((job) => job.job_id === "jobmine")!)) });
  });
  const started = page.waitForRequest("**/api/evaluation/jobs/run");
  await page.getByRole("button", { name: "評価を開始", exact: true }).click();
  await started;
  const navigation = page.getByRole("navigation");
  await navigation.getByRole("link", { name: "RAG 検索", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "RAG 検索" })).toBeVisible();
  release();
  await expect(page.getByText("評価を開始しました")).toBeVisible();
  await expect(page).toHaveURL(/\/search/);
  await navigation.getByRole("link", { name: "品質評価", exact: true }).click();
  await expect(page.getByTestId("evaluation-run-job")).toContainText("完了");
  await expect(page).toHaveURL(/\/evaluation$/);
});

test("過去の評価の実行日時は、同じ行のほかの列と文字の大きさと縦の中心がそろう", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockEvaluationScreen(page);
  await page.goto("/evaluation");
  const row = page.getByTestId("evaluation-history-row-jobmine");
  await expect(row).toBeVisible();
  const offset = await measureRowTitleOffset(row);
  expect(offset.fontSize).toBe(0);
  expect(offset.center).toBeLessThanOrEqual(1);
});
