import { countIdentifiers, findIdentifierWrapViolations } from "../../../platform/packages/ui/e2e/identifier-checks";
import { expect, test, type Page } from "./fixtures/test";
import { mockAuthUser, mockLocalAuth } from "./_helpers";

type SchemaStatus = "missing" | "partial" | "outdated" | "ready";

const databaseSettings = {
  user: "rag_app",
  dsn: "ragdb_high",
  wallet_dir: "/wallet",
  wallet_uploaded: true,
  available_services: ["ragdb_high"],
  has_password: true,
  has_wallet_password: false,
  readiness: "ok",
  embedding_dimension: 1536,
  vector_column: "VECTOR(1536, FLOAT32)",
  adb_ocid: "",
  region: "ap-osaka-1",
  config_source: "runtime",
};

function systemTables(status: SchemaStatus) {
  const complete = status === "ready" || status === "outdated";
  return {
    status,
    schema_version: "2",
    schema_head: "20260703_002_feedback_details",
    applied_versions: complete ? ["20260703_002_feedback_details"] : [],
    pending_versions: status === "outdated" ? ["20260703_002_feedback_details"] : [],
    expected_object_count: 97,
    existing_object_count: status === "missing" ? 0 : status === "partial" ? 54 : 97,
    expected_table_count: 28,
    existing_table_count: status === "missing" ? 0 : status === "partial" ? 18 : 28,
    missing_objects:
      status === "missing" || status === "partial"
        ? [{ name: "RAG_DOCUMENTS", object_type: "TABLE" }]
        : [],
    retired_objects: [],
    tables: [
      {
        name: "RAG_DOCUMENTS",
        exists: status !== "missing",
        estimated_rows: status === "ready" ? 12 : null,
        created_at: status === "missing" ? null : "2026-07-23T00:00:00+09:00",
        last_analyzed_at: null,
      },
      {
        name: "RAG_CHUNKS",
        exists: complete,
        estimated_rows: status === "ready" ? 240 : null,
        created_at: complete ? "2026-07-23T00:00:00+09:00" : null,
        last_analyzed_at: null,
      },
    ],
    operation_state: {
      status: "idle",
      operation_kind: null,
      lease_expires_at: null,
      last_error_code: null,
      schema_epoch: 3,
      updated_at: "2026-07-23T00:00:00+09:00",
    },
  };
}

const chunkSetsDocumentForeignKey = {
  name: "RAG_CHUNK_SETS_DOCUMENT_FK",
  table_name: "RAG_CHUNK_SETS",
  columns: ["DOCUMENT_ID"],
  referenced_table_name: "RAG_DOCUMENTS",
  referenced_columns: ["DOCUMENT_ID"],
  delete_rule: "CASCADE",
  orphan_rows: 0,
};

async function mockSettings(
  page: Page,
  options: {
    initialStatus?: SchemaStatus;
    initializeFails?: boolean;
    statusDelayMs?: number;
    /** 古い版の表に外部キーが無い（#505）。更新後は参照先のない行が残る警告を返す。 */
    foreignKeyDrift?: boolean;
    /** 状態の応答に足す項目（削除規則の違い・無効化・参照先のない行。#511）。 */
    statusExtra?: Record<string, unknown>;
    /** 参照先のない行の削除の応答（#511）。conflict は件数が増えたときの 409。 */
    orphanDeletion?: "ok" | "conflict";
    orphanDeletionDelayMs?: number;
  } = {}
) {
  let status = options.initialStatus ?? "missing";
  let initializeCalls = 0;
  let recreatePayload: Record<string, unknown> | null = null;
  const orphanDeletePayloads: Record<string, unknown>[] = [];
  let orphansDeleted = false;

  await mockLocalAuth(page);
  await page.route("**/api/settings/database**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/api/settings/database/system-tables/orphaned-rows/delete") {
      orphanDeletePayloads.push(JSON.parse(request.postData() ?? "{}"));
      if (options.orphanDeletionDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, options.orphanDeletionDelayMs));
      }
      if (options.orphanDeletion === "conflict") {
        await route.fulfill({
          status: 409,
          json: {
            data: null,
            error_messages: [
              "参照先のない行の件数が確認したときより増えています（確認時 240 件、現在 241 件）。状態を再取得し、件数を確認してから再実行してください。",
            ],
            warning_messages: [],
            error_code: "SCHEMA_ORPHAN_ROWS_CHANGED",
          },
        });
        return;
      }
      orphansDeleted = true;
      await route.fulfill({
        json: {
          data: {
            ...systemTables("ready"),
            orphaned_foreign_keys: [],
            operation: "orphans_deleted",
            deleted_row_count: 240,
            foreign_key: { ...chunkSetsDocumentForeignKey, orphan_rows: 0 },
          },
          error_messages: [],
          warning_messages: [],
        },
      });
      return;
    }
    if (url.pathname === "/api/settings/database/system-tables/initialize") {
      initializeCalls += 1;
      recreatePayload = JSON.parse(request.postData() ?? "{}");
      if (options.initializeFails) {
        await route.fulfill({
          status: 409,
          json: {
            data: null,
            error_messages: ["Oracle の対象オブジェクトがロックされています。"],
            warning_messages: [],
            error_code: "ORA-00054",
          },
        });
        return;
      }
      status = "ready";
      // 後台の操作（#5278）: 202 と開始した時点の状態を返す。合成の操作はすぐ終わったものとして、
      // 終わった状態（epoch が増えた idle）を返す（画面は epoch の差から結果を知らせる）。
      const finished = systemTables("ready");
      await route.fulfill({
        status: 202,
        json: {
          data: {
            ...finished,
            orphaned_foreign_keys: options.foreignKeyDrift
              ? [{ ...chunkSetsDocumentForeignKey, orphan_rows: 240 }]
              : [],
            operation_state: { ...finished.operation_state, schema_epoch: 4 },
          },
          error_messages: [],
          warning_messages: [],
        },
      });
      return;
    }
    if (url.pathname === "/api/settings/database/system-tables") {
      if (options.statusDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, options.statusDelayMs));
      }
      await route.fulfill({
        json: {
          data:
            options.foreignKeyDrift && status === "outdated"
              ? {
                  ...systemTables(status),
                  pending_versions: [],
                  missing_foreign_keys: [
                    { ...chunkSetsDocumentForeignKey, orphan_rows: 240 },
                    {
                      ...chunkSetsDocumentForeignKey,
                      name: "RAG_DOC_EXT_DOCUMENT_FK",
                      table_name: "RAG_DOCUMENT_EXTRACTIONS",
                      orphan_rows: 0,
                    },
                  ],
                }
              : options.statusExtra && !orphansDeleted
                ? { ...systemTables(status), ...options.statusExtra }
                : systemTables(status),
          error_messages: [],
          warning_messages: [],
        },
      });
      return;
    }
    if (url.pathname === "/api/settings/database/adb") {
      await route.fulfill({
        json: {
          data: {
            status: "not_configured",
            message: "ADB OCID が未設定です。",
            id: null,
            display_name: null,
            lifecycle_state: null,
            db_name: null,
            cpu_core_count: null,
            data_storage_size_in_tbs: null,
            region: null,
          },
          error_messages: [],
          warning_messages: [],
        },
      });
      return;
    }
    await route.fulfill({
      json: {
        data: databaseSettings,
        error_messages: [],
        warning_messages: [],
      },
    });
  });

  return {
    initializeCalls: () => initializeCalls,
    recreatePayload: () => recreatePayload,
    orphanDeletePayloads: () => orphanDeletePayloads,
  };
}

test("状態取得中は loading feedback を表示する", async ({ page }) => {
  await mockSettings(page, { statusDelayMs: 600 });
  await page.goto("/settings/system-tables");
  // 3 製品共通のカード（#325）: 経過時間付きの読み込み表示と Skeleton。
  await expect(
    page.getByRole("region", { name: "システムテーブルの状態を読み込んでいます" })
  ).toBeVisible();
  await expect(page.locator("#system-tables").getByText("未初期化").first()).toBeVisible();
});

const statusLabels: Record<SchemaStatus, string> = {
  missing: "未初期化",
  partial: "一部不足",
  outdated: "更新必要",
  ready: "初期化済み",
};

for (const status of Object.keys(statusLabels) as SchemaStatus[]) {
  test(`schema 状態 ${status} を表示する`, async ({ page }) => {
    await mockSettings(page, { initialStatus: status });
    await page.goto("/settings/system-tables");
    const card = page.locator("#system-tables");
    await expect(
      card.getByText(statusLabels[status], { exact: true }).first()
    ).toBeVisible();
  });
}

test("作成・更新で missing から ready になる", async ({ page }) => {
  const mock = await mockSettings(page, { initialStatus: "missing" });
  await page.goto("/settings/system-tables");
  const card = page.locator("#system-tables");
  await card.getByRole("button", { name: "作成・更新" }).click();
  await expect(card.getByText("初期化済み", { exact: true })).toBeVisible();
  expect(mock.initializeCalls()).toBe(1);
});

test("システムテーブル管理の権限が無い利用者は状態だけを確認でき、作成・再作成を出さない", async ({
  page,
}) => {
  const mock = await mockSettings(page, { initialStatus: "missing" });
  // システムテーブルの画面権限だけを持つ DB ユーザー（rag.system_tables.manage なし。#214 / #658）。
  await mockAuthUser(page, { permissions: ["menu.settings_system_tables"] });
  await page.goto("/settings/system-tables");
  const card = page.locator("#system-tables");
  await expect(card.getByText("未初期化", { exact: true }).first()).toBeVisible();
  await expect(
    card.getByText("システムテーブルの作成・更新と全再作成には「システムテーブル管理」の権限が必要です。", {
      exact: false,
    })
  ).toBeVisible();
  await expect(card.getByRole("button", { name: "作成・更新" })).toHaveCount(0);
  await expect(card.getByRole("button", { name: "すべて再作成" })).toHaveCount(0);
  await expect(card.getByRole("button", { name: "最新情報を取得" })).toBeVisible();
  expect(mock.initializeCalls()).toBe(0);
});

test("全再作成は確認語と ConfirmDialog の二段階で保護する", async ({
  page,
}) => {
  const mock = await mockSettings(page, { initialStatus: "ready" });
  await page.goto("/settings/system-tables");
  const card = page.locator("#system-tables");
  const recreate = card.getByRole("button", { name: "すべて再作成" });
  await expect(recreate).toBeDisabled();

  await card.getByRole("textbox", { name: "実行確認語" }).fill("RECREATE_RAG_SYSTEM_TABLES");
  await expect(recreate).toBeEnabled();
  await recreate.click();

  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("RAG の DB データを削除しますか？");
  await dialog.getByRole("button", { name: "すべて再作成" }).click();

  await expect(dialog).toHaveCount(0);
  await expect(card.getByText("初期化済み", { exact: true })).toBeVisible();
  expect(mock.recreatePayload()).toEqual({
    recreate: true,
    confirmation: "RECREATE_RAG_SYSTEM_TABLES",
  });
});

test("操作失敗後にエラーへフォーカスし、375px でページ横溢れしない", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await mockSettings(page, {
    initialStatus: "partial",
    initializeFails: true,
  });
  await page.goto("/settings/system-tables");
  const card = page.locator("#system-tables");
  await card.getByRole("button", { name: "作成・更新" }).click();

  // 失敗はカードの案内の枠（1 つ）の項目に出し、枠へフォーカスを移す（#5183）。
  await expect(page.getByTestId("system-tables-notice")).toBeFocused();
  const error = page.getByTestId("system-tables-operation-error");
  await expect(error).toContainText("ロック");
  // 見出しは失敗した操作（作成・更新）の文。3 つの操作で同じ「システムテーブル操作に失敗しました」にしない（#6215）。
  await expect(error).toContainText("システムテーブルを作成・更新できませんでした");
  await expect(card.getByText("システムテーブル操作に失敗しました")).toHaveCount(0);
  // 枠は押したボタンの行（作成・更新）の直前に接して置く（messaging.md §3.4.3）。
  const noticeBox = await page.getByTestId("system-tables-notice").boundingBox();
  const initializeBox = await card.getByRole("button", { name: "作成・更新" }).boundingBox();
  expect(noticeBox && initializeBox).toBeTruthy();
  expect(noticeBox!.y + noticeBox!.height).toBeLessThanOrEqual(initializeBox!.y);
  expect(initializeBox!.y - (noticeBox!.y + noticeBox!.height)).toBeLessThanOrEqual(48);

  const pageOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(pageOverflow).toBeLessThanOrEqual(1);

  await card.getByText("管理オブジェクトの詳細").click();
  await card.getByTestId("system-tables-scroll-region").focus();
  await expect(card.getByTestId("system-tables-scroll-region")).toBeFocused();
});

test("不足している外部キーを更新必要として並べ、更新後は参照先のない行を警告する（#505）", async ({
  page,
}) => {
  const mock = await mockSettings(page, { initialStatus: "outdated", foreignKeyDrift: true });
  await page.goto("/settings/system-tables");
  const card = page.locator("#system-tables");
  await expect(card.getByText("更新必要", { exact: true }).first()).toBeVisible();
  const missing = card.getByTestId("system-tables-missing-foreign-keys");
  await expect(missing).toContainText("既存のテーブルに外部キーが 2 件ありません");
  await expect(missing).toContainText("RAG_CHUNK_SETS (DOCUMENT_ID) → RAG_DOCUMENTS");
  await expect(missing).toContainText("参照先のない行 240 件");
  await expect(missing).toContainText("RAG_DOCUMENT_EXTRACTIONS (DOCUMENT_ID) → RAG_DOCUMENTS");

  await card.getByRole("button", { name: "作成・更新" }).click();
  await expect(card.getByText("初期化済み", { exact: true })).toBeVisible();
  expect(mock.initializeCalls()).toBe(1);
  await expect(missing).toHaveCount(0);
  const orphaned = card.getByTestId("system-tables-orphaned-foreign-keys");
  await expect(orphaned).toContainText("参照先のない既存の行が残っています");
  await expect(orphaned).toContainText("参照先のない行 240 件");

  const pageOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(pageOverflow).toBeLessThanOrEqual(1);
});

// ---- 削除規則の違い・無効化・参照先のない行の削除（#511） ----------------------------

const mismatchedForeignKey = {
  ...chunkSetsDocumentForeignKey,
  name: "RAG_DOC_RECIPES_DOCUMENT_FK",
  table_name: "RAG_DOCUMENT_RECIPES",
  orphan_rows: 0,
  current_name: "RAG_DOC_RECIPES_DOC_FK_OLD",
  current_delete_rule: "NO ACTION",
};
const disabledForeignKey = {
  ...chunkSetsDocumentForeignKey,
  name: "RAG_ARTIFACT_LAYERS_DOCUMENT_FK",
  table_name: "RAG_ARTIFACT_LAYERS",
  orphan_rows: 12,
};
const orphanedForeignKey = { ...chunkSetsDocumentForeignKey, orphan_rows: 240 };

/** アプリの外観の設定（localStorage）でテーマを切り替える（`emulateMedia` では切り替わらない）。 */
async function useTheme(page: Page, theme: "light" | "dark") {
  await page.addInitScript((value) => {
    window.localStorage.setItem(
      "production-ready-suite.ui",
      JSON.stringify({ state: { theme: value }, version: 0 })
    );
  }, theme);
}

/**
 * 領域の中の文字（段落・一覧・ボタン）の、背景に対するコントラスト比の最小値。
 * 色は canvas に塗って sRGB に直し、半透明の文字・背景は祖先の背景に重ねて求める（WCAG 2.x）。
 */
async function minimumTextContrast(page: Page, selector: string) {
  return page.evaluate((rootSelector) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("canvas を使えません");
    type Rgba = [number, number, number, number];
    const toRgba = (color: string): Rgba => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const over = (top: Rgba, bottom: Rgba): Rgba => [
      top[0] * top[3] + bottom[0] * (1 - top[3]),
      top[1] * top[3] + bottom[1] * (1 - top[3]),
      top[2] * top[3] + bottom[2] * (1 - top[3]),
      1,
    ];
    const background = (element: Element): Rgba => {
      const layers: Rgba[] = [];
      for (let node: Element | null = element; node; node = node.parentElement) {
        const layer = toRgba(getComputedStyle(node).backgroundColor);
        if (layer[3] > 0) layers.push(layer);
        if (layer[3] >= 1) break;
      }
      return layers.reduceRight<Rgba>((under, layer) => over(layer, under), [255, 255, 255, 1]);
    };
    const luminance = ([r, g, b]: Rgba) =>
      [r, g, b]
        .map((value) => value / 255)
        .map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
        .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
    const results: { text: string; ratio: number }[] = [];
    for (const root of document.querySelectorAll(rootSelector)) {
      for (const element of root.querySelectorAll("p, span, li, button")) {
        const text = Array.from(element.childNodes)
          .filter((node) => node.nodeType === Node.TEXT_NODE)
          .map((node) => node.textContent ?? "")
          .join("")
          .trim();
        if (!text) continue;
        const back = background(element);
        const fore = over(toRgba(getComputedStyle(element).color), back);
        const [lighter, darker] = [luminance(fore), luminance(back)].sort((a, b) => b - a);
        results.push({ text, ratio: (lighter + 0.05) / (darker + 0.05) });
      }
    }
    results.sort((a, b) => a.ratio - b.ratio);
    return { count: results.length, minimum: results[0] };
  }, selector);
}

const screenshotDir = process.env.SYSTEM_TABLES_SCREENSHOT_DIR;

for (const theme of ["light", "dark"] as const) {
  test(`外部キーの差分と参照先のない行の警告を並べ、文字のコントラストを保つ（#511・${theme}）`, { tag: "@responsive" }, async ({
    page,
  }, testInfo) => {
    await useTheme(page, theme);
    await mockSettings(page, {
      initialStatus: "outdated",
      statusExtra: {
        pending_versions: [],
        missing_foreign_keys: [{ ...chunkSetsDocumentForeignKey, orphan_rows: 3 }],
        mismatched_foreign_keys: [mismatchedForeignKey],
        disabled_foreign_keys: [disabledForeignKey],
        orphaned_foreign_keys: [
          {
            ...orphanedForeignKey,
            name: "RAG_DOC_EXT_DOCUMENT_FK",
            table_name: "RAG_DOCUMENT_EXTRACTIONS",
          },
        ],
      },
    });
    await page.goto("/settings/system-tables");
    await expect
      .poll(() => page.evaluate(() => document.documentElement.classList.contains("dark")))
      .toBe(theme === "dark");
    const card = page.locator("#system-tables");

    const mismatched = card.getByTestId("system-tables-mismatched-foreign-keys");
    await expect(mismatched).toContainText("削除規則が正本と異なる外部キーが 1 件あります");
    await expect(mismatched).toContainText("RAG_DOCUMENT_RECIPES (DOCUMENT_ID) → RAG_DOCUMENTS");
    await expect(mismatched).toContainText("削除規則 NO ACTION → CASCADE");
    const disabled = card.getByTestId("system-tables-disabled-foreign-keys");
    await expect(disabled).toContainText("無効になっている外部キーが 1 件あります");
    await expect(disabled).toContainText("参照先のない行 12 件");
    await expect(card.getByTestId("system-tables-missing-foreign-keys")).toContainText(
      "参照先のない行 3 件"
    );
    await expect(
      card.getByRole("button", { name: "参照先のない行を削除 RAG_DOC_EXT_DOCUMENT_FK" })
    ).toBeVisible();
    // 更新必要の案内と参照先のない行の警告は、カードの 1 つの枠に並べる（#5183）。
    await expect(card.locator("[role='status'], [role='alert']")).toHaveCount(1);

    const contrast = await minimumTextContrast(page, "#system-tables [role='status']");
    expect(contrast.count).toBeGreaterThan(5);
    expect(contrast.minimum.ratio, contrast.minimum.text).toBeGreaterThanOrEqual(4.5);

    const pageOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(pageOverflow).toBeLessThanOrEqual(1);

    // 目視用の画像（環境変数を指定したときだけ。CI では撮らない）。
    if (screenshotDir) {
      const widths = testInfo.project.name === "mobile" ? [375] : [1280, 1920];
      // 案内はカードに 1 つの枠（#5183）。
      const notice = card.getByTestId("system-tables-notice");
      for (const width of widths) {
        await page.setViewportSize({ width, height: 900 });
        await notice.screenshot({
          path: `${screenshotDir}/system-tables-fk-${theme}-${width}.png`,
          animations: "disabled",
        });
      }
      await card.getByRole("button", { name: "参照先のない行を削除 RAG_DOC_EXT_DOCUMENT_FK" }).click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog.getByRole("button", { name: "キャンセル" })).toBeVisible();
      await dialog.screenshot({
        path: `${screenshotDir}/system-tables-fk-dialog-${theme}-${widths[widths.length - 1]}.png`,
        animations: "disabled",
      });
    }
  });
}

test("参照先のない行の削除は確認ダイアログで表・外部キー・件数を示し、承認したときだけ確認した件数で削除する（#511）", async ({
  page,
}) => {
  const mock = await mockSettings(page, {
    initialStatus: "ready",
    statusExtra: { orphaned_foreign_keys: [orphanedForeignKey] },
    orphanDeletionDelayMs: 300,
  });
  await page.goto("/settings/system-tables");
  const card = page.locator("#system-tables");
  const orphaned = card.getByTestId("system-tables-orphaned-foreign-keys");
  await expect(orphaned).toContainText("「参照先のない行を削除」で削除できます");
  const trigger = orphaned.getByRole("button", {
    name: "参照先のない行を削除 RAG_CHUNK_SETS_DOCUMENT_FK",
  });

  // 取り消したときは削除しない。
  await trigger.click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("参照先のない行を 240 件削除しますか？");
  await expect(dialog).toContainText("表 RAG_CHUNK_SETS");
  await expect(dialog).toContainText("外部キー RAG_CHUNK_SETS_DOCUMENT_FK（DOCUMENT_ID → RAG_DOCUMENTS）");
  await expect(dialog).toContainText("復元できません");
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await expect(dialog).toHaveCount(0);
  expect(mock.orphanDeletePayloads()).toEqual([]);

  await trigger.click();
  await dialog.getByRole("button", { name: "参照先のない行を削除" }).click();
  await expect(dialog).toHaveCount(0);
  // 実行中は他の操作を止める（ラベルは変えずに loading）。
  await expect(card.getByRole("button", { name: "作成・更新" })).toBeDisabled();
  await expect(
    page.getByText(
      "RAG_CHUNK_SETS の参照先のない行を 240 件削除し、外部キー RAG_CHUNK_SETS_DOCUMENT_FK を検査済みにしました。"
    )
  ).toBeVisible();
  await expect(orphaned).toHaveCount(0);
  expect(mock.orphanDeletePayloads()).toEqual([
    { constraint_name: "RAG_CHUNK_SETS_DOCUMENT_FK", expected_orphan_rows: 240 },
  ]);
});

test("参照先のない行が確認時より増えていたら削除せず、理由へフォーカスする（#511）", async ({
  page,
}) => {
  const mock = await mockSettings(page, {
    initialStatus: "ready",
    statusExtra: { orphaned_foreign_keys: [orphanedForeignKey] },
    orphanDeletion: "conflict",
  });
  await page.goto("/settings/system-tables");
  const card = page.locator("#system-tables");
  await card
    .getByRole("button", { name: "参照先のない行を削除 RAG_CHUNK_SETS_DOCUMENT_FK" })
    .click();
  await page.getByRole("alertdialog").getByRole("button", { name: "参照先のない行を削除" }).click();

  // 失敗はカードの案内の枠（1 つ）の項目に出し、枠へフォーカスを移す（#5183）。
  await expect(page.getByTestId("system-tables-notice")).toBeFocused();
  const error = page.getByTestId("system-tables-operation-error");
  await expect(error).toContainText("確認時 240 件、現在 241 件");
  // 見出しは失敗した操作（参照先のない行の削除）の文（#6215）。押したボタンと同じ枠の中に出す。
  await expect(error).toContainText("参照先のない行を削除できませんでした");
  await expect(card.getByText("システムテーブル操作に失敗しました")).toHaveCount(0);
  await expect(
    page.getByTestId("system-tables-notice").getByRole("button", { name: "参照先のない行を削除 RAG_CHUNK_SETS_DOCUMENT_FK" })
  ).toBeVisible();
  expect(mock.orphanDeletePayloads()).toHaveLength(1);
});

for (const viewport of [
  { name: "desktop", width: 1440, height: 900 },
  { name: "375px", width: 375, height: 812 },
] as const) {
  test(`「すべて再作成」の失敗は、再作成の区画の実行のボタンの直下に、再作成の文で出す（#6215・${viewport.name}）`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockSettings(page, { initialStatus: "ready", initializeFails: true });
    await page.goto("/settings/system-tables");
    const card = page.locator("#system-tables");
    await card.getByRole("textbox", { name: "実行確認語" }).fill("RECREATE_RAG_SYSTEM_TABLES");
    const recreate = card.getByRole("button", { name: "すべて再作成" });
    await recreate.click();
    await page.getByRole("alertdialog").getByRole("button", { name: "すべて再作成" }).click();

    // 失敗は再作成の区画（カードの末尾）の実行のボタンの直下に出し、そこへフォーカスを移す。
    const error = page.getByTestId("system-tables-recreate-error");
    await expect(error).toBeFocused();
    await expect(error.getByRole("alert")).toContainText("システムテーブルをすべて再作成できませんでした");
    await expect(error).toContainText("ロック");
    // カードの上部の案内の枠には出さない（同じ失敗を 2 か所に出さない）。別の操作の文も出さない。
    await expect(card.getByTestId("system-tables-operation-error")).toHaveCount(0);
    await expect(card.getByText("システムテーブル操作に失敗しました")).toHaveCount(0);
    await expect(card.getByText("システムテーブルを作成・更新できませんでした")).toHaveCount(0);
    const recreateBox = await recreate.boundingBox();
    const errorBox = await error.boundingBox();
    const initializeBox = await card.getByRole("button", { name: "作成・更新" }).boundingBox();
    const cardBox = await card.boundingBox();
    expect(recreateBox && errorBox && initializeBox && cardBox).toBeTruthy();
    expect(errorBox!.y).toBeGreaterThanOrEqual(recreateBox!.y + recreateBox!.height);
    expect(errorBox!.y).toBeGreaterThan(initializeBox!.y + initializeBox!.height);
    expect(errorBox!.x).toBeGreaterThanOrEqual(cardBox!.x);
    expect(errorBox!.x + errorBox!.width).toBeLessThanOrEqual(cardBox!.x + cardBox!.width + 1);
    const pageOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(pageOverflow).toBeLessThanOrEqual(1);

    // 別の操作（作成・更新）を始めたら、再作成の失敗を消す。
    await card.getByRole("button", { name: "作成・更新" }).click();
    await expect(error).toHaveCount(0);
    await expect(page.getByTestId("system-tables-operation-error")).toContainText(
      "システムテーブルを作成・更新できませんでした"
    );
  });
}

test("システムテーブル管理の権限が無い利用者には参照先のない行の削除を出さない（#511）", async ({
  page,
}) => {
  await mockSettings(page, {
    initialStatus: "ready",
    statusExtra: { orphaned_foreign_keys: [orphanedForeignKey] },
  });
  await mockAuthUser(page, { permissions: ["menu.settings_system_tables"] });
  await page.goto("/settings/system-tables");
  const orphaned = page.locator("#system-tables").getByTestId("system-tables-orphaned-foreign-keys");
  await expect(orphaned).toContainText("参照先のない行 240 件");
  await expect(orphaned.getByRole("button")).toHaveCount(0);
  await expect(orphaned).not.toContainText("「参照先のない行を削除」で削除できます");
});

const destructiveMigration = {
  name: "20260930_005_retire_standard_engine_objects",
  description:
    "旧い標準の回答フローのテーブル rag_agent_memories・rag_prompt_versions・rag_generation_settings を削除し（PURGE のため復元できません）、ロールに付いた廃止済みのメニュー権限の行を削除します。残す行は先に app.rag.legacy_export で書き出してください。",
};

for (const theme of ["light", "dark"] as const) {
  test(`データを削除する未適用の migration は警告し、確認ダイアログで承認したときだけ適用する（#619・${theme}）`, { tag: "@responsive" }, async ({
    page,
  }, testInfo) => {
    await useTheme(page, theme);
    const mock = await mockSettings(page, {
      initialStatus: "outdated",
      statusExtra: {
        pending_versions: [destructiveMigration.name],
        pending_destructive_migrations: [destructiveMigration],
      },
    });
    await page.goto("/settings/system-tables");
    await expect
      .poll(() => page.evaluate(() => document.documentElement.classList.contains("dark")))
      .toBe(theme === "dark");
    const card = page.locator("#system-tables");

    const warning = card.getByTestId("system-tables-destructive-migrations");
    await expect(warning).toContainText("削除したデータは元に戻せません");
    await expect(warning).toContainText(destructiveMigration.name);
    await expect(warning).toContainText("rag_agent_memories");
    await expect(warning).toContainText("「作成・更新」を押すと、削除の確認を求めます。");
    await expect(card).not.toContainText("無損失で更新できます");
    // 状態の案内と削除の案内を重ねず、1 つの枠にする（#5183）。
    await expect(card.locator("[role='status'], [role='alert']")).toHaveCount(1);

    const contrast = await minimumTextContrast(page, "#system-tables [role='status']");
    expect(contrast.minimum.ratio, contrast.minimum.text).toBeGreaterThanOrEqual(4.5);
    const pageOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(pageOverflow).toBeLessThanOrEqual(1);

    // 目視用の画像（環境変数を指定したときだけ。CI では撮らない）。
    const width = testInfo.project.name === "mobile" ? 375 : 1280;
    if (screenshotDir) {
      await warning.screenshot({
        path: `${screenshotDir}/system-tables-destructive-${theme}-${width}.png`,
        animations: "disabled",
      });
    }

    // 取り消したときは送らない。
    await card.getByRole("button", { name: "作成・更新" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("データを削除する更新を実行しますか？");
    await expect(dialog).toContainText(destructiveMigration.name);
    await expect(dialog).toContainText("元に戻せません");
    if (screenshotDir) {
      await dialog.screenshot({
        path: `${screenshotDir}/system-tables-destructive-dialog-${theme}-${width}.png`,
        animations: "disabled",
      });
    }
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    await expect(dialog).toHaveCount(0);
    expect(mock.initializeCalls()).toBe(0);

    await card.getByRole("button", { name: "作成・更新" }).click();
    await dialog.getByRole("button", { name: "削除して更新" }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => mock.initializeCalls()).toBe(1);
    expect(mock.recreatePayload()).toEqual({ recreate: false, allow_destructive: true });
  });
}

// ---- 台帳が最新でも欠けた列（#2450） --------------------------------------------------

for (const theme of ["light", "dark"] as const) {
  test(`台帳が最新でも既存の表に無い列を更新必要として並べる（#2450・${theme}）`, { tag: "@responsive" }, async ({
    page,
  }, testInfo) => {
    await useTheme(page, theme);
    const mock = await mockSettings(page, {
      initialStatus: "outdated",
      statusExtra: {
        pending_versions: [],
        missing_columns: [
          { table_name: "RAG_DOCUMENTS", column_name: "CLASSIFICATION" },
        ],
      },
    });
    await page.goto("/settings/system-tables");
    await expect
      .poll(() => page.evaluate(() => document.documentElement.classList.contains("dark")))
      .toBe(theme === "dark");
    const card = page.locator("#system-tables");
    await expect(card.getByText("更新必要", { exact: true }).first()).toBeVisible();
    const missing = card.getByTestId("system-tables-missing-columns");
    await expect(missing).toContainText("既存のテーブルに必須の列が 1 件ありません");
    await expect(missing).toContainText("RAG_DOCUMENTS.CLASSIFICATION");

    const contrast = await minimumTextContrast(page, "#system-tables [role='status']");
    expect(contrast.count).toBeGreaterThan(2);
    expect(contrast.minimum.ratio, contrast.minimum.text).toBeGreaterThanOrEqual(4.5);
    const pageOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(pageOverflow).toBeLessThanOrEqual(1);

    if (screenshotDir) {
      const width = testInfo.project.name === "mobile" ? 375 : 1280;
      await page.setViewportSize({ width, height: 900 });
      await card.locator("[role='status']").first().screenshot({
        path: `${screenshotDir}/system-tables-columns-${theme}-${width}.png`,
        animations: "disabled",
      });
    }

    await card.getByRole("button", { name: "作成・更新" }).click();
    await expect(card.getByText("初期化済み", { exact: true })).toBeVisible();
    expect(mock.initializeCalls()).toBe(1);
    await expect(missing).toHaveCount(0);
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`取得エラー後の処理中解除と再試行・操作中の保護（4534・${theme}）`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    await mockSettings(page, { initialStatus: "ready" });
    await page.addInitScript((value) => { localStorage.setItem("theme", value); }, theme);
    let next: "error" | "ready" | "running" = "error";
    let release: (() => void) | undefined;
    let mutations = 0;
    const data = systemTables("ready");
    await page.route("**/api/settings/database/system-tables", async (route) => {
      await new Promise<void>((resolve) => { release = resolve; });
      const mode = next;
      await route.fulfill({ status: mode === "error" ? 404 : 200, json: {
        data: mode === "error" ? null : { ...data, operation_state: { ...data.operation_state, status: mode === "running" ? "running" : "idle" } },
        error_messages: mode === "error" ? ["合成の状態取得エラー"] : [], warning_messages: [],
      } });
    });
    await page.route("**/api/settings/database/system-tables/initialize", async (route) => {
      mutations += 1;
      await new Promise<void>((resolve) => { release = resolve; });
      await route.fulfill({ status: 202, json: { data, error_messages: [], warning_messages: [] } });
    });
    const finish = async () => {
      await expect.poll(() => Boolean(release)).toBe(true);
      const resolve = release!; release = undefined; resolve();
    };
    await page.goto("/settings/system-tables");
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; document.documentElement.classList.toggle("dark", value === "dark"); }, theme);
    const card = page.locator("#system-tables");
    await expect(card).toHaveAttribute("aria-busy", "true");
    await finish();
    await expect(card.getByTestId("database-gate-retry")).toBeVisible();
    await card.screenshot({ path: testInfo.outputPath("4534-error.png") });
    await expect(card).toHaveAttribute("aria-busy", "false");
    await expect(card.getByRole("button", { name: "作成・更新", exact: true })).toHaveCount(0);
    next = "ready";
    await card.getByTestId("database-gate-retry").click();
    await expect(card).toHaveAttribute("aria-busy", "true");
    await finish();
    await expect(card).toHaveAttribute("aria-busy", "false");
    const initialize = card.getByRole("button", { name: "作成・更新", exact: true });
    await expect(initialize).toBeEnabled();
    await expect(card.getByRole("button", { name: "すべて再作成", exact: true })).toBeDisabled();
    next = "error";
    await card.getByRole("button", { name: "最新情報を取得", exact: true }).click();
    await expect(card).toHaveAttribute("aria-busy", "true");
    await expect(initialize).toBeDisabled();
    await finish();
    await expect(card).toHaveAttribute("aria-busy", "false");
    await expect(initialize).toBeDisabled();
    await expect(card.getByRole("textbox")).toBeDisabled();
    next = "running";
    await card.getByTestId("database-gate-retry").click();
    await finish();
    await expect(card.getByText("操作中", { exact: true })).toBeVisible();
    await expect(card).toHaveAttribute("aria-busy", "true");
    await expect(initialize).toBeDisabled();
    next = "ready";
    await card.getByRole("button", { name: "最新情報を取得", exact: true }).click();
    await finish();
    await expect(initialize).toBeEnabled();
    await initialize.click();
    await expect.poll(() => mutations).toBe(1);
    await expect(card).toHaveAttribute("aria-busy", "true");
    await expect(initialize).toBeDisabled();
    await finish();
    await expect(card).toHaveAttribute("aria-busy", "false");
    await expect(initialize).toBeEnabled();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    const notifications = page.getByRole("region", { name: "通知", exact: true });
    const closeNotices = notifications.getByRole("button", { name: "閉じる", exact: true });
    while (await closeNotices.count()) await closeNotices.first().click();
    await page.getByRole("heading", { level: 1 }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("4534-success.png") });
    expect(mutations).toBe(1); // すべて合成route、実DDLなし。
  });
}

// ---- vector memory の不足で HNSW 索引だけを作れなかった（#5261） ------------------------

for (const theme of ["light", "dark"] as const) {
  test(`HNSW 索引を vector memory の不足で作れなかった前回の失敗に、原因・索引・既定の検索への影響を出す（#5261・${theme}）`, { tag: "@responsive" }, async ({
    page,
  }, testInfo) => {
    await useTheme(page, theme);
    const detail =
      "vector memory の不足（ORA-51995）で HNSW 索引（RAG_CHUNKS_EMBEDDING_HNSW_IDX）を作れませんでした。" +
      "ほかの表・索引と migration は適用済みです。既定の検索の実行方式（Oracle Hybrid Vector Index）は HNSW 索引を使わないため、この状態でも検索できます。";
    await mockSettings(page, {
      initialStatus: "partial",
      statusExtra: {
        applied_versions: ["20260703_002_feedback_details"],
        existing_object_count: 96,
        existing_table_count: 28,
        missing_objects: [{ name: "RAG_CHUNKS_EMBEDDING_HNSW_IDX", object_type: "INDEX" }],
        operation_state: {
          status: "failed",
          operation_kind: null,
          lease_expires_at: null,
          last_error_code: "ORA-51995",
          last_error_detail: detail,
          schema_epoch: 3,
          updated_at: "2026-07-23T00:00:00+09:00",
        },
      },
    });
    await page.goto("/settings/system-tables");
    await expect
      .poll(() => page.evaluate(() => document.documentElement.classList.contains("dark")))
      .toBe(theme === "dark");
    const card = page.locator("#system-tables");
    await expect(card.getByText("一部不足", { exact: true }).first()).toBeVisible();
    const failure = card.getByTestId("system-tables-previous-failure");
    await expect(failure).toContainText(detail);
    await expect(failure).toContainText("エラーコード: ORA-51995");
    await expect(failure).not.toContainText("状態を再取得し、「作成・更新」で再試行してください。");

    const contrast = await minimumTextContrast(page, "#system-tables [data-testid='system-tables-notice']");
    expect(contrast.count).toBeGreaterThan(2);
    expect(contrast.minimum.ratio, contrast.minimum.text).toBeGreaterThanOrEqual(4.5);
    const pageOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(pageOverflow).toBeLessThanOrEqual(1);

    const width = testInfo.project.name === "mobile" ? 375 : 1280;
    await card.getByTestId("system-tables-notice").screenshot({
      path: screenshotDir
        ? `${screenshotDir}/system-tables-vector-memory-${theme}-${width}.png`
        : testInfo.outputPath(`vector-memory-${theme}-${width}.png`),
      animations: "disabled",
    });
  });
}

// ---- 後台の作成・更新と止まった操作・vector memory の見積もり（#5278） ------------------------

function runningState(kind: "initialize" | "recreate", startedMsAgo: number) {
  return {
    status: "running",
    operation_kind: kind,
    lease_expires_at: new Date(Date.now() + 900_000).toISOString(),
    started_at: new Date(Date.now() - startedMsAgo).toISOString(),
    last_error_code: null,
    schema_epoch: 3,
    updated_at: new Date(Date.now() - startedMsAgo).toISOString(),
  };
}

for (const theme of ["light", "dark"] as const) {
  test(`外で始まった作成・更新も「作成・更新」を回し、ボタンの行の直下に実行中と経過を出し、終われば戻す（#5278・${theme}）`, { tag: "@responsive" }, async ({
    page,
  }, testInfo) => {
    await useTheme(page, theme);
    await mockSettings(page, { initialStatus: "outdated" });
    let finished = false;
    await page.route("**/api/settings/database/system-tables", async (route) => {
      const base = systemTables(finished ? "ready" : "outdated");
      await route.fulfill({
        json: {
          data: finished
            ? { ...base, operation_state: { ...base.operation_state, schema_epoch: 4 } }
            : { ...base, operation_state: runningState("initialize", 10_000) },
          error_messages: [],
          warning_messages: [],
        },
      });
    });
    await page.goto("/settings/system-tables");
    const card = page.locator("#system-tables");
    const initialize = card.getByRole("button", { name: "作成・更新", exact: true });
    // CLI・配備・別のタブの操作でも、画面で押した操作と同じに Spinner（loading・押せない）にする。
    await expect(initialize).toHaveAttribute("aria-busy", "true");
    await expect(initialize).toHaveAttribute("aria-disabled", "true");
    await expect(initialize).not.toHaveAttribute("disabled", /.*/);
    await expect(initialize).toHaveText("作成・更新");
    // ボタンの行の直下の灰色の枠に、左に「作成・更新を実行中」、右に経過時間（mm:ss。backend の開始時刻から数える）。
    const progress = card.getByTestId("system-tables-operation-progress");
    await expect(progress).toHaveAttribute("data-processing-placement", "action");
    await expect(progress).toHaveAttribute("data-processing-surface", "framed");
    await expect(progress.locator("[data-processing-label]")).toHaveText("作成・更新を実行中");
    await expect(card.getByTestId("system-tables-operation-progress-timer")).toHaveText(/^経過時間00:1\d$/);
    await expect(progress).not.toContainText("開始");
    const rowBox = await initialize.locator("xpath=..").boundingBox();
    const progressBox = await progress.boundingBox();
    expect(rowBox && progressBox && progressBox.y).toBeGreaterThanOrEqual((rowBox?.y ?? 0) + (rowBox?.height ?? 0));
    if (testInfo.project.name !== "mobile") {
      // desktop は処理の名前と経過時間を 1 行に並べる。
      const labelBox = await progress.locator("[data-processing-label]").boundingBox();
      const timerBox = await card.getByTestId("system-tables-operation-progress-timer").boundingBox();
      expect(Math.abs((labelBox?.y ?? 0) + (labelBox?.height ?? 0) / 2 - ((timerBox?.y ?? 0) + (timerBox?.height ?? 0) / 2))).toBeLessThanOrEqual(4);
    }
    await expect(card.getByText("操作中", { exact: true })).toBeVisible();
    // 回るのは「作成・更新」の 1 つだけ。
    await expect(card.locator("svg.animate-spin:visible")).toHaveCount(1);
    const pageOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(pageOverflow).toBeLessThanOrEqual(1);
    const width = testInfo.project.name === "mobile" ? 375 : 1280;
    // 操作の行（「作成・更新」）と直下の実行中の表示を合わせて撮る。
    // 画面の中に入れてから viewport の座標で撮る（boundingBox は viewport の座標）。
    await progress.scrollIntoViewIfNeeded();
    const shotRow = await initialize.locator("xpath=..").boundingBox();
    const shotProgress = await progress.boundingBox();
    const top = shotRow?.y ?? 0;
    await page.screenshot({
      path: screenshotDir
        ? `${screenshotDir}/system-tables-running-${theme}-${width}.png`
        : testInfo.outputPath(`running-${theme}-${width}.png`),
      clip: {
        x: Math.min(shotRow?.x ?? 0, shotProgress?.x ?? 0),
        y: top,
        width: Math.max(shotRow?.width ?? 0, shotProgress?.width ?? 0),
        height: (shotProgress?.y ?? 0) + (shotProgress?.height ?? 0) - top,
      },
      animations: "disabled",
    });

    // フォーカスはボタンに置いたまま、状態の polling（最初の 1 分は 4 秒ごと）で終わりを見る。
    await initialize.focus();
    finished = true;
    await expect(initialize).not.toHaveAttribute("aria-busy", "true", { timeout: 10_000 });
    await expect(initialize).toBeFocused();
    await expect(progress).toHaveCount(0);
    await expect(card.getByText("初期化済み", { exact: true })).toBeVisible();
    await expect(page.getByText("システムテーブルを更新しました。")).toBeVisible();
  });
}

test("押した「作成・更新」は 202 の後も操作中は回り続け、フォーカスを保つ（#5278）", async ({ page }) => {
  await mockSettings(page, { initialStatus: "outdated" });
  let started = false;
  await page.route("**/api/settings/database/system-tables", async (route) => {
    const base = systemTables("outdated");
    await route.fulfill({
      json: {
        data: started ? { ...base, operation_state: runningState("initialize", 1_000) } : base,
        error_messages: [],
        warning_messages: [],
      },
    });
  });
  const posts: Array<Record<string, unknown>> = [];
  await page.route("**/api/settings/database/system-tables/initialize", async (route) => {
    posts.push(JSON.parse(route.request().postData() ?? "{}"));
    started = true;
    const base = systemTables("outdated");
    await route.fulfill({
      status: 202,
      json: { data: { ...base, operation_state: runningState("initialize", 0) }, error_messages: [], warning_messages: [] },
    });
  });
  await page.goto("/settings/system-tables");
  const card = page.locator("#system-tables");
  const initialize = card.getByRole("button", { name: "作成・更新", exact: true });
  await initialize.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => posts.length).toBe(1);
  await expect(initialize).toHaveAttribute("aria-busy", "true");
  await expect(initialize).toBeFocused();
  await expect(card.getByTestId("system-tables-operation-progress").locator("[data-processing-label]")).toHaveText("作成・更新を実行中");
  // loading の間の Enter は二重に送らない。
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  expect(posts).toHaveLength(1);
  // timeout の失敗を出さない。
  await expect(card.getByTestId("system-tables-operation-error")).toHaveCount(0);
});

for (const theme of ["light", "dark"] as const) {
  test(`lease の期限を過ぎた操作は回さず「止まった可能性があります」と出し、再実行できる（#5278・${theme}）`, { tag: "@responsive" }, async ({
    page,
  }, testInfo) => {
    await useTheme(page, theme);
    const mock = await mockSettings(page, {
      initialStatus: "partial",
      statusExtra: {
        operation_state: {
          ...runningState("initialize", 20 * 60_000),
          status: "stale",
          lease_expires_at: new Date(Date.now() - 5 * 60_000).toISOString(),
        },
      },
    });
    await page.goto("/settings/system-tables");
    const card = page.locator("#system-tables");
    await expect(card.getByText("停止の可能性", { exact: true })).toBeVisible();
    const stale = card.getByTestId("system-tables-stale-operation");
    await expect(stale).toContainText("前回の操作が止まった可能性があります");
    await expect(stale).toContainText("サーバーで処理が動いていないことを確かめてから");
    const initialize = card.getByRole("button", { name: "作成・更新", exact: true });
    await expect(initialize).not.toHaveAttribute("aria-busy", "true");
    await expect(initialize).toBeEnabled();
    await expect(card.locator("svg.animate-spin:visible")).toHaveCount(0);
    const contrast = await minimumTextContrast(page, "#system-tables [data-testid='system-tables-notice']");
    expect(contrast.minimum.ratio, contrast.minimum.text).toBeGreaterThanOrEqual(4.5);
    const width = testInfo.project.name === "mobile" ? 375 : 1280;
    await card.getByTestId("system-tables-notice").screenshot({
      path: screenshotDir
        ? `${screenshotDir}/system-tables-stale-${theme}-${width}.png`
        : testInfo.outputPath(`stale-${theme}-${width}.png`),
      animations: "disabled",
    });
    await initialize.click();
    await expect.poll(() => mock.initializeCalls()).toBe(1);
    await expect(card.getByText("初期化済み", { exact: true })).toBeVisible();
  });

  test(`HNSW 索引ごとに vector memory の見込みの必要量・今の空き・使用中を上段のカードに出す（#5278・#5473・${theme}）`, { tag: "@responsive" }, async ({
    page,
  }, testInfo) => {
    await useTheme(page, theme);
    await mockSettings(page, {
      initialStatus: "partial",
      statusExtra: {
        missing_objects: [{ name: "RAG_CHUNKS_EMBEDDING_HNSW_IDX", object_type: "INDEX" }],
        vector_memory: {
          available: true,
          error_code: null,
          pool_allocated_bytes: 128 * 1048576,
          pool_used_bytes: 96 * 1048576,
          pool_free_bytes: 32 * 1048576,
          indexes: [
            {
              name: "RAG_CHUNKS_EMBEDDING_HNSW_IDX",
              table_name: "RAG_CHUNK_EMBEDDINGS",
              column_name: "EMBEDDING",
              loaded: false,
              estimated_bytes: 57.1 * 1048576,
              used_bytes: null,
              error_code: null,
            },
          ],
        },
      },
    });
    await page.goto("/settings/system-tables");
    // 上段の数値のカードの行に、索引名と 3 つの値のカードとして並ぶ（見出し・説明・警告は無い。#5473）。
    const section = page.getByTestId("system-tables-vector-memory");
    await expect(section).toHaveText(
      "RAG_CHUNKS_EMBEDDING_HNSW_IDX" + "57.1 MB / 32.0 MB / —" + "見込みの必要量 / 今の空き / 使用中" + "今の空きは目安です（Vector Pool は自動で増減）。"
    );
    // 目安の注記は desktop で 1 行に収め、375px は切らずに折り返す（#5501）。
    const note = section.getByText("今の空きは目安です（Vector Pool は自動で増減）。", { exact: true });
    const noteLines = await note.evaluate((element) => {
      const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
      return Math.round(element.getBoundingClientRect().height / lineHeight);
    });
    if (testInfo.project.name === "mobile") {
      expect(noteLines).toBeGreaterThanOrEqual(1);
    } else {
      expect(noteLines).toBe(1);
    }
    await expect(note).not.toHaveCSS("text-overflow", "ellipsis");
    const contrast = await minimumTextContrast(page, "[data-testid='system-tables-vector-memory']");
    expect(contrast.minimum.ratio, contrast.minimum.text).toBeGreaterThanOrEqual(4.5);
    const pageOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(pageOverflow).toBeLessThanOrEqual(1);
    const width = testInfo.project.name === "mobile" ? 375 : 1280;
    // 上段のカードの行ごと撮り、ほかのカードとそろっていることを見る。
    await section.locator("xpath=..").screenshot({
      path: screenshotDir
        ? `${screenshotDir}/system-tables-vector-memory-estimate-${theme}-${width}.png`
        : testInfo.outputPath(`vector-memory-estimate-${theme}-${width}.png`),
      animations: "disabled",
    });
  });
}

test("「作成・更新」を押した後の操作中も、vector memory のカードを出したままにする（#5501）", { tag: "@responsive" }, async ({
  page,
}) => {
  const vectorMemory = {
    available: true,
    error_code: null,
    pool_allocated_bytes: 128 * 1048576,
    pool_used_bytes: 96 * 1048576,
    pool_free_bytes: 32 * 1048576,
    indexes: [
      {
        name: "RAG_CHUNKS_EMBEDDING_HNSW_IDX",
        table_name: "RAG_CHUNK_EMBEDDINGS",
        column_name: "EMBEDDING",
        loaded: true,
        estimated_bytes: 57.1 * 1048576,
        used_bytes: 48 * 1048576,
        error_code: null,
      },
    ],
  };
  await mockSettings(page, { initialStatus: "outdated" });
  let started = false;
  let finished = false;
  await page.route("**/api/settings/database/system-tables", async (route) => {
    const base = { ...systemTables(finished ? "ready" : "outdated"), vector_memory: vectorMemory };
    await route.fulfill({
      json: {
        data: finished
          ? { ...base, operation_state: { ...base.operation_state, schema_epoch: 4 } }
          : started
            ? { ...base, operation_state: runningState("initialize", 1_000) }
            : base,
        error_messages: [],
        warning_messages: [],
      },
    });
  });
  // 操作を始めた応答（202）も、状態の取得と同じく保持している見積もりを含む。
  await page.route("**/api/settings/database/system-tables/initialize", async (route) => {
    started = true;
    const base = systemTables("outdated");
    await route.fulfill({
      status: 202,
      json: {
        data: { ...base, operation_state: runningState("initialize", 0), vector_memory: vectorMemory },
        error_messages: [],
        warning_messages: [],
      },
    });
  });
  await page.goto("/settings/system-tables");
  const card = page.locator("#system-tables");
  const section = page.getByTestId("system-tables-vector-memory");
  const values = "57.1 MB / 32.0 MB / 48.0 MB";
  await expect(section).toContainText(values);

  const initialize = card.getByRole("button", { name: "作成・更新", exact: true });
  await initialize.click();
  await expect(card.getByTestId("system-tables-operation-progress").locator("[data-processing-label]")).toHaveText("作成・更新を実行中");
  // 応答で状態を置き換えた直後も、polling の間も、カードは消えない。
  await expect(section).toContainText(values);
  await page.waitForTimeout(500);
  await expect(section).toContainText(values);

  finished = true;
  await expect(initialize).not.toHaveAttribute("aria-busy", "true", { timeout: 10_000 });
  await expect(section).toContainText(values);
  const pageOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(pageOverflow).toBeLessThanOrEqual(1);
});

test("vector memory を取得できない環境では取れない値を「—」にする（#5278・#5473）", async ({ page }) => {
  await mockSettings(page, {
    initialStatus: "ready",
    statusExtra: {
      vector_memory: {
        available: false,
        error_code: "ORA-00942",
        indexes: [
          {
            name: "RAG_CHUNKS_EMBEDDING_HNSW_IDX",
            table_name: "RAG_CHUNK_EMBEDDINGS",
            column_name: "EMBEDDING",
            loaded: null,
            estimated_bytes: null,
            used_bytes: null,
            error_code: "ORA-06550",
          },
        ],
      },
    },
  });
  await page.goto("/settings/system-tables");
  const section = page.getByTestId("system-tables-vector-memory");
  await expect(section).toContainText("— / — / —");
});

// #6299: 上段のカード・一覧の識別子（migration の名前・索引名・オブジェクト名）は、語の途中で折らない（合成の長い名前）。
test("システムテーブルの識別子は区切りの位置でだけ折る（#6299）", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const mobile = testInfo.project.name === "mobile";
  if (!mobile) await page.setViewportSize({ width: 1440, height: 900 });
  const migration = "20261101_014_synthetic_long_migration_name_for_wrap_check";
  await mockSettings(page, {
    initialStatus: "outdated",
    statusExtra: {
      schema_head: migration,
      applied_versions: ["20261101_013_synthetic_previous_migration"],
      pending_versions: [migration],
      vector_memory: {
        available: true,
        error_code: null,
        pool_allocated_bytes: 128 * 1048576,
        pool_used_bytes: 96 * 1048576,
        pool_free_bytes: 32 * 1048576,
        indexes: [
          {
            name: "RAG_SYNTHETIC_CHUNK_EMBEDDINGS_FOR_WRAP_CHECK_HNSW_IDX",
            table_name: "RAG_CHUNK_EMBEDDINGS",
            column_name: "EMBEDDING",
            loaded: false,
            estimated_bytes: 57.1 * 1048576,
            used_bytes: null,
            error_code: null,
          },
        ],
      },
    },
  });
  await page.goto("/settings/system-tables");
  const card = page.locator("#system-tables");
  await expect(card.getByText(migration, { exact: true }).first()).toBeVisible();
  await card.getByText(/管理オブジェクトの詳細を表示/).click();
  await expect(card.getByRole("table")).toBeVisible();
  const screenshotDir = process.env.IDENTIFIER_SCREENSHOT_DIR;
  if (screenshotDir) {
    await page.screenshot({
      path: `${screenshotDir}/rag-system-tables-${mobile ? "mobile-375" : "desktop"}.png`,
      animations: "disabled",
    });
  }
  expect(await countIdentifiers(page, "#system-tables")).toBeGreaterThanOrEqual(4);
  expect(await findIdentifierWrapViolations(page, "#system-tables")).toEqual([]);
  const pageOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(pageOverflow).toBeLessThanOrEqual(1);
});
