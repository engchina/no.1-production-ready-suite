import { dbUser } from "./fixtures/auth";
import { MOCK_NOW, SANDBOX_STATUS_READY, expect, test, type MockApi } from "./fixtures/mock-api";
import { expectNoPageHorizontalOverflow } from "./fixtures/page-overflow";

// Sandbox（#5128・#5131。D-5128）。設定は「実行環境」の 3 枚目のカードに置き、オフの間は状態と設定の欄を隠す
// （入力した値は消さない）。変えられるのは管理者だけ。承認する人には、コマンドを改行のまま見せる。

const PROJECT = "ocid1.generativeaiproject.oc1..example";
const COMMAND = "python3 - <<'PY'\nprint(1 + 1)\nPY";

function sandboxOn(status: Record<string, unknown> = {}) {
  return {
    enabled: true,
    project_ocid: PROJECT,
    region: "us-chicago-1",
    regions: ["ap-osaka-1", "us-chicago-1"],
    status: { ...SANDBOX_STATUS_READY, ...status },
  };
}

test("オフの間は設定の欄を隠し、オンにして保存すると状態を出す", { tag: "@responsive" }, async ({ page, mockApi }) => {
  await page.goto("/runtimes");
  const card = page.getByTestId("sandbox-card");
  await expect(card).toContainText("オフ");
  await expect(card.getByLabel("Project OCID")).toHaveCount(0);
  await expect(card.getByTestId("sandbox-status")).toHaveCount(0);
  await expect(card.getByTestId("sandbox-save")).toBeDisabled();

  await card.getByRole("switch", { name: "Sandbox を使う" }).click();
  await card.getByTestId("sandbox-save").click();
  await expect(card).toContainText("で始まる値を入力してください。");
  await expect(card.getByLabel("Project OCID")).toBeFocused();
  expect(mockApi.requests.some((request) => request.method === "PUT")).toBe(false);

  await card.getByLabel("Project OCID").fill(PROJECT);
  await card.getByLabel("リージョン").click();
  await page.getByRole("option", { name: "us-chicago-1" }).click();
  await card.getByTestId("sandbox-save").click();
  await expect(card.getByTestId("sandbox-status")).toContainText("すべて拒否");
  await expect(card.getByText("使えます", { exact: true })).toBeVisible();
  await expectNoPageHorizontalOverflow(page);

  // オフにして保存すると欄を隠し、もう一度オンにすると入力した値が残っている。
  await card.getByRole("switch", { name: "Sandbox を使う" }).click();
  await expect(card.getByLabel("Project OCID")).toHaveCount(0);
  await card.getByTestId("sandbox-save").click();
  await expect(card.getByText("オフ", { exact: true })).toBeVisible();
  await card.getByRole("switch", { name: "Sandbox を使う" }).click();
  await expect(card.getByLabel("Project OCID")).toHaveValue(PROJECT);
});

test("外部通信がすべて許可の Project は、使えるまま注意を出す", async ({ page, mockApi }) => {
  mockApi.state.runtimeSandbox = sandboxOn({ network_mode: "ALLOW_ALL" });
  await page.goto("/runtimes");
  const card = page.getByTestId("sandbox-card");
  await expect(card).toContainText("使えます（注意あり）");
  await expect(card).toContainText("データを外部へ送れます");
  await expect(card).toContainText("OCI の API を呼ばれるおそれ");
});

test("Project で無効なら、使えないことと直し方を出す", async ({ page, mockApi }) => {
  mockApi.state.runtimeSandbox = sandboxOn({
    usable: false,
    reason: "disabled",
    project_enabled: false,
    network_mode: null,
    accessible: null,
  });
  await page.goto("/runtimes");
  const card = page.getByTestId("sandbox-card");
  await expect(card).toContainText("使えません");
  await expect(card).toContainText("OCI コンソールで有効にしてください");
});

test("管理者でない利用者には状態だけを出す", async ({ page, mockApi }) => {
  mockApi.setCurrentUser(dbUser({ permissions: ["menu.runtimes"] }));
  mockApi.state.runtimeSandbox = { ...sandboxOn(), project_ocid: null, region: null, regions: [] };
  await page.goto("/runtimes");
  const card = page.getByTestId("sandbox-card");
  await expect(card.getByTestId("sandbox-status")).toBeVisible();
  await expect(card.getByRole("switch")).toHaveCount(0);
  await expect(card.getByTestId("sandbox-save")).toHaveCount(0);
  await expect(card.getByLabel("Project OCID")).toHaveCount(0);
});

function seedApproval(mockApi: MockApi) {
  const toolCall = {
    name: "sandbox_run",
    arguments: {
      command: COMMAND,
      timeout_seconds: 30,
      input_files: [{ attachment_id: "att-1", file_name: "合成の売上.xlsx" }],
      registered_files: [{ document_id: "doc-1", file_name: "合成の目標.csv" }],
      output_files: ["集計.csv"],
    },
    registered_file_notes: { "doc-1": "ナレッジベース A" },
  };
  mockApi.state.runs.push({
    id: "run-sandbox",
    goal: "合計を計算して",
    agent_id: "default",
    runtime_id: "builtin",
    status: "waiting_approval",
    approvals: [
      {
        id: "approval-sandbox",
        run_id: "run-sandbox",
        step_id: "step-sandbox",
        status: "pending",
        tool_call: toolCall,
        reason: "承認が必要です。",
        created_at: MOCK_NOW,
        decided_by: null,
        decided_at: null,
      },
    ],
    steps: [
      {
        id: "step-sandbox",
        run_id: "run-sandbox",
        kind: "tool",
        status: "waiting_approval",
        tool_call: toolCall,
        approval_id: "approval-sandbox",
      },
    ],
    events: [],
    artifacts: [],
    metadata: {},
    pending_tool_calls: [],
    created_by_user_uuid: "local",
    thread_id: `thread_${"d".repeat(32)}`,
    created_at: MOCK_NOW,
    updated_at: MOCK_NOW,
  });
}

for (const [name, path, bar] of [
  ["実行の詳細", "/runs?id=run-sandbox", "run-object-actions"],
  ["承認の画面", "/approvals?id=approval-sandbox", "approval-object-actions"],
] as const) {
  test(`${name}: 承認の確認の中で、コマンドを読んでから判断できる`, { tag: "@responsive" }, async ({ page, mockApi }) => {
    seedApproval(mockApi);
    await page.goto(path);
    await expect(page.getByRole("region", { name: "実行するコマンド" })).toHaveText(COMMAND, { useInnerText: true });
    const actions = page.getByTestId(bar);
    await expect(actions).toBeVisible();
    const direct = actions.getByRole("button", { name: "承認", exact: true });
    if (await direct.count()) await direct.click();
    else {
      await actions.getByRole("button", { name: /その他の操作/ }).click();
      await page.getByRole("menuitem", { name: "承認", exact: true }).click();
    }
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByRole("region", { name: "実行するコマンド" })).toHaveText(COMMAND, { useInnerText: true });
    await expect(dialog.getByText("全 3 行")).toBeVisible();
    await expect(dialog.getByRole("list", { name: "渡すファイル" })).toHaveText("合成の売上.xlsx");
    await expect(dialog.getByRole("list", { name: "渡す登録済みの資料" })).toHaveText("合成の目標.csv（ナレッジベース A）");
    await expect(dialog.getByRole("list", { name: "受け取るファイル" })).toHaveText("集計.csv");
    await dialog.getByRole("button", { name: "承認", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect
      .poll(() => mockApi.requests.some((item) => item.method === "POST" && item.path.includes("approval-sandbox/decision")))
      .toBe(true);
  });
}

test("実行履歴の一覧: 行の操作から承認するときも、確認の中にコマンドを出す", async ({ page, mockApi }) => {
  seedApproval(mockApi);
  await page.goto("/runs");
  const row = page.getByRole("row").filter({ hasText: "合計を計算して" });
  const trigger = row.getByRole("button", { name: /操作/ }).last();
  await trigger.click();
  await page.getByRole("menuitem", { name: "承認", exact: true }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByRole("region", { name: "実行するコマンド" })).toHaveText(COMMAND, { useInnerText: true });
  // 開いた直後の Escape は、ダイアログがフォーカスを受け取る前だと届かない。
  await expect(dialog.locator(":focus")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test("承認の画面とチャットに、コマンドを改行のまま出す", { tag: "@responsive" }, async ({ page, mockApi }) => {
  seedApproval(mockApi);
  await page.goto("/approvals?id=approval-sandbox");
  const command = page.getByRole("region", { name: "実行するコマンド" });
  await expect(command).toHaveText(COMMAND, { useInnerText: true });
  await expect(page.getByText("全 3 行")).toBeVisible();
  await expect(page.getByText("時間の上限: 30 秒")).toBeVisible();
  await expectNoPageHorizontalOverflow(page);

  await page.goto("/chat");
  await page.getByTestId("chat-history-toggle").click();
  await page.getByRole("button", { name: /^合計を計算して/ }).or(page.getByRole("dialog").getByText("合計を計算して")).first().click();
  await expect(page.getByRole("region", { name: "実行するコマンド" })).toHaveText(COMMAND, { useInnerText: true });
  await expect(page.getByRole("list", { name: "渡すファイル" })).toHaveText("合成の売上.xlsx");
  await expect(page.getByRole("list", { name: "渡す登録済みの資料" })).toHaveText("合成の目標.csv（ナレッジベース A）");
  await expect(page.getByRole("list", { name: "受け取るファイル" })).toHaveText("集計.csv");
  await expectNoPageHorizontalOverflow(page);
});
