import { mockFeaturePrompts, verifyFeaturePrompt } from "./_feature-prompt-helpers";
import { expect, test, type Page } from "./fixtures/test";
import { expectEditConflict, refetchInBackground, refusedAsStale, reloadAfterEditConflict, editVersion, expectNoPageOverflow, mockLocalAuth, openSidebarNav } from "./_helpers";
import { findClippedPlaceholders } from "../../../platform/packages/ui/e2e/layout-checks";

test.beforeEach(async ({ page }) => {
  await mockLocalAuth(page);
  await mockParserServiceStatuses(page);
  await mockExternalParserStatuses(page);
});

for (const viewport of [
  { name: "desktop", width: 1280, height: 760 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`準備中（ロードマップ）の解析エンジンは灰色で選べない (${viewport.name})`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const serviceRequests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/parser-adapters/dots_ocr/status")) {
        serviceRequests.push(request.url());
      }
    });
    await mockParserAdapters(page);

    await page.goto("/settings/parser-adapters");

    const dots = page.getByRole("radio", { name: "Dots.OCR", exact: true });
    const dotsCard = page.locator('label[for="settings-parser-backend-dots_ocr"]');
    await expect(dots).toBeDisabled();
    await expect(dots).toHaveAttribute("data-availability", "roadmap");
    await expect(dots).toHaveAccessibleDescription(/準備中（ロードマップ）のため、まだ選べません。/);
    await expect(dotsCard.locator("[data-roadmap-badge]")).toHaveText("準備中（ロードマップ）");
    await expect(dotsCard.getByRole("button", { name: "設定" })).toHaveCount(0);
    // 理由は説明の先頭の文で読み上げる（aria-describedby。#5343）。
    await expect(dotsCard).toContainText("準備中（ロードマップ）のため、まだ選べません。");
    // 押しても選ばれず、保存できる変更にならない。
    await dotsCard.click({ force: true });
    await expect(dots).not.toBeChecked();
    await expect(page.getByRole("radio", { name: "Docling", exact: true })).toBeChecked();
    expect(serviceRequests).toEqual([]);
    await expectNoHorizontalOverflow(page);
    await dotsCard.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath(`parser-roadmap-${viewport.name}.png`),
      fullPage: true,
    });
  });
}

for (const viewport of [
  { name: "desktop", width: 1280, height: 760, collapseSidebar: false },
  { name: "mobile", width: 375, height: 812, collapseSidebar: true },
]) {
  test(`文書解析設定は稼働状況を表示する (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    if (viewport.collapseSidebar) {
      await page.addInitScript(() => {
        window.localStorage.setItem(
          "production-ready-suite.ui",
          JSON.stringify({ state: { sidebarCollapsed: true }, version: 0 })
        );
      });
    }
    await mockParserAdapters(page);

    await page.goto("/settings/parser-adapters");

    await expect(page.getByRole("heading", { name: "文書解析", exact: true, level: 1 })).toBeVisible();
    await expect(page.getByRole("radio", { name: /^Local/ })).toHaveCount(0);
    // 読み上げの名前はエンジン名だけ。バッジ（CPU・稼働の状態）と説明は説明として結ぶ（#5343）。
    const docling = page.getByRole("radio", { name: "Docling", exact: true });
    const unstructured = page.getByRole("radio", { name: "Unstructured", exact: true });
    await expect(docling).toHaveAccessibleDescription(/CPU.*稼働中/);
    await expect(unstructured).toHaveAccessibleDescription(/CPU.*縮退/);
    // 既定の解析エンジンは Docling(#286)。Unstructured は明示選択したときだけ使う。
    await expect(docling).toHaveAccessibleDescription(/既定の解析エンジン/);
    await expect(page.getByRole("radiogroup").getByText(/既定の解析エンジン/)).toHaveCount(1);
    await expect(unstructured).toHaveAccessibleDescription(/選んだ場合だけ使用/);
    // 対応形式の拡張子に .rst / .org を出し、読まない形式（.heic / .epub など）は出さない（#3351）。
    const unstructuredCard = page.locator('label[for="settings-parser-backend-unstructured"]');
    await expect(unstructuredCard).toContainText(".org");
    await expect(unstructuredCard).toContainText(".rst");
    await expect(unstructuredCard).not.toContainText(".heic");
    await expect(unstructuredCard).not.toContainText(".epub");
    await page.screenshot({
      path: test.info().outputPath(`parser-settings-${viewport.name}.png`),
      fullPage: true,
    });
    await expect(page.getByRole("radio", { name: "Dots.OCR", exact: true })).toHaveAccessibleDescription(/準備中（ロードマップ）/);
    // Marker / Unlimited-OCR / GLM-OCR は #270 で削除した。選択肢に出さない。
    await expect(page.getByRole("radio", { name: /Marker|Unlimited-OCR|GLM-OCR/ })).toHaveCount(0);
    // OCI Generative AI (Vision) は削除した（#2042）。
    await expect(page.getByRole("radio", { name: /OCI Generative AI/ })).toHaveCount(0);
    // XML ツリー JSON は Docling・Unstructured と同じ形のカード（CPU・説明・対応形式・稼働の状態。#2042）。
    const xmlTreeJson = page.getByRole("radio", { name: "XML ツリー JSON", exact: true });
    await expect(xmlTreeJson).toHaveAccessibleDescription(/CPU.*稼働中/);
    const xmlTreeJsonCard = page.locator('label[for="settings-parser-backend-xml_tree_json"]');
    await expect(xmlTreeJsonCard).toContainText("要素の階層のまま解析");
    await expect(xmlTreeJsonCard).toContainText("対応形式: JSON");
    await expect(xmlTreeJsonCard).toContainText(".json");
    // 構造化レコード JSONL も同じ形のカード（Unstructured の後・XML ツリー JSON の前。#2457）。
    await expect(
      page.getByRole("radio", { name: "構造化レコード JSONL", exact: true })
    ).toHaveAccessibleDescription(/CPU.*稼働中/);
    const structuredRecordsCard = page.locator(
      'label[for="settings-parser-backend-structured_records_jsonl"]'
    );
    await expect(structuredRecordsCard).toContainText("記録の単位で解析");
    await expect(structuredRecordsCard).toContainText("一般の JSONL は対象外");
    // 構造化レコードの JSONL を作るファイル準備は 3 つとも挙げる（#2480）。
    await expect(structuredRecordsCard).toContainText("CSV・Excel・Word→JSONL");
    await expect(structuredRecordsCard).toContainText("対応形式: JSONL");
    // 「形式で自動に回す解析エンジン」の節とスイッチは無い。
    await expect(page.getByText("形式で自動に回す解析エンジン")).toHaveCount(0);
    await expect(page.getByRole("switch", { name: "XML ツリー JSON" })).toHaveCount(0);
    // エンジン名は本物のラジオのラベル（カード）の文字（#469）。
    const engineNames = (
      await page
        .getByRole("radio")
        .evaluateAll((elements) =>
          elements.map((element) => (element as HTMLInputElement).labels?.[0]?.textContent ?? "")
        )
    ).map((text) => text.replace(/\s+/g, " ").trim());
    // 並びは PARSER_BACKEND_ORDER（#3359。利用者の判断）。CPU は Docling → Unstructured →
    // 構造化レコード JSONL → XML ツリー JSON（#2457）、続いて Dots.OCR。処理レシピの選択肢も同じ順。
    // OCI Document Understanding は削除した（#6263）。
    expect(engineNames).toHaveLength(5);
    expect(engineNames[0]).toContain("Docling");
    expect(engineNames[1]).toContain("Unstructured");
    expect(engineNames[2]).toContain("構造化レコード JSONL");
    expect(engineNames[3]).toContain("XML ツリー JSON");
    expect(engineNames[4]).toContain("Dots.OCR");
    expect(engineNames.join(" ")).not.toContain("OCI Document Understanding");
    // 列の数は置き場所の幅で決まる（共有の RadioOptionGroup。#5343）。desktop は複数の列に行の順（左から右、
    // 上から下）で並び、375px は 1 列で同じ順。
    const cardBoxes = await page
      .locator('label[for^="settings-parser-backend-"]')
      .evaluateAll((elements) =>
        elements.map((element) => {
          const box = element.getBoundingClientRect();
          return { x: Math.round(box.left), y: Math.round(box.top) };
        })
      );
    expect(cardBoxes).toHaveLength(5);
    if (viewport.name === "desktop") {
      expect(cardBoxes[1].y).toBe(cardBoxes[0].y);
      expect(cardBoxes[1].x).toBeGreaterThan(cardBoxes[0].x);
      for (let index = 1; index < cardBoxes.length; index += 1) {
        const sameRow = cardBoxes[index].y === cardBoxes[index - 1].y;
        if (sameRow) expect(cardBoxes[index].x).toBeGreaterThan(cardBoxes[index - 1].x);
        else {
          expect(cardBoxes[index].y).toBeGreaterThan(cardBoxes[index - 1].y);
          expect(cardBoxes[index].x).toBe(cardBoxes[0].x);
        }
      }
    } else {
      for (let index = 1; index < cardBoxes.length; index += 1) {
        expect(cardBoxes[index].x).toBe(cardBoxes[0].x);
        expect(cardBoxes[index].y).toBeGreaterThan(cardBoxes[index - 1].y);
      }
    }
    // 準備中のエンジンには接続設定の入口を表示しない。
    await expect(page.getByText("外部 GPU 解析エンジンの接続")).toHaveCount(0);
    await expect(page.getByLabel("Endpoint")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /の設定$/ })).toHaveCount(0);
    await expect(page.getByText("運用診断", { exact: true })).toHaveCount(0);
    await expect(page.getByText("解析方式の稼働状況")).toHaveCount(0);
    // 選んだカードと同じ内容の箱（使用エンジン・実行順・設定元）は出さない（#7523）。
    for (const label of ["実行順", "設定元"]) await expect(page.getByText(label, { exact: true })).toHaveCount(0);
    await expect(page.getByText("未導入", { exact: true })).toHaveCount(0);
    await expect(page.getByText("パッケージ未導入", { exact: true })).toHaveCount(0);
    // 準備中（ロードマップ。#3374）の Dots.OCR は灰色のカードで選べず、未設定の印も出さない。
    const roadmapRadio = page.getByRole("radio", { name: "Dots.OCR", exact: true });
    await expect(roadmapRadio).toBeVisible();
    await expect(roadmapRadio).toBeDisabled();
    await expect(page.getByText("未設定", { exact: true })).toHaveCount(0);

    // 375px ではナビがドロワー（#367）。開いて現在地を確かめる。
    const navLink = (await openSidebarNav(page)).getByRole("link", { name: "文書解析" });
    await expect(navLink).toHaveAttribute("aria-current", "page");
    await navLink.focus();
    await expect(navLink).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/settings\/parser-adapters$/);
    await expectNoHorizontalOverflow(page);
  });
}

const SCREENSHOT_DIR = process.env.RAG_E2E_SCREENSHOT_DIR;

async function useTheme(page: Page, scheme: "light" | "dark") {
  await page.addInitScript((theme) => {
    window.localStorage.setItem(
      "production-ready-suite.ui",
      JSON.stringify({ state: { theme }, version: 0 })
    );
  }, scheme);
}

async function expectTheme(page: Page, scheme: "light" | "dark") {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.classList.contains("dark")))
    .toBe(scheme === "dark");
}

/** 文書解析の GET / PATCH。PATCH の payload を記録し、保存後の値を返す。 */
async function mockParserAdaptersWithPostParse(
  page: Page,
  initial: { vision_enabled: boolean; field_extraction_enabled: boolean; navigation_summary_enabled: boolean }
) {
  const patches: Record<string, unknown>[] = [];
  let current = { vision_image_purpose: "record", heading_level_inference_enabled: false, navigation_summary_max_nodes: 37, ...initial };
  const envelope = () =>
    parserAdapterEnvelope({
      ...current,
      adapter_backend: "docling",
      effective_order: ["docling"],
      config_source: "runtime",
      adapters: [
        { ...disabledAdapter("docling"), enabled: true, selected: true, installed: true, status: "active" },
        disabledAdapter("unstructured"),
        disabledAdapter("dots_ocr"),
      ],
    });
  await page.route("**/api/settings/parser-adapters", async (route) => {
    if (route.request().method() === "PATCH") {
      const payload = route.request().postDataJSON() as Record<string, unknown>;
      patches.push(payload);
      current = { ...current, ...payload } as typeof current;
    }
    await route.fulfill({ json: envelope() });
  });
  return patches;
}

async function mockExtractionFields(
  page: Page,
  initial: { name: string; description: string; value_type: string }[] = []
) {
  const patches: unknown[] = [];
  let fields = initial;
  await page.route("**/api/settings/extraction-fields", async (route) => {
    if (route.request().method() === "PATCH") {
      if (await refusedAsStale(route, fields)) return;
      const payload = route.request().postDataJSON() as { fields: typeof fields };
      patches.push(payload);
      fields = payload.fields;
    }
    await route.fulfill({
      json: { data: { etag: editVersion(fields), fields, uses_standard: false, standard_fields: [] }, error_messages: [], warning_messages: [] },
    });
  });
  return patches;
}

/** 標準の項目（backend の STANDARD_FIELD_DEFINITIONS。説明は画面の確認に要らないので短くする）。 */
const STANDARD_FIELDS = [
  { name: "文書の種類", description: "文書の種類を短い名詞で答える。", value_type: "string" },
  { name: "文書タイトル", description: "文書の正式な題名。", value_type: "string" },
  { name: "発行日・作成日", description: "文書が発行・作成された日付。", value_type: "date" },
  { name: "発行元・作成部署", description: "文書を発行・作成した組織名。", value_type: "string" },
];

/** 全体の既定を保存していない環境（標準の項目。#556）。PATCH で保存、DELETE で標準に戻す。 */
async function mockStandardExtractionFields(page: Page) {
  const calls: string[] = [];
  let fields = STANDARD_FIELDS;
  let usesStandard = true;
  await page.route("**/api/settings/extraction-fields", async (route) => {
    const method = route.request().method();
    if (method !== "GET" && (await refusedAsStale(route, usesStandard ? null : fields))) return;
    if (method === "PATCH") {
      calls.push("PATCH");
      fields = (route.request().postDataJSON() as { fields: typeof fields }).fields;
      usesStandard = false;
    } else if (method === "DELETE") {
      calls.push("DELETE");
      fields = STANDARD_FIELDS;
      usesStandard = true;
    }
    await route.fulfill({
      json: {
        data: { etag: editVersion(usesStandard ? null : fields), fields, uses_standard: usesStandard, standard_fields: STANDARD_FIELDS },
        error_messages: [],
        warning_messages: [],
      },
    });
  });
  return calls;
}

for (const scheme of ["light", "dark"] as const) {
  test(`解析後の処理は Vision・見出しの階層・項目抽出・章節木を処理順に並べ、全体の既定を保存する (${scheme})`, async ({
    page,
  }, testInfo) => {
    // #528: Vision は解析エンジンに関係なく使えるので、全体の既定の入口をこの画面に置く。
    await useTheme(page, scheme);
    const patches = await mockParserAdaptersWithPostParse(page, {
      vision_enabled: false,
      field_extraction_enabled: false,
      navigation_summary_enabled: false,
    });
    await mockExtractionFields(page);

    await page.goto("/settings/parser-adapters");
    await expectTheme(page, scheme);

    const card = page.getByRole("heading", { name: "解析後の処理", exact: true }).locator("xpath=ancestor::*[.//ol][1]");
    await expect(card.getByRole("heading", { level: 3 })).toHaveText([
      "1. 図・画像を AI で読み取る",
      "2. 見出しの階層の推定（AI）",
      "3. メタデータ/項目抽出",
      "4. 章節の抽出規則",
      "5. 章節の要約",
      "6. 文書の要約",
      "7. Wiki の構築",
    ]);
    await expect(card).toContainText("しおりや番号から階層を決められない見出しの深さを");
    await expect(card).toContainText("見出しの文字列だけを OCI Enterprise AI に送って推定します。");
    await expect(card).not.toContainText("PDF のしおりも見出しの番号も無い");
    // 見出しの階層の推定は既定で無効（#2277）。
    await expect(page.getByRole("switch", { name: "見出しの階層の推定（AI）" })).toHaveAttribute(
      "aria-checked",
      "false"
    );
    await expect(card).toContainText("画像対応モデルで説明し、検索できる本文にします");
    await expect(card).toContainText("既定の画像対応モデル");
    await expect(card.getByRole("link", { name: "モデル設定を開く" })).toHaveAttribute("href", "/settings/model");

    const vision = page.getByRole("switch", { name: "図・画像を AI で読み取る" });
    const fieldExtraction = page.getByRole("switch", { name: "メタデータ/項目抽出" });
    await expect(card).toContainText("本文から、定義した項目を OCI Enterprise AI で抽出し");
    await expect(card).toContainText("長い本文は分けて送り、呼び出しが増えます");
    await expect(card).not.toContainText("有効にすると、文書ごとにモデルの呼び出しが 1 回増えます。");
    const navigation = page.getByRole("switch", { name: "章節の要約" });
    await expect(vision).toHaveAttribute("aria-checked", "false");
    await vision.click();
    await fieldExtraction.click();
    await expect(vision).toHaveAttribute("aria-checked", "true");
    // 項目の定義を 0 件で保存した環境で有効にすると、何も抽出しないことを知らせる（#556）。
    await expect(card.getByText(/項目の定義が 0 件のため/)).toBeVisible();
    await expect(card.getByText("未保存の変更があります。")).toBeVisible();

    if (SCREENSHOT_DIR) {
      await card.screenshot({ path: `${SCREENSHOT_DIR}/parser-post-parse-${testInfo.project.name}-${scheme}.png` });
    }

    await card.getByRole("button", { name: "解析後の処理を保存" }).click();
    await expect(page.getByText("解析後の処理を保存しました。")).toBeVisible();
    // 解析エンジンの設定は送らない（「解析後の処理」だけを保存する）。
    expect(patches).toEqual([
      {
        vision_enabled: true,
        vision_image_purpose: "record",
        heading_level_inference_enabled: false,
        field_extraction_enabled: true,
        navigation_summary_enabled: false,
        // 文書の要約は保存値の無い応答で有効（既定。#4793）。
        document_summary_enabled: true,
        vision_concurrency: 4,
      },
    ]);
    await expect(navigation).toHaveAttribute("aria-checked", "false");
    // 解析エンジンの側は未保存にならない。
    await expect(page.getByText("未保存の変更があります。")).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
  });
}

test("図・表の説明を同時に呼ぶ数を検証して保存する（#2002）", async ({ page }) => {
  const patches = await mockParserAdaptersWithPostParse(page, {
    vision_enabled: true,
    field_extraction_enabled: false,
    navigation_summary_enabled: false,
  });
  await mockExtractionFields(page);

  await page.goto("/settings/parser-adapters");

  const card = page.getByRole("heading", { name: "解析後の処理", exact: true }).locator("xpath=ancestor::*[.//ol][1]");
  const concurrency = card.getByLabel("図・表の読み取りの最大同時実行数");
  await expect(concurrency).toHaveValue("4");
  await expect(card).toContainText("API の制限（429）を受けやすくなります");

  // 範囲の外は保存せず、欄の直下に理由を出してその欄へ移る。
  await concurrency.fill("0");
  await card.getByRole("button", { name: "解析後の処理を保存" }).click();
  await expect(card.getByText("1 から 16 までの整数を入力してください。")).toBeVisible();
  await expect(concurrency).toBeFocused();
  expect(patches).toEqual([]);

  await concurrency.fill("6");
  await card.getByRole("button", { name: "解析後の処理を保存" }).click();
  await expect(page.getByText("解析後の処理を保存しました。")).toBeVisible();
  expect(patches).toEqual([
    {
      vision_enabled: true,
      vision_image_purpose: "record",
      heading_level_inference_enabled: false,
      field_extraction_enabled: false,
      navigation_summary_enabled: false,
      document_summary_enabled: true,
      vision_concurrency: 6,
    },
  ]);
  await expect(concurrency).toHaveValue("6");
  await expect(card.getByText("未保存の変更があります。")).toHaveCount(0);
});

test("項目抽出の項目の定義を追加・検証・保存できる", { tag: "@responsive" }, async ({ page }) => {
  await mockParserAdaptersWithPostParse(page, {
    vision_enabled: false,
    field_extraction_enabled: true,
    navigation_summary_enabled: false,
  });
  const patches = await mockExtractionFields(page, [
    { name: "請求書番号", description: "請求書の番号", value_type: "string" },
  ]);

  await page.goto("/settings/parser-adapters");

  const definitions = page.getByText("抽出する項目の定義", { exact: true });
  await expect(page.getByText("1 件", { exact: true })).toBeVisible();
  await definitions.click();
  const editor = page.getByTestId("extraction-fields-editor");
  await expect(editor.getByLabel("項目名")).toHaveValue("請求書番号");
  await expect(editor.getByLabel("説明", { exact: true })).toHaveJSProperty("tagName", "TEXTAREA");
  await expect(editor.getByLabel("説明", { exact: true })).toHaveAttribute("rows", "3");
  const layout = await editor.evaluate(node => {
    const row = node.querySelector("ol > li")!;
    const description = node.querySelector<HTMLTextAreaElement>('textarea[id$="-description"]')!;
    return { container: node.clientWidth, row: row.getBoundingClientRect().width, description: description.getBoundingClientRect().width,
      name: node.querySelector('input[id$="-name"]')!.getBoundingClientRect().width };
  });
  expect(Math.abs(layout.row - layout.container)).toBeLessThanOrEqual(1);
  if (page.viewportSize()!.width >= 1440) expect(layout.description).toBeGreaterThan(layout.name);
  await expectNoPageOverflow(page);
  await editor.screenshot({ path: test.info().outputPath("extraction-fields-full-width.png") });


  await editor.getByRole("button", { name: "項目を追加" }).click();
  await expect(editor.getByLabel("項目名").nth(1)).toBeFocused();
  // 項目名が空のまま保存すると、その行で止める。
  await editor.getByRole("button", { name: "項目の定義を保存" }).click();
  await expect(editor.getByText("項目名を入力してください。")).toBeVisible();
  await expect(editor.getByLabel("項目名").nth(1)).toBeFocused();
  // 大文字小文字の違いだけの重複も止める。
  await editor.getByLabel("項目名").nth(1).fill("請求書番号");
  await editor.getByRole("button", { name: "項目の定義を保存" }).click();
  await expect(editor.getByText("同じ項目名がほかの行にあります。")).toBeVisible();
  expect(patches).toEqual([]);

  await editor.getByLabel("項目名").nth(1).fill(" 合計金額 ");
  await editor.getByLabel("説明", { exact: true }).nth(1).fill("税込の合計");
  await editor.getByRole("combobox", { name: "値の型" }).nth(1).click();
  await page.getByRole("option", { name: "数値" }).click();
  await editor.getByRole("button", { name: "項目の定義を保存" }).click();
  await expect(editor.getByText("項目の定義を保存しました。")).toBeVisible();
  expect(patches).toEqual([
    {
      fields: [
        { name: "請求書番号", description: "請求書の番号", value_type: "string" },
        { name: "合計金額", description: "税込の合計", value_type: "number" },
      ],
    },
  ]);
  await expect(page.getByText("2 件", { exact: true })).toBeVisible();
  if (SCREENSHOT_DIR) {
    await editor.screenshot({ path: `${SCREENSHOT_DIR}/extraction-fields-${test.info().project.name}.png` });
  }

  // 行を削除すると未保存になり、破棄で保存値に戻る。
  await editor.getByRole("button", { name: "項目 2 を削除" }).click();
  await expect(editor.getByLabel("項目名")).toHaveCount(1);
  await editor.getByRole("button", { name: "変更を破棄" }).click();
  await expect(editor.getByLabel("項目名")).toHaveCount(2);
  await expectNoHorizontalOverflow(page);
});

test("抽出する項目の定義は、標準に戻す保存も、ほかの人が先に保存していたら知らせる", { tag: "@responsive" }, async ({ page }) => {
  await mockParserAdaptersWithPostParse(page, {
    vision_enabled: false,
    field_extraction_enabled: true,
    navigation_summary_enabled: false,
  });
  const calls = await mockStandardExtractionFields(page);
  await page.goto("/settings/parser-adapters");
  await page.locator("#post-parse-field-extraction").getByText("抽出する項目の定義", { exact: true }).click();
  const editor = page.getByTestId("extraction-fields-editor");
  const names = editor.getByLabel("項目名");
  const save = editor.getByRole("button", { name: "項目の定義を保存" });
  await editor.getByRole("button", { name: "項目 4 を削除" }).click();
  await save.click();
  await expect(editor.getByText("項目の定義を保存しました。")).toBeVisible();

  // 標準に戻して保存する前に、ほかの人が項目を変えた。黙って消さない。
  await editor.getByRole("button", { name: "標準の項目に戻す" }).click();
  await page.evaluate(async () => {
    const url = "/api/settings/extraction-fields";
    const { data } = await (await fetch(url)).json();
    await fetch(url, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "If-Match": `"${data.etag}"` },
      body: JSON.stringify({ fields: data.fields.slice(0, 1) }),
    });
  });
  await refetchInBackground(page);
  await expect(names).toHaveCount(4);
  await save.click();
  await reloadAfterEditConflict(page, "extraction-fields-editor-save-error");
  await expect(names).toHaveCount(1);
  expect(calls).toEqual(["PATCH", "PATCH"]);
  await editor.getByRole("button", { name: "標準の項目に戻す" }).click();
  await save.click();
  await expect(names).toHaveCount(4);
  expect(calls).toEqual(["PATCH", "PATCH", "DELETE"]);
});

for (const scheme of ["light", "dark"] as const) {
  test(`未保存の環境は標準の項目を使い、保存した定義を「標準の項目に戻す」で戻せる (${scheme})`, { tag: "@responsive" }, async ({
    page,
  }, testInfo) => {
    // #556: 一度も保存していない環境は標準の 4 項目。375px ではナビを畳んで本文の幅で確かめる。
    const mobile = testInfo.project.name === "mobile";
    await page.addInitScript(
      ({ theme, collapsed }) => {
        window.localStorage.setItem(
          "production-ready-suite.ui",
          JSON.stringify({ state: { theme, sidebarCollapsed: collapsed }, version: 0 })
        );
      },
      { theme: scheme, collapsed: mobile }
    );
    await mockParserAdaptersWithPostParse(page, {
      vision_enabled: false,
      field_extraction_enabled: true,
      navigation_summary_enabled: false,
    });
    const calls = await mockStandardExtractionFields(page);

    await page.goto("/settings/parser-adapters");
    await expectTheme(page, scheme);

    const item = page.locator("#post-parse-field-extraction");
    // 長い本文は部分ごとにモデルを呼び出すことを明記する。
    await expect(item).toContainText("長い本文は分けて送り、呼び出しが増えます");
    await expect(item.getByText("標準の項目", { exact: true })).toBeVisible();
    await expect(item.getByText("4 件", { exact: true })).toBeVisible();
    // 標準の項目は 0 件ではないので、何も抽出しない警告は出さない。
    await expect(item.getByText(/項目の定義が 0 件のため/)).toHaveCount(0);

    await item.getByText("抽出する項目の定義", { exact: true }).click();
    const editor = page.getByTestId("extraction-fields-editor");
    await expect(editor.getByText(/標準の項目を使っています/)).toBeVisible();
    await expect(editor.getByLabel("項目名")).toHaveCount(4);
    await expect(editor.getByLabel("項目名").nth(2)).toHaveValue("発行日・作成日");
    const resetButton = editor.getByRole("button", { name: "標準の項目に戻す" });
    await expect(resetButton).toBeDisabled();
    // 並びは 保存 → 変更を破棄 → 標準の項目に戻す（#5458）。
    await expect(editor.getByRole("group", { name: "項目の定義の操作" }).getByRole("button")).toHaveText([
      "項目の定義を保存",
      "変更を破棄",
      "標準の項目に戻す",
    ]);
    if (SCREENSHOT_DIR) {
      await item.screenshot({
        path: `${SCREENSHOT_DIR}/extraction-fields-standard-${testInfo.project.name}-${scheme}.png`,
      });
    }
    await expectNoHorizontalOverflow(page);

    // 標準の項目を編集して保存すると、保存した定義を使う（標準の印が消え、戻せるようになる）。
    await editor.getByRole("button", { name: "項目 4 を削除" }).click();
    await editor.getByRole("button", { name: "項目の定義を保存" }).click();
    await expect(editor.getByText("項目の定義を保存しました。")).toBeVisible();
    await expect(item.getByText("3 件", { exact: true })).toBeVisible();
    await expect(item.getByText("標準の項目", { exact: true })).toHaveCount(0);
    await expect(editor.getByText(/標準の項目を使っています/)).toHaveCount(0);
    await expect(resetButton).toBeEnabled();

    // 編集中でも戻せる。戻すは標準の項目を編集欄に入れるだけで、確認も送信もしない（#5543）。
    await editor.getByLabel("項目名").first().fill("文書種別");
    await resetButton.click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    expect(calls).toEqual(["PATCH"]);
    await expect(editor.getByLabel("項目名")).toHaveCount(4);
    await expect(editor.getByLabel("項目名").first()).toHaveValue("文書の種類");
    await expect(editor.getByText("標準の項目を入れました。「保存」で保存した定義を消し、標準の項目を使います。")).toBeVisible();
    await expect(resetButton).toBeDisabled();
    // 「変更を破棄」で保存した定義に戻せる。
    await editor.getByRole("button", { name: "変更を破棄" }).click();
    await expect(editor.getByLabel("項目名")).toHaveCount(3);
    expect(calls).toEqual(["PATCH"]);

    // 戻してそのまま保存すると、写しではなく保存した定義の削除を送り、標準の項目を使う。
    await resetButton.click();
    await editor.getByRole("button", { name: "項目の定義を保存" }).click();
    await expect(editor.getByText("項目の定義を保存しました。")).toBeVisible();
    expect(calls).toEqual(["PATCH", "DELETE"]);
    await expect(editor.getByLabel("項目名")).toHaveCount(4);
    await expect(editor.getByLabel("項目名").first()).toHaveValue("文書の種類");
    await expect(editor.getByText(/標準の項目を使っています/)).toBeVisible();
    await expect(item.getByText("標準の項目", { exact: true })).toBeVisible();
    await expect(resetButton).toBeDisabled();
    await expect(page.getByText("未保存の変更があります。")).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
  });
}

// #715: 章節の抽出規則（方式・独自の規則）。見本の文書でのプレビューは削除した（#2042）。
async function mockSectionRules(page: Page) {
  const state: { mode: string; rules: unknown[]; patches: unknown[] } = {
    mode: "parser",
    rules: [],
    patches: [],
  };
  const presets = {
    legal: [{ name: "章", pattern: "^第[0-9]+章", level: 2, enabled: true }],
    official: [{ name: "第1", pattern: "^第[0-9]+(\\s|$)", level: 1, enabled: true }],
    numbered: [{ name: "1.", pattern: "^[0-9]+\\.\\s", level: 1, enabled: true }],
  };
  const envelope = (mode = state.mode) => ({
    data: { etag: editVersion([mode, state.rules]), mode, rules: state.rules, presets, default_mode: "parser", default_rules: [] },
    error_messages: [],
    warning_messages: [],
  });
  await page.route("**/api/settings/section-rules", async (route) => {
    if (route.request().method() === "PATCH") {
      const body = route.request().postDataJSON() as { mode: string; rules: unknown[] };
      state.patches.push(body);
      state.mode = body.mode;
      state.rules = body.rules;
    }
    await route.fulfill({ json: envelope() });
  });
  return Object.assign(state, { envelope });
}

test("章節の抽出規則は、足した行・動かした行・誤りの欄へフォーカスが移る（#7866・#7838）", { tag: "@responsive" }, async ({ page }) => {
  await mockParserAdaptersWithPostParse(page, {
    vision_enabled: false,
    field_extraction_enabled: false,
    navigation_summary_enabled: false,
  });
  await mockExtractionFields(page);
  const state = await mockSectionRules(page);
  state.mode = "custom";
  state.rules = Array.from({ length: 10 }, (_, index) => ({ name: `規則 ${index + 1}`, pattern: "^[0-9]+", level: 1, enabled: true }));
  await page.goto("/settings/parser-adapters#post-parse-section-rules");
  const editor = page.getByTestId("section-rules-editor");
  const names = editor.getByRole("textbox", { name: "名前" });
  await expect(names).toHaveCount(10);

  await editor.getByRole("button", { name: "規則を追加" }).click();
  await expect(names.nth(10)).toBeFocused();
  await expect(names.nth(10)).toBeInViewport({ ratio: 0.9 });
  // 名前を 1 文字ずつ入れても、欄が作り直されない。
  await page.keyboard.type("abc");
  await expect(names.nth(10)).toHaveValue("abc");

  // 枠の外の誤りの欄へ移る。畳んでいても開いて見せる。
  await editor.getByText("独自規則の詳細を編集する", { exact: true }).click();
  await expect(names.nth(10)).toBeHidden();
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  const pattern = editor.getByRole("textbox", { name: "正規表現" }).nth(10);
  await expect(pattern).toBeFocused();
  await expect(pattern).toBeInViewport({ ratio: 0.9 });
  expect(state.patches).toHaveLength(0);

  // 動かした規則のメニューにフォーカスが残り、枠の中に見える。
  for (const index of [1, 2, 3, 4]) {
    await editor.getByTestId(`section-rule-actions-${index}-trigger`).click();
    await page.getByRole("menuitem", { name: "下へ" }).click();
    await expect(names.nth(index + 1)).toHaveValue("規則 2");
    await expect(editor.getByTestId(`section-rule-actions-${index + 1}-trigger`)).toBeFocused();
    await expect(editor.getByTestId(`section-rule-actions-${index + 1}-trigger`)).toBeInViewport({ ratio: 0.9 });
  }
});

test("章節の抽出規則を独自の規則にして保存できる", { tag: "@responsive" }, async ({ page }) => {
  await mockParserAdaptersWithPostParse(page, {
    vision_enabled: false,
    field_extraction_enabled: false,
    navigation_summary_enabled: false,
  });
  await mockExtractionFields(page);
  const state = await mockSectionRules(page);

  await page.goto("/settings/parser-adapters#post-parse-section-rules");
  await expect(page.locator("#post-parse-section-rules")).toBeInViewport();
  const rulesCard = page.locator("#post-parse-section-rules");
  const postParse = page.getByRole("heading", { name: "解析後の処理", exact: true })
    .locator("xpath=ancestor::*[.//ol][1]");
  await expect(postParse.locator("#post-parse-section-rules")).toHaveCount(1);
  await expect(rulesCard.getByRole("heading", { name: "4. 章節の抽出規則", exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("section-rules-step.png") });
  await expectNoPageOverflow(page);
  await expect(page.locator("#post-parse-navigation-summary").getByTestId("section-rules-editor")).toHaveCount(0);
  await expect(page.getByRole("switch", { name: "章節の要約", exact: true })).not.toBeChecked();
  await expect(postParse.getByRole("heading", { level: 3 })).toHaveText([
    "1. 図・画像を AI で読み取る",
    "2. 見出しの階層の推定（AI）",
    "3. メタデータ/項目抽出",
    "4. 章節の抽出規則",
    "5. 章節の要約",
    "6. 文書の要約",
    "7. Wiki の構築",
  ]);
  const editor = page.getByTestId("section-rules-editor");
  await expect(editor).toContainText("保存済みの解析結果の見出しと階層を使います");
  // 章節の表示は次に開いたときから反映し、再処理が要るのは章節要約の作り直しだけ（D-6264 で 1 文に絞った）。
  await expect(editor).toContainText("次に章節を表示したときから反映します");
  await expect(editor).toContainText("既存の章節要約は、抽出から再処理すると作り直されます。");
  // 既定に戻すは「その他の操作」に畳まず、保存 → 変更を破棄 の後ろに置く（#5458）。
  await expect(editor.locator("[data-form-action-bar]").getByRole("button")).toHaveText([
    "保存",
    "変更を破棄",
    "既定に戻す",
  ]);

  // プリセット（法令）を独自の規則として編集する。
  await editor.getByRole("combobox", { name: "方式" }).click();
  await page.getByRole("option", { name: "番号の規則：編・章・節・款・目・条" }).click();
  await expect(editor).toContainText("^第[0-9]+章");
  await editor.getByRole("button", { name: "このプリセットを独自の規則として編集" }).click();
  await expect(editor.getByRole("textbox", { name: "正規表現" })).toHaveValue("^第[0-9]+章");

  // 規則を追加し、読めない正規表現は保存の前に欄の下で知らせる。
  await editor.getByRole("button", { name: "規則を追加" }).click();
  await editor.getByRole("textbox", { name: "名前" }).nth(1).fill("条");
  await editor.getByRole("textbox", { name: "正規表現" }).nth(1).fill("^第[0-9]+条(");
  await editor.getByRole("button", { name: "保存" }).click();
  await expect(editor.getByText("正規表現として読めません。括弧の対応などを確認してください。")).toBeVisible();
  expect(state.patches).toHaveLength(0);
  await editor.getByRole("textbox", { name: "正規表現" }).nth(1).fill("^第[0-9]+条");

  // 見本の文書でのプレビューは削除した（#2042）。
  await expect(editor.getByText("見本の文書でプレビュー")).toHaveCount(0);
  await expect(editor.getByRole("button", { name: "プレビュー" })).toHaveCount(0);

  await editor.getByRole("button", { name: "保存" }).click();
  await expect(page.getByText("章節の抽出規則を保存しました。").first()).toBeVisible();
  expect(state.patches).toEqual([
    {
      mode: "custom",
      rules: [
        { name: "章", pattern: "^第[0-9]+章", level: 2, enabled: true },
        { name: "条", pattern: "^第[0-9]+条", level: 1, enabled: true },
      ],
    },
  ]);

  // 既定に戻すは製品の既定をフォームに入れるだけで、確認も保存もしない。「保存」で確定する（#5468）。
  const restore = editor.getByRole("button", { name: "既定に戻す", exact: true });
  await restore.click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(editor.getByRole("combobox", { name: "方式" })).toContainText("解析済みの見出しを使う");
  await expect(editor.getByText("変更は「保存」を押すまで反映されません。")).toBeVisible();
  await expect(restore).toBeDisabled();
  expect(state.patches).toHaveLength(1);
  await editor.getByRole("button", { name: "保存" }).click();
  await expect.poll(() => state.patches.at(-1)).toEqual({ mode: "parser", rules: [] });
  await expectNoHorizontalOverflow(page);
});

test("図・画像の読み取りプロンプトは Vision の項目の中で編集できる", async ({ page }) => {
  // 読み取りの指示は全体で 1 つ。Vision の全体の既定を無効にしていても編集できる(#497 / #528)。
  await mockParserAdaptersWithPostParse(page, {
    vision_enabled: false,
    field_extraction_enabled: false,
    navigation_summary_enabled: false,
  });
  await mockExtractionFields(page);
  let saved: unknown = null;
  await page.route("**/api/settings/answer-prompts**", async (route) => {
    if (route.request().method() === "PUT") saved = route.request().postDataJSON();
    const content = saved ? (saved as { content: string }).content : "既定の指示 {{image_metadata}}";
    await route.fulfill({
      json: {
        data: {
          prompts: [
            {
              etag: editVersion(content),
              key: "image_retrieval",
              content,
              default_content: "既定の指示 {{image_metadata}}",
              customized: Boolean(saved),
              required_placeholders: ["image_metadata"],
              updated_at: saved ? "2026-09-26T01:00:00Z" : null,
            },
          ],
          stages: [],
        },
        error_messages: [],
        warning_messages: [],
      },
    });
  });

  await page.goto("/settings/parser-adapters");

  const visionItem = page.locator("#post-parse-vision");
  await visionItem.locator("summary", { hasText: "図・画像の読み取りプロンプト" }).click();
  await expect(visionItem).toContainText("解析済みの文書には再解析するまで反映しません。");
  await expect(visionItem.getByText("既定値", { exact: true })).toHaveCount(0);
  await expect(visionItem.getByRole("group", { name: "編集内容の操作" }).getByRole("button"))
    .toHaveText(["プロンプトを保存", "変更を破棄", "既定に戻す"]);
  await visionItem.getByLabel("プロンプト").fill("図の要点を短く {{image_metadata}}");
  await visionItem.getByRole("button", { name: "プロンプトを保存" }).click();
  await expect.poll(() => saved).toEqual({ content: "図の要点を短く {{image_metadata}}" });
  // 保存の成功は Toast（messaging.md §10.2。#1010）。
  await expect(page.getByText("プロンプトを保存しました。")).toBeVisible();
  await expect(visionItem.getByText(/^編集済み/)).toBeVisible();
});

test("hash 付きの URL で解析後の処理の項目へ移動する", async ({ page }) => {
  // レシピの「全体の設定を開く」と設定の概要のリンクの移動先(#528)。読み込み後に描画される節にも届く。
  await mockParserAdaptersWithPostParse(page, {
    vision_enabled: false,
    field_extraction_enabled: false,
    navigation_summary_enabled: true,
  });
  await mockExtractionFields(page);

  await page.goto("/settings/parser-adapters#post-parse-navigation-summary");

  const target = page.locator("#post-parse-navigation-summary");
  await expect(target).toBeInViewport();
  await expect(target.getByRole("switch", { name: "章節の要約" })).toHaveAttribute(
    "aria-checked",
    "true"
  );
});

test("文書解析設定取得に失敗したら再試行できる", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 760 });
  await page.route("**/api/settings/parser-adapters", async (route) => {
    await route.fulfill({
      status: 503,
      json: {
        data: null,
        error_messages: ["文書解析設定を取得できませんでした。"],
        warning_messages: [],
      },
    });
  });

  await page.goto("/settings/parser-adapters");

  await expect(page.getByRole("alert")).toContainText(
    "文書解析設定を取得できませんでした。"
  );
  await expect(page.getByRole("button", { name: "再試行" })).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

// 列の数は決めず、1 枚の幅を 20〜40rem に収めて画面の幅から決める（#7523）。
test("使用エンジンのカードは画面の幅に合わせて並ぶ（issue 7523）", async ({ page }) => {
  await mockParserAdapters(page);
  await page.goto("/settings/parser-adapters");
  const cards = page.getByRole("radiogroup", { name: "使用エンジン" }).locator("[data-option-value]");
  await expect(cards).toHaveCount(5);
  const layout = () =>
    cards.evaluateAll((elements) => {
      const boxes = elements.map((element) => element.getBoundingClientRect());
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      return {
        columns: boxes.filter((box) => Math.round(box.top) === Math.round(boxes[0].top)).length,
        minRem: Math.min(...boxes.map((box) => box.width)) / rem,
        maxRem: Math.max(...boxes.map((box) => box.width)) / rem,
      };
    });
  await page.setViewportSize({ width: 1920, height: 900 });
  await expect.poll(async () => (await layout()).columns).toBe(5);
  // 途中の幅の列の数はナビの出し方で変わるので、1 枚の幅の範囲だけを確かめる。
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(async () => (await layout()).columns).toBeLessThan(5);
  for (const width of [1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    const { minRem, maxRem } = await layout();
    expect(minRem).toBeGreaterThanOrEqual(20);
    expect(maxRem).toBeLessThanOrEqual(40.1);
    await expectNoHorizontalOverflow(page);
  }
  await page.setViewportSize({ width: 375, height: 900 });
  await expect.poll(async () => (await layout()).columns).toBe(1);
  await expectNoHorizontalOverflow(page);
});

test("文書解析設定は使用エンジンを保存できる", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.addInitScript(() => {
    window.localStorage.setItem(
      "production-ready-suite.ui",
      JSON.stringify({ state: { sidebarCollapsed: true }, version: 0 })
    );
  });
  let savedPayload: unknown = null;
  await page.route("**/api/settings/parser-adapters", async (route) => {
    if (route.request().method() === "PATCH") {
      savedPayload = route.request().postDataJSON();
      await route.fulfill({
        json: parserAdapterEnvelope({
          adapter_backend: "dots_ocr",
          effective_order: ["dots_ocr"],
          config_source: "runtime",
          adapters: [
            disabledAdapter("docling"),
            disabledAdapter("unstructured"),
            {
              ...disabledAdapter("dots_ocr"),
              enabled: true,
              selected: true,
              status: "active",
            },
          ],
        }),
      });
      return;
    }
    await route.fulfill({
      json: parserAdapterEnvelope({
        adapter_backend: "local",
        effective_order: [],
        config_source: "runtime",
        adapters: [
          disabledAdapter("docling"),
          disabledAdapter("unstructured"),
          disabledAdapter("dots_ocr"),
        ],
      }),
    });
  });

  await page.goto("/settings/parser-adapters");

  // local は廃止。既定の Docling で解析する旨を出し、外部エンジン(Dots.OCR)を選択する。
  await expect(page.getByRole("radio", { name: /^Local/ })).toHaveCount(0);
  await expect(page.getByText(/旧『local』の設定のため、既定の Docling で解析します/)).toBeVisible();
  const dotsBackend = page.getByRole("radio", { name: /Dots\.OCR/ });
  await expect(dotsBackend).toBeEnabled();
  await dotsBackend.focus();
  await expect(dotsBackend).toBeFocused();
  // 本物のラジオは Space（または矢印キー）で選ぶ（#469）。
  await page.keyboard.press("Space");
  await expect(dotsBackend).toBeChecked();

  await expect(page.getByText("未保存の変更があります。")).toBeVisible();

  await page.getByRole("button", { name: "保存", exact: true }).click();

  await expect(page.getByText("文書解析の設定を保存しました。")).toBeVisible();
  // 接続の設定はパネルの中で保存するので、使用エンジンの保存には含めない（#4740）。
  expect(savedPayload).toEqual({
    adapter_backend: "dots_ocr",
    docling_enabled: false,
    unstructured_enabled: false,
    dots_ocr_enabled: true,
    structured_records_jsonl_enabled: false,
    xml_tree_json_enabled: false,
  });
  await expectNoHorizontalOverflow(page);
});

test("XML ツリー JSON は使用エンジンとして選んで保存する（issue 2042）", async ({ page }) => {
  let savedPayload: Record<string, unknown> | null = null;
  await page.route("**/api/settings/parser-adapters", async (route) => {
    if (route.request().method() === "PATCH") {
      savedPayload = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({
        json: parserAdapterEnvelope({
          adapter_backend: "xml_tree_json",
          effective_order: ["xml_tree_json"],
          config_source: "runtime",
          adapters: [
            { ...disabledAdapter("docling"), enabled: true, status: "ignored" },
            disabledAdapter("unstructured"),
            { ...disabledAdapter("xml_tree_json"), enabled: true, selected: true, status: "active" },
            disabledAdapter("dots_ocr"),
          ],
        }),
      });
      return;
    }
    await route.fulfill({
      json: parserAdapterEnvelope({
        adapter_backend: "docling",
        effective_order: ["docling"],
        config_source: "runtime",
        adapters: [
          { ...disabledAdapter("docling"), enabled: true, selected: true, status: "active" },
          disabledAdapter("unstructured"),
          disabledAdapter("xml_tree_json"),
          disabledAdapter("dots_ocr"),
        ],
      }),
    });
  });

  await page.goto("/settings/parser-adapters");

  const xmlTreeJson = page.getByRole("radio", { name: /XML ツリー JSON/ });
  await expect(xmlTreeJson).not.toBeChecked();
  await xmlTreeJson.check();
  await expect(xmlTreeJson).toBeChecked();
  await expect(page.getByText("未保存の変更があります。")).toBeVisible();

  await page.getByRole("button", { name: "保存", exact: true }).click();

  await expect(page.getByText("文書解析の設定を保存しました。")).toBeVisible();
  expect(savedPayload).toMatchObject({ adapter_backend: "xml_tree_json", xml_tree_json_enabled: true });
  await expect(xmlTreeJson).toBeChecked();
  await expectNoHorizontalOverflow(page);
});

test("構造化レコード JSONL は使用エンジンとして選んで保存する（issue 2457）", async ({ page }) => {
  let savedPayload: Record<string, unknown> | null = null;
  const adapters = (selected: "docling" | "structured_records_jsonl") => [
    {
      ...disabledAdapter("docling"),
      enabled: true,
      selected: selected === "docling",
      status: selected === "docling" ? "active" : "ignored",
    },
    disabledAdapter("unstructured"),
    selected === "structured_records_jsonl"
      ? {
          ...disabledAdapter("structured_records_jsonl"),
          enabled: true,
          selected: true,
          status: "active",
        }
      : disabledAdapter("structured_records_jsonl"),
    disabledAdapter("xml_tree_json"),
    disabledAdapter("dots_ocr"),
  ];
  await page.route("**/api/settings/parser-adapters", async (route) => {
    if (route.request().method() === "PATCH") {
      savedPayload = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({
        json: parserAdapterEnvelope({
          adapter_backend: "structured_records_jsonl",
          effective_order: ["structured_records_jsonl"],
          config_source: "runtime",
          adapters: adapters("structured_records_jsonl"),
        }),
      });
      return;
    }
    await route.fulfill({
      json: parserAdapterEnvelope({
        adapter_backend: "docling",
        effective_order: ["docling"],
        config_source: "runtime",
        adapters: adapters("docling"),
      }),
    });
  });

  await page.goto("/settings/parser-adapters");

  const structuredRecords = page.getByRole("radio", { name: /構造化レコード JSONL/ });
  await expect(structuredRecords).not.toBeChecked();
  await structuredRecords.check();
  await expect(structuredRecords).toBeChecked();
  await page.getByRole("button", { name: "保存", exact: true }).click();

  await expect(page.getByText("文書解析の設定を保存しました。")).toBeVisible();
  expect(savedPayload).toMatchObject({
    adapter_backend: "structured_records_jsonl",
    structured_records_jsonl_enabled: true,
  });
  await expect(structuredRecords).toBeChecked();
  await expectNoHorizontalOverflow(page);
});

test("外部 GPU 接続は検証・秘密鍵保持・明示削除ができる", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.addInitScript(() => {
    window.localStorage.setItem(
      "production-ready-suite.ui",
      JSON.stringify({ state: { sidebarCollapsed: true }, version: 0 })
    );
  });
  const payloads: Array<Record<string, unknown>> = [];
  // 保存で endpoint・model などが変わるので、defaultConnections の literal の型（as const）を広げる。
  let connections: Array<
    Omit<ReturnType<typeof defaultConnections>[number], "endpoint" | "model" | "api_key_configured" | "configured"> & {
      endpoint: string;
      model: string | null;
      api_key_configured: boolean;
      configured: boolean;
    }
  > = defaultConnections().map((connection) => ({ ...connection }));
  await page.route("**/api/settings/parser-adapters", async (route) => {
    if (route.request().method() === "PATCH") {
      const payload = route.request().postDataJSON() as Record<string, unknown>;
      payloads.push(payload);
      const updates = payload.connections as Array<Record<string, unknown>>;
      connections = connections.map((connection) => {
        const update = updates.find((item) => item.backend === connection.backend);
        if (!update) return connection;
        return {
          ...connection,
          endpoint: String(update.endpoint ?? connection.endpoint),
          model: String(update.model ?? connection.model ?? ""),
          api_key_configured: update.clear_api_key ? false : connection.api_key_configured,
          configured: Boolean(update.endpoint),
        };
      });
    }
    await route.fulfill({
      json: parserAdapterEnvelope({
        adapter_backend: "dots_ocr",
        effective_order: ["dots_ocr"],
        config_source: "runtime",
        connections,
        adapters: [
          disabledAdapter("docling"),
          disabledAdapter("unstructured"),
          { ...disabledAdapter("dots_ocr"), enabled: true, selected: true, status: "active" },
        ],
      }),
    });
  });
  let statusChecks = 0;
  await page.route("**/api/settings/parser-adapters/dots_ocr/status", async (route) => {
    statusChecks += 1;
    await route.fulfill({
      json: {
        data: {
          backend: "dots_ocr",
          status: statusChecks === 1 ? "available" : "model_missing",
          version: null,
          warning_code: statusChecks === 1 ? null : "external_parser_model_missing",
        },
        error_messages: [],
        warning_messages: [],
      },
    });
  });

  await page.goto("/settings/parser-adapters");
  await page.getByRole("button", { name: "Dots.OCR の設定", exact: true }).click();
  const card = page.getByTestId("external-parser-connection-dots_ocr");
  const endpoint = card.locator("#external-parser-dots_ocr-endpoint");
  const model = card.locator("#external-parser-dots_ocr-model");
  const save = card.getByRole("group", { name: "Dots.OCR の接続設定の操作" }).getByRole("button", { name: "保存", exact: true });

  await card.getByRole("button", { name: "接続を確認" }).click();
  await expect(card.getByText("接続できました。")).toBeVisible();
  // 結果はシステム設定と同じ結果パネル（所要時間・「詳細」）。成功なら「詳細」は閉じる（messaging.md §10。#723）。
  const result = card.getByTestId("external-parser-test-result-dots_ocr");
  await expect(result).toHaveAttribute("data-tone", "success");
  await expect(result.getByText(/所要時間: \d+ ms/)).toBeVisible();
  await expect(result.locator("details")).not.toHaveAttribute("open", "");

  await endpoint.fill("ftp://invalid.example.com");
  await save.click();
  await expect(
    page.getByText(
      "http または https の Endpoint を入力してください。認証情報、query、fragment は URL に含められません。"
    )
  ).toBeVisible();
  await expect(endpoint).toBeFocused();
  expect(payloads).toHaveLength(0);

  // `http:foo` は URL としては読めるが、backend は `http(s)://host` の形だけを受け付ける（#976）。
  await endpoint.fill("http:dots.example.com");
  await save.click();
  await expect(
    page.getByText(
      "http または https の Endpoint を入力してください。認証情報、query、fragment は URL に含められません。"
    )
  ).toBeVisible();
  expect(payloads).toHaveLength(0);
  // 欄の上限は backend と同じ（超える入力で英語の 422 を出さない）。
  await expect(endpoint).toHaveAttribute("maxlength", "2048");
  await expect(model).toHaveAttribute("maxlength", "512");

  await endpoint.fill("https://dots-new.example.com/v1");
  await model.fill("served-dots");
  await save.click();
  await expect(page.getByText("文書解析の設定を保存しました。")).toBeVisible();
  // パネルの保存は接続だけを送る（使用エンジンの選択は送らない。#4740）。
  expect(payloads[0]).toEqual({
    connections: [
      {
        backend: "dots_ocr",
        endpoint: "https://dots-new.example.com/v1",
        model: "served-dots",
      },
    ],
  });
  await expect(card.getByText("接続できました。")).toHaveCount(0);

  await card.getByRole("button", { name: "接続を確認" }).click();
  await expect(
    page.getByText("設定した Model が接続先にありません。Model 名を確認してください。")
  ).toBeVisible();
  // 失敗では「詳細」を開き、警告コードなどの技術的な値をそこに出す。
  await expect(result).toHaveAttribute("data-tone", "danger");
  await expect(result.locator("details")).toHaveAttribute("open", "");
  await expect(result.getByText("external_parser_model_missing")).toBeVisible();

  await card.getByLabel("保存済み API key を削除").check();
  await save.click();
  await expect.poll(() => payloads.length).toBe(2);
  expect(payloads[1]).toEqual({
    connections: [
      {
        backend: "dots_ocr",
        endpoint: "https://dots-new.example.com/v1",
        model: "served-dots",
        clear_api_key: true,
      },
    ],
  });
  await expectNoHorizontalOverflow(page);
});

/** Dots.OCR の接続の GET / PATCH。PATCH の payload を記録し、接続だけ保存後の値を返す（使用エンジンは Docling のまま）。 */
async function mockParserAdaptersForConnectionSheet(page: Page) {
  const patches: Array<Record<string, unknown>> = [];
  let connection = { ...defaultConnections()[0] } as Omit<ReturnType<typeof defaultConnections>[number], "endpoint" | "model"> & {
    endpoint: string;
    model: string;
  };
  await page.route("**/api/settings/parser-adapters", async (route) => {
    if (route.request().method() === "PATCH") {
      const payload = route.request().postDataJSON() as { connections?: Array<{ endpoint: string; model: string }> };
      patches.push(payload);
      const update = payload.connections?.[0];
      if (update) connection = { ...connection, endpoint: update.endpoint, model: update.model };
    }
    await route.fulfill({
      json: parserAdapterEnvelope({
        adapter_backend: "docling",
        effective_order: ["docling"],
        config_source: "runtime",
        connections: [connection],
        adapters: [
          { ...disabledAdapter("docling"), enabled: true, selected: true, installed: true, status: "active" },
          disabledAdapter("unstructured"),
          disabledAdapter("dots_ocr"),
        ],
      }),
    });
  });
  return patches;
}

const dotsSettingsButton = (page: Page) => page.getByRole("button", { name: "Dots.OCR の設定", exact: true });
const dotsSheet = (page: Page) => page.getByTestId("external-parser-connection-dots_ocr");
const dotsSheetActions = (page: Page) => dotsSheet(page).getByRole("group", { name: "Dots.OCR の接続設定の操作" });

for (const viewport of [
  { name: "desktop", width: 1280, height: 800 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`Dots.OCR の「設定」はエンジンの選択を変えず右のパネルで開く（#4740, ${viewport.name}）`, { tag: "@responsive" }, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockParserAdaptersForConnectionSheet(page);
    await mockFeaturePrompts(page);

    await page.goto("/settings/parser-adapters");
    const docling = page.getByRole("radio", { name: "Docling", exact: true });
    const dots = page.getByRole("radio", { name: /Dots\.OCR/ });
    await expect(docling).toBeChecked();
    const button = dotsSettingsButton(page);
    // 「設定」はカード（選択肢の行）の中の、ラベルの外にあり、カードの文字に重ならない（#5343）。
    const overlap = await page.locator('label[for="settings-parser-backend-dots_ocr"]').evaluate((label) => {
      const card = label.closest("[data-option-value]")!;
      const target = card.querySelector("button")!.getBoundingClientRect();
      const box = card.getBoundingClientRect();
      const inside = target.left >= box.left && target.right <= box.right && target.top >= box.top && target.bottom <= box.bottom;
      const covered = [...label.querySelectorAll("span")].filter((span) => span.children.length === 0 && span.textContent?.trim()).some((span) => {
        const rect = span.getBoundingClientRect();
        return rect.left < target.right && rect.right > target.left && rect.top < target.bottom && rect.bottom > target.top;
      });
      // 押してもエンジンを選ばないよう、ラベルの外に置く。
      const outsideLabel = !label.contains(card.querySelector("button"));
      return { inside, covered, outsideLabel };
    });
    expect(overlap).toEqual({ inside: true, covered: false, outsideLabel: true });

    await button.click();
    const sheet = dotsSheet(page);
    await expect(sheet).toHaveAttribute("data-state", "open");
    await expect(page.getByRole("dialog", { name: "Dots.OCR の設定" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Dots.OCR の設定" })).toBeVisible();
    // 押してもエンジンの選択は変わらない（未保存の変更にもならない）。
    await expect(docling).toBeChecked();
    await expect(dots).not.toBeChecked();
    await expect(page.getByRole("group", { name: "文書解析の設定の操作" }).getByText("未保存の変更があります。")).toHaveCount(0);

    // 根拠を表示するパネルと同じ形: 右端に付き、開くとパネルへフォーカスする。sm 未満は全画面。
    await expect(sheet).toBeFocused();
    await expect
      .poll(() => sheet.evaluate((node) => Math.round(node.getBoundingClientRect().right)))
      .toBe(viewport.width);
    const box = (await sheet.boundingBox())!;
    if (viewport.name === "mobile") expect(Math.round(box.x)).toBe(0);
    else expect(box.x).toBeGreaterThan(0);

    // 中身は Endpoint / Model / API key / 保存済みのキーの削除 / 接続確認 / 読み取りプロンプト。欄は 1 組だけ。
    await expect(sheet.getByLabel("Endpoint")).toHaveValue("https://dots.example.com/v1");
    await expect(sheet.getByLabel("Model")).toHaveValue("rednote-hilab/dots.mocr");
    await expect(page.getByLabel("Endpoint")).toHaveCount(1);
    await expect(page.getByLabel("Model")).toHaveCount(1);
    const apiKey = sheet.getByLabel("API key", { exact: true });
    await expect(apiKey).toHaveCount(1);
    // 保存済みの値は欄にも出さず、設定済みかどうかだけを示す。
    await expect(apiKey).toHaveValue("");
    await expect(apiKey).toHaveAttribute("type", "password");
    // 空欄で保存したときの扱いは共有の SecretField が helper に出す（#6255）。
    await expect(sheet.getByText("空欄のまま保存すると、保存済みの値を保持します。")).toBeVisible();
    await expect(sheet.getByLabel("保存済み API key を削除")).toBeEnabled();
    const actions = dotsSheetActions(page);
    const testConnection = actions.getByRole("button", { name: "接続を確認", exact: true });
    // 変更を破棄は保存のすぐ右、接続の確認はその後ろ（#6314）。
    await expect(actions.getByRole("button")).toHaveText(["保存", "変更を破棄", "接続を確認"]);
    await expect(testConnection).toBeEnabled();
    const actionBoxes = await actions.getByRole("button").evaluateAll((buttons) => buttons.map((button) => {
      const box = button.getBoundingClientRect();
      return { x: box.x, y: box.y, bottom: box.bottom };
    }));
    if (viewport.name === "desktop") {
      expect(Math.abs(actionBoxes[0].y - actionBoxes[1].y)).toBeLessThanOrEqual(1);
      expect(Math.abs(actionBoxes[1].y - actionBoxes[2].y)).toBeLessThanOrEqual(1);
      expect(actionBoxes[0].x).toBeLessThan(actionBoxes[1].x);
      expect(actionBoxes[1].x).toBeLessThan(actionBoxes[2].x);
    } else {
      expect(actionBoxes[1].y).toBeGreaterThanOrEqual(actionBoxes[0].bottom);
      expect(actionBoxes[2].y).toBeGreaterThanOrEqual(actionBoxes[1].bottom);
    }
    await sheet.getByLabel("Endpoint").fill("https://edited.example.com/v1");
    await expect(testConnection).toBeDisabled();
    await expect(sheet.getByText("接続確認には保存済み設定を使います。先に変更を保存してください。")).toBeVisible();
    await actions.getByRole("button", { name: "変更を破棄", exact: true }).click();
    await expect(sheet.getByLabel("Endpoint")).toHaveValue("https://dots.example.com/v1");
    await expect(testConnection).toBeEnabled();
    await actions.screenshot({ path: test.info().outputPath(`connection-actions-${viewport.name}.png`) });
    await expect(sheet.locator("summary").filter({ hasText: "Dots.OCR の読み取りプロンプト" })).toHaveCount(1);
    expect(await findClippedPlaceholders(page, { root: '[data-testid="external-parser-connection-dots_ocr"]' })).toEqual([]);

    await expectNoHorizontalOverflow(page);
    expect(await sheet.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    if (SCREENSHOT_DIR) await page.screenshot({ path: `${SCREENSHOT_DIR}/dots-ocr-sheet-${viewport.name}.png` });

    // 破棄後に無効になったボタンから、元の閉じる検証と同じパネルへフォーカスを戻す。
    await sheet.focus();
    // 変更が無ければ Escape 1 回で確認なしに閉じ、開いたボタンへ戻る。
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveAttribute("data-state", "closed");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(button).toBeFocused();
    await expect(docling).toBeChecked();
    if (SCREENSHOT_DIR) {
      await page.locator('label[for="settings-parser-backend-dots_ocr"]').scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SCREENSHOT_DIR}/dots-ocr-card-${viewport.name}.png` });
    }
  });

  test(`Dots.OCR のパネルは未保存のまま閉じるときに確認する（#4740, ${viewport.name}）`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const patches = await mockParserAdaptersForConnectionSheet(page);
    await mockFeaturePrompts(page);

    await page.goto("/settings/parser-adapters");
    await dotsSettingsButton(page).click();
    const sheet = dotsSheet(page);
    await expect(sheet).toHaveAttribute("data-state", "open");
    const endpoint = sheet.getByLabel("Endpoint");
    await endpoint.fill("https://edited.example.com/v1");
    await expect(dotsSheetActions(page).getByText("未保存の変更があります。")).toBeVisible();

    // × で確認し、取り消すと編集中のまま残る。
    await sheet.getByRole("button", { name: "閉じる", exact: true }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("変更を破棄しますか");
    // 確認はパネルの上に出る。
    const confirmButton = dialog.getByRole("button", { name: "破棄して閉じる" });
    await expect(confirmButton).toBeVisible();
    await expect(confirmButton).toBeInViewport();
    expect(
      await confirmButton.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return Boolean(top && node.contains(top));
      })
    ).toBe(true);
    if (SCREENSHOT_DIR) await page.screenshot({ path: `${SCREENSHOT_DIR}/dots-ocr-unsaved-confirm-${viewport.name}.png` });
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(sheet).toHaveAttribute("data-state", "open");
    await expect(endpoint).toHaveValue("https://edited.example.com/v1");

    // Escape でも確認する。破棄すると閉じ、開き直すと保存済みの値に戻る。
    await endpoint.focus();
    // 閉じるボタンの Tooltip が残っている間の Escape は Tooltip だけを閉じる（共有の Tooltip の仕様）。
    // 名前と同じ文言の Tooltip は aria-hidden なので role ではなく属性で待つ。
    await expect(page.locator('[role="tooltip"]')).toHaveCount(0);
    await page.keyboard.press("Escape");
    // Escape の keydown から開いた確認は、その keydown では閉じない（#4763）。次の Escape で取り消す。
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(sheet).toHaveAttribute("data-state", "open");
    await expect(endpoint).toBeFocused();
    await page.keyboard.press("Escape");
    await page.getByRole("alertdialog").getByRole("button", { name: "破棄して閉じる" }).click();
    await expect(sheet).toHaveAttribute("data-state", "closed");
    expect(patches).toEqual([]);
    await dotsSettingsButton(page).click();
    await expect(sheet.getByLabel("Endpoint")).toHaveValue("https://dots.example.com/v1");

    // 読み取りプロンプトの未保存の編集でも確認する。
    await sheet.locator("summary").filter({ hasText: "Dots.OCR の読み取りプロンプト" }).click();
    await sheet.locator("#answer-prompt-external_ocr").fill("合成の編集中の指示");
    // 375px のパネルは全画面で scrim に届かないので、× で閉じる。desktop は scrim で確かめる。
    if (viewport.name === "desktop") await page.getByTestId("external-parser-connection-dots_ocr-scrim").click({ position: { x: 5, y: 5 }, force: true });
    else await sheet.getByRole("button", { name: "閉じる", exact: true }).click();
    await expect(page.getByRole("alertdialog")).toContainText("変更を破棄しますか");
    await page.getByRole("alertdialog").getByRole("button", { name: "破棄して閉じる" }).click();
    await expect(sheet).toHaveAttribute("data-state", "closed");
    // 破棄した後は、画面を離れるときの確認も出ない。
    await expect(page.getByRole("group", { name: "文書解析の設定の操作" }).getByText("未保存の変更があります。")).toHaveCount(0);
    await dotsSettingsButton(page).click();
    await sheet.locator("summary").filter({ hasText: "Dots.OCR の読み取りプロンプト" }).click();
    await expect(sheet.locator("#answer-prompt-external_ocr")).toHaveValue("合成の既定指示");
  });
}

test("Dots.OCR のパネルの保存は未保存のエンジンの選択を送らず、選択を残す（#4740）", async ({ page }) => {
  const patches = await mockParserAdaptersForConnectionSheet(page);
  await mockFeaturePrompts(page);

  await page.goto("/settings/parser-adapters");
  const dots = page.getByRole("radio", { name: /Dots\.OCR/ });
  await dots.check();
  const pageActions = page.getByRole("group", { name: "文書解析の設定の操作" });
  await expect(pageActions.getByText("未保存の変更があります。")).toBeVisible();

  await dotsSettingsButton(page).click();
  const sheet = dotsSheet(page);
  await sheet.getByLabel("API key", { exact: true }).fill("synthetic-key");
  await dotsSheetActions(page).getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("文書解析の設定を保存しました。")).toBeVisible();
  expect(patches).toEqual([
    {
      connections: [
        {
          backend: "dots_ocr",
          endpoint: "https://dots.example.com/v1",
          model: "rednote-hilab/dots.mocr",
          api_key: "synthetic-key",
        },
      ],
    },
  ]);
  // 保存した後は欄を空に戻し、パネルは開いたまま（続けて接続を確認できる）。閉じても確認は出ない。
  await expect(sheet.getByLabel("API key", { exact: true })).toHaveValue("");
  await expect(sheet).toHaveAttribute("data-state", "open");
  await sheet.getByRole("button", { name: "閉じる", exact: true }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(sheet).toHaveAttribute("data-state", "closed");
  // 画面のエンジンの選択（未保存）はそのまま残る。
  await expect(dots).toBeChecked();
  await expect(pageActions.getByText("未保存の変更があります。")).toBeVisible();
});

async function mockParserAdapters(
  page: Page,
  extra: object = {}
) {
  await page.route("**/api/settings/parser-adapters", async (route) => {
    await route.fulfill({
      json: parserAdapterEnvelope({
          ...extra,
          adapter_backend: "docling",
          effective_order: ["docling"],
          config_source: "runtime",
          adapters: [
            {
              backend: "docling",
              package_name: "docling",
              import_name: "docling",
              distribution_name: "docling",
              enabled: true,
              selected: true,
              installed: true,
              status: "active",
              version: "1.2.3",
              warning_code: null,
            },
            {
              backend: "unstructured",
              package_name: "unstructured",
              import_name: "unstructured",
              distribution_name: null,
              enabled: true,
              selected: false,
              installed: false,
              status: "ignored",
              version: null,
              warning_code: "adapter_flag_ignored_by_backend",
            },
            {
              backend: "structured_records_jsonl",
              package_name: "rag_parser_core",
              import_name: "rag_parser_core",
              distribution_name: "rag-parser-core",
              enabled: false,
              selected: false,
              installed: true,
              status: "available",
              version: null,
              warning_code: null,
            },
            {
              backend: "xml_tree_json",
              package_name: "rag_parser_core",
              import_name: "rag_parser_core",
              distribution_name: "rag-parser-core",
              enabled: false,
              selected: false,
              installed: true,
              status: "available",
              version: null,
              warning_code: null,
            },
            {
              backend: "dots_ocr",
              availability: "roadmap",
              package_name: "external_api",
              import_name: "external_api",
              distribution_name: "openai_chat_completions",
              enabled: false,
              selected: false,
              installed: false,
              status: "disabled",
              version: null,
              warning_code: null,
            },
          ],
      }),
    });
  });
}

interface ParserAdapterMock {
  adapter_backend?: string;
  adapters?: { backend: string; enabled: boolean; [key: string]: unknown }[];
  connections?: readonly object[];
  [key: string]: unknown;
}

/** 版は backend と同じく、解析エンジンの選択・解析後の処理・接続ごとに別（#7588）。 */
function parserAdapterEnvelope(data: ParserAdapterMock) {
  const sourceRoutes = defaultSourceRoutes();
  const { adapter_backend, adapters, connections, ...postParse } = data;
  return {
    data: {
      etag: editVersion([adapter_backend, adapters?.map(({ backend, enabled }) => [backend, enabled])]),
      post_parse_etag: editVersion(postParse),
      vision_image_purpose: "record",
      source_routes: sourceRoutes,
      capabilities: [
        { backend: "docling", modalities: ["pdf", "image"], extensions: [".pdf", ".png"] },
        // Unstructured の代表の拡張子（rag_parser_core.capabilities の一部。#3351 で .rst / .org を足し、
        // pandoc・pi-heif を入れないため HEIC / EPUB / ODT / RTF は出さない）。
        {
          backend: "unstructured",
          modalities: ["pdf", "image", "text", "html", "email", "office"],
          extensions: [".pdf", ".txt", ".md", ".rst", ".org", ".csv", ".html", ".eml", ".png", ".docx"],
        },
        { backend: "structured_records_jsonl", modalities: [], extensions: [".jsonl"] },
        { backend: "xml_tree_json", modalities: [], extensions: [".json"] },
      ],
      backend_source_kind_matrix: {
        evidence_source: "runtime_routes",
        required_source_kinds: ["pdf", "image", "office", "html", "email", "text", "unknown"],
        covered_source_kinds: ["pdf", "image", "office", "html", "email", "text", "unknown"],
        missing_source_kinds: [],
        backend_source_kinds: {
          docling: ["pdf", "image", "office", "html"],
          dots_ocr: ["pdf", "image"],
          local: ["text", "unknown"],
        },
        route_evidence: sourceRoutes,
      },
      ...data,
      connections: (connections ?? defaultConnections()).map((connection) => ({
        ...connection,
        etag: editVersion(connection),
      })),
    },
    error_messages: [],
    warning_messages: [],
  };
}

function defaultSourceRoutes() {
  return [
    {
      source_kind: "pdf",
      candidate_order: ["docling", "unstructured", "dots_ocr"],
      attempted_order: ["docling", "unstructured"],
      active_order: ["docling"],
      selected_backend: "docling",
      reason_codes: ["selected_adapter_supported_for_source", "active_adapter_available_for_source"],
      warning_codes: ["unstructured_adapter_package_missing"],
    },
    {
      source_kind: "image",
      candidate_order: ["unstructured", "docling", "dots_ocr"],
      attempted_order: ["docling"],
      active_order: ["docling"],
      selected_backend: "docling",
      reason_codes: ["selected_adapter_supported_for_source", "active_adapter_available_for_source"],
      warning_codes: [],
    },
    {
      source_kind: "email",
      candidate_order: ["unstructured"],
      attempted_order: [],
      active_order: [],
      selected_backend: "local",
      reason_codes: ["selected_adapter_unsupported_for_source"],
      warning_codes: ["docling_adapter_source_unsupported"],
    },
    {
      source_kind: "text",
      candidate_order: [],
      attempted_order: [],
      active_order: [],
      selected_backend: "local",
      reason_codes: ["local_parser_preferred_for_source", "selected_adapter_unsupported_for_source"],
      warning_codes: [],
    },
  ];
}

async function mockParserServiceStatuses(page: Page) {
  const statuses: Record<string, string> = {
    "parser-docling": "running",
    "parser-unstructured": "degraded",
    "parser-structured-records-jsonl": "running",
    "parser-xml-tree-json": "running",
  };
  await page.route("**/api/services/*/status", async (route) => {
    const serviceId = decodeURIComponent(
      route.request().url().match(/services\/([^/]+)\/status/)?.[1] ?? ""
    );
    const status = statuses[serviceId];
    await route.fulfill({
      status: status ? 200 : 404,
      json: {
        data: status
          ? {
              service_id: serviceId,
              category: "parser",
              profile: "cpu",
              label_key: "settings.services.item.parserDocling",
              execution_policy: "selected_adapter",
              configured: status !== "unconfigured",
              status,
            }
          : null,
        error_messages: status ? [] : ["指定したサービスが見つかりません。"],
        warning_messages: [],
      },
    });
  });
}

async function mockExternalParserStatuses(page: Page) {
  await page.route("**/api/settings/parser-adapters/*/status", async (route) => {
    const backend = decodeURIComponent(
      route.request().url().match(/parser-adapters\/([^/]+)\/status/)?.[1] ?? ""
    );
    await route.fulfill({
      json: {
        data: {
          backend,
          status: "available",
          version: "served-model",
          warning_code: null,
        },
        error_messages: [],
        warning_messages: [],
      },
    });
  });
}

function defaultConnections() {
  return [
    {
      backend: "dots_ocr",
      protocol: "openai_chat_completions",
      endpoint: "https://dots.example.com/v1",
      model: "rednote-hilab/dots.mocr",
      api_key_configured: true,
      configured: true,
    },
  ] as const;
}

function disabledAdapter(
  backend:
    | "docling"
    | "unstructured"
    | "structured_records_jsonl"
    | "xml_tree_json"
    | "dots_ocr"
) {
  const external = backend === "dots_ocr";
  return {
    backend,
    availability: "available",
    package_name: external ? "external_api" : backend,
    import_name: external ? "external_api" : backend,
    distribution_name: null,
    enabled: false,
    selected: false,
    installed: false,
    status: "disabled",
    version: null,
    warning_code: null,
  };
}

async function expectNoHorizontalOverflow(page: Page) {
  // documentElement と main の双方を検査する共通ヘルパーへ委譲(_helpers.ts)。
  await expectNoPageOverflow(page);
}

for (const viewport of [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`文書解析の設定は保存に失敗しても選んだエンジンと入力を残し、操作の行に失敗を出す（#976, ${viewport.name}）`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockParserServiceStatuses(page);
    await mockExternalParserStatuses(page);
    const saved = {
      adapter_backend: "docling",
      effective_order: ["docling"],
      config_source: "runtime",
      adapters: [
        { ...disabledAdapter("docling"), enabled: true, selected: true, installed: true, status: "active" },
        disabledAdapter("unstructured"),
        disabledAdapter("dots_ocr"),
      ],
    };
    let patchCount = 0;
    await page.route("**/api/settings/parser-adapters", async (route) => {
      if (route.request().method() === "PATCH") {
        patchCount += 1;
        // 1 回目はエンジンの保存、3 回目はパネルの接続の保存を失敗させる。
        if (patchCount === 1 || patchCount === 3) {
          await route.fulfill({
            status: 500,
            json: {
              data: null,
              error_messages: ["設定を共有永続化ファイルへ保存できませんでした。"],
              warning_messages: [],
            },
          });
          return;
        }
        await route.fulfill({
          json: parserAdapterEnvelope({
            ...saved,
            adapter_backend: "dots_ocr",
            effective_order: ["dots_ocr"],
            adapters: [
              { ...disabledAdapter("docling"), enabled: true, installed: true, status: "active" },
              disabledAdapter("unstructured"),
              { ...disabledAdapter("dots_ocr"), enabled: true, selected: true, status: "active" },
            ],
          }),
        });
        return;
      }
      await route.fulfill({ json: parserAdapterEnvelope(saved) });
    });
    await page.goto("/settings/parser-adapters");

    const dots = page.getByRole("radio", { name: /Dots\.OCR/ });
    await dots.check();
    const actions = page.getByRole("group", { name: "文書解析の設定の操作" });
    const saveButton = actions.getByRole("button", { name: "保存", exact: true });
    await saveButton.click();

    // 失敗は操作の行に出し、選んだエンジン・保存のボタンを残す。
    await expect(actions).toContainText("設定を共有永続化ファイルへ保存できませんでした。");
    await expect(dots).toBeChecked();
    await expect(saveButton).toBeEnabled();
    await expect(actions.getByRole("button", { name: "変更を破棄" })).toBeEnabled();
    await expectNoHorizontalOverflow(page);

    // そのまま再保存できる。
    await saveButton.click();
    await expect(page.getByText("文書解析の設定を保存しました。")).toBeVisible();
    await expect(dots).toBeChecked();
    await expect(saveButton).toBeDisabled();
    expect(patchCount).toBe(2);

    // パネルの保存の失敗は、パネルの操作の行に出し、入力した API key を残す（#4740）。
    await page.getByRole("button", { name: "Dots.OCR の設定", exact: true }).click();
    const sheet = page.getByTestId("external-parser-connection-dots_ocr");
    const apiKey = sheet.locator("#external-parser-dots_ocr-api-key");
    await apiKey.fill("new-secret");
    const sheetActions = sheet.getByRole("group", { name: "Dots.OCR の接続設定の操作" });
    const sheetSave = sheetActions.getByRole("button", { name: "保存", exact: true });
    await sheetSave.click();
    await expect(sheetActions).toContainText("設定を共有永続化ファイルへ保存できませんでした。");
    await expect(apiKey).toHaveValue("new-secret");
    await expect(sheetSave).toBeEnabled();

    await sheetSave.click();
    await expect(apiKey).toHaveValue("");
    await expect(sheetSave).toBeDisabled();
    expect(patchCount).toBe(4);
  });
}


test("文書解析の各プロンプトは機能の位置で共通の編集操作を使う", { tag: "@responsive" }, async ({ page }) => {
  await mockParserAdaptersWithPostParse(page, { vision_enabled: false, field_extraction_enabled: false, navigation_summary_enabled: false });
  await mockExtractionFields(page);
  const requests = await mockFeaturePrompts(page);
  await page.goto("/settings/parser-adapters");
  await page.getByRole("button", { name: "Dots.OCR の設定", exact: true }).click();
  const dotsCard = page.getByTestId("external-parser-connection-dots_ocr");
  const prompt = dotsCard.locator("summary").filter({ hasText: "Dots.OCR の読み取りプロンプト" });
  await expect(prompt).toHaveCount(1);
  await expect(page.locator("summary").filter({hasText: "Dots.OCR の読み取りプロンプト"})).toHaveCount(1);
  const position = await prompt.boundingBox();
  const connection = await dotsCard.getByRole("button", { name: "接続を確認", exact: true }).boundingBox();
  const minimumGap = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
  expect(position!.y - connection!.y - connection!.height).toBeGreaterThanOrEqual(minimumGap - 1);
  await expect(page.getByText("GPU 解析エンジンは外部 API を直接呼びます。", {exact: false})).toHaveCount(0);

  // Dots.OCR のプロンプトはパネルの中で確かめてから閉じ、残りは画面の項目で確かめる（#4740）。
  await verifyFeaturePrompt(page, "external_ocr", "Dots.OCR の読み取りプロンプト");
  await dotsCard.getByRole("button", { name: "閉じる", exact: true }).click();
  await expect(dotsCard).toHaveAttribute("data-state", "closed");
  for (const [key, title] of [
    ["heading_levels", "見出しの階層の推定プロンプト"],
    ["field_extraction", "メタデータ/項目抽出プロンプト"],
    ["navigation_summary", "章節の要約プロンプト"],
    ["document_summary", "文書の要約プロンプト"],
    ["wiki_build", "Wiki の案内を作るプロンプト"],
  ]) {
    await verifyFeaturePrompt(page, key, title);
  }
  expect(requests.map((item) => item.method)).toEqual(Array.from({ length: 6 }, () => ["PUT", "DELETE"]).flat());
  await page.getByRole("region", { name: "通知", exact: true }).getByRole("button", { name: "閉じる", exact: true }).evaluateAll((buttons) => buttons.forEach((button) => (button as HTMLButtonElement).click()));
  const wiki = page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "7. Wiki の構築", exact: true }) });
  await wiki.locator("summary").filter({ hasText: "Wiki の案内を作るプロンプト" }).click();
  await wiki.evaluate(element => element.scrollIntoView({ block: "center" }));
  await wiki.screenshot({ path: test.info().outputPath("wiki-prompts.png") });
  await page.screenshot({ path: test.info().outputPath("feature-prompts.png"), fullPage: true });
});

test("文書の章節候補の専用確認機能は表示しない", { tag: "@responsive" }, async ({ page }) => {
  await mockParserAdaptersWithPostParse(page, { vision_enabled: false, field_extraction_enabled: false, navigation_summary_enabled: false });
  await mockExtractionFields(page); await mockSectionRules(page);
  await page.goto("/settings/parser-adapters#post-parse-section-rules");
  await expect(page.getByTestId("section-rules-editor")).toBeVisible();
  await expect(page.getByText("文書で章節の候補を確認する", {exact: true})).toHaveCount(0);
  await expect(page.getByTestId("section-rules-preview")).toHaveCount(0);
});


test("章節の方式は広い欄と折り返す選択肢で全文を読める", { tag: "@responsive" }, async ({ page }) => {
  await mockParserAdaptersWithPostParse(page, { vision_enabled: false, field_extraction_enabled: false, navigation_summary_enabled: false });
  await mockExtractionFields(page); await mockSectionRules(page);
  await page.goto("/settings/parser-adapters#post-parse-section-rules");
  const select = page.getByRole("combobox", {name: "方式", exact: true});
  const size = await select.evaluate(node => ({width: node.getBoundingClientRect().width, root: parseFloat(getComputedStyle(document.documentElement).fontSize)}));
  if (page.viewportSize()!.width >= 640) expect(size.width).toBeCloseTo(size.root * 28, 0);
  await select.click();
  const option = page.getByRole("option", {name: "番号の規則：編・章・節・款・目・条", exact: true});
  await expect(option).toBeVisible();
  const clipped = await option.getByText("番号の規則：編・章・節・款・目・条", {exact: true}).evaluate(node => node.scrollWidth > node.clientWidth + 1);
  expect(clipped).toBe(false);
  await option.click(); await expect(select).toHaveText("番号の規則：編・章・節・款・目・条");
  await expectNoPageOverflow(page);
  await select.screenshot({path: test.info().outputPath("section-rules-mode.png")});
});


test("文書の要約は Wiki の構築の直前にあり、有効・無効を保存できる", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const patches = await mockParserAdaptersWithPostParse(page, { vision_enabled: false, field_extraction_enabled: false, navigation_summary_enabled: false });
  await mockExtractionFields(page); await mockFeaturePrompts(page);
  await page.goto("/settings/parser-adapters#post-parse-document-summary");
  const item = page.locator("#post-parse-document-summary");
  await expect(item.getByRole("heading", { name: "6. 文書の要約", exact: true })).toBeVisible();
  await expect(item.locator("xpath=following-sibling::li[1]").getByRole("heading", { name: "7. Wiki の構築" })).toBeVisible();
  await expect(item.getByText(/1 文書に 1 回/)).toBeVisible();
  // 保存値が無い応答（既定）は有効。
  const toggle = item.getByRole("switch", { name: "文書の要約", exact: true });
  await expect(toggle).toBeChecked();
  await toggle.click();
  await page.getByRole("button", { name: "解析後の処理を保存", exact: true }).click();
  await expect.poll(() => patches.at(-1)?.document_summary_enabled).toBe(false);
  await page.reload();
  await expect(toggle).not.toBeChecked();
  await expectNoPageOverflow(page);
  await item.scrollIntoViewIfNeeded();
  await item.screenshot({ path: testInfo.outputPath(`post-parse-document-summary-${testInfo.project.name}.png`) });
});

test("章節の要約は実効の対象数上限を示し不要な比較文を出さない", { tag: "@responsive" }, async ({ page }) => {
  await mockParserAdaptersWithPostParse(page, {vision_enabled: false, field_extraction_enabled: false, navigation_summary_enabled: false});
  await mockExtractionFields(page); await mockFeaturePrompts(page);
  await page.goto("/settings/parser-adapters");
  await expect(page.getByText(/先頭から 37 件の章節までです/)).toBeVisible();
});

// #6273: 編集できるのは「プロンプト」と「共通の読み取り指示」だけ。固定の指示と出力形式は、送る順に見出しを付けて
// 1 つの読み取り専用の欄にまとめる。
test("画像の共通の読み取り指示は保存・再読込でき、固定の指示は 1 つの読み取り専用の欄にまとまる", { tag: "@responsive" }, async ({ page }) => {
  await mockParserAdaptersWithPostParse(page, { vision_enabled: false, field_extraction_enabled: false, navigation_summary_enabled: false });
  await mockExtractionFields(page);
  const fixed = [
    ["system", "システムプロンプト（常に）"],
    ["picture", "図・画像の指示（対象が図・画像のとき）"],
    ["table", "表の指示（対象が表のとき）"],
    ["contextImage", "周辺の画像の読み方（周辺の画像を添えるとき）"],
    ["contextRecords", "周辺の記録の読み方（見出し・章節・前後の記録・表・OCR の文があるとき）"],
    ["sourceShapes", "原ファイルの図形の読み方（原ファイルの図形と接続線があるとき）"],
  ] as const;
  const saved = new Map<string, string>();
  const requests: string[] = [];
  const builtin = "## Step 1: 合成の既定指示";
  const rulesKey = "picture_description.rules";
  await page.route("**/api/settings/answer-prompts**", async (route) => {
    const method = route.request().method();
    const key = decodeURIComponent(new URL(route.request().url()).pathname.split("/").at(-1)!);
    if (method === "PUT") saved.set(key, route.request().postDataJSON().content);
    if (method === "DELETE") saved.delete(key);
    if (method !== "GET") requests.push(`${method}:${key}`);
    const part = (id: string, prompt_key: string | null = null) => ({ id, content: `## Step 1: 合成の${id}の指示`, prompt_key });
    await route.fulfill({ json: { data: {
      prompts: ["image_retrieval", rulesKey].map(key => ({ etag: editVersion(saved.get(key) ?? null), key, content: saved.get(key) ?? builtin, default_content: builtin, customized: saved.has(key), required_placeholders: [], updated_at: null })),
      // 送る順: system → テンプレート → 共通の読み取り指示 → 対象の指示 → 周辺の読み方 → 出力形式（backend の readonly_prompt_stages）。
      stages: [{ id: "picture_description", phase: "ingestion", prompts: [
        part("system"), part("template", "image_retrieval"), { ...part("rules", rulesKey), content: saved.get(rulesKey) ?? builtin },
        ...fixed.slice(1).map(([id]) => part(id)), part("contract"),
      ] }],
    }, error_messages: [], warning_messages: [] } });
  });
  async function openInstructions() {
    await page.goto("/settings/parser-adapters");
    const vision = page.locator("#post-parse-vision");
    await vision.locator("summary", { hasText: "図・画像の読み取りプロンプト" }).click();
    await vision.locator("summary", { hasText: "図・画像の指示と出力形式" }).click();
    return vision.getByTestId("vision-prompt-parts");
  }
  const custom = "## Step 1: 保存する合成の読み取り指示";
  let instructions = await openInstructions();
  // 編集欄は共通の読み取り指示の 1 つだけ（入力テンプレートは「プロンプト」の欄）。
  await expect(instructions.locator("textarea:not([readonly])")).toHaveCount(1);
  const rules = instructions.getByRole("textbox", { name: "共通の読み取り指示", exact: true });
  const actions = rules.locator("xpath=ancestor::div[.//*[@role='group']][1]").getByRole("group");
  await rules.fill(custom);
  await actions.getByRole("button", { name: "プロンプトを保存", exact: true }).click();
  await expect.poll(() => saved.get(rulesKey)).toBe(custom);

  instructions = await openInstructions();
  await expect(rules).toHaveValue(custom);
  await rules.fill("破棄する内容");
  await actions.getByRole("button", { name: "変更を破棄", exact: true }).click();
  await expect(rules).toHaveValue(custom);
  const count = requests.length;
  await actions.getByRole("button", { name: "既定に戻す", exact: true }).click();
  await expect(rules).toHaveValue(builtin);
  expect(requests).toHaveLength(count);
  await actions.getByRole("button", { name: "プロンプトを保存", exact: true }).click();
  await expect.poll(() => saved.has(rulesKey)).toBe(false);
  await expect(rules).toHaveValue(builtin);
  expect(requests).toEqual([`PUT:${rulesKey}`, `DELETE:${rulesKey}`]);

  // 固定の指示と出力形式は 1 つの読み取り専用の欄に、送る順に見出しを付けて並ぶ。編集欄の部品は見出しだけ。
  const combined = instructions.getByRole("textbox", { name: "読み取り専用の指示（処理の順）", exact: true });
  await expect(combined).toHaveAttribute("readonly", "");
  const text = await combined.inputValue();
  // 部品の見出しは本文の見出し（## Step 1: …）と違う形で、罫線の文字で挟む。部品と部品の間は空行 1 つ。
  const headings = [
    "━━ システムプロンプト（常に） ━━",
    "━━ 入力テンプレート（「プロンプト」の欄の内容） ━━",
    "━━ 共通の読み取り指示（編集欄の内容） ━━",
    ...fixed.slice(1).map(([, heading]) => `━━ ${heading} ━━`),
    "━━ 出力形式と上限（常に） ━━",
  ];
  expect(text.split("\n").filter((line) => line.startsWith("━━"))).toEqual(headings);
  expect(text).toContain("━━ システムプロンプト（常に） ━━\n## Step 1: 合成のsystemの指示\n\n━━ 入力テンプレート");
  expect(text).not.toMatch(/\n\n\n/);
  for (const [id] of [...fixed, ["contract"]]) expect(text).toContain(`## Step 1: 合成の${id}の指示`);
  // 編集欄の部品の本文は、まとめた欄に重ねない。
  expect(text).not.toContain("合成のtemplateの指示");
  expect(text).not.toContain("合成のrulesの指示");
  expect(text).not.toContain(builtin);
  await expect(instructions.getByText("既定値", { exact: true })).toHaveCount(0);
  await expectNoPageOverflow(page);
  await instructions.locator("summary").first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath("vision-editable-instructions.png") });
  await combined.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath("vision-fixed-readonly.png") });
});

// 全体の既定だけを保存し、既存の解析版を同じ用途に読み替えない。
test("画像の用途は全体の既定を保存し再読込できる", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const patches = await mockParserAdaptersWithPostParse(page, { vision_enabled: true, field_extraction_enabled: false, navigation_summary_enabled: false });
  await mockExtractionFields(page);
  await page.goto("/settings/parser-adapters");
  const purpose = page.getByRole("combobox", {name: "画像の用途", exact: true});
  await expect(purpose).toContainText("実データ・記録");
  await purpose.click();
  await page.getByRole("option", {name: "画面例・説明用", exact: true}).click();
  const save = page.getByRole("button", {name: "解析後の処理を保存", exact: true});
  await save.click();
  await expect.poll(() => patches.at(-1)?.vision_image_purpose).toBe("example");
  await page.reload();
  await expect(purpose).toContainText("画面例・説明用");
  for (const scheme of ["light", "dark"] as const) {
    await useTheme(page, scheme);
    await purpose.scrollIntoViewIfNeeded();
    await expect(page.getByText(/次の再解析から反映されます/)).toBeVisible();
    await expectNoPageOverflow(page);
    await purpose.locator("..").screenshot({path: testInfo.outputPath(`image-purpose-${testInfo.project.name}-${scheme}.png`)});
  }
});

// 解析エンジンの選択・解析後の処理・接続・章節の抽出規則は、版も保存も別（#7588）。
const conflictSettings = (data: ParserAdapterMock = {}) =>
  parserAdapterEnvelope({
    adapter_backend: "docling",
    effective_order: ["docling"],
    config_source: "runtime",
    vision_enabled: false,
    field_extraction_enabled: false,
    navigation_summary_enabled: false,
    adapters: [
      { ...disabledAdapter("docling"), enabled: true, selected: true, installed: true, status: "active" },
      { ...disabledAdapter("unstructured"), installed: true, status: "available" },
      disabledAdapter("dots_ocr"),
    ],
    ...data,
  });

async function openConflictSettings(page: Page) {
  await mockFeaturePrompts(page);
  await mockExtractionFields(page);
  const sectionRules = await mockSectionRules(page);
  await page.route("**/api/settings/parser-adapters", (route) => route.fulfill({ json: conflictSettings() }));
  await page.goto("/settings/parser-adapters");
  return sectionRules;
}

test("ほかの人が先に保存していたら、解析エンジンの選択を上書きせず、最新を読み込む", { tag: "@responsive" }, async ({ page }) => {
  await openConflictSettings(page);
  const docling = page.getByRole("radio", { name: "Docling", exact: true });
  const dots = page.getByRole("radio", { name: /Dots\.OCR/ });
  const unstructured = page.getByRole("radio", { name: /Unstructured/ });
  await expect(docling).toBeChecked();
  await dots.check();
  const latest = conflictSettings({
    adapter_backend: "unstructured",
    effective_order: ["unstructured"],
    adapters: [
      { ...disabledAdapter("docling"), installed: true, status: "available" },
      { ...disabledAdapter("unstructured"), enabled: true, selected: true, installed: true, status: "active" },
      disabledAdapter("dots_ocr"),
    ],
  });
  await expectEditConflict(page, {
    url: "**/api/settings/parser-adapters",
    latest,
    version: latest.data.etag,
    save: page.getByRole("group", { name: "文書解析の設定の操作" }).getByRole("button", { name: "保存", exact: true }),
    testId: "parser-adapters-save-error",
    kept: () => expect(dots).toBeChecked(),
    reloaded: () => expect(unstructured).toBeChecked(),
  });
});

test("ほかの人が先に保存していたら、解析後の処理を上書きせず、最新を読み込む", { tag: "@responsive" }, async ({ page }) => {
  await openConflictSettings(page);
  const vision = page.getByRole("switch", { name: "図・画像を AI で読み取る", exact: true });
  const summary = page.getByRole("switch", { name: "章節の要約", exact: true });
  await vision.click();
  const latest = conflictSettings({ navigation_summary_enabled: true });
  await expectEditConflict(page, {
    url: "**/api/settings/parser-adapters",
    latest,
    version: latest.data.post_parse_etag,
    save: page.getByRole("button", { name: "解析後の処理を保存", exact: true }),
    testId: "post-parse-save-error",
    kept: async () => {
      await expect(vision).toBeChecked();
      await expect(summary).not.toBeChecked();
    },
    reloaded: async () => {
      await expect(vision).not.toBeChecked();
      await expect(summary).toBeChecked();
    },
  });
});

test("ほかの人が先に保存していたら、外部の解析の接続を上書きせず、最新を読み込む", { tag: "@responsive" }, async ({ page }) => {
  await openConflictSettings(page);
  await dotsSettingsButton(page).click();
  const model = dotsSheet(page).getByLabel("Model");
  await model.fill("synthetic/mine");
  const latest = conflictSettings({ connections: [{ ...defaultConnections()[0], model: "synthetic/theirs" }] });
  await expectEditConflict(page, {
    url: "**/api/settings/parser-adapters",
    latest,
    version: latest.data.connections[0].etag,
    save: dotsSheetActions(page).getByRole("button", { name: "保存", exact: true }),
    testId: "external-parser-dots_ocr-save-error",
    kept: () => expect(model).toHaveValue("synthetic/mine"),
    reloaded: () => expect(model).toHaveValue("synthetic/theirs"),
  });
});

test("ほかの人が先に保存していたら、章節の抽出規則を上書きせず、最新を読み込む", { tag: "@responsive" }, async ({ page }) => {
  const sectionRules = await openConflictSettings(page);
  const editor = page.getByTestId("section-rules-editor");
  const mode = editor.getByRole("combobox", { name: "方式" });
  const original = (await mode.textContent())!;
  await mode.click();
  await page.getByRole("option", { name: "番号の規則：編・章・節・款・目・条" }).click();
  const latest = sectionRules.envelope("numbered");
  await expectEditConflict(page, {
    url: "**/api/settings/section-rules",
    latest,
    version: latest.data.etag,
    save: editor.getByRole("button", { name: "保存", exact: true }),
    testId: "section-rules-save-error",
    kept: () => expect(mode).toContainText("編・章・節・款・目・条"),
    reloaded: async () => {
      await expect(mode).not.toContainText("編・章・節・款・目・条");
      await expect(mode).not.toHaveText(original);
    },
  });
});
