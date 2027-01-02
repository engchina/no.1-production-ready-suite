import { findFieldLoadFailureViolations } from "../../../platform/packages/ui/e2e/field-load-failure";
import { findNarrowFormActionStatuses } from "../../../platform/packages/ui/e2e/layout-checks";
import { fulfillDocumentInspection } from "./document-inspection-mocks";
import { expect, type Page, test } from "./fixtures/test";
import {
  documentKnowledgeBases,
  editVersion,
  refetchInBackground,
  refusedAsStale,
  reloadAfterEditConflict,
  expectMainScrollEndsAtContent,
  expectNoPageOverflow,
  mockDatabaseReady,
  mockLocalAuth,
  expandSidebarSections,
  openSidebarNav,
  selectSearchAnswerProfile,
  expectSearchablePanelFits,
  openSearchableMultiSelect,
  searchableMultiSelectTrigger,
} from "./_helpers";

// 1x1 透明 PNG。`<img>` で実際に描画できる有効な data URI。
const PNG_PIXEL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
// 分割で生じた prefix 無し base64 断片の模擬。
const BASE64_FRAGMENT = "A".repeat(300);

test("画像の読み取り状態は既知・未知・未記録を日本語で区別する", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const states = [
    ["running", "読み取り中"], ["succeeded", "説明済み"],
    ["failed", "失敗"], ["skipped", "対象外"],
    ["generated", "不明"], ["synthetic_future_status", "不明"],
  ];
  const missing = [{}, { vision_status: "" }, { vision_status: null }];
  const imageRows = [
    ...states.map(([status], order) => ({ kind: "figure", element_id: `status-${order}`, order,
      text: `合成画像 状態${order}`, page_number: 1, metadata: { vision_status: status } })),
    ...missing.map((metadata, index) => ({ kind: "figure", element_id: `missing-${index}`, order: 6 + index,
      text: `合成画像 未記録${index}`, page_number: 1, metadata })),
    { kind: "text", element_id: "native-text", order: 9, text: "合成の本文", page_number: 1, metadata: {} },
    { kind: "table", element_id: "native-table", order: 10, text: "合成の表", page_number: 1, metadata: {} },
    { kind: "figure", element_id: "decorative", order: 11, text: "合成の装飾", page_number: 1, metadata: { visual_role: "decorative" } },
    { kind: "figure", element_id: "inline-icon", order: 12, text: "合成のアイコン", page_number: 1, metadata: { visual_role: "inline_icon" } },
  ];
  await mockDocumentDetail(page, { extraction: {
    raw_text: "合成の状態一覧", pages: [], tables: [], assets: [], parser_artifacts: {}, elements: imageRows,
  } });
  await page.goto("/documents/doc-1");
  await page.getByRole("tab", { name: "要素", exact: true }).click();
  const pane = page.getByTestId("document-inspector-pane");
  const card = (text: string) => pane.locator("li").filter({ has: page.getByText(text, { exact: true }) });
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    for (const [index, [raw, label]] of states.entries()) {
      const row = card(`合成画像 状態${index}`);
      await expect(row.getByText(`画像の読み取り: ${label}`, { exact: true })).toHaveCount(1);
      await expect(row.getByText(`画像の読み取り: ${raw}`, { exact: true })).toHaveCount(0);
    }
    await card("合成画像 未記録0").scrollIntoViewIfNeeded();
    await pane.screenshot({ path: testInfo.outputPath(`vision-status-missing-${theme}.png`) });
    for (let index = 0; index < missing.length; index++) {
      await expect(card(`合成画像 未記録${index}`).getByText("画像の読み取り: 未記録", { exact: true })).toHaveCount(1);
    }
    for (const text of ["合成の本文", "合成の表", "合成の装飾", "合成のアイコン"]) {
      await expect(card(text)).toHaveCount(1);
      await expect(card(text).getByText(/^画像の読み取り:/u)).toHaveCount(0);
    }
    await expectNoHorizontalOverflow(page);
    await card("合成画像 状態0").scrollIntoViewIfNeeded();
    await pane.screenshot({ path: testInfo.outputPath(`vision-status-known-${theme}.png`) });
  }
});

test.beforeEach(async ({ page }) => {
  await mockDatabaseReady(page);
  await mockLocalAuth(page);
});

test("文書詳細で本文テキストと構造化抽出要素を確認できる", async ({ page }) => {
  await mockDocumentDetail(page);

  await page.goto("/documents/doc-1");

  // 章節が既定で開く。本文は要素側には重複表示しない。
  await expect(page.getByRole("tab", { name: "章節", exact: true })).toHaveAttribute(
    "aria-selected",
    "true"
  );
  await page.getByRole("tab", { name: "本文", exact: true }).click();
  const textPanel = page.getByTestId("document-inspector-pane").getByRole("tabpanel");
  await expect(textPanel.getByText("# 経費申請")).toBeVisible();
  await expect(textPanel.getByText("| 項目 | 金額 |")).toBeVisible();
  await expect(textPanel.getByRole("button", { name: "本文をコピー" })).toBeVisible();

  await page.getByRole("tab", { name: "要素", exact: true }).click();
  const extractionPanel = page.getByTestId("document-inspector-pane").getByRole("tabpanel");
  await expect(extractionPanel).toBeVisible();
  await expect(extractionPanel.getByText("構造化要素")).toBeVisible();
  await expect(extractionPanel.getByText("見出し")).toBeVisible();
  await expect(extractionPanel.getByRole("button", { name: /表 table p\.2/ })).toBeVisible();
  await expect(extractionPanel.getByText("経費申請 > 料金表")).toBeVisible();
  await expect(extractionPanel.getByText("| 交通費 | 1000 |")).toBeVisible();
  await expect(extractionPanel.getByText("表セル")).toBeVisible();
  await expect(extractionPanel.getByRole("button", { name: /料金表 B2 1000/ })).toBeVisible();
  await expect(extractionPanel.getByText("本文テキスト")).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
});

test("文書詳細で埋め込み base64 を畳んで本文を読みやすく表示する", async ({ page }) => {
  await mockDocumentDetail(page, {
    extraction: {
      raw_text: `本文の冒頭。 ${PNG_PIXEL} 本文の続き。`,
      document_type: "規程",
      confidence: 0.9,
      warnings: [],
      elements: [
        {
          kind: "figure",
          text: `図1 ${PNG_PIXEL}`,
          order: 0,
          element_id: "el-0000",
          content_kind: "figure",
          source_parser: "docling",
          page_number: 1,
          section_path: [],
          confidence: 0.8,
        },
      ],
      pages: [{ page_number: 1, element_ids: ["el-0000"] }],
      tables: [],
      assets: [],
      parser_artifacts: {},
    },
    chunks: [
      {
        document_id: "doc-1",
        chunk_id: "doc-1:0",
        chunk_index: 0,
        text: BASE64_FRAGMENT,
        page_start: 1,
        page_end: 1,
        bbox: null,
        section_path: null,
        content_kind: "figure",
        chunk_group_id: "grp-1",
        source_parser: "docling",
        element_ids: ["el-0000"],
        metadata: {},
      },
    ],
  });

  await page.goto("/documents/doc-1");

  // 本文タブでも base64 を読みやすく畳む。
  await page.getByRole("tab", { name: "本文", exact: true }).click();
  const textPanel = page.getByTestId("document-inspector-pane").getByRole("tabpanel");
  await expect(textPanel).toBeVisible();

  // 左の原本は取得が終わると原文の data URI を表示する。右の抽出本文と区別する。
  await expect(page.getByTestId("document-preview-pane").getByText(/iVBORw0KGgo/)).toBeVisible();
  await expect(textPanel.getByText(/iVBORw0KGgo/)).toHaveCount(0);
  await expect(textPanel.getByText(BASE64_FRAGMENT)).toHaveCount(0);
  // 画像はサムネイル(alt 付き <img>)で描画される。
  await expect(
    textPanel.getByRole("img", { name: "抽出された埋め込み画像" }).first()
  ).toBeVisible();
  // 読める本文は残る。
  await expect(textPanel.getByText("本文の冒頭。")).toBeVisible();
  await expect(textPanel.getByText("本文の続き。")).toBeVisible();

  // 構造化要素タブでも element 内の画像と本文を確認できる。
  await page.getByRole("tab", { name: "要素", exact: true }).click();
  const extractionPanel = page.getByTestId("document-inspector-pane").getByRole("tabpanel");
  await expect(
    extractionPanel.getByRole("img", { name: "抽出された埋め込み画像" }).first()
  ).toBeVisible();
  await expect(extractionPanel.getByText("図1")).toBeVisible();

  // Chunk タブへ切替えると、base64 断片はチップに畳まれて表示される。
  await page.getByRole("tab", { name: /^チャンク/ }).click();
  const chunkPanel = page.getByTestId("document-inspector-pane").getByRole("tabpanel");
  await expect(chunkPanel.getByText(/画像データ/)).toBeVisible();

  await expectNoHorizontalOverflow(page);

  await page.setViewportSize({ width: 375, height: 900 });
  await expect(page.getByTestId("document-inspector-pane").getByRole("tabpanel")).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test("文書詳細で所属ナレッジベースを更新できる", async ({ page }) => {
  const state = await mockDocumentDetail(page);

  await page.goto("/documents/doc-1");

  // 基本情報は見出しの下の meta の行に出す（#5462）。
  await expect(page.getByTestId("document-meta")).toHaveText(/^120 B\s*アップロード \S.*索引 \S/);
  await expect(page.getByRole("heading", { name: "所属ナレッジベース" })).toBeVisible();
  // 既存の所属はチップで可視化される。
  await expect(page.getByLabel("社内規程 を選択から外す")).toBeVisible();
  // 候補はサーバー側で検索するため（#302）、空（0 文書）の FAQ も隠さずに出る。
  await openSearchableMultiSelect(page, "所属先");
  await page.getByRole("option", { name: /FAQ/ }).click();
  // 「完了」で一覧を閉じる（#316）。
  await page.getByRole("button", { name: "完了" }).click();
  await expect(page.getByRole("listbox", { name: "所属先" })).toHaveCount(0);
  await page.getByRole("region", { name: "所属ナレッジベース" }).getByRole("button", { name: "保存", exact: true }).click();

  await expect
    .poll(() => state.lastReplacePayload)
    .toEqual({ knowledge_base_ids: ["kb-1", "kb-2"] });
  await expect(page.getByText("所属ナレッジベースを保存しました。")).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test("所属ナレッジベースと分類は、ほかの人が先に保存していたら知らせ、読み直して保存できる", { tag: "@responsive" }, async ({ page }) => {
  const state = await mockDocumentDetail(page);
  await page.goto("/documents/doc-1");

  // 所属: 自分は FAQ を足す途中で、ほかの人が FAQ だけに変える。
  const membership = page.getByRole("region", { name: "所属ナレッジベース" });
  const saveMembership = membership.getByRole("button", { name: "保存", exact: true });
  await openSearchableMultiSelect(page, "所属先");
  await page.getByRole("option", { name: /FAQ/ }).click();
  await page.getByRole("button", { name: "完了" }).click();
  state.membership = [{ id: "kb-2", name: "FAQ" }];
  await refetchInBackground(page);
  await saveMembership.click();
  await expect(page.getByTestId("document-knowledge-bases-save-error")).toBeVisible();
  // 保存していない選択は残り、ほかの人の保存も残る。
  await expect(page.getByLabel("社内規程 を選択から外す")).toBeVisible();
  expect(state.lastReplacePayload).toBeNull();
  await reloadAfterEditConflict(page, "document-knowledge-bases-save-error");
  await expect(page.getByLabel("社内規程 を選択から外す")).toHaveCount(0);
  await openSearchableMultiSelect(page, "所属先");
  await page.getByRole("option", { name: /社内規程/ }).click();
  await page.getByRole("button", { name: "完了" }).click();
  await saveMembership.click();
  await expect(page.getByText("所属ナレッジベースを保存しました。")).toBeVisible();

  // 分類: 自分は開始日を入れる途中で、ほかの人が別の開始日を保存する。
  const classification = page.getByTestId("document-classification");
  await classification.locator("summary").click();
  const start = page.getByLabel("有効期間の開始日");
  const saveClassification = classification.getByRole("button", { name: "保存", exact: true });
  await start.fill("2026-04-01");
  state.classification = {
    large_category: null, middle_category: null, small_category: null,
    effective_from: "2026-10-01", effective_to: null,
  };
  await refetchInBackground(page);
  await expect(page.getByTestId("document-classification-current")).toContainText("2026-10-01");
  await expect(start).toHaveValue("2026-04-01");
  await saveClassification.click();
  await expect(page.getByTestId("document-classification-save-error")).toBeVisible();
  expect(state.lastClassificationPayload).toBeNull();
  await reloadAfterEditConflict(page, "document-classification-save-error");
  await expect(start).toHaveValue("2026-10-01");
  for (const value of ["2026-05-01", "2026-06-01"]) {
    await start.fill(value);
    await saveClassification.click();
    await expect.poll(() => state.classification?.effective_from).toBe(value);
    await expect(page.getByText("分類と有効期間を保存しました。")).toBeVisible();
  }
});

for (const viewport of [
  { name: "desktop", width: 1280, height: 900, theme: "light" },
  { name: "mobile", width: 375, height: 900, theme: "dark" },
] as const) {
  test(`文書詳細で分類と有効期間を保存できる (${viewport.name} / ${viewport.theme})`, async ({
    page,
  }, testInfo) => {
    await page.addInitScript((theme) => {
      window.localStorage.setItem(
        "production-ready-suite.ui",
        JSON.stringify({ state: { theme }, version: 0 }),
      );
    }, viewport.theme);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const state = await mockDocumentDetail(page);

    await page.goto("/documents/doc-1");

    // 最初は閉じ、見出しの下（description）に保存済みの値（無ければ「未設定」）を出す（#5440）。
    // カードの中のフォームの区画なので、枠付きの sunken の card にする（#397 / #5480）。
    const classification = page.getByTestId("document-classification");
    await expect(classification).not.toHaveAttribute("open", "");
    await expect(classification.locator("summary").getByTestId("document-classification-current")).toHaveText("未設定");
    const surface = await classification.evaluate((element) => {
      const probe = document.createElement("div");
      probe.className = "bg-surface-sunken";
      document.body.append(probe);
      const sunken = getComputedStyle(probe).backgroundColor;
      probe.remove();
      const style = getComputedStyle(element);
      return { sunken: style.backgroundColor === sunken, border: parseFloat(style.borderTopWidth) };
    });
    expect(surface).toEqual({ sunken: true, border: 1 });
    await classification.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath(`document-classification-closed-${viewport.name}-${viewport.theme}.png`),
    });
    await classification.locator("summary").click();
    const save = classification.getByRole("button", { name: "保存", exact: true });
    await expect(save).toBeDisabled();
    // 分類は「文書の分類」の一覧から選ぶ（#2131）。中分類・小分類は上の段を選ぶまで選べない。
    const large = page.getByRole("button", { name: /^大分類 / });
    const middle = page.getByRole("button", { name: /^中分類 / });
    const small = page.getByRole("button", { name: /^小分類 / });
    await expect(middle).toBeDisabled();
    await expect(page.getByText("先に大分類を選びます。")).toBeVisible();
    await large.click();
    await expect(page.getByRole("option")).toHaveText(["指定なし", "10_業務A", "20_業務A"]);
    await page.getByRole("option", { name: "10_業務A" }).click();
    // 中分類は選んだ大分類の下の分類だけ。
    await middle.click();
    await expect(page.getByRole("option")).toHaveText(["指定なし", "種別X"]);
    await page.getByRole("option", { name: "種別X" }).click();
    await small.click();
    await page.getByRole("option", { name: "項目1" }).click();
    await page.getByLabel("有効期間の開始日").fill("2026-04-01");
    await save.click();

    await expect
      .poll(() => state.lastClassificationPayload)
      .toEqual({
        large_category: "10_業務A",
        middle_category: "種別X",
        small_category: "項目1",
        effective_from: "2026-04-01",
        effective_to: null,
      });
    await expect(page.getByText("分類と有効期間を保存しました。")).toBeVisible();
    await expect(save).toBeDisabled();
    await expect(page.getByTestId("document-classification-current")).toHaveText("10_業務A / 種別X / 項目1・有効期間 2026-04-01〜");
    await expect(large).toContainText("10_業務A");
    // 大分類を変えたら、下の段は「指定なし」に戻る（必須ではない）。
    await large.click();
    await page.getByRole("option", { name: "20_業務A" }).click();
    await expect(middle).toContainText("指定なし");
    await expect(small).toBeDisabled();
    // 先頭の番号だけが違う大分類は別の分類なので、その下の中分類を出す（D-7071）。
    await middle.click();
    await expect(page.getByRole("option")).toHaveText(["指定なし", "種別Y"]);
    await page.keyboard.press("Escape");
    await expectNoHorizontalOverflow(page);
    await classification.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath(`document-classification-${viewport.name}-${viewport.theme}.png`),
    });
  });
}

test("RAG 検索は文書の分類と基準日を filters に入れて送る", async ({ page }) => {
  let searchBody = null as Record<string, unknown> | null;
  await mockDocumentDetail(page);
  await page.route("**/api/search/stream", async (route) => {
    searchBody = route.request().postDataJSON() as Record<string, unknown>;
    await fulfillDocumentInspection(route, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: searchStreamBody(),
    });
  });

  await page.goto("/search");
  await selectSearchAnswerProfile(page, /経理ビュー/);
  await page.getByTestId("search-advanced-toggle").press("Enter");
  await page.getByTestId("search-classification-toggle").press("Enter");
  await page.getByRole("button", { name: /^大分類 / }).click();
  await page.getByRole("option", { name: "10_業務A" }).click();
  await page.getByLabel("基準日").fill("2026-04-01");
  await page.getByRole("textbox", { name: "RAG 検索" }).fill("料金表を確認");
  await page.getByRole("button", { name: "送信", exact: true }).click();

  await expect
    .poll(() => (searchBody?.filters as Record<string, string> | undefined) ?? null)
    .toEqual({ large_category: "10_業務A", as_of: "2026-04-01" });
  const applied = page.getByLabel("適用中の詳細条件");
  await expect(applied.getByText("大分類: 10_業務A")).toBeVisible();
  await expect(applied.getByText("基準日: 2026-04-01")).toBeVisible();
});

test("検索引用で構造 metadata chip を確認できる", async ({ page }) => {
  await mockDocumentDetail(page);
  await page.route("**/api/search/stream", async (route) => {
    await fulfillDocumentInspection(route, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: searchStreamBody(),
    });
  });
  await page.route("**/api/feedback/current?*", async (route) => {
    await fulfillDocumentInspection(route, {
      json: { data: [], error_messages: [], warning_messages: [] },
    });
  });
  await page.goto("/search");
  await selectSearchAnswerProfile(page, /経理ビュー/);
  await page.getByRole("textbox", { name: "RAG 検索" }).fill("料金表を確認");
  await page.getByRole("button", { name: "送信", exact: true }).click();

  await expect(page.getByRole("heading", { name: /検索結果/ })).toBeVisible();
  // 以前の検索の内訳（診断の詳細メトリクス）は出さない（#595）。
  await expect(page.getByRole("button", { name: "診断" })).toHaveCount(0);
  const citation = page.locator("li").filter({ hasText: "料金表の交通費は 1000 円です。" });
  await expect(page.getByText("p.2-3")).toBeVisible();
  await expect(citation.locator("dl").getByText("表", { exact: true })).toBeVisible();
  // 章節は階層の 1 つだけ。見出し（階層の末尾）と分割方針の識別子は根拠のカードに出さない（#5303）。
  const chips = citation.getByTestId("evidence-chips").locator("dd");
  await expect(chips).toHaveText(["p.2-3", "表", "経費申請 > 料金表"]);
  await expect(citation.getByText("structure_v1")).toHaveCount(0);
  const citationList = page.locator("ul.bounded-scroll-area-lg");
  await expect
    .poll(() => citationList.evaluate((element) => element.scrollHeight > element.clientHeight))
    .toBe(true);
  await expectMainScrollEndsAtContent(page);
  // 根拠のサイドパネルには文書の詳細へのリンクを出さない（#2462）。
  await citation.getByRole("button", { name: "policy.txt の根拠を表示" }).click();
  await expect(page.getByRole("dialog").getByRole("link", { name: "文書の詳細を別タブで開く" })).toHaveCount(0);
  await page.getByRole("dialog").getByRole("button", { name: "閉じる" }).click();
  await expect(citation.getByRole("button", { name: /この引用は役に立/ })).toHaveCount(0);
  // 文書の詳細の deep link（引用位置の query）の挙動を確かめる。
  await page.goto("/documents/doc-1?chunk_id=doc-1%3A1&page=2&element_id=tbl-1&cell_ref=B2&formula_cell_ref=B2");
  await expect(page).toHaveURL(
    /\/documents\/doc-1\?chunk_id=doc-1%3A1&page=2&element_id=tbl-1&cell_ref=B2&formula_cell_ref=B2/
  );
  // セル指定付き deep-link では構造化要素タブが初期表示され、対象セルがフォーカスされる。
  await expect(page.getByRole("tab", { name: "要素", exact: true })).toHaveAttribute(
    "aria-selected",
    "true"
  );
  const linkedCellButton = page.getByRole("button", { name: /料金表 B2 1000/ });
  await expect(linkedCellButton).toHaveAttribute("aria-pressed", "true");
  await expect(linkedCellButton).toBeFocused();
  // Chunk タブへ切替えると紐づく chunk が選択されている。
  await page.getByRole("tab", { name: /^チャンク/ }).click();
  const linkedChunkButton = page
    .getByTestId("document-inspector-pane")
    .getByRole("tabpanel")
    .getByRole("button", { name: /料金表の交通費/ });
  await expect(linkedChunkButton).toHaveAttribute("aria-pressed", "true");
  // 1 ページだけのチャンクは範囲（p.2-2）にせず p.2 と出す。
  await expect(linkedChunkButton.getByText("p.2", { exact: true })).toBeVisible();
  await expect(page.getByText(/位置: p\.2 \/ bbox x=0\.0% y=0\.0% w=50\.0% h=20\.0%/)).toBeVisible();
  const bboxOverlay = page.getByTestId("bbox-preview-overlay");
  await expect(bboxOverlay).toBeVisible();
  await expect(bboxOverlay).toHaveAttribute("data-bbox-unit", "absolute");
  await expectNoHorizontalOverflow(page);
});

// ── 章節ナビゲーション（#713） ──────────────────────────────────────────────

type SectionRow = {
  id: string;
  title: string;
  level: number;
  page_start: number | null;
  page_end: number | null;
  origin: "extraction" | "manual";
  source_section_id: string | null;
  edited: boolean;
  added_from_extraction?: boolean;
};

function extractedSections(): SectionRow[] {
  return [
    { id: "nav-1", title: "第1章 総則", level: 1, page_start: 1, page_end: 2, origin: "extraction", source_section_id: "nav-1", edited: false },
    { id: "nav-2", title: "第1条 目的", level: 2, page_start: 2, page_end: 2, origin: "extraction", source_section_id: "nav-2", edited: false },
    { id: "nav-3", title: "第2章 申請", level: 1, page_start: 3, page_end: 3, origin: "extraction", source_section_id: "nav-3", edited: false },
  ];
}

async function mockDocumentSections(page: Page) {
  const state: { sections: SectionRow[]; summaries: Record<string, string>; revision: number | null; saved: unknown[] } = {
    sections: extractedSections(),
    summaries: {},
    revision: null,
    saved: [],
  };
  const envelope = () => ({
    data: {
      document_id: "doc-1",
      source: state.revision === null ? "extraction" : "manual",
      sections: state.sections,
      summaries: state.summaries,
      extraction_section_count: 3,
      page_count: 3,
      revision: state.revision,
      updated_at: null,
    },
    error_messages: [],
    warning_messages: [],
  });
  await page.route("**/api/documents/doc-1/sections**", async (route) => {
    const method = route.request().method();
    if (method === "PUT") {
      const body = route.request().postDataJSON() as { sections: SectionRow[]; base_revision: number | null };
      state.saved.push(body);
      state.sections = body.sections;
      state.revision = (state.revision ?? 0) + 1;
    } else if (method === "DELETE") {
      state.sections = extractedSections();
      state.revision = null;
    }
    await fulfillDocumentInspection(route, { json: envelope() });
  });
  return state;
}

async function openSections(page: Page) {
  await page.goto("/documents/doc-1");
  await page.getByRole("tab", { name: "章節" }).click();
  return page.getByTestId("extraction-navigation");
}

test("章節ナビゲーションは各章節のページ範囲を出す", { tag: "@responsive" }, async ({ page }) => {
  await mockDocumentDetail(page);
  await mockDocumentSections(page);
  const panel = await openSections(page);

  await expect(panel.getByRole("button", { name: "第1章 総則（p.1–2）をプレビューで開く" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "第2章 申請（p.3）をプレビューで開く" })).toBeVisible();
  // 章節は要素の一覧（「構造化要素」の見出し）より上に出す（#735）。
  await expect(page.getByRole("tab", {name: "章節"})).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("document-inspector-pane").getByRole("heading", {level: 4, name: /^構造化要素/})).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
});

test("修正の後に新しく抽出された章節に印を出し、編集の途中の離脱を確認する（#721）", async ({ page }) => {
  await mockDocumentDetail(page);
  const state = await mockDocumentSections(page);
  state.revision = 1;
  state.sections = [
    ...extractedSections().slice(0, 2),
    { ...extractedSections()[2], added_from_extraction: true },
  ];
  const panel = await openSections(page);

  const added = panel.getByRole("button", { name: "第2章 申請（p.3）をプレビューで開く" });
  await expect(added.getByText("新しく抽出")).toBeVisible();
  await expect(panel.getByText("新しく抽出")).toHaveCount(1);

  // 編集を始めただけなら確認しない。変えた後の離脱は確認し、キャンセルで留まる。
  await panel.getByRole("button", { name: "編集" }).click();
  await panel
    .getByTestId("sections-editor")
    .getByRole("textbox", { name: "章節の名前（階層 1）" })
    .first()
    .fill("第1章 総則と目的");
  const sidebar = await openSidebarNav(page);
  // 文書インデックスは既定で閉じている「ナレッジ構築」にある（#1563）。
  await expandSidebarSections(sidebar, "ナレッジ構築");
  await sidebar.getByRole("link", { name: "文書インデックス" }).click();
  const dialog = page.getByRole("alertdialog", { name: "変更を破棄しますか" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await expect(page).toHaveURL(/\/documents\/doc-1/);
  await expect(panel.getByTestId("sections-editor")).toBeVisible();
});

for (const width of [1440, 375]) {
  test(`章節の誤りの文は、行と操作の幅いっぱいに出る (${width}px)`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name.includes("mobile") ? width !== 375 : width === 375);
    await page.setViewportSize({ width, height: 900 });
    await mockDocumentDetail(page);
    await mockDocumentSections(page);
    const panel = await openSections(page);
    await panel.getByRole("button", { name: "編集" }).click();
    const editor = panel.getByTestId("sections-editor");
    const row = editor.getByRole("listitem").filter({ has: page.getByTestId("section-actions-2") });
    const start = row.getByRole("spinbutton", { name: /の開始ページ$/ });
    const end = row.getByRole("spinbutton", { name: /の終了ページ$/ });
    await start.fill("8");
    await end.fill("9");
    await panel.getByRole("button", { name: "保存" }).click();

    // ページの範囲の誤りは、欄の名前を入れて行の下に 1 か所で出す。両方の欄と結び付ける。
    const message = row.locator('[id^="section-pages-error-"]');
    await expect(message).toContainText("開始ページは 1〜3 で入力してください。");
    await expect(message).toContainText("終了ページは 1〜3 で入力してください。");
    for (const field of [start, end]) {
      await expect(field).toHaveAttribute("aria-invalid", "true");
      await expect(field).toHaveAccessibleDescription(/開始ページは 1〜3 .*終了ページは 1〜3 /);
    }
    const messageBox = await message.boundingBox();
    expect(Math.abs(messageBox!.width - (await row.boundingBox())!.width)).toBeLessThanOrEqual(1);
    // 保存の失敗の文は、操作の下の行に全幅で出す。
    await expect(editor.locator("[data-form-action-status]")).toContainText("入力に問題がある章節があります");
    expect(await findNarrowFormActionStatuses(page)).toEqual([]);
    await expectNoHorizontalOverflow(page);

    await start.fill("3");
    await end.fill("3");
    await expect(message).toHaveCount(0);
    await expect(start).not.toHaveAttribute("aria-invalid", "true");
  });
}

test("章節を直し・追加・削除して保存し、抽出結果に戻せる", async ({ page }) => {
  await mockDocumentDetail(page);
  const state = await mockDocumentSections(page);
  const panel = await openSections(page);

  await panel.getByRole("button", { name: "編集" }).click();
  const editor = panel.getByTestId("sections-editor");
  await editor.getByRole("textbox", { name: "章節の名前（階層 1）" }).first().fill("第1章 総則と目的");
  await editor.getByRole("spinbutton", { name: "第1章 総則と目的 の終了ページ" }).fill("1");

  // 行のメニューで、第2章の子として章節を追加する。
  await page.getByTestId("section-actions-2").click();
  await page.getByRole("menuitem", { name: "子の章節を追加" }).click();
  await editor.getByRole("textbox", { name: "章節の名前（階層 2）" }).last().fill("第3条 期限");
  await editor.getByRole("spinbutton", { name: "第3条 期限 の開始ページ" }).fill("4");

  // 保存の前に、ページ数（3）を超えたページを欄の下で知らせる。
  await panel.getByRole("button", { name: "保存" }).click();
  await expect(editor.getByText("開始ページは 1〜3 で入力してください。")).toBeVisible();
  expect(state.saved).toHaveLength(0);
  await editor.getByRole("spinbutton", { name: "第3条 期限 の開始ページ" }).fill("3");

  // 第1条（子の無い行）を削除する。
  await page.getByTestId("section-actions-1").click();
  await page.getByRole("menuitem", { name: "削除" }).click();

  await panel.getByRole("button", { name: "保存" }).click();
  await expect(page.getByText("章節を保存しました。").first()).toBeVisible();
  expect(state.saved).toHaveLength(1);
  const saved = state.saved[0] as { sections: SectionRow[]; base_revision: number | null };
  expect(saved.base_revision).toBeNull();
  expect(saved.sections.map((section) => [section.title, section.level, section.page_start, section.page_end])).toEqual([
    ["第1章 総則と目的", 1, 1, 1],
    ["第2章 申請", 1, 3, 3],
    ["第3条 期限", 2, 3, null],
  ]);
  expect(saved.sections[0].edited).toBe(true);
  expect(saved.sections[2].origin).toBe("manual");
  await expect(panel.getByText("手動で修正済み")).toBeVisible();
  await expect(panel.getByRole("button", { name: "第3条 期限（p.3）をプレビューで開く" })).toBeVisible();

  // 抽出結果に戻す（確認してから）。
  await panel.getByRole("button", { name: "編集" }).click();
  // 修正を捨てる操作は「その他の操作」に置く（FormActionBar の危険な操作）。
  await panel.getByRole("button", { name: /その他の操作/ }).click();
  await page.getByRole("menuitem", { name: "抽出結果に戻す" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "抽出結果に戻す" }).click();
  await expect(page.getByText("抽出結果の章節に戻しました。").first()).toBeVisible();
  await expect(panel.getByText("手動で修正済み")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "第1条 目的（p.2）をプレビューで開く" })).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

for (const viewport of [
  { name: "desktop", width: 1280, height: 900, theme: "light" },
  { name: "mobile", width: 375, height: 900, theme: "dark" },
] as const) {
  test(`文書詳細で新しい版を選んで保存し、解除できる (${viewport.name} / ${viewport.theme})`, { tag: "@responsive" }, async ({
    page,
  }, testInfo) => {
    await page.addInitScript((theme) => {
      window.localStorage.setItem(
        "production-ready-suite.ui",
        JSON.stringify({ state: { theme }, version: 0 }),
      );
    }, viewport.theme);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const state = await mockDocumentDetail(page);

    await page.goto("/documents/doc-1");

    const section = page.getByTestId("document-version");
    const summary = section.locator("summary");
    await expect(summary).toContainText("文書の置き換え");
    await expect(summary).toContainText("現在の版");
    await expect(section).toHaveJSProperty("open", false);
    await summary.click();
    const save = section.getByRole("button", { name: "保存", exact: true });
    await expect(save).toBeDisabled();
    // 候補は欄に触れるまで読まない（文書詳細を開くたびに一覧を読まない）。
    expect(state.listQueries).toEqual([]);

    const picker = section.getByRole("button", { name: /^この文書を置き換えた新しい版/ });
    await picker.click();
    // 文書自身と、この文書に置き換えられた文書（循環する）は候補に出さない。
    const listbox = page.getByRole("listbox", { name: "この文書を置き換えた新しい版" });
    await expect(listbox.getByRole("option")).toHaveCount(1);
    expect(state.listQueries[0]).toContain("limit=100");
    await listbox.getByRole("option", { name: /経費精算規程/ }).click();
    const impact = section.getByTestId("document-replacement-impact");
    await expect(impact).toContainText("社内規程");
    await expect(impact).toContainText("新しい版は所属していません");
    await expect(impact).not.toContainText("別の所属先");
    await expect(impact).toContainText("索引済みではありません");
    await expect(impact).toContainText("選んだ文書も旧版です");
    await expect(save).toBeEnabled();
    await expectNoHorizontalOverflow(page);
    await save.click();

    await expect.poll(() => state.supersededPayloads).toEqual([{ superseded_by_document_id: "doc-2" }]);
    await expect(section.getByText("新しい版を保存しました。", { exact: false })).toBeVisible();
    await summary.click();
    await expect(summary).toContainText(/旧版 → .*経費精算規程/);
    await summary.click();
    const link = section.getByRole("link", { name: /経費精算規程/ });
    await expect(link).toHaveAttribute("href", "/documents/doc-2");
    await expectNoHorizontalOverflow(page);
    await section.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath(`document-version-${viewport.name}-${viewport.theme}.png`),
    });

    const clear = section.getByRole("button", { name: "置き換えを解除" });
    await clear.click();
    const dialog = page.getByRole("alertdialog", { name: "文書の置き換えを解除しますか" });
    await expect(dialog).toContainText("両方の文書が回答の検索対象になる可能性があります");
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    expect(state.supersededPayloads).toHaveLength(1);
    await expect(link).toBeVisible();
    await clear.click();
    await dialog.getByRole("button", { name: "置き換えを解除" }).click();
    await expect
      .poll(() => state.supersededPayloads.at(-1))
      .toEqual({ superseded_by_document_id: null });
    await expect(section.getByText("置き換えを解除しました。", { exact: false })).toBeVisible();
    await expect(section.locator("summary")).toContainText("現在の版");
    await expect(section.getByRole("button", { name: "置き換えを解除" })).toHaveCount(0);
  });
}

test("置き換え先の確認に失敗しても保存でき、再試行で所属が分かる", {tag: "@responsive"}, async ({ page }) => {
  await mockDocumentDetail(page);
  let unavailable = true;
  await page.route("**/api/documents/doc-2", route => unavailable
    ? route.fulfill({status: 404, json: {data: null, error_messages: ["確認できません。"]}})
    : route.fulfill({json: {data: {
        id: "doc-2", status: "INDEXED", knowledge_bases: [{id: "kb-1", name: "社内規程"}],
      }}}));
  await page.goto("/documents/doc-1");
  const section = page.getByTestId("document-version");
  await section.locator("summary").click();
  await section.getByRole("button", { name: /^この文書を置き換えた新しい版/ }).click();
  await page.getByRole("option", { name: /経費精算規程/ }).click();
  await expect(section).toContainText("新しい版の所属は不明です");
  await expect(section.getByRole("button", { name: "保存", exact: true })).toBeEnabled();
  unavailable = false;
  await section.getByRole("button", { name: "再試行" }).click();
  await expect(section).toContainText("新しい版も所属しています");
  await expect(section).not.toContainText("新しい版の所属は不明です");
  await expectNoHorizontalOverflow(page);
});

test("文書詳細の版の保存の失敗は、操作の行に理由を出す", async ({ page }) => {
  await mockDocumentDetail(page);
  await page.route("**/api/documents/doc-1/superseded-by", async (route) => {
    await fulfillDocumentInspection(route, {
      status: 422,
      json: {
        data: null,
        error_messages: ["新しい版の文書が、この文書に置き換えられています(版の置き換えが循環します)。"],
        warning_messages: [],
      },
    });
  });

  await page.goto("/documents/doc-1");
  const section = page.getByTestId("document-version");
  await section.locator("summary").click();
  await section.getByRole("button", { name: /^この文書を置き換えた新しい版/ }).click();
  await page
    .getByRole("listbox", { name: "この文書を置き換えた新しい版" })
    .getByRole("option", { name: /経費精算規程/ })
    .click();
  await section.getByRole("button", { name: "保存", exact: true }).click();

  await expect(section.getByText(/循環します/)).toBeVisible();
  await expect(section.locator("summary")).toContainText("現在の版");
  await expectNoHorizontalOverflow(page);
});

/** 候補の読み取りの失敗（自動の再試行の間隔が短い「その他」の失敗。#4222）。 */
const CANDIDATE_READ_FAILURE = {
  status: 500,
  json: {
    data: null,
    error_messages: ["候補を読み取れませんでした。"],
    warning_messages: [],
    error_code: "database_read_failed",
  },
};

for (const viewport of [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile", width: 375, height: 900 },
] as const) {
  test(`文書詳細の分類と新しい版の候補を読み取れないときは、候補なしと見せず欄ごとの文の 1 行の失敗と再試行を出す (#4222・#4817, ${viewport.name})`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockDocumentDetail(page);
    let categoriesFail = true;
    let candidateRequests = 0;
    // 後から登録した route が先に呼ばれる（mockDocumentDetail の成功の応答を上書きする）。
    await page.route("**/api/document-categories", async (route) => {
      if (categoriesFail) return fulfillDocumentInspection(route, CANDIDATE_READ_FAILURE);
      return fulfillDocumentInspection(route, {
        json: { data: CATEGORY_TREE, error_messages: [], warning_messages: [] },
      });
    });
    await page.route(
      (url) => url.pathname === "/api/documents",
      async (route) => {
        candidateRequests += 1;
        await fulfillDocumentInspection(route, CANDIDATE_READ_FAILURE);
      },
    );

    await page.goto("/documents/doc-1");

    // 分類: 3 つの欄の直下に失敗と再試行（保存済みの値の欄は残す）。欄は開いて見る（#5440）。
    await page.getByTestId("document-classification").locator("summary").click();
    const categoryFailure = page.getByTestId("document-classification-category-load-failed");
    await expect(categoryFailure).toBeVisible({ timeout: 15_000 });
    // 見出しは欄ごとの文（何を読めなかったか）。backend の文は畳んだ「詳細」に入れる（#4817）。
    await expect(categoryFailure.getByRole("alert")).toHaveText("文書の分類の候補を読み込めませんでした。");
    await expect(categoryFailure.getByText("候補を読み取れませんでした。")).toBeHidden();
    await expect(page.getByRole("button", { name: /^大分類 / })).toBeVisible();

    // 新しい版: 欄に触れて候補を読み、失敗したら開いたパネルでも「候補がありません」と言わない。
    const section = page.getByTestId("document-version");
    await section.locator("summary").click();
    await section.getByRole("button", { name: /^この文書を置き換えた新しい版/ }).click();
    await expect.poll(() => candidateRequests, { timeout: 15_000 }).toBe(3);
    const versionFailure = page.getByTestId("document-version-candidates-load-failed");
    await expect(versionFailure).toBeVisible();
    await expect(versionFailure.getByRole("alert")).toHaveText("新しい版の候補の文書を読み込めませんでした。");
    const panel = page.getByRole("dialog", { name: "この文書を置き換えた新しい版" });
    await expect(panel).toContainText("新しい版の候補の文書を読み込めませんでした。");
    await expect(panel).not.toContainText("候補がありません");
    await page.keyboard.press("Escape");
    await expect(page.getByText("候補がありません。")).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
    // 2 つの欄が同じ原因で失敗しても、同じ文の大きい枠を 2 つ出さない（欄ごとの文・1 行・コントラスト・あふれ）。
    expect(await findFieldLoadFailureViolations(page, { expectCount: 2 })).toEqual([]);
    // ダークテーマでも同じ基準（文のコントラスト 4.5:1 以上など）を満たす。
    // テーマを切り替えた後は、色の transition が終わってから測る。
    const setDark = (dark: boolean) =>
      page.evaluate(async (value) => {
        document.documentElement.classList.toggle("dark", value);
        await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => undefined)));
      }, dark);
    await setDark(true);
    expect(await findFieldLoadFailureViolations(page, { expectCount: 2 })).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`document-candidates-load-failed-${viewport.name}-dark.png`) });
    await setDark(false);
    // 分類の失敗と新しい版の失敗が両方見える位置で撮る（375px は 2 枚に分ける）。
    await categoryFailure.evaluate(
      (element, block) => element.scrollIntoView({ block }),
      viewport.name === "desktop" ? ("center" as const) : ("end" as const),
    );
    await page.screenshot({ path: testInfo.outputPath(`document-candidates-load-failed-${viewport.name}.png`) });
    if (viewport.name === "mobile") {
      await versionFailure.evaluate((element) => element.scrollIntoView({ block: "end" }));
      await page.screenshot({ path: testInfo.outputPath(`document-version-load-failed-${viewport.name}.png`) });
    }

    // 「詳細」を開くと backend の文と技術的な情報が出る（見出しの行の操作の位置は変わらない）。
    const retry = categoryFailure.getByRole("button", { name: "再試行" });
    // 画面のスクロールに左右されないよう、失敗の表示の上端からの位置で比べる。
    const retryOffset = async () => ((await retry.boundingBox())?.y ?? 0) - ((await categoryFailure.boundingBox())?.y ?? 0);
    const retryBefore = await retryOffset();
    await categoryFailure.getByRole("button", { name: "詳細" }).click();
    await expect(categoryFailure.getByText("候補を読み取れませんでした。")).toBeVisible();
    await expect(categoryFailure).toContainText("database_read_failed");
    expect(await retryOffset()).toBe(retryBefore);
    await expectNoHorizontalOverflow(page);

    // 再試行はキーボードで押せる。読み取れたら、失敗の表示を消して候補を選べる。
    categoriesFail = false;
    await retry.focus();
    await page.keyboard.press("Enter");
    await expect(categoryFailure).toHaveCount(0);
    await page.getByRole("button", { name: /^大分類 / }).click();
    await expect(page.getByRole("option")).toHaveText(["指定なし", "10_業務A", "20_業務A"]);
  });
}

test("文書詳細の所属ナレッジベースの候補と今の値を読み取れないときは、それぞれ欄ごとの文の失敗と再試行を出す (#4817)", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockDocumentDetail(page);
  let fail = true;
  // 後から登録した route が先に呼ばれる（mockDocumentDetail の成功の応答を上書きする）。
  await page.route("**/api/knowledge-bases**", (route) =>
    fail ? fulfillDocumentInspection(route, CANDIDATE_READ_FAILURE) : route.fallback()
  );
  await page.route("**/api/documents/doc-1/knowledge-bases", (route) =>
    fail && route.request().method() === "GET" ? fulfillDocumentInspection(route, CANDIDATE_READ_FAILURE) : route.fallback()
  );
  await page.goto("/documents/doc-1");

  // 今の値（所属先）の失敗と、候補の失敗は別の読み取り。見出しは欄ごとに違う文にする。
  const membership = page.getByTestId("document-knowledge-bases-load-failed");
  await expect(membership.getByRole("alert")).toHaveText("今の所属ナレッジベースを読み込めませんでした。", { timeout: 15_000 });
  const candidates = page.getByTestId("knowledge-base-scope-load-failed");
  await expect(candidates.getByRole("alert")).toHaveText("ナレッジベースの候補を読み込めませんでした。");
  await expect(page.getByText("有効なナレッジベースがありません", { exact: false })).toHaveCount(0);
  expect(await findFieldLoadFailureViolations(page, { expectCount: 2 })).toEqual([]);
  await expectNoHorizontalOverflow(page);
  await candidates.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: testInfo.outputPath(`document-knowledge-bases-load-failed-${testInfo.project.name}.png`) });

  fail = false;
  await candidates.getByRole("button", { name: "再試行" }).click();
  await expect(candidates).toHaveCount(0);
  await membership.getByRole("button", { name: "再試行" }).click();
  await expect(membership).toHaveCount(0);
  await expect(searchableMultiSelectTrigger(page, "所属先")).toBeVisible();
});

/** 文書の分類の一覧（#2131）。名前は合成の値。 */
const CATEGORY_TREE = [
  {
    id: "l1",
    name: "10_業務A",
    level: 1,
    parent_id: null,
    document_count: 0,
    children: [
      {
        id: "m1",
        name: "種別X",
        level: 2,
        parent_id: "l1",
        document_count: 0,
        children: [{ id: "s1", name: "項目1", level: 3, parent_id: "m1", document_count: 0, children: [] }],
      },
    ],
  },
  {
    id: "l2",
    name: "20_業務A",
    level: 1,
    parent_id: null,
    document_count: 0,
    children: [{ id: "m2", name: "種別Y", level: 2, parent_id: "l2", document_count: 0, children: [] }],
  },
];

async function mockDocumentDetail(
  page: Page,
  overrides?: { extraction?: Record<string, unknown>; chunks?: unknown[]; pdf?: boolean }
) {
  const catalog = [
    knowledgeBase("kb-1", "社内規程", 1),
    knowledgeBase("kb-2", "FAQ", 0),
  ];
  const state: {
    lastReplacePayload: { knowledge_base_ids: string[] } | null;
    lastClassificationPayload: Record<string, unknown> | null;
    classification: Record<string, unknown> | null;
    membership: { id: string; name: string }[];
    supersededPayloads: Record<string, unknown>[];
    supersededBy: string | null;
    listQueries: string[];
  } = {
    lastReplacePayload: null,
    lastClassificationPayload: null,
    classification: null,
    membership: [{ id: "kb-1", name: "社内規程" }],
    supersededPayloads: [],
    supersededBy: null,
    listQueries: [],
  };
  // 文書の版の候補（#1248）。doc-0 は doc-1 に置き換えられた文書（選ぶと循環するので候補に出さない）。
  const versionCandidates = [
    { id: "doc-1", file_name: "policy.txt", superseded_by_document_id: null },
    { id: "doc-2", file_name: "policy-2026年度改訂版_全社共通_経費精算規程.txt", superseded_by_document_id: null },
    { id: "doc-0", file_name: "policy-2025.txt", superseded_by_document_id: "doc-1" },
  ];

  await page.route("**/api/knowledge-bases**", async (route) => {
    await fulfillDocumentInspection(route, {
      json: {
        data: {
          items: catalog,
          total: catalog.length,
          limit: 50,
          offset: 0,
          has_next: false,
        },
        error_messages: [],
        warning_messages: [],
      },
    });
  });
  await page.route("**/api/search-answer-profiles**", async (route) => {
    // 検索ページは検索・回答プロファイル選択が前提のため、最低 1 件を返す。
    await fulfillDocumentInspection(route, {
      json: {
        data: {
          items: [
            {
              id: "bv-1",
              name: "経理ビュー",
              description: null,
              status: "ACTIVE",
              knowledge_base_count: 1,
              created_at: "2026-06-19T00:00:00Z",
              updated_at: "2026-06-19T00:00:00Z",
              archived_at: null,
            },
          ],
          total: 1,
          limit: 50,
          offset: 0,
          has_next: false,
        },
        error_messages: [],
        warning_messages: [],
      },
    });
  });
  await page.route("**/api/documents/doc-1/knowledge-bases", async (route) => {
    if (route.request().method() === "PUT") {
      if (await refusedAsStale(route, state.membership.map(({ id }) => id).sort())) return;
      state.lastReplacePayload = route.request().postDataJSON() as {
        knowledge_base_ids: string[];
      };
      state.membership = catalog
        .filter((knowledgeBase) =>
          state.lastReplacePayload?.knowledge_base_ids.includes(knowledgeBase.id)
        )
        .map(({ id, name }) => ({ id, name }));
    }

    await fulfillDocumentInspection(route, {
      json: {
        data: documentKnowledgeBases(state.membership),
        error_messages: [],
        warning_messages: [],
      },
    });
  });
  const extraction =
    overrides?.extraction ??
    {
            raw_text: "# 経費申請\n| 項目 | 金額 |",
            document_type: "規程",
            confidence: 0.92,
            warnings: [],
            elements: [
              {
                kind: "title",
                text: "# 経費申請",
                order: 0,
                element_id: "el-0000",
                content_kind: "text",
                source_parser: "local_text_structure",
                page_number: 1,
                bbox: [0, 0, 100, 20],
                section_path: ["経費申請"],
                confidence: 0.95,
              },
              {
                kind: "table",
                text: "| 項目 | 金額 |\n| 交通費 | 1000 |",
                order: 1,
                element_id: "tbl-1",
                content_kind: "table",
                source_parser: "local_text_structure",
                page_number: 2,
                bbox: [0, 0, 100, 40],
                section_path: ["経費申請", "料金表"],
                confidence: 0.88,
              },
            ],
            pages: [
              { page_number: 1, width: 612, height: 792, element_ids: ["el-0000"] },
              { page_number: 2, element_ids: ["tbl-1"] },
            ],
            tables: [
              {
                table_id: "table-1",
                element_id: "tbl-1",
                page_number: 2,
                caption: "料金表",
                cells: [
                  {
                    row: 0,
                    col: 0,
                    text: "項目",
                    row_span: 1,
                    col_span: 1,
                  },
                  {
                    row: 0,
                    col: 1,
                    text: "金額",
                    row_span: 1,
                    col_span: 1,
                  },
                  {
                    row: 1,
                    col: 0,
                    text: "交通費",
                    row_span: 1,
                    col_span: 1,
                  },
                  {
                    row: 1,
                    col: 1,
                    text: "1000",
                    row_span: 1,
                    col_span: 1,
                    bbox: [0, 0, 306, 0, 306, 158.4, 0, 158.4],
                    metadata: {
                      formula_cell_ref: "B2",
                      bbox_coordinate_mode: "xyxy",
                      bbox_unit: "absolute",
                      page_width: 612,
                      page_height: 792,
                    },
                  },
                ],
              },
            ],
            assets: [],
            parser_artifacts: { parser_backend: "local_partition" },
          };
  const documentData = () => ({
      id: "doc-1",
      file_name: overrides?.pdf ? "sample.pdf" : "policy.txt",
      status: "INDEXED",
      category_name: null,
      content_type: "text/plain",
      file_size_bytes: 120,
      content_sha256: "a".repeat(64),
      duplicate_of_document_id: null,
      knowledge_bases: [{ id: "kb-1", name: "社内規程" }],
      uploaded_at: "2026-06-14T00:00:00Z",
      indexed_at: "2026-06-14T00:01:00Z",
      object_storage_path: "local://policy.txt",
      error_message: null,
      extraction,
      source_profile: {
        original_file_name: "policy.txt",
        sanitized_file_name: "policy.txt",
        extension: ".txt",
        content_type: "text/plain",
        inferred_content_type: "text/plain",
        file_size_bytes: 120,
        content_sha256: "a".repeat(64),
        modality: "text",
        parser_profile: "local_text_structure",
        parser_backend: "local_partition",
        parser_version: "local_partition_v1",
        preview_kind: overrides?.pdf ? "pdf" : "text",
        text_charset: "utf-8",
        duplicate_of_document_id: null,
        unsupported_reason: null,
        quality_status: "ready",
        quality_warnings: [],
      },
      classification: state.classification,
      classification_etag: editVersion(state.classification),
      superseded_by_document_id: state.supersededBy,
      superseded_by_file_name: state.supersededBy
        ? (versionCandidates.find((item) => item.id === state.supersededBy)?.file_name ?? null)
        : null,
      superseded_at: state.supersededBy ? "2026-10-07T01:00:00Z" : null,
      is_superseded: state.supersededBy !== null,
  });
  await page.route(
    (url) => url.pathname === "/api/documents",
    async (route) => {
      const url = new URL(route.request().url());
      state.listQueries.push(url.search);
      const q = url.searchParams.get("q") ?? "";
      const items = versionCandidates
        .filter((item) => !q || item.file_name.includes(q))
        .map((item) => ({
          ...documentData(),
          ...item,
          is_superseded: item.superseded_by_document_id !== null,
        }));
      await fulfillDocumentInspection(route, {
        json: {
          data: { items, total: items.length, limit: 50, offset: 0, has_next: false },
          error_messages: [],
          warning_messages: [],
        },
      });
    },
  );
  await page.route("**/api/documents/doc-2", route => route.fulfill({
    json: {data: {
      ...documentData(), ...versionCandidates[1], status: "UPLOADED", indexed_at: null,
      knowledge_bases: [{id: "kb-2", name: "別の所属先"}],
      superseded_by_document_id: "doc-3", is_superseded: true,
    }},
  }));
  await page.route("**/api/documents/doc-1/superseded-by", async (route) => {
    const payload = route.request().postDataJSON() as Record<string, unknown>;
    state.supersededPayloads.push(payload);
    state.supersededBy = (payload.superseded_by_document_id as string | null) ?? null;
    await fulfillDocumentInspection(route, {
      json: { data: documentData(), error_messages: [], warning_messages: [] },
    });
  });
  await page.route("**/api/document-categories", async (route) => {
    await fulfillDocumentInspection(route, {
      json: { data: CATEGORY_TREE, error_messages: [], warning_messages: [] },
    });
  });
  await page.route("**/api/documents/doc-1/classification", async (route) => {
    if (await refusedAsStale(route, state.classification)) return;
    state.lastClassificationPayload = route.request().postDataJSON() as Record<string, unknown>;
    state.classification = state.lastClassificationPayload;
    await fulfillDocumentInspection(route, {
      json: { data: documentData(), error_messages: [], warning_messages: [] },
    });
  });
  await page.route("**/api/documents/doc-1", async (route) => {
    await fulfillDocumentInspection(route, {
      json: { data: documentData(), error_messages: [], warning_messages: [] },
    });
  });
  await page.route("**/api/documents/doc-1/recipes", async (route) => {
    await fulfillDocumentInspection(route, {
      json: {
        data: [
          {
            recipe_id: "recipe-1",
            document_id: "doc-1",
            slot_no: 1,
            status: "INDEXED",
            failed_phase: null,
            etag: "v1",
            processing_config: {},
            effective_processing_config: {},
            preprocess_artifact: null,
            active_extraction_recipe_id: "er-recipe-1-r1",
            active_chunk_set_id: "chunk-set-recipe-1",
            chunk_count: (overrides?.chunks ?? []).length || 2,
            vector_count: (overrides?.chunks ?? []).length || 2,
            config_revision: 1,
            materialized_revision: 1,
            searchable: true,
            needs_reprocessing: false,
            error_message: null,
            steps: [
              { phase: "PREPROCESS", status: "SUCCEEDED", started_at: null, finished_at: null, error_message: null },
              { phase: "EXTRACT", status: "SUCCEEDED", started_at: null, finished_at: null, error_message: null },
              { phase: "CHUNK", status: "SUCCEEDED", started_at: null, finished_at: null, error_message: null },
              { phase: "INDEX", status: "SUCCEEDED", started_at: null, finished_at: null, error_message: null },
            ],
            created_at: "2026-06-14T00:00:00Z",
            updated_at: "2026-06-14T00:01:00Z",
            started_at: null,
            finished_at: "2026-06-14T00:01:00Z",
          },
        ],
        error_messages: [],
        warning_messages: [],
      },
    });
  });
  await page.route("**/api/documents/doc-1/recipes/recipe-1/{extraction-export,extraction-view}**", async (route) => {
    await fulfillDocumentInspection(route, {
      json: {
        data: {
          document_id: "doc-1",
          file_name: "policy.txt",
          format: "markdown",
          content_type: "text/markdown; charset=utf-8",
          content: extraction.raw_text as string,
          payload: extraction,
          chunks: [],
          parser_backend: "local_partition",
          parser_profile: "local_text_structure",
          page_count: 1,
          element_count: (extraction.elements as unknown[]).length,
          table_count: (extraction.tables as unknown[]).length,
          asset_count: 0,
        },
        error_messages: [],
        warning_messages: [],
      },
    });
  });
  await page.route("**/api/documents/doc-1/recipes/recipe-1/{chunks,chunk-window}**", async (route) => {
    await fulfillDocumentInspection(route, {
      json: {
        data: overrides?.chunks ?? [
          {
            document_id: "doc-1",
            chunk_id: "doc-1:0",
            chunk_index: 0,
            text: "# 経費申請",
            page_start: 1,
            page_end: 1,
            bbox: [0, 0, 100, 20],
            section_path: "経費申請",
            content_kind: "text",
            chunk_group_id: "grp-1",
            source_parser: "local_text_structure",
            element_ids: ["el-0000"],
            metadata: { chunk_profile: "structure_v1", element_ids: "el-0000" },
          },
          {
            document_id: "doc-1",
            chunk_id: "doc-1:1",
            chunk_index: 1,
            text: "料金表の交通費は 1000 円です。",
            page_start: 2,
            page_end: 2,
            bbox: null,
            section_path: "経費申請 > 料金表",
            content_kind: "table",
            chunk_group_id: "grp-2",
            source_parser: "local_text_structure",
            element_ids: ["tbl-1"],
            metadata: {
              chunk_profile: "structure_v1",
              element_ids: "tbl-1",
              bbox_json: "[0,0,612,316.8]",
              bbox_coordinate_mode: "xyxy",
              bbox_unit: "absolute",
              page_width: 612,
              page_height: 792,
            },
          },
        ],
        error_messages: [],
        warning_messages: [],
      },
    });
  });
  await page.route("**/api/documents/doc-1/recipes/recipe-1/text-window", async (route) => {
    const {offset = 0, limit = 8192} = route.request().postDataJSON() as {offset?: number; limit?: number};
    const text = String(extraction.raw_text ?? "");
    await fulfillDocumentInspection(route, {json: {data: {
      text: text.slice(offset, offset + limit), offset, limit, total: text.length, revision: "synthetic-original-v1",
      previous_offset: offset > 0 ? Math.max(0, offset - limit) : null,
      next_offset: offset + limit < text.length ? offset + limit : null,
    }, error_messages: [], warning_messages: []}});
  });
  await page.route("**/api/documents/doc-1/recipes/recipe-1/content**", async (route) => {
    await fulfillDocumentInspection(route, {
      status: 200,
      headers: { "content-type": "text/plain" },
      body: "# 経費申請\n| 項目 | 金額 |",
    });
  });
  await page.route("**/api/documents/doc-1/content**", async (route) => {
    await fulfillDocumentInspection(route, {
      status: 200,
      headers: { "content-type": "text/plain" },
      body: "# 経費申請\n| 項目 | 金額 |",
    });
  });
  await page.route("**/api/documents/doc-1/chunks", async (route) => {
    await fulfillDocumentInspection(route, {
      json: {
        data: overrides?.chunks ?? [
          {
            document_id: "doc-1",
            chunk_id: "doc-1:0",
            chunk_index: 0,
            text: "# 経費申請",
            page_start: 1,
            page_end: 1,
            bbox: [0, 0, 100, 20],
            section_path: "経費申請",
            content_kind: "text",
            chunk_group_id: "grp-1",
            source_parser: "local_text_structure",
            element_ids: ["el-0000"],
            metadata: { chunk_profile: "structure_v1", element_ids: "el-0000" },
          },
          {
            document_id: "doc-1",
            chunk_id: "doc-1:1",
            chunk_index: 1,
            text: "料金表の交通費は 1000 円です。",
            page_start: 2,
            page_end: 2,
            bbox: null,
            section_path: "経費申請 > 料金表",
            content_kind: "table",
            chunk_group_id: "grp-2",
            source_parser: "local_text_structure",
            element_ids: ["tbl-1"],
            metadata: {
              chunk_profile: "structure_v1",
              element_ids: "tbl-1",
              bbox_json: "[0,0,612,316.8]",
              bbox_coordinate_mode: "xyxy",
              bbox_unit: "absolute",
              page_width: 612,
              page_height: 792,
            },
          },
        ],
        error_messages: [],
        warning_messages: [],
      },
    });
  });
  await page.route("**/api/documents/doc-1/chunk-sets", async (route) => {
    await fulfillDocumentInspection(route, {
      json: {
        data: [],
        error_messages: [],
        warning_messages: [],
      },
    });
  });
  await page.route("**/api/documents/doc-1/ingestion-jobs**", async (route) => {
    await fulfillDocumentInspection(route, {
      json: {
        data: [],
        error_messages: [],
        warning_messages: [],
      },
    });
  });
  await page.route("**/api/documents/doc-1/ingestion-segments", async (route) => {
    await fulfillDocumentInspection(route, {
      json: {
        data: [],
        error_messages: [],
        warning_messages: [],
      },
    });
  });
  return state;
}

function knowledgeBase(id: string, name: string, documentCount: number) {
  return {
    id,
    name,
    description: null,
    status: "ACTIVE",
    default_search_mode: "hybrid",
    document_count: documentCount,
    indexed_document_count: documentCount,
    error_document_count: 0,
    searchable_chunk_count: documentCount * 2,
    created_at: "2026-06-14T00:00:00Z",
    updated_at: "2026-06-14T00:00:00Z",
    archived_at: null,
  };
}

function searchStreamBody(): string {
  const citation = {
    document_id: "doc-1",
    chunk_id: "doc-1:1",
    text: "料金表の交通費は 1000 円です。",
    score: 0.91,
    rerank_score: 0.96,
    file_name: "policy.txt",
    category_name: null,
    metadata: {
      page_start: 2,
      page_end: 3,
      content_kind: "table",
      section_title: "料金表",
      section_path: "経費申請 > 料金表",
      chunk_profile: "structure_v1",
      element_ids: "tbl-1",
      formula_cell_refs:
        '{"table_id":"tbl-1","cells":[{"metadata":{"formula_cell_ref":"B2"}}]}',
    },
  };
  const citations = [
    citation,
    ...Array.from({ length: 7 }, (_, index) => ({
      ...citation,
      document_id: `doc-${index + 2}`,
      chunk_id: `doc-${index + 2}:1`,
      text: `補足の根拠テキスト ${index + 2}`,
      file_name: `policy-${index + 2}.txt`,
      metadata: {},
    })),
  ];
  return [
    `event: metadata\ndata: ${JSON.stringify({
      trace_id: "trace-1",
      elapsed_ms: 12,
      guardrail_warnings: [],
      diagnostics: {
        retrieval_strategy: "hybrid",
        retrieval_strategy_adapter: "grounded",
        filter_keys: [],
        knowledge_base_count: 1,
        config_fingerprint: "fp-1",
      },
    })}\n\n`,
    `event: delta\ndata: ${JSON.stringify({ text: "料金表を確認しました。" })}\n\n`,
    `event: citations\ndata: ${JSON.stringify(citations)}\n\n`,
    `event: done\ndata: ${JSON.stringify({ trace_id: "trace-1" })}\n\n`,
  ].join("");
}

async function expectNoHorizontalOverflow(page: Page) {
  // documentElement と main の双方を検査する共通ヘルパーへ委譲(_helpers.ts)。
  await expectNoPageOverflow(page);
}

// #2091: 文書詳細の「所属先」の開いた一覧の下部（N 件選択中・表示中をすべて選択・クリア・完了）が 1 行に並ぶ。
test("文書詳細の所属先の開いた一覧の下部が 1 行に並び、画面からはみ出さない", { tag: "@responsive" }, async ({ page }) => {
  await mockDocumentDetail(page);
  await page.goto("/documents/doc-1");

  await openSearchableMultiSelect(page, "所属先");
  await expect(page.locator("[data-searchable-panel-footer]")).toContainText(/\d+ 件選択中/);
  await expectSearchablePanelFits(page);
  await expectNoHorizontalOverflow(page);
});

// #541: 所属先を 0 件にして保存を押すと、選択欄の直下に理由を出す（押せないボタンと FormStatus だけにしない）。
test("文書詳細の所属先を 0 件にすると、保存時に欄の下へ理由を出す", async ({ page }) => {
  const state = await mockDocumentDetail(page);

  await page.goto("/documents/doc-1");
  await page.getByLabel("社内規程 を選択から外す").click();
  const save = page.getByRole("region", { name: "所属ナレッジベース" }).getByRole("button", { name: "保存", exact: true });
  await expect(save).toBeEnabled();
  await save.click();

  await expect(page.locator("#document-knowledge-base-required-error")).toHaveText(
    "所属先を 1 件以上選択してください。"
  );
  await expect(searchableMultiSelectTrigger(page, "所属先")).toHaveAttribute("aria-invalid", "true");
  expect(state.lastReplacePayload).toBeNull();
  await expectNoHorizontalOverflow(page);
});

for (const { summarized, ruleSummary, staleRules } of [{ summarized: false, ruleSummary: false, staleRules: false }, { summarized: true, ruleSummary: false, staleRules: false }, { summarized: true, ruleSummary: true, staleRules: false }, { summarized: true, ruleSummary: true, staleRules: true }]) {
  test(`規則の章節は要約が ${staleRules ? "規則変更後は再生成を案内し" : ruleSummary ? "規則に対応して表示され" : summarized ? "未対応なら再生成を案内し" : "無効でも生成され"}、章節の方式だけを切り替えられる`, { tag: "@responsive" }, async ({ page }) => {
    const extraction = {
      raw_text: "1. 節 A\n合成の本文。", confidence: 1, warnings: [],
      elements: [{ kind: "text", text: "1. 節 A\n合成の本文。", order: 0, element_id: "element-a", page_number: 1, section_path: ["解析見出し A"] }],
      pages: [{ page_number: 1, element_ids: ["element-a"] }], tables: [], assets: [], parser_artifacts: {},
      navigation: [{ section_id: ruleSummary ? "rule-a" : "nav-a", title: "解析見出し A", section_path: ["解析見出し A"], depth: 1, parent_section_id: null, child_section_ids: [], element_ids: ["element-a"], page_start: 1, page_end: 1, summary: summarized ? "保存済みの合成要約 A" : null }],
    };
    await mockDocumentDetail(page, { extraction });
    let mode = "numbered";
    await page.route("**/api/documents/doc-1/sections**", async (route) => {
      const parser = mode === "parser";
      const id = parser ? "nav-a" : "rule-a";
      await fulfillDocumentInspection(route, { json: {
        data: { document_id: "doc-1", source: "extraction", rules_mode: mode, summary_rules_match: staleRules ? false : null,
          sections: [{ id, title: parser ? "解析見出し A" : "1. 節 A", level: 1, page_start: 1, page_end: 1, origin: "extraction", source_section_id: id, edited: false }],
          summaries: summarized ? { [ruleSummary ? "rule-a" : "nav-a"]: "保存済みの合成要約 A" } : {},
          extraction_section_count: 1, page_count: 1, revision: null, updated_at: null },
        error_messages: [], warning_messages: [],
      } });
    });
    const panel = await openSections(page);
    await expect(panel.getByText("1. 節 A", { exact: true })).toBeVisible();
    if (ruleSummary && !staleRules) await expect(panel.getByText("保存済みの合成要約 A", { exact: true })).toBeVisible();
    else await expect(panel.getByText("保存済みの合成要約 A", { exact: true })).toHaveCount(0);
    const mismatch = panel.getByTestId("sections-summary-mismatch");
    if (summarized && (!ruleSummary || staleRules)) {
      await expect(mismatch).toContainText("保存済みの要約 1 件は、今の章節に対応していません。");
      await expect(mismatch).toContainText("抽出から再処理");
    } else {
      await expect(mismatch).toHaveCount(0);
    }
    await expectNoPageOverflow(page);
    if (process.env.RAG_E2E_SCREENSHOT_DIR && summarized) {
      await panel.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${process.env.RAG_E2E_SCREENSHOT_DIR}/section-summary-mismatch-${test.info().project.name}.png` });
    }
    // 保存済みの抽出結果を変えずに、表示側の方式だけを解析見出しへ戻す。
    mode = "parser";
    await page.reload();
    await page.getByRole("tab", { name: "章節" }).click();
    await expect(panel.getByText("解析見出し A", { exact: true })).toBeVisible();
    if (ruleSummary) {
      await expect(mismatch).toContainText("抽出から再処理");
      await expect(panel.getByText("保存済みの合成要約 A", { exact: true })).toHaveCount(0);
    } else {
      await expect(mismatch).toHaveCount(0);
      if (summarized) await expect(panel.getByText("保存済みの合成要約 A", { exact: true })).toBeVisible();
    }
  });
}


test("長い章節ナビゲーションは長い本文の一覧の上限で止まり、続きの操作なしで全章節の要約を出し、編集も内部スクロールできる", { tag: "@responsive" }, async ({ page }) => {
  const elements = Array.from({ length: 30 }, (_, i) => ({ element_id: `long-${i}`, kind: "text", text: `合成要素 ${i + 1}`, order: i, page_number: 1 }));
  await mockDocumentDetail(page, { extraction: { raw_text: "合成の本文", elements, pages: [], tables: [], fields: [], assets: [] } });
  const extractionViews: URLSearchParams[] = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/extraction-view")) extractionViews.push(url.searchParams);
  });
  const state = await mockDocumentSections(page);
  state.sections = Array.from({ length: 80 }, (_, i) => ({
    id: `nav-long-${i}`, title: `合成の章節 ${i + 1}`, level: 1, page_start: 1, page_end: 1,
    origin: "extraction", source_section_id: `nav-long-${i}`, edited: false,
  }));
  state.summaries = Object.fromEntries(state.sections.map((section, i) => [section.id, `合成の要約 ${i + 1}`]));
  const panel = await openSections(page);
  const list = panel.getByTestId("sections-navigation-scroll");
  await expect(list).toBeVisible();
  // 長い本文の一覧の共通の上限（42rem / 26.25rem）。構造化要素と同じ標準を使う。
  const dimensions = await list.evaluate(node => ({ height: node.clientHeight, content: node.scrollHeight,
    expected: parseFloat(getComputedStyle(document.documentElement).fontSize) * (matchMedia("(min-width: 48rem)").matches ? 42 : 26.25),
    overflowY: getComputedStyle(node).overflowY, gutter: getComputedStyle(node).scrollbarGutter }));
  expect(Math.abs(dimensions.height - dimensions.expected)).toBeLessThanOrEqual(1);
  expect(dimensions.content).toBeGreaterThan(dimensions.height);
  expect(dimensions.overflowY).toBe("auto");
  expect(dimensions.gutter).toBe("stable");
  // 一覧は GET /sections の全件なので、続きの操作を出さず、26 件目以降の要約も最初から出す。
  const inspector = page.getByTestId("document-inspector-pane");
  await expect(inspector.getByRole("button", { name: "この範囲の続きを読む", exact: true })).toHaveCount(0);
  await expect(inspector).not.toContainText("この表示範囲内");
  for (const n of [1, 26, 80]) await expect(list.getByText(`合成の要約 ${n}`, { exact: true })).toBeAttached();
  await expect.poll(() => extractionViews.length).toBeGreaterThan(0);
  expect(extractionViews.filter(params => params.get("mode") === "navigation")).toHaveLength(0);
  // 右ペインは左のプレビューの高さに収まり、はみ出した分はタブの内容の中でスクロールする。
  const overflow = await page.locator("#inspector-panel-navigation").evaluate(node => node.getBoundingClientRect().bottom - node.closest('[data-testid="document-inspector-pane"]')!.getBoundingClientRect().bottom);
  expect(overflow).toBeLessThanOrEqual(1);
  await panel.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath("sections-navigation-page.png") });
  await list.focus(); await list.press("End");
  await expect.poll(() => list.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  await list.getByRole("button").last().scrollIntoViewIfNeeded();
  await expect(list.getByRole("button").last()).toBeInViewport();
  await list.screenshot({path: test.info().outputPath("sections-navigation-scroll.png")});
  await panel.getByRole("button", { name: "編集", exact: true }).click();
  const editor = panel.getByTestId("sections-editor-scroll");
  await expect.poll(() => editor.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
  await editor.getByRole("textbox").last().scrollIntoViewIfNeeded();
  await expect(editor.getByRole("textbox").last()).toBeInViewport();
  await expect(panel.getByRole("button", {name: "保存", exact: true})).toBeVisible();
  await expectNoHorizontalOverflow(page);
});


test("本文・構造化要素・Chunk はプレビューの現在ページだけに追従する", { tag: "@responsive" }, async ({ page }) => {
  const elements = [1, 2].map(n => ({element_id: `page-${n}`, kind: "text", text: `合成ページ ${n} の本文`, order: n, page_number: n}));
  const chunks = [1, 2].map(n => ({document_id: "doc-1", chunk_id: `chunk-page-${n}`, chunk_index: n, text: `合成ページ ${n} の引用`, page_start: n, page_end: n,
    bbox: null, section_path: null, content_kind: "text", chunk_group_id: null, source_parser: null, element_ids: [`page-${n}`], metadata: {}}));
  await mockDocumentDetail(page, { pdf: true, extraction: { raw_text: "全体の本文", elements,
    pages: [1, 2, 3].map(n => ({page_number: n, element_ids: [`page-${n}`]})), tables: [], fields: [], assets: []}, chunks });
  await mockDocumentSections(page);
  await page.route("**/preview-pages**", route => {
    const url = new URL(route.request().url());
    if (/preview-pages\/\d+$/.test(url.pathname)) return fulfillDocumentInspection(route, {contentType: "image/png", body: Buffer.from(PNG_PIXEL.split(",")[1], "base64")});
    return fulfillDocumentInspection(route, {json: {data: {pages: [1,2,3].map(n => ({page_number: n, width: 600, height: 800})), page_count: 3}, error_messages: [], warning_messages: []}});
  });
  await page.goto("/documents/doc-1");
  await page.getByRole("tab", { name: "本文", exact: true }).click();
  await expect(page.getByTestId("inspector-current-page")).toHaveText("表示中のページ: p.1");
  const inspector = page.getByTestId("document-inspector-pane");
  for (const [tab, one, two] of [["本文", "合成ページ 1 の本文", "合成ページ 2 の本文"], ["要素", "合成ページ 1 の本文", "合成ページ 2 の本文"], ["チャンク", "合成ページ 1 の引用", "合成ページ 2 の引用"]]) {
    await page.getByRole("tab", {name: tab, exact: tab !== "チャンク"}).click();
    await expect(inspector).toContainText(one); await expect(inspector).not.toContainText(two);
  }
  await page.getByRole("button", {name: "次のページ", exact: true}).click();
  await expect(page.getByTestId("inspector-current-page")).toHaveText("表示中のページ: p.2");
  await expect(inspector).toContainText("合成ページ 2 の引用"); await expect(inspector).not.toContainText("合成ページ 1 の引用");
  await page.getByRole("tab", {name: "本文", exact: true}).click();
  await expect(inspector).toContainText("合成ページ 2 の本文"); await expect(inspector).not.toContainText("合成ページ 1 の本文");
  await page.getByRole("tab", {name: "要素", exact: true}).click();
  await expect(inspector).toContainText("合成ページ 2 の本文"); await expect(inspector).not.toContainText("合成ページ 1 の本文");
  const extractionViews: URLSearchParams[] = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/extraction-view")) extractionViews.push(url.searchParams);
  });
  await page.getByRole("tab", {name: "章節", exact: true}).click();
  await expect(page.getByTestId("sections-navigation-scroll")).toBeVisible();
  // 章節ナビゲーションのタブでは概要を 1 回読むだけで、ページが動いても読み直さない。
  await expect.poll(() => extractionViews.map(params => params.get("mode"))).toEqual(["summary"]);
  expect(extractionViews[0].has("page")).toBe(false);
  await page.getByRole("button", {name: "次のページ", exact: true}).click();
  await expect(page.getByTestId("preview-page-status")).toHaveText("3 / 3");
  expect(extractionViews).toHaveLength(1);
  await page.getByTestId("sections-navigation-scroll").getByRole("button", {name: "第1章 総則（p.1–2）をプレビューで開く"}).click();
  await page.getByRole("tab", {name: "要素", exact: true}).click();
  await expect(page.getByTestId("inspector-current-page")).toHaveText("表示中のページ: p.1");
  await expect(inspector).toContainText("合成ページ 1 の本文");
  await page.getByRole("button", {name: "次のページ", exact: true}).click();
  await page.getByRole("button", {name: "次のページ", exact: true}).click();
  await expect(page.getByTestId("inspector-current-page")).toHaveText("表示中のページ: p.3");
  await expect(inspector).not.toContainText("合成ページ 2 の本文");
  await expectNoHorizontalOverflow(page);
  await inspector.screenshot({path: test.info().outputPath("inspector-current-page.png")});
});


test("構造化要素は共通の最大高さで内部スクロールする", { tag: "@responsive" }, async ({ page }) => {
  const elements = Array.from({ length: 40 }, (_, i) => ({element_id: `long-${i}`, kind: "text", text: `合成要素 ${i + 1}`, order: i, page_number: 1}));
  await mockDocumentDetail(page, { extraction: { raw_text: "合成の本文", elements, pages: [], tables: [], fields: [], assets: []} });
  await page.goto("/documents/doc-1");
  await page.getByRole("tab", { name: "要素", exact: true }).click();
  const list = page.getByTestId("structured-elements-scroll");
  await expect(list).toBeVisible();
  const dimensions = await list.evaluate(node => ({height: node.clientHeight, content: node.scrollHeight,
    expected: parseFloat(getComputedStyle(document.documentElement).fontSize) * (matchMedia("(min-width: 48rem)").matches ? 42 : 26.25)}));
  expect(Math.abs(dimensions.height - dimensions.expected)).toBeLessThanOrEqual(1);
  expect(dimensions.content).toBeGreaterThan(dimensions.height);
  await list.focus(); await list.press("End");
  await expect.poll(() => list.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  // 左の表示範囲の全部が届くので、続きの操作なしで 26 件目以降まで読める（#4094）。
  await expect(page.getByTestId("document-inspector-pane").getByRole("button", { name: "この範囲の続きを読む", exact: true })).toHaveCount(0);
  await expect(list.getByText("合成要素 26", {exact: true})).toBeAttached();
  await expect(list.getByText("合成要素 40", {exact: true})).toBeAttached();
  await list.getByText("合成要素 40", {exact: true}).scrollIntoViewIfNeeded();
  await expect(list.getByText("合成要素 40", {exact: true})).toBeInViewport();
  await list.screenshot({path: test.info().outputPath("structured-elements-scroll.png")});
  await expectNoPageOverflow(page);
});

test("表示範囲の全部を読むとき、長い要素と多セルの表は共通の高さの中でスクロールし横にあふれない", { tag: "@responsive" }, async ({ page }) => {
  const unbroken = "合成の改行なし本文".repeat(800);
  const elements = [
    {element_id: "long-element", kind: "text", text: `${unbroken}合成の長い要素の末尾`, order: 0, page_number: 1},
    ...Array.from({ length: 3 }, (_, i) => ({element_id: `short-${i}`, kind: "text", text: `合成の短い要素 ${i + 1}`, order: i + 1, page_number: 1})),
  ];
  const cells = Array.from({ length: 300 }, (_, i) => ({row: Math.floor(i / 6), col: i % 6, row_span: 1, col_span: 1, text: `合成セル ${i + 1}`}));
  await mockDocumentDetail(page, { extraction: { raw_text: `${unbroken}合成の本文の末尾`, elements, pages: [], fields: [], assets: [],
    tables: [{table_id: "table-many", caption: "合成の表", page_number: 1, element_id: "long-element", cells}] } });
  await page.route("**/text-window", route => fulfillDocumentInspection(route, {json: {data: {text: unbroken, offset: 0, total: unbroken.length, limit: 8192, revision: "synthetic-revision", scope_status: "exact"}, error_messages: [], warning_messages: []}}));
  await page.goto("/documents/doc-1");
  await page.getByRole("tab", { name: "本文", exact: true }).click();
  const inspector = page.getByTestId("document-inspector-pane");
  await expect(inspector).toContainText("合成の本文の末尾");
  const heightLimit = () => parseFloat(getComputedStyle(document.documentElement).fontSize) * (matchMedia("(min-width: 48rem)").matches ? 42 : 26.25);
  const limit = await page.evaluate(heightLimit);
  const previewText = page.getByTestId("preview-text");
  await expect.poll(() => previewText.evaluate(node => node.getBoundingClientRect().height)).toBeCloseTo(limit, 0);
  await previewText.scrollIntoViewIfNeeded();
  await previewText.focus();
  await previewText.press("End");
  await expect.poll(() => previewText.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  const rawText = inspector.getByTestId("document-raw-text-scroll");
  const rawSize = await rawText.evaluate(node => ({height: node.clientHeight, content: node.scrollHeight}));
  expect(Math.abs(rawSize.height - limit)).toBeLessThanOrEqual(1);
  expect(rawSize.content).toBeGreaterThan(rawSize.height);
  await rawText.scrollIntoViewIfNeeded();
  await rawText.focus();
  await rawText.press("End");
  await expect.poll(() => rawText.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  await expect.poll(() => rawText.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThanOrEqual(1);
  await expect(inspector.getByRole("button", {name: "本文をコピー", exact: true})).toBeVisible();
  await rawText.screenshot({path: test.info().outputPath("document-raw-text-scroll.png")});
  await expectNoHorizontalOverflow(page);
  await page.getByRole("tab", { name: "要素", exact: true }).click();
  for (const [testId, last] of [["structured-elements-scroll", "合成の短い要素 3"], ["extraction-table-cells-scroll", "合成セル 295"]] as const) {
    const region = inspector.getByTestId(testId);
    await region.scrollIntoViewIfNeeded();
    const box = await region.evaluate(node => ({height: node.clientHeight, content: node.scrollHeight, width: node.clientWidth, contentWidth: node.scrollWidth}));
    expect(Math.abs(box.height - limit)).toBeLessThanOrEqual(1);
    expect(box.content).toBeGreaterThan(box.height);
    expect(box.contentWidth).toBeLessThanOrEqual(box.width + 1);
    await region.focus();
    await region.press("End");
    await expect.poll(() => region.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
    await expect(region.getByText(last, {exact: true})).toBeInViewport();
    await region.screenshot({path: test.info().outputPath(`${testId}.png`)});
  }
  // 列の多い表は表の中で横に動かす。末尾のセルにもキーボードで届く。
  const lastCell = inspector.getByRole("button", { name: /合成セル 300/ });
  await lastCell.focus();
  await expect(lastCell).toBeInViewport();
  // 続きの操作が無いので、長い要素の本文を省略しない。
  const longText = inspector.getByTestId("structured-elements-scroll").getByText(/合成の長い要素の末尾/);
  await expect(longText).not.toHaveClass(/line-clamp/);
  await expect(longText).toContainText("合成の長い要素の末尾");
  await expect(inspector.getByRole("button", { name: "この範囲の続きを読む", exact: true })).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
  await expectNoPageOverflow(page);
});


test("Citation の高カード一覧は共通の大きい上限で止まり、最後までキーボードで読める", { tag: "@responsive" }, async ({ page }) => {
  const chunks = Array.from({length: 20}, (_, index) => ({
    document_id: "doc-1", chunk_id: `scroll-chunk-${index}`, chunk_index: index,
    text: `合成引用 ${index + 1}。${"引用の本文と前後の説明。".repeat(18)}`,
    content_kind: "text", page_start: 1, page_end: 1, metadata: {}, element_ids: [],
  }));
  await mockDocumentDetail(page, {chunks});
  await page.goto("/documents/doc-1");
  const inspector = page.getByTestId("document-inspector-pane");
  await expect(inspector.getByRole("tab").first()).toHaveText("章節");
  await inspector.getByRole("tab", {name: /^チャンク/}).click();
  const list = page.getByTestId("document-chunk-list");
  await expect(list).toBeVisible();
  const size = await list.evaluate(node => ({height: node.clientHeight, content: node.scrollHeight,
    expected: parseFloat(getComputedStyle(document.documentElement).fontSize) * (matchMedia("(min-width: 48rem)").matches ? 42 : 26.25)}));
  expect(Math.abs(size.height - size.expected)).toBeLessThanOrEqual(2);
  expect(size.content).toBeGreaterThan(size.height);
  await list.focus(); await list.press("End");
  await expect.poll(() => list.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  await list.getByRole("button").last().scrollIntoViewIfNeeded();
  await expect(list.getByRole("button").last()).toBeInViewport();
  await inspector.getByRole("tablist").scrollIntoViewIfNeeded();
  await page.screenshot({path: test.info().outputPath("citation-card-scroll.png")});
  await expectNoPageOverflow(page);
});

test("テキスト原本の範囲に3タブが追従し、26件目も範囲内で読める", {tag: "@responsive"}, async ({page}) => {
  await mockDocumentDetail(page);
  await mockDocumentSections(page);
  const elements = Array.from({length: 31}, (_, i) => ({element_id: `sync-${i}`, kind: "text", text: `合成同期要素 ${i + 1}`, order: i}));
  const requests: string[] = [];
  await page.route("**/recipes/recipe-1/text-window", async route => {
    const body = route.request().postDataJSON();
    const offset = Number(body.offset || 0);
    await route.fulfill({json: {data: {text: offset ? "次の合成範囲" : "最初の合成範囲", offset,
      total: 10000, limit: 8192, revision: "synthetic-source-v1", previous_offset: offset ? 0 : null, next_offset: offset ? null : 8192}}});
  });
  await page.route("**/recipes/recipe-1/extraction-view?**", async route => {
    const params = new URL(route.request().url()).searchParams;
    requests.push(params.toString());
    const later = params.get("source_offset") === "8192";
    const mode = params.get("mode");
    const rows = later ? [{element_id: "later", kind: "text", text: "別範囲の要素", order: 32}] : elements;
    const text = later ? "別範囲の本文" : "最初の範囲の本文";
    const total = mode === "text" ? text.length : rows.length;
    await route.fulfill({json: {data: {payload: {raw_text: mode === "text" ? text : "", elements: mode === "structure" ? rows : [], tables: [], pages: []},
      total, offset: 0, limit: total, complete: true, scope_status: "exact"}}});
  });
  await page.route("**/recipes/recipe-1/chunk-window?**", async route => {
    const params = new URL(route.request().url()).searchParams;
    requests.push(params.toString());
    const later = params.get("source_offset") === "8192";
    const items = later
      ? [{document_id: "doc-1", chunk_id: "sync-chunk", chunk_index: 0, text: "別範囲の引用", element_ids: [], metadata: {}}]
      : Array.from({length: 31}, (_, i) => ({document_id: "doc-1", chunk_id: `sync-chunk-${i}`, chunk_index: i, text: `最初の範囲の引用 ${i + 1}`, element_ids: [], metadata: {}}));
    await route.fulfill({json: {data: {items, total: items.length, offset: 0, limit: Math.max(items.length, 25), complete: true, scope_status: "exact"}}});
  });
  await page.goto("/documents/doc-1");
  const inspector = page.getByTestId("document-inspector-pane");
  await expect(inspector.getByRole("tab")).toHaveText(["章節", /^チャンク/, /^要約/, "要素", "本文", "エクスポート"]);
  await page.getByRole("tab", { name: "本文", exact: true }).click();
  await expect(page.getByTestId("inspector-current-range")).toContainText("開始 1");
  await expect(inspector).toContainText("最初の範囲の本文");
  await inspector.getByRole("tab", {name: "要素", exact: true}).click();
  // 範囲の全部が 1 回で届くので、続きの操作なしで 26 件目以降まで読める（#4094）。
  await expect(inspector).toContainText("合成同期要素 26");
  await expect(inspector).toContainText("合成同期要素 31");
  await expect(inspector.getByRole("button", {name: "この範囲の続きを読む", exact: true})).toHaveCount(0);
  await expect(inspector.getByRole("spinbutton")).toHaveCount(0);
  await inspector.getByRole("tab", {name: /^チャンク/}).click();
  await expect(page.getByTestId("document-chunk-list").locator("li")).toHaveCount(31);
  await expect(inspector).toContainText("最初の範囲の引用 31");
  await expect(inspector.getByRole("button", {name: "この範囲の続きを読む", exact: true})).toHaveCount(0);
  await inspector.getByRole("tab", {name: "要素", exact: true}).click();
  await expect(inspector).toContainText("合成同期要素 26");
  await page.getByRole("button", {name: "次のページ", exact: true}).click();
  await expect(page.getByTestId("inspector-current-range")).toContainText("開始 8193");
  await expect(inspector).toContainText("別範囲の要素");
  await expect(inspector).not.toContainText("合成同期要素 26");
  await inspector.getByRole("tab", {name: "本文", exact: true}).click();
  await expect(inspector).toContainText("別範囲の本文");
  await inspector.getByRole("tab", {name: /^チャンク/}).click();
  await expect(inspector).toContainText("別範囲の引用");
  expect(requests.some(q => q.includes("source_revision=synthetic-source-v1") && q.includes("source_offset=8192"))).toBe(true);
  await expectNoHorizontalOverflow(page);
  await inspector.getByRole("tablist").scrollIntoViewIfNeeded();
  await page.screenshot({path: test.info().outputPath("inspector-text-synchronized.png")});
});


// 解析が記録した原本の位置で右が左の表示範囲に追従する（#4100）。形式ごとの座標は backend のテストで確かめる。
const SOURCE_MAP_FORMATS = [
  {format: "txt", first: "合成の段落 1", later: "合成の段落 900", laterChunk: "合成の段落の Chunk 900"},
  {format: "md", first: "合成の節 1", later: "合成の節 300", laterChunk: "合成の節の Chunk 300"},
  {format: "html", first: "合成の要素 1", later: "合成の要素 800", laterChunk: "合成の要素の Chunk 800"},
  {format: "csv", first: "| 列1 | 列2 |\n| 0001 | 合成の値 1 |", later: "| 列1 | 列2 |\n| 0900 | 合成の値 900 |", laterChunk: "| 0900 | 合成の値 900 |"},
  {format: "tsv", first: "| 列1 | 列2 |\n| 1 | 合成の値 1 |", later: "| 列1 | 列2 |\n| 900 | 合成の値 900 |", laterChunk: "| 900 | 合成の値 900 |"},
  {format: "jsonl", first: "合成の行 line=1", later: "合成の行 line=700", laterChunk: "合成の行の Chunk line=700"},
  {format: "json", first: "合成の値 /a/0", later: "合成の値 /a/300", laterChunk: "合成の値の Chunk /a/300"},
  {format: "xml", first: "合成のタグの本文 1", later: "合成のタグの本文 600", laterChunk: "合成のタグの Chunk 600"},
  {format: "XML ツリー JSON", first: "合成の条 1", later: "合成の条 40", laterChunk: "合成の条の Chunk 40"},
  {format: "構造化レコード JSONL", first: "合成の記録 row-000001", later: "合成の記録 row-000300", laterChunk: "合成の記録の Chunk row-000300"},
] as const;

for (const {format, first, later, laterChunk} of SOURCE_MAP_FORMATS) {
  test(`長い ${format} の原本で右の 3 タブが左の表示範囲に追従する`, {tag: "@responsive"}, async ({page}) => {
    await mockDocumentDetail(page);
    await mockDocumentSections(page);
    await page.route("**/recipes/recipe-1/text-window", async route => {
      const offset = Number(route.request().postDataJSON().offset || 0);
      await route.fulfill({json: {data: {text: offset ? "後の範囲の原本" : "最初の範囲の原本", offset,
        total: 20000, limit: 8192, revision: "synthetic-source-v2", previous_offset: offset ? 0 : null, next_offset: offset ? null : 8192}}});
    });
    await page.route("**/recipes/recipe-1/extraction-view?**", async route => {
      const params = new URL(route.request().url()).searchParams;
      const text = params.get("source_offset") === "8192" ? later : first;
      const mode = params.get("mode");
      const rows = [{element_id: "source-map-element", kind: "text", text, order: 0}];
      await route.fulfill({json: {data: {payload: {raw_text: mode === "text" ? text : "", elements: mode === "structure" ? rows : [], tables: [], pages: []},
        total: mode === "text" ? text.length : 1, offset: 0, limit: mode === "text" ? text.length : 1, complete: true, scope_status: "exact"}}});
    });
    await page.route("**/recipes/recipe-1/chunk-window?**", async route => {
      const laterRange = new URL(route.request().url()).searchParams.get("source_offset") === "8192";
      const text = laterRange ? laterChunk : "最初の範囲の Chunk";
      const items = [{document_id: "doc-1", chunk_id: "source-map-chunk", chunk_index: 0, text, element_ids: [], metadata: {}}];
      await route.fulfill({json: {data: {items, total: items.length, document_total: 2, offset: 0, limit: 25, complete: true, scope_status: "exact"}}});
    });
    await page.goto("/documents/doc-1");
    await page.getByRole("tab", { name: "本文", exact: true }).click();
    const inspector = page.getByTestId("document-inspector-pane");
    await expect(page.getByTestId("inspector-current-range")).toContainText("開始 1");
    await expect(inspector).toContainText(first.split("\n").at(-1)!);
    await page.getByRole("button", {name: "次のページ", exact: true}).click();
    await expect(page.getByTestId("inspector-current-range")).toContainText("開始 8193");
    await expect(inspector).toContainText(later.split("\n").at(-1)!);
    await expect(inspector).not.toContainText(first.split("\n").at(-1)!);
    await inspector.getByRole("tab", {name: "要素", exact: true}).click();
    await expect(inspector).toContainText(later.split("\n").at(-1)!);
    await inspector.getByRole("tab", {name: /^チャンク/}).click();
    await expect(inspector).toContainText(laterChunk);
    await expect(inspector).not.toContainText("位置情報が記録されていないため");
    await expectNoHorizontalOverflow(page);
    await page.screenshot({path: test.info().outputPath(`inspector-source-map-${SOURCE_MAP_FORMATS.findIndex(row => row.format === format)}.png`)});
  });
}

test("原本の版が違うときは版の違いを案内し、同期の結果を出さない", {tag: "@responsive"}, async ({page}) => {
  await mockDocumentDetail(page);
  await page.route("**/recipes/recipe-1/text-window", route => route.fulfill({json: {data: {text: "今の原本", offset: 0, total: 20000, limit: 8192, revision: "changed-v2", next_offset: 8192, previous_offset: null}}}));
  await page.route("**/recipes/recipe-1/extraction-view?**", route => route.fulfill({json: {data: {payload: {raw_text: "", elements: [], tables: [], pages: []}, offset: 0, total: 0, limit: 8192, complete: true, scope_status: "version_mismatch"}}}));
  await page.goto("/documents/doc-1");
  await page.getByRole("tab", { name: "本文", exact: true }).click();
  const inspector = page.getByTestId("document-inspector-pane");
  await expect(inspector).toContainText("原本の版が違うため");
  await expect(inspector).not.toContainText("位置情報が記録されていないため");
  await expect(inspector).not.toContainText("本文テキストはまだありません");
  await page.getByTestId("document-inspector-pane").screenshot({path: test.info().outputPath("inspector-version-mismatch.png")});
  await expectNoHorizontalOverflow(page);
});


test("位置対応のない旧記録は推測して同期せず理由を示す", {tag: "@responsive"}, async ({page}) => {
  await mockDocumentDetail(page);
  await page.route("**/recipes/recipe-1/text-window", route => route.fulfill({json: {data: {text: "旧原本", offset: 0, total: 3, limit: 8192, revision: "legacy-v1"}}}));
  await page.route("**/recipes/recipe-1/extraction-view?**", route => route.fulfill({json: {data: {payload: {raw_text: "", elements: [], tables: [], pages: []}, offset: 0, total: 0, limit: 8192, scope_status: "unrecorded"}}}));
  await page.goto("/documents/doc-1");
  await page.getByRole("tab", { name: "本文", exact: true }).click();
  await expect(page.getByTestId("document-inspector-pane")).toContainText("位置情報が記録されていないため");
  await expect(page.getByTestId("document-inspector-pane")).not.toContainText("本文テキストはまだありません");
  // 案内の Banner と下の部品のあいだに共通の間隔（まとまりどうしの block = 1rem）を入れる。
  const gap = await page.locator("#inspector-panel-text").evaluate(node => ({
    banner: node.previousElementSibling?.textContent ?? "",
    gap: node.getBoundingClientRect().top - node.previousElementSibling!.getBoundingClientRect().bottom,
    expected: parseFloat(getComputedStyle(document.documentElement).fontSize),
  }));
  expect(gap.banner).toContain("位置情報が記録されていないため");
  expect(Math.abs(gap.gap - gap.expected)).toBeLessThanOrEqual(1);
  await page.getByTestId("document-inspector-pane").screenshot({path: test.info().outputPath("inspector-unmapped-banner.png")});
  await expectNoHorizontalOverflow(page);
});


test("構造化要素の画像はレシピと表示抽出版のcropを開く", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const extraction = { raw_text: "合成の図", elements: [{ kind: "figure", element_id: "synthetic-image", order: 0,
    text: "合成の図", page_number: 1, bbox: [0, 0, 200, 100],
    metadata: { page_width: 200, page_height: 100, vision_status: "generated" } }], pages: [], tables: [], assets: [],
    parser_artifacts: { layout_records: { records: [{ id: "synthetic-image", raw: { vision_description: { main_topic: "合成の図" } } }] } } };
  await mockDocumentDetail(page, { extraction });
  const requests: URL[] = [];
  await page.route("**/api/documents/doc-1/recipes/recipe-1/crop?**", async route => {
    requests.push(new URL(route.request().url()));
    await route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAMgAAABkCAIAAABM5OhcAAABGklEQVR4nO3SwQ3AIBDAsIP9d26XIEJC9gR5ZM18A6ft2wG8yVgkjEXCWCSMRcJYJIxFwlgkjEXCWCSMRcJYJIxFwlgkjEXCWCSMRcJYJIxFwlgkjEXCWCSMRcJYJIxFwlgkjEXCWCSMRcJYJIxFwlgkjEXCWCSMRcJYJIxFwlgkjEXCWCSMRcJYJIxFwlgkjEXCWCSMRcJYJIxFwlgkjEXCWCSMRcJYJIxFwlgkjEXCWCSMRcJYJIxFwlgkjEXCWCSMRcJYJIxFwlgkjEXCWCSMRcJYJIxFwlgkjEXCWCSMRcJYJIxFwlgkjEXCWCSMRcJYJIxFwlgkjEXCWCSMRcJYJIxFwlgkjEXCWCSMRcJYJIxFwlgkjEXiB4itAceVcClUAAAAAElFTkSuQmCC", "base64") });
  });
  await page.goto("/documents/doc-1");
  await page.getByRole("tab", { name: "要素", exact: true }).click();
  const pane = page.getByTestId("document-inspector-pane");
  await pane.getByText("画像の読み取り内容", { exact: true }).click();
  const image = pane.getByRole("img", { name: "解析に使ったファイルから切り出した図・表の画像" });
  await image.scrollIntoViewIfNeeded();
  await expect(image).toBeVisible();
  await expect(image).toHaveJSProperty("naturalWidth", 200);
  await expect(image).toHaveAttribute("src", /\/recipes\/recipe-1\/crop\?revision=er-recipe-1-r1&/u);
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.every(url => url.searchParams.get("revision") === "er-recipe-1-r1")).toBe(true);
  for (const theme of ["light", "dark"]) {
    await page.evaluate(value => document.documentElement.classList.toggle("dark", value === "dark"), theme);
    await image.scrollIntoViewIfNeeded();
    await expectNoHorizontalOverflow(page);
    await pane.screenshot({ path: testInfo.outputPath(`recipe-crop-${theme}.png`) });
  }
});
