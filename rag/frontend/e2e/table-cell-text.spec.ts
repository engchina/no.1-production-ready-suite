import { expect, test, type Locator, type Page } from "./fixtures/test";
import { mockDatabaseReady, mockLocalAuth } from "./_helpers";
import { findClippedNameTexts, measureHorizontalOverflow } from "../../../platform/packages/ui/e2e/layout-checks";

// #6320: 一覧の表のセルの名前は truncate で切らずに折り返し、詳細で全文を読める説明は共有の ClampedText で省略して、
// 省略したときは全文を title に持つ（全文はタッチ・キーボードでも名前のリンク先の詳細で読める）。
// #6337: 文書インデックスのナレッジベースのチップも名前を省略せず、チップの中で折り返す。データは合成。

const envelope = <T,>(data: T) => ({ data, error_messages: [], warning_messages: [] });
const firstPage = <T,>(items: T[]) => envelope({ items, total: items.length, limit: 25, offset: 0, has_next: false });

const LONG_KB_NAME = "合成のナレッジベースの長い名前・部門横断の規程と手順と問い合わせの記録をまとめたもの";
const LONG_DESCRIPTION = "合成の説明です。".repeat(12) + "最後の文。";
const LONG_FILE_NAME = "synthetic_annual_report_section_03_appendix_with_a_very_long_file_name_without_spaces_v12.pdf";
const LONG_JA_FILE_NAME = `${"合成の長い日本語のファイル名".repeat(4)}.docx`;
const LONG_PROFILE_NAME = "合成の検索・回答プロファイルの長い名前・部門横断の規程と手順の問い合わせ用";

async function mockLists(page: Page) {
  const knowledgeBases = [
    { id: "kb-1", name: LONG_KB_NAME, description: LONG_DESCRIPTION },
    { id: "kb-2", name: "合成のナレッジベース 2", description: "短い説明" },
  ].map((kb) => ({
    ...kb, status: "ACTIVE", document_count: 12, indexed_document_count: 10,
    created_at: "2026-09-28T00:00:00Z", updated_at: "2026-09-28T00:00:00Z",
  }));
  const documents = [LONG_FILE_NAME, LONG_JA_FILE_NAME].map((fileName, index) => ({
    id: `doc-${index + 1}`, file_name: fileName, status: "INDEXED",
    category_name: null, content_type: "application/pdf", file_size_bytes: 128_000, content_sha256: "a".repeat(64),
    duplicate_of_document_id: null, uploaded_at: "2026-09-28T00:00:00Z", indexed_at: "2026-09-28T00:01:00Z",
    // 1 件目は長い名前のナレッジベースにも属する（#6337。チップの中で名前を折り返す）。
    knowledge_bases: [
      ...(index === 0 ? [{ id: "kb-1", name: LONG_KB_NAME }] : []),
      { id: "kb-2", name: "合成のナレッジベース 2" },
    ],
    source_profile: null,
  }));
  const list = (path: string, items: unknown[]) => async (route: Parameters<Parameters<Page["route"]>[1]>[0]) =>
    new URL(route.request().url()).pathname === path ? route.fulfill({ json: firstPage(items) }) : route.fulfill({ json: envelope([]) });
  await page.route("**/api/knowledge-bases**", list("/api/knowledge-bases", knowledgeBases));
  await page.route("**/api/documents**", list("/api/documents", documents));
  await page.route("**/api/search-answer-profiles**", list("/api/search-answer-profiles", []));
  const item = (n: number) => ({
    feedback_id: `fb-${n}`, trace_id: `trace-${n}`, search_answer_profile_id: `bv-${n}`,
    search_answer_profile_name: n === 1 ? LONG_PROFILE_NAME : "合成のプロファイル", target_type: "answer", source_surface: "chat",
    document_id: null, chunk_id: null, message_id: `m-${n}`, rating: "not_helpful", reason: "incorrect",
    comment: null, created_at: "2026-07-01T09:00:00Z", conversation_id: null, conversation_title: null, model: null, file_name: null,
    question_preview: `合成の質問 ${n}`, comment_preview: n === 1 ? "合成のコメントです。".repeat(10) : null, has_comment: n === 1,
  });
  const summary = {
    total: 2, question_total: 2, resolved_questions: 0, unretried_unresolved: 2, regenerated_questions: 0, resolved_after_retry: 0,
    helpful_count: 0, not_helpful_count: 2, helpful_rate: 0, answer_total: 2, answer_helpful_rate: 0, citation_total: 0,
    citation_helpful_rate: 0, reason_counts: [{ reason: "incorrect", count: 2 }],
  };
  await page.route("**/api/feedback**", (route) =>
    route.fulfill({ json: envelope({ summary, previous_summary: null, items: { items: [1, 2].map(item), total: 2, limit: 50, offset: 0, has_next: false } }) })
  );
}

/** 文が横にも縦にも切れていない（`truncate`・`line-clamp` で省略していない）。 */
async function expectNotClipped(locator: Locator, label: string) {
  const clip = await locator.evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      ellipsis: style.textOverflow === "ellipsis",
      lineClamp: style.getPropertyValue("-webkit-line-clamp"),
      overflowX: el.scrollWidth - el.clientWidth,
      overflowY: el.scrollHeight - el.clientHeight,
    };
  });
  expect(clip.ellipsis, `${label} を「…」で切らない`).toBe(false);
  expect(["", "none"], `${label} を行数で切らない`).toContain(clip.lineClamp);
  expect(clip.overflowX, `${label} の横の切れ`).toBeLessThanOrEqual(1);
  expect(clip.overflowY, `${label} の縦の切れ`).toBeLessThanOrEqual(1);
}

test.beforeEach(async ({ page }) => {
  await mockDatabaseReady(page);
  await mockLocalAuth(page);
  await mockLists(page);
});

test("文書インデックスとナレッジベースの一覧は、長い名前を切らずに折り返し、説明は省略して全文を title と詳細で見せる", { tag: "@responsive" }, async ({ page }) => {
  await page.goto("/file-list");
  for (const fileName of [LONG_FILE_NAME, LONG_JA_FILE_NAME]) {
    const link = page.getByRole("link", { name: fileName, exact: true });
    await expect(link).toBeVisible();
    await expectNotClipped(link, `ファイル名 ${fileName.slice(0, 12)}`);
  }
  // ナレッジベースのチップは名前を省略せずにチップの中で折り返し、title に頼らない（#6337。title はタッチ・キーボードで出ない）。
  // 375px は列を畳み、名前はファイル名の下の補足の文に全部出る。
  const table = page.getByRole("table");
  if (await table.getByRole("columnheader", { name: "ナレッジベース", exact: true }).isVisible()) {
    // チップは RAG の共有の InfoChip（#6344）。名前は中の要素にあるので、チップの外枠を印で取る。
    const chip = table.locator("[data-info-chip]").filter({ hasText: LONG_KB_NAME });
    await expect(chip).toBeVisible();
    await expectNotClipped(chip, "ナレッジベースのチップ");
    await expect(chip).not.toHaveAttribute("title", /.*/);
    const shape = await chip.evaluate((el) => ({
      height: el.getBoundingClientRect().height,
      radius: getComputedStyle(el).borderTopLeftRadius,
      cellRight: el.closest("td")?.getBoundingClientRect().right ?? 0,
      right: el.getBoundingClientRect().right,
    }));
    expect(shape.height, "長い名前のチップは折り返して 2 行以上").toBeGreaterThan(30);
    expect(shape.radius, "折り返したチップの角は 12px の角丸（両端を半円にしない）").toBe("12px");
    expect(shape.right, "チップがセルの外へ出ない").toBeLessThanOrEqual(shape.cellRight + 1);
    // 短い名前のチップは 1 行で、角丸は高さの半分（丸のまま）。
    const shortChip = table.locator("[data-info-chip]").filter({ hasText: "合成のナレッジベース 2" }).first();
    const shortShape = await shortChip.evaluate((el) => ({ height: el.getBoundingClientRect().height }));
    expect(shortShape.height, "短い名前のチップは 1 行").toBeLessThanOrEqual(24);
  } else {
    await expect(page.locator("[data-table-narrow-summary-item='knowledgeBases']:visible").first()).toHaveText(
      `${LONG_KB_NAME}、合成のナレッジベース 2`
    );
  }
  expect(await measureHorizontalOverflow(page), "文書インデックスの横あふれ").toBeLessThanOrEqual(1);
  expect(await findClippedNameTexts(page)).toEqual([]);

  await page.goto("/knowledge-bases");
  const name = page.getByRole("link", { name: LONG_KB_NAME, exact: true });
  await expect(name).toBeVisible();
  await expectNotClipped(name.locator("span"), "ナレッジベースの名前");
  // 説明は 2 行で省略し、省略したときだけ全文を title に持つ。全文は名前のリンク先（詳細）で読める。
  const description = page.locator("[data-clamped-text]").filter({ hasText: "最後の文。" });
  await expect(description).toHaveAttribute("title", LONG_DESCRIPTION);
  await expect(name).toHaveAttribute("href", /\/knowledge-bases\/kb-1$/);
  const shortDescription = page.locator("[data-clamped-text]").filter({ hasText: "短い説明" });
  await expect(shortDescription).toBeVisible();
  await expect(shortDescription).not.toHaveAttribute("title", /.*/);
  expect(await measureHorizontalOverflow(page), "ナレッジベースの一覧の横あふれ").toBeLessThanOrEqual(1);
  expect(await findClippedNameTexts(page)).toEqual([]);
});

test("利用者フィードバックの一覧は、質問の下の検索・回答プロファイルの名前を切らずに折り返す", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "プロファイルの名前は lg 以上の列のある一覧で出す");
  await page.goto("/feedback");
  const profile = page.getByRole("table").getByText(LONG_PROFILE_NAME, { exact: true });
  await expect(profile).toBeVisible();
  await expectNotClipped(profile, "検索・回答プロファイルの名前");
  // 利用者コメントの列は省略してよい（全文は詳細）が、省略したときは全文を title に持つ。
  const comment = page.getByRole("table").locator("[data-clamped-text]:visible").filter({ hasText: "合成のコメントです。" });
  await expect(comment).toHaveAttribute("title", "合成のコメントです。".repeat(10));
  expect(await findClippedNameTexts(page)).toEqual([]);
});

test("詳細で全文を読めない承認済み FAQ の回答とアーカイブ済みのプロファイルの説明は、省略せずに折り返す", { tag: "@responsive" }, async ({ page }) => {
  const longAnswer = "合成の回答の長い文です。".repeat(14) + "最後の文。";
  const longDescription = "合成の説明です。".repeat(14) + "最後の文。";
  const base = { description: null, status: "ACTIVE", knowledge_base_count: 1, created_at: "2026-09-25T00:00:00Z", updated_at: "2026-09-25T00:00:00Z", archived_at: null };
  const profiles = [
    { ...base, id: "bv-1", name: "合成のプロファイル A" },
    { ...base, id: "bv-2", name: "合成のプロファイル B", status: "ARCHIVED", archived_at: "2026-09-26T00:00:00Z", description: longDescription },
  ];
  await page.route("**/api/search-answer-profiles**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/approved-faq")) {
      return route.fulfill({ json: envelope({ search_answer_profile_id: "bv-1", records: [{ id: "faq-1", question: "合成の質問 A", answer: longAnswer }], enabled: true, min_score: 0.92, max_suggestions: 3 }) });
    }
    if (path.endsWith("/domain-keywords")) return route.fulfill({ json: envelope({ search_answer_profile_id: "bv-1", keywords: [] }) });
    if (path.endsWith("/runtime-knowledge")) return route.fulfill({ json: envelope({ search_answer_profile_id: "bv-1", terms: [] }) });
    if (path.endsWith("/bv-1")) {
      return route.fulfill({ json: envelope({ ...profiles[0], config: { version: 1, knowledge_base_ids: ["kb-1"], query: { answer_engine: "grounded" } }, knowledge_bases: [{ id: "kb-1", name: "合成のナレッジベース" }] }) });
    }
    return route.fulfill({ json: firstPage(profiles) });
  });

  await page.goto("/search-answer-profiles?id=bv-1");
  const answer = page.getByRole("table").getByText(longAnswer, { exact: true });
  await expect(answer).toBeVisible();
  await expectNotClipped(answer, "承認済み FAQ の回答");

  await page.goto("/search-answer-profiles");
  await page.getByRole("button", { name: "すべて", exact: true }).click();
  const description = page.getByRole("table").getByText(longDescription, { exact: true });
  await expect(description).toBeVisible();
  await expectNotClipped(description, "アーカイブ済みのプロファイルの説明");
  expect(await findClippedNameTexts(page)).toEqual([]);
});

test("表のセルの検査は title だけの省略を見つけ、規則で許した所の省略は外す", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "検査の関数は画面の幅に依らない");
  const long = "合成の長い文。".repeat(20);
  const ellipsis = "display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
  const clamp = "overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:1";
  await page.setContent(`<div data-data-table><table style="width:420px;table-layout:fixed"><tbody><tr>
    <td><span title="${long}" style="${ellipsis}" id="titled">${long}</span></td>
    <td title="${long}"><p style="${clamp}" id="cell-titled">${long}</p></td>
    <td><span data-identifier="truncate" title="${long}" style="${ellipsis}">${long}</span></td>
    <td><p data-clamped-text style="${clamp}">${long}</p></td>
    <td><button data-row-title-button><span style="${clamp}">${long}</span></button></td>
    <td><button role="combobox"><span style="${ellipsis}">${long}</span></button></td>
    <td><span data-clip-allowed style="${ellipsis}">${long}</span></td>
  </tr></tbody></table></div>`);
  const found = await findClippedNameTexts(page);
  expect(found.map((item) => item.kind)).toEqual(["table-cell-text", "table-cell-text"]);
  // 終わりの共通の検査（withNameTextCheck）に、この合成の表を見せない。
  await page.setContent("<main></main>");
});
