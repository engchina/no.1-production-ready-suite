import { mockAgentChat } from "../../../platform/packages/ui/e2e/agent-chat-scenario";
import { mockAuditLogs } from "../../../platform/packages/ui/e2e/audit-log-scenario";
import { mockQuestionTemplates } from "../../../platform/packages/ui/e2e/question-templates-scenario";
import { inspectButtonContract } from "../../../platform/packages/ui/e2e/button-contract";
import { checkPageContract } from "../../../platform/packages/ui/e2e/page-contract";
import { checkAccountTabs, checkFieldLayout, checkMedia, menuSurface } from "../../../platform/packages/ui/e2e/accessibility-contract";
import { checkKeyboard, inspectInteraction } from "../../../platform/packages/ui/e2e/interaction-contract";
import { visualCases, visualOptions, visualViewport } from "../../../platform/packages/ui/e2e/visual-cases";
import { mockPreprocessSettings } from "./fixtures/preprocess";
import { measureHorizontalOverflow, measureShellHiddenOverflow } from "../../../platform/packages/ui/e2e/layout-checks";
import AxeBuilder from "@axe-core/playwright";

import { expect, test, type Page, type TestInfo } from "./fixtures/test";
import { apiEnvelope, expandSidebarSections, mockLocalAuth, openSidebarNav, SYSTEM_TABLES_STATUS_OK } from "./_helpers";
import { expectMainActionsClearOfToast } from "./_toast-placement";
import { mockUploadPolicy } from "./_upload-policy";

/**
 * 画面の axe（a11y）の確認（#1595・#1671）。nightly（e2e-nightly.yml）だけで実行し、PR の e2e では実行しない
 * （名前の `*.nightly.spec.ts`。platform/scripts/e2e-impact/nightly-only.ts）。ローカルは `npx playwright test e2e/a11y.nightly.spec.ts`。
 *
 * - 対象はサイドナビの全項目の画面（SCREENS。ナビとずれたら「ナビの全項目」のテストが失敗する）と、淡い色の面
 *   （選んだ行・状態の表示）が出る状態（STATES）。それぞれライトとダークで確かめる。
 * - 対象は WCAG 2.x の A / AA（2.0・2.1・2.2。#6290。基準の決定は D-6302: AAA は目標にしない）。2.2 の tag で足される axe の規則は `target-size`（2.5.8。操作部品は 24px 以上か、
 *   中心から 24px の円がほかの操作部品と重ならない）。失敗にするのは impact が serious / critical の違反だけ。
 * - 違反は rule id・impact・件数・対象（selector）を失敗の文と添付（axe-violations.json）に出す。
 * - API は mock。画面ごとの mock が無い GET は空の一覧を返す（未定義の API で画面が読み込み中のまま止まらない）。
 * - 既知の例外は KNOWN_EXCEPTIONS に rule id・画面・理由を書く（直すのに設計の判断が要るもの。別 Issue で直す）。
 * - 同じ SCREENS で、通知（Toast）の決まった置き場所が主操作と重ならないことも確かめる（#1728。ライトだけ、desktop と 375px）。
 */

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"];
const BLOCKING_IMPACTS = new Set(["serious", "critical"]);
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

/** 既知の例外（画面の path → 除く rule id）。空なら除かない。 */
const KNOWN_EXCEPTIONS: Record<string, readonly string[]> = {};

const NOW = "2026-09-28T00:00:00Z";

function listPage(items: unknown[]) {
  return apiEnvelope({ items, total: items.length, limit: 50, offset: 0, has_next: false });
}

/**
 * 画面ごとの mock が無い API は 503（取得の失敗）にする（後から登録した route が優先）。画面は取得の失敗の表示
 * （danger の淡い面の ErrorState / Banner）になり、それも axe で確かめる。形の合わない応答で画面を壊さない。
 */
async function mockFallbackApi(page: Page) {
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    (route) =>
      route.fulfill({
        status: 503,
        json: { data: null, error_messages: ["e2e: この API の応答は用意していません。"], warning_messages: [] },
      }),
  );
}

/** 主要な画面の一覧を数件ずつ返す（読み込んだ後の画面を確かめる）。 */
async function mockMainScreens(page: Page) {
  const profile = {
    id: "bv-1",
    name: "経理アシスタント",
    description: "経理の規程を答える",
    status: "ACTIVE",
    knowledge_base_count: 1,
    created_at: NOW,
    updated_at: NOW,
    archived_at: null,
  };
  // 状態の表示（StatusBadge の success / warning / danger / neutral）を並べる。処理中の状態は自動の再取得が続くので使わない。
  const statuses = ["INDEXED", "REVIEW", "ERROR", "UPLOADED"];
  const documents = statuses.map((status, index) => ({
    id: `doc-${index + 1}`,
    file_name: `doc-${index + 1}.txt`,
    status,
    category_name: null,
    content_type: "text/plain",
    file_size_bytes: 128,
    content_sha256: "a".repeat(64),
    duplicate_of_document_id: null,
    uploaded_at: NOW,
    indexed_at: NOW,
    knowledge_bases: [],
    source_profile: null,
  }));
  const conversations = Array.from({ length: 3 }, (_, index) => ({
    id: `conv-${index + 1}`,
    search_answer_profile_id: "bv-1",
    title: `会話 ${index + 1}`,
    status: "ACTIVE",
    message_count: 2,
    created_at: NOW,
    updated_at: NOW,
  }));
  await page.route("**/api/knowledge-bases**", (route) => route.fulfill({ json: listPage([]) }));
  await page.route("**/api/documents**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "GET" && url.pathname === "/api/documents") {
      await route.fulfill({ json: listPage(documents) });
      return;
    }
    await route.fulfill({ json: apiEnvelope([]) });
  });
  await mockUploadPolicy(page);
  await page.route("**/api/personal-documents**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const usage = { files: 4, total_bytes: 512, searchable_files: 0, max_files: 200, max_bytes: 2 * 1024 ** 3 };
    await route.fulfill({ json: pathname.endsWith("/usage") ? apiEnvelope(usage) : listPage(documents.map((item) => ({ ...item, owned: true }))) });
  });
  await page.route("**/api/search-answer-profiles**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "GET" && url.pathname === "/api/search-answer-profiles") {
      await route.fulfill({ json: listPage([profile]) });
      return;
    }
    await route.fulfill({ status: 404, json: { detail: "not found" } });
  });
  await page.route("**/api/chat/models", (route) => route.fulfill({ json: apiEnvelope([]) }));
  await page.route("**/api/chat/conversations**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "GET" && url.pathname === "/api/chat/conversations") {
      await route.fulfill({ json: listPage(conversations) });
      return;
    }
    await route.fulfill({ status: 404, json: { detail: "not found" } });
  });
}

/** 設定の画面（選んだカード = accent の淡い面、方針のチップ、状態の表示）と、フィードバックの一覧・詳細。 */
async function mockSettingsAndFeedback(page: Page) {
  await page.route("**/api/settings/guardrail", (route) =>
    route.fulfill({
      json: apiEnvelope({
        enabled: true,
        oci_configured: false,
        oci_warning_code: null,
        config_source: "runtime",
      }),
    }),
  );
  const strategies = ["structure_aware", "recursive_character", "small_to_big", "fixed_size"];
  await page.route("**/api/settings/chunking", (route) =>
    route.fulfill({
      json: apiEnvelope({
        strategy: "small_to_big",
        chunk_size: 800,
        overlap: 120,
        min_chars: 120,
        delimiter: ["\\n\\n"],
        context_header_enabled: true,
        chunk_child_target_chars: 400,
        chunk_table_child_target_chars: 600,
        chunk_parent_target_chars: 2400,
        chunk_parent_max_pages: 2,
        chunk_parent_max_children: 8,
        strategies: strategies.map((name) => ({
          name,
          origin: name,
          recommended_for: ["pdf"],
          selected: name === "small_to_big",
        })),
        config_source: "runtime",
        builtin: {
          strategy: "small_to_big",
          chunk_size: 800,
          overlap: 120,
          min_chars: 120,
          delimiter: ["<<<JSONL_RECORD_BOUNDARY>>>"],
          chunk_child_target_chars: 1000,
          chunk_table_child_target_chars: 3000,
          chunk_parent_target_chars: 6000,
          chunk_parent_max_pages: 3,
          chunk_parent_max_children: 12,
        },
      }),
    }),
  );
  // 形式別の既定（#4732）。選択欄に値がある行と、全体の既定を継ぐ行を並べる。
  const fileTypeRow = (fileType: string, extensions: string[], entry: Record<string, string | null>) => ({
    file_type: fileType,
    extensions,
    preprocess_profile: null,
    parser_adapter_backend: null,
    chunking_strategy: null,
    ...entry,
    preprocess_options: ["passthrough"],
    unavailable_preprocess_profiles: [],
    parser_options: { passthrough: ["docling", "unstructured"] },
    unavailable_parser_backends: [],
    inherited_preprocess_profile: "passthrough",
    builtin: { preprocess_profile: null, parser_adapter_backend: null, chunking_strategy: null },
    builtin_unavailable_reason: null,
  });
  await page.route("**/api/settings/file-type-defaults", (route) =>
    route.fulfill({
      json: apiEnvelope({
        rows: [
          fileTypeRow("pdf", [".pdf"], { parser_adapter_backend: "docling", chunking_strategy: "small_to_big" }),
          fileTypeRow("text", [".txt"], {}),
        ],
        chunking_options: strategies,
        global_defaults: { preprocess_profile: "passthrough", parser_adapter_backend: "docling", chunking_strategy: "small_to_big" },
        config_source: "runtime",
      }),
    }),
  );
  await page.route("**/api/settings/answer-prompts**", (route) =>
    route.fulfill({
      json: apiEnvelope({
        prompts: [
          {
            key: "generation.role",
            content: "## Step 1: 合成の保存した役割の文",
            default_content: "## Step 1: 合成の役割の文",
            customized: true,
            required_placeholders: [],
            updated_at: NOW,
          },
        ],
        stages: [
          { id: "generation", phase: "generation", prompts: [{ id: "role", content: "## Step 1: 合成の保存した役割の文", prompt_key: "generation.role" }, { id: "fixed", content: "## Step 2: 合成の固定の指示" }] },
        ],
      }),
    }),
  );
  await page.route("**/api/settings/database/system-tables", (route) => route.fulfill({ json: SYSTEM_TABLES_STATUS_OK }));
  await mockAuditLogs(page);
  await mockQuestionTemplates(page);
  await page.route("**/api/settings/trace-recording", (route) =>
    route.fulfill({ json: apiEnvelope({ enabled: false, updated_at: null }) }),
  );

  const feedbackItem = (id: string, rating: "helpful" | "not_helpful", targetType: "answer" | "citation") => ({
    feedback_id: id,
    trace_id: `trace-${id}`,
    search_answer_profile_id: "bv-1",
    search_answer_profile_name: "経理アシスタント",
    target_type: targetType,
    source_surface: targetType === "answer" ? "chat" : "search",
    document_id: targetType === "citation" ? "doc-1" : null,
    chunk_id: targetType === "citation" ? "doc-1:0" : null,
    message_id: targetType === "answer" ? "msg-1" : null,
    rating,
    reason: rating === "not_helpful" ? "incorrect" : null,
    comment: rating === "not_helpful" ? "規程が更新されています。" : null,
    created_at: NOW,
    conversation_id: targetType === "answer" ? "conv-1" : null,
    conversation_title: targetType === "answer" ? "経費申請" : null,
    model: "oci.generativeai.command-r-plus",
    file_name: targetType === "citation" ? "経費規程.pdf" : null,
    question_preview: "最新の経費申請期限を教えて",
    comment_preview: rating === "not_helpful" ? "規程が更新されています。" : null,
    has_comment: rating === "not_helpful",
  });
  const summary = {
    total: 3,
    helpful_count: 1,
    not_helpful_count: 2,
    helpful_rate: 0.3333,
    answer_total: 2,
    answer_helpful_rate: 0.5,
    citation_total: 1,
    citation_helpful_rate: 0,
    reason_counts: [{ reason: "incorrect", count: 2 }],
  };
  const feedbackItems = [
    feedbackItem("feedback-answer", "not_helpful", "answer"),
    feedbackItem("feedback-citation", "not_helpful", "citation"),
    feedbackItem("feedback-helpful", "helpful", "answer"),
  ];
  await page.route("**/api/feedback**", async (route) => {
    const url = new URL(route.request().url());
    const item = feedbackItems.find((candidate) => url.pathname === `/api/feedback/${candidate.feedback_id}`);
    if (item) {
      await route.fulfill({
        json: apiEnvelope({
          ...item,
          content_source: "chat_message",
          question: "最新の経費申請期限を教えて",
          answer: "2024年版の経費規程では翌月10日です。",
          citations: [
            {
              document_id: "doc-1",
              chunk_id: "doc-1:0",
              file_name: "経費規程.pdf",
              section_title: "申請期限",
              page_number: 3,
              content_preview: "経費申請は利用月の翌月5日までに行います。",
              rerank_score: 0.94,
            },
          ],
          execution: {
            outcome: "success",
            elapsed_ms: 842,
            citation_count: 1,
          },
        }),
      });
      return;
    }
    await route.fulfill({
      json: apiEnvelope({
        summary,
        previous_summary: summary,
        items: { items: feedbackItems, total: feedbackItems.length, limit: 50, offset: 0, has_next: false },
      }),
    });
  });
}

/** 実行履歴（#1890）の一覧と詳細、API キー（全員の一覧・自分のキー。#1805・#1873）。 */
async function mockHistoryAndApiKeys(page: Page) {
  // 状態の表示（success / blocked / error）と、チャット・検索の両方を並べる。
  const runs = (["success", "blocked", "error"] as const).map((status, index) => ({
    run_id: `run-${index + 1}`,
    surface: index % 2 === 0 ? "chat" : "search",
    search_answer_profile_id: "bv-1",
    search_answer_profile_name: "経理アシスタント",
    question: `経費申請の期限 ${index + 1}`,
    answer_generated: index % 2 === 0,
    status,
    answer_outcome: index % 2 === 0 ? "answered" : null,
    confidence: index % 2 === 0 ? "high" : null,
    needs_human_review: index % 2 === 0 ? false : null,
    citation_count: 1,
    elapsed_ms: 1200,
    error_stage: status === "error" ? "retrieval" : null,
    model_id: null,
    conversation_id: index % 2 === 0 ? `conv-${index + 1}` : null,
    message_id: index % 2 === 0 ? `msg-${index + 1}` : null,
    created_at: NOW,
    executed_by_me: true,
    executor_display_name: "ローカル利用者",
  }));
  await page.route("**/api/history/runs**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname !== "/api/history/runs") {
      await route.fulfill({ status: 404, json: { data: null, error_messages: ["実行が見つかりません。"], warning_messages: [] } });
      return;
    }
    await route.fulfill({ json: listPage(runs) });
  });

  const apiKey = (id: string, name: string, overrides: Record<string, unknown> = {}) => ({
    id,
    name,
    token_prefix: `prak_${id}_SSSS`,
    products: ["rag", "nl2sql", "agent"],
    owner_user_uuid: "11111111-1111-1111-1111-111111111111",
    owner_display_name: "利用者 一郎",
    created_at: NOW,
    expires_at: "2027-01-12T00:00:00Z",
    last_used_at: NOW,
    expired: false,
    ...overrides,
  });
  // 有効なキーと期限切れのキー（状態の表示）。
  const keys = [
    apiKey("0123456789abcdef", "会社の PC の Claude Code"),
    apiKey("fedcba9876543210", "検証用", { products: ["rag"], expires_at: "2026-09-01T00:00:00Z", expired: true }),
  ];
  await page.route("**/api/security/api-keys**", (route) => route.fulfill({ json: apiEnvelope({ keys }) }));
  await page.route("**/api/account/api-keys**", (route) =>
    route.fulfill({ json: apiEnvelope({ keys, public_base_url: "https://203.0.113.10" }) }),
  );
  await page.route("**/api/account/answer-style", (route) => route.fulfill({ json: apiEnvelope(ANSWER_STYLE) }));
}

// 本人の回答の書き方（自動で作られた後。#7304）。
const ANSWER_STYLE = {
  enabled: true, text: "結論を先に書き、手順は番号で示す。", edited: false,
  updated_at: "2026-12-26T01:00:00Z", version: 1, max_chars: 500, questions_per_update: 10,
};

interface Screen {
  path: string;
  /** 画面を開く前に足す mock（後から登録した route が優先する）。 */
  setup?: (page: Page) => Promise<void>;
  /** 読み込んだ後の操作（行を選ぶなど）。 */
  act?: (page: Page) => Promise<void>;
}

/** Agent のチャット（会話はまだ無い。#7352）。 */
async function mockEmptyAgentChat(page: Page) {
  await mockAgentChat(page);
}

/** サイドナビの全項目（nav-config.ts の並び）。 */
const SCREENS: Screen[] = [
  { path: "/chat", setup: mockEmptyAgentChat },
  { path: "/search" },
  { path: "/wiki-search" },
  { path: "/graph-search" },
  { path: "/personal-documents" },
  { path: "/question-templates" },
  { path: "/history" },
  { path: "/upload" },
  { path: "/file-list" },
  { path: "/document-categories" },
  { path: "/knowledge-bases" },
  { path: "/search-answer-profiles" },
  { path: "/settings/pipeline" },
  { path: "/settings/language-pack" },
  { path: "/settings/preprocess", setup: mockPreprocessSettings },
  { path: "/settings/parser-adapters" },
  { path: "/settings/chunking" },
  {
    path: "/settings/file-type-defaults",
    // mock の行が出た後（読み込みの失敗の表示ではない）の画面を確かめる。
    act: async (page) => {
      await expect(page.getByTestId("file-type-row-pdf")).toBeVisible();
      await expect(page.getByTestId("file-type-row-text")).toBeVisible();
    },
  },
  { path: "/settings/vector-index" },
  { path: "/settings/entity-index" },
  { path: "/settings/graph-build" },
  { path: "/settings/retrieval" },
  { path: "/settings/prompts" },
  { path: "/settings/evaluation" },
  { path: "/evaluation" },
  { path: "/feedback" },
  { path: "/settings/security/permissions" },
  // 安全チェックは 3 製品で共通の画面で、セキュリティ設定の権限管理の下（#5061・#5085）。
  { path: "/settings/guardrail" },
  { path: "/settings/security/users" },
  { path: "/settings/security/roles" },
  { path: "/settings/security/api-keys" },
  { path: "/settings/system-tables" },
  { path: "/settings/audit-logs" },
  { path: "/settings/trace-recording" },
  { path: "/settings/chat-attachments" },
  { path: "/settings/answer-notice" },
  { path: "/settings/graph-credential" },
  { path: "/settings/services" },
  { path: "/settings/oci" },
  { path: "/settings/upload-storage" },
  { path: "/settings/model" },
  { path: "/settings/database" },
  { path: "/settings/appearance" },
];

/**
 * サイドナビの行に無い画面（#1873。アカウントの画面はサイドナビの下部のアカウントの欄から開く）。
 * SCREENS と同じく axe と通知の置き場所を確かめ、「ナビの全項目」の比較には含めない。
 */
const NON_NAV_SCREENS: Screen[] = [{ path: "/previous-chat?search_answer_profile_id=bv-1" }, { path: "/account" }, { path: "/account?tab=password" }, { path: "/account?tab=answer-style" }];

/** 淡い色の面（選んだ行・状態の表示）が出る状態。 */
const STATES: (Screen & { name: string })[] = [
  {
    name: "フィードバックの選んだカードと詳細",
    path: "/feedback?period=30&feedback=feedback-answer",
    act: async (page) => {
      // 選んだカード（accent の淡い面）と、評価の状態の表示（danger）がある。375px は詳細だけを出す（一覧は隠れる）。
      await expect(page.locator('[data-surface-tint="accent"]').first()).toBeAttached();
      await expect(page.locator('[data-surface-tint="danger"]').first()).toBeAttached();
      await expect(page.locator("[data-surface-tint]:visible").first()).toBeVisible();
    },
  },
  {
    name: "文書インデックスの状態の表示",
    path: "/file-list",
    act: async (page) => {
      for (const tint of ["success", "warning", "danger"]) {
        await expect(page.locator(`[data-surface-tint="${tint}"]`).first()).toBeVisible();
      }
    },
  },
  {
    name: "安全チェックの OCI Guardrails と未設定の注意",
    path: "/settings/guardrail",
    setup: async (page) => {
      await page.route("**/api/settings/guardrail", (route) => route.fulfill({
        json: apiEnvelope({ input_enabled: true, output_enabled: true, oci_configured: false, oci_warning_code: "oci_credentials_invalid" }),
      }));
    },
    act: async (page) => {
      await expect(page.getByRole("checkbox", { name: "入力を検査する", exact: true })).toBeChecked();
      await expect(page.getByRole("checkbox", { name: "出力を検査する", exact: true })).toBeChecked();
      await expect(page.getByRole("status").filter({ hasText: "OCI API キー認証を利用できません" })).toBeVisible();
    },
  },
];

const pathOf = (screen: Screen) => screen.path.split("?")[0];

/** テーマは ui-store（localStorage）の保存値で決める（既定はライト）。 */
async function useTheme(page: Page, theme: Theme) {
  await page.addInitScript((value) => {
    window.localStorage.setItem("production-ready-suite.ui", JSON.stringify({ state: { theme: value }, version: 0 }));
  }, theme);
}

/** 表示の途中（フェードイン・色の transition）の色で color-contrast を測らない。無限の animation（Spinner など）は待たない。 */
async function waitForSettledAnimations(page: Page) {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every((animation) => animation.playState !== "running" || animation.effect?.getComputedTiming().iterations === Infinity),
  );
}

async function expectNoSeriousViolations(page: Page, testInfo: TestInfo, path: string) {
  const exceptions = KNOWN_EXCEPTIONS[path] ?? [];
  await waitForSettledAnimations(page);
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).disableRules([...exceptions]).analyze();
  const blocking = results.violations.filter((violation) => BLOCKING_IMPACTS.has(violation.impact ?? ""));
  const summary = blocking.map((violation) => ({
    rule: violation.id,
    impact: violation.impact,
    count: violation.nodes.length,
    help: violation.help,
    // 対象の selector と、axe の理由の 1 行目（color-contrast なら実測の比と色）。
    targets: violation.nodes
      .slice(0, 5)
      .map((node) => `${node.target.join(" ")}（${node.failureSummary?.split("\n").at(1)?.trim() ?? ""}）`),
  }));
  if (summary.length) {
    await testInfo.attach("axe-violations.json", { body: JSON.stringify(summary, null, 2), contentType: "application/json" });
  }
  const message = summary
    .map((item) => `${item.rule}（${item.impact}・${item.count} 件）: ${item.help}\n    ${item.targets.join("\n    ")}`)
    .join("\n");
  expect(summary, `${path} の serious / critical の a11y 違反:\n${message}`).toEqual([]);
  if (path === "/evaluation") await page.screenshot({ path: test.info().outputPath("evaluation-a11y.png"), fullPage: true });
}

/** 画面を開き、読み込んだ後の状態にする。 */
async function openScreen(page: Page, screen: Screen, theme: Theme) {
  await useTheme(page, theme);
  await screen.setup?.(page);
  await page.goto(screen.path);
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible({ timeout: 20_000 });
  if (theme === "dark") await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  else await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  // 読み込み中の Skeleton ではなく、読み込んだ後の画面を確かめる。描画の失敗（RenderErrorBoundary）は mock の不足。
  // mock の無い API は 503 で、TanStack Query の再試行（既定 3 回）を終えてから失敗の表示になる。
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByText(/^(この項目|「.+」)を表示できません$/)).toHaveCount(0);
  await screen.act?.(page);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
  const shell = await measureShellHiddenOverflow(page);
  expect(Math.max(shell.horizontal, shell.vertical)).toBeLessThanOrEqual(1);
}

async function openAndCheck(page: Page, testInfo: TestInfo, screen: Screen, theme: Theme) {
  await openScreen(page, screen, theme);
  await expectNoSeriousViolations(page, testInfo, pathOf(screen));
}

test.describe("画面の a11y（axe）", { tag: "@a11y" }, () => {
  test.beforeEach(async ({ page }) => {
    await mockFallbackApi(page);
    await mockLocalAuth(page);
    await mockMainScreens(page);
    await mockSettingsAndFeedback(page);
    await mockHistoryAndApiKeys(page);
  });

  test.describe("画像確認", () => {
    test.use({ deviceScaleFactor: 2 });
    test.describe.configure({ retries: 0 });
    for (const { name, path } of visualCases) {
      for (const theme of THEMES) {
        test(`${name} ${theme}`, { tag: "@responsive" }, async ({ page, isMobile }) => {
          await page.setViewportSize(visualViewport(isMobile));
          const screen = SCREENS.find((candidate) => pathOf(candidate) === path);
          if (!screen) throw new Error(`検査対象がありません: ${path}`);
          await openScreen(page, screen, theme);
          const file = `${name}-${theme}.png`;
          if (name === "navigation") {
            await expect(await openSidebarNav(page)).toHaveScreenshot(file, visualOptions);
            await checkMedia(page, name, theme, "");
            return;
          }
          let menu = "";
          if (name === "dialog" || name === "list") {
            const actions = page.getByTestId(/^api-key-row-actions-.+-trigger$/).first();
            await expect(actions).toBeVisible();
            if (name === "dialog") {
              await actions.click();
              await expect(page.getByRole("menu")).toBeVisible();
              menu = await page.evaluate(menuSurface);
              await page.getByRole("menuitem", { name: "削除" }).click();
              await expect(page.getByRole("alertdialog")).toBeVisible();
            }
          }
          await page.mouse.move(0, 0);
          await expect.poll(() => page.evaluate(inspectButtonContract, name === "dialog")).toEqual([]);
          expect(await page.evaluate(inspectInteraction, name)).toEqual([]);
          await expect(page).toHaveScreenshot(file, visualOptions);
          await checkPageContract(page, name, "RAG", isMobile);
          if (name !== "chat") await checkMedia(page, name, theme, menu);
          await checkKeyboard(page, name);
          if (name === "dialog") {
            await expect(page.getByRole("alertdialog")).toHaveCount(0);
            await expect(page.getByTestId(/^api-key-row-actions-.+-trigger$/).first()).toBeVisible();
          }
        });
      }
    }
  });

  for (const theme of THEMES) {
    for (const screen of SCREENS) {
      test(`${pathOf(screen)}（${theme}）に WCAG 2.2 A / AA の serious / critical の違反が無い`, async ({ page }, testInfo) => {
        await openAndCheck(page, testInfo, screen, theme);
      });
    }
    for (const screen of NON_NAV_SCREENS) {
      test(`${screen.path}（${theme}）に WCAG 2.2 A / AA の serious / critical の違反が無い`, async ({ page }, testInfo) => {
        await openAndCheck(page, testInfo, screen, theme);
      });
    }
    for (const state of STATES) {
      test(`${state.name}（${theme}）に WCAG 2.2 A / AA の serious / critical の違反が無い`, async ({ page }, testInfo) => {
        await openAndCheck(page, testInfo, state, theme);
      });
    }
  }

  test.describe("配置の網羅性", () => {
    // 夜間の分割実行でも配置の失敗を再試行で隠さない（D-6852）。
    test.describe.configure({ retries: 0 });

    test("SCREENS はサイドナビの全項目と同じ", async ({ page }, testInfo) => {
      testInfo.annotations.push({
        type: "layout-paths",
        description: JSON.stringify([...SCREENS, ...NON_NAV_SCREENS].map(({ path }) => path)),
      });
      await page.goto("/previous-chat?search_answer_profile_id=bv-1");
      const sidebar = await openSidebarNav(page);
      await expandSidebarSections(sidebar);
      const hrefs = await sidebar
        .locator("nav a[href]")
        .evaluateAll((links) => links.map((link) => new URL((link as HTMLAnchorElement).href).pathname));
      expect(hrefs).toEqual(SCREENS.map(pathOf));
    });

    // #1728: 通知（Toast）の決まった置き場所（desktop は画面の右下、375px は上端のバー）が、主操作（PageHeader の
    // ページの操作・FormActionBar・ObjectActionBar・チャットの入力欄と送信・ページの末尾の操作・表の行メニュー。#5354）と重ならない。
    // 通知は本文より上に重なるので、重なると操作が隠れる（WCAG 2.2 の 2.4.11 Focus Not Obscured の考え方）。
    // 通知を出してから末尾までスクロールして確かめ、通知が無いときはページの末尾に通知の分の余白が無いことも確かめる（#5388）。
    for (const screen of [...SCREENS, ...NON_NAV_SCREENS]) {
      test(`${screen.path} の主操作は通知の置き場所と重ならない`, { tag: "@responsive" }, async ({ page }, testInfo) => {
        await openScreen(page, screen, "light");
        await checkFieldLayout(page);
        if (screen.path === "/feedback") {
          // 少数の一覧では共通標準に従い、単一ページのページ送りを表示しない。
          await expect(page.getByTestId("feedback-pagination")).toHaveCount(0);
        }
        await expectMainActionsClearOfToast(page);
        if (screen.path === "/account?tab=password") await checkAccountTabs(page);
        if (screen.path === "/feedback") {
          await page.screenshot({ path: testInfo.outputPath("feedback-single-page-toast.png"), fullPage: true });
        }
      });
    }
  });
});
