import { answerDownloadPlacement, downloadChat, mockChatDownloads } from "../../../../platform/packages/ui/e2e/chat-download-scenario";
import { mockChatSharing, openReceivedChat, searchOnlyOwnChats, shareAndRevokeChat } from "../../../../platform/packages/ui/e2e/chat-sharing-scenario";
import { mockQuestionTemplates, replaceWithQuestionTemplate } from "../../../../platform/packages/ui/e2e/question-templates-scenario";
import { MockChatBranches, type BranchTurn } from "../../../../platform/packages/ui/e2e/chat-branch-scenario";
import { checkChatHistorySearch, historySearchField, mockChatHistorySearch } from "../../../../platform/packages/ui/e2e/chat-history-search-scenario";
import { chooseChatModel, mockChatModels } from "../../../../platform/packages/ui/e2e/chat-model-scenario";
import { confirmChatRequirement, mockChatRequirement } from "./_helpers/chat-requirement";
import { mockDatabaseGateReady, systemAdminMe } from "./_helpers/database-gate";
import { withJobProgress } from "./_helpers/job-progress";
import { expectNoPageHorizontalOverflow } from "./_helpers/page-overflow";
import { chooseSelectFieldOption } from "./_helpers/select-field";
import { expect, test, type Page } from "./_helpers/test";

/** 過去の質問の編集とやり直し（会話の分岐。3 製品共通の部品。#7236）。desktop と mobile（375px）で実行する。 */
const now = "2026-01-01T00:00:00Z";
const profile = {
  id: "sales",
  name: "プロファイル A",
  description: "",
  archived: false,
  allowed_tables: ["APP.ITEMS"],
  allowed_views: [],
  allowed_table_count: 1,
  allowed_view_count: 0,
  version: 1,
};

async function setup(page: Page, { owned = true, running = false, checkMs = 0, attachedTo }: { owned?: boolean; running?: boolean; checkMs?: number; attachedTo?: string } = {}) {
  await mockDatabaseGateReady(page);
  await mockChatModels(page);
  const requirement = await mockChatRequirement(page, { createDelayMs: checkMs });
  const server = new MockChatBranches(["1 つ目の質問", "2 つ目の質問", "3 つ目の質問"]);
  const calls = { reads: [] as (string | null)[], selects: [] as string[], sends: [] as Record<string, unknown>[] };
  const conversation = { id: "conv-1", title: "合成の会話", profile_id: "sales", created_at: now, owned };
  const other = { ...conversation, id: "conv-2", title: "別の会話" };
  const otherTurns: BranchTurn[] = [{ id: "other-1", parentId: null, question: "別の会話の質問" }];
  const job = (turn: BranchTurn) => {
    const [previous_branch_id, next_branch_id] = server.neighbours(turn.id);
    const active = running && turn.id === server.turns.at(-1)?.id;
    return withJobProgress({
      job_id: turn.id,
      conversation_id: "conv-1",
      question: turn.question,
      engine: turn.id === "q-1" ? "enterprise_ai_direct" : "select_ai",
      model_id: turn.id === "q-1" ? "model-b" : "",
      status: active ? "running" : "done",
      created_at: now,
      steps: [],
      attachments: turn.id === attachedTo ? [{ id: "file-1", file_name: "照合表.csv", file_size_bytes: 10 }] : [],
      previous_branch_id,
      next_branch_id,
      result: active
        ? null
        : {
            generated_sql: "SELECT NAME FROM APP.ITEMS",
            original_question: turn.question,
            explanation: "合成の説明です。",
            safety: { is_safe: true, safety_checked: true },
          },
    });
  };
  const detail = (id?: string) => ({ data: { conversation, turns: server.path(id).map(job) } });
  await page.route("**/api/nl2sql/profiles/search**", (route) =>
    route.fulfill({ json: { data: { items: [profile], total: 1, next_cursor: null } } }),
  );
  await page.route("**/api/nl2sql/profiles/*/usage-context", (route) => route.fulfill({ json: { data: profile } }));
  await page.route("**/api/nl2sql/chats**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/nl2sql/chats")
      return route.fulfill({ json: { data: { items: [conversation, other], next_cursor: null, total: 2, limit: 25, history_days: 90 } } });
    if (url.pathname.endsWith("/branch")) {
      const { job_id: id } = route.request().postDataJSON() as { job_id: string };
      calls.selects.push(id);
      server.select(id);
      return route.fulfill({ json: detail() });
    }
    if (url.pathname.endsWith("/conv-2"))
      return route.fulfill({ json: { data: { conversation: other, turns: otherTurns.map(job) } } });
    const id = url.searchParams.get("job_id");
    calls.reads.push(id);
    return route.fulfill({ json: detail(id ?? undefined) });
  });
  await page.route("**/api/nl2sql/jobs", (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    calls.sends.push(body);
    const parent = body.previous_job_id ?? (body.retry_conversation_id ? "root" : null);
    if (!parent) return route.fulfill({ status: 422, json: { error: "会話の続きではありません。" } });
    let turn: BranchTurn;
    if (String(parent).startsWith("other-")) {
      turn = { id: `other-${otherTurns.length + 1}`, parentId: String(parent), question: String(body.question) };
      otherTurns.push(turn);
    } else {
      turn = server.add(String(body.question), String(parent));
    }
    return route.fulfill({ json: { data: { job_id: turn.id, status: "done", created_at: now, steps: [] } } });
  });
  return { server, calls, requirement, conversation, other, open: () => page.goto("/previous-chat?profile_id=sales&conversation_id=conv-1") };
}

const composer = (page: Page) => page.getByRole("textbox", { name: "質問", exact: true });
const turns = (page: Page) => page.getByTestId("sql-chat-turn");
const edit = (page: Page, index: number) =>
  turns(page).nth(index).getByRole("button", { name: "編集してやり直す" });

async function send(page: Page, question: string) {
  await composer(page).fill(question);
  await page.getByTestId("sql-chat-send").click();
}

test("1 つ目の質問をやり直しても元のやり取りが残り、最後に使った分岐を開き直す", { tag: "@responsive" }, async ({ page }) => {
  const { calls, requirement, open } = await setup(page);
  await open();
  await expect(turns(page)).toHaveCount(3);
  await composer(page).fill("書きかけの質問");
  await edit(page, 0).click();
  // 質問・生成方法・モデルが入力欄に戻る。
  await expect(composer(page)).toHaveValue("1 つ目の質問");
  await expect(composer(page)).toBeFocused();
  await expect(page.getByTestId("chat-model-row").getByRole("combobox")).toContainText("モデル B");
  await expect(page.getByTestId("chat-question-edit")).toBeVisible();
  await expectNoPageHorizontalOverflow(page);
  await send(page, "言い換えた質問");
  // 回答前の確認の間も、やり直した質問とその後は出さない。
  await expect(page.getByTestId("sql-chat-requirement-turn")).toBeVisible();
  await expect(turns(page)).toHaveCount(0);
  await confirmChatRequirement(page);
  await expect(turns(page)).toHaveCount(1);
  await expect(turns(page)).toContainText("言い換えた質問");
  for (const body of [requirement.creates[0], calls.sends[0]])
    expect(body).toMatchObject({ previous_job_id: null, retry_conversation_id: "conv-1" });
  expect(calls.sends[0]).toMatchObject({ engine: "enterprise_ai_direct", model_id: "model-b" });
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
  await confirmChatRequirement(page);
  await expect(turns(page)).toHaveCount(4);
  expect(calls.sends[1]).toMatchObject({ previous_job_id: "q-3" });
  expect(calls.sends[1].retry_conversation_id).toBeUndefined();
  await page.reload();
  await expect(turns(page)).toHaveCount(4);
});

test("要件の検査を止めると、編集に戻る", async ({ page }) => {
  const { calls, open } = await setup(page, { checkMs: 2_000 });
  await open();
  await edit(page, 1).click();
  await send(page, "言い換えた質問");
  await expect(page.getByTestId("sql-chat-requirement-turn")).toBeVisible();
  // 再読込しても、同じやり直しの確認を続ける。
  await page.reload();
  await expect(page.getByTestId("sql-chat-requirement-turn")).toBeVisible();
  await expect(turns(page)).toHaveCount(1);
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect(turns(page)).toHaveCount(3);
  await expect(composer(page)).toHaveValue("言い換えた質問");
  await expect(page.getByTestId("chat-question-edit")).toBeVisible();
  await page.getByTestId("sql-chat-send").click();
  await confirmChatRequirement(page);
  await expect(turns(page)).toHaveCount(2);
  expect(calls.sends[0]).toMatchObject({ question: "言い換えた質問", previous_job_id: "q-1" });
});

test("編集中は、送れなかった質問を再送信できない", async ({ page }) => {
  const { open } = await setup(page);
  await page.route("**/api/nl2sql/jobs", (route) => route.fulfill({ status: 503, json: { error_messages: ["送れませんでした。"] } }));
  await open();
  await send(page, "続きの質問");
  await confirmChatRequirement(page);
  const resend = page.getByRole("button", { name: "再送信" });
  await expect(resend).toBeEnabled();
  await edit(page, 0).click();
  await expect(resend).toBeDisabled();
  await page.getByRole("button", { name: "編集をやめる" }).click();
  await expect(resend).toBeEnabled();
});

test("編集をやめると、入力欄と生成方法を編集の前に戻す", async ({ page }) => {
  const { calls, open } = await setup(page);
  await open();
  await expect(turns(page)).toHaveCount(3);
  const engine = page.getByRole("combobox", { name: "生成方法" });
  const before = await engine.textContent();
  await composer(page).fill("書きかけの質問");
  await edit(page, 0).click();
  await expect(engine).not.toHaveText(before ?? "");
  await page.getByRole("button", { name: "編集をやめる" }).click();
  await expect(composer(page)).toHaveValue("書きかけの質問");
  await expect(engine).toHaveText(before ?? "");
  await page.getByTestId("sql-chat-send").click();
  await confirmChatRequirement(page);
  await expect(turns(page)).toHaveCount(4);
  expect(calls.sends[0]).toMatchObject({ previous_job_id: "q-3" });
});

test("別のタブで分岐を変えても、出している分岐のまま続ける", async ({ page }) => {
  const { server, calls, open } = await setup(page);
  await open();
  await expect(turns(page)).toHaveCount(3);
  server.add("別のタブのやり直し", "root");
  await send(page, "続きの質問");
  await confirmChatRequirement(page);
  await expect(turns(page)).toHaveCount(4);
  expect(calls.sends[0]).toMatchObject({ previous_job_id: "q-3" });
  await expect.poll(() => calls.reads.at(-1)).toBe("q-5");
  await expect(turns(page).last()).toContainText("続きの質問");
});

test("SQL の生成中でも、別の分岐へ切り替えられる", async ({ page }) => {
  const { server, open } = await setup(page, { running: true });
  server.add("やり直した質問", "root");
  await open();
  await expect(turns(page)).toHaveCount(1);
  // 生成中は編集を始められない。
  await expect(edit(page, 0)).toBeDisabled();
  await page.getByRole("button", { name: "前の質問を表示" }).click();
  await expect(turns(page)).toHaveCount(3);
  // 生成中の取り直しで、前の分岐に戻らない。
  await page.waitForTimeout(2_000);
  await expect(turns(page)).toHaveCount(3);
});

test("他の利用者の会話は編集できず、切り替えても会話の分岐を変えない", async ({ page }) => {
  const { server, calls, open } = await setup(page, { owned: false });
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

test("実行の詳細から、その実行の分岐を開く", async ({ page }) => {
  const { server, calls } = await setup(page);
  server.add("やり直した質問", "root");
  await page.goto("/previous-chat?profile_id=sales&conversation_id=conv-1&job_id=q-2");
  await expect(turns(page)).toHaveCount(3);
  expect(calls.selects).toEqual([]);
  await expect(page).toHaveURL(/\/previous-chat$/);
});

test("編集中に入れた質問テンプレートは、編集した質問として送る", async ({ page }) => {
  await mockQuestionTemplates(page);
  const { calls, open } = await setup(page);
  await open();
  await edit(page, 0).click();
  const body = await replaceWithQuestionTemplate(page, expect);
  await page.getByRole("button", { name: "送信", exact: true }).click();
  await confirmChatRequirement(page);
  await expect.poll(() => calls.sends).toHaveLength(1);
  expect(calls.sends[0]).toMatchObject({ question: body, retry_conversation_id: expect.any(String) });
  await expect(turns(page)).toHaveCount(1);
});

test("編集中にリンクで別の会話を開くと、元の会話は書きかけの質問に戻り、移った先の下書きは変えない", { tag: "@responsive" }, async ({ page }) => {
  const { open } = await setup(page);
  const link = (id: string) => page.goto(`/previous-chat?profile_id=sales&conversation_id=${id}`);
  await link("conv-2");
  await expect(turns(page)).toContainText("別の会話の質問");
  await composer(page).fill("別の会話の下書き");
  await open();
  await expect(turns(page)).toHaveCount(3);
  const engine = page.getByRole("combobox", { name: "生成方法" });
  const before = await engine.textContent();
  await composer(page).fill("書きかけの質問");
  await edit(page, 0).click();
  await expect(engine).not.toHaveText(before ?? "");
  await link("conv-2");
  await expect(turns(page)).toContainText("別の会話の質問");
  await expect(composer(page)).toHaveValue("別の会話の下書き");
  await expect(engine).toHaveText(before ?? "");
  await link("conv-1");
  await expect(turns(page)).toHaveCount(3);
  await expect(composer(page)).toHaveValue("書きかけの質問");
  await expect(page.getByTestId("chat-question-edit")).toHaveCount(0);
});

test("リンクで開いた分岐は、履歴から開き直すと最後に使った分岐に戻る", { tag: "@responsive" }, async ({ page }) => {
  const { server } = await setup(page);
  server.add("やり直した質問", "root");
  await page.goto("/previous-chat?profile_id=sales&conversation_id=conv-1&job_id=q-2");
  await expect(turns(page)).toHaveCount(3);
  const reopen = async (title: string) => {
    const toggle = page.getByTestId("sql-chat-history-toggle");
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    await page.getByTestId("sql-chat-history").getByText(title, { exact: true }).click();
  };
  await reopen("別の会話");
  await expect(turns(page)).toContainText("別の会話の質問");
  await reopen("合成の会話");
  await expect(turns(page)).toHaveCount(1);
  await expect(turns(page)).toContainText("やり直した質問");
});

test("送れなかったやり直しの後にリンクで別の会話へ移ると、次の質問は移った先の会話に付く", async ({ page }) => {
  const { calls, open } = await setup(page);
  let fail = true;
  await page.route("**/api/nl2sql/jobs", (route) =>
    fail ? route.fulfill({ status: 503, json: { error_messages: ["送れませんでした。"] } }) : route.fallback(),
  );
  await open();
  await edit(page, 1).click();
  await send(page, "言い換えた質問");
  await confirmChatRequirement(page);
  await expect(page.getByRole("button", { name: "再送信" })).toBeEnabled();
  // 画面を残したまま移る（ほかの画面へ行っても、チャットの画面は消えない）。
  await page.evaluate(() => {
    history.pushState({}, "", "/previous-chat?profile_id=sales&conversation_id=conv-2");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(turns(page)).toContainText("別の会話の質問");
  fail = false;
  await send(page, "移った先の質問");
  await confirmChatRequirement(page);
  await expect.poll(() => calls.sends).toHaveLength(1);
  expect(calls.sends[0]).toMatchObject({ question: "移った先の質問", previous_job_id: "other-1" });
});

test("会話の履歴を検索し、別の分岐にある一致を開く（#7301）", { tag: "@responsive" }, async ({ page }) => {
  const { server, calls, conversation, other, open } = await setup(page);
  // 最後に使った分岐には「3 つ目の質問」が無い。
  server.add("言い換えた質問", "root");
  const excerpt = "3 つ目の質問の説明です";
  const searches = await mockChatHistorySearch(
    page,
    "/api/nl2sql/chats",
    {
      "3 つ目": [
        { item: conversation, excerpt, excerptRanges: [[0, 4]], itemId: "q-3" },
        { item: other, titleRanges: [[0, 2]] },
      ],
      "3": [{ item: other, excerpt: "遅れて届いた結果です", excerptRanges: [[0, 1]] }],
    },
    { "3": 1_500 },
  );
  await open();
  await expect(turns(page)).toHaveCount(1);
  const toggle = page.getByTestId("sql-chat-history-toggle");
  await toggle.click();
  const history = page.getByTestId("sql-chat-history");
  await checkChatHistorySearch(expect, history, { query: "3 つ目", slowQuery: "3", slowMs: 1_500, excerpt, listTitle: "合成の会話" });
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

test("会話全体と 1 つの回答を Word・Excel で保存する（#7302）", { tag: "@responsive" }, async ({ page }) => {
  const { open } = await setup(page);
  const downloads = await mockChatDownloads(page);
  await open();
  await expect(turns(page)).toHaveCount(3);
  const whole = page.getByRole("button", { name: "ダウンロード（会話全体）" });
  expect(await downloadChat(page, whole, "Word")).toBe("合成の会話.docx");
  await expect(page.getByText("ダウンロードしました", { exact: true })).toBeVisible();
  const one = turns(page).nth(1).getByRole("button", { name: "ダウンロード（この回答）" });
  expect(await answerDownloadPlacement(one)).toEqual({ sameRow: true, rightEnd: true, separate: true });
  expect(await downloadChat(page, one, "Excel")).toBe("合成の会話.xlsx");
  // 画面に出ている最後の質問までの分岐だけを書き出す。
  expect(downloads.requests).toEqual([
    "/api/nl2sql/chats/conv-1/export?job_id=q-3&format=docx",
    "/api/nl2sql/chats/conv-1/turns/q-2/export?format=xlsx",
  ]);
  downloads.fail = true;
  await whole.click();
  await page.getByRole("menuitem", { name: "Excel", exact: true }).click();
  await expect(page.getByText("ダウンロードできませんでした", { exact: true })).toBeVisible();
  await expect(whole).toBeEnabled();
  await expectNoPageHorizontalOverflow(page);
});

test("SQL の生成中は、会話全体の「ダウンロード」を押せず、生成中の回答には出さない（#7302）", async ({ page }) => {
  const { open } = await setup(page, { running: true });
  await open();
  await expect(turns(page)).toHaveCount(3);
  await expect(page.getByRole("button", { name: "ダウンロード（会話全体）" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "ダウンロード（この回答）" })).toHaveCount(2);
});

const sharedTurn = (job_id: string, question: string, values: object) => ({
  job_id,
  question,
  explanation: "",
  sql: "",
  note: "",
  notice: null,
  created_at: now,
  ...values,
});
const SHARED_DETAIL = {
  id: "shared-2",
  title: "共有された合成の会話",
  profile_id: "sales",
  actor_display_name: "合成 太郎",
  turns: [
    sharedTurn("s-1", "共有された 1 つ目の質問", { sql: "SELECT NAME FROM APP.ITEMS", explanation: "合成の説明です。" }),
    sharedTurn("s-2", "共有された 2 つ目の質問", { note: "回答を作れませんでした。" }),
  ],
};

test("自分の会話を選んだ人に共有し、取り消す（#7303）", { tag: "@responsive" }, async ({ page }) => {
  const { open } = await setup(page);
  const sharing = await mockChatSharing(page, null);
  await open();
  await expect(turns(page)).toHaveCount(3);
  await shareAndRevokeChat(page, expect);
  // 画面に出ている最後の質問までを共有する。
  const base = "/api/chat-shares/conv-1";
  expect(sharing.requests.filter(({ call }) => !call.startsWith("GET"))).toEqual([
    { call: `POST ${base}/users`, body: { user_uuids: ["user-a"], turn_id: "q-3" } },
    { call: `POST ${base}/refresh`, body: { turn_id: "q-3" } },
    { call: `DELETE ${base}/users/user-b` },
  ]);
  await expectNoPageHorizontalOverflow(page);
});

test("検索欄は自分の会話のタブだけに出し、共有された会話を混ぜない（#7303）", { tag: "@responsive" }, async ({ page }) => {
  const { conversation, open } = await setup(page);
  const query = "3 つ目";
  const excerpt = "3 つ目の質問の説明です";
  const searches = await mockChatHistorySearch(page, "/api/nl2sql/chats", {
    [query]: [{ item: conversation, excerpt, itemId: "q-3" }],
  });
  const sharing = await mockChatSharing(page, SHARED_DETAIL);
  await open();
  await searchOnlyOwnChats(page, expect, { query, excerpt, prefix: "sql-" });
  // 開いていた自分の会話に戻り、続きを質問できる。
  await expect(turns(page)).toHaveCount(3);
  await expect(composer(page)).toBeVisible();
  // 共有された会話の一覧に検索語を送らない。
  expect(searches.map((call) => call.query)).toEqual([query]);
  expect(sharing.requests.every(({ call, body }) => call.startsWith("GET /api/shared-chats") && !body)).toBe(true);
  await expectNoPageHorizontalOverflow(page);
});

test("共有された会話は閲覧だけで、取り消された後は中身を出さない（#7303）", { tag: "@responsive" }, async ({ page }) => {
  const { open } = await setup(page);
  const sharing = await mockChatSharing(page, SHARED_DETAIL);
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: { data: { ...systemAdminMe, is_system_admin: false, permissions: ["menu.chat"], allowed_profile_ids: ["sales"] } },
    }),
  );
  await open();
  await expect(turns(page)).toHaveCount(3);
  // 「チャットの共有」の権限が無い人には、共有の操作を出さない。
  await expect(page.getByTestId("chat-share-open")).toHaveCount(0);
  await openReceivedChat(page, expect, { prefix: "sql-" });
  const shown = page.getByTestId("shared-chat-turn");
  await expect(shown.nth(0)).toContainText("SELECT NAME FROM APP.ITEMS");
  await expect(shown.nth(1)).toContainText("回答を作れませんでした。");
  await expectNoPageHorizontalOverflow(page);

  sharing.revoked = true;
  await page.goto("/previous-chat");
  await expect(page.getByTestId("shared-chat-error")).toContainText("会話が見つかりません。");
  await expect(shown).toHaveCount(0);
  // 自分の会話へ戻ると、続きを質問できる。
  const toggle = page.getByTestId("sql-chat-history-toggle");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  await page.getByTestId("sql-chat-history").getByRole("tab", { name: "自分の会話" }).click();
  await page.getByTestId("sql-chat-history").getByText("合成の会話", { exact: true }).click();
  await expect(composer(page)).toBeVisible();
  await expect(turns(page)).toHaveCount(3);
});

/** 送れなかった質問・確認の途中の質問は、どの入口で移っても、移った先の会話・分岐に付けない（#7309）。 */
const SEND_FAILED = { status: 503, json: { error_messages: ["送れませんでした。"] } };
const BLOCKED = {
  status: 422,
  json: { data: null, error_messages: ["安全チェックにより処理を停止しました。"], error_code: "GUARDRAIL_BLOCKED" },
};
const requirementTurn = (page: Page) => page.getByTestId("sql-chat-requirement-turn");
const pendingTurn = (page: Page) => page.getByTestId("sql-chat-pending-turn");
const newConversation = (page: Page) => page.getByRole("button", { name: "新しい会話", exact: true });

/** 画面を残したままリンクで移る（ほかの画面へ行っても、チャットの画面は消えない）。 */
async function followLink(page: Page, conversationId: string, jobId = "") {
  await page.evaluate(
    ([id, job]) => {
      history.pushState({}, "", `/previous-chat?profile_id=sales&conversation_id=${id}${job && `&job_id=${job}`}`);
      dispatchEvent(new PopStateEvent("popstate"));
    },
    [conversationId, jobId],
  );
}

async function openFromHistory(page: Page, title: string) {
  const toggle = page.getByTestId("sql-chat-history-toggle");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  await page.getByTestId("sql-chat-history").getByText(title, { exact: true }).click();
}

/** 履歴の検索の欄（閉じていれば履歴を開く）。 */
async function historySearch(page: Page) {
  const toggle = page.getByTestId("sql-chat-history-toggle");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  return historySearchField(page.getByTestId("sql-chat-history"));
}

/** 履歴を検索し、前後の文が `excerpt` の結果を開く（#7301）。 */
async function openFromSearch(page: Page, excerpt: string) {
  await (await historySearch(page)).fill("説明");
  await page.getByTestId("sql-chat-history").getByRole("listitem").filter({ hasText: excerpt }).getByRole("button").first().click();
}

/** ジョブの作成の応答を、`release` まで待たせる。 */
async function holdJobs(page: Page, response?: typeof SEND_FAILED | typeof BLOCKED) {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/nl2sql/jobs", async (route) => {
    await held;
    return response ? route.fulfill(response) : route.fallback();
  });
  return async () => {
    const settled = page.waitForResponse("**/api/nl2sql/jobs");
    release();
    await settled;
    await expect(newConversation(page)).toBeEnabled();
  };
}

const MOVES: { way: string; move: (page: Page) => Promise<void>; shown: string[]; back?: true; failedOnly?: true }[] = [
  { way: "リンクで別の会話", move: (page) => followLink(page, "conv-2"), shown: ["別の会話の質問"], back: true },
  { way: "履歴から別の会話", move: (page) => openFromHistory(page, "別の会話"), shown: ["別の会話の質問"], back: true },
  {
    way: "検索の結果から別の会話",
    move: async (page) => {
      await openFromSearch(page, "別の会話の説明");
      // 元の会話には、検索の一致ではなく普通の一覧から戻る。
      await (await historySearch(page)).fill("");
      await expect(page.getByTestId("sql-chat-history").getByText("3 つ目の説明")).toHaveCount(0);
    },
    shown: ["別の会話の質問"],
    back: true,
  },
  {
    way: "検索の結果から同じ会話の別の分岐",
    move: (page) => openFromSearch(page, "3 つ目の説明"),
    shown: ["1 つ目の質問", "2 つ目の質問", "3 つ目の質問"],
  },
  { way: "「新しい会話」", move: (page) => newConversation(page).click(), shown: [], back: true },
  {
    way: "別の業務プロファイル",
    move: async (page) => {
      await page.locator("#sql-chat-profile").click();
      await page.getByRole("option", { name: /プロファイル B/ }).click();
    },
    shown: [],
    back: true,
  },
  {
    way: "リンクで同じ会話の別の分岐",
    move: (page) => followLink(page, "conv-1", "q-2"),
    shown: ["1 つ目の質問", "2 つ目の質問", "3 つ目の質問"],
  },
  {
    way: "分岐の切り替え",
    move: (page) => page.getByRole("button", { name: "前の質問を表示" }).click(),
    shown: ["1 つ目の質問", "2 つ目の質問", "3 つ目の質問"],
    // 確認の途中は、分岐を切り替えられない。
    failedOnly: true,
  },
];

for (const { way, move, shown, back, failedOnly } of MOVES)
  for (const failed of failedOnly ? [true] : [true, false])
    test(`${failed ? "送れなかった質問" : "確認の途中の質問"}は、${way}へ移ると持ち込まない (#7309)`, { tag: "@responsive" }, async ({ page }) => {
      const { server, requirement, conversation, other, open } = await setup(page);
      server.add("やり直した質問", "root");
      await mockChatHistorySearch(page, "/api/nl2sql/chats", {
        説明: [
          { item: conversation, excerpt: "3 つ目の説明", itemId: "q-3" },
          { item: other, excerpt: "別の会話の説明", itemId: "other-1" },
        ],
      });
      await page.route("**/api/nl2sql/profiles/search**", (route) =>
        route.fulfill({
          json: { data: { items: [profile, { ...profile, id: "other", name: "プロファイル B" }], total: 2, next_cursor: null } },
        }),
      );
      await page.route("**/api/nl2sql/jobs", (route) => route.fulfill(SEND_FAILED));
      await open();
      await expect(turns(page)).toHaveCount(1);
      await send(page, "続きの質問");
      await expect(requirementTurn(page)).toBeVisible();
      if (failed) {
        await confirmChatRequirement(page);
        await expect(page.getByRole("button", { name: "再送信" })).toBeEnabled();
      }
      await composer(page).fill("次の質問の書きかけ");

      await move(page);
      await expect(turns(page)).toHaveCount(shown.length);
      for (const [index, question] of shown.entries()) await expect(turns(page).nth(index)).toContainText(question);
      await expect(pendingTurn(page)).toHaveCount(0);
      await expect(requirementTurn(page)).toHaveCount(0);
      // 確認の途中で離れたら、サーバーの確認も中止する。
      await expect.poll(() => requirement.cancels).toBe(failed ? 0 : 1);

      if (back) await openFromHistory(page, "合成の会話");
      await expect(turns(page).first()).toContainText(back ? "やり直した質問" : shown[0]);
      await expect(pendingTurn(page)).toHaveCount(0);
      await expect(requirementTurn(page)).toHaveCount(0);
      // 書きかけの次の質問は、元の会話の入力欄に残る。
      await expect(composer(page)).toHaveValue("次の質問の書きかけ");
    });

/** 切断するかは、離れる前の会話の添付で決める（#7327。移った先の会話の添付ではない）。 */
for (const { from, attachedTo, aborts } of [
  { from: "添付のある会話", attachedTo: "q-1", aborts: true },
  { from: "添付の無い会話", attachedTo: "other-1", aborts: false },
])
  test(`${from}を確認の途中にリンクで離れると、${aborts ? "作成の要求を切断する" : "作られた確認を中止する"} (#7327)`, async ({ page }) => {
    const { requirement, open } = await setup(page, { checkMs: 1_500, attachedTo });
    const failed: string[] = [];
    page.on("requestfailed", (request) => {
      if (request.url().endsWith("/api/nl2sql/query-sessions")) failed.push(request.url());
    });
    await open();
    // 移った先の会話を先に読んでおく（読み込み中は、添付が無いときと同じになる）。
    await openFromHistory(page, "別の会話");
    await expect(turns(page)).toHaveCount(1);
    await openFromHistory(page, "合成の会話");
    await expect(turns(page)).toHaveCount(3);
    await send(page, "続きの質問");
    await expect.poll(() => requirement.creates.length).toBe(1);
    await followLink(page, "conv-2");
    await expect(turns(page).first()).toContainText("別の会話の質問");
    if (aborts) await expect.poll(() => failed.length).toBe(1);
    else await expect.poll(() => requirement.cancels).toBe(1);
    expect([failed.length, requirement.cancels]).toEqual(aborts ? [1, 0] : [0, 1]);
  });

test("確認の途中でページを読み直してリンクの会話を開いても、確認を持ち込まない (#7309)", async ({ page }) => {
  const { requirement, open } = await setup(page);
  await open();
  await expect(turns(page)).toHaveCount(3);
  await send(page, "続きの質問");
  await expect(requirementTurn(page).getByTestId("nl2sql-clarification-card-confirm")).toBeEnabled();
  await page.goto("/previous-chat?profile_id=sales&conversation_id=conv-2");
  await expect(turns(page)).toContainText("別の会話の質問");
  await expect(requirementTurn(page)).toHaveCount(0);
  await expect.poll(() => requirement.cancels).toBe(1);
});

for (const [result, response] of [
  ["送れた", undefined],
  ["送れなかった", SEND_FAILED],
  ["安全チェックが止めた", BLOCKED],
] as const)
  test(`送信の途中にリンクで移った後に${result}質問は、移った先に付けない (#7309)`, async ({ page }) => {
    const { calls, open } = await setup(page);
    const release = await holdJobs(page, response);
    await open();
    await expect(turns(page)).toHaveCount(3);
    await send(page, "続きの質問");
    await confirmChatRequirement(page);
    await expect(pendingTurn(page)).toBeVisible();
    await followLink(page, "conv-2");
    await expect(turns(page)).toHaveCount(1);
    await expect(pendingTurn(page)).toHaveCount(0);
    await release();
    await expect(turns(page)).toHaveCount(1);
    await expect(turns(page)).toContainText("別の会話の質問");
    await expect(pendingTurn(page)).toHaveCount(0);
    await expect(composer(page)).toHaveValue("");

    // 送れた質問は、送った会話にある。
    await followLink(page, "conv-1");
    await expect(turns(page)).toHaveCount(response ? 3 : 4);
    if (!response) {
      await expect(turns(page).last()).toContainText("続きの質問");
      expect(calls.sends[0]).toMatchObject({ previous_job_id: "q-3" });
    }
  });

test("新しい会話の送信の途中にリンクで移っても、移った先に留まる (#7309)", async ({ page }) => {
  await setup(page);
  await page.route("**/api/nl2sql/jobs", (route) =>
    route.fulfill({ json: { data: { job_id: "new-1", status: "done", created_at: now, steps: [] } } }),
  );
  const release = await holdJobs(page);
  await page.goto("/previous-chat");
  await send(page, "最初の質問");
  await confirmChatRequirement(page);
  await expect(pendingTurn(page)).toBeVisible();
  await followLink(page, "conv-2");
  await expect(turns(page)).toHaveCount(1);
  await release();
  await expect(turns(page)).toHaveCount(1);
  await expect(turns(page)).toContainText("別の会話の質問");
});

for (const [way, move] of [
  ["リンク", (page: Page) => followLink(page, "conv-2")],
  ["会話の履歴", (page: Page) => openFromHistory(page, "別の会話")],
] as const)
  test(`確定の応答の前に${way}で移っても、移った先の確認に元の会話の処理中・失敗を出さない (#7309)`, async ({ page }) => {
    const { calls, requirement, open } = await setup(page);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/apply", async (route) => {
      await held;
      return route.fulfill({ status: 503, json: { error_messages: ["反映できません。"] } });
    });
    await open();
    await expect(turns(page)).toHaveCount(3);
    await send(page, "元の会話の質問");
    await confirmChatRequirement(page);
    await move(page);
    await expect(turns(page)).toHaveCount(1);
    await send(page, "移った先の質問");
    const confirm = requirementTurn(page).getByTestId("nl2sql-clarification-card-confirm");
    await expect(confirm).toBeEnabled();
    const settled = page.waitForResponse("**/apply");
    release();
    await settled;
    await expect(confirm).toBeEnabled();
    await expect(requirementTurn(page)).toContainText("移った先の質問");
    await expect(requirementTurn(page)).not.toContainText("反映できません。");
    expect(requirement.cancels).toBe(1);
    expect(calls.sends).toHaveLength(0);
  });

/** 実行の詳細から、今出している会話・分岐に戻るだけのリンク。送った質問・編集・モデルを残す（#7309）。 */
for (const jobId of ["q-3", ""]) {
  const link = jobId ? "今の分岐の実行のリンク" : "今の会話のリンク";
  const follow = async (page: Page) => {
    await followLink(page, "conv-1", jobId);
    await expect(page).toHaveURL(/\/previous-chat$/);
  };

  test(`${link}を開いても、確認の途中の質問と、送れなかった質問を残す (#7309)`, { tag: "@responsive" }, async ({ page }) => {
    const { calls, requirement, open } = await setup(page);
    let fail = true;
    await page.route("**/api/nl2sql/jobs", (route) => (fail ? route.fulfill(SEND_FAILED) : route.fallback()));
    await open();
    await expect(turns(page)).toHaveCount(3);
    await send(page, "続きの質問");
    await expect(requirementTurn(page).getByTestId("nl2sql-clarification-card-confirm")).toBeEnabled();
    await follow(page);
    await confirmChatRequirement(page);
    const resend = page.getByRole("button", { name: "再送信" });
    await expect(resend).toBeEnabled();
    expect(requirement.cancels).toBe(0);
    await follow(page);
    fail = false;
    await resend.click();
    await expect(turns(page)).toHaveCount(4);
    expect(calls.sends[0]).toMatchObject({ question: "続きの質問", previous_job_id: "q-3" });
  });

  test(`${link}を開いても、編集中の文と選んだモデルを残す (#7309)`, async ({ page }) => {
    const { open } = await setup(page);
    await open();
    await expect(turns(page)).toHaveCount(3);
    await chooseSelectFieldOption(page.getByRole("combobox", { name: "生成方法" }), "enterprise_ai_direct");
    await chooseChatModel(page, "モデル A");
    const model = page.getByTestId("chat-model-row").getByRole("combobox");
    await follow(page);
    await expect(model).toContainText("モデル A");
    await edit(page, 0).click();
    await composer(page).fill("長く書き直した質問");
    await follow(page);
    await expect(page.getByTestId("chat-question-edit")).toBeVisible();
    await expect(composer(page)).toHaveValue("長く書き直した質問");
    await expect(model).toContainText("モデル B");
  });
}

for (const response of [undefined, SEND_FAILED])
  test(`送信の途中に今の分岐のリンクを開いても、${response ? "送れなかった" : "送れた"}質問をそのまま出す (#7309)`, async ({ page }) => {
    const { open } = await setup(page);
    const release = await holdJobs(page, response);
    await open();
    await expect(turns(page)).toHaveCount(3);
    await send(page, "続きの質問");
    await confirmChatRequirement(page);
    await expect(pendingTurn(page)).toBeVisible();
    await followLink(page, "conv-1", "q-3");
    await expect(page).toHaveURL(/\/previous-chat$/);
    await expect(pendingTurn(page)).toContainText("続きの質問");
    await release();
    if (response) {
      await expect(page.getByRole("button", { name: "再送信" })).toBeEnabled();
      await expect(turns(page)).toHaveCount(3);
    } else {
      await expect(turns(page)).toHaveCount(4);
      await expect(turns(page).last()).toContainText("続きの質問");
      await expect(pendingTurn(page)).toHaveCount(0);
    }
  });

test("やり直しの送信中のリンクは、出している往復なら残し、外した後の往復なら離れる (#7309)", async ({ page }) => {
  const { calls, open } = await setup(page);
  const release = await holdJobs(page, SEND_FAILED);
  await open();
  await expect(turns(page)).toHaveCount(3);
  await edit(page, 1).click();
  await send(page, "言い換えた質問");
  await confirmChatRequirement(page);
  await expect(pendingTurn(page)).toBeVisible();
  await expect(turns(page)).toHaveCount(1);
  await followLink(page, "conv-1", "q-1");
  await expect(page).toHaveURL(/\/previous-chat$/);
  await expect(pendingTurn(page)).toContainText("言い換えた質問");
  await release();
  await expect(page.getByRole("button", { name: "再送信" })).toBeEnabled();
  await expect(turns(page)).toHaveCount(1);
  // やり直しで外した「3 つ目の質問」の実行を開いたら、元の分岐に移る。
  await followLink(page, "conv-1", "q-3");
  await expect(turns(page)).toHaveCount(3);
  await expect(pendingTurn(page)).toHaveCount(0);
  expect(calls.sends).toHaveLength(0);
});

test("会話の取り直しにも失敗しているとき、今の分岐のリンクを開いても、送れなかった質問を残す (#7309)", async ({ page }) => {
  const { calls, open } = await setup(page);
  let down = false;
  await page.route("**/api/nl2sql/jobs", (route) => (down ? route.fulfill(SEND_FAILED) : route.fallback()));
  await page.route("**/api/nl2sql/chats/conv-1**", (route) =>
    down && route.request().method() === "GET" ? route.fulfill(SEND_FAILED) : route.fallback(),
  );
  await open();
  await expect(turns(page)).toHaveCount(3);
  down = true;
  await send(page, "続きの質問");
  await confirmChatRequirement(page);
  const resend = page.getByRole("button", { name: "再送信" });
  await expect(resend).toBeEnabled();
  // 取り直しは再試行の後に失敗になる。読めていた往復は出したまま。
  await expect(page.getByTestId("sql-chat-conversation-error")).toBeVisible({ timeout: 20_000 });
  await expect(turns(page)).toHaveCount(3);
  await followLink(page, "conv-1", "q-3");
  await expect(page).toHaveURL(/\/previous-chat$/);
  await expect(pendingTurn(page)).toContainText("続きの質問");
  down = false;
  await page.getByTestId("sql-chat-conversation-error").getByRole("button", { name: "再試行" }).click();
  await expect(resend).toBeEnabled();
  await resend.click();
  await expect(turns(page)).toHaveCount(4);
  expect(calls.sends[0]).toMatchObject({ question: "続きの質問", previous_job_id: "q-3" });
});
