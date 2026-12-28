import { MockChatBranches, type BranchTurn } from "../../../platform/packages/ui/e2e/chat-branch-scenario";
import { checkChatHistorySearch, historySearchField, mockChatHistorySearch } from "../../../platform/packages/ui/e2e/chat-history-search-scenario";
import { mockChatModels } from "../../../platform/packages/ui/e2e/chat-model-scenario";
import { answerDownloadPlacement, downloadChat, mockChatDownloads } from "../../../platform/packages/ui/e2e/chat-download-scenario";
import { mockChatSharing, openReceivedChat, searchOnlyOwnChats, shareAndRevokeChat } from "../../../platform/packages/ui/e2e/chat-sharing-scenario";
import { expectChatToolbarActionsAdjacent } from "../../../platform/packages/ui/e2e/chat-toolbar-layout";
import { mockQuestionTemplates, replaceWithQuestionTemplate } from "../../../platform/packages/ui/e2e/question-templates-scenario";
import { chooseCategories, expectNoPageOverflow, mockAuthUser, mockCategories, mockLocalAuth, openChatHistory, selectSearchAnswerProfile } from "./_helpers";
import { expect, type Locator, type Page, test } from "./fixtures/test";

/** 過去の質問の編集とやり直し（会話の分岐。3 製品共通の部品。#7236）。desktop と mobile（375px）で実行する。 */
const envelope = (data: unknown) => ({ data, error_messages: [], warning_messages: [] });
const time = "2026-01-01T00:00:00Z";
const attachment = (id: string, name: string) => ({ attachment_id: id, file_name: name, kind: "csv", size_bytes: 24 });

async function setup(
  page: Page,
  { owned = true, running = false, failed = false, blocked = "", personal = [] }: {
    owned?: boolean; running?: boolean; failed?: boolean; blocked?: string;
    /** 個人用の資料も検索した質問（渡すと、検索できる個人用の資料がある利用者になる）。 */
    personal?: string[];
  } = {},
) {
  await mockLocalAuth(page);
  await mockChatModels(page);
  await page.route("**/api/personal-documents/usage", (route) => route.fulfill({
    json: envelope({ files: 1, total_bytes: 1, searchable_files: personal.length ? 1 : 0, max_files: 200, max_bytes: 1024 }),
  }));
  const server = new MockChatBranches(["1 つ目の質問", "2 つ目の質問", "3 つ目の質問"]);
  const calls = { reads: [] as (string | null)[], selects: [] as string[], sends: [] as Record<string, unknown>[] };
  const conversation = {
    id: "conv-1",
    search_answer_profile_id: "bv-1",
    title: "合成の会話",
    status: "ACTIVE",
    owned,
    message_count: 6,
    created_at: time,
    updated_at: time,
  };
  const other = { ...conversation, id: "conv-2", title: "別の会話", message_count: 2 };
  // 分岐の末端ごとに外している資料（続きの質問は、前の質問から引き継ぐ）。
  const excluded = new Map<string, object[]>();
  const base = { conversation_id: "conv-1", citations: [], guardrail_warnings: [], status: "COMPLETE", created_at: time };
  const question = (turn: BranchTurn) => {
    const [previous_branch_id, next_branch_id] = server.neighbours(turn.id);
    return {
      ...base,
      message_id: turn.id,
      role: "USER",
      content: turn.question,
      model: turn.id === "q-1" ? "model-b" : null,
      ...(turn.id === blocked ? { status: "ERROR", content: "安全チェックで止めました。" } : {}),
      previous_branch_id,
      next_branch_id,
      personal_documents: personal.includes(turn.id),
      filters: turn.id === "q-1" ? { large_category: "経理" } : {},
      ...(turn.id === "q-1" ? { attachments: [attachment("att-1", "合成の表.csv"), attachment("att-2", "期限切れ.csv")] } : {}),
    };
  };
  const answer = (turn: BranchTurn) => {
    const active = running && turn.id === server.turns.at(-1)?.id;
    return {
      ...base,
      message_id: `${turn.id}-answer`,
      role: "ASSISTANT",
      content: active ? "" : `「${turn.question}」の回答`,
      status: active ? "STREAMING" : failed && turn.id === server.turns.at(-1)?.id ? "ERROR" : "COMPLETE",
      model: null,
      reply_to_message_id: turn.id,
      citations: personal.includes(turn.id)
        ? [{ chunk_id: "p-1:0", document_id: "p-1", text: "合成の本文です。", score: 0.9, file_name: "合成のメモ.txt", metadata: { personal: true } }]
        : [],
    };
  };
  const detail = (id?: string) =>
    envelope({
      ...conversation,
      excluded_documents: excluded.get(server.path(id).at(-1)?.id ?? "") ?? [],
      messages: server.path(id).flatMap((turn) => [question(turn), answer(turn)]),
    });
  await page.route("**/api/chat/models", (route) => route.fulfill({ json: envelope([]) }));
  await page.route("**/api/search-answer-profiles**", (route) =>
    route.fulfill({
      json: envelope({
        items: [["bv-1", "プロファイル A"], ["bv-2", "プロファイル B"]].map(([id, name]) => (
          { id, name, description: "", status: "ACTIVE", knowledge_base_count: 1, created_at: time, updated_at: time })),
        total: 2,
        limit: 50,
        offset: 0,
        has_next: false,
      }),
    }),
  );
  await page.route("**/api/chat-attachments**", (route) => {
    const limits = { max_bytes: 1024, max_files: 5, ttl_hours: 24, accept: [".csv"], image_enabled: false, enabled: true };
    // 会話に残っている添付（もう 1 つは期限切れ）。
    const kept = new URL(route.request().url()).searchParams.has("conversation_id");
    return route.fulfill({ json: envelope({ items: kept ? [attachment("att-1", "合成の表.csv")] : [], limits }) });
  });
  await page.route("**/api/chat/conversations**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/chat/conversations")
      return route.fulfill({ json: envelope({ items: [conversation, other], total: 2, limit: 25, offset: 0, has_next: false, history_days: 90 }) });
    if (url.pathname.endsWith("/messages/stream")) {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      calls.sends.push(body);
      const turn = server.add(String(body.content), String(body.parent_message_id));
      excluded.set(turn.id, excluded.get(String(body.parent_message_id)) ?? []);
      const events: [string, unknown][] = [
        ["start", { conversation_id: "conv-1", user_message: question(turn), columns: [{ model_id: "m1", label: "MODEL 1" }] }],
        ["delta", { model_id: "m1", text: `「${turn.question}」の回答` }],
        ["done", { model_id: "m1", message_id: `${turn.id}-answer` }],
        ["all_done", { conversation_id: "conv-1" }],
      ];
      return route.fulfill({
        headers: { "content-type": "text/event-stream" },
        body: events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join(""),
      });
    }
    if (url.pathname.endsWith("/branch")) {
      const { message_id: id } = route.request().postDataJSON() as { message_id: string };
      calls.selects.push(id);
      server.select(id);
      return route.fulfill({ json: detail() });
    }
    if (url.pathname.endsWith("/excluded-documents/restore")) {
      excluded.set((route.request().postDataJSON() as { message_id: string }).message_id, []);
      return route.fulfill({ json: envelope([]) });
    }
    if (url.pathname.endsWith("/cancel")) return route.fulfill({ json: envelope(null) });
    if (url.pathname === "/api/chat/conversations/conv-2") {
      const turn = { id: "other-1", parentId: null, question: "別の会話の質問" };
      return route.fulfill({ json: envelope({ ...other, excluded_documents: [], messages: [question(turn), answer(turn)] }) });
    }
    if (url.pathname !== "/api/chat/conversations/conv-1") return route.fallback();
    const id = url.searchParams.get("message_id")?.replace("-answer", "");
    calls.reads.push(id ?? null);
    return route.fulfill({ json: detail(id) });
  });
  return { server, calls, excluded, conversation, other, open: () => page.goto("/previous-chat?search_answer_profile_id=bv-1&conversation_id=conv-1") };
}

const composer = (page: Page) => page.getByRole("textbox", { name: "質問", exact: true });
const turns = (page: Page) => page.getByRole("log").getByRole("article");
const edit = (page: Page, index: number) =>
  turns(page).nth(index).getByRole("button", { name: "編集してやり直す" });

async function send(page: Page, question: string) {
  await composer(page).fill(question);
  await page.getByRole("button", { name: "送信", exact: true }).click();
}

test("1 つ目の質問をやり直しても元のやり取りが残り、最後に使った分岐を開き直す", { tag: "@responsive" }, async ({ page }) => {
  const { calls, open } = await setup(page);
  await open();
  await expect(turns(page)).toHaveCount(3);
  await composer(page).fill("書きかけの質問");
  await edit(page, 0).click();
  // 質問・添付・モデルが入力欄に戻り、期限切れの添付は理由を示す。
  await expect(composer(page)).toHaveValue("1 つ目の質問");
  await expect(composer(page)).toBeFocused();
  await expect(page.getByTestId("chat-model-row").getByRole("combobox")).toContainText("モデル B");
  await expect(page.getByTestId("chat-question-edit")).toContainText("添付（期限切れ.csv）は期限切れなどで戻せません");
  await expectNoPageOverflow(page);
  // 案内と添付で入力欄が高くなっても、会話の欄が残って入力欄に重ならず、送信のボタンが切れない（375px）。
  const box = (locator: Locator) => locator.evaluate((element) => element.getBoundingClientRect().toJSON() as DOMRect);
  const panel = page.getByRole("region", { name: "チャット", exact: true });
  const log = await box(panel.getByRole("log"));
  expect(log.height).toBeGreaterThan(100);
  expect((await box(page.getByTestId("chat-question-edit"))).top).toBeGreaterThanOrEqual(log.bottom);
  expect((await box(panel.getByRole("button", { name: "送信", exact: true }))).bottom).toBeLessThanOrEqual((await box(panel)).bottom);
  await send(page, "言い換えた質問");
  await expect(turns(page)).toHaveCount(1);
  await expect(turns(page)).toContainText("言い換えた質問");
  await expect.poll(() => calls.sends).toHaveLength(1);
  expect(calls.sends[0]).toMatchObject({
    parent_message_id: "root",
    model_ids: ["model-b"],
    attachment_ids: ["att-1"],
  });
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
  await expect.poll(() => calls.sends).toHaveLength(2);
  expect(calls.sends[1]).toMatchObject({ parent_message_id: "q-3" });
  await page.reload();
  await expect(turns(page)).toHaveCount(4);
});

test("編集をやめると、入力欄を編集の前に戻す", async ({ page }) => {
  const { calls, open } = await setup(page);
  await open();
  await expect(turns(page)).toHaveCount(3);
  await composer(page).fill("書きかけの質問");
  await edit(page, 0).click();
  await expect(composer(page)).toHaveValue("1 つ目の質問");
  await page.getByRole("button", { name: "編集をやめる" }).click();
  await expect(composer(page)).toHaveValue("書きかけの質問");
  await page.getByRole("button", { name: "送信", exact: true }).click();
  await expect(turns(page)).toHaveCount(4);
  await expect.poll(() => calls.sends).toHaveLength(1);
  expect(calls.sends[0]).toMatchObject({ parent_message_id: "q-3" });
  expect(calls.sends[0].attachment_ids).toBeUndefined();
});

test("編集すると元の質問の分類とテンプレートの文で送り、やめると編集の前の分類に戻す", { tag: "@responsive" }, async ({ page }) => {
  await mockQuestionTemplates(page);
  const { calls, open } = await setup(page);
  await mockCategories(page);
  await open();
  const category = page.getByTestId("chat-category-button");
  await category.click();
  const sheet = page.getByRole("dialog", { name: "文書の分類で絞り込む" });
  await chooseCategories(sheet, "大分類", "総務");
  await sheet.getByRole("button", { name: "完了", exact: true }).click();
  await edit(page, 0).click();
  await expect(category).toHaveText("分類: 経理");
  await page.getByRole("button", { name: "編集をやめる" }).click();
  await expect(category).toHaveText("分類: 総務");
  // 分類の無い質問を編集すると、外れる。
  await edit(page, 1).click();
  await expect(category).toHaveText("分類: すべて");
  await edit(page, 0).click();
  const body = await replaceWithQuestionTemplate(page, expect);
  await expect(page.getByTestId("chat-question-edit")).toBeVisible();
  await page.getByRole("button", { name: "送信", exact: true }).click();
  await expect.poll(() => calls.sends).toHaveLength(1);
  expect(calls.sends[0]).toMatchObject({ content: body, parent_message_id: "root", filters: { large_category: "経理" } });
  await expect(turns(page)).toHaveCount(1);
  await expectNoPageOverflow(page);
});

test("別のタブで分岐を変えても、出している分岐のまま続ける", async ({ page }) => {
  const { server, calls, open } = await setup(page);
  await open();
  await expect(turns(page)).toHaveCount(3);
  server.add("別のタブのやり直し", "root");
  await send(page, "続きの質問");
  await expect(turns(page)).toHaveCount(4);
  await expect.poll(() => calls.sends).toHaveLength(1);
  expect(calls.sends[0]).toMatchObject({ parent_message_id: "q-3" });
  await expect.poll(() => calls.reads.at(-1)).toBe("q-5");
  await expect(turns(page).last()).toContainText("続きの質問");
});

test("回答の作成中でも、別の分岐へ切り替えられる", async ({ page }) => {
  const { server, open } = await setup(page, { running: true });
  server.add("やり直した質問", "root");
  await open();
  await expect(turns(page)).toHaveCount(1);
  // 作成中は編集を始められない。
  await expect(edit(page, 0)).toBeDisabled();
  await page.getByRole("button", { name: "前の質問を表示" }).click();
  await expect(turns(page)).toHaveCount(3);
  // 作成中の取り直しで、前の分岐に戻らない。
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

test("実行の詳細やフィードバックから、その質問の分岐を開く。再読込では最後に使った分岐に戻る", async ({ page }) => {
  const { server, calls } = await setup(page);
  server.add("やり直した質問", "root");
  await page.goto("/previous-chat?search_answer_profile_id=bv-1&conversation_id=conv-1#message-q-2-answer");
  await expect(turns(page)).toHaveCount(3);
  await expect(page.locator("#message-q-2-answer")).toBeInViewport();
  expect(calls.selects).toEqual([]);
  // 一度開いたリンクは URL から外す（やり直した後の再読込で、リンクの分岐に戻さない）。
  await expect(page).toHaveURL(/conversation_id=conv-1$/);
  // 続きを送ると末尾を出し、リンクの回答へ引き戻さない。
  await send(page, "続きの質問");
  await expect(turns(page)).toHaveCount(4);
  await expect(turns(page).last()).toContainText("「続きの質問」の回答");
  await expect(turns(page).last().getByText("「続きの質問」の回答")).toBeInViewport();
  await edit(page, 0).click();
  await send(page, "言い換えた質問");
  await expect(turns(page)).toHaveCount(1);
  await page.reload();
  await expect(turns(page)).toHaveCount(1);
  await expect(turns(page)).toContainText("言い換えた質問");
});

test("往復の数が同じ分岐へのリンクでも、その回答を出す", async ({ page }) => {
  // 会話の欄に全部の往復が収まらない高さにする。
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 480 });
  const { server } = await setup(page);
  for (const parent of ["root", "q-4", "q-5"]) server.add("やり直した会話の質問", parent);
  // 分岐の内容は、URL からリンクを外した後に届く。
  await page.route(/\/conversations\/conv-1\?.*q-1-answer/, async (route) => {
    await page.waitForTimeout(800);
    await route.fallback();
  });
  await page.goto("/previous-chat?search_answer_profile_id=bv-1&conversation_id=conv-1#message-q-1-answer");
  await expect(turns(page).first()).toContainText("1 つ目の質問");
  await expect(page.locator("#message-q-1-answer")).toBeInViewport();
  await send(page, "続きの質問");
  await expect(turns(page).last()).toContainText("「続きの質問」の回答");
  // 会話の欄は末尾のまま（狭い画面では、送信のボタンへ動いたページの上にある）。
  await expect
    .poll(() => page.getByRole("log").evaluate((log) => log.scrollHeight - log.scrollTop - log.clientHeight))
    .toBeLessThan(2);
});

test("分岐の切り替えが終わるまで、質問を送らない", async ({ page }) => {
  const { server, calls, open } = await setup(page);
  server.add("やり直した質問", "root");
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/chat/conversations/conv-1/branch", async (route) => {
    await held;
    await route.fallback();
  });
  await open();
  await expect(turns(page)).toHaveCount(1);
  await page.getByRole("button", { name: "前の質問を表示" }).click();
  await composer(page).fill("続きの質問");
  await composer(page).press("Enter");
  await expect(page.getByRole("button", { name: "送信", exact: true })).toHaveAttribute("aria-disabled", "true");
  expect(calls.sends).toEqual([]);
  release();
  await expect(turns(page)).toHaveCount(3);
  await composer(page).press("Enter");
  await expect.poll(() => calls.sends[0]).toMatchObject({ content: "続きの質問", parent_message_id: "q-3" });
});

test("編集中は、失敗した回答の質問をもう一度送れない", async ({ page }) => {
  const { open } = await setup(page, { failed: true });
  await open();
  const retry = page.getByRole("button", { name: "もう一度送信" });
  await expect(retry).toBeVisible();
  await edit(page, 0).click();
  await expect(composer(page)).toHaveValue("1 つ目の質問");
  await expect(retry).toHaveCount(0);
  await page.getByRole("button", { name: "編集をやめる" }).click();
  await expect(retry).toBeVisible();
});

test("編集中は、送れなかった質問を再送信できない", async ({ page }) => {
  const { open } = await setup(page);
  await page.route("**/messages/stream", (route) =>
    route.fulfill({ status: 503, json: { data: null, error_messages: ["送れませんでした。"], warning_messages: [] } }),
  );
  await open();
  await expect(turns(page)).toHaveCount(3);
  await send(page, "続きの質問");
  const resend = page.getByTestId("chat-send-failure").getByRole("button");
  await expect(resend).toBeEnabled();
  await edit(page, 0).click();
  await expect(resend).toBeDisabled();
  await page.getByRole("button", { name: "編集をやめる" }).click();
  await expect(resend).toBeEnabled();
});

test("安全チェックで止めた質問は、保存用の文しか無いので編集できない", async ({ page }) => {
  const { open } = await setup(page, { blocked: "q-3" });
  await open();
  await expect(turns(page)).toHaveCount(3);
  await expect(edit(page, 1)).toBeVisible();
  await expect(edit(page, 2)).toHaveCount(0);
});

/** 回答の配信を、質問を受け付けた所（`start`）で止める。 */
async function holdAnswers(page: Page) {
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.includes("/messages/stream")) return original(input, init);
      const start = (await (await original(input, init)).text()).split("\n\n")[0] + "\n\n";
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(start));
          init?.signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    };
  });
}

for (const stopped of [true, false]) {
  test(`${stopped ? "停止した質問" : "回答の作成中"}で資料を戻すと、次の質問の検索に使う`, async ({ page }) => {
    await holdAnswers(page);
    const { calls, excluded, open } = await setup(page);
    excluded.set("q-3", [{ document_id: "doc-b", file_name: "合成の一覧.txt" }]);
    await open();
    const notice = page.getByTestId("chat-excluded-sources");
    await expect(notice).toBeVisible();
    await send(page, "止める質問");
    await expect(turns(page)).toHaveCount(4);
    // 質問が会話に入った（編集できる）。
    await expect(turns(page).last()).toContainText("止める質問");
    await expect.poll(() => calls.sends).toHaveLength(1);
    const stop = page.getByRole("button", { name: "停止", exact: true });
    await page.waitForTimeout(300);
    if (stopped) await stop.click();
    await notice.getByRole("button", { name: "一覧を開く", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "戻す", exact: true }).click();
    await expect(notice).toHaveCount(0);
    if (!stopped) await stop.click();
    await send(page, "次の質問");
    await expect.poll(() => calls.sends).toHaveLength(2);
    expect(calls.sends[1]).toMatchObject({ parent_message_id: "q-4" });
    expect(excluded.get("q-5")).toEqual([]);
  });
}

test("編集中にリンクで別の会話を開くと、書きかけの質問と分類に戻る", { tag: "@responsive" }, async ({ page }) => {
  const { open } = await setup(page);
  await mockCategories(page);
  await open();
  await expect(turns(page)).toHaveCount(3);
  await composer(page).fill("書きかけの質問");
  await edit(page, 0).click();
  await expect(page.getByTestId("chat-category-button")).toHaveText("分類: 経理");
  await page.goto("/previous-chat?search_answer_profile_id=bv-1&conversation_id=conv-2");
  await expect(turns(page)).toContainText("別の会話の質問");
  await expect(composer(page)).toHaveValue("書きかけの質問");
  await expect(page.getByTestId("chat-category-button")).toHaveText("分類: すべて");
  await expect(page.getByTestId("chat-question-edit")).toHaveCount(0);
});

test("編集中に検索・回答プロファイルを変えると、書きかけの質問に戻り、前のプロファイルの分類は残さない", async ({ page }) => {
  const { open } = await setup(page);
  await mockCategories(page);
  await open();
  await expect(turns(page)).toHaveCount(3);
  const category = page.getByTestId("chat-category-button");
  await category.click();
  const sheet = page.getByRole("dialog", { name: "文書の分類で絞り込む" });
  await chooseCategories(sheet, "大分類", "総務");
  await sheet.getByRole("button", { name: "完了", exact: true }).click();
  await composer(page).fill("書きかけの質問");
  await edit(page, 0).click();
  await selectSearchAnswerProfile(page, "プロファイル B");
  await expect(turns(page)).toHaveCount(0);
  await expect(composer(page)).toHaveValue("書きかけの質問");
  await expect(category).toHaveText("分類: すべて");
});

test("リンクで開いた分岐は、履歴から開き直すと最後に使った分岐に戻る", { tag: "@responsive" }, async ({ page }) => {
  const { server } = await setup(page);
  server.add("やり直した質問", "root");
  await page.goto("/previous-chat?search_answer_profile_id=bv-1&conversation_id=conv-1#message-q-2-answer");
  await expect(turns(page)).toHaveCount(3);
  await (await openChatHistory(page)).getByRole("button", { name: /^別の会話/ }).click();
  await expect(turns(page)).toContainText("別の会話の質問");
  await (await openChatHistory(page)).getByRole("button", { name: /^合成の会話/ }).click();
  await expect(turns(page)).toHaveCount(1);
  await expect(turns(page)).toContainText("やり直した質問");
});

test("「個人用の資料も検索」は、編集すると元の質問のものになり、やめる・別の会話へ移ると戻る（#7274）", { tag: "@responsive" }, async ({ page }) => {
  const { calls, open } = await setup(page, { personal: ["q-2"] });
  await open();
  const toggle = page.getByRole("switch", { name: "個人用の資料も検索" });
  await expect(toggle).toBeChecked();
  await edit(page, 0).click();
  await expect(toggle).not.toBeChecked();
  await page.getByRole("button", { name: "編集をやめる" }).click();
  await expect(toggle).toBeChecked();
  // オフにしていても、使った質問の編集ではオンになる。
  await toggle.click();
  await edit(page, 1).click();
  await expect(toggle).toBeChecked();
  await page.goto("/previous-chat?search_answer_profile_id=bv-1&conversation_id=conv-2");
  await expect(turns(page)).toContainText("別の会話の質問");
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await open();
  await edit(page, 0).click();
  await expect(toggle).not.toBeChecked();
  await expectNoPageOverflow(page);
  await selectSearchAnswerProfile(page, "プロファイル B");
  await expect(toggle).toBeChecked();
  await open();
  await edit(page, 0).click();
  await send(page, "言い換えた質問");
  await expect.poll(() => calls.sends).toHaveLength(1);
  expect(calls.sends[0]).toMatchObject({ parent_message_id: "root", include_personal_documents: false });
});

test("個人用の資料の印と引用は、使った分岐の回答にだけ付く（#7274）", { tag: "@responsive" }, async ({ page }) => {
  const { server, open } = await setup(page, { personal: ["q-1"] });
  server.add("やり直した質問", "root");
  await open();
  await expect(turns(page)).toHaveCount(1);
  const used = page.getByTestId("chat-personal-documents");
  const evidence = page.locator("summary").filter({ hasText: "AI に渡した 1 件" });
  await expect(used).toHaveCount(0);
  await expect(evidence).toHaveCount(0);
  await page.getByRole("button", { name: "前の質問を表示" }).click();
  await expect(turns(page)).toHaveCount(3);
  await expect(turns(page).first().getByTestId("chat-personal-documents")).toBeVisible();
  await evidence.click();
  await expect(turns(page).first().getByText("個人用", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "次の質問を表示" }).click();
  await expect(turns(page)).toHaveCount(1);
  await expect(used).toHaveCount(0);
  await expect(evidence).toHaveCount(0);
});

test("会話の履歴を検索し、別の分岐にある一致を開く（#7301）", { tag: "@responsive" }, async ({ page }) => {
  const { server, calls, conversation, other, open } = await setup(page);
  // 最後に使った分岐には「3 つ目の質問」が無い。
  server.add("言い換えた質問", "root");
  const excerpt = "3 つ目の質問の説明です";
  const searches = await mockChatHistorySearch(
    page,
    "/api/chat/conversations",
    {
      "3 つ目": [
        { item: conversation, excerpt, excerptRanges: [[0, 4]], itemId: "q-3-answer" },
        { item: other, titleRanges: [[0, 2]] },
      ],
      "3": [{ item: other, excerpt: "遅れて届いた結果です", excerptRanges: [[0, 1]] }],
    },
    { "3": 1_500 },
  );
  await open();
  await expect(turns(page)).toHaveCount(1);
  const history = await openChatHistory(page);
  const toggle = page.getByTestId("chat-history-toggle");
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
    "/api/chat/conversations/conv-1/export?format=docx&message_id=q-3",
    "/api/chat/conversations/conv-1/messages/q-2-answer/export?format=xlsx",
  ]);
  downloads.fail = true;
  await whole.click();
  await page.getByRole("menuitem", { name: "Excel", exact: true }).click();
  await expect(page.getByText("ダウンロードできませんでした", { exact: true })).toBeVisible();
  await expect(whole).toBeEnabled();
  await expectNoPageOverflow(page);
});

test("回答の作成中は、会話全体の「ダウンロード」を押せず、作成中の回答には出さない（#7302）", async ({ page }) => {
  const { open } = await setup(page, { running: true });
  await open();
  await expect(turns(page)).toHaveCount(3);
  await expect(page.getByRole("button", { name: "ダウンロード（会話全体）" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "ダウンロード（この回答）" })).toHaveCount(2);
});

test("会話の欄が低くても、回答の「ダウンロード」のメニューは切れない（#7302）", { tag: "@responsive" }, async ({ page }) => {
  const { open } = await setup(page);
  await open();
  await expect(turns(page)).toHaveCount(3);
  const button = turns(page).nth(1).getByRole("button", { name: "ダウンロード（この回答）" });
  // 上にも下にもメニューの高さの空きが無い、会話の欄の中央に置く。
  await button.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await button.click();
  const menu = page.getByRole("menu", { name: "ダウンロード（この回答）" });
  await expect(menu).toBeInViewport({ ratio: 1 });
  await expect(menu).not.toHaveAttribute("data-floating-menu-constrained", "true");
});

const sharedMessage = (message_id: string, role: string, content: string, values = {}) => ({
  conversation_id: "shared-2",
  message_id,
  role,
  content,
  citations: [],
  guardrail_warnings: [],
  status: "COMPLETE",
  created_at: time,
  ...values,
});
// 見られない資料 2 つの行を伏せた回答。表の出典の番号は、伏せた行も数えて根拠の行と結ぶ。
const SHARED_ANSWER = [
  "合成の結論です。",
  "",
  "| 項目 | 値 | 出典 |",
  "| --- | --- | --- |",
  "| 合成の項目 | 12 | [1][2][3] |",
  "根拠：（権限の無い根拠 1）",
  "根拠：（権限の無い根拠 2）",
  "根拠：合成の手引き.pdf p.3",
].join("\n");
const SHARED_DETAIL = {
  id: "shared-2",
  search_answer_profile_id: "bv-1",
  title: "共有された合成の会話",
  status: "ACTIVE",
  owned: false,
  message_count: 4,
  created_at: time,
  updated_at: time,
  excluded_documents: [],
  messages: [
    sharedMessage("s-1", "USER", "共有された 1 つ目の質問"),
    sharedMessage("s-1-answer", "ASSISTANT", SHARED_ANSWER, {
      reply_to_message_id: "s-1",
      withheld_evidence_count: 2,
      citations: [{ chunk_id: "d-1:0", document_id: "d-1", text: "見られる資料の抜粋です。", score: 0.9, file_name: "合成の手引き.pdf", metadata: { page_start: 3, answer_citation_lines: [3], answer_citation_provenance: "child" } }],
    }),
    sharedMessage("s-2", "USER", "共有された 2 つ目の質問"),
    sharedMessage("s-2-answer", "ASSISTANT", "回答を作れませんでした。", { reply_to_message_id: "s-2", status: "ERROR" }),
  ],
};

test("自分の会話を選んだ人に共有し、取り消す（#7303）", { tag: "@responsive" }, async ({ page }) => {
  const { open } = await setup(page);
  const sharing = await mockChatSharing(page, null);
  await open();
  await expect(turns(page)).toHaveCount(3);
  // 上端の行の幅が中くらいのときも、操作のボタンは 1 行にそろう（会話の履歴を開いた 1024px・768px）。
  const size = page.viewportSize()!;
  for (const width of [1024, 768]) {
    await page.setViewportSize({ width, height: 900 });
    if (width === 1024) await openChatHistory(page);
    await expect(() => expectChatToolbarActionsAdjacent(page, expect)).toPass({ timeout: 5_000 });
  }
  await page.setViewportSize(size);
  await shareAndRevokeChat(page, expect);
  // 画面に出ている最後の質問までを共有する。
  const base = "/api/chat-shares/conv-1";
  expect(sharing.requests.filter(({ call }) => !call.startsWith("GET"))).toEqual([
    { call: `POST ${base}/users`, body: { user_uuids: ["user-a"], turn_id: "q-3" } },
    { call: `POST ${base}/refresh`, body: { turn_id: "q-3" } },
    { call: `DELETE ${base}/users/user-b` },
  ]);
  await expectNoPageOverflow(page);
});

test("検索欄は自分の会話のタブだけに出し、共有された会話を混ぜない（#7303）", { tag: "@responsive" }, async ({ page }) => {
  const { conversation, open } = await setup(page);
  const query = "3 つ目";
  const excerpt = "3 つ目の質問の説明です";
  const searches = await mockChatHistorySearch(page, "/api/chat/conversations", {
    [query]: [{ item: conversation, excerpt, itemId: "q-3-answer" }],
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
  await expectNoPageOverflow(page);
});

test("共有された会話は閲覧だけで、取り消された後は中身を出さない（#7303）", { tag: "@responsive" }, async ({ page }) => {
  const { open } = await setup(page);
  const sharing = await mockChatSharing(page, SHARED_DETAIL);
  await mockAuthUser(page, { permissions: ["menu.chat"], allowed_search_answer_profile_ids: ["bv-1"], allowed_knowledge_base_ids: ["kb-1"] });
  await open();
  await expect(turns(page)).toHaveCount(3);
  // 「チャットの共有」の権限が無い人には、共有の操作を出さない。
  await expect(page.getByTestId("chat-share-open")).toHaveCount(0);
  await openReceivedChat(page, expect);
  const shown = page.getByTestId("shared-chat-turn");
  await expect(shown.nth(0)).toContainText("合成の結論です。");
  await expect(shown.nth(1)).toContainText("回答を作れませんでした。");
  await expect(shown.nth(1)).not.toContainText("もう一度送信してください");
  // 回答の表は見えるが、全件の画面からも持ち出せない。
  await shown.nth(0).getByRole("button", { name: "すべての行を見る" }).click();
  // 狭い画面では、閉じた会話の履歴の dialog も残っている。
  const sheet = page.locator("[role=dialog][data-state=open]");
  await expect(sheet).toContainText("合成の項目");
  await expect(sheet.getByRole("button", { name: /ダウンロード/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  // 表の [3] は、伏せた行の後ろの資料を開く。
  await shown.nth(0).getByRole("link", { name: /^\[3\]/ }).click();
  await expect(sheet).toContainText("合成の手引き.pdf");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expectNoPageOverflow(page);

  sharing.revoked = true;
  await page.goto("/previous-chat");
  await expect(page.getByTestId("shared-chat-error")).toContainText("会話が見つかりません。");
  await expect(shown).toHaveCount(0);
  // 自分の会話へ戻ると、続きを質問できる。
  await openChatHistory(page);
  await page.getByTestId("chat-history").getByRole("tab", { name: "自分の会話" }).click();
  await page.getByTestId("chat-history").getByText("合成の会話", { exact: true }).click();
  await expect(composer(page)).toBeVisible();
  await expect(turns(page)).toHaveCount(3);
});
