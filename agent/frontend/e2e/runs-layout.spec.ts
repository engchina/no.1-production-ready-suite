import type { Page } from "@playwright/test";
import { MOCK_NOW, expect, test, type MockApi } from "./fixtures/mock-api";
import { dbUser } from "./fixtures/auth";
import { chooseSelectFieldOption, withListFilters } from "./fixtures/select-field";
import {
  findIconTextMisalignment,
  jumpToPage,
  measureHorizontalOverflow,
} from "../../../platform/packages/ui/e2e/layout-checks";

const DAY_MS = 24 * 60 * 60 * 1000;

/** 直前に入れた Run の開始を MOCK_NOW から `days` 日前にする（期間の絞り込みを確かめる）。 */
function ageLastRun(mockApi: MockApi, days: number) {
  const run = mockApi.state.runs.at(-1)!;
  run.created_at = new Date(Date.parse(MOCK_NOW) - days * DAY_MS).toISOString();
}

function seedRun(
  mockApi: MockApi,
  id = "run-layout",
  status = "completed",
  metadata: Record<string, unknown> = {},
) {
  mockApi.state.runs.push({
    id,
    goal: `売上を調べる ${id}`,
    agent_id: "default",
    runtime_id: "builtin",
    status,
    created_at: MOCK_NOW,
    updated_at: MOCK_NOW,
    metadata,
    pending_tool_calls: [],
    approvals: [],
    steps: [
      {
        id: "step-query",
        kind: "tool",
        status: "completed",
        tool_call: { name: "nl2sql__nl2sql_query", arguments: {} },
        tool_result: {
          name: "nl2sql__nl2sql_query",
          success: true,
          output: { answer: "売上の集計" },
          error_details: {},
          started_at: MOCK_NOW,
          completed_at: MOCK_NOW,
          duration_ms: 1200,
          policy_decision: "allow",
          approval_required: false,
          guardrail_warnings: [],
          audit_metadata: {},
        },
      },
    ],
    events: [{ id: "event-result", type: "run.completed", message: "実行を完了しました。", created_at: MOCK_NOW, payload: {} }],
    artifacts: [
      {
        id: "answer-layout",
        kind: "answer",
        name: "回答",
        content: { text: "売上合計は100万円です。" },
        created_at: MOCK_NOW,
      },
    ],
  });
}

const TOOL_STEP = "選ばれたツールを呼び出しました";

test("一覧の種類で MCP・自動実行・チャットの Run が分かる", { tag: "@responsive" }, async ({ page, mockApi }) => {
  seedRun(mockApi);
  seedRun(mockApi, "run-mcp", "completed", { source: "mcp", api_key_id: "0123456789abcdef", api_key_name: "経理の連携" });
  seedRun(mockApi, "run-auto", "completed", { automation_id: "auto-1" });
  await page.goto("/runs");
  await expect(page.getByTestId("run-row-run-mcp")).toContainText("MCP");
  await expect(page.getByTestId("run-row-run-auto")).toContainText("自動実行");
  await expect(page.getByTestId("run-row-run-layout")).toContainText("チャット");
});

// #1955: 列は 3 製品で同じ順（質問 → 状態 → 種類 → 実行者 → 開始日時 → 所要時間 → token）。状態は共通の値。
test("一覧は共通の列の順で、状態は共通の値と Agent の言い方で出す (desktop)", async ({ page, mockApi }) => {
  seedRun(mockApi);
  mockApi.state.runs.at(-1)!.usage = { model: "saved-model", total_tokens: 12345, input_tokens: 12000, output_tokens: 345, requests: 1 };
  seedRun(mockApi, "run-waiting", "waiting_approval");
  await page.goto("/runs");
  const table = page.getByRole("table", { name: "実行履歴" });
  await expect(table.getByRole("columnheader")).toHaveText([
    "質問",
    "状態",
    "種類",
    "モデル",
    "トークン数",
    "実行者",
    "開始日時",
    "所要時間",
  ]);
  const waiting = page.getByTestId("run-row-run-waiting");
  await expect(waiting.locator("td [data-run-status]").first()).toHaveAttribute("data-run-status", "waiting");
  await expect(waiting.locator("td [data-run-status]").first()).toHaveText("承認・確認待ち");
  const done = page.getByTestId("run-row-run-layout");
  await expect(done.locator(":scope > th, :scope > td").nth(3)).toHaveText("saved-model");
  await expect(done.locator(":scope > th, :scope > td").nth(4)).toHaveText("12,345");
  await expect(done.locator("td [data-run-status]").first()).toHaveAttribute("data-run-status", "succeeded");
  // 開始日時は絶対時刻、所要時間は終わった実行だけ（実行中・待ちは「—」）。
  await expect(done.locator("time").last()).toHaveAttribute("datetime", new Date(MOCK_NOW).toISOString());
  await expect(waiting).toContainText("—");
});

// #6214: 詳細の操作の失敗は、見出し（失敗した操作）と理由の通知で出す。応答を読めなかったとき
// （JSON でない応答。組み込みの SyntaxError）は、英語の例外の文ではなく予備の文にする（messaging.md §10.3.1）。
test("取消・再開・承認の判断の失敗は、操作の見出しと日本語の理由で出す（#6214）", async ({ page, mockApi }) => {
  seedRun(mockApi, "run-6214-cancel", "running");
  seedRun(mockApi, "run-6214-resume", "queued", { _builtin_sdk_state: "state" });
  seedRun(mockApi, "run-6214-approve", "waiting_approval");
  mockApi.state.runs.at(-1)!.approvals = [
    {
      id: "approval-6214",
      run_id: "run-6214-approve",
      step_id: "step-query",
      status: "pending",
      tool_call: { name: "crm__update_order", arguments: {} },
      reason: "更新の内容を確認してください。",
      created_at: MOCK_NOW,
      decided_by: null,
      decided_at: null,
    },
  ];
  const broken = { status: 200, contentType: "text/html", body: "<html></html>" };
  await page.route("**/api/runs/run-6214-cancel/cancel", (route) => route.fulfill(broken));
  await page.route("**/api/runs/run-6214-resume/resume", (route) => route.fulfill(broken));
  await page.route("**/api/approvals/approval-6214/decision", (route) => route.fulfill(broken));
  const act = async (id: string, name: string) => {
    await page.goto(`/runs?id=${id}`);
    const actions = page.getByTestId("run-object-actions");
    await expect(actions).toBeVisible();
    const direct = actions.getByRole("button", { name, exact: true });
    if (await direct.count()) return direct.click();
    await actions.getByRole("button", { name: /その他の操作/ }).click();
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  const notice = page.getByRole("region", { name: "通知", exact: true }).getByRole("alert");
  const expectFailure = async (heading: string) => {
    await expect(notice).toContainText(heading);
    await expect(notice).toContainText("時間をおいてもう一度実行してください。");
    await expect(notice).not.toContainText("JSON");
    await notice.getByRole("button", { name: "閉じる" }).click();
    await expect(notice).toHaveCount(0);
  };

  await act("run-6214-cancel", "キャンセル");
  await page.getByRole("alertdialog").getByRole("button", { name: "実行をキャンセル", exact: true }).click();
  await expectFailure("実行をキャンセルできませんでした");

  await act("run-6214-resume", "再開");
  await expectFailure("実行を再開できませんでした");

  // 承認の判断（POST）の応答が読めない。
  await act("run-6214-approve", "承認");
  await page.getByRole("alertdialog").getByRole("button", { name: "承認", exact: true }).click();
  await expectFailure("承認の判断を送れませんでした");

  // 確認の後の読み直し（GET）が読めない。判断は送らない。
  const decisions = () => mockApi.requests.filter((item) => item.path === "/api/approvals/approval-6214/decision").length;
  const sent = decisions();
  let breakDetail = false;
  await page.route("**/api/runs/run-6214-approve", (route) => (breakDetail ? route.fulfill(broken) : route.fallback()));
  await act("run-6214-approve", "却下");
  breakDetail = true;
  await page.getByRole("alertdialog").getByRole("button", { name: "却下", exact: true }).click();
  await expectFailure("承認の判断を送れませんでした");
  expect(decisions()).toBe(sent);
});

test("実行の作成の応答を読めなかったときは、作成の行に作成の文と予備の文を出す（#6214）", async ({ page }) => {
  await page.route("**/api/runs", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({ status: 200, contentType: "text/html", body: "<html></html>" })
      : route.fallback(),
  );
  await page.goto("/runs?id=new");
  await page.locator("#run-goal").fill("合成の目標");
  const submit = page.getByTestId("run-create-submit");
  await submit.click();
  const failure = page.getByLabel("実行の作成の操作").getByRole("alert");
  await expect(failure).toHaveText("実行を作成できませんでした。時間をおいてもう一度実行してください。");
  // 起点（作成のボタン）の行に出し、通知には出さない。
  const submitBox = (await submit.boundingBox())!;
  const failureBox = (await failure.boundingBox())!;
  expect(failureBox.y + failureBox.height).toBeGreaterThan(submitBox.y);
  expect(failureBox.y).toBeLessThanOrEqual(submitBox.y + submitBox.height + 16);
  await expect(page.getByRole("region", { name: "通知", exact: true }).getByRole("alert")).toHaveCount(0);
});

test("狭い画面では題名の下に状態・日時・所要時間をまとめ、横にあふれない", async ({ page, mockApi }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  seedRun(mockApi);
  await page.goto("/runs");
  const row = page.getByTestId("run-row-run-layout");
  await expect(row.locator("[data-run-history-compact-meta]")).toBeVisible();
  await expect(row.locator("[data-run-history-compact-meta] [data-run-status]")).toHaveAttribute("data-run-status", "succeeded");
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
});

// 絞り込みは検索 → 状態 → 種類 → 期間 → 実行者の FilterSelect（#1933・#1955）。backend の条件に写して送る。
test("状態・種類・期間で絞り込み、条件で 0 件なら条件をクリアできる", { tag: "@responsive" }, async ({ page, mockApi }) => {
  seedRun(mockApi);
  seedRun(mockApi, "run-waiting", "waiting_approval");
  seedRun(mockApi, "run-auto", "completed", { automation_id: "auto-1" });
  // 3 日前の自動実行（既定の過去 24 時間には入らず、過去 7 日には入る）。
  ageLastRun(mockApi, 3);
  await page.goto("/runs");
  const toolbar = page.getByTestId("run-list-toolbar");
  await withListFilters(toolbar, async (scope) => {
    await chooseSelectFieldOption(scope.getByTestId("run-list-toolbar-status"), "waiting");
  });
  await expect.poll(() => mockApi.lastRequest("GET", "/api/run-history")?.searchParams.get("status")).toBe("waiting");
  await expect(page.locator("a[data-run-id]")).toHaveCount(1);
  await expect(page.locator('a[data-run-id="run-waiting"]')).toBeVisible();
  await withListFilters(toolbar, async (scope) => {
    await chooseSelectFieldOption(scope.getByTestId("run-list-toolbar-status"), "all");
    await chooseSelectFieldOption(scope.getByTestId("run-list-toolbar-kind"), "automation");
    await chooseSelectFieldOption(scope.getByTestId("run-list-toolbar-period"), "7d");
  });
  await expect.poll(() => mockApi.lastRequest("GET", "/api/run-history")?.searchParams.get("kind")).toBe("automation");
  expect(mockApi.lastRequest("GET", "/api/run-history")?.searchParams.get("since")).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  // 自動実行は 3 日前なので、過去 7 日には入る。
  await expect(page.locator('a[data-run-id="run-auto"]')).toBeVisible();
  // 既定と同じ過去 24 時間に戻すと入らず、種類が既定と違うので条件で 0 件。
  await withListFilters(toolbar, async (scope) => {
    await chooseSelectFieldOption(scope.getByTestId("run-list-toolbar-period"), "24h");
  });
  await expect(page.getByText("条件に一致する実行がありません")).toBeVisible();
  await page.getByRole("button", { name: "条件をクリア", exact: true }).first().click();
  await expect(page.locator("a[data-run-id]")).toHaveCount(2);
  // 「条件をクリア」は種類を既定（品質評価以外）へ戻す（#1983）。
  expect(mockApi.lastRequest("GET", "/api/run-history")?.searchParams.get("kind")).toBe("not_evaluation");
});

// #7189: 期間の既定は 3 製品で共通の過去 24 時間。「すべて」は既定からの変更として「条件をクリア」を出し、作業状態に残す。
test("期間の既定は過去 24 時間で、「すべて」を選ぶと古い Run も出し、再読込の後も残す", { tag: "@responsive" }, async ({ page, mockApi }) => {
  seedRun(mockApi);
  seedRun(mockApi, "run-old");
  ageLastRun(mockApi, 20);
  await page.goto("/runs");
  const toolbar = page.getByTestId("run-list-toolbar");
  await expect(page.locator('a[data-run-id="run-layout"]')).toBeVisible();
  await expect(page.locator('a[data-run-id="run-old"]')).toHaveCount(0);
  const since = mockApi.lastRequest("GET", "/api/run-history")?.searchParams.get("since");
  const ageMs = Date.now() - Date.parse(String(since));
  expect(ageMs).toBeGreaterThan(DAY_MS - 60 * 60 * 1000);
  expect(ageMs).toBeLessThan(DAY_MS + 60 * 60 * 1000);
  // 期間で絞っているので件数は「N 件（全 M 件）」。既定のままなら「条件をクリア」を出さない。
  await expect(toolbar).toContainText("1 件（全 2 件）");
  await expect(page.getByRole("button", { name: "条件をクリア", exact: true })).toHaveCount(0);
  await withListFilters(toolbar, async (scope) => {
    const period = scope.getByTestId("run-list-toolbar-period");
    await expect(period).toContainText("過去 24 時間");
    await chooseSelectFieldOption(period, "all");
  });
  await expect(page.locator('a[data-run-id="run-old"]')).toBeVisible();
  expect(mockApi.lastRequest("GET", "/api/run-history")?.searchParams.get("since")).toBeNull();
  await expect(toolbar).toContainText("全 2 件");
  await expect(page.getByRole("button", { name: "条件をクリア", exact: true }).first()).toBeVisible();
  await page.reload();
  await expect(page.locator('a[data-run-id="run-old"]')).toBeVisible();
  expect(mockApi.lastRequest("GET", "/api/run-history")?.searchParams.get("since")).toBeNull();
  // 「条件をクリア」は過去 24 時間へ戻す。
  await page.getByRole("button", { name: "条件をクリア", exact: true }).first().click();
  await expect(page.locator('a[data-run-id="run-old"]')).toHaveCount(0);
  expect(mockApi.lastRequest("GET", "/api/run-history")?.searchParams.get("since")).toMatch(/^\d{4}-\d{2}-\d{2}T/);
});

test("過去 24 時間に Run が無く、それより前にはあるときは、期間を「すべて」にする操作を出す", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  seedRun(mockApi, "run-old");
  ageLastRun(mockApi, 20);
  await page.goto("/runs");
  const empty = page.getByTestId("runs-period-empty");
  await expect(empty).toContainText("過去 24 時間の実行はありません");
  await expect(empty).toContainText("期間を「すべて」にすると表示します");
  await expect(page.getByText("実行はまだありません")).toHaveCount(0);
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: testInfo.outputPath("runs-period-empty.png"), fullPage: true });
  await empty.getByRole("button", { name: "すべての期間を表示" }).click();
  await expect(page.locator('a[data-run-id="run-old"]')).toBeVisible();
  expect(mockApi.lastRequest("GET", "/api/run-history")?.searchParams.get("since")).toBeNull();
});

// #1983: 品質評価の Run（評価のケースごとの Run）は既定で隠し、「種類: 品質評価」「すべて」で出す。
// 件数（「全 N 件」）と「条件をクリア」は既定（品質評価以外）を基準にする。
test("品質評価の Run は既定で隠し、種類で品質評価・すべてを選ぶと出る", { tag: "@responsive" }, async ({ page, mockApi }) => {
  seedRun(mockApi);
  seedRun(mockApi, "run-auto", "completed", { automation_id: "auto-1" });
  seedRun(mockApi, "run-eval-1", "completed", { evaluation_job_id: "job-1", evaluation_case_id: "case-1" });
  seedRun(mockApi, "run-eval-2", "failed", { evaluation_job_id: "job-1", evaluation_case_id: "case-2" });
  await page.goto("/runs");
  const toolbar = page.getByTestId("run-list-toolbar");
  await expect(page.locator("a[data-run-id]")).toHaveCount(2);
  await expect(page.locator('a[data-run-id^="run-eval-"]')).toHaveCount(0);
  expect(mockApi.lastRequest("GET", "/api/run-history")?.searchParams.get("kind")).toBe("not_evaluation");
  await expect(toolbar).toContainText("2 件（全 2 件）");
  await expect(page.getByRole("button", { name: "条件をクリア", exact: true })).toHaveCount(0);
  await withListFilters(toolbar, async (scope) => {
    const kind = scope.getByTestId("run-list-toolbar-kind");
    await expect(kind).toContainText("品質評価以外");
    await chooseSelectFieldOption(kind, "evaluation");
  });
  await expect.poll(() => mockApi.lastRequest("GET", "/api/run-history")?.searchParams.get("kind")).toBe("evaluation");
  await expect(page.locator("a[data-run-id]")).toHaveCount(2);
  await expect(page.getByTestId("run-row-run-eval-1")).toContainText("品質評価");
  await expect(toolbar).toContainText("2 件（全 4 件）");
  await withListFilters(toolbar, async (scope) => {
    await chooseSelectFieldOption(scope.getByTestId("run-list-toolbar-kind"), "all");
  });
  await expect.poll(() => mockApi.lastRequest("GET", "/api/run-history")?.searchParams.has("kind")).toBe(false);
  await expect(page.locator("a[data-run-id]")).toHaveCount(4);
  await page.getByRole("button", { name: "条件をクリア", exact: true }).first().click();
  await expect(page.locator("a[data-run-id]")).toHaveCount(2);
  expect(mockApi.lastRequest("GET", "/api/run-history")?.searchParams.get("kind")).toBe("not_evaluation");
});

test("品質評価の Run だけがあるときは、既定で隠していることと出し方を空の状態に出す", { tag: "@responsive" }, async ({ page, mockApi }) => {
  seedRun(mockApi, "run-eval-1", "completed", { evaluation_job_id: "job-1", evaluation_case_id: "case-1" });
  await page.goto("/runs");
  await expect(page.getByText("実行はまだありません")).toBeVisible();
  await expect(page.getByText("品質評価の実行（1 件）は既定で表示しません。")).toBeVisible();
  await expect(page.locator("a[data-run-id]")).toHaveCount(0);
});

test("そもそも実行が無いときは空の状態を出す", { tag: "@responsive" }, async ({ page }) => {
  await page.goto("/runs");
  await expect(page.getByText("実行はまだありません")).toBeVisible();
  await expect(page.locator("a[data-run-id]")).toHaveCount(0);
});

// #875: 分割ペインではなく、一覧 → 全幅の詳細を URL で開く。
test("一覧から詳細を開き、戻る・再読込・進むで対象と条件を保持する", { tag: "@responsive" }, async ({ page, mockApi }) => {
  seedRun(mockApi);
  seedRun(mockApi, "run-other");
  await page.goto("/runs");
  await expect(page.locator("#run-goal")).toHaveCount(0);
  await expect(page.getByTestId("fixed-split-pane-runs-list")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "実行の詳細" })).toHaveCount(0);
  await page.locator("#run-search").fill("run-layout");
  const link = page.locator('a[data-run-id="run-layout"]');
  await expect(page.locator('a[data-run-id="run-other"]')).toHaveCount(0);
  await expect(link).toHaveAttribute("href", "/runs?id=run-layout");
  await link.click();
  await expect(page).toHaveURL(/\/runs\?id=run-layout$/);
  await expect(page.getByText("売上合計は100万円です。", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText("売上合計は100万円です。", { exact: true })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/runs$/);
  await expect(page.locator("#run-search")).toHaveValue("run-layout");
  await expect(link).toBeFocused();
  await expect(link).toHaveAttribute("aria-current", "true");
  await page.goForward();
  await expect(page.getByRole("region", { name: "実行の詳細" })).toContainText("run-layout");
  await page.getByRole("button", { name: "一覧へ戻る", exact: true }).click();
  await expect(page.locator("#run-search")).toHaveValue("run-layout");
  await expect(link).toBeFocused();
});

// #1955: タブをやめ、概要 → 処理の経過（タイムラインと処理の詳細。#2325）→ 回答 → 成果物 → 監査ログを縦に 1 枚で読む。
test("詳細は節を縦に並べ、処理の経過は Enter で開き、監査ログは開いた時だけ取得する", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  seedRun(mockApi);
  mockApi.state.runs.at(-1)!.usage = { model: "saved-model", total_tokens: 12345, input_tokens: 12000, output_tokens: 345, requests: 1 };
  await page.goto("/runs?id=run-layout");
  await expect(page.getByRole("tab")).toHaveCount(0);
  const detail = page.locator("[data-run-detail]");
  await expect(detail).toBeVisible();
  const summary = page.getByTestId("run-summary");
  await expect(summary.locator('[data-run-fact="tokens"] dt')).toHaveText("トークン数");
  await expect(summary.locator('[data-run-fact="tokens"] dd')).toHaveText("12,345 トークン");
  for (const theme of ["light", "dark"]) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    await expect(summary.locator('[data-run-fact="modelCalls"] dd')).toHaveText("1 回（入力 12,000 / 出力 345 トークン）");
    await summary.screenshot({ path: testInfo.outputPath(`token-labels-${theme}.png`) });
  }
  const sections = await detail.evaluate((node) =>
    Array.from(node.children).map((child) => child.getAttribute("data-testid"))
  );
  expect(sections).toEqual([
    "run-summary",
    "run-timeline-section",
    "run-answer-section",
    // 管理者の評価（フィードバックの節。Agent 管理の権限）。
    "run-review-section",
    "run-audit-section",
  ]);
  // 処理の経過は既定で「N ステップ・合計 M 秒」の 1 行に閉じる（回答の根拠・チャットの処理の経過と同じ開閉。#2473）。
  const timelineSummary = page.getByTestId("run-timeline-section-summary");
  await expect(timelineSummary).toContainText("ステップ・合計");
  await expect(page.getByTestId("run-timeline-section").locator("details[data-run-timeline-section]")).not.toHaveAttribute(
    "open",
    ""
  );
  await expect(page.getByTestId("run-process-details")).toBeHidden();
  await timelineSummary.click();
  // 処理の詳細（識別子・イベントの記録・ストリーム）は処理の経過の節の中に置く（チャットの処理の経過と同じ名前・位置。#2325）。
  await expect(page.getByTestId("run-timeline-section").getByTestId("run-technical-section")).toHaveCount(1);
  await expect(page.getByTestId("run-process-details")).toHaveText("処理の詳細");
  await expect(page.getByText("技術的な詳細", { exact: true })).toHaveCount(0);
  await expect(page.getByTestId("run-summary").locator("[data-run-status]")).toHaveCount(0);
  // 処理の経過のツールの段は、行のボタンを Enter で開いて結果を見る。
  const step = page.getByTestId("run-timeline-section").getByRole("button", { name: new RegExp(TOOL_STEP) });
  await expect(step).toHaveAttribute("aria-expanded", "false");
  await step.focus();
  await page.keyboard.press("Enter");
  await expect(step).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId("run-timeline-section").getByText("売上の集計")).toBeVisible();
  // 文字の横のアイコン（状態・開閉の印）は、文字の 1 行目の中心にそろえる（#2371）。
  expect(await findIconTextMisalignment(page, { root: '[data-testid="run-timeline-section"]' })).toEqual([]);
  // 処理の詳細・監査ログは既定で閉じる。監査ログは開いたときだけ読む。
  await expect(page.getByTestId("run-technical-section")).not.toHaveAttribute("open", "");
  expect(mockApi.lastRequest("GET", "/api/runs/run-layout/audit")).toBeUndefined();
  await page.getByTestId("run-audit-section").locator("summary").click();
  await expect.poll(() => mockApi.lastRequest("GET", "/api/runs/run-layout/audit")).toBeTruthy();
  await page.getByTestId("run-process-details").click();
  // 終わった実行はイベントを購読しない（SSE だけ。#2260）。
  await expect(page.getByTestId("run-stream")).toHaveCount(0);
});

// #2403: 実行の詳細の監査ログは、ツールの記録と内部の記録（支援タスクの状態など）を 1 行 = 1 記録で並べる
// （イベントの記録と同じ共通の RunEventLog）。多いときは内側だけをスクロールし、種類で絞れる。内部の記録は「成果物」に出さない。
test("監査ログはツールの記録と内部の記録を 1 行ずつ並べ、多いときは内側だけをスクロールする", { tag: "@responsive" }, async ({
  page,
  mockApi,
}, testInfo) => {
  seedRun(mockApi);
  const run = mockApi.state.runs[mockApi.state.runs.length - 1] as unknown as { artifacts: unknown[] };
  run.artifacts.push(
    ...Array.from({ length: 4 }, (_, index) => ({
      id: `internal-${index}`,
      kind: index % 2 === 0 ? "support_task" : "context_compaction",
      name: index % 2 === 0 ? "支援タスクの状態" : "合成の内部の記録",
      content: { schema_version: 1, sequence: index },
      created_at: MOCK_NOW,
    }))
  );
  mockApi.state.auditRecords.push(
    ...Array.from({ length: 30 }, (_, index) => ({
      run_id: "run-layout",
      run_goal: "売上を調べる run-layout",
      run_status: "completed",
      agent_id: "default",
      run_created_at: MOCK_NOW,
      run_updated_at: MOCK_NOW,
      step_id: `step-${index}`,
      tool_name: "nl2sql__nl2sql_query",
      status: "completed",
      policy_decision: "allow",
      permission_level: "read",
      started_at: MOCK_NOW,
      duration_ms: 1200,
      guardrail_warnings: [],
      trace_id: `trace-${index}`,
      artifact_ids: [],
      audit_metadata: { connection: "nl2sql" },
    }))
  );
  await page.goto("/runs?id=run-layout");
  // 内部の記録だけなので「成果物」の節は出さない。
  await expect(page.getByTestId("run-answer-section")).toBeVisible();
  await expect(page.getByTestId("run-artifacts-section")).toHaveCount(0);

  await page.getByTestId("run-audit-section").locator("summary").click();
  const log = page.getByTestId("run-audit-log");
  await expect(log.locator("[data-run-event]")).toHaveCount(34);
  await expect(page.getByTestId("run-audit-log-count")).toHaveText("全 34 件");
  const scroll = page.getByTestId("run-audit-log-scroll");
  await expect(scroll).toHaveAttribute("data-overflowing", "true");
  const box = await scroll.evaluate((node) => ({
    height: node.clientHeight,
    scrollHeight: node.scrollHeight,
    rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
    wide: window.innerWidth >= 768,
  }));
  expect(box.scrollHeight).toBeGreaterThan(box.height);
  expect(box.height).toBeLessThanOrEqual((box.wide ? 35 : 17.5) * box.rem + 2);

  // ツールの記録の行は ツール名・状態・処理時間。判断・権限・ID・メタデータは行を開いた詳細に出す。
  const tool = page.getByTestId("run-audit-log-event-tool-step-0");
  await expect(tool).toContainText("nl2sql__nl2sql_query");
  await expect(tool).toContainText("完了");
  await expect(tool).toContainText("1.2 秒");
  const toggle = page.getByTestId("run-audit-log-event-tool-step-0-toggle");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.focus();
  await page.keyboard.press("Enter");
  const details = page.getByTestId("run-audit-log-event-tool-step-0-details");
  await expect(details).toContainText("自動実行");
  await expect(details).toContainText("読み取り");
  await expect(details).toContainText("trace-0");
  await expect(details).toContainText("監査メタデータ");
  await page.keyboard.press("Space");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");

  // 種類で絞ると、内部の記録だけになる。行を開くと元の JSON を出す。
  await page.getByTestId("run-audit-log-filter").getByRole("button", { name: /^内部の記録/ }).click();
  await expect(log.locator("[data-run-event]")).toHaveCount(4);
  await expect(page.getByTestId("run-audit-log-count")).toHaveText("4 件（全 34 件）");
  await page.getByTestId("run-audit-log-event-record-internal-0-toggle").click();
  const record = page.getByTestId("run-audit-log-event-record-internal-0-details");
  await expect(record).toContainText("元の JSON");
  await expect(record).toContainText('"sequence": 0');
  await log.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("run-audit-log.png") });
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
});

// #2386: イベントの記録は 1 行 = 1 イベント。件数が多いときは一定の高さで内側だけをスクロールし、ページを伸ばさない。
test("処理の詳細は識別子のコピーと使用モデルだけを順に表示する", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  seedRun(mockApi);
  const run = mockApi.state.runs[0];
  run.thread_id = "synthetic-conversation-0123456789abcdef0123456789abcdef";
  await page.goto("/runs?id=run-layout");
  await page.getByTestId("run-timeline-section-summary").click();
  await page.getByTestId("run-process-details").click();
  const details = page.getByTestId("run-technical-section");
  await expect(details.locator("[data-process-identifier]")).toHaveCount(3);
  await expect(details.locator("[data-process-identifier]").nth(1)).toContainText(String(run.thread_id));
  await expect(details.locator("[data-process-identifier]").nth(2)).toContainText(String(run.id));
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (value: string) => { document.documentElement.dataset.copiedId = value; } } }));
  for (const [label, value] of [["会話 ID", run.thread_id], ["回答メッセージ ID", run.id]]) {
    await details.getByRole("button", { name: `${label} をコピー`, exact: true }).click();
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.copiedId)).toBe(value);
  }
  await expect(details.locator("[data-run-used-models]")).toBeVisible();
  await expect(details.getByTestId("run-event-log")).toHaveCount(0);
  await expect(details.getByTestId("run-stream")).toHaveCount(0);
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: testInfo.outputPath("process-identifiers.png"), fullPage: true });
});

test("作成は独立画面で入力を確認し、成功した実行の詳細へ移る", { tag: "@responsive" }, async ({ page, mockApi }) => {
  await page.goto("/runs");
  await page.getByRole("button", { name: "実行を作成", exact: true }).click();
  await expect(page).toHaveURL(/\/runs\?id=new$/);
  await expect(page.getByRole("table", { name: "実行履歴" })).toHaveCount(0);
  const goal = page.locator("#run-goal");
  await page.getByTestId("run-create-submit").click();
  await expect(goal).toHaveAttribute("aria-invalid", "true");
  await expect(goal).toBeFocused();
  expect(mockApi.lastRequest("POST", "/api/runs")).toBeUndefined();
  await goal.fill("売上の推移を調べて");
  await goal.press("Control+Enter");
  await expect(page).toHaveURL(/\/runs\?id=run-/);
  await expect(page.getByRole("region", { name: "実行の詳細" })).toContainText("売上の推移を調べて");
  await expect(page.getByText("対象が見つかりません")).toHaveCount(0);
  expect(mockApi.lastRequest("POST", "/api/runs")?.body).toMatchObject({
    agent_id: "default",
    goal: "売上の推移を調べて",
  });
  // 送った目標は次の作成に残さない（#7683）。
  await page.goto("/runs?id=new");
  await expect(goal).toHaveValue("");
});

test("実行を作成できなかったときは、書いた目標を残す（#7683）", async ({ page }) => {
  await page.route("**/api/runs", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({ status: 500, json: { data: null, error_messages: ["合成の失敗です。"], warning_messages: [] } })
      : route.fallback()
  );
  await page.goto("/runs?id=new");
  const goal = page.locator("#run-goal");
  await goal.fill("売上の推移を調べて");
  await page.getByTestId("run-create-submit").click();
  await expect(page.getByText("合成の失敗です。").first()).toBeVisible();
  await expect(goal).toHaveValue("売上の推移を調べて");
  await page.reload();
  await expect(goal).toHaveValue("売上の推移を調べて");
});

test("存在しない実行の URL は他の結果へ置換せず、一覧に戻れる", { tag: "@responsive" }, async ({ page, mockApi }) => {
  seedRun(mockApi);
  await page.goto("/runs?id=missing-run");
  await expect(page.getByText("対象が見つかりません")).toBeVisible();
  await expect(page.getByRole("region", { name: "実行の詳細" })).toHaveCount(0);
  await page.locator("header[data-page-header]").getByRole("button", { name: "一覧へ戻る", exact: true }).click();
  await expect(page.locator('a[data-run-id="run-layout"]')).toBeVisible();
});

test("閲覧だけの利用者には作成・監査・実行の操作を出さない", { tag: "@responsive" }, async ({ page, mockApi }) => {
  mockApi.setCurrentUser(dbUser({ permissions: ["menu.history"], allowed_agent_ids: ["default"] }));
  seedRun(mockApi);
  await page.goto("/runs");
  await expect(page.locator('a[data-run-id="run-layout"]')).toBeVisible();
  await expect(page.getByRole("button", { name: "実行を作成", exact: true }).first()).toHaveCount(0);
  // 自分の実行だけを見る利用者には「実行者」の列と絞り込みを出さない（#1955）。
  await expect(page.getByRole("columnheader", { name: "実行者" })).toHaveCount(0);
  await expect(page.getByTestId("run-list-toolbar-executor")).toHaveCount(0);
  await page.locator('a[data-run-id="run-layout"]').click();
  await expect(page.getByTestId("run-audit-section")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "再実行", exact: true })).toHaveCount(0);
  expect(mockApi.lastRequest("GET", "/api/runs/run-layout/audit")).toBeUndefined();
  await page.goto("/runs?id=new");
  await expect(page.getByText("実行を作成する権限がありません。")).toBeVisible();
  await expect(page.locator("#run-goal")).toHaveCount(0);
});

test("一覧の取り直しに失敗したら前の一覧を残し、再試行できる", { tag: "@responsive" }, async ({ page, mockApi }) => {
  seedRun(mockApi);
  let failing = false;
  await page.route(/\/api\/run-history(\?.*)?$/, (route) =>
    failing
      ? route.fulfill({ status: 503, json: { data: null, error_messages: ["履歴を取得できません"], warning_messages: [] } })
      : route.fallback()
  );
  await page.goto("/runs");
  const link = page.locator('a[data-run-id="run-layout"]');
  await expect(link).toBeVisible();
  failing = true;
  await page.getByRole("button", { name: "最新情報を取得" }).click();
  const stale = page.locator("[data-failure-kind]");
  await expect(stale).toContainText("時点の内容を表示しています", { timeout: 15_000 });
  await expect(link).toBeVisible();
  failing = false;
  await stale.getByRole("button", { name: "再試行", exact: true }).click();
  await expect(stale).toHaveCount(0);
});

test("取得中・取得失敗・再試行・空の履歴を区別する", { tag: "@responsive" }, async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let fail = true;
  // 一覧はサーバー側のページング（`?limit=100&offset=0`。#1897）。
  await page.route(/\/api\/run-history(\?.*)?$/, async (route) => {
    await gate;
    await route.fulfill({
      status: fail ? 503 : 200,
      json: fail
        ? { data: null, error_messages: ["履歴を取得できません"], warning_messages: [] }
        : {
            data: { items: [], total: 0, limit: 100, offset: 0, has_next: false, unfiltered_total: 0, evaluation_total: 0, others_visible: false },
            error_messages: [],
            warning_messages: [],
          },
    });
  });
  await page.goto("/runs");
  try {
    // 読み込み中は「実行履歴を読み込んでいます」と経過時間 + 表の形の Skeleton。
    await expect(page.getByTestId("query-loading")).toBeVisible();
  } finally {
    release();
  }
  await expect(page.getByText("履歴を取得できません", { exact: true })).toBeVisible({ timeout: 15_000 });
  fail = false;
  await page.getByRole("button", { name: "再試行", exact: true }).click();
  await expect(page.getByTestId("query-loading")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "実行を作成", exact: true })).toBeVisible();
  await expect(page.locator("a[data-run-id]")).toHaveCount(0);
});

test("回答を成果物より先に出し、失敗した実行は理由と処理の経過を同じ画面に出す", { tag: "@responsive" }, async ({ page, mockApi }) => {
  seedRun(mockApi);
  const run = mockApi.state.runs[0];
  (run.artifacts as Record<string, unknown>[]).unshift({
    id: "raw-result",
    name: "中間結果",
    kind: "structured_table",
    content: { rows: [1] },
    created_at: MOCK_NOW,
  });
  await page.goto("/runs?id=run-layout");
  const answerTop = await page
    .getByText("売上合計は100万円です。", { exact: true })
    .evaluate((node) => node.getBoundingClientRect().top);
  const rawTop = await page.getByText("中間結果", { exact: true }).evaluate((node) => node.getBoundingClientRect().top);
  expect(answerTop).toBeLessThan(rawTop);
  run.status = "failed";
  run.artifacts = [];
  run.events = [{ id: "event-failed", type: "runtime.failed", message: "モデルに接続できませんでした", created_at: MOCK_NOW, payload: {} }];
  await page.reload();
  await expect(page.getByTestId("run-answer-section")).toHaveCount(0);
  await expect(page.getByTestId("run-summary").locator("[data-run-status]")).toHaveCount(0);
  await expect(page.getByTestId("run-summary").getByRole("alert")).toContainText("モデルに接続できませんでした");
  // 3 製品共通の失敗のカード: チャットでもう一度質問する案内（#2342）。
  await expect(page.getByTestId("run-failure")).toContainText("チャットでもう一度質問してください");
  await page.getByTestId("run-timeline-section-summary").click();
  await expect(page.getByTestId("run-timeline-section").getByText(TOOL_STEP)).toBeVisible();
});

// 120×60 の単色の PNG（根拠の原文のページの画像の代わり）。
const SOURCE_PAGE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAHgAAAA8CAIAAAAiz+n/AAAAaklEQVR42u3QQQ0AAAgEoEtiMBMbyxbOBxsJSPVwIApEi0a0aNEWRItGtGjRFkSLRrRo0YgWjWjRohEtGtGiRSNaNKJFi0a0aESLFo1o0YgWLRrRohEtWjSiRSNatGhEi0a0aNGIFo3oXxYAgSoOxqX2IQAAAABJRU5ErkJggg==",
  "base64",
);

// #2731: 実行の詳細の「回答」は grid の子なので、空白の無い長い文書名の根拠の行でも本文の幅を広げない（内容はすべて合成）。
test("詳細の回答は長い文書名の根拠の行を省略して頁は残し、横にはみ出さず、押すと原文が開く", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  const longNames = [
    "合成の文書A_SYNTHETIC-DOCUMENT-NAME-WITHOUT-ANY-SPACES_第03版_項目の一覧と確認の方法_2026年度_改訂.pdf",
    "合成の文書B_SYNTHETIC-DOCUMENT-NAME-WITHOUT-ANY-SPACES_第04版_项目的一览与确认方法_2026年度_改訂.pdf",
  ];
  const chunks = ["doc-a:cs_a:1", "doc-b:cs_b:2"];
  const bullets = ["- 合成の手続きの 1 段目を行います。", "- 合成の手続きの 2 段目を行います。"];
  seedRun(mockApi);
  mockApi.state.runs[0].artifacts = [
    {
      id: "artifact-evidence",
      kind: "answer_evidence",
      name: "回答の根拠",
      created_at: MOCK_NOW,
      content: {
        items: chunks.map((chunkId, index) => ({
          document_id: chunkId.split(":")[0],
          chunk_id: chunkId,
          file_name: longNames[index],
          excerpt: `合成の本文（${chunkId}）。`,
          truncated: false,
          locator: { page_start: 12 + index, page_end: 12 + index, section_path: [] },
          role: "retrieved_anchor",
          cited: true,
          answer_use: "confirmed",
        })),
        passed: 2,
        cited: 2,
        markers: [],
        references: bullets.map((text, index) => ({ quote: text.replace("- ", ""), chunk_ids: [chunks[index]] })),
        citation_lines: [],
      },
    },
    {
      id: "artifact-answer",
      kind: "answer",
      name: "回答",
      created_at: MOCK_NOW,
      content: { text: ["合成の手続きは 2 段階です。", "", ...bullets].join("\n") },
    },
  ];
  await page.route("http://rag.e2e.test/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/png", headers: { "Cache-Control": "private, no-store" }, body: SOURCE_PAGE_PNG }),
  );

  await page.goto("/runs?id=run-layout");
  const section = page.getByTestId("run-answer-section");
  const links = section.getByTestId("answer-citation-link");
  await expect(links).toHaveCount(2);
  // 省略しても何の根拠か分かるよう、読み上げの名前には全文を残す。
  await expect(links.first()).toHaveAccessibleName(new RegExp(`${longNames[0]} p\\.12`));
  // 頁は省略しない（名前だけを省略する）。
  await expect(links.first().locator(":scope > span").last()).toHaveText("p.12");
  const metrics = await section.evaluate((element) => {
    const sectionBox = element.getBoundingClientRect();
    return {
      sectionOverflow: element.scrollWidth - element.clientWidth,
      rows: [...element.querySelectorAll<HTMLElement>('[data-testid="answer-citation-link"]')].map((button) => {
        const [label, location] = button.querySelectorAll<HTMLElement>(":scope > span");
        const locationBox = location.getBoundingClientRect();
        return {
          buttonRight: button.getBoundingClientRect().right - sectionBox.right,
          locationVisible: locationBox.width > 0 && locationBox.right <= sectionBox.right + 1 && location.scrollWidth <= location.clientWidth + 1,
          labelTruncated: label.scrollWidth > label.clientWidth,
        };
      }),
    };
  });
  expect(metrics.sectionOverflow).toBeLessThanOrEqual(1);
  for (const row of metrics.rows) {
    expect(row.buttonRight).toBeLessThanOrEqual(1);
    expect(row.locationVisible).toBe(true);
    if (testInfo.project.name === "mobile-375") expect(row.labelTruncated).toBe(true);
  }
  if (testInfo.project.name === "mobile-375") await expect(links.first()).toHaveAttribute("data-truncated", "true");
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(0);
  await section.screenshot({ path: testInfo.outputPath("run-answer-long-citations.png") });

  // 省略した行を押すと、その行の文書の原文を開く。
  await links.last().click();
  const sheet = page.getByRole("dialog", { name: "回答の根拠" });
  await expect(sheet.getByTestId("evidence-source-summary").getByTestId("evidence-file-name")).toHaveText(longNames[1]);
  await expect(sheet.getByTestId("evidence-source-preview").getByTestId("preview-viewer")).toBeVisible();
});

test("承認待ちの判断は概要の操作から行い、承認の記録も同じ画面に出す", { tag: "@responsive" }, async ({ page, mockApi }) => {
  seedRun(mockApi, "run-layout", "waiting_approval");
  mockApi.state.runs[0].approvals = [
    {
      id: "approval-layout",
      run_id: "run-layout",
      step_id: "step-query",
      status: "pending",
      tool_call: { name: "nl2sql__nl2sql_query", arguments: {} },
      reason: "承認が必要",
      created_at: MOCK_NOW,
    },
  ];
  await page.goto("/runs?id=run-layout");
  const summary = page.getByTestId("run-summary");
  await expect(summary.locator("[data-run-status]")).toHaveCount(0);
  await expect(summary.locator("[data-run-summary-heading] [data-status-variant]")).toHaveCount(0);
  const bar = page.getByTestId("run-object-actions");
  await expect(bar.getByRole("button", { name: "承認", exact: true })).toBeVisible();
  await expect(page.getByTestId("run-approvals-section")).toContainText("nl2sql__nl2sql_query");
});

test("承認の記録の判断者は表示名で出し、ログイン ID を出さない（#7753）", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  seedRun(mockApi, "run-layout");
  const decided = (id: string, decidedBy: string, status: string) => ({
    id,
    run_id: "run-layout",
    step_id: `step-${id}`,
    status,
    tool_call: { name: "sample__update", arguments: {} },
    reason: "承認が必要",
    created_at: MOCK_NOW,
    decided_by: decidedBy,
    decided_at: MOCK_NOW,
  });
  Object.assign(mockApi.state.runs[0], {
    approvals: [
      decided("admin", "system_admin", "approved"),
      decided("named", "former.user", "approved"),
      decided("gone", "deleted.user", "rejected"),
      decided("system", "system", "cancelled"),
    ],
    approval_decider_names: { admin: "システム管理者", named: "合成 花子（削除済み）" },
  });
  await page.goto("/runs?id=run-layout");
  const rows = page.getByTestId("run-approvals-section").getByRole("listitem");
  await expect(rows.nth(0)).toContainText(/システム管理者 が .+ に判断/u);
  await expect(rows.nth(1)).toContainText(/合成 花子（削除済み） が .+ に判断/u);
  await expect(rows.nth(2)).toContainText(/（削除済みのユーザー） が .+ に判断/u);
  await expect(rows.nth(3)).toContainText(/システム（自動） が .+ に判断/u);
  await expect(page.getByTestId("run-approvals-section")).not.toContainText(/system_admin|former\.user|deleted\.user/u);
  await page.getByTestId("run-approvals-section").screenshot({ path: testInfo.outputPath("run-approvals-deciders.png") });
});

function seedPendingApproval(mockApi: MockApi) {
  seedRun(mockApi, "run-layout", "waiting_approval");
  const approval: Record<string, unknown> = {
    id: "approval-layout",
    run_id: "run-layout",
    step_id: "step-query",
    status: "pending",
    tool_call: { name: "nl2sql__nl2sql_query", arguments: {} },
    reason: "承認が必要",
    created_at: MOCK_NOW,
  };
  mockApi.state.runs[0].approvals = [approval];
  return approval;
}

const CHANGED_DURING_REVIEW = "この承認の状態が変わりました。最新の内容を確認してください。";

/** 詳細の操作（狭い幅では「その他の操作」に入る）を押す。 */
async function detailAction(page: Page, name: string) {
  const bar = page.getByTestId("run-object-actions");
  await expect(bar).toBeVisible();
  const direct = bar.getByRole("button", { name, exact: true });
  if (await direct.count()) return direct.click();
  await bar.getByRole("button", { name: /その他の操作/ }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

// #919: 承認の画面（#877）と同じく、判断の結果は返却値で確かめる。
test("判断の返却値が判断済みでなければ、承認の成功と案内しない", { tag: "@responsive" }, async ({ page, mockApi }) => {
  const approval = seedPendingApproval(mockApi);
  await page.route("**/api/approvals/approval-layout/decision", async (route) => {
    // 送る前に実行が取り消された（backend は 200 で、承認を cancelled にした Run を返す）。
    approval.status = "cancelled";
    mockApi.state.runs[0].status = "cancelled";
    await route.fulfill({ json: { data: mockApi.state.runs[0], error_messages: [], warning_messages: [] } });
  });
  await page.goto("/runs?id=run-layout");
  await detailAction(page, "承認");
  await page.getByRole("alertdialog").getByRole("button", { name: "承認", exact: true }).click();
  await expect(page.getByText(CHANGED_DURING_REVIEW, { exact: true })).toBeVisible();
  await expect(page.getByText("ツールの実行を承認しました", { exact: true })).toHaveCount(0);
  // 返却値（取消済み）を反映し、承認待ちの表示を消す。
  await expect(page.getByText("承認待ち", { exact: true })).toHaveCount(0);
});

test("確認中に他の操作者が判断した承認には、古い状態で判断を送らない", { tag: "@responsive" }, async ({ page, mockApi }) => {
  const approval = seedPendingApproval(mockApi);
  await page.goto("/runs?id=run-layout");
  await detailAction(page, "却下");
  // 確認の間に他の操作者が判断した。画面は判断を送る前にその実行を読み直して確かめる（#1897）。
  approval.status = "approved";
  approval.decided_by = "another.reviewer";
  approval.decided_at = MOCK_NOW;
  await page.getByRole("alertdialog").getByRole("button", { name: "却下", exact: true }).click();
  await expect(page.getByText(CHANGED_DURING_REVIEW, { exact: true })).toBeVisible();
  expect(mockApi.lastRequest("POST", "/api/approvals/approval-layout/decision")).toBeUndefined();
});

test("一覧の2ページ目から詳細を開いて戻ると、同じページ・条件・行に戻る", { tag: "@responsive" }, async ({ page, mockApi }) => {
  for (let index = 0; index < 203; index++) seedRun(mockApi, `run-layout-${index}`);
  await page.goto("/runs");
  const pagination = page.getByTestId("run-history-pagination");
  // ページ番号を入れて移る（#1891）。3 ページ目へ移ってから、次へ・前へで 2 ページ目にする。
  await jumpToPage(pagination, 3);
  await expect(pagination).toContainText("3 / 3");
  await pagination.getByRole("button", { name: "前へ", exact: true }).click();
  await withListFilters(page.getByTestId("run-list-toolbar"), async (scope) => {
    await chooseSelectFieldOption(scope.getByTestId("run-list-toolbar-status"), "succeeded");
  });
  // 条件を変えたら 1 ページ目へ戻す。
  await expect(pagination).toContainText("1 / 3");
  await pagination.getByRole("button", { name: "次へ", exact: true }).click();
  const link = page.locator('a[data-run-id="run-layout-100"]');
  await expect(link).toBeVisible();
  // ページはサーバー側で切り出す（1 ページ 100 件。全 Run を読まない。#1897・#7208）。
  const listQuery = mockApi.lastRequest("GET", "/api/run-history")?.searchParams;
  expect([listQuery?.get("limit"), listQuery?.get("offset"), listQuery?.get("status")]).toEqual(["100", "100", "succeeded"]);
  await expect(page.locator("a[data-run-id]")).toHaveCount(100);
  await link.click();
  await page.getByRole("button", { name: "一覧へ戻る", exact: true }).click();
  await expect(pagination).toContainText("2 / 3");
  await expect(link).toBeFocused();
  await expect(link).toHaveAttribute("aria-current", "true");
  expect(mockApi.lastRequest("GET", "/api/run-history")?.searchParams.get("status")).toBe("succeeded");
});

for (const viewport of [
  { width: 1920, height: 1080 },
  { width: 1280, height: 480 },
  { width: 375, height: 812 },
  { width: 812, height: 375 },
]) {
  test(`全幅の履歴と詳細は明暗・文字拡大でもページ外へスクロールしない (${viewport.width}px)`, { tag: "@responsive" }, async ({
    page,
    mockApi,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (let index = 0; index < 14; index++) seedRun(mockApi, `run-layout-${index}`);
    await page.goto("/runs");
    await expect(page.locator('a[data-run-id="run-layout-0"]')).toBeVisible();
    for (const theme of ["light", "dark"]) {
      await page.evaluate((theme) => {
        document.documentElement.dataset.theme = theme;
      }, theme);
      await page.screenshot({ path: testInfo.outputPath(`runs-list-${theme}.png`) });
      await page.locator('a[data-run-id="run-layout-0"]').click();
      await expect(page.getByText("売上合計は100万円です。", { exact: true })).toBeVisible();
      const checkBounds = () =>
        page.evaluate(() => ({
          width: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          height: document.documentElement.scrollHeight - document.documentElement.clientHeight,
          mainWidth: document.querySelector("main")!.clientWidth,
        }));
      const before = await checkBounds();
      expect(before.width).toBeLessThanOrEqual(0);
      expect(before.height).toBeLessThanOrEqual(0);
      await page.screenshot({ path: testInfo.outputPath(`runs-detail-${theme}.png`) });
      // 処理の詳細を開いても本文の幅は変わらない。
      const technical = page.getByTestId("run-process-details");
      await page.getByTestId("run-timeline-section-summary").click();
      await technical.click();
      expect((await checkBounds()).mainWidth).toBe(before.mainWidth);
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "20px";
      });
      await technical.click();
      const expanded = await checkBounds();
      expect(expanded.width).toBeLessThanOrEqual(0);
      expect(expanded.height).toBeLessThanOrEqual(0);
      // 文字拡大は rem のサイドバーも拡大する。比較するのは同じ文字サイズでの節の開閉。
      await technical.click();
      expect((await checkBounds()).mainWidth).toBe(expanded.mainWidth);
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "";
      });
      await page.getByRole("button", { name: "一覧へ戻る", exact: true }).click();
    }
  });
}

// #1122: 開いた直後はフォーカスを動かさない。最初の Tab は「本文へスキップ」（一覧 ↔ 詳細の切り替えだけ見出し・行へ移す）。
for (const path of ["/runs", "/runs?id=run-layout", "/runs?id=new"]) {
  test(`${path} を開いた直後の最初の Tab で「本文へスキップ」にフォーカスが当たる`, { tag: "@responsive" }, async ({ page, mockApi }) => {
    seedRun(mockApi);
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.locator("main h1")).not.toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "本文へスキップ" })).toBeFocused();
  });
}


test("/runs の主一覧は表示領域に合わせて伸び、小画面は標準密度を保つ", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  const mobile = testInfo.project.name === "mobile-375";
  if (!mobile) await page.setViewportSize({ width: 1440, height: 1300 });
  for (let index = 0; index < 35; index += 1) seedRun(mockApi, `height-run-${index}`);
  await page.goto("/runs");
  const scroll = page.getByTestId("run-scroll-region");
  await expect(scroll.locator("tbody tr")).toHaveCount(35);
  const delta = () => scroll.evaluate((node) => {
    const count = window.matchMedia("(min-width: 768px)").matches ? 10 : 5;
    return node.getBoundingClientRect().bottom - node.querySelectorAll("tbody tr")[count - 1].getBoundingClientRect().bottom;
  });
  if (mobile) await expect.poll(async () => Math.abs(await delta())).toBeLessThanOrEqual(3);
  else await expect.poll(delta).toBeGreaterThan(100);
  const metrics = await scroll.evaluate((node) => ({ height: node.clientHeight, content: node.scrollHeight }));
  expect(metrics.content).toBeGreaterThan(metrics.height);
  await expect(scroll).toHaveAttribute("role", "region");
  await page.screenshot({ path: testInfo.outputPath("run-height.png"), fullPage: true });
});
