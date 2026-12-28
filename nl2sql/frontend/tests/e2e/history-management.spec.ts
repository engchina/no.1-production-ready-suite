import { mockRunHistory, runHistoryRow } from "../../../../platform/packages/ui/e2e/run-history-scenario";
import { expectRunValueTypography } from "../../../../platform/packages/ui/e2e/run-value-typography";
import { confirmTraceExplorer, inspectTraceStep } from "../../../../platform/packages/ui/e2e/trace-explorer";
import { syntheticFullCallBody, syntheticCallDetails, syntheticStageDetails } from "../../../../platform/packages/ui/e2e/call-fixture";
// 実行履歴（#1955。UX 契約 run-history.md §7）: 共通の一覧（RunHistoryToolbar → RunHistoryTable → OffsetPagination）と
// `?id=<run_id>` の全幅の詳細。状態は `[data-run-status]` の値で確かめる（文言・色に頼らない）。
import { expectLocalUiFonts } from "./_helpers/local-fonts";
import { expect, test, type Locator, type Page, type Route } from "./_helpers/test";
import { mockDatabaseGateReady, systemAdminMe } from "./_helpers/database-gate";
import { chooseSelectFieldOption } from "./_helpers/select-field";
import { jobProgressEvents, withRecordedTrace } from "./_helpers/job-progress";
import {
  findClippedPlaceholders,
  findIconTextMisalignment,
  findToolbarMisalignment,
  jumpToPage,
  measureHorizontalOverflow,
} from "../../../../platform/packages/ui/e2e/layout-checks";

test.beforeEach(async ({ page }) => mockDatabaseGateReady(page));

// 各主要導線の最終状態で全テキスト・入力欄の字体継承を確認する。
test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status === "skipped") return;
  await expectLocalUiFonts(page);
});

async function fulfillJson(route: Route, data: unknown, status = 200) {
  await route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(status === 200 ? { data } : { detail: data }),
  });
}

type HistoryRecord = Record<string, unknown> & { id: string };

const historyItems: HistoryRecord[] = [
  {
    id: "history-new",
    job_id: "job-new",
    question: "未入金の顧客を確認",
    engine: "select_ai_agent",
    generated_sql: "SELECT CUSTOMER_NAME FROM INVOICES WHERE PAID_AT IS NULL",
    executable_sql: "SELECT CUSTOMER_NAME FROM INVOICES WHERE PAID_AT IS NULL FETCH FIRST 100 ROWS ONLY",
    created_at: "2026-06-22T10:00:00.000Z",
    elapsed_ms: 250,
    generation_elapsed_ms: 180,
    engine_timings: [
      { engine: "select_ai_agent", elapsed_ms: 80, status: "failed", error: "team execution failed" },
      { engine: "enterprise_ai_direct", elapsed_ms: 100, status: "success", error: "" },
    ],
    // 処理の経過は実行の span の木（#3226）。生成の中のモデルの呼び出しの 1 回目は失敗。
    progress_events: jobProgressEvents("history-new", {
      at: "2026-06-22T10:00:00.250Z",
      terminal: "done",
      steps: {
        queue: { status: "done", startedAt: "2026-06-22T10:00:00.000Z", finishedAt: "2026-06-22T10:00:00.010Z" },
        prepare_context: {
          status: "done",
          startedAt: "2026-06-22T10:00:00.010Z",
          finishedAt: "2026-06-22T10:00:00.030Z",
          details: { fields: [{ label: "生成に使った質問", value: "未入金顧客" }] },
        },
        generate_sql: {
          status: "done",
          startedAt: "2026-06-22T10:00:00.030Z",
          finishedAt: "2026-06-22T10:00:00.210Z",
          params: { engine: "select_ai_agent" },
          children: [{ name: "gen_ai.chat", status: "failed", attributes: { "gen_ai.request.model": "test-text-model", "error.type": "TimeoutError" } }],
        },
        safety_check: { status: "done", startedAt: "2026-06-22T10:00:00.210Z", finishedAt: "2026-06-22T10:00:00.225Z", params: { tables: "APP.INVOICES", table_count: 1 } },
        execute_sql: {
          status: "done",
          startedAt: "2026-06-22T10:00:00.225Z",
          finishedAt: "2026-06-22T10:00:00.245Z",
          params: { rows: 2 },
          details: { fields: [{ label: "取得した行数", value: "2 行" }, { label: "列", value: "CUSTOMER_NAME", mono: true }] },
        },
        format_results: { status: "done", startedAt: "2026-06-22T10:00:00.245Z", finishedAt: "2026-06-22T10:00:00.250Z" },
      },
    }),
    feedback_rating: "good",
    profile_id: "finance",
    profile_name: "経理プロファイル",
    rewritten_question: "未入金顧客",
    safety_is_safe: true,
    result_row_count: 2,
    result_columns: ["CUSTOMER_NAME"],
    feedback_comment: "期待通りです",
    actor_user_uuid: "me",
    executed_by_me: true,
    executor_display_name: "システム管理者",
    conversation_owner_display_name: "システム管理者",
    owned_by_me: true,
    kind: "chat",
    session_id: "conversation-finance-1",
    // Select AI Agent（DB の中の呼び出しは計測できない）と Enterprise AI Direct の呼び出しが混ざる実行（#3543）。
    usage: {
      models: ["test-text-model"],
      requests: 2,
      input_tokens: 12000,
      output_tokens: 345,
      total_tokens: 12345,
      cached_input_tokens: null,
      reasoning_output_tokens: null,
      measurement: "partial",
      measured_requests: 1,
      unmeasured_sources: ["select_ai_agent"],
    },
  },
  {
    id: "history-middle",
    question: "請求金額を確認",
    engine: "select_ai",
    generated_sql: "SELECT TOTAL_AMOUNT FROM INVOICES",
    executable_sql: "SELECT TOTAL_AMOUNT FROM INVOICES",
    created_at: "2026-06-22T09:00:00.000Z",
    elapsed_ms: 120,
    feedback_rating: "bad",
    profile_id: "default",
    profile_name: "既定プロファイル",
    rewritten_question: "請求金額一覧",
    safety_is_safe: true,
    result_row_count: 4,
    result_columns: ["TOTAL_AMOUNT"],
    feedback_comment: "集計条件が違います",
    // Select AI だけの実行は数を作らず未計測（#3543）。
    usage: {
      models: [],
      requests: 0,
      input_tokens: 0,
      output_tokens: 0,
      total_tokens: 0,
      measurement: "unmeasured",
      measured_requests: 0,
      unmeasured_sources: ["select_ai"],
    },
    actor_user_uuid: "me",
    executed_by_me: true,
    executor_display_name: "システム管理者",
    conversation_owner_display_name: null,
    owned_by_me: null,
    kind: "query",
  },
  {
    id: "history-old",
    question: "監査ログを削除",
    engine: "select_ai",
    generated_sql: "DELETE FROM AUDIT_LOG",
    executable_sql: "",
    created_at: "2026-06-22T08:00:00.000Z",
    elapsed_ms: 30,
    progress_events: jobProgressEvents("history-old", {
      at: "2026-06-22T08:00:00.030Z",
      terminal: "failed",
      steps: { queue: "done", prepare_context: "done", generate_sql: "done", safety_check: "failed", execute_sql: "skipped", format_results: "done" },
    }),
    feedback_rating: null,
    profile_id: "audit",
    profile_name: "監査プロファイル",
    rewritten_question: "",
    safety_is_safe: false,
    result_row_count: 0,
    result_columns: [],
    feedback_comment: "",
    actor_user_uuid: "me",
    executed_by_me: true,
    executor_display_name: "システム管理者",
    conversation_owner_display_name: null,
    owned_by_me: null,
    kind: "query",
  },
];

/** 記録の日時（固定）の基準の時刻。 */
const MOCK_HISTORY_NOW = Date.parse("2026-06-22T12:00:00.000Z");

function manyItems(count: number): HistoryRecord[] {
  return Array.from({ length: count }, (_, index) => ({
    ...historyItems[1],
    id: `history-${String(index + 1).padStart(3, "0")}`,
    question: `ページ確認の質問 ${index + 1}`,
    // 期間の既定（過去 24 時間）に入る日時（MOCK_HISTORY_NOW と同じ日）。
    created_at: new Date(Date.UTC(2026, 5, 22, 0, 0, count - index)).toISOString(),
  }));
}

interface MockOptions {
  items?: readonly HistoryRecord[];
}

async function mockHistory(page: Page, options: MockOptions = {}) {
  const items = options.items ?? historyItems;
  await page.route("**/api/nl2sql/history**", async (route) => {
    const url = new URL(route.request().url());
    const detail = /\/api\/nl2sql\/history\/([^/?]+)$/.exec(url.pathname);
    if (detail) {
      const item = items.find((entry) => entry.id === decodeURIComponent(detail[1]));
      // 処理の経過（span）は mock の span の表に書き、行の処理の経過の API が返す（#3226 の案 A）。
      return item ? fulfillJson(route, withRecordedTrace(item.id, item)) : fulfillJson(route, "実行履歴が見つかりません。", 404);
    }
    return route.fallback();
  });
  // 一覧は 3 製品で共有する記録（#7353）。記録の日時は固定なので、期間の既定（過去 24 時間）に入る時刻へずらす。
  return mockRunHistory(page, items.map((item) => {
    const usage = item.usage as { models: string[]; total_tokens: number; measurement: string } | undefined;
    const runStatus = item.run_status as string | undefined;
    return runHistoryRow({
      product: "nl2sql",
      run_id: item.id,
      kind: item.kind === "query" ? "sql_generation" : "mcp",
      status: runStatus
        ? ({ cancelled: "cancelled", needs_clarification: "waiting", unanswerable: "failed" }[runStatus] ?? "failed")
        : item.safety_is_safe ? "succeeded" : "blocked",
      question: String(item.question),
      target_name: String(item.profile_name),
      models: usage?.models ?? [],
      total_tokens: usage && usage.measurement !== "unmeasured" ? usage.total_tokens : null,
      usage_measurement: usage?.measurement ?? null,
      executed_by_me: item.executed_by_me !== false,
      executor_display_name: String(item.executor_display_name ?? ""),
      started_at: new Date(Date.parse(String(item.created_at)) + Date.now() - MOCK_HISTORY_NOW).toISOString(),
      elapsed_ms: Number(item.elapsed_ms),
    });
  }));
}

function table(page: Page) {
  return page.getByTestId("run");
}

function row(page: Page, id: string) {
  return page.getByTestId(`run-row-${id}`);
}

function titleLink(page: Page, question: string) {
  return page.getByRole("link", { name: `${question}（詳細を開く）` });
}

/** 375px は絞り込みをシートにまとめる（3 つ以上）。広い画面はツールバーの中の選択欄。 */
async function chooseFilter(page: Page, name: "status" | "kind" | "period" | "executor", value: string) {
  const toolbar = page.getByTestId("run-list-toolbar");
  const sheetMode = (await toolbar.getAttribute("data-list-toolbar-filters-layout")) === "sheet";
  if (sheetMode) await toolbar.getByRole("button", { name: /^絞り込み/ }).click();
  await chooseSelectFieldOption(page.getByTestId(`run-list-toolbar-${name}`), value);
  if (sheetMode) await page.keyboard.press("Escape");
}

async function expectAlignedHeader(page: Page) {
  const title = await page.getByRole("heading", { level: 1 }).boundingBox();
  const card = await page.getByTestId("run-list-toolbar").locator("xpath=ancestor::*[@data-card][1]").boundingBox();
  expect(title).not.toBeNull();
  expect(card).not.toBeNull();
  expect(Math.abs(title!.x - card!.x)).toBeLessThanOrEqual(1);
}

test("実行履歴は共通の表で質問・状態・種類・開始日時・所要時間を並べ、状態を data-run-status で示す", { tag: "@responsive" }, async ({ page, isMobile }, testInfo) => {
  await mockHistory(page);
  await page.goto("/history");
  await expect(page.getByRole("heading", { level: 1, name: "実行履歴" })).toBeVisible();
  await expect(table(page).locator("[data-run-id]")).toHaveCount(3);
  // 期間の既定は過去 24 時間（#7189）。期間で絞っているので件数は「N 件（全 M 件）」。
  await expect(page.getByTestId("run-list-toolbar").locator("[data-list-count]")).toHaveText("3 件（全 3 件）");

  const newRow = row(page, "history-new");
  await expect(newRow.locator("[data-run-status]:visible")).toHaveAttribute("data-run-status", "succeeded");
  await expect(row(page, "history-old").locator("[data-run-status]:visible")).toHaveAttribute("data-run-status", "blocked");
  await expect(newRow).toContainText("経理プロファイル");
  // 実行者の列は、他の人の実行が見えない利用者には出さない（#1954。この一覧は自分の実行だけ）。
  await expect(table(page).getByRole("columnheader", { name: "実行者" })).toHaveCount(0);
  const compact = newRow.locator("[data-run-history-compact-meta]");
  if (isMobile) {
    // 375px は題名と操作の 2 列で、状態・日時・所要時間・種類を題名の下の 1 行にまとめる。
    await expect(compact).toBeVisible();
    await expect(compact).toContainText("MCP");
    await expect(table(page).getByRole("columnheader", { name: "状態" })).toBeHidden();
  } else {
    await expect(compact).toBeHidden();
    for (const header of ["質問", "状態", "種類", "モデル", "トークン数", "開始日時", "所要時間"]) {
      await expect(table(page).getByRole("columnheader", { name: header, exact: true })).toBeVisible();
    }
    await expect(newRow).toContainText("MCP");
    await expect(row(page, "history-middle")).toContainText("SQL 生成");
  }
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
  expect(await findToolbarMisalignment(page)).toEqual([]);
  expect(await findClippedPlaceholders(page)).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath("history-list.png"), fullPage: true });
});

test("実行の詳細はチャットの往復だけ「会話を開く」を出し、再実行は出さない (#2343)", { tag: "@responsive" }, async ({ page }) => {
  let permissions = ["menu.history"];
  await page.route("**/api/auth/me", (route) => fulfillJson(route, {
    ...systemAdminMe, is_system_admin: false, role_codes: ["ANALYST"], permissions,
  }));
  await mockHistory(page);
  await page.goto("/history");
  await expect(table(page).locator("[data-run-id]")).toHaveCount(3);
  // 一覧の行にも再実行を置かない（RAG の実行履歴と同じ）。
  await expect(page.getByTestId("run-row-actions-history-new")).toHaveCount(0);
  await titleLink(page, "未入金の顧客を確認").click();
  await expect(page.getByTestId("history-detail-summary")).toBeVisible();
  await expect(page.getByRole("button", { name: "この質問で再実行" })).toHaveCount(0);
  // チャットを開けない利用者には「会話を開く」も出さない。
  await expect(page.getByTestId("history-detail-open-chat")).toHaveCount(0);

  permissions = ["menu.history", "menu.chat", "menu.query"];
  await page.reload();
  const openChat = page.getByTestId("history-detail-open-chat");
  await expect(openChat).toHaveText("会話を開く");
  // 読み上げ名は見えている文言で始める（WCAG 2.5.3 Label in Name。#4558）。
  await expect(openChat).toHaveAccessibleName("会話を開く（この実行のチャット）");
  await expect(openChat).toHaveAttribute("href", /\/previous-chat\?profile_id=finance&conversation_id=conversation-finance-1&job_id=job-new$/);
  await expect(page.getByRole("button", { name: "この質問で再実行" })).toHaveCount(0);

  // チャットの実行に「SQL 生成で開く」は出さない（どちらか 1 つ。#3309）。
  await expect(page.getByTestId("history-detail-open-query")).toHaveCount(0);

  // SQL 生成の画面の実行は、開く元の会話が無いので「会話を開く」は出さず、本人の実行は「SQL 生成で開く」（#3309）。
  await page.getByRole("button", { name: "実行履歴の一覧へ戻る" }).click();
  await titleLink(page, "請求金額を確認").click();
  await expect(page.getByTestId("history-detail-summary")).toBeVisible();
  await expect(page.getByTestId("history-detail-open-chat")).toHaveCount(0);
  await expect(page.getByTestId("history-detail-open-query")).toHaveAccessibleName("SQL 生成で開く（この実行の質問と条件を入れる）");
  await expect(page.getByTestId("history-detail-open-query")).toHaveAttribute(
    "href",
    /\/query\?question=%E8%AB%8B%E6%B1%82%E9%87%91%E9%A1%8D%E3%82%92%E7%A2%BA%E8%AA%8D&engine=select_ai&profile_id=default$/
  );
  // SQL 生成の画面の権限が無ければ出さない。
  permissions = ["menu.history", "menu.chat"];
  await page.reload();
  await expect(page.getByTestId("history-detail-summary")).toBeVisible();
  await expect(page.getByTestId("history-detail-open-query")).toHaveCount(0);
});

test("詳細は題名のリンクで ?id= の全幅の画面に開き、一覧へ戻ると条件・ページ・開いた行が戻る", { tag: "@responsive" }, async ({ page }) => {
  const items = manyItems(140);
  const { requests } = await mockHistory(page, { items });
  await page.goto("/history");
  await jumpToPage(page.getByTestId("run-history-pagination"), 2);
  await expect.poll(() => requests.at(-1)?.get("offset")).toBe("100");
  await chooseFilter(page, "status", "succeeded");
  await jumpToPage(page.getByTestId("run-history-pagination"), 2);
  await expect.poll(() => requests.at(-1)?.get("offset")).toBe("100");

  const target = items[110];
  const link = titleLink(page, String(target.question));
  // 題名は href 付きのリンク（新しいタブで開ける）。
  await expect(link).toHaveAttribute("href", `/history?id=${target.id}`);
  await link.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/history\\?id=${target.id}$`));
  await expect(page.getByRole("heading", { level: 1, name: "実行の詳細" })).toBeVisible();
  await expect(page.getByTestId("run-list-toolbar")).toHaveCount(0);

  await page.getByRole("button", { name: "実行履歴の一覧へ戻る" }).click();
  await expect(page).toHaveURL(/\/history$/);
  await expect(link).toBeVisible();
  // 同じ条件・同じページのまま。
  await expect(page.getByTestId("run-history-pagination")).toContainText("101–140 / 140 件");
  await expect(page.getByTestId("run-list-toolbar-status").or(page.getByTestId("run-list-toolbar").getByRole("button", { name: /^絞り込み（1）/ })).first()).toBeVisible();
  await expect(link).toHaveAttribute("aria-current", "true");

  // ブラウザの戻る・進むでも同じ。
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1, name: "実行の詳細" })).toBeVisible();
  await page.goForward();
  await expect(link).toBeVisible();

  // URL を直接開ける（再読み込みの後も詳細）。
  await page.goto(`/history?id=${target.id}`);
  await expect(page.getByTestId("history-detail-summary")).toContainText(String(target.question));
  await page.getByRole("button", { name: "実行履歴の一覧へ戻る" }).click();
  await expect(page).toHaveURL(/\/history$/);
  await expect.poll(() => requests.at(-1)?.get("offset")).toBe("100");
  expect(requests.at(-1)?.get("status")).toBe("succeeded");
});

test("詳細は概要 → 処理の経過（処理の詳細を含む）→ SQL と結果 → フィードバックを 1 枚に並べ、段は Enter で開閉できる", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockHistory(page);
  await page.goto("/history?id=history-new");
  const detail = page.locator("[data-run-detail]");
  await expect(detail).toBeVisible();
  const order = await detail.evaluate((node) =>
    Array.from(node.children).map((child) => child.getAttribute("data-testid"))
  );
  expect(order).toEqual([
    "history-detail-summary",
    "history-detail-timeline",
    "history-detail-sql",
    "history-detail-feedback",
  ]);
  const summary = page.getByTestId("history-detail-summary");
  await expect(summary).toBeVisible();
  await expect(summary.locator("[data-run-status]")).toHaveCount(0);
  await expect(summary.locator("[data-run-summary-heading] [data-status-variant]")).toHaveCount(0);
  await expect(summary.locator('[data-run-fact="runId"] dd')).toHaveText("history-new");
  await expect(summary.locator('[data-run-fact="target"] dd')).toHaveText("経理プロファイル");
  await expect(summary.locator('[data-run-fact="startedAt"] time')).toHaveAttribute("datetime", "2026-06-22T10:00:00.000Z");

  // 処理の経過: 既定は「N ステップ・合計 M 秒」の 1 行に閉じる（回答の根拠・チャットの処理の経過と同じ開閉。#2473）。
  // 開くとチャットの処理の経過と同じ span の木（#3226）。実行の全体は行にせず、生成の中のモデルの呼び出しは入れ子。
  const timeline = page.getByTestId("history-detail-timeline");
  const timelineSummary = page.getByTestId("history-detail-timeline-summary");
  await expect(timelineSummary).toContainText("7 ステップ・合計");
  await expect(timeline.locator("details[data-run-timeline-section]")).not.toHaveAttribute("open", "");
  await expect(timeline.locator("[data-run-timeline-step]").first()).toBeHidden();
  await timelineSummary.click();
  const rows = timeline.locator("[data-run-timeline-step]");
  await expect(rows).toHaveCount(7);
  await expect(rows.nth(0)).toContainText("処理を開始しました");
  await expect(rows.nth(2)).toContainText("SQL を生成しました");
  // 「トレースの詳細」の 2 つ目の表示は無い。Trace ID は処理の詳細に出す。
  await expect(timeline.getByText("トレースの詳細")).toHaveCount(0);
  await expect(timeline.locator("[data-trace-id-row]")).toHaveCount(1);
  const failed = rows.nth(3);
  await expect(failed).toHaveAttribute("data-status", "failed");
  await expect(failed).toContainText("モデルを呼び出す（用途の記録なし）");
  await inspectTraceStep(page, timeline, (await failed.getAttribute("data-run-timeline-step"))!);
  await expect(page.locator("[data-trace-technical]")).toContainText("Span name");
  await page.getByRole("button", {name: "経過に戻る", exact: true}).click();
  const toggle = rows.nth(1).locator("[data-run-timeline-toggle]");
  const expanded = await toggle.getAttribute("aria-expanded");
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", expanded === "true" ? "false" : "true");
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", expanded ?? "false");
  // 段の詳細（#2294）: 記録の値（書き換えた質問・行数と列）と span の名前。既定で閉じる。
  const prepare = rows.nth(1);
  const prepareToggle = prepare.locator("[data-run-timeline-toggle]");
  await expect(prepareToggle).toHaveAttribute("aria-expanded", "false");
  // 開閉の印は行の文字の大きさ（実行の詳細は md の 14px）にそろえる（#2338。lucide の既定の 24px にしない）。
  const chevron = await prepareToggle.evaluate((button) => {
    const svg = button.querySelector("svg");
    return { size: svg ? Number.parseFloat(getComputedStyle(svg).height) : 0, font: Number.parseFloat(getComputedStyle(button).fontSize) };
  });
  expect(chevron.size).toBeCloseTo(chevron.font, 1);
  await prepareToggle.click();
  await expect(prepare.locator("[data-run-timeline-details]")).toContainText("生成に使った質問");
  // 文字の横のアイコン（状態・開閉の印・処理の詳細）は、文字の 1 行目の中心にそろえる（#2371）。
  expect(await findIconTextMisalignment(page, { root: "[data-run-detail]" })).toEqual([]);
  const execute = rows.nth(5);
  await execute.locator("[data-run-timeline-toggle]").click();
  await expect(execute.locator("[data-run-timeline-details]")).toContainText("2 行");
  await expect(execute.locator("[data-run-timeline-details]")).toContainText("CUSTOMER_NAME");

  // SQL と結果: 実行した SQL とコピー、結果の要約（行数・列）。
  const sql = page.getByTestId("history-detail-sql");
  await expect(sql.getByTestId("history-detail-sql-code")).toContainText("FETCH FIRST 100 ROWS ONLY");
  await expect(sql.getByRole("button", { name: "SQL をコピー" })).toBeVisible();
  await expect(sql.locator('[data-run-fact="columns"]')).toContainText("CUSTOMER_NAME");
  await expect(page.getByTestId("history-detail-feedback")).toContainText("期待通りです");
  // 処理の詳細（呼び出し元・生成した SQL・エンジンの試行）は、処理の経過の節の中のタイムラインの後ろに既定で閉じて置く
  // （チャットの処理の経過と同じ名前・部品・位置。ページの末尾に別の節として出さない。#2325）。
  const technical = timeline.getByTestId("history-detail-technical");
  const processDetails = page.getByTestId("history-detail-process-details");
  await expect(processDetails).toHaveText("処理の詳細");
  await expect(page.getByText("技術的な詳細", { exact: true })).toHaveCount(0);
  const lastStepBox = await timeline.locator("[data-run-timeline-step]").last().boundingBox();
  const detailsBox = await processDetails.boundingBox();
  expect(lastStepBox && detailsBox && detailsBox.y > lastStepBox.y).toBeTruthy();
  await expect(technical.getByTestId("history-detail-generated-sql")).toBeHidden();
  await processDetails.click();
  await expect(technical.getByTestId("history-detail-generated-sql")).toHaveCount(0);
  await expect(technical.locator("[data-process-identifier]")).toHaveCount(3);
  await expect(technical.locator("[data-run-used-models]")).toBeVisible();
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (value: string) => { document.documentElement.dataset.copiedId = value; } } }));
  const messageRow = technical.locator('[data-process-identifier="回答メッセージ ID"]');
  const messageId = await messageRow.locator("span.font-mono").textContent();
  await messageRow.getByRole("button", { name: "回答メッセージ ID をコピー", exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.copiedId)).toBe(messageId);
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: testInfo.outputPath("history-detail.png"), fullPage: true });
});

test("一覧の token の列と詳細の概要は、記録した利用量・一部計測・未計測（Select AI・記録なし）を RAG と同じ形で出す（#3543）", { tag: "@responsive" }, async ({ page, isMobile }, testInfo) => {
  await mockHistory(page);
  await page.goto("/history");
  await expect(table(page).locator("[data-run-id]")).toHaveCount(3);
  const usageHeader = table(page).getByRole("columnheader", { name: "トークン数", exact: true });
  const headings = await table(page).locator("thead th").allTextContents();
  expect(headings.indexOf("トークン数")).toBe(headings.indexOf("モデル") + 1);
  const models = row(page, "history-new").locator(":scope > th, :scope > td").nth(headings.indexOf("モデル"));
  if (isMobile) {
    // 狭い画面では token の列を出さない（共通の一覧と同じ。詳細の概要で読む）。
    await expect(usageHeader).toBeHidden();
  } else {
    await expect(usageHeader).toBeVisible();
    await expect(models).toContainText("test-text-model");
    await expect(row(page, "history-new")).toContainText("12,345");
    await expect(row(page, "history-new")).not.toContainText("token");
    await expect(row(page, "history-new").locator("[data-run-usage-note]")).toHaveText("一部計測");
    // Select AI だけの実行と、記録の無い行は数を作らず未計測（0 token と出さない）。
    for (const id of ["history-middle", "history-old"]) {
      await expect(row(page, id).locator("[data-run-usage-note]")).toHaveText("未計測");
      await expect(row(page, id)).not.toContainText("0 トークン");
    }
  }

  await titleLink(page, "未入金の顧客を確認").click();
  const summary = page.getByTestId("history-detail-summary");
  const fact = (id: string) => summary.locator(`[data-run-fact="${id}"] dd`);
  await expect(fact("model")).toHaveText("test-text-model");
  await expect(fact("tokens")).toHaveText("12,345 トークン（一部計測）");
  await expect(summary.locator('[data-run-fact="tokens"] dt')).toHaveText("トークン数");
  for (const theme of ["light", "dark"]) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    await expect(fact("modelCalls")).toHaveText("2 回（うち 1 回を計測。入力 12,000 / 出力 345 トークン）");
    await summary.screenshot({ path: testInfo.outputPath(`token-labels-${theme}.png`) });
  }
  await expect(fact("modelCalls")).toHaveText("2 回（うち 1 回を計測。入力 12,000 / 出力 345 トークン）");
  await expect(fact("unmeasuredCalls")).toHaveText("Select AI Agent（データベースの中で呼ぶモデル）");
  // 並びは RAG の概要と同じ（モデル → token → モデルの呼び出し）。
  const order = await summary.locator("[data-run-fact]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-run-fact")));
  expect(order.slice(order.indexOf("model"), order.indexOf("model") + 4)).toEqual(["model", "tokens", "modelCalls", "unmeasuredCalls"]);
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
  await summary.screenshot({ path: testInfo.outputPath("history-detail-usage-partial.png") });

  await page.goto("/history?id=history-middle");
  await expect(fact("tokens")).toHaveText("未計測");
  await expect(fact("modelCalls")).toHaveText("未計測");
  await expect(fact("unmeasuredCalls")).toHaveText("Select AI（データベースの中で呼ぶモデル）");
  await expect(summary.locator('[data-run-fact="model"]')).toHaveCount(0);
  await summary.screenshot({ path: testInfo.outputPath("history-detail-usage-select-ai.png") });

  await page.goto("/history?id=history-old");
  await expect(fact("tokens")).toHaveText("未計測");
  await expect(fact("modelCalls")).toHaveText("未計測");
  await expect(summary.locator('[data-run-fact="unmeasuredCalls"]')).toHaveCount(0);
});

test("ブロックした実行は概要に理由を出し、無い実行・見えない実行は「この実行は見つかりません」", async ({ page }) => {
  await mockHistory(page);
  await page.goto("/history?id=history-old");
  const summary = page.getByTestId("history-detail-summary");
  await expect(summary).toBeVisible();
  await expect(summary.locator("[data-run-status]")).toHaveCount(0);
  await expect(summary.locator("[data-run-summary-heading] [data-status-variant]")).toHaveCount(0);
  await expect(page.getByTestId("history-detail-blocked")).toContainText("安全性の判定で SQL の実行を止めました");
  await page.getByTestId("history-detail-timeline-summary").click();
  await expect(
    page.getByTestId("history-detail-timeline").locator("[data-run-timeline-step]").filter({ hasText: "SQL の種類と参照範囲を検査できませんでした" })
  ).toHaveAttribute("data-status", "failed");
  await expect(summary.locator('[data-run-fact="rows"] dd')).toHaveText("未実行");

  await page.goto("/history?id=missing-run");
  await expect(page.getByTestId("history-detail-not-found")).toContainText("この実行は見つかりません");
  // 灰色の地に直接置かず、白い箱（共有の Card）に入れる（#6248）。
  await expect(page.getByTestId("history-detail-not-found")).toHaveAttribute("data-card", "");
  await page.getByTestId("history-detail-not-found").getByRole("button", { name: "一覧へ戻る" }).click();
  await expect(page).toHaveURL(/\/history$/);
  await expect(table(page).locator("[data-run-id]")).toHaveCount(3);
});

test("詳細の読み込みに失敗したら再試行付きの失敗を出し、前の内容があれば残す", async ({ page }) => {
  await mockHistory(page);
  let failing = true;
  // 後から登録した route が先に呼ばれる（mockHistory の成功の応答を上書きする）。
  await page.route("**/api/nl2sql/history/history-new", (route) =>
    failing ? fulfillJson(route, "実行の詳細を取得できません。", 503) : route.fallback(),
  );
  await page.goto("/history?id=history-new");
  const error = page.getByTestId("history-detail-error");
  const alert = error.getByRole("alert");
  await expect(alert).toContainText("実行の詳細を取得できません。");
  await expect(alert).toHaveAttribute("data-failure-layout", "region");
  await expect(alert.locator("details")).not.toHaveAttribute("open", "");
  await expect(page.getByTestId("history-detail-not-found")).toHaveCount(0);
  failing = false;
  await error.getByRole("button", { name: "再試行" }).click();
  await expect(page.getByTestId("history-detail-summary")).toBeVisible();
  await expect(error).toHaveCount(0);

  failing = true;
  await page.getByRole("button", { name: "最新情報を取得", exact: true }).click();
  const stale = page.locator("[data-failure-kind]");
  await expect(stale).toContainText("時点の内容を表示しています");
  await expect(page.getByTestId("history-detail-summary")).toBeVisible();
  await expect(error).toHaveCount(0);
});

for (const theme of ["light", "dark"] as const) {
  test(`実行履歴の一覧と詳細は 1280 / 1920 / 375px で横にあふれず、見出しと本文の左端がそろう: ${theme}`, { tag: "@responsive" }, async ({ page, isMobile }, testInfo) => {
    await page.addInitScript((value) => {
      localStorage.setItem("production-ready-suite.ui", JSON.stringify({ state: { theme: value }, version: 0 }));
    }, theme);
    const long = {
      ...historyItems[0],
      id: "history-long",
      question: "対象テーブル：VERY_LONG_UNBROKEN_IDENTIFIER_WITHOUT_SPACES_0123456789_ABCDEFGHIJKLMNOPQRSTUVWXYZ の売上を地域別・月別に集計して前年同月比も出す",
      profile_name: "プロファイル_WITH_A_VERY_LONG_UNBROKEN_IDENTIFIER_0123456789",
      executable_sql: `SELECT "VERY_LONG_UNBROKEN_FILTER_IDENTIFIER_0123456789" FROM "V_EMP_DEPT"`,
    };
    await mockHistory(page, { items: [long, ...historyItems.slice(1)] });
    await page.goto("/history");
    await expect(page.locator("html")).toHaveCSS("color-scheme", theme);
    for (const width of isMobile ? [375] : [1280, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(table(page).locator("[data-run-id]")).toHaveCount(3);
      expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
      await expectAlignedHeader(page);
      await page.screenshot({ path: testInfo.outputPath(`history-list-${theme}-${width}.png`), fullPage: true });
      await titleLink(page, String(long.question)).click();
      await expect(page.getByTestId("history-detail-summary")).toBeVisible();
      expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
      await page.screenshot({ path: testInfo.outputPath(`history-detail-${theme}-${width}.png`), fullPage: true });
      await page.getByRole("button", { name: "実行履歴の一覧へ戻る" }).click();
    }
  });
}

test("最初の Tab で本文へスキップでき、一覧の題名のリンクへキーボードで届く", async ({ page }) => {
  await mockHistory(page);
  await page.goto("/history");
  await expect(table(page).locator("[data-run-id]")).toHaveCount(3);
  await page.keyboard.press("Tab");
  await expect(page.locator(":focus")).toHaveText(/本文へスキップ/);
  const link: Locator = titleLink(page, "未入金の顧客を確認");
  for (let index = 0; index < 30; index += 1) {
    if (await link.evaluate((node) => node === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(link).toBeFocused();
});

/** 停止で終わった実行の行（#3348。SQL・実行結果・評価を持たない）。 */
function cancelledItem(id: string, cancellation: Record<string, unknown>): HistoryRecord {
  return {
    ...historyItems[1],
    id,
    question: `停止した質問 ${id}`,
    generated_sql: "",
    executable_sql: "",
    rewritten_question: "",
    feedback_rating: null,
    feedback_comment: "",
    result_row_count: 0,
    result_columns: [],
    created_at: "2026-06-23T10:00:00.000Z",
    kind: "mcp",
    run_source: "mcp",
    run_status: "cancelled",
    cancellation: { actor_recorded: true, by_me: false, api_key_name: "", ...cancellation },
  };
}

const CANCELLED_ITEMS = [
  cancelledItem("history-cancel-mcp", { via: "mcp", actor_display_name: "管理 花子", api_key_name: "合成のキー A" }),
  cancelledItem("history-cancel-agent", { via: "agent_run", actor_display_name: "システム管理者", by_me: true }),
  cancelledItem("history-cancel-screen", { via: "screen", actor_display_name: "" }),
];

for (const [id, text] of [
  ["history-cancel-mcp", "管理 花子 · MCP（合成のキー A）"],
  ["history-cancel-agent", "自分 · Agent の実行から"],
  ["history-cancel-screen", "削除済みのユーザー · 画面"],
] as const) {
  test(`停止した実行の詳細は概要に取り消した人と入口を出し、SQL と結果の節を出さない (${id})`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    await mockHistory(page, { items: [...CANCELLED_ITEMS, ...historyItems] });
    await page.goto(`/history?id=${id}`);
    const summary = page.getByTestId("history-detail-summary");
    const fact = summary.locator('[data-run-fact="cancellation"]');
    await expect(fact.locator("dt")).toHaveText("取消");
    await expect(fact.locator("dd")).toHaveText(text);
    const order = await summary.locator("[data-run-fact]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-run-fact")));
    expect(order.indexOf("cancellation")).toBeGreaterThan(order.indexOf("executor"));
    expect(order.indexOf("cancellation")).toBeLessThan(order.indexOf("target"));
    await expect(summary.locator('[data-run-fact="rows"] dd')).toHaveText("未実行");
    await expect(page.getByTestId("history-detail-sql")).toHaveCount(0);
    await expect(page.getByTestId("history-detail-feedback")).toHaveCount(0);
    expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
    if (id === "history-cancel-mcp") {
      await summary.screenshot({ path: testInfo.outputPath(`history-cancel-${testInfo.project.name}.png`) });
      if (process.env.E2E_SCREENSHOT_DIR) {
        await summary.screenshot({ path: `${process.env.E2E_SCREENSHOT_DIR}/nl2sql-history-cancellation-${testInfo.project.name}.png` });
      }
    }
  });
}

/** MCP の SQL の生成前の確認で SQL を作らずに終えた行（#6030。SQL・実行結果・評価を持たない）。 */
function unexecutedItem(id: string, runStatus: "needs_clarification" | "unanswerable"): HistoryRecord {
  return {
    ...cancelledItem(id, {}),
    question: `合成の質問 ${id}`,
    created_at: "2026-06-23T11:00:00.000Z",
    run_status: runStatus,
    cancellation: null,
  };
}

const UNEXECUTED_ITEMS = [
  unexecutedItem("history-needs-clarification", "needs_clarification"),
  unexecutedItem("history-unanswerable", "unanswerable"),
];

test("確認待ち・回答不可の行は一覧に状態を出し、詳細に評価と SQL を持たない (#6030)", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockHistory(page, { items: [...UNEXECUTED_ITEMS, ...historyItems] });
  await page.goto("/history");
  await expect(table(page).locator("[data-run-id]")).toHaveCount(5);
  for (const [id, status] of [["history-needs-clarification", "waiting"], ["history-unanswerable", "failed"]] as const) {
    await expect(row(page, id).locator("[data-run-status]:visible")).toHaveAttribute("data-run-status", status);
  }
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: testInfo.outputPath(`history-unexecuted-list-${testInfo.project.name}.png`) });
  if (process.env.E2E_SCREENSHOT_DIR) {
    await page.screenshot({ path: `${process.env.E2E_SCREENSHOT_DIR}/nl2sql-history-unexecuted-list-${testInfo.project.name}.png` });
  }

  await page.goto("/history?id=history-needs-clarification");
  const summary = page.getByTestId("history-detail-summary");
  await expect(summary.locator('[data-run-fact="rows"] dd')).toHaveText("未実行");
  await expect(summary.locator('[data-run-fact="cancellation"]')).toHaveCount(0);
  // SQL と結果の節は、SQL を作らなかった理由だけを出す（SQL・実行結果・評価は無い）。
  const sqlSection = page.getByTestId("history-detail-sql");
  await expect(sqlSection).toContainText("利用者に確かめる項目が残ったため");
  await expect(page.getByTestId("history-detail-sql-code")).toHaveCount(0);
  await expect(page.getByTestId("history-detail-feedback")).toHaveCount(0);
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
  if (process.env.E2E_SCREENSHOT_DIR) {
    await page.screenshot({ path: `${process.env.E2E_SCREENSHOT_DIR}/nl2sql-history-unexecuted-detail-${testInfo.project.name}.png`, fullPage: true });
  }
});

test("全工程の詳細を五つのタブで確認できる", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const id = "synthetic-call";
  const row = { ...historyItems[0], id, progress_events: jobProgressEvents(id, { at: "2026-01-01T00:00:01Z", terminal: "done", steps: {
    prepare_context: { status: "done", startedAt: "2026-01-01T00:00:02Z", finishedAt: "2026-01-01T00:00:03Z", details: syntheticStageDetails, children: [{name: "nl2sql.attachment_evidence", status: "skipped"}] },
    generate_sql: { status: "done", startedAt: "2026-01-01T00:00:00Z", finishedAt: "2026-01-01T00:00:01Z", details: { call: syntheticCallDetails }, children: [{name: "gen_ai.chat", status: "failed"}] },
  } }) };
  await mockHistory(page, { items: [row] });
  await page.goto(`/history?id=${id}`);
  await page.getByTestId("history-detail-timeline-summary").click();
  await expect(page.locator("[data-run-timeline]")).not.toContainText("Span name");
  await expect(page.locator("[data-run-timeline]")).not.toContainText("Parent span ID");
  await confirmTraceExplorer(page, testInfo, expect, true);
});

test("保存済みの全文を分段取得して末尾まで確認する", {tag: "@responsive"}, async ({page}, testInfo) => {
  if (testInfo.project.name === "desktop") await page.setViewportSize({width: 1280, height: 900});
  const id = "synthetic-full-trace";
  const body = syntheticFullCallBody();
  const row = {...historyItems[0], id, progress_events: jobProgressEvents(id, {at: "2026-01-01T00:00:01Z", terminal: "done", steps: {
    generate_sql: {status: "done", startedAt: "2026-01-01T00:00:00Z", finishedAt: "2026-01-01T00:00:01Z", details: {call: body.call}},
  }})};
  await mockHistory(page, {items: [row]});
  const reads: number[] = [];
  await page.route(`**/api/nl2sql/history/${id}/trace/spans/*/input/body?*`, route => {
    const first = Number(new URL(route.request().url()).searchParams.get("first_part")); reads.push(first);
    return route.fulfill({json: {data: body.page(first)}});
  });
  await page.context().route(`**/api/nl2sql/history/${id}/trace`, route => route.fulfill({json: {data: {events: row.progress_events, dropped_spans: 7, read_truncated: true}}}));
  await page.goto(`/history?id=${id}`);
  await page.getByTestId("history-detail-timeline-summary").click();
  const timeline = page.getByTestId("history-detail-timeline");
  await expect(page.getByTestId("history-detail-timeline-partial-read-truncated")).toBeVisible();
  await expect(page.getByTestId("history-detail-timeline-partial-write-dropped")).toBeVisible();
  await inspectTraceStep(page, timeline, "generate_sql");
  const inspector = page.locator("[data-trace-inspector]");
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    await expectRunValueTypography(inspector);
    await inspector.screenshot({path: testInfo.outputPath(`run-value-typography-${theme}.png`)});
  }

  await inspector.getByRole("tab", {name: "入力", exact: true}).click();
  expect(reads).toEqual([]);
  await inspector.getByRole("button", {name: "保存済みの全文を読む", exact: true}).click();
  await inspector.getByRole("button", {name: "続きを読む", exact: true}).click();
  await expect(inspector.locator("[data-call-readable]")).toContainText("全文の末尾");
  expect(reads).toEqual([0, 8]);
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
  const inputTab = inspector.getByRole("tab", {name: "入力", exact: true});
  await inputTab.focus();
  await inputTab.press("Home");
  await expect(inspector.getByRole("tab", {name: "概要", exact: true})).toHaveAttribute("aria-selected", "true");
  await inspector.getByRole("tab", {name: "概要", exact: true}).press("End");
  await expect(inspector.getByRole("tab", {name: "入出力仕様", exact: true})).toHaveAttribute("aria-selected", "true");
  await inputTab.click();
  await inspector.locator("[data-call-readable]").evaluate(node => {node.scrollTop = node.scrollHeight;});
  await page.screenshot({path: testInfo.outputPath("nl2sql-full-trace.png")});
  await page.evaluate(() => {document.documentElement.dataset.theme = "dark";});
  await page.screenshot({path: testInfo.outputPath("nl2sql-full-trace-dark.png")});
  if (testInfo.project.name === "desktop") {
    await page.setViewportSize({width: 1920, height: 900});
    await page.screenshot({path: testInfo.outputPath("nl2sql-full-trace-1920.png")});
  }
});
