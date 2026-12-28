import { withoutFields } from "./_fixture-fields";
import { expectRunValueTypography } from "../../../platform/packages/ui/e2e/run-value-typography";
import { findLoadingStandardViolations } from "../../../platform/packages/ui/e2e/loading-checks";
import recoveryGeneratedTrace from "./fixtures/recovery-generated-trace.json";
import searchTraceParity from "./fixtures/search-trace-parity.json";
import generatedAnswers from "./fixtures/derived-answer-generated.json";
import stageOutcomes from "./fixtures/stage-outcomes.json";
import diversityStages from "./fixtures/diversity-stage-trace.json";
import contextExpansionTrace from "./fixtures/context-expansion-trace.json";
import nativeRrfDetails from "./fixtures/native-rrf-trace.json";
import nativeOnlyRrfDetails from "./fixtures/native-only-rrf-trace.json";
import weightedRrfDetails from "./fixtures/weighted-rrf-trace.json";
import { confirmTraceExplorer, inspectTraceStep } from "../../../platform/packages/ui/e2e/trace-explorer";
import { progressCardLayout } from "../../../platform/packages/ui/e2e/progress-card-checks";
import { syntheticFullCallBody, syntheticCallDetails, syntheticStageDetails } from "../../../platform/packages/ui/e2e/call-fixture";
import { expectGrowingList } from "./_list-viewport";
import { expect, type Locator, type Page, test } from "./fixtures/test";
import { mockTraceApi, ragSpan, savedSpanProgress, spanStepId, SPAN_TRACE_ID, traceSnapshotJson } from "./_chat-progress";
import {
  apiEnvelope,
  expectedControlHeight,
  expectNoPageOverflow,
  mockAuthUser,
  mockDatabaseReady,
  mockLocalAuth,
  openSidebarNav,
} from "./_helpers";
import {
  findIconTextMisalignment,
  jumpToPage,
  measureHorizontalOverflow,
} from "../../../platform/packages/ui/e2e/layout-checks";

// Issue 1890・1955（段 2）: RAG の「AI 活用」の「実行履歴」を 3 製品の共通の型（UX 契約 run-history.md）で作る。
// - 一覧: RunHistoryToolbar（検索 → 状態 → 種類 → 期間 → 実行者。FilterSelect）→ RunHistoryTable → OffsetPagination
//   （既定 100 件）。読み込み中は経過時間と表の Skeleton。条件・ページ・開いた行は作業状態に残る。
// - 状態は共通の 7 つに写し、`[data-run-status]` で確かめる（success → succeeded・blocked・error → failed）。
// - 375px は表が 2 列で、状態・日時・所要時間が題名の下の 1 行（`[data-run-history-compact-meta]`）。
// - 見え方（Issue 1889・1954）: system_admin は全員の実行、それ以外は自分が実行した実行と、自分の会話で
//   他の人（system_admin）が実行した実行。「実行者」の列と絞り込みは他の人の実行が見える利用者だけ。
// - 詳細: RunDetailLayout（概要 → 処理の経過〔タイムラインと処理の詳細〕→ 回答 → 根拠 → フィードバック）をタブ無しの 1 枚で。

const PAGE_SIZE = 100;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** 一覧の行の既定の開始の基準（期間の既定の過去 24 時間に入る、直近の時刻。#7189）。 */
const RECENT_BASE_MS = Date.now() - 2 * HOUR_MS;

/** 期間の開始（since）が今から何 ms 前か。 */
function sinceAgeMs(since: string | null | undefined) {
  return Date.now() - Date.parse(since as string);
}

interface RunRow {
  answer_diagnostics?: unknown;
  run_id: string;
  surface: "search" | "chat" | "wiki" | "graph";
  search_answer_profile_id: string | null;
  search_answer_profile_name: string | null;
  question: string | null;
  answer_generated: boolean;
  status: "success" | "blocked" | "error";
  answer_outcome: string | null;
  validation_execution?: string | null;
  confidence: string | null;
  needs_human_review: boolean | null;
  citation_count: number;
  elapsed_ms: number | null;
  error_stage: string | null;
  model_id: string | null;
  conversation_id: string | null;
  message_id: string | null;
  created_at: string;
  executed_by_me: boolean;
  executor_display_name: string;
  /** 詳細だけの項目（会話の持ち主。既定は会話のある実行なら自分）。 */
  conversation_owner_display_name?: string | null;
  owned_by_me?: boolean | null;
  /** 詳細だけの項目（失敗の種類・コードと保存できなかった記録。#2342）。 */
  error_type?: string | null;
  error_code?: string | null;
  failure_diagnosis?: { kind: string; network_failure_cause?: string | null; stage?: string | null } | null;
  storage_failures?: { step: string; error_type: string; error_code: string | null }[];
  /** 詳細だけの項目（見えている根拠と、今の権限で見られない根拠の数。#3252）。 */
  citations?: (typeof CITATION & { category_name?: string | null })[];
  withheld_evidence_count?: number;
  /** 詳細だけの項目（RAG 検索の件数と絞り込み。「RAG 検索で開く」が画面に戻す。#3309）。 */
  search_conditions?: { top_k: number | null; filters: Record<string, string> } | null;
  graph_proof_available?: boolean;
  graph_diagnostics?: { seeds: number; duplicate_refs: number; generation_calls: number | null; embedding_calls: number; stops: string[] };
  graph_search?: { mode: string; strategy: string; files?: number; requested_strategy?: string; fallback_reason?: string | null; nodes: number; edges: number; evidence: number; paths: number; max_hops: number; partial: boolean; truncated: boolean };
  /** 詳細だけの項目（Wiki 検索の範囲と件数・元の Wiki 検索の run id。#6128）。 */
  wiki_search?: { knowledge_bases: { id: string; name: string }[]; total: number | null } | null;
  wiki_run_id?: string | null;
  /** 詳細だけの項目（回答の本文。既定は 1 文）。 */
  answer?: string | null;
  /** 詳細だけの項目（モデルの呼び出しの回数と利用量。記録の無い実行は null。#3419）。 */
  usage?: {
    models: string[];
    requests: number;
    input_tokens: number;
    output_tokens: number;
    total_tokens: number;
    cached_input_tokens: number | null;
    reasoning_output_tokens: number | null;
    measurement: "complete" | "partial";
    measured_requests: number;
    /** モデルごとの内訳（#4581）。古い記録は無い。 */
    by_model?: { model: string; requests: number; input_tokens: number; output_tokens: number; total_tokens: number }[];
  } | null;
}

function run(index: number, overrides: Partial<RunRow> = {}): RunRow {
  const chat = index % 2 === 1;
  return {
    run_id: `run-${index}`,
    surface: chat ? "chat" : "search",
    search_answer_profile_id: "bv-1",
    search_answer_profile_name: "受注業務",
    question: `受注の登録方法 ${index}`,
    answer_generated: chat,
    status: "success",
    answer_outcome: chat ? "answered" : null,
    confidence: chat ? "high" : null,
    needs_human_review: chat ? false : null,
    citation_count: 2,
    elapsed_ms: 1200 + index,
    error_stage: null,
    model_id: null,
    conversation_id: chat ? `conv-${index}` : null,
    message_id: chat ? `msg-${index}` : null,
    // 期間の既定（過去 24 時間）に入る直近の時刻（行の番号が大きいほど 1 分ずつ古い）。
    created_at: new Date(RECENT_BASE_MS - index * 60 * 1000).toISOString(),
    executed_by_me: true,
    executor_display_name: "ローカル利用者",
    ...overrides,
  };
}

const CITATION = {
  document_id: "doc-1",
  chunk_id: "doc-1:c1",
  file_name: "受注マニュアル.pdf",
  text: "受注番号を入力し、登録ボタンを押します。",
  score: 0.91,
  metadata: {},
};

function detail(row: RunRow) {
  return {
    ...row,
    conversation_owner_display_name:
      row.conversation_owner_display_name !== undefined
        ? row.conversation_owner_display_name
        : row.conversation_id
          ? "ローカル利用者"
          : null,
    owned_by_me: row.owned_by_me !== undefined ? row.owned_by_me : row.conversation_id ? true : null,
    error_type: row.error_type !== undefined ? row.error_type : row.status === "error" ? "TimeoutError" : null,
    answer: row.answer !== undefined ? row.answer : row.answer_generated ? "受注番号を入力して登録します。" : null,
    answer_available: row.answer_generated,
    citations: row.citations ?? [CITATION],
    withheld_evidence_count: row.withheld_evidence_count ?? 0,
    answer_diagnostics: row.answer_diagnostics !== undefined ? row.answer_diagnostics : row.answer_generated ? { outcome: "answered", confidence: "high", execution_steps: [], query_understanding: { original_question: "合成の質問", active_profiles: ["operation_steps"] }, inquiry_conditions: { metadata_filter: { source_file_terms: ["A.pdf"], page_numbers: [2] } } } : null,
    // 処理の経過は実行の trace の API が返す span の段（共通の span の表。#3226。実行の詳細の応答には入れない）。
    // 回答を作った実行は回答の段の中に工程の span、回答を作らない検索は検索の段。
    // 対象は実行（trace の API は実行の id を対象にする）。
    progress_events: savedSpanProgress(
      row.run_id,
      row.answer_generated
        ? [
            { key: "root", spec: ragSpan.root(), at: [0, 1.2] },
            { key: "answer", spec: ragSpan.stage("answer"), at: [0, 1.1] },
            {
              key: "understand",
              spec: ragSpan.step("質問の理解"),
              at: [0, 0.3],
              // 送り直しで API への送信が呼び出しより多い工程（#2966）。
              params: { llm_calls: 1, llm_sends: 2 },
            },
            {
              key: "search",
              spec: ragSpan.step("文書検索"),
              at: [0.3, 0.8],
              details: {
                fields: [
                  { label: "検索の候補", value: "12 件（3 文書）" },
                  { label: "候補の経路", value: "ベクトルと全文の両方 4・ベクトルだけ 6・全文だけ 2" },
                  { label: "結果", value: "回答に渡す根拠 4 件（2 文書）" },
                ],
                lines: ["回答に渡す根拠:", "1. 文書 A › 第 1 章（p.3）"],
              },
            },
            // 段の詳細（見出しと値・行。#2341）。
            {
              key: "guardrail",
              spec: ragSpan.stage("answer_guardrail"),
              at: [1.1, 1.14],
              details: { fields: [{ label: "結果", value: "問題なし" }] },
            },
          ]
        : [
            { key: "root", spec: ragSpan.root(false), at: [0, 1.1], status: row.status === "error" ? "failed" : "done" },
            {
              key: "retrieval",
              spec: ragSpan.stage("retrieval"),
              at: [0, 1.1],
              status: row.status === "error" ? "failed" : "done",
            },
          ],
      { base: "2026-10-15T00:00:00Z" }
    ),
    feedback: row.answer_generated
      ? [
          {
            feedback_id: "fb-1",
            target_type: "answer",
            rating: "helpful",
            reason: null,
            document_id: null,
            created_at: "2026-10-15T01:00:00Z",
          },
        ]
      : [],
  };
}

async function mockRuns(page: Page, rows: RunRow[], { gated = false } = {}) {
  let release: () => void = () => undefined;
  const gate = gated ? new Promise<void>((resolve) => (release = resolve)) : Promise.resolve();
  const requests: URLSearchParams[] = [];
  await page.route("**/api/history/runs**", async (route) => {
    const url = new URL(route.request().url());
    const traceMatch = url.pathname.match(/^\/api\/history\/runs\/([^/]+)\/trace$/);
    if (traceMatch) {
      // 実行の trace の API（共通の span の表の snapshot。#3226）。
      const found = rows.find((item) => item.run_id === decodeURIComponent(traceMatch[1]));
      await route.fulfill(
        found
          ? { json: traceSnapshotJson(detail(found).progress_events) }
          : { status: 404, json: { data: null, error_messages: ["実行が見つかりません。"], warning_messages: [] } }
      );
      return;
    }
    const detailMatch = url.pathname.match(/^\/api\/history\/runs\/(.+)$/);
    if (detailMatch) {
      const found = rows.find((item) => item.run_id === decodeURIComponent(detailMatch[1]));
      const body = found ? withoutFields(detail(found), "progress_events") : {};
      await route.fulfill(
        found
          ? { json: apiEnvelope(body) }
          : {
              status: 404,
              json: { data: null, error_messages: ["実行が見つかりません。"], warning_messages: [] },
            }
      );
      return;
    }
    requests.push(url.searchParams);
    await gate;
    const q = url.searchParams.get("q") ?? "";
    const surface = url.searchParams.get("surface");
    const status = url.searchParams.get("status");
    const executor = url.searchParams.get("executor");
    const since = url.searchParams.get("since");
    const matched = rows.filter(
      (item) =>
        (!q || (item.question ?? "").includes(q) || item.run_id === q) &&
        (!surface || item.surface === surface) &&
        (!status || item.status === status) &&
        (!executor || (executor === "mine" ? item.executed_by_me : !item.executed_by_me)) &&
        (!since || item.created_at >= since)
    );
    const limit = Number(url.searchParams.get("limit") ?? PAGE_SIZE);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    await route.fulfill({
      json: apiEnvelope({
        // 一覧の行は利用量の全体ではなく、合計の token と計測の状態だけ（backend の JSON_VALUE と同じ。#3466）。
        items: matched.slice(offset, offset + limit).map(({ usage, ...item }) => ({
          ...item,
          total_tokens: usage ? usage.total_tokens : null,
          models: usage?.models.length ? usage.models : item.model_id ? [item.model_id] : [],
          usage_measurement: usage ? usage.measurement : null,
        })),
        total: matched.length,
        limit,
        offset,
        has_next: offset + limit < matched.length,
      }),
    });
  });
  // 件数の「全 M 件」・他の人の実行の有無を数える 1 件の取得（limit=1）を除いた、一覧の取得。
  const listRequests = () => requests.filter((params) => params.get("limit") !== "1");
  return { release, requests, listRequests };
}

function isNarrow(page: Page) {
  return (page.viewportSize()?.width ?? 1440) < 768;
}

/** ツールバーの絞り込みを選ぶ（375px は「絞り込み」のシートを開いてから選び、閉じる）。 */
async function chooseFilter(page: Page, name: string, option: string) {
  const toolbar = page.getByTestId("run-history-toolbar");
  const sheet = (await toolbar.getAttribute("data-list-toolbar-filters-layout")) === "sheet";
  if (sheet) await toolbar.getByRole("button", { name: /^絞り込み/ }).click();
  await page.getByRole("combobox", { name }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
  if (sheet) await page.getByRole("button", { name: "絞り込みを閉じる" }).click();
}

/** 表頭は固定され、表示行数（md 未満 5 行・md 以上 8 行）を超えた行は表の中で縦スクロールする。 */
async function expectScrollsInsideTable(page: Page, region: Locator) {
  await expect(region).toBeVisible();
  const expectedRows = isNarrow(page) ? 5 : 8;
  const metrics = await region.evaluate((element) => {
    const header = element.querySelector("thead")!;
    const rows = Array.from(element.querySelectorAll('tbody tr[data-row-kind="data"]'));
    const visible = rows.filter((row) => row.getBoundingClientRect().bottom <= element.getBoundingClientRect().bottom + 1);
    return {
      sticky: getComputedStyle(header).position,
      scrollable: element.scrollHeight > element.clientHeight + 1,
      visibleRows: visible.length,
    };
  });
  expect(metrics.sticky).toBe("sticky");
  expect(metrics.scrollable).toBe(true);
  if (isNarrow(page)) expect(metrics.visibleRows).toBe(expectedRows);
  else expect(metrics.visibleRows).toBeGreaterThanOrEqual(expectedRows);
}

// 時間帯の無い created_at（Oracle の TIMESTAMP の形）は、端末の時間帯によらず UTC の瞬間（#4753）。
for (const timezoneId of ["Asia/Tokyo", "UTC"]) {
  test.describe(`実行履歴の時刻（端末の時間帯 ${timezoneId}）`, () => {
    test.use({ timezoneId });

    test("時間帯の無い日時を UTC の瞬間として、システムの設定の時間帯で書く", async ({ page }) => {
      await mockLocalAuth(page);
      // 分の境目をまたがないよう、分の 30 秒に置く（開始 = 終了 - 11 秒）。
      const finishedMs = Math.floor(RECENT_BASE_MS / 60_000) * 60_000 + 30_000;
      const naive = new Date(finishedMs).toISOString().replace(/\.\d+Z$/, ".223334");
      const startedIso = new Date(finishedMs - 11_000).toISOString();
      const expected = `${startedIso.slice(0, 10).replaceAll("-", "/")} ${startedIso.slice(11, 16)}`;
      await mockRuns(page, [run(1, { created_at: naive, elapsed_ms: 11_000 })]);

      await page.goto("/history");
      await expect(page.getByTestId("run-history-row-run-1").getByText(expected, { exact: false }).locator("visible=true").first()).toBeVisible();
      await expectNoPageOverflow(page);
    });
  });
}

test.describe("実行履歴", { tag: "@responsive" }, () => {
  test("system_admin: 読み込み中は経過時間と表の Skeleton、全員の実行と実行者の列、ページ番号で移りページは再読込でも残る", async ({
    page,
  }) => {
    await mockLocalAuth(page);
    const rows = Array.from({ length: 210 }, (_, index) =>
      run(index + 1, {
        executed_by_me: index === 0,
        executor_display_name: index === 0 ? "ローカル利用者" : index % 3 === 2 ? "" : `利用者 ${index + 1}`,
        status: index === 4 ? "blocked" : index === 6 ? "error" : "success",
      })
    );
    const { release, listRequests } = await mockRuns(page, rows, { gated: true });

    await page.goto("/history");
    const loading = page.getByTestId("run-history-loading");
    await expect(loading).toBeVisible();
    await expect(loading).toContainText("実行履歴を読み込んでいます");
    await expect(loading.getByRole("timer")).toBeVisible();
    await expect(loading.locator('[data-skeleton="table"]')).toBeVisible();
    await expectNoPageOverflow(page);
    release();

    await expect(loading).toHaveCount(0);
    await expect(page.getByTestId("run-history-scope")).toContainText("すべての利用者の実行");
    const table = page.getByRole("table", { name: "実行履歴" });
    // 状態は共通の値（色・文言に頼らない）。ブロックの文言は RAG の言い方。
    await expect(page.getByTestId("run-history-row-run-1").locator('[data-run-status="succeeded"]:visible')).toBeVisible();
    await expect(page.getByTestId("run-history-row-run-5").locator('[data-run-status="blocked"]:visible')).toContainText(
      "安全チェックで停止"
    );
    await expect(page.getByTestId("run-history-row-run-7").locator('[data-run-status="failed"]:visible')).toBeVisible();
    // 題名は詳細へのリンク（新しいタブでも開ける）。下に検索・回答プロファイル。
    const title = page.getByTestId("run-history-row-run-1").locator('[data-run-id="run-1"]');
    await expect(title).toHaveAttribute("href", /\/history\/run-1$/);
    await expect(page.getByTestId("run-history-row-run-1")).toContainText("受注業務");

    if (isNarrow(page)) {
      // 375px: 表は題名だけの列で、状態・日時・所要時間・種類・実行者を題名の下の 1 行にまとめる。
      const meta = page.getByTestId("run-history-row-run-2").locator("[data-run-history-compact-meta]");
      await expect(meta).toBeVisible();
      await expect(meta).toContainText("利用者 2");
      await expect(meta).toContainText("RAG 検索");
      await expect(table.getByRole("columnheader", { name: "実行者" })).toBeHidden();
    } else {
      await expect(page.getByTestId("run-history-row-run-1").locator("[data-run-history-compact-meta]")).toBeHidden();
      await expect(table.getByRole("columnheader", { name: "実行者" })).toBeVisible();
      await expect(table.getByRole("columnheader", { name: "開始日時" })).toBeVisible();
      await expect(table.getByRole("columnheader", { name: "回答の対応" })).toBeVisible();
      // 自分の行は「自分」、引けない利用者は UUID を出さずに「削除済みのユーザー」。
      await expect(page.getByTestId("run-history-row-run-1")).toContainText("自分");
      await expect(page.getByTestId("run-history-row-run-2")).toContainText("利用者 2");
      await expect(page.getByTestId("run-history-row-run-3")).toContainText("（削除済みのユーザー）");
      await expect(page.getByTestId("run-history-row-run-2")).toContainText("回答なし（検索のみ）");
    }
    await expectScrollsInsideTable(page, page.getByRole("region", { name: "実行履歴" }));
    expect(listRequests().at(-1)?.get("limit")).toBe(String(PAGE_SIZE));
    // 期間の既定は 3 製品で共通の過去 24 時間（#7189）。
    const since = listRequests().at(-1)?.get("since");
    expect(since).toBeTruthy();
    expect(sinceAgeMs(since)).toBeGreaterThan(DAY_MS - HOUR_MS);
    expect(sinceAgeMs(since)).toBeLessThan(DAY_MS + HOUR_MS);

    const pagination = page.getByTestId("run-history-pagination");
    await expect(pagination).toContainText("1–100 / 210 件");
    await jumpToPage(pagination, 2);
    await expect(pagination).toContainText("101–200 / 210 件");
    await expect(page.getByTestId("run-history-row-run-101")).toBeVisible();
    expect(listRequests().at(-1)?.get("offset")).toBe("100");
    await expectNoPageOverflow(page);

    await page.reload();
    await expect(page.getByTestId("run-history-pagination")).toContainText("101–200 / 210 件");
  });

  test("一般の利用者: 他の人が実行した行があるときだけ実行者の列と絞り込みを出し、実行者で絞れる。ナビの「AI 活用」に History のアイコンで並ぶ", async ({
    page,
  }) => {
    await mockDatabaseReady(page);
    await mockAuthUser(page, { permissions: ["menu.chat", "menu.search", "menu.history"] });
    const adminRun = run(3, {
      question: "管理者が続けた質問",
      executed_by_me: false,
      executor_display_name: "システム管理者",
    });
    const { listRequests } = await mockRuns(page, [run(1), run(2), adminRun]);

    await page.goto("/history");
    await expect(page.getByTestId("run-history-scope")).toContainText("自分の会話で他の人が実行した実行");
    await expect(page.getByTestId("run-history-row-run-3")).toContainText("システム管理者");
    // 1 ページしかないときはページングを出さない。
    await expect(page.getByTestId("run-history-pagination")).toHaveCount(0);
    await expectNoPageOverflow(page);

    // 実行者の絞り込み（既定はすべて）。選んだ値は API の executor と作業状態に残す。
    expect(listRequests().at(-1)?.get("executor")).toBeNull();
    await chooseFilter(page, "実行者", "他の人が実行");
    await expect(page.getByTestId("run-history-row-run-3")).toBeVisible();
    await expect(page.getByTestId("run-history-row-run-1")).toHaveCount(0);
    expect(listRequests().at(-1)?.get("executor")).toBe("others");
    await expect(page.getByTestId("run-history-toolbar")).toContainText("1 件（全 3 件）");
    await page.reload();
    await expect(page.getByTestId("run-history-row-run-1")).toHaveCount(0);
    await chooseFilter(page, "実行者", "自分が実行");
    await expect(page.getByTestId("run-history-row-run-1")).toBeVisible();
    await expect(page.getByTestId("run-history-row-run-3")).toHaveCount(0);
    expect(listRequests().at(-1)?.get("executor")).toBe("mine");

    const sidebar = await openSidebarNav(page);
    const link = sidebar.getByRole("link", { name: "実行履歴" });
    await expect(link).toHaveAttribute("href", /\/history$/);
    await expect(link.locator("svg").first()).toHaveClass(/lucide-history/);
    const useItems = sidebar.getByRole("link").filter({ hasText: /^(チャット|RAG 検索|実行履歴)$/ });
    await expect(useItems).toHaveText(["チャット", "RAG 検索", "実行履歴"]);
  });

  test("一般の利用者: 自分の実行だけなら実行者の列と絞り込みを出さない", async ({ page }) => {
    await mockDatabaseReady(page);
    await mockAuthUser(page, { permissions: ["menu.chat", "menu.search", "menu.history"] });
    await mockRuns(page, [run(1), run(2)]);

    await page.goto("/history");
    await expect(page.getByTestId("run-history-row-run-1")).toBeVisible();
    await expect(page.getByRole("table", { name: "実行履歴" }).getByRole("columnheader", { name: "実行者" })).toHaveCount(0);
    await expect(page.locator("#run-history-executor")).toHaveCount(0);
  });

  test("絞り込み: 期間の既定は過去 24 時間。状態・種類・期間・検索はサーバーで絞り、条件で 0 件なら「絞り込みをクリア」、ツールバーの「条件をクリア」で既定へ戻す", async ({
    page,
  }) => {
    await mockLocalAuth(page);
    const recent = new Date(Date.now() - HOUR_MS).toISOString();
    const { listRequests } = await mockRuns(page, [
      run(1, { created_at: recent }),
      run(2, { status: "error", question: "失敗した質問", created_at: recent }),
      run(3, { created_at: new Date(Date.now() - 20 * DAY_MS).toISOString() }),
    ]);

    await page.goto("/history");
    await expect(page.getByTestId("run-history-row-run-1")).toBeVisible();
    // 既定の過去 24 時間より前の実行は出さず、件数で全件があることを伝える。既定のままなら「条件をクリア」を出さない（#3386）。
    await expect(page.getByTestId("run-history-row-run-3")).toHaveCount(0);
    expect(sinceAgeMs(listRequests().at(-1)?.get("since"))).toBeGreaterThan(DAY_MS - HOUR_MS);
    const toolbar = page.getByTestId("run-history-toolbar");
    await expect(toolbar).toContainText("2 件（全 3 件）");
    await expect(toolbar.getByRole("button", { name: "条件をクリア" })).toHaveCount(0);
    if (!isNarrow(page)) await expect(page.getByRole("combobox", { name: "期間" })).toContainText("過去 24 時間");

    await chooseFilter(page, "状態", "失敗");
    await expect(page.getByTestId("run-history-row-run-2")).toBeVisible();
    await expect(page.getByTestId("run-history-row-run-1")).toHaveCount(0);
    expect(listRequests().at(-1)?.get("status")).toBe("error");
    await expect(toolbar).toContainText("1 件（全 3 件）");

    await chooseFilter(page, "状態", "すべて");
    await chooseFilter(page, "種類", "チャット");
    expect(listRequests().at(-1)?.get("surface")).toBe("chat");
    await expect(page.getByTestId("run-history-row-run-1")).toBeVisible();
    await expect(page.getByTestId("run-history-row-run-2")).toHaveCount(0);

    // 期間は開始の時刻（ISO 8601）を since で送る。
    await chooseFilter(page, "期間", "過去 7 日");
    const since = listRequests().at(-1)?.get("since");
    expect(sinceAgeMs(since)).toBeGreaterThan(7 * DAY_MS - HOUR_MS);
    expect(sinceAgeMs(since)).toBeLessThan(7 * DAY_MS + HOUR_MS);
    await expect(page.getByTestId("run-history-row-run-1")).toBeVisible();
    await expect(page.getByTestId("run-history-row-run-3")).toHaveCount(0);

    // 条件をすべて既定へ戻す（ツールバーの「条件をクリア」）。期間は過去 24 時間へ戻る。
    await toolbar.getByRole("button", { name: "条件をクリア" }).click();
    await expect(page.getByTestId("run-history-row-run-2")).toBeVisible();
    await expect(page.getByTestId("run-history-row-run-3")).toHaveCount(0);
    expect(listRequests().at(-1)?.get("surface")).toBeNull();
    expect(sinceAgeMs(listRequests().at(-1)?.get("since"))).toBeGreaterThan(DAY_MS - HOUR_MS);
    expect(sinceAgeMs(listRequests().at(-1)?.get("since"))).toBeLessThan(DAY_MS + HOUR_MS);

    // 「すべて」は既定からの変更として「条件をクリア」を出し、再読込の後も残す。
    await chooseFilter(page, "期間", "すべて");
    await expect(page.getByTestId("run-history-row-run-3")).toBeVisible();
    expect(listRequests().at(-1)?.get("since")).toBeNull();
    await expect(toolbar).toContainText("全 3 件");
    await expect(toolbar.getByRole("button", { name: "条件をクリア" })).toBeVisible();
    await page.reload();
    await expect(page.getByTestId("run-history-row-run-3")).toBeVisible();
    expect(listRequests().at(-1)?.get("since")).toBeNull();

    // 実行 ID でも探せる。
    const search = page.getByRole("searchbox", { name: "質問・実行 ID で絞り込み" });
    await search.fill("run-2");
    await expect(page.getByTestId("run-history-row-run-2")).toBeVisible();
    await expect(page.getByTestId("run-history-row-run-1")).toHaveCount(0);

    await search.fill("存在しない");
    await expect(page.getByText("条件に一致する実行がありません")).toBeVisible();
    expect(listRequests().at(-1)?.get("q")).toBe("存在しない");
    await page.getByRole("button", { name: "絞り込みをクリア" }).click();
    await expect(page.getByTestId("run-history-row-run-1")).toBeVisible();
    await expect(page.getByTestId("run-history-row-run-3")).toHaveCount(0);
    await expectNoPageOverflow(page);
  });

  test("過去 24 時間に実行が無く、それより前にはあるときは、期間を「すべて」にする操作を出す（#3386）", async ({ page }) => {
    await mockLocalAuth(page);
    const { listRequests } = await mockRuns(page, [run(1, { created_at: new Date(Date.now() - 20 * DAY_MS).toISOString() })]);
    await page.goto("/history");
    const empty = page.getByTestId("run-history-period-empty");
    await expect(empty).toContainText("過去 24 時間の実行はありません");
    await expect(empty).toContainText("期間を「すべて」にすると表示します");
    await expect(page.getByText("実行はまだありません")).toHaveCount(0);
    await expectNoPageOverflow(page);
    await empty.getByRole("button", { name: "すべての期間を表示" }).click();
    await expect(page.getByTestId("run-history-row-run-1")).toBeVisible();
    expect(listRequests().at(-1)?.get("since")).toBeNull();
  });

  test("実行がまだ無いときの空の状態", async ({ page }) => {
    await mockLocalAuth(page);
    await mockRuns(page, []);
    await page.goto("/history");
    await expect(page.getByText("実行はまだありません")).toBeVisible();
    await expectNoPageOverflow(page);
  });

  test("詳細: 長いファイル名の根拠の行は名前を省略して頁は残し、回答のカードが横にはみ出さない（#3353）", async ({ page }, testInfo) => {
    await mockLocalAuth(page);
    const longName = "合成の文書_長いファイル名の例_第03版_項目の一覧と確認の方法_2026年度_改訂.pdf";
    const answer = [
      "合成の手続きは 2 段階です。",
      "",
      "資料により確認できた事項",
      "",
      "・対象の行の終了日を入力します。",
      `根拠：${longName} p.12`,
      "・新しい開始日の行を追加します。",
      `根拠：${longName} p.13`,
    ].join("\n");
    const citation = { ...CITATION, file_name: longName, metadata: { page: 12 } };
    await mockRuns(page, [run(1, { answer, citations: [citation] })]);

    await page.goto("/history/run-1");
    const card = page.getByTestId("run-history-answer");
    const link = card.getByTestId("answer-citation-link").first();
    await expect(link).toBeVisible();
    // 全文は読み上げの名前に残す（省略しても何の根拠か分かる。省略したときは全文の Tooltip も出す）。
    await expect(link).toHaveAccessibleName(new RegExp(`${longName} p\\.12`));
    // 根拠の行はカードの幅に収め、長い名前は末尾を省略する（本文は折り返す）。
    const metrics = await card.evaluate((element) => {
      const cardBox = element.getBoundingClientRect();
      const button = element.querySelector<HTMLElement>('[data-testid="answer-citation-link"]')!;
      const label = button.querySelector<HTMLElement>("span") ?? button;
      const location = button.querySelector<HTMLElement>(":scope > span:last-child") ?? button;
      const locationBox = location.getBoundingClientRect();
      return {
        locationVisible: locationBox.width > 0 && locationBox.right <= cardBox.right + 1 && location.scrollWidth <= location.clientWidth + 1,
        cardOverflow: element.scrollWidth - element.clientWidth,
        buttonRight: button.getBoundingClientRect().right - cardBox.right,
        truncated: label.scrollWidth > label.clientWidth,
      };
    });
    expect(metrics.cardOverflow).toBeLessThanOrEqual(1);
    expect(metrics.buttonRight).toBeLessThanOrEqual(1);
    expect(metrics.locationVisible).toBe(true);
    // 頁は省略しない（名前だけを省略する）。
    await expect(link.locator(":scope > span").last()).toHaveText("p.12");
    if (isNarrow(page)) {
      expect(metrics.truncated).toBe(true);
      await expect(link).toHaveAttribute("data-truncated", "true");
    }
    await card.screenshot({ path: testInfo.outputPath("answer-long-citations.png") });
    await expectNoPageOverflow(page);
  });

  // #4632: 1 つの項目が複数行（隣り合う表の行をまとめた引用など）でも、全行を項目の本文に出し、その後の根拠の行を
  // 項目の根拠のリンクにする（地の文の段落にしない）。表の行が並んでも回答のカードが横にはみ出さない。
  for (const theme of ["light", "dark"] as const) {
    test(`詳細: 複数行の項目は全行を項目に出し、その後の根拠の行をリンクにする（#4632・${theme}）`, async ({ page }, testInfo) => {
      await page.addInitScript((value) => {
        window.localStorage.setItem("production-ready-suite.ui", JSON.stringify({ state: { theme: value }, version: 0 }));
      }, theme);
      await mockLocalAuth(page);
      const rows = [
        "| A1 | 合成の品目 1 | 120 |",
        "| A2 | 合成の品目 2 | 340 |",
        "| A3 | 合成の品目 3 | 560 |",
        "| A4 | SYNTHETIC-ITEM-CODE-0004-ABCDEFGHIJKLMNOPQRSTUVWXYZ | 780 |",
        "| A5 | 合成の品目 5 | 910 |",
        "| A6 | 合成の品目 6 | 230 |",
        "| A7 | 合成の品目 7 | 450 |",
        "| A8 | 合成の品目 8 | 670 |",
      ];
      const answer = [
        "合成の表の 8 行の合計は 4060 です。",
        "",
        "資料により確認できた事項",
        "",
        "・" + rows[0],
        ...rows.slice(1),
        "根拠：合成の表.md p.1",
        "・合計は各行の値を足して求めます。",
        "根拠：合成の表.md p.2",
      ].join("\n");
      const citations = [
        { ...CITATION, chunk_id: "doc-1:c1", file_name: "合成の表.md", metadata: { page: 1 } },
        { ...CITATION, chunk_id: "doc-1:c2", file_name: "合成の表.md", metadata: { page: 2 } },
      ];
      await mockRuns(page, [run(1, { answer, citations })]);

      await page.goto("/history/run-1");
      const card = page.getByTestId("run-history-answer");
      const section = card
        .getByTestId("answer-section")
        .filter({ has: page.getByRole("heading", { name: "資料により確認できた事項", exact: true }) });
      // 地の文の段落（節の中の文）も listitem なので、2 つだけなら続きの行と根拠の行は段落になっていない。
      const items = section.getByRole("listitem");
      await expect(items).toHaveCount(2);
      // 1 つ目の項目は表の 8 行を共有の表で出し（記号のまま出さない。#4734）、根拠の行は項目のリンク（地の文の段落ではない）。
      await expect(items.first()).not.toContainText("| A1 |");
      for (const row of rows) {
        for (const cell of row.split("|").map((value) => value.trim()).filter(Boolean)) {
          await expect(items.first()).toContainText(cell);
        }
      }
      await expect(items.first().getByTestId("answer-citation-link")).toHaveCount(1);
      await expect(items.first().getByTestId("answer-citation-link")).toContainText("合成の表.md");
      await expect(items.nth(1).getByTestId("answer-citation-link")).toHaveCount(1);
      // 長い値があっても回答のカードの幅を超えない（表の中でスクロールする）。
      const metrics = await card.evaluate((element) => ({
        cardOverflow: element.scrollWidth - element.clientWidth,
        itemOverflow: Math.max(
          ...[...element.querySelectorAll<HTMLElement>('[data-testid="answer-section"] li')].map(
            (item) => item.getBoundingClientRect().right - element.getBoundingClientRect().right,
          ),
        ),
      }));
      expect(metrics.cardOverflow).toBeLessThanOrEqual(1);
      expect(metrics.itemOverflow).toBeLessThanOrEqual(1);
      await card.screenshot({ path: testInfo.outputPath(`answer-multiline-item-${theme}.png`) });
      await expectNoPageOverflow(page);
      // 根拠のリンクから原文のサイドパネルを開ける。
      await items.first().getByTestId("answer-citation-link").click();
      await expect(page.getByRole("dialog")).toBeVisible();
    });
  }

  test("詳細: 処理の経過の読み込み中は節の先頭に文言と経過時間を 1 か所だけ出し、閉じた見出しの形の Skeleton で覆う（#4649）", async ({
    page,
  }, testInfo) => {
    await mockLocalAuth(page);
    await mockRuns(page, [run(1)]);
    // 実行の trace の取得だけを止める（mockRuns より後に登録して先に当てる）。
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/history/runs/run-1/trace", async (route) => {
      await gate;
      await route.fallback();
    });

    await page.goto("/history/run-1");
    const timeline = page.getByTestId("run-history-timeline");
    const loading = timeline.getByTestId("run-history-timeline-loading");
    await expect(loading).toContainText("処理の経過を読み込んでいます");
    await expect(page.getByRole("timer")).toHaveCount(1);
    expect(await findLoadingStandardViolations(page, { expectCount: 1, skeleton: true })).toEqual([]);
    await timeline.screenshot({ path: testInfo.outputPath("loading-run-history-trace.png") });

    release();
    await expect(loading).toHaveCount(0);
    await expect(page.getByTestId("run-history-timeline-summary")).toBeVisible();
  });

  test("詳細: 概要 → 処理の経過（処理の詳細を含む）→ 回答 → 根拠 → フィードバックの 1 枚。一覧へ戻ると条件・ページと開いた行が戻る", async ({
    page,
  }, testInfo) => {
    await mockLocalAuth(page);
    const rows = Array.from({ length: 30 }, (_, index) => run(index + 1));
    await mockRuns(page, rows);

    await page.goto("/history");
    await chooseFilter(page, "種類", "チャット");
    await expect(page.getByTestId("run-history-row-run-1")).toBeVisible();
    await page.getByTestId("run-history-pagination").getByRole("combobox", { name: "表示件数" }).click();
    await page.getByRole("option", { name: "10 件" }).click();
    await jumpToPage(page.getByTestId("run-history-pagination"), 2);
    await expect(page.getByTestId("run-history-pagination")).toContainText("11–15 / 15 件");
    await page.getByTestId("run-history-row-run-21").locator('[data-run-id="run-21"]').click();
    await expect(page).toHaveURL(/\/history\/run-21$/);

    const detailRoot = page.getByTestId("run-history-detail");
    const sections = await detailRoot.evaluate((element) =>
      Array.from(element.children).map((child) => child.getAttribute("data-testid"))
    );
    expect(sections).toEqual([
      "run-history-summary",
      "run-history-timeline",
      "run-history-answer",
      "run-history-evidence",
      "run-history-feedback",
    ]);
    // タブは無い（根拠・処理の経過をページ内検索・読み上げで届くように）。
    await expect(page.getByRole("tablist")).toHaveCount(0);

    const summary = page.getByTestId("run-history-summary");
    await expect(summary.locator("[data-run-summary-heading] [data-status-variant]")).toHaveCount(0);
    await expect(summary.locator("[data-run-status]")).toHaveCount(0);
    await summary.screenshot({path: testInfo.outputPath("summary-without-badges.png")});
    await expect(summary).toContainText("受注の登録方法 21");
    await expect(summary.locator('[data-run-fact="target"]')).toContainText("受注業務");
    await expect(summary.locator('[data-run-fact="executor"] dd')).toHaveText("自分");
    // 自分が実行した自分の会話は「会話の持ち主」を出さない。
    await expect(summary.locator('[data-run-fact="owner"]')).toHaveCount(0);
    await expect(page.getByTestId("run-history-open-chat")).toHaveAttribute(
      "href",
      /\/previous-chat\?search_answer_profile_id=bv-1&conversation_id=conv-21#message-msg-21$/
    );
    // 読み上げ名は見えている文言で始める（WCAG 2.5.3 Label in Name。#4558）。
    await expect(page.getByTestId("run-history-open-chat")).toHaveText("会話を開く");
    await expect(page.getByTestId("run-history-open-chat")).toHaveAccessibleName("会話を開く（この実行のチャット）");
    await expect(page.getByTestId("run-history-answer")).toContainText("受注番号を入力して登録します。");
    // 根拠はチャットと同じ部品（「AI に渡した N 件 …」の折りたたみ。既定は閉じる。#2328）。
    const evidence = page.getByTestId("run-history-evidence").getByTestId("answer-citations");
    await expect(evidence.locator("summary")).toContainText("AI に渡した");
    await expect(evidence).not.toHaveAttribute("open", "");
    await evidence.locator("summary").click();
    await expect(page.getByTestId("run-history-citations")).toContainText("受注マニュアル.pdf");
    await expect(page.getByTestId("run-history-citations")).toHaveClass(/bounded-scroll-area-lg/);

    // 処理の経過: 既定は「N ステップ・合計 M 秒」の 1 行に閉じる（回答の根拠・チャットの処理の経過と同じ開閉。#2473）。
    // 段の数は入れ子の工程も数える。開くと段と、回答フローの工程（字下げ）。所要時間は文字でも出す。
    const timeline = page.getByTestId("run-history-timeline");
    const timelineSummary = page.getByTestId("run-history-timeline-summary");
    await expect(timelineSummary).toContainText("4 ステップ・合計 1.2 秒");
    await expect(timeline.locator("details[data-run-timeline-section]")).not.toHaveAttribute("open", "");
    await expect(timeline.locator("[data-run-timeline-step]").first()).toBeHidden();
    await timelineSummary.click();
    // 行は span の木（#3226）: 包む段（質問の条件を整理して回答を作る）と、その子の工程（字下げ）。
    await expect(timeline.locator("[data-run-timeline-step]")).toHaveCount(4);
    await expect(timeline.locator("[data-run-timeline-step]").nth(0)).toContainText("質問の条件を整理して回答を作る");
    await expect(timeline.locator("[data-run-timeline-step]").nth(1)).toHaveAttribute("data-level", "1");
    await expect(timeline.locator("[data-run-timeline-step]").nth(1)).toContainText("0.3 秒");
    await expect(timeline.locator("[data-run-result-summary]")).toHaveText(["回答に渡す根拠 4 件（2 文書）", "問題なし"]);
    await expect(timeline.locator("[data-run-timeline-step]").nth(3)).toContainText("回答に安全上の問題がないか検査する");
    if (!isNarrow(page)) await expect(timeline.locator("[data-run-timeline-bar]").first()).toBeVisible();
    // 段の詳細（#2341）: 行を開くと工程の詳細と技術の値（span の名前）を出す（既定で閉じる）。
    const steps = timeline.locator("[data-run-timeline-step]");
    await inspectTraceStep(page, timeline, (await steps.nth(1).getAttribute("data-run-timeline-step"))!);
    await expect(page.locator("[data-trace-technical]")).toContainText("rag.engine.stage");
    await page.getByRole("button", {name: "経過に戻る", exact: true}).click();
    const searchToggle = steps.nth(2).locator("[data-run-timeline-toggle]");
    await expect(searchToggle).toHaveAttribute("aria-expanded", "false");
    await searchToggle.click();
    await expect(searchToggle).toHaveAttribute("aria-expanded", "true");
    const searchDetails = steps.nth(2).locator("[data-run-timeline-details]");
    await expect(searchDetails.locator("dt").first()).toHaveText("検索の候補");
    await expect(searchDetails).toContainText("12 件（3 文書）");
    await expect(searchDetails).toContainText("1. 文書 A › 第 1 章（p.3）");
    // 文字の横のアイコン（状態・開閉の印）は、文字の 1 行目の中心にそろえる（#2371）。
    expect(await findIconTextMisalignment(page, { root: '[data-testid="run-history-timeline"]' })).toEqual([]);
    await expectNoPageOverflow(page);
    await searchToggle.click();
    await expect(searchDetails).toBeHidden();
    const guardrailToggle = steps.nth(3).locator("[data-run-timeline-toggle]");
    await guardrailToggle.click();
    await expect(steps.nth(3).locator("[data-run-timeline-details]")).toContainText("問題なし");

    await expect(page.getByTestId("run-history-feedback-open-fb-1")).toHaveAttribute(
      "href",
      /\/feedback\?feedback=fb-1&period=all$/
    );
    // 処理の詳細（回答の記録の詳細と識別子。チャットの処理の経過と同じ名前・部品）は、処理の経過の節の中のタイムラインの
    // 後ろに既定で閉じて置く。根拠の節の後ろやページの末尾に別の節として出さない（#2325）。
    const technical = timeline.getByTestId("run-history-technical");
    const processDetailsSummary = page.getByTestId("run-history-process-details");
    await expect(processDetailsSummary).toHaveText("処理の詳細");
    const lastStepBox = await timeline.locator("[data-run-timeline-step]").last().boundingBox();
    const detailsSummaryBox = await processDetailsSummary.boundingBox();
    expect(lastStepBox && detailsSummaryBox && detailsSummaryBox.y > lastStepBox.y).toBeTruthy();
    await expect(technical.getByText("conv-21")).toBeHidden();
    await processDetailsSummary.click();
    await expect(technical.getByText("conv-21")).toBeVisible();
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (value: string) => { document.documentElement.dataset.copiedId = value; } } }));
    for (const [label, value] of [["Trace ID", SPAN_TRACE_ID], ["会話 ID", "conv-21"], ["回答メッセージ ID", "msg-21"]]) {
      await technical.getByRole("button", { name: `${label} をコピー`, exact: true }).click();
      await expect.poll(() => page.evaluate(() => document.documentElement.dataset.copiedId)).toBe(value);
    }
    // 「処理の詳細」の先頭に Trace ID（「トレースの詳細」の 2 つ目の表示は無い。#3226）。
    await expect(technical.locator("[data-trace-id-row]")).toContainText(SPAN_TRACE_ID);
    await expect(page.getByTestId("trace-details-toggle")).toHaveCount(0);
    await expect(technical.getByText("信頼度: high")).toHaveCount(0);
    await expect(technical.locator("[data-process-identifier]")).toHaveCount(3);
    await expect(technical.getByRole("button", { name: "会話 ID をコピー", exact: true })).toBeVisible();
    await expect(technical.getByRole("button", { name: "回答メッセージ ID をコピー", exact: true })).toBeVisible();
    await expect(technical.locator("[data-run-used-models]")).toBeVisible();
    // 信頼度は回答の記録の詳細のバッジだけに出し、識別子の一覧に重ねない。旧「回答の詳細」「技術的な詳細」は出さない。
    await expect(technical.getByText("回答の確からしさ", { exact: true })).toHaveCount(0);
    await expect(page.getByText("回答の詳細", { exact: true })).toHaveCount(0);
    await expect(page.getByText("技術的な詳細", { exact: true })).toHaveCount(0);
    await expect(page.getByTestId("run-history-evidence").getByText("信頼度: high")).toHaveCount(0);
    await expectNoPageOverflow(page);

    await page.getByRole("button", { name: "実行履歴の一覧へ戻る" }).click();
    await expect(page).toHaveURL(/\/history$/);
    await expect(page.getByTestId("run-history-pagination")).toContainText("11–15 / 15 件");
    await expect(page.getByTestId("run-history-row-run-21").locator('[data-run-id="run-21"]')).toHaveAttribute(
      "aria-current",
      "true"
    );
    await expect(page.getByTestId("run-history-row-run-1")).toHaveCount(0);
  });

  test("詳細: 回答を作らない RAG 検索は根拠だけ、失敗は理由の Banner、見えない実行は理由を出す", async ({ page }) => {
    await mockLocalAuth(page);
    await mockRuns(page, [
      run(2),
      run(4, { status: "error", error_stage: "retrieval", error_type: "DatabaseError", error_code: "ORA-03146" }),
      // 回答は作ったが会話に保存できなかった実行（#2342）。
      run(6, {
        storage_failures: [{ step: "chat_message_save", error_type: "DatabaseError", error_code: "ORA-40441" }],
      }),
    ]);

    await page.goto("/history/run-2");
    const summary = page.getByTestId("run-history-summary");
    await expect(summary).toBeVisible();
    await expect(summary.locator('[data-run-fact="kind"] dd')).toHaveText("RAG 検索");
    await expect(summary.locator("[data-run-summary-heading] [data-status-variant]")).toHaveCount(0);
    await expect(page.getByTestId("run-history-answer")).toHaveCount(0);
    await expect(page.getByTestId("run-history-citations")).toContainText("受注マニュアル.pdf");
    // 会話の無い実行には会話への導線を出さない。
    await expect(page.getByTestId("run-history-open-chat")).toHaveCount(0);

    await page.goto("/history/run-4");
    await expect(summary).toBeVisible();
    await expect(summary.locator("[data-run-status]")).toHaveCount(0);
    // 失敗は共通の失敗のカード: 止まった段を含む 1 文目・次の操作・開いた「詳細」（#2342）。
    const failure = summary.getByTestId("run-history-failure");
    await expect(failure.getByRole("alert")).toContainText("「文書から根拠の候補を検索する」で処理が止まりました。");
    await expect(failure).toContainText("管理者への連絡には実行 ID を添えてください");
    await expect(failure).toContainText("原因の詳細は記録されていません");
    await expect(failure).toContainText("ORA-03146");
    await expect(summary.locator('[data-run-fact="errorStage"]')).toContainText("検索");
    // 技術的な詳細（処理の経過の中の処理の詳細に畳む）にも同じ名前でエラーコードを出す。
    await page.getByTestId("run-history-timeline-summary").click();
    await page.getByTestId("run-history-process-details").click();
    await expect(page.getByTestId("run-history-technical").locator('[data-run-fact="failure-errorCode"]')).toHaveCount(0);
    await expect(page.getByTestId("run-history-timeline").locator('[data-status="failed"]')).toContainText("失敗");
    await expect(page.getByTestId("run-history-evidence")).toHaveCount(0);

    await page.goto("/history/run-6");
    const storage = page.getByTestId("run-history-storage-failure");
    await expect(storage).toContainText("回答は表示していますが、一部を保存できませんでした。");
    await expect(storage).toContainText("会話に保存できなかったため");
    await expect(storage.getByRole("alert")).toHaveCount(0);

    await page.goto("/history/run-missing");
    await expect(page.getByText("実行が見つかりません。")).toBeVisible();
  });

  for (const [requested, method, reason, message] of [
    ["select_ai", "Select AI（廃止）", "start_mismatch", "起点が指定と異なる"],
    ["select_ai", "Select AI（廃止）", "start_invalid", "起点の有効期限が切れたか"],
    ["select_ai", "Select AI（廃止）", "start", "経路の起点を確認できませんでした。"],
    ["select_ai", "Select AI（廃止）", "changed", "検索時の条件を確認できなかったため"],
    ["select_ai", "Select AI（廃止）", "budget", "呼び出し回数の上限"],
    ["select_ai", "Select AI（廃止）", "timeout", "待ち時間を超えました"],
    ["vector", "ベクトル（廃止）", "embedding", "質問をベクトルに変換"],
    ["keyword", "キーワード（廃止）", null, ""],
  ] as const) {
    test(`Graph 検索で指定した方法と実際の方法を区別する ${reason ?? requested}`, { tag: "@responsive" }, async ({ page }) => {
      await mockLocalAuth(page);
      await mockRuns(page, [run(4, {
        run_id: "run-graph", surface: "graph", question: "合成の質問",
        answer_generated: false, citations: [], citation_count: 0,
        graph_search: { mode: "question", strategy: "keyword", nodes: 5, edges: 6, evidence: 2,
          paths: 3, max_hops: 2, partial: false, truncated: true, requested_strategy: requested, fallback_reason: reason },
        graph_diagnostics: { seeds: 7, duplicate_refs: 9, generation_calls: null, embedding_calls: 0, stops: ["time", "fanout"] },
      })]);
      await page.goto("/history/run-graph");
      const summary = page.getByTestId("run-history-summary");
      await expect(summary.locator('[data-run-fact="graphStrategy"] dd')).toHaveText(requested === "keyword" ? method : `${method} → キーワード（廃止）`);
      await expect(summary.locator('[data-run-fact="graphSeeds"] dd')).toHaveText("7 件");
      await expect(summary.locator('[data-run-fact="graphDuplicates"] dd')).toHaveText("9 件");
      await expect(summary.locator('[data-run-fact="graphCalls"] dd')).toHaveText("Select AI（廃止） 不明 ・ 埋め込み 0 回");
      await expect(summary.locator('[data-run-fact="graphStops"] dd')).toHaveText("制限時間、分岐数の上限");
      const why = summary.locator('[data-run-fact="graphReason"] dd');
      if (reason) await expect(why).toContainText(message);
      else await expect(why).toHaveCount(0);
      await expectNoPageOverflow(page);
    });
  }

  test("質問の Graph 検索は方法を 1 つだけ示し、経路の件数を出さない（#7171）", { tag: "@responsive" }, async ({ page }) => {
    await mockLocalAuth(page);
    await mockRuns(page, [run(4, {
      run_id: "run-graph", surface: "graph", question: "合成の質問",
      answer_generated: false, citations: [], citation_count: 0,
      graph_search: { mode: "question", strategy: "graph", nodes: 5, edges: 6, evidence: 2, files: 3,
        paths: 0, max_hops: 0, partial: false, truncated: false, requested_strategy: "graph", fallback_reason: null },
      graph_diagnostics: { seeds: 7, duplicate_refs: 0, generation_calls: 0, embedding_calls: 1, stops: [] },
    })]);
    await page.goto("/history/run-graph");
    const summary = page.getByTestId("run-history-summary");
    await expect(summary.locator('[data-run-fact="graphStrategy"] dd')).toHaveText("Graph 検索");
    await expect(summary.locator('[data-run-fact="graphPaths"]')).toHaveCount(0);
    // 検索を絞ったファイルの数（D-7187）。
    await expect(summary.locator('[data-run-fact="fileScope"] dd')).toHaveText("3 件");
    await expect(summary.locator('[data-run-fact="graphCalls"] dd')).toHaveText("埋め込み 1 回");
  });

  test("Graph 検索の種類と集計を確認し、原文を再表示しない", { tag: "@responsive" }, async ({ page }) => {
    await mockLocalAuth(page);
    const { listRequests } = await mockRuns(page, [run(2), run(4, {
      run_id: "run-graph", surface: "graph", question: "合成の部署と担当者のつながりを確認",
      answer_generated: false, citations: [], citation_count: 0,
      graph_search: { mode: "question", strategy: "keyword", nodes: 5, edges: 6, evidence: 2,
        paths: 3, max_hops: 2, partial: false, truncated: true },
    })]);
    await page.goto("/history");
    await expect(page.getByTestId("run-history")).toContainText("合成の部署");
    await chooseFilter(page, "種類", "Graph 検索");
    await expect.poll(() => listRequests().at(-1)?.get("surface")).toBe("graph");
    const links = page.getByTestId("run-history").getByRole("link");
    await expect(links).toHaveCount(1);
    await links.first().click();
    const summary = page.getByTestId("run-history-summary");
    await expect(summary.locator('[data-run-fact="graphStrategy"] dd')).toHaveText("キーワード（廃止）");
    await expect(summary.locator('[data-run-fact="graphReason"]')).toHaveCount(0);
    await expect(summary.locator('[data-run-fact="graphRange"] dd')).toContainText("エンティティ 5 件");
    await expect(summary.locator('[data-run-fact="graphPaths"] dd')).toHaveText("3 件 ・ 最長 2 ホップ");
    await expect(page.getByTestId("run-history-graph")).toBeVisible();
    await expect(page.getByTestId("run-history-evidence")).toHaveCount(0);
    await expectNoPageOverflow(page);
  });

  test("Wiki 検索: 種類で絞れ、詳細に範囲・件数・上位の原文を出し、Wiki の原文からのチャットは元の Wiki 検索へ移れる（Issue 6128）", async ({ page }, testInfo) => {
    await mockLocalAuth(page);
    const hits = Array.from({ length: 10 }, (_, index) => ({
      document_id: `doc-${index}`,
      chunk_id: String(index).padStart(64, "0"),
      file_name: `合成の文書 ${index + 1}.md`,
      text: `合成の原文 ${index + 1}`,
      score: 0,
      metadata: {},
    }));
    const { listRequests } = await mockRuns(page, [
      run(1, { wiki_run_id: "run-wiki" }),
      run(2),
      run(3, {
        run_id: "run-wiki",
        surface: "wiki",
        question: "合成の質問 W",
        answer_generated: false,
        answer_outcome: null,
        confidence: null,
        needs_human_review: null,
        conversation_id: null,
        message_id: null,
        citation_count: hits.length,
        citations: hits,
        wiki_search: { knowledge_bases: [{ id: "kb-a", name: "ナレッジベース A" }], total: 17 },
      }),
    ]);
    // Wiki 検索の実行は、検索の段の span を残す（RAG 検索と同じ処理の経過。#6247）。
    const wikiStages = ["Wiki: キーワードの検索", "Wiki: 目録の読み込み", "Wiki: 質問のベクトル化", "Wiki: 案内の候補の検索", "検索結果の統合（RRF）", "Wiki: 要約と関係の読み込み"];
    await mockTraceApi(page, {
      "run-wiki": savedSpanProgress(
        "run-wiki",
        [{ key: "root", spec: { name: "rag.wiki_search", root: true } }, ...wikiStages.map((name, index) => ({ key: `stage-${index}`, spec: ragSpan.step(name, "root") }))],
        { terminal: "done" },
      ),
    });

    await page.goto("/history");
    await expect(page.getByTestId("run-history")).toContainText("合成の質問 W");
    await chooseFilter(page, "種類", "Wiki 検索");
    expect(listRequests().at(-1)?.get("surface")).toBe("wiki");
    await expect(page.getByTestId("run-history").getByRole("link")).toHaveCount(1);
    await expect(page.getByTestId("run-history").getByRole("link")).toContainText("合成の質問 W");
    await expectNoPageOverflow(page);
    await page.screenshot({ path: testInfo.outputPath("wiki-run-list.png"), fullPage: true });

    // Wiki で選んだ原文からのチャットの詳細から、元の Wiki 検索の実行へ移る（一方向）。
    await page.goto("/history/run-1");
    await page.getByTestId("run-history-open-wiki-run").click();
    await expect(page).toHaveURL(/\/history\/run-wiki$/);
    const summary = page.getByTestId("run-history-summary");
    await expect(summary.locator('[data-run-fact="kind"] dd')).toHaveText("Wiki 検索");
    await expect(summary.locator('[data-run-fact="wikiKnowledgeBases"] dd')).toHaveText("ナレッジベース A");
    await expect(summary.locator('[data-run-fact="wikiTotal"] dd')).toHaveText("17");
    await expect(summary.locator('[data-run-fact="citations"]')).toHaveCount(0);
    const table = page.getByTestId("run-history-wiki-hits");
    await expect(table.locator('tbody tr[data-row-kind="data"]')).toHaveCount(10);
    await expect(table).toContainText("合成の原文 1");
    await expect(table).toContainText("合成の文書 1.md");
    // 処理の経過は RAG 検索の実行と同じ部品で、Wiki 検索の段を出す（古い形式の案内にしない。#6247）。
    await page.getByTestId("run-history-timeline-summary").click();
    for (const name of wikiStages) await expect(page.getByTestId("run-history-timeline")).toContainText(name);
    await expect(page.getByText("この実行は古い形式の記録のため、処理の経過を表示できません。", { exact: true })).toHaveCount(0);
    // Wiki 検索の詳細には元の検索・会話・RAG 検索への導線を出さない。
    await expect(page.getByTestId("run-history-open-wiki-run")).toHaveCount(0);
    await expect(page.getByTestId("run-history-open-chat")).toHaveCount(0);
    await expect(page.getByTestId("run-history-open-search")).toHaveCount(0);
    await expectNoPageOverflow(page);
    await page.screenshot({ path: testInfo.outputPath("wiki-run-detail.png"), fullPage: true });
  });

  test.describe("詳細: 記録された失敗の原因と未記録を区別し、生の例外本文を表示しない", () => {
    const outerStage = "文書から根拠の候補を検索する";
    const cases = [
      { diagnosis: { kind: "invalid_output", stage: "回答の生成" }, errorStage: "retrieval", stage: "回答の生成", expected: "必要な形式として読み取れませんでした" },
      { diagnosis: { kind: "network", network_failure_cause: "dns", stage: null }, errorStage: "retrieval", stage: outerStage, expected: "名前を解決できませんでした" },
      { diagnosis: { kind: "network", network_failure_cause: "refused" }, errorStage: "retrieval", stage: outerStage, expected: "接続を拒否されました" },
      { diagnosis: { kind: "tls" }, errorStage: "retrieval", stage: outerStage, expected: "TLS 接続または証明書" },
      { diagnosis: { kind: "unknown" }, errorStage: "retrieval", stage: outerStage, expected: "原因を特定できませんでした" },
      { diagnosis: null, errorStage: "retrieval", stage: outerStage, expected: "原因の詳細は記録されていません" },
      { diagnosis: null, errorStage: null, stage: null, expected: "原因の詳細は記録されていません" },
      { diagnosis: { kind: "network", network_failure_cause: "dns", stage: null }, errorStage: null, stage: null, expected: "名前を解決できませんでした" },
    ];
    for (const theme of ["light", "dark"]) {
      for (const [index, item] of cases.entries()) {
        test(`${theme} / ケース ${index + 1}`, { tag: "@responsive" }, async ({ page }, testInfo) => {
          await mockLocalAuth(page);
          await mockRuns(page, cases.map((item, index) => run(index + 20, {
            question: "合成の質問", search_answer_profile_name: "プロファイル A", citations: [], answer: null,
            status: "error", answer_generated: false, error_type: "RuntimeError", error_stage: item.errorStage,
            // 許可されない追加項目は表示に渡さない。
            failure_diagnosis: item.diagnosis ? { ...item.diagnosis, ...{ message: "synthetic-private-token", url: "https://synthetic.invalid/private" } } : null,
          })));
          await page.goto(`/history/run-${index + 20}`);
          await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
          const summary = page.getByTestId("run-history-summary");
          const failure = page.getByTestId("run-history-failure");
          await expect(failure).toContainText(item.expected);
          await expect(failure.locator("dt").filter({ hasText: /^原因$/ }).locator("+ dd")).toContainText(item.expected);
          await expect(failure).toContainText("実行 ID");
          await expect(failure).not.toContainText("synthetic-private-token");
          await expect(failure).not.toContainText("synthetic.invalid");
          await expectNoPageOverflow(page);
          await summary.screenshot({ path: testInfo.outputPath(`failure-diagnosis-${index}-${theme}.png`) });
          // 原因カードと概要は同じ保存済み工程を表示し、欠測を他の工程から推測しない。
          await expect(summary.locator('[data-run-fact="errorStage"] dd')).toHaveText(item.stage ?? "未記録");
          const panelStage = failure.locator("dt").filter({ hasText: /^止まった段$/ });
          if (item.stage) {
            await expect(panelStage.locator("+ dd")).toHaveText(item.stage);
          } else {
            await expect(panelStage).toHaveCount(0);
            await expect(failure).toContainText("回答を作成できませんでした");
          }
          const stageFact = summary.locator('[data-run-fact="errorStage"]');
          await stageFact.scrollIntoViewIfNeeded();
          await expect(stageFact).toBeInViewport();
          await page.screenshot({ path: testInfo.outputPath(`failure-stage-${index}-${theme}.png`) });
        });
      }
    }
  });

  test("詳細: 使用モデルは記録した表示名を使い同じIDを重複表示しない", { tag: "@responsive" }, async ({ page }, testInfo) => {
    await mockLocalAuth(page);
    await mockRuns(page, [run(1, {
      question: "合成の質問", search_answer_profile_name: "プロファイル A",
      answer: "合成の回答", citations: [], model_id: "provider.synthetic",
      usage: { models: ["provider.synthetic", "provider.other"], requests: 2, input_tokens: 10, output_tokens: 5, total_tokens: 15, cached_input_tokens: null, reasoning_output_tokens: null, measurement: "complete", measured_requests: 2 },
      answer_diagnostics: { models: { llm: { model_id: "provider.synthetic", label: "合成モデル" }, embedding: "synthetic-embedding", rerank: "synthetic-rerank" } },
    })]);
    await page.goto("/history/run-1");
    await page.getByTestId("run-history-timeline-summary").click();
    await page.getByTestId("run-history-process-details").click();
    const models = page.getByTestId("answer-models");
    // 応答のモデルの記録が無い旧い回答は「記録なし」（LLM の行は要求したモデル。#5699）。
    await expect(models.locator("dd")).toHaveText(["合成モデル", "記録なし", "synthetic-embedding", "synthetic-rerank", "provider.other"]);
    await expect(models.locator("dd").first()).toHaveAttribute("title", "provider.synthetic");
    await expectNoPageOverflow(page);
    await models.screenshot({ path: testInfo.outputPath("recorded-model-display.png") });
  });

  test("詳細: provider が応答で返したモデルを要求したモデルと分けて出す (#5699)", { tag: "@responsive" }, async ({ page }, testInfo) => {
    await mockLocalAuth(page);
    await mockRuns(page, [run(1, {
      question: "合成の質問", answer: "合成の回答", citations: [], model_id: "provider.synthetic",
      usage: { models: ["provider.other"], requests: 2, input_tokens: 10, output_tokens: 5, total_tokens: 15, cached_input_tokens: null, reasoning_output_tokens: null, measurement: "complete", measured_requests: 2 },
      answer_diagnostics: { models: { llm: { model_id: "provider.synthetic", label: "合成モデル", response_model_ids: ["provider.other"], unreported_response_model_calls: 0 }, embedding: "synthetic-embedding", rerank: "" } },
    })]);
    await page.goto("/history/run-1");
    await page.getByTestId("run-history-timeline-summary").click();
    await page.getByTestId("run-history-process-details").click();
    const models = page.getByTestId("answer-models");
    // 応答のモデルは 1 度だけ出す（実行の利用量の同じモデルを重ねない）。
    await expect(models.locator("dd")).toHaveText(["合成モデル", "provider.other", "synthetic-embedding"]);
    await expect(models.locator("dt")).toHaveText(["LLM", "応答のモデル", "Embedding"]);
    await expectNoPageOverflow(page);
    await models.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("response-model-display.png") });
  });

  test("詳細: 2 つのモデルを呼んだ実行はモデルごとの token を出す (#4599)", async ({ page }, testInfo) => {
    await mockLocalAuth(page);
    const usage = {
      models: ["model-light", "model-strong"], requests: 3, input_tokens: 9000, output_tokens: 900, total_tokens: 9900,
      cached_input_tokens: null, reasoning_output_tokens: null, measurement: "complete" as const, measured_requests: 3,
      by_model: [
        { model: "model-light", requests: 1, input_tokens: 3000, output_tokens: 300, total_tokens: 3300 },
        { model: "model-strong", requests: 2, input_tokens: 6000, output_tokens: 600, total_tokens: 6600 },
      ],
    };
    await mockRuns(page, [
      run(1, {
        question: "合成の質問", answer: "合成の回答", citations: [], model_id: "model-light", usage,
        answer_diagnostics: { models: { llm: { model_id: "model-light", label: "モデル Light" } } },
      }),
      run(2, {
        question: "合成の質問", answer: "合成の回答", citations: [], model_id: "model-light",
        usage: { ...usage, models: ["model-light"], by_model: usage.by_model.slice(0, 1) },
        answer_diagnostics: { models: { llm: { model_id: "model-light", label: "モデル Light" } } },
      }),
    ]);
    const summary = page.getByTestId("run-history-summary");
    const fact = (id: string) => summary.locator(`[data-run-fact="${id}"] dd`);
    await page.goto("/history/run-1");
    await expect(fact("modelTokens")).toHaveText("model-light: 3,300 トークン（1 回） ／ model-strong: 6,600 トークン（2 回）");
    // モデルの ID は「モデル」の行と同じ等幅の書体（共有の --font-mono）で、数の文言は本文の書体のまま（#4599）。
    const monoFont = await fact("model").evaluate((node) => getComputedStyle(node).fontFamily);
    expect(monoFont).toMatch(/^"?Google Sans Code/);
    const modelIds = fact("modelTokens").locator("[data-run-model-id]");
    await expect(modelIds).toHaveText(["model-light", "model-strong"]);
    expect(await modelIds.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).fontFamily))).toEqual([monoFont, monoFont]);
    expect(await fact("modelTokens").evaluate((node) => getComputedStyle(node).fontFamily)).not.toBe(monoFont);
    // ID の文字の大きさも「モデル」の行と同じ（共有の事実の値の識別子の 12px。数の文言は本文の 14px のまま。#4605）。
    const monoSize = await fact("model").evaluate((node) => getComputedStyle(node).fontSize);
    expect(monoSize).toBe("12px");
    expect(await modelIds.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).fontSize))).toEqual([monoSize, monoSize]);
    expect(await fact("modelTokens").evaluate((node) => getComputedStyle(node).fontSize)).toBe("14px");
    // 回答し直しの行は無い（回答は 1 つのモデルだけで行う。#5463）。
    await expect(summary.locator('[data-run-fact="modelCascade"]')).toHaveCount(0);
    await expectNoPageOverflow(page);
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
      await summary.screenshot({ path: testInfo.outputPath(`model-tokens-summary-${theme}.png`) });
    }
    // モデルが 1 つならモデルごとの token は出さない。
    await page.goto("/history/run-2");
    await expect(fact("model")).toBeVisible();
    await expect(summary.locator('[data-run-fact="modelTokens"]')).toHaveCount(0);
  });

  test("詳細: 縮退した工程を処理の詳細に利用者の言葉で出し、縮退の無い実行には出さない (#4681)", async ({ page }, testInfo) => {
    await mockLocalAuth(page);
    const models = { llm: { model_id: "model-light", label: "モデル Light" } };
    await mockRuns(page, [
      run(1, {
        question: "合成の質問", answer: "合成の回答", citations: [], model_id: "model-light",
        answer_diagnostics: {
          models,
          degraded_steps: [
            { kind: "query_embedding", count: 1, exc_type: "SyntheticError" },
            { kind: "rerank", count: 2, exc_type: "SyntheticError" },
            { kind: "future_step_name", count: 1, exc_type: "SyntheticError" },
          ],
        },
      }),
      run(2, { question: "合成の質問", answer: "合成の回答", citations: [], model_id: "model-light", answer_diagnostics: { models } }),
    ]);
    await page.goto("/history/run-1");
    // 本文には出さず、畳んだ「処理の詳細」を開いたときだけ見える。
    await expect(page.getByTestId("answer-degraded-steps")).toBeHidden();
    await page.getByTestId("run-history-timeline-summary").click();
    await page.getByTestId("run-history-process-details").click();
    const degraded = page.getByTestId("answer-degraded-steps");
    await expect(degraded).toContainText("一部の処理を省いて回答しました");
    await expect(degraded.getByRole("listitem")).toHaveText(["質問のベクトル化", "根拠の並べ替え", "その他の補助の処理"]);
    await expect(degraded).not.toContainText("future_step_name");
    await expect(degraded).not.toContainText("SyntheticError");
    await expect(page.getByTestId("answer-models").locator("dd")).toContainText(["モデル Light"]);
    await expectNoPageOverflow(page);
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
      await degraded.screenshot({ path: testInfo.outputPath(`degraded-steps-${theme}.png`) });
    }
    await page.goto("/history/run-2");
    await page.getByTestId("run-history-timeline-summary").click();
    await page.getByTestId("run-history-process-details").click();
    await expect(page.getByTestId("answer-models").locator("dd")).toContainText(["モデル Light"]);
    await expect(page.getByTestId("answer-degraded-steps")).toHaveCount(0);
  });

  test("詳細: 本文に引用を対応付けられなかった回答は回答の下に案内を出し、ほかの実行には出さない (#5391)", async ({ page }, testInfo) => {
    await mockLocalAuth(page);
    await mockRuns(page, [
      run(1, { question: "合成の質問", answer: "合成の回答です。", citations: [], answer_diagnostics: { outcome: "answered", confidence: "low", citation_missing: true } }),
      run(3, { question: "合成の質問", answer: "合成の回答です。", citations: [], answer_diagnostics: { outcome: "answered", confidence: "low" } }),
    ]);
    await page.goto("/history/run-1");
    const answer = page.getByTestId("run-history-answer");
    const notice = answer.getByTestId("answer-citation-missing");
    // 色だけにしない: 見出しと文で示す。回答の本文の下に、畳まずに出す。
    await expect(notice).toContainText("本文と根拠を対応付けられませんでした");
    await expect(notice).toContainText("根拠の一覧で内容を確かめてください。");
    await expect(answer.getByTestId("answer-notices")).toHaveCount(1);
    await expectNoPageOverflow(page);
    await notice.screenshot({ path: testInfo.outputPath("citation-missing.png") });
    await page.goto("/history/run-3");
    await expect(page.getByTestId("run-history-answer")).toContainText("合成の回答です。");
    await expect(page.getByTestId("answer-citation-missing")).toHaveCount(0);
  });

  test("詳細: 概要にモデル・token・モデルの呼び出しを Agent と同じ形で出し、不明は未計測・一部計測と出す（Issue 3419）", async ({
    page,
  }, testInfo) => {
    await mockLocalAuth(page);
    const usage = {
      models: ["model-a", "model-rewrite"],
      requests: 4,
      input_tokens: 12000,
      output_tokens: 1500,
      total_tokens: 13500,
      cached_input_tokens: 2000,
      reasoning_output_tokens: 600,
      measurement: "complete" as const,
      measured_requests: 4,
    };
    await mockRuns(page, [
      // チャット（既定のモデルも実行のときの具体的な ID）。会話の履歴の書き換えのモデルも並べる。
      run(1, { model_id: "model-a", usage }),
      // RAG 検索（回答を作る）。一部の呼び出しの利用量が無い。
      run(2, {
        answer_generated: true,
        model_id: "model-a",
        usage: { ...usage, models: ["model-a"], requests: 3, total_tokens: 9000, measurement: "partial", measured_requests: 2 },
      }),
      // 回答を作らない RAG 検索で LLM を呼ばなかった実行は実測の 0。
      run(4, {
        usage: { ...usage, models: [], requests: 0, input_tokens: 0, output_tokens: 0, total_tokens: 0, measured_requests: 0 },
      }),
      // この機能より前の記録: 既定のモデルの文言を出さず、利用量は未計測。
      run(6, { answer_generated: true }),
    ]);
    const summary = page.getByTestId("run-history-summary");
    const fact = (id: string) => summary.locator(`[data-run-fact="${id}"] dd`);
    const factOrder = () =>
      summary.locator("[data-run-fact]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-run-fact")));

    await page.goto("/history/run-1");
    await expect(fact("model")).toHaveText("model-a、model-rewrite");
    await expect(fact("tokens")).toHaveText("13,500 トークン");
    await expect(summary.locator('[data-run-fact="tokens"] dt')).toHaveText("トークン数");
    for (const theme of ["light", "dark"]) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      await expect(fact("modelCalls")).toHaveText("4 回（入力 12,000 / 出力 1,500 トークン）");
      await summary.screenshot({ path: testInfo.outputPath(`token-labels-${theme}.png`) });
    }
    await expect(fact("modelCalls")).toHaveText("4 回（入力 12,000 / 出力 1,500 トークン）");
    expect(await factOrder()).toEqual(
      expect.arrayContaining(["target", "model", "tokens", "modelCalls", "citations", "runId"])
    );
    const order = await factOrder();
    expect(order.indexOf("model")).toBe(order.indexOf("target") + 1);
    expect(order.slice(order.indexOf("model"), order.indexOf("model") + 3)).toEqual(["model", "tokens", "modelCalls"]);
    await expectNoPageOverflow(page);
    await summary.screenshot({ path: testInfo.outputPath("summary-usage-chat.png") });

    await page.goto("/history/run-2");
    await expect(fact("kind")).toHaveText("RAG 検索");
    await expect(fact("model")).toHaveText("model-a");
    await expect(fact("tokens")).toHaveText("9,000 トークン（一部計測）");
    await expect(fact("modelCalls")).toHaveText("3 回（うち 2 回を計測。入力 12,000 / 出力 1,500 トークン）");
    await expectNoPageOverflow(page);
    await summary.screenshot({ path: testInfo.outputPath("summary-usage-search.png") });

    await page.goto("/history/run-4");
    await expect(fact("kind")).toHaveText("RAG 検索");
    await expect(summary.locator('[data-run-fact="model"]')).toHaveCount(0);
    await expect(fact("tokens")).toHaveText("0 トークン");
    await expect(fact("modelCalls")).toHaveText("0 回（入力 0 / 出力 0 トークン）");

    await page.goto("/history/run-6");
    await expect(fact("kind")).toHaveText("RAG 検索");
    await expect(summary.locator('[data-run-fact="model"]')).toHaveCount(0);
    await expect(summary).not.toContainText("既定のテキストモデル");
    await expect(fact("tokens")).toHaveText("未計測");
    await expect(fact("modelCalls")).toHaveText("未計測");
  });

  test("一覧: トークン数の列に合計を右寄せ・桁区切りで出し、不明は未計測・一部計測と出す。375px は列を出さない（Issue 3466）", { tag: "@responsive" }, async ({
    page,
  }, testInfo) => {
    await mockLocalAuth(page);
    const usage = {
      models: ["synthetic-model-" + "long-".repeat(20), "model-b"],
      requests: 4,
      input_tokens: 1200000,
      output_tokens: 34567,
      total_tokens: 1234567,
      cached_input_tokens: null,
      reasoning_output_tokens: null,
      measurement: "complete" as const,
      measured_requests: 4,
    };
    await mockRuns(page, [
      run(1, { usage }),
      // 一部の呼び出しの利用量が無い実行。
      run(2, { usage: { ...usage, total_tokens: 9000, measurement: "partial", measured_requests: 2 } }),
      // LLM を呼ばなかった RAG 検索は実測の 0。
      run(4, { usage: { ...usage, models: [], requests: 0, input_tokens: 0, output_tokens: 0, total_tokens: 0, measured_requests: 0 } }),
      // この機能より前の記録は未計測（0 にしない）。
      run(6),
    ]);

    await page.goto("/history");
    const table = page.getByRole("table", { name: "実行履歴" });
    await expect(page.getByTestId("run-history-row-run-1")).toBeVisible();
    const header = table.getByRole("columnheader", { name: "トークン数", exact: true });
    const headers = await table.locator("thead th").allTextContents();
    const usageIndex = headers.indexOf("トークン数");
    const modelIndex = headers.indexOf("モデル");
    const modelCell = page.getByTestId("run-history-row-run-1").locator(":scope > th, :scope > td").nth(modelIndex);
    // 列の順は 3 製品で同じ: 所要時間 → トークン数 →（製品の列）。見出しは Agent と同じ「トークン数」。
    expect(usageIndex).toBe(headers.indexOf("モデル") + 1);
    expect(headers.indexOf("回答の対応")).toBeGreaterThan(usageIndex);
    // 行の見出し（題名）は th、ほかは td。
    const usageCell = (id: string) => page.getByTestId(`run-history-row-${id}`).locator(":scope > th, :scope > td").nth(usageIndex);

    if (isNarrow(page)) {
      // 375px: 題名と操作の 2 列にまとめ、token の列は出さない（詳細の概要で見る）。横にあふれない。
      await expect(header).toBeHidden();
      await expect(page.getByTestId("run-history-row-run-1").locator("[data-run-history-compact-meta]")).toContainText("model-b");
      await expect(usageCell("run-1")).toBeHidden();
      await expect(page.getByTestId("run-history-row-run-1").locator("[data-run-history-compact-meta]")).not.toContainText(
        "token"
      );
    } else {
      await expect(header).toBeVisible();
      await expect(modelCell).toContainText("model-b");
      await expect(usageCell("run-1")).toHaveText("1,234,567");
      await expect(usageCell("run-2")).toHaveText("9,000一部計測");
      await expect(usageCell("run-2").locator("[data-run-usage-note]")).toHaveText("一部計測");
      await expect(usageCell("run-4")).toHaveText("0");
      await expect(usageCell("run-6")).toHaveText("未計測");
      // 数は右寄せ・等幅数字（所要時間の列と同じ）。
      for (const cell of [header, usageCell("run-1"), usageCell("run-6")]) {
        await expect(cell).toHaveCSS("text-align", "right");
      }
      await expect(usageCell("run-1")).toHaveCSS("font-variant-numeric", "tabular-nums");
    }
    await expectNoPageOverflow(page);
    await page.getByTestId("run-history").screenshot({ path: testInfo.outputPath("list-usage.png") });
  });

  test("詳細: 持ち主の会話で system_admin が実行した実行は、持ち主に実行者と会話の持ち主を出し、会話を開ける", async ({
    page,
  }) => {
    await mockDatabaseReady(page);
    await mockAuthUser(page, { permissions: ["menu.chat", "menu.search", "menu.history"] });
    await mockRuns(page, [
      run(1, {
        executed_by_me: false,
        executor_display_name: "システム管理者",
        conversation_owner_display_name: "アリス",
        owned_by_me: true,
      }),
      // 持ち主でない会話の実行（会話の API は持ち主と system_admin に閉じている）には導線を出さない。
      run(3, { conversation_owner_display_name: "ボブ", owned_by_me: false }),
    ]);

    await page.goto("/history/run-1");
    const summary = page.getByTestId("run-history-summary");
    await expect(summary.locator('[data-run-fact="executor"] dd')).toHaveText("システム管理者");
    await expect(summary.locator('[data-run-fact="owner"] dd')).toHaveText("自分");
    await expect(page.getByTestId("run-history-open-chat")).toHaveAttribute(
      "href",
      /\/previous-chat\?search_answer_profile_id=bv-1&conversation_id=conv-1#message-msg-1$/
    );
    await expectNoPageOverflow(page);

    await page.goto("/history/run-3");
    await expect(summary.locator('[data-run-fact="owner"] dd')).toHaveText("ボブ");
    await expect(page.getByTestId("run-history-open-chat")).toHaveCount(0);
  });

  test("詳細: 本人の RAG 検索の実行は「RAG 検索で開く」で質問と条件を入れた画面を開き、検索はしない（Issue 3309）", async ({
    page,
  }) => {
    await mockDatabaseReady(page);
    await mockAuthUser(page, { permissions: ["menu.chat", "menu.search", "menu.history"] });
    const question = "合成の質問 A の手順は？";
    await mockRuns(page, [
      run(2, {
        question,
        search_answer_profile_id: "profile-a",
        search_answer_profile_name: "プロファイル A",
        answer_generated: true,
        search_conditions: { top_k: 100, filters: { large_category: "分類 A", as_of: "2026-04-01" } },
      }),
      // system_admin が見る他の人の RAG 検索の実行（#3244）には出さない。
      run(4, { executed_by_me: false, executor_display_name: "利用者 B" }),
    ]);
    await page.route("**/api/search-answer-profiles**", async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname.endsWith("/approved-faq/suggest")) {
        await route.fulfill({ json: apiEnvelope({ suggestions: [] }) });
        return;
      }
      await route.fulfill({
        json: apiEnvelope({
          items: [
            {
              id: "profile-a",
              name: "プロファイル A",
              description: null,
              status: "ACTIVE",
              knowledge_base_count: 1,
              created_at: "2026-10-01T00:00:00Z",
              updated_at: "2026-10-01T00:00:00Z",
              archived_at: null,
            },
          ],
          total: 1,
          limit: 50,
          offset: 0,
          has_next: false,
        }),
      });
    });
    const searchRequests: string[] = [];
    await page.route("**/api/search/stream", async (route) => {
      searchRequests.push(route.request().url());
      await route.abort();
    });

    await page.goto("/history/run-4");
    await expect(page.getByTestId("run-history-summary")).toBeVisible();
    await expect(page.getByTestId("run-history-open-search")).toHaveCount(0);

    await page.goto("/history/run-2");
    const open = page.getByTestId("run-history-open-search");
    await expect(open).toHaveText("RAG 検索で開く");
    // 読み上げ名は見えている文言で始める（WCAG 2.5.3 Label in Name。#4558）。
    await expect(open).toHaveAccessibleName("RAG 検索で開く（この実行の質問と条件を入れる）");
    // RAG 検索の実行に「会話を開く」は出さない（どちらか 1 つ）。
    await expect(page.getByTestId("run-history-open-chat")).toHaveCount(0);
    // 見出しの右の操作は他の操作と同じ高さ（タッチ端末は 44px）。
    expect((await open.boundingBox())?.height).toBe(await expectedControlHeight(page));
    await expectNoPageOverflow(page);
    await open.click();

    // URL の初期値は一度だけ入れて外す（再読込で作業状態を上書きしない）。
    await expect(page).toHaveURL(/\/search$/);
    await expect(page.locator("#search-query")).toHaveValue(question);
    await expect(page.getByRole("button", { name: /検索・回答プロファイル/ })).toContainText("プロファイル A");
    await expect(page.getByRole("switch", { name: "LLM で回答を生成する" })).toHaveAttribute("aria-checked", "true");
    // 記録の条件が入り、詳細条件が開いて見える。
    await expect(page.locator("#search-top-k")).toHaveCount(0);
    await expect(page.locator("#search-as_of")).toHaveValue("2026-04-01");
    await expect(page.locator("#search-classification-filters")).toContainText("分類 A");
    await expectNoPageOverflow(page);
    // 検索はしない（利用者が「検索」を押す）。
    await page.waitForTimeout(300);
    expect(searchRequests).toEqual([]);

    await page.reload();
    await expect(page.locator("#search-query")).toHaveValue(question);
    expect(searchRequests).toEqual([]);
  });

  test("詳細: 検索・回答プロファイルが削除済みの実行の「RAG 検索で開く」は質問だけを入れ、選び直しを案内する（Issue 3355）", async ({
    page,
  }, testInfo) => {
    await mockDatabaseReady(page);
    await mockAuthUser(page, { permissions: ["menu.chat", "menu.search", "menu.history"] });
    const question = "合成の質問 B の手順は？";
    await mockRuns(page, [
      run(2, { question, search_answer_profile_id: "deleted-profile", search_answer_profile_name: null }),
    ]);
    const profileRequests: string[] = [];
    await page.route("**/api/search-answer-profiles**", async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname.includes("deleted-profile")) profileRequests.push(pathname);
      if (pathname.endsWith("/approved-faq/suggest")) {
        await route.fulfill({ json: apiEnvelope({ suggestions: [] }) });
        return;
      }
      await route.fulfill({
        json: apiEnvelope({
          items: [
            {
              id: "profile-a",
              name: "プロファイル A",
              description: null,
              status: "ACTIVE",
              knowledge_base_count: 1,
              created_at: "2026-10-01T00:00:00Z",
              updated_at: "2026-10-01T00:00:00Z",
              archived_at: null,
            },
          ],
          total: 1,
          limit: 50,
          offset: 0,
          has_next: false,
        }),
      });
    });

    await page.goto("/history/run-2");
    await page.getByTestId("run-history-open-search").click();

    await expect(page).toHaveURL(/\/search$/);
    await expect(page.locator("#search-query")).toHaveValue(question);
    const notice = page.getByTestId("search-prefill-profile-unavailable");
    await expect(notice).toHaveText("元の検索・回答プロファイルは使えません。選び直してください。");
    // 別の検索・回答プロファイルへ黙って切り替えない。
    await expect(page.getByRole("button", { name: /検索・回答プロファイル/ })).not.toContainText("プロファイル A");
    // 使えない検索・回答プロファイルの API は呼ばない。
    expect(profileRequests).toEqual([]);
    await expectNoPageOverflow(page);
    await page.screenshot({ path: testInfo.outputPath("search-profile-unavailable.png"), fullPage: true });

    // 選び直すと案内を消す。
    await page.getByRole("button", { name: /検索・回答プロファイル/ }).click();
    await page.getByRole("option", { name: /プロファイル A/ }).click();
    await expect(notice).toHaveCount(0);
    await expect(page.locator("#search-query")).toHaveValue(question);
  });
});

test.describe("実行履歴の処理の経過（共通の span の表。#3226）", { tag: "@responsive" }, () => {
  test("記録済みの結果は摘要行と展開内に表示する", async ({page}, testInfo) => {
    await mockLocalAuth(page);
    const row = run(1, {question: "合成の質問", answer: "合成の回答"});
    await mockRuns(page, [row]);
    const result = "設定がオフのため、この処理をスキップしました。";
    await mockTraceApi(page, {[row.run_id]: savedSpanProgress(row.run_id, [
      {key: "root", spec: ragSpan.root(), at: [0, 2]},
      {key: "skip", spec: ragSpan.step("用語・同義語による検索文の追加"), status: "skipped", at: [0, .1], details: {fields: [{label: "結果", value: result}]}},
    ])});
    await page.goto(`/history/${row.run_id}`);
    const timeline = page.getByTestId("run-history-timeline");
    await page.getByTestId("run-history-timeline-summary").click();
    await expect(timeline.locator("[data-run-result-summary]")).toHaveText(result);
    await expect(timeline.getByText(result, {exact: true})).toHaveCount(1);
    const step = timeline.locator(`[data-run-timeline-step="${spanStepId("skip")}"]`);
    await step.getByRole("button", {name: /用語・同義語による検索文の追加/}).click();
    await expect(step.locator("[data-run-result-summary]")).toHaveText(result);
    await expect(step.locator("[data-run-step-details]")).toContainText(result);
    await timeline.screenshot({path: testInfo.outputPath("timeline-result-summary.png")});
  });
  test("軌跡の識別子は行内コピーの寸法、時刻と文字属性は本文の行高に揃う", async ({page}, testInfo) => {
    await mockLocalAuth(page);
    const row = run(1, {question: "合成の質問", answer: "合成の回答"});
    await mockRuns(page, [row]);
    await mockTraceApi(page, {[row.run_id]: savedSpanProgress(row.run_id, [
      {key: "root", spec: ragSpan.root(), at: [0, 2]},
      {key: "empty", spec: ragSpan.step("検索文をまとめ、検索語を作る"), at: [0, .1]},
    ])});
    await page.goto(`/history/${row.run_id}`);
    const timeline = page.getByTestId("run-history-timeline");
    await page.getByTestId("run-history-timeline-summary").click();
    await inspectTraceStep(page, timeline, spanStepId("empty"));
    const inspector = page.locator("[data-trace-inspector]");
    await expect(inspector.getByRole("tab")).toHaveCount(5);
    const rows = await inspector.locator("dd").evaluateAll(nodes => nodes.map(node => {
      const button = node.querySelector("button");
      const value = node.querySelector("span, time");
      return {height: node.getBoundingClientRect().height, copy: Boolean(button),
        valueHeight: value?.getBoundingClientRect().height ?? 0,
        buttonHeight: button?.getBoundingClientRect().height ?? 0,
        target: matchMedia("(pointer: coarse)").matches ? 44 : 24};
    }));
    expect(rows.length).toBeGreaterThanOrEqual(5);
    expect(rows.filter(row => row.copy)).toHaveLength(1);
    for (const row of rows) {
      if (row.copy) {
        expect(Math.abs(row.buttonHeight - row.target)).toBeLessThanOrEqual(1);
        expect(row.height).toBeLessThanOrEqual(Math.max(row.valueHeight, row.target) + 1);
      } else {
        expect(row.height).toBeLessThanOrEqual(row.valueHeight + 1);
      }
    }
    await expect(inspector.locator("time")).toHaveCount(2);
    await expectNoPageOverflow(page);
    await inspector.screenshot({path: testInfo.outputPath("trace-field-spacing.png")});
  });
  test("文書情報の工程は分類ではなく先頭ページの読み込みを表示する", {tag: "@responsive"}, async ({page}, testInfo) => {
    await mockLocalAuth(page);
    const row = run(1, {question: "合成の質問", answer: "合成の回答"});
    await mockRuns(page, [row]);
    await mockTraceApi(page, {[row.run_id]: savedSpanProgress(row.run_id, [
      {key: "root", spec: ragSpan.root(), at: [0, 2]},
      {key: "first-page", spec: ragSpan.step("文書の先頭ページの読み込み"), at: [0, .1]},
    ])});
    await page.goto(`/history/${row.run_id}`);
    await page.getByTestId("run-history-timeline-summary").click();
    const timeline = page.getByTestId("run-history-timeline");
    await expect(timeline).toContainText("文書の先頭ページを読み込む");
    await expect(timeline).not.toContainText("分類と背景");
    await expectNoPageOverflow(page);
    await timeline.screenshot({path: testInfo.outputPath("first-page-stage.png")});
  });
  test("Oracle hybrid と追加検索の経路、WRRF の寄与を確認できる", async ({page}, testInfo) => {
    await mockLocalAuth(page);
    const row = run(1, {question: "合成の質問", answer: "合成の回答"});
    await mockRuns(page, [row]);
    const events = savedSpanProgress(row.run_id, [
      {key: "root", spec: ragSpan.root(), at: [0, 2]},
      {key: "search", spec: ragSpan.step("文書検索"), at: [0, 2]},
      {key: "native", spec: ragSpan.step("原質問をベクトル検索と全文検索で探す", "search"), at: [.1,1], details: {fields: [
        {label: "目的", value: "原質問の埋め込みと本文を使い、Oracle の 1 回の呼び出しでベクトル・全文検索と WRRF の融合を行います。"},
        {label: "検索 1 の入力", value: "合成の質問"},
        {label: "指標", value: "Oracle WRRF（大きい順・確率ではありません）"},
      ], lines: ["ベクトル順位: 1 / 全文順位: 2"]}},
      {key: "rrf", spec: ragSpan.step("検索結果の統合（RRF）", "search"), at: [1.5,1.6], details: nativeRrfDetails},
    ]);
    await mockTraceApi(page, {[row.run_id]: events});
    await page.goto(`/history/${row.run_id}`);
    const timeline = page.getByTestId("run-history-timeline");
    await page.getByTestId("run-history-timeline-summary").click();
    for (const key of ["native", "rrf"]) {
      await inspectTraceStep(page, timeline, spanStepId(key));
      const inspector = page.locator("[data-trace-inspector]");
      if (key === "native") {
        await expect(inspector).toContainText("Oracle の 1 回の呼び出し");
        await expect(inspector).toContainText("ベクトル順位: 1 / 全文順位: 2");
      } else {
        await expect(inspector).toContainText("10：1");
        await expect(inspector).toContainText("融合済み順位への再 RRF は行いません");
        await expect(inspector).toContainText("意味の追加 / ベクトル検索");
        await expect(inspector).toContainText("用語の追加 / Oracle hybrid（WRRF）");
      }
      await expectNoPageOverflow(page);
      await inspector.screenshot({path: testInfo.outputPath(`native-${key}.png`)});
      await page.getByRole("button", {name: "経過に戻る", exact: true}).click();
    }
  });
  test("検索の実入出力と分割方法を経路と区別して確認できる", async ({page}, testInfo) => {
    await mockLocalAuth(page);
    const row = run(1, {question: "合成の質問", search_answer_profile_name: "プロファイル A", answer: "合成の回答"});
    await mockRuns(page, [row]);
    const purpose = "作成した検索語と検索式を使い、Oracle Text で文書の箇所を探します。";
    const events = savedSpanProgress(row.run_id, [
      {key: "root", spec: ragSpan.root(), at: [0, 2]},
      {key: "answer", spec: ragSpan.stage("answer"), at: [0, 2]},
      {key: "merge", spec: ragSpan.step("検索文をまとめ、検索語を作る"), at: [0, .2], details: {fields: [
        {label: "結果", value: "検索文 2 本"}, {label: "検索文 1 の分割方法", value: "Sudachi＋文字種による補完"},
        {label: "検索文 2 の分割方法", value: "文字種による分割（縮退: RuntimeError。Sudachi の代わりに文字種で分割）"},
        {label: "Oracle Text 検索式 1", value: "{合成項目} ACCUM {ABC}"},
      ], lines: ["1. [原質問] 合成項目 ABC", "2. [質問の言い換え・分解] 合成項目 DEF", "主な検索語: 合成項目 / ABC"]}},
      {key: "search", spec: ragSpan.step("文書検索"), at: [.2, 2]},
      {key: "vector", spec: ragSpan.step("ベクトル検索", "search"), at: [.2, 1.5], details: {fields: [
        {label: "目的", value: "検索文の埋め込みを使い、意味の近い文書の箇所を探します。"},
        {label: "結果", value: "取得件数（重複除去前） 2 件 / チャンク ID の重複除去後 1 件"},
        {label: "検索 1 の入力", value: "合成項目 ABC"}, {label: "検索 2 の入力", value: "合成項目 DEF"},
        {label: "指標", value: "コサイン類似度（1 − COSINE 距離・大きい順）。回答の正確さを表す指標ではありません。"},
      ], lines: ["検索 1・順位 1: A.pdf / ページ 2 / コサイン類似度: 0.85", "検索 2・順位 1: A.pdf / ページ 2 / コサイン類似度: 0.81"]}},
      {key: "text", spec: ragSpan.step("全文検索", "search"), at: [.2, 1.8], details: {fields: [
        {label: "目的", value: purpose}, {label: "結果", value: "取得件数（重複除去前） 0 件 / チャンク ID の重複除去後 0 件"},
        {label: "検索 1 の入力", value: "合成項目 ABC / 検索語: 合成項目 / ABC"},
        {label: "Oracle Text 検索式 1", value: "{合成項目} ACCUM {ABC}"},
        {label: "候補数の上限", value: "各検索文 24 件"}, {label: "指標", value: "Oracle Text SCORE（大きい順）"},
      ], lines: ["検索 1: 取得件数（重複除去前） 0 件 / 重複除去後 0 件（該当なし）"]}},
      {key: "rrf", spec: ragSpan.step("検索結果の統合（RRF）", "search"), at: [1.8,1.9], details: weightedRrfDetails},
      {key: "legacy", spec: ragSpan.step("全文検索", "search"), at: [.2, 1.8]},
    ]);
    await mockTraceApi(page, {[row.run_id]: events});
    await page.goto(`/history/${row.run_id}`);
    const timeline = page.getByTestId("run-history-timeline");
    await page.getByTestId("run-history-timeline-summary").click();
    for (const key of ["merge", "vector", "text", "rrf", "legacy"]) {
      await inspectTraceStep(page, timeline, spanStepId(key));
      const inspector = page.locator("[data-trace-inspector]");
      await expect(inspector).not.toContainText("処理内の位置:");
      await expect(inspector).not.toContainText("完全な処理経路");
      await expect(inspector.locator("[data-trace-timing]").locator("xpath=preceding-sibling::*[1]")).toContainText("Span ID");
      if (key === "merge") await expect(inspector).toContainText("縮退: RuntimeError");
      if (key === "vector") {
        await expect(inspector).toContainText("A.pdf / ページ 2");
        await expect(inspector).toContainText("コサイン類似度");
        await expect(inspector).not.toContainText("Sudachi");
      }
      if (key === "text") {
        await expect(inspector).toContainText(purpose);
        await expect(inspector).toContainText("該当なし");

      }
      if (key === "rrf") {
        await expect(inspector).toContainText("2：1");
        await expect(inspector).toContainText("7：3");
        await expect(inspector).toContainText("重み 0.466666667");
        await expect(inspector).toContainText("順位 1 / 寄与");
        await expect(inspector).toContainText("確率や回答の信頼度ではありません");
      }
      if (key === "legacy") await expect(inspector).not.toContainText("取得件数（重複除去前）");
      await expectNoPageOverflow(page);
      for (const theme of ["light", "dark"]) {
        await page.evaluate(value => {document.documentElement.dataset.theme = value;}, theme);
        if (key === "rrf") {
          await page.screenshot({path: testInfo.outputPath(`search-${key}-${theme}.png`)});
          await inspector.getByText("RRF の計算記録", {exact: true}).scrollIntoViewIfNeeded();
          await expect(inspector.getByText("RRF の計算記録", {exact: true})).toBeVisible();
          await page.screenshot({path: testInfo.outputPath(`search-${key}-calculation-${theme}.png`)});
        } else {
          await inspector.screenshot({path: testInfo.outputPath(`search-${key}-${theme}.png`)});
        }
      }
      await page.getByRole("button", {name: "経過に戻る", exact: true}).click();
    }
  });
  test("書けなかった span がある実行は「一部の処理だけを記録しています。」、古い形式の記録は古い形式の案内を出す", async ({
    page,
  }) => {
    await mockLocalAuth(page);
    const partial = run(1);
    const legacy = run(2);
    await mockRuns(page, [partial, legacy]);
    // 実行の trace の API（mockRuns の route より後に登録して先に当てる）。古い形式の記録は終端だけを返す。
    const trace = await mockTraceApi(page, {
      [partial.run_id]: { events: detail(partial).progress_events, droppedSpans: 2 },
      [legacy.run_id]: [
        { schema_version: 1, seq: 1, target_id: legacy.run_id, attempt: 0, emitted_at: "2026-10-15T00:00:01Z", type: "terminal", status: "done" },
      ],
    });

    await page.goto(`/history/${partial.run_id}`);
    await page.getByTestId("run-history-timeline-summary").click();
    await expect(page.getByTestId("run-history-timeline-partial")).toHaveText("一部の処理だけを記録しています。");
    // 画面は実行の id で読む（任意の trace id を渡さない）。
    expect(trace.requests).toContain(partial.run_id);
    await expectNoPageOverflow(page);

    await page.goto(`/history/${legacy.run_id}`);
    // 終わった直後の記録と区別できないので、書き終わりを待つ読み直し（共通の hook。およそ 3 秒）の後に出る。
    await expect(page.getByTestId("run-history-timeline-empty")).toHaveText(
      "この実行は古い形式の記録のため、処理の経過を表示できません。",
      { timeout: 10_000 }
    );
    await expect(page.getByTestId("run-history-timeline-summary")).toHaveCount(0);
    await expectNoPageOverflow(page);
  });

  test("一致する用語の別名を検索文に加える段に、登録・一致・影響を出す（#3451）", async ({
    page,
  }, testInfo) => {
    await mockLocalAuth(page);
    const row = run(1);
    await mockRuns(page, [row]);
    await mockTraceApi(page, {
      [row.run_id]: savedSpanProgress(
        row.run_id,
        [
          { key: "root", spec: ragSpan.root(), at: [0, 0.6] },
          { key: "answer", spec: ragSpan.stage("answer"), at: [0, 0.5] },
          { key: "understand", spec: ragSpan.step("質問の理解"), at: [0, 0.1] },
          {
            key: "terms",
            spec: ragSpan.step("用語・同義語の確認"),
            at: [0.1, 0.12],
            details: {
              fields: [
                { label: "目的", value: "登録済みの用語・同義語を質問に当て、別名を検索に使います。" },
                { label: "結果", value: "一致: 用語 A" },
                { label: "有効な登録", value: "2 件（登録 3 件）" },
                { label: "一致した用語", value: "用語 A（別名: 別名 A1・別名 A2）" },
                { label: "影響", value: "一致した用語の別名を補助の検索文に加えます。" },
              ],
            },
          },
        ],
        { base: "2026-10-15T00:00:00Z" }
      ),
    });

    await page.goto(`/history/${row.run_id}`);
    await page.getByTestId("run-history-timeline-summary").click();
    const steps = page.getByTestId("run-history-timeline").locator("[data-run-timeline-step]");
    // 包む段 → 質問から対象と条件を読み取る → 一致する用語の別名を検索文に加える（同じ段の子でこの順）。
    await expect(steps).toHaveCount(3);
    await expect(steps.nth(2)).toContainText("一致する用語の別名を検索文に加える");
    await expect(steps.nth(2)).toHaveAttribute("data-level", "1");
    await expect(page.getByText("用語・ルールの確認")).toHaveCount(0);

    await steps.nth(2).locator("[data-run-timeline-toggle]").click();
    const terms = steps.nth(2).locator("[data-run-timeline-details]");
    await expect(terms).toContainText("有効な登録");
    await expect(terms).toContainText("2 件（登録 3 件）");
    await expect(terms).toContainText("用語 A（別名: 別名 A1・別名 A2）");
    await expect(terms).toContainText("一致した用語の別名を補助の検索文に加えます。");
    await page.getByTestId("run-history-timeline").screenshot({ path: testInfo.outputPath("terms-steps.png") });
    await expectNoPageOverflow(page);
  });

  test("質問の理解と検索文の決定の段は、補助の検索文の無い新しい記録も、補助の検索文を含む保存済みの記録もそのまま開ける（#3496）", async ({
    page,
  }, testInfo) => {
    await mockLocalAuth(page);
    const current = run(1);
    const saved = run(2);
    await mockRuns(page, [current, saved]);
    const understandFields = [
      { label: "目的", value: "質問の文から、文書名・画面名・エラーコード・日付などの条件を規則で読み取ります（LLM は使いません）。" },
      { label: "結果", value: "質問の目的は「操作方法」" },
      { label: "答える要求", value: "1 件" },
      { label: "読み取ったファイル", value: "sample.pdf" },
      { label: "読み取ったコード・エラー", value: "E1234" },
    ];
    const progress = (runId: string, legacy: boolean) =>
      savedSpanProgress(
        runId,
        [
          { key: "root", spec: ragSpan.root(), at: [0, 0.6] },
          { key: "answer", spec: ragSpan.stage("answer"), at: [0, 0.5] },
          {
            key: "understand",
            spec: ragSpan.step("質問の理解"),
            at: [0, 0.1],
            details: {
              fields: legacy
                ? [
                    ...understandFields,
                    { label: "補助の検索文", value: "1 本" },
                    { label: "影響", value: "絞り込みに合う文書だけを検索します。補助の検索文を 1 本追加します。" },
                  ]
                : [...understandFields, { label: "影響", value: "絞り込みに合う文書だけを検索します。" }],
            },
          },
          {
            key: "queries",
            spec: ragSpan.step("検索文と検索語の確定"),
            at: [0.1, 0.2],
            details: {
              fields: [
                { label: "目的", value: "意味の近さで探す検索文と、全文検索に使うキーワードを確定します。" },
                { label: "結果", value: legacy ? "検索文 3 本" : "検索文 2 本" },
                { label: "全文検索のキーワード", value: "語 A / 語 B" },
              ],
              lines: [
                "1. [原質問] 合成の質問",
                "2. [質問拡張] 言い換えた検索文",
                ...(legacy ? ["3. [質問理解] 語 A 語 B sample.pdf"] : []),
              ],
            },
          },
        ],
        { base: "2026-10-15T00:00:00Z" }
      );
    await mockTraceApi(page, {
      [current.run_id]: progress(current.run_id, false),
      [saved.run_id]: progress(saved.run_id, true),
    });

    for (const [row, legacy] of [
      [current, false],
      [saved, true],
    ] as const) {
      await page.goto(`/history/${row.run_id}`);
      await page.getByTestId("run-history-timeline-summary").click();
      const steps = page.getByTestId("run-history-timeline").locator("[data-run-timeline-step]");
      // 包む段 → 質問の理解 → 検索文をまとめ、検索語を作る。
      await expect(steps).toHaveCount(3);

      await steps.nth(1).locator("[data-run-timeline-toggle]").click();
      const understand = steps.nth(1).locator("[data-run-timeline-details]");
      await expect(understand).toContainText("読み取ったコード・エラー");
      await expect(understand).toContainText("E1234");
      await expect(understand).toContainText("絞り込みに合う文書だけを検索します。");
      await steps.nth(2).locator("[data-run-timeline-toggle]").click();
      const queries = steps.nth(2).locator("[data-run-timeline-details]");
      await expect(queries).toContainText("[原質問] 合成の質問");
      await expect(queries).toContainText("[質問拡張] 言い換えた検索文");
      if (legacy) {
        // 保存済みの記録は書き換えず、保存したとおりに出す。
        await expect(understand).toContainText("補助の検索文");
        await expect(queries).toContainText("[質問理解] 語 A 語 B sample.pdf");
      } else {
        await expect(understand).not.toContainText("補助の検索文");
        await expect(queries).not.toContainText("[質問理解]");
      }
      await page
        .getByTestId("run-history-timeline")
        .screenshot({ path: testInfo.outputPath(`understanding-queries-${legacy ? "saved" : "current"}.png`) });
      await expectNoPageOverflow(page);
    }
  });
});

test.describe("実行履歴の詳細の権限の無い根拠（#3252）", { tag: "@responsive" }, () => {
  test("今の権限で見られない根拠は数と理由だけを出し、抜粋・資料名を出さない。見られる根拠が無くても数を出す", async ({
    page,
  }) => {
    await mockLocalAuth(page);
    await mockRuns(page, [
      run(1, { withheld_evidence_count: 2 }),
      run(3, { citations: [], withheld_evidence_count: 1 }),
      run(2, { citations: [], withheld_evidence_count: 1 }),
    ]);

    await page.goto("/history/run-1");
    const evidence = page.getByTestId("run-history-evidence");
    const summary = evidence.locator("summary");
    await expect(summary).toContainText("AI に渡した 3 件");
    await expect(summary).toContainText("権限の無い根拠 2 件");
    await summary.click();
    const withheld = evidence.getByTestId("evidence-withheld");
    await expect(withheld).toContainText("権限の無い根拠 2 件");
    await expect(withheld).toContainText("抜粋・資料名・原文は表示しません");
    // 見られる根拠は今どおりカードで出す。
    await expect(evidence.getByTestId("evidence-card")).toHaveCount(1);
    await expect(page.getByTestId("run-history-citations")).toContainText("受注マニュアル.pdf");
    expect(await findIconTextMisalignment(page, { root: '[data-testid="evidence-withheld"]' })).toEqual([]);
    await expectNoPageOverflow(page);

    // 見られる根拠が無い回答も、折りたたみに数だけを出す（「根拠はありません」にしない）。
    await page.goto("/history/run-3");
    await expect(evidence.locator("summary")).toContainText("AI に渡した 1 件 ／ 権限の無い根拠 1 件");
    await expect(page.getByText("根拠はありません")).toHaveCount(0);

    // 回答を作らない検索の結果も、数の行を一覧の上に出す。
    await page.goto("/history/run-2");
    await expect(evidence.getByTestId("evidence-withheld")).toContainText("権限の無い根拠 1 件");
    await expect(evidence.getByTestId("evidence-card")).toHaveCount(0);
    await expectNoPageOverflow(page);
  });
});

test.describe("実行履歴の詳細の幅とテーマ", () => {
  for (const theme of ["light", "dark"] as const) {
    test(`1280 / 1920px で横あふれが無く、見出しと本文の左端がそろう (${theme})`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== "desktop", "幅を指定して確かめる（desktop だけ）");
      await page.addInitScript((value) => {
        window.localStorage.setItem("production-ready-suite.ui", JSON.stringify({ state: { theme: value }, version: 0 }));
      }, theme);
      await mockLocalAuth(page);
      await mockRuns(page, [run(1)]);
      for (const width of [1280, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto("/history/run-1");
        await expect(page.getByTestId("run-history-summary")).toBeVisible();
        expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
        const titleLeft = await page.getByRole("heading", { level: 1, name: "実行の詳細" }).evaluate(
          (element) => element.getBoundingClientRect().left
        );
        const bodyLeft = await page.getByTestId("run-history-summary").evaluate((element) => element.getBoundingClientRect().left);
        expect(Math.abs(titleLeft - bodyLeft)).toBeLessThanOrEqual(1);
      }
    });
  }
});

test("フィードバックの表は 320px でも横にあふれず、375px ではボタンを 1 行のまま出す（#7317）", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "狭い画面だけ");
  await page.setViewportSize({ width: 375, height: 812 });
  await mockLocalAuth(page);
  await mockRuns(page, [run(1)]);
  await page.goto("/history/run-1");
  const open = page.getByTestId("run-history-feedback-open-fb-1");
  const table = page.getByTestId("run-history-feedback").getByRole("table");
  await expect(open).toBeVisible();
  const oneLine = (await open.boundingBox())!.height;
  await page.getByTestId("run-history-feedback").screenshot({ path: testInfo.outputPath("feedback-375.png") });
  await page.setViewportSize({ width: 320, height: 812 });
  await page.getByTestId("run-history-feedback").screenshot({ path: testInfo.outputPath("feedback-320.png") });
  await expect.poll(() => table.evaluate((element) => element.scrollWidth - element.parentElement!.clientWidth)).toBeLessThanOrEqual(0);
  // 名前は切らずに折り返す。
  expect((await open.boundingBox())!.height).toBeGreaterThan(oneLine);
  expect(await open.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
});

// #3422: 章節の階層（section_path）がとても長い根拠でも、根拠のカードの一覧（run-history-citations）が横に
// スクロールせず、チップと分類タグを全文読める（#6345）。
test.describe("実行履歴の詳細の長い章節の根拠（#3422）", { tag: "@responsive" }, () => {
  test("章節の階層が長い根拠のチップと分類タグはカード内で全文を読める", async ({ page }, testInfo) => {
    const longPath = Array.from({ length: 12 }, (_, index) => `第 ${index + 1} 章 合成の章節の見出し`).join(" > ");
    const category = "CATEGORY" + "ABCDEFGHIJ".repeat(16);
    await mockLocalAuth(page);
    await mockRuns(page, [
      run(1, {
        citations: [{ ...CITATION, category_name: category, metadata: { section_path: longPath, page_start: 7, page_end: 7 } }],
      }),
    ]);

    await page.goto("/history/run-1");
    const evidence = page.getByTestId("run-history-evidence").getByTestId("answer-citations");
    const summary = evidence.locator("summary");
    if (testInfo.project.use.hasTouch) {
      await summary.tap();
    } else {
      await summary.focus();
      await summary.press("Enter");
    }
    const list = page.getByTestId("run-history-citations");
    const chip = list.getByTestId("evidence-chips").locator("dd", { hasText: "第 12 章" });
    await page.getByTestId("run-history-evidence").evaluate((element) => element.scrollIntoView({ block: "start" }));
    await page.screenshot({ path: testInfo.outputPath("evidence-page.png"), scale: "css" });
    await page.getByTestId("run-history-evidence").screenshot({ path: testInfo.outputPath("evidence-section.png"), scale: "css" });
    await expect(chip).toHaveText(longPath);
    await expect(chip).not.toHaveAttribute("title");
    const tag = list.getByText(category, { exact: true });
    for (const text of [chip, tag]) {
      const lines = await text.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element.querySelector("span") ?? element);
        return range.getClientRects().length;
      });
      expect(lines).toBeGreaterThan(1);
    }
    const overflow = await list.evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    // 長い値はカード内に収まり、右端の文字も見える。
    const [chipBox, cardBox] = await Promise.all([
      chip.boundingBox(),
      list.getByTestId("evidence-card").first().boundingBox(),
    ]);
    expect(chipBox!.x + chipBox!.width).toBeLessThanOrEqual(cardBox!.x + cardBox!.width);
    expect(await chip.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    await list.getByTestId("evidence-card").first().screenshot({ path: testInfo.outputPath("long-section-path-card.png") });
    await expectNoPageOverflow(page);
  });
});

test("保存した回答の記録から同頁の説明と全確定根拠を開ける", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const { itemCitationText, itemCitationChunks, expectItemCitationSources } = await import("./_item-citations");
  await mockDatabaseReady(page);
  await mockLocalAuth(page);
  await mockRuns(page, [run(0, {
    question: "合成の質問", search_answer_profile_name: "プロファイル A",
    answer_generated: true, answer: itemCitationText, citations: itemCitationChunks, citation_count: 2,
  })]);
  await page.goto("/history/run-0");
  await expectItemCitationSources(page, page.getByTestId("answer-text"));
  await page.screenshot({ path: testInfo.outputPath("item-citations-history.png"), fullPage: true });
});

test("実行履歴の主一覧は高い画面へ拡張してページ送りを保つ", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockDatabaseReady(page);
  await mockLocalAuth(page);
  await mockRuns(page, Array.from({ length: 210 }, (_, index) => run(index + 1, { question: `合成の質問 ${index + 1}`, search_answer_profile_name: "プロファイル A" })));
  await page.goto("/history");
  await expectGrowingList(page, testInfo, "run-history");
});


test("全工程の詳細を五つのタブで確認できる", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockLocalAuth(page);
  const row = run(1);
  await mockRuns(page, [row]);
  await mockTraceApi(page, { [row.run_id]: savedSpanProgress(row.run_id, [
    { key: "root", spec: ragSpan.root(), at: [0, 8] },
    { key: "counts-only", spec: ragSpan.step("回答生成フロー", "root"), at: [0, 8], params: { llm_calls: 4, llm_sends: 5 } },
    { key: "attachment-off", spec: ragSpan.technical("rag.attachment_evidence", "root"), status: "skipped", at: [0, 0.001] },
    { key: "stage", spec: ragSpan.technical("synthetic.stage", "root"), at: [7, 8], details: syntheticStageDetails },
    { key: "first-attempt", spec: ragSpan.technical("gen_ai.chat", "root"), status: "failed", at: [0, 0.1] },
    { key: "model", spec: ragSpan.technical("gen_ai.chat", "root", { "gen_ai.request.model": "synthetic-model" }), at: [0, 1], details: { call: syntheticCallDetails } },
    { key: "tool", spec: ragSpan.technical("gen_ai.execute_tool", "root", { "gen_ai.tool.name": "synthetic-tool" }), at: [1, 3], details: { call: syntheticCallDetails } },
    { key: "model-2", spec: ragSpan.technical("gen_ai.chat", "root", { "gen_ai.request.model": "synthetic-model" }), at: [3, 4], details: { call: syntheticCallDetails } },
    { key: "tool-2", spec: ragSpan.technical("gen_ai.execute_tool", "root", { "gen_ai.tool.name": "synthetic-tool-2" }), at: [4, 7], details: { call: syntheticCallDetails } },
    { key: "model-3", spec: ragSpan.technical("gen_ai.chat", "root", { "gen_ai.request.model": "synthetic-model" }), at: [7, 8], details: { call: syntheticCallDetails } },
  ]) });
  await page.goto(`/history/${row.run_id}`);
  await page.getByTestId("run-history-timeline-summary").click();
  await expect(page.locator("[data-run-timeline]")).not.toContainText("Span name");
  await expect(page.locator("[data-run-timeline]")).not.toContainText("Parent span ID");
  await expect(page.locator("[data-run-timeline]")).not.toContainText("LLM 4 回");
  await confirmTraceExplorer(page, testInfo, expect, true);
});


test("処理の段階の見出しと「軌跡を調べる」を軌跡の調査の見出しと「経過に戻る」と同じ形にそろえ、呼び出しの一覧と「さらに表示」の間を空ける（#5360）", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockLocalAuth(page);
  const row = run(1);
  await mockRuns(page, [row]);
  await mockTraceApi(page, { [row.run_id]: savedSpanProgress(row.run_id, [
    { key: "root", spec: ragSpan.root(), at: [0, 7] },
    ...Array.from({ length: 62 }, (_, index) => ({ key: `step-${index}`, spec: ragSpan.step(`合成の工程 ${index + 1}`, "root"), at: [index * 0.1, (index + 1) * 0.1] as [number, number] })),
  ]) });
  await page.goto(`/history/${row.run_id}`);
  await page.getByTestId("run-history-timeline-summary").click();
  const card = page.getByTestId("run-history-timeline");
  await expect.poll(() => progressCardLayout(card)).toMatchObject({ explorerTopRight: true, detailsAfterSteps: true });
  const open = card.getByRole("button", { name: "軌跡を調べる", exact: true });
  const openBox = (await open.boundingBox())!;
  // 一覧の見出しは「軌跡を調べる」と同じ行の左（軌跡の調査の見出しと同じ形）。
  const heading = card.getByRole("heading", { name: "処理の段階", exact: true });
  await expect(heading).toBeVisible();
  await expect(card.getByRole("list", { name: "処理の段階", exact: true })).toBeVisible();
  const headingBox = (await heading.boundingBox())!;
  expect(headingBox.x).toBeLessThan(openBox.x);
  expect(Math.abs(headingBox.y + headingBox.height / 2 - (openBox.y + openBox.height / 2))).toBeLessThanOrEqual(2);
  await card.screenshot({ path: testInfo.outputPath("timeline-explore-top-right.png") });
  await open.click();
  const explorer = card.locator("[data-trace-explorer]");
  await page.screenshot({ path: testInfo.outputPath("trace-explorer-back-top-right.png") });
  const backBox = (await explorer.getByRole("button", { name: "経過に戻る", exact: true }).boundingBox())!;
  // 開く・戻るの操作は同じ右上の位置（押した後にボタンを探し直さない）。
  expect(Math.abs(openBox.x + openBox.width - (backBox.x + backBox.width))).toBeLessThanOrEqual(1);
  const loaded = explorer.getByText(/^50 \/ \d+ 件を表示$/);
  await expect(loaded).toBeVisible();
  const listBox = (await explorer.locator("[data-trace-list-scroll]").boundingBox())!;
  const loadedBox = (await loaded.boundingBox())!;
  const moreBox = (await explorer.getByRole("button", { name: "さらに表示", exact: true }).boundingBox())!;
  // 一覧の枠と件数・「さらに表示」の行の間は共有の間隔（gap-2。0.5rem）。
  const gap = await explorer.locator("[data-trace-list-scroll]").evaluate(node => parseFloat(getComputedStyle(node.parentElement!).rowGap));
  expect(gap).toBeGreaterThan(0);
  expect(Math.min(loadedBox.y, moreBox.y) - (listBox.y + listBox.height)).toBeGreaterThanOrEqual(gap - 0.5);
  await explorer.locator("[data-trace-list-scroll]").evaluate(node => node.scrollTo({ top: node.scrollHeight }));
  await explorer.getByRole("button", { name: "さらに表示", exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("trace-explorer-load-more-gap.png") });
});


test("前後文脈と章節の読取・採用・重複を入力と結果で分けて確認できる", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockLocalAuth(page);
  const row = run(1, { question: "合成の質問", answer: "合成の回答" });
  await mockRuns(page, [row]);
  const detail = (value: { input: unknown; output: unknown }) => ({ call: {
    visibility: "owner", input: { status: "recorded", text: JSON.stringify(value.input, null, 2) },
    output: { status: "recorded", text: JSON.stringify(value.output, null, 2) }, schema: { status: "not_applicable" },
  } });
  await mockTraceApi(page, { [row.run_id]: savedSpanProgress(row.run_id, [
    { key: "root", spec: ragSpan.root(), at: [0, 2] },
    { key: "neighbor", spec: ragSpan.step("文脈の補完", "root"), at: [0, 1], details: detail(contextExpansionTrace.neighbor) },
    { key: "section", spec: ragSpan.step("章節の拡張", "root"), at: [1, 2], details: detail(contextExpansionTrace.section) },
    { key: "legacy", spec: ragSpan.step("章節の拡張", "root"), at: [1, 2] },
  ]) });
  await page.goto(`/history/${row.run_id}`);
  await page.getByTestId("run-history-timeline-summary").click();
  const timeline = page.getByTestId("run-history-timeline");
  for (const key of ["neighbor", "section"]) {
    await inspectTraceStep(page, timeline, spanStepId(key));
    const inspector = page.locator("[data-trace-inspector]");
    await inspector.getByRole("tab", { name: "入力", exact: true }).click();
    await expect(inspector).toContainText(key === "neighbor" ? "前後それぞれの最大 Chunk 数" : "準備した章節範囲");
    await inspector.screenshot({ path: testInfo.outputPath(`${key}-input.png`) });
    await inspector.getByRole("tab", { name: "結果", exact: true }).click();
    await expect(inspector).toContainText(key === "neighbor" ? "文脈への採用 Chunk 数" : "重複除去後の新規採用 Chunk 数");
    await expect(inspector).toContainText(key === "neighbor" ? "c3" : "c31b");
    await inspector.screenshot({ path: testInfo.outputPath(`${key}-output.png`) });
    await page.locator("[data-trace-explorer]").getByRole("button", { name: "経過に戻る", exact: true }).click();
  }
  await inspectTraceStep(page, timeline, spanStepId("legacy"));
  const inspector = page.locator("[data-trace-inspector]");
  await inspector.getByRole("tab", { name: "入力", exact: true }).click();
  await expect(inspector).toContainText("記録されていません");
  await expectNoPageOverflow(page);
});

test("Oracle内部で統合済みの場合だけ追加の統合をスキップと表示する", {tag: "@responsive"}, async ({page}, testInfo) => {
  await mockLocalAuth(page);
  const row = run(1, {question: "合成の質問", answer: "合成の回答"});
  await mockRuns(page, [row]);
  await mockTraceApi(page, {[row.run_id]: savedSpanProgress(row.run_id, [
    {key: "root", spec: ragSpan.root(), at: [0, 2]},
    {key: "native-only", spec: ragSpan.step("追加の検索結果統合", "root"), at: [0, .1], status: "skipped",
      details: nativeOnlyRrfDetails},
    {key: "outer", spec: ragSpan.step("検索結果の統合（RRF）", "root"), at: [.1, 2],
      details: weightedRrfDetails},
  ])});
  await page.goto(`/history/${row.run_id}`);
  await page.getByTestId("run-history-timeline-summary").click();
  const timeline = page.getByTestId("run-history-timeline");
  const native = timeline.locator(`[data-run-timeline-step="${spanStepId("native-only")}"]`);
  const outer = timeline.locator(`[data-run-timeline-step="${spanStepId("outer")}"]`);
  await expect(native).toHaveAttribute("data-status", "skipped");
  await expect(native).toContainText("追加の検索結果統合");
  await expect(outer).toHaveAttribute("data-status", "done");
  await timeline.screenshot({path: testInfo.outputPath("fusion-execution-status.png")});
  await inspectTraceStep(page, timeline, spanStepId("native-only"));
  const inspector = page.locator("[data-trace-inspector]");
  await expect(inspector).toContainText("原質問の検索内で統合済み");
  await expect(inspector.locator("dt")).toContainText(["引き継いだ検索結果"]);
  await expect(inspector.locator("dt").getByText("結果", {exact: true})).toHaveCount(0);
  await expect(inspector).toContainText("重複除去前 1 件 / 重複除去後 1 件 / 正の寄与がある候補 1 件");
  await expect(inspector).toContainText("引継元の一覧内順位 1 / 引継元の寄与 0.016 / 引き継いだ融合スコア 0.016");
  // 混合検索の一覧のベクトルの実際の読み方（#4198）。
  await expect(inspector).toContainText("ベクトルの読み方: 原生索引の近似検索");
  await expect(inspector).toContainText("この段で追加の統合は行っていません");
  const inheritedRecord = inspector.locator('pre[aria-label="原質問の検索から引き継いだ融合記録"]');
  await expect(inheritedRecord).toHaveText(nativeOnlyRrfDetails.code[0].text);
  await expect(inspector.getByText("RRF の計算記録", {exact: true})).toHaveCount(0);
  await expectNoPageOverflow(page);
  await inspector.screenshot({path: testInfo.outputPath("native-fusion-no-additional.png")});
  await page.getByRole("button", {name: "経過に戻る", exact: true}).click();
  await inspectTraceStep(page, timeline, spanStepId("outer"));
  await expect(inspector.locator("dt").getByText("結果", {exact: true})).toBeVisible();
  await expect(inspector.locator('pre[aria-label="RRF の計算記録"]')).toHaveText(weightedRrfDetails.code[0].text);
  await expect(inspector.getByText("引き継いだ検索結果", {exact: true})).toHaveCount(0);
  await expectNoPageOverflow(page);
});

test("保存済みの全文を分段取得して末尾まで確認する", {tag: "@responsive"}, async ({page}, testInfo) => {
  if (testInfo.project.name === "desktop") await page.setViewportSize({width: 1280, height: 900});
  await mockLocalAuth(page);
  const row = run(1, {question: "合成の質問", answer: "合成の回答"});
  await mockRuns(page, [row]);
  const body = syntheticFullCallBody();
  await mockTraceApi(page, {[row.run_id]: savedSpanProgress(row.run_id, [
    {key: "root", spec: ragSpan.root(), at: [0, 2]},
    {key: "full", spec: ragSpan.technical("gen_ai.chat", "root"), at: [0, 1], details: {call: body.call}},
  ])});
  const reads: number[] = [];
  await page.route(`**/api/history/runs/${row.run_id}/trace/spans/*/input/body?*`, route => {
    const first = Number(new URL(route.request().url()).searchParams.get("first_part")); reads.push(first);
    return route.fulfill({json: {data: body.page(first)}});
  });
  await page.goto(`/history/${row.run_id}`);
  const timeline = page.getByTestId("run-history-timeline");
  await page.getByTestId("run-history-timeline-summary").click();
  await inspectTraceStep(page, timeline, spanStepId("full"));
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
  await expect(inspector.getByRole("button", {name: "続きを読む", exact: true})).toHaveCount(0);
  expect(reads).toEqual([0, 8]);
  await expectNoPageOverflow(page);
  const inputTab = inspector.getByRole("tab", {name: "入力", exact: true});
  await inputTab.focus();
  await inputTab.press("Home");
  await expect(inspector.getByRole("tab", {name: "概要", exact: true})).toHaveAttribute("aria-selected", "true");
  await inspector.getByRole("tab", {name: "概要", exact: true}).press("End");
  await expect(inspector.getByRole("tab", {name: "入出力仕様", exact: true})).toHaveAttribute("aria-selected", "true");
  await inputTab.click();
  await inspector.locator("[data-call-readable]").evaluate(node => {node.scrollTop = node.scrollHeight;});
  await page.screenshot({path: testInfo.outputPath("rag-full-trace.png")});
  await page.evaluate(() => {document.documentElement.dataset.theme = "dark";});
  await page.screenshot({path: testInfo.outputPath("rag-full-trace-dark.png")});
  if (testInfo.project.name === "desktop") {
    await page.setViewportSize({width: 1920, height: 900});
    await page.screenshot({path: testInfo.outputPath("rag-full-trace-1920.png")});
  }
});


test("入力の安全確認を五Tabで開き、実行結果と再利用を区別する", {tag: "@responsive"}, async ({page}, testInfo) => {
  await mockLocalAuth(page);
  const row = run(1, {question: "合成の質問", answer: "合成の回答"});
  await mockRuns(page, [row]);
  const detail = (reused: boolean) => ({call: {
    visibility: "owner", capture_enabled: true,
    input: {status: "recorded", text: JSON.stringify({"確認対象": "search_question", "質問": "合成の質問", "既存結果の再利用": reused})},
    output: {status: "recorded", text: JSON.stringify({"実際に検査関数を呼んだ": !reused, "適用した結果": {allowed: true, sanitized_text: "合成の質問"}})},
    schema: {status: "not_applicable"},
  }});
  await mockTraceApi(page, {[row.run_id]: savedSpanProgress(row.run_id, [
    {key: "root", spec: ragSpan.root(), at: [0, 2]},
    {key: "checked", spec: ragSpan.stage("query_guardrail"), at: [0, 1], details: detail(false)},
    {key: "reused", spec: ragSpan.stage("query_guardrail"), at: [1, 2], status: "skipped", details: detail(true)},
  ])});
  await page.goto(`/history/${row.run_id}`);
  await page.getByTestId("run-history-timeline-summary").click();
  const timeline = page.getByTestId("run-history-timeline");
  await expect(timeline).toContainText("質問に安全上の問題がないか検査する");
  await inspectTraceStep(page, timeline, spanStepId("checked"));
  const inspector = page.locator("[data-trace-inspector]");
  await expect(inspector.getByRole("tab")).toHaveCount(5);
  await inspector.getByRole("tab", {name: "入力", exact: true}).click();
  await expect(inspector).toContainText("確認対象");
  await inspector.getByRole("tab", {name: "結果", exact: true}).click();
  await expect(inspector).toContainText("実際に検査関数を呼んだ");
  await inspector.screenshot({path: testInfo.outputPath("input-guardrail-result.png")});
  const back = inspector.getByRole("button", {name: "一覧に戻る", exact: true});
  if (await back.isVisible()) await back.click();
  const explorer = page.locator("[data-trace-explorer]");
  await explorer.getByRole("searchbox", {name: "呼び出しを検索"}).fill(spanStepId("reused"));
  await explorer.locator("[data-trace-record] button").first().click();
  await expect(inspector.getByRole("tab", {name: "結果", exact: true})).toHaveAttribute("aria-selected", "true");
  await expect(inspector).toContainText("false");
  await expectNoPageOverflow(page);
  await inspector.screenshot({path: testInfo.outputPath("input-guardrail-reused.png")});
});


test("多様性補充の設定上限と実績を履歴の経過と軌跡で区別する", {tag: "@responsive"}, async ({page}, testInfo) => {
  await mockLocalAuth(page);
  const row = run(1, {question: "合成の質問", answer: "合成の回答"});
  await mockRuns(page, [row]);
  await mockTraceApi(page, {[row.run_id]: savedSpanProgress(row.run_id, [
    {key: "root", spec: ragSpan.root(), at: [0, 4]},
    ...diversityStages.map((stage, index) => ({ key: stage.key,
      spec: ragSpan.step("文書の多様性を補う候補の追加", "root"),
      at: [index, index + .1] as [number, number],
      status: stage.params.status === "skipped" ? "skipped" as const : "done" as const,
      params: stage.params, details: stage.details,
    })),
  ])});
  await page.goto(`/history/${row.run_id}`);
  await page.getByTestId("run-history-timeline-summary").click();
  const timeline = page.getByTestId("run-history-timeline");
  for (const stage of diversityStages) {
    const step = timeline.locator(`[data-run-timeline-step="${spanStepId(stage.key)}"]`);
    await expect(step).toContainText("文書の偏りを補う候補を加える");
    await expect(step).toHaveAttribute("data-status", stage.params.status === "skipped" ? "skipped" : "done");
    await expect(step.locator("[data-run-result-summary]")).toHaveText(stage.details.fields[0].value);
    await inspectTraceStep(page, timeline, spanStepId(stage.key));
    const inspector = page.locator("[data-trace-inspector]");
    for (const field of stage.details.fields) await expect(inspector).toContainText(field.value);
    await expectNoPageOverflow(page);
    await inspector.screenshot({path: testInfo.outputPath(`diversity-${stage.key}.png`)});
    await page.getByRole("button", {name: "経過に戻る", exact: true}).click();
  }
});


  test("履歴の導出結論を保持する", { tag: "@responsive" }, async ({page}, testInfo) => {
    await mockLocalAuth(page);
    const answer = ["合成の回答。", "資料により確認できた事項", "・合成の単価は 3。", "根拠：合成 A.pdf p.1", "", "資料をもとに導いた結論", "・合成の結果は 6。", "前提：2 回使用", "当てはめ：3 × 2 = 6", "根拠：合成 A.pdf p.1"].join("\n");
    await mockRuns(page,[run(1,{answer,citations:[{...CITATION,file_name:"合成 A.pdf",metadata:{page:1}}] })]);
    await page.goto("/history/run-1");
    for (const reload of [false,true]) {
      if (reload) await page.reload();
      const card = page.getByTestId("run-history-answer");
      const derived = card.getByTestId("answer-section").filter({has:page.getByRole("heading",{name:"資料をもとに導いた結論",exact:true})});
      await expect(derived.locator("h4")).toHaveText("資料をもとに導いた結論");
      await expect(derived.getByRole("listitem")).toHaveCount(1);
      await expect(derived).toContainText("当てはめ：3 × 2 = 6");
      await expect(derived.getByTestId("answer-citation-link")).toHaveCount(1);
      await expectNoPageOverflow(page);
    }
    await page.getByTestId("run-history-answer").screenshot({path:testInfo.outputPath("derived-notes-history.png")});
  });
test("補助工程の省略・0件・失敗・再利用を同じ履歴snapshotから経過と軌跡に表示する", {tag: "@responsive"}, async ({page}, testInfo) => {
  await mockLocalAuth(page);
  const row = run(1, {question: "合成の質問", answer: "合成の回答", search_answer_profile_name: "プロファイル A", citations: []});
  await mockRuns(page, [row]);
  await mockTraceApi(page, {[row.run_id]: savedSpanProgress(row.run_id, [
    {key: "root", spec: ragSpan.root(), at: [0, 8]},
    ...stageOutcomes.map((stage, index) => ({key: stage.key, spec: ragSpan.step(stage.name, "root"),
      at: [index, index + .1] as [number, number], params: stage.params,
      status: stage.status === "skipped" ? "skipped" as const : stage.status === "failed" ? "failed" as const : "done" as const,
    })),
  ])});
  await page.goto(`/history/${row.run_id}`);
  await page.getByTestId("run-history-timeline-summary").click();
  const timeline = page.getByTestId("run-history-timeline");
  for (const stage of stageOutcomes) {
    const step = timeline.locator(`[data-run-timeline-step="${spanStepId(stage.key)}"]`);
    await expect(step).toHaveAttribute("data-status", stage.status);
    await expect(step.locator("[data-run-result-summary]")).toHaveText(stage.expected);
    await inspectTraceStep(page, timeline, spanStepId(stage.key));
    const inspector = page.locator("[data-trace-inspector]");
    await expect(inspector).toContainText(stage.expected);
    if (stage.status === "skipped") await expect(inspector).toContainText("選択処理の実行可否を判断した時間です。");
    await expectNoPageOverflow(page);
    await inspector.screenshot({path: testInfo.outputPath(`outcome-${stage.key}.png`)});
    await page.getByRole("button", {name: "経過に戻る", exact: true}).click();
  }
  await expect(timeline).not.toContainText("LLM 1 回");
  // 実行判断が存在しない旧記録へ、現在設定を使ったスキップを補わない。
  await mockTraceApi(page, {[row.run_id]: savedSpanProgress(row.run_id, [{key: "root", spec: ragSpan.root(), at: [0, .1]}])});
  await page.reload();
  await expect(page.getByText("記録された段はありません。", {exact: true})).toBeVisible();
  await expect(page.locator("[data-run-timeline-step]")).toHaveCount(0);
  await expect(page.getByText("設定がオフのため実行しません。", {exact: true})).toHaveCount(0);
});

for (const generated of generatedAnswers) {
  test(`生成契約の原文と導出結果を履歴で分けて表示する (${generated.id})`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    await mockLocalAuth(page);
    const citations = generated.sources.map((file_name, index) => ({ ...CITATION, document_id: `doc-${index + 1}`, chunk_id: `doc-${index + 1}:c1`, file_name, metadata: { page: 1 } }));
    await mockRuns(page, [run(1, { question: "合成の質問", answer: generated.answer, citations })]);
    await page.goto("/history/run-1");
    for (const reload of [false, true]) {
      if (reload) await page.reload();
      const answer = page.getByTestId("run-history-answer");
      const facts = answer.getByTestId("answer-section").filter({ has: page.getByRole("heading", { name: "資料により確認できた事項", exact: true }) });
      const derived = answer.getByTestId("answer-section").filter({ has: page.getByRole("heading", { name: "資料をもとに導いた結論", exact: true }) });
      await expect(facts).toContainText(generated.fact);
      await expect(derived).toContainText(generated.result);
      await expect(derived.getByTestId("answer-citation-link")).toHaveCount(2);
      await expect(answer.getByRole("heading", { name: "資料から確認できなかった事項", exact: true })).toHaveCount(0);
      await expectNoPageOverflow(page);
    }
    await page.getByTestId("run-history-answer").screenshot({ path: testInfo.outputPath(`generated-${generated.id}-history.png`) });
  });
}

for (const fusionStatus of ["done", "skipped", "failed"] as const) {
  test(`同じsnapshotのhybridと3回のvector検索と追加融合が経過と軌跡で一致する（${fusionStatus}）`, {tag: "@responsive"}, async ({page}, testInfo) => {
    const fixture = searchTraceParity;
    await mockLocalAuth(page);
    const row = run(1, {question: "合成の質問", answer: "合成の回答", elapsed_ms: 2000});
    await mockRuns(page, [row]);
    const events = savedSpanProgress(row.run_id, [
      {key: "root", spec: ragSpan.root(), at: [0, 2]},
      {key: "search", spec: ragSpan.step("文書検索", "root"), at: [0, 1.5]},
      ...fixture.spans.map(span => ({key: span.key, spec: ragSpan.step(span.stage, "search"), at: span.at as [number, number], status: span.key === "fusion" ? fusionStatus : span.status as "done"})),
    ], {base: fixture.base, terminal: "done"});
    await mockTraceApi(page, {[row.run_id]: events});
    await page.goto(`/history/${row.run_id}`);
    await page.getByTestId("run-history-timeline-summary").click();
    const timeline = page.getByTestId("run-history-timeline");
    const normal = [];
    for (const span of fixture.spans) {
      const record = timeline.locator(`[data-run-timeline-step="${spanStepId(span.key)}"]`);
      await expect(record).toBeVisible();
      const expectedStatus = span.key === "fusion" ? fusionStatus : span.status;
      await expect(record).toHaveAttribute("data-status", expectedStatus);
      normal.push({id: spanStepId(span.key), label: await record.locator("[data-run-timeline-label]").textContent(), status: expectedStatus, parent: await record.getAttribute("data-parent-id"), level: await record.getAttribute("data-level"), duration: await record.locator("[data-run-step-status-duration]").textContent()});
    }
    await timeline.screenshot({path: testInfo.outputPath("same-snapshot-process.png")});
    await page.getByRole("button", {name: "軌跡を調べる", exact: true}).click();
    const explorer = page.locator("[data-trace-explorer]");
    for (const expected of normal) {
      const record = explorer.locator(`[data-trace-record="${expected.id}"]`);
      await expect(record).toBeVisible();
      await expect(record).toHaveAttribute("data-status", expected.status);
      await expect(record).toHaveAttribute("data-parent-id", expected.parent ?? "");
      await expect(record).toHaveAttribute("data-level", expected.level ?? "0");
      await expect(record.locator("[data-trace-step-status-duration]")).toHaveText(expected.duration ?? "");
      await expect(record.locator("[data-trace-record-label]")).toHaveText(expected.label ?? "");
    }
    await expect(explorer.locator("[data-trace-record]")).toHaveCount(6);
    await explorer.screenshot({path: testInfo.outputPath("same-snapshot-trace.png")});
    await expectNoPageOverflow(page);
  });
}


test("不足から3拡張を補搜した実編排の記録が経過と軌跡で一致する", {tag: "@responsive"}, async ({page}, testInfo) => {
  await mockLocalAuth(page);
  const root = recoveryGeneratedTrace.events[0];
  const startedAt = String("started_at" in root ? root.started_at : "");
  const finishedAt = String("finished_at" in root ? root.finished_at : "");
  const row = run(1, {run_id: "synthetic-recovery", question: "合成対象Bの値を教えてください。", answer: "合成対象Bの値は42です。", created_at: finishedAt, elapsed_ms: Date.parse(finishedAt) - Date.parse(startedAt)});
  await mockRuns(page, [row]);
  await page.route("**/api/history/runs/synthetic-recovery/trace", route => route.fulfill({json: apiEnvelope(recoveryGeneratedTrace)}));
  await page.goto(`/history/${row.run_id}`);
  await page.getByTestId("run-history-timeline-summary").click();
  const timeline = page.getByTestId("run-history-timeline");
  // 段が 10 を超えると畳むので、全部の段を開いてから確かめる（#4636）。
  await timeline.getByRole("button", { name: /すべて表示/ }).click();
  const vector = recoveryGeneratedTrace.events.filter(event => event.type === "step" && "params" in event && event.params?.name === "ベクトル検索");
  const recovery = recoveryGeneratedTrace.events.find(event => event.type === "step" && "params" in event && event.params?.name === "未回答の要求の探し直し");
  expect(vector).toHaveLength(3);
  for (const event of vector) {
    const record = timeline.locator(`[data-run-timeline-step="${event.step_id}"]`);
    await record.scrollIntoViewIfNeeded();
    await expect(record).toBeInViewport();
    await expect(record).toHaveAttribute("data-parent-id", recovery?.step_id ?? "");
    await expect(record).toHaveAttribute("data-status", "done");
  }
  const fusion = recoveryGeneratedTrace.events.filter(event => event.type === "step" && "params" in event && event.params?.name === "追加の検索結果統合");
  expect(fusion.map(event => event.status)).toEqual(["skipped", "done"]);
  for (const event of fusion) await expect(timeline.locator(`[data-run-timeline-step="${event.step_id}"]`)).toHaveAttribute("data-status", event.status);
  const normal = await timeline.locator("[data-run-timeline-step]").evaluateAll(rows => rows.map(row => ({
    id: row.getAttribute("data-run-timeline-step"), label: row.querySelector("[data-run-timeline-label]")?.textContent,
    status: row.getAttribute("data-status"), parent: row.getAttribute("data-parent-id"), level: row.getAttribute("data-level") ?? "0",
    timing: row.querySelector("[data-run-step-status-duration]")?.textContent,
  })));
  await page.screenshot({path: testInfo.outputPath("actual-recovery-process.png"), fullPage: false});
  await page.getByRole("button", {name: "軌跡を調べる", exact: true}).click();
  const explorer = page.locator("[data-trace-explorer]");
  await explorer.getByRole("button", {name: "さらに表示", exact: true}).click();
  const traced = await explorer.locator("[data-trace-record]").evaluateAll(rows => rows.map(row => ({
    id: row.getAttribute("data-trace-record"), label: row.querySelector("[data-trace-record-label]")?.textContent,
    status: row.getAttribute("data-status"), parent: row.getAttribute("data-parent-id"), level: row.getAttribute("data-level") ?? "0",
    timing: row.querySelector("[data-trace-step-status-duration]")?.textContent,
  })));
  expect(traced).toEqual(normal);
  await explorer.screenshot({path: testInfo.outputPath("actual-recovery-trace.png")});
  await expectNoPageOverflow(page);
});


test("読取省略と保存欠落を空の記録も含めて履歴の経過と軌跡で区別する", {tag: "@responsive"}, async ({page}, testInfo) => {
  test.setTimeout(90_000);
  await mockLocalAuth(page);
  const variants = [
    {key: "reader", row: run(1), readTruncated: true, droppedSpans: 0, empty: false},
    {key: "writer-empty", row: run(2), readTruncated: false, droppedSpans: 7, empty: true},
    {key: "both", row: run(3), readTruncated: true, droppedSpans: 7, empty: false},
  ];
  await mockRuns(page, variants.map(item => item.row));
  await mockTraceApi(page, Object.fromEntries(variants.map(item => [item.row.run_id, {
    events: item.empty ? [] : detail(item.row).progress_events,
    droppedSpans: item.droppedSpans,
    readTruncated: item.readTruncated,
  }])));
  const readerText = "取得件数の上限に達したため、一部の処理だけを表示しています。";
  const writerText = "一部の処理だけを記録しています。";
  for (const item of variants) {
    await page.goto(`/history/${item.row.run_id}`);
    const timeline = page.getByTestId("run-history-timeline");
    if (!item.empty) await page.getByTestId("run-history-timeline-summary").click();
    const notice = page.getByTestId("run-history-timeline-partial");
    await expect(notice).toBeVisible();
    await expect(notice.getByText(readerText, {exact: true})).toHaveCount(item.readTruncated ? 1 : 0);
    await expect(notice.getByText(writerText, {exact: true})).toHaveCount(item.droppedSpans > 0 ? 1 : 0);
    await expect(page.getByText("この実行は古い形式の記録のため、処理の経過を表示できません。", {exact: true})).toHaveCount(0);
    if (item.empty) await expect(timeline.locator("[data-run-timeline-step]")).toHaveCount(0);
    for (const theme of ["light", "dark"] as const) {
      await page.evaluate(value => {document.documentElement.dataset.theme = value;}, theme);
      await notice.scrollIntoViewIfNeeded();
      await expectNoPageOverflow(page);
      await timeline.screenshot({path: testInfo.outputPath(`completeness-${item.key}-process-${theme}.png`)});
      if (!item.empty) {
        await page.getByRole("button", {name: "軌跡を調べる", exact: true}).click();
        await expect(page.locator("[data-trace-explorer]")).toBeVisible();
        await expect(notice).toBeVisible();
        await expect(notice.getByText(readerText, {exact: true})).toHaveCount(1);
        await expect(notice.getByText(writerText, {exact: true})).toHaveCount(item.droppedSpans > 0 ? 1 : 0);
        await expectNoPageOverflow(page);
        await timeline.screenshot({path: testInfo.outputPath(`completeness-${item.key}-trace-${theme}.png`)});
        await page.getByRole("button", {name: "経過に戻る", exact: true}).click();
      }
    }
  }
});

test("Graph 履歴の原文は開くたびに照合し、失効後は表示しない", { tag: "@responsive" }, async ({ page }) => {
  await mockLocalAuth(page);
  await mockRuns(page, [run(4, {
    run_id: "run-proof", surface: "graph", question: "合成の担当部署を確認",
    answer_generated: false, citations: [], citation_count: 0, graph_proof_available: true,
    graph_search: { mode: "question", strategy: "keyword", nodes: 2, edges: 1, evidence: 1,
      paths: 1, max_hops: 1, partial: false, truncated: false },
  })]);
  let calls = 0;
  await page.route("**/api/graph/runs/run-proof/evidence", (route) => {
    if (calls++) return route.fulfill({ status: 404, json: { data: null, error_messages: ["対象なし"] } });
    return route.fulfill({ json: apiEnvelope({
      nodes: ["企画部", "担当者 A"].map((label, i) => ({ label, id: String(i), kb_id: "a", kb_name: "合成資料", evidence_ids: ["s"] })),
      edges: [{ id: "e", source: "0", target: "1", type_name: "担当", evidence_ids: ["s"] }],
      paths: [{ nodes: ["0", "1"], edges: ["e"] }],
      evidence: [{ id: "s", kb_id: "a", document_id: "d".repeat(64), chunk_id: "c".repeat(64), text: "合成の担当者 A は企画部に所属します。" }],
    }) });
  });
  await page.goto("/history/run-proof");
  const load = page.getByRole("button", { name: "経路と原文を確認" });
  await expect(load).toBeVisible();
  expect(calls).toBe(0);
  await load.click();
  const details = page.getByTestId("graph-history-proof");
  await expect(details).toContainText("↓ 担当 [1]");
  await details.getByRole("button", { name: "原文 1 を表示" }).first().click();
  await expect(details.locator("summary").filter({ hasText: "合成資料" })).toBeFocused();
  await expect(details.getByText(/合成の担当者 A は/)).toBeVisible();
  await expectNoPageOverflow(page);
  await page.getByRole("button", { name: "経路と原文を閉じる" }).click();
  await expect(details).toHaveCount(0);
  await load.click();
  await expect(page.getByText(/閲覧範囲または公開内容が変わった/)).toBeVisible();
  await expect(details).toHaveCount(0);
  expect(calls).toBe(2);
});
