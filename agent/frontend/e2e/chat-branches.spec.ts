import { MockChatBranches, type BranchTurn } from "../../../platform/packages/ui/e2e/chat-branch-scenario";
import { checkChatHistorySearch, historySearchField, mockChatHistorySearch } from "../../../platform/packages/ui/e2e/chat-history-search-scenario";
import { hasChatMenu, openChatSettings } from "../../../platform/packages/ui/e2e/chat-narrow-scenario";
import { chooseChatModel, mockChatModels } from "../../../platform/packages/ui/e2e/chat-model-scenario";
import { answerDownloadPlacement, downloadChat, downloadConversation, mockChatDownloads } from "../../../platform/packages/ui/e2e/chat-download-scenario";
import { mockChatSharing, openReceivedChat, searchOnlyOwnChats, shareAndRevokeChat } from "../../../platform/packages/ui/e2e/chat-sharing-scenario";
import { mockQuestionTemplates, replaceWithQuestionTemplate } from "../../../platform/packages/ui/e2e/question-templates-scenario";
import type { Page } from "@playwright/test";

import { dbUser } from "./fixtures/auth";
import { MOCK_NOW, expect, test, type MockApi } from "./fixtures/mock-api";
import { expectNoPageHorizontalOverflow } from "./fixtures/page-overflow";

/** 過去の質問の編集とやり直し（会話の分岐。3 製品共通の部品。#7236）。desktop と mobile-375 で実行する。 */
const THREAD_ID = `thread_${"d".repeat(32)}`;
const OTHER_THREAD_ID = `thread_${"e".repeat(32)}`;
const envelope = (data: unknown) => ({ data, error_messages: [], warning_messages: [] });

async function setup(
  page: Page,
  mockApi: MockApi,
  { owned = true, last = {} }: { owned?: boolean; last?: Record<string, unknown> } = {}
) {
  const server = new MockChatBranches(["1 つ目の質問", "2 つ目の質問", "3 つ目の質問"]);
  const calls = { reads: [] as (string | null)[], selects: [] as string[], sends: [] as Record<string, unknown>[] };
  const run = (turn: BranchTurn) => ({
    id: turn.id,
    goal: turn.question,
    agent_id: "default",
    runtime_id: "builtin",
    status: "completed",
    steps: [],
    events: [],
    approvals: [],
    artifacts: [{ id: `${turn.id}-answer`, kind: "answer", name: "回答", content: { text: `「${turn.question}」の回答` } }],
    pending_tool_calls: [],
    metadata: { chat_model_id: turn.id === "q-1" ? "model-b" : null },
    created_by_user_uuid: "local",
    thread_id: THREAD_ID,
    created_at: MOCK_NOW,
    updated_at: MOCK_NOW,
    ...(turn.id === server.turns.at(-1)?.id ? last : {}),
  });
  // 会話の履歴に出す分（会話の内容は下の route が返す）。
  mockApi.state.runs.push(run(server.turns[0]), {
    ...run({ id: "other-1", parentId: null, question: "別の会話の質問" }),
    thread_id: OTHER_THREAD_ID,
  });
  const thread = (id?: string) => {
    const path = server.path(id);
    const links = path.flatMap((turn) => {
      const [previous_run_id, next_run_id] = server.neighbours(turn.id);
      return previous_run_id || next_run_id ? [[turn.id, { previous_run_id, next_run_id }]] : [];
    });
    return envelope({
      thread_id: THREAD_ID,
      agent_id: "default",
      title: server.turns[0].question,
      runs: path.map(run),
      owned,
      excluded_documents: [],
      branches: Object.fromEntries(links),
    });
  };
  await mockChatModels(page);
  await page.route(`**/api/threads/${THREAD_ID}**`, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/branch")) {
      const { run_id: id } = route.request().postDataJSON() as { run_id: string };
      calls.selects.push(id);
      server.select(id);
      return route.fulfill({ json: thread() });
    }
    const id = url.searchParams.get("run_id");
    calls.reads.push(id);
    return route.fulfill({ json: thread(id ?? undefined) });
  });
  await page.route("**/api/runs", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    calls.sends.push(body);
    return route.fulfill({ json: envelope(run(server.add(String(body.goal), String(body.parent_run_id)))) });
  });
  return { server, calls, open: () => page.goto(`/chat?agent_id=default&thread_id=${THREAD_ID}`) };
}

const composer = (page: Page) => page.getByRole("textbox", { name: "質問", exact: true });
const turns = (page: Page) => page.locator('[data-testid^="chat-turn-"]');
const edit = (page: Page, index: number) =>
  turns(page).nth(index).getByRole("button", { name: "編集してやり直す" });

async function send(page: Page, question: string) {
  await composer(page).fill(question);
  await page.getByRole("button", { name: "送信", exact: true }).click();
}

test("1 つ目の質問をやり直しても元のやり取りが残り、最後に使った分岐を開き直す", { tag: "@responsive" }, async ({ page, mockApi }) => {
  const { calls, open } = await setup(page, mockApi);
  await open();
  await expect(turns(page)).toHaveCount(3);
  await composer(page).fill("書きかけの質問");
  await edit(page, 0).click();
  // 質問とモデルが入力欄に戻る。
  await expect(composer(page)).toHaveValue("1 つ目の質問");
  await expect(composer(page)).toBeFocused();
  await openChatSettings(page);
  await expect(page.getByTestId("chat-model-row").getByRole("combobox")).toContainText("モデル B");
  await expect(page.getByTestId("chat-question-edit")).toBeVisible();
  await expectNoPageHorizontalOverflow(page);
  await send(page, "言い換えた質問");
  await expect(turns(page)).toHaveCount(1);
  await expect(turns(page)).toContainText("言い換えた質問");
  expect(calls.sends[0]).toMatchObject({ parent_run_id: "root", model_id: "model-b" });
  // 編集の前に書いていた質問は戻る。
  await expect(composer(page)).toHaveValue("書きかけの質問");
  await expect(page.getByTestId("chat-question-edit")).toHaveCount(0);

  await page.reload();
  await expect(turns(page)).toHaveCount(1);
  await expect(turns(page)).toContainText("言い換えた質問");
  const switcher = page.getByRole("group", { name: "やり直した質問の切り替え" });
  await expect(switcher).toHaveText("");
  await expect(switcher.getByRole("button", { name: "次の質問を表示" })).toBeDisabled();
  await switcher.getByRole("button", { name: "前の質問を表示" }).click();
  await expect(turns(page)).toHaveCount(3);
  await expect(switcher.getByRole("button", { name: "次の質問を表示" })).toBeFocused();
  expect(calls.selects).toEqual(["q-1"]);

  // 元の分岐の続きは、その分岐の末端に付く。
  await send(page, "続きの質問");
  await expect(turns(page)).toHaveCount(4);
  expect(calls.sends[1]).toMatchObject({ parent_run_id: "q-3" });
  await page.reload();
  await expect(turns(page)).toHaveCount(4);
});

test("編集をやめると、入力欄とモデルを編集の前に戻す", async ({ page, mockApi }) => {
  const { calls, open } = await setup(page, mockApi);
  await open();
  await chooseChatModel(page, "モデル A");
  await composer(page).fill("書きかけの質問");
  await edit(page, 0).click();
  await expect(composer(page)).toHaveValue("1 つ目の質問");
  await page.getByRole("button", { name: "編集をやめる" }).click();
  await expect(composer(page)).toHaveValue("書きかけの質問");
  await openChatSettings(page);
  await expect(page.getByTestId("chat-model-row").getByRole("combobox")).toContainText("モデル A");
  await page.getByRole("button", { name: "送信", exact: true }).click();
  await expect(turns(page)).toHaveCount(4);
  expect(calls.sends[0]).toMatchObject({ parent_run_id: "q-3" });
});

test("別のタブで分岐を変えても、出している分岐のまま続ける", async ({ page, mockApi }) => {
  const { server, calls, open } = await setup(page, mockApi);
  await open();
  await expect(turns(page)).toHaveCount(3);
  server.add("別のタブのやり直し", "root");
  await send(page, "続きの質問");
  await expect(turns(page)).toHaveCount(4);
  expect(calls.sends[0]).toMatchObject({ parent_run_id: "q-3" });
  await expect.poll(() => calls.reads.at(-1)).toBe("q-5");
  await expect(turns(page).last()).toContainText("続きの質問");
});

test("回答の作成中でも、別の分岐へ切り替えられる", async ({ page, mockApi }) => {
  const { server, open } = await setup(page, mockApi, { last: { status: "running", artifacts: [] } });
  server.add("やり直した質問", "root");
  await open();
  await expect(turns(page)).toHaveCount(1);
  // 作成中は編集を始められない。
  await expect(edit(page, 0)).toBeDisabled();
  await page.getByRole("button", { name: "前の質問を表示" }).click();
  await expect(turns(page)).toHaveCount(3);
  await expect(page.getByRole("button", { name: "送信", exact: true })).toBeVisible();
  // 作成中の取り直しで、前の分岐に戻らない。
  await page.waitForTimeout(2_000);
  await expect(turns(page)).toHaveCount(3);
});

test("送れなかったやり直しは、同じ所から再送信する", async ({ page, mockApi }) => {
  const { calls, open } = await setup(page, mockApi);
  let fail = true;
  await page.route("**/api/runs", (route) =>
    fail && route.request().method() === "POST"
      ? route.fulfill({ status: 503, json: { data: null, error_messages: ["送れませんでした。"], warning_messages: [] } })
      : route.fallback()
  );
  await open();
  await edit(page, 1).click();
  await send(page, "言い換えた質問");
  await expect(turns(page)).toHaveCount(1);
  fail = false;
  await page.getByRole("button", { name: "再送信" }).click();
  await expect(turns(page)).toHaveCount(2);
  expect(calls.sends[0]).toMatchObject({ goal: "言い換えた質問", parent_run_id: "q-1" });
});

test("編集中は、送れなかった質問を再送信できない", async ({ page, mockApi }) => {
  const { open } = await setup(page, mockApi);
  await page.route("**/api/runs", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({ status: 503, json: { data: null, error_messages: ["送れませんでした。"], warning_messages: [] } })
      : route.fallback()
  );
  await open();
  await send(page, "続きの質問");
  const resend = page.getByRole("button", { name: "再送信" });
  await expect(resend).toBeEnabled();
  await edit(page, 0).click();
  await expect(resend).toBeDisabled();
  await page.getByRole("button", { name: "編集をやめる" }).click();
  await expect(resend).toBeEnabled();
});

test("分岐の切り替えが終わるまで、確認の取り消しも送らない", async ({ page, mockApi }) => {
  const support = {
    id: "support",
    kind: "support_task",
    name: "支援タスクの状態",
    created_at: MOCK_NOW,
    content: {
      goal: "やり直した質問",
      pending_clarifications: [
        { kind: "nl2sql", connection: "nl2sql", condition_id: "period", label: "期間", question: "どの列で絞りますか？", options: ["A", "B"] },
      ],
    },
  };
  const { server, calls, open } = await setup(page, mockApi, { last: { artifacts: [support] } });
  server.add("やり直した質問", "root");
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(`**/api/threads/${THREAD_ID}/branch`, async (route) => {
    await held;
    await route.fallback();
  });
  await open();
  const cancel = page.getByRole("button", { name: "データベースの検索は不要" });
  await expect(cancel).toBeEnabled();
  // 編集中は、入力欄のモデルが編集する質問のものなので送らない。
  await edit(page, 0).click();
  await expect(cancel).toBeDisabled();
  await page.getByRole("button", { name: "編集をやめる" }).click();
  await expect(cancel).toBeEnabled();
  await page.getByRole("button", { name: "前の質問を表示" }).click();
  await expect(cancel).toBeDisabled();
  release();
  await expect(turns(page)).toHaveCount(3);
  expect(calls.sends).toEqual([]);
});

test("他の利用者の会話は編集できず、切り替えても会話の分岐を変えない", async ({ page, mockApi }) => {
  const { server, calls, open } = await setup(page, mockApi, { owned: false });
  server.add("やり直した質問", "root");
  await open();
  await expect(turns(page)).toHaveCount(1);
  await expect(edit(page, 0)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^ダウンロード/ })).toHaveCount(0);
  await page.getByRole("button", { name: "前の質問を表示" }).click();
  await expect(turns(page)).toHaveCount(3);
  expect(calls.selects).toEqual([]);
  expect(calls.reads.at(-1)).toBe("q-1");
});

test("実行の詳細から、その実行の分岐を開く", async ({ page, mockApi }) => {
  const { server, calls } = await setup(page, mockApi);
  server.add("やり直した質問", "root");
  await page.goto(`/chat?agent_id=default&thread_id=${THREAD_ID}&run_id=q-2`);
  await expect(turns(page)).toHaveCount(3);
  expect(calls.selects).toEqual([]);
  await expect(page).toHaveURL(/\/chat$/);
});

test("手順の一覧と承認は、その質問の分岐にだけ出る", { tag: "@responsive" }, async ({ page, mockApi }) => {
  const files = { document_id: "doc-1", file_name: "合成の目標.csv" };
  const { server, open } = await setup(page, mockApi, {
    last: {
      status: "waiting_approval",
      steps: [
        {
          id: "steps-1", run_id: "q-4", kind: "tool", status: "completed", started_at: MOCK_NOW, completed_at: MOCK_NOW,
          tool_call: { name: "task_steps_write", arguments: { steps: ["合成の手順 1", "合成の手順 2"] } },
          tool_result: { name: "task_steps_write", success: true, output: { shown: 2 } },
        },
      ],
      approvals: [
        {
          id: "approval-1", run_id: "q-4", step_id: "step-2", status: "pending", reason: "承認が必要です。", created_at: MOCK_NOW,
          tool_call: { name: "sandbox_run", arguments: { command: "echo synthetic", registered_files: [files] } },
        },
      ],
    },
  });
  server.add("やり直した質問", "root");
  await open();
  await expect(turns(page)).toHaveCount(1);
  const approve = page.getByRole("button", { name: "承認して実行" });
  await expect(page.getByTestId("task-steps")).toContainText("合成の手順 2");
  await expect(turns(page)).toContainText(files.file_name);
  await expect(approve).toBeVisible();
  await page.getByRole("button", { name: "前の質問を表示" }).click();
  await expect(turns(page)).toHaveCount(3);
  await expect(page.getByTestId("task-steps")).toHaveCount(0);
  await expect(approve).toHaveCount(0);
  await page.getByRole("button", { name: "次の質問を表示" }).click();
  await expect(approve).toBeVisible();
  await expect(page.getByTestId("task-steps")).toBeVisible();
  await expectNoPageHorizontalOverflow(page);
});

test("編集中に入れた質問テンプレートは、編集した質問として送る", async ({ page, mockApi }) => {
  await mockQuestionTemplates(page);
  const { calls, open } = await setup(page, mockApi);
  await open();
  await edit(page, 0).click();
  const body = await replaceWithQuestionTemplate(page, expect);
  await page.getByRole("button", { name: "送信", exact: true }).click();
  await expect.poll(() => calls.sends).toHaveLength(1);
  expect(calls.sends[0]).toMatchObject({ goal: body, parent_run_id: "root", model_id: "model-b" });
  await expect(turns(page)).toHaveCount(1);
});

test("編集中にリンクで別の会話を開くと、書きかけの質問に戻る", { tag: "@responsive" }, async ({ page, mockApi }) => {
  const { open } = await setup(page, mockApi);
  await open();
  await expect(turns(page)).toHaveCount(3);
  await composer(page).fill("書きかけの質問");
  await edit(page, 0).click();
  await expect(composer(page)).toHaveValue("1 つ目の質問");
  await page.goto(`/chat?agent_id=default&thread_id=${OTHER_THREAD_ID}&run_id=other-1`);
  await expect(turns(page)).toContainText("別の会話の質問");
  await expect(composer(page)).toHaveValue("書きかけの質問");
  await expect(page.getByTestId("chat-question-edit")).toHaveCount(0);
});

test("リンクで開いた分岐は、履歴から開き直すと最後に使った分岐に戻る", { tag: "@responsive" }, async ({ page, mockApi }) => {
  const { server } = await setup(page, mockApi);
  server.add("やり直した質問", "root");
  await page.goto(`/chat?agent_id=default&thread_id=${THREAD_ID}&run_id=q-2`);
  await expect(turns(page)).toHaveCount(3);
  const reopen = async (title: RegExp) => {
    const toggle = page.getByTestId("chat-history-toggle");
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    await page.getByTestId("chat-history").getByRole("button", { name: title }).click();
  };
  await reopen(/^別の会話の質問/);
  await expect(turns(page)).toContainText("別の会話の質問");
  await reopen(/^1 つ目の質問/);
  await expect(turns(page)).toHaveCount(1);
  await expect(turns(page)).toContainText("やり直した質問");
});

test("会話の履歴を検索し、別の分岐にある一致を開く（#7301）", { tag: "@responsive" }, async ({ page, mockApi }) => {
  const { server, calls, open } = await setup(page, mockApi);
  mockApi.state.chatHistoryDays = 90;
  const summary = { thread_id: THREAD_ID, agent_id: "default", title: "1 つ目の質問", run_count: 3, last_status: "completed", created_at: MOCK_NOW, updated_at: MOCK_NOW, owned: true };
  const other = { ...summary, thread_id: OTHER_THREAD_ID, title: "別の会話の質問", run_count: 1 };
  // 最後に使った分岐には「3 つ目の質問」が無い。
  server.add("言い換えた質問", "root");
  const excerpt = "3 つ目の質問の説明です";
  const searches = await mockChatHistorySearch(
    page,
    "/api/threads",
    {
      "3 つ目": [
        { item: summary, excerpt, excerptRanges: [[0, 4]], itemId: "q-3" },
        { item: other, titleRanges: [[0, 2]] },
      ],
      "3": [{ item: other, excerpt: "遅れて届いた結果です", excerptRanges: [[0, 1]] }],
    },
    { "3": 1_500 },
  );
  await open();
  await expect(turns(page)).toHaveCount(1);
  const toggle = page.getByTestId("chat-history-toggle");
  await toggle.click();
  const history = page.getByTestId("chat-history");
  await checkChatHistorySearch(expect, history, { query: "3 つ目", slowQuery: "3", slowMs: 1_500, excerpt, listTitle: "1 つ目の質問" });
  // 語は URL に書かない（本文で送る）。
  expect(decodeURIComponent(page.url() + searches.map((call) => call.url).join())).not.toContain(searches.at(-1)?.query);
  expect(searches.some((call) => call.query === "一致しない語")).toBe(true);

  // 開いている会話でも、一致した質問の分岐に替える。最後に使った分岐は変えない。
  await history.getByRole("listitem").filter({ hasText: excerpt }).getByRole("button").first().click();
  await expect(turns(page)).toHaveCount(3);
  await expect(turns(page).last()).toContainText("3 つ目の質問");
  expect(calls.selects).toEqual([]);

  // 別の会話から開いても同じ。検索は会話を選んでも残る。
  if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
  await expect(historySearchField(history)).toHaveValue("3 つ目");
  await history.getByRole("listitem").nth(1).getByRole("button").first().click();
  await expect(turns(page)).toHaveCount(1);
  await expect(turns(page)).toContainText("別の会話の質問");
  if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
  await history.getByRole("listitem").filter({ hasText: excerpt }).getByRole("button").first().click();
  await expect(turns(page)).toHaveCount(3);
  expect(calls.selects).toEqual([]);

  // 「新しい会話」は普通の一覧に戻す。
  await page.getByRole("button", { name: "新しい会話", exact: true }).first().click();
  if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
  await expect(historySearchField(history)).toHaveValue("");
});

test("名前を変えた期間の外の会話を検索から開くと、見出しに会話名を出す（#7301）", { tag: "@responsive" }, async ({ page, mockApi }) => {
  const { open } = await setup(page, mockApi);
  const old = mockApi.state.runs.find((run) => run.thread_id === OTHER_THREAD_ID)!;
  old.metadata = { thread_title: "変えた会話名" };
  // 期間の外の会話は、一覧に出ない。
  await page.route((url) => url.pathname === "/api/threads", (route) =>
    route.fulfill({ json: envelope({ items: [], total: 0, limit: 100, offset: 0, has_next: false, history_days: 90 }) }),
  );
  const item = { thread_id: OTHER_THREAD_ID, agent_id: "default", title: "変えた会話名", run_count: 1, last_status: "completed", created_at: MOCK_NOW, updated_at: MOCK_NOW, owned: true };
  await mockChatHistorySearch(page, "/api/threads", { 会話: [{ item, titleRanges: [[3, 5]] }] });
  await open();
  const title = page.getByTestId("chat-conversation-title");
  await expect(title).toHaveText("1 つ目の質問");
  const toggle = page.getByTestId("chat-history-toggle");
  await toggle.click();
  const history = page.getByTestId("chat-history");
  await historySearchField(history).fill("会話");
  await history.getByRole("listitem").getByRole("button").first().click();
  await expect(turns(page)).toContainText("別の会話の質問");
  await expect(title).toHaveText("変えた会話名");

  // 開いたまま名前を変えると、見出しもすぐ変わる。
  if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
  await history.getByRole("button", { name: "「変えた会話名」の名前を変更" }).click();
  await history.getByRole("textbox", { name: "会話名" }).fill("もう一度変えた名前");
  await history.getByRole("textbox", { name: "会話名" }).press("Enter");
  await expect(title).toHaveText("もう一度変えた名前");
});

test("会話全体と 1 つの回答を Word・Excel で保存する（#7302）", { tag: "@responsive" }, async ({ page, mockApi }) => {
  const { open } = await setup(page, mockApi);
  const downloads = await mockChatDownloads(page);
  await open();
  await expect(turns(page)).toHaveCount(3);
  expect(await downloadConversation(page, "Word")).toBe("合成の会話.docx");
  await expect(page.getByText("ダウンロードしました", { exact: true })).toBeVisible();
  const one = turns(page).nth(1).getByRole("button", { name: "ダウンロード（この回答）" });
  expect(await answerDownloadPlacement(one)).toEqual({ sameRow: true, rightEnd: true, separate: true });
  expect(await downloadChat(page, one, "Excel")).toBe("合成の会話.xlsx");
  // 画面に出ている最後の質問までの分岐だけを書き出す。
  expect(downloads.requests).toEqual([
    `/api/threads/${THREAD_ID}/export?format=docx&run_id=q-3`,
    `/api/threads/${THREAD_ID}/runs/q-2/export?format=xlsx`,
  ]);
  downloads.fail = true;
  const narrow = await hasChatMenu(page);
  const whole = page.getByTestId(narrow ? "chat-menu-trigger" : "chat-download-conversation");
  await whole.click();
  await page.getByRole("menuitem", { name: narrow ? "会話 Excel をダウンロード" : "Excel", exact: true }).click();
  await expect(page.getByText("ダウンロードできませんでした", { exact: true })).toBeVisible();
  await expect(whole).toBeEnabled();
  await expectNoPageHorizontalOverflow(page);
});

const sharedRun = (id: string, goal: string, answer: string, values = {}) => ({
  id,
  goal,
  agent_id: "default",
  runtime_id: "builtin",
  status: "completed",
  steps: [],
  events: [],
  approvals: [],
  pending_tool_calls: [],
  artifacts: [{ id: `${id}-answer`, kind: "answer", name: "回答", content: { text: answer } }],
  metadata: {},
  thread_id: "shared-2",
  created_at: MOCK_NOW,
  updated_at: MOCK_NOW,
  ...values,
});
const SHARED_ANSWER = "合成の結論です。\n\n<!-- chart:column -->\n| 項目 | 値 |\n| --- | --- |\n| 合成の項目 | 12 |\n| 別の項目 | 8 |";
const SHARED_DETAIL = {
  thread_id: "shared-2",
  agent_id: "default",
  owned: false,
  excluded_documents: [],
  branches: {},
  runs: [
    sharedRun("s-1", "共有された 1 つ目の質問", SHARED_ANSWER, { withheld_evidence_count: 1 }),
    sharedRun("s-2", "共有された 2 つ目の質問", "回答を作れませんでした。"),
  ],
};

test("自分の会話を選んだ人に共有し、取り消す（#7303）", { tag: "@responsive" }, async ({ page, mockApi }) => {
  const { open } = await setup(page, mockApi);
  const sharing = await mockChatSharing(page, null);
  await open();
  await expect(turns(page)).toHaveCount(3);
  await shareAndRevokeChat(page, expect);
  // 画面に出ている最後の質問までを共有する。
  const base = `/api/chat-shares/${THREAD_ID}`;
  expect(sharing.requests.filter(({ call }) => !call.startsWith("GET"))).toEqual([
    { call: `POST ${base}/users`, body: { user_uuids: ["user-a"], turn_id: "q-3" } },
    { call: `POST ${base}/refresh`, body: { turn_id: "q-3" } },
    { call: `DELETE ${base}/users/user-b` },
  ]);
  await expectNoPageHorizontalOverflow(page);
});

test("検索欄は自分の会話のタブだけに出し、共有された会話を混ぜない（#7303）", { tag: "@responsive" }, async ({ page, mockApi }) => {
  const { open } = await setup(page, mockApi);
  mockApi.state.chatHistoryDays = 90;
  const query = "3 つ目";
  const excerpt = "3 つ目の質問の説明です";
  const searches = await mockChatHistorySearch(page, "/api/threads", {
    [query]: [{ item: { thread_id: THREAD_ID, agent_id: "default", title: "1 つ目の質問", run_count: 3, last_status: "completed", created_at: MOCK_NOW, updated_at: MOCK_NOW, owned: true }, excerpt, itemId: "q-3" }],
  });
  const sharing = await mockChatSharing(page, SHARED_DETAIL);
  await open();
  await searchOnlyOwnChats(page, expect, { query, excerpt });
  // 開いていた自分の会話に戻り、続きを質問できる。
  await expect(turns(page)).toHaveCount(3);
  await expect(composer(page)).toBeVisible();
  // 共有された会話の一覧に検索語を送らない。
  expect(searches.map((call) => call.query)).toEqual([query]);
  expect(sharing.requests.every(({ call, body }) => call.startsWith("GET /api/shared-chats") && !body)).toBe(true);
  await expectNoPageHorizontalOverflow(page);
});

test("共有された会話は閲覧だけで、取り消された後は中身を出さない（#7303）", { tag: "@responsive" }, async ({ page, mockApi }) => {
  const { open } = await setup(page, mockApi);
  const sharing = await mockChatSharing(page, SHARED_DETAIL);
  mockApi.setCurrentUser(dbUser({ permissions: ["menu.chat"], allowed_agent_ids: ["default"] }));
  await open();
  await expect(turns(page)).toHaveCount(3);
  // 「チャットの共有」の権限が無い人には、共有の操作を出さない。
  if (await hasChatMenu(page)) await page.getByTestId("chat-menu-trigger").click();
  await expect(page.getByTestId("chat-share-open")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await openReceivedChat(page, expect);
  const shown = page.getByTestId("shared-chat-turn");
  await expect(shown.nth(0)).toContainText("合成の結論です。");
  await expect(shown.nth(0)).toContainText("権限");
  // 回答の表とグラフは見えるが、全件の画面からも持ち出せない。
  await expect(shown.nth(0).getByRole("figure").getByRole("img")).toBeVisible();
  await shown.nth(0).getByRole("button", { name: "すべての行を見る" }).click();
  // 狭い画面では、閉じた会話の履歴の dialog も残っている。
  const sheet = page.locator("[role=dialog][data-state=open]");
  await expect(sheet).toContainText("別の項目");
  await expect(sheet.getByRole("button", { name: /ダウンロード/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(shown.nth(1)).toContainText("回答を作れませんでした。");
  await expectNoPageHorizontalOverflow(page);

  sharing.revoked = true;
  await page.goto("/chat");
  await expect(page.getByTestId("shared-chat-error")).toContainText("会話が見つかりません。");
  await expect(shown).toHaveCount(0);
  // 自分の会話へ戻ると、続きを質問できる。
  const toggle = page.getByTestId("chat-history-toggle");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  await page.getByTestId("chat-history").getByRole("tab", { name: "自分の会話" }).click();
  await page.getByTestId("chat-history").getByText("1 つ目の質問", { exact: true }).click();
  await expect(composer(page)).toBeVisible();
  await expect(turns(page)).toHaveCount(3);
});
