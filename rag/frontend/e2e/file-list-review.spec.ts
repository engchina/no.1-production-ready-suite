import { findFieldLoadFailureViolations } from "../../../platform/packages/ui/e2e/field-load-failure";
import { openFileListFilters, closeFileListFilters } from "./_helpers";
import { expectGrowingList } from "./_list-viewport";
import type { SourceProfile } from "../src/lib/api";
import { expect, type Page, test } from "./fixtures/test";
import { expectNoPageOverflow, mockAuthUser, mockDatabaseReady, mockLocalAuth } from "./_helpers";
import { t } from "../src/lib/i18n";

// Issue 281: 文書インデックスの不具合（範囲外のページ・投入結果の通知・検索欄の blur・状態の絞り込み・
// 削除の後始末の警告）の回帰。desktop / mobile の両 project で動く。

type FileStatus = "UPLOADED" | "PREPROCESSED" | "INGESTING" | "INDEXED" | "ERROR";

interface DocumentSummary {
  id: string;
  file_name: string;
  status: FileStatus;
  category_name: string | null;
  content_type: string | null;
  file_size_bytes: number | null;
  content_sha256: string | null;
  duplicate_of_document_id: string | null;
  uploaded_at: string;
  indexed_at: string | null;
  knowledge_bases: { id: string; name: string }[];
  source_profile: SourceProfile | null;
  layers_rebuild_required?: boolean;
  superseded_by_document_id?: string | null;
  is_superseded?: boolean;
  // 言語資源の使用版（合成の応答をそのまま返すので形は問わない。#4566）。
  language_pack?: unknown;
}

interface BulkItem {
  document_id: string;
  outcome: "accepted" | "already_active" | "skipped" | "rejected";
  reason: string | null;
  message: string | null;
  job_id: string | null;
}

interface MockOptions {
  onEnqueue?: (id: string) => { status: number; json: unknown };
  /** 一括投入（#2674）の文書ごとの結果。既定はすべて受付済み。 */
  onBulkItem?: (id: string) => BulkItem;
  /** 一括投入の要求を通信断にする。 */
  abortBulk?: boolean;
  /** 一括投入の要求の本文（document_ids）を記録する。 */
  bulkRequests?: string[][];
  deleteWarnings?: string[];
  /** 一覧の応答を遅らせる（返した Promise が解決するまで応答しない）。 */
  delayList?: (url: URL) => Promise<void> | undefined;
  /** 言語資源の状態の絞り込みを、backend と同じく文書の status（旧版は superseded）で行う（#4601）。 */
  filterLanguagePackStatus?: boolean;
}

test.beforeEach(async ({ page }) => {
  await mockDatabaseReady(page);
  await mockLocalAuth(page);
});

test("文書種別は未分類でも原本の PDF・Word・Excel を表示する", async ({ page }, testInfo) => {
  const documents = [
    documentSummary("type-pdf", "sample.pdf", "INDEXED"),
    documentSummary("type-word", "sample.docx", "UPLOADED"),
    documentSummary("type-excel", "sample.xlsx", "INDEXED"),
    documentSummary("type-slides", "sample.pptx", "ERROR"),
    documentSummary("type-unknown", "source", "UPLOADED"),
  ];
  for (const document of documents) { document.category_name = null; document.content_type = null; }
  documents[0].source_profile = {
    original_file_name: "sample.pdf", sanitized_file_name: "sample.pdf", extension: ".pdf",
    content_type: "application/pdf", inferred_content_type: "application/pdf", modality: "pdf",
    file_size_bytes: 1024, content_sha256: "", parser_profile: "enterprise_ai_pdf_layout",
    parser_backend: "docling", parser_version: "1", preview_kind: "pdf", text_charset: null,
    duplicate_of_document_id: null, unsupported_reason: null, quality_status: "ready", quality_warnings: [],
  };
  // 旧カテゴリがあってもファイル形式とは混同しない。
  documents[1].category_name = "カテゴリ A";
  await mockFileListApi(page, documents);
  await page.goto("/file-list");
  // 列は 104rem 以上で出し、それより狭い画面はファイル名の下の補足に畳む（#6297・#7668）。
  for (const [index, label] of ["PDF", "Word", "Excel", "PowerPoint", "不明"].entries()) {
    const row = page.getByRole("row").filter({ has: page.getByRole("link", {name: documents[index].file_name, exact: true}) });
    await expect(row.locator('td, [data-table-narrow-summary-item="category"]').filter({ visible: true, hasText: label })).toBeVisible();
    await expect(row).not.toContainText("カテゴリ A");
  }
  await expectNoPageOverflow(page);
  await page.getByRole("columnheader", { name: "ファイル名", exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({path: testInfo.outputPath("document-types.png"), fullPage: true});
});

// #7668: ほかの列を足すたびに主な列が縮み、ファイル名が 3 行以上に折れていた。どの幅でも名前を読め、行の操作まで収める。
test("20 文字のファイル名は 2 行以内で読め、表は横にスクロールしない", async ({ page }) => {
  const name = "月次報告の記入例と注意点の一覧表.xlsx";
  expect(name).toHaveLength(21);
  const documents = Array.from({ length: 30 }, (_, index) => ({
    ...documentSummary(`doc-${index}`, index ? `合成の資料_${index}.pdf` : name, "PREPROCESSED"),
    classification: { large_category: "業務手順", middle_category: "在庫", small_category: null },
    updated_at: "2026-12-18T10:30:00Z",
    knowledge_bases: [{ id: "kb-1", name: "業務手順の資料" }],
    language_pack: { current_release_id: "r-3", current_version: 3, superseded: false, status: "different", recipes: [] },
  }));
  await mockFileListApi(page, documents);
  for (const width of [1280, 1440, 1536, 1680, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/file-list");
    const link = page.getByRole("link", { name, exact: true });
    await expect(link).toBeVisible();
    const lines = await link.evaluate((node) => node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight));
    expect(Math.round(lines), `${width}px の行数`).toBeLessThanOrEqual(2);
    const overflow = await page.getByTestId("file-list-scroll-region").evaluate((node) => node.scrollWidth - node.clientWidth);
    expect(overflow, `${width}px の横のはみ出し`).toBeLessThanOrEqual(0);
    // 畳んだ値は消さず、補足か列のどちらかに出す。
    const row = page.getByRole("row").filter({ has: link });
    for (const value of ["Excel", "1.0 KB", "2026/06/16 09:00"]) await expect(row).toContainText(value);
  }
});

test("最後のページの最後の 1 件を削除したら、1 つ前のページへ戻る", async ({ page }) => {
  const documents = Array.from({ length: 201 }, (_, index) =>
    documentSummary(`doc-${index + 1}`, `file-${String(index + 1).padStart(2, "0")}.txt`, "INDEXED")
  );
  await mockFileListApi(page, documents);

  await page.goto("/file-list");
  // 共通の Pagination（100 件/ページ、#265・#7208）。3 ページ目へ移る。
  const pagination = page.getByTestId("file-list-pagination");
  await pagination.getByRole("button", { name: "次へ" }).click();
  await pagination.getByRole("button", { name: "次へ" }).click();
  await expect(pagination).toContainText("201–201 / 201 件");

  const last = documents[200];
  await page.getByRole("button", { name: `${last.file_name} の操作` }).click();
  await page.getByRole("menuitem", { name: `${last.file_name} を削除` }).click();
  await page
    .getByRole("alertdialog", { name: "このドキュメントを削除しますか？" })
    .getByRole("button", { name: "削除" })
    .click();

  // 空の 3 ページ目に「該当なし」とだけ出してページ送りが消える状態にしない。
  await expect(pagination).toContainText("101–200 / 200 件");
  await expect(page.getByRole("link", { name: "file-101.txt" })).toBeVisible();
  await expect(page.getByText("該当するドキュメントがありません。")).toHaveCount(0);
});

test("ファイル準備の投入の失敗・スキップを通知する", async ({ page }) => {
  const documents = [
    documentSummary("doc-queued", "queued.txt", "UPLOADED"),
    documentSummary("doc-dup", "duplicate.txt", "UPLOADED"),
  ];
  await mockFileListApi(page, documents, {
    onEnqueue: (id) =>
      id === "doc-queued"
        ? {
            status: 409,
            json: {
              data: null,
              error_messages: [
                "このドキュメントは取込待ちまたは取込中です。完了してから再実行してください。",
              ],
              warning_messages: [],
            },
          }
        : {
            status: 200,
            json: {
              data: ingestionJob(id, "SKIPPED", "duplicate_content"),
              error_messages: [],
              warning_messages: [],
            },
          },
  });

  await page.goto("/file-list");

  await page.getByRole("button", { name: "queued.txt の操作" }).click();
  await page.getByRole("menuitem", { name: "ファイル準備を実行" }).click();
  await expect(
    page.getByText("「queued.txt」のファイル準備を開始できませんでした。").first()
  ).toBeVisible();
  await expect(
    page.getByText("このドキュメントは取込待ちまたは取込中です。完了してから再実行してください。").first()
  ).toBeVisible();

  await page.getByRole("button", { name: "duplicate.txt の操作" }).click();
  await page.getByRole("menuitem", { name: "ファイル準備を実行" }).click();
  await expect(
    page.getByText("「duplicate.txt」はファイル準備をスキップしました。").first()
  ).toBeVisible();
  await expect(page.getByText("同一内容の文書が既に登録されています。").first()).toBeVisible();
});

// #6202: 行を選んで一括操作のバーが開いても、表の位置を動かさない（次に押す行が指の下から逃げない。buttons.md §5.1）。
// 案内の行は、操作のボタンの行と同じ高さを確保する。バーが 1 行に収まる幅の確認（狭い幅ではバーが折り返して伸びる）。
for (const width of [1280, 1920]) {
  test(`行を選んでも表の位置が動かない（${width}px。#6202）`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await mockFileListApi(page, [
      documentSummary("doc-a", "a.txt", "UPLOADED"),
      documentSummary("doc-b", "b.txt", "UPLOADED"),
    ]);

    await page.goto("/file-list");
    const bulkActions = page.getByTestId("file-list-bulk-actions");
    await expect(bulkActions).toContainText("行を選ぶと、まとめて取込・削除できます。");
    const firstRowCheckbox = page.locator("tbody tr").filter({ hasText: "a.txt" }).getByRole("checkbox");
    const place = async () => ({
      rowTop: Math.round((await firstRowCheckbox.boundingBox())!.y),
      barHeight: Math.round((await bulkActions.boundingBox())!.height),
    });
    const before = await place();

    await firstRowCheckbox.check();
    await expect(bulkActions.getByRole("button", { name: "一括削除 (1)" })).toBeVisible();
    expect(await place()).toEqual(before);

    // 全件の選択の案内が足されても同じ。選択を解除して案内に戻っても同じ。
    await page.getByRole("checkbox", { name: "すべて選択" }).check();
    await expect(bulkActions).toContainText("2 件選択中");
    expect(await place()).toEqual(before);
    await bulkActions.getByRole("button", { name: "選択解除" }).click();
    await expect(bulkActions).toContainText("行を選ぶと、まとめて取込・削除できます。");
    expect(await place()).toEqual(before);
  });
}

// #2674: 一括投入はサーバーの一括の受付 API を 1 回呼び、受付済み・処理中・スキップ・受付不可の件数と理由を出す。
test("一括投入は件数と理由を出し、受付不可の文書だけを選択に残す", async ({ page }) => {
  const documents = [
    documentSummary("doc-ok", "ok.txt", "UPLOADED"),
    documentSummary("doc-ng", "ng.txt", "ERROR"),
  ];
  const bulkRequests: string[][] = [];
  await mockFileListApi(page, documents, {
    bulkRequests,
    onBulkItem: (id) =>
      id === "doc-ok"
        ? bulkItem(id, "accepted")
        : bulkItem(id, "rejected", "conflict", "このドキュメントは現在取込中です。"),
  });

  await page.goto("/file-list");
  await page.getByRole("checkbox", { name: "すべて選択" }).check();
  await page.getByRole("button", { name: "一括投入 (2)" }).click();

  const result = page.getByTestId("file-list-bulk-ingest-result");
  await expect(result).toContainText("2 件のうち 1 件のファイル準備を受け付けました。");
  await expect(result).toContainText("受付済み 1 件・処理中 0 件・スキップ 0 件・受付不可 1 件");
  await expect(result).toContainText("受付不可: このドキュメントは現在取込中です。（1 件）");
  await expect(result).toContainText("受付不可の文書は選択したままにしています。");
  // 1 回の要求で送り、受付不可の文書だけを選択に残す（失敗分まで選択を解除しない）。
  expect(bulkRequests).toEqual([["doc-ok", "doc-ng"]]);
  await expect(page.getByTestId("file-list-bulk-actions")).toContainText("1 件選択中");
  await expect(
    page.locator("tbody tr").filter({ hasText: "ng.txt" }).getByRole("checkbox")
  ).toBeChecked();
  await expect(
    page.locator("tbody tr").filter({ hasText: "ok.txt" }).getByRole("checkbox")
  ).not.toBeChecked();
  // 残した文書は理由を確かめてから、もう一度投入できる。
  await expect(page.getByRole("button", { name: "一括投入 (1)" })).toBeEnabled();

  await result.getByRole("button", { name: "一括投入の結果を閉じる" }).click();
  await expect(result).toHaveCount(0);
});

test(
  "表示中をすべて選んだら、条件に一致する全件を 1 回の操作で投入できる",
  { tag: "@responsive" },
  async ({ page }) => {
    const documents = Array.from({ length: 150 }, (_, index) =>
      documentSummary(`doc-${index + 1}`, `file-${String(index + 1).padStart(2, "0")}.txt`, "UPLOADED")
    );
    const bulkRequests: string[][] = [];
    await mockFileListApi(page, documents, { bulkRequests });

    await page.goto("/file-list");
    const bulkActions = page.getByTestId("file-list-bulk-actions");
    await page.getByRole("checkbox", { name: "すべて選択" }).check();
    await expect(bulkActions).toContainText("100 件選択中");
    await bulkActions.getByRole("button", { name: "条件に一致する 150 件をすべて選択" }).click();

    await expect(bulkActions).toContainText("条件に一致する 150 件をすべて選択中");
    // 全ページを選んだ間は一括投入だけ（削除は表示中の行を選んで行う）。
    await expect(bulkActions.getByRole("button", { name: /一括削除/ })).toBeDisabled();
    await expectNoPageOverflow(page);
    await bulkActions.getByRole("button", { name: "一括投入 (150)" }).click();

    await expect(
      page.getByText("150 件のファイル準備を受け付けました。").first()
    ).toBeVisible();
    expect(bulkRequests).toHaveLength(1);
    expect(bulkRequests[0]).toHaveLength(150);
    expect(new Set(bulkRequests[0])).toEqual(new Set(documents.map((item) => item.id)));
    await expect(bulkActions).toContainText("行を選ぶと、まとめて取込・削除できます。");
    await expect(page.getByTestId("file-list-bulk-ingest-result")).toHaveCount(0);
  }
);

test(
  "絞り込みを変えた直後は、前の条件の件数で全件の選択・一括投入を出さない（#2696）",
  { tag: "@responsive" },
  async ({ page }) => {
    const documents = [
      ...Array.from({ length: 120 }, (_, index) =>
        documentSummary(`doc-u-${index + 1}`, `upload-${String(index + 1).padStart(2, "0")}.txt`, "UPLOADED")
      ),
      ...Array.from({ length: 20 }, (_, index) =>
        documentSummary(`doc-e-${index + 1}`, `error-${String(index + 1).padStart(2, "0")}.txt`, "ERROR")
      ),
    ];
    // 状態で絞り込んだ一覧の応答だけを、手で解除するまで遅らせる（遅い一覧の API の再現）。
    let releaseFiltered: () => void = () => undefined;
    const filteredGate = new Promise<void>((resolve) => {
      releaseFiltered = resolve;
    });
    const bulkRequests: string[][] = [];
    await mockFileListApi(page, documents, {
      bulkRequests,
      delayList: (url) => (url.searchParams.get("status") === "UPLOADED" ? filteredGate : undefined),
    });

    await page.goto("/file-list");
    const bulkActions = page.getByTestId("file-list-bulk-actions");
    const selectAll = page.getByRole("checkbox", { name: "すべて選択" });
    await selectAll.check();
    await bulkActions.getByRole("button", { name: "条件に一致する 140 件をすべて選択" }).click();
    await expect(bulkActions).toContainText("条件に一致する 140 件をすべて選択中");

    // 条件を変えたら全件の選択を解除し、新しい一覧を読み込む間は前の条件の件数を出さず、押せない。
    await openFileListFilters(page);
    await page.getByRole("combobox", { name: "状態" }).click();
    await page.getByRole("option", { name: "ファイル準備待ち", exact: true }).click();
    await closeFileListFilters(page);
    await expect(bulkActions).toContainText("新しい条件の一覧を読み込んでいます。");
    await expect(bulkActions).not.toContainText("140 件");
    await expect(bulkActions.getByTestId("file-list-select-all-matching")).toHaveCount(0);
    // 未選択・読込中は Contextual Bulk Bar の一括操作ボタンを出さない（#6116）。
    await expect(bulkActions.getByRole("button", { name: /一括投入/ })).toHaveCount(0);
    await expect(bulkActions.getByRole("button", { name: /一括削除/ })).toHaveCount(0);
    await expect(selectAll).toBeDisabled();
    await expect(page.getByTestId("file-list-toolbar")).not.toContainText("140 件");
    await expectNoPageOverflow(page);

    releaseFiltered();
    await expect(page.getByTestId("file-list-toolbar")).toContainText("120 件（全 140 件）");
    await expect(bulkActions).toContainText("行を選ぶと、まとめて取込・削除できます。");
    await selectAll.check();
    await bulkActions.getByRole("button", { name: "条件に一致する 120 件をすべて選択" }).click();
    await bulkActions.getByRole("button", { name: "一括投入 (120)" }).click();

    await expect(page.getByText("120 件のファイル準備を受け付けました。").first()).toBeVisible();
    expect(bulkRequests).toHaveLength(1);
    expect(new Set(bulkRequests[0])).toEqual(
      new Set(documents.filter((item) => item.status === "UPLOADED").map((item) => item.id))
    );
  }
);

test("一括投入の結果を確かめられないときは選択を残し、再送を案内する", async ({ page }) => {
  const documents = [
    documentSummary("doc-a", "a.txt", "UPLOADED"),
    documentSummary("doc-b", "b.txt", "UPLOADED"),
  ];
  await mockFileListApi(page, documents, { abortBulk: true });

  await page.goto("/file-list");
  await page.getByRole("checkbox", { name: "すべて選択" }).check();
  await page.getByRole("button", { name: "一括投入 (2)" }).click();

  const error = page.getByTestId("file-list-bulk-ingest-error");
  await expect(error).toContainText("受付済みの文書は二重に登録せず、残りだけを受け付けます。");
  await expect(page.getByTestId("file-list-bulk-actions")).toContainText("2 件選択中");
});

test("検索欄から focus を外しただけでは選択とページを解除しない", async ({ page }) => {
  const documents = Array.from({ length: 201 }, (_, index) =>
    documentSummary(`doc-${index + 1}`, `file-${String(index + 1).padStart(2, "0")}.txt`, "UPLOADED")
  );
  await mockFileListApi(page, documents);

  await page.goto("/file-list");
  const pagination = page.getByTestId("file-list-pagination");
  await pagination.getByRole("button", { name: "次へ" }).click();
  await pagination.getByRole("button", { name: "次へ" }).click();
  await expect(pagination).toContainText("201–201 / 201 件");
  await page.locator("tbody tr").filter({ hasText: "file-201.txt" }).getByRole("checkbox").check();
  await expect(page.getByText("1 件選択中")).toBeVisible();

  const search = page.getByRole("searchbox", { name: "ファイル名・分類で検索" });
  await search.focus();
  await search.blur();

  await expect(page.getByText("1 件選択中")).toBeVisible();
  await expect(pagination).toContainText("201–201 / 201 件");
  await expect(search).toHaveAttribute("maxlength", "200");
});

test("ファイル準備確認待ちで絞り込める", async ({ page }) => {
  const documents = [
    documentSummary("doc-pre", "prepared.pdf", "PREPROCESSED"),
    documentSummary("doc-idx", "indexed.pdf", "INDEXED"),
  ];
  const requested: (string | null)[] = [];
  await mockFileListApi(page, documents, {}, (url) => requested.push(url.searchParams.get("status")));

  await page.goto("/file-list");
  // 状態の絞り込みは選択の欄（#578）。
  await openFileListFilters(page);
    await page.getByRole("combobox", { name: "状態" }).click();
  await page.getByRole("option", { name: "ファイル準備確認待ち" }).click();
  await closeFileListFilters(page);

  await expect(page.getByRole("link", { name: "prepared.pdf" })).toBeVisible();
  await expect(page.getByRole("link", { name: "indexed.pdf" })).toHaveCount(0);
  expect(requested).toContain("PREPROCESSED");
});

test("削除の後始末に失敗した警告を成功として黙らせない", async ({ page }) => {
  const documents = [documentSummary("doc-1", "policy.txt", "INDEXED")];
  await mockFileListApi(page, documents, {
    deleteWarnings: [
      "文書は削除しましたが、原本ファイルの削除に失敗しました。保存先を確認してください。",
    ],
  });

  await page.goto("/file-list");
  await page.getByRole("button", { name: "policy.txt の操作" }).click();
  await page.getByRole("menuitem", { name: "policy.txt を削除" }).click();
  await page
    .getByRole("alertdialog", { name: "このドキュメントを削除しますか？" })
    .getByRole("button", { name: "削除" })
    .click();

  await expect(
    page
      .getByText("「policy.txt」を削除しましたが、保存先のファイルの後始末に一部失敗しました。")
      .first()
  ).toBeVisible();
  await expect(
    page.getByText("原本ファイルの削除に失敗しました。保存先を確認してください。").first()
  ).toBeVisible();
});

test("自動更新の失敗では一覧と選択を残し、失敗を知らせて再試行できる（#938）", async ({ page }) => {
  // ポーリング（4 秒）と TanStack Query の再試行（1・2・4 秒）を待たずに進める。
  await page.clock.install();
  const documents = [
    documentSummary("doc-1", "running.txt", "INGESTING"),
    documentSummary("doc-2", "policy.txt", "UPLOADED"),
  ];
  await mockFileListApi(page, documents);
  let failing = false;
  // 後から登録した route が先に当たる。一覧の取得だけを失敗させる。
  await page.route("**/api/documents?**", async (route) => {
    if (!failing) {
      await route.fallback();
      return;
    }
    await route.fulfill({
      status: 500,
      json: { data: null, error_messages: ["DB に接続できません。"], warning_messages: [] },
    });
  });

  await page.goto("/file-list");
  await expect(page.getByRole("link", { name: "policy.txt" })).toBeVisible();
  await page.getByRole("checkbox", { name: "この行を選択" }).nth(1).check();
  await expect(page.getByTestId("file-list-bulk-actions")).toContainText("1 件選択中");

  const refreshed = page.getByText("最新の状態に更新しました。", { exact: true });
  await expect(refreshed).toHaveCount(0);
  await page.getByRole("button", { name: "最新情報を取得", exact: true }).click();
  await expect(refreshed).toHaveCount(1);

  failing = true;
  await page.clock.runFor(30_000);

  // 前回取得した一覧と選択は残し、全面のエラーに置き換えない。
  const warning = page.getByTestId("file-list-refresh-error");
  await expect(refreshed).toHaveCount(0);
  await expect(warning).toContainText("時点の内容を表示しています");
  await expect(warning).toContainText("DB に接続できません。");
  await expect(page.getByRole("link", { name: "policy.txt" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "この行を選択" }).nth(1)).toBeChecked();
  await expect(page.getByTestId("file-list-bulk-actions")).toContainText("1 件選択中");
  await expectNoPageOverflow(page);

  // 取得が戻ったら、再試行で失敗の表示を消す。
  failing = false;
  await warning.getByRole("button", { name: "再試行" }).click();
  await expect(warning).toHaveCount(0);
  await expect(page.getByRole("link", { name: "policy.txt" })).toBeVisible();
});

test("絞り込みのナレッジベースの候補を読み取れないときは「すべて」だけを候補なしと見せず、ツールバーの直下に失敗と再試行を出す (#4817)", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockFileListApi(page, [documentSummary("doc-idx", "indexed.pdf", "INDEXED")]);
  let knowledgeBasesFail = true;
  // 後の route が優先する（mockFileListApi の成功の応答を上書きする）。
  await page.route("**/api/knowledge-bases**", (route) =>
    knowledgeBasesFail
      ? route.fulfill({
          status: 500,
          json: {
            data: null,
            error_messages: ["ナレッジベースを読み取れませんでした。"],
            warning_messages: [],
            error_code: "database_read_failed",
          },
        })
      : route.fallback()
  );
  await page.goto("/file-list");

  const failure = page.getByTestId("file-list-knowledge-base-filter-load-failed");
  // 見出しは欄ごとの文。backend の文は畳んだ「詳細」に入れる。
  await expect(failure.getByRole("alert")).toHaveText("絞り込みに使うナレッジベースを読み込めませんでした。", { timeout: 15_000 });
  await expect(failure.getByText("ナレッジベースを読み取れませんでした。")).toBeHidden();
  expect(await findFieldLoadFailureViolations(page, { expectCount: 1 })).toEqual([]);
  // 一覧は読めるのでそのまま出す。失敗の表示はツールバーの直下。
  await expect(page.getByRole("link", { name: "indexed.pdf" })).toBeVisible();
  const toolbarBox = await page.getByTestId("file-list-toolbar").boundingBox();
  const failureBox = await failure.boundingBox();
  expect(toolbarBox !== null && failureBox !== null && failureBox.y >= toolbarBox.y + toolbarBox.height).toBe(true);
  await expectNoPageOverflow(page);
  await page.screenshot({ path: testInfo.outputPath(`file-list-knowledge-base-filter-load-failed-${testInfo.project.name}.png`) });

  knowledgeBasesFail = false;
  await failure.getByRole("button", { name: "再試行" }).click();
  await expect(failure).toHaveCount(0);
});

async function mockFileListApi(
  page: Page,
  documents: DocumentSummary[],
  options: MockOptions = {},
  onList?: (url: URL) => void
) {
  await page.route("**/api/knowledge-bases**", async (route) => {
    await route.fulfill({
      json: {
        data: { items: [], total: 0, limit: 100, offset: 0, has_next: false },
        error_messages: [],
        warning_messages: [],
      },
    });
  });

  await page.route("**/api/documents**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const parts = url.pathname.split("/").filter(Boolean);

    if (request.method() === "GET" && url.pathname === "/api/documents") {
      onList?.(url);
      await options.delayList?.(url);
      const status = url.searchParams.get("status");
      const languagePackStatus = options.filterLanguagePackStatus ? url.searchParams.get("language_pack_status") : null;
      const limit = Number(url.searchParams.get("limit") ?? "100");
      const offset = Number(url.searchParams.get("offset") ?? "0");
      const filtered = documents.filter((document) => (!status || document.status === status)
        && (!languagePackStatus || (document.language_pack as { status?: string } | null | undefined)?.status === languagePackStatus));
      await route.fulfill({
        json: {
          data: {
            items: filtered.slice(offset, offset + limit),
            total: filtered.length,
            limit,
            offset,
            has_next: offset + limit < filtered.length,
          },
          error_messages: [],
          warning_messages: [],
        },
      });
      return;
    }

    if (request.method() === "GET" && url.pathname === "/api/documents/ids") {
      const status = url.searchParams.get("status");
      const filtered = documents.filter((document) => !status || document.status === status);
      await route.fulfill({
        json: {
          data: { ids: filtered.map((item) => item.id), total: filtered.length, limit: 10000 },
          error_messages: [],
          warning_messages: [],
        },
      });
      return;
    }

    if (request.method() === "POST" && url.pathname === "/api/documents/ingestion-jobs/bulk") {
      if (options.abortBulk) {
        await route.abort("connectionreset");
        return;
      }
      const ids = (request.postDataJSON() as { document_ids: string[] }).document_ids;
      options.bulkRequests?.push(ids);
      const items = ids.map((id) => options.onBulkItem?.(id) ?? bulkItem(id, "accepted"));
      const count = (outcome: BulkItem["outcome"]) =>
        items.filter((item) => item.outcome === outcome).length;
      const reasons = new Map<string, { outcome: string; reason: string; count: number; message: string | null }>();
      for (const item of items) {
        if (!item.reason) continue;
        const key = `${item.outcome}:${item.reason}:${item.message ?? ""}`;
        const entry = reasons.get(key);
        if (entry) entry.count += 1;
        else reasons.set(key, { outcome: item.outcome, reason: item.reason, count: 1, message: item.message });
      }
      await route.fulfill({
        json: {
          data: {
            requested_count: ids.length,
            unique_count: ids.length,
            accepted_count: count("accepted"),
            already_active_count: count("already_active"),
            skipped_count: count("skipped"),
            rejected_count: count("rejected"),
            reasons: [...reasons.values()],
            items,
          },
          error_messages: [],
          warning_messages: [],
        },
      });
      return;
    }

    if (request.method() === "POST" && parts[3] === "ingestion-jobs") {
      const result = options.onEnqueue?.(parts[2]) ?? {
        status: 200,
        json: { data: ingestionJob(parts[2], "QUEUED"), error_messages: [], warning_messages: [] },
      };
      await route.fulfill(result);
      return;
    }

    if (request.method() === "DELETE" && parts.length === 3) {
      const id = parts[2];
      const index = documents.findIndex((item) => item.id === id);
      const document = documents[index];
      documents.splice(index, 1);
      await route.fulfill({
        json: {
          data: {
            id,
            file_name: document.file_name,
            object_storage_path: `local://uploaded/${document.file_name}`,
            object_deleted: (options.deleteWarnings ?? []).length === 0,
            artifact_deleted_count: 0,
            artifact_delete_failed_count: 0,
          },
          error_messages: [],
          warning_messages: options.deleteWarnings ?? [],
        },
      });
      return;
    }

    // 投入後の再取得（ジョブ一覧など）は空で返す。
    await route.fulfill({ json: { data: [], error_messages: [], warning_messages: [] } });
  });
}

function bulkItem(
  documentId: string,
  outcome: BulkItem["outcome"],
  reason: string | null = null,
  message: string | null = null
): BulkItem {
  return {
    document_id: documentId,
    outcome,
    reason,
    message,
    job_id: outcome === "accepted" ? `job-${documentId}` : null,
  };
}

function ingestionJob(documentId: string, status: string, skipReason: string | null = null) {
  return {
    id: `job-${documentId}`,
    document_id: documentId,
    recipe_id: null,
    recipe_revision: null,
    status,
    phase: "PREPROCESS",
    parser_profile: "local_text_structure",
    quality_warnings: [],
    skip_reason: skipReason,
    error_message: null,
    attempt_count: 0,
    max_attempts: 3,
    queued_at: "2026-09-28T00:00:00Z",
    started_at: null,
    finished_at: status === "SKIPPED" ? "2026-09-28T00:00:00Z" : null,
  };
}

for (const theme of ["light", "dark"] as const) {
  test(`作り直しが必要な派生情報がある文書に、状態の横へ印を出す (${theme})`, async ({
    page,
  }, testInfo) => {
    // 外観の選好（共有 UI の ui-store が保存する値）を読み込みの前に入れておく。
    await page.addInitScript((value) => {
      window.localStorage.setItem(
        "production-ready-suite.ui",
        JSON.stringify({ state: { theme: value }, version: 0 })
      );
    }, theme);
    const stale = { ...documentSummary("doc-stale", "stale.pdf", "INDEXED"), layers_rebuild_required: true };
    const fresh = documentSummary("doc-fresh", "fresh.pdf", "INDEXED");
    await mockFileListApi(page, [stale, fresh]);

    await page.goto("/file-list");

    // 状態（索引済み）はそのままに、警告の印をアイコンと文言で添える（#550）。
    const badge = page.getByTestId("file-list-rebuild-doc-stale");
    await expect(badge).toContainText("作り直しが必要");
    await expect(badge.locator("svg")).toHaveCount(1);
    await expect(badge).toHaveAttribute("title", /「再処理」すると作り直せます/);
    await expect(page.getByTestId("file-list-rebuild-doc-fresh")).toHaveCount(0);
    await expect(badge.locator("..")).toContainText("索引済み");
    await expectNoPageOverflow(page);
    await page.screenshot({
      path: testInfo.outputPath(`file-list-rebuild-${theme}.png`),
      fullPage: true,
    });
  });
}

test("新しい版に置き換えた文書（旧版）に印を出す（#1248）", async ({ page }) => {
  const old = {
    ...documentSummary("doc-v1", "manual-v1.pdf", "INDEXED"),
    superseded_by_document_id: "doc-v2",
    is_superseded: true,
  };
  const current = documentSummary("doc-v2", "manual-v2.pdf", "INDEXED");
  await mockFileListApi(page, [old, current]);

  await page.goto("/file-list");

  // 状態（索引済み）はそのままに、旧版の印をアイコンと文言で添える。
  const badge = page.getByTestId("file-list-superseded-doc-v1");
  await expect(badge).toContainText("旧版");
  await expect(badge.locator("svg")).toHaveCount(1);
  await expect(badge).toHaveAttribute("title", /回答の検索の対象から外れています/);
  await expect(badge.locator("..")).toContainText("索引済み");
  await expect(page.getByTestId("file-list-superseded-doc-v2")).toHaveCount(0);
  await expectNoPageOverflow(page);
});

test("同じ内容の文書があるために取り込んでいない文書に「重複」の印を出す（#7669）", async ({ page }) => {
  const source = documentSummary("doc-source", "manual.pdf", "INDEXED");
  const stopped = {
    ...documentSummary("doc-copy", "manual-copy.pdf", "UPLOADED"),
    duplicate_of_document_id: source.id,
  };
  // 重複を無視して取り込んだ文書は自分の索引で検索できるので、印を出さない。
  const forced = {
    ...documentSummary("doc-forced", "manual-forced.pdf", "INDEXED"),
    duplicate_of_document_id: source.id,
  };
  await mockFileListApi(page, [source, stopped, forced]);

  await page.goto("/file-list");

  const badge = page.getByTestId("file-list-duplicate-doc-copy");
  await expect(badge).toContainText("重複");
  await expect(badge.locator("svg")).toHaveCount(1);
  await expect(badge).toHaveAttribute("title", /重複元は文書の詳細で確認できます/);
  await expect(badge.locator("..")).toContainText("ファイル準備待ち");
  await expect(page.getByTestId(/^file-list-duplicate-/)).toHaveCount(1);
  await expectNoPageOverflow(page);
});

function documentSummary(id: string, fileName: string, status: FileStatus): DocumentSummary {
  return {
    id,
    file_name: fileName,
    status,
    category_name: "社内規程",
    content_type: "text/plain",
    file_size_bytes: 1024,
    content_sha256: "a".repeat(64),
    duplicate_of_document_id: null,
    uploaded_at: "2026-06-16T09:00:00Z",
    indexed_at: status === "INDEXED" ? "2026-06-16T09:05:00Z" : null,
    knowledge_bases: [],
    source_profile: null,
  };
}


test("削除は 30 秒を超える応答を待ち、未確認なら選択を残す", async ({ page }, testInfo) => {
  await page.clock.install();
  const documents = [documentSummary("doc-slow", "slow.txt", "INDEXED")];
  await mockFileListApi(page, documents);
  let release: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  let deleteRequests = 0;
  let lookups = 0;
  await page.route("**/api/documents/doc-slow", async (route) => {
    if (route.request().method() === "DELETE") {
      deleteRequests++;
      await pending;
      await route.abort("connectionreset");
      return;
    }
    lookups++;
    await route.fulfill({json: {data: documents[0], error_messages: [], warning_messages: []}});
  });
  await page.goto("/file-list");
  await page.getByRole("checkbox", {name: "この行を選択"}).check();
  await page.getByRole("button", {name: "一括削除 (1)"}).click();
  await page.getByRole("alertdialog").getByRole("button", {name: "一括削除", exact: true}).click();
  await expect.poll(() => deleteRequests).toBe(1);
  await page.clock.runFor(45_000);
  await expect(page.getByRole("link", {name: "slow.txt"})).toBeVisible();
  await expect(page.getByText("サーバーの応答が 30 秒以内に返りませんでした。", {exact: false})).toHaveCount(0);
  release?.();
  for (let attempt = 1; attempt <= 10; attempt++) {
    await expect.poll(() => lookups).toBeGreaterThanOrEqual(attempt);
    await page.clock.runFor(2_000);
  }
  await expect(page.getByText(/結果未確認 1 件/).first()).toBeVisible();
  await expect(page.getByRole("checkbox", {name: "この行を選択"})).toBeChecked();
  expect(deleteRequests).toBe(1);
  await expectNoPageOverflow(page);
  await page.screenshot({path: testInfo.outputPath("delete-unconfirmed.png"), fullPage: true});
});


for (const width of [1280, 375]) {
  test(`混在形式の受付不可理由を形式ごとに表示する (${width}px)`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await mockFileListApi(page, [documentSummary("doc-a", "input.xlsx", "UPLOADED"), documentSummary("doc-b", "input.md", "UPLOADED")], {
      onBulkItem: id => bulkItem(id, "rejected", "parser_unsupported_source", id === "doc-a" ? "Excel 形式は別の解析エンジンを選んでください。" : "Markdown 形式は別の解析エンジンを選んでください。"),
    });
    await page.goto("/file-list");
    await page.getByRole("checkbox", { name: "すべて選択" }).check();
    await page.getByRole("button", { name: "一括投入 (2)" }).click();
    const result = page.getByTestId("file-list-bulk-ingest-result");
    await expect(result).toContainText("Excel 形式は別の解析エンジンを選んでください。");
    await expect(result).toContainText("Markdown 形式は別の解析エンジンを選んでください。");
    await expectNoPageOverflow(page);
    await page.screenshot({ path: testInfo.outputPath("bulk-mixed-reasons.png"), fullPage: true });
  });
}

test("主一覧は高い画面の余白へ拡張し、ページ送りを維持する", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockFileListApi(page, Array.from({ length: 210 }, (_, i) => documentSummary(`viewport-${i}`, `sample-${i}.pdf`, "INDEXED")));
  await page.goto("/file-list");
  await expectGrowingList(page, testInfo, "file-list");
});


test("言語資源の対象条件を維持し、使用版の判定を単一ラベルで表示する", { tag: "@responsive" }, async ({ page }) => {
  const documents = Array.from({ length: 130 }, (_, index) => ({
    ...documentSummary(`release-doc-${index}`, `sample-${index}.txt`, "INDEXED"), category_name: null,
    language_pack: { current_release_id: "release-current", current_version: 3, superseded: false, status: "different", recipes: [
      { recipe_id: "recipe-1", chunk_set_id: "chunks-1", release_id: "release-old", version: 1, ingest_hash: "old", relation: "different", built_at: null, job_id: null, target_release_id: null, target_version: null },
      { recipe_id: "recipe-2", chunk_set_id: "chunks-2", release_id: "release-current", version: 3, ingest_hash: "new", relation: "current", built_at: null, job_id: null, target_release_id: null, target_version: null },
    ] },
  }));
  const requests: URL[] = [];
  await mockFileListApi(page, documents, {}, url => requests.push(url));
  await page.goto("/file-list?language_pack_status=different&current_release_id=release-current");
  await expect.poll(() => requests.some(url => url.searchParams.get("language_pack_status") === "different" && url.searchParams.get("current_release_id") === "release-current")).toBe(true);
  const firstRow = page.getByRole("row").filter({ has: page.getByRole("link", { name: "sample-0.txt", exact: true }) });
  // 有効なレシピに差分があれば、文書の詳細と同じ「再処理を推奨」を目立つ形（warning）で 1 つだけ出す（#4566）。
  // desktop は列のセル、375px はファイル名の下の補足の項目（#6297）。
  const relationCell = firstRow.locator('td, [data-table-narrow-summary-item="language_pack"]').filter({ visible: true, hasText: "再処理を推奨" });
  await expect(relationCell).toContainText("再処理を推奨");
  await expect(relationCell.locator("[data-status-variant]")).toHaveCount(1);
  await expect(relationCell.locator("[data-status-variant]")).toHaveAttribute("data-status-variant", "warning");
  await expect(page.getByText("複数の版", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "使用版と差分" })).toHaveCount(0);
  await page.getByTestId("file-list-pagination").getByRole("button", { name: "次へ", exact: true }).click();
  await expect.poll(() => requests.filter(url => url.searchParams.get("language_pack_status") === "different").at(-1)?.searchParams.get("offset")).toBe("100");
  await expectNoPageOverflow(page);
  await page.screenshot({ path: test.info().outputPath("document-language-versions.png"), fullPage: true });
});

test("判定できない・未構築・構築中・最新を区別し、文書の詳細と同じバッジを1つだけ表示する", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const documents = [
    { ...documentSummary("unrecorded-no-use", "sample-a.txt", "UPLOADED"), language_pack: null, expected: "判定できません", variant: "warning" },
    { ...documentSummary("not-built-empty", "sample-b.txt", "UPLOADED"), language_pack: { current_release_id: "release-current", current_version: 3, superseded: false, status: "not_built", recipes: [] }, expected: "未構築", variant: "neutral" },
    { ...documentSummary("not-built-queued", "sample-d.txt", "UPLOADED"), language_pack: { current_release_id: "release-current", current_version: 3, superseded: false, status: "building", recipes: [
      { recipe_id: "recipe-1", chunk_set_id: null, release_id: null, version: null, ingest_hash: null, relation: "unrecorded", built_at: null, job_id: null, target_release_id: "release-current", target_version: 3 },
    ] }, expected: "構築中", variant: "info" },
    { ...documentSummary("current", "sample-e.txt", "INDEXED"), expected: "最新", variant: "neutral", language_pack: { current_release_id: "release-current", current_version: 3, superseded: false, status: "current", recipes: [
      { recipe_id: "recipe-1", chunk_set_id: "chunks-1", release_id: "release-current", version: 3, ingest_hash: "current", relation: "current", built_at: null, job_id: null, target_release_id: null, target_version: null },
    ] } },
    { ...documentSummary("unrecorded-active", "sample-c.txt", "INDEXED"), expected: "判定できません", variant: "warning", language_pack: { current_release_id: "release-current", current_version: 3, superseded: false, status: "unrecorded", recipes: [
      { recipe_id: "recipe-1", chunk_set_id: "chunks-1", release_id: null, version: null, ingest_hash: null, relation: "unrecorded", built_at: null, job_id: null, target_release_id: null, target_version: null },
      { recipe_id: "recipe-2", chunk_set_id: "chunks-2", release_id: "release-current", version: 3, ingest_hash: "current", relation: "current", built_at: null, job_id: null, target_release_id: null, target_version: null },
    ] } },
  ];
  await mockFileListApi(page, documents);
  await page.goto("/file-list");
  for (const document of documents) {
    const row = page.getByRole("row").filter({ has: page.getByRole("link", { name: document.file_name, exact: true }) });
    // desktop は列のセル、375px はファイル名の下の補足の項目（#6297）。
    const cell = row.locator('td, [data-table-narrow-summary-item="language_pack"]').filter({ visible: true, hasText: document.expected });
    await expect(cell).toContainText(document.expected);
    await expect(cell.locator("[data-status-variant]")).toHaveCount(1);
    // 「最新」は控えめ（neutral）、対応が要る状態は warning。色だけにしない（アイコン）。
    await expect(cell.locator("[data-status-variant]")).toHaveAttribute("data-status-variant", document.variant);
    await expect(cell.locator("[data-status-variant] svg")).toHaveCount(1);
    await expect(cell.locator("a, button")).toHaveCount(0);
  }
  await expect(page.getByRole("link", { name: "使用版と差分" })).toHaveCount(0);
  await expectNoPageOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("document-language-single-label.png"), fullPage: true });
});


// #4601: 新しい版に置き換えた文書（旧版）は絞り込みの 6 つの状態に入らない（#3709）。列のバッジも 6 つのどれかを
// 出さず「対象外」にし、バッジで絞り込んでも行が見つからない食い違いを作らない。
test("旧版の文書は言語資源の列に「対象外」を出し、絞り込みの 6 つの状態に入れない", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const unrecordedRecipe = { recipe_id: "recipe-1", chunk_set_id: "chunks-1", release_id: null, version: null, ingest_hash: null, relation: "unrecorded", built_at: null, job_id: null, target_release_id: null, target_version: null };
  const documents = [
    { ...documentSummary("old-version", "sample-old.txt", "INDEXED"), superseded_by_document_id: "new-version", is_superseded: true, language_pack: { current_release_id: "release-current", current_version: 3, superseded: true, status: "superseded", recipes: [unrecordedRecipe] } },
    { ...documentSummary("unrecorded", "sample-unrecorded.txt", "INDEXED"), language_pack: { current_release_id: "release-current", current_version: 3, superseded: false, status: "unrecorded", recipes: [unrecordedRecipe] } },
  ];
  const requests: URL[] = [];
  await mockFileListApi(page, documents, { filterLanguagePackStatus: true }, url => requests.push(url));
  await page.goto("/file-list");
  const oldRow = page.getByRole("row").filter({ has: page.getByRole("link", { name: "sample-old.txt", exact: true }) });
  // desktop は列のセル、375px はファイル名の下の補足の項目（#6297）。
  const cell = oldRow.locator('td, [data-table-narrow-summary-item="language_pack"]').filter({ visible: true, hasText: "対象外（新しい版に置き換え済み）" });
  await expect(cell).toContainText("対象外（新しい版に置き換え済み）");
  // 対応の要らない状態（neutral）。色だけにしない（アイコン）。
  await expect(cell.locator("[data-status-variant]")).toHaveCount(1);
  await expect(cell.locator("[data-status-variant]")).toHaveAttribute("data-status-variant", "neutral");
  await expect(cell.locator("[data-status-variant] svg")).toHaveCount(1);
  await expect(oldRow.getByText("判定できません", { exact: true })).toHaveCount(0);
  await expectNoPageOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("document-language-superseded.png"), fullPage: true });

  // 絞り込みの選択肢は 6 つの状態のまま（「対象外」を足さない）。
  await openFileListFilters(page);
  await page.getByRole("combobox", { name: "言語資源" }).click();
  await expect(page.getByRole("option")).toHaveText(["すべて", "最新", "最新（内容は同じ）", "再処理を推奨", "判定できません", "構築中", "未構築"]);
  await page.getByRole("option", { name: "判定できません", exact: true }).click();
  await closeFileListFilters(page);
  await expect.poll(() => requests.some(url => url.searchParams.get("language_pack_status") === "unrecorded")).toBe(true);
  // 「判定できません」で絞ると、その状態のバッジの文書だけが出て、旧版は出ない。
  const unrecordedRow = page.getByRole("row").filter({ has: page.getByRole("link", { name: "sample-unrecorded.txt", exact: true }) });
  await expect(unrecordedRow.locator('td, [data-table-narrow-summary-item="language_pack"]').filter({ visible: true, hasText: "判定できません" })).toBeVisible();
  await expect(page.getByRole("link", { name: "sample-old.txt", exact: true })).toHaveCount(0);
});

// #4566: 言語資源の絞り込みの選択肢は列のバッジと同じ語・同じ状態の値で、選んだ状態を API に渡す。
test("言語資源の絞り込みは列のバッジと同じ 6 つの状態で選び、選んだ状態で一覧を取り直す", { tag: "@responsive" }, async ({ page }) => {
  const requests: URL[] = [];
  await mockFileListApi(page, [{ ...documentSummary("doc-a", "sample-a.txt", "INDEXED"), language_pack: { current_release_id: "release-current", current_version: 3, superseded: false, status: "not_built", recipes: [] } }], {}, url => requests.push(url));
  await page.goto("/file-list");
  await expect(page.getByRole("link", { name: "sample-a.txt" })).toBeVisible();
  await openFileListFilters(page);
  await page.getByRole("combobox", { name: "言語資源" }).click();
  const options = page.getByRole("option");
  await expect(options).toHaveText(["すべて", "最新", "最新（内容は同じ）", "再処理を推奨", "判定できません", "構築中", "未構築"]);
  await page.getByRole("option", { name: "構築中", exact: true }).click();
  await closeFileListFilters(page);
  await expect.poll(() => requests.some(url => url.searchParams.get("language_pack_status") === "building")).toBe(true);
  await expect(page).toHaveURL(/language_pack_status=building/);
  await expectNoPageOverflow(page);
});

// #4566: 言語資源の版を指定した一括再処理は、言語資源の設定の権限を持つ利用者だけに出す（使えない操作を描かない）。
for (const admin of [true, false]) {
  test(`言語資源の一括再処理は言語資源の設定の権限を持つ利用者だけに出す（${admin ? "権限あり" : "権限なし"}）`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    await mockFileListApi(page, [{ ...documentSummary("doc-a", "sample-a.txt", "INDEXED"), language_pack: { current_release_id: "release-current", current_version: 3, superseded: false, status: "different", recipes: [
      { recipe_id: "recipe-1", chunk_set_id: "chunks-1", release_id: "release-old", version: 1, ingest_hash: "old", relation: "different", built_at: null, job_id: null, target_release_id: null, target_version: null },
    ] } }]);
    if (!admin) await mockAuthUser(page, { permissions: ["menu.file_list", "menu.upload"] });
    await page.goto("/file-list");
    await expect(page.getByRole("link", { name: "sample-a.txt" })).toBeVisible();
    const bulkActions = page.getByTestId("file-list-bulk-actions");
    // 1 件選択すると Contextual Bulk Bar が展開され、権限に応じて一括再処理ボタンが出し分けられる（#4566・#6116）。
    await page.getByRole("row").filter({ hasText: "sample-a.txt" }).getByRole("checkbox").check();
    await expect(bulkActions.getByRole("button", { name: /一括投入/ })).toBeVisible();
    // 権限の無い利用者にも、列のバッジと絞り込みは同じに出す。
    await expect(page.getByRole("row").filter({ hasText: "sample-a.txt" }).getByText("再処理を推奨", { exact: true }).filter({ visible: true })).toBeVisible();
    await expect(bulkActions.getByRole("button", { name: /^一括再処理/ })).toHaveCount(admin ? 1 : 0);
    await expectNoPageOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`language-pack-bulk-${admin ? "admin" : "user"}.png`), fullPage: true });
  });
}

test("ページをまたぐ選択から実在のレシピを確認し、固定版と設定版で一括再処理して部分失敗を残す", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const documents = Array.from({ length: 130 }, (_, index) => ({ ...documentSummary(`batch-doc-${index}`, `sample-${index}.txt`, "INDEXED"), category_name: null, language_pack: { current_release_id: "release-current", current_version: 3, superseded: false, status: "not_built", recipes: [] } }));
  await mockFileListApi(page, documents);
  const submissions: Record<string, unknown>[] = [];
  const idsQueries: URL[] = [];
  page.on("request", request => { if (new URL(request.url()).pathname.endsWith("/documents/ids")) idsQueries.push(new URL(request.url())); });
  await page.route("**/api/documents/language-pack/reprocessing-targets", async route => {
    const payload = route.request().postDataJSON();
    expect(payload.document_ids).toHaveLength(130); expect(payload.expected_release_id).toBe("release-current");
    await route.fulfill({ json: { data: { current_release: { id: "release-current", version: 3, effective: {}, hash: "current", ingest_hash: "current", published_at: "2026-10-17T00:00:00Z", published_by: null, previous_id: null, restored_from: null, change_note: "" }, targets: [
      { document_id: "batch-doc-0", file_name: "sample-0.txt", recipe_id: "recipe-2", slot_no: 2, config_revision: 4, used_release_id: "release-old", used_ingest_hash: "old", relation: "different" },
      { document_id: "batch-doc-129", file_name: "sample-129.txt", recipe_id: "recipe-3", slot_no: 3, config_revision: 7, used_release_id: "release-old", used_ingest_hash: "old", relation: "different" },
    ], unavailable_count: 128 }, error_messages: [], warning_messages: [] } });
  });
  const comparisons: URL[] = [];
  await page.route("**/api/settings/language-pack/releases/compare?*", async route => {
    comparisons.push(new URL(route.request().url()));
    await route.fulfill({ json: { data: { before_id: "release-old", after_id: "release-current", differences: [{ section: "numbers", key: "article_units", before: ["条"], after: ["条", "款"], ingest: true }], ingest_changed: true, impact_requires_review: false, affected_stages: ["EXTRACT", "CHUNK", "INDEX"] }, error_messages: [], warning_messages: [] } });
  });
  await page.route("**/api/documents/language-pack/reprocessing-jobs", async route => {
    submissions.push(route.request().postDataJSON());
    await route.fulfill({ json: { data: { accepted_count: 1, rejected_count: 1, items: [
      { document_id: "batch-doc-0", recipe_id: "recipe-2", job_id: "job-accepted", outcome: "accepted", reason: null },
      { document_id: "batch-doc-129", recipe_id: "recipe-3", job_id: null, outcome: "rejected", reason: "レシピの設定版が更新されました。" },
    ] }, error_messages: [], warning_messages: [] } });
  });
  await page.goto("/file-list?language_pack_status=different&current_release_id=release-current");
  await page.getByRole("checkbox", { name: "すべて選択", exact: true }).check();
  await page.getByRole("button", { name: "条件に一致する 130 件をすべて選択", exact: true }).click();
  const panel = page.getByTestId("language-pack-bulk-reprocess");
  await page.getByRole("button", { name: /^一括再処理 \(\d+\)$/ }).click();
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute("role", "dialog");
  await panel.screenshot({path: testInfo.outputPath("bulk-reprocess-sheet.png")});
  await expect(panel.getByText("対象を確認できない文書 128 件")).toBeVisible();
  expect(idsQueries.at(-1)?.searchParams.get("language_pack_status")).toBe("different");
  expect(idsQueries.at(-1)?.searchParams.get("current_release_id")).toBe("release-current");
  const targets = panel.getByRole("table", { name: "再処理するレシピを選ぶ" });
  await expect(targets.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await targets.getByRole("checkbox", { name: "すべて選択", exact: true }).check();
  await panel.getByRole("button", { name: "選択レシピの差分と影響を確認する" }).click();
  await expect(panel.getByText("sample-0.txt / レシピ2、sample-129.txt / レシピ3", { exact: true })).toBeVisible();
  expect(comparisons).toHaveLength(1);
  expect(comparisons[0].searchParams.get("before_id")).toBe("release-old");
  expect(comparisons[0].searchParams.get("after_id")).toBe("release-current");
  await panel.getByRole("combobox", { name: "再処理を始める工程" }).click();
  await page.getByRole("option", { name: "Chunk 作成", exact: true }).click();
  await panel.getByRole("button", { name: "再処理する (2)", exact: true }).click();
  const dialog = page.getByRole("alertdialog"); await expect(dialog).toContainText("2 文書・2 レシピ");
  await dialog.getByRole("button", { name: "再処理する", exact: true }).click();
  await expect.poll(() => submissions).toEqual([{ expected_release_id: "release-current", targets: [
    { document_id: "batch-doc-0", recipe_id: "recipe-2", phase: "CHUNK", expected_config_revision: 4 },
    { document_id: "batch-doc-129", recipe_id: "recipe-3", phase: "CHUNK", expected_config_revision: 7 },
  ] }]);
  await expect(panel.getByText("受付 1 レシピ・受付不可 1 レシピ。処理結果は各文書の状態で確認してください。", { exact: true })).toBeVisible();
  await expect(panel.getByText("sample-129.txt: レシピの設定版が更新されました。", { exact: true })).toBeVisible();
  await panel.screenshot({path: testInfo.outputPath("bulk-reprocess-result.png")});
  await panel.getByRole("button", {name:"閉じる", exact:true}).click();
  await expect(panel).not.toBeVisible();
  await expect(page.getByRole("button", { name: "一括再処理 (130)", exact: true })).toBeFocused();
  await page.screenshot({path:testInfo.outputPath("bulk-reprocess-toolbar.png")});
  await expectNoPageOverflow(page);
});


// #7697: 開くボタンに選んだ件数を出す。表示中の行で一度開いた後に「すべて選択」へ広げたら、対象を取り直す。
test("一括再処理のボタンに選択の件数を出し、選択を広げたら対象を取り直す", async ({ page }) => {
  const documents = Array.from({ length: 130 }, (_, index) => ({ ...documentSummary(`doc-${index}`, `sample-${index}.txt`, "INDEXED"), language_pack: { current_release_id: "release-current", current_version: 3, superseded: false, status: "different", recipes: [] } }));
  await mockFileListApi(page, documents);
  const sent: number[] = [];
  await page.route("**/api/documents/language-pack/reprocessing-targets", async route => {
    sent.push(route.request().postDataJSON().document_ids.length);
    await route.fulfill({ json: { data: { current_release: { id: "release-current", version: 3, effective: {}, hash: "current", ingest_hash: "current", published_at: "2026-10-17T00:00:00Z", published_by: null, previous_id: null, restored_from: null, change_note: "" }, targets: [], unavailable_count: 0 }, error_messages: [], warning_messages: [] } });
  });
  await page.goto("/file-list");
  // 行の選択は、どのファイルの行かを読み上げ名で見分けられる。
  await page.getByRole("checkbox", { name: "この行を選択 sample-0.txt", exact: true }).check();
  await expect(page.getByRole("button", { name: "一括再処理 (1)", exact: true })).toBeVisible();
  await page.getByRole("checkbox", { name: "すべて選択", exact: true }).check();
  const panel = page.getByTestId("language-pack-bulk-reprocess");
  await page.getByRole("button", { name: "一括再処理 (100)", exact: true }).click();
  await expect.poll(() => sent).toEqual([100]);
  await panel.getByRole("button", { name: "閉じる", exact: true }).click();
  await page.getByRole("button", { name: "条件に一致する 130 件をすべて選択", exact: true }).click();
  await page.getByRole("button", { name: "一括再処理 (130)", exact: true }).click();
  await expect.poll(() => sent).toEqual([100, 130]);
});

// #4194: 使用中の版を現在の契約で読めない行があっても送信を止めず、その行だけ抽出から再処理する。
for (const theme of ["light", "dark"] as const) {
  test(`一括再処理は使用中の版を読めない行を比較できないと示し、その行だけ抽出から再処理する（${theme}）`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    await page.addInitScript(value => {
      localStorage.setItem("production-ready-suite.ui", JSON.stringify({ state: { theme: value }, version: 0 }));
    }, theme);
    const documents = ["unreadable-doc-a", "unreadable-doc-b"].map((id, index) => ({ ...documentSummary(id, `sample-${index}.txt`, "INDEXED"), category_name: null, language_pack: { current_release_id: "release-current", current_version: 3, superseded: false, status: "not_built", recipes: [] } }));
    await mockFileListApi(page, documents);
    await page.route("**/api/documents/language-pack/reprocessing-targets", route => route.fulfill({ json: { data: { current_release: { id: "release-current", version: 3, effective: {}, hash: "current", ingest_hash: "current", published_at: "2026-10-17T00:00:00Z", published_by: null, previous_id: null, restored_from: null, change_note: "" }, targets: [
      { document_id: "unreadable-doc-a", file_name: "sample-0.txt", recipe_id: "recipe-a", slot_no: 1, config_revision: 2, used_release_id: "release-old", used_ingest_hash: "old", relation: "different" },
      { document_id: "unreadable-doc-b", file_name: "sample-1.txt", recipe_id: "recipe-b", slot_no: 1, config_revision: 5, used_release_id: "release-legacy", used_ingest_hash: "legacy", relation: "different" },
    ], unavailable_count: 0 }, error_messages: [], warning_messages: [] } }));
    await page.route("**/api/settings/language-pack/releases/compare?*", async route => {
      const before = new URL(route.request().url()).searchParams.get("before_id");
      if (before === "release-legacy") {
        await route.fulfill({ status: 409, json: { data: null, error_messages: ["保存済み言語資源が現在の契約を満たしません。データの準備が必要です。"], warning_messages: [] } });
        return;
      }
      await route.fulfill({ json: { data: { before_id: "release-old", after_id: "release-current", differences: [{ section: "numbers", key: "article_units", before: ["条"], after: ["条", "款"], ingest: true }], ingest_changed: true, impact_requires_review: false, affected_stages: ["CHUNK", "INDEX"] }, error_messages: [], warning_messages: [] } });
    });
    const submissions: Record<string, unknown>[] = [];
    await page.route("**/api/documents/language-pack/reprocessing-jobs", async route => {
      submissions.push(route.request().postDataJSON());
      await route.fulfill({ json: { data: { accepted_count: 2, rejected_count: 0, items: [
        { document_id: "unreadable-doc-a", recipe_id: "recipe-a", job_id: "job-a", outcome: "accepted", reason: null },
        { document_id: "unreadable-doc-b", recipe_id: "recipe-b", job_id: "job-b", outcome: "accepted", reason: null },
      ] }, error_messages: [], warning_messages: [] } });
    });
    await page.goto("/file-list?language_pack_status=different&current_release_id=release-current");
    await page.getByRole("checkbox", { name: "すべて選択", exact: true }).check();
    await page.getByRole("button", { name: /^一括再処理 \(\d+\)$/ }).click();
    const panel = page.getByTestId("language-pack-bulk-reprocess");
    const targets = panel.getByRole("table", { name: "再処理するレシピを選ぶ" });
    await targets.getByRole("checkbox", { name: "すべて選択", exact: true }).check();
    await panel.getByRole("button", { name: "選択レシピの差分と影響を確認する" }).click();
    await panel.getByRole("combobox", { name: "再処理を始める工程" }).click();
    await page.getByRole("option", { name: "Chunk 作成", exact: true }).click();
    await expect(panel.getByText(/契約/).first()).toBeVisible();
    await panel.screenshot({ path: testInfo.outputPath(`unreadable-bulk-review-${theme}.png`) });
    await expect(panel.getByText(t("settings.language.release.unreadableBulkTitle", { count: 1 }), { exact: true })).toBeVisible();
    await expect(panel.getByText(t("settings.language.release.unreadableBulkHelp"), { exact: true })).toBeVisible();
    await expect(panel.getByText("sample-1.txt / レシピ1", { exact: true })).toBeVisible();
    const submit = panel.getByRole("button", { name: "再処理する (2)", exact: true });
    await expect(submit).toBeEnabled();
    await submit.click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText(t("settings.language.release.unreadableBulkConfirm", { count: 1, phase: "抽出" }));
    await dialog.getByRole("button", { name: "再処理する", exact: true }).click();
    await expect.poll(() => submissions).toEqual([{ expected_release_id: "release-current", targets: [
      { document_id: "unreadable-doc-a", recipe_id: "recipe-a", phase: "CHUNK", expected_config_revision: 2 },
      { document_id: "unreadable-doc-b", recipe_id: "recipe-b", phase: "EXTRACT", expected_config_revision: 5 },
    ] }]);
    await expect(panel.getByText("受付 2 レシピ・受付不可 0 レシピ。処理結果は各文書の状態で確認してください。", { exact: true })).toBeVisible();
    await expectNoPageOverflow(page);
    await panel.screenshot({ path: testInfo.outputPath(`unreadable-bulk-queued-${theme}.png`) });
  });
}

test("一括再処理は、選んだ対象のどれかで始められない工程を、対象を示して選べなくする（#7700）", { tag: "@responsive" }, async ({ page }) => {
  await mockFileListApi(page, [{ ...documentSummary("synthetic-doc", "synthetic.txt", "INDEXED"), category_name: null, language_pack: { current_release_id: "release-current", current_version: 3, superseded: false, status: "not_built", recipes: [] } }]);
  const target = { config_revision: 1, used_release_id: null, used_ingest_hash: null, relation: "unrecorded" };
  await page.route("**/api/documents/language-pack/reprocessing-targets", route => route.fulfill({ json: { data: { current_release: { id: "release-current", version: 3, effective: {}, hash: "current", ingest_hash: "current", published_at: "2026-10-17T00:00:00Z", published_by: null, previous_id: null, restored_from: null, change_note: "" }, targets: [
    { ...target, document_id: "doc-a", file_name: "sample-a.txt", recipe_id: "recipe-1", slot_no: 1, latest_start_phase: "INDEX", start_phase_reason: null },
    { ...target, document_id: "doc-b", file_name: "sample-b.txt", recipe_id: "recipe-2", slot_no: 2, latest_start_phase: "EXTRACT", start_phase_reason: "文書解析の設定が変わっています。抽出から再処理してください。" },
  ], unavailable_count: 0 }, error_messages: [], warning_messages: [] } }));
  await page.goto("/file-list");
  await page.getByRole("checkbox", { name: "すべて選択", exact: true }).check();
  await page.getByRole("button", { name: /^一括再処理 \(\d+\)$/ }).click();
  const panel = page.getByTestId("language-pack-bulk-reprocess");
  const phase = panel.getByRole("combobox", { name: "再処理を始める工程" });
  const option = page.getByRole("option", { name: /^Chunk 作成/ });
  await panel.getByRole("checkbox", { name: /sample-a\.txt/ }).check();
  await phase.click();
  await option.click();
  await expect(phase).toContainText("Chunk 作成");

  // 設定が変わった対象を足すと、選んであった工程は未選択に戻る（黙って別の工程に変えない）。
  await panel.getByRole("checkbox", { name: /sample-b\.txt/ }).check();
  await expect(phase).toContainText("差分と影響から選択");
  await phase.click();
  await expect(option).toBeDisabled();
  await expect(option).toContainText("sample-b.txt / レシピ2 の処理の設定が変わっているため、この工程からは始められません。");
  await page.getByRole("option", { name: "抽出", exact: true }).click();
  await expect(phase).toContainText("抽出");
  await expectNoPageOverflow(page);
});

test("一括再処理の対象を確認できなかったら、その操作の文と開いた詳細・再試行を出す（#6212）", { tag: "@responsive" }, async ({ page }) => {
  const documents = Array.from({ length: 2 }, (_, index) => ({ ...documentSummary(`batch-doc-${index}`, `sample-${index}.txt`, "INDEXED"), category_name: null, language_pack: { current_release_id: "release-current", current_version: 3, superseded: false, status: "not_built", recipes: [] } }));
  await mockFileListApi(page, documents);
  let calls = 0;
  await page.route("**/api/documents/language-pack/reprocessing-targets", async route => {
    calls += 1;
    await route.fulfill({ status: 500, json: { data: null, error_messages: ["合成の確認の失敗の理由。"], warning_messages: [] } });
  });
  await page.goto("/file-list?language_pack_status=different&current_release_id=release-current");
  await page.getByRole("checkbox", { name: "すべて選択", exact: true }).check();
  await page.getByRole("button", { name: /^一括再処理 \(\d+\)$/ }).click();
  const panel = page.getByTestId("language-pack-bulk-reprocess");
  const failure = panel.getByTestId("language-pack-bulk-prepare-error");
  await expect(failure.getByRole("alert")).toContainText("再処理できるレシピを確認できませんでした。");
  await expect(failure).toContainText("合成の確認の失敗の理由。");
  await expect(failure.locator("details")).toHaveAttribute("open", "");
  await expect(page.getByText("言語資源を保存できませんでした。")).toHaveCount(0);
  await failure.getByRole("button", { name: "再試行", exact: true }).click();
  await expect.poll(() => calls).toBe(2);
  await expectNoPageOverflow(page);
});
