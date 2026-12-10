import { expect, type Page, type Route, test } from "./fixtures/test";
import {
  enableSearchAnswer,
  expectBelowOrigin,
  expectNoPageOverflow,
  mockDatabaseReady,
  mockLocalAuth,
  openAnswerProcessDetails,
  selectSearchAnswerProfile,
} from "./_helpers";

// rag_poc からの移植: プロファイルの知識(登録済み Q&A / 用語・同義語 / ドメインキーワード)、
// 検索前の類似問提示、回答の根拠パネル。

const envelope = (data: unknown) => ({ data, error_messages: [], warning_messages: [] });

const summary = {
  id: "bv-1",
  name: "受注サポート",
  description: null,
  status: "ACTIVE",
  knowledge_base_count: 1,
  created_at: "2026-09-25T00:00:00Z",
  updated_at: "2026-09-25T00:00:00Z",
  archived_at: null,
};

const detail = {
  ...summary,
  config: {
    version: 1,
    knowledge_base_ids: ["kb-1"],
    query: {
      guardrail_policy: null,
      answer_engine: "grounded",
    },
  },
  knowledge_bases: [{ id: "kb-1", name: "受注マニュアル" }],
};

const faqSuggestion = {
  id: "faq-1",
  question: "受注を取り消すには？",
  answer: "受注一覧で取消ボタンを押します。",
  score: 0.97,
};

// 登録済み Q&A の一覧の 1 件（質問と回答だけ。#5107）。
const faqRecord = {
  id: "faq-1",
  question: faqSuggestion.question,
  answer: faqSuggestion.answer,
};

async function mockCommon(page: Page) {
  await page.route("**/api/feedback/current?**", (route) => route.fulfill({ json: { data: [], error_messages: [], warning_messages: [] } }));
  await mockDatabaseReady(page);
  await mockLocalAuth(page);
  await page.route("**/api/knowledge-bases**", (route) =>
    route.fulfill({
      json: envelope({ items: [], total: 0, limit: 50, offset: 0, has_next: false }),
    })
  );
}

async function mockSearchAnswerProfileApi(
  page: Page,
  { suggestions = [] as unknown[] }: { suggestions?: unknown[] } = {}
) {
  await page.route("**/api/search-answer-profiles**", async (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith("/domain-keywords")) {
      return route.fulfill({ json: envelope({ search_answer_profile_id: "bv-1", keywords: ["受注番号"] }) });
    }
    if (path.endsWith("/approved-faq/suggest")) {
      return route.fulfill({ json: envelope({ suggestions }) });
    }
    if (path.endsWith("/approved-faq")) {
      return route.fulfill({
        json: envelope({
          search_answer_profile_id: "bv-1",
          records: [faqRecord],
          enabled: true,
          min_score: 0.92,
          max_suggestions: 3,
        }),
      });
    }
    if (path.endsWith("/runtime-knowledge")) {
      return route.fulfill({
        json: envelope({
          search_answer_profile_id: "bv-1",
          terms: [{ term: "受注", aliases: ["オーダー"], description: "注文", status: "approved" }],
        }),
      });
    }
    if (path.endsWith("/bv-1")) {
      return route.fulfill({ json: envelope(detail) });
    }
    return route.fulfill({
      json: envelope({ items: [summary], total: 1, limit: 50, offset: 0, has_next: false }),
    });
  });
}

test("用語の照合テストは長い質問を3行で編集し、Enterで送らず内部改行を保持する", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockCommon(page);
  await mockSearchAnswerProfileApi(page);
  const labels = { insufficient_evidence_summary: "合成の根拠不足案内。", empty_search_guidance: "合成の確認案内。" };
  const effective = { answer_labels: labels };
  await page.route("**/api/settings/language-pack", route => route.fulfill({ json: envelope({ fields: Object.keys(labels).map(key => ({ section: "answer_labels", key, kind: "text", multiline: true, choices: [], ingest: false, max_chars: 200 })), builtin: effective, effective, overrides: {}, hash: "synthetic-language-pack" }) }));
  const requests: Record<string, unknown>[] = [];
  await page.route("**/api/search-answer-profiles/bv-1/runtime-knowledge/preview", route => {
    const body = route.request().postDataJSON() as { question: string };
    requests.push(body);
    return route.fulfill({ json: envelope({ matched_terms: [], expanded_question: body.question }) });
  });
  await page.goto("/search-answer-profiles?id=bv-1");
  await page.getByRole("tab", { name: "用語・同義語", exact: true }).click();
  const input = page.locator("#runtime-knowledge-question");
  await expect(input).toHaveJSProperty("tagName", "TEXTAREA");
  await expect(input).toHaveAttribute("rows", "3");
  const first = "合成の対象と関連する確認条件について説明してください。".repeat(6);
  await input.fill(first);
  await input.press("End");
  await input.press("Enter");
  await input.pressSequentially("合成の末尾。");
  const question = first + "\n合成の末尾。";
  await expect(input).toHaveValue(question);
  expect(requests).toEqual([]);
  await input.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expectNoPageOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("runtime-long-question.png") });
  await page.getByRole("button", { name: "照合する", exact: true }).click();
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]).toEqual({ question });
});

for (const viewport of [
  { name: "desktop", width: 1280, height: 800 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`プロファイルの知識パネルでキーワード・FAQ・用語を管理できる (${viewport.name})`, { tag: "@responsive" }, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockCommon(page);
    await mockSearchAnswerProfileApi(page);

    await page.goto("/search-answer-profiles");
    await page.getByRole("link", { name: "受注サポート を編集" }).click();
    await expect(page).toHaveURL(/\/search-answer-profiles\?id=bv-1$/);

    const panel = page.getByRole("heading", { name: "プロファイルの知識" });
    await expect(panel).toBeVisible();
    // 登録済み Q&A を既定とし、主な利用段階に沿って並べる。
    const tabs = page.getByRole("tablist", { name: "プロファイルの知識" }).getByRole("tab");
    await expect(tabs).toHaveText([
      "登録済み Q&A",
      "用語・同義語",
      "業務ガイド",
      "ドメインキーワード",
    ]);
    await expect(page.getByRole("tab", { name: "登録済み Q&A" })).toHaveAttribute(
      "aria-selected",
      "true"
    );
    await expect(page.getByRole("rowheader", { name: faqSuggestion.question })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Excel 取込" })).toBeVisible();
    await expect(page.getByRole("switch", { name: "回答の前に関連する Q&A を提示する" })).toBeVisible();
    await page.getByRole("switch", { name: "回答の前に関連する Q&A を提示する" }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("registered-qa.png") });

    await page.getByRole("tab", { name: "ドメインキーワード" }).click();
    await expect(page.getByLabel("登録キーワード（1 行に 1 語）")).toHaveValue("受注番号");
    await expect(page.getByRole("heading", { name: "Excel 取込" })).toBeVisible();
    await expect(page.getByLabel("取込む Excel ファイル")).toBeVisible();
    await expect(page.getByRole("button", { name: "取込", exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: "候補を生成" })).toHaveCount(0);

    await page.getByRole("tab", { name: "用語・同義語" }).click();
    await expect(page.getByRole("rowheader", { name: "受注" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "照合テスト" })).toBeVisible();
    // 種類の選択欄は無く、タブの種類だけを扱う（#682）。
    await expect(page.getByRole("heading", { name: "用語・同義語を追加" })).toBeVisible();
    await expect(page.locator("#runtime-knowledge-kind")).toHaveCount(0);
    // 用語・同義語は行のクリック（キーボードは名前のボタン）でフォームへ読み込み、選んだ行を aria-current で示す（#147）。
    const termRow = page.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "受注" }) });
    await termRow.getByText("オーダー").click();
    await expect(termRow).toHaveAttribute("aria-current", "true");
    await expect(page.getByRole("heading", { name: "編集中: 受注" })).toBeVisible();
    await expect(page.getByLabel("同義語（1 行に 1 つ）")).toHaveValue("オーダー");
    await expect(page.getByRole("button", { name: "受注 を編集" })).toBeVisible();
    // 削除は確認ダイアログを通す（キャンセルでは送らない）。
    await page.getByRole("button", { name: "削除", exact: true }).click();
    const deleteDialog = page.getByRole("alertdialog", { name: "この用語・同義語を削除しますか？" });
    await expect(deleteDialog).toBeVisible();
    await deleteDialog.getByRole("button", { name: "キャンセル" }).click();
    await expect(deleteDialog).toHaveCount(0);
    await expectNoPageOverflow(page);
  });
}

async function selectSearchAnswerProfileAndAsk(page: Page, question: string) {
  await page.goto("/search");
  await selectSearchAnswerProfile(page, /受注サポート/);
  await enableSearchAnswer(page);
  await page.getByRole("textbox", { name: "RAG 検索" }).fill(question);
  await page.getByRole("button", { name: "検索", exact: true }).click();
}

test("質問履歴の候補を取得せず、質問欄から検索できる", async ({ page }) => {
  await mockCommon(page);
  await mockSearchAnswerProfileApi(page);
  const candidateRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/query-suggestions")) candidateRequests.push(request.url());
  });
  await page.goto("/search");
  await selectSearchAnswerProfile(page, /受注サポート/);
  await page.getByRole("textbox", { name: "RAG 検索" }).fill("合成の質問");
  await expect(page.getByRole("list", { name: "よく聞かれている質問" })).toHaveCount(0);
  expect(candidateRequests).toEqual([]);
  await expectNoPageOverflow(page);
});
test("RAG 検索は登録済み Q&A を提示せずに回答と根拠パネルを表示する（#5332）", { tag: "@responsive" }, async ({ page }) => {
  await mockCommon(page);
  await mockSearchAnswerProfileApi(page, { suggestions: [faqSuggestion] });
  await mockAnswerStream(page);

  await selectSearchAnswerProfileAndAsk(page, "受注を取り消すには？");
  await expect(page.getByRole("heading", { name: "質問に近い登録済み Q&A があります" })).toHaveCount(0);

  // 回答の記録の詳細は、処理の経過の中の「処理の詳細」に畳む（#2096 / #2325。旧「回答の根拠と実行記録」）。
  const process = page.getByRole("region", { name: "処理の経過" });
  await expect(process).toBeVisible();
  const panel = await openAnswerProcessDetails(page, "search-run-progress");
  await expect(panel).toBeVisible();
  await expect(panel.getByText("信頼度: high")).toHaveCount(0);
  await expect(panel.getByText("人手確認が必要")).toHaveCount(0);
  // 回答の根拠は、チャット・Agent と同じ折りたたみ（既定は閉じる）。まとまりの表示・見方の切り替えは持たない（#2388）。
  const citations = page.getByTestId("answer-citations");
  const citationSummary = citations
    .locator("summary")
    .filter({ hasText: "AI に渡した 1 件 ／ 回答で引用 1 件" })
    .first();
  await expect(citationSummary).toBeVisible();
  await expect(citations.getByTestId("citation-text")).toBeHidden();
  await citationSummary.click();
  await expect(citations.getByRole("tab")).toHaveCount(0);
  const card = citations.getByTestId("evidence-card");
  await expect(card.getByText("回答で引用", { exact: true })).toBeVisible();
  await expect(panel.getByText(/^根拠の構成/)).toHaveCount(0);
  // 「詳細」はチャットと同じ回答の記録の詳細だけ（開始・トレース ID・旧「処理時間: …」の行は出さない。#2118）。
  await expect(process.getByText("トレース ID")).toHaveCount(0);
  await expect(page.getByText(/^処理時間:/)).toHaveCount(0);
  // 処理の経過 → 回答の本文 → AI に渡した箇所 → 評価 の順（処理の経過は回答の上。チャットと同じ。#2115 / #2097 / #1420）。
  const feedback = page.getByRole("group", { name: "この回答で質問は解決しましたか？" });
  await expect(feedback).toBeVisible();
  const [answerBox, processBox, feedbackBox] = await Promise.all([
    page.getByText("受注一覧で取消を押します。").first().boundingBox(),
    process.boundingBox(),
    feedback.boundingBox(),
  ]);
  expect(answerBox?.y ?? Number.NEGATIVE_INFINITY).toBeGreaterThan(
    (processBox?.y ?? Number.POSITIVE_INFINITY) + (processBox?.height ?? 0) - 1
  );
  const citationBox = await citationSummary.boundingBox();
  expect(citationBox?.y ?? Number.NEGATIVE_INFINITY).toBeGreaterThan(answerBox?.y ?? Number.POSITIVE_INFINITY);
  expect(feedbackBox?.y ?? Number.NEGATIVE_INFINITY).toBeGreaterThan(citationBox?.y ?? Number.POSITIVE_INFINITY);
  await expectNoPageOverflow(page);
});

for (const viewport of [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile", width: 375, height: 900 },
]) {
  test(`回答の詳細に標準回答の評価操作を表示しない (${viewport.name})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockCommon(page);
    await mockSearchAnswerProfileApi(page);
    await mockAnswerStream(page);
    let evaluationCalls = 0;
    await page.route("**/api/search/answers/*/evaluation", (route) => {
      evaluationCalls += 1;
      return route.fulfill({ status: 404 });
    });
    await selectSearchAnswerProfileAndAsk(page, "合成の質問");
    await openAnswerProcessDetails(page, "search-run-progress");
    await expect(page.getByRole("region", { name: "標準回答による評価" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "標準回答で評価" })).toHaveCount(0);
    await expect(page.getByLabel("標準回答", { exact: true })).toHaveCount(0);
    expect(evaluationCalls).toBe(0);
    await page.screenshot({ path: testInfo.outputPath("answer-details-without-evaluation.png") });
    await expectNoPageOverflow(page);
  });
}

async function mockAnswerStream(page: Page) {
  const answerDiagnostics = {
    confidence: "high",
    needs_human_review: true,
    insufficient_reason: "",
    generated_queries: ["受注 取消 手順"],
    execution_steps: [{ name: "質問の理解", status: "complete", elapsed_seconds: 0.3, llm_calls: 1 }],
    evidence_tree: [
      {
        parent_id: "doc-1:p1",
        source: "manual.pdf",
        page: 3,
        children: [{ chunk_id: "doc-1:c1", role: "retrieved_anchor", is_model_used: true, page: 3 }],
      },
    ],
  };
  await page.route("**/api/search/stream", (route) =>
    route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: [
        `event: metadata\ndata: ${JSON.stringify({
          trace_id: "trace-answer",
          elapsed_ms: 20,
          guardrail_warnings: [],
          diagnostics: { search_answer_profile_applied: "bv-1", retrieval_strategy: "hybrid", answer: answerDiagnostics },
        })}\n\n`,
        `event: delta\ndata: ${JSON.stringify({ text: "受注一覧で取消を押します。" })}\n\n`,
        `event: citations\ndata: ${JSON.stringify([
          {
            document_id: "doc-1",
            chunk_id: "doc-1:c1",
            text: "受注一覧で対象の受注を選び、取消を押します。",
            score: 0.8,
            rerank_score: 0.9,
            file_name: "manual.pdf",
            category_name: null,
            metadata: {
              page_start: 3,
              evidence_role: "retrieved_anchor",
              evidence_model_used: true,
              evidence_answer_use: "confirmed",
            },
          },
        ])}\n\n`,
        `event: done\ndata: ${JSON.stringify({ trace_id: "trace-answer" })}\n\n`,
      ].join(""),
    })
  );
}

// #540 / #541: FAQ の追加と用語・同義語の保存は、押せる状態のまま未入力を欄の直下に出す。
// 用語は backend と同じく「用語」が必須。
test("FAQ の追加と用語・同義語の保存は、未入力を欄の下に出す", async ({ page }) => {
  await mockCommon(page);
  await mockSearchAnswerProfileApi(page);
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /approved-faq$|runtime-knowledge\/edit$/.test(request.url())) {
      writes.push(request.url());
    }
  });

  await page.goto("/search-answer-profiles?id=bv-1");
  await page.getByRole("tab", { name: "登録済み Q&A" }).click();
  const add = page.getByRole("button", { name: "追加", exact: true });
  await expect(add).toBeEnabled();
  await add.click();
  await expect(page.locator("#approved-faq-question")).toHaveAccessibleDescription(/質問を入力してください。/);
  await expect(page.locator("#approved-faq-answer")).toHaveAccessibleDescription(/回答を入力してください。/);
  await expect(page.locator("#approved-faq-question")).toBeFocused();

  await page.getByRole("tab", { name: "用語・同義語" }).click();
  await expect(page.getByRole("heading", { name: "用語・同義語を追加" })).toBeVisible();
  await expect(page.locator('label[for="runtime-knowledge-name"]')).toContainText("必須");
  // ヘッダーの「保存」（検索・回答プロファイルの設定。#618）と区別し、用語・同義語のタブの中の保存を押す。
  await page
    .getByRole("tabpanel", { name: "用語・同義語" })
    .getByRole("button", { name: "保存", exact: true })
    .click();
  await expect(page.locator("#runtime-knowledge-name")).toHaveAccessibleDescription(/用語を入力してください。/);
  await expect(page.locator("#runtime-knowledge-name")).toBeFocused();
  // 登録ルールのタブと欄は無い（#4799）。
  await expect(page.getByRole("tab", { name: "確認・回答ルール" })).toHaveCount(0);
  await expect(page.locator("#runtime-knowledge-title")).toHaveCount(0);
  expect(writes).toHaveLength(0);
  await expectNoPageOverflow(page);
});

test("検索・回答プロファイルごとに類似問の提示をオン / オフできる（既定はオン。#684）", async ({ page }) => {
  await mockCommon(page);
  await mockSearchAnswerProfileApi(page);
  const saved: unknown[] = [];
  await page.route("**/api/search-answer-profiles/bv-1/approved-faq/settings", async (route) => {
    const body = route.request().postDataJSON() as { enabled: boolean };
    saved.push(body);
    await route.fulfill({
      json: envelope({
        search_answer_profile_id: "bv-1",
        records: [faqRecord],
        enabled: body.enabled,
        min_score: 0.92,
        max_suggestions: 3,
      }),
    });
  });

  await page.goto("/search-answer-profiles?id=bv-1");
  const toggle = page.getByRole("switch", { name: "回答の前に関連する Q&A を提示する" });
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  expect(saved).toEqual([{ enabled: false }]);
  await expectNoPageOverflow(page);
});

test("キーワードの Excel 取込はプレビュー・未保存保護・追加・全置換を共通の構成で扱う", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockCommon(page);
  await mockSearchAnswerProfileApi(page);
  let keywords = ["既存語"];
  let imports = 0;
  await page.route("**/api/search-answer-profiles/bv-1/domain-keywords**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/preview")) {
      return route.fulfill({ json: envelope({ total: 2, rows: [{ row: 2, keyword: "追加語" }, { row: 3, keyword: "条件語" }] }) });
    }
    if (path.endsWith("/import")) {
      imports++;
      keywords = route.request().postData()?.includes("REPLACE") ? ["追加語", "条件語"] : ["既存語", "追加語", "条件語"];
      return route.fulfill({ json: envelope({ search_answer_profile_id: "bv-1", keywords, inserted_count: 2 }) });
    }
    if (route.request().method() === "PUT") keywords = route.request().postDataJSON().keywords;
    return route.fulfill({ json: envelope({ search_answer_profile_id: "bv-1", keywords }) });
  });
  await page.goto("/search-answer-profiles?id=bv-1");
  await page.getByRole("tab", { name: "ドメインキーワード" }).click();
  const editor = page.getByLabel("登録キーワード（1 行に 1 語）");
  await expect(editor).toHaveValue("既存語");
  const file = page.getByLabel("取込む Excel ファイル");
  await file.setInputFiles({ name: "keywords.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: Buffer.from("synthetic mocked workbook") });
  await expect(page.getByText("有効なキーワード 2 件（先頭 10 件を表示）")).toBeVisible();
  const button = page.getByRole("button", { name: "取込", exact: true });
  await editor.fill("未保存語");
  await expect(button).toBeDisabled();
  await expect(page.getByText("未保存の変更を保存してから取り込んでください。")).toBeVisible();
  await editor.fill("既存語");
  await button.click();
  await expect(editor).toHaveValue("既存語\n追加語\n条件語");
  expect(imports).toBe(1);
  await page.getByLabel("取込モード").click();
  await page.getByRole("option", { name: "全置換（Excel の語のみ）" }).click();
  await button.click();
  const dialog = page.getByRole("alertdialog", { name: "登録キーワードを全置換しますか？" });
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  expect(imports).toBe(1);
  await button.click();
  await dialog.getByRole("button", { name: "取込", exact: true }).click();
  await expect(editor).toHaveValue("追加語\n条件語");
  expect(imports).toBe(2);
  await expectNoPageOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("keyword-excel.png"), fullPage: true });
});

test("キーワード Excel の遅い旧プレビューとファイル検証エラーから取込を実行しない", async ({ page }) => {
  await mockCommon(page);
  await mockSearchAnswerProfileApi(page);
  let releaseFirst: () => void = () => {};
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
  let previews = 0;
  await page.route("**/domain-keywords/import/preview", async (route) => {
    previews++;
    if (previews === 1) {
      await firstGate;
      return route.fulfill({ json: envelope({ total: 1, rows: [{ row: 2, keyword: "旧語" }] }) });
    }
    return route.fulfill({ status: 422, json: { data: null, error_messages: ["KEYWORD 列を指定してください。"], warning_messages: [] } });
  });
  await page.goto("/search-answer-profiles?id=bv-1");
  await page.getByRole("tab", { name: "ドメインキーワード" }).click();
  const file = page.getByLabel("取込む Excel ファイル");
  const upload = { name: "keywords.xlsx", mimeType: "application/octet-stream", buffer: Buffer.from("synthetic") };
  await file.setInputFiles(upload);
  await expect(page.locator("[data-processing-label]").filter({ hasText: "Excel のキーワードを確認しています" })).toBeVisible();
  await file.setInputFiles({ ...upload, name: "second.xlsx" });
  await expect(page.getByText("KEYWORD 列を指定してください。")).toBeVisible();
  releaseFirst();
  await expect(page.getByRole("button", { name: "取込", exact: true })).toBeDisabled();
  await expect(page.getByText("旧語", { exact: true })).toHaveCount(0);
});

test("検索の回答は同頁の説明と全確定根拠の対応を保つ", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const { itemCitationText, itemCitationChunks, expectItemCitationSources } = await import("./_item-citations");
  await mockCommon(page);
  await mockSearchAnswerProfileApi(page);
  await page.route("**/api/search/stream", route => route.fulfill({
    headers: { "content-type": "text/event-stream" },
    body: [
      `event: metadata\ndata: ${JSON.stringify({ trace_id: "trace-items", elapsed_ms: 20, guardrail_warnings: [], diagnostics: {} })}\n\n`,
      `event: delta\ndata: ${JSON.stringify({ text: itemCitationText })}\n\n`,
      `event: citations\ndata: ${JSON.stringify(itemCitationChunks)}\n\n`,
      `event: done\ndata: ${JSON.stringify({ trace_id: "trace-items" })}\n\n`,
    ].join(""),
  }));
  await selectSearchAnswerProfileAndAsk(page, "合成の説明を確認してください。");
  await expectItemCitationSources(page, page.getByTestId("answer-text"));
  await page.screenshot({ path: testInfo.outputPath("item-citations-search.png"), fullPage: true });
});

// #6212: 操作の失敗は、起点の操作の直下の固定の面に、失敗した操作の文で出す（Toast だけにしない・別の区画に出さない）。
const failed = (status: number, messages: string[] = []) => ({
  status,
  json: { data: null, error_messages: messages, warning_messages: [] },
});

test("用語・同義語の保存・削除・照合の失敗は、押したボタンの直下に、失敗した操作の文で出す（#6212）", { tag: "@responsive" }, async ({ page }) => {
  await mockCommon(page);
  await mockSearchAnswerProfileApi(page);
  await page.route("**/api/search-answer-profiles/bv-1/runtime-knowledge/edit", (route) =>
    route.fulfill(failed(409, ["合成の拒否の理由。"])),
  );
  await page.route("**/api/search-answer-profiles/bv-1/runtime-knowledge/preview", (route) => route.fulfill(failed(500)));
  await page.goto("/search-answer-profiles?id=bv-1");
  await page.getByRole("tab", { name: "用語・同義語", exact: true }).click();
  const panel = page.getByRole("tabpanel", { name: "用語・同義語" });
  await panel.getByRole("button", { name: "受注 を編集" }).click();
  await expect(panel.getByRole("heading", { name: "編集中: 受注" })).toBeVisible();

  // 保存: 保存のボタンの行の直下に 1 か所だけ。隣の「照合テスト」の区画・Toast には出さない。
  const save = panel.getByRole("button", { name: "保存", exact: true });
  await save.click();
  const saveError = panel.getByTestId("runtime-knowledge-save-error");
  await expect(saveError.getByRole("alert")).toContainText("用語・同義語を保存できませんでした。");
  await expect(saveError).toContainText("合成の拒否の理由。");
  await expect(saveError.locator("details")).toContainText("409");
  await expectBelowOrigin(saveError, save);
  await expect(page.getByText("用語・同義語を保存できませんでした。")).toHaveCount(1);
  await expect(page.getByText("合成の拒否の理由。")).toHaveCount(1);
  const previewSection = panel.locator("section").filter({ has: page.getByRole("heading", { name: "照合テスト" }) });
  await expect(previewSection.getByRole("alert")).toHaveCount(0);

  // 削除: 同じ場所に、削除の文で出す（保存の文にしない）。
  await panel.getByRole("button", { name: "削除", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "削除", exact: true }).click();
  await expect(saveError.getByRole("alert")).toContainText("用語・同義語を削除できませんでした。");
  await expect(page.getByText("用語・同義語を保存できませんでした。")).toHaveCount(0);
  await expectBelowOrigin(saveError, save);

  // 照合: 「照合する」の直下に出す。
  await page.locator("#runtime-knowledge-question").fill("合成の質問");
  const run = panel.getByRole("button", { name: "照合する", exact: true });
  await run.click();
  const previewError = panel.getByTestId("runtime-knowledge-preview-error");
  await expect(previewError.getByRole("alert")).toContainText("照合できませんでした。");
  await expect(previewError.locator("details")).toContainText("500");
  await expectBelowOrigin(previewError, run);
  await expect(page.getByText("照合できませんでした。")).toHaveCount(1);
  await expectNoPageOverflow(page);
});

test("Q&A の追加・取り込み・削除の失敗は、起点の直下に、失敗した操作の文で残す（#6212）", { tag: "@responsive" }, async ({ page }) => {
  await mockCommon(page);
  await mockSearchAnswerProfileApi(page);
  await page.route("**/api/search-answer-profiles/bv-1/approved-faq", (route) =>
    route.request().method() === "POST" ? route.fulfill(failed(500, ["合成の追加の失敗の理由。"])) : route.fallback(),
  );
  await page.route("**/api/search-answer-profiles/bv-1/approved-faq/delete", (route) => route.fulfill(failed(500)));
  await page.route("**/api/search-answer-profiles/bv-1/approved-faq/import/preview", (route) =>
    route.fulfill({ json: envelope({ total: 1, rows: [{ row: 2, question: "合成の質問 A", answer: "合成の回答 A" }] }) }),
  );
  await page.route("**/api/search-answer-profiles/bv-1/approved-faq/import", (route) =>
    route.fulfill(failed(422, ["合成の取り込みの失敗の理由。"])),
  );
  await page.goto("/search-answer-profiles?id=bv-1");
  await page.getByRole("tab", { name: "登録済み Q&A" }).click();

  // 追加: 入力を残したまま、「追加」の直下に出す（Toast だけにしない）。
  await page.locator("#approved-faq-question").fill("合成の質問 B");
  await page.locator("#approved-faq-answer").fill("合成の回答 B");
  const add = page.getByRole("button", { name: "追加", exact: true });
  await add.click();
  const addError = page.getByTestId("approved-faq-add-error");
  await expect(addError.getByRole("alert")).toContainText("Q&A を追加できませんでした。");
  await expect(addError).toContainText("合成の追加の失敗の理由。");
  await expectBelowOrigin(addError, add);
  await expect(page.getByText("合成の追加の失敗の理由。")).toHaveCount(1);
  await expect(page.locator("#approved-faq-question")).toHaveValue("合成の質問 B");

  // 取り込み: 「取込」の直下に出す。
  await page.locator("#approved-faq-import-file").setInputFiles({
    name: "faq.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from("synthetic mocked workbook"),
  });
  const importButton = page.getByRole("button", { name: "取込", exact: true });
  await expect(importButton).toBeEnabled();
  await importButton.click();
  const importError = page.getByTestId("approved-faq-import-error");
  await expect(importError.getByRole("alert")).toContainText("Q&A を取り込めませんでした。");
  await expect(importError).toContainText("合成の取り込みの失敗の理由。");
  await expectBelowOrigin(importError, importButton);
  await expect(page.getByText("合成の取り込みの失敗の理由。")).toHaveCount(1);

  // 削除: 行メニューの起点の一覧の直下に、削除の文で出す（保存の文にしない）。
  await page.getByTestId("approved-faq-row-actions-faq-1").click();
  await page.getByRole("menuitem", { name: "削除" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "削除", exact: true }).click();
  const deleteError = page.getByTestId("approved-faq-delete-error");
  await expect(deleteError.getByRole("alert")).toContainText("Q&A を削除できませんでした。");
  await expect(deleteError.locator("details")).toContainText("500");
  await expectBelowOrigin(deleteError, page.getByTestId("approved-faq-scroll-region"));
  await expect(page.getByText("Q&A を保存できませんでした。")).toHaveCount(0);
  await expectNoPageOverflow(page);
});

test("ドメインキーワードの保存の失敗は、保存のボタンの直下に残す（#6212）", { tag: "@responsive" }, async ({ page }) => {
  await mockCommon(page);
  await mockSearchAnswerProfileApi(page);
  await page.route("**/api/search-answer-profiles/bv-1/domain-keywords", (route) =>
    route.request().method() === "PUT" ? route.fulfill(failed(500, ["合成の保存の失敗の理由。"])) : route.fallback(),
  );
  await page.goto("/search-answer-profiles?id=bv-1");
  await page.getByRole("tab", { name: "ドメインキーワード" }).click();
  const editor = page.getByLabel("登録キーワード（1 行に 1 語）");
  await editor.fill("合成語 A\n合成語 B");
  const panel = page.getByRole("tabpanel", { name: "ドメインキーワード" });
  const save = panel.getByRole("button", { name: "保存", exact: true });
  await save.click();
  const saveError = page.getByTestId("domain-keywords-save-error");
  await expect(saveError.getByRole("alert")).toContainText("ドメインキーワードを保存できませんでした。");
  await expect(saveError).toContainText("合成の保存の失敗の理由。");
  await expectBelowOrigin(saveError, save);
  // Toast に同じ失敗を重ねない。入力は残す。
  await expect(page.getByText("合成の保存の失敗の理由。")).toHaveCount(1);
  await expect(editor).toHaveValue("合成語 A\n合成語 B");
  await expectNoPageOverflow(page);
});
