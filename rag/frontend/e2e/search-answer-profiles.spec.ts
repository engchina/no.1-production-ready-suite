import { editThreeLineProse } from "./_multiline-prose";
import AxeBuilder from "@axe-core/playwright";

import { findFieldLoadFailureViolations } from "../../../platform/packages/ui/e2e/field-load-failure";
import { expectGrowingList } from "./_list-viewport";
import { expect, type Page, test } from "./fixtures/test";
import {
  findClippedPlaceholders,
  findFloatingFormActionBars,
  findNarrowFieldTexts,
  jumpToPage,
} from "../../../platform/packages/ui/e2e/layout-checks";
import {
  expectNoPageOverflow,
  expectSearchablePanelFits,
  mockAuthUser,
  mockDatabaseReady,
  mockLocalAuth,
  openSearchableMultiSelect,
  searchableMultiSelectTrigger,
  selectSearchAnswerProfile,
} from "./_helpers";

/** プロファイルが継承する言語資源（上書きできる項目と値。#7637）。 */
const INHERITED_LANGUAGE_PACK = "**/api/search-answer-profiles/inherited-language-pack";
/** 検索・回答プロファイルの query が持つ欄（ほかの欄は backend が検証エラーにする。#4784）。 */
const PROFILE_QUERY_FIELDS = ["max_anchors_per_document", "support_guide_enabled", "wiki_search_enabled", "graph_search_enabled"];

// #3719: 空・単一ページでも表示し、3一覧のページ操作と作業状態を確かめる。
for (const [tab, paginationId, kind] of [
  ["登録済み Q&A", "approved-faq-pagination", "faq"],
  ["用語・同義語", "runtime-knowledge-terms-pagination", "terms"],
  ["業務ガイド", "support-guides-pagination", "guides"],
]) {
  test(`知識一覧のページング: ${tab}`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    await mockDefaultSearchAnswerProfile(page, () => {});
    let count = 0;
    const rows = () => Array.from({ length: count }, (_, index) => {
      const name = `項目 ${String(index + 1).padStart(3, "0")}`;
      return {
        id: `item-${index}`, question: name, answer: "合成の回答",
        term: name, aliases: [], description: "合成の説明", title: name, content: "合成の指示",
        triggers: [], status: kind === "guides" ? "active" : "approved",
        guide_id: `guide-${index}`, published_revision: null, draft_revision: 1,
        has_unpublished_changes: true, updated_at: "2026-10-01T00:00:00Z", updated_by: null,
      };
    });
    const response = (data: unknown) => ({ json: { data, error_messages: [], warning_messages: [] } });
    await page.route("**/api/search-answer-profiles/bv-default/approved-faq", (route) =>
      route.fulfill(response({ records: kind === "faq" ? rows() : [], enabled: true, min_score: 0.92, max_suggestions: 3 })));
    await page.route("**/api/search-answer-profiles/bv-default/runtime-knowledge", (route) =>
      route.fulfill(response({ terms: kind === "terms" ? rows() : [] })));
    await page.route("**/api/search-answer-profiles/bv-default/support-guides**", (route) =>
      route.fulfill(response(rows())));
    const open = async () => { await page.getByRole("tab", { name: tab, exact: true }).click(); };
    await page.goto("/search-answer-profiles?id=bv-default");
    await open();
    const pagination = page.getByTestId(paginationId);
    await expect(pagination).toContainText("0–0 / 0 件");
    await expect(pagination.getByRole("button", { name: "前へ", exact: true })).toBeDisabled();
    await expect(pagination.getByRole("button", { name: "次へ", exact: true })).toBeDisabled();
    await pagination.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`${kind}-empty.png`) });

    count = 210;
    await page.reload();
    await open();
    const panel = page.getByRole("tabpanel");
    await expect(pagination).toContainText("1–100 / 210 件");
    await expect(panel.getByRole("rowheader")).toHaveCount(100);
    await expect(panel.getByRole("rowheader").first()).toHaveText(/^項目 001/); // 登録済み Q&A は質問の下に対象・承認を出す（#4621）
    await jumpToPage(pagination, 3);
    await expect(pagination).toContainText("201–210 / 210 件");
    await expect(panel.getByRole("rowheader")).toHaveCount(10);
    await expect(panel.getByRole("rowheader").first()).toHaveText(/^項目 201/);
    await expect(pagination.getByRole("button", { name: "次へ", exact: true })).toBeDisabled();
    await page.reload();
    await open();
    await expect(pagination).toContainText("201–210 / 210 件");
    await pagination.getByRole("combobox", { name: "表示件数", exact: true }).click();
    await page.getByRole("option", { name: "10 件", exact: true }).click();
    await expect(pagination).toContainText("1–10 / 210 件");
    await expect(panel.getByRole("rowheader")).toHaveCount(10);
    await pagination.getByRole("button", { name: "次へ", exact: true }).click();
    await expect(pagination).toContainText("11–20 / 210 件");
    await expect(panel.getByRole("rowheader").first()).toHaveText(/^項目 011/);
    await pagination.getByRole("button", { name: "前へ", exact: true }).click();
    await expect(pagination).toContainText("1–10 / 210 件");
    await page.screenshot({ path: testInfo.outputPath(`${kind}-paging.png`) });
    // 名前・質問の見出しで全件を並べ替え、1 ページ目へ戻す。再読込しても残る（#7461）。
    const nameHeader = panel.getByRole("columnheader").first();
    await pagination.getByRole("button", { name: "次へ", exact: true }).click();
    if (kind !== "guides") {
      await expect(nameHeader).toHaveAttribute("aria-sort", "none");
      await nameHeader.getByRole("button").click();
    }
    await expect(nameHeader).toHaveAttribute("aria-sort", "ascending");
    await nameHeader.getByRole("button").click();
    await expect(nameHeader).toHaveAttribute("aria-sort", "descending");
    await expect(pagination).toContainText("1–10 / 210 件");
    await expect(panel.getByRole("rowheader").first()).toHaveText(/^項目 210/);
    await page.reload();
    await open();
    await expect(panel.getByRole("rowheader").first()).toHaveText(/^項目 210/);
    await expectNoPageOverflow(page);

    count = 1;
    await page.reload();
    await open();
    await expect(pagination).toContainText("1–1 / 1 件");
    await expect(panel.getByRole("rowheader")).toHaveCount(1);
    await expect(pagination.getByRole("button", { name: "次へ", exact: true })).toBeDisabled();
  });
}

test.beforeEach(async ({ page }) => {
  await mockDatabaseReady(page);
  await mockLocalAuth(page);
  await mockKnowledgeBases(page);
});

test("言語資源の上書き（検索・回答の項目だけ）を検索・回答プロファイルに保存できる (#2181)", { tag: "@responsive" }, async ({
  page,
}) => {
  let updateBody = null as Record<string, unknown> | null;
  await mockDefaultSearchAnswerProfile(page, (body) => {
    updateBody = body;
  });
  const fields = [
    { section: "question_cues", key: "subquestion_reference_followers", kind: "words", choices: [], ingest: false, max_chars: 40 },
    { section: "answer_check_cues", key: "related_stopwords", kind: "words", choices: [], ingest: false, max_chars: 40 },
  ];
  const values = {
    question_cues: { subquestion_reference_followers: ["の欄"] },
    answer_check_cues: { related_stopwords: ["なぜ", "原因"] },
  };
  await page.route(INHERITED_LANGUAGE_PACK, (route) =>
    route.fulfill({
      json: { data: { fields, values }, error_messages: [], warning_messages: [] },
    }),
  );
  await page.goto("/search-answer-profiles?id=bv-default");
  const section = page.getByTestId("search-answer-profile-language-pack");
  await expect(section).not.toHaveAttribute("open");
  await section.locator("summary").click();
  await expect(section).toHaveAttribute("open", "");
  // 返した項目の節だけを出す（上書きできる項目を選ぶのは backend。#7637）。
  await expect(section.getByRole("tablist", { name: "言語資源の使い道", exact: true }).getByRole("tab")).toHaveText([
    "質問を読む",
    "回答を確かめて表す",
  ]);
  await expect(section.getByLabel("小問の印の後の言及の語", { exact: true })).toHaveValue("の欄");
  await expect(section.getByText("回答の過程の見出し")).toHaveCount(0);
  await expectNoPageOverflow(page);
  await page.screenshot({ path: test.info().outputPath("language-pack-profile-sections.png"), fullPage: true });
  await section.getByRole("tab", { name: "回答を確かめて表す", exact: true }).click();
  const cause = section.getByLabel("関連の原文で使わない語", { exact: true });
  await expect(cause).toHaveValue("なぜ\n原因");
  await cause.fill("なぜ\n原因\n理屈");
  await expect(section.getByText("上書き 1 項目")).toBeVisible();
  await expect(section.getByText("全体の既定から変更")).toBeVisible();
  await page.getByRole("textbox", { name: "説明", exact: true }).fill("全社共通の検索設定");
  await page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true }).click();
  await expect
    .poll(() => (updateBody?.config as { language_pack?: unknown } | undefined)?.language_pack)
    .toEqual({ answer_check_cues: { related_stopwords: ["なぜ", "原因", "理屈"] } });
  await section.locator("summary").click();
  await expect(cause).not.toBeVisible();
  await page.screenshot({ path: test.info().outputPath("language-overrides-collapsed.png"), fullPage: true });
  await section.locator("summary").click();
  await expect(cause).toHaveValue("なぜ\n原因\n理屈");
  await page.screenshot({ path: test.info().outputPath("language-overrides-expanded.png"), fullPage: true });
  await expectNoPageOverflow(page);
});

for (const viewport of [
  { name: "desktop", width: 1280, height: 760 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`検索・回答プロファイルの作成エディタは設定を表示し横崩れしない (${viewport.name})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockSearchAnswerProfiles(page, []);

    await page.goto("/search-answer-profiles?id=new");

    await expect(page.getByRole("heading", { name: "検索・回答プロファイルを作成" })).toBeVisible();
    // A 型のエディタの「一覧へ戻る」は左上（パンくずは出さない。page-archetypes.md §1 A、#618）。
    await expect(page.getByTestId("editor-back")).toHaveText("一覧へ戻る");
    await expect(page.getByTestId("editor-back")).toHaveAccessibleName(/の一覧へ戻る$/);
    await expect(page.getByRole("navigation", { name: "パンくず" })).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "名前", exact: true })).toBeVisible();
    await expect(page.getByText("参照するナレッジベース", { exact: false }).first()).toBeVisible();
    // ナレッジベースはボタンで開いた popover の候補として現れる。
    await openSearchableMultiSelect(page, "参照するナレッジベース");
    await expect(page.getByRole("option", { name: /社内規程/ })).toBeVisible();
    const settings = page.locator("fieldset").filter({ hasText: "検索・回答設定" });
    // 検索方法・検索オプション・根拠確認・回答スタイル・回答プロンプト（system prompt・既定言語）は削除した(#595)。
    // 「1 つの文書から採る根拠の上限」は画面に出さない（#5443）。
    await expect(settings.getByRole("heading", { level: 3 })).toHaveText([
      "回答モデル",
      "業務ガイドを使用する",
      // Wiki の検索の経路（#4941）。KB の構築とは別の指定。
      "Wiki を使用する",
      "Graph 検索を使用する",
    ]);
    await expect(settings.getByRole("heading", { name: "検索インデックス" })).toHaveCount(0);
    // 品質評価は検索・回答プロファイルで上書きしない(評価はグローバル設定だけで決まる。#301)。
    await expect(settings.getByRole("heading", { name: "品質評価" })).toHaveCount(0);
    // 全文検索の分割方式は 1 つにまとめ、選択を削除した(#588)。
    await expect(settings.getByRole("heading", { name: "全文検索の分割方式" })).toHaveCount(0);
    await expect(settings.getByRole("combobox", { name: "全文検索の分割方式" })).toHaveCount(0);
    // 回答エンジンの選択は削除した(#594)。
    await expect(settings.getByRole("combobox", { name: "回答エンジン" })).toHaveCount(0);
    // 継承 / 上書きを選ぶのは回答モデルの選択欄だけ（文書ごとの根拠上限は画面に出さない。#5443）。
    await expect(settings.getByRole("button", { name: "全体の既定を継承" })).toHaveCount(1);
    await expect(settings.getByRole("button", { name: "検索・回答プロファイルで上書き" })).toHaveCount(1);
    await expect(settings.getByRole("button", { name: "使わない" })).toHaveCount(0);
    await expect(page.getByLabel("回答の役割・口調")).toHaveCount(0);
    await expect(page.getByLabel("既定の回答言語")).toHaveCount(0);
    await expect(settings.getByTestId("answer-prompt-unused-note")).toHaveCount(0);
    await expect(settings).not.toContainText("DocRAG");
    await expectNoPageOverflow(page);
  });
}

test("検索・回答プロファイルを作成すると参照 KB と方針を含めて POST し、作成した検索・回答プロファイルのエディタへ置き換えて移る", async ({
  page,
}) => {
  let createBody = null as Record<string, unknown> | null;
  await mockSearchAnswerProfiles(page, [], (body) => {
    createBody = body;
  });

  await page.goto("/search-answer-profiles");
  await page.getByRole("button", { name: "新規作成" }).click();
  await expect(page).toHaveURL(/\/search-answer-profiles\?id=new$/);

  await openSearchableMultiSelect(page, "参照するナレッジベース");
  await page.getByRole("option", { name: /社内規程/ }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("textbox", { name: "名前", exact: true }).fill("経理ビュー");
  await page.getByRole("textbox", { name: "説明", exact: true }).fill("経理規程の問い合わせに回答します");
  await expect(page.getByRole("heading", { name: "安全チェック", level: 3 })).toHaveCount(0);
  await page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "作成", exact: true }).click();

  await expect
    .poll(() => (createBody?.config as { knowledge_base_ids?: string[] })?.knowledge_base_ids)
    .toEqual(["kb-1"]);
  expect(createBody?.name).toBe("経理ビュー");
  expect(createBody?.description).toBe("経理規程の問い合わせに回答します");
  expect(
    (createBody?.config as { query?: { guardrail_policy?: string } })?.query?.guardrail_policy
  ).toBeUndefined();
  // 削除した項目（#595）は送らない。
  const config = (createBody?.config ?? {}) as Record<string, unknown>;
  expect("system_prompt" in config).toBe(false);
  expect("default_language" in config).toBe(false);
  for (const removed of ["retrieval_strategy", "post_retrieval_pipeline", "generation_profile"]) {
    expect(removed in ((config.query as Record<string, unknown>) ?? {})).toBe(false);
  }
  // 配信モード（serving_mode）は持たない（文書の全 active レシピを常に融合する。#1331）。
  expect("serving_mode" in config).toBe(false);

  // 作成に成功したら作成した検索・回答プロファイルのエディタへ replace で移る（戻るで空の新規フォームへ戻らない）。
  await expect(page).toHaveURL(/\/search-answer-profiles\?id=bv-new$/);
  await expect(page.getByRole("heading", { name: "経理ビュー", level: 1 })).toBeVisible();
  await expect(page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/search-answer-profiles$/);
  await expect(page.getByRole("button", { name: "新規作成" })).toBeVisible();
});

test("個別設定は残した項目だけを保存する", { tag: "@responsive" }, async ({ page }, testInfo) => {
  let body = null as Record<string, unknown> | null;
  await mockSearchAnswerProfiles(page, [], (value) => { body = value; });
  await page.goto("/search-answer-profiles?id=new");
  await openSearchableMultiSelect(page, "参照するナレッジベース");
  await page.getByRole("option", { name: /社内規程/ }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("textbox", { name: "名前", exact: true }).fill("プロファイル A");
  await page.getByRole("textbox", { name: "説明", exact: true }).fill("合成の設定の検証用");
  const model = page.getByRole("heading", { name: "回答モデル", level: 3 }).locator("..");
  await model.getByRole("button", { name: "検索・回答プロファイルで上書き" }).click();
  await model.locator("#search-answer-profile-answer-model").click();
  await page.getByRole("option", { name: "モデル B", exact: true }).click();
  await page.getByRole("switch", { name: "業務ガイドを使用する" }).click();
  await page.getByTestId("search-answer-profile-guide-matching").screenshot({ path: testInfo.outputPath("guide-usage-switch.png") });
  await page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "作成", exact: true }).click();
  await expect.poll(() => body?.name).toBe("プロファイル A");
  const config = body?.config as { answer_model_id?: string; query?: Record<string, unknown> };
  expect(config.answer_model_id).toBe("model-b");
  expect(config.query).not.toHaveProperty("max_anchors_per_document");
  expect(config.query?.support_guide_enabled).toBe(true);
  expect(Object.keys(config.query ?? {}).filter((key) => !PROFILE_QUERY_FIELDS.includes(key))).toEqual([]);
});

test("回答モデルを選んで保存し、出力の検査を通らなかったときのモデルは選ばせない (#5463)", { tag: "@responsive" }, async ({ page }, testInfo) => {
  let body = null as Record<string, unknown> | null;
  await mockSearchAnswerProfiles(page, [], (value) => { body = value; });
  await page.goto("/search-answer-profiles?id=new");
  await openSearchableMultiSelect(page, "参照するナレッジベース");
  await page.getByRole("option", { name: /社内規程/ }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("textbox", { name: "名前", exact: true }).fill("プロファイル A");
  await page.getByRole("textbox", { name: "説明", exact: true }).fill("合成の設定の検証用");
  const model = page.getByRole("heading", { name: "回答モデル", level: 3 }).locator("..");
  await model.getByRole("button", { name: "検索・回答プロファイルで上書き" }).click();
  await model.locator("#search-answer-profile-answer-model").click();
  await page.getByRole("option", { name: "モデル A", exact: true }).click();
  // 回答は 1 つのモデルだけで行う（2 つ目のモデルで回答し直す設定は無い）。
  await expect(page.getByRole("heading", { name: "出力の検査を通らなかったときのモデル" })).toHaveCount(0);
  await expect(page.locator("#search-answer-profile-escalation-model")).toHaveCount(0);
  await model.screenshot({ path: testInfo.outputPath("answer-model.png") });
  await expectNoPageOverflow(page);
  await page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "作成", exact: true }).click();
  await expect.poll(() => body?.name).toBe("プロファイル A");
  const config = body?.config as Record<string, unknown>;
  expect(config.answer_model_id).toBe("model-a");
  expect(config).not.toHaveProperty("escalation_model_id");
});

test("モデル・継承する窓口・言語資源の読み取りの失敗は、それぞれの欄の直下に欄ごとの文と再試行を出す (#4817)", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockSearchAnswerProfiles(page, []);
  let fail = true;
  const failure = (message: string) => ({
    status: 500,
    json: { data: null, error_messages: [message], warning_messages: [], error_code: "database_read_failed" },
  });
  // 後から登録した route が先に呼ばれる（mockSearchAnswerProfiles の成功の応答を上書きする）。
  await page.route("**/api/search-answer-profiles/answer-models", (route) =>
    fail ? route.fulfill(failure("登録モデルを読み取れませんでした。")) : route.fallback()
  );
  const ok = (data: unknown) => ({ json: { data, error_messages: [], warning_messages: [] } });
  await page.route("**/api/search-answer-profiles/inherited-contact", (route) =>
    route.fulfill(fail ? failure("窓口の設定を読み取れませんでした。") : ok({ enabled: true, contact: "窓口 A" }))
  );
  await page.route(INHERITED_LANGUAGE_PACK, (route) =>
    route.fulfill(
      fail
        ? failure("言語資源を読み取れませんでした。")
        : ok({ fields: [], values: {} })
    )
  );
  await page.goto("/search-answer-profiles?id=new");

  const answerModel = page.getByTestId("search-answer-profile-answer-model-load-failed");
  await expect(answerModel.getByRole("alert")).toHaveText("回答モデルの候補を読み込めませんでした。", { timeout: 15_000 });
  // 欄の説明はそのまま出す（読み取りの失敗を説明の文に差し替えない）。
  await expect(page.getByText("質問でモデルを選んだ場合は、その選択を優先します。")).toBeVisible();
  const contact = page.getByTestId("search-answer-profile-contact-load-failed");
  await expect(contact.getByRole("alert")).toHaveText("継承するシステム設定の窓口を読み込めませんでした。");
  await expect(page.locator("#search-answer-profile-contact-override")).toBeEditable();
  expect(await findFieldLoadFailureViolations(page, { expectCount: 3 })).toEqual([]);
  await answerModel.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: testInfo.outputPath(`profile-models-load-failed-${testInfo.project.name}.png`) });
  await contact.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: testInfo.outputPath(`profile-contact-load-failed-${testInfo.project.name}.png`) });

  // 初期状態のまま言語資源の失敗と再試行が見える。Disclosureを先に開く必要はない。
  const languagePack = page.getByTestId("search-answer-profile-language-pack-load-failed");
  await expect(languagePack.getByRole("alert")).toHaveText("言語資源の上書きの欄を読み込めませんでした。");
  expect(await findFieldLoadFailureViolations(page, { expectCount: 3 })).toEqual([]);
  await expectNoPageOverflow(page);
  await languagePack.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: testInfo.outputPath(`profile-language-pack-load-failed-${testInfo.project.name}.png`) });

  // 再試行で読み取れたら、失敗の表示を消す。
  fail = false;
  await answerModel.getByRole("button", { name: "再試行" }).click();
  await expect(answerModel).toHaveCount(0);
  await contact.getByRole("button", { name: "再試行" }).click();
  await expect(contact).toHaveCount(0);
  await languagePack.getByRole("button", { name: "再試行" }).click();
  await expect(languagePack).toHaveCount(0);
});

test("業務ガイドは既定 OFF の単一スイッチで保存・再表示する", { tag: "@responsive" }, async ({ page }, testInfo) => {
  let body = null as Record<string, unknown> | null;
  await mockDefaultSearchAnswerProfile(page, (value) => { body = value; });
  await page.goto("/search-answer-profiles?id=bv-default");
  const panel = page.getByTestId("search-answer-profile-guide-matching");
  const toggle = panel.getByRole("switch", { name: "業務ガイドを使用する" });
  const save = page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(panel).toContainText("質問に合う業務ガイドの手順に沿って回答します");
  await expect(panel.getByRole("switch")).toHaveCount(1);
  await expect(page.getByRole("group", { name: "業務ガイドの手順ごとに探す", exact: true })).toHaveCount(0);
  await page.getByRole("textbox", { name: "説明", exact: true }).fill("合成の設定の検証用");
  for (const enabled of [true, false]) {
    await toggle.click();
    await save.click();
    await expect.poll(() => (body?.config as { query?: { support_guide_enabled?: boolean } })?.query?.support_guide_enabled).toBe(enabled);
    await page.reload();
    await expect(toggle).toHaveAttribute("aria-checked", String(enabled));
    await expect(panel.getByText(/^(ON|OFF)$/)).toHaveCount(0);
    await panel.screenshot({ path: testInfo.outputPath(`guide-usage-${enabled ? "on" : "off"}.png`) });
    await expectNoPageOverflow(page);
  }
});

test("Wiki の使用は既定 OFF の単一スイッチで保存・再表示する (#4941)", { tag: "@responsive" }, async ({ page }, testInfo) => {
  let body = null as Record<string, unknown> | null;
  await mockDefaultSearchAnswerProfile(page, (value) => { body = value; });
  await page.goto("/search-answer-profiles?id=bv-default");
  const panel = page.getByTestId("search-answer-profile-wiki-search");
  const toggle = panel.getByRole("switch", { name: "Wiki を使用する" });
  const save = page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(toggle).toHaveAccessibleDescription(/公開済み Wiki の関連する原文を回答の根拠に加えます/);
  await expect(toggle).toHaveAccessibleDescription(/「拡張あり」の RAG 検索・品質評価/);
  await page.getByRole("textbox", { name: "説明", exact: true }).fill("合成の設定の検証用");
  for (const enabled of [true, false]) {
    await toggle.click();
    await save.click();
    await expect.poll(() => (body?.config as { query?: { wiki_search_enabled?: boolean } })?.query?.wiki_search_enabled).toBe(enabled);
    await page.reload();
    await expect(toggle).toHaveAttribute("aria-checked", String(enabled));
    await expect(panel.getByText(/^(ON|OFF)$/)).toHaveCount(0);
    await panel.screenshot({ path: testInfo.outputPath(`wiki-search-${enabled ? "on" : "off"}.png`) });
    await expectNoPageOverflow(page);
  }
});

test("グラフ検索は既定 OFF の単一スイッチで保存・再表示する (#6490)", { tag: "@responsive" }, async ({ page }, testInfo) => {
  let body = null as Record<string, unknown> | null;
  await mockDefaultSearchAnswerProfile(page, (value) => { body = value; });
  await page.goto("/search-answer-profiles?id=bv-default");
  const panel = page.getByTestId("search-answer-profile-graph-search");
  const toggle = panel.getByRole("switch", { name: "Graph 検索を使用する" });
  const save = page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(toggle).toHaveAccessibleDescription(/2 段階までたどり/);
  await expect(toggle).toHaveAccessibleDescription(/公開中の Graph があれば/);
  await page.getByRole("textbox", { name: "説明", exact: true }).fill("合成の設定の検証用");
  for (const enabled of [true, false]) {
    await toggle.click();
    await save.click();
    await expect.poll(() => (body?.config as { query?: { graph_search_enabled?: boolean } })?.query?.graph_search_enabled).toBe(enabled);
    await page.reload();
    await expect(toggle).toHaveAttribute("aria-checked", String(enabled));
    await expect(panel.getByText(/^(ON|OFF)$/)).toHaveCount(0);
    await panel.screenshot({ path: testInfo.outputPath(`graph-search-${enabled ? "on" : "off"}.png`) });
    await expectNoPageOverflow(page);
  }
});

// #5848: 追加の指示（質問に足す文・回答の指示に足す文）。検索・回答設定の直後の区画に複数行の入力 2 つ。
for (const viewport of [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`追加の指示は 2 つの欄で保存・再表示し、上限と保存のエラーを欄の下に出す (${viewport.name})`, { tag: "@responsive" }, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    let body = null as Record<string, unknown> | null;
    let saves = 0;
    await mockDefaultSearchAnswerProfile(page, (value) => {
      body = value;
      saves += 1;
    });
    await page.goto("/search-answer-profiles?id=bv-default");
    const section = page.getByTestId("search-answer-profile-extra-instructions");
    await expect(section.getByText("追加の指示", { exact: true })).toBeVisible();
    const suffix = section.getByRole("textbox", { name: "質問に足す文" });
    const instruction = section.getByRole("textbox", { name: "回答の指示に足す文" });
    const save = page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true });
    // 古い保存（欄が無い）は空。空の欄は何も足さない。
    await expect(suffix).toHaveValue("");
    await expect(instruction).toHaveValue("");
    await expect(suffix).toHaveAccessibleDescription(/この文をすべての質問の末尾に足して、検索と回答に使います。/);
    await expect(instruction).toHaveAccessibleDescription(/この文を回答の書き方の指示に足します。\s*検索には使いません。/);
    await expect(suffix).toHaveAccessibleDescription(/0 \/ 500/);
    await expect(instruction).toHaveAccessibleDescription(/0 \/ 2,000/);
    expect(await findClippedPlaceholders(page)).toEqual([]);
    // 区画は「検索・回答設定」の直後・「回答前の確認」の前。
    const tops = await Promise.all(
      [
        page.locator("fieldset").filter({ hasText: "検索・回答設定" }).first(),
        section,
        page.getByTestId("search-answer-profile-clarification"),
      ].map((locator) => locator.evaluate((element) => element.getBoundingClientRect().top))
    );
    expect(tops).toEqual([...tops].sort((left, right) => left - right));

    // 保存して再表示する（複数行のまま）。
    await page.getByRole("textbox", { name: "説明", exact: true }).fill("合成の設定の検証用");
    await suffix.fill("根拠の章の番号を書いてください。");
    await instruction.fill("箇条書きで答えてください。\n結論を先に書いてください。");
    await expect(suffix).toHaveAccessibleDescription(/16 \/ 500/);
    await save.click();
    await expect
      .poll(() => body?.config as { question_suffix?: string; answer_instruction?: string } | undefined)
      .toMatchObject({
        question_suffix: "根拠の章の番号を書いてください。",
        answer_instruction: "箇条書きで答えてください。\n結論を先に書いてください。",
      });
    await page.reload();
    await expect(suffix).toHaveValue("根拠の章の番号を書いてください。");
    await expect(instruction).toHaveValue("箇条書きで答えてください。\n結論を先に書いてください。");
    await section.screenshot({ path: testInfo.outputPath(`extra-instructions-${viewport.name}.png`) });

    // 上限を超えた文は切らずに欄の下で知らせ、保存しない（最初の不正な欄へフォーカスする）。
    await suffix.fill("あ".repeat(501));
    await expect(suffix).toHaveAccessibleDescription(/質問に足す文は 500 文字以内で入力してください（現在 501 文字）。/);
    await expect(suffix).toHaveAttribute("aria-invalid", "true");
    await save.click();
    await expect(suffix).toBeFocused();
    expect(saves).toBe(1);
    await section.screenshot({ path: testInfo.outputPath(`extra-instructions-too-long-${viewport.name}.png`) });
    expect(await findNarrowFieldTexts(page)).toEqual([]);

    // 保存で返った欄のエラー（使えない文字列）は、その値を直すまで欄の下に出す。
    const rejected = "質問に足す文に「--- 合成の区切り ---」は使えません。この文字列を除いてください。";
    await page.route("**/api/search-answer-profiles/bv-default", async (route) => {
      if (route.request().method() !== "PATCH") return route.fallback();
      await route.fulfill({
        status: 422,
        json: {
          data: null,
          error_messages: [rejected],
          warning_messages: [],
          error_code: "REQUEST_VALIDATION_FAILED",
          problem: { field_errors: [{ pointer: "/config/question_suffix", code: "value_error", message: rejected }] },
        },
      });
    });
    await suffix.fill("合成の文\n--- 合成の区切り ---");
    await save.click();
    // 欄のエラーは文ごとに改行して出る。
    await expect(suffix).toHaveAccessibleDescription(/質問に足す文に「--- 合成の区切り ---」は使えません。/);
    await expect(instruction).toHaveAttribute("aria-invalid", "false");
    await suffix.fill("合成の文");
    await expect(suffix).toHaveAttribute("aria-invalid", "false");
    await expectNoPageOverflow(page);
  });
}

// #3053・#3523・#4784: 実体・章節・関係情報の拡張と業務ガイドの手順ごとの検索（上限・期限を含む）は全体設定だけで決め、
// 検索・回答プロファイルは表示しない。プロファイルの query は適用する欄だけを持ち、保存もその欄だけ。
test("検索方法の全体設定の項目は表示せず、適用する欄だけを保存する", { tag: "@responsive" }, async ({ page }, testInfo) => {
  let body = null as Record<string, unknown> | null;
  await mockDefaultSearchAnswerProfile(page, (value) => { body = value; }, {
    max_anchors_per_document: 2,
    support_guide_enabled: true,
  });
  await page.goto("/search-answer-profiles?id=bv-default");
  for (const name of ["根拠の前後から加える数", "回答の検索のオプション", "手順ごとの検索の上限", "手順ごとの検索の時間上限（秒）"]) {
    await expect(page.getByRole("heading", { name, exact: true })).toHaveCount(0);
  }
  for (const name of ["Rerank で検索候補を並べ替える", "質問から項目の条件を読み取る", "文書構造による検索拡張", "根拠の無い要求を探し直す", "業務ガイドの手順ごとに探す"]) {
    await expect(page.getByRole("group", { name, exact: true })).toHaveCount(0);
  }
  for (const name of ["実体・別名による検索拡張", "章節で広げる根拠"]) {
    await expect(page.getByText(name, { exact: true })).toHaveCount(0);
  }
  await page.getByRole("textbox", { name: "説明", exact: true }).fill("合成の設定の検証用");
  await page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => body).not.toBeNull();
  const query = (body?.config as { query?: Record<string, unknown> })?.query ?? {};
  expect(query).toEqual({ max_anchors_per_document: 2, support_guide_enabled: true });
  await page.reload();
  await page.getByTestId("search-answer-profile-guide-matching").scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("global-search-options.png") });
  await expectNoPageOverflow(page);
});

test("回答前の確認の方針（曖昧な質問の扱い）を検索・回答プロファイルに保存できる (#1839)", { tag: "@responsive" }, async ({
  page,
}) => {
  let updateBody = null as Record<string, unknown> | null;
  await mockDefaultSearchAnswerProfile(page, (body) => {
    updateBody = body;
  });
  await page.goto("/search-answer-profiles?id=bv-default");
  const section = page.getByTestId("search-answer-profile-clarification");
  await expect(section.getByText("回答前の確認", { exact: true })).toBeVisible();
  const policy = section.getByRole("combobox", { name: "曖昧な質問の扱い" });
  // 古い保存（方針が無い）は「確認してから回答する」。
  await expect(policy).toContainText("確認してから回答する");
  await policy.click();
  await page.getByRole("option", { name: "前提を示して回答する" }).click();
  await expect(policy).toContainText("前提を示して回答する");
  await page.getByRole("textbox", { name: "説明", exact: true }).fill("全社共通の検索設定");
  await page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true }).click();
  await expect
    .poll(() => (updateBody?.config as { clarification_policy?: string } | undefined)?.clarification_policy)
    .toBe("assume");
  await expectNoPageOverflow(page);
});

for (const viewport of [
  { name: "desktop", width: 1280, height: 760 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`DEFAULT は参照 KB と名前を固定し設定だけ保存できる (${viewport.name})`, { tag: "@responsive" }, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    let updateBody = null as Record<string, unknown> | null;
    await mockDefaultSearchAnswerProfile(page, (body) => {
      updateBody = body;
    });

    await page.goto("/search-answer-profiles");

    const row = page.getByTestId("search-answer-profile-row-bv-default");
    // アーカイブは行の RowActionMenu に入り、DEFAULT では理由付きで無効（#131）。
    await row.getByRole("button", { name: "DEFAULT の操作" }).click();
    await expect(page.getByRole("menuitem", { name: "DEFAULT はアーカイブできません" })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(row.getByRole("button", { name: "DEFAULT の操作" })).toBeFocused();
    // キーボードは先頭セルの名前のボタンで全画面エディタを開く（page-archetypes.md §0-7）。
    await row.getByRole("link", { name: "DEFAULT を編集" }).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/search-answer-profiles\?id=bv-default$/);
    await expect(page.getByRole("heading", { name: "DEFAULT", level: 1 })).toBeVisible();
    // エディタの操作のバーにも同じ定義（DEFAULT はアーカイブ不可）を出す。
    await page
      .getByTestId("search-answer-profile-detail-actions")
      .getByRole("button", { name: "その他の操作" })
      .click();
    await expect(page.getByRole("menuitem", { name: "DEFAULT はアーカイブできません" })).toBeDisabled();
    await page.keyboard.press("Escape");

    await expect(page.getByRole("textbox", { name: "名前", exact: true })).toHaveAttribute("readonly", "");
    await expect(page.getByText("DEFAULT の名前は変更できません。")).toBeVisible();
    const kbTrigger = searchableMultiSelectTrigger(page, "参照するナレッジベース");
    await expect(kbTrigger).toBeDisabled();
    await expect(page.getByText(/DEFAULT ナレッジベースだけを参照します/)).toBeVisible();
    const field = kbTrigger.locator("..");
    for (const width of viewport.name === "desktop" ? [1280, 1920] : [375]) {
      await page.setViewportSize({ width, height: viewport.height });
    for (const theme of ["light", "dark"]) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      // 無効のボタンは無効の地（TextField の disabled と同じ）で、枠線は残す（#5267）。
      await expect.poll(() => kbTrigger.evaluate(element => {
        const style = getComputedStyle(element);
        return style.cursor === "not-allowed" && style.borderLeftColor !== "rgba(0, 0, 0, 0)";
      })).toBe(true);
      await field.screenshot({ path: test.info().outputPath(`disabled-kb-${width}-${theme}.png`) });
    }

    }

    // 説明は必須（#521）。説明が空の既存の検索・回答プロファイルは、保存するときに入力を求めて送らない。
    const description = page.getByRole("textbox", { name: "説明", exact: true });
    await expect(description).toHaveAttribute("aria-required", "true");
    await page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByText("説明を入力してください。")).toBeVisible();
    await expect(description).toHaveAttribute("aria-invalid", "true");
    await expect(description).toBeFocused();
    expect(updateBody).toBeNull();

    await description.fill("全社共通の検索設定");
    await page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true }).click();

    await expect.poll(() => updateBody?.name).toBeUndefined();
    await expect
      .poll(() => (updateBody?.config as { knowledge_base_ids?: string[] })?.knowledge_base_ids)
      .toEqual(["kb-default"]);
    expect(
      (updateBody?.config as { query?: { guardrail_policy?: string } })?.query?.guardrail_policy
    ).toBeUndefined();
    expect(updateBody?.description).toBe("全社共通の検索設定");
    await expectNoPageOverflow(page);
  });
}

test("検索・回答プロファイルの名前と説明は必須で、空・空白だけでは作成せず最初の不正な欄へフォーカスする", async ({
  page,
}) => {
  let createBody = null as Record<string, unknown> | null;
  await mockSearchAnswerProfiles(page, [], (body) => {
    createBody = body;
  });
  await page.goto("/search-answer-profiles?id=new");

  const name = page.getByRole("textbox", { name: "名前", exact: true });
  const description = page.getByRole("textbox", { name: "説明", exact: true });
  await expect(name).toHaveAttribute("aria-required", "true");
  await expect(description).toHaveAttribute("aria-required", "true");
  // placeholder に「任意」を出さない。
  await expect(description).toHaveAttribute("placeholder", "例: 経理規程の問い合わせに回答します");

  await page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "作成", exact: true }).click();
  await expect(page.getByText("名前を入力してください。")).toBeVisible();
  await expect(page.getByText("説明を入力してください。")).toBeVisible();
  await expect(name).toBeFocused();

  await name.fill("経理ビュー");
  await description.fill("   ");
  await page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "作成", exact: true }).click();
  await expect(page.getByText("名前を入力してください。")).toHaveCount(0);
  await expect(page.getByText("説明を入力してください。")).toBeVisible();
  await expect(description).toBeFocused();
  expect(createBody).toBeNull();
  await expect(page).toHaveURL(/\/search-answer-profiles\?id=new$/);
  await expectNoPageOverflow(page);
});

test("検索・回答プロファイル作成では DEFAULT を予約名として拒否する", async ({ page }) => {
  await mockSearchAnswerProfiles(page, []);
  await page.goto("/search-answer-profiles?id=new");

  await page.getByRole("textbox", { name: "名前", exact: true }).fill(" default ");
  await page.getByRole("textbox", { name: "名前", exact: true }).blur();

  await expect(page.getByText("DEFAULT は予約名のため使用できません。")).toBeVisible();
});

test("RAG 検索は検索・回答プロファイルを 1 つ選び、search_answer_profile_id で送る（#635）", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 760 });
  await mockSearchAnswerProfiles(page, [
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
    {
      id: "bv-2",
      name: "人事ビュー",
      description: null,
      status: "ACTIVE",
      knowledge_base_count: 2,
      created_at: "2026-06-19T00:00:00Z",
      updated_at: "2026-06-19T00:00:00Z",
      archived_at: null,
    },
  ]);

  let searchPayload = null as Record<string, unknown> | null;
  await page.route("**/api/search/stream", async (route) => {
    searchPayload = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: searchStreamBody(),
    });
  });

  await page.goto("/search");

  // 選び直すと置き換わる（複数を選ばない）。
  await selectSearchAnswerProfile(page, /経理ビュー/);
  await selectSearchAnswerProfile(page, /人事ビュー/);
  await page.getByRole("textbox", { name: "RAG 検索" }).fill("経費精算の上限");
  await page.getByRole("button", { name: "送信", exact: true }).click();

  await expect.poll(() => searchPayload?.search_answer_profile_id).toBe("bv-2");
  expect(searchPayload).not.toHaveProperty("search_answer_profile_ids");
  expect(searchPayload).not.toHaveProperty("knowledge_base_ids");
});

for (const viewport of [
  { name: "desktop", width: 1280, height: 760 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`RAG 検索は検索・回答プロファイルが無いと作成導線の空状態を出す (${viewport.name})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockSearchAnswerProfiles(page, []);

    await page.goto("/search");

    // 作成を促す空状態と CTA を表示する。
    await expect(page.getByText("検索・回答プロファイルを作成してください")).toBeVisible();
    await expect(page.getByRole("button", { name: "検索・回答プロファイルを作成" })).toBeVisible();

    // 検索入力・ナレッジベースピッカーは出さない(検索・回答プロファイル一本化)。
    await expect(page.getByRole("textbox", { name: "RAG 検索" })).toHaveCount(0);
    await expect(page.getByText("ナレッジベース名で絞り込み")).toHaveCount(0);

    await expectNoPageOverflow(page);

    // CTA は検索・回答プロファイル管理へ遷移する。
    await page.getByRole("button", { name: "検索・回答プロファイルを作成" }).click();
    await expect(page).toHaveURL(/\/search-answer-profiles\?id=new$/);
    await expect(page.getByRole("heading", { name: "検索・回答プロファイルを作成" })).toBeVisible();
  });
}

test("RAG 検索は検索・回答プロファイル未選択だと必須エラーを出し送信しない", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 760 });
  await mockSearchAnswerProfiles(page, [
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
  ]);

  let searchCalled = false;
  await page.route("**/api/search/stream", async (route) => {
    searchCalled = true;
    await route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: searchStreamBody(),
    });
  });

  await page.goto("/search");

  // 検索・回答プロファイルを選ばずに検索すると必須エラー。
  await page.getByRole("textbox", { name: "RAG 検索" }).fill("経費精算の上限");
  await page.getByRole("button", { name: "送信", exact: true }).click();

  await expect(page.getByText("対象の検索・回答プロファイルを選択してください。")).toBeVisible();
  expect(searchCalled).toBe(false);
});

test("RAG 検索は DEFAULT を候補表示するが自動選択しない", async ({ page }) => {
  await mockSearchAnswerProfiles(page, [
    {
      id: "bv-default",
      name: "DEFAULT",
      description: null,
      status: "ACTIVE",
      knowledge_base_count: 1,
      created_at: "2026-06-30T00:00:00Z",
      updated_at: "2026-06-30T00:00:00Z",
      archived_at: null,
    },
  ]);
  await page.goto("/search");

  await page.getByRole("button", { name: /検索・回答プロファイル/ }).click();
  await expect(page.getByRole("option", { name: /DEFAULT/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("textbox", { name: "RAG 検索" }).fill("全社規程");
  await page.getByRole("button", { name: "送信", exact: true }).click();

  await expect(page.getByText("対象の検索・回答プロファイルを選択してください。")).toBeVisible();
});

const accountingView: SearchAnswerProfileSummaryFixture = {
  id: "bv-1",
  name: "経理ビュー",
  description: "経費精算の相談",
  status: "ACTIVE",
  knowledge_base_count: 1,
  created_at: "2026-06-19T00:00:00Z",
  updated_at: "2026-06-19T00:00:00Z",
  archived_at: null,
};

// #2091: 編集の画面でも「参照するナレッジベース」の開いた一覧の下部（N 件選択中・表示中をすべて選択・クリア・完了）が 1 行に並ぶ。
test("検索・回答プロファイルの編集: 参照するナレッジベースの開いた一覧の下部が 1 行に並び、画面からはみ出さない", { tag: "@responsive" }, async ({
  page,
}) => {
  await mockSearchAnswerProfiles(page, [accountingView]);
  await page.goto("/search-answer-profiles?id=bv-1");
  await expect(page.getByRole("textbox", { name: "名前", exact: true })).toHaveValue(accountingView.name);

  await openSearchableMultiSelect(page, "参照するナレッジベース");
  await expect(page.locator("[data-searchable-panel-footer]")).toContainText(/\d+ 件選択中/);
  await expectSearchablePanelFits(page);
  await expectNoPageOverflow(page);
});

// #4571: 補足（説明）のある行の題名のリンクは、見えている文（題名と補足）を読み上げ名に含める
// （WCAG 2.5.3 Label in Name。axe の label-content-name-mismatch）。axe は見えている文を語に分けて比べるので、
// 題名の末尾と補足の先頭が英字のとき、区切りが無いと 2 つの語が 1 語につながる（「A」+「Beta」→「ABeta」）。
// 補足の無い行も並べて確かめる。
for (const viewport of [
  { name: "1440", width: 1440, height: 900 },
  { name: "375", width: 375, height: 812 },
]) {
  test(`検索・回答プロファイルの一覧の題名のリンクは、見えている題名と補足を読み上げ名に含む (${viewport.name})`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const described = { ...accountingView, id: "bv-1", name: "合成のプロファイル A", description: "Beta 用の合成の説明" };
    await mockSearchAnswerProfiles(page, [
      described,
      { ...accountingView, id: "bv-2", name: "合成のプロファイル B", description: null },
    ]);
    await page.goto("/search-answer-profiles");
    const link = page.getByTestId("search-answer-profile-row-bv-1").locator("[data-row-title-button]");
    await expect(link).toBeVisible();
    await expect(link).toHaveAccessibleName(`${described.name} を編集 ${described.name} ${described.description}`);
    await page.screenshot({ path: testInfo.outputPath(`search-answer-profile-list-${viewport.name}.png`) });
    const axe = await new AxeBuilder({ page })
      .include('[data-testid^="search-answer-profile-row-"]')
      .withRules(["label-content-name-mismatch"])
      .analyze();
    expect(axe.violations.flatMap((violation) => violation.nodes.map((node) => node.target.join(" ")))).toEqual([]);
  });
}

test("検索・回答プロファイルは行のクリックで ?id= の全画面エディタを開き、再読込・戻る / 進むで同じ対象を開く", async ({
  page,
}) => {
  await mockSearchAnswerProfiles(page, [accountingView]);
  await page.goto("/search-answer-profiles");

  const row = page.getByTestId("search-answer-profile-row-bv-1");
  // 行の操作以外の領域（名前の後の最初の見えるセル。375px は参照 KB の列を補足に畳む。#6297）のクリックで開く。
  await row.getByRole("cell").first().click();
  await expect(page).toHaveURL(/\/search-answer-profiles\?id=bv-1$/);
  await expect(page.getByRole("heading", { name: "経理ビュー", level: 1 })).toBeVisible();
  await expect(page.getByTestId("editor-back")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "名前", exact: true })).toHaveValue("経理ビュー");
  await expect(page.getByRole("heading", { name: "プロファイルの知識" })).toBeVisible();
  await expectNoPageOverflow(page);

  await page.reload();
  await expect(page.getByRole("textbox", { name: "名前", exact: true })).toHaveValue("経理ビュー");

  await page.goBack();
  await expect(page).toHaveURL(/\/search-answer-profiles$/);
  await expect(page.getByTestId("search-answer-profile-row-bv-1")).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL(/\/search-answer-profiles\?id=bv-1$/);
  await expect(page.getByRole("textbox", { name: "名前", exact: true })).toHaveValue("経理ビュー");

  // 一覧へ戻るボタンは履歴に積んで一覧へ移る。
  await clickBackToList(page);
  await expect(page).toHaveURL(/\/search-answer-profiles$/);
});

test("検索・回答プロファイルのエディタは未保存の変更があると一覧へ戻るの移動を確認し、下書きを対象ごとに残す", async ({
  page,
}) => {
  await mockSearchAnswerProfiles(page, [accountingView]);
  await page.goto("/search-answer-profiles?id=bv-1");
  await page.getByRole("textbox", { name: "説明", exact: true }).fill("経費と出張の相談");

  await page.getByTestId("editor-back").click();
  const dialog = page.getByRole("alertdialog", { name: "保存していない変更があります" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await expect(page).toHaveURL(/\?id=bv-1$/);

  await clickBackToList(page);
  await page
    .getByRole("alertdialog", { name: "保存していない変更があります" })
    .getByRole("button", { name: "移動する" })
    .click();
  await expect(page).toHaveURL(/\/search-answer-profiles$/);

  // 同じ対象を開き直すと下書きを復元する。新規（?id=new）には持ち込まない。
  await page.getByRole("link", { name: "経理ビュー を編集" }).click();
  await expect(page.getByRole("textbox", { name: "説明", exact: true })).toHaveValue("経費と出張の相談");
  await expect(page.getByText("保存していない下書きを復元しました。")).toBeVisible();
  await page.getByRole("button", { name: "変更を破棄" }).click();
  await expect(page.getByRole("textbox", { name: "説明", exact: true })).toHaveValue("経費精算の相談");
  await page.goto("/search-answer-profiles?id=new");
  await expect(page.getByRole("textbox", { name: "説明", exact: true })).toHaveValue("");
});

// #586: エディタには検索・回答プロファイルのフォームのほかに知識の節のフォーム（それぞれ離脱の確認を持つ）がある。
// どのフォームが未保存でも、ブラウザの戻る・進むで確認し、キャンセルで留まる。
test("検索・回答プロファイルのエディタは未保存の変更があるとブラウザの戻る・進むでも確認する", async ({ page }) => {
  const consoleWarnings: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "warning") consoleWarnings.push(message.text());
  });
  await mockSearchAnswerProfiles(page, [accountingView]);
  await page.goto("/search-answer-profiles");
  await page.getByRole("link", { name: "経理ビュー を編集" }).click();
  await expect(page).toHaveURL(/\?id=bv-1$/);
  await page.getByRole("textbox", { name: "説明", exact: true }).fill("経費と出張の相談");

  await page.goBack();
  const dialog = page.getByRole("alertdialog", { name: "保存していない変更があります" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await expect(page).toHaveURL(/\?id=bv-1$/);
  await expect(page.getByRole("textbox", { name: "説明", exact: true })).toHaveValue("経費と出張の相談");

  await page.goBack();
  await dialog.getByRole("button", { name: "移動する" }).click();
  await expect(page).toHaveURL(/\/search-answer-profiles$/);

  // 検索・回答プロファイルのフォームは未変更のまま、知識の節（登録済み Q&A の追加の入力）だけを変えても、戻るで確認する。
  // （移動しても下書きはこのタブに残るため、開き直したら先に元に戻す。）
  await page.goForward();
  await expect(page).toHaveURL(/\?id=bv-1$/);
  await page.getByRole("button", { name: "変更を破棄" }).click();
  await page.getByTestId("approved-faq-add-open").click();
  await page.locator("#approved-faq-question").fill("経費精算");
  await page.goBack();
  const discardDialog = page.getByRole("alertdialog", { name: "変更を破棄しますか" });
  await expect(discardDialog).toBeVisible();
  await discardDialog.getByRole("button", { name: "キャンセル" }).click();
  await expect(page).toHaveURL(/\?id=bv-1$/);
  await expect(page.locator("#approved-faq-question")).toHaveValue("経費精算");
  // リロード（beforeunload）も同じく確認する。画面のリンクは、追加のシートが開いている間は押せない（#7066）。
  const reloadPrevented = await page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(reloadPrevented).toBe(true);
  // 1 画面に離脱の確認が複数あっても、router の blocker は 1 つだけにする。
  expect(consoleWarnings.filter((text) => text.includes("only supports one blocker"))).toEqual([]);
});

// #585 / #1786: 全画面のエディタは、欄に結び付かない保存の失敗を確定の行（フォームの末尾）の直上の 1 か所だけに出す
// （Toast とフォームの下の FormStatus に重ねない。UX 契約 messaging.md §3.3.1）。
test("検索・回答プロファイルの保存に失敗すると、理由を確定の行の直上だけに出す", async ({
  page,
}) => {
  const message = "アーカイブ済みのナレッジベースは参照できません。";
  await mockSearchAnswerProfiles(page, [accountingView]);
  let attempts = 0;
  await page.route("**/api/search-answer-profiles/bv-1", async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    attempts += 1;
    await route.fulfill({
      status: 409,
      json: { data: null, error_messages: [message], warning_messages: [] },
    });
  });
  await page.goto("/search-answer-profiles?id=bv-1");
  await page.getByRole("textbox", { name: "説明", exact: true }).fill("経費と出張の相談");
  // 確定の行はフォームの末尾（画面の下端に貼り付けない。#2715）。行までスクロールして保存する。
  const actions = page.getByRole("group", { name: "確定の操作" });
  await actions.getByRole("button", { name: "保存", exact: true }).click();

  const banner = page.getByTestId("search-answer-profile-save-error");
  await expect(banner.getByRole("alert")).toHaveText(message);
  await expect(banner).toBeInViewport();
  await expect.poll(() => attempts).toBe(1);
  // 確定の行の直上に置く（ボタンと失敗が並んで見える）。
  const [bannerBottom, actionsTop] = await Promise.all([
    banner.evaluate((element) => element.getBoundingClientRect().bottom),
    actions.evaluate((element) => element.getBoundingClientRect().top),
  ]);
  expect(actionsTop).toBeGreaterThanOrEqual(bannerBottom);
  expect(actionsTop - bannerBottom).toBeLessThan(48);
  // 同じ失敗を Toast とフォームの下に重ねない。
  await expect(page.getByText(message)).toHaveCount(1);
  // 入力は残り、未保存のまま（離脱の確認の対象）。
  await expect(page.getByRole("textbox", { name: "説明", exact: true })).toHaveValue("経費と出張の相談");
  await expectNoPageOverflow(page);
});

// #7584: ほかの人が先に保存した内容を、黙って上書きしない。
test("検索・回答プロファイルをほかの人が先に保存していたら、上書きせず最新を読み込める", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockSearchAnswerProfiles(page, [accountingView]);
  const message = "ほかの操作で変更されています。最新の内容を読み込んでください。";
  let stored = {
    ...accountingView,
    config: { version: 1, knowledge_base_ids: ["kb-1"], query: {} },
    knowledge_bases: [{ id: "kb-1", name: "ナレッジベース A", status: "ACTIVE" }],
    description: "合成の説明",
    etag: "v1",
  };
  const sent: string[] = [];
  await page.route("**/api/search-answer-profiles/bv-1", async (route) => {
    const request = route.request();
    if (request.method() === "PATCH") {
      const version = request.headers()["if-match"] ?? "";
      sent.push(version);
      if (version !== `"${stored.etag}"`) {
        return route.fulfill({
          status: 409,
          json: { data: null, error_messages: [message], warning_messages: [], error_code: "EDIT_CONFLICT" },
        });
      }
      stored = { ...stored, ...request.postDataJSON(), etag: `${stored.etag}+` };
    }
    return route.fulfill({ json: { data: stored, error_messages: [], warning_messages: [] } });
  });
  await page.goto("/search-answer-profiles?id=bv-1");
  const description = page.getByRole("textbox", { name: "説明", exact: true });
  await expect(description).toHaveValue("合成の説明");
  await description.fill("後の人の説明");
  // 開いた後に、ほかの人が先に保存する。
  stored = { ...stored, description: "先の人の説明", etag: "v2" };
  const save = page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true });
  await save.click();

  const banner = page.getByTestId("search-answer-profile-save-error");
  await expect(banner.getByRole("alert")).toContainText(message);
  await expect(banner).toBeInViewport();
  await expect(description).toHaveValue("後の人の説明");
  await expect(page.getByText(message)).toHaveCount(1);
  expect(stored.description).toBe("先の人の説明");
  await page.screenshot({ path: testInfo.outputPath("edit-conflict.png") });

  // 取りやめれば入力は残る。読み込むと最新に置き換わり、続けて保存できる。
  await banner.getByRole("button", { name: "最新の内容を読み込む" }).click();
  const dialog = page.getByRole("alertdialog", { name: "最新の内容を読み込みますか？" });
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await expect(description).toHaveValue("後の人の説明");
  await banner.getByRole("button", { name: "最新の内容を読み込む" }).click();
  await dialog.getByRole("button", { name: "破棄して読み込む" }).click();
  await expect(description).toHaveValue("先の人の説明");
  await expect(banner).toHaveCount(0);
  await description.fill("読み直した後の説明");
  await save.click();
  await expect(page.getByText("検索・回答プロファイルを更新しました")).toBeVisible();
  // 一覧の取り直しを待たずに続けて保存しても、自分の保存とは競合しない。
  await description.fill("続けて直した説明");
  await save.click();
  await expect.poll(() => stored.description).toBe("続けて直した説明");
  expect(sent).toEqual(['"v1"', '"v2"', '"v2+"']);
});

test("URL の検索・回答プロファイルが存在しないときは別の対象へ置き換えず、一覧へ戻る導線を出す", async ({ page }) => {
  await mockSearchAnswerProfiles(page, [accountingView]);
  await page.goto("/search-answer-profiles?id=bv-missing");

  await expect(page.getByText("対象が見つかりません")).toBeVisible();
  await expect(page.getByText("「bv-missing」は削除されたか、存在しません。")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "名前", exact: true })).toHaveCount(0);
  await expect(page).toHaveURL(/\?id=bv-missing$/);
  await expectNoPageOverflow(page);

  await page.getByRole("button", { name: "一覧へ戻る" }).click();
  await expect(page).toHaveURL(/\/search-answer-profiles$/);
  await expect(page.getByTestId("search-answer-profile-row-bv-1")).toBeVisible();
});

test("エディタからアーカイブすると確認のうえ一覧へ置き換えて戻る", async ({ page }) => {
  let archived = false;
  await mockSearchAnswerProfiles(page, [accountingView], undefined, () => {
    archived = true;
  });
  await page.goto("/search-answer-profiles");
  await page.getByRole("link", { name: "経理ビュー を編集" }).click();
  await expect(page).toHaveURL(/\?id=bv-1$/);

  await page
    .getByTestId("search-answer-profile-detail-actions")
    .getByRole("button", { name: "その他の操作" })
    .click();
  await page.getByRole("menuitem", { name: "アーカイブ" }).click();
  const dialog = page.getByRole("alertdialog", { name: "検索・回答プロファイルをアーカイブしますか?" });
  await dialog.getByRole("button", { name: "アーカイブ" }).click();
  await expect.poll(() => archived).toBe(true);
  await expect(page).toHaveURL(/\/search-answer-profiles$/);
  // アーカイブ後は replace で一覧へ戻るため、戻るで消えた対象のエディタへ戻らない。
  await page.goBack();
  await expect(page).toHaveURL(/\/search-answer-profiles$/);
});

// #555: エディタの PageHeader に状態と件数・更新日時を出し、アーカイブ済みは入力できないようにする。
test("エディタの見出しに状態と参照 KB の件数を出し、アーカイブ済みは読み取り専用で保存できない", async ({
  page,
}) => {
  await mockSearchAnswerProfiles(page, [
    accountingView,
    { ...accountingView, id: "bv-old", name: "旧ビュー", status: "ARCHIVED" },
  ]);
  await page.goto("/search-answer-profiles?id=bv-1");
  const header = page.locator("header[data-page-header]");
  await expect(header.getByText("有効")).toBeVisible();
  await expect(page.getByTestId("search-answer-profile-meta")).toContainText("参照 KB 1 件");

  await page.goto("/search-answer-profiles?id=bv-old");
  await expect(header.getByText("アーカイブ済み")).toBeVisible();
  await expect(page.getByText("アーカイブ済みの検索・回答プロファイルは編集・保存できません。")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "名前", exact: true })).toHaveAttribute("readonly", "");
  await expect(page.getByRole("textbox", { name: "説明", exact: true })).toHaveAttribute("readonly", "");
  await expect(page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true })).toBeDisabled();
  await expect(
    page.getByRole("group", { name: "回答モデル" }).getByRole("button", { name: "検索・回答プロファイルで上書き" })
  ).toBeDisabled();
  await expectNoPageOverflow(page);
});

test("検索・回答プロファイルが無いときは、空の状態から作成エディタへ進める", async ({ page }) => {
  await mockSearchAnswerProfiles(page, []);
  await page.goto("/search-answer-profiles");
  await expect(page.getByText("検索・回答プロファイルがありません")).toBeVisible();
  await page.getByRole("button", { name: "最初の検索・回答プロファイルを作成" }).click();
  await expect(page).toHaveURL(/\/search-answer-profiles\?id=new$/);
});

/**
 * エディタの「一覧へ戻る」。ページの左上（タイトルの上）にあり、375px でも 1 タップで押せる。
 * 確定（保存・変更を破棄）はフォームの末尾にあり、ヘッダーの右の操作の列には何も置かない（#618 / #1786）。
 */
async function clickBackToList(page: Page) {
  const actions = page.getByRole("group", { name: "ページ操作" });
  await expect(actions.getByRole("button", { name: /^その他の操作/ })).toHaveCount(0);
  await expect(actions.getByTestId("editor-back")).toHaveCount(0);
  await page.getByTestId("editor-back").click();
}

interface SearchAnswerProfileSummaryFixture {
  id: string;
  name: string;
  description: string | null;
  status: string;
  knowledge_base_count: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

async function mockSearchAnswerProfiles(
  page: Page,
  items: SearchAnswerProfileSummaryFixture[],
  onCreate?: (body: Record<string, unknown>) => void,
  onArchive?: (id: string) => void
) {
  const details = new Map<string, Record<string, unknown>>(
    items.map((item) => [
      item.id,
      {
        ...item,
        config: {
          version: 1,
          knowledge_base_ids: ["kb-1"],
          query: {
          },
        },
        knowledge_bases: [{ id: "kb-1", name: "社内規程" }],
      },
    ])
  );
  const envelope = (data: unknown) => ({ json: { data, error_messages: [], warning_messages: [] } });
  await page.route("**/api/search-answer-profiles**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname === "/api/search-answer-profiles/answer-models") {
      return route.fulfill({ json: { data: [
        { model_id: "model-a", display_name: "モデル A", kind: "text" },
        { model_id: "model-b", display_name: "モデル B", kind: "text_vision" },
      ], error_messages: [], warning_messages: [] } });
    }
    const id = pathname.split("/")[3];
    if (request.method() === "POST" && pathname === "/api/search-answer-profiles") {
      const body = request.postDataJSON() as Record<string, unknown>;
      onCreate?.(body);
      const created = {
        id: "bv-new",
        name: body.name,
        description: body.description ?? null,
        status: "ACTIVE",
        knowledge_base_count:
          (body.config as { knowledge_base_ids?: string[] })?.knowledge_base_ids?.length ?? 0,
        config: body.config,
        knowledge_bases: [],
        created_at: "2026-06-19T00:00:00Z",
        updated_at: "2026-06-19T00:00:00Z",
        archived_at: null,
      };
      details.set("bv-new", created);
      await route.fulfill(envelope(created));
      return;
    }
    if (pathname.endsWith("/archive")) {
      onArchive?.(id);
      await route.fulfill(envelope({ ...details.get(id), status: "ARCHIVED" }));
      return;
    }
    if (pathname.endsWith("/approved-faq")) {
      await route.fulfill(envelope({ search_answer_profile_id: id, records: [] }));
      return;
    }
    if (pathname.endsWith("/runtime-knowledge")) {
      await route.fulfill(envelope({ search_answer_profile_id: id, terms: [] }));
      return;
    }
    if (id) {
      const detail = details.get(id);
      if (!detail) {
        await route.fulfill({
          status: 404,
          json: { data: null, error_messages: ["検索・回答プロファイルが見つかりません。"], warning_messages: [] },
        });
        return;
      }
      await route.fulfill(envelope(detail));
      return;
    }
    const url = new URL(route.request().url());
    const limit = Number(url.searchParams.get("limit") ?? 100);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    await route.fulfill(
      envelope({ items: items.slice(offset, offset + limit), total: items.length, limit, offset, has_next: offset + limit < items.length })
    );
  });
}

async function mockKnowledgeBases(page: Page) {
  await page.route("**/api/knowledge-bases**", async (route) => {
    await route.fulfill({
      json: {
        data: {
          items: [
            {
              id: "kb-default",
              name: "DEFAULT",
              description: null,
              status: "ACTIVE",
              default_search_mode: "hybrid",
              document_count: 0,
              indexed_document_count: 0,
              error_document_count: 0,
              searchable_chunk_count: 0,
              created_at: "2026-06-30T00:00:00Z",
              updated_at: "2026-06-30T00:00:00Z",
              archived_at: null,
            },
            {
              id: "kb-1",
              name: "社内規程",
              description: "経費・人事・情報管理",
              status: "ACTIVE",
              default_search_mode: "hybrid",
              document_count: 3,
              indexed_document_count: 3,
              error_document_count: 0,
              searchable_chunk_count: 16,
              created_at: "2026-06-15T00:00:00Z",
              updated_at: "2026-06-15T00:00:00Z",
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
}

async function mockDefaultSearchAnswerProfile(
  page: Page,
  onUpdate: (body: Record<string, unknown>) => void,
  initialQuery: Record<string, unknown> = {},
  initialConfig: Record<string, unknown> = {}
) {
  const summary: SearchAnswerProfileSummaryFixture = {
    id: "bv-default",
    name: "DEFAULT",
    description: null,
    status: "ACTIVE",
    knowledge_base_count: 1,
    created_at: "2026-06-30T00:00:00Z",
    updated_at: "2026-06-30T00:00:00Z",
    archived_at: null,
  };
  const config = {
    version: 1,
    knowledge_base_ids: ["kb-default"],
    query: initialQuery,
    ...initialConfig,
  };
  let savedConfig: Record<string, unknown> = config;
  let savedDescription = summary.description;

  await page.route("**/api/search-answer-profiles**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname === "/api/search-answer-profiles/answer-models") {
      return route.fulfill({ json: { data: [
        { model_id: "model-a", display_name: "モデル A", kind: "text" },
        { model_id: "model-b", display_name: "モデル B", kind: "text_vision" },
      ], error_messages: [], warning_messages: [] } });
    }
    if (request.method() === "PATCH") {
      const body = request.postDataJSON() as Record<string, unknown>;
      onUpdate(body);
      savedConfig = body.config as Record<string, unknown>;
      savedDescription = body.description as string;
      await route.fulfill({
        json: {
          data: { ...summary, description: body.description, config: body.config, knowledge_bases: [] },
          error_messages: [],
          warning_messages: [],
        },
      });
      return;
    }
    // 継承するシステム設定の窓口（#2683）。
    if (pathname.endsWith("/inherited-contact")) {
      await route.fulfill({
        json: { data: { enabled: true, contact: "窓口 A" }, error_messages: [], warning_messages: [] },
      });
      return;
    }
    if (pathname.endsWith("/bv-default")) {
      await route.fulfill({
        json: {
          data: {
            ...summary,
            config: savedConfig,
            description: savedDescription,
            knowledge_bases: [{ id: "kb-default", name: "DEFAULT" }],
          },
          error_messages: [],
          warning_messages: [],
        },
      });
      return;
    }
    await route.fulfill({
      json: {
        data: { items: [summary], total: 1, limit: 50, offset: 0, has_next: false },
        error_messages: [],
        warning_messages: [],
      },
    });
  });
}

function searchStreamBody(answer = "上限額を確認しました。"): string {
  return [
    `event: metadata\ndata: ${JSON.stringify({
      trace_id: "trace-bv",
      elapsed_ms: 10,
      guardrail_warnings: [],
      diagnostics: {
        retrieval_strategy: "hybrid",
        retrieval_strategy_adapter: "grounded",
        filter_keys: [],
        knowledge_base_count: 1,
        search_answer_profile_applied: "bv-1",
        config_fingerprint: "fp-bv",
      },
    })}\n\n`,
    `event: delta\ndata: ${JSON.stringify({ text: answer })}\n\n`,
    `event: citations\ndata: ${JSON.stringify([])}\n\n`,
    `event: done\ndata: ${JSON.stringify({ trace_id: "trace-bv" })}\n\n`,
  ].join("");
}

// アーカイブ済みは読み取り専用。上書き中の項目の選択欄も操作できず、未保存の変更を作らない。
test("アーカイブ済みの検索・回答プロファイルは上書き中の項目の選択欄も変更できない", { tag: "@responsive" }, async ({ page }) => {
  const archived = {
    ...accountingView,
    id: "bv-old",
    name: "旧ビュー",
    status: "ARCHIVED",
    archived_at: "2026-06-20T00:00:00Z",
    config: {
      version: 1,
      knowledge_base_ids: ["kb-1"],
      query: { max_anchors_per_document: 2 },
    },
    knowledge_bases: [{ id: "kb-1", name: "社内規程", status: "ACTIVE" }],
  };
  await page.route("**/api/search-answer-profiles**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const envelope = (data: unknown) => ({ json: { data, error_messages: [], warning_messages: [] } });
    if (pathname.endsWith("/approved-faq")) {
      await route.fulfill(envelope({ search_answer_profile_id: "bv-old", records: [] }));
      return;
    }
    if (pathname.endsWith("/runtime-knowledge")) {
      await route.fulfill(envelope({ search_answer_profile_id: "bv-old", terms: [] }));
      return;
    }
    await route.fulfill(envelope(archived));
  });

  await page.goto("/search-answer-profiles?id=bv-old");
  await expect(page.getByText("アーカイブ済みの検索・回答プロファイルは編集・保存できません。")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "安全チェック" })).toHaveCount(0);
  await expectNoPageOverflow(page);
});

// 知識（登録済み Q&A・用語・同義語）の読み込みに失敗したら、空（0 件）と見せずに
// 失敗と再試行を出す。空の一覧・既定のオンのスイッチ・空の編集欄を出すと、保存済みの知識が無いと誤解する。
test("検索・回答プロファイルの知識の読み込みに失敗すると、空ではなく失敗と再試行を出す", async ({ page }) => {
  // 取得ごとに既定の再試行（3 回）を待つため長めにする。
  test.setTimeout(60_000);
  await mockSearchAnswerProfiles(page, [accountingView]);
  let failures = true;
  const failOrEmpty = (empty: unknown) => async (route: import("@playwright/test").Route) => {
    if (failures) {
      await route.fulfill({
        status: 500,
        json: { data: null, error_messages: ["知識を読み込めませんでした。"], warning_messages: [] },
      });
      return;
    }
    await route.fulfill({ json: { data: empty, error_messages: [], warning_messages: [] } });
  };
  await page.route(
    "**/api/search-answer-profiles/bv-1/approved-faq",
    failOrEmpty({ search_answer_profile_id: "bv-1", enabled: true, records: [] })
  );
  await page.route(
    "**/api/search-answer-profiles/bv-1/runtime-knowledge",
    failOrEmpty({ search_answer_profile_id: "bv-1", terms: [] })
  );

  await page.goto("/search-answer-profiles?id=bv-1");
  const panel = page.getByRole("tabpanel");
  // 既定の再試行（3 回）の後に失敗を出す。
  await expect(panel.getByText("知識を読み込めませんでした。")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("approved-faq-enabled")).toBeDisabled();
  await expect(panel.getByText("登録済み Q&A はまだありません")).toHaveCount(0);

  await page.getByRole("tab", { name: "用語・同義語" }).click();
  // 前のタブの同じ失敗の文を見ないよう、切り替わるのを待つ（タブは URL が持つ。Issue 7839）。
  await expect(page.getByRole("tab", { name: "用語・同義語" })).toHaveAttribute("aria-selected", "true");
  await expect(panel.getByText("知識を読み込めませんでした。")).toBeVisible({ timeout: 15_000 });

  // 再試行で読み直せる。
  failures = false;
  await panel.getByRole("button", { name: "再試行" }).click();
  await expect(panel.getByText("知識を読み込めませんでした。")).toHaveCount(0);
});

// アーカイブで件数が減り、保存したページが範囲外になったら最後のページへ戻す（ナレッジベースの一覧と同じ）。
test("検索・回答プロファイルの一覧は最後のページの行をアーカイブすると前のページへ戻り、空の案内を出さない", async ({
  page,
}) => {
  const profiles = Array.from({ length: 101 }, (_, index) => ({
    ...accountingView,
    id: `bv-${index + 1}`,
    name: `ビュー ${String(index + 1).padStart(2, "0")}`,
  }));
  let active = profiles;
  await page.route("**/api/search-answer-profiles**", async (route) => {
    const url = new URL(route.request().url());
    const envelope = (data: unknown) => ({ json: { data, error_messages: [], warning_messages: [] } });
    if (url.pathname.endsWith("/archive")) {
      const id = url.pathname.split("/")[3];
      active = active.filter((item) => item.id !== id);
      await route.fulfill(envelope({ ...profiles.find((item) => item.id === id), status: "ARCHIVED" }));
      return;
    }
    const limit = Number(url.searchParams.get("limit") ?? 100);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    await route.fulfill(
      envelope({
        items: active.slice(offset, offset + limit),
        total: active.length,
        limit,
        offset,
        has_next: offset + limit < active.length,
      })
    );
  });

  await page.goto("/search-answer-profiles");
  const pagination = page.getByTestId("search-answer-profiles-pagination");
  await pagination.getByRole("button", { name: "次へ" }).click();
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await page.getByRole("button", { name: "ビュー 101 の操作" }).click();
  await page.getByRole("menuitem", { name: "アーカイブ" }).click();
  await page
    .getByRole("alertdialog", { name: "検索・回答プロファイルをアーカイブしますか?" })
    .getByRole("button", { name: "アーカイブ" })
    .click();

  await expect(page.locator("tbody tr")).toHaveCount(100);
  await expect(page.getByText("検索・回答プロファイルがありません")).toHaveCount(0);
  // 1 ページだけになってもページ送りは残り、移る先が無いので押せない（D-7513）。
  await expect(pagination).toContainText("1–100 / 100 件");
  await expect(pagination.getByRole("button", { name: "次へ" })).toBeDisabled();
});

// #1786 / #2715: 確定の行はフォームの末尾のふつうの行（言語資源の画面と同じ）。画面の下端に貼り付けず、内容と一緒に
// スクロールする。下の「プロファイルの知識」（節ごとに保存）まで進んでも上へ流れて PageHeader の上に描かれない。
test("確定の行はフォームの末尾に置き、スクロールしても貼り付かず PageHeader に重ならない", { tag: "@responsive" }, async ({
  page,
}) => {
  await mockSearchAnswerProfiles(page, [accountingView]);
  await mockProfileLanguagePackSuccess(page);
  await page.goto("/search-answer-profiles?id=bv-1");
  const actions = page.getByRole("group", { name: "確定の操作" });
  await expect(actions.getByRole("button")).toHaveText(["保存", "変更を破棄"]);
  await expect(page.locator("[data-page-header-actions]").getByRole("button", { name: "保存", exact: true })).toHaveCount(0);

  // 先頭: 長いフォームの末尾の行は画面の外にある（画面の下端に貼り付かない）。
  await expect(page.getByRole("textbox", { name: "名前", exact: true })).toBeInViewport();
  await expect(actions).not.toBeInViewport();

  // フォームの末尾（最後の設定の行。言語資源の上書き。#2181）の直下に行がある。
  const lastRow = page.getByTestId("search-answer-profile-language-pack");
  await expect(lastRow).toBeVisible();
  await expect(page.getByTestId("empty-evidence-response-settings")).toBeVisible();
  await actions.scrollIntoViewIfNeeded();
  const save = actions.getByRole("button", { name: "保存", exact: true });
  const [rowBox, barBox, saveBox, nameBox] = await Promise.all([
    lastRow.boundingBox(),
    actions.boundingBox(),
    save.boundingBox(),
    page.getByRole("textbox", { name: "名前", exact: true }).boundingBox(),
  ]);
  expect(barBox!.y).toBeGreaterThanOrEqual(rowBox!.y + rowBox!.height);
  // primary の左端は入力欄の左端（名前の欄）にそろう。
  expect(Math.abs(saveBox!.x - nameBox!.x)).toBeLessThanOrEqual(1);

  // 下の「プロファイルの知識」までスクロールしても、行はフォームのカードの中（知識の節の上）に留まる。
  await page.locator("#pr-main").evaluate((main) => main.scrollTo(0, main.scrollHeight));
  const [endBarBox, knowledgeBox] = await Promise.all([
    actions.boundingBox(),
    page.getByRole("heading", { name: "プロファイルの知識" }).boundingBox(),
  ]);
  expect(endBarBox!.y + endBarBox!.height).toBeLessThanOrEqual(knowledgeBox!.y);

  // 上から下まで、行は画面に貼り付かず、上端の PageHeader（lg 以上）の上に描かれない。
  expect(await findFloatingFormActionBars(page)).toEqual([]);
  await expectNoPageOverflow(page);
});

// 固定文の窓口の案内は上書きだけを提供し、旧方針を再保存しない。
for (const viewport of [
  { name: "desktop", width: 1280, height: 900 },
  { name: "mobile", width: 375, height: 812 },
]) {
  test(`窓口の上書きを保存し、旧案内の方針を再保存しない (${viewport.name})`, { tag: "@responsive" }, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    let updateBody = null as Record<string, unknown> | null;
    await mockDefaultSearchAnswerProfile(page, (body) => {
      updateBody = body;
    }, {}, { spec_then_contact: true });
    await page.goto("/search-answer-profiles?id=bv-default");
    const section = page.getByTestId("search-answer-profile-contact");
    await expect(section.getByText("回答の末尾の窓口の案内", { exact: true })).toBeVisible();
    const contact = section.getByRole("textbox", { name: "窓口の上書き" });
    // 古い保存（上書きが無い）は空で、システム設定の窓口を継承する。継承する窓口は placeholder と有効な窓口で
    // 示し、欄にはコピーしない（#2683）。
    await expect(contact).toHaveValue("");
    await expect(contact).toHaveAttribute("placeholder", "未設定（窓口 A を継承）");
    const effective = section.getByTestId("search-answer-profile-contact-effective");
    await expect(effective).toHaveText("有効な窓口: 窓口 A（システム設定の窓口を継承）");
    await expect(contact).toHaveAccessibleDescription(/有効な窓口: 窓口 A/);
    expect(await findClippedPlaceholders(page)).toEqual([]);
    await expect(section.getByRole("switch")).toHaveCount(0);
    // 定型の文の〈窓口〉に入ることは、欄の補足の 1 行で示す（節の説明は 1 文のまま。D-6264）。
    await expect(contact).toHaveAccessibleDescription(/「解決しない場合は、〈窓口〉へお問い合わせください。」の〈窓口〉に入る名前と連絡の方法を書きます。/);

    // システム設定と同じ値は、作業を止めずに「空にすると継承する」と案内する。
    const same = section.getByTestId("search-answer-profile-contact-same");
    await contact.fill("窓口 A");
    await expect(same).toHaveText("システム設定と同じ窓口です。空にすると、システム設定の窓口を継承します。");
    await section.screenshot({ path: testInfo.outputPath("search-answer-profile-contact-same.png") });
    await contact.fill("窓口 B（内線 1234）");
    await expect(same).toHaveCount(0);
    await expect(effective).toHaveText("有効な窓口: 窓口 B（内線 1234）（このプロファイルの上書き）");
    await page.getByRole("textbox", { name: "説明", exact: true }).fill("全社共通の検索設定");
    await page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true }).click();
    await expect
      .poll(() => updateBody?.config as { contact_override?: string } | undefined)
      .toMatchObject({ contact_override: "窓口 B（内線 1234）" });
    expect(updateBody?.config).not.toHaveProperty("spec_then_contact");
    await expectNoPageOverflow(page);
  });
}


test("言語資源の全体再取得は継承欄だけを更新し、編集中と保存済みの上書きを保持する", { tag: "@responsive" }, async ({ page }) => {
  let body = null as Record<string, unknown> | null;
  await mockDefaultSearchAnswerProfile(page, (value) => { body = value; });
  const fields = ["related_stopwords", "sentence_line_endings", "quote_sentence_end_chars"].map((key) => ({
    section: "answer_check_cues", key, kind: "words", choices: [], ingest: false, max_chars: 40,
  }));
  let causeValue = "なぜ";
  let pastValue = "以前";
  let calls = 0;
  await page.route(INHERITED_LANGUAGE_PACK, (route) => {
    calls++;
    const values = { answer_check_cues: { related_stopwords: [causeValue], sentence_line_endings: [pastValue], quote_sentence_end_chars: ["以後"] } };
    return route.fulfill({ json: { data: { fields, values }, error_messages: [], warning_messages: [] } });
  });
  await page.goto("/search-answer-profiles?id=bv-default");
  const section = page.getByTestId("search-answer-profile-language-pack");
  await expect(section).not.toHaveAttribute("open");
  await section.locator("summary").click();
  await expect(section).toHaveAttribute("open", "");
  const cause = section.locator("textarea").nth(0);
  const past = section.locator("textarea").nth(1);
  const future = section.locator("textarea").nth(2);
  await expect(cause).toHaveValue("なぜ");
  await past.fill("過去\n");
  causeValue = "どうして";
  const before = calls;
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    window.dispatchEvent(new Event("visibilitychange"));
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    window.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(() => calls).toBeGreaterThan(before);
  await expect(cause).toHaveValue("どうして");
  await expect(past).toHaveValue("過去\n");
  await future.fill("今後");
  await page.getByRole("textbox", { name: "説明", exact: true }).fill("合成の説明");
  await page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => (body?.config as { language_pack?: unknown } | undefined)?.language_pack)
    .toEqual({ answer_check_cues: { sentence_line_endings: ["過去"], quote_sentence_end_chars: ["今後"] } });
  causeValue = "理由";
  pastValue = "過去";
  const savedCalls = calls;
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    window.dispatchEvent(new Event("visibilitychange"));
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    window.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(() => calls).toBeGreaterThan(savedCalls);
  await expect(cause).toHaveValue("理由");
  await expect(past).toHaveValue(/過去/);
  await future.fill("変更中");
  await page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "変更を破棄", exact: true }).click();
  await expect(future).toHaveValue("今後");
  await expect(cause).toHaveValue("理由");
  // 全体と同じになっても、別の欄の保存で明示的な上書きを消さない。
  await future.fill("将来");
  await page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => (body?.config as { language_pack?: unknown } | undefined)?.language_pack)
    .toEqual({ answer_check_cues: { sentence_line_endings: ["過去"], quote_sentence_end_chars: ["将来"] } });
  await expectNoPageOverflow(page);
  await page.screenshot({ path: test.info().outputPath("inherited-language-refresh.png"), fullPage: true });
});

test("一覧は列見出しの並べ替えをサーバーへ送り、再読込しても残す（#7461）", async ({ page, isMobile }) => {
  test.skip(isMobile, "見出しは広い画面だけに出る（狭い画面の選択は feedback.spec）");
  await mockSearchAnswerProfiles(page, Array.from({ length: 210 }, (_, i) => ({ ...accountingView, id: `sort-${i}`, name: `プロファイル ${i}` })));
  const requests: URLSearchParams[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/search-answer-profiles" && url.searchParams.get("limit") === "100") requests.push(url.searchParams);
  });
  await page.goto("/search-answer-profiles");
  const pagination = page.getByTestId("search-answer-profiles-pagination");
  await jumpToPage(pagination, 2);
  await expect(page.getByRole("columnheader", { name: "名前" })).toHaveAttribute("aria-sort", "ascending");
  expect(requests.every((params) => !params.has("sort"))).toBe(true);
  await page.getByRole("columnheader", { name: "参照 KB" }).getByRole("button").click();
  await expect.poll(() => requests.at(-1)?.toString()).toContain("sort=knowledge_base_count&order=asc");
  expect(requests.at(-1)?.get("offset")).toBe("0");
  await expect(pagination).toContainText("1–100 / 210 件");
  await page.reload();
  await expect(page.getByRole("columnheader", { name: "参照 KB" })).toHaveAttribute("aria-sort", "ascending");
});

test("主一覧は高い画面の余白へ拡張し、ページ送りを維持する", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockSearchAnswerProfiles(page, Array.from({ length: 210 }, (_, i) => ({ ...accountingView, id: `viewport-${i}`, name: `プロファイル ${i}` })));
  await page.goto("/search-answer-profiles");
  await expectGrowingList(page, testInfo, "search-answer-profiles");
});

test("プロファイルの知識の Tab は段階順で、質問の理解を出さない", { tag: "@responsive" }, async ({ page }) => {
  await mockDefaultSearchAnswerProfile(page, () => {});
  await mockProfileLanguagePackSuccess(page);
  await page.goto("/search-answer-profiles?id=bv-default");
  const tabs = page.getByRole("tablist", { name: "プロファイルの知識", exact: true });
  await expect(tabs.getByRole("tab")).toHaveText(["登録済み Q&A", "用語・同義語", "業務ガイド"]);
  await expect(page.getByTestId("search-answer-profile-language-pack")).toBeVisible();
  await expectNoPageOverflow(page);
  await page.screenshot({ path: test.info().outputPath("knowledge-tabs-without-question-understanding.png"), fullPage: true });
});


test("検索・回答プロファイルの権限だけの利用者が、編集画面を開いて保存できる (#7637)", { tag: "@responsive" }, async ({ page }) => {
  let body = null as Record<string, unknown> | null;
  await mockDefaultSearchAnswerProfile(page, (value) => { body = value; });
  await mockProfileLanguagePackSuccess(page);
  await mockAuthUser(page, { permissions: ["menu.search_answer_profiles"], allowed_search_answer_profile_ids: ["bv-default"] });
  // 設定の画面の API は、それぞれの設定の権限が無ければ 403（backend の `ROUTE_PERMISSIONS`）。
  const forbidden: string[] = [];
  await page.route("**/api/settings/**", (route) => {
    forbidden.push(new URL(route.request().url()).pathname);
    return route.fulfill({
      status: 403,
      json: { data: null, error_messages: ["この機能を利用する権限がありません。"], warning_messages: [], error_code: "SECURITY_ROUTE_FORBIDDEN" },
    });
  });
  await page.goto("/search-answer-profiles?id=bv-default");
  const reply = page.getByLabel("根拠不足の前置き", { exact: true });
  await expect(reply).toHaveValue("合成の前置き。");
  await reply.fill("上書きの前置き。");
  await page.getByRole("textbox", { name: "説明", exact: true }).fill("合成の説明");
  await page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => body?.config).toMatchObject({
    language_pack: { answer_labels: { insufficient_evidence_summary: "上書きの前置き。" } },
  });
  await expect(page).toHaveURL(/\/search-answer-profiles\?id=bv-default$/);
  await expect(page.getByRole("heading", { name: "この機能を利用する権限がありません" })).toHaveCount(0);
  expect(forbidden).toEqual([]);
  await expectNoPageOverflow(page);
});

test("固定返信は継承する組み込みの値を示し、二欄を別々に戻しても他の上書きを残す (#5463)", { tag: "@responsive" }, async ({ page }, testInfo) => {
  let body = null as Record<string, unknown> | null;
  const unchanged = { answer_check_cues: { related_stopwords: ["合成の保持語"] }, answer_labels: { abstention_guidance: "合成の保持する案内。" } };
  await mockDefaultSearchAnswerProfile(page, value => { body = value; }, {}, { language_pack: unchanged });
  const labels = { insufficient_evidence_summary: "組み込みの合成要約。", empty_search_guidance: "組み込みの合成案内。", abstention_guidance: "全体の別案内。" };
  const values = { answer_labels: labels, answer_check_cues: { related_stopwords: ["全体の語"] }, question_cues: { subquestion_reference_followers: ["合成の印"] } };
  const fields = [
    ...Object.keys(labels).map(key => ({ section: "answer_labels", key, kind: "text", multiline: true, choices: [], ingest: false, max_chars: 2000 })),
    { section: "answer_check_cues", key: "related_stopwords", kind: "words", choices: [], ingest: false, max_chars: 40 },
    { section: "question_cues", key: "subquestion_reference_followers", kind: "words", choices: [], ingest: false, max_chars: 40 },
  ];
  let draftReads = 0;
  await page.route("**/api/settings/language-pack/draft", async route => {
    draftReads += 1;
    await route.fulfill({ json: { data: { draft_effective: { answer_labels: { insufficient_evidence_summary: "未公開の草稿。" } } }, error_messages: [], warning_messages: [] } });
  });
  await page.route(INHERITED_LANGUAGE_PACK, route => route.fulfill({ json: { data: { fields, values }, error_messages: [], warning_messages: [] } }));
  await page.goto("/search-answer-profiles?id=bv-default");
  const section = page.getByTestId("empty-evidence-response-settings");
  const summary = section.getByLabel("根拠不足の前置き", { exact: true });
  const guidance = section.getByLabel("検索で根拠がないときの確認案内", { exact: true });
  const preview = section.getByTestId("empty-evidence-response-preview");
  await expect(section).toBeVisible();
  await expect(summary).toHaveValue(labels.insufficient_evidence_summary);
  await expect(guidance).toHaveValue(labels.empty_search_guidance);
  await expect(preview).toHaveJSProperty("textContent", labels.insufficient_evidence_summary + labels.empty_search_guidance);
  expect(draftReads).toBe(0);
  // 「窓口」と同じ形の fieldset（見出しは legend。入力欄とプレビューはその中。#5463）。枠は持たない（#6199）。
  await expect(section).toHaveJSProperty("tagName", "FIELDSET");
  await expect(section.locator("legend")).toHaveText("根拠がないときの固定返信");
  await expect(page.getByRole("group", { name: "根拠がないときの固定返信" })).toContainText("基本本文のプレビュー");
  await section.screenshot({ path: testInfo.outputPath("empty-evidence-profile-fieldset.png") });
  await expect(section.getByText("組み込みの値", { exact: true })).toHaveCount(2);
  const save = page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true });
  const expected = (extra: Record<string, string>) => ({ ...unchanged, answer_labels: { ...unchanged.answer_labels, ...extra } });
  await summary.fill("プロファイルの合成要約。");
  await guidance.fill("プロファイルの合成案内。");
  await page.getByRole("textbox", { name: "説明", exact: true }).fill("合成の説明。");
  await expect(section.getByText("このプロファイルで上書き", { exact: true })).toHaveCount(2);
  await save.click();
  await expect.poll(() => (body?.config as { language_pack?: unknown } | undefined)?.language_pack).toEqual(expected({ insufficient_evidence_summary: "プロファイルの合成要約。", empty_search_guidance: "プロファイルの合成案内。" }));
  await section.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("empty-evidence-profile-overridden.png"), fullPage: true });
  const advanced = page.getByTestId("search-answer-profile-language-pack");
  await advanced.locator("summary").click();
  await advanced.getByRole("tab", { name: "回答を確かめて表す", exact: true }).click();
  await expect(advanced.getByLabel("根拠不足の前置き", { exact: true })).toHaveCount(0);
  await expect(advanced.getByLabel("検索で根拠がないときの確認案内", { exact: true })).toHaveCount(0);
  await section.getByRole("button", { name: "組み込みの値に戻す", exact: true }).nth(0).click();
  await expect(summary).toHaveValue(labels.insufficient_evidence_summary);
  await expect(guidance).toHaveValue("プロファイルの合成案内。");
  await expect(section.getByText("組み込みの値", { exact: true })).toHaveCount(1);
  await expect(section.getByText("このプロファイルで上書き", { exact: true })).toHaveCount(1);
  await save.click();
  await expect.poll(() => (body?.config as { language_pack?: unknown } | undefined)?.language_pack).toEqual(expected({ empty_search_guidance: "プロファイルの合成案内。" }));
  await section.getByRole("button", { name: "組み込みの値に戻す", exact: true }).click();
  await save.click();
  await expect.poll(() => (body?.config as { language_pack?: unknown } | undefined)?.language_pack).toEqual(unchanged);
  await page.reload();
  await expect(summary).toHaveValue(labels.insufficient_evidence_summary);
  await expect(guidance).toHaveValue(labels.empty_search_guidance);
  await expect(preview).toHaveJSProperty("textContent", labels.insufficient_evidence_summary + labels.empty_search_guidance);
  await expect(section.getByRole("button", { name: "組み込みの値に戻す", exact: true })).toHaveCount(0);
  expect(draftReads).toBe(0);
  await expect(section.getByText("組み込みの値", { exact: true })).toHaveCount(2);
  await section.scrollIntoViewIfNeeded();
  await expectNoPageOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("empty-evidence-profile-restored.png"), fullPage: true });
});


test("固定返信の読込みと再試行は折り畳みの外に出し、再取得失敗でも編集中の値を失わない", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockDefaultSearchAnswerProfile(page, () => {});
  const labels = { insufficient_evidence_summary: "合成の公開済み要約。", empty_search_guidance: "合成の公開済み案内。" };
  const fields = Object.keys(labels).map(key => ({ section: "answer_labels", key, kind: "text", multiline: true, choices: [], ingest: false, max_chars: 2000 }));
  let release = () => {};
  const pending = new Promise<void>(resolve => { release = resolve; });
  let fail = false;
  let calls = 0;
  await page.route(INHERITED_LANGUAGE_PACK, async route => {
    calls += 1;
    await pending;
    await route.fulfill(fail
      ? { status: 500, json: { data: null, error_messages: ["合成の読取り失敗。"], warning_messages: [] } }
      : { json: { data: { fields, values: { answer_labels: labels } }, error_messages: [], warning_messages: [] } });
  });
  await page.goto("/search-answer-profiles?id=bv-default");
  const loading = page.getByTestId("search-answer-profile-language-pack-loading");
  await expect(loading).toBeVisible();
  await expect(loading).toContainText("言語資源");
  const description = page.getByRole("textbox", { name: "説明", exact: true });
  await expect(description).toBeEditable();
  await description.fill("読込み中も保持する合成説明。");
  await expect(page.getByTestId("search-answer-profile-language-pack")).toHaveCount(0);
  await loading.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("empty-evidence-profile-loading.png"), fullPage: true });
  release();
  const section = page.getByTestId("empty-evidence-response-settings");
  await expect(section).toBeVisible();
  const advanced = page.getByTestId("search-answer-profile-language-pack");
  await expect(advanced).not.toHaveAttribute("open");
  const summary = section.getByLabel("根拠不足の前置き", { exact: true });
  await summary.fill("編集中の合成要約。");
  fail = true;
  const before = calls;
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    window.dispatchEvent(new Event("visibilitychange"));
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    window.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(() => calls).toBeGreaterThan(before);
  const failure = page.getByTestId("search-answer-profile-language-pack-load-failed");
  await expect(failure).toBeVisible({ timeout: 15_000 });
  await expect(advanced).toHaveCount(0);
  await expect(section).toHaveCount(0);
  await expect(description).toHaveValue("読込み中も保持する合成説明。");
  await expect(description).toBeEditable();
  await expect(page.getByTestId("search-answer-profile-language-pack-load-failed")).toHaveCount(1);
  await failure.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("empty-evidence-profile-refetch-failed.png"), fullPage: true });
  fail = false;
  await failure.getByRole("button", { name: "再試行", exact: true }).click();
  await expect(failure).toHaveCount(0);
  await expect(summary).toHaveValue("編集中の合成要約。");
  await expect(advanced).not.toHaveAttribute("open");
  await expect(section.getByLabel("検索で根拠がないときの確認案内", { exact: true })).toHaveValue(labels.empty_search_guidance);
  await expectNoPageOverflow(page);
});


/** 成功状態のフォーム構造を検査するテスト用。未モック API の 404 を成功状態と混ぜない。 */
async function mockProfileLanguagePackSuccess(page: Page) {
  const values = {
    answer_labels: { insufficient_evidence_summary: "合成の前置き。", empty_search_guidance: "合成の確認案内。" },
    answer_check_cues: { related_stopwords: ["合成の語"] },
  };
  const fields = [
    ...Object.keys(values.answer_labels).map(key => ({ section: "answer_labels", key, kind: "text", multiline: true, choices: [], ingest: false, max_chars: 1000 })),
    { section: "answer_check_cues", key: "related_stopwords", kind: "words", choices: [], ingest: false, max_chars: 40 },
  ];
  await page.route(INHERITED_LANGUAGE_PACK, route => route.fulfill({ json: { data: { fields, values }, error_messages: [], warning_messages: [] } }));
}


test("固定返信の保存済みBOMは保持し、NEL編集と個別の組み込みの値への復元を区別する", { tag: "@responsive" }, async ({ page }, testInfo) => {
  let body = null as Record<string, unknown> | null;
  const globalLabels = { insufficient_evidence_summary: "\uFEFF合成の公開済み前置き。\uFEFF", empty_search_guidance: "\uFEFF合成の全体案内。\uFEFF", abstention_guidance: "\uFEFF合成の汎用全体案内。\uFEFF" };
  const savedGuidance = "\uFEFF合成の保存済み上書き。\uFEFF";
  const unrelated = { answer_check_cues: { related_stopwords: ["合成の保持語"] }, answer_labels: { abstention_guidance: "\uFEFF合成の維持する別案内。\uFEFF" } };
  await mockDefaultSearchAnswerProfile(page, value => { body = value; }, {}, { language_pack: { ...unrelated, answer_labels: { ...unrelated.answer_labels, empty_search_guidance: savedGuidance } } });
  const values = { answer_labels: globalLabels, answer_check_cues: { related_stopwords: ["全体の語"] } };
  const fields = [
    ...Object.keys(globalLabels).map(key => ({ section: "answer_labels", key, kind: "text", multiline: true, choices: [], ingest: false, max_chars: 2000 })),
    { section: "answer_check_cues", key: "related_stopwords", kind: "words", choices: [], ingest: false, max_chars: 40 },
  ];
  await page.route(INHERITED_LANGUAGE_PACK, route => route.fulfill({ json: { data: { fields, values }, error_messages: [], warning_messages: [] } }));
  await page.goto("/search-answer-profiles?id=bv-default");
  const section = page.getByTestId("empty-evidence-response-settings");
  const summary = section.getByLabel("根拠不足の前置き", { exact: true });
  const guidance = section.getByLabel("検索で根拠がないときの確認案内", { exact: true });
  const preview = section.getByTestId("empty-evidence-response-preview");
  await expect(summary).toHaveValue(globalLabels.insufficient_evidence_summary);
  await expect(guidance).toHaveValue(savedGuidance);
  // Python stripはBOMを除去しない。未編集の保存値へJavaScript trimを再適用しない。
  await expect(preview).toHaveJSProperty("textContent", globalLabels.insufficient_evidence_summary + savedGuidance);
  await expect(section.getByText("組み込みの値", { exact: true })).toHaveCount(1);
  await expect(section.getByText("このプロファイルで上書き", { exact: true })).toHaveCount(1);
  const edited = "\u0085合成の編集中前置き。\u0085";
  await summary.fill(edited);
  await expect(preview).toHaveJSProperty("textContent", "合成の編集中前置き。" + savedGuidance);
  await page.getByRole("textbox", { name: "説明", exact: true }).fill("合成のUnicode境界の確認。");
  const save = page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true });
  await save.click();
  // NELは現在の保存用JS trimでは残り、backendで本文にする際だけ除去される。
  await expect.poll(() => (body?.config as { language_pack?: unknown } | undefined)?.language_pack).toEqual({ ...unrelated, answer_labels: { ...unrelated.answer_labels, insufficient_evidence_summary: edited, empty_search_guidance: savedGuidance } });
  await section.getByRole("button", { name: "組み込みの値に戻す", exact: true }).nth(0).click();
  await expect(summary).toHaveValue(globalLabels.insufficient_evidence_summary);
  await expect(preview).toHaveJSProperty("textContent", globalLabels.insufficient_evidence_summary + savedGuidance);
  await save.click();
  await expect.poll(() => (body?.config as { language_pack?: unknown } | undefined)?.language_pack).toEqual({ ...unrelated, answer_labels: { ...unrelated.answer_labels, empty_search_guidance: savedGuidance } });
  await section.getByRole("button", { name: "組み込みの値に戻す", exact: true }).click();
  await save.click();
  await expect.poll(() => (body?.config as { language_pack?: unknown } | undefined)?.language_pack).toEqual(unrelated);
  await page.reload();
  await expect(summary).toHaveValue(globalLabels.insufficient_evidence_summary);
  await expect(guidance).toHaveValue(globalLabels.empty_search_guidance);
  await expect(preview).toHaveJSProperty("textContent", globalLabels.insufficient_evidence_summary + globalLabels.empty_search_guidance);
  await expect(section.getByText("組み込みの値", { exact: true })).toHaveCount(2);
  await expect(section.getByRole("button", { name: "組み込みの値に戻す", exact: true })).toHaveCount(0);
  // 高度な一覧の同じ復元操作も、保存済みBOMを再直列化せずキーだけを削除する。
  const advanced = page.getByTestId("search-answer-profile-language-pack");
  await advanced.locator("summary").click();
  await advanced.getByRole("tab", { name: "回答の表示", exact: true }).click();
  const generic = advanced.getByLabel("回答できないときの確認案内", { exact: true });
  await expect(generic).toHaveValue(unrelated.answer_labels.abstention_guidance);
  const restore = advanced.getByRole("button", { name: "全体の既定に戻す", exact: true });
  await expect(restore).toHaveCount(1);
  await restore.click();
  await expect(generic).toHaveValue(globalLabels.abstention_guidance);
  await save.click();
  await expect.poll(() => (body?.config as { language_pack?: unknown } | undefined)?.language_pack).toEqual({ answer_check_cues: unrelated.answer_check_cues });
  await page.reload();
  await advanced.locator("summary").click();
  await advanced.getByRole("tab", { name: "回答の表示", exact: true }).click();
  await expect(generic).toHaveValue(globalLabels.abstention_guidance);
  await expect(restore).toHaveCount(0);
  await expect(summary).toHaveValue(globalLabels.insufficient_evidence_summary);
  await expect(preview).toHaveJSProperty("textContent", globalLabels.insufficient_evidence_summary + globalLabels.empty_search_guidance);
  await expectNoPageOverflow(page);
  await section.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("empty-evidence-saved-BOM-restored.png"), fullPage: true });
});

test("プロファイルの説明は3行で編集し、Enterで保存せず内部改行を保存して再表示する", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const updates: Record<string, unknown>[] = [];
  await mockDefaultSearchAnswerProfile(page, (body) => updates.push(body));
  await mockProfileLanguagePackSuccess(page);
  await page.goto("/search-answer-profiles?id=bv-default");
  const description = page.getByRole("textbox", { name: "説明", exact: true });
  const text = await editThreeLineProse(description);
  expect(updates).toHaveLength(0);
  await page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => updates.at(-1)?.description).toBe(text);
  await page.reload();
  await expect(description).toHaveValue(text);
  await expectNoPageOverflow(page);
  await description.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("multiline-profile-description.png") });
});

test("固定返信の本文は3行で編集し、改行を保存して再表示し組み込みの値へ戻せる", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const updates: Record<string, unknown>[] = [];
  await mockDefaultSearchAnswerProfile(page, (body) => updates.push(body));
  await mockProfileLanguagePackSuccess(page);
  await page.goto("/search-answer-profiles?id=bv-default");
  await page.getByRole("textbox", { name: "説明", exact: true }).fill("合成の説明。");
  const section = page.getByTestId("empty-evidence-response-settings");
  const summary = section.getByLabel("根拠不足の前置き", { exact: true });
  const guidance = section.getByLabel("検索で根拠がないときの確認案内", { exact: true });
  const text = await editThreeLineProse(summary);
  await expect(guidance).toHaveJSProperty("tagName", "TEXTAREA");
  await expect(guidance).toHaveAttribute("rows", "3");
  expect(updates).toHaveLength(0);
  const save = page.getByRole("group", { name: "確定の操作" }).getByRole("button", { name: "保存", exact: true });
  await save.click();
  await expect.poll(() => updates.at(-1)?.config).toMatchObject({ language_pack: { answer_labels: { insufficient_evidence_summary: text } } });
  await page.reload();
  await expect(summary).toHaveValue(text);
  await expect(section.getByTestId("empty-evidence-response-preview")).toHaveJSProperty("textContent", text + "合成の確認案内。");
  await section.getByRole("button", { name: "組み込みの値に戻す", exact: true }).click();
  await save.click();
  await expect.poll(() => (updates.at(-1)?.config as { language_pack?: unknown })?.language_pack).toEqual({});
  await page.reload();
  await expect(summary).toHaveValue("合成の前置き。");
  await expect(section.getByText("組み込みの値", { exact: true })).toHaveCount(2);
  await expectNoPageOverflow(page);
  await section.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("multiline-fixed-response-profile.png") });
});
