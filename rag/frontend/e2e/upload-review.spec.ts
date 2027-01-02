import { mockUploadPolicy } from "./_upload-policy";
import { expect, test, type Page, type Route } from "./fixtures/test";

import {
  apiEnvelope,
  expandSidebarSections,
  expectNoPageOverflow,
  mockAuthUser,
  mockDatabaseReady,
  mockLocalAuth,
  openSearchableMultiSelect,
  openSidebarNav,
  searchableMultiSelectTrigger,
} from "./_helpers";

// 文書アップロードのレビューで直した点（#280）。
// - 一括アップロードは 1 リクエストの合計を 1 ファイルの上限以内に分けて送り、上限超過は送らない
// - 送信中は経過時間付きで示し、KB 一覧の読み込み中は Skeleton で領域を確保する
// - 設定・ナレッジベース管理を開けない利用者には導線を出さない
// - 先頭ページ（100 件）を超える KB も選べる

function knowledgeBase(index: number) {
  return {
    id: `kb-${index}`,
    name: `ナレッジベース ${String(index).padStart(3, "0")}`,
    description: null,
    status: "ACTIVE",
    default_search_mode: "hybrid",
    document_count: 0,
    indexed_document_count: 0,
    error_document_count: 0,
    searchable_chunk_count: 0,
    created_at: "2026-06-15T00:00:00Z",
    updated_at: "2026-06-15T00:00:00Z",
    archived_at: null,
  };
}

function sourceProfile(fileName: string) {
  return {
    original_file_name: fileName,
    sanitized_file_name: fileName,
    extension: ".txt",
    content_type: "text/plain",
    inferred_content_type: "text/plain",
    file_size_bytes: 6,
    content_sha256: "b".repeat(64),
    modality: "text",
    parser_profile: "local_text_structure",
    parser_backend: "local_partition",
    parser_version: "v1",
    preview_kind: "text",
    text_charset: "utf-8",
    duplicate_of_document_id: null,
    unsupported_reason: null,
    quality_status: "ready",
    quality_warnings: [],
  };
}

function uploadResult(fileName: string, duplicateOf: string | null = null) {
  return {
    id: `doc-${fileName}`,
    file_name: fileName,
    status: "UPLOADED",
    file_size_bytes: 6,
    content_sha256: "b".repeat(64),
    duplicate_of_document_id: duplicateOf,
    knowledge_bases: [],
    source_profile: sourceProfile(fileName),
    ingestion_started: false,
  };
}

async function mockUploadPage(
  page: Page,
  {
    maxUploadBytes = 100 * 1024 * 1024,
    maxUploadFiles = 100,
    knowledgeBaseCount = 1,
    allowedContentTypes,
    knowledgeBases,
    ingestionJobs,
  }: {
    maxUploadBytes?: number;
    maxUploadFiles?: number;
    knowledgeBaseCount?: number;
    allowedContentTypes?: string[];
    knowledgeBases?: (route: Route) => Promise<void>;
    ingestionJobs?: (route: Route) => Promise<void>;
  } = {}
) {
  await mockDatabaseReady(page);
  await mockUploadPolicy(page, allowedContentTypes, { maxBytes: maxUploadBytes, maxFiles: maxUploadFiles });
  await page.route("**/api/settings/upload-storage", (route) =>
    route.fulfill({
      json: apiEnvelope({
        backend: "local",
        local_storage_dir: "/tmp/rag-uploads",
        object_storage_namespace: null,
        object_storage_bucket: null,
        object_storage_region: null,
        readiness: "ready",
        source: "runtime",
        max_upload_bytes: maxUploadBytes,
      }),
    })
  );
  const all = Array.from({ length: knowledgeBaseCount }, (_, index) => knowledgeBase(index + 1));
  await page.route(
    "**/api/knowledge-bases**",
    knowledgeBases ??
      ((route) => {
        const url = new URL(route.request().url());
        const limit = Number(url.searchParams.get("limit") ?? 100);
        const offset = Number(url.searchParams.get("offset") ?? 0);
        // 201 件以上はサーバー側の検索（q）に切り替わる（#578）。選択済みは ids で引く。
        const q = url.searchParams.get("q")?.trim();
        const ids = url.searchParams.getAll("ids");
        const matched = all.filter(
          (item) => (!q || item.name.includes(q)) && (ids.length === 0 || ids.includes(item.id))
        );
        return route.fulfill({
          json: apiEnvelope({
            items: matched.slice(offset, offset + limit),
            total: matched.length,
            limit,
            offset,
            has_next: offset + limit < matched.length,
          }),
        });
      })
  );
  await page.route(
    "**/api/documents/ingestion-jobs**",
    ingestionJobs ??
      ((route) =>
        route.fulfill({ json: apiEnvelope({ items: [], total: 0, limit: 5, offset: 0, has_next: false }) }))
  );
}


function textFile(name: string, size: number) {
  return { name, mimeType: "text/plain", buffer: Buffer.alloc(size, "a") };
}

test("一括アップロードは合計が上限を超えると送れず、上限を超えるファイルは送らない", async ({ page }) => {
  await mockLocalAuth(page);
  await mockUploadPage(page, { maxUploadBytes: 10 });
  const requests: string[][] = [];
  await page.route("**/api/documents/batch-upload", async (route) => {
    const body = route.request().postData() ?? "";
    const names = [...body.matchAll(/filename="([^"]+)"/g)].map((match) => match[1]);
    requests.push(names);
    await route.fulfill({
      json: apiEnvelope({
        items: names.map((name) => uploadResult(name, name === "c.txt" ? "doc-a.txt" : null)),
        failed_items: [],
        total_count: names.length,
        uploaded_count: names.length,
        failed_count: 0,
      }),
    });
  });

  await page.goto("/upload");
  await expect(page.getByText("一度に 100 件まで選べます（1 ファイル・合計とも最大 10 B）。")).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles([
    textFile("a.txt", 6),
    textFile("b.txt", 4),
    textFile("huge.txt", 11),
    textFile("c.txt", 6),
  ]);
  // 選ぶだけでは送らない。上限を超えるファイルは送る前に理由を示し、送る件数に数えない（#701）。
  const selection = page.getByTestId("upload-selection");
  await expect(selection.getByRole("listitem").filter({ hasText: "huge.txt" })).toContainText(
    "上限を超えるサイズ"
  );
  expect(requests).toEqual([]);
  await expectNoPageOverflow(page);
  // 送れる 3 件の合計 16 B は上限を超えるので、理由を示して止める。外して 10 B ちょうどにすると送れる（#7275）。
  const start = page.getByRole("button", { name: /^アップロードを開始/ });
  await expect(selection.getByText("合計が上限（10 B）を超えています。")).toBeVisible();
  await expect(start).toBeDisabled();
  await selection.getByRole("button", { name: "b.txt を外す" }).click();
  await expect(start).toBeDisabled();
  await selection.getByRole("button", { name: "a.txt を外す" }).click();
  await page.locator('input[type="file"]').setInputFiles([textFile("b.txt", 4)]);
  await expect(start).toBeEnabled();
  await start.click();

  const summary = page.getByRole("heading", { name: "アップロード結果" });
  await expect(summary).toBeVisible();
  expect(requests).toEqual([["c.txt", "b.txt"]]);
  // 取込ジョブを作らないため「処理待ち / スキップ」ではなく、保存済みと重複の可能性を示す。
  const metrics = page.locator(".tnum");
  await expect(page.getByText("選択したファイル")).toBeVisible();
  await expect(page.getByText("保存済み")).toBeVisible();
  await expect(page.getByText("重複の可能性")).toBeVisible();
  await expect(page.getByText("処理待ち")).toHaveCount(0);
  await expect(metrics.nth(0)).toHaveText("2");
  await expect(metrics.nth(1)).toHaveText("2");
  await expect(metrics.nth(2)).toHaveText("1");
  await expect(metrics.nth(3)).toHaveText("0");
  await expectNoPageOverflow(page);
});

test("一度に送る件数の上限を超えると、理由を示して送れない（#7275）", async ({ page }) => {
  await mockLocalAuth(page);
  await mockUploadPage(page, { maxUploadFiles: 3 });
  await page.goto("/upload");
  const files = Array.from({ length: 4 }, (_, index) => textFile(`file-${index}.txt`, 8));
  await page.locator('input[type="file"]').setInputFiles(files);
  const selection = page.getByTestId("upload-selection");
  const start = page.getByRole("button", { name: /^アップロードを開始/ });
  await expect(selection.getByText("一度に送れるのは 3 件までです。")).toBeVisible();
  await expect(start).toBeDisabled();
  await selection.getByRole("button", { name: "file-0.txt を外す" }).click();
  await expect(start).toBeEnabled();
  await expectNoPageOverflow(page);
});

test("途中のまとまりが失敗しても、保存できたファイルの結果と失敗したファイルを示す", async ({ page }) => {
  await mockLocalAuth(page);
  await mockUploadPage(page);
  let calls = 0;
  await page.route("**/api/documents/batch-upload", async (route) => {
    calls += 1;
    if (calls === 2) {
      // 前段の proxy が返す 413（ApiResponse の本文を持たない）。
      await route.fulfill({ status: 413, contentType: "text/html", body: "<html>413</html>" });
      return;
    }
    await route.fulfill({
      json: apiEnvelope({
        items: [uploadResult("file-0.txt")],
        failed_items: [],
        total_count: 1,
        uploaded_count: 1,
        failed_count: 0,
      }),
    });
  });

  await page.goto("/upload");
  await page.locator('input[type="file"]').setInputFiles(
    // 1 リクエストの件数の上限（50）で 2 つに分かれる。
    Array.from({ length: 51 }, (_, index) => textFile(`file-${index}.txt`, 8)),
  );
  await page.getByRole("button", { name: /アップロードを開始/ }).click();

  await expect(page.getByRole("heading", { name: "アップロード結果" })).toBeVisible();
  await expect(page.getByTitle("file-0.txt").first()).toBeVisible();
  await expect(page.getByText("file-50.txt")).toBeVisible();
  await expect(page.getByText("送信サイズが上限を超えました。", { exact: false })).toBeVisible();
});

test("複数のファイルがすべて失敗したときは、選択を残して送り直せる（#931）", async ({ page }) => {
  await mockLocalAuth(page);
  await mockUploadPage(page);
  let calls = 0;
  await page.route("**/api/documents/batch-upload", async (route) => {
    calls += 1;
    if (calls === 1) {
      await route.fulfill({
        json: apiEnvelope({
          items: [],
          failed_items: ["a.txt", "b.txt"].map((name) => ({
            file_name: name,
            status_code: 503,
            message: "保存先に保存できませんでした。",
            source_profile: null,
          })),
          total_count: 2,
          uploaded_count: 0,
          failed_count: 2,
        }),
      });
      return;
    }
    await route.fulfill({
      json: apiEnvelope({
        items: [uploadResult("a.txt"), uploadResult("b.txt")],
        failed_items: [],
        total_count: 2,
        uploaded_count: 2,
        failed_count: 0,
      }),
    });
  });

  await page.goto("/upload");
  await page.locator('input[type="file"]').setInputFiles([textFile("a.txt", 8), textFile("b.txt", 8)]);
  await page.getByRole("button", { name: "アップロードを開始（2 件）" }).click();

  // 1 件も保存できなかった: 「一部の…」ではなく失敗として示し、選んだファイルは残す。
  const failure = page.getByRole("alert").filter({ hasText: "ファイルをアップロードできませんでした" });
  await expect(failure).toBeVisible();
  await expect(failure).not.toContainText("一部");
  await expect(failure).toContainText("a.txt");
  await expect(page.getByTestId("upload-selection-toolbar")).toContainText("全 2 件");
  await expect(page.getByRole("heading", { name: "アップロード結果" })).toHaveCount(0);
  await expectNoPageOverflow(page);

  // 同じ選択のまま送り直せる。成功したら結果へ進み、失敗の表示は消える。
  await page.getByRole("button", { name: "アップロードを開始（2 件）" }).click();
  await expect(page.getByRole("heading", { name: "アップロード結果" })).toBeVisible();
  await expect(page.getByText("ファイルをアップロードできませんでした")).toHaveCount(0);
  expect(calls).toBe(2);
});

test("60 件の送信が通信断で失敗したら、失敗を画面の中に 1 回だけ出し、開始のボタンにフォーカスを残す（#7971）", { tag: "@responsive" }, async ({ page }) => {
  await mockLocalAuth(page);
  await mockUploadPage(page);
  await page.route("**/api/documents/batch-upload", (route) => route.abort());
  await page.goto("/upload");
  await page.locator('input[type="file"]').setInputFiles(
    Array.from({ length: 60 }, (_, index) => textFile(`file-${index}.txt`, 8)),
  );
  const start = page.getByRole("button", { name: "アップロードを開始（60 件）" });
  await start.click();

  const failure = page.getByRole("alert").filter({ hasText: "ファイルをアップロードできませんでした" });
  // スクロールは整数の px で止まるので、端数の 1px 未満は許す。
  await expect(failure).toBeInViewport({ ratio: 0.99 });
  await expect(failure.getByText("サーバーに接続できませんでした。", { exact: false })).toHaveCount(1);
  await expect(failure.getByText("対象のファイル（60 件）")).toBeVisible();
  await expect(start).toBeFocused();
  await expect(page.getByTestId("upload-selection-toolbar")).toContainText("全 60 件");
  await expectNoPageOverflow(page);
});

test("失敗の理由が違うときは、理由ごとに件数とファイル名をまとめる（#7971）", async ({ page }) => {
  await mockLocalAuth(page);
  await mockUploadPage(page);
  const failed = (file_name: string, status_code: number, message: string) => ({ file_name, status_code, message, source_profile: null });
  await page.route("**/api/documents/batch-upload", (route) =>
    route.fulfill({
      json: apiEnvelope({
        items: [uploadResult("a.txt")],
        failed_items: [
          failed("b.txt", 503, "保存先に保存できませんでした。"),
          failed("c.txt", 415, "中身が違います。"),
          failed("d.txt", 503, "保存先に保存できませんでした。"),
        ],
        total_count: 4,
        uploaded_count: 1,
        failed_count: 3,
      }),
    }),
  );
  await page.goto("/upload");
  await page.locator('input[type="file"]').setInputFiles(["a", "b", "c", "d"].map((name) => textFile(`${name}.txt`, 8)));
  await page.getByRole("button", { name: /^アップロードを開始/ }).click();

  await expect(page.getByText("保存先に保存できませんでした。")).toHaveCount(1);
  await expect(page.getByText("対象のファイル（2 件）")).toBeVisible();
  for (const name of ["b.txt", "c.txt", "d.txt"]) await expect(page.getByText(name, { exact: true })).toBeVisible();
});

async function leaveTo(page: Page, name: string) {
  const sidebar = await openSidebarNav(page);
  await expandSidebarSections(sidebar, "ナレッジ構築");
  await sidebar.getByRole("link", { name, exact: true }).click();
}

/** 応答を止めた一括アップロードを始める。返り値を呼ぶと応答を返す。 */
async function startHeldBatch(page: Page, names: string[], result: { items: unknown[]; failed_items: unknown[] }) {
  await mockLocalAuth(page);
  await mockUploadPage(page);
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/documents/batch-upload", async (route) => {
    await released;
    await route.fulfill({
      json: apiEnvelope({
        ...result,
        total_count: names.length,
        uploaded_count: result.items.length,
        failed_count: result.failed_items.length,
      }),
    });
  });
  await page.goto("/upload");
  await page.locator('input[type="file"]').setInputFiles(names.map((name) => textFile(name, 8)));
  await page.getByRole("button", { name: /^アップロードを開始/ }).click();
  await expect(page.getByTestId("upload-sending")).toBeVisible();
  return release;
}

const storageFailure = (file_name: string) => ({
  file_name,
  status_code: 503,
  message: "保存先に保存できませんでした。",
  source_profile: null,
});

test("送信中に画面を離れて終わったら件数を通知し、通知から失敗したファイルと理由を開ける（#7975）", { tag: "@responsive" }, async ({ page }) => {
  const release = await startHeldBatch(page, ["a.txt", "b.txt", "c.txt"], {
    items: [uploadResult("a.txt"), uploadResult("b.txt", "doc-a.txt")],
    failed_items: [storageFailure("c.txt")],
  });
  await expect(page.getByTestId("upload-progress-note")).toContainText("ほかの画面へ移っても送信は続きます。");
  await leaveTo(page, "ナレッジベース");
  // 送信中に戻ると、続きの表示が出る。終わる前にもう一度離れる。
  await leaveTo(page, "文書アップロード");
  await expect(page.getByText("3 件のファイルをアップロードしています").first()).toBeVisible();
  await leaveTo(page, "ナレッジベース");
  await expect(page.getByText("ナレッジベース 001").first()).toBeVisible();
  release();

  const notice = page.getByRole("region", { name: "通知", exact: true }).getByRole("alert");
  await expect(notice).toContainText("1 件をアップロードできませんでした。");
  await expect(notice).toContainText("保存済み 2 件・重複の可能性 1 件・失敗 1 件");
  await notice.getByRole("button", { name: "結果を見る" }).click();
  await expect(page.getByRole("heading", { name: "アップロード結果" })).toBeVisible();
  await expect(page.getByText("c.txt", { exact: true })).toBeVisible();
  await expect(page.getByText("保存先に保存できませんでした。")).toBeVisible();
  await expectNoPageOverflow(page);

  // 結果を見て離れたら、次に開いたときは空の画面に戻る。
  await leaveTo(page, "ナレッジベース");
  await leaveTo(page, "文書アップロード");
  await expect(page.locator('input[type="file"]')).toBeAttached();
  await expect(page.getByRole("heading", { name: "アップロード結果" })).toHaveCount(0);
});

test("離れている間に全件が失敗したら、戻ったときに失敗が画面の中に見え、そのまま送り直せる（#7975）", async ({ page }) => {
  const names = Array.from({ length: 30 }, (_, index) => `file-${index}.txt`);
  const release = await startHeldBatch(page, names, { items: [], failed_items: names.map(storageFailure) });
  await leaveTo(page, "ナレッジベース");
  await expect(page.getByText("ナレッジベース 001").first()).toBeVisible();
  release();
  await page.getByRole("button", { name: "結果を見る" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "ファイルをアップロードできませんでした" })).toBeInViewport({ ratio: 0.99 });
  await expect(page.getByRole("button", { name: "アップロードを開始（30 件）" })).toBeEnabled();
});

test("アップロードの画面にいる間に終わったら通知しない。送信中の再読み込みは確認する（#7975）", async ({ page }) => {
  const release = await startHeldBatch(page, ["a.txt", "b.txt"], {
    items: [uploadResult("a.txt"), uploadResult("b.txt")],
    failed_items: [],
  });
  const dialog = page.waitForEvent("dialog");
  const reload = page.evaluate(() => location.reload());
  const confirmation = await dialog;
  expect(confirmation.type()).toBe("beforeunload");
  await confirmation.dismiss();
  await reload;
  await expect(page.getByTestId("upload-sending")).toBeVisible();

  release();
  await expect(page.getByRole("heading", { name: "アップロード結果" })).toBeVisible();
  await expect(page.getByRole("button", { name: "結果を見る" })).toHaveCount(0);
});

test("送信中に中止すると止まり、選んだファイルを残してそのまま送り直せる（#7985）", { tag: "@responsive" }, async ({ page }) => {
  await startHeldBatch(page, Array.from({ length: 30 }, (_, index) => `file-${index}.txt`), { items: [], failed_items: [] });
  // 送信中にスクロールしてから中止しても、結果は画面の中に出る。
  await page.locator("#pr-main").evaluate((main) => main.scrollBy(0, 40));
  await page.getByRole("button", { name: "中止", exact: true }).click();

  await expect(page.getByText("送信を中止しました。", { exact: false })).toBeInViewport({ ratio: 0.99 });
  await expect(page.getByTestId("upload-sending")).toHaveCount(0);
  await expect(page.getByTestId("upload-selection-toolbar")).toContainText("全 30 件");
  await expect(page.getByRole("button", { name: "アップロードを開始（30 件）" })).toBeFocused();
  await expect(page.getByText("ファイルをアップロードできませんでした")).toHaveCount(0);
  await expectNoPageOverflow(page);
});

test("2 つ目のまとまりの途中で中止すると、保存したファイルと送らなかったファイルを分けて示す（#7985）", async ({ page }) => {
  await mockLocalAuth(page);
  await mockUploadPage(page);
  let calls = 0;
  await page.route("**/api/documents/batch-upload", async (route) => {
    calls += 1;
    if (calls > 1) return; // 2 つ目は応答を返さない（送信の途中）。
    const items = Array.from({ length: 50 }, (_, index) => uploadResult(`file-${index}.txt`));
    await route.fulfill({ json: apiEnvelope({ items, failed_items: [], total_count: 50, uploaded_count: 50, failed_count: 0 }) });
  });
  await page.goto("/upload");
  await page.locator('input[type="file"]').setInputFiles(Array.from({ length: 52 }, (_, index) => textFile(`file-${index}.txt`, 8)));
  await page.getByRole("button", { name: /^アップロードを開始/ }).click();
  await expect.poll(() => calls).toBe(2);
  await page.getByRole("button", { name: "中止", exact: true }).click();

  await expect(page.getByRole("heading", { name: "アップロード結果" })).toBeVisible();
  await expect(page.getByTitle("file-49.txt")).toBeAttached();
  await expect(page.getByText("送信を中止したため、送っていません。")).toHaveCount(1);
  await expect(page.getByText("対象のファイル（2 件）")).toBeVisible();
  await page.getByRole("button", { name: "失敗した 2 件を選び直す" }).click();
  await expect(page.getByTestId("upload-selection-toolbar")).toContainText("全 2 件");
});

test("送信中は経過時間を示し、KB 一覧の読み込み中は Skeleton で領域を確保する", async ({ page }) => {
  await mockLocalAuth(page);
  let releaseKnowledgeBases: () => void = () => undefined;
  const knowledgeBasesReleased = new Promise<void>((resolve) => {
    releaseKnowledgeBases = resolve;
  });
  await mockUploadPage(page, {
    knowledgeBases: async (route) => {
      await knowledgeBasesReleased;
      await route.fulfill({
        json: apiEnvelope({ items: [knowledgeBase(1)], total: 1, limit: 200, offset: 0, has_next: false }),
      });
    },
  });
  let releaseUpload: () => void = () => undefined;
  const uploadReleased = new Promise<void>((resolve) => {
    releaseUpload = resolve;
  });
  await page.route("**/api/documents/upload", async (route) => {
    await uploadReleased;
    await route.fulfill({
      status: 503,
      json: { data: null, error_messages: ["保存先に保存できませんでした。"], warning_messages: [] },
    });
  });

  await page.goto("/upload");
  const loading = page.getByTestId("upload-knowledge-base-loading");
  await expect(loading).toBeVisible();
  await expect(loading.getByText("ナレッジベースを読み込んでいます").first()).toBeVisible();
  await expect(loading.getByRole("timer")).toBeVisible();
  releaseKnowledgeBases();
  await expect(loading).toHaveCount(0);
  await expect(searchableMultiSelectTrigger(page, "所属させるナレッジベース")).toBeVisible();

  await page.locator('input[type="file"]').setInputFiles(textFile("policy.txt", 6));
  await page.getByRole("button", { name: /アップロードを開始/ }).click();
  const processing = page.getByTestId("upload-processing");
  await expect(processing).toBeVisible();
  await expect(processing.getByText("1 件のファイルをアップロードしています").first()).toBeVisible();
  await expect(page.getByTestId("upload-processing-timer")).toBeVisible();
  await expectNoPageOverflow(page);
  releaseUpload();
  await expect(processing).toHaveCount(0);
  await expect(page.getByText("保存先に保存できませんでした。")).toBeVisible();
});

test("KB 一覧を取得できないときは、その場で再読み込みできる", async ({ page }) => {
  await mockAuthUser(page, { permissions: ["menu.upload"], allowed_knowledge_base_ids: ["kb-1"] });
  let failing = true;
  await mockUploadPage(page, {
    knowledgeBases: async (route) => {
      if (failing) {
        await route.fulfill({
          status: 500,
          json: { data: null, error_messages: ["一時的なエラー"], warning_messages: [] },
        });
        return;
      }
      await route.fulfill({
        json: apiEnvelope({ items: [knowledgeBase(1)], total: 1, limit: 200, offset: 0, has_next: false }),
      });
    },
  });

  await page.goto("/upload");
  const picker = page.getByTestId("upload-knowledge-base-picker");
  // TanStack Query の既定の再試行（3 回）を終えてから失敗を表示する。
  // 欄の位置に、欄ごとの文の失敗と再試行を出す（共有の部品。#4817）。
  const failure = picker.getByTestId("upload-knowledge-base-load-failed");
  await expect(failure.getByRole("alert")).toHaveText("登録先のナレッジベースの候補を読み込めませんでした。", { timeout: 15_000 });
  await expect(picker).toContainText("登録先のナレッジベースを選択できないため、アップロードできません。");
  // 必須の利用者がファイルを選んでも黙って何も起きないのではなく、案内を出す。
  await page.locator('input[type="file"]').setInputFiles(textFile("policy.txt", 6));
  await page.getByRole("button", { name: /アップロードを開始/ }).click();
  await expect(
    picker.getByRole("alert").filter({ hasText: "所属させるナレッジベースを 1 件以上選択してください。" })
  ).toBeVisible();
  failing = false;
  await picker.getByRole("button", { name: "再試行" }).click();
  await expect(searchableMultiSelectTrigger(page, "所属させるナレッジベース")).toBeVisible();
});

test("受け付ける形式の設定を読み込めないときは、その場で失敗を示して再試行できる（#5925）", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockAuthUser(page, { permissions: ["menu.upload"], allowed_knowledge_base_ids: ["kb-1"] });
  await mockUploadPage(page);
  let failing = true;
  let failures = 0;
  await page.route("**/api/documents/upload-policy", (route) =>
    failing && ++failures
      ? route.fulfill({
          status: 503,
          json: { data: null, error_messages: ["一時的なエラー"], warning_messages: [] },
        })
      : route.fulfill({ json: apiEnvelope({ allowed_content_types: ["application/pdf"], max_bytes: 5 * 1024 * 1024, max_files: 7 }) }),
  );

  await page.goto("/upload");
  // TanStack Query の既定の再試行を終えてから失敗を表示する。既定の拡張子の案内だけにしない。
  const failure = page.getByTestId("upload-policy-load-failed");
  await expect(failure.getByRole("alert")).toHaveText("アップロードの設定を読み込めないため、送信できません。", { timeout: 15_000 });
  // 上限を取得できない間は、数を案内しない（#7275）。
  await expect(page.getByText("複数選択できます。", { exact: true })).toBeVisible();
  await expect(page.getByText("件まで選べます", { exact: false })).toHaveCount(0);
  // 選べるが、取得できるまで送れない。
  await page.locator('input[type="file"]').setInputFiles({ name: "a.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-") });
  const start = page.getByRole("button", { name: "アップロードを開始（1 件）" });
  await expect(start).toBeDisabled();
  await expect(start).toHaveAccessibleDescription(/アップロードの設定を読み込めないため、送信できません。/);
  await expectNoPageOverflow(page);
  if (process.env.RAG_E2E_SCREENSHOT_DIR)
    await page.screenshot({ path: process.env.RAG_E2E_SCREENSHOT_DIR + "/upload-policy-failed-" + testInfo.project.name + ".png" });
  failing = false;
  await failure.getByRole("button", { name: "再試行" }).click();
  await expect(failure).toHaveCount(0);
  await expect(page.getByText("この環境で許可されている MIME タイプ: application/pdf")).toBeVisible();
  // 件数と大きさは設定の値に追従する（#7275）。
  await expect(page.getByText("一度に 7 件まで選べます（1 ファイル・合計とも最大 5 MB）。")).toBeVisible();
  await expect(start).toBeEnabled();
  // 取得済みの値があれば、取り直しに失敗しても送れるので、案内を出さない。
  failures = 0;
  failing = true;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
  await expect.poll(() => failures, { timeout: 15_000 }).toBeGreaterThanOrEqual(3);
  await expect(failure).toHaveCount(0);
  await expect(start).toBeEnabled();
});

test("アップロードだけを許可された利用者には、設定とナレッジベース管理への導線を出さない", async ({ page }) => {
  await mockAuthUser(page, { permissions: ["menu.upload"], allowed_knowledge_base_ids: null });
  await mockUploadPage(page, { knowledgeBaseCount: 0 });

  await page.goto("/upload");
  await expect(page.getByText("現在の保存先")).toBeVisible();
  await expect(page.getByText("まだナレッジベースがありません。", { exact: false })).toBeVisible();
  await expect(page.getByRole("link", { name: "保存先設定" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "ナレッジベース管理" })).toHaveCount(0);
});

test("管理者にも保存先設定を出さず、ナレッジベース管理への導線を出す", { tag: "@responsive" }, async ({ page }) => {
  await mockLocalAuth(page);
  await mockUploadPage(page, { knowledgeBaseCount: 0 });

  await page.goto("/upload");
  await expect(page.getByRole("link", { name: "保存先設定" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "ナレッジベース管理" })).toBeVisible();
});

test("200 件を超えるナレッジベースは、サーバー側で検索して選べる（#578）", async ({ page }) => {
  await mockLocalAuth(page);
  await mockUploadPage(page, { knowledgeBaseCount: 230 });

  await page.goto("/upload");
  const combobox = await openSearchableMultiSelect(page, "所属させるナレッジベース");
  await combobox.fill("ナレッジベース 230");
  await expect(
    page.getByRole("listbox", { name: "所属させるナレッジベース" }).getByRole("option", { name: /ナレッジベース 230/ })
  ).toBeVisible();
});

/**
 * page.route で応答を差し替えると Chromium は送信の progress event を出さないため、送った XHR を捕まえ、
 * テストから送信済みのバイト数（`xhr.upload` の progress event）を出せるようにする。
 */
async function captureUploadXhr(page: Page) {
  await page.addInitScript(() => {
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (body) {
      (window as unknown as { __uploadXhr?: XMLHttpRequest }).__uploadXhr = this;
      return send.call(this, body);
    };
  });
}

async function emitUploadProgress(page: Page, loaded: number, total: number) {
  await page.evaluate(
    ([sent, all]) => {
      const xhr = (window as unknown as { __uploadXhr?: XMLHttpRequest }).__uploadXhr;
      xhr?.upload.dispatchEvent(
        new ProgressEvent("progress", { lengthComputable: true, loaded: sent, total: all })
      );
    },
    [loaded, total]
  );
}

// 文書アップロードの改善（#306）。
// - 送信中は件数と経過時間に加えて、送信済み / 合計のバイト数と割合を示す

test("送信中は送信済み / 合計のバイト数と割合を示し、送り終えたら保存を待っていることを示す", async ({ page }) => {
  await mockLocalAuth(page);
  await mockUploadPage(page);
  await captureUploadXhr(page);
  let releaseUpload: () => void = () => undefined;
  const uploadReleased = new Promise<void>((resolve) => {
    releaseUpload = resolve;
  });
  let uploadRequests = 0;
  await page.route("**/api/documents/upload", async (route) => {
    uploadRequests += 1;
    await uploadReleased;
    await route.fulfill({
      status: 503,
      json: { data: null, error_messages: ["保存先に保存できませんでした。"], warning_messages: [] },
    });
  });

  await page.goto("/upload");
  const fileBytes = 20 * 1024 * 1024;
  await page.locator('input[type="file"]').setInputFiles(textFile("large.txt", fileBytes));
  await page.getByRole("button", { name: /アップロードを開始/ }).click();

  const sending = page.getByTestId("upload-sending");
  await expect(sending.getByText("1 件のファイルをアップロードしています").first()).toBeVisible();
  await expect(page.getByTestId("upload-processing-timer")).toBeVisible();
  const bar = sending.getByRole("progressbar", { name: "送信の進み具合" });
  const bytes = page.getByTestId("upload-progress-bytes");
  await expect(bytes).toHaveText("送信済み 0 B / 20 MB（0%）");
  await expect(bar).toHaveAttribute("aria-valuenow", "0");
  await expect.poll(() => uploadRequests).toBe(1);

  // multipart の本文（境界などを含む）の割合を、ファイルのバイト数へ換算して示す。
  const bodyBytes = fileBytes + 400;
  await emitUploadProgress(page, Math.round(bodyBytes * 0.425), bodyBytes);
  await expect(bytes).toHaveText("送信済み 8.5 MB / 20 MB（42%）");
  await expect(bar).toHaveAttribute("aria-valuenow", "42");
  await expect(bar).toHaveAttribute("aria-valuetext", "送信済み 8.5 MB / 20 MB（42%）");
  await expect(page.getByTestId("upload-progress-saving")).toHaveCount(0);
  await expectNoPageOverflow(page);

  // 本文を送り終えると 100%。応答（保存・登録）を待つ間はその旨を示す。
  await emitUploadProgress(page, bodyBytes, bodyBytes);
  await expect(bytes).toHaveText("送信済み 20 MB / 20 MB（100%）");
  await expect(page.getByTestId("upload-progress-saving")).toBeVisible();
  // 送り終えた後は止められないので、中止を出さない（#7985）。
  await expect(page.getByRole("button", { name: "中止", exact: true })).toHaveCount(0);

  releaseUpload();
  await expect(sending).toHaveCount(0);
  await expect(page.getByText("保存先に保存できませんでした。")).toBeVisible();
});

test("複数のファイルを送るときは、ファイルごとの送信済みの量と状態を示す", async ({ page }) => {
  await mockLocalAuth(page);
  await mockUploadPage(page);
  await captureUploadXhr(page);
  let releaseUpload: () => void = () => undefined;
  const uploadReleased = new Promise<void>((resolve) => {
    releaseUpload = resolve;
  });
  await page.route("**/api/documents/batch-upload", async (route) => {
    await uploadReleased;
    await route.fulfill({
      json: apiEnvelope({
        items: [uploadResult("a.txt"), uploadResult("b.txt"), uploadResult("c.txt")],
        failed_items: [],
        total_count: 3,
        uploaded_count: 3,
        failed_count: 0,
      }),
    });
  });

  await page.goto("/upload");
  const MB = 1024 * 1024;
  // 長いファイル名は省略し、title に全文を出す（375px でも横にはみ出さない）。
  const longName = `${"年度別経費精算規程と出張旅費の取り扱い".repeat(4)}.txt`;
  await page
    .locator('input[type="file"]')
    .setInputFiles([textFile(longName, 6 * MB), textFile("b.txt", 2 * MB), textFile("c.txt", 4 * MB)]);
  await page.getByRole("button", { name: /アップロードを開始/ }).click();

  const list = page.getByRole("list", { name: "ファイルごとの送信状況" });
  const items = list.getByTestId("upload-file-progress-item");
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toHaveAttribute("data-state", "waiting");
  await expect(items.nth(0)).toContainText("待機中 · 0 B / 6 MB");
  await expect(items.nth(0).getByTitle(longName)).toBeVisible();

  // 本文の 7/12 を送った時点: 先頭（6 MB）は送信済み、2 件目は途中、3 件目は待機中。
  const bodyBytes = 12 * MB + 1200;
  await emitUploadProgress(page, (bodyBytes / 12) * 7, bodyBytes);
  await expect(page.getByTestId("upload-progress-bytes")).toHaveText("送信済み 7 MB / 12 MB（58%）");
  await expect(items.nth(0)).toHaveAttribute("data-state", "sent");
  await expect(items.nth(0)).toContainText("送信済み · 6 MB / 6 MB");
  await expect(items.nth(1)).toHaveAttribute("data-state", "sending");
  await expect(items.nth(1)).toContainText("送信中 · 1 MB / 2 MB");
  await expect(items.nth(2)).toHaveAttribute("data-state", "waiting");
  await expect(items.nth(2)).toContainText("待機中 · 0 B / 4 MB");
  // 回るスピナーは送信全体の表示の 1 つだけ。送信中のファイルは静止したアイコンと文言で示す（#416）。
  await expect(page.locator("svg.animate-spin:visible")).toHaveCount(1);
  await expect(page.getByTestId("upload-processing").locator("svg.animate-spin")).toHaveCount(1);
  await expectNoPageOverflow(page);

  releaseUpload();
  await expect(page.getByTestId("upload-sending")).toHaveCount(0);
});

// 既定の文書解析エンジン Docling は PDF と画像だけを解析する（#286）。それ以外の形式は、
// アップロードの結果で「処理レシピで Unstructured を選ぶ」ように案内する（取込は始めない）。
// desktop / mobile（375px）は playwright.config.ts の project で両方実行する。
test("Docling で解析できない形式は、アップロードの結果で案内する", async ({ page }) => {
  await mockLocalAuth(page);
  await mockUploadPage(page);
  const message =
    "文書解析エンジン Docling（既定の解析エンジン）はこのファイル形式（.txt）を解析できないため、取込を開始しませんでした。" +
    "この文書の「処理レシピ」で「文書解析」を Unstructured に変えてから「処理を開始」してください。";
  await page.route("**/api/documents/batch-upload", async (route) => {
    await route.fulfill({
      json: apiEnvelope({
        items: [
          {
            ...uploadResult("memo.txt"),
            parser_notice: {
              code: "parser_source_unsupported",
              backend: "docling",
              file_format: ".txt",
              suggested_backend: "unstructured",
              message,
            },
          },
          uploadResult("policy.txt"),
        ],
        failed_items: [],
        total_count: 2,
        uploaded_count: 2,
        failed_count: 0,
        queued_count: 0,
        skipped_count: 0,
      }),
    });
  });

  await page.goto("/upload");
  await page.locator('input[type="file"]').setInputFiles([textFile("memo.txt", 6), textFile("policy.txt", 6)]);
  await page.getByRole("button", { name: /アップロードを開始/ }).click();

  await expect(page.getByRole("heading", { name: "アップロード結果" })).toBeVisible();
  // 案内のある文書の行にだけ短い案内を出す。文書詳細は埋め込まず、行から開く（#707）。
  await expect(
    page.getByText("既定の Docling では解析できない形式です（処理レシピで Unstructured を選択）")
  ).toHaveCount(1);
  await expect(page.getByText(message)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "memo.txt の文書詳細を開く" })).toBeVisible();
  await expectNoPageOverflow(page);
});

// 旧形式・マクロ付きの Office は原本のままでは解析しない。アップロードはでき、結果で「ファイル準備で
// 変換を選ぶ」ように案内する（#2470）。desktop / mobile（375px）は project で両方実行する。
test("旧形式の Office はアップロードでき、ファイル準備の変換を案内する", async ({ page }, testInfo) => {
  await mockLocalAuth(page);
  await mockUploadPage(page);
  await page.route("**/api/documents/batch-upload", async (route) => {
    await route.fulfill({
      json: apiEnvelope({
        items: [
          {
            ...uploadResult("legacy.doc"),
            parser_notice: {
              code: "office_conversion_required",
              backend: "docling",
              file_format: ".doc",
              suggested_backend: null,
              message: "変換を選んでから取り込んでください。",
            },
          },
          uploadResult("policy.txt"),
        ],
        failed_items: [],
        total_count: 2,
        uploaded_count: 2,
        failed_count: 0,
        queued_count: 0,
        skipped_count: 0,
      }),
    });
  });

  await page.goto("/upload");
  await page.locator('input[type="file"]').setInputFiles([textFile("legacy.doc", 6), textFile("policy.txt", 6)]);
  await page.getByRole("button", { name: /アップロードを開始/ }).click();

  await expect(page.getByRole("heading", { name: "アップロード結果" })).toBeVisible();
  await expect(
    page.getByText("原本のままでは解析できない形式です（処理レシピのファイル準備で変換を選択）")
  ).toHaveCount(1);
  await expect(page.getByText("既定の Docling では解析できない形式です", { exact: false })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("office-conversion-notice.png"), fullPage: true });
  await expectNoPageOverflow(page);
});

// #4054: 変換の案内を 1 か所に出す。原本の確認で止めたファイルは理由と対処をそのまま示す。
test("確認で止めたファイルは理由を示し、送れたファイルには変換を案内する", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const invalidMessage =
    "内容が .xls の Office ファイルではないか、ファイルが壊れているため、受け付けませんでした。Office で開けることと拡張子を確かめてからアップロードし直してください。";
  await mockLocalAuth(page);
  await mockUploadPage(page);
  await page.route("**/api/documents/batch-upload", async (route) => {
    await route.fulfill({
      json: apiEnvelope({
        items: [
          {
            ...uploadResult("old.ppt"),
            parser_notice: {
              code: "office_conversion_required",
              backend: "docling",
              file_format: ".ppt",
              suggested_backend: null,
              message: "変換を選んでから取り込んでください。",
            },
          },
        ],
        failed_items: [{ file_name: "broken.xls", status_code: 415, message: invalidMessage, source_profile: null }],
        total_count: 2,
        uploaded_count: 1,
        failed_count: 1,
        queued_count: 0,
        skipped_count: 0,
      }),
    });
  });

  await page.goto("/upload");
  await page.locator('input[type="file"]').setInputFiles([textFile("old.ppt", 6), textFile("broken.xls", 6)]);
  await page.getByRole("button", { name: /アップロードを開始/ }).click();

  await expect(page.getByRole("heading", { name: "アップロード結果" })).toBeVisible();
  await expect(
    page.getByText("原本のままでは解析できない形式です（処理レシピのファイル準備で変換を選択）")
  ).toHaveCount(1);
  await expect(page.getByText(invalidMessage).first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("office-template-upload.png"), fullPage: true });
  await expectNoPageOverflow(page);
});

test(
  "主要な形式の外は送る前に変換の方法を示して送らず、対応形式の案内にも出さない（#3351・#3369・#4730）",
  { tag: "@responsive" },
  async ({ page }, testInfo) => {
    await mockLocalAuth(page);
    await mockUploadPage(page);
    const requests: string[] = [];
    // 送れるファイルが 1 件なので、単体のアップロードの API で送る。
    await page.route("**/api/documents/upload", async (route) => {
      const body = route.request().postData() ?? "";
      requests.push(...[...body.matchAll(/filename="([^"]+)"/g)].map((match) => match[1]));
      await route.fulfill({ json: apiEnvelope(uploadResult("memo.docx")) });
    });

    await page.goto("/upload");
    await expect(page.getByTestId("upload-file-dropzone")).toContainText("ファイルをドラッグ＆ドロップするか、クリックして選択");
    // 対応形式の一覧は主要な形式だけで、HEIC / HEIF・EPUB・音声・動画は未対応と変換の方法を出す。
    const formats = page.getByText(/^対応形式: /);
    await expect(formats).toHaveText(
      "対応形式: PDF, DOC, DOCX, PPT, PPTX, XLS, XLSX, CSV, TXT, MD, MARKDOWN, JSON, HTML, HTM, JPG, JPEG, PNG"
    );
    for (const label of ["HEIC", "EPUB", "MP3", "WAV", "OGG", "MP4"]) {
      await expect(formats).not.toContainText(label);
    }
    await expect(page.getByTestId("upload-dropzone-unsupported")).toContainText(
      "HEIC / HEIF・EPUB・音声・動画は対応していません"
    );
    // 端末ごとの操作の手順は案内に書かない（#5541）。
    await expect(page.getByTestId("upload-dropzone-unsupported")).not.toContainText("iPhone");

    await page.locator('input[type="file"]').setInputFiles([
      { name: "photo.HEIC", mimeType: "image/heic", buffer: Buffer.alloc(6, 1) },
      { name: "book.epub", mimeType: "application/epub+zip", buffer: Buffer.alloc(6, 1) },
      { name: "voice.mp3", mimeType: "audio/mpeg", buffer: Buffer.alloc(6, 1) },
      { name: "clip.mp4", mimeType: "video/mp4", buffer: Buffer.alloc(6, 1) },
      { name: "macro.docm", mimeType: "application/vnd.ms-word.document.macroEnabled.12", buffer: Buffer.alloc(6, 1) },
      { name: "memo.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: Buffer.alloc(6, 1) },
    ]);
    const selection = page.getByTestId("upload-selection");
    const heic = selection.getByRole("listitem").filter({ hasText: "photo.HEIC" });
    await expect(heic).toContainText("HEIC / HEIF は対応していません");
    await expect(heic.getByTestId("upload-selection-guide")).toContainText("JPEG / PNG に変換して");
    const epub = selection.getByRole("listitem").filter({ hasText: "book.epub" });
    await expect(epub).toContainText("EPUB は対応していません");
    await expect(epub.getByTestId("upload-selection-guide")).toContainText("PDF に変換して");
    for (const name of ["voice.mp3", "clip.mp4"]) {
      const media = selection.getByRole("listitem").filter({ hasText: name });
      await expect(media).toContainText("音声・動画は対応していません");
      await expect(media.getByTestId("upload-selection-guide")).toContainText(
        "音声・動画のファイル（MP3・WAV・OGG・MP4 など）は対応していません"
      );
    }
    const macro = selection.getByRole("listitem").filter({ hasText: "macro.docm" });
    await expect(macro).toContainText("対応していない形式");
    await expect(macro.getByTestId("upload-selection-guide")).toContainText(
      "PDF・Word・PowerPoint・Excel・CSV・テキスト・Markdown・HTML・JPEG / PNG のいずれかに変換して"
    );
    await expect(selection).toContainText("送れない 5 件は送りません。");
    await macro.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("upload-rejected-formats.png"), fullPage: true });
    await expectNoPageOverflow(page);

    await page.getByRole("button", { name: "アップロードを開始（1 件）" }).click();
    await expect.poll(() => requests).toEqual(["memo.docx"]);
  }
);

test("MIME 設定で制限したファイルは送信前に理由を示す @responsive", async ({ page }) => {
  await mockLocalAuth(page);
  await mockUploadPage(page, { allowedContentTypes: ["text/plain"] });
  await page.goto("/upload");
  await expect(page.getByText("この環境で許可されている MIME タイプ: text/plain")).toBeVisible();
  const chooser = page.locator('input[type="file"]').first();
  await expect(chooser).toHaveAttribute("accept", "text/plain");
  await chooser.setInputFiles([
    { name: "sample.json", mimeType: "application/json", buffer: Buffer.from("{}") },
    { name: "sample.txt", mimeType: "text/plain", buffer: Buffer.from("sample") },
  ]);
  const selection = page.getByTestId("upload-selection");
  await expect(selection.getByRole("listitem").filter({ hasText: "sample.json" })).toContainText("この形式（MIME タイプ）はアップロードできません。管理者に確認してください。");
  await expect(selection.getByRole("button", { name: /1 件/ })).toBeEnabled();
  await expectNoPageOverflow(page);
});
