import { expect, type Page, test } from "./fixtures/test";
import {
  enableSearchAnswer,
  expectNoPageOverflow,
  mockDatabaseReady,
  mockLocalAuth,
  selectSearchAnswerProfile,
} from "./_helpers";

/**
 * RAG 検索の回答（#3488）: チャットと同じ見出し（「回答モデル: …」、根拠の画像を添付した回答は「（画像も参照）」）を
 * 出す。
 * 内容は合成。desktop / 375px は playwright の project。
 */

const envelope = (data: unknown) => ({ data, error_messages: [], warning_messages: [] });

const summary = {
  id: "profile-a",
  name: "プロファイル A",
  description: null,
  status: "ACTIVE",
  knowledge_base_count: 1,
  created_at: "2026-10-01T00:00:00Z",
  updated_at: "2026-10-01T00:00:00Z",
  archived_at: null,
};

import { firstAnswer, nextAnswer, originalHits } from "../../../platform/packages/ui/e2e/file-review-scenario";

const ANSWER = "合成の画面 A の下に保存のボタンがあります。";

async function mockApi(page: Page, attachedImages: number, review = false, citations = review ? originalHits : []) {
  await mockDatabaseReady(page);
  await mockLocalAuth(page);
  await page.route("**/api/feedback/current**", route => route.fulfill({ json: envelope([]) }));
  await page.route("**/api/search-answer-profiles**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/approved-faq/suggest")) {
      return route.fulfill({ json: envelope({ suggestions: [] }) });
    }
    return route.fulfill({
      json: envelope({ items: [summary], total: 1, limit: 50, offset: 0, has_next: false }),
    });
  });
  await page.route("**/api/search/stream", (route) =>
    route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: [
        `event: metadata\ndata: ${JSON.stringify({
          trace_id: "trace-model",
          elapsed_ms: 20,
          guardrail_warnings: [],
          diagnostics: {
            search_answer_profile_applied: "profile-a",
            retrieval_strategy: "hybrid",
            answer: {
              outcome: "conditional",
              // 資料を選び直す test では、元の回答の案内（引用の印が無い）を出す（回答し直した後に消えることを確かめる。#5930）。
              ...(review ? { citation_missing: true } : {}),
              execution_steps: [],
              evidence_tree: [],
              models: {
                llm: { model_id: "vendor.model-a", label: "合成のモデル A" },
                attached_images: attachedImages,
                embedding: "",
                rerank: "",
              },
            },
          },
        })}\n\n`,
        `event: delta\ndata: ${JSON.stringify({ text: review ? firstAnswer : ANSWER })}\n\n`,
        `event: citations\ndata: ${JSON.stringify(citations)}\n\n`,
        `event: done\ndata: ${JSON.stringify({ trace_id: "trace-model" })}\n\n`,
      ].join(""),
    })
  );
}

async function ask(page: Page) {
  await page.goto("/search");
  await selectSearchAnswerProfile(page, /プロファイル A/);
  await page.keyboard.press("Escape");
  await enableSearchAnswer(page);
  await page.getByRole("textbox", { name: "RAG 検索" }).fill("合成の質問です。");
  await page.getByRole("button", { name: "検索", exact: true }).click();
}

test.describe("RAG 検索の回答の見出しと段落の印の節", { tag: "@responsive" }, () => {
  test("画像を添付した回答はモデルの名前に「（画像も参照）」を添え、矛盾・確認の節は 1 回だけ出す", async ({ page }, testInfo) => {
    await mockApi(page, 2);
    await ask(page);

    await expect(page.getByTestId("search-answer-model-heading")).toHaveText("回答モデル: 合成のモデル A（画像も参照）");
    await expect(page.getByTestId("search-answer-body")).toBeVisible();
    const headingBeforeBody = page.locator('[data-testid="search-answer-model-heading"] ~ [data-testid="search-answer-body"]');
    await expect(headingBeforeBody).toHaveCount(1);
    await expect(page.getByRole("button", { name: "解決しなかった", exact: true })).toBeVisible();
    await expectNoPageOverflow(page);
    if (process.env.RAG_E2E_SCREENSHOT_DIR) {
      await page.getByTestId("search-answer-body").evaluate(element => element.scrollIntoView({ block: "center" }));
      await page.screenshot({
        path: `${process.env.RAG_E2E_SCREENSHOT_DIR}/search-answer-model-${testInfo.project.name}.png`,
        animations: "disabled",
      });
    }
  });

  test("画像を添付しなかった回答はモデルの名前だけを出す", async ({ page }) => {
    await mockApi(page, 0);
    await ask(page);

    await expect(page.getByTestId("search-answer-model-heading")).toHaveText("回答モデル: 合成のモデル A");
  });
});

test("多数の根拠は画面の近くのカードだけを描き、最後の原文から操作元へ戻れる", { tag: "@responsive" }, async ({ page }) => {
  const citations = Array.from({ length: 4400 }, (_, index) => ({
    ...originalHits[0],
    chunk_id: `doc-a:${index}`,
    text: `合成の根拠 ${index + 1}`,
  }));
  await mockApi(page, 0, false, citations);
  await ask(page);
  const evidence = page.getByTestId("answer-citations");
  await evidence.locator("summary").click();
  const list = evidence.getByRole("list");
  const cards = list.getByTestId("evidence-card");
  await expect(cards.first()).toBeVisible();
  expect(await cards.count()).toBeLessThan(20);
  await expect(list.locator('[aria-posinset="1"]')).toHaveAttribute("aria-setsize", "4400");
  await list.focus();
  await page.keyboard.press("End");
  const last = list.locator('[aria-posinset="4400"]');
  await expect(last.getByTestId("citation-text")).toHaveText("合成の根拠 4400");
  const source = last.getByRole("button", { name: /根拠を表示/ });
  await source.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(source).toBeFocused();
  await list.focus();
  await page.keyboard.press("Home");
  await expect(list.locator('[aria-posinset="1"]')).toBeInViewport();
});

/** 資料を選んで検索し直す test の代役（#6053）: 上限と、検索の要求の本文の記録（2 回目からは次の回答を返す）。 */
async function mockFileScope(page: Page, limit = 5) {
  const searches: Record<string, unknown>[] = [];
  await page.route("**/api/search/file-scope", (route) => route.fulfill({ json: envelope({ selection_limit: limit }) }));
  await page.route("**/api/feedback", (route) => route.fulfill({ json: envelope(route.request().postDataJSON()) }));
  await page.route("**/api/search/stream", (route) => {
    searches.push(route.request().postDataJSON() as Record<string, unknown>);
    if (searches.length === 1) return route.fallback();
    return route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: [
        `event: metadata\ndata: ${JSON.stringify({ trace_id: "trace-next", elapsed_ms: 20, guardrail_warnings: [], diagnostics: null })}\n\n`,
        `event: delta\ndata: ${JSON.stringify({ text: nextAnswer })}\n\n`,
        `event: citations\ndata: ${JSON.stringify(originalHits.slice(0, 3))}\n\n`,
        `event: done\ndata: ${JSON.stringify({ trace_id: "trace-next" })}\n\n`,
      ].join(""),
    });
  });
  return searches;
}

test("検索の回答で資料を選ぶと、面を閉じて同じ質問を範囲つきで検索し直し、結果を置き換える", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockApi(page, 0, true);
  const searches = await mockFileScope(page);
  let legacyReads = 0;
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.includes("/api/search/answers/") && path.endsWith("/review")) legacyReads += 1;
  });
  const shot = async (name: string) => {
    if (process.env.RAG_E2E_SCREENSHOT_DIR) await page.screenshot({ animations: "disabled", path: process.env.RAG_E2E_SCREENSHOT_DIR + "/rag-search-resend-" + name + "-" + testInfo.project.name + ".png" });
  };
  await ask(page);
  await page.getByRole("button", { name: "解決しなかった", exact: true }).click();
  await page.getByRole("button", { name: "資料を選んで再検索", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "資料を選んで再検索" });
  // 方法は 2 つで、既定は「選んだ資料だけで回答」。候補を探す段と「最初から探す」は無い（#6053）。
  await expect(dialog.getByRole("radio")).toHaveCount(2);
  await expect(dialog.getByRole("radio", { name: "選んだ資料だけで回答" })).toBeChecked();
  await expect(dialog.getByRole("button", { name: "候補を探す", exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "この質問を最初から探す" })).toHaveCount(0);
  const answer = dialog.getByRole("button", { name: "選んだ資料で再回答", exact: true });
  await expect(answer).toBeDisabled();
  await dialog.getByRole("checkbox", { name: "操作ガイド A.pdf" }).check();
  const list = dialog.getByRole("region", { name: "回答に使う資料を選ぶ" });
  const listHeight = await list.evaluate((element) => element.clientHeight);
  const search = dialog.getByRole("searchbox");
  await expect(search).toHaveAccessibleName("資料の名前で絞り込み");
  await expect(dialog.getByRole("heading", { name: "AI に渡した資料", exact: true })).toBeVisible();
  await expect(dialog.getByRole("status")).toHaveText("全 2 件・選択 1 / 5 件 今回外す 1 件・除外の合計 1 件");
  await search.fill("ガイド");
  await expect(dialog.getByRole("checkbox")).toHaveCount(1);
  await expect(dialog.getByRole("status")).toHaveText("1 件（全 2 件）・選択 1 / 5 件 今回外す 1 件（うち非表示 1 件）・除外の合計 1 件");
  // 絞り込みの解除は検索欄の「絞り込みを解除」だけ（重複の「全件表示」は持たない。#5921）。
  await expect(dialog.getByRole("button", { name: "全件表示", exact: true })).toHaveCount(0);
  expect(await list.evaluate((element) => element.clientHeight)).toBe(listHeight);
  await dialog.getByRole("button", { name: "原文を表示", exact: true }).click();
  // 原文を読む間は、面の見出しが「原文」に変わる。
  const original = page.getByRole("dialog", { name: "原文" });
  await expect(original.getByText("設定画面を開きます。", { exact: true })).toBeVisible();
  await original.getByRole("button", { name: "戻る", exact: true }).click();
  await shot("sheet");
  await expect(page.getByTestId("answer-citation-missing")).toBeVisible();
  await answer.click();
  // 面は閉じ、同じ質問を、選んだ資料の中だけ・選ばなかった資料を外して検索し直す。結果は置き換わる。
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(nextAnswer, { exact: true })).toBeVisible();
  await expect(page.getByText(firstAnswer, { exact: true })).toHaveCount(0);
  // 元の回答の案内は、置き換えた結果に残さない（#5930）。
  await expect(page.getByTestId("answer-citation-missing")).toHaveCount(0);
  expect(searches).toHaveLength(2);
  expect(searches[1]).toMatchObject({
    query: searches[0].query,
    generate_answer: true,
    filters: { include_document_ids: '["doc-a"]', exclude_document_ids: '["doc-b"]' },
    // 資料を選んだ元の回答。検索し直した回答の記録を、元の質問の回答へ結び付ける（#6058）。
    resend_of_trace_id: "trace-model",
  });
  expect(searches[1].required_document_ids).toBeUndefined();
  expect(legacyReads).toBe(0);
  await expect(page.getByTestId("search-file-scope")).toHaveText("選んだ資料 1 件だけで再検索");
  const notice = page.getByTestId("search-excluded-sources");
  await expect(notice).toContainText("この質問では 1 件の資料を外しています");
  await expectNoPageOverflow(page);
  await shot("answer");

  // 「ほかの資料も探して回答」は絞らずに探し、選んだ資料を必ず根拠に渡す。外した資料は持ち越す。
  await page.getByRole("button", { name: "解決しなかった", exact: true }).click();
  await page.getByRole("button", { name: "資料を選んで再検索", exact: true }).click();
  await dialog.getByRole("radio", { name: "ほかの資料も探して回答" }).check();
  await dialog.getByRole("checkbox", { name: "操作ガイド A.pdf" }).check();
  await dialog.getByRole("button", { name: "資料を探して再回答", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => searches.length).toBe(3);
  expect(searches[2]).toMatchObject({
    filters: { exclude_document_ids: '["doc-b"]' },
    required_document_ids: ["doc-a"],
    resend_of_trace_id: "trace-next",
  });
  expect((searches[2].filters as Record<string, string>).include_document_ids).toBeUndefined();
  await expect(page.getByTestId("search-file-scope")).toHaveText("1 件を使って再検索");

  // 外した資料は一覧から戻せる。戻した後の検索し直しには外す資料を付けない。
  await notice.getByRole("button", { name: "一覧を開く", exact: true }).click();
  const excluded = page.getByRole("dialog", { name: "外している資料（1 件）" });
  await expect(excluded.getByText("一覧 B.txt", { exact: true })).toBeVisible();
  await excluded.getByRole("button", { name: "すべて戻す", exact: true }).click();
  await expect(notice).toHaveCount(0);

  // 質問を打ち直して「検索」を押すと、範囲の無い新しい検索になる。
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await expect.poll(() => searches.length).toBe(4);
  expect(searches[3].filters).toBeUndefined();
  expect(searches[3].required_document_ids).toBeUndefined();
  expect(searches[3].resend_of_trace_id).toBeUndefined();
  await expect(page.getByTestId("search-file-scope")).toHaveCount(0);
});

test(
  "55 ファイル・4400 件の根拠で選択した資料を 2 行以内に保つ",
  { tag: "@responsive" },
  async ({ page }, info) => {
    const names = Array.from(
      { length: 55 },
      (_, i) =>
        "合成資料 " + String(i + 1).padStart(2, "0") + "." + ["md", "txt", "docx", "pptx", "json"][i % 5],
    );
    const hits = Array.from({ length: 4400 }, (_, i) => {
      const doc = Math.floor(i / 80),
        n = (i % 80) + 1;
      return {
        ...originalHits[0],
        document_id: "f-" + doc,
        chunk_id: "c-" + i,
        file_name: names[doc],
        text: "合成の根拠 " + (i + 1),
        metadata: { ...originalHits[0].metadata, page_start: n, page_end: n, evidence_model_used: n === 1 },
      };
    });
    await mockApi(page, 0, true, hits);
    // 選べる資料の上限は設定で変えられる（#5981。既定 5）。タグを 2 行以内に保つ確認のため、多い値にする。
    const searches = await mockFileScope(page, 50);
    await ask(page);
    await page.getByRole("button", { name: "解決しなかった", exact: true }).click();
    await page.getByRole("button", { name: "資料を選んで再検索", exact: true }).click();
    const panel = page.getByRole("dialog", { name: "資料を選んで再検索" }),
      selected = panel.getByRole("list", { name: "選択した資料" });
    await panel.getByRole("radio", { name: "ほかの資料も探して回答" }).check();
    for (const name of names.slice(0, 40)) await panel.getByRole("checkbox", { name, exact: true }).check();
    await expect(selected.getByRole("listitem")).toHaveCount(40);
    const size = await selected.evaluate((el) => ({
      height: el.clientHeight,
      total: el.scrollHeight,
      row: el.firstElementChild!.getBoundingClientRect().height,
      gap: parseFloat(getComputedStyle(el).rowGap),
    }));
    expect(size.height).toBeLessThanOrEqual(size.row * 2 + size.gap + 1);
    expect(size.total).toBeGreaterThan(size.height);
    await panel.getByPlaceholder("資料の名前の一部を入力").fill("55");
    await expect(selected.getByRole("listitem")).toHaveCount(40);
    await selected.getByRole("button", { name: names[0], exact: true }).click();
    await expect(panel.locator('[role="tooltip"][data-tooltip-reason="press"]')).toHaveText(names[0]);
    await page.keyboard.press("Escape");
    await selected.locator("button[data-source-id]").first().click();
    await expect(selected.getByRole("listitem")).toHaveCount(39);
    await panel.getByPlaceholder("資料の名前の一部を入力").fill("");
    await expect(panel.getByRole("checkbox", { name: names[0] })).not.toBeChecked();
    await expectNoPageOverflow(page);
    if (process.env.RAG_E2E_SCREENSHOT_DIR)
      await page.screenshot({
        path: process.env.RAG_E2E_SCREENSHOT_DIR + "/" + info.project.name + "-review.png",
      });
    // 検索し直しは 1 回だけで、選んだ 39 件を必ず使い、残りの 16 件を外す。
    expect(searches).toHaveLength(1);
    await panel.getByRole("button", { name: "資料を探して再回答", exact: true }).click();
    await expect(panel).toHaveCount(0);
    await expect.poll(() => searches.length).toBe(2);
    expect(searches[1].required_document_ids).toHaveLength(39);
    expect(JSON.parse((searches[1].filters as Record<string, string>).exclude_document_ids)).toHaveLength(16);
    await expect(page.getByTestId("search-excluded-sources")).toContainText("この質問では 16 件の資料を外しています");
    await expectNoPageOverflow(page);
  },
);
