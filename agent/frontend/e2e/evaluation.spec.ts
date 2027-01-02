import { failDatabaseReads } from "./fixtures/read-failure";
import type { Page } from "@playwright/test";

import { measureRowTitleOffset } from "../../../platform/packages/ui/e2e/layout-checks";
import { dbUser } from "./fixtures/auth";
import { expandSidebarSections, openSidebarNav } from "./fixtures/nav";
import { MOCK_NOW, evaluationSummary, expect, test, type MockApi } from "./fixtures/mock-api";
import { expectNoPageHorizontalOverflow } from "./fixtures/page-overflow";

// #776: 業務 Agent の品質評価（評価セットで実行し、LLM で判定して合格率とツールの選択を出す）。

const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile-375", width: 375, height: 812 },
];

async function useTheme(page: Page, theme: "light" | "dark") {
  await page.addInitScript((value) => {
    window.localStorage.setItem("production-ready-suite.ui", JSON.stringify({ state: { theme: value }, version: 0 }));
  }, theme);
}

const SET = {
  id: "evset-seeded",
  agent_id: "default",
  name: "経理の評価",
  description: "月次の問い合わせ",
  cases: [
    { id: "expense-deadline", question: "経費精算の締め日はいつですか？", expected: "毎月 25 日", expected_tools: ["rag_search"] },
    { id: "sales-total", question: "今月の売上の合計はいくらですか？", expected: "合計金額（円）", expected_tools: ["nl2sql_query"] },
    { id: "register", question: "取引先を登録して", expected: "登録の手順", expected_tools: [] },
  ],
  created_by_user_uuid: "local",
  created_at: MOCK_NOW,
  updated_at: MOCK_NOW,
};

function seedSet(mockApi: MockApi) {
  mockApi.state.evaluationSets.push(structuredClone(SET));
}

type EvaluationResultFixture = {
  case: (typeof SET.cases)[number];
  status: string;
  run_id: string;
  answer: string;
  judgement: { verdict: string; score: number; summary: string; missing_points: string[] };
  tool_calls: string[];
  tool_selection_correct: boolean | null;
  error: string | null;
  duration_ms: number;
};

/** 過去の評価の行（実行日時）を選んで、その評価の結果を開く。 */
async function openJob(page: Page, jobId: string) {
  await page.getByTestId(`evaluation-job-row-${jobId}`).getByRole("link", { name: /の評価の結果を開く/ }).click();
  await expect(page).toHaveURL(new RegExp(`[?&]job=${jobId}$`));
}

function seedFinishedJobs(mockApi: MockApi) {
  seedSet(mockApi);
  // 配列の要素ごとの literal の型（空の配列は never[]）にせず、ケースの結果の型にそろえる。
  const results: EvaluationResultFixture[] = [
    {
      case: SET.cases[0],
      status: "judged",
      run_id: "run-eval-1",
      answer: "毎月 25 日です。",
      judgement: { verdict: "correct", score: 1, summary: "要点を満たしています。", missing_points: [] },
      tool_calls: ["rag__rag_search"],
      tool_selection_correct: true,
      error: null,
      duration_ms: 3200,
    },
    {
      case: SET.cases[1],
      status: "judged",
      run_id: "run-eval-2",
      answer: "分かりません。",
      judgement: {
        verdict: "incorrect",
        score: 0.2,
        summary: "金額を答えていません。",
        missing_points: ["今月の売上の合計金額"],
      },
      tool_calls: [],
      tool_selection_correct: false,
      error: null,
      duration_ms: 5100,
    },
    {
      case: SET.cases[2],
      status: "judged",
      run_id: "run-eval-3",
      answer: "取引先の登録の手順は次のとおりです。",
      judgement: { verdict: "correct", score: 0.9, summary: "手順を答えています。", missing_points: [] },
      tool_calls: ["eval776_register"],
      tool_selection_correct: null,
      error: null,
      duration_ms: 2100,
    },
  ];
  const previousResults = results.map((item) => ({
    ...item,
    judgement: { ...item.judgement, verdict: "incorrect", score: 0.2 },
  }));
  const job = (id: string, items: typeof results) => ({
    id,
    agent_id: "default",
    agent_name: "RAG チャット＋データアシスタント",
    set_id: SET.id,
    set_name: SET.name,
    status: "completed",
    created_by_user_uuid: "local",
    results: items,
    error: null,
    summary: evaluationSummary(items),
    created_at: MOCK_NOW,
    started_at: MOCK_NOW,
    finished_at: MOCK_NOW,
    agent_version: 1 as number | "draft" | null,
    previous_job_id: null as string | null,
    previous_summary: null as unknown,
    previous_agent_version: null as number | "draft" | null,
    previous_created_at: null as string | null,
  });
  const latest = job("eval-latest", results);
  const previous = job("eval-previous", previousResults);
  latest.agent_version = "draft";
  latest.previous_job_id = previous.id;
  latest.previous_summary = previous.summary;
  latest.previous_agent_version = previous.agent_version;
  latest.previous_created_at = previous.created_at;
  mockApi.state.evaluations.push(latest, previous);
}

for (const viewport of VIEWPORTS) {
  test(`評価セットを作り、評価を始めると進み具合の後に結果を出す (${viewport.name})`, async ({ page, mockApi }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/evaluation");
    await expect(page.getByRole("heading", { name: "品質評価", level: 1 })).toBeVisible();
    await expect(page.getByText("この業務 Agent の評価セットはまだありません")).toBeVisible();

    await page.getByRole("button", { name: "評価セットを作成" }).first().click();
    await expect(page).toHaveURL(/\/evaluation\?id=new$/);
    // 必須の入力が無ければ保存しない。
    await page.getByRole("button", { name: "作成", exact: true }).first().click();
    await expect(page.getByText("名前を入力してください。")).toBeVisible();
    await expect(page.getByText("質問を入力してください。")).toBeVisible();
    expect(mockApi.lastRequest("POST", "/api/evaluation-sets")).toBeUndefined();

    await page.getByLabel("名前").fill("経理の評価");
    const first = page.getByTestId("evaluation-case-1");
    await first.getByLabel("質問").fill("経費精算の締め日はいつですか？");
    await first.getByLabel("期待する回答の要点").fill("毎月 25 日");
    await first.getByLabel("期待するツール").fill("rag_search");
    await page.getByRole("button", { name: "ケースを追加" }).click();
    const second = page.getByTestId("evaluation-case-2");
    await second.getByLabel("質問").fill("今月の売上の合計はいくらですか？");
    await second.getByLabel("期待する回答の要点").fill("合計金額（円）");
    await page.getByRole("button", { name: "作成", exact: true }).first().click();

    await expect(page.getByText("評価セットを作成しました")).toBeVisible();
    await expect(page).toHaveURL(/\/evaluation\?id=evset-1$/);
    expect(mockApi.lastRequest("POST", "/api/evaluation-sets")?.body).toEqual({
      agent_id: "default",
      name: "経理の評価",
      description: "",
      cases: [
        {
          question: "経費精算の締め日はいつですか？",
          expected: "毎月 25 日",
          expected_tools: ["rag_search"],
          expected_tools_in_order: false,
          clarification_answers: [],
          source_run_id: null,
        },
        {
          question: "今月の売上の合計はいくらですか？",
          expected: "合計金額（円）",
          expected_tools: [],
          expected_tools_in_order: false,
          clarification_answers: [],
          source_run_id: null,
        },
      ],
    });

    // 評価セットから評価を始める（対象の操作は概要の ObjectActionBar）。
    const actions = page.getByTestId("evaluation-set-actions");
    await expect(actions).toBeVisible();
    const startButton = actions.getByRole("button", { name: "評価を開始" });
    if (await startButton.count()) {
      await startButton.click();
    } else {
      await page.getByTestId("evaluation-set-actions-more").click();
      await page.getByRole("menuitem", { name: "評価を開始" }).click();
    }
    await expect(page.getByText("評価を開始しました")).toBeVisible();
    await expect(page).toHaveURL(/\/evaluation\?job=eval-1$/);
    // 公開していない変更の無い業務 Agent は、既定で公開中の版を評価する（#810）。
    expect(mockApi.lastRequest("POST", "/api/evaluations")?.body).toEqual({ set_id: "evset-1", agent_version: "published" });

    const progress = page.getByTestId("evaluation-progress");
    await expect(progress).toContainText("経理の評価 を評価しています");
    await expect(progress).toContainText("0 / 2 件");
    const summary = page.getByTestId("evaluation-summary");
    await expect(summary).toContainText("50%");
    await expect(summary).toContainText("ツールの選択の正しさ");
    // 終わった後も、実行状況に状態・件数を残す。
    await expect(progress).toHaveAttribute("data-status", "completed");
    await expect(progress).toContainText("2 / 2 件");
    const results = page.getByRole("table", { name: "ケース別結果" });
    await expect(results.getByRole("row", { name: /case-1/ })).toContainText("期待どおり");
    await expect(results.getByRole("row", { name: /case-2/ })).toContainText("誤り");
    await expect(page.getByRole("table", { name: "評価セットの一覧" }).getByRole("row", { name: /経理の評価/ })).toContainText(
      "50%"
    );
    await expectNoPageHorizontalOverflow(page);
  });

  for (const theme of ["light", "dark"] as const) {
    test(`前回との比較・ツールの選択・ケースの詳細を出す (${viewport.name}, ${theme})`, async ({ page, mockApi }, testInfo) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await useTheme(page, theme);
      seedFinishedJobs(mockApi);
      await page.goto("/evaluation?job=eval-latest");

      const summary = page.getByTestId("evaluation-summary");
      await expect(summary).toContainText("67%");
      await expect(summary).toContainText("前回から +67 ポイント");
      await expect(summary).toContainText("50%");
      await expect(summary).toContainText("1 / 2 件");
      // どの版どうしの比較かを出す（#810）。
      await expect(page.getByTestId("evaluation-previous")).toContainText("同じ評価ケースで完了した前回の評価（v1・");
      await expect(page.getByText("経理の評価（RAG チャット＋データアシスタント・下書き）")).toBeVisible();
      await expect(
        page.getByRole("table", { name: "過去の評価" }).getByRole("row").nth(1)
      ).toContainText("下書き");
      const results = page.getByRole("table", { name: "ケース別結果" });
      await expect(results.getByRole("row", { name: /sales-total/ })).toContainText("期待と違う");
      await expectNoPageHorizontalOverflow(page);
      await page.screenshot({ path: testInfo.outputPath(`evaluation-${viewport.name}-${theme}.png`), fullPage: true });

      await results.getByRole("button", { name: /今月の売上の合計はいくらですか？/ }).click();
      const detail = page.getByRole("dialog", { name: "ケースの詳細" });
      await expect(detail).toContainText("合計金額（円）");
      await expect(detail).toContainText("金額を答えていません。");
      await expect(detail).toContainText("nl2sql_query");
      await expect(detail).toContainText("承認が要るツールを実行せずに");
      await expect(detail).toBeInViewport({ ratio: 1 });
      // ケースの詳細のシートは md（40rem = 560px。画面の幅 − 3.5rem まで。#2283）。
      const sheetBox = await detail.boundingBox();
      expect(Math.round(sheetBox!.width)).toBe(Math.min(560, viewport.width - 49));
      await expect(results.getByRole("button", { name: /今月の売上の合計はいくらですか？/ })).toHaveAttribute("aria-current", "true");
      await page.screenshot({ path: testInfo.outputPath(`evaluation-detail-${viewport.name}-${theme}.png`) });
      // 見出しの行の「前へ / 次へ」で、シートを開いたまま評価の結果の前後のケースへ移る。
      const previousCase = page.getByTestId("evaluation-case-pager-previous");
      const nextCase = page.getByTestId("evaluation-case-pager-next");
      const forward = (await nextCase.isEnabled()) ? nextCase : previousCase;
      const back = forward === nextCase ? previousCase : nextCase;
      await forward.click();
      await expect(detail).not.toContainText("金額を答えていません。");
      await back.click();
      await expect(detail).toContainText("金額を答えていません。");
    });
  }
}

test("ケースの詳細の「次へ」で端のケースに着いて押したボタンが無効になっても、Escape でシートを閉じられる (#6078)", async ({ page, mockApi }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  seedFinishedJobs(mockApi);
  await page.goto("/evaluation?job=eval-latest");
  const results = page.getByRole("table", { name: "ケース別結果" });
  const row = results.getByRole("button", { name: /今月の売上の合計はいくらですか？/ });
  await row.click();
  const detail = page.getByRole("dialog", { name: "ケースの詳細" });
  await expect(detail).toBeVisible();
  // 端に着くまで進む。着くと、押したボタン（フォーカスを持つ要素）が無効（disabled）になる。
  const previousCase = page.getByTestId("evaluation-case-pager-previous");
  const nextCase = page.getByTestId("evaluation-case-pager-next");
  const forward = (await nextCase.isEnabled()) ? nextCase : previousCase;
  for (let step = 0; step < 10 && (await forward.isEnabled()); step += 1) await forward.click();
  await expect(forward).toBeDisabled();
  // フォーカスは画面の外（body）へ落ちず、シートへ戻る。Tab はシートの中の操作へ移り、Escape で閉じる。
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("role"))).toBe("dialog");
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))).toBe(true);
  await page.keyboard.press("Shift+Tab");
  expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))).toBe(true);
  await detail.focus();
  await page.keyboard.press("Escape");
  await expect(detail).toBeHidden();
});

for (const viewport of VIEWPORTS) {
  test(`期待するツールの順を指定でき、順の違い・判定できなかったケースを誤りと分けて出す (${viewport.name})`, async ({
    page,
    mockApi,
  }, testInfo) => {
    // #1845: ツールの順（先頭が最初に呼ぶツール）と、判定の打ち切りの再試行の後の「判定できなかった」。
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    seedFinishedJobs(mockApi);
    const [latest] = mockApi.state.evaluations;
    const results = latest.results as Record<string, unknown>[];
    results[0] = {
      ...results[0],
      case: { ...SET.cases[0], expected_tools: ["rag_chat", "rag_search"], expected_tools_in_order: true },
      tool_calls: ["rag__rag_search", "rag__rag_chat"],
      tool_selection_correct: false,
      tool_order_correct: false,
    };
    results[2] = {
      ...results[2],
      status: "judge_failed",
      judgement: null,
      judge_attempts: 2,
      error: "判定のモデルの応答が、2 回送っても出力の上限で止まりました。回答の誤りではなく、判定できなかったケースです。",
    };
    latest.summary = evaluationSummary(results);
    await page.goto("/evaluation?job=eval-latest");

    const summary = page.getByTestId("evaluation-summary");
    // 判定できなかったケースは合格率の分母から除く（正しい 1 件 / 判定した 2 件）。
    await expect(summary).toContainText("50%");
    await expect(summary).toContainText("うち判定できなかった 1 件（合格率から除く）");
    const table = page.getByRole("table", { name: "ケース別結果" });
    await expect(table.getByRole("row", { name: /expense-deadline/ })).toContainText("順が違う");
    await expect(table.getByRole("row", { name: /register/ })).toContainText("判定できなかった");
    await expectNoPageHorizontalOverflow(page);

    await table.getByRole("button", { name: /取引先を登録して/ }).click();
    const detail = page.getByRole("dialog", { name: "ケースの詳細" });
    await expect(detail.getByTestId("evaluation-judge-retried")).toContainText("2 回送りました");
    await expect(detail).toContainText("回答の誤りではなく、判定できなかったケースです。");
    await page.screenshot({ path: testInfo.outputPath(`evaluation-unjudged-${viewport.name}.png`) });
    await detail.getByRole("button", { name: "閉じる" }).first().click();
    await table.getByRole("button", { name: /経費精算の締め日はいつですか？/ }).click();
    await expect(page.getByRole("dialog", { name: "ケースの詳細" })).toContainText("（この順に呼ぶ）");

    // エディタで順の指定を切り替えて保存する。
    await page.goto(`/evaluation?id=${SET.id}`);
    const orderSwitch = page.getByTestId("evaluation-case-1-tools-order");
    await expect(orderSwitch).toHaveAttribute("aria-checked", "false");
    await expect(orderSwitch).toHaveAccessibleName("書いた順に呼ぶ");
    await expect(orderSwitch).toHaveAccessibleDescription(/書いた順に呼んだかも判定します/);
    await orderSwitch.click();
    await expect(orderSwitch).toHaveAttribute("aria-checked", "true");
    await page.getByRole("button", { name: "保存", exact: true }).first().click();
    await expect(page.getByText("評価セットを保存しました")).toBeVisible();
    const saved = mockApi.lastRequest("PUT", `/api/evaluation-sets/${SET.id}`)?.body as { cases: Record<string, unknown>[] };
    expect(saved.cases.map((item) => item.expected_tools_in_order)).toEqual([true, false, false]);
    await expectNoPageHorizontalOverflow(page);
  });
}

for (const viewport of VIEWPORTS) {
  test(`評価セットをほかの業務 Agent で評価し、2 つの評価をケースごとに比べる (${viewport.name})`, async ({
    page,
    mockApi,
  }, testInfo) => {
    // #1845: 同じ評価ケースを別の業務 Agent で評価し、評価を並べて比べる。
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    seedFinishedJobs(mockApi);

    // エディタで評価する業務 Agent を選ぶと、その業務 Agent で評価する（版の選択もその業務 Agent に従う）。
    await page.goto(`/evaluation?id=${SET.id}`);
    const evaluated = page.locator("#evaluation-set-evaluated-agent");
    await expect(evaluated).toContainText("RAG チャット＋データアシスタント");
    await evaluated.click();
    await page.getByRole("option", { name: "RAG チャットアシスタント" }).click();
    await expect(evaluated).toContainText("RAG チャットアシスタント");
    await expectNoPageHorizontalOverflow(page);
    const actions = page.getByTestId("evaluation-set-actions");
    const startButton = actions.getByRole("button", { name: "評価を開始" });
    if (await startButton.count()) {
      await startButton.click();
    } else {
      await page.getByTestId("evaluation-set-actions-more").click();
      await page.getByRole("menuitem", { name: "評価を開始" }).click();
    }
    await expect(page.getByText("評価を開始しました")).toBeVisible();
    expect(mockApi.lastRequest("POST", "/api/evaluations")?.body).toEqual({
      set_id: SET.id,
      agent_version: "published",
      agent_id: "rag-chat",
    });
    await expect(page.getByTestId("evaluation-progress")).toHaveAttribute("data-status", "completed");
    await expect(page.getByText("経理の評価（RAG チャットアシスタント・v1）")).toBeVisible();

    // 評価を比べる: 基準（前の評価）と比べる評価（ほかの業務 Agent の評価）を選ぶ。
    const compare = page.getByTestId("evaluation-compare");
    await compare.scrollIntoViewIfNeeded();
    await expect(compare.getByText("基準の評価と比べる評価を選ぶと、ケースごとの差を出します。")).toBeVisible();
    await compare.locator("#evaluation-compare-base").click();
    await page.getByRole("option", { name: /RAG チャット＋データアシスタント・v1/ }).click();
    await compare.locator("#evaluation-compare-target").click();
    await page.getByRole("option", { name: /RAG チャットアシスタント/ }).click();
    const summary = compare.getByTestId("evaluation-compare-summary");
    await expect(summary).toContainText("合格率 0% → 67%");
    await expect(summary).toContainText("改善 2 件・悪化 0 件・変化なし 1 件");
    const table = compare.getByRole("table", { name: "評価の比較" });
    await expect(table.getByRole("row", { name: /経費精算の締め日はいつですか？/ })).toContainText("改善");
    await expect(table.getByRole("row", { name: /今月の売上の合計はいくらですか？/ })).toContainText("変化なし");
    const request = mockApi.lastRequest("GET", "/api/evaluations/compare");
    expect(request?.searchParams.get("base_job_id")).toBe("eval-previous");
    expect(request?.searchParams.get("target_job_id")).toBe("eval-3");
    await expectNoPageHorizontalOverflow(page);
    await compare.screenshot({ path: testInfo.outputPath(`evaluation-compare-${viewport.name}.png`) });
  });
}

for (const viewport of VIEWPORTS) {
  test(`評価ケースに問い返しへの答えを持たせ、往復した結果を出す (${viewport.name})`, async ({ page, mockApi }, testInfo) => {
    // #1845: 問い返し（回答前の確認）への答え（共通の ClarificationCard と同じ形）を評価ケースに持つ。
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    seedSet(mockApi);
    await page.goto(`/evaluation?id=${SET.id}`);

    const sales = page.getByTestId("evaluation-case-2");
    await sales.getByRole("button", { name: "答えを追加" }).click();
    const answer = page.getByTestId("evaluation-case-2-answer-1");
    await expect(answer.getByLabel("確認事項の ID")).toBeVisible();
    // 候補も自由入力も無い答えは保存しない（欄にエラーを出す）。
    await page.getByRole("button", { name: "保存", exact: true }).first().click();
    await expect(answer.getByText("選ぶ候補か自由入力のどちらかを入れてください。")).toBeVisible();
    expect(mockApi.lastRequest("PUT", `/api/evaluation-sets/${SET.id}`)).toBeUndefined();

    await answer.getByLabel("選ぶ候補").fill("受注（SALES_ORDERS）, cand-orders");
    await answer.getByLabel("その他（自由入力）").fill("今月の確定分だけ");
    await expectNoPageHorizontalOverflow(page);
    await sales.screenshot({ path: testInfo.outputPath(`evaluation-clarification-editor-${viewport.name}.png`) });
    await page.getByRole("button", { name: "保存", exact: true }).first().click();
    await expect(page.getByText("評価セットを保存しました")).toBeVisible();
    const saved = mockApi.lastRequest("PUT", `/api/evaluation-sets/${SET.id}`)?.body as { cases: Record<string, unknown>[] };
    expect(saved.cases[1].clarification_answers).toEqual([
      { item_id: "", option_ids: ["受注（SALES_ORDERS）", "cand-orders"], other_text: "今月の確定分だけ" },
    ]);
    expect(saved.cases[0].clarification_answers).toEqual([]);

    // 評価すると、答えたケースは往復の数と、送った答えを詳細に出す。
    const actions = page.getByTestId("evaluation-set-actions");
    const startButton = actions.getByRole("button", { name: "評価を開始" });
    if (await startButton.count()) {
      await startButton.click();
    } else {
      await page.getByTestId("evaluation-set-actions-more").click();
      await page.getByRole("menuitem", { name: "評価を開始" }).click();
    }
    await expect(page.getByTestId("evaluation-progress")).toHaveAttribute("data-status", "completed");
    const results = page.getByRole("table", { name: "ケース別結果" });
    await expect(results.getByRole("row", { name: /sales-total/ })).toContainText("問い返しに 1 回答えた");
    await expect(results.getByRole("row", { name: /expense-deadline/ })).not.toContainText("問い返し");
    await results.getByRole("button", { name: /今月の売上の合計はいくらですか？/ }).click();
    const dialog = page.getByRole("dialog", { name: "ケースの詳細" });
    const rounds = dialog.getByTestId("evaluation-clarification-rounds");
    // 1 往復は共通の ClarificationRecord（回答前の確認の履歴の折りたたみ。#1861）。題は往復の番号と実行。
    const round = rounds.getByTestId("evaluation-clarification-round-1");
    const summary = round.locator("summary");
    await expect(summary).toHaveText("1 回目（実行 run-eval-2-ask）");
    await expect(round).toHaveAttribute("open", "");
    const entry = round.getByTestId("evaluation-clarification-round-1-entry");
    await expect(entry.locator("dt")).toHaveText("対象の表: どの表の売上を使いますか？");
    await expect(entry.locator("dd")).toHaveText("受注（SALES_ORDERS）、cand-orders、その他: 今月の確定分だけ");
    await expect(rounds).toContainText("送った答え: 対象の表: 受注（SALES_ORDERS）、cand-orders、今月の確定分だけ");
    await expectNoPageHorizontalOverflow(page);
    await dialog.screenshot({ path: testInfo.outputPath(`evaluation-clarification-detail-${viewport.name}.png`) });
    // 閉じると確認事項を隠し、題（往復の番号）だけを残す。
    await summary.click();
    await expect(round).not.toHaveAttribute("open", "");
    await expect(entry).toBeHidden();
  });
}

for (const viewport of VIEWPORTS) {
  test(`過去の評価は削除せずに残し、サーバー側でページングする (${viewport.name})`, async ({ page, mockApi }) => {
    // #794・#3235: 評価の履歴は件数・期間で消さずに残し、一覧は offset / limit で取得する。
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    seedFinishedJobs(mockApi);
    const [latest] = mockApi.state.evaluations;
    for (let index = 0; index < 102; index += 1) {
      mockApi.state.evaluations.push({ ...latest, id: `eval-old-${index}`, previous_job_id: null, previous_summary: null });
    }
    await page.goto("/evaluation?job=eval-latest");

    const pager = page.getByTestId("evaluation-jobs-pagination");
    await expect(pager).toContainText("1–100 / 104 件");
    await pager.getByRole("button", { name: "次へ" }).click();
    await expect(pager).toContainText("101–104 / 104 件");
    const request = mockApi.lastRequest("GET", "/api/evaluations");
    expect([request?.searchParams.get("offset"), request?.searchParams.get("limit")]).toEqual(["100", "100"]);
    // 表示している評価はそのまま（2 ページ目を見ても変わらない）。
    await expect(page.getByTestId("evaluation-summary")).toContainText("67%");
    await expectNoPageHorizontalOverflow(page);
  });
}

test("Excel から評価ケースを取り込み（確認して置き換え）、テンプレートと書き出しを取得できる", async ({ page, mockApi }, testInfo) => {
  seedSet(mockApi);
  await page.goto("/evaluation?id=evset-seeded");
  await expect(page.getByRole("heading", { name: "経理の評価", level: 1 })).toBeVisible();
  await expect(page.getByTestId("evaluation-cases-toolbar")).toContainText("全 3 件");
  // 形式と上限を枠の中に出す (D-7500)。
  await expect(page.getByTestId("evaluation-set-file-dropzone")).toContainText(".xlsx・50 行・2MB まで");

  await page.getByTestId("evaluation-set-file-input").setInputFiles({
    name: "cases.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from("PK-mock"),
  });
  const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
  await expect(dialog.getByText("評価ケースを置き換えますか?")).toBeVisible();
  await dialog.getByRole("button", { name: "置き換える" }).click();
  await expect(page.getByText("Excel から 2 件を読み込みました。保存すると反映します。")).toBeVisible();
  await expect(page.getByTestId("evaluation-cases-toolbar")).toContainText("全 2 件");
  await expect(page.getByTestId("evaluation-case-1").getByLabel("質問")).toHaveValue("Excel の質問 1");
  await page.screenshot({ path: testInfo.outputPath("evaluation-set-editor.png"), fullPage: true });
  expect(mockApi.lastRequest("POST", "/api/evaluation-sets/parse-xlsx")).toBeDefined();

  // 保存していない変更があるときは評価を始めず、変更を破棄できる。
  await page.getByRole("button", { name: "変更を破棄" }).click();
  await expect(page.getByTestId("evaluation-cases-toolbar")).toContainText("全 3 件");

  await page.getByRole("button", { name: "テンプレートをダウンロード" }).click();
  await expect.poll(() => mockApi.lastRequest("GET", "/api/evaluation-sets/template.xlsx")).toBeDefined();
});

test("終わった評価は結果の Excel をダウンロードでき、失敗したら知らせる。実行中は出さない (#4221)", { tag: "@responsive" }, async ({ page, mockApi }) => {
  seedFinishedJobs(mockApi);
  await page.goto("/evaluation?job=eval-latest");
  const button = page.getByRole("button", { name: "結果 Excel をダウンロード" });
  const downloading = page.waitForEvent("download");
  await button.click();
  expect((await downloading).suggestedFilename()).toBe("経理の評価_結果.xlsx");
  expect(mockApi.lastRequest("GET", "/api/evaluations/eval-latest/results.xlsx")).toBeDefined();
  await expectNoPageHorizontalOverflow(page);
  await page.screenshot({ path: test.info().outputPath("evaluation-results-download.png"), fullPage: true });

  await page.route("**/api/evaluations/eval-latest/results.xlsx", (route) =>
    route.fulfill({ status: 409, json: { detail: "評価が終わっていないため、結果の Excel を作れません。" } }));
  await button.click();
  const failure = page.getByTestId("evaluation-results-download-error");
  await expect(failure).toContainText("結果の Excel をダウンロードできませんでした。");
  await expect(failure).toContainText("評価が終わっていないため、結果の Excel を作れません。");
  // 別の評価へ切り替えたら、前の評価の失敗は残さない。
  await openJob(page, "eval-previous");
  await expect(failure).toHaveCount(0);

  // 評価の失敗は実行状況に、ダウンロードの失敗は評価結果に、1 つずつ出す。
  await page.route("**/api/evaluations/eval-previous/results.xlsx", (route) => route.abort());
  mockApi.state.evaluations[1].status = "failed";
  await page.reload();
  await expect(page.getByTestId("evaluation-progress").getByRole("alert")).toContainText("評価を続けられませんでした");
  await button.click();
  await expect(failure).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("evaluation-results-download-failed.png") });
  await expectNoPageHorizontalOverflow(page);

  mockApi.state.evaluationPollsUntilDone = 1_000;
  mockApi.state.evaluations[0].status = "running";
  await openJob(page, "eval-latest");
  await expect(page.getByTestId("evaluation-progress")).toHaveAttribute("data-status", "running");
  await expect(button).toHaveCount(0);
});

test("Excel の評価ケースに誤りがあれば、行・列・内容を出して取り込まない（#7704）", { tag: "@responsive" }, async ({ page, mockApi }) => {
  seedSet(mockApi);
  mockApi.state.parsedCaseErrors = [
    { row: 3, column: "期待する回答の要点", message: "入力してください。" },
    { row: 5, column: "ツールの順", message: "「順どおり」か空欄にしてください。" },
  ];
  await page.goto("/evaluation?id=evset-seeded");
  const upload = () =>
    page.getByTestId("evaluation-set-file-input").setInputFiles({
      name: "cases.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: Buffer.from("PK-mock"),
    });
  await upload();
  const errors = page.getByTestId("evaluation-set-import-errors");
  await expect(errors).toContainText("cases.xlsx");
  await expect(errors).toContainText("2 件");
  const rows = errors.getByRole("table").locator("tbody tr");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("3 行目・期待する回答の要点");
  await expect(rows.nth(0)).toContainText("入力してください。");
  await expect(rows.nth(1)).toContainText("5 行目・ツールの順");
  // 今のケースは変えない（置き換えの確認も出さない）。
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(page.getByTestId("evaluation-cases-toolbar")).toContainText("全 3 件");
  await expectNoPageHorizontalOverflow(page);

  // 形式の違うファイルを断ったときも、前のファイルの誤りは残さない。
  await page.getByTestId("evaluation-set-file-input").setInputFiles({
    name: "cases.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("mock"),
  });
  await expect(page.getByText("このファイル形式は使用できません。")).toBeVisible();
  await expect(errors).toHaveCount(0);

  // 直したファイルを選ぶと、誤りの一覧は消える。
  await upload();
  await expect(errors).toBeVisible();
  mockApi.state.parsedCaseErrors = [];
  await upload();
  await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: "置き換える" }).click();
  await expect(errors).toHaveCount(0);
  await expect(page.getByTestId("evaluation-cases-toolbar")).toContainText("全 2 件");
});

test("取り込んだ評価ケースが上限を超えたら、操作の行の直下に共有の FormStatus で知らせる（#6183）", { tag: "@responsive" }, async ({ page, mockApi }) => {
  seedSet(mockApi);
  mockApi.state.parsedCases = Array.from({ length: 51 }, (_, index) => ({
    id: `case-${index + 1}`,
    question: `質問 ${index + 1}`,
    expected: `要点 ${index + 1}`,
    expected_tools: [],
  }));
  await page.goto("/evaluation?id=evset-seeded");
  await page.getByTestId("evaluation-set-file-input").setInputFiles({
    name: "cases.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from("PK-mock"),
  });
  const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
  await dialog.getByRole("button", { name: "置き換える" }).click();
  await expect(page.getByTestId("evaluation-cases-toolbar")).toContainText("全 51 件");
  // 手書きの段落ではなく FormStatus（danger のアイコン付き・role="alert"）。
  const status = page.getByRole("alert").filter({ hasText: "評価ケースは 1 回 50 件までです。" });
  await expect(status).toBeVisible();
  await expect(status.locator("svg")).toHaveCount(1);
  await expectNoPageHorizontalOverflow(page);
});

test("保存していない変更があるときは、一覧へ戻る前に確かめる。一覧から評価セットを削除できる", async ({ page, mockApi }) => {
  seedSet(mockApi);
  await page.goto("/evaluation?id=evset-seeded");
  await page.getByLabel("名前").fill("経理の評価（改）");
  await page.getByRole("button", { name: "一覧へ戻る" }).last().click();
  const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
  await expect(dialog.getByText("変更を破棄しますか")).toBeVisible();
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await expect(page.getByLabel("名前")).toHaveValue("経理の評価（改）");

  await page.getByRole("button", { name: "保存", exact: true }).first().click();
  await expect(page.getByText("評価セットを保存しました")).toBeVisible();
  await page.getByRole("button", { name: "一覧へ戻る" }).last().click();
  await expect(page).toHaveURL(/\/evaluation$/);

  await page.getByTestId("evaluation-set-row-actions-evset-seeded").click();
  await page.getByRole("menuitem", { name: "削除" }).click();
  await expect(dialog.getByText("「経理の評価（改）」を削除しますか?")).toBeVisible();
  await dialog.getByRole("button", { name: "削除", exact: true }).click();
  await expect(page.getByText("評価セットを削除しました")).toBeVisible();
  await expect(page.getByText("この業務 Agent の評価セットはまだありません")).toBeVisible();
});

test("読み込み中は経過時間を出す", async ({ page, mockApi }) => {
  seedFinishedJobs(mockApi);
  await page.route("**/api/evaluations/eval-latest", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await route.fallback();
  });
  await page.goto("/evaluation?job=eval-latest");
  await expect(page.getByTestId("evaluation-loading")).toContainText("評価の結果を読み込んでいます");
  await expect(page.getByTestId("evaluation-summary")).toBeVisible();
});

// ---- #810: 評価する版・テンプレートの評価ケース ----------------------------------------------------

function draftAgent(mockApi: MockApi) {
  const agent = mockApi.state.agents.find((item) => item.id === "default");
  if (!agent) throw new Error("default agent missing");
  agent.unpublished_changes = true;
  return agent;
}

for (const viewport of VIEWPORTS) {
  test(`評価する版を選んで始め、版を一覧と概要に出す (${viewport.name})`, async ({ page, mockApi }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    seedSet(mockApi);
    draftAgent(mockApi);
    await page.goto("/evaluation");

    // 公開していない変更があれば、既定は下書き。公開中の版も選べる。
    const version = page.getByTestId("evaluation-version");
    await expect(version).toContainText("下書き（公開していない変更あり）");
    await expectNoPageHorizontalOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`evaluation-version-${viewport.name}.png`), fullPage: true });
    await version.click();
    await page.getByRole("option", { name: "公開中の版（v1）" }).click();
    await expect(version).toContainText("公開中の版（v1）");

    await page.getByTestId("evaluation-set-row-actions-evset-seeded").click();
    await page.getByRole("menuitem", { name: "評価を開始" }).click();
    await expect(page.getByText("評価を開始しました")).toBeVisible();
    expect(mockApi.lastRequest("POST", "/api/evaluations")?.body).toEqual({
      set_id: "evset-seeded",
      agent_version: "published",
    });
    await expect(page.getByTestId("evaluation-summary")).toBeVisible();
    await expect(page.getByText("経理の評価（RAG チャット＋データアシスタント・v1）")).toBeVisible();
    await expect(page.getByRole("table", { name: "過去の評価" }).getByRole("row").nth(1)).toContainText("v1");
  });
}

test("評価セットのエディタでも評価する版を選べる", async ({ page, mockApi }) => {
  seedSet(mockApi);
  draftAgent(mockApi);
  await page.goto("/evaluation?id=evset-seeded");
  await expect(page.getByTestId("evaluation-set-version")).toContainText("下書き（公開していない変更あり）");
  const actions = page.getByTestId("evaluation-set-actions");
  const startButton = actions.getByRole("button", { name: "評価を開始" });
  if (await startButton.count()) {
    await startButton.click();
  } else {
    await page.getByTestId("evaluation-set-actions-more").click();
    await page.getByRole("menuitem", { name: "評価を開始" }).click();
  }
  await expect(page.getByText("評価を開始しました")).toBeVisible();
  expect(mockApi.lastRequest("POST", "/api/evaluations")?.body).toEqual({ set_id: "evset-seeded", agent_version: "draft" });
});

test("業務 Agent は説明の文字で絞り込んで選べる（#7501）", { tag: "@responsive" }, async ({ page, mockApi }) => {
  const base = mockApi.state.agents.find((item) => item.id === "default");
  if (!base) throw new Error("default agent missing");
  mockApi.state.agents.push({
    ...structuredClone(base),
    id: "agent-7501",
    name: "Agent A",
    description: "合成の議事録を要約する",
    created_at: "2999-01-01T00:00:00Z",
  });
  await page.goto("/evaluation");
  const field = page.locator("#evaluation-agent");
  await expect(field).toContainText(String(base.name));
  await field.click();
  const options = page.getByRole("listbox").getByRole("option");
  // 既定の業務 Agent が先頭、ほかは名前の順。
  await expect(options.first()).toHaveAttribute("data-value", "default");
  await expect(options.nth(1)).toHaveAttribute("data-value", "agent-7501");
  await page.getByRole("dialog").getByRole("combobox").fill("議事録");
  await expect(options).toHaveCount(1);
  await expect(options).toContainText("合成の議事録を要約する");
  await options.click();
  await expect(field).toContainText("Agent A");
});

test("評価セットを URL で開いて評価を始めると、一覧の業務 Agent は評価した業務 Agent になる", async ({ page, mockApi }) => {
  // #2589: 業務 Agent の選択が既定（最初に作った業務 Agent）のまま、評価結果だけが別の業務 Agent の評価にならないこと。
  // 一覧は名前の順（#2765）なので、「Agent Z」は先頭に出るが既定ではない（後から作った）。
  const base = mockApi.state.agents.find((item) => item.id === "default");
  if (!base) throw new Error("default agent missing");
  mockApi.state.agents.push({
    ...structuredClone(base),
    id: "agent-2589",
    name: "Agent Z",
    created_at: "2999-01-01T00:00:00Z",
  });
  mockApi.state.evaluationSets.push({ ...structuredClone(SET), id: "evset-2589", agent_id: "agent-2589", name: "評価セット Z" });
  await page.goto("/evaluation?id=evset-2589");
  await expect(page.getByTestId("evaluation-set-version")).toBeVisible();
  const actions = page.getByTestId("evaluation-set-actions");
  const startButton = actions.getByRole("button", { name: "評価を開始" });
  if (await startButton.count()) {
    await startButton.click();
  } else {
    await page.getByTestId("evaluation-set-actions-more").click();
    await page.getByRole("menuitem", { name: "評価を開始" }).click();
  }
  await expect(page.getByText("評価を開始しました")).toBeVisible();
  // 評価セットの欄の業務 Agent の選択（評価結果にも業務 Agent の名前が出るので、選択の欄で確かめる）。
  await expect(page.locator("#evaluation-agent")).toContainText("Agent Z");
  await expect(page.getByText("評価セット Z").first()).toBeVisible();
});

test("公開した版の無い業務 Agent は下書きだけを選べる", async ({ page, mockApi }) => {
  seedSet(mockApi);
  const agent = draftAgent(mockApi);
  agent.published_version = null;
  agent.versions = [];
  await page.goto("/evaluation");
  const version = page.getByTestId("evaluation-version");
  await expect(version).toContainText("下書き（公開していない変更あり）");
  await expect(page.getByText("公開した版が無いため、下書きで評価します。")).toBeVisible();
  await version.click();
  await expect(page.getByRole("option")).toHaveCount(1);
});

test("Agent 管理でない利用者は下書きを選べず、公開中の版を評価する", async ({ page, mockApi }) => {
  // 下書きの評価は下書きの実行と同じく Agent 管理だけ（#2522）。
  seedSet(mockApi);
  draftAgent(mockApi);
  mockApi.setCurrentUser(dbUser({ permissions: ["menu.evaluation"], allowed_agent_ids: ["default"] }));
  await page.goto("/evaluation");
  const version = page.getByTestId("evaluation-version");
  await expect(version).toContainText("公開中の版（v1）");
  await expect(page.getByText("公開中の版を評価します（下書きの評価は Agent 管理か、その業務 Agent の持ち主だけ）。")).toBeVisible();
  await version.click();
  await expect(page.getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Escape");

  await page.getByTestId("evaluation-set-row-actions-evset-seeded").click();
  await page.getByRole("menuitem", { name: "評価を開始" }).click();
  await expect(page.getByText("評価を開始しました")).toBeVisible();
  expect(mockApi.lastRequest("POST", "/api/evaluations")?.body).toEqual({
    set_id: "evset-seeded",
    agent_version: "published",
  });
});

for (const viewport of VIEWPORTS) {
  test(`テンプレートから作った業務 Agent は、評価セットが無ければテンプレートの評価ケースで作れる (${viewport.name})`, async ({
    page,
    mockApi,
  }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const agent = mockApi.state.agents.find((item) => item.id === "default");
    if (!agent) throw new Error("default agent missing");
    agent.template_id = "internal-policy-helpdesk";
    await page.goto("/evaluation");
    await expect(page.getByText("テンプレートの評価ケースで評価セットを作るか、", { exact: false })).toBeVisible();
    await expectNoPageHorizontalOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`evaluation-from-template-${viewport.name}.png`), fullPage: true });
    await page.getByTestId("evaluation-sets-from-template").click();
    await expect(page.getByText("評価セット「社内規程の問い合わせ（テンプレート）」を作りました")).toBeVisible();
    expect(mockApi.lastRequest("POST", "/api/evaluation-sets/from-template")?.body).toEqual({ agent_id: "default" });
    await expect(
      page.getByRole("table", { name: "評価セットの一覧" }).getByRole("row", { name: /社内規程の問い合わせ（テンプレート）/ })
    ).toContainText("1");
  });
}

// #965: ケースの削除と追加・別のページの未入力・前の評価の表示中の最新の評価の終わり。
test("ケースを削除して足しても保存でき、ID の重複は欄で知らせる", async ({ page, mockApi }) => {
  mockApi.state.evaluationSets.push({
    ...structuredClone(SET),
    id: "evset-auto",
    cases: [1, 2, 3].map((number) => ({
      id: `case-${number}`,
      question: `質問 ${number}`,
      expected: "要点",
      expected_tools: [],
    })),
  });
  await page.goto("/evaluation?id=evset-auto");
  await page.getByRole("button", { name: "ケース 1 を削除" }).click();
  await page.getByRole("button", { name: "ケースを追加" }).click();
  const added = page.getByTestId("evaluation-case-3");
  // 空のまま保存すると付く ID（残ったケースの case-3 と重ならない）を placeholder に出す。
  await expect(added.getByLabel("ケース ID")).toHaveAttribute("placeholder", "case-4");
  await added.getByLabel("質問").fill("質問 4");
  await added.getByLabel("期待する回答の要点").fill("要点");

  // 明示した ID の重複は、送らずに欄で知らせる。
  await page.getByTestId("evaluation-case-1").getByLabel("ケース ID").fill("case-3");
  await page.getByRole("button", { name: "保存", exact: true }).first().click();
  await expect(page.getByText("ほかのケースと同じ ID です。")).toHaveCount(2);
  // エラーが出ても、削除は ID の入力欄の行に置く（#7704）。
  const idBox = (await page.getByTestId("evaluation-case-1").getByLabel("ケース ID").boundingBox())!;
  const removeBox = (await page.getByRole("button", { name: "ケース 1 を削除" }).boundingBox())!;
  expect(Math.abs(removeBox.y + removeBox.height / 2 - (idBox.y + idBox.height / 2))).toBeLessThanOrEqual(2);
  const caseBox = (await page.getByTestId("evaluation-case-1").boundingBox())!;
  expect(removeBox.x + removeBox.width).toBeLessThan(caseBox.x + caseBox.width);
  expect(mockApi.requests.filter((request) => request.method === "PUT")).toHaveLength(0);

  await page.getByTestId("evaluation-case-1").getByLabel("ケース ID").fill("case-2");
  await page.getByRole("button", { name: "保存", exact: true }).first().click();
  await expect(page.getByText("評価セットを保存しました")).toBeVisible();
  const saved = mockApi.state.evaluationSets.find((item) => item.id === "evset-auto");
  expect((saved?.cases as { id: string }[]).map((item) => item.id)).toEqual(["case-2", "case-3", "case-4"]);
});

test("画面の外のケースが未入力なら、保存でそのケースまで動いてエラーを出す", async ({ page, mockApi }) => {
  // ケースは上限（50 件）まで 1 ページに出す（#7208）。
  mockApi.state.evaluationSets.push({
    ...structuredClone(SET),
    id: "evset-many",
    cases: Array.from({ length: 50 }, (_, index) => ({
      id: `case-${index + 1}`,
      question: `質問 ${index + 1}`,
      expected: "要点",
      expected_tools: [],
    })),
  });
  await page.goto("/evaluation?id=evset-many");
  await expect(page.getByTestId("evaluation-case-50")).toBeAttached();
  const invalid = page.getByTestId("evaluation-case-26");
  await invalid.getByLabel("質問").fill("");
  await page.getByTestId("evaluation-case-1").scrollIntoViewIfNeeded();
  await expect(invalid).not.toBeInViewport();

  await page.getByRole("button", { name: "保存", exact: true }).first().click();
  await expect(invalid).toContainText("質問を入力してください。");
  await expect(invalid).toBeInViewport();
  expect(mockApi.requests.filter((request) => request.method === "PUT")).toHaveLength(0);
});

test("前の評価を表示している間に最新の評価が終わると、評価を開始できるようになる", async ({ page, mockApi }) => {
  seedFinishedJobs(mockApi);
  const [latest] = mockApi.state.evaluations;
  mockApi.state.evaluations.unshift({ ...structuredClone(latest), id: "eval-running", status: "running", finished_at: null });
  // mock は詳細の取得の回数で評価を終わらせるため、この評価は詳細を取り直しても終わらないようにする。
  mockApi.state.evaluationPollsUntilDone = 1_000;
  await page.goto("/evaluation");
  await openJob(page, "eval-previous");
  const busy = page.getByText("ほかの評価を実行しています。終わってから始めてください。");
  await expect(busy).toBeVisible();

  mockApi.state.evaluations[0].status = "completed";
  mockApi.state.evaluations[0].finished_at = MOCK_NOW;
  await expect(busy).toBeHidden();
  await page.getByTestId("evaluation-set-row-actions-evset-seeded").click();
  await expect(page.getByTestId("evaluation-set-start-evset-seeded")).toBeEnabled();
});


test("承認による未実行を合格率と分け、停止の期待を保存する", { tag: "@responsive" }, async ({ page, mockApi }) => {
  seedFinishedJobs(mockApi);
  const job = mockApi.state.evaluations[0];
  job.previous_job_id = null;
  job.previous_summary = null;
  const results = [{ ...(job.results as EvaluationResultFixture[])[0], status: "approval_blocked", judgement: null,
    blocked_tool_calls: ["synthetic_tool"], executed_tool_calls: [], tool_calls: ["synthetic_tool"],
    error: "承認が必要なツールを実行していないため、回答の合否は判定しません。" }];
  job.results = results;
  job.summary = { ...evaluationSummary(results), total: 1, completed: 1, correct: 0, incorrect: 0, errors: 1, judged_cases: 0, approval_blocked: 1, pass_rate: null, average_score: null };
  await page.goto("/evaluation?job=eval-latest");
  await expect(page.getByText("承認で評価できなかった", { exact: true })).toBeVisible();
  await expect(page.getByText("1 件を合格率の分母から除外", { exact: true })).toBeVisible();
  await expect(page.getByText("承認で未実行（合格率から除く）", { exact: true })).toBeVisible();
  await expectNoPageHorizontalOverflow(page);
  await page.screenshot({ path: test.info().outputPath("evaluation-approval-blocked.png"), fullPage: true });
  await page.goto(`/evaluation?id=${SET.id}`);
  await page.getByTestId("evaluation-case-1-expected-approval").click();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => (mockApi.lastRequest("PUT", `/api/evaluation-sets/${SET.id}`)?.body as { cases?: { expected_approval?: boolean }[] } | undefined)?.cases?.[0]?.expected_approval).toBe(true);
});


test("実行条件の変更で無効になった評価を合格と表示しない", { tag: "@responsive" }, async ({ page, mockApi }) => {
  seedFinishedJobs(mockApi);
  const job = mockApi.state.evaluations[0];
  job.previous_job_id = null;
  job.previous_summary = null;
  job.status = "failed";
  job.error = "評価中に実行条件が変更されました。現在の設定で評価し直してください。";
  const results = [{ ...(job.results as EvaluationResultFixture[])[0], status: "definition_changed", judgement: null, tool_selection_correct: null, error: job.error }];
  job.results = results;
  job.summary = { ...evaluationSummary(results), total: 1, completed: 1, correct: 0, incorrect: 0, errors: 1, unjudged: 1, judged_cases: 0, pass_rate: null, average_score: null };
  await page.goto("/evaluation?job=eval-latest");
  await expect(page.getByText("実行条件の変更で無効", { exact: true })).toBeVisible();
  await expect(page.getByTestId("evaluation-summary")).not.toContainText("100%");
  await expect(page.getByText("うち判定できなかった 1 件（合格率から除く）", { exact: true })).toBeVisible();
  await expect(page.getByText(job.error as string, { exact: true }).first()).toBeVisible();
  await expectNoPageHorizontalOverflow(page);
  await page.getByTestId("evaluation-summary").scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath("evaluation-definition-changed.png"), fullPage: true });
});

test("業務 Agent を読み取れないときは「評価セットはまだありません」と出さない (#4217)", async ({ page, mockApi }) => {
  void mockApi;
  await page.route("**/api/agents", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ data: null, error_messages: ["読み取れませんでした。"], warning_messages: [] }),
        })
      : route.fallback(),
  );

  await page.goto("/evaluation");

  await expect(page.getByRole("alert").filter({ hasText: "読み取れませんでした。" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("この業務 Agent の評価セットはまだありません")).toHaveCount(0);
});


test("詳細の読み取り失敗を対象なしと見せず、再試行で回復する", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  mockApi.state.evaluationSets.push({ id: "synthetic-detail", agent_id: "default", name: "合成の評価セット A", description: "", cases: [], created_by_user_uuid: "local", created_at: MOCK_NOW, updated_at: MOCK_NOW });
  const failure = await failDatabaseReads(page, "/api/evaluation-sets/synthetic-detail");
  await page.goto("/evaluation?id=synthetic-detail");
  const panel = page.getByTestId("evaluationpage-detail-load-failed");
  await expect(panel).toBeVisible();
  // 失敗の間も画面の見出し（PageHeader）を保つ（#5522）。
  await expect(page.getByRole("heading", { name: "品質評価", level: 1 })).toBeVisible();
  await expect(page.getByText("見つかりません", { exact: false })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("detail-read-failure.png") });
  failure.recover();
  await panel.getByRole("button", { name: "再試行", exact: true }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "合成の評価セット A", level: 1 })).toBeVisible();
  await expectNoPageHorizontalOverflow(page);
});

test("評価の自由入力回答は3行で長文を折り返し、Enterで保存せず内部改行を保持する", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  seedSet(mockApi);
  await page.goto(`/evaluation?id=${SET.id}`);
  const item = page.getByTestId("evaluation-case-2");
  await item.getByRole("button", { name: "答えを追加" }).click();
  const field = page.getByTestId("evaluation-case-2-answer-1").getByLabel("その他（自由入力）");
  await expect(field).toHaveJSProperty("tagName", "TEXTAREA");
  await expect(field).toHaveAttribute("rows", "3");
  await expect(field).toHaveCSS("resize", "vertical");
  const text = "合成の回答を折り返して読みます。".repeat(24);
  await field.fill(text);
  await field.press("End");
  await field.press("Enter");
  await field.pressSequentially("合成の最終行。");
  const expected = `${text}\n合成の最終行。`;
  await expect(field).toHaveValue(expected);
  expect(mockApi.lastRequest("PUT", `/api/evaluation-sets/${SET.id}`)).toBeUndefined();
  await field.evaluate(node => { node.scrollTop = node.scrollHeight; });
  expect(await field.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  expect(await field.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await expectNoPageHorizontalOverflow(page);
  await field.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("evaluation-multiline-answer.png"), fullPage: true });
  await page.getByRole("button", { name: "保存", exact: true }).first().click();
  await expect(page.getByText("評価セットを保存しました")).toBeVisible();
  const request = mockApi.lastRequest("PUT", `/api/evaluation-sets/${SET.id}`)?.body as { cases: Array<{ clarification_answers: Array<{ other_text: string }> }> };
  expect(request.cases[1].clarification_answers[0].other_text).toBe(expected);
  await page.reload();
  await expect(page.getByTestId("evaluation-case-2-answer-1").getByLabel("その他（自由入力）")).toHaveValue(expected);
});

// ---- D-7494: 3 製品の「品質評価」で同じにする形（決定を守るテスト） -------------------------------------

for (const viewport of VIEWPORTS) {
  test(`D-7494: 区画の順・見出し・過去の評価の列を 3 製品でそろえる (${viewport.name})`, async ({ page, mockApi }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    seedFinishedJobs(mockApi);
    const [latest, previous] = mockApi.state.evaluations;
    latest.summary = { ...(latest.summary as Record<string, unknown>), trials: 3, cases: 3, total: 9 };
    latest.case_trials = SET.cases.map((item) => ({
      case_id: item.id, question: item.question, trials: 3, judged: 3, passed: 3, missing: 0, rate: 1, pass_at_k: true, pass_hat_k: true, stability: "stable_pass",
    }));
    previous.created_by_user_uuid = "deleted-user";
    await page.goto("/evaluation?job=eval-latest");
    await expect(page.getByTestId("evaluation-summary")).toBeVisible();

    // D-7494: 評価セット → 過去の評価 → 実行状況 → 評価結果 →（安定性）→ ケース別結果 → 比較。
    await expect(page.locator("main").getByRole("heading", { level: 2 })).toHaveText([
      "評価セット", "過去の評価", "実行状況", "評価結果", "ケースごとの安定性", "ケース別結果", "評価を比べる",
    ]);
    await expect(page.locator("label", { hasText: "繰り返し回数" })).toBeVisible();

    const jobs = page.getByRole("table", { name: "過去の評価" });
    if (viewport.width >= 1024) {
      // D-7494: 実行日時 → 評価の対象 → 製品ごとの条件 → 状態 → 件数 → 結果 → 実行者 → 操作。
      await expect(jobs.getByRole("columnheader")).toHaveText([
        "実行日時", "業務 Agent", "評価セット", "版", "状態", "件数", "合格率", "実行者", "操作",
      ]);
      // 件数はケースの数（繰り返した試行は数えない）。
      await expect(page.getByTestId("evaluation-job-row-eval-latest").getByRole("cell").nth(4)).toHaveText("3 件");
    }
    await expect(page.getByTestId("evaluation-job-row-eval-latest")).toContainText("ローカル利用者");
    // 実行者の記録が無い評価は「—」（UUID は出さない）。
    await expect(page.getByTestId("evaluation-job-row-eval-previous")).toContainText("—");
    await expect(page.getByTestId("evaluation-job-row-eval-previous")).not.toContainText("deleted-user");
    await expectNoPageHorizontalOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`evaluation-sections-${viewport.name}.png`), fullPage: true });
  });

  test(`D-7494: 中止は確認してから送り、状態の語と色をそろえる (${viewport.name})`, async ({ page, mockApi }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    seedFinishedJobs(mockApi);
    mockApi.state.evaluationPollsUntilDone = 1_000;
    Object.assign(mockApi.state.evaluations[0], { status: "queued", finished_at: null, started_at: null });
    await page.goto("/evaluation?job=eval-latest");
    const progress = page.getByTestId("evaluation-progress");
    const row = page.getByTestId("evaluation-job-row-eval-latest");
    await expect(progress.locator("[data-status-variant]")).toHaveText("待機中");
    await expect(progress.locator("[data-status-variant]")).toHaveAttribute("data-status-variant", "neutral");
    mockApi.state.evaluations[0].status = "running";
    await expect(progress.locator("[data-status-variant]")).toHaveText("実行中");
    await expect(progress.locator("[data-status-variant]")).toHaveAttribute("data-status-variant", "info");
    // 過去の評価の行も同じ状態になる。
    await expect(row).toContainText("実行中");

    // 実行中の評価は削除できない（理由を出す）。
    await page.getByTestId("evaluation-row-actions-eval-latest").click();
    await expect(page.getByRole("menuitem", { name: "削除" })).toBeDisabled();
    await page.keyboard.press("Escape");

    const cancel = progress.getByRole("button", { name: "中止", exact: true });
    await cancel.click();
    const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
    await expect(dialog).toContainText("評価を中止しますか?");
    await page.screenshot({ path: testInfo.outputPath(`evaluation-cancel-${viewport.name}.png`) });
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    expect(mockApi.lastRequest("POST", "/api/evaluations/eval-latest/cancel")).toBeUndefined();

    await cancel.click();
    await dialog.getByRole("button", { name: "中止する" }).click();
    await expect(page.getByText("評価を中止しました")).toBeVisible();
    await expect(progress).toHaveAttribute("data-status", "cancelled");
    await expect(progress.locator("[data-status-variant]")).toHaveText("中止");
    await expect(progress.locator("[data-status-variant]")).toHaveAttribute("data-status-variant", "neutral");
    await expect(cancel).toHaveCount(0);
    await expect(row).toContainText("中止");
    await expect(page.locator("main")).not.toContainText("取り消し");
    await expectNoPageHorizontalOverflow(page);
  });
}

/** サイドナビで別の画面へ移り、品質評価へ戻る（375px ではナビがドロワー。閉じたセクションは開いてから選ぶ）。 */
async function leaveAndReturn(page: Page) {
  for (const path of ["/runs", "/evaluation"]) {
    const sidebar = await openSidebarNav(page);
    await expandSidebarSections(sidebar);
    await sidebar.locator(`a[href="${path}"]`).click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
  }
}

test("D-7494: 初めて開いたときは何も選ばず、別の画面から戻ると同じタブで見ていた評価を出し、消えていれば外す", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  seedFinishedJobs(mockApi);
  await page.goto("/evaluation");
  const empty = page.getByText("まだ評価結果がありません。");
  await expect(empty).toBeVisible();
  await expect(page).toHaveURL(/\/evaluation$/);
  await expect(page.getByTestId("evaluation-progress")).toHaveCount(0);
  await expect(page.locator("main").getByRole("heading", { level: 2 })).toHaveText(["評価セット", "過去の評価", "評価を比べる"]);
  // 日時は年から出す。
  await expect(page.getByTestId("evaluation-job-row-eval-latest").getByRole("link")).toHaveText(/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/);
  await expectNoPageHorizontalOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("evaluation-unselected.png"), fullPage: true });

  await openJob(page, "eval-previous");
  await expect(page.getByTestId("evaluation-summary")).toContainText("0%");
  await leaveAndReturn(page);
  await expect(page.getByTestId("evaluation-summary")).toContainText("0%");
  await expect(page.getByTestId("evaluation-job-row-eval-previous").getByRole("link")).toHaveAttribute("aria-current", "true");

  await openJob(page, "eval-latest");
  await expect(page.getByTestId("evaluation-summary")).toContainText("67%");
  mockApi.state.evaluations.splice(0, 1);
  await leaveAndReturn(page);
  await expect(empty).toBeVisible();
  await expect(page.getByTestId("evaluation-not-found")).toHaveCount(0);
  await expect(page.getByTestId("evaluation-summary")).toHaveCount(0);
});

test("D-7494: 選んだ評価を URL の ?job= に入れ、URL から開き、無い評価は案内を出す", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  seedFinishedJobs(mockApi);
  await page.goto("/evaluation");
  await openJob(page, "eval-latest");
  await expect(page.getByTestId("evaluation-summary")).toContainText("67%");
  await openJob(page, "eval-previous");
  await expect(page.getByTestId("evaluation-summary")).toContainText("0%");
  await expect(page.getByTestId("evaluation-job-row-eval-previous").getByRole("link")).toHaveAttribute("aria-current", "true");
  await page.goBack();
  await expect(page).toHaveURL(/job=eval-latest$/);
  await expect(page.getByTestId("evaluation-summary")).toContainText("67%");

  await page.goto("/evaluation?job=eval-previous");
  await expect(page.getByTestId("evaluation-summary")).toContainText("0%");

  for (const missing of ["eval-missing", "..%2Fagents", ""]) {
    await page.goto(`/evaluation?job=${missing}`);
    await expect(page.getByTestId("evaluation-not-found")).toContainText("評価が見つかりません。");
    await expect(page.getByTestId("evaluation-summary")).toHaveCount(0);
  }
  await expectNoPageHorizontalOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("evaluation-not-found.png"), fullPage: true });
  // 一覧から選べば、そのまま開ける。
  await openJob(page, "eval-latest");
  await expect(page.getByTestId("evaluation-not-found")).toHaveCount(0);
  await expect(page.getByTestId("evaluation-summary")).toContainText("67%");
});

/** 送った要求の応答を、戻り値を呼ぶまで止める（待つ間の画面の移動を確かめる）。 */
async function holdResponse(page: Page, method: string, path: string) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`**${path}`, async (route) => {
    if (route.request().method() === method) await held;
    return route.fallback();
  });
  return release;
}

async function confirmDeleteJob(page: Page, id: string) {
  await page.getByTestId(`evaluation-row-actions-${id}`).click();
  await page.getByRole("menuitem", { name: "削除" }).click();
  const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
  await dialog.getByRole("button", { name: "削除", exact: true }).click();
}

test("D-7494: 始まる前に別の画面へ移っても引き戻さず、戻ると始めた評価を出す（#7499）", async ({ page, mockApi }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "選択の持ち方は幅で変わらない");
  seedSet(mockApi);
  const release = await holdResponse(page, "POST", "/api/evaluations");
  await page.goto("/evaluation?id=evset-seeded");
  const started = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/api/evaluations"));
  await page.getByTestId("evaluation-set-actions").getByRole("button", { name: "評価を開始" }).click();
  await started;
  const sidebar = await openSidebarNav(page);
  await expandSidebarSections(sidebar);
  await sidebar.locator('a[href="/runs"]').click();
  await expect(page.getByRole("heading", { level: 1, name: "実行履歴" })).toBeVisible();
  release();
  await expect(page.getByText("評価を開始しました")).toBeVisible();
  await expect(page).toHaveURL(/\/runs$/);
  await sidebar.locator('a[href="/evaluation"]').click();
  await expect(page.getByTestId("evaluation-progress")).toBeVisible();
  await expect(page).toHaveURL(/\/evaluation$/);
});

test("D-7494: 削除の応答を待つ間に開いた評価は閉じず、別の画面へ移っても引き戻さない（#7499）", async ({ page, mockApi }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "選択の持ち方は幅で変わらない");
  seedFinishedJobs(mockApi);
  let release = await holdResponse(page, "DELETE", "/api/evaluations/eval-latest");
  await page.goto("/evaluation?job=eval-latest");
  await confirmDeleteJob(page, "eval-latest");
  await openJob(page, "eval-previous");
  release();
  await expect(page.getByTestId("evaluation-job-row-eval-latest")).toHaveCount(0);
  await expect(page).toHaveURL(/\?job=eval-previous$/);
  await expect(page.getByTestId("evaluation-summary")).toContainText("0%");

  release = await holdResponse(page, "DELETE", "/api/evaluations/eval-previous");
  await confirmDeleteJob(page, "eval-previous");
  const sidebar = await openSidebarNav(page);
  await expandSidebarSections(sidebar);
  await sidebar.locator('a[href="/runs"]').click();
  await expect(page.getByRole("heading", { level: 1, name: "実行履歴" })).toBeVisible();
  const deleted = page.waitForResponse((response) => response.request().method() === "DELETE");
  release();
  await deleted;
  await expect(page.getByText("評価を削除しました").last()).toBeVisible();
  await expect(page).toHaveURL(/\/runs$/);
});

test("D-7494: 遅い端末で開いた直後に削除しても、URL から外し、消えた評価を取りに行かない（#7531）", async ({ page, mockApi }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "選択の持ち方は幅で変わらない");
  test.slow();
  seedFinishedJobs(mockApi);
  await page.goto("/evaluation");
  await expect(page.getByTestId("evaluation-job-row-eval-latest")).toBeVisible();
  // URL の変化より画面の描画が遅れる状態を作る。
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 8 });
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/api/evaluations/eval-latest")) sent.push(request.method());
  });
  await openJob(page, "eval-latest");
  await confirmDeleteJob(page, "eval-latest");
  await expect(page.getByTestId("evaluation-job-row-eval-latest")).toHaveCount(0);
  await expect(page).toHaveURL(/\/evaluation$/);
  await expect(page.getByTestId("evaluation-progress")).toHaveCount(0);
  expect(sent.slice(sent.indexOf("DELETE") + 1)).toEqual([]);
});

test("D-7494: 表示中の評価を削除すると何も選ばない状態に戻り、全部消すと空の案内は 1 つだけになる", async ({ page, mockApi }, testInfo) => {
  seedFinishedJobs(mockApi);
  await page.goto("/evaluation");
  const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
  for (const id of ["eval-latest", "eval-previous"]) {
    await openJob(page, id);
    await page.getByTestId(`evaluation-row-actions-${id}`).click();
    await page.getByRole("menuitem", { name: "削除" }).click();
    await dialog.getByRole("button", { name: "削除", exact: true }).click();
    await expect(page.getByTestId(`evaluation-job-row-${id}`)).toHaveCount(0);
    await expect(page).toHaveURL(/\/evaluation$/);
    await expect(page.getByTestId("evaluation-progress")).toHaveCount(0);
  }
  await expect(page.getByText("閲覧できる評価はまだありません。")).toBeVisible();
  await expect(page.getByTestId("evaluation-not-found")).toHaveCount(0);
  await expect(page.getByTestId("evaluation-progress")).toHaveCount(0);
  await expect(page.getByTestId("evaluation-compare")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("evaluation-empty.png"), fullPage: true });
});

test("過去の評価の実行日時は、同じ行のほかの列と文字の大きさと縦の中心がそろう", async ({ page, mockApi }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  seedFinishedJobs(mockApi);
  await page.goto("/evaluation");
  const row = page.getByTestId("evaluation-job-row-eval-latest");
  await expect(row).toBeVisible();
  const offset = await measureRowTitleOffset(row);
  expect(offset.fontSize).toBe(0);
  expect(offset.center).toBeLessThanOrEqual(1);
});
