import { chooseChatModel, mockChatModels } from "../../../platform/packages/ui/e2e/chat-model-scenario";
import { inspectTraceStep } from "../../../platform/packages/ui/e2e/trace-explorer";
import {timelineSnapshot, timelineTypography} from "../../../platform/packages/ui/e2e/timeline-snapshot";
import { findIconTextMisalignment } from "../../../platform/packages/ui/e2e/layout-checks";
import { renderedFontsForSelector, waitForCjkFallbackFaces } from "../../../platform/packages/ui/e2e/font-checks";

import { expect, type Locator, type Page, test } from "./fixtures/test";
import {
  answerSpans,
  installTraceRecorder,
  mockTraceApi,
  ragSpan,
  savedSpanProgress,
  SPAN_TRACE_ID,
  traceSnapshotJson,
  traceSse,
  type ChatProgressEventJson,
} from "./_chat-progress";

import {
  chooseCategories,
  expectNoPageOverflow,
  mockCategories,
  mockDatabaseReady,
  mockLocalAuth,
  openAnswerProcessDetails,
  openChatHistory,
  selectSearchAnswerProfile,
} from "./_helpers";

import { firstAnswer, limitFileNames, limitSnapshot, nextAnswer, originalHits, reviewQuestion } from "../../../platform/packages/ui/e2e/file-review-scenario";

const searchAnswerProfile = {
  id: "bv-1",
  name: "経理アシスタント",
  description: "経費の相談",
  status: "ACTIVE",
  knowledge_base_count: 1,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const citationChunk = {
  document_id: "d1",
  chunk_id: "ch1",
  text: "経費の上限は 10 万円です。",
  score: 0.91,
  rerank_score: 0.82,
  file_name: "経費規程.pdf",
  category_name: null,
  // 回答エンジンは回答に使った根拠かを記録する（#1208）。
  metadata: { evidence_model_used: true },
};

const userMessage = {
  message_id: "u1",
  conversation_id: "conv-1",
  role: "USER",
  content: "経費の上限は？",
  model: null,
  citations: [],
  guardrail_warnings: [],
  trace_id: null,
  status: "COMPLETE",
  reply_to_message_id: null,
  created_at: "2026-01-01T00:00:00Z",
};

const assistantMessage = {
  message_id: "a1",
  conversation_id: "conv-1",
  role: "ASSISTANT",
  content: "経費の上限は 10 万円です。",
  model: "m1",
  citations: [citationChunk],
  guardrail_warnings: [],
  trace_id: "t1",
  status: "COMPLETE",
  reply_to_message_id: "u1",
  created_at: "2026-01-01T00:00:01Z",
};

const comparisonReplies = [
  {
    ...assistantMessage,
    message_id: "a-model-1",
    model: "xai.grok-4.3",
    content: "経費の上限は 10 万円です。申請前に承認者を確認してください。",
    citations: [{ ...citationChunk, chunk_id: "ch-model-1" }],
  },
  {
    ...assistantMessage,
    message_id: "a-model-2",
    model: "google.gemini-2.5-pro",
    content: "規程上の上限額は 10 万円です。例外申請には追加承認が必要です。",
    citations: [{ ...citationChunk, chunk_id: "ch-model-2" }],
  },
  {
    ...assistantMessage,
    message_id: "a-model-3",
    model: "cohere.command-a",
    content: "通常の経費上限は 10 万円で、超過する場合は事前申請が必要です。",
    citations: [{ ...citationChunk, chunk_id: "ch-model-3" }],
  },
];

const sseStart = `event: start\ndata: ${JSON.stringify({
  conversation_id: "conv-1",
  user_message: userMessage,
  columns: [{ model_id: "m1", label: "MODEL 1" }],
})}\n\n`;

const sseBody = [
  sseStart,
  `event: delta\ndata: ${JSON.stringify({ model_id: "m1", text: "経費の上限は 10 万円です。" })}\n\n`,
  `event: metadata\ndata: ${JSON.stringify({ model_id: "m1", message_id: "a1", trace_id: "t1", elapsed_ms: 5, guardrail_warnings: [] })}\n\n`,
  `event: citations\ndata: ${JSON.stringify({ model_id: "m1", citations: [citationChunk] })}\n\n`,
  `event: done\ndata: ${JSON.stringify({ model_id: "m1", message_id: "a1" })}\n\n`,
  `event: all_done\ndata: ${JSON.stringify({ conversation_id: "conv-1" })}\n\n`,
].join("");

function pageEnvelope<T>(items: T[]) {
  return {
    data: { items, total: items.length, limit: 50, offset: 0, has_next: false },
    error_messages: [],
    warning_messages: [],
  };
}

function conversationDetail(messages: object[], title: string | null = null) {
  return {
    id: "conv-1",
    search_answer_profile_id: "bv-1",
    title,
    status: "ACTIVE",
    message_count: messages.length,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:02Z",
    messages,
  };
}

type ConversationListMode = "ready" | "loading" | "error";

async function mockChat(
  page: Page,
  conversationListMode: ConversationListMode = "ready",
  initialMessages: object[] = [],
  options: {
    initialTitle?: string | null;
    renameFails?: boolean;
    streamBody?: string;
    /** 送信の後に会話が返すメッセージ（既定は質問と完了した回答）。 */
    sentMessages?: object[];
    /** 会話の作成（POST /api/chat/conversations）を失敗させる。 */
    createFails?: boolean;
  } = {}
): Promise<() => void> {
  let sent = false;
  let created = initialMessages.length > 0;
  let conversationTitle =
    options.initialTitle ?? (initialMessages.length > 0 ? userMessage.content : null);
  let releaseConversationList: () => void = () => undefined;
  const conversationListReady =
    conversationListMode === "loading"
      ? new Promise<void>((resolve) => {
          releaseConversationList = resolve;
        })
      : Promise.resolve();

  await mockDatabaseReady(page);
  await mockLocalAuth(page);
  // 配信の中の span の記録の印（`traceSse`）を、回答の trace の API が返す（#3226）。
  await installTraceRecorder(page);
  await page.route("**/api/search-answer-profiles**", (route) =>
    route.fulfill({ json: pageEnvelope([searchAnswerProfile]) })
  );
  await page.route("**/api/chat/models", (route) =>
    route.fulfill({ json: { data: [], error_messages: [], warning_messages: [] } })
  );
  let feedbackItems: Record<string, unknown>[] = [];
  await page.route("**/api/feedback**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/api/feedback/current") {
      await route.fulfill({
        json: { data: feedbackItems, error_messages: [], warning_messages: [] },
      });
      return;
    }
    if (request.method() === "POST") {
      const payload = request.postDataJSON() as Record<string, unknown>;
      feedbackItems = [
        {
          feedback_id: "feedback-1",
          created_at: "2026-07-01T00:00:00Z",
          ...payload,
        },
      ];
      await route.fulfill({
        json: {
          data: { feedback_id: "feedback-1", ...payload },
          error_messages: [],
          warning_messages: [],
        },
      });
      return;
    }
    await route.fallback();
  });

  await page.route("**/api/chat/conversations**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const trace = /\/messages\/([^/]+)\/trace$/.exec(path);
    if (trace) {
      // 回答の trace の API（共通の span の表の snapshot。#3226）。mock のメッセージの `progress` は表の span を段の
      // イベントにしたもの（会話の取得は処理の経過を返さない）。
      const messages = sent ? (options.sentMessages ?? [userMessage, assistantMessage]) : initialMessages;
      const message = messages.find((item) => (item as { message_id?: string }).message_id === trace[1]) as
        | { progress?: ChatProgressEventJson[] }
        | undefined;
      await route.fulfill({ json: traceSnapshotJson(message?.progress ?? []) });
      return;
    }
    if (path.endsWith("/messages/stream")) {
      sent = true;
      created = true;
      conversationTitle = userMessage.content;
      await route.fulfill({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: options.streamBody ?? sseBody,
      });
      return;
    }
    if (path === "/api/chat/conversations") {
      if (request.method() === "POST") {
        if (options.createFails) {
          await route.fulfill({
            status: 500,
            json: { data: null, error_messages: ["検索・回答プロファイルを利用できません。"], warning_messages: [] },
          });
          return;
        }
        created = true;
        await route.fulfill({
          json: {
            data: conversationDetail([], conversationTitle),
            error_messages: [],
            warning_messages: [],
          },
        });
        return;
      }
      if (conversationListMode === "error") {
        await route.fulfill({
          status: 500,
          json: { data: null, error_messages: ["会話一覧を読み込めませんでした。"], warning_messages: [] },
        });
        return;
      }
      await conversationListReady;
      const messages = sent ? (options.sentMessages ?? [userMessage, assistantMessage]) : initialMessages;
      const summaries = created
        ? [{ ...conversationDetail(messages, conversationTitle), messages: undefined }]
        : [];
      await route.fulfill({ json: pageEnvelope(summaries) });
      return;
    }
    if (request.method() === "DELETE") {
      created = false;
      sent = false;
      await route.fulfill({ json: { data: null, error_messages: [], warning_messages: [] } });
      return;
    }
    if (request.method() === "PATCH") {
      if (options.renameFails) {
        await route.fulfill({
          status: 500,
          json: {
            data: null,
            error_messages: [
              "会話名を変更できませんでした。入力内容を確認して再試行してください。",
            ],
            warning_messages: [],
          },
        });
        return;
      }
      conversationTitle = (request.postDataJSON() as { title: string }).title;
      await route.fulfill({
        json: {
          data: { ...conversationDetail([], conversationTitle), messages: undefined },
          error_messages: [],
          warning_messages: [],
        },
      });
      return;
    }
    // GET /api/chat/conversations/{id}
    const messages = sent ? (options.sentMessages ?? [userMessage, assistantMessage]) : initialMessages;
    await route.fulfill({
      json: {
        data: conversationDetail(messages, conversationTitle),
        error_messages: [],
        warning_messages: [],
      },
    });
  });

  return releaseConversationList;
}

/** 会話の履歴は既定で閉じ、チャットが本文の幅いっぱいに出る（#664）。 */
async function expectChatWorkspaceLayout(page: Page, mode: "desktop" | "mobile") {
  const main = page.getByRole("main");
  const chat = page.getByRole("region", { name: "チャット" });
  await expect(page.getByTestId("chat-history-toggle")).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByTestId("chat-history")).toBeHidden();
  const [mainBox, chatBox] = await Promise.all([main.boundingBox(), chat.boundingBox()]);

  if (!mainBox || !chatBox) throw new Error("チャットレイアウトを計測できません。");

  const leftGutter = chatBox.x - mainBox.x;
  const rightGutter = mainBox.x + mainBox.width - (chatBox.x + chatBox.width);
  expect(leftGutter).toBeGreaterThanOrEqual(mode === "desktop" ? 24 : 12);
  expect(rightGutter).toBeGreaterThanOrEqual(0);
  // 履歴の分の幅を取らない（左右の余白の差はスクロールバーの幅まで）。
  expect(Math.abs(leftGutter - rightGutter)).toBeLessThanOrEqual(20);
}

async function openPersistedConversation(page: Page, width: number, messages: object[]) {
  await page.setViewportSize({ width, height: width <= 375 ? 812 : 1000 });
  await mockChat(page, "ready", messages);
  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");
  const history = await openChatHistory(page);
  await history.getByRole("list", { name: "会話の履歴" }).getByRole("button").filter({ hasText: "件・" }).click();
}

/**
 * 回答モデルのカード（見出しの親）の位置と大きさを、同じスクロール位置で一度に測る。
 * カードごとに scrollIntoView してから測ると、測る間にメッセージ一覧のスクロールが動き、
 * 縦並び・横並びの比較が別々のスクロール位置の座標どうしになる（375px で縦並びを誤判定した。#833）。
 */
async function modelCardBoxes(page: Page, models: string[]) {
  const headings = models.map((model) => page.getByRole("heading", { name: model, level: 3 }));
  for (const heading of headings) await expect(heading).toBeAttached();
  await headings[0].scrollIntoViewIfNeeded();
  const cards = await Promise.all(headings.map((heading) => heading.locator("..").elementHandle()));
  return page.evaluate(
    (elements) =>
      elements.map((element) => {
        if (!element) throw new Error("回答カードを計測できません。");
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x, y, width, height };
      }),
    cards
  );
}

for (const viewport of [
  { name: "desktop", width: 1280, height: 800 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`チャットで会話を始めて根拠付き回答を表示する (${viewport.name})`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockChat(page);
    await page.route("**/api/chat/models", (route) => route.fulfill({
      json: { data: [
        { model_id: "text-m", display_name: "Text model", kind: "text" },
        { model_id: "vision-m", display_name: "Vision model", kind: "vision" },
      ], error_messages: [], warning_messages: [] },
    }));

    await page.goto("/previous-chat");
    await expect(page.getByRole("heading", { name: "チャット" })).toBeVisible();

    // 検索・回答プロファイルを選ぶとチャットを始められる。
    await selectSearchAnswerProfile(page, "経理アシスタント");

    await page.getByRole("button", { name: "新しい会話" }).click();

    await expect(page.getByText("質問を入力して会話を始めます")).toBeVisible();
    await expectChatWorkspaceLayout(page, viewport.name as "desktop" | "mobile");

    const composer = page.getByRole("textbox");
    await composer.scrollIntoViewIfNeeded();
    await expect(composer).toBeVisible();
    await expect(page.getByRole("button", { name: "送信" })).toBeVisible();
    await expect(page.getByTestId("chat-answer-model")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "回答するモデルの説明" })).toHaveCount(0);
    const sent = page.waitForRequest((request) =>
      request.method() === "POST" && request.url().includes("/messages/stream")
    );
    await composer.fill("経費の上限は？");
    await page.getByRole("button", { name: "送信" }).click();

    expect((await sent).postDataJSON()).toMatchObject({ model_ids: [] });
    // ストリーミング → 永続化後も根拠は既定で閉じ、キーボードで展開できる。
    await expect(page.getByText("経費の上限は 10 万円です。").first()).toBeVisible();
    // 会話の名前はチャットの上端に出る。履歴を開くと一覧にもある（#664）。
    await expect(page.getByTestId("chat-conversation-title")).toHaveText("経費の上限は？");
    const sessions = await openChatHistory(page);
    await expect(sessions.getByText("経費の上限は？", { exact: true })).toBeVisible();
    await expect(sessions.getByText(/^2件・\d{2}\/\d{2} \d{2}:\d{2}$/)).toBeVisible();
    if (viewport.name === "mobile") {
      await sessions.getByRole("button", { name: "会話の履歴を閉じる" }).click();
      await expect(sessions).toBeHidden();
    }
    const citationSummary = page
      .locator("summary")
      .filter({ hasText: "AI に渡した 1 件 ／ 回答で引用 1 件" })
      .first();
    const citationDetails = citationSummary.locator("..");
    await expect(citationSummary).toBeVisible();
    await expect(citationDetails).not.toHaveAttribute("open", "");
    await expect(page.getByText("経費規程.pdf")).toBeHidden();

    await citationSummary.focus();
    await page.keyboard.press("Enter");
    await expect(citationDetails).toHaveAttribute("open", "");
    await expect(page.getByText("経費規程.pdf")).toBeVisible();
    // 回答で引用した箇所には「回答で引用」を出す（#1208）。
    await expect(citationDetails.getByText("回答で引用", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /の根拠を表示$/ })).toBeVisible();
    await expect(page.getByRole("meter", { name: /取得スコア/ })).toHaveCount(0);
    await expect(page.getByRole("meter", { name: "Rerank スコア: 0.820" })).toBeVisible();

    await expectNoPageOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`chat-hidden-model-${viewport.name}.png`) });
  });
}

for (const viewport of [
  { name: "desktop", width: 1280, height: 800 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`チャットは安全チェック警告を表示する (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockChat(page, "ready", [
      { ...userMessage, guardrail_warnings: ["機微情報をマスクしました。"] },
      { ...assistantMessage, guardrail_warnings: ["根拠を確認してください。"] },
    ]);

    await page.goto("/previous-chat");
    await selectSearchAnswerProfile(page, "経理アシスタント");
    const history = await openChatHistory(page);
    await history.getByRole("button", { name: /^経費の上限は？ 2件/ }).click();

    await expect(page.getByText(/機微情報をマスクしました/)).toBeVisible();
    await expect(page.getByText(/根拠を確認してください/)).toBeVisible();
    await expectNoPageOverflow(page);
  });

  test(
    `AI に渡した件数と、回答で引用・参考の区別を出す (${viewport.name})`,
    { tag: "@responsive" },
    async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      // 回答で引用した箇所の使われ方（該当を確認 / 参考）と、使用していない箇所（#2040）。
      const citations = [
        { ...citationChunk, metadata: { evidence_model_used: true, evidence_answer_use: "confirmed" } },
        {
          ...citationChunk,
          chunk_id: "ch-reference",
          file_name: "旅費規程.pdf",
          metadata: { evidence_model_used: true, evidence_answer_use: "reference" },
        },
        {
          ...citationChunk,
          chunk_id: "ch-unused",
          file_name: "出張手当.pdf",
          metadata: { evidence_model_used: false },
        },
      ];
      await mockChat(page, "ready", [userMessage, { ...assistantMessage, citations }]);

      await page.goto("/previous-chat");
      await selectSearchAnswerProfile(page, "経理アシスタント");
      const history = await openChatHistory(page);
      await history.getByRole("button", { name: /^経費の上限は？ 2件/ }).click();

      // 件数は括弧を使わず区切りで並べ、0 件の項目は出さない。
      const summary = page
        .locator("summary")
        .filter({ hasText: "AI に渡した 3 件 ／ 回答で引用 2 件 ／ 参考 1 件" })
        .first();
      await expect(summary).toBeVisible();
      await summary.click();
      const cards = summary.locator("..").getByRole("listitem");
      const card = (file: string) => cards.filter({ hasText: file }).first();
      // 該当を確認した箇所は「回答で引用」、参考の箇所は「参考」。色だけでなく文言とアイコンで区別する。
      await expect(card("経費規程.pdf").getByText("回答で引用", { exact: true })).toBeVisible();
      await expect(card("経費規程.pdf").getByText("参考", { exact: true })).toHaveCount(0);
      const reference = card("旅費規程.pdf").locator("[data-status-variant]").filter({ hasText: "参考" });
      await expect(reference).toBeVisible();
      await expect(reference.locator("svg")).toHaveCount(1);
      await expect(card("旅費規程.pdf").getByText("回答で引用", { exact: true })).toHaveCount(0);
      // 回答で引用していない箇所にはバッジを出さない。
      await expect(card("出張手当.pdf").locator("[data-status-variant]")).toHaveCount(0);
      await expectNoPageOverflow(page);
    }
  );
}

// 回答の注意書き（設定は製品ごと。#2405・#2449）。回答の本文の後・根拠の一覧の前に出し、本文には混ぜない（回答の
// カードの末尾は Agent のチャットと同じ共通の並び「注意書き → 根拠の一覧 → 評価」。#2707）。
const NOTICE = "この回答は AI が生成したものです。\n連絡先: https://example.com/help";

for (const viewport of [
  { name: "desktop", width: 1280, height: 800 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`回答のカードは 本文 → 注意書き → 根拠の一覧 → 評価 の順に出す (${viewport.name})`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const streamBody = sseBody.replace(
      '"guardrail_warnings":[]}',
      `"guardrail_warnings":[],"notice":${JSON.stringify(NOTICE)}}`
    );
    expect(streamBody).toContain('"notice"');
    await mockChat(page, "ready", [], {
      streamBody,
      sentMessages: [userMessage, { ...assistantMessage, notice: NOTICE }],
    });
    await page.goto("/previous-chat");
    await selectSearchAnswerProfile(page, "経理アシスタント");
    await page.getByRole("button", { name: "新しい会話" }).click();
    await page.getByRole("textbox").fill("経費の上限は？");
    await page.getByRole("button", { name: "送信" }).click();

    const notice = page.getByRole("complementary", { name: "回答の注意書き" });
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("この回答は AI が生成したものです。");
    await expect(notice.getByRole("link", { name: "https://example.com/help" })).toHaveAttribute(
      "href",
      "https://example.com/help"
    );
    // 本文 → 注意書き → 根拠の一覧 → 評価 の順（注意書きは本文には混ぜない）。
    const body = page.getByText("経費の上限は 10 万円です。").first();
    const citations = page.locator("summary").filter({ hasText: "AI に渡した 1 件" }).first();
    const feedback = page.getByRole("group", { name: "この回答で質問は解決しましたか？" });
    await expect(feedback).toBeVisible();
    const [bodyBox, noticeBox, citationsBox, feedbackBox] = await Promise.all([
      body.boundingBox(),
      notice.boundingBox(),
      citations.boundingBox(),
      feedback.boundingBox(),
    ]);
    expect(noticeBox!.y).toBeGreaterThan(bodyBox!.y + bodyBox!.height - 1);
    expect(citationsBox!.y).toBeGreaterThan(noticeBox!.y + noticeBox!.height - 1);
    expect(feedbackBox!.y).toBeGreaterThan(citationsBox!.y + citationsBox!.height - 1);
    await expect(body).not.toContainText("AI が生成");
    await expectNoPageOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`answer-footer-${viewport.name}.png`) });
  });
}

test("保存した会話の回答に注意書きを出し、失敗した回答には出さない", async ({ page }) => {
  await mockChat(page, "ready", [
    userMessage,
    { ...assistantMessage, notice: NOTICE },
    { ...userMessage, message_id: "u2", created_at: "2026-01-01T00:00:02Z" },
    {
      ...assistantMessage,
      message_id: "a2",
      reply_to_message_id: "u2",
      status: "ERROR",
      content: "回答を作れませんでした。",
      notice: null,
      created_at: "2026-01-01T00:00:03Z",
    },
  ]);
  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");
  const history = await openChatHistory(page);
  await history.getByRole("button", { name: /^経費の上限は？ 4件/ }).click();
  await expect(page.getByRole("complementary", { name: "回答の注意書き" })).toHaveCount(1);
});

test("本文に引用を対応付けられなかった回答は、開き直した会話でも回答の下に案内を出す（#5391）", { tag: "@responsive" }, async ({ page }) => {
  const answerText = "経費の上限は 10 万円です。";
  await mockChat(
    page,
    "ready",
    [
      userMessage,
      { ...assistantMessage, content: answerText, answer_citation_missing: true },
      { ...userMessage, message_id: "u2", created_at: "2026-01-01T00:00:02Z" },
      { ...assistantMessage, message_id: "a2", reply_to_message_id: "u2", created_at: "2026-01-01T00:00:03Z" },
    ],
  );
  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");
  const history = await openChatHistory(page);
  await history.getByRole("button", { name: /^経費の上限は？ 4件/ }).click();
  // 保存した回答: 印のある回答だけに、見出しと文で出す。
  const saved = page.getByTestId("answer-citation-missing");
  await expect(saved).toHaveCount(1);
  await expect(saved).toContainText("本文と根拠を対応付けられませんでした");
  await expect(saved).toContainText("根拠の一覧で内容を確かめてください。");
  await expectNoPageOverflow(page);
});

test("本文に引用を対応付けられなかった回答は、送った直後も配信の診断から回答の下に案内を出す（#5391）", { tag: "@responsive" }, async ({ page }) => {
  const streamBody = [
    sseStart,
    `event: delta\ndata: ${JSON.stringify({ model_id: "m1", text: "経費の上限は 10 万円です。" })}\n\n`,
    `event: metadata\ndata: ${JSON.stringify({ model_id: "m1", message_id: "a1", trace_id: "t1", elapsed_ms: 5, guardrail_warnings: [], answer_diagnostics: { outcome: "answered", confidence: "low", citation_missing: true } })}\n\n`,
    `event: done\ndata: ${JSON.stringify({ model_id: "m1", message_id: "a1" })}\n\n`,
  ].join("");
  await mockChat(page, "ready", [], { streamBody });
  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");
  await page.getByRole("button", { name: "新しい会話" }).click();
  await page.getByRole("textbox").fill(userMessage.content);
  await page.getByRole("button", { name: "送信" }).click();
  const notice = page.getByTestId("answer-citation-missing");
  await expect(notice).toHaveCount(1);
  await expect(notice).toContainText("本文と根拠を対応付けられませんでした");
  await expectNoPageOverflow(page);
});

test("送信開始後に永続化された質問を重複表示しない", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockChat(page, "ready", [], { streamBody: sseStart });

  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");
  await page.getByRole("button", { name: "新しい会話" }).click();

  const detailRefreshed = page.waitForResponse((response) => {
    const request = response.request();
    return (
      request.method() === "GET" &&
      new URL(response.url()).pathname === "/api/chat/conversations/conv-1"
    );
  });
  await page.getByRole("textbox").fill(userMessage.content);
  await page.getByRole("button", { name: "送信" }).click();
  await detailRefreshed;

  const chat = page.getByRole("region", { name: "チャット" });
  // 会話名の見出し（最初の質問。#664）は数えず、メッセージだけを数える。
  await expect(
    chat.getByText(userMessage.content, { exact: true }).and(chat.locator(":not(h2)"))
  ).toHaveCount(1);
});

// 内容の言語の字形（#3335）。合成の例文だけを使う（業務の内容ではない）。同じ符号の漢字（骨・直・角）が、中国語の内容では
// Noto Sans SC、日本語の内容では Noto Sans JP で描かれることを、Chromium が実際に使った書体で確かめる。
const zhQuestion = "这个示例句子说明了什么？";
const zhAnswer = "这是一个用于测试的示例回答：骨、直、角三个字的字形因地区而不同。";
const zhExcerpt = "示例资料：同一个字在不同地区的字形可能不同，例如骨、直、角。";
const jaQuestion = "この例文は何を説明していますか？";
const jaAnswer = "これはテスト用の例文です。骨・直・角の三つの字の字形は地域で異なります。";
const langMessages = [
  { ...userMessage, message_id: "u-zh", content: zhQuestion },
  {
    ...assistantMessage,
    message_id: "a-zh",
    reply_to_message_id: "u-zh",
    content: zhAnswer,
    citations: [{ ...citationChunk, chunk_id: "ch-zh", text: zhExcerpt, file_name: "示例资料.txt" }],
  },
  { ...userMessage, message_id: "u-ja", content: jaQuestion, created_at: "2026-01-01T00:00:02Z" },
  { ...assistantMessage, message_id: "a-ja", reply_to_message_id: "u-ja", content: jaAnswer, created_at: "2026-01-01T00:00:03Z" },
];

/** `target` の子の文字を Chromium が描いた書体の名前（CDP）。 */
async function renderedFontsOf(page: Page, target: Locator, family: string, text: string): Promise<string[]> {
  await waitForCjkFallbackFaces(page);
  await target.evaluate(async (element, { family, text }) => {
    element.setAttribute("data-e2e-font-target", "");
    await document.fonts.load(`400 14px "${family}"`, text);
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, { family, text });
  const cdp = await page.context().newCDPSession(page);
  try {
    return await renderedFontsForSelector(cdp, "[data-e2e-font-target]");
  } finally {
    await cdp.detach();
    await target.evaluate((element) => element.removeAttribute("data-e2e-font-target"));
  }
}

for (const viewport of [
  { name: "desktop", width: 1280 },
  { name: "mobile", width: 375 },
]) {
  test(`中国語の質問・回答・根拠の抜粋は中国語の字形、日本語の内容は日本語の字形で描く（#3335） (${viewport.name})`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    await openPersistedConversation(page, viewport.width, langMessages);

    const zhQuestionBubble = page.getByText(zhQuestion, { exact: true });
    const zhAnswerText = page.getByText(zhAnswer, { exact: true });
    const jaAnswerText = page.getByText(jaAnswer, { exact: true });
    await expect(zhAnswerText).toBeVisible();
    // 共有の部品が内容の言語を lang に付ける（画面の文言は html の ja のまま）。
    await expect(page.locator("html")).toHaveAttribute("lang", "ja");
    await expect(zhQuestionBubble).toHaveAttribute("lang", "zh-Hans");
    await expect(page.getByText(jaQuestion, { exact: true })).toHaveAttribute("lang", "ja");
    await expect(zhAnswerText.locator("xpath=ancestor-or-self::*[@lang][1]")).toHaveAttribute("lang", "zh-Hans");
    await expect(jaAnswerText.locator("xpath=ancestor-or-self::*[@lang][1]")).toHaveAttribute("lang", "ja");

    const zhFonts = await renderedFontsOf(page, zhAnswerText, "Noto Sans SC Variable", zhAnswer);
    expect(zhFonts.length).toBeGreaterThan(0);
    expect(zhFonts.every((family) => family.startsWith("Noto Sans SC")), zhFonts.join(", ")).toBe(true);
    const jaFonts = await renderedFontsOf(page, jaAnswerText, "Noto Sans JP Variable", jaAnswer);
    expect(jaFonts.length).toBeGreaterThan(0);
    expect(jaFonts.every((family) => family.startsWith("Noto Sans JP")), jaFonts.join(", ")).toBe(true);

    // 根拠の抜粋も中国語の字形（開いた一覧のカード）。
    const citationSummary = page.locator("summary").filter({ hasText: "AI に渡した 1 件" }).first();
    await citationSummary.click();
    const excerpt = page.getByTestId("citation-text").filter({ hasText: zhExcerpt }).first();
    await expect(excerpt).toHaveAttribute("lang", "zh-Hans");
    const excerptFonts = await renderedFontsOf(page, excerpt, "Noto Sans SC Variable", zhExcerpt);
    expect(excerptFonts.every((family) => family.startsWith("Noto Sans SC")), excerptFonts.join(", ")).toBe(true);

    await expectNoPageOverflow(page);
    await zhQuestionBubble.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`chat-content-lang-${viewport.name}.png`) });
  });
}

// 中国語の回答の中の画面の文言（節の見出し・「根拠：」の行）は、回答の lang を継承せず日本語の字形で描く（#3349）。
// 回答エンジンの書式（見出し・「・」の項目・「根拠：」の行）の合成の回答。
const zhSectionTitle = "資料により確認できた事項";
const zhSectionItem = "这个示例项目说明骨、直、角三个字的字形。";
const zhStructuredAnswer = [
  "这是一个用于测试的示例回答。",
  zhSectionTitle,
  `・${zhSectionItem}`,
  "根拠：示例资料.txt",
].join("\n");
const zhStructuredMessages = [
  { ...userMessage, message_id: "u-zh-s", content: zhQuestion },
  {
    ...assistantMessage,
    message_id: "a-zh-s",
    reply_to_message_id: "u-zh-s",
    content: zhStructuredAnswer,
    citations: [{ ...citationChunk, chunk_id: "ch-zh-s", text: zhExcerpt, file_name: "示例资料.txt" }],
  },
];

for (const viewport of [
  { name: "desktop", width: 1280 },
  { name: "mobile", width: 375 },
]) {
  test(`中国語の回答の中の節の見出し・根拠の行は日本語の字形、回答の文は中国語の字形で描く（#3349） (${viewport.name})`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    await openPersistedConversation(page, viewport.width, zhStructuredMessages);

    const answer = page.getByTestId("answer-text").filter({ hasText: zhSectionItem });
    await expect(answer).toBeVisible();
    const title = answer.getByRole("heading", { name: zhSectionTitle });
    const item = answer.getByText(zhSectionItem, { exact: true });
    const citation = answer.getByTestId("answer-citation-link").filter({ hasText: "根拠：示例资料.txt" });
    await expect(title).toBeVisible();
    await expect(citation).toBeVisible();
    const nearestLang = (target: Locator) =>
      target.evaluate((element) => element.closest("[lang]")?.getAttribute("lang") ?? null);
    // 回答の文は回答の言語、画面の文言は画面の言語（最も近い lang が ja）。
    expect(await nearestLang(item)).toBe("zh-Hans");
    expect(await nearestLang(title)).toBe("ja");
    expect(await nearestLang(citation)).toBe("ja");

    const titleFonts = await renderedFontsOf(page, title, "Noto Sans JP Variable", zhSectionTitle);
    expect(titleFonts.length).toBeGreaterThan(0);
    expect(titleFonts.every((family) => family.startsWith("Noto Sans JP")), titleFonts.join(", ")).toBe(true);
    const itemFonts = await renderedFontsOf(page, item, "Noto Sans SC Variable", zhSectionItem);
    expect(itemFonts.length).toBeGreaterThan(0);
    expect(itemFonts.every((family) => family.startsWith("Noto Sans SC")), itemFonts.join(", ")).toBe(true);
    // 根拠の行の「根拠」（JP にある字）は JP の字形（JP に無い字だけが SC で補われる）。
    const citationFonts = await renderedFontsOf(page, citation, "Noto Sans JP Variable", "根拠");
    expect(citationFonts[0] ?? "", citationFonts.join(", ")).toMatch(/^Noto Sans JP/);

    await expectNoPageOverflow(page);
    await answer.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`chat-content-lang-chrome-${viewport.name}.png`) });
  });
}

const longJapaneseAnswer =
  "テストデータの根拠によると、申請前に担当者と承認者を確認し、必要な資料をそろえて期限までに提出してください。";

for (const viewport of [
  { name: "desktop", width: 2048 },
  { name: "mobile", width: 375 },
]) {
  test(`長い日本語回答がカード幅を使用する (${viewport.name})`, { tag: "@responsive" }, async ({ page }) => {
    await openPersistedConversation(page, viewport.width, [
      userMessage,
      { ...assistantMessage, content: longJapaneseAnswer },
    ]);

    const answer = page.getByText(longJapaneseAnswer, { exact: true });
    const [answerBox, cardBox] = await Promise.all([
      answer.boundingBox(),
      answer.locator("..").boundingBox(),
    ]);
    if (!answerBox || !cardBox) throw new Error("回答幅を計測できません。");
    expect(answerBox.width).toBeGreaterThan(cardBox.width - 32);
    if (viewport.name === "desktop") {
      const lineHeight = await answer.evaluate((element) =>
        Number.parseFloat(getComputedStyle(element).lineHeight)
      );
      expect(answerBox.height).toBeLessThan(lineHeight * 1.5);
    }
    await expectNoPageOverflow(page);
  });
}

test("2モデルは広い画面で空き列なく横並びになる", async ({ page }) => {
  await openPersistedConversation(page, 2048, [userMessage, ...comparisonReplies.slice(0, 2)]);

  const [first, second] = await modelCardBoxes(page, ["xai.grok-4.3", "google.gemini-2.5-pro"]);
  expect(Math.abs(first.y - second.y)).toBeLessThanOrEqual(1);
  expect(first.width).toBeGreaterThanOrEqual(560);
  expect(second.x).toBeGreaterThan(first.x + first.width);
  await expect(page.locator("details[open]")).toHaveCount(0);
  await expectNoPageOverflow(page);
});

/** 資料を選んで送り直す test の API の代役（#6053）: 上限、送信の本文の記録、送信の後の会話（質問と回答が末尾に足される）。 */
async function mockFileScope(page: Page, first: object[], options: { limit?: number; status?: number } = {}) {
  const sent: Record<string, unknown>[] = [];
  let excluded: { document_id: string; file_name: string }[] = [];
  const restored: string[][] = [];
  await page.route("**/api/search/file-scope", (route) =>
    route.fulfill({ json: { data: { selection_limit: options.limit ?? 5 }, error_messages: [], warning_messages: [] } })
  );
  const resentUser = (scope: { method: string; selected: { file_name: string }[]; excluded: unknown[] }) => ({
    ...userMessage,
    message_id: "u2",
    content: reviewQuestion,
    created_at: "2026-01-01T00:01:00Z",
    file_scope: { method: scope.method, selected: scope.selected.map((item) => item.file_name), excluded_count: scope.excluded.length },
  });
  const resentAnswer = {
    ...assistantMessage,
    message_id: "a2",
    trace_id: "t2",
    reply_to_message_id: "u2",
    content: nextAnswer,
    citations: originalHits.slice(0, 3),
    created_at: "2026-01-01T00:01:01Z",
  };
  await page.route(/\/api\/chat\/conversations\/conv-1([/?].*)?$/, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith("/excluded-documents/restore")) {
      const ids = (request.postDataJSON() as { document_ids: string[] }).document_ids;
      restored.push(ids);
      excluded = excluded.filter((item) => !ids.includes(item.document_id));
      return route.fulfill({ json: { data: excluded, error_messages: [], warning_messages: [] } });
    }
    if (path.endsWith("/messages/stream")) {
      const body = request.postDataJSON() as Record<string, unknown>;
      sent.push(body);
      if (options.status) {
        return route.fulfill({ status: options.status, json: { data: null, error_messages: ["一度に選べる資料は 3 件までです。"], warning_messages: [] } });
      }
      const scope = body.file_scope as Parameters<typeof resentUser>[0];
      excluded = [...excluded, ...(scope.excluded as typeof excluded)];
      return route.fulfill({
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: [
          `event: start\ndata: ${JSON.stringify({ conversation_id: "conv-1", user_message: resentUser(scope), columns: [{ model_id: "m1", label: "MODEL 1", message_id: "a2" }] })}\n\n`,
          `event: delta\ndata: ${JSON.stringify({ model_id: "m1", text: nextAnswer })}\n\n`,
          `event: metadata\ndata: ${JSON.stringify({ model_id: "m1", message_id: "a2", trace_id: "t2", elapsed_ms: 5, guardrail_warnings: [] })}\n\n`,
          `event: citations\ndata: ${JSON.stringify({ model_id: "m1", citations: originalHits.slice(0, 3) })}\n\n`,
          `event: done\ndata: ${JSON.stringify({ model_id: "m1", message_id: "a2" })}\n\n`,
          `event: all_done\ndata: ${JSON.stringify({ conversation_id: "conv-1" })}\n\n`,
        ].join(""),
      });
    }
    if (request.method() !== "GET" || path !== "/api/chat/conversations/conv-1") return route.fallback();
    const last = sent.at(-1)?.file_scope as Parameters<typeof resentUser>[0] | undefined;
    const messages = last && !options.status ? [...first, resentUser(last), resentAnswer] : first;
    return route.fulfill({
      json: { data: { ...conversationDetail(messages, reviewQuestion), excluded_documents: excluded }, error_messages: [], warning_messages: [] },
    });
  });
  return { sent, restored };
}

test("分類で絞った質問は、開き直しても分類が分かる（#7271）", { tag: "@responsive" }, async ({ page }) => {
  await openPersistedConversation(page, page.viewportSize()!.width, [
    { ...userMessage, filters: { large_category: '[["経理"],["人事"]]', middle_category: "申請" } }, assistantMessage,
  ]);
  await expect(page.getByTestId("chat-category-scope")).toHaveText("分類「経理、人事 / 申請」の中を検索");
  await expectNoPageOverflow(page);
});

/** 分類「経理」で絞った会話で、資料を 1 件選び、同じ質問を送り直す。送った本文を返す。 */
async function resendWithCategory(page: Page, method: string, submit: string, before = async () => {}) {
  const first = [
    { ...userMessage, content: reviewQuestion },
    { ...assistantMessage, content: firstAnswer, citations: originalHits },
  ];
  await mockCategories(page);
  await openPersistedConversation(page, page.viewportSize()!.width, first);
  const { sent } = await mockFileScope(page, first);
  await page.getByTestId("chat-category-button").click();
  const sheet = page.getByRole("dialog", { name: "文書の分類で絞り込む" });
  await chooseCategories(sheet, "大分類", "経理");
  await sheet.getByRole("button", { name: "完了", exact: true }).click();
  await before();
  await page.getByRole("button", { name: "解決しなかった", exact: true }).click();
  await page.getByRole("button", { name: "資料を選んで再検索", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "資料を選んで再検索" });
  await drawer.getByRole("radio", { name: method }).check();
  await drawer.getByRole("checkbox", { name: "操作ガイド A.pdf" }).check();
  await drawer.getByRole("button", { name: submit, exact: true }).click();
  await expect(page.getByText(nextAnswer, { exact: true })).toBeVisible();
  expect(sent).toHaveLength(1);
  return sent;
}

test("「選んだ資料だけで回答」は分類の選択を外し、次の質問も分類で狭めない（D-7271）", { tag: "@responsive" }, async ({ page }) => {
  const sent = await resendWithCategory(page, "選んだ資料だけで回答", "選んだ資料で再回答");
  expect(sent[0]).not.toHaveProperty("filters");
  await expect(page.getByTestId("chat-category-button")).toHaveText("分類: すべて");
  await page.locator("#chat-composer").fill("合成の次の質問");
  await page.getByTestId("chat-run-stop").click();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1]).toMatchObject({ content: "合成の次の質問", file_scope: { method: "only", selected: [{ document_id: "doc-a" }] } });
  expect(sent[1]).not.toHaveProperty("filters");
  await expectNoPageOverflow(page);
});

test("「ほかの資料も探して回答」は分類の選択を残して送る（D-7271）", { tag: "@responsive" }, async ({ page }) => {
  const sent = await resendWithCategory(page, "ほかの資料も探して回答", "資料を探して再回答");
  expect(sent[0]).toMatchObject({ filters: { large_category: "経理" }, file_scope: { method: "mix", selected: [{ document_id: "doc-a" }] } });
  await expect(page.getByTestId("chat-category-button")).toHaveText("分類: 経理");
});

test("解決しなかったを直ちに保存し、資料を選んで同じ質問を送り直す", { tag: "@responsive" }, async ({ page }, testInfo) => {
  let feedbackPayload: Record<string, unknown> | null = null;
  let legacyReads = 0;
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST" && path === "/api/feedback") feedbackPayload = request.postDataJSON() as Record<string, unknown>;
    if (path.includes("/api/search/answers/") && path.endsWith("/review")) legacyReads += 1;
  });
  const first = [
    { ...userMessage, content: reviewQuestion },
    { ...assistantMessage, content: firstAnswer, citations: originalHits },
  ];
  await openPersistedConversation(page, page.viewportSize()!.width, first);
  const { sent, restored } = await mockFileScope(page, first);
  const shot = async (name: string) => {
    if (process.env.RAG_E2E_SCREENSHOT_DIR) await page.screenshot({ animations: "disabled", path: process.env.RAG_E2E_SCREENSHOT_DIR + "/rag-chat-resend-" + name + "-" + testInfo.project.name + ".png" });
  };
  const bad = page.getByRole("button", { name: "解決しなかった", exact: true });
  const review = page.getByRole("button", { name: "資料を選んで再検索", exact: true });
  await bad.click();
  await expect.poll(() => feedbackPayload).toMatchObject({
    trace_id: "t1", search_answer_profile_id: "bv-1", source_surface: "chat",
    message_id: "a1", target_type: "answer", rating: "not_helpful",
  });
  // 評価だけを保存し、資料を選ぶ面は別のボタンで開く（#5906）。
  const drawer = page.getByRole("dialog", { name: "資料を選んで再検索" });
  await expect(drawer).toHaveCount(0);
  await review.click();
  await drawer.getByRole("button", { name: "戻る", exact: true }).click();
  await expect(drawer).toHaveCount(0);
  await expect(bad).toHaveAttribute("aria-pressed", "true");
  await review.click();
  // 方法は 2 つで、既定は「選んだ資料だけで回答」。候補を探す段は無い（#6053）。
  await expect(drawer.getByRole("radio")).toHaveCount(2);
  await expect(drawer.getByRole("radio", { name: "選んだ資料だけで回答" })).toBeChecked();
  const answer = drawer.getByRole("button", { name: "選んだ資料で再回答", exact: true });
  await expect(answer).toBeDisabled();
  await drawer.getByRole("checkbox", { name: "操作ガイド A.pdf" }).check();
  await expect(drawer.getByRole("status")).toHaveText("全 2 件・選択 1 / 5 件 今回外す 1 件・除外の合計 1 件");
  await shot("sheet");
  await answer.click();
  // 面は閉じ、同じ質問が会話の末尾に送られる。検索と回答は通常の送信と同じ場所に出る。
  await expect(drawer).toHaveCount(0);
  await expect(page.getByText(nextAnswer, { exact: true })).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    content: reviewQuestion,
    file_scope: {
      method: "only",
      selected: [{ document_id: "doc-a", file_name: "操作ガイド A.pdf" }],
      excluded: [{ document_id: "doc-b", file_name: "一覧 B.txt" }],
      // 資料を選んだ元の回答。送り直しの回答の記録を、元の質問の回答へ結び付ける（#6058）。
      source_trace_id: "t1",
    },
  });
  // 元の回答は残り、送り直した質問には検索の範囲の印が付く。
  await expect(page.getByText(firstAnswer, { exact: true })).toBeVisible();
  await expect(page.getByTestId("chat-file-scope")).toHaveText("選んだ資料 1 件だけで再検索");
  expect(legacyReads).toBe(0);
  // 選んだ資料は「選んだファイル」にもなり、次の質問にも使う（D-7188）。
  const selectedFiles = page.getByTestId("chat-selected-files");
  await expect(selectedFiles.getByRole("listitem")).toHaveText(["操作ガイド A.pdf"]);
  await page.locator("#chat-composer").fill("合成の次の質問");
  await page.getByTestId("chat-run-stop").click();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1]).toMatchObject({
    content: "合成の次の質問",
    file_scope: { method: "only", selected: [{ document_id: "doc-a", file_name: "操作ガイド A.pdf" }], excluded: [] },
  });
  await expect(page.getByTestId("chat-file-scope")).toHaveText("選んだファイル 1 件の中だけを検索");
  // 外した資料は会話の全体に効くので、入力欄の上に出し、そこから戻せる。
  const notice = page.getByTestId("chat-excluded-sources");
  await expect(notice).toContainText("この会話では 1 件の資料を外しています");
  await expectNoPageOverflow(page);
  await shot("answer");
  await notice.getByRole("button", { name: "一覧を開く", exact: true }).click();
  const list = page.getByRole("dialog", { name: "外している資料（1 件）" });
  await expect(list.getByText("一覧 B.txt", { exact: true })).toBeVisible();
  await shot("excluded");
  await list.getByRole("button", { name: "戻す", exact: true }).click();
  await expect(notice).toHaveCount(0);
  expect(restored).toEqual([["doc-b"]]);
});

test("外した資料の案内・選んだファイル・回答するモデルが同時に出ても、会話の欄に重ならない（#7284 の残課題）", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockChatModels(page);
  const first = [
    { ...userMessage, content: reviewQuestion },
    { ...assistantMessage, content: firstAnswer, citations: originalHits },
  ];
  await openPersistedConversation(page, page.viewportSize()!.width, first);
  await mockFileScope(page, first);
  await page.getByRole("button", { name: "解決しなかった", exact: true }).click();
  await page.getByRole("button", { name: "資料を選んで再検索", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "資料を選んで再検索" });
  await drawer.getByRole("checkbox", { name: "操作ガイド A.pdf" }).check();
  await drawer.getByRole("button", { name: "選んだ資料で再回答", exact: true }).click();
  await expect(page.getByText(nextAnswer, { exact: true })).toBeVisible();
  const box = (locator: Locator) => locator.evaluate((element) => element.getBoundingClientRect().toJSON() as DOMRect);
  const measure = async (notice: Locator) => {
    await expect(notice).toBeVisible();
    await expect(page.getByTestId("chat-selected-files")).toBeVisible();
    await expect(page.getByTestId("chat-model-row")).toBeVisible();
    const panel = page.getByRole("region", { name: "チャット", exact: true });
    const log = await box(panel.getByRole("log"));
    expect(log.height).toBeGreaterThan(100);
    expect((await box(notice)).top).toBeGreaterThanOrEqual(log.bottom);
    expect((await box(panel.getByRole("button", { name: "送信", exact: true }))).bottom).toBeLessThanOrEqual((await box(panel)).bottom);
    await expectNoPageOverflow(page);
  };
  await measure(page.getByTestId("chat-excluded-sources"));
  if (process.env.RAG_E2E_SCREENSHOT_DIR) await page.screenshot({ fullPage: true, animations: "disabled", path: `${process.env.RAG_E2E_SCREENSHOT_DIR}/rag-chat-notices-${testInfo.project.name}.png` });
  // 編集の案内が増えても同じ。
  await page.getByRole("button", { name: "編集してやり直す" }).first().click();
  const editing = page.getByTestId("chat-question-edit");
  await expect(editing).toBeVisible();
  const log = await box(page.getByRole("log"));
  expect((await box(editing)).top).toBeGreaterThanOrEqual(log.bottom);
});

test("編集中の「ほかの資料も探して回答」は、編集の前の分類で送る", async ({ page }) => {
  const sent = await resendWithCategory(page, "ほかの資料も探して回答", "資料を探して再回答", () =>
    page.getByRole("button", { name: "編集してやり直す" }).click(),
  );
  expect(sent[0]).toMatchObject({ filters: { large_category: "経理" } });
  await expect(page.getByTestId("chat-category-button")).toHaveText("分類: 経理");
});

test("編集中に資料を選んで送り直すと、編集する質問のモデルを使わない", async ({ page }) => {
  await mockChatModels(page);
  const first = [
    { ...userMessage, content: reviewQuestion },
    { ...assistantMessage, content: firstAnswer, citations: originalHits },
  ];
  await openPersistedConversation(page, page.viewportSize()!.width, first);
  const { sent } = await mockFileScope(page, first);
  await page.getByRole("button", { name: "編集してやり直す" }).click();
  await chooseChatModel(page, "モデル B");
  await page.getByRole("button", { name: "解決しなかった", exact: true }).click();
  await page.getByRole("button", { name: "資料を選んで再検索", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "資料を選んで再検索" });
  await drawer.getByRole("checkbox", { name: "操作ガイド A.pdf" }).check();
  await drawer.getByRole("button", { name: "選んだ資料で再回答", exact: true }).click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toMatchObject({ content: reviewQuestion, model_ids: [] });
  // 選んだ資料は、編集の前の選択に戻さずに次の質問にも使う（D-7188）。
  await expect(page.getByTestId("chat-selected-files").getByRole("listitem")).toHaveText(["操作ガイド A.pdf"]);
});

test("資料を選ぶ面は選べる資料を上限までにし、「ほかの資料も探して回答」は 0 件でも送れる", { tag: "@responsive" }, async ({ page }, testInfo) => {
  // 上限は GET /api/search/file-scope の値。7 件の資料から 5 件まで選べる（#5981）。
  const { citations } = limitSnapshot(7);
  const names = limitFileNames(7);
  const first = [
    { ...userMessage, content: reviewQuestion },
    { ...assistantMessage, content: firstAnswer, citations },
  ];
  await openPersistedConversation(page, page.viewportSize()!.width, first);
  // 画面を開いた後に設定の上限が下がったときの、backend の検証の失敗（422）。
  const { sent } = await mockFileScope(page, first, { status: 422 });
  const shot = async (name: string) => {
    if (process.env.RAG_E2E_SCREENSHOT_DIR) await page.screenshot({ animations: "disabled", path: process.env.RAG_E2E_SCREENSHOT_DIR + "/rag-chat-file-review-" + name + "-" + testInfo.project.name + ".png" });
  };
  await page.getByRole("button", { name: "解決しなかった", exact: true }).click();
  const review = page.getByRole("button", { name: "資料を選んで再検索", exact: true });
  await review.click();
  const drawer = page.getByRole("dialog", { name: "資料を選んで再検索" });
  const status = drawer.getByRole("status");
  const notice = drawer.getByTestId("file-review-limit");
  const box = (index: number) => drawer.getByRole("checkbox", { name: names[index], exact: true });
  const only = drawer.getByRole("button", { name: "選んだ資料で再回答", exact: true });
  const mix = drawer.getByRole("button", { name: "資料を探して再回答", exact: true });

  for (const index of [0, 1, 2]) await box(index).check();
  await expect(status).toContainText("全 7 件・選択 3 / 5 件");
  await expect(notice).toHaveCount(0);
  // 上限に達したら、選んでいない資料は選べず、理由が見える。選んだ資料は外せる。
  for (const index of [3, 4]) await box(index).check();
  await expect(status).toContainText("全 7 件・選択 5 / 5 件");
  await expect(notice).toHaveText("一度に選べる資料は 5 件までです。");
  for (const index of [5, 6]) {
    await expect(box(index)).toBeDisabled();
    await expect(box(index)).toHaveAccessibleDescription("一度に選べる資料は 5 件までです。");
  }
  await expect(only).toBeEnabled();
  await expectNoPageOverflow(page);
  await box(5).scrollIntoViewIfNeeded();
  await shot("at-limit");
  // 「ほかの資料も探して回答」にも同じ上限が掛かり、0 件でも押せる。
  await drawer.getByRole("radio", { name: "ほかの資料も探して回答" }).check();
  await expect(status).toContainText("選択 5 / 5 件");
  await expect(box(5)).toBeDisabled();
  for (const index of [0, 1, 2, 3, 4]) await box(index).uncheck();
  await expect(status).toContainText("全 7 件・選択 0 / 5 件 今回外す 7 件");
  await expect(mix).toBeEnabled();
  await shot("mix-none");
  await box(0).check();
  // backend が 422 を返したら、閉じた面の外に理由を出す（会話は元のまま）。
  await mix.click();
  await expect(drawer).toHaveCount(0);
  await expect(page.getByText("一度に選べる資料は 3 件までです。", { exact: true }).first()).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ content: reviewQuestion, file_scope: { method: "mix", selected: [{ document_id: "doc-1" }] } });
  expect((sent[0].file_scope as { excluded: unknown[] }).excluded).toHaveLength(6);
  // ほかの資料も探す指定なので、次の質問は選んだファイルに絞らない（D-7188）。
  await expect(page.getByTestId("chat-selected-files")).toHaveCount(0);
  await expect(page.getByText(firstAnswer, { exact: true })).toBeVisible();
});

test("3モデルはカード幅を維持して次の行へ折り返す", async ({ page }) => {
  await openPersistedConversation(page, 2048, [userMessage, ...comparisonReplies]);

  const [first, second, third] = await modelCardBoxes(page, [
    "xai.grok-4.3",
    "google.gemini-2.5-pro",
    "cohere.command-a",
  ]);
  expect(Math.abs(first.y - second.y)).toBeLessThanOrEqual(1);
  expect(third.y).toBeGreaterThan(first.y + first.height);
  expect(Math.min(first.width, second.width, third.width)).toBeGreaterThanOrEqual(560);
  expect(third.width).toBeGreaterThan(first.width * 1.8);
  await expectNoPageOverflow(page);
});

for (const viewport of [
  { name: "desktop", width: 1440 },
  { name: "mobile", width: 375 },
]) {
  test(`複数モデルは狭い領域で縦並びになる (${viewport.name})`, async ({ page }) => {
    await openPersistedConversation(page, viewport.width, [
      userMessage,
      ...comparisonReplies.slice(0, 2),
    ]);

    const [first, second] = await modelCardBoxes(page, ["xai.grok-4.3", "google.gemini-2.5-pro"]);
    expect(second.y).toBeGreaterThan(first.y + first.height);
    await expectNoPageOverflow(page);
  });
}

test("検索・回答プロファイル未選択ではチャットを促す空状態を出す", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockChat(page);

  await page.goto("/previous-chat");
  await expect(
    page.getByText("検索・回答プロファイルを選択するとチャットを始められます。")
  ).toBeVisible();
  await expect(page.locator("[data-chat-toolbar] #chat-search-answer-profile")).toBeVisible();
  await page.getByRole("textbox", {name: "質問"}).fill("合成の質問");
  await expect(page.getByRole("button", {name: "送信", exact: true})).toBeDisabled();
  await expectNoPageOverflow(page);
});

test("会話一覧の読み込み中状態をカード内に表示する", { tag: "@responsive" }, async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const releaseConversationList = await mockChat(page, "loading");

  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");
  await expectChatWorkspaceLayout(page, "mobile");
  await openChatHistory(page);

  // 読み込み中は文言と経過時間（TimedLoadingState）と行の形の Skeleton を出す（#265）。
  const loading = page.getByTestId("chat-conversations-loading");
  await expect(loading).toBeVisible();
  await expect(loading).toContainText("会話を読み込んでいます");
  await expect(loading.getByRole("timer")).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "会話を読み込んでいます" })).toHaveCount(1);
  await expectNoPageOverflow(page);

  releaseConversationList();
});

test("会話一覧の読み込み失敗時に再試行可能なエラーを表示する", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockChat(page, "error");

  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");
  await openChatHistory(page);

  const error = page.getByRole("alert").filter({ hasText: "会話一覧を読み込めませんでした。" });
  await expect(error).toBeVisible({ timeout: 10_000 });
  await expect(error.getByRole("button", { name: "再試行" })).toBeVisible();
  // 3 製品で同じ領域の失敗の表示（帯・「再試行」・閉じた「詳細」。messaging.md §3.6。#5937）。
  await expect(error).toHaveAttribute("data-testid", "chat-conversations-error");
  await expect(error).toHaveAttribute("data-failure-layout", "region");
  await expect(error.locator("details")).not.toHaveAttribute("open", "");
  await expectNoPageOverflow(page);
});

for (const viewport of [
  { name: "desktop", width: 1280, height: 800 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`会話名をキーボードで変更・取消できる (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await mockChat(page, "ready", [userMessage, assistantMessage]);
    await page.goto("/previous-chat");
    await selectSearchAnswerProfile(page, "経理アシスタント");

    const sessions = await openChatHistory(page);
    const rename = sessions.getByRole("button", { name: "「経費の上限は？」の名前を変更" });
    if (viewport.name === "desktop") await sessions.getByRole("listitem").hover();
    await rename.click();

    const input = sessions.getByRole("textbox", { name: "会話名" });
    await input.fill("経費精算ルール");
    await input.press("Enter");
    await expect(sessions.getByText("経費精算ルール", { exact: true })).toBeVisible();

    await sessions
      .getByRole("button", { name: "「経費精算ルール」の名前を変更" })
      .click();
    await input.fill("保存しない名前");
    await input.press("Escape");
    await expect(sessions.getByText("経費精算ルール", { exact: true })).toBeVisible();
    await expectNoPageOverflow(page);
  });
}

for (const viewport of [
  { name: "desktop", width: 1280, height: 800 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`会話を確認ダイアログを通して削除できる (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await mockChat(page, "ready", [userMessage, assistantMessage]);
    await page.goto("/previous-chat");
    await selectSearchAnswerProfile(page, "経理アシスタント");

    const sessions = await openChatHistory(page);
    const remove = sessions.getByRole("button", { name: "「経費の上限は？」を削除" });
    if (viewport.name === "desktop") await sessions.getByRole("listitem").hover();

    // 取消では消えない。
    await remove.click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("元に戻せません");
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    await expect(sessions.getByRole("listitem")).toHaveCount(1);

    if (viewport.name === "desktop") await sessions.getByRole("listitem").hover();
    await remove.click();
    await dialog.getByRole("button", { name: "削除" }).click();
    await expect(page.getByText("会話を削除しました。")).toBeVisible();
    await expect(sessions.getByText("まだ会話がありません。", { exact: false })).toBeVisible();
    await expectNoPageOverflow(page);
  });
}

test("会話名変更の失敗を入力欄直下へ表示する", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockChat(page, "ready", [userMessage, assistantMessage], { renameFails: true });
  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");

  const sessions = await openChatHistory(page);
  await sessions.getByRole("listitem").hover();
  await sessions.getByRole("button", { name: "「経費の上限は？」の名前を変更" }).click();
  const input = sessions.getByRole("textbox", { name: "会話名" });
  await input.fill("変更後");
  await input.press("Enter");
  await expect(
    sessions.getByRole("alert").filter({ hasText: "会話名を変更できませんでした。" })
  ).toBeVisible();
  await expect(input).toBeFocused();
});

test("会話を作れなかったら、「新しい会話」の行の直下に共有の ApiErrorBanner で会話の作成の文と詳細を出す（#6183・#6207）", { tag: "@responsive" }, async ({ page }) => {
  await mockChat(page, "ready", [], { createFails: true });
  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");

  const newConversation = page.getByRole("button", { name: "新しい会話", exact: true });
  await newConversation.click();
  const failure = page.getByTestId("chat-create-error");
  // 要約は失敗した操作（会話の作成）の文。danger の Banner（role="alert"）で、HTTP ステータスなどは「詳細」に出す。
  await expect(failure.getByRole("alert")).toContainText("新しい会話を作成できませんでした。");
  await expect(page.getByText("メッセージの送信に失敗しました。")).toHaveCount(0);
  // 見出しを操作の文にしても、backend の理由は本文に残す（#6223）。
  await expect(failure.getByRole("alert")).toContainText("検索・回答プロファイルを利用できません。");
  await expect(failure.locator("details summary")).toHaveText("詳細");
  await expect(failure.locator("details")).toContainText("500");
  // 起点（「新しい会話」の行）の直下・会話の欄の上に出す（messaging.md §10.1）。入力欄の下には出さない。
  const originBox = await newConversation.boundingBox();
  const logBox = await page.getByTestId("chat-messages").boundingBox();
  const failureBox = await failure.boundingBox();
  expect(originBox && logBox && failureBox).toBeTruthy();
  expect(failureBox!.y).toBeGreaterThanOrEqual(originBox!.y + originBox!.height);
  expect(failureBox!.y + failureBox!.height).toBeLessThanOrEqual(logBox!.y);
  await expectNoPageOverflow(page);
});

test("未送信の会話があれば新しい会話を増やさず再利用する", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  let createRequests = 0;
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname === "/api/chat/conversations"
    ) {
      createRequests += 1;
    }
  });
  await mockChat(page);
  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");

  const newConversation = page.getByRole("button", { name: "新しい会話", exact: true });
  await newConversation.click();
  const history = await openChatHistory(page);
  await expect(
    history.getByRole("list", { name: "会話の履歴" }).getByText("新しい会話", { exact: true })
  ).toBeVisible();
  await history.getByRole("button", { name: "会話の履歴を閉じる" }).click();
  await expect(history).toBeHidden();
  await newConversation.click();
  await expect(page.getByRole("textbox", { name: "質問", exact: true })).toBeFocused();
  expect(createRequests).toBe(1);
  await expectNoPageOverflow(page);
});

test("長い日本語の会話名でも一覧が横へはみ出さない", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await mockChat(page, "ready", [userMessage, assistantMessage], {
    initialTitle: "経費精算と国内外出張に関する承認ルールおよび例外申請の確認".repeat(2),
  });
  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");
  await openChatHistory(page);
  await expectNoPageOverflow(page);
});

for (const viewport of [
  { name: "desktop", width: 1280, height: 800 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(
    `回答に未反映の関連章節の各行から、その章節の原文を開ける (${viewport.name})`,
    { tag: "@responsive" },
    async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const label = "「点検要領.pdf」の「第3章 設備ごとの点検」（p.5〜7）";
      const line = `${label}は、読み込み量の上限に達したため未反映です。`;
      const text = [
        "点検は月に 1 回行います。",
        "",
        "資料により確認できた事項",
        "",
        "・点検は月に 1 回行います。",
        "根拠：点検要領.pdf p.2",
        "",
        "回答に未反映の関連章節",
        "",
        `・${line}`,
      ].join("\n");
      // 読めなかった章節は回答の診断の section_expansion.unread に、本文の行と同じ文で載る（#2040）。
      const answerDiagnostics = {
        section_expansion: {
          unread: [{ document_id: "doc-9", section_id: "s3", label, reason: "token_budget", page: 5, line }],
        },
        execution_steps: [],
        evidence_tree: [],
      };
      const streamBody = [
        sseStart,
        `event: delta\ndata: ${JSON.stringify({ model_id: "m1", text })}\n\n`,
        `event: metadata\ndata: ${JSON.stringify({ model_id: "m1", message_id: "a1", trace_id: "t1", elapsed_ms: 5, guardrail_warnings: [], answer_diagnostics: answerDiagnostics })}\n\n`,
        `event: done\ndata: ${JSON.stringify({ model_id: "m1", message_id: "a1" })}\n\n`,
      ].join("");
      await mockChat(page, "ready", [], { streamBody });

      await page.goto("/previous-chat");
      await selectSearchAnswerProfile(page, "経理アシスタント");
      await page.getByRole("button", { name: "新しい会話" }).click();
      await page.getByRole("textbox").fill(userMessage.content);
      await page.getByRole("button", { name: "送信" }).click();

      const answer = page.getByTestId("answer-text");
      await expect(answer.getByRole("heading", { name: "回答に未反映の関連章節" })).toBeVisible();
      await expect(answer.getByText(line)).toBeVisible();
      // 読み上げで何を開くか分かる名前（見える文言「原文を開く」を含む）。キーボードで開ける。
      const open = answer.getByRole("link", { name: `${label}の原文を開く` });
      await expect(open).toHaveText("原文を開く");
      await expect(open).toHaveAttribute("href", "/documents/doc-9?page=5");
      await open.focus();
      const popupPromise = page.waitForEvent("popup");
      await page.keyboard.press("Enter");
      const popup = await popupPromise;
      await expect.poll(() => new URL(popup.url()).pathname + new URL(popup.url()).search).toBe("/documents/doc-9?page=5");
      await popup.close();
      await expectNoPageOverflow(page);
    }
  );
}

// #2361: 「資料から確認できなかった事項」は Agent の除いた内容の節と同じ規則（共通の AnswerSections）。項目が多ければ
// 先頭の 10 件だけを出し、「すべて表示（全 N 件）」で残りを同じ書式で開く（「ほか N 件」で切らない）。
for (const viewport of [
  { name: "desktop", width: 1280, height: 800 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`資料から確認できなかった事項が多い回答は先頭だけを出し、すべて表示で全件を開く (${viewport.name})`, { tag: "@responsive" }, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const gaps = Array.from({ length: 12 }, (_, index) => `合成の条件 ${index + 1} は資料に記載がありません。`);
    const text = [
      "点検は月に 1 回行います。",
      "",
      "資料により確認できた事項",
      "",
      "・点検は月に 1 回行います。",
      "根拠：点検要領.pdf p.2",
      "",
      "資料から確認できなかった事項",
      "",
      ...gaps.map((gap) => `・${gap}`),
    ].join("\n");
    const streamBody = [
      sseStart,
      `event: delta\ndata: ${JSON.stringify({ model_id: "m1", text })}\n\n`,
      `event: metadata\ndata: ${JSON.stringify({ model_id: "m1", message_id: "a1", trace_id: "t1", elapsed_ms: 5, guardrail_warnings: [] })}\n\n`,
      `event: done\ndata: ${JSON.stringify({ model_id: "m1", message_id: "a1" })}\n\n`,
    ].join("");
    await mockChat(page, "ready", [], { streamBody });

    await page.goto("/previous-chat");
    await selectSearchAnswerProfile(page, "経理アシスタント");
    await page.getByRole("button", { name: "新しい会話" }).click();
    await page.getByRole("textbox").fill(userMessage.content);
    await page.getByRole("button", { name: "送信" }).click();

    const answer = page.getByTestId("answer-text");
    const sections = answer.getByTestId("answer-section");
    await expect(sections.locator("h4")).toHaveText(["資料により確認できた事項", "資料から確認できなかった事項"]);
    // 確認できた事項の節は畳まない。
    await expect(sections.nth(0).getByTestId("answer-section-toggle")).toHaveCount(0);
    const items = sections.nth(1).getByRole("listitem");
    await expect(items).toHaveCount(10);
    const toggle = sections.nth(1).getByTestId("answer-section-toggle");
    await expect(toggle).toHaveText(`すべて表示（全 ${gaps.length} 件）`);
    await toggle.click();
    await expect(items).toHaveText(gaps);
    await expect(toggle).toHaveText("折りたたむ");
    await expectNoPageOverflow(page);
  });
}

// #2096 / #3226: 回答の処理の経過は、回答の trace の span の木（工程の span は種類 answer_step と工程名・LLM の回数）を
// 1 か所に出す。名前は「処理の経過」1 つで、処理の経過 → 回答の本文 → 根拠の一覧 → 評価 の順（#2115）。
for (const theme of ["light", "dark"] as const) {
  test(`保存した回答の処理の経過は工程の一覧を閉じて出し、開くと入れ子と計測値を出す (${theme})`, { tag: "@responsive" }, async ({
    page,
  }) => {
    const at = (seconds: number) => new Date(Date.parse("2026-01-01T00:00:01Z") + seconds * 1000).toISOString();
    let seq = 0;
    // span のイベント（step_id は span の id、親子は parent_id。実行の全体の span は行にしない。#3226）。
    const step = (
      stepId: string,
      kind: string,
      start: number,
      end: number,
      params?: Record<string, string | number>,
      details?: Record<string, unknown>,
      parent = "s0"
    ) => ({
      schema_version: 1,
      seq: ++seq,
      target_id: "a1",
      attempt: 0,
      emitted_at: at(end),
      type: "step",
      step_id: stepId,
      kind,
      status: "done",
      started_at: at(start),
      finished_at: at(end),
      ...(params ? { params } : {}),
      ...(details ? { details } : {}),
      name: kind === "answer_step" ? "rag.engine.stage" : `rag.${kind}`,
      parent_id: parent,
      trace_id: SPAN_TRACE_ID,
    });
    const progress = [
      { ...step("s0", "s0", 0, 9), name: "rag.answer", parent_id: undefined, root: true },
      // 質問を補い、検索が要るかを分けるの詳細（#2341。パイプラインの工程の詳細）。
      step("s1", "history_rewrite", 0, 0.4, undefined, {
        fields: [
          { label: "参照した会話", value: "2 件の発言" },
          { label: "書き換えた質問", value: "合成の書き換えた質問" },
        ],
      }),
      step("s2", "answer_step", 0.4, 1.2, { name: "質問の理解", llm_calls: 1 }),
      step("s3", "answer_step", 1.2, 9, { name: "回答生成フロー", llm_calls: 2 }),
      // 工程の詳細（見出しと値・行。#2294 / #2341。backend が回答の記録の工程の詳細を段の詳細にする）。
      step(
        "s4",
        "answer_step",
        1.3,
        1.34,
        { name: "文書検索", note: "該当なし" },
        { fields: [{ label: "検索の候補", value: "0 件" }, { label: "結果", value: "回答に渡す根拠 0 件" }], lines: ["検索文: 2 本"] },
        "s3"
      ),
      step("s5", "answer_step", 2, 9, { name: "回答文の生成と引用の確認（1回目）", llm_calls: 2 }, undefined, "s3"),
      { schema_version: 1, seq: ++seq, target_id: "a1", attempt: 0, emitted_at: at(9), type: "terminal", status: "done" },
    ];
    await page.emulateMedia({ colorScheme: theme });
    await mockChat(page, "ready", [userMessage, { ...assistantMessage, progress }]);

    await page.goto("/previous-chat");
    await selectSearchAnswerProfile(page, "経理アシスタント");
    const history = await openChatHistory(page);
    await history.getByRole("button", { name: /^経費の上限は？ 2件/ }).click();
    if (await history.isVisible().catch(() => false)) {
      // lg 未満の履歴はシート。会話を選ぶと閉じる。
      await expect(page.getByRole("dialog", { name: "会話の履歴" })).toHaveCount(0);
    }

    const summary = page.getByTestId("chat-answer-progress-summary");
    await expect(summary).toHaveText("処理の経過（5 ステップ・9.0 秒）");
    const process = page.getByRole("region", { name: "処理の経過" });
    // 完了した回答は一覧を閉じて出し（#2118）、押すと開く。
    await expect(process.locator("details").first()).not.toHaveAttribute("open", "");
    await summary.click();
    await expect(process.locator("details").first()).toHaveAttribute("open", "");
    const nested = page.getByTestId("chat-answer-progress-step-s4");
    await expect(nested).toHaveAttribute("data-level", "1");
    await expect(nested).toContainText("検索文から根拠の候補を集める");
    // 記録済みの結果は共通の摘要行に出し、補足の note は展開先に保持する。
    await expect(nested).not.toContainText("該当なし");
    await expect(process.locator("[data-run-result-summary]")).toHaveText(["回答に渡す根拠 0 件"]);
    await expect(nested).toContainText("0.1 秒未満");
    const understood = page.getByTestId("chat-answer-progress-step-s2");
    await expect(understood).not.toContainText("LLM 1 回");
    await expect(understood).toContainText("0.8 秒");
    // 工程の行は span なので、開くと工程の詳細の後ろに技術の値（span の名前）が付く（既定で閉じる。#2294 / #3226）。
    await inspectTraceStep(page, process, "s2");
    await expect(page.locator("[data-trace-technical]")).toContainText("rag.engine.stage");
    await page.getByRole("button", {name: "経過に戻る", exact: true}).click();
    const nestedToggle = page.getByTestId("chat-answer-progress-step-s4-toggle");
    await expect(nestedToggle).toHaveAttribute("aria-expanded", "false");
    await nestedToggle.click();
    await expect(nestedToggle).toHaveAttribute("aria-expanded", "true");
    const nestedDetails = page.getByTestId("chat-answer-progress-step-s4-details");
    // 文字の横のアイコン（状態・開閉の印）は、文字の 1 行目の中心にそろえる（#2371）。
    expect(await findIconTextMisalignment(page, { root: '[data-testid="chat-answer-progress"]' })).toEqual([]);
    await expect(nestedDetails.locator("dt").first()).toHaveText("検索の候補");
    await expect(nestedDetails).toContainText("回答に渡す根拠 0 件");
    await expect(nestedDetails).toContainText("検索文: 2 本");
    await nestedToggle.click();
    await expect(nestedDetails).toBeHidden();
    // パイプラインの工程（質問を補い、検索が要るかを分ける）の詳細も同じ形で開ける（#2341）。
    await page.getByTestId("chat-answer-progress-step-s1-toggle").click();
    await expect(page.getByTestId("chat-answer-progress-step-s1-details")).toContainText("合成の書き換えた質問");
    await page.getByTestId("chat-answer-progress-step-s1-toggle").click();
    // 完了した一覧は時間の線つき（375px は線を隠し、所要時間の文字だけ）。
    const bars = process.locator("[data-run-timeline-bar]");
    await expect(bars).toHaveCount(5);
    if ((page.viewportSize()?.width ?? 1280) >= 1280) await expect(bars.first()).toBeVisible();
    else await expect(bars.first()).toBeHidden();
    await expect(page.getByTestId("chat-answer-progress-step-s1")).toContainText("質問を補い、検索が要るかを分ける");
    // 状態は英語の生の値ではなくアイコンと読み上げの文言で示す。「実行記録」の表示は無い。
    await expect(process.getByText(/complete/)).toHaveCount(0);
    await expect(page.getByText(/実行記録/)).toHaveCount(0);
    // 処理の経過 → 回答の本文 → 根拠の一覧 → 評価 の順（処理の経過は回答の上。#2115）。
    const [answerBox, citationBox, processBox, feedbackBox] = await Promise.all([
      page.getByText(assistantMessage.content).first().boundingBox(),
      page.locator("summary").filter({ hasText: "AI に渡した 1 件" }).boundingBox(),
      summary.boundingBox(),
      page.getByRole("group", { name: "この回答で質問は解決しましたか？" }).boundingBox(),
    ]);
    expect(processBox!.y).toBeLessThan(answerBox!.y);
    expect(answerBox!.y).toBeLessThan(citationBox!.y);
    expect(citationBox!.y).toBeLessThan(feedbackBox!.y);
    // 字下げは位置でも分かる（入れ子の行の左端が親より右）。
    const [parentLeft, childLeft] = await Promise.all([
      page.getByTestId("chat-answer-progress-step-s3").locator("svg").first().boundingBox(),
      nested.locator("svg").first().boundingBox(),
    ]);
    expect(childLeft!.x).toBeGreaterThan(parentLeft!.x);
    await expectNoPageOverflow(page);
  });
}
// #4787: 挨拶・雑談と分けた発話は検索を飛ばす。処理の経過に「検索せずに短く応じる」と理由を出し、根拠の一覧は出さない。
test("挨拶への応答は処理の経過に「検索せずに短く応じる」を出し、根拠を出さない（#4787）", { tag: "@responsive" }, async ({ page }) => {
  const at = (seconds: number) => new Date(Date.parse("2026-01-01T00:00:01Z") + seconds * 1000).toISOString();
  let seq = 0;
  const step = (stepId: string, kind: string, start: number, end: number, details?: Record<string, unknown>) => ({
    schema_version: 1,
    seq: ++seq,
    target_id: "a1",
    attempt: 0,
    emitted_at: at(end),
    type: "step",
    step_id: stepId,
    kind,
    status: "done",
    started_at: at(start),
    finished_at: at(end),
    ...(details ? { details } : {}),
    name: `rag.${kind}`,
    parent_id: "s0",
    trace_id: SPAN_TRACE_ID,
  });
  const progress = [
    { ...step("s0", "s0", 0, 3), name: "rag.answer", parent_id: undefined, root: true },
    step("s1", "history_rewrite", 0, 1.2, {
      fields: [
        { label: "参照した会話", value: "なし（会話の最初の発話）" },
        { label: "結果", value: "書き換えなし（元の質問のまま）" },
        { label: "発話の種類", value: "挨拶・お礼（検索の要らない発話）" },
      ],
    }),
    step("s2", "small_talk_reply", 1.2, 3, {
      fields: [{ label: "結果", value: "挨拶・お礼のため検索せずに応じました（引用なし）" }],
    }),
    { schema_version: 1, seq: ++seq, target_id: "a1", attempt: 0, emitted_at: at(3), type: "terminal", status: "done" },
  ];
  const reply = "合成の挨拶への短い応答です。";
  await mockChat(page, "ready", [
    { ...userMessage, content: "合成の挨拶" },
    { ...assistantMessage, content: reply, citations: [], progress },
  ]);

  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");
  const history = await openChatHistory(page);
  await history.getByRole("button", { name: /^経費の上限は？ 2件/ }).click();
  if (await history.isVisible().catch(() => false)) {
    await expect(page.getByRole("dialog", { name: "会話の履歴" })).toHaveCount(0);
  }

  await expect(page.getByText(reply).first()).toBeVisible();
  const summary = page.getByTestId("chat-answer-progress-summary");
  await expect(summary).toHaveText("処理の経過（2 ステップ・3.0 秒）");
  await summary.click();
  const process = page.getByRole("region", { name: "処理の経過" });
  await expect(page.getByTestId("chat-answer-progress-step-s1")).toContainText("質問を補い、検索が要るかを分ける");
  const skipped = page.getByTestId("chat-answer-progress-step-s2");
  await expect(skipped).toContainText("検索せずに短く応じる");
  // 検索しなかった理由は、畳んだ行の結果にも出る。
  await expect(process.locator("[data-run-result-summary]")).toHaveText([
    "書き換えなし（元の質問のまま）",
    "挨拶・お礼のため検索せずに応じました（引用なし）",
  ]);
  await page.getByTestId("chat-answer-progress-step-s1-toggle").click();
  await expect(page.getByTestId("chat-answer-progress-step-s1-details")).toContainText("挨拶・お礼（検索の要らない発話）");
  // 検索していないので、根拠の一覧（AI に渡した件数）は出ない。
  await expect(page.locator("summary").filter({ hasText: /AI に渡した/ })).toHaveCount(0);
  await expectNoPageOverflow(page);
});

test("回答の根拠は Agent と同じ一覧（まとまりの表示・タブなし）で、カードの「根拠を表示」でパネルを開く（#2388）", { tag: "@responsive" }, async ({ page }, testInfo) => {
  // chunk の ID は「文書 ID:chunk set の hash:番号」の長い文字列。既定では画面に出さない。
  const longId = (n: number) => `doc-1:${"a1b2c3d4".repeat(8)}:${n}`;
  const evidenceChunk = (n: number, text: string, metadata: Record<string, unknown>) => ({
    document_id: "doc-1",
    chunk_id: longId(n),
    text,
    score: 0.5,
    rerank_score: 0.8,
    file_name: "経費規程.pdf",
    category_name: null,
    metadata,
  });
  const citations = [
    evidenceChunk(1, "1 回の申請の上限は 10 万円です。", {
      page_start: 2,
      section_title: "第 2 章 上限",
      evidence_role: "retrieved_anchor",
      evidence_model_used: true,
      evidence_answer_use: "confirmed",
    }),
    evidenceChunk(2, "上限を超える場合は事前に申請します。", {
      page_start: 2,
      evidence_role: "neighbor_context",
      evidence_model_used: false,
    }),
    evidenceChunk(3, "申請の画面で金額を入力します。", {
      page_start: 5,
      evidence_role: "operation_context",
      evidence_model_used: false,
    }),
  ];
  const answerDiagnostics = {
    confidence: "high",
    execution_steps: [],
    evidence_tree: [
      {
        parent_id: "doc-1:p1",
        source: "経費規程.pdf",
        page: 2,
        children: [
          { chunk_id: longId(1), role: "retrieved_anchor", is_model_used: true, answer_use: "confirmed" },
          { chunk_id: longId(2), role: "neighbor_context", is_model_used: false },
        ],
      },
      {
        parent_id: "doc-1:p2",
        source: "経費規程.pdf",
        page: 5,
        children: [{ chunk_id: longId(3), role: "operation_context", is_model_used: false }],
      },
    ],
  };
  const streamBody = [
    sseStart,
    `event: delta\ndata: ${JSON.stringify({ model_id: "m1", text: "経費の上限は 10 万円です。" })}\n\n`,
    `event: metadata\ndata: ${JSON.stringify({ model_id: "m1", message_id: "a1", trace_id: "t1", elapsed_ms: 5, guardrail_warnings: [], answer_diagnostics: answerDiagnostics })}\n\n`,
    `event: citations\ndata: ${JSON.stringify({ model_id: "m1", citations })}\n\n`,
    `event: done\ndata: ${JSON.stringify({ model_id: "m1", message_id: "a1" })}\n\n`,
  ].join("");
  await mockChat(page, "ready", [], { streamBody });

  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");
  await page.getByRole("button", { name: "新しい会話" }).click();
  await page.getByRole("textbox").fill(userMessage.content);
  await page.getByRole("button", { name: "送信" }).click();

  // 見出しは Agent と同じ書き方（まとまりの数を出さない。#2388）。
  const summary = page
    .locator("summary")
    .filter({ hasText: "AI に渡した 3 件 ／ 回答で引用 1 件" });
  await expect(summary).toBeVisible();
  await expect(page.getByText(/のまとまり/)).toHaveCount(0);
  await summary.click();
  const evidence = page.getByTestId("answer-citations");
  // 実行記録の側には根拠の構成を重ねて出さない。
  await expect(page.getByText(/^根拠の構成/)).toHaveCount(0);
  // まとまりの表示（見方の切り替え・まとまりの数・役割）は持たない。文書名と節はカードのチップにある。
  await expect(evidence.getByRole("tab")).toHaveCount(0);
  const cards = evidence.getByTestId("evidence-card");
  await expect(cards).toHaveCount(3);
  await expect(cards.nth(0).getByTestId("evidence-chips")).toContainText("第 2 章 上限");
  await expect(evidence).not.toContainText(/neighbor_context|operation_context|retrieved_anchor|検索で見つかった箇所/);
  await expect(evidence.getByText(longId(1))).toHaveCount(0);
  await expect(cards.nth(0).getByText("回答で引用", { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath(`chat-evidence-list-${testInfo.project.name}.png`) });
  // カードの「根拠を表示」（Agent と同じ名前）は、本文の根拠の行と同じ右のサイドパネル（#2360）を開く。
  await expect(evidence.getByRole("button", { name: "根拠を表示" })).toHaveCount(3);
  const cardOpen = evidence.getByRole("button", { name: "経費規程.pdf の根拠を表示" }).first();
  await cardOpen.click();
  const preview = page.getByRole("dialog", { name: "回答の根拠" });
  await expect(preview).toBeVisible();
  await expect(preview.getByTestId("evidence-source-summary").getByTestId("evidence-file-name")).toHaveText("経費規程.pdf");
  await expect(preview.getByTestId("evidence-source-summary")).toContainText("1 回の申請の上限は 10 万円です。");
  await expect(preview.getByTestId("evidence-source-preview")).toBeVisible();
  // 右端に付き、375px は全画面のシート。
  // 右から滑り出し切るのを待つ。
  const viewport = page.viewportSize()!;
  await expect
    .poll(async () => {
      const box = await preview.boundingBox();
      return box ? Math.round(box.x + box.width) : -1;
    })
    .toBe(viewport.width);
  if (viewport.width < 640) expect(Math.round((await preview.boundingBox())!.x)).toBe(0);
  await page.screenshot({ path: testInfo.outputPath(`chat-citation-source-sheet-${testInfo.project.name}.png`) });
  await preview.getByRole("button", { name: "閉じる" }).click();
  await expect(preview).toBeHidden();
  await expect(cardOpen).toBeFocused();
  // 一覧は一定の高さを超えたら中で縦にスクロールする（共有の bounded-scroll-area-lg）。
  await expect(evidence.locator("ul.bounded-scroll-area-lg")).toHaveCSS("overflow-y", "auto");
  await expectNoPageOverflow(page);
});

test("表の行の根拠のチップは章節を 1 つにし、文脈ヘッダ・分割方針を出さない（#5303）", { tag: "@responsive" }, async ({ page }, testInfo) => {
  // 節が 1 段の表の行（見出しと階層が同じシート名）。文脈ヘッダは「ファイル名 > 階層」。
  const citations = [1, 2].map((row) => ({
    document_id: "doc-x",
    chunk_id: `doc-x:cs_x:${row}`,
    text: `列 A: 合成の値 ${row} / 列 B: 合成の値 ${row + 10}`,
    score: 0.5,
    rerank_score: 0.8,
    file_name: "合成の表.xlsx",
    category_name: null,
    metadata: {
      content_kind: "record",
      section_title: "シート A",
      section_path: "シート A",
      chunk_profile: "structure_v1",
      context_header: "合成の表.xlsx > シート A",
      context_header_enabled: true,
      recipe_slot_no: 1,
      evidence_model_used: row === 1,
    },
  }));
  const streamBody = [
    sseStart,
    `event: delta\ndata: ${JSON.stringify({ model_id: "m1", text: "合成の値は 1 です。" })}\n\n`,
    `event: metadata\ndata: ${JSON.stringify({ model_id: "m1", message_id: "a1", trace_id: "t1", elapsed_ms: 5, guardrail_warnings: [] })}\n\n`,
    `event: citations\ndata: ${JSON.stringify({ model_id: "m1", citations })}\n\n`,
    `event: done\ndata: ${JSON.stringify({ model_id: "m1", message_id: "a1" })}\n\n`,
  ].join("");
  await mockChat(page, "ready", [], { streamBody });

  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");
  await page.getByRole("button", { name: "新しい会話" }).click();
  await page.getByRole("textbox").fill("列 A の値は？");
  await page.getByRole("button", { name: "送信" }).click();

  const summary = page.locator("summary").filter({ hasText: "AI に渡した 2 件 ／ 回答で引用 1 件" });
  await summary.click();
  const cards = page.getByTestId("answer-citations").getByTestId("evidence-card");
  await expect(cards).toHaveCount(2);
  for (const card of await cards.all()) {
    await expect(card.getByTestId("evidence-chips").locator("dd")).toHaveText(["表の行", "シート A"]);
    await expect(card).not.toContainText(/structure_v1|record|合成の表\.xlsx > シート A/);
  }
  await page.screenshot({ path: testInfo.outputPath(`chat-evidence-record-chips-${testInfo.project.name}.png`) });
  await expectNoPageOverflow(page);
});

test("回答フローの回答ではチャットにも根拠パネルと会話から補った質問を表示する", { tag: "@responsive" }, async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const answerDiagnostics = {
    confidence: "high",
    needs_human_review: false,
    insufficient_reason: "",
    reasoning_summary: "引用照合済みの説明 1 件、原文のみ提示 0 件、原文と一致せず除外 0 件。",
    external_data_required: true,
    external_data_items: ["申請者の役職"],
    // 回答の対応と業務ガイド（#1252）。
    outcome: "needs_environment_data",
    guide: { guide_id: "g1", title: "経費の上限を確かめる", revision: 3 },
    question_type: ["規則"],
    original_question: "それの上限は？",
    rewritten_question: "経費精算の上限額は？",
    generated_queries: [],
    execution_steps: [{ name: "質問の理解", status: "complete", elapsed_seconds: 0.2, llm_calls: 0 }],
    evidence_tree: [],
    models: {
      llm: { model_id: "m1", label: "MODEL 1" },
      attached_images: 2,
      embedding: "cohere.embed-v4.0",
      rerank: "cohere.rerank-v4.0-fast",
    },
  };
  const streamBody = [
    sseStart,
    `event: delta\ndata: ${JSON.stringify({ model_id: "m1", text: "経費の上限は 10 万円です。\n\n資料により確認できた事項\n\n・1 回の申請の上限は 10 万円です。\n根拠：経費規程.pdf p.2" })}\n\n`,
    `event: metadata\ndata: ${JSON.stringify({ model_id: "m1", message_id: "a1", trace_id: "t1", elapsed_ms: 5, guardrail_warnings: [], answer_diagnostics: answerDiagnostics })}\n\n`,
    `event: citations\ndata: ${JSON.stringify({
      model_id: "m1",
      citations: [
        {
          document_id: "doc-1",
          chunk_id: "doc-1:c2",
          text: "1 回の申請の上限は 10 万円です。",
          score: 0.5,
          rerank_score: 0.9,
          file_name: "経費規程.pdf",
          category_name: null,
          metadata: { page_start: 2 },
        },
      ],
    })}\n\n`,
    `event: done\ndata: ${JSON.stringify({ model_id: "m1", message_id: "a1" })}\n\n`,
  ].join("");
  await mockChat(page, "ready", [], { streamBody });

  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");
  await page.getByRole("button", { name: "新しい会話" }).click();
  await page.getByRole("textbox").fill(userMessage.content);
  await page.getByRole("button", { name: "送信" }).click();

  // 処理の経過は回答の上（作成中の「N ステップ完了」の場所のまま。#2115）、回答の下は AI に渡した箇所 → 評価 の順
  // （#1417）。回答の記録の詳細は処理の経過の中の「処理の詳細」に畳む（名前は「処理の経過」1 つ。旧「回答の実行記録」。#2325）。
  const process = page.getByRole("region", { name: "処理の経過" });
  await expect(process).toBeVisible();
  await expect(page.getByText(/実行記録/)).toHaveCount(0);
  const panel = await openAnswerProcessDetails(page, "chat-answer-progress");
  await expect(panel).toBeVisible();
  const citationSummary = page.locator("summary").filter({ hasText: "AI に渡した 1 件" });
  const feedback = page.getByRole("group", { name: "この回答で質問は解決しましたか？" });
  await expect(citationSummary).toBeVisible();
  await expect(feedback).toBeVisible();
  const [citationBox, panelBox, feedbackBox] = await Promise.all([
    citationSummary.boundingBox(),
    process.boundingBox(),
    feedback.boundingBox(),
  ]);
  expect(citationBox?.y ?? Number.NEGATIVE_INFINITY).toBeGreaterThan(panelBox?.y ?? Number.POSITIVE_INFINITY);
  expect(feedbackBox?.y ?? Number.NEGATIVE_INFINITY).toBeGreaterThan(citationBox?.y ?? Number.POSITIVE_INFINITY);
  await expect(panel.getByText("会話の流れから補った質問: 経費精算の上限額は？")).toHaveCount(0);
  await expect(panel.getByText("信頼度: high")).toHaveCount(0);
  await expect(panel.getByTestId("answer-outcome-badge")).toHaveCount(0);
  await expect(panel.getByTestId("answer-guide-badge")).toHaveCount(0);
  // 1 列（既定のモデル）でも、どのモデルの回答か・使ったモデルを出す（#649）。
  // 回答モデルへ根拠の画像を添付した回答（診断の models.attached_images）は、見出しにそのことを添える（#3444）。
  await expect(page.getByRole("heading", { name: "回答モデル: MODEL 1（画像も参照）", exact: true })).toBeVisible();
  const models = panel.getByTestId("answer-models");
  await expect(models).toContainText("使用したモデル");
  await expect(models.locator("dd").filter({ hasText: /^MODEL 1$/ })).toHaveCount(1);
  await expect(models.locator('dd[title="m1"]')).toHaveText("MODEL 1");
  await expect(models).not.toContainText("添付した画像");
  await expect(panel.locator("[data-process-identifier]")).toHaveCount(3);
  await expect(models).toContainText("cohere.embed-v4.0");
  await expect(models).toContainText("cohere.rerank-v4.0-fast");
  // rag_poc の回答 viewer と同じ情報（判断理由・外部データの確認・問い合わせ型）と本文の構成（#651）。
  await expect(panel.getByText("問い合わせ型: 規則")).toHaveCount(0);
  // 質問から読み取った条件（#652）も記録として出す。
  await expect(panel.getByTestId("auto-field-filter")).toHaveCount(0);
  await expect(panel.getByText(/^判断理由: 引用照合済みの説明 1 件/)).toHaveCount(0);
  // 資料では決まらない値の案内は「詳細」に畳まず、回答の本文の直下に出す（#2096）。
  const externalData = page.getByRole("status").filter({ hasText: "業務システムで確かめる値" });
  await expect(externalData).toContainText("申請者の役職");
  await expect(panel.getByRole("status").filter({ hasText: "業務システムで確かめる値" })).toHaveCount(0);
  const answerText = page.getByTestId("answer-text");
  await expect(answerText.getByRole("heading", { name: "資料により確認できた事項" })).toBeVisible();
  // 処理の経過と回答の本文の間に、節の見出しと同じ書式の見出し「回答」（h3）を出す（#3433）。本文の領域の名前にもなる。
  const answerBody = page.getByRole("region", { name: "回答", exact: true });
  const answerHeading = answerBody.getByRole("heading", { level: 3, name: "回答", exact: true });
  await expect(answerHeading).toBeVisible();
  await expect(answerBody.getByTestId("answer-text")).toBeVisible();
  const [processBox, answerHeadingBox, answerTextBox] = await Promise.all([
    process.boundingBox(),
    answerHeading.boundingBox(),
    answerText.boundingBox(),
  ]);
  expect(answerHeadingBox!.y).toBeGreaterThan(processBox!.y);
  expect(answerTextBox!.y).toBeGreaterThan(answerHeadingBox!.y);
  const headingStyles = await page.evaluate(() => {
    const style = (selector: string) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const { fontSize, fontWeight, color, lineHeight } = getComputedStyle(element);
      return { fontSize, fontWeight, color, lineHeight };
    };
    return { answer: style('[data-testid="chat-answer-heading"]'), section: style('[data-testid="answer-text"] section h4') };
  });
  expect(headingStyles.answer).not.toBeNull();
  expect(headingStyles.answer).toEqual(headingStyles.section);
  // 節の見出しの前は段落の間（0.75rem）より広い 1.25rem（17.5px）を空け、要約の段落と節を見分けられる（#2325）。
  const headingGap = await answerText.evaluate((element) => {
    const paragraph = element.querySelector(":scope > :first-child p:last-child");
    const heading = element.querySelector(":scope > section h4");
    if (!paragraph || !heading) return null;
    return heading.getBoundingClientRect().top - paragraph.getBoundingClientRect().bottom;
  });
  expect(headingGap).not.toBeNull();
  expect(headingGap!).toBeCloseTo(17.5, 0);
  await expect(answerText.getByRole("listitem")).toContainText("1 回の申請の上限は 10 万円です。");
  await expect(answerText.getByText("根拠：経費規程.pdf p.2")).toBeVisible();
  // 根拠の行から、当たる引用の原文のプレビューを右のサイドパネルで開ける（#657 / #2360）。Esc で閉じると
  // フォーカスは根拠の行へ戻る。
  const citationButton = answerText.getByRole("button", { name: "根拠：経費規程.pdf p.2 の原文を開く" });
  await citationButton.focus();
  await page.keyboard.press("Enter");
  const preview = page.getByRole("dialog", { name: "回答の根拠" });
  await expect(preview).toBeVisible();
  await expect(preview.getByTestId("evidence-source-summary").getByTestId("evidence-file-name")).toHaveText("経費規程.pdf");
  await page.keyboard.press("Escape");
  await expect(preview).toBeHidden();
  await expect(citationButton).toBeFocused();
});

test("IME の変換を確定する Enter では送信しない（#459）", async ({ page }) => {
  await mockChat(page);
  let calls = 0;
  await page.route("**/api/chat/conversations/*/messages/stream", () => {
    calls += 1;
    return new Promise<void>(() => undefined);
  });

  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");
  await page.getByRole("button", { name: "新しい会話" }).click();

  const composer = page.getByRole("textbox", { name: "質問", exact: true });
  await composer.fill("けいひのじょうげん");
  // 変換中の keydown（isComposing=true）は送信しない。
  await composer.dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true, bubbles: true });
  await expect(composer).toHaveValue("けいひのじょうげん");
  expect(calls).toBe(0);

  // 変換を確定した後の Enter は送信する。
  await composer.press("Enter");
  await expect.poll(() => calls).toBe(1);
});

test("送信と停止は同じボタンで、生成中の Enter では停止しない（#413）", { tag: "@responsive" }, async ({ page }) => {
  await mockChat(page);
  let calls = 0;
  let aborted = 0;
  page.on("requestfailed", (request) => {
    if (request.url().includes("/messages/stream")) aborted += 1;
  });
  // 応答を返さず、生成中のままにする（mockChat より後に登録したものが優先される）。
  await page.route("**/api/chat/conversations/*/messages/stream", () => {
    calls += 1;
    return new Promise<void>(() => undefined);
  });

  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");
  await page.getByRole("button", { name: "新しい会話" }).click();

  const composer = page.getByRole("textbox", { name: "質問", exact: true });
  const button = page.getByTestId("chat-run-stop");
  await expect(button).toHaveAccessibleName("送信");
  // 入力が空の間は送信できない（フォーカスは受ける）。
  await expect(button).toHaveAttribute("aria-disabled", "true");

  await composer.fill("経費の上限は？");
  await expect(button).not.toHaveAttribute("aria-disabled", "true");
  const idleBox = await button.boundingBox();
  await button.click();
  await expect(button).toHaveAccessibleName("停止");
  await expect(button).toBeFocused();
  const runningBox = await button.boundingBox();
  expect(runningBox?.x).toBe(idleBox?.x);
  expect(runningBox?.width).toBe(idleBox?.width);

  // 生成中も次の質問を書ける。Enter では停止も送信もしない。
  await composer.fill("次の質問");
  await composer.press("Enter");
  await page.waitForTimeout(300);
  await expect(button).toHaveAccessibleName("停止");
  await expect(composer).toBeFocused();
  expect(calls).toBe(1);
  expect(aborted).toBe(0);

  // 停止で中断する。フォーカスはボタンに残る。
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(button).toHaveAccessibleName("送信");
  await expect(button).toBeFocused();
  await expect.poll(() => aborted).toBe(1);

  // 停止の後に再び送信できる（書いておいた次の質問）。
  await expect(composer).toHaveValue("次の質問");
  await button.click();
  await expect.poll(() => calls).toBe(2);
  await expect(button).toHaveAccessibleName("停止");
  await expectNoPageOverflow(page);
});

test("会話の履歴は既定で閉じ、開くとチャットの左に並び、開閉の状態が再読込で残る（#664）", { tag: "@responsive" }, async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockChat(page, "ready", [userMessage, assistantMessage]);
  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");

  await expectChatWorkspaceLayout(page, "desktop");
  const toggle = page.getByTestId("chat-history-toggle");
  await expect(toggle).toHaveAccessibleName("会話の履歴");
  // 新しい会話は履歴を開かなくても押せる。
  await expect(page.getByRole("button", { name: "新しい会話", exact: true })).toBeVisible();

  const history = await openChatHistory(page);
  await expect(page.getByRole("complementary", { name: "会話の履歴" })).toBeVisible();
  const chat = page.getByRole("region", { name: "チャット" });
  const [historyBox, chatBox] = await Promise.all([history.boundingBox(), chat.boundingBox()]);
  if (!historyBox || !chatBox) throw new Error("レイアウトを計測できません。");
  expect(Math.abs(historyBox.y - chatBox.y)).toBeLessThanOrEqual(1);
  expect(chatBox.x).toBeGreaterThan(historyBox.x + historyBox.width);

  // 会話を選んでもインラインのパネルは開いたまま。今の会話の名前は上端に出る。
  await history.getByRole("button", { name: /^経費の上限は？ 2件/ }).click();
  await expect(page.getByTestId("chat-conversation-title")).toHaveText("経費の上限は？");
  await expect(history).toBeVisible();

  // 開閉の状態は作業状態として残る（workspace-state.md）。
  await page.reload();
  await expect(page.getByTestId("chat-history")).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await toggle.click();
  await expectChatWorkspaceLayout(page, "desktop");
  await page.reload();
  await expectChatWorkspaceLayout(page, "desktop");
  await expectNoPageOverflow(page);
});

for (const change of ["disabled", "inert", "hidden", "display-none"] as const) {
  test(`会話の履歴のシートは、フォーカスを持つ要素が押せなくなっても（${change}）、フォーカスを保って Escape で閉じられる (#6078)`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await mockChat(page, "ready", [userMessage, assistantMessage]);
    await page.goto("/previous-chat");
    await selectSearchAnswerProfile(page, "経理アシスタント");
    const toggle = page.getByTestId("chat-history-toggle");
    const sheet = page.getByRole("dialog", { name: "会話の履歴" });
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(sheet).toBeVisible();
    const row = sheet.getByRole("button", { name: /^経費の上限は？ 2件/ });
    await row.focus();
    await expect(row).toBeFocused();
    // 製品の状態の変化（端に着いた「次へ」の無効化・区画の折りたたみ・非表示）に当たる変化を、フォーカスを持つ要素に起こす。
    await row.evaluate((element, how) => {
      const button = element as HTMLButtonElement;
      if (how === "disabled") button.disabled = true;
      if (how === "inert") button.inert = true;
      if (how === "hidden") button.hidden = true;
      if (how === "display-none") button.style.display = "none";
    }, change);
    // フォーカスは画面の外（body）へ落ちたままにならず、シートへ戻る。
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("role"))).toBe("dialog");
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))).toBe(true);
    await sheet.focus();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(toggle).toBeFocused();
  });
}

test("375px では会話の履歴をシートで開き、Esc・外側・会話の選択で閉じてフォーカスを開閉ボタンへ戻す（#664）", { tag: "@responsive" }, async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await mockChat(page, "ready", [userMessage, assistantMessage]);
  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");
  await expectChatWorkspaceLayout(page, "mobile");

  const toggle = page.getByTestId("chat-history-toggle");
  const sheet = page.getByRole("dialog", { name: "会話の履歴" });

  // キーボードで開く → 閉じるボタンへフォーカス → Tab は中で回る → Esc で閉じてボタンへ戻る。
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(sheet).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(sheet.getByRole("button", { name: "会話の履歴を閉じる" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(sheet.getByRole("tab", { name: "すべての会話" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(sheet.getByRole("tabpanel")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(sheet.getByRole("searchbox", { name: "会話名・質問・回答で検索" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(sheet.getByRole("button", { name: /^経費の上限は？ 2件/ })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toBeFocused();

  // シートの外側（scrim）を押すと閉じる。
  await toggle.click();
  await expect(sheet).toBeVisible();
  await expectNoPageOverflow(page);
  await page.getByTestId("chat-history-scrim").click({ position: { x: 360, y: 400 } });
  await expect(sheet).toBeHidden();

  // 会話を選ぶと閉じ、今の会話の名前が上端に出る。
  await toggle.click();
  await sheet.getByRole("button", { name: /^経費の上限は？ 2件/ }).click();
  await expect(sheet).toBeHidden();
  await expect(toggle).toBeFocused();
  await expect(page.getByTestId("chat-conversation-title")).toHaveText("経費の上限は？");
  await expect(page.getByText("経費の上限は 10 万円です。").first()).toBeVisible();

  // モーダルのシートの開閉は残さない（再読込で画面を塞がない）。
  await toggle.click();
  await expect(sheet).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("chat-history-toggle")).toHaveAttribute("aria-expanded", "false");
  await expect(sheet).toBeHidden();
});

test("会話を選ばずに送信すると会話を作って回答する（#664）", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockChat(page);
  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");

  await expect(page.getByText("質問を入力して会話を始めます")).toBeVisible();
  // 会話を選んでいない間は、上端に会話の名前を出さない。
  await expect(page.getByTestId("chat-conversation-title")).toHaveCount(0);
  const created = page.waitForRequest(
    (request) =>
      request.method() === "POST" && new URL(request.url()).pathname === "/api/chat/conversations"
  );
  const composer = page.getByRole("textbox", { name: "質問", exact: true });
  await expect(composer).toBeEnabled();
  await composer.fill("経費の上限は？");
  await page.getByRole("button", { name: "送信" }).click();
  await created;

  await expect(page.getByText("経費の上限は 10 万円です。").first()).toBeVisible();
  await expect(page.getByTestId("chat-conversation-title")).toHaveText("経費の上限は？");
});

const faqSuggestions = [1, 2, 3].map((index) => ({
  id: `faq-${index}`,
  question: `経費の上限について ${index}`,
  answer: `承認済みの回答 ${index}`,
  score: 0.95 - index / 100,
}));

for (const viewport of [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`近い登録済み Q&A があれば、Q&Aか「どれでもない」を選んでから回答する（#684・#5107） (${viewport.name})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockChat(page);
    const suggestQueries: Record<string, unknown>[] = [];
    await page.route("**/api/search-answer-profiles/*/approved-faq/suggest", async (route) => {
      suggestQueries.push(route.request().postDataJSON() as Record<string, unknown>);
      await route.fulfill({
        json: {
          data: { suggestions: faqSuggestions, question_context_token: "faq-token" },
          error_messages: [],
          warning_messages: [],
        },
      });
    });
    const clarifyQueries: Record<string, unknown>[] = [];
    await page.route("**/api/search-answer-profiles/*/clarifications/suggest", async (route) => {
      clarifyQueries.push(route.request().postDataJSON() as Record<string, unknown>);
      await route.fulfill({
        json: {
          data: { suggestion: null, question_context_token: "faq-token" },
          error_messages: [],
          warning_messages: [],
        },
      });
    });
    const streamBodies: Record<string, unknown>[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/messages/stream")) {
        streamBodies.push(request.postDataJSON() as Record<string, unknown>);
      }
    });

    await page.goto("/previous-chat");
    await selectSearchAnswerProfile(page, "経理アシスタント");
    const composer = page.getByRole("textbox", { name: "質問", exact: true });
    await composer.fill("経費の上限は？");
    await page.getByRole("button", { name: "送信" }).click();

    // 回答を作る前に、Q&A の候補と「どれでもない」を出す。選ぶまで送らない（飛ばす操作は無い）。
    const choice = page.getByTestId("chat-approved-faq-choice");
    await expect(choice).toContainText("経費の上限は？");
    await expect(choice.getByRole("button", { name: "この Q&A で回答する" })).toHaveCount(3);
    await expect(
      choice.getByRole("button", { name: "どれでもない（資料を検索する）" })
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "送信" })).toBeDisabled();
    // 会話を確定してから照会し、backend が補完した質問で照合する（#5107）。
    expect(suggestQueries).toEqual([{ query: "経費の上限は？", conversation_id: expect.any(String) }]);
    expect(streamBodies).toEqual([]);
    await expectNoPageOverflow(page);

    // 選ぶ前に画面を離れて戻っても（再読込を含む）、同じ質問と候補が残る（作業状態。#702）。
    await page.reload();
    await expect(choice).toContainText("経費の上限は？");
    await expect(choice.getByRole("button", { name: "この Q&A で回答する" })).toHaveCount(3);
    expect(suggestQueries).toHaveLength(1);

    // 選んだ Q&A の id を、照会で済ませた補完の token と一緒に送る（確認の照会はしない）。
    await choice.getByRole("listitem").nth(1).getByRole("button").click();
    await expect(page.getByText("経費の上限は 10 万円です。").first()).toBeVisible();
    await expect(choice).toHaveCount(0);
    expect(streamBodies[0]).toMatchObject({
      content: "経費の上限は？",
      approved_faq_id: "faq-2",
      question_context_token: "faq-token",
    });
    expect(clarifyQueries).toEqual([]);

    // 「どれでもない」は Q&A を使わずに、確認の照会に補完の token を渡してから送る。
    await composer.fill("交通費は？");
    await page.getByRole("button", { name: "送信" }).click();
    await page
      .getByRole("button", { name: "どれでもない（資料を検索する）" })
      .click();
    await expect.poll(() => streamBodies.length).toBe(2);
    expect(clarifyQueries).toEqual([
      { query: "交通費は？", conversation_id: expect.any(String), parent_message_id: "u1", question_context_token: "faq-token" },
    ]);
    expect(streamBodies[1]).toMatchObject({ content: "交通費は？", question_context_token: "faq-token" });
    expect(streamBodies[1]).not.toHaveProperty("approved_faq_id");
    expect(streamBodies[1]).not.toHaveProperty("approved_faq_declined");
  });
}

// #5107: 選んだ登録済み Q&A の回答は原文のまま返り、案内と Q&A の段を出す（自動でそのまま返すことは無い）。
test("選んだ登録済み Q&A の回答は、案内と Q&A の段を出す（#5107）", { tag: "@responsive" }, async ({ page }) => {
  const at = (seconds: number) => new Date(Date.parse("2026-01-01T00:00:01Z") + seconds * 1000).toISOString();
  let seq = 0;
  const step = (stepId: string, kind: string, start: number, end: number, details?: Record<string, unknown>) => ({
    schema_version: 1,
    seq: ++seq,
    target_id: "a1",
    attempt: 0,
    emitted_at: at(end),
    type: "step",
    step_id: stepId,
    kind,
    status: "done",
    started_at: at(start),
    finished_at: at(end),
    ...(details ? { details } : {}),
    name: `rag.${kind}`,
    parent_id: "s0",
    trace_id: SPAN_TRACE_ID,
  });
  const faqQuestion = "合成の設定 A はどこで変えますか？";
  const progress = [
    { ...step("s0", "s0", 0, 1.5), name: "rag.answer", parent_id: undefined, root: true },
    step("s1", "history_rewrite", 0, 1.2, {
      fields: [
        { label: "参照した会話", value: "なし（会話の最初の発話）" },
        { label: "結果", value: "書き換えなし（元の質問のまま）" },
      ],
    }),
    step("s2", "approved_faq_answer", 1.2, 1.5, {
      fields: [
        { label: "結果", value: "選んだ登録済み Q&A の回答をそのまま返しました（検索と回答の生成はしていません）" },
        { label: "選んだ Q&A", value: faqQuestion },
      ],
    }),
    { schema_version: 1, seq: ++seq, target_id: "a1", attempt: 0, emitted_at: at(1.5), type: "terminal", status: "done" },
  ];
  const faqAnswer = "合成の画面 A の設定タブで変えます。";
  const answerDiagnostics = {
    answer_source: "approved_faq",
    outcome: "answered",
    approved_faq_id: "faq-1",
    approved_faq_question: faqQuestion,
    approved_faq_answer: faqAnswer,
    models: { embedding: "", rerank: "" },
  };
  // 登録された回答を原文のまま返す（出典の行も付けない）。
  const answerText = faqAnswer;
  const streamBody = [
    sseStart,
    `event: delta\ndata: ${JSON.stringify({ model_id: "m1", text: answerText })}\n\n`,
    `event: metadata\ndata: ${JSON.stringify({ model_id: "m1", message_id: "a1", trace_id: "t1", elapsed_ms: 5, guardrail_warnings: [], answer_diagnostics: answerDiagnostics, notice: NOTICE })}\n\n`,
    `event: done\ndata: ${JSON.stringify({ model_id: "m1", message_id: "a1" })}\n\n`,
  ].join("");
  await mockChat(
    page,
    "ready",
    [
      { ...userMessage, content: faqQuestion },
      { ...assistantMessage, content: answerText, citations: [], progress, approved_faq_answer: true, notice: NOTICE },
    ],
    { streamBody },
  );
  const suggestQueries: Record<string, unknown>[] = [];
  await page.route("**/api/search-answer-profiles/*/approved-faq/suggest", async (route) => {
    suggestQueries.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({
      json: {
        data: {
          suggestions: [{ id: "faq-1", question: faqQuestion, answer: faqAnswer, score: 0.97 }],
          question_context_token: "faq-token",
        },
        error_messages: [],
        warning_messages: [],
      },
    });
  });
  const streamBodies: Record<string, unknown>[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/messages/stream")) {
      streamBodies.push(request.postDataJSON() as Record<string, unknown>);
    }
  });

  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");
  const history = await openChatHistory(page);
  await history.getByRole("button", { name: /^経費の上限は？ 2件/ }).click();
  if (await history.isVisible().catch(() => false)) {
    await expect(page.getByRole("dialog", { name: "会話の履歴" })).toHaveCount(0);
  }

  // 保存済みの回答: 本文は登録された回答そのまま。見出しはモデル名ではなく Q&A の回答と示し、
  // 直下に、検索と生成をしていない案内を出す（色だけにしない: 見出しと文）。処理の経過に Q&A の段と結果を出す。
  await expect(page.getByText(faqAnswer).first()).toBeVisible();
  await expect(page.getByRole("region", { name: "回答", exact: true })).not.toContainText("出典: 登録済み Q&A");
  await expect(page.getByRole("heading", { name: "登録済み Q&A の回答", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: /^回答モデル/ })).toHaveCount(0);
  await expect(page.getByText("この回答は AI が生成したものです。", { exact: false })).toHaveCount(0);
  const notice = page.getByTestId("answer-faq-direct");
  await expect(notice).toContainText("登録済み Q&A の回答をそのまま表示しています");
  await expect(notice).toContainText(
    "資料の検索と回答の生成はしていないため、引用はありません。",
  );
  const summary = page.getByTestId("chat-answer-progress-summary");
  await expect(summary).toHaveText("処理の経過（2 ステップ・1.5 秒）");
  await summary.click();
  await expect(page.getByTestId("chat-answer-progress-step-s2")).toContainText("選んだ登録済み Q&A の回答を返す");
  await expect(page.getByRole("region", { name: "処理の経過" }).locator("[data-run-result-summary]")).toHaveText([
    "書き換えなし（元の質問のまま）",
    "選んだ登録済み Q&A の回答をそのまま返しました（検索と回答の生成はしていません）",
  ]);
  // 検索していないので、根拠の一覧（AI に渡した件数）は出ない。
  await expect(page.locator("summary").filter({ hasText: /AI に渡した/ })).toHaveCount(0);
  await expectNoPageOverflow(page);

  // 一致度が高くても自動では返さない。候補を選ぶと、その Q&A を指定して送る。
  await page.getByRole("textbox", { name: "質問", exact: true }).fill("合成の設定 A はどこ？");
  await page.getByRole("button", { name: "送信" }).click();
  const choice = page.getByTestId("chat-approved-faq-choice");
  await expect(choice.getByRole("button", { name: "この Q&A で回答する" })).toHaveCount(1);
  expect(streamBodies).toEqual([]);
  expect(suggestQueries).toEqual([{ query: "合成の設定 A はどこ？", conversation_id: expect.any(String), parent_message_id: "u1" }]);
  await choice.getByRole("button", { name: "この Q&A で回答する" }).click();
  await expect.poll(() => streamBodies.length).toBe(1);
  await expect(choice).toHaveCount(0);
  // 届いた回答にも、同じ見出しと案内を出す（配信の診断から読む）。
  await expect(page.getByRole("heading", { name: "登録済み Q&A の回答", exact: true }).last()).toBeVisible();
  await expect(page.getByTestId("answer-faq-direct").last()).toBeVisible();
  await expect(page.getByRole("heading", { name: /^回答モデル/ })).toHaveCount(0);
  await expect(page.getByText("この回答は AI が生成したものです。", { exact: false })).toHaveCount(0);
  await expectNoPageOverflow(page);
  expect(streamBodies[0]).toMatchObject({
    content: "合成の設定 A はどこ？",
    approved_faq_id: "faq-1",
    question_context_token: "faq-token",
  });
});


// #737・#5107: 登録済み Q&A の回答は原文のまま返り、見出しで Q&A の回答と示す（根拠の構成は出さない）。
for (const viewport of [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`登録済み Q&A の回答は原文のまま出し、見出しで示す (${viewport.name})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const answerDiagnostics = {
      answer_source: "approved_faq",
      approved_faq_id: "faq-1",
      approved_faq_question: "経費精算の上限はいくらですか？",
      approved_faq_answer: "1 回の申請の上限は 10 万円です。\n超える場合は部長の承認が必要です。",
      models: { llm: { model_id: "m1", label: "MODEL 1" }, attached_images: 0, embedding: "", rerank: "" },
    };
    const streamBody = [
      sseStart,
      `event: delta\ndata: ${JSON.stringify({ model_id: "m1", text: "1 回の申請の上限は 10 万円です。\n超える場合は部長の承認が必要です。" })}\n\n`,
      `event: metadata\ndata: ${JSON.stringify({ model_id: "m1", message_id: "a1", trace_id: "t1", elapsed_ms: 5, guardrail_warnings: [], answer_diagnostics: answerDiagnostics })}\n\n`,
      `event: done\ndata: ${JSON.stringify({ model_id: "m1", message_id: "a1" })}\n\n`,
    ].join("");
    await mockChat(page, "ready", [], { streamBody });

    await page.goto("/previous-chat");
    await selectSearchAnswerProfile(page, "経理アシスタント");
    await page.getByRole("button", { name: "新しい会話" }).click();
    await page.getByRole("textbox").fill(userMessage.content);
    await page.getByRole("button", { name: "送信" }).click();

    const panel = await openAnswerProcessDetails(page, "chat-answer-progress");
    await expect(panel.getByText("登録済み Q&A から回答")).toHaveCount(0);
    await expect(panel.getByRole("region", { name: "回答の出典: 登録済み Q&A" })).toHaveCount(0);
    await expect(panel.locator("[data-process-identifier]")).toHaveCount(3);
    await expect(page.getByRole("region", {name: "回答", exact: true})).toContainText("1 回の申請の上限は 10 万円です。");
    await expect(page.getByRole("heading", { name: "登録済み Q&A の回答", exact: true })).toBeVisible();
    // 文書を検索していないので、空の「根拠の構成」は出さない。
    await expect(panel.getByText(/^根拠の構成/)).toHaveCount(0);
    await expectNoPageOverflow(page);
  });
}

// #1238: 類似問の後に、業務ガイドの条件の確認の質問を出し、選んだ答えを送る（登録ルールの確認は無い。#4799）。
const clarificationSuggestion = {
  guide_condition_id: "guide:g1:c1",
  guide_title: "期限の確認",
  clarification: {
    question: "どの規程についてのご質問ですか？",
    multiple: true,
    allow_other: true,
    options: [
      {
        id: "travel",
        label: "出張旅費",
        description: "出張旅費規程",
        search_terms: ["出張"],
        premise: "",
      },
      { id: "expense", label: "経費精算", description: "", search_terms: [], premise: "" },
    ],
  },
};

for (const viewport of [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`回答前の確認に答えてから回答し、確認せずに回答もできる（「確認をやめる」は無い。#717 / #1839 / #2311） (${viewport.name})`, { tag: "@responsive" }, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockChat(page);
    await page.route("**/api/search-answer-profiles/*/approved-faq/suggest", (route) =>
      route.fulfill({ json: { data: { suggestions: [] }, error_messages: [], warning_messages: [] } })
    );
    const clarifyQueries: Record<string, unknown>[] = [];
    await page.route("**/api/search-answer-profiles/*/clarifications/suggest", async (route) => {
      clarifyQueries.push(route.request().postDataJSON() as Record<string, unknown>);
      // 古い保存の allow_other: false でも「その他（自由入力）」を出す（#1839）。
      const suggestion = {
        ...clarificationSuggestion,
        clarification: { ...clarificationSuggestion.clarification, allow_other: false },
      };
      await route.fulfill({
        json: { data: { suggestion, question_context_token: "synthetic-context-token" }, error_messages: [], warning_messages: [] },
      });
    });
    const streamBodies: Record<string, unknown>[] = [];
    page.on("request", (request) => {
      if (request.url().endsWith("/messages/stream")) {
        streamBodies.push(request.postDataJSON() as Record<string, unknown>);
      }
    });

    await page.goto("/previous-chat");
    await selectSearchAnswerProfile(page, "経理アシスタント");
    const composer = page.getByRole("textbox", { name: "質問", exact: true });
    await composer.fill("申請の期限は？");
    await page.getByRole("button", { name: "送信" }).click();

    // 3 製品共通の回答前の確認のカード（#1839）。
    const choice = page.getByTestId("chat-clarification-choice");
    await expect(choice.getByRole("heading", { name: "回答の前に確認させてください" })).toBeVisible();
    const prompt = choice.getByRole("heading", { name: "どの規程についてのご質問ですか？" });
    await expect(prompt).toBeVisible();
    // 送信の直後に出るので、確認事項の文へフォーカスを移す。
    await expect(prompt).toBeFocused();
    await expect(prompt).toHaveCSS("outline-style", "none");
    await expect(choice).not.toContainText("対象: ");
    const confirm = choice.getByRole("button", { name: "この内容で回答" });
    await expect(confirm).toBeDisabled();
    await expect(confirm).toHaveAccessibleDescription(
      "選択肢を選ぶか、「その他（自由入力）」に書くと押せます。"
    );
    // 確認を終えるのは「確認せずに回答」だけ（質問を取り消すのは入力欄の「停止」。#2311）。
    await expect(choice.getByRole("button")).toHaveText(["この内容で回答", "確認せずに回答"]);
    await expect(choice.getByRole("button", { name: "確認をやめる" })).toHaveCount(0);
    await expect(choice.getByRole("textbox", { name: "その他（自由入力）" })).toBeVisible();
    await expect(page.getByRole("button", { name: "送信" })).toBeDisabled();
    expect(clarifyQueries).toEqual([{ query: "申請の期限は？", conversation_id: "conv-1" }]);
    expect(streamBodies).toEqual([]);
    await expectNoPageOverflow(page);
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), colorScheme === "dark");
      await choice.screenshot({
        path: test.info().outputPath(`chat-confirm-before-answer-${viewport.name}-${colorScheme}.png`),
      });
    }
    await page.emulateMedia({ colorScheme: "light" });
    await page.evaluate(() => document.documentElement.classList.remove("dark"));

    // 選ぶ前に再読込しても残る（作業状態）。
    await page.reload();
    await expect(prompt).toBeVisible();

    await choice.getByRole("checkbox", { name: /出張旅費/ }).check();
    await choice.getByRole("textbox", { name: "その他（自由入力）" }).fill("海外出張");
    await confirm.click();
    await expect.poll(() => streamBodies.length).toBe(1);
    expect(streamBodies[0]).toMatchObject({
      content: "申請の期限は？",
      question_context_token: "synthetic-context-token",
      clarification: { guide_condition_id: "guide:g1:c1", option_ids: ["travel"], other_text: "海外出張" },
    });
    await expect(choice).toHaveCount(0);

    // 「確認せずに回答」は確認を使わずに送り、飛ばしたことだけを会話に残す（前提を示して回答する）。
    await composer.fill("交通費の期限は？");
    await page.getByRole("button", { name: "送信" }).click();
    await expect(choice.getByRole("button", { name: "確認せずに回答" })).toHaveAccessibleDescription(
      /前提を示して回答します。/
    );
    await choice.getByRole("button", { name: "確認せずに回答" }).click();
    await expect.poll(() => streamBodies.length).toBe(2);
    // 質問はそのまま送り（入力欄には戻さない）、取り消さない。
    expect(streamBodies[1]).toMatchObject({ content: "交通費の期限は？", skipped_guide_condition_id: "guide:g1:c1", question_context_token: "synthetic-context-token" });
    expect(clarifyQueries[1]).toMatchObject({ conversation_id: "conv-1" });
    expect(streamBodies[1]).not.toHaveProperty("clarification");
    await expect(choice).toHaveCount(0);
    await expect(composer).toHaveValue("");
  });

  test(`回答前に確認した内容を、会話の利用者の側に残す（#1839） (${viewport.name})`, { tag: "@responsive" }, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockChat(page);
    const answered = {
      ...userMessage,
      clarification: {
        outcome: "answered",
        entries: [
          { prompt: "どの規程についてのご質問ですか？", selected: ["出張旅費"], other_text: "海外出張" },
          // 選択肢の無い確認事項（自由入力だけで答える）の答えは「その他: 」を付けない（#3410）。
          { prompt: "対象の名前を教えてください。", selected: [], other_text: "名前 A", free_text_only: true },
        ],
      },
    };
    await page.route(
      (url) => url.pathname === "/api/chat/conversations/conv-1",
      (route) =>
        route.fulfill({
          json: {
            data: conversationDetail([answered, assistantMessage]),
            error_messages: [],
            warning_messages: [],
          },
        })
    );
    await page.goto("/previous-chat?search_answer_profile_id=bv-1&conversation_id=conv-1");
    const record = page.getByTestId("chat-clarification-record");
    await expect(record.getByRole("group", { name: "回答前に確認した内容" })).toBeVisible();
    await expect(record).toContainText("どの規程についてのご質問ですか？");
    await expect(record).toContainText("出張旅費、その他: 海外出張");
    await expect(record).toContainText("対象の名前を教えてください。");
    await expect(record).toContainText("名前 A");
    await expect(record).not.toContainText("その他: 名前 A");
    await expectNoPageOverflow(page);
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), colorScheme === "dark");
      await record.screenshot({
        path: test.info().outputPath(`chat-clarification-record-${viewport.name}-${colorScheme}.png`),
      });
    }
  });
}

// #907: 送った質問は、会話の作成・回答（start）を待たずにすぐ会話の欄の末尾へ出す（楽観的な表示）。
// 失敗・停止のときも質問を残し、失敗は「送信できませんでした」と「再送信」を出す。

/** テストの中で応答を止めておき、好きなときに返す。 */
function gate() {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

/** 回答の作成中の表示だけが回る（動くスピナーは 1 つ。messaging.md §3.7）。 */
async function expectSingleChatSpinner(page: Page) {
  await expect(page.getByTestId("chat-messages").locator("svg.animate-spin:visible")).toHaveCount(1);
  await expect(page.locator("svg.animate-spin:visible")).toHaveCount(1);
}

async function expectChatScrolledToEnd(page: Page) {
  await expect
    .poll(() =>
      page
        .getByTestId("chat-messages")
        .evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)
    )
    .toBeLessThanOrEqual(2);
}

const chatComposer = (page: Page) => page.getByRole("textbox", { name: "質問", exact: true });

async function screenshotBothThemes(page: Page, target: Locator, path: (theme: string) => string) {
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await target.screenshot({ path: path(theme) });
  }
}

for (const viewport of [
  { name: "desktop", width: 1280, height: 800 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`送った質問は会話の作成と回答を待たずにすぐ会話の欄へ出る（#907） (${viewport.name})`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockChat(page);
    const create = gate();
    const stream = gate();
    await page.route("**/api/chat/conversations", async (route) => {
      if (route.request().method() === "POST") await create.opened;
      await route.fallback();
    });
    await page.route("**/api/chat/conversations/*/messages/stream", async (route) => {
      await stream.opened;
      await route.fallback();
    });

    await page.goto("/previous-chat");
    await selectSearchAnswerProfile(page, "経理アシスタント");
    const empty = page.getByText("質問を入力して会話を始めます");
    await expect(empty).toBeVisible();

    const composer = chatComposer(page);
    await composer.fill("経費の上限は？");
    await composer.press("Enter");

    // 会話の作成の応答の前に、質問と回答の作成中の表示が出る。空の状態はすぐ消える。
    const live = page.getByTestId("chat-live-turn");
    await expect(live.locator('[data-status="sending"]')).toHaveText("経費の上限は？");
    await expect(live.getByTestId("chat-answer-progress")).toBeVisible();
    // 処理の経過だけの間（回答の本文が届く前）は見出し「回答」を出さない（#3433）。
    await expect(live.getByTestId("chat-answer-heading")).toHaveCount(0);
    await expect(empty).toHaveCount(0);
    await expect(page.getByRole("log", { name: "会話" })).toContainText("経費の上限は？");
    await expect(composer).toHaveValue("");
    await expect(composer).toBeFocused();
    await expect(page.getByTestId("chat-run-stop")).toHaveAccessibleName("停止");
    await expectSingleChatSpinner(page);
    await expectChatScrolledToEnd(page);
    await expectNoPageOverflow(page);
    await screenshotBothThemes(page, page.getByRole("region", { name: "チャット" }), (theme) =>
      testInfo.outputPath(`chat-sending-${viewport.name}-${theme}.png`)
    );

    // 会話ができても回答（start）の前は、同じ質問を出し続ける。
    create.open();
    await expect(page.getByTestId("chat-conversation-title")).toBeVisible();
    await expect(live.locator('[data-status="sending"]')).toHaveText("経費の上限は？");

    // 回答が届いたら同じ場所に流し込み、取り直した会話でも質問を二重に出さない。
    stream.open();
    await expect(page.getByText("経費の上限は 10 万円です。").first()).toBeVisible();
    // 回答の本文が届いたら、本文の前に見出し「回答」を出す（#3433）。
    await expect(page.getByTestId("chat-answer-heading")).toHaveText("回答");
    await expect(page.getByTestId("chat-live-turn")).toHaveCount(0);
    const messages = page.getByTestId("chat-messages");
    await expect(messages.getByText("経費の上限は？", { exact: true })).toHaveCount(1);
    await expect(page.getByTestId("chat-run-stop")).toHaveAccessibleName("送信");
  });

  test(`続きの会話でも、送った質問は回答を待たずに末尾へ出る（#907） (${viewport.name})`, async ({ page }) => {
    await openPersistedConversation(page, viewport.width, [userMessage, assistantMessage]);
    if (viewport.width < 1024) await page.keyboard.press("Escape");
    await expect(page.getByText("経費の上限は 10 万円です。").first()).toBeVisible();
    await page.route("**/api/chat/conversations/*/messages/stream", () => new Promise<void>(() => undefined));

    const composer = chatComposer(page);
    await composer.fill("交通費も含まれますか？");
    await composer.press("Enter");

    const live = page.getByTestId("chat-live-turn");
    await expect(live.locator('[data-status="sending"]')).toHaveText("交通費も含まれますか？");
    await expect(live.getByTestId("chat-answer-progress")).toBeVisible();
    // 前の質問と回答の後（末尾）に出る。
    const text = await page.getByTestId("chat-messages").innerText();
    expect(text.indexOf("経費の上限は 10 万円です。")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("経費の上限は 10 万円です。")).toBeLessThan(text.indexOf("交通費も含まれますか？"));
    await expect(composer).toHaveValue("");
    await expectSingleChatSpinner(page);
    await expectChatScrolledToEnd(page);
    await expectNoPageOverflow(page);
  });

  test(`送信できなかった質問は残し、再送信できる（#907） (${viewport.name})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockChat(page);
    let streamCalls = 0;
    await page.route("**/api/chat/conversations/*/messages/stream", async (route) => {
      streamCalls += 1;
      if (streamCalls === 1) {
        await route.fulfill({
          status: 503,
          json: {
            data: null,
            error_messages: ["回答を作成できませんでした。時間をおいて再送信してください。"],
            warning_messages: [],
          },
        });
        return;
      }
      await route.fallback();
    });

    await page.goto("/previous-chat");
    await selectSearchAnswerProfile(page, "経理アシスタント");
    const composer = chatComposer(page);
    await composer.fill("経費の上限は？");
    await composer.press("Enter");

    const live = page.getByTestId("chat-live-turn");
    const failed = live.locator('[data-status="failed"]');
    await expect(failed).toContainText("経費の上限は？");
    await expect(failed).toContainText("送信できませんでした");
    const failure = page.getByTestId("chat-send-failure");
    await expect(failure.getByRole("alert")).toContainText(
      "回答を作成できませんでした。時間をおいて再送信してください。"
    );
    // 入力欄には戻さない（質問は会話の欄に残っている）。処理中の表示は消える。
    await expect(composer).toHaveValue("");
    await expect(live.getByTestId("chat-answer-progress")).toHaveCount(0);
    await expect(page.getByTestId("chat-run-stop")).toHaveAccessibleName("送信");
    await expectNoPageOverflow(page);
    await screenshotBothThemes(page, live, (theme) =>
      testInfo.outputPath(`chat-failed-${viewport.name}-${theme}.png`)
    );

    await failure.getByRole("button", { name: "再送信" }).click();
    await expect(page.getByText("経費の上限は 10 万円です。").first()).toBeVisible();
    await expect(page.getByTestId("chat-send-failure")).toHaveCount(0);
    await expect(page.getByTestId("chat-messages").getByText("経費の上限は？", { exact: true })).toHaveCount(1);
    expect(streamCalls).toBe(2);
  });

  test(`停止しても送った質問は会話の欄に残る（#907） (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockChat(page);
    await page.route("**/api/chat/conversations/*/messages/stream", () => new Promise<void>(() => undefined));

    await page.goto("/previous-chat");
    await selectSearchAnswerProfile(page, "経理アシスタント");
    const composer = chatComposer(page);
    await composer.fill("経費の上限は？");
    await composer.press("Enter");
    const live = page.getByTestId("chat-live-turn");
    await expect(live.getByTestId("chat-answer-progress")).toBeVisible();

    const button = page.getByTestId("chat-run-stop");
    await button.click();
    await expect(button).toHaveAccessibleName("送信");
    await expect(live.locator('[data-status="stopped"]')).toHaveText("経費の上限は？");
    await expect(live.getByTestId("chat-stopped")).toHaveText(
      "回答の作成を停止しました。もう一度送ると、新しく回答を作成します。"
    );
    await expect(live.getByTestId("chat-answer-progress")).toHaveCount(0);
    await expect(page.locator("svg.animate-spin:visible")).toHaveCount(0);
    await expect(composer).toHaveValue("");
    await expectNoPageOverflow(page);

    // 止めた質問は新しい会話に持ち越さない。
    await page.getByRole("button", { name: "新しい会話" }).click();
    await expect(page.getByTestId("chat-live-turn")).toHaveCount(0);
    await expect(page.getByText("質問を入力して会話を始めます")).toBeVisible();
  });
}

// 別の会話・検索・回答プロファイルへ移ったら前の送信を打ち切り、「送信」に戻す（移った先で送れなくしない）。
test("類似問の照会中に別の会話を選んでも、送信中のまま残らず送信できる", async ({ page }) => {
  await mockChat(page, "ready", [userMessage, assistantMessage]);
  // 類似問の照会は中止できないので、応答しないまま別の会話へ移る。照会の前に送信の会話を作る（#5107）。
  await page.route("**/api/search-answer-profiles/*/approved-faq/suggest", () => new Promise<void>(() => undefined));
  const created = { ...conversationDetail([], null), id: "conv-new" };
  await page.route("**/api/chat/conversations", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fulfill({ json: { data: created, error_messages: [], warning_messages: [] } });
  });
  await page.route("**/api/chat/conversations/conv-new*", (route) =>
    route.fulfill({ json: { data: created, error_messages: [], warning_messages: [] } })
  );

  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");
  const composer = chatComposer(page);
  await composer.fill("交通費の上限は？");
  await composer.press("Enter");
  const button = page.getByTestId("chat-run-stop");
  await expect(button).toHaveAccessibleName("停止");

  const history = await openChatHistory(page);
  await history.getByRole("list", { name: "会話の履歴" }).getByRole("button").filter({ hasText: "件・" }).click();
  await expect(page.getByText("経費の上限は 10 万円です。").first()).toBeVisible();
  await expect(page.getByTestId("chat-live-turn")).toHaveCount(0);
  await expect(button).toHaveAccessibleName("送信");
  await composer.fill("日当は？");
  await expect(button).toBeEnabled();
});

test("生成中に新しい会話を作ると、前の会話の生成を止めて新しい会話で送信できる", async ({ page }) => {
  await openPersistedConversation(page, 1280, [userMessage, assistantMessage]);
  await expect(page.getByText("経費の上限は 10 万円です。").first()).toBeVisible();
  let streamAborted = false;
  page.on("requestfailed", (request) => {
    if (request.url().endsWith("/messages/stream")) streamAborted = true;
  });
  await page.route("**/api/chat/conversations/*/messages/stream", () => new Promise<void>(() => undefined));
  const created = { ...conversationDetail([], null), id: "conv-2" };
  await page.route("**/api/chat/conversations", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fulfill({ json: { data: created, error_messages: [], warning_messages: [] } });
  });
  await page.route("**/api/chat/conversations/conv-2*", (route) =>
    route.fulfill({ json: { data: created, error_messages: [], warning_messages: [] } })
  );

  const composer = chatComposer(page);
  await composer.fill("交通費の上限は？");
  await composer.press("Enter");
  await expect(page.getByTestId("chat-live-turn").getByTestId("chat-answer-progress")).toBeVisible();

  await page.getByRole("button", { name: "新しい会話" }).click();
  await expect(page.getByText("質問を入力して会話を始めます")).toBeVisible();
  await expect(page.getByTestId("chat-live-turn")).toHaveCount(0);
  await expect(page.getByTestId("chat-run-stop")).toHaveAccessibleName("送信");
  await expect.poll(() => streamAborted).toBe(true);
});


// 失敗の表示（3 製品共通の失敗のカード。#2342）。処理の経過は表へ書いた span（回答の trace の API が返す。#3226）。
function progressEvent(seq: number, extra: Record<string, unknown>) {
  return traceSse([
    {
      schema_version: 1,
      seq,
      target_id: "a1",
      attempt: 0,
      emitted_at: `2026-01-01T00:00:0${seq}Z`,
      ...extra,
    } as unknown as ChatProgressEventJson,
  ]);
}

// 処理の経過は span のイベント（#3226）。工程の span（文書検索）が失敗し、実行の全体の span も失敗で終わる。
const failedSpan = { name: "rag.engine.stage", kind: "answer_step", params: { name: "文書検索" }, parent_id: "r0", trace_id: SPAN_TRACE_ID };
const failedRoot = { step_id: "r0", kind: "r0", name: "rag.answer", root: true, trace_id: SPAN_TRACE_ID };
const failedStreamBody = [
  sseStart,
  progressEvent(1, { type: "step", ...failedRoot, status: "running" }),
  progressEvent(2, { type: "step", step_id: "s1", ...failedSpan, status: "running" }),
  progressEvent(3, { type: "step", step_id: "s1", ...failedSpan, status: "failed" }),
  progressEvent(4, { type: "step", ...failedRoot, status: "failed" }),
  progressEvent(5, { type: "terminal", status: "failed" }),
  `event: error\ndata: ${JSON.stringify({
    model_id: "m1",
    message_id: "a1",
    trace_id: "trace-failed",
    message: "検索処理中にエラーが発生しました。",
    error_type: "DatabaseError",
    error_code: "ORA-03146",
    stage: "文書検索",
    occurred_at: "2026-01-01T00:00:04Z",
  })}\n\n`,
  `event: all_done\ndata: ${JSON.stringify({ conversation_id: "conv-1" })}\n\n`,
].join("");

const unsavedStreamBody = [
  sseStart,
  `event: delta\ndata: ${JSON.stringify({ model_id: "m1", text: "経費の上限は 10 万円です。" })}\n\n`,
  `event: metadata\ndata: ${JSON.stringify({
    model_id: "m1",
    message_id: "a1",
    trace_id: "t1",
    elapsed_ms: 5,
    // 同じ回答の安全チェックの注意も、保存の失敗と同じ 1 つの枠の項目になる（#5226）。
    guardrail_warnings: ["機微情報をマスクしました。"],
    storage_failures: [
      { step: "answer_record_save", error_type: "DatabaseError", error_code: "ORA-03146" },
      { step: "chat_message_save", error_type: "DatabaseError", error_code: "ORA-40441" },
    ],
  })}\n\n`,
  `event: citations\ndata: ${JSON.stringify({ model_id: "m1", citations: [citationChunk] })}\n\n`,
  `event: done\ndata: ${JSON.stringify({ model_id: "m1", message_id: "a1" })}\n\n`,
  `event: all_done\ndata: ${JSON.stringify({ conversation_id: "conv-1" })}\n\n`,
].join("");

for (const viewport of [
  { name: "desktop", width: 1280, height: 800 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`回答の失敗は、止まった段・原因・次の操作・「詳細」を共通の失敗のカードで出す（#2342） (${viewport.name})`, { tag: "@responsive" }, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockChat(page, "ready", [], {
      streamBody: failedStreamBody,
      sentMessages: [
        userMessage,
        { ...assistantMessage, content: "検索処理中にエラーが発生しました。", citations: [], trace_id: "trace-failed", status: "ERROR" },
      ],
    });

    await page.goto("/previous-chat");
    await selectSearchAnswerProfile(page, "経理アシスタント");
    const composer = chatComposer(page);
    await composer.fill("経費の上限は？");
    await composer.press("Enter");

    const failure = page.getByTestId("chat-answer-failure");
    // 失敗は回答の案内の枠（回答ごとに 1 つ。messaging.md §3.4.3）の項目で、枠は danger の alert（#5226）。
    await expect(page.getByTestId("answer-notices")).toHaveAttribute("role", "alert");
    await expect(page.getByTestId("answer-notices")).toHaveCount(1);
    await expect(failure).toContainText("「検索文から根拠の候補を集める」で処理が止まりました。");
    await expect(failure).toContainText("検索処理中にエラーが発生しました。");
    await expect(failure).toContainText("もう一度送信してください。");
    // 技術的な詳細は「詳細」（失敗では開いて出す）。取り直した会話の回答にも引き継ぐ。
    const details = failure.locator("details");
    await expect(details).toHaveAttribute("open", "");
    for (const value of ["止まった段", "DatabaseError", "ORA-03146", "trace-failed"]) {
      await expect(details).toContainText(value);
    }
    await expect(failure.getByRole("button", { name: "もう一度送信" })).toBeVisible();
    // 失敗だけの枠には見出し「回答」を出さない（#3433）。
    await expect(page.getByTestId("chat-answer-heading")).toHaveCount(0);
    // 処理の経過は失敗した段を ✗ で残す。
    await expect(page.getByTestId("chat-answer-progress").locator('[data-status="failed"]').first()).toBeVisible();
    await expectNoPageOverflow(page);
  });

  test(`作った回答を保存できなかったときは、回答を出したまま warning で理由を出す（#2342） (${viewport.name})`, { tag: "@responsive" }, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockChat(page, "ready", [], {
      streamBody: unsavedStreamBody,
      // 会話の回答は保存できず、読み込み直すと保存できなかった理由の文になる。
      sentMessages: [
        userMessage,
        { ...assistantMessage, content: "回答は作成しましたが、会話に保存できなかったため表示できません。", citations: [], status: "ERROR" },
      ],
    });

    await page.goto("/previous-chat");
    await selectSearchAnswerProfile(page, "経理アシスタント");
    const composer = chatComposer(page);
    await composer.fill("経費の上限は？");
    await composer.press("Enter");

    const live = page.getByTestId("chat-live-turn");
    await expect(live.getByText("経費の上限は 10 万円です。").first()).toBeVisible();
    const storage = live.getByTestId("chat-answer-storage-failure");
    await expect(storage).toContainText("回答は表示していますが、一部を保存できませんでした。");
    await expect(storage).toContainText("会話に保存できなかったため");
    // 保存の失敗と安全チェックの注意は、同じ回答の 1 つの warning の枠（role=status）の項目。枠は回答の本文の上（#5226）。
    const notices = live.getByTestId("answer-notices");
    await expect(notices).toHaveCount(1);
    await expect(notices).toHaveAttribute("role", "status");
    await expect(notices.getByTestId("chat-answer-storage-failure")).toBeVisible();
    await expect(notices.getByTestId("chat-guardrail-warning")).toContainText("機微情報をマスクしました。");
    await expect(live.locator('[role="alert"], [role="status"][data-surface-tint]')).toHaveCount(1);
    const noticesBox = await notices.boundingBox();
    const bodyBox = await live.getByTestId("chat-answer-body").boundingBox();
    expect(noticesBox && bodyBox && noticesBox.y + noticesBox.height <= bodyBox.y).toBe(true);
    if (process.env.RAG_E2E_SCREENSHOT_DIR) {
      // 上端のツールバーと下端の入力欄に重ならないよう、幅はそのまま高さだけ広げて撮る。
      await page.setViewportSize({ width: viewport.width, height: 1600 });
      await notices.evaluate((node) => node.scrollIntoView({ block: "center" }));
      await notices.screenshot({ path: `${process.env.RAG_E2E_SCREENSHOT_DIR}/rag-chat-storage-notice-${viewport.name}.png` });
    }
    await storage.getByText("詳細", { exact: true }).click();
    await expect(storage).toContainText("ORA-40441");
    // 取り直した後も作った回答を出したまま（保存できなかった理由の文に置き換えない）。
    await expect(page.getByTestId("chat-run-stop")).toHaveAccessibleName("送信");
    await expect(live.getByText("経費の上限は 10 万円です。").first()).toBeVisible();
    await expect(page.getByTestId("chat-answer-failure")).toHaveCount(0);
    await expectNoPageOverflow(page);
  });
}

// 自由入力の条件は選択肢なしでも確認し、送信した値を会話へ引き継ぐ。
test("業務ガイドの自由入力条件だけを確認して回答へ進める", { tag: "@responsive" }, async ({ page }) => {
  await mockChat(page);
  await page.route("**/api/search-answer-profiles/*/approved-faq/suggest", (route) =>
    route.fulfill({ json: { data: { suggestions: [] }, error_messages: [], warning_messages: [] } })
  );
  await page.route("**/api/search-answer-profiles/*/clarifications/suggest", (route) =>
    route.fulfill({
      json: {
        data: {
          suggestion: {
            guide_condition_id: "guide:g-text:target",
            guide_title: "資料の項目を確認する",
            clarification: {
              question: "対象の資料と項目を教えてください。",
              multiple: false,
              allow_other: true,
              options: [],
            },
          },
        },
        error_messages: [],
        warning_messages: [],
      },
    })
  );
  const bodies: Record<string, unknown>[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/messages/stream")) bodies.push(request.postDataJSON() as Record<string, unknown>);
  });
  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");
  await page.getByRole("textbox", { name: "質問", exact: true }).fill("資料の項目を確認したい");
  await page.getByRole("button", { name: "送信" }).click();
  const card = page.getByTestId("chat-clarification-choice");
  await expect(card.getByRole("heading", { name: "対象の資料と項目を教えてください。" })).toBeFocused();
  await expect(card.getByRole("radio")).toHaveCount(0);
  const confirm = card.getByRole("button", { name: "この内容で回答" });
  await expect(confirm).toBeDisabled();
  // 選択肢が無いので「その他」「選択肢に無いとき」と言わず、自由入力だけの言い方にする（#3366）。
  const answer = card.getByRole("textbox", { name: "答え", exact: true });
  await expect(answer).toHaveAttribute("placeholder", "答えを書いてください");
  await expect(card.getByText("答えを書くと押せます。")).toBeVisible();
  await expect(card).not.toContainText("その他");
  await expect(card).not.toContainText("選択肢");
  await answer.fill("資料 A の項目 B");
  await expect(confirm).toBeEnabled();
  await expectNoPageOverflow(page);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), colorScheme === "dark");
    await card.screenshot({ path: test.info().outputPath(`guide-text-${colorScheme}.png`) });
  }
  await confirm.click();
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0]).toMatchObject({
    clarification: { guide_condition_id: "guide:g-text:target", option_ids: [], other_text: "資料 A の項目 B" },
  });
  await expect(card).toHaveCount(0);
});


function longProcessReply(index: number) {
  const id = `long-answer-${index}`;
  const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)).toISOString();
  return {
    ...assistantMessage,
    message_id: id,
    model: `synthetic-model-${index}`,
    trace_id: `long-trace-${index}`,
    content: "合成の回答です。\n\n".repeat(8),
    citations: Array.from({ length: 118 }, (_, i) => ({
      ...citationChunk,
      document_id: "synthetic-document",
      chunk_id: `${id}-chunk-${i}`,
      text: `合成の根拠 ${i + 1}`,
      file_name: "合成の文書.pdf",
      metadata: { evidence_model_used: i === 0, evidence_answer_use: i === 0 ? "confirmed" : "unused" },
    })),
    // 処理の経過は span のイベント（実行の全体の span と 16 の工程の span。#3226）。
    progress: [
      {
        schema_version: 1, seq: 1, target_id: id, attempt: 0, emitted_at: at(16),
        type: "step", step_id: "r0", kind: "r0", status: "done", started_at: at(0), finished_at: at(16),
        name: "rag.answer", root: true, trace_id: SPAN_TRACE_ID,
      } as Record<string, unknown>,
      ...Array.from({ length: 16 }, (_, i): Record<string, unknown> => ({
        schema_version: 1, seq: i + 2, target_id: id, attempt: 0, emitted_at: at(i + 1),
        type: "step", step_id: `s${i}`, kind: "answer_step", status: "done",
        started_at: at(i), finished_at: at(i + 1),
        params: { name: `合成の工程 ${i + 1}`, llm_calls: 1 },
        name: "rag.engine.stage", parent_id: "r0", trace_id: SPAN_TRACE_ID,
      })),
    ],
  };
}

for (const compare of [false, true]) {
  test(`低い画面で処理の経過と詳細を開いても根拠と評価まで読める (${compare ? "比較" : "単一"})`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    // desktop の条件は 1920×600 をブラウザで 150% に拡大したときの CSS viewport。
    // 実ブラウザの zoom と DPR は別途確認し、CI は headless shell で同じレイアウト条件を検査する。
    if (testInfo.project.name === "desktop") await page.setViewportSize({ width: 1280, height: 400 });
    const replies = [longProcessReply(1), ...(compare ? [longProcessReply(2)] : [])];
    await mockChat(page, "ready", [userMessage, ...replies]);
    await page.route("**/api/search/answers?**", route => route.fulfill({ json: pageEnvelope(replies.map(reply => ({ trace_id: reply.trace_id }))) }));
    await page.route("**/api/search/answers/*", route => route.fulfill({ json: {
      data: { trace_id: "synthetic-trace", created_at: assistantMessage.created_at, question: "合成の質問", answer: "合成の回答", citations: [], surface: "chat", evaluation_available: false,
        answer_diagnostics: { outcome: "answered", confidence: "high", reasoning_summary: "合成の診断です。".repeat(100) } },
      error_messages: [], warning_messages: [],
    } }));
    await page.goto("/previous-chat");
    await selectSearchAnswerProfile(page, "経理アシスタント");
    const history = await openChatHistory(page);
    await history.getByRole("list", { name: "会話の履歴" }).getByRole("button").filter({ hasText: "件・" }).click();
    const log = page.getByRole("log", { name: "会話" });
    for (const reply of replies) {
      const answer = page.locator(`[id="message-${reply.message_id}"]`);
      await answer.getByTestId("chat-answer-progress-summary").click();
      await expect(answer.getByTestId("chat-answer-progress-summary")).toContainText("16 ステップ");
    }
    const last = page.locator(`[id="message-${replies.at(-1)!.message_id}"]`);
    const evidence = last.locator("summary").filter({ hasText: "AI に渡した 118 件 ／ 回答で引用 1 件" });
    const feedback = last.getByRole("group", { name: "この回答で質問は解決しましたか？" });
    // scrollTop の代入だけで済ませず、会話の欄の上でホイールを動かして末尾へ進む。
    await log.hover();
    await page.mouse.wheel(0, 20_000);
    await expect(evidence).toBeInViewport({ ratio: 1 });
    await expect(feedback).toBeInViewport({ ratio: 1 });
    for (const reply of replies) {
      const answer = page.locator(`[id="message-${reply.message_id}"]`);
      await answer.getByTestId("chat-answer-progress-details").click();
      await expect(answer.getByRole("region", { name: "処理の詳細" }).getByText(/合成の診断です/)).toHaveCount(0);
    }
    await log.hover();
    await page.mouse.wheel(0, 20_000);
    await expect(evidence).toBeInViewport({ ratio: 1 });
    await expect(feedback).toBeInViewport({ ratio: 1 });
    await evidence.click();
    const list = last.getByTestId("answer-citations").getByRole("list");
    await expect(list.locator('[aria-posinset="1"]')).toHaveAttribute("aria-setsize", "118");
    await list.hover();
    await page.mouse.wheel(0, 50_000);
    const lastCard = list.locator('[aria-posinset="118"]').getByTestId("evidence-card");
    await lastCard.scrollIntoViewIfNeeded();
    await expect(lastCard).toBeInViewport();
    await log.hover();
    // ポインタの下が根拠の一覧（一定の高さの中のスクロール）なら、一覧の末尾の後で会話の欄へ続けて動く（スクロールの連鎖）。
    await page.mouse.wheel(0, 20_000);
    await page.mouse.wheel(0, 20_000);
    await expect(feedback).toBeInViewport({ ratio: 1 });
    // 外側のページでも入力欄まで移動できる。低い画面で会話を潰して入力欄だけを固定しない。
    await page.getByRole("textbox", { name: "質問" }).scrollIntoViewIfNeeded();
    await expect(page.getByRole("textbox", { name: "質問" })).toBeInViewport();
    await evidence.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`expanded-process-${compare ? "compare" : "single"}.png`), fullPage: true });
  });
}

/** Trace ID とコピーのボタンが同じ行にあるか（375px でも。#3219）。 */
async function traceIdRowsOnOneLine(page: Page): Promise<boolean> {
  return page.evaluate(() => [...document.querySelectorAll("[data-trace-id-row]")].every((row) => {
    const [text, button] = [row.querySelector("span"), row.querySelector("button")].map((el) => el?.getBoundingClientRect());
    return text != null && button != null && button.top < text.bottom && text.top < button.bottom;
  }));
}

test("処理の経過は回答の trace の span の木で、2 つ目の「トレースの詳細」は出さない", { tag: "@responsive" }, async ({ page }, testInfo) => {
  // RAG の段・回答エンジンの工程・モデルの呼び出しの span（#3226）。
  const progress = savedSpanProgress(
    "a1",
    [
      ...answerSpans(["回答生成フロー"]),
      { key: "chat", spec: ragSpan.technical("gen_ai.chat", "step-0", { "gen_ai.request.model": "synthetic-model" }) },
    ],
    { terminal: "done" }
  );
  const streamBody = [
    sseStart,
    // 処理の経過は表へ書いた span（回答の trace の API が返す。#3226）。
    traceSse(progress),
    `event: delta\ndata: ${JSON.stringify({ model_id: "m1", text: "合成の回答です。" })}\n\n`,
    `event: metadata\ndata: ${JSON.stringify({ model_id: "m1", message_id: "a1", trace_id: "synthetic-a", elapsed_ms: 2000, guardrail_warnings: [], answer_diagnostics: { outcome: "answered", execution_steps: [{ name: "合成の処理", status: "完了", elapsed_seconds: 2 }] } })}\n\n`,
    `event: done\ndata: ${JSON.stringify({ model_id: "m1", message_id: "a1" })}\n\n`,
  ].join("");
  await mockChat(page, "ready", [], { streamBody });
  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, searchAnswerProfile.name);
  await page.getByRole("textbox").fill("合成データを確認");
  await page.getByRole("button", { name: "送信" }).click();
  const progressRegion = page.getByTestId("chat-answer-progress");
  await expect(page.getByTestId("chat-answer-progress-summary")).toContainText("処理の経過（3 ステップ・");
  await page.getByTestId("chat-answer-progress-summary").click();
  // 段は処理の経過と同じ名前、技術の span は日本語の名前とモデル名。入れ子は span の親子（root は行にしない）。
  const labels = progressRegion.locator("[data-run-timeline-label]");
  await expect(labels).toHaveText(["質問の条件を整理して回答を作る", "根拠を検索して回答を作る", "モデルを呼び出す（用途の記録なし）"]);
  await expect(progressRegion.locator("[data-run-timeline-step]").nth(2)).toHaveAttribute("data-level", "2");
  await expect(labels.filter({ hasText: /rag\.|gen_ai\./ })).toHaveCount(0);
  // 「処理の詳細」には Trace ID とコピーのボタンを出し、「トレースの詳細」の 2 つ目の表示は無い。
  const details = page.locator("[data-run-process-details]");
  await expect(details).not.toHaveAttribute("open", "");
  await details.locator(":scope > summary").click();
  await expect(details.locator("[data-trace-id-row]")).toContainText(`Trace ID: ${SPAN_TRACE_ID}`);
  await expect(page.getByTestId("trace-details-toggle")).toHaveCount(0);
  await expect(page.getByTestId("trace-details")).toHaveCount(0);
  expect(await traceIdRowsOnOneLine(page)).toBe(true);
  await expectNoPageOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("rag-chat-span-tree.png"), fullPage: true });
});

test("保存した回答を開き直しても処理の経過は span の木 1 つで、回答の記録の詳細に trace を重ねない", { tag: "@responsive" }, async ({ page }) => {
  const reply = longProcessReply(1);
  await mockChat(page, "ready", [userMessage, reply]);
  await page.route("**/api/search/answers?**", route => route.fulfill({ json: pageEnvelope([{ trace_id: reply.trace_id }]) }));
  await page.route("**/api/search/answers/*", route => route.fulfill({ json: {
    data: { trace_id: reply.trace_id, created_at: assistantMessage.created_at, question: "合成の質問", answer: "合成の回答", citations: [], surface: "chat", evaluation_available: false,
      answer_diagnostics: { outcome: "answered", confidence: "high", trace_summary: { schema_version: 1, spans: [] } } },
    error_messages: [], warning_messages: [],
  } }));
  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");
  const history = await openChatHistory(page);
  await history.getByRole("list", { name: "会話の履歴" }).getByRole("button").filter({ hasText: "件・" }).click();
  const answer = page.locator(`[id="message-${reply.message_id}"]`);
  await expect(answer.getByTestId("chat-answer-progress-summary")).toContainText("16 ステップ");
  await answer.getByTestId("chat-answer-progress-summary").click();
  await answer.getByTestId("chat-answer-progress-details").click();
  await expect(answer.getByRole("region", { name: "処理の詳細" }).getByText("信頼度: high")).toHaveCount(0);
  await expect(answer.locator("[data-trace-id-row]")).toContainText(`Trace ID: ${SPAN_TRACE_ID}`);
  await expect(answer.getByTestId("trace-details-toggle")).toHaveCount(0);
  await expectNoPageOverflow(page);
});

test("span の無い古い形式の処理の経過は、空白にせず古い形式の案内を出す", { tag: "@responsive" }, async ({ page }) => {
  const reply = {
    ...longProcessReply(1),
    // 古い形式の記録（#3226 の前の段のイベント）は表を読めないので、trace の API は終端だけを返す。
    progress: [
      { schema_version: 1, seq: 1, target_id: "long-answer-1", attempt: 0, emitted_at: "2026-01-01T00:00:01Z", type: "terminal", status: "done" },
    ],
  };
  await mockChat(page, "ready", [userMessage, reply]);
  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");
  const history = await openChatHistory(page);
  await history.getByRole("list", { name: "会話の履歴" }).getByRole("button").filter({ hasText: "件・" }).click();
  const answer = page.locator(`[id="message-${reply.message_id}"]`);
  await expect(answer.getByTestId("chat-answer-progress-legacy")).toHaveText(
    "この実行は古い形式の記録のため、処理の経過を表示できません。"
  );
  await expect(answer.getByTestId("chat-answer-progress-summary")).toHaveCount(0);
  await expect(answer.getByText(/検索文から根拠の候補を集める/)).toHaveCount(0);
  await expectNoPageOverflow(page);
});

test("チャットと履歴の工程の内容・階層・状態・時間が一致する", {tag: "@responsive"}, async ({page}, testInfo) => {
  const reply = longProcessReply(1);
  // 工程の span を親子に 3 段つなぐ（入れ子は span の親子。#3226）。
  reply.progress = [reply.progress[0], ...reply.progress.slice(1, 4).map((event, index) => ({
    ...event, parent_id: index === 0 ? "r0" : `s${index - 1}`, params: {...(event.params as Record<string, unknown>), note: "根拠不足で終了"},
  }))];
  reply.citations = [];
  await openPersistedConversation(page, page.viewportSize()!.width, [{...userMessage, content: "合成の質問"}, reply]);
  const progress = page.getByTestId("chat-answer-progress");
  await progress.getByTestId("chat-answer-progress-summary").click();
  const live = await timelineSnapshot(progress);
  const liveTypography = await timelineTypography(progress);
  expect(liveTypography.steps.length).toBeGreaterThan(0);
  expect(liveTypography.steps.every(style => style?.fontSize === "12px" && style.fontFamily.includes("Noto Sans JP"))).toBe(true);
  expect(liveTypography.summary?.fontSize).toBe("14px");
  expect(live.map((row) => row.level)).toEqual([0,1,2]);
  await page.screenshot({path: testInfo.outputPath("chat-process.png")});
  await page.route("**/api/history/runs/synthetic-parity", (route) => route.fulfill({json: {data: {
    citation_count: 0, answer_outcome: "insufficient_evidence", search_answer_profile_id: "bv-1", search_answer_profile_name: "プロファイル A",
    run_id: "synthetic-parity", surface: "chat", question: "合成の質問", status: "success", answer_generated: true,
    created_at: "2026-01-01T00:00:03Z", elapsed_ms: 3000, executed_by_me: true, executor_display_name: "利用者 A",
    conversation_id: "conv-1", message_id: reply.message_id,
    feedback: [], citations: [], answer: reply.content, answer_available: true,
    answer_diagnostics: null, conversation_owner_display_name: "利用者 A", owned_by_me: true,
  }}}));
  // 実行の trace の API は会話の回答と同じ span を返す（#3226）。
  await mockTraceApi(page, {
    "synthetic-parity": (reply.progress as unknown as ChatProgressEventJson[]).map((event) => ({
      ...event,
      target_id: "synthetic-parity",
    })),
  });
  await page.goto("/history/synthetic-parity");
  await expect(page.getByTestId("run-history-summary")).toBeVisible();
  await expect(page.getByTestId("run-history-summary").locator("[data-run-summary-heading] [data-status-variant]")).toHaveCount(0);
  const history = page.getByTestId("run-history-timeline");
  await page.getByTestId("run-history-timeline-summary").click();
  expect(await timelineSnapshot(history)).toEqual(live);
  expect(await timelineTypography(history)).toEqual(liveTypography);
  await expectNoPageOverflow(page);
  // 「処理の詳細」には Trace ID とコピーのボタンを出し、「トレースの詳細」の 2 つ目の表示は無い（#3226）。
  const details = page.locator("[data-run-process-details]");
  await expect(details).not.toHaveAttribute("open", "");
  await details.locator(":scope > summary").click();
  await expect(details.locator("[data-trace-id-row]")).toContainText(`Trace ID: ${SPAN_TRACE_ID}`);
  await expect(page.getByTestId("trace-details-toggle")).toHaveCount(0);
  expect(await traceIdRowsOnOneLine(page)).toBe(true);
  await page.getByTestId("run-history-timeline").screenshot({path: testInfo.outputPath("history-process.png")});
});

// #3444: 回答は列のモデルだけで作る。そのモデルへ根拠の画像を添付した回答は、見出しに「画像も参照」を添える。作成した直後
// （配信の診断の models.attached_images）と、会話を開き直したとき（会話のメッセージの answer_attached_images）で同じ見出しにする。
for (const viewport of [
  { name: "desktop", width: 1280, height: 800 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`画像を添付して答えた回答の見出しに画像も参照と出し、開き直しても同じ (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const imageReply = { ...assistantMessage, answer_attached_images: 2 };
    const textReply = { ...assistantMessage, message_id: "a2", trace_id: "t2", reply_to_message_id: "u2", answer_attached_images: 0 };
    const llm = { model_id: "m1", label: "MODEL 1" };
    const streamBody = [
      sseStart,
      `event: delta\ndata: ${JSON.stringify({ model_id: "m1", text: assistantMessage.content })}\n\n`,
      `event: metadata\ndata: ${JSON.stringify({
        model_id: "m1",
        message_id: "a1",
        trace_id: "t1",
        elapsed_ms: 5,
        guardrail_warnings: [],
        answer_diagnostics: { models: { llm, attached_images: 1, embedding: "", rerank: "" } },
      })}\n\n`,
      `event: done\ndata: ${JSON.stringify({ model_id: "m1", message_id: "a1" })}\n\n`,
    ].join("");
    await mockChat(page, "ready", [userMessage, imageReply, { ...userMessage, message_id: "u2" }, textReply], {
      streamBody,
      sentMessages: [userMessage, imageReply],
    });
    await page.goto("/previous-chat");
    await selectSearchAnswerProfile(page, "経理アシスタント");

    // 会話を開き直したとき: 画像を添付した回答は「画像も参照」、添付しなかった回答は列のモデルだけ。
    const history = await openChatHistory(page);
    await history.getByRole("button", { name: /^経費の上限は？ 4件/ }).click();
    const headings = page.getByTestId("chat-answer-model-heading");
    // 保存した回答の列のモデルは model_id（モデルの一覧の mock は空）。
    await expect(headings).toHaveText(["回答モデル: m1（画像も参照）", "回答モデル: m1"]);
    await expect(headings.first()).toHaveAttribute("title", "回答モデル: m1（画像も参照）");
    await headings.first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: `test-results/chat-answer-images-heading-saved-${viewport.name}.png`, fullPage: false });
    await expectNoPageOverflow(page);

    // 作成した直後: 配信の診断の添付の件数で見出しに出す（Vision モデルの名前は出さない）。
    await page.getByRole("button", { name: "新しい会話" }).click();
    await page.getByRole("textbox").fill(userMessage.content);
    await page.getByRole("button", { name: "送信" }).click();
    const live = page.getByTestId("chat-answer-model-heading");
    await expect(live).toHaveText(["回答モデル: MODEL 1（画像も参照）"]);
    expect(await live.first().evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await expectNoPageOverflow(page);
  });
}

test("同頁の説明ごとに出典を開き、複数の確定箇所と保存後の対応を保つ", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const { itemCitationText, itemCitationChunks, expectItemCitationSources } = await import("./_item-citations");
  const question = { ...userMessage, content: "合成の説明を確認してください。" };
  const reply = { ...assistantMessage, content: itemCitationText, citations: itemCitationChunks };
  const streamBody = [
    `event: start\ndata: ${JSON.stringify({ conversation_id: "conv-1", user_message: question, columns: [{ model_id: "m1", label: "MODEL 1" }] })}\n\n`,
    `event: delta\ndata: ${JSON.stringify({ model_id: "m1", text: itemCitationText })}\n\n`,
    `event: citations\ndata: ${JSON.stringify({ model_id: "m1", citations: itemCitationChunks })}\n\n`,
    `event: done\ndata: ${JSON.stringify({ model_id: "m1", message_id: "a1" })}\n\n`,
  ].join("");
  await mockChat(page, "ready", [], { streamBody, sentMessages: [question, reply] });
  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, searchAnswerProfile.name);
  await page.getByRole("button", { name: "新しい会話" }).click();
  await page.getByRole("textbox", { name: "質問", exact: true }).fill(question.content);
  await page.getByRole("button", { name: "送信", exact: true }).click();
  const answer = page.getByTestId("answer-text");
  await expectItemCitationSources(page, answer);
  await page.screenshot({ path: testInfo.outputPath("item-citations-chat.png"), fullPage: true });
  await page.reload();
  await expectItemCitationSources(page, answer);
});

// #3721: 確認用トークンを会話未選択のまま作らない。
for (const withConfirmation of [false, true]) {
  test(`初回送信は会話を確定してから質問の文脈を準備する（確認${withConfirmation ? "あり" : "なし"}）`, async ({ page }) => {
    await mockChat(page);
    const order: string[] = [];
    const preparations: Record<string, unknown>[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/chat/conversations" && request.method() === "POST") {
        order.push("create");
      }
    });
    await page.route("**/api/search-answer-profiles/*/approved-faq/suggest", (route) =>
      route.fulfill({ json: { data: { suggestions: [] }, error_messages: [], warning_messages: [] } })
    );
    await page.route("**/api/search-answer-profiles/*/clarifications/suggest", async (route) => {
      order.push("prepare");
      const body = route.request().postDataJSON() as Record<string, unknown>;
      preparations.push(body);
      await route.fulfill({ json: {
        data: {
          suggestion: withConfirmation ? clarificationSuggestion : null,
          question_context_token: `context-for-${String(body.conversation_id)}`,
        }, error_messages: [], warning_messages: [],
      } });
    });
    await page.route("**/api/chat/conversations/*/messages/stream", async (route) => {
      order.push("send");
      if (route.request().postDataJSON().question_context_token !== "context-for-conv-1") {
        await route.fulfill({ status: 409, json: {
          data: null, error_messages: ["会話または設定が変わりました。"], warning_messages: [],
        } });
        return;
      }
      await route.fallback();
    });
    await page.goto("/previous-chat");
    await selectSearchAnswerProfile(page, "経理アシスタント");
    await page.getByRole("textbox", { name: "質問", exact: true }).fill("利用条件を教えてください。");
    await page.getByRole("button", { name: "送信", exact: true }).click();
    if (withConfirmation) {
      const choice = page.getByTestId("chat-clarification-choice");
      await choice.getByRole("checkbox", { name: /出張旅費/ }).check();
      await choice.getByRole("button", { name: "この内容で回答", exact: true }).click();
    }
    await expect(page.getByTestId("chat-answer-body").getByText(assistantMessage.content, { exact: true })).toBeVisible();
    expect(order).toEqual(["create", "prepare", "send"]);
    expect(preparations).toEqual([{ query: "利用条件を教えてください。", conversation_id: "conv-1" }]);
    await expect(page.getByTestId("chat-send-failure")).toHaveCount(0);
  });
}

test("初回の会話作成に失敗しても質問を残し、再送信で会話を作れる", async ({ page }) => {
  await mockChat(page);
  let creates = 0;
  await page.route("**/api/chat/conversations", async (route) => {
    if (route.request().method() === "POST" && ++creates === 1) {
      await route.fulfill({ status: 503, json: {
        data: null, error_messages: ["会話を作成できませんでした。"], warning_messages: [],
      } });
      return;
    }
    await route.fallback();
  });
  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");
  await page.getByRole("textbox", { name: "質問", exact: true }).fill("利用条件を教えてください。");
  await page.getByRole("button", { name: "送信", exact: true }).click();
  await expect(page.getByTestId("chat-send-failure")).toContainText("会話を作成できませんでした。");
  await expect(page.getByTestId("chat-live-turn")).toContainText("利用条件を教えてください。");
  await page.getByRole("button", { name: "再送信", exact: true }).click();
  await expect(page.getByTestId("chat-answer-body").getByText(assistantMessage.content, { exact: true })).toBeVisible();
  expect(creates).toBe(2);
});

// #3949: 会話の作成中は草稿を保ち、送信と作成完了の後始末を競合させない。
for (const outcome of ["success", "failure"] as const) {
  test(`新しい会話の作成中は入力を保ち送信しない (${outcome})`, async ({ page }, testInfo) => {
    await mockChat(page);
    const create = gate();
    let createCalls = 0;
    const deliveries: string[] = [];
    await page.route("**/api/chat/conversations", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      createCalls += 1;
      await create.opened;
      if (outcome === "failure" && createCalls === 1) {
        await route.fulfill({ status: 500, json: { data: null, error_messages: ["合成の作成失敗"], warning_messages: [] } });
      } else await route.fallback();
    });
    page.on("request", (request) => {
      if (request.url().endsWith("/messages/stream")) deliveries.push(new URL(request.url()).pathname);
    });
    await page.goto("/previous-chat");
    await selectSearchAnswerProfile(page, "経理アシスタント");
    await page.getByRole("button", { name: "新しい会話", exact: true }).click();
    await expect.poll(() => createCalls).toBe(1);
    const composer = chatComposer(page);
    const send = page.getByTestId("chat-run-stop");
    await composer.fill("合成の質問 A");
    await expect(send).toBeDisabled();
    await composer.press("Enter");
    await expect(composer).toHaveValue("合成の質問 A");
    await expect(page.getByTestId("chat-live-turn")).toHaveCount(0);
    expect(deliveries).toHaveLength(0);
    await expectNoPageOverflow(page);
    await page.screenshot({ path: testInfo.outputPath("creation-pending.png"), animations: "disabled" });
    create.open();
    if (outcome === "failure") {
      await expect(page.getByRole("alert")).toBeVisible();
      await expect(composer).toHaveValue("合成の質問 A");
      await expect(send).toBeEnabled();
      await page.screenshot({ path: testInfo.outputPath("creation-failed.png"), animations: "disabled" });
      await page.getByRole("button", { name: "新しい会話", exact: true }).click();
      await expect.poll(() => createCalls).toBe(2);
    }
    await expect(send).toBeEnabled();
    await expect(composer).toHaveValue("合成の質問 A");
    // 連続した Enter でも、新しく作った会話へ一度だけ送る。
    await composer.press("Enter");
    await composer.press("Enter");
    await expect(page.getByTestId("chat-run-stop")).toHaveAccessibleName("送信");
    await expect(page.getByText(assistantMessage.content).first()).toBeVisible();
    expect(deliveries).toEqual(["/api/chat/conversations/conv-1/messages/stream"]);
    expect(createCalls).toBe(outcome === "failure" ? 2 : 1);
    await page.screenshot({ path: testInfo.outputPath("creation-sent.png"), animations: "disabled" });
  });
}

test("新しい会話の作成中に選んだ履歴を遅い作成応答で上書きしない", async ({ page }) => {
  await mockChat(page, "ready", [userMessage, assistantMessage]);
  const create = gate();
  let creating = false;
  await page.route("**/api/chat/conversations", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    creating = true;
    await create.opened;
    await route.fulfill({ json: { data: { ...conversationDetail([]), id: "conv-2" }, error_messages: [], warning_messages: [] } });
  });
  await page.route("**/api/chat/conversations/conv-2*", (route) => route.fulfill({
    json: { data: { ...conversationDetail([]), id: "conv-2" }, error_messages: [], warning_messages: [] },
  }));
  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");
  await page.getByRole("button", { name: "新しい会話", exact: true }).click();
  await expect.poll(() => creating).toBe(true);
  const history = await openChatHistory(page);
  await history.getByRole("list", { name: "会話の履歴" }).getByRole("button").filter({ hasText: "件・" }).click();
  await expect(page.getByText(assistantMessage.content).first()).toBeVisible();
  const response = page.waitForResponse((res) => res.request().method() === "POST" && new URL(res.url()).pathname === "/api/chat/conversations");
  create.open();
  await response;
  await expect(page.getByRole("button", { name: "新しい会話", exact: true })).toBeEnabled();
  await expect(page.getByText(assistantMessage.content).first()).toBeVisible();
  await expect(page.getByTestId("chat-conversation-title")).toHaveText(userMessage.content);
});

for (const outcome of ["success", "failure"] as const) {
  test(`会話の作成中に切り替えたプロファイルを遅い応答で変更しない (${outcome})`, async ({ page }) => {
    await mockChat(page);
    const other = { ...searchAnswerProfile, id: "bv-2", name: "合成プロファイル B" };
    await page.route("**/api/search-answer-profiles**", (route) => route.fulfill({ json: pageEnvelope([searchAnswerProfile, other]) }));
    const create = gate();
    let creating = false;
    await page.route("**/api/chat/conversations", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      creating = true;
      await create.opened;
      if (outcome === "failure") {
        await route.fulfill({ status: 500, json: { data: null, error_messages: ["合成の作成失敗"], warning_messages: [] } });
      } else await route.fallback();
    });
    await page.goto("/previous-chat");
    await selectSearchAnswerProfile(page, searchAnswerProfile.name);
    await page.getByRole("button", { name: "新しい会話", exact: true }).click();
    await expect.poll(() => creating).toBe(true);
    await chatComposer(page).fill("合成の質問 B");
    await selectSearchAnswerProfile(page, other.name);
    const response = page.waitForResponse((res) => res.request().method() === "POST" && new URL(res.url()).pathname === "/api/chat/conversations");
    create.open();
    await response;
    await expect(page.getByRole("button", { name: "新しい会話", exact: true })).toBeEnabled();
    await expect(page.getByRole("button", { name: /検索・回答プロファイル/ })).toContainText(other.name);
    await expect(page.getByTestId("chat-conversation-title")).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(chatComposer(page)).toHaveValue("合成の質問 B");
  });
}

test("保存済みチャットの0spanでも書込欠落を隠さない", {tag:"@responsive"}, async ({page}, testInfo) => {
  await mockChat(page, "ready", [
    {...userMessage, content:"合成の質問"},
    {...assistantMessage, content:"合成の回答", trace_id:SPAN_TRACE_ID},
  ]);
  await mockTraceApi(page, { [assistantMessage.message_id]: {events:[], droppedSpans:7} });
  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, searchAnswerProfile.name);
  const history = await openChatHistory(page);
  await history.getByRole("list", {name:"会話の履歴"}).getByRole("button").filter({hasText:"件・"}).click();
  const partial = page.locator('[data-testid$="-partial-write-dropped"]');
  await expect(partial).toHaveText("一部の処理だけを記録しています。");
  await expect(page.getByText("合成の回答", {exact:true})).toBeVisible();
  for (const theme of ["light","dark"]) {
    await page.evaluate(value => {document.documentElement.dataset.theme=value;}, theme);
    await partial.evaluate(element => element.scrollIntoView({block:"center"}));
    for (const notice of await partial.locator("p").all()) {
      await expect(notice).toBeInViewport();
      expect(await notice.evaluate(element => {
        const rect=element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
      })).toBe(true);
    }
    await expectNoPageOverflow(page);
    await page.screenshot({path:testInfo.outputPath(`zero-span-chat-${theme}.png`)});
  }
});


test("評価の読み取り失敗を未評価と見せず、再試行で回復する", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockChat(page, "ready", [userMessage, { ...assistantMessage, content: "合成の回答 A" }]);
  let failing = true;
  await page.route("**/api/feedback/current**", (route) => route.fulfill(failing ? { status: 500, json: { data: null, error_messages: ["合成の読み取り失敗"], warning_messages: [], error_code: "database_read_failed" } } : { json: { data: [], error_messages: [], warning_messages: [] } }));
  await page.goto("/previous-chat");
  await selectSearchAnswerProfile(page, "経理アシスタント");
  const history = await openChatHistory(page);
  await history.getByRole("button", { name: /^経費の上限は？ 2件/ }).click();
  const failure = page.locator('[data-testid="feedback-current-load-failed"]:visible').first();
  await expect(failure).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "解決した", exact: true })).toHaveCount(0);
  await failure.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("feedback-read-failure.png") });
  failing = false;
  await failure.getByRole("button", { name: "再試行", exact: true }).click();
  await expect(failure).toHaveCount(0);
  await expect(page.getByRole("button", { name: "解決した", exact: true })).toBeEnabled();
  await expectNoPageOverflow(page);
});
