import { fulfillDocumentInspection } from "./document-inspection-mocks";
import { expect, type Page, type Route, test } from "./fixtures/test";
import { documentKnowledgeBases, mockDatabaseReady, mockLocalAuth } from "./_helpers";

// 見出しの階層の推定の結果を、章節ナビゲーションの上に 1 行で出す（#6276）。
// 文と状態の対応は単体テスト（src/lib/heading-level-inference.test.ts）が全部を確かめ、ここは画面の置き場所と色を確かめる。

const ok = (data: unknown) => ({
  json: { data, error_messages: [], warning_messages: [] },
});

const DOC_ID = "doc-heading-level-inference";

function documentDetail(headingLevelInference: Record<string, unknown> | null) {
  return {
    id: DOC_ID,
    file_name: "synthetic.pdf",
    status: "INDEXED",
    category_name: null,
    content_type: "application/pdf",
    file_size_bytes: 64,
    content_sha256: "b".repeat(64),
    duplicate_of_document_id: null,
    uploaded_at: "2026-06-18T00:00:00Z",
    indexed_at: null,
    object_storage_path: "local://synthetic.pdf",
    error_message: null,
    extraction: {
      raw_text: "合成の本文",
      document_type: "文書",
      confidence: 0.98,
      warnings: [],
      pages: [{ page_number: 1, width: 612, height: 792, element_ids: ["el-0"] }],
      elements: [
        {
          kind: "text",
          text: "合成の本文",
          order: 0,
          element_id: "el-0",
          content_kind: "text",
          source_parser: "docling",
          page_number: 1,
          bbox: [0, 0, 100, 40],
          section_path: [],
          confidence: 0.98,
          metadata: {},
        },
      ],
      tables: [],
      parser_artifacts: {
        parser_backend: "docling",
        ...(headingLevelInference ? { heading_level_inference: headingLevelInference } : {}),
      },
    },
    knowledge_bases: [],
    source_profile: null,
  };
}

function recipeView() {
  return {
    recipe_id: "recipe-1",
    document_id: DOC_ID,
    slot_no: 1 as const,
    status: "INDEXED",
    failed_phase: null,
    processing_config: {},
    effective_processing_config: {},
    preprocess_artifact: null,
    active_extraction_recipe_id: "er-current",
    active_chunk_set_id: null,
    chunk_count: 0,
    vector_count: 0,
    config_revision: 1,
    materialized_revision: null,
    searchable: false,
    needs_reprocessing: false,
    error_message: null,
    steps: [],
    created_at: "2026-06-18T00:00:00Z",
    updated_at: "2026-06-18T00:00:05Z",
    started_at: null,
    finished_at: null,
  };
}

function sectionsData() {
  const section = (id: string, title: string, level: number, page: number) => ({
    id,
    title,
    level,
    page_start: page,
    page_end: page,
    origin: "extraction",
    source_section_id: id,
    edited: false,
  });
  return {
    document_id: DOC_ID,
    source: "extraction",
    sections: [
      section("nav-1", "合成の章 A", 1, 1),
      section("nav-2", "合成の節 A-1", 2, 1),
      section("nav-3", "合成の章 B", 1, 1),
    ],
    extraction_section_count: 3,
    page_count: 1,
    revision: 1,
    updated_at: "2026-06-18T00:00:00Z",
    base_changed: false,
    base_outline_changed: false,
  };
}

async function mockDocument(page: Page, headingLevelInference: Record<string, unknown> | null) {
  await mockDatabaseReady(page);
  await mockLocalAuth(page);
  await page.route("**/api/knowledge-bases**", (route) =>
    route.fulfill(ok({ items: [], total: 0, limit: 100, offset: 0, has_next: false })),
  );
  const detail = documentDetail(headingLevelInference);
  await page.route(`**/api/documents/${DOC_ID}**`, async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/sections/revisions")) {
      return route.fulfill(ok({ revisions: [], current_revision_no: null, max_revisions: 20 }));
    }
    if (path.endsWith("/sections")) return route.fulfill(ok(sectionsData()));
    if (path.endsWith("/recipes")) return route.fulfill(ok([recipeView()]));
    if (path.endsWith("/ingestion-jobs") || path.endsWith("/ingestion-segments")) {
      return route.fulfill(ok([]));
    }
    if (path.endsWith("/knowledge-bases")) return route.fulfill(ok(documentKnowledgeBases([])));
    if (path.endsWith("/chunk-sets") || path.endsWith("/chunks")) {
      return route.fulfill(ok([]));
    }
    if (path.endsWith(`/documents/${DOC_ID}`)) return route.fulfill(ok(detail));
    if (path.endsWith("/extraction-view")) return fulfillDocumentInspection(route, ok(detail.extraction));
    return route.fulfill({ status: 404, json: { data: null, error_messages: ["not found"], warning_messages: [] } });
  });
}

async function openNavigation(page: Page) {
  await page.goto(`/documents/${DOC_ID}`);
  await expect(page.getByRole("tab", { name: "章節", exact: true })).toHaveAttribute("aria-selected", "true");
  const panel = page.locator("#inspector-panel-navigation");
  await expect(panel.getByTestId("extraction-navigation")).toContainText("合成の章 A");
  return panel;
}

test.describe("見出しの階層の推定の結果", { tag: "@responsive" }, () => {
  test("AI で推定した文書は、章節ナビゲーションの上に見出しの数を添えて出す", async ({ page }) => {
    await mockDocument(page, { status: "applied", reason: "planned", headings: 12, unresolved_headings: 9 });
    const panel = await openNavigation(page);

    const note = panel.getByTestId("heading-level-inference");
    await expect(note).toHaveText("見出しの階層: AI で推定（見出し 12 件）");
    await expect(note).toHaveAttribute("data-tone", "neutral");
    await expect(note.locator("svg")).toHaveCount(0);
    // 章節ナビゲーションの上に置く。
    const noteBox = await note.boundingBox();
    const navigationBox = await panel.getByTestId("extraction-navigation").boundingBox();
    expect(noteBox && navigationBox && noteBox.y + noteBox.height <= navigationBox.y).toBeTruthy();
  });

  test("番号から判定した文書は、理由の文を出す", async ({ page }) => {
    await mockDocument(page, { status: "skipped", reason: "numbering_resolves", headings: 20, unresolved_headings: 3 });
    const panel = await openNavigation(page);

    await expect(panel.getByTestId("heading-level-inference")).toHaveText("見出しの階層: 番号から判定");
  });

  test("推定に失敗した文書は、警告の色とアイコンで出す", async ({ page }) => {
    await mockDocument(page, { status: "invalid_response", reason: "planned", headings: 12, unresolved_headings: 9 });
    const panel = await openNavigation(page);

    const note = panel.getByTestId("heading-level-inference");
    await expect(note).toHaveText("見出しの階層: AI の推定に失敗したため、解析の結果のまま");
    await expect(note).toHaveAttribute("data-tone", "warning");
    await expect(note).toHaveClass(/text-warning-fg/);
    await expect(note.locator("svg")).toHaveCount(1);
  });

  test("記録の無い文書（機能がオフ・以前の取込）では何も出さない", async ({ page }) => {
    await mockDocument(page, null);
    const panel = await openNavigation(page);

    await expect(panel.getByTestId("heading-level-inference")).toHaveCount(0);
  });
});
