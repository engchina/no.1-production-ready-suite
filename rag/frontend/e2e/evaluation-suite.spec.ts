import { expect, type Locator, type Page, test } from "./fixtures/test";

import { measureShellHiddenOverflow } from "../../../platform/packages/ui/e2e/layout-checks";
import {
  expectEvaluationCard,
  chooseEvaluationProfile,
  mockEvaluationProfiles,
  evaluationImportResult,
  mockEvaluationImport,
  mockEvaluationJobList,
  mockEvaluationJobs,
  prepareEvaluationRun,
  uploadEvaluationExcel,
} from "./_evaluation-jobs";
import { expectInfoChipsFit, expectNoPageOverflow, LONG_CHIP_EN, LONG_CHIP_JA, mockDatabaseReady, mockLocalAuth } from "./_helpers";

test.beforeEach(async ({ page }) => {
  await mockDatabaseReady(page);
  await mockLocalAuth(page);
  await mockKnowledgeBases(page);
  await mockEvaluationProfiles(page);
  await mockEvaluationSuiteSettings(page, "standard");
  await mockEvaluationJobList(page);
});

test("検索・回答プロファイルは説明と件数を見て、説明の文字で絞り込んで選べる（#7501）", { tag: "@responsive" }, async ({ page }) => {
  const profile = (id: string, name: string, description: string | null, count: number) => ({
    id, name, description, status: "ACTIVE", knowledge_base_count: count,
    created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z", archived_at: null,
  });
  const items = [
    profile("synthetic-b", "合成プロファイル B", "手順書を調べる", 2),
    profile("synthetic-a", "合成プロファイル A", null, 1),
    profile("synthetic-default", "DEFAULT", null, 3),
  ];
  await page.route("**/api/search-answer-profiles**", (route) =>
    route.fulfill({ json: { data: { items, offset: 0, limit: 100, total: items.length, has_next: false }, error_messages: [], warning_messages: [] } })
  );
  await page.goto("/evaluation");
  const field = page.locator("#evaluation-profile");
  await field.click();
  const options = page.getByRole("listbox").getByRole("option");
  await expect(options).toHaveText([/DEFAULT/, /合成プロファイル A/, /合成プロファイル B/]);
  await expect(options.nth(2)).toContainText("手順書を調べる");
  await expect(options.nth(2)).toContainText("2 件");
  await page.getByRole("dialog").getByRole("combobox").fill("手順書");
  await expect(options).toHaveCount(1);
  await options.click();
  await expect(field).toContainText("合成プロファイル B");
  await expectNoPageOverflow(page);
});

test("候補の後続ページの失敗から再試行し、末尾を選べる", { tag: "@responsive" }, async ({ page }, info) => {
  test.setTimeout(60_000);
  const items = Array.from({ length: 52 }, (_, index) => ({
    id: `synthetic-profile-${index}`, name: `合成プロファイル ${String(index + 1).padStart(3, "0")}`,
    description: "", status: "ACTIVE", knowledge_base_count: 1,
    created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z", archived_at: null,
  }));
  let failing = true;
  const offsets: number[] = [];
  await page.route("**/api/search-answer-profiles**", route => {
    const url = new URL(route.request().url());
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? 100);
    offsets.push(offset);
    if (failing && offset > 0) return route.fulfill({ status: 500, json: { data: null, error_messages: ["合成の後続ページの失敗"] } });
    return route.fulfill({ json: { data: { items: items.slice(offset, offset + limit), offset, limit, total: items.length, has_next: offset + limit < items.length }, error_messages: [], warning_messages: [] } });
  });
  await page.goto("/evaluation");
  const failure = page.getByTestId("evaluation-profiles-load-failed");
  await expect(failure).toBeVisible({ timeout: 15_000 });
  failing = false;
  await failure.getByRole("button", { name: "再試行", exact: true }).click();
  await page.locator("#evaluation-profile").click();
  await page.getByRole("listbox").getByRole("option", { name: /合成プロファイル 052/ }).click();
  expect(offsets).toContain(50);
  await expect(page.locator("#evaluation-profile")).toContainText("合成プロファイル 052");
  await page.screenshot({ path: info.outputPath("all-profile-choices.png"), fullPage: true });
  failing = true;
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect(failure).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("#evaluation-profile")).toContainText("合成プロファイル 052");
  failing = false;
  await failure.getByRole("button", { name: "再試行", exact: true }).click();
  await expect(failure).toHaveCount(0);
  await expectNoPageOverflow(page);
});

for (const theme of ["light", "dark"] as const) {
  test(`評価結果と読み込み中を共有カードへ収める (${theme})`, { tag: "@responsive" }, async ({ page }, info) => {
    await page.addInitScript((value) => {
      localStorage.setItem("production-ready-suite.ui", JSON.stringify({ state: { theme: value }, version: 0 }));
    }, theme);
    const jobs = await mockEvaluationJobs(page, { runResult: () => evaluationMetrics("standard") });
    await page.goto("/evaluation");
    await prepareEvaluationRun(page);
    await page.getByRole("button", { name: "評価を開始", exact: true }).click();
    const loading = page.getByTestId("evaluation-result-loading");
    await expectEvaluationCard(page, loading);
    await loading.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`result-loading-${theme}.png`) });
    jobs.complete();
    const result = page.getByTestId("evaluation-result-card");
    await expectEvaluationCard(page, result);
    await expect(result.getByRole("heading", { name: "評価結果", exact: true })).toBeVisible();
    await expect(result.getByTestId("evaluation-case-scroll-region")).toHaveCount(1);
    await expectNoPageOverflow(page);
    const notices = page.getByRole("region", { name: "通知", exact: true }).getByRole("button", { name: "閉じる", exact: true });
    while (await notices.count()) await notices.first().click();
    await result.getByRole("heading", { name: "評価結果", exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`result-card-${theme}.png`) });
  });
}

for (const viewport of [
  { name: "desktop", width: 1280, height: 760 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(
    `評価ページは評価の基準を表示だけし、プロファイルと評価リクエストの Excel を必須にする (${viewport.name})`,
    { tag: "@responsive" },
    async ({ page }, testInfo) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });

      await page.goto("/evaluation");

      await expect(page.getByRole("heading", { name: "品質評価", level: 1 })).toBeVisible();
      // 評価の入力は Excel だけで、画面にタブは無い（#7476）。
      await expect(page.getByRole("tab")).toHaveCount(0);
      // 評価の基準は表示だけ（#2065）。選択欄・ラベルは無く、設定の既定と閾値と設定へのリンクを出す。
      const suite = page.getByTestId("evaluation-suite");
      await expect(suite.getByRole("combobox")).toHaveCount(0);
      await expect(suite.getByTestId("evaluation-suite-current")).toHaveText("設定の既定: 標準");
      const preview = page.getByTestId("evaluation-suite-thresholds");
      await expect(preview.getByText("必要な根拠の取得率")).toBeVisible();
      await expect(preview.getByText("90%").first()).toBeVisible();
      await expect(preview.getByText("回答の正確性")).toBeVisible();
      await expect(page.getByRole("link", { name: "設定で既定の基準を変更" })).toHaveAttribute(
        "href",
        "/settings/evaluation"
      );
      // ナレッジベースと評価リクエストの Excel は必須（部品の「必須」のタグ）。
      const conditions = page.getByRole("form", { name: "評価の条件" });
      await expect(conditions.getByText("必須", { exact: true })).toHaveCount(2);
      await expect(page.getByRole("button", { name: "テンプレートをダウンロード" })).toBeVisible();
      // 「拡張あり」（既定はオフ）と「LLM で回答を生成する」（既定はオン）のスイッチを持ち、前の「回答の方法」とプロファイルの比較は持たない（#7456）。
      await expect(conditions.getByRole("radiogroup")).toHaveCount(0);
      await expect(conditions.getByRole("switch")).toHaveCount(2);
      await expect(conditions.getByRole("switch", { name: "拡張あり" })).toHaveAttribute("aria-checked", "false");
      await expect(conditions.getByRole("switch", { name: "LLM で回答を生成する" })).toHaveAttribute("aria-checked", "true");
      await expect(conditions).not.toContainText("比較");
      // 詳細な 5 列の記入ルールは Disclosure で開閉でき、デスクトップでは基準カードがコンパクトに収まる（#6114）。
      const guide = page.getByTestId("evaluation-request-guide");
      await expect(guide).toHaveAttribute("data-state", "closed");
      await guide.locator("summary").click();
      await expect(guide).toHaveAttribute("data-state", "open");
      await expect(guide).toContainText("期待する回答の要点には、結論・数値・手順を書きます");
      if (viewport.name === "desktop") {
        const suiteBox = await suite.boundingBox();
        expect(suiteBox && suiteBox.height).toBeLessThan(120);
      }
      await conditions.screenshot({ path: testInfo.outputPath("evaluation-guidance.png") });
      // 評価が 1 件も無いときの空の案内は 1 つだけ（D-7494）。
      await expect(page.getByText("閲覧できる評価はまだありません。")).toBeVisible();
      await expect(page.getByText("まだ評価結果がありません。")).toHaveCount(0);
      await expect(page.getByRole("main")).not.toContainText("ナレッジベースを選び");
      // JSON の入力・設定比較・サンプルは無い。
      await expect(page.getByLabel("Golden set JSON")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "比較実行" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "サンプルを読み込む" })).toHaveCount(0);
      await expectNoPageOverflow(page);

      // 未選択のまま実行すると、ナレッジベースの欄の直下に出してフォーカスを移す。
      const run = page.getByRole("button", { name: "評価を開始" });
      await expect(run).toBeEnabled();
      await run.click();
      const knowledgeBase = page.getByTestId("evaluation-profile");
      await expect(knowledgeBase.getByRole("alert")).toHaveText("評価する検索・回答プロファイルを 1 つ選んでください。");
      await expect(page.locator("#evaluation-profile")).toBeFocused();

      // ナレッジベースを選ぶとエラーは消え、次は Excel の欄に出す。
      await chooseEvaluationProfile(page);
      await expect(knowledgeBase.getByRole("alert")).toHaveCount(0);
      await run.click();
      const dropzone = page.getByTestId("evaluation-request-input");
      await expect(dropzone).toHaveAccessibleDescription(/評価リクエストの Excel をアップロードしてください。/);
      await expect(dropzone).toHaveAttribute("aria-invalid", "true");
      await expect(dropzone).toBeFocused();
      await expectNoPageOverflow(page);
    }
  );

  test(
    `Excel の警告は表で出し、評価は実行できる (${viewport.name})`,
    { tag: "@responsive" },
    async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const jobs = await mockEvaluationJobs(page, { autoComplete: true });
      await mockEvaluationImport(page, () =>
        evaluationImportResult({
          warning_count: 2,
          warnings: [
            {
              row: 2,
              column: "期待する根拠",
              message: "1 行目: 「料金表.xlsx」は表計算の文書で、ページがありません。「シート: 名前 | 行: 10-12」か「抜粋:」で指定してください。",
            },
            {
              row: 2,
              column: "期待する根拠",
              message: "2 行目: 「手順書.pdf」という名前の文書が 2 件あります。どれか 1 つが引用されれば一致とみなします。",
            },
          ],
        })
      );

      await page.goto("/evaluation");
      await chooseEvaluationProfile(page);
      await uploadEvaluationExcel(page);

      const ready = page.getByTestId("evaluation-import-ready");
      await expect(ready).toContainText("cases.xlsx: 2 件のケースを評価できます。");
      const warnings = page.getByTestId("evaluation-import-warnings");
      await expect(warnings).toContainText("cases.xlsx に 2 件の警告があります。");
      await expect(warnings).toContainText("評価は実行できますが");
      const table = warnings.getByRole("table", { name: "ファイルの警告。スクロールできます。" });
      await expect(table.getByRole("row", { name: /2 行目・期待する根拠/ })).toHaveCount(2);
      await expect(table).toContainText("表計算の文書で、ページがありません");
      await expectNoPageOverflow(page);

      await page.getByRole("button", { name: "評価を開始" }).click();
      await expect.poll(() => jobs.runPayloads.length).toBe(1);
    }
  );

  test(
    `Excel の誤りは行・列・内容の表で出し、評価を実行しない (${viewport.name})`,
    { tag: "@responsive" },
    async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const jobs = await mockEvaluationJobs(page, { autoComplete: true });
      await mockEvaluationImport(page, () =>
        evaluationImportResult({
          cases: [],
          rows: [],
          error_count: 3,
          errors: [
            { row: null, column: null, message: "評価のケースは 200 行までです。" },
            { row: 3, column: "期待する根拠", message: "1 行目: 「無い規程.pdf」は選んだナレッジベースの文書にありません。" },
            { row: 4, column: "質問", message: "質問を入力してください。" },
          ],
        })
      );

      await page.goto("/evaluation");
      await chooseEvaluationProfile(page);
      await uploadEvaluationExcel(page);

      const errors = page.getByTestId("evaluation-import-errors");
      await expect(errors).toContainText("cases.xlsx に 3 件の誤りがあります。");
      const table = errors.getByRole("table", { name: "ファイルの誤り。スクロールできます。" });
      await expect(table.getByRole("row", { name: /3 行目・期待する根拠/ })).toContainText("無い規程.pdf");
      await expect(table.getByRole("row", { name: /4 行目・質問/ })).toContainText("質問を入力してください。");
      await expect(table.getByRole("row", { name: /ファイル全体/ })).toBeVisible();

      await page.getByRole("button", { name: "評価を開始" }).click();
      await expect(page.getByTestId("evaluation-request-input")).toHaveAccessibleDescription(
        /Excel の誤りを直して、もう一度アップロードしてください。/
      );
      expect(jobs.runPayloads).toHaveLength(0);
      await expectNoPageOverflow(page);
    }
  );
}

for (const viewport of [
  { name: "desktop 1280", width: 1280, height: 760, maxChipRows: 2 },
  { name: "desktop 1920", width: 1920, height: 1080, maxChipRows: 1 },
  { name: "mobile 375", width: 375, height: 812, maxChipRows: null },
]) {
  test(`評価の基準は評価の条件の上に全幅で置き、閾値は横に並べる (#3295, ${viewport.name})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/evaluation");

    const suite = page.getByTestId("evaluation-suite");
    const conditions = page.getByTestId("evaluation-conditions");
    await expect(suite.getByTestId("evaluation-suite-current")).toBeVisible();
    await expect(conditions.getByRole("form", { name: "評価の条件" })).toBeVisible();

    // DOM の順（読み上げ・Tab の順）でも、基準が条件の前。
    const suiteFirst = await suite.evaluate((node) => {
      const other = document.querySelector('[data-testid="evaluation-conditions"]');
      return Boolean(other && node.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    expect(suiteFirst).toBe(true);

    // 見た目の順も、基準の下端が条件の上端より上。どちらも同じ左端と幅（全幅）。
    const suiteBox = await suite.boundingBox();
    const conditionsBox = await conditions.boundingBox();
    expect(suiteBox).not.toBeNull();
    expect(conditionsBox).not.toBeNull();
    expect(suiteBox!.y + suiteBox!.height).toBeLessThanOrEqual(conditionsBox!.y);
    expect(Math.abs(suiteBox!.x - conditionsBox!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(suiteBox!.width - conditionsBox!.width)).toBeLessThanOrEqual(1);

    await page.screenshot({ path: testInfo.outputPath("evaluation-layout.png"), fullPage: true });

    // 全幅の desktop では、閾値の chip は横に並べて折り返す（1 行に 1 つずつ縦に積まない。375px は幅の分だけ折り返す）。
    const chipTops = await page
      .getByTestId("evaluation-suite-thresholds")
      .locator("li")
      .evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().top)));
    expect(chipTops).toHaveLength(3);
    if (viewport.maxChipRows !== null) {
      expect(new Set(chipTops).size).toBeLessThanOrEqual(viewport.maxChipRows);
    }

    await expectNoPageOverflow(page);
  });
}

test("評価するプロファイルの候補を読み取れないときは、候補なしと見せず欄の位置に失敗と再試行を出す (#4222)", { tag: "@responsive" }, async ({ page }, testInfo) => {
  let profilesFail = true;
  // 後の route が優先する（beforeEach の成功の応答を上書きする）。
  await page.route("**/api/search-answer-profiles**", async (route) => {
    if (!profilesFail) return route.fallback();
    await route.fulfill({
      status: 500,
      json: {
        data: null,
        error_messages: ["検索・回答プロファイルを読み取れませんでした。"],
        warning_messages: [],
        error_code: "database_read_failed",
      },
    });
  });
  await page.goto("/evaluation");

  const failure = page.getByTestId("evaluation-profiles-load-failed");
  await expect(failure).toBeVisible({ timeout: 15_000 });
  // 見出しは欄ごとの文。backend の文は畳んだ「詳細」に入れる（#4817）。
  await expect(failure.getByRole("alert")).toHaveText("検索・回答プロファイルを読み込めませんでした。");
  await expect(failure.getByText("検索・回答プロファイルを読み取れませんでした。")).toBeHidden();
  await expect(page.locator("#evaluation-profile")).toHaveCount(0);
  await expectNoPageOverflow(page);
  await page.getByTestId("evaluation-conditions").scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath(`evaluation-profiles-load-failed-${testInfo.project.name}.png`) });

  profilesFail = false;
  await failure.getByRole("button", { name: "再試行" }).click();
  await expect(failure).toHaveCount(0);
  await expect(page.locator("#evaluation-profile")).toBeVisible();
});

test("テンプレートをダウンロードでき、選んだナレッジベースの文書の一覧を求める", async ({ page }) => {
  const urls: string[] = [];
  await page.route("**/api/evaluation/cases/template**", (route) => {
    urls.push(route.request().url());
    return route.fulfill({
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": 'attachment; filename="evaluation_request_template.xlsx"',
      },
      body: "xlsx",
    });
  });

  await page.goto("/evaluation");
  await expect(page.getByText(/先に検索・回答プロファイルを選ぶと、テンプレートに参照する文書の一覧/)).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "テンプレートをダウンロード" }).click();

  expect((await download).suggestedFilename()).toBe("evaluation_request_template.xlsx");
  await expect(page.getByText("テンプレートをダウンロードしました。")).toBeVisible();
  expect(new URL(urls[0] ?? "").searchParams.getAll("knowledge_base_ids")).toEqual([]);

  // ナレッジベースを選ぶと、その文書（ファイル名・文書 ID）を「文書一覧」のシートに入れるよう求める（#2086）。
  await chooseEvaluationProfile(page);
  const second = page.waitForEvent("download");
  await page.getByRole("button", { name: "テンプレートをダウンロード" }).click();
  await second;
  expect(new URL(urls[1] ?? "").searchParams.getAll("search_answer_profile_id")).toEqual(["profile-base"]);
});

test("Excel の形式でないファイルは検証に送らず欄の直下に出す (D-7500)", async ({ page }) => {
  const imports = await mockEvaluationImport(page);
  await page.goto("/evaluation");
  await chooseEvaluationProfile(page);

  await uploadEvaluationExcel(page, "cases.csv");

  await expect(page.getByTestId("evaluation-request-input")).toHaveAccessibleDescription(
    /Excel（.xlsx）のファイルを選んでください。/
  );
  expect(imports.requests).toHaveLength(0);

  // 受け付けないファイルに選び直したら、前の Excel では評価を始めない。
  await uploadEvaluationExcel(page, "cases.xlsx");
  await expect(page.getByTestId("evaluation-request")).toContainText("cases.xlsx を選択中");
  await uploadEvaluationExcel(page, "cases.csv");
  await expect(page.getByTestId("evaluation-request")).not.toContainText("cases.xlsx");
});

test("プロファイルより先に Excel を選ぶと、選んだ時点で検証し、変えたら検証し直す", async ({ page }) => {
  const imports = await mockEvaluationImport(page);
  await page.route("**/api/knowledge-bases**", async (route) => {
    await route.fulfill({ json: knowledgeBasesEnvelope(["社内規程", "人事規程"]) });
  });
  await page.goto("/evaluation");

  await uploadEvaluationExcel(page);
  await expect(page.getByText("検索・回答プロファイルを選ぶと、参照する文書で Excel", { exact: false })).toBeVisible();
  expect(imports.requests).toHaveLength(0);

  await chooseEvaluationProfile(page);
  await expect(page.getByTestId("evaluation-import-ready")).toContainText("cases.xlsx: 2 件のケースを評価できます。");
  expect(imports.requests).toEqual([["profile-base"]]);

  // 期待する根拠のファイル名は KB で照合するので、KB を変えたら同じファイルで検証し直す。
  await chooseEvaluationProfile(page, /プロファイル B/);
  await expect.poll(() => imports.requests.length).toBe(2);
  expect(imports.requests[1]).toEqual(["profile-1"]);
});

for (const viewport of [
  { name: "desktop", width: 1280, height: 760 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(
    `検証した Excel は件数とプレビューを出し、評価の job は進捗・今の行・経過時間を出す (${viewport.name})`,
    { tag: "@responsive" },
    async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const jobs = await mockEvaluationJobs(page, {
        runResult: () => evaluationMetrics("standard"),
      });

      await page.goto("/evaluation");
      await prepareEvaluationRun(page);

      const ready = page.getByTestId("evaluation-import-ready");
      await expect(ready).toContainText("cases.xlsx: 2 件のケースを評価できます。");
      await expect(ready).toContainText("期待する回答の要点あり 1 件・なし 1 件（回答の正確性は未評価）");
      const preview = page.getByTestId("evaluation-import-preview");
      await expect(preview.getByRole("row", { name: /経費精算の締め日/ })).toContainText("経費精算規程.pdf | p.3");
      await expect(preview.getByRole("row", { name: /社員食堂/ })).toContainText("必要な根拠の取得率は未評価");
      await expectNoPageOverflow(page);

      // 設定は RAG 検索と同じ並び（拡張あり → LLM で回答を生成する → 回答するモデル。#7469）。
      const options = page.getByTestId("evaluation-options");
      await expect(options).toHaveText(/拡張あり.*LLM で回答を生成する/s);
      await expect(options.getByRole("switch", { name: "LLM で回答を生成する" })).toBeChecked();
      await page.getByRole("switch", { name: "拡張あり" }).click();
      await page.getByRole("button", { name: "評価を開始" }).click();
      // 評価の基準は設定の既定（suite を送らない）、検索の対象は選んだ KB、ケースは検証の結果。
      await expect.poll(() => jobs.runPayloads.length).toBe(1);
      // 「拡張あり」はオンのときだけ送り、実行状況に出す（#7456）。
      expect(jobs.runPayloads[0]).toEqual({
        cases: evaluationImportResult().cases,
        search_answer_profile_id: "profile-base",
        expanded: true,
      });
      await expect(page.getByTestId("evaluation-run-job")).toContainText("拡張あり: オン");
      await expect(page.getByTestId("evaluation-run-job")).toContainText("回答の生成: オン");

      // 実行状況（#390）: 状態・件数・今の行・経過時間（placement="job"）と中止。
      const panel = page.getByTestId("evaluation-run-job");
      await expect(panel.locator("[data-status-variant]")).toHaveText("実行中");
      await expect(page.getByTestId("evaluation-run-job-count")).toHaveText("0 / 2 件（0%）");
      await expect(page.getByTestId("evaluation-run-job-current-case")).toHaveText("実行中のケース: 2 行目");
      const timing = page.getByTestId("evaluation-run-job-timing");
      await expect(timing).toHaveAttribute("data-processing-placement", "job");
      await expect(timing.getByRole("timer")).toHaveAccessibleName(/経過時間 \d{2}:\d{2}/);
      await expect(panel.getByRole("button", { name: "中止" })).toBeVisible();
      // 実行中は同じ評価を重ねて投入しない。
      await expect(page.getByRole("button", { name: "評価を開始" })).toBeDisabled();
      await expect(page.getByTestId("evaluation-result-loading")).toBeVisible();
      await expectNoPageOverflow(page);

      jobs.complete();
      await expect(page.getByText("評価の基準: 標準")).toBeVisible();
      await expect(panel.locator("[data-status-variant]")).toHaveText("完了");
      await expect(page.getByTestId("evaluation-run-job-count")).toHaveText("2 / 2 件（100%）");
      await expect(timing.getByRole("timer")).toHaveAccessibleName(/処理時間 \d{2}:\d{2}/);
      await expect(panel.getByRole("button", { name: "中止" })).toHaveCount(0);
      await expect(page.getByTestId("evaluation-result-loading")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "評価を開始" })).toBeEnabled();

      // 結果の表は Excel の行と質問、期待する根拠の照合の結果（見つかった / 見つからない）を出す。
      const table = page.getByTestId("evaluation-case-scroll-region");
      const first = table.getByRole("row", { name: /経費精算の締め日/ });
      await expect(first.getByTestId("evaluation-case-question")).toContainText("2 行目");
      const evidence = first.getByTestId("evaluation-case-evidence");
      await expect(evidence).toContainText("1 / 2 件");
      await expect(evidence.getByRole("listitem").filter({ hasText: "経費精算規程.pdf | p.3" })).toContainText(
        "見つかった"
      );
      await expect(evidence.getByRole("listitem").filter({ hasText: "出張旅費規程.docx" })).toContainText(
        "見つからない"
      );
      // 応答の判断の列は無い（保留・確認の期待は期待する回答の要点に書き、回答の正確性で採点する。#5068）。
      await expect(table.getByRole("columnheader", {name:/応答の判断/})).toHaveCount(0);
      await expectNoPageOverflow(page);
    }
  );

  test(`失敗したケースは理由と時間切れになった工程を表に出す (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockEvaluationJobs(page, {
      runResult: () => evaluationMetricsWithTimedOutCase(),
      autoComplete: true,
    });

    await page.goto("/evaluation");
    await prepareEvaluationRun(page);
    await page.getByRole("button", { name: "評価を開始" }).click();

    const error = page.getByTestId("evaluation-case-error");
    await expect(page.getByTestId("evaluation-case-question").first()).toContainText("2 行目");
    await expect(error).toContainText("エラー");
    await expect(error).toContainText("工程: 質問の条件を整理して回答を作る");
    await expect(error).toContainText(
      "評価ケースの処理が上限の 10 分以内に終わりませんでした（時間切れになった工程: 質問の理解から回答の作成まで）。"
    );
    await expectNoPageOverflow(page);
  });
}

for (const viewport of [
  { name: "1280px", width: 1280, height: 800 },
  { name: "1920px", width: 1920, height: 1080 },
  { name: "375px", width: 375, height: 812 },
]) {
  test(`実行中の評価を最下部までスクロールしても、本文の下端と下の余白が画面の中に見える (${viewport.name})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockEvaluationJobs(page, { runResult: () => evaluationMetrics("standard") });

    await page.goto("/evaluation");
    await prepareEvaluationRun(page);
    await page.getByRole("button", { name: "評価を開始" }).click();
    await expect(page.getByTestId("evaluation-run-job-timing")).toBeVisible();
    await expect(page.getByTestId("evaluation-result-loading")).toBeVisible();

    // 実行状況の読み上げ専用の文（sr-only = absolute）が main の外を包含ブロックにすると、AppShell の外枠
    // （overflow: hidden）が隠れてスクロールでき、見える位置へ移す操作で外枠ごとずれて本文の下端が切れた。
    expect(await measureShellHiddenOverflow(page)).toEqual({ vertical: 0, horizontal: 0 });

    const main = page.locator("main#pr-main");
    const measure = () =>
      main.evaluate((element) => {
        element.scrollTo({ top: element.scrollHeight });
        // 支援技術・ページ内検索と同じく、読み上げ専用の文を見える位置へ移す。外枠は動かない。
        for (const live of Array.from(element.querySelectorAll(".sr-only"))) live.scrollIntoView({ block: "nearest" });
        element.scrollTo({ top: element.scrollHeight });
        const body = element.querySelector<HTMLElement>("[data-testid=evaluation-result-loading]")!.parentElement!;
        const last = body.lastElementChild!.getBoundingClientRect();
        const mainRect = element.getBoundingClientRect();
        return {
          shellScrollTop: element.parentElement!.scrollTop,
          mainBottomToViewport: Math.round(window.innerHeight - mainRect.bottom),
          bottomGap: Math.round(mainRect.bottom - last.bottom),
          bodyPaddingBottom: Math.round(Number.parseFloat(getComputedStyle(body).paddingBottom)),
        };
      });
    const result = await measure();
    expect(result.shellScrollTop).toBe(0);
    expect(result.mainBottomToViewport).toBe(0);
    // 最後の Skeleton の下に PageBody の下の余白（1.5rem）が残る。
    expect(Math.abs(result.bottomGap - result.bodyPaddingBottom)).toBeLessThanOrEqual(1);
    await expectNoPageOverflow(page);
  });
}

test("回答を生成しない評価は、モデルを選ばず検索だけを測る（#7469）", { tag: "@responsive" }, async ({ page }) => {
  const jobs = await mockEvaluationJobs(page, {
    runResult: () => ({ ...evaluationMetrics("standard"), answer_correctness: null }),
  });
  await page.route("**/api/search/models*", (route) =>
    route.fulfill({ json: { data: { models: [], default_model_name: "モデル C" }, error_messages: [], warning_messages: [] } })
  );
  await page.goto("/evaluation");
  await prepareEvaluationRun(page);
  // 準備の mock（候補なし）を上書きして読み直す。検証した Excel は残る。
  await page.route("**/api/evaluation/models", (route) =>
    route.fulfill({ json: { data: [{ model_id: "model-a", display_name: "モデル A", kind: "text" }], error_messages: [], warning_messages: [] } })
  );
  await page.reload();
  const options = page.getByTestId("evaluation-options");
  await expect(options).toHaveText(/拡張あり.*LLM で回答を生成する.*回答するモデル/s);
  const model = options.getByRole("combobox", { name: "回答するモデル" });
  await expect(model).toContainText("既定（モデル C）");
  await model.click();
  await page.getByRole("option", { name: "モデル A", exact: true }).click();
  await options.getByRole("switch", { name: "LLM で回答を生成する" }).click();
  await expect(model).toHaveCount(0);
  await expectNoPageOverflow(page);

  await page.getByRole("button", { name: "評価を開始" }).click();
  await expect.poll(() => jobs.runPayloads.length).toBe(1);
  expect(jobs.runPayloads[0]).toMatchObject({ generate_answer: false });
  expect(jobs.runPayloads[0]).not.toHaveProperty("answer_model_id");
  await expect(page.getByTestId("evaluation-run-job")).toContainText("回答の生成: オフ");
  jobs.complete();
  await expect(page.getByTestId("evaluation-metric-answer_correctness")).toContainText("回答を生成していません");
});

test("実行中の評価は確認してから中止できる", async ({ page }) => {
  const jobs = await mockEvaluationJobs(page, { runResult: () => evaluationMetrics("standard") });

  await page.goto("/evaluation");
  await prepareEvaluationRun(page);
  await page.getByRole("button", { name: "評価を開始" }).click();
  const panel = page.getByTestId("evaluation-run-job");
  await panel.getByRole("button", { name: "中止" }).click();

  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("評価を中止しますか？");
  await dialog.getByRole("button", { name: "中止する" }).click();

  await expect.poll(() => jobs.cancelled.length).toBe(1);
  await expect(panel.locator("[data-status-variant]")).toHaveText("中止");
  await expect(panel.getByText("評価を中止しました。")).toBeVisible();
  await expect(page.getByTestId("evaluation-result-loading")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "評価を開始" })).toBeEnabled();
});

test("再読込しても検証した Excel と実行中の評価の job の状態を表示し、失敗の理由を出す", async ({ page }) => {
  const jobs = await mockEvaluationJobs(page, { runResult: () => evaluationMetrics("standard") });

  await page.goto("/evaluation");
  const imports = await prepareEvaluationRun(page);
  await page.getByRole("button", { name: "評価を開始" }).click();
  await expect(page.getByTestId("evaluation-run-job-count")).toHaveText("0 / 2 件（0%）");

  // 戻っただけで評価を送り直さず、保存した job id でサーバーの状態を確かめる（workspace-state.md）。
  // 検証した Excel（ケース）も残し、送り直さない。
  await page.reload();
  await expect(page.getByTestId("evaluation-run-job-count")).toHaveText("0 / 2 件（0%）");
  await expect(page.getByTestId("evaluation-import-ready")).toContainText("cases.xlsx: 2 件のケースを評価できます。");
  expect(jobs.runPayloads).toHaveLength(1);
  expect(imports.requests).toHaveLength(1);

  jobs.fail(
    "品質評価の実行中に予期しないエラーが発生したため、評価を中断しました。サーバーのログを確認して、もう一度実行してください。 エラー種別: RuntimeError"
  );
  const panel = page.getByTestId("evaluation-run-job");
  await expect(panel.locator("[data-status-variant]")).toHaveText("失敗");
  await expect(panel.getByText("評価を最後まで実行できませんでした。")).toBeVisible();
  // 本文は原因と対処だけにし、例外の種別は開いた「詳細」に出す（messaging.md §10.3）。
  await expect(
    panel.getByText(
      "品質評価の実行中に予期しないエラーが発生したため、評価を中断しました。サーバーのログを確認して、もう一度実行してください。",
      { exact: true }
    )
  ).toBeVisible();
  const details = panel.locator("details").filter({ hasText: "詳細" });
  await expect(details).toHaveAttribute("open", "");
  await expect(details).toContainText("エラー種別");
  await expect(details).toContainText("RuntimeError");
});

// #4208: 全ケースの後や途中で失敗しても、保存したケースの結果を画面と Excel で読める。
test("失敗した評価でも、終わったケースの結果を表示してダウンロードできる", async ({ page }) => {
  const partial = { ...evaluationMetrics("standard"), passed: null };
  const jobs = await mockEvaluationJobs(page, { partialResult: () => partial });
  await page.goto("/evaluation");
  await prepareEvaluationRun(page);
  await page.getByRole("button", { name: "評価を開始", exact: true }).click();
  await expect(page.getByTestId("evaluation-run-job-count")).toHaveText("0 / 2 件（0%）");

  jobs.fail(
    "品質評価は最後まで実行しましたが、結果をデータベースに保存できませんでした。サーバーのログを確認して、もう一度実行してください。 エラー種別: ORA-40604"
  );
  const panel = page.getByTestId("evaluation-run-job");
  await expect(panel.locator("[data-status-variant]")).toHaveText("失敗");
  const saved = partial.case_count;
  await expect(
    panel.getByText(`終わった ${saved} 件の結果を下に出しています（全 2 件）。`, { exact: false })
  ).toBeVisible();
  await expect(panel.getByText("途中までの結果なので、合否は判定していません。")).toBeVisible();
  await expect(page.getByTestId("evaluation-case-scroll-region")).toBeVisible();
  await expectEvaluationCard(page, page.getByTestId("evaluation-result-card"));
  await expectNoPageOverflow(page);

  const exportRequests: string[] = [];
  await page.route("**/api/evaluation/jobs/*/results.xlsx", async (route) => {
    exportRequests.push(route.request().url());
    await route.fulfill({
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": 'attachment; filename="evaluation_results.xlsx"',
      },
      body: "xlsx",
    });
  });
  const downloaded = page.waitForEvent("download");
  // 評価全体の結果のファイルは、Agent・NL2SQL と同じく結果の見出しの行に置く。一覧の右は件数だけ（#7475）。
  await expect(page.getByTestId("evaluation-case-toolbar").getByRole("button")).toHaveCount(0);
  await page.getByTestId("evaluation-result-card").getByRole("button", { name: "結果 Excel をダウンロード" }).click();
  expect((await downloaded).suggestedFilename()).toBe("evaluation_results.xlsx");
  expect(exportRequests).toHaveLength(1);
});

// #4212: アップロードした Excel の ID を投入に渡し、結果を元のファイルに足してダウンロードする。
test("アップロードした Excel に結果の列を足してダウンロードすることを案内する", async ({ page }) => {
  const jobs = await mockEvaluationJobs(page, {
    autoComplete: true,
    runResult: () => evaluationMetrics("standard"),
  });
  await page.goto("/evaluation");
  await prepareEvaluationRun(page, () =>
    evaluationImportResult({ file_name: "cases.xlsx", source_workbook_id: "workbook-1" })
  );
  await expect(page.getByTestId("evaluation-import-stored")).toContainText("本人だけ");
  await page.getByRole("button", { name: "評価を開始", exact: true }).click();
  await expect(page.getByTestId("evaluation-export-helper")).toContainText(
    "アップロードした Excel の各行の右に結果の列を足して"
  );
  expect(jobs.runPayloads[0]).toMatchObject({ source_workbook_id: "workbook-1" });
  await expectNoPageOverflow(page);

  const respond = async (source: string) => {
    await page.unroute("**/api/evaluation/jobs/*/results.xlsx");
    await page.route("**/api/evaluation/jobs/*/results.xlsx", (route) =>
      route.fulfill({
        status: 200,
        headers: {
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": `attachment; filename="evaluation_results.xlsx"; filename*=UTF-8''cases_results.xlsx`,
          "X-Evaluation-Results-Source": source,
        },
        body: "xlsx",
      })
    );
  };
  await respond("uploaded");
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "結果 Excel をダウンロード", exact: true }).click();
  expect((await downloaded).suggestedFilename()).toBe("cases_results.xlsx");
  await expect(page.getByText("評価結果の Excel をダウンロードしました。")).toBeVisible();

  await respond("generated");
  const fallback = page.waitForEvent("download");
  await page.getByRole("button", { name: "結果 Excel をダウンロード", exact: true }).click();
  await fallback;
  await expect(
    page.getByText("アップロードした Excel を読めなかったため、結果だけの Excel をダウンロードしました。")
  ).toBeVisible();
});

// #977: 状態の取得が retry を使い切って失敗しても、実行中の job の状態の取得を止めない（止めると「実行中」のまま）。
test("実行中の評価の状態の取得が一時的に失敗しても、取得を続けて完了を出す", async ({ page }) => {
  test.setTimeout(60_000);
  const jobs = await mockEvaluationJobs(page, { runResult: () => evaluationMetrics("standard") });
  await page.goto("/evaluation");
  await prepareEvaluationRun(page);
  await page.getByRole("button", { name: "評価を開始" }).click();
  await expect(page.getByTestId("evaluation-run-job-count")).toHaveText("0 / 2 件（0%）");

  let failing = true;
  await page.route("**/api/evaluation/jobs/jobrun*", async (route) => {
    if (failing && route.request().method() === "GET") {
      await route.fulfill({ status: 503, json: { data: null, error_messages: ["一時的に利用できません。"] } });
      return;
    }
    await route.fallback();
  });
  // 1 回の取得の retry（3 回）を使い切ると、パネルの直下に取得できていないことを出す。
  const warning = page.getByText("実行状況を取得できません。自動で取得し直しています。", { exact: false });
  await expect(warning).toBeVisible({ timeout: 20_000 });
  const panel = page.getByTestId("evaluation-run-job");
  await expect(panel.locator("[data-status-variant]")).toHaveText("実行中");
  await expectNoPageOverflow(page);

  failing = false;
  jobs.complete();
  await expect(panel.locator("[data-status-variant]")).toHaveText("完了", { timeout: 15_000 });
  await expect(warning).toHaveCount(0);
  await expect(page.getByTestId("evaluation-perspective-retrieval")).toBeVisible();
});

function knowledgeBasesEnvelope(names: string[]) {
  return {
    data: {
      items: names.map((name, index) => ({
        id: `kb-${index + 1}`,
        name,
        description: "",
        status: "ACTIVE",
        default_search_mode: "hybrid",
        document_count: 3,
        indexed_document_count: 3,
        error_document_count: 0,
        searchable_chunk_count: 16,
        created_at: "2026-06-15T00:00:00Z",
        updated_at: "2026-06-15T00:00:00Z",
        archived_at: null,
      })),
      total: names.length,
      limit: 50,
      offset: 0,
      has_next: false,
    },
    error_messages: [],
    warning_messages: [],
  };
}

async function mockKnowledgeBases(page: Page) {
  await page.route("**/api/knowledge-bases**", async (route) => {
    await route.fulfill({ json: knowledgeBasesEnvelope(["社内規程"]) });
  });
}

async function mockEvaluationSuiteSettings(page: Page, suite: string) {
  await page.route("**/api/settings/evaluation-suite", async (route) => {
    await route.fulfill({ json: evaluationSuiteEnvelope(suite) });
  });
}

function evaluationSuiteEnvelope(suite: string) {
  const thresholds=(strict:boolean)=>({required_evidence_recall:strict?1:0.9,mrr:strict?0.8:0.6,answer_correctness:strict?1:0.9});
  const specs = [
    { name: "standard", thresholds: thresholds(false) },
    { name: "strict", thresholds: thresholds(true) },
  ];
  const selected = specs.find((item) => item.name === suite) ?? specs[0];
  return {
    data: {
      suite,
      thresholds: selected.thresholds,
      suites: specs.map((item) => ({
        ...item,
        origin: "x",
        recommended_for: ["general"],
        selected: item.name === suite,
      })),
      config_source: "runtime",
    },
    error_messages: [],
    warning_messages: [],
  };
}

function evaluationMetrics(suite:string) {
 return {
 case_count:2,error_count:0,evaluation_suite:suite,passed:null,
 required_evidence_recall:1,mrr:0.5,answer_correctness:null,
 metric_case_counts:{required_evidence_recall:1,mrr:1,answer_correctness:0},
 threshold_failures:[],failure_reason_counts:{},
 case_results:[{case_id:"row-2",trace_id:"trace-1",status:"success",retrieved_document_ids:["doc-1"],relevant_document_ids:["doc-1"],hit_document_ids:["doc-1"],required_evidence_recall:1,mrr:1,answer_correctness:null,guardrail_warnings:[],missing_evidence:["evidence-2"],failure_reasons:[],diagnostics:{},elapsed_ms:1,error_type:null,error_message:null}],
 };
}

function evaluationMetricsWithTimedOutCase() {
  const metrics = evaluationMetrics("standard");
  const [success] = metrics.case_results;
  const refusal={...success,case_id:"row-3",trace_id:"trace-hold",required_evidence_recall:null,mrr:null};
  return {
    ...metrics,
    case_count: 2,
    error_count: 1,
    passed: false,
    failure_reason_counts: { case_error: 1 },
    case_results: [
      {
        ...success,
        case_id: "row-2",
        trace_id: "trace-slow",
        status: "error",
        retrieved_document_ids: [],
        hit_document_ids: [],
        context_recall: null,
        reciprocal_rank: null,
        faithfulness: null,
        answer_keyword_hit: null,
        abstained: null,
        refusal_correct: null,
        answer_evaluation: null,
        failure_reasons: ["case_error"],
        elapsed_ms: 300000,
        error_type: "TimeoutError",
        error_stage: "answer",
        error_message:
          "評価ケースの処理が上限の 10 分以内に終わりませんでした（時間切れになった工程: 質問の理解から回答の作成まで）。trace_id で監査ログを確認してください。",
      },
      refusal,
    ],
  };
}

test("期待する回答の要点があっても判定を完了できなければ「期待する回答の要点が必要」ではなく判定できなかった件数を出す (#5781)", async ({page}, testInfo)=>{
  const base=evaluationMetrics("standard");
  const failed={status:"error",message:"評価を完了できませんでした。回答は保存されています。",answer_correctness:null,answer_coverage:null,passed:null,claims:[],points:[]};
  const metrics={...base,answer_correctness:null,metric_case_counts:{...base.metric_case_counts,answer_correctness:0},
    case_results:base.case_results.map(item=>({...item,answer_evaluation:failed}))};
  await mockEvaluationJobs(page,{runResult:()=>metrics,autoComplete:true});
  await page.goto("/evaluation");await prepareEvaluationRun(page);
  await page.getByRole("button",{name:"評価を開始"}).click();
  const card=page.getByTestId("evaluation-metric-answer_correctness");
  await expect(card).toContainText("未評価");
  await expect(card.getByTestId("evaluation-judge-incomplete-answer_correctness")).toHaveText(`判定できなかった ${base.case_results.length} 件`);
  await expect(card).not.toContainText("期待する回答の要点が必要");
  await page.getByTestId("evaluation-perspective-answer").scrollIntoViewIfNeeded();
  await page.getByTestId("evaluation-result-card").screenshot({path:testInfo.outputPath("judge-incomplete.png")});
});

for (const viewport of [{name:"desktop",width:1280,height:900},{name:"mobile",width:375,height:812}]) {
 test(`三指標は検索二・回答一で結果とケースに表示する (${viewport.name})`, async ({page}, testInfo)=>{
  await page.setViewportSize({width:viewport.width,height:viewport.height});
  await mockEvaluationJobs(page,{runResult:()=>evaluationMetrics("standard"),autoComplete:true});
  await page.goto("/evaluation");await prepareEvaluationRun(page);
  await page.getByRole("button",{name:"評価を開始"}).click();
  for (const [id,label,count] of [["retrieval","検索",2],["answer","回答",1]] as const) {
   const group=page.getByTestId(`evaluation-perspective-${id}`);
   await expect(group.getByRole("heading",{name:label,exact:true})).toBeVisible();
   await expect(group.locator("[data-testid^='evaluation-metric-']")).toHaveCount(count);
   await group.scrollIntoViewIfNeeded();
   await group.screenshot({path:testInfo.outputPath(`six-${id}.png`)});
  }
  await expect(page.getByTestId("evaluation-metric-answer_correctness")).toContainText("未評価");
  await expect(page.getByTestId("evaluation-metric-answer_correctness")).toContainText("対象 0 件");
  await expect(page.getByTestId("evaluation-metric-answer_correctness")).toContainText("期待する回答の要点が必要");
  await expect(page.getByTestId("evaluation-metric-answer_correctness")).not.toContainText("必須要点が必要");
  await expect(page.getByTestId("evaluation-metric-claim_support_rate")).toHaveCount(0);
  await expect(page.getByTestId("evaluation-perspective-grounding")).toHaveCount(0);
  await expect(page.getByTestId("evaluation-perspective-guidance")).toHaveCount(0);
  await expect(page.getByTestId("evaluation-perspective-decision")).toHaveCount(0);
  await expect(page.getByTestId("evaluation-decision-breakdown")).toHaveCount(0);
  await expectNoPageOverflow(page);
  await page.screenshot({path:testInfo.outputPath("six-metrics.png"),fullPage:true});
 });
}

for (const viewport of [{name:"desktop",width:1280,height:900},{name:"mobile",width:375,height:812}]) {
 test(`参考の指標は合否と閾値から分けて表示する (${viewport.name})`, async ({page}, testInfo)=>{
  await page.setViewportSize({width:viewport.width,height:viewport.height});
  const base=evaluationMetrics("standard");
  await mockEvaluationJobs(page,{runResult:()=>({...base,precision_at_10:0.5,bleu_1:0.25,metric_case_counts:{...base.metric_case_counts,precision_at_10:1,bleu_1:1}}),autoComplete:true});
  await page.goto("/evaluation");await prepareEvaluationRun(page);
  await page.getByRole("button",{name:"評価を開始"}).click();
  const group=page.getByTestId("evaluation-perspective-reference");
  // 既定で閉じ、キーボードで開ける（#7475）。
  await expect(page.getByTestId("evaluation-reference-precision_at_10")).toBeHidden();
  await group.locator("summary").filter({hasText:"参考の指標"}).press("Enter");
  await expect(page.getByTestId("evaluation-reference-precision_at_10")).toBeVisible();
  await expect(group.locator("[data-testid^='evaluation-reference-']")).toHaveCount(11);
  await expect(page.getByTestId("evaluation-reference-answer_coverage")).toContainText("未評価");
  await expect(page.getByTestId("evaluation-reference-precision_at_10")).toContainText("50%");
  await expect(page.getByTestId("evaluation-reference-bleu_1")).toContainText("25%");
  await expect(page.getByTestId("evaluation-reference-rouge_l")).toContainText("未評価");
  await expect(group.locator("[data-testid^='evaluation-threshold-']")).toHaveCount(0);
  await expectNoPageOverflow(page);
  await group.scrollIntoViewIfNeeded();
  await group.screenshot({path:testInfo.outputPath(`reference-${viewport.name}.png`)});
 });
}

for (const viewport of [{name:"desktop",width:1280,height:900},{name:"mobile",width:375,height:812}]) {
 test(`問ごとの合否・判定の理由・網羅を行で開いて見られ、旧方式の結果は網羅を出さず、退避した問は不合格の理由を出す (#5262, #5320, ${viewport.name})`, async ({page}, testInfo)=>{
  await page.setViewportSize({width:viewport.width,height:viewport.height});
  const base=evaluationMetrics("standard");
  const [row]=base.case_results;
  const judged={...row,answer_correctness:0,answer_coverage:0.5,answer_evaluation:{status:"completed",passed:false,answer_correctness:0,answer_coverage:0.5,message:null,rubric_version:33,
   reason:"期待する回答の要点と食い違う主張が 1 件あります。\n1. 回答: 「合成の値は3です。」\n   期待する回答の要点: 「合成の値は5。」",
   claims:[{verdict:"contradicted",answer:"合成の値は3です。",standard:"合成の値は5。"}],
   points:[{point:"合成の要点 A",covered:true},{point:"合成の要点 B",covered:false}]}};
  const legacy={...row,case_id:"row-3",trace_id:"trace-legacy",answer_correctness:1,answer_evaluation:{status:"completed",passed:true,answer_correctness:1,message:null,reason:"一致している。"}};
  // 回答文を生成できず参考情報へ退避した問は、正確性が 1 でも不合格で、その理由を先頭に出す（#5320）。
  const fallback={...row,case_id:"row-4",trace_id:"trace-fallback",answer_correctness:1,failure_reasons:["answer_generation_fallback"],answer_evaluation:{status:"completed",passed:false,answer_correctness:1,message:null,rubric_version:34,
   reason:"期待する回答の要点と矛盾する主張はありません。",claims:[{verdict:"supported",answer:"合成の原文。",standard:"合成の値は5。"}],points:[]}};
  await mockEvaluationJobs(page,{autoComplete:true,runResult:()=>({...base,case_results:[judged,legacy,fallback]})});
  await page.goto("/evaluation");await prepareEvaluationRun(page);await page.getByRole("button",{name:"評価を開始"}).click();
  const table=page.getByTestId("evaluation-case-scroll-region");
  const [first,second,third]=[0,1,2].map(index=>table.getByTestId("evaluation-case-judgement").nth(index));
  await expect(first).toContainText("不合格");
  await expect(first.getByTestId("evaluation-case-judgement-reason")).toBeHidden();
  await first.getByTestId("evaluation-case-judgement-toggle").click();
  // 件数の行、番号つきの「回答」、字下げした「期待する回答の要点」の 3 行に分かれる（#6100）。
  await expect(first.getByTestId("evaluation-case-judgement-reason").getByRole("listitem")).toHaveText(["期待する回答の要点と食い違う主張が 1 件あります。","1. 回答: 「合成の値は3です。」","期待する回答の要点: 「合成の値は5。」"]);
  const points=first.getByTestId("evaluation-case-judgement-points").getByRole("listitem");
  await expect(points).toHaveText(["述べた: 合成の要点 A","述べていない: 合成の要点 B"]);
  await expect(second).toContainText("合格");await expect(second).toContainText("旧方式");
  await second.getByTestId("evaluation-case-judgement-toggle").click();
  await expect(second).toContainText("網羅は出しません");await expect(second).toContainText("一致している。");
  await expect(second.getByTestId("evaluation-case-judgement-points")).toHaveCount(0);
  await expect(third).toContainText("不合格");
  await third.getByTestId("evaluation-case-judgement-toggle").click();
  await expect(third.getByTestId("evaluation-case-judgement-reason").getByRole("listitem")).toHaveText(["回答文を生成できず参考情報を返した","期待する回答の要点と矛盾する主張はありません。"]);
  const headers=await table.getByRole("columnheader").allTextContents();
  const coverage=headers.indexOf("回答: 網羅（参考）");
  expect(coverage).toBeGreaterThan(-1);
  const rows=table.getByRole("row");
  await expect(rows.nth(1).getByRole("cell").nth(coverage-1)).toHaveText("50%");
  await expect(rows.nth(2).getByRole("cell").nth(coverage-1)).toHaveText("旧方式");
  await expectNoPageOverflow(page);
  await table.scrollIntoViewIfNeeded();
  await table.screenshot({path:testInfo.outputPath(`case-judgement-${viewport.name}.png`)});
 });
}

for (const viewport of [{name:"desktop",width:1280,height:900},{name:"mobile",width:375,height:812}]) {
 test(`三指標の閾値未達・対象件数を表示する (${viewport.name})`,async({page})=>{
  await page.setViewportSize({width:viewport.width,height:viewport.height});
  const base=evaluationMetrics("standard");
  const values={required_evidence_recall:0.5,mrr:0.5,answer_correctness:0};
  const counts=Object.fromEntries(Object.keys(values).map(key=>[key,1]));
  await mockEvaluationJobs(page,{autoComplete:true,runResult:()=>({...base,...values,passed:false,metric_case_counts:counts,threshold_failures:[{metric:"mrr",actual:0.5,threshold:0.6}],failure_reason_counts:{retrieval_miss:1}})});
  await page.goto("/evaluation");await prepareEvaluationRun(page);await page.getByRole("button",{name:"評価を開始"}).click();
  const mrr=page.getByTestId("evaluation-metric-mrr");
  await expect(page.getByTestId("evaluation-threshold-mrr")).toHaveText(" / 60%");
  await expect(page.getByRole("alert").filter({hasText:"閾値未達"})).toHaveCount(0);
  await expect(mrr).toContainText("50%");await expect(mrr).toContainText("対象 1 件");await expect(mrr.locator("[data-status-variant]")).toHaveText("閾値未達");
  await expect(page.getByTestId("evaluation-metric-answer_correctness")).toContainText("0%");
  await expect(page.getByTestId("evaluation-failure-reasons")).toContainText("1");
  await expectNoPageOverflow(page);
 });
}


for (const viewport of [{name:"desktop",width:1440,height:900},{name:"mobile",width:375,height:812}]) {
 test(`判定の一致を値ごと・問ごとに出し、分類ごとの表は出さない (#7147・#7492, ${viewport.name})`, async ({page}, testInfo)=>{
  await page.setViewportSize({width:viewport.width,height:viewport.height});
  const base=evaluationMetrics("standard");
  const [row]=base.case_results;
  const reading=(expected:string,stated:string|null,extra={})=>({status:"completed",expected,stated,evidence:stated?`合成の結論は${stated}です。`:null,message:null,...extra});
  const cases=[
   {...row,case_id:"row-2",trace_id:"trace-a",group:"分類 A",verdict_reading:reading("正しい","正しい")},
   {...row,case_id:"row-3",trace_id:"trace-b",group:"分類 A",verdict_reading:reading("誤り","正しい")},
   {...row,case_id:"row-4",trace_id:"trace-c",group:null,verdict_reading:reading("誤り",null)},
   {...row,case_id:"row-5",trace_id:"trace-d",group:null,verdict_reading:reading("誤り",null,{status:"error",message:"回答の判定を読み取れませんでした。"})},
  ];
  // 消した「分類」（#7492）のある過去の結果。
  const group={case_count:2,error_count:0,metrics:{verdict_accuracy:0.5,mrr:0.5},metric_case_counts:{},verdict_macro_f1:1/3};
  let withVerdict=true;
  await mockEvaluationJobs(page,{autoComplete:true,runResult:()=>withVerdict?{...base,case_count:4,case_results:cases,
   verdict_summary:{case_count:3,unstated_count:1,accuracy:1/3,macro_f1:1/3,scores:[
    {verdict:"正しい",expected_count:1,stated_count:2,correct_count:1,precision:0.5,recall:1,f1:2/3},
    {verdict:"誤り",expected_count:2,stated_count:0,correct_count:0,precision:null,recall:0,f1:0}]},
   group_breakdown:{"分類 A":group,"":group}}:base});
  await page.goto("/evaluation");await prepareEvaluationRun(page);await page.getByRole("button",{name:"評価を開始"}).click();
  const section=page.getByTestId("evaluation-perspective-verdict");
  await expect(section.getByRole("heading",{name:"判定の一致（参考）",exact:true})).toBeVisible();
  await expect(page.getByTestId("evaluation-verdict-macroF1")).toContainText("33.3%");
  await expect(page.getByTestId("evaluation-verdict-accuracy")).toContainText("対象 3 件");
  await expect(page.getByTestId("evaluation-verdict-accuracy")).toContainText("判定を述べていない 1 件");
  await expect(page.getByTestId("evaluation-verdict-accuracy")).toContainText("読み取れず 1 件");
  await expect(section.getByRole("row",{name:/誤り/})).toContainText("—");
  await expect(page.getByTestId("evaluation-result-card")).not.toContainText("分類");
  const verdicts=page.getByTestId("evaluation-case-verdict");
  await expect(verdicts.nth(0)).toContainText("一致");
  await expect(verdicts.nth(1)).toContainText("不一致");
  await expect(verdicts.nth(1)).toContainText("期待: 誤り / 回答: 正しい");
  await expect(verdicts.nth(2)).toContainText("期待: 誤り / 回答: 述べていない");
  await expect(verdicts.nth(3)).toContainText("回答の判定を読み取れませんでした。");
  await expectNoPageOverflow(page);
  await page.getByTestId("evaluation-result-card").screenshot({path:testInfo.outputPath(`verdict-${viewport.name}.png`)});
  withVerdict=false;
  await page.getByRole("button",{name:"評価を開始"}).click();
  await expect(section).toHaveCount(0);
  await expect(verdicts).toHaveCount(0);
 });
}

test("失敗の理由のチップは長い理由を「…」で切らず、カードの中で折り返す（#6344）", { tag: "@responsive" }, async ({ page }) => {
  const base = evaluationMetrics("standard");
  // 未知の理由は原文のまま出る。区切りの無い長い英数字と長い日本語（合成）。
  await mockEvaluationJobs(page, {
    autoComplete: true,
    runResult: () => ({ ...base, passed: false, failure_reason_counts: { retrieval_miss: 1, [LONG_CHIP_EN]: 2, [LONG_CHIP_JA]: 3 } }),
  });
  await page.goto("/evaluation");
  await prepareEvaluationRun(page);
  await page.getByRole("button", { name: "評価を開始", exact: true }).click();
  const reasons = page.getByTestId("evaluation-failure-reasons");
  await expect(reasons).toContainText(`${LONG_CHIP_EN}: 2`);
  await expectInfoChipsFit(page.getByTestId("evaluation-result-card"), [LONG_CHIP_EN, LONG_CHIP_JA]);
  await expectNoPageOverflow(page);
});

test("Excel の三列を全幅で表示し、長い 1 行も表の中で縦横スクロールする", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const evidence = Array.from({length:30}, (_, i) => ({id:`e-${i}`,document_id:"doc-a",label:`資料 A.pdf | p.${i+1}`,page_start:i+1}));
  const standard = "合成の標準回答です。\n".repeat(60) + "標準回答の末尾";
  await mockEvaluationImport(page, () => evaluationImportResult({
    row_count:1,
    cases:[{id:"row-2",query:"合成の質問",relevant_document_ids:["doc-a"],required_evidence:evidence,standard_answer:standard}],
    rows:[{row:2,case_id:"row-2",question:"合成の質問",evidence:evidence.map(e=>e.label),standard_answer_preview:"短いプレビュー",has_standard_answer:true}],
    document_names:{"doc-a":"資料 A.pdf"},
  }));
  const metrics = evaluationMetrics("standard");
  await mockEvaluationJobs(page, {autoComplete:true,runResult:()=>({...metrics,case_count:1,case_results:[{...metrics.case_results[0],case_id:"row-2"}]})});
  await page.goto("/evaluation");
  await chooseEvaluationProfile(page);
  await uploadEvaluationExcel(page);
  const preview=page.getByTestId("evaluation-import-preview");
  await expect(preview).toBeVisible();
  for(const name of ["質問","期待する根拠","期待する回答の要点"]) {
    await expect(preview.getByRole("columnheader",{name,exact:true})).toBeAttached();
  }
  await expect(preview.getByRole("columnheader")).toHaveCount(4);
  // 外した「回答の過程」（#5778）・「必須の回答要点」（#7457）の列は出さない。
  await expect(preview.getByRole("columnheader",{name:"必須の回答要点",exact:true})).toHaveCount(0);
  await expect(preview.getByRole("columnheader",{name:"回答の過程",exact:true})).toHaveCount(0);
  await expect(preview).toContainText("標準回答の末尾");
  const uploadBox=await page.getByTestId("evaluation-request-upload").boundingBox();
  const formBox=await page.getByRole("form",{name:"評価の条件"}).boundingBox();
  expect(Math.abs((uploadBox?.width ?? 0)-(formBox?.width ?? 0))).toBeLessThanOrEqual(1);
  const checkBounds = async (region: Locator) => {
    const box=await region.evaluate(node=>({height:node.clientHeight,content:node.scrollHeight,
      cap:parseFloat(getComputedStyle(document.documentElement).fontSize)*(matchMedia("(min-width: 48rem)").matches?35:17.5)}));
    expect(Math.abs(box.height-box.cap)).toBeLessThanOrEqual(2);
    expect(box.content).toBeGreaterThan(box.height);
    await region.evaluate(node=>node.scrollTo({top:node.scrollHeight,left:node.scrollWidth}));
    await expect.poll(()=>region.evaluate(node=>node.scrollHeight-node.scrollTop-node.clientHeight)).toBeLessThanOrEqual(1);
  };
  await checkBounds(preview);
  await expectNoPageOverflow(page);
  await preview.screenshot({path:testInfo.outputPath("excel-six-columns.png")});
  await page.getByRole("button",{name:"評価を開始"}).click();
  const result=page.getByTestId("evaluation-case-scroll-region");
  await expect(result).toBeVisible();
  await checkBounds(result);
  expect(await result.locator("thead").evaluate(node=>getComputedStyle(node).position)).toBe("sticky");
  await expectNoPageOverflow(page);
  const exportRequests: Record<string,unknown>[]=[];
  await page.route("**/api/evaluation/jobs/*/results.xlsx", async route=>{
    exportRequests.push(route.request().postDataJSON());
    await route.fulfill({status:200,headers:{"Content-Type":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition":'attachment; filename="evaluation_results.xlsx"'},body:"xlsx"});
  });
  await mockEvaluationImport(page,()=>evaluationImportResult({file_name:"replacement.xlsx"}));
  await uploadEvaluationExcel(page,"replacement.xlsx");
  await expect(page.getByTestId("evaluation-import-ready")).toContainText("replacement.xlsx");
  const downloaded=page.waitForEvent("download");
  await page.getByRole("button",{name:"結果 Excel をダウンロード",exact:true}).click();
  expect((await downloaded).suggestedFilename()).toBe("evaluation_results.xlsx");
  expect(exportRequests[0]).toMatchObject({cases:[{query:"合成の質問",standard_answer:standard}],
    rows:[{question:"合成の質問"}],profile_name:"プロファイル A"});

});
