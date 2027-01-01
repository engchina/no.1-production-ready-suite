import type { Page } from "@playwright/test";

import { MOCK_NOW, expect, test, type MockApi } from "./fixtures/mock-api";
import { expectNoPageHorizontalOverflow } from "./fixtures/page-overflow";

// #7588: 開いている間にほかの人が保存した内容を、黙って上書きしない。入力は残し、最新を読み込んで保存し直せる。

type Row = Record<string, unknown>;

interface Target {
  name: string;
  /** 合成の対象を置き、画面の URL を返す。 */
  seed: (mockApi: MockApi) => string;
  /** 保存先の今の値（1 つの文章の欄）。 */
  read: (mockApi: MockApi) => unknown;
  write: (mockApi: MockApi, value: string) => void;
  field: (page: Page) => ReturnType<Page["getByRole"]>;
  errorTestId: string;
  values: { first: string; theirs: string; mine: string; again: string };
}

const TEXT = { first: "最初の内容", theirs: "先の人の内容", mine: "後の人の内容", again: "読み直した後の内容" };

/** state の配列の 1 件の、1 つの欄を読み書きする。 */
function rowField(list: (mockApi: MockApi) => Row[], idKey: string, id: string, key: string) {
  const find = (mockApi: MockApi) => list(mockApi).find((row) => row[idKey] === id)!;
  return {
    read: (mockApi: MockApi) => find(mockApi)[key],
    write: (mockApi: MockApi, value: string) => {
      find(mockApi)[key] = value;
    },
  };
}

const TARGETS: Target[] = [
  {
    name: "スキル",
    seed: (mockApi) => {
      mockApi.state.skills.push({
        id: "skill-7588",
        name: "スキル A",
        description: "合成の説明",
        instructions: TEXT.first,
        tags: [],
        enabled: true,
        source: "runtime",
        mcp_requirements: [],
        references: [],
      });
      return "/skills?id=skill-7588";
    },
    ...rowField((mockApi) => mockApi.state.skills, "id", "skill-7588", "instructions"),
    field: (page) => page.locator("#skill-instructions"),
    errorTestId: "skill-save-error",
    values: TEXT,
  },
  {
    name: "自動実行",
    seed: (mockApi) => {
      mockApi.state.automations.push({
        id: "auto-7588",
        agent_id: String(mockApi.state.agents[0].id),
        name: "自動実行 A",
        goal: TEXT.first,
        enabled: true,
        schedule: { frequency: "daily", time: "09:00", weekdays: [0], minute: 0, timezone: "Asia/Tokyo" },
        run_as_user_uuid: "local",
        created_by_user_uuid: "local",
        next_run_at: null,
        last_run_at: null,
        last_run_id: null,
        last_trigger: null,
        last_result: null,
        last_message: null,
        created_at: MOCK_NOW,
        updated_at: MOCK_NOW,
      });
      return "/automations?id=auto-7588";
    },
    ...rowField((mockApi) => mockApi.state.automations, "id", "auto-7588", "goal"),
    field: (page) => page.locator("#automation-goal"),
    errorTestId: "automation-save-error",
    values: TEXT,
  },
  {
    name: "評価セット",
    seed: (mockApi) => {
      mockApi.state.evaluationSets.push({
        id: "evset-7588",
        agent_id: String(mockApi.state.agents[0].id),
        name: "評価セット A",
        description: TEXT.first,
        cases: [
          {
            id: "case-1",
            question: "合成の質問",
            expected: "合成の期待",
            expected_tools: [],
            expected_tools_in_order: false,
            clarification_answers: [],
            source_run_id: null,
          },
        ],
        created_by_user_uuid: "local",
        created_at: MOCK_NOW,
        updated_at: MOCK_NOW,
      });
      return "/evaluation?id=evset-7588";
    },
    ...rowField((mockApi) => mockApi.state.evaluationSets, "id", "evset-7588", "description"),
    field: (page) => page.locator("#evaluation-set-description"),
    errorTestId: "evaluation-set-save-error",
    values: TEXT,
  },
  {
    name: "MCP 接続",
    seed: (mockApi) => {
      mockApi.state.mcpConnections.connections.push({
        server_id: "conn7588",
        label: TEXT.first,
        protocol: "mcp",
        base_url: "https://mcp-a.example.test/mcp",
        agent_card_url: null,
        auth_mode: "none",
        timeout_seconds: 30,
        source: "runtime",
        removable: true,
        configured: true,
        api_key_configured: false,
        oauth_configured: false,
        session_configured: false,
        service_token_configured: false,
        oci_signature_configured: false,
        trust_tool_annotations: false,
      });
      return "/settings/mcp-connections?id=conn7588";
    },
    ...rowField((mockApi) => mockApi.state.mcpConnections.connections, "server_id", "conn7588", "label"),
    field: (page) => page.locator("#mcp-server-label"),
    errorTestId: "mcp-server-save-error",
    values: TEXT,
  },
  {
    name: "サンドボックス",
    seed: (mockApi) => {
      Object.assign(mockApi.state.runtimeSandbox as Row, {
        enabled: true,
        region: "ap-osaka-1",
        project_ocid: "ocid1.generativeaiproject.oc1..first",
      });
      return "/runtimes";
    },
    read: (mockApi) => (mockApi.state.runtimeSandbox as Row).project_ocid,
    write: (mockApi, value) => {
      (mockApi.state.runtimeSandbox as Row).project_ocid = value;
    },
    field: (page) => page.locator("#sandbox-project"),
    errorTestId: "sandbox-save-error",
    values: {
      first: "ocid1.generativeaiproject.oc1..first",
      theirs: "ocid1.generativeaiproject.oc1..theirs",
      mine: "ocid1.generativeaiproject.oc1..mine",
      again: "ocid1.generativeaiproject.oc1..again",
    },
  },
];

const saveButton = (page: Page) => page.getByRole("button", { name: "保存", exact: true });
const refetch = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new Event("visibilitychange", { bubbles: true })));

async function reloadLatest(page: Page, errorTestId: string) {
  await page.getByTestId(errorTestId).getByRole("button", { name: "最新の内容を読み込む" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "破棄して読み込む" }).click();
  await expect(page.getByTestId(errorTestId)).toHaveCount(0);
}

for (const target of TARGETS) {
  test(`${target.name}: ほかの人が先に保存していたら、入力を残して知らせ、最新を読み込んで保存できる`, { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
    const { first, theirs, mine, again } = target.values;
    await page.goto(target.seed(mockApi));
    const field = target.field(page);
    await expect(field).toHaveValue(first);
    await field.fill(mine);
    target.write(mockApi, theirs);
    // 開いている間に取り直しても、入力も編集の版も進めない。
    await refetch(page);
    await saveButton(page).click();

    const banner = page.getByTestId(target.errorTestId);
    await expect(banner.getByRole("alert")).toContainText("ほかの操作で変更されています。最新の内容を読み込んでください。");
    await expect(banner).toBeInViewport();
    await expect(field).toHaveValue(mine);
    expect(target.read(mockApi)).toBe(theirs);
    await expectNoPageHorizontalOverflow(page);
    await page.screenshot({ path: testInfo.outputPath("edit-conflict.png") });

    await reloadLatest(page, target.errorTestId);
    await expect(field).toHaveValue(theirs);
    // 読み直した後は、続けて保存できる。
    for (const text of [again, mine]) {
      await field.fill(text);
      await saveButton(page).click();
      await expect.poll(() => target.read(mockApi)).toBe(text);
      await expect(field).toHaveValue(text);
    }
    await expect(banner).toHaveCount(0);
  });

  test(`${target.name}: 変更していない間は、ほかの人が保存した内容に従う`, async ({ page, mockApi }) => {
    const { first, theirs, mine } = target.values;
    await page.goto(target.seed(mockApi));
    const field = target.field(page);
    await expect(field).toHaveValue(first);
    target.write(mockApi, theirs);
    await refetch(page);
    await expect(field).toHaveValue(theirs);
    await field.fill(mine);
    await saveButton(page).click();
    await expect.poll(() => target.read(mockApi)).toBe(mine);
  });
}

test("ツール権限: 取り直しで入力を消さず、ほかの人が先に保存していたら知らせる", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  const policy = mockApi.state.toolPolicy as { default_mode: string; deny: string[] };
  policy.default_mode = "approval";
  await page.goto("/settings/tool-policy");
  const mode = page.getByRole("combobox", { name: "未指定ツールの既定動作" });
  const original = await mode.textContent();
  await mode.click();
  await page.getByRole("option").nth(1).click();
  const changed = await mode.textContent();
  expect(changed).not.toBe(original);
  policy.deny = ["synthetic__tool"];
  await refetch(page);
  await expect(mode).toHaveText(changed ?? "");
  await saveButton(page).click();

  const banner = page.getByTestId("tool-policy-save-error");
  await expect(banner.getByRole("alert")).toContainText("ほかの操作で変更されています。最新の内容を読み込んでください。");
  await expect(mode).toHaveText(changed ?? "");
  expect(policy).toMatchObject({ default_mode: "approval", deny: ["synthetic__tool"] });
  await expectNoPageHorizontalOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("edit-conflict.png") });

  await reloadLatest(page, "tool-policy-save-error");
  await expect(mode).toHaveText(original ?? "");
  await mode.click();
  await page.getByRole("option").nth(1).click();
  await saveButton(page).click();
  await expect.poll(() => policy.default_mode).toBe("deny");
  // 先の人の変更は残る。
  expect(policy.deny).toEqual(["synthetic__tool"]);
});

test("MCP 接続の名前を空にして保存できる（#7595）", async ({ page, mockApi }) => {
  const target = TARGETS.find((item) => item.name === "MCP 接続")!;
  await page.goto(target.seed(mockApi));
  const field = target.field(page);
  await expect(field).toHaveValue(target.values.first);
  await field.fill("");
  await saveButton(page).click();
  await expect.poll(() => target.read(mockApi)).toBeFalsy();
  await expect(field).toHaveValue("");
});

test("MCP 接続の OAuth の欄は保存の後も残り、資格情報入りの Token URL は欄で断る", async ({ page, mockApi }) => {
  const target = TARGETS.find((item) => item.name === "MCP 接続")!;
  const url = target.seed(mockApi);
  Object.assign(mockApi.state.mcpConnections.connections.at(-1)!, { auth_mode: "oauth_client_credentials" });
  await page.goto(url);
  const tokenUrl = page.locator("#mcp-server-oauth-token");
  await tokenUrl.fill("https://user:pass@auth.example.test/token");
  await page.locator("#mcp-server-oauth-client").fill("client-a");
  await saveButton(page).click();
  await expect(page.getByText("OAuth Token URL にユーザー名・パスワードや資格情報のパラメータを含めないでください。")).toBeVisible();
  await expect(tokenUrl).toBeFocused();

  await tokenUrl.fill("https://auth.example.test/token");
  await saveButton(page).click();
  await expect(page.getByText("外部接続を保存しました")).toBeVisible();
  await expect(tokenUrl).toHaveValue("https://auth.example.test/token");
  await expect(page.locator("#mcp-server-oauth-client")).toHaveValue("client-a");
});

for (const [place, url] of [["実行の詳細", "/runs?id=run-review-conflict"], ["フィードバック", "/feedback?feedback=run-review-conflict"]]) test(`管理者の評価（${place}）: 理由の欄を開いている間にほかの管理者が評価していたら、上書きせずに知らせる`, { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  const review = (comment: string) => ({ rating: "not_helpful", reason: "incorrect", comment, user_uuid: "u-3", updated_at: MOCK_NOW, etag: encodeURIComponent(comment) });
  const run: Row = {
    id: "run-review-conflict",
    goal: "合成の質問",
    agent_id: "default",
    runtime_id: "builtin",
    status: "completed",
    steps: [],
    events: [],
    approvals: [],
    artifacts: [{ id: "answer-1", name: "回答", kind: "answer", content: { text: "合成の回答です。" }, created_at: MOCK_NOW }],
    pending_tool_calls: [],
    metadata: {},
    created_by_user_uuid: "u-2",
    admin_review: review("最初の評価"),
    created_at: MOCK_NOW,
    updated_at: MOCK_NOW,
  };
  mockApi.state.runs.push(run);
  const saved = () => (run.admin_review as Row).comment;
  // 他人の回答を評価できる Agent 管理者でも、Run の詳細の API は読めないことがある。
  if (url.startsWith("/feedback")) {
    await page.route("**/api/runs/run-review-conflict", (route) => route.fulfill({ status: 404, json: { data: null, error_messages: ["実行が見つかりません。"], warning_messages: [] } }));
  }
  await page.goto(url);
  const controls = page.getByTestId("admin-review-run-review-conflict");
  const comment = controls.getByLabel("コメント");
  const save = controls.getByRole("button", { name: "フィードバックを保存" });
  await controls.getByRole("button", { name: "解決しなかった" }).click();
  await expect(comment).toHaveValue("最初の評価");
  await comment.fill("後の人の評価");
  run.admin_review = review("先の人の評価");
  await refetch(page);
  await save.click();

  const banner = page.getByTestId("admin-review-run-review-conflict-save-error");
  await expect(banner.getByRole("alert")).toContainText("ほかの操作で変更されています。最新の内容を読み込んでください。");
  await expect(comment).toHaveValue("後の人の評価");
  expect(saved()).toBe("先の人の評価");
  await expectNoPageHorizontalOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("edit-conflict.png") });

  await reloadLatest(page, "admin-review-run-review-conflict-save-error");
  await expect(comment).toHaveCount(0);
  // 読み直した後は、続けて保存できる。
  for (const [before, after] of [["先の人の評価", "読み直した後の評価"], ["読み直した後の評価", "続けて直した評価"]]) {
    await controls.getByRole("button", { name: "解決しなかった" }).click();
    await expect(comment).toHaveValue(before);
    await comment.fill(after);
    await save.click();
    await expect.poll(saved).toBe(after);
    await expect(comment).toHaveCount(0);
  }
  await expect(banner).toHaveCount(0);
});
