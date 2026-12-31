import { inspectButtonContract } from "../../../platform/packages/ui/e2e/button-contract";
import { checkPageContract } from "../../../platform/packages/ui/e2e/page-contract";
import { checkAccountTabs, checkFieldLayout, checkMedia, menuSurface } from "../../../platform/packages/ui/e2e/accessibility-contract";
import { checkKeyboard, inspectInteraction } from "../../../platform/packages/ui/e2e/interaction-contract";
import { visualCases, visualOptions, visualViewport } from "../../../platform/packages/ui/e2e/visual-cases";
import { measureHorizontalOverflow, measureShellHiddenOverflow } from "../../../platform/packages/ui/e2e/layout-checks";
import AxeBuilder from "@axe-core/playwright";
import type { Page, TestInfo } from "@playwright/test";

import { expect, MOCK_NOW, test, type MockApi } from "./fixtures/mock-api";
import { expandSidebarSections, openSidebarNav } from "./fixtures/nav";
import { mockSql } from "./fixtures/nl2sql-api";
import { mockRag } from "./fixtures/rag-api";
import { expectMainActionsClearOfToast } from "./fixtures/toast-placement";

/**
 * 画面の axe（a11y）の確認（#1595・#1671）。nightly（e2e-nightly.yml）だけで実行し、PR の e2e では実行しない
 * （名前の `*.nightly.spec.ts`。platform/scripts/e2e-impact/nightly-only.ts）。ローカルは `npx playwright test e2e/a11y.nightly.spec.ts`。
 *
 * - 対象はサイドナビの全項目の画面（SCREENS。ナビとずれたら「ナビの全項目」のテストが失敗する）と、淡い色の面
 *   （選んだ行・状態の表示）が出る状態（STATES）。それぞれライトとダークで確かめる。API は mock-api の fixture。
 * - 対象は WCAG 2.x の A / AA（2.0・2.1・2.2。#6290。基準の決定は D-6302: AAA は目標にしない）。2.2 の tag で足される axe の規則は `target-size`（2.5.8。操作部品は 24px 以上か、
 *   中心から 24px の円がほかの操作部品と重ならない）。失敗にするのは impact が serious / critical の違反だけ。
 * - 違反は rule id・impact・件数・対象（selector）を失敗の文と添付（axe-violations.json）に出す。
 * - 既知の例外は KNOWN_EXCEPTIONS に rule id・画面・理由を書く（直すのに設計の判断が要るもの。別 Issue で直す）。
 * - 同じ SCREENS で、通知（Toast）の決まった置き場所が主操作と重ならないことも確かめる（#1728。ライトだけ、desktop と 375px）。
 */

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"];
const BLOCKING_IMPACTS = new Set(["serious", "critical"]);
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

/** 既知の例外（画面の path → 除く rule id）。空なら除かない。 */
const KNOWN_EXCEPTIONS: Record<string, readonly string[]> = {};

interface Screen {
  path: string;
  /** 画面を開く前に mock の状態を足す。 */
  setup?: (mockApi: MockApi, page: Page) => unknown;
  /** 読み込んだ後の確認・操作（淡い面が出ていることなど）。 */
  act?: (page: Page) => Promise<void>;
}

/** サイドナビの全項目（nav-config.ts の並び）。 */
const SCREENS: Screen[] = [
  { path: "/chat" },
  // RAG と NL2SQL の画面（Agent の中で開く。#7518・#7519）。
  { path: "/search", setup: seedRag, act: expectLoaded },
  { path: "/wiki-search", setup: seedRag, act: expectLoaded },
  { path: "/graph-search", setup: seedRag, act: expectLoaded },
  { path: "/personal-documents", setup: seedRag, act: expectLoaded },
  { path: "/query", setup: seedSql, act: expectLoaded },
  { path: "/direct-sql", setup: seedSql, act: expectLoaded },
  { path: "/sql-to-question", setup: seedSql, act: expectLoaded },
  { path: "/question-templates" },
  { path: "/runs" },
  { path: "/agents" },
  { path: "/skills" },
  { path: "/automations" },
  { path: "/evaluation" },
  { path: "/feedback" },
  { path: "/usage" },
  { path: "/settings/security/permissions" },
  // 安全チェックは 3 製品で共通の画面で、セキュリティ設定の権限管理の下（#5061・#5085）。
  { path: "/settings/guardrail" },
  { path: "/settings/security/users" },
  { path: "/settings/security/roles" },
  { path: "/settings/security/api-keys", setup: seedApiKeys },
  { path: "/settings/system-tables" },
  { path: "/settings/audit-logs" },
  { path: "/settings/trace-recording" },
  { path: "/settings/chat-attachments" },
  { path: "/settings/answer-notice" },
  { path: "/runtimes" },
  { path: "/settings/mcp-connections" },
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
const NON_NAV_SCREENS: Screen[] = [
  // 承認はナビに出さず、URL で開く（#5834）。
  { path: "/approvals" },
  { path: "/account", setup: seedApiKeys },
  { path: "/account?tab=password" },
  // 自動実行の詳細（一覧の行から開く。戻る操作・基本情報の「今すぐ実行」・業務 Agent と頻度の選択欄を持つ）。
  { path: "/automations?id=auto-a11y", setup: seedAutomation },
];

function seedSql(_mockApi: MockApi, page: Page) {
  return mockSql(page);
}

function seedRag(_mockApi: MockApi, page: Page) {
  return mockRag(page);
}

/** 応答の足りない fixture で、失敗の表示のまま検査しない。 */
async function expectLoaded(page: Page) {
  await expect(page.locator("#pr-main").getByRole("button", { name: "再試行" })).toHaveCount(0);
}

/** 前回の実行のある自動実行（詳細の基本情報に前回の状態と「今すぐ実行」が出る）。 */
function seedAutomation(mockApi: MockApi) {
  mockApi.state.automations.push({
    id: "auto-a11y",
    agent_id: "default",
    name: "合成の自動実行",
    goal: "合成の指示です。",
    enabled: true,
    schedule: { frequency: "daily", time: "09:00", weekdays: [0], minute: 0, timezone: "UTC" },
    run_as_user_uuid: "local",
    created_by_user_uuid: "local",
    next_run_at: MOCK_NOW,
    last_run_at: null,
    last_run_id: null,
    last_trigger: null,
    last_result: null,
    last_message: null,
    created_at: MOCK_NOW,
    updated_at: MOCK_NOW,
  });
}

/** 自分の API キー（有効なキーと期限切れのキー）。 */
function seedApiKeys(mockApi: MockApi) {
  const key = (id: string, name: string, overrides: Record<string, unknown> = {}) => ({
    id,
    name,
    token_prefix: `prak_${id}_E2Ex`,
    products: ["rag", "nl2sql", "agent"],
    resource_scopes: {},
    owner_user_uuid: "11111111-1111-1111-1111-111111111111",
    owner_display_name: "利用者 一郎",
    created_at: MOCK_NOW,
    expires_at: "2027-01-12T00:00:00Z",
    last_used_at: MOCK_NOW,
    expired: false,
    ...overrides,
  });
  mockApi.state.apiKeys.keys = [
    key("0123456789abcdef", "会社の PC の Claude Code"),
    key("fedcba9876543210", "検証用", { products: ["agent"], expires_at: "2026-09-01T00:00:00Z", expired: true }),
  ];
  mockApi.state.apiKeys.publicBaseUrl = "https://203.0.113.10";
}

function seedRun(mockApi: MockApi, id: string, status: string, approvals: Record<string, unknown>[] = []) {
  mockApi.state.runs.unshift({
    id,
    goal: `目標 ${id}`,
    agent_id: "default",
    runtime_id: "builtin",
    status,
    steps: [],
    events: [],
    approvals,
    artifacts: [],
    pending_tool_calls: [],
    metadata: {},
    created_at: MOCK_NOW,
    updated_at: MOCK_NOW,
  });
}

function approval(id: string, runId: string, status: string) {
  return {
    id,
    run_id: runId,
    step_id: `${id}-step`,
    tool_call: { name: `tool_${id}`, arguments: {} },
    status,
    reason: "",
    created_at: MOCK_NOW,
  };
}

/** 実行の状態の表示（success / danger / warning / neutral）と承認待ちを並べる。 */
function seedRuns(mockApi: MockApi) {
  seedRun(mockApi, "run-completed", "completed");
  seedRun(mockApi, "run-failed", "failed");
  seedRun(mockApi, "run-cancelled", "cancelled");
  seedRun(mockApi, "run-waiting", "waiting_approval", [approval("approval-1", "run-waiting", "pending")]);
}

/** 淡い色の面（選んだ行・状態の表示）が出る状態。 */
const STATES: (Screen & { name: string })[] = [
  {
    name: "実行の一覧の状態の表示と選んだ実行",
    path: "/runs?id=run-failed",
    setup: seedRuns,
    act: async (page) => {
      await expect(page.locator('[data-surface-tint="danger"]').first()).toBeAttached();
      await expect(page.locator("[data-surface-tint]:visible").first()).toBeVisible();
    },
  },
  {
    name: "承認待ちの一覧と選んだ承認",
    path: "/approvals?id=approval-1",
    setup: seedRuns,
    act: async (page) => {
      await expect(page.locator('[data-surface-tint="warning"]').first()).toBeAttached();
    },
  },
  {
    name: "業務 Agent の選んだ行",
    path: "/agents?id=default",
    act: async (page) => {
      await expect(page.locator("[data-surface-tint]").first()).toBeAttached();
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
async function openScreen(page: Page, mockApi: MockApi, screen: Screen, theme: Theme) {
  await useTheme(page, theme);
  await screen.setup?.(mockApi, page);
  await page.goto(screen.path);
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible({ timeout: 20_000 });
  if (theme === "dark") await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  else await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  // 読み込み中の Skeleton ではなく、読み込んだ後の画面を確かめる。
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await screen.act?.(page);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  expect(await measureHorizontalOverflow(page)).toBeLessThanOrEqual(1);
  const shell = await measureShellHiddenOverflow(page);
  expect(Math.max(shell.horizontal, shell.vertical)).toBeLessThanOrEqual(1);
}

async function openAndCheck(page: Page, mockApi: MockApi, testInfo: TestInfo, screen: Screen, theme: Theme) {
  await openScreen(page, mockApi, screen, theme);
  await expectNoSeriousViolations(page, testInfo, pathOf(screen));
}

test.describe("画面の a11y（axe）", { tag: "@a11y" }, () => {
  test.describe("画像確認", () => {
    test.use({ deviceScaleFactor: 2 });
    test.describe.configure({ retries: 0 });
    for (const { name, path } of visualCases) {
      for (const theme of THEMES) {
        test(`${name} ${theme}`, { tag: "@responsive" }, async ({ page, isMobile, mockApi }) => {
          await page.setViewportSize(visualViewport(isMobile));
          const screen = SCREENS.find((candidate) => pathOf(candidate) === path);
          if (!screen) throw new Error(`検査対象がありません: ${path}`);
          await openScreen(page, mockApi, screen, theme);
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
          await checkPageContract(page, name, "Agent", isMobile);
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
      test(`${pathOf(screen)}（${theme}）に WCAG 2.2 A / AA の serious / critical の違反が無い`, async ({ page, mockApi }, testInfo) => {
        await openAndCheck(page, mockApi, testInfo, screen, theme);
      });
    }
    for (const screen of NON_NAV_SCREENS) {
      test(`${screen.path}（${theme}）に WCAG 2.2 A / AA の serious / critical の違反が無い`, async ({ page, mockApi }, testInfo) => {
        await openAndCheck(page, mockApi, testInfo, screen, theme);
      });
    }
    for (const state of STATES) {
      test(`${state.name}（${theme}）に WCAG 2.2 A / AA の serious / critical の違反が無い`, async ({ page, mockApi }, testInfo) => {
        await openAndCheck(page, mockApi, testInfo, state, theme);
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
      await page.goto("/chat");
      const sidebar = await openSidebarNav(page);
      await expandSidebarSections(sidebar);
      const hrefs = await sidebar
        .locator("nav a[href]")
        .evaluateAll((links) =>
          links.map((link) => new URL((link as HTMLAnchorElement).href).pathname)
        );
      expect(hrefs).toEqual(SCREENS.map(pathOf));
    });

    // #1728: 通知（Toast）の決まった置き場所（desktop は画面の右下、375px は上端のバー）が、主操作（PageHeader の
    // ページの操作・FormActionBar・ObjectActionBar・チャットの入力欄と送信・ページの末尾の操作・表の行メニュー。#5354）と重ならない。
    // 通知は本文より上に重なるので、重なると操作が隠れる（WCAG 2.2 の 2.4.11 Focus Not Obscured の考え方）。
    // 通知を出してから末尾までスクロールして確かめ、通知が無いときはページの末尾に通知の分の余白が無いことも確かめる（#5388）。
    for (const screen of [...SCREENS, ...NON_NAV_SCREENS]) {
      test(`${screen.path} の主操作は通知の置き場所と重ならない`, { tag: "@responsive" }, async ({ page, mockApi }) => {
        await openScreen(page, mockApi, screen, "light");
        await checkFieldLayout(page);
        await expectMainActionsClearOfToast(page);
        if (screen.path === "/account?tab=password") await checkAccountTabs(page);
      });
    }
  });
});
