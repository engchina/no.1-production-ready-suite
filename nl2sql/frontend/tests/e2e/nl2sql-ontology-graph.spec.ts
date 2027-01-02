import { stabilizeGraph, visualOptions, visualViewport, waitForGraphViewport } from "../../../../platform/packages/ui/e2e/visual-cases";
import { expectLocalUiFonts } from "./_helpers/local-fonts";
import { expect, test, type Locator, type Page, type Route } from "./_helpers/test";
import { mockDatabaseGateReady } from "./_helpers/database-gate";
import { clickOntologyEdge, expectLegacyOntologyControls, ontologyViewTab, ontologyViewTabs } from "./_helpers/ontology-controls";
import { chooseSelectFieldOption } from "./_helpers/select-field";

test.beforeEach(async ({ page }) => mockDatabaseGateReady(page));

async function fulfillJson(route: Route, data: unknown) {
  await route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ data }),
  });
}

const profile = {
  id: "default",
  name: "既定プロファイル",
  category: "既定",
  description: "",
  allowed_tables: ["ORDERS"],
  allowed_views: [],
  glossary: {},
  sql_rules: [],
  default_row_limit: 100,
  safety_policy: "select_only",
  few_shot_examples: [],
  select_ai_config: null,
  archived: false,
};

const nodes = [
  {
    id: "e1",
    kind: "business_entity",
    business_name_ja: "顧客",
    technical_name: "APP.CUSTOMERS",
    review_status: "approved",
    validation_status: "passed",
    aliases: ["得意先"],
  },
  {
    id: "e2",
    kind: "business_entity",
    business_name_ja: "注文",
    technical_name: "APP.ORDERS",
    review_status: "approved",
  },
  {
    id: "m1",
    kind: "metric",
    business_name_ja: "売上合計",
    technical_name: "SUM(AMOUNT)",
    review_status: "approved",
  },
  {
    id: "c1",
    kind: "column",
    business_name_ja: "顧客ID",
    technical_name: "APP.CUSTOMERS.ID",
    review_status: "approved",
  },
  {
    id: "c2",
    kind: "column",
    business_name_ja: "注文金額",
    technical_name: "APP.ORDERS.AMOUNT",
    review_status: "approved",
  },
];
const edges = [
  {
    id: "r1",
    kind: "business_relationship",
    source_node_id: "e1",
    target_node_id: "e2",
    relationship_name_ja: "注文する",
    cardinality: "one_to_many",
    review_status: "approved",
  },
  {
    id: "r4",
    kind: "maps_to",
    source_node_id: "m1",
    target_node_id: "e2",
    relationship_name_ja: "集計対象",
    review_status: "approved",
  },
  {
    id: "r5",
    kind: "maps_to",
    source_node_id: "c1",
    target_node_id: "e1",
    relationship_name_ja: "列",
    review_status: "approved",
  },
  {
    id: "r6",
    kind: "maps_to",
    source_node_id: "c2",
    target_node_id: "e2",
    relationship_name_ja: "列",
    review_status: "approved",
  },
];

const employeeOntologyGraph = {
  nodes: [
    {
      id: "employee-business",
      kind: "business_entity",
      business_name_ja: "従業員",
      technical_name: "ADMIN.EMPLOYEE",
      review_status: "approved",
      validation_status: "passed",
      aliases: ["社員"],
      physical_mappings: [
        {
          object_ref: {
            node_id: "employee-table",
            owner: "ADMIN",
            object_name: "EMPLOYEE",
            object_type: "table",
          },
        },
      ],
    },
    {
      id: "employee-table",
      kind: "table",
      business_name_ja: "従業員情報",
      technical_name: "ADMIN.EMPLOYEE",
      review_status: "approved",
      validation_status: "passed",
      physical_mappings: [
        {
          object_ref: {
            node_id: "employee-table",
            owner: "ADMIN",
            object_name: "EMPLOYEE",
            object_type: "table",
          },
        },
      ],
    },
  ],
  edges: [
    {
      id: "employee-maps-to",
      kind: "maps_to",
      source_node_id: "employee-business",
      target_node_id: "employee-table",
      relationship_name_ja: "物理マッピング",
      review_status: "approved",
      validation_status: "passed",
    },
  ],
};

const erDetailOntologyGraph = {
  nodes: [
    {
      id: "employee-business",
      kind: "business_entity",
      business_name_ja: "従業員",
      technical_name: "ADMIN.EMPLOYEE",
      review_status: "approved",
      validation_status: "passed",
      physical_mappings: [
        {
          object_ref: {
            node_id: "employee-table",
            owner: "ADMIN",
            object_name: "EMPLOYEE",
            object_type: "table",
          },
        },
      ],
    },
    {
      id: "employee-table",
      kind: "table",
      business_name_ja: "従業員情報",
      technical_name: "ADMIN.EMPLOYEE",
      review_status: "approved",
      validation_status: "passed",
      metadata: {
        owner: "ADMIN",
        object_name: "EMPLOYEE",
        object_type: "TABLE",
      },
    },
    {
      id: "department-table",
      kind: "table",
      business_name_ja: "部署情報",
      technical_name: "ADMIN.DEPARTMENT",
      review_status: "approved",
      validation_status: "passed",
      metadata: {
        owner: "ADMIN",
        object_name: "DEPARTMENT",
        object_type: "TABLE",
      },
    },
    {
      id: "employee-id",
      kind: "column",
      business_name_ja: "従業員ID",
      technical_name: "ADMIN.EMPLOYEE.EMPLOYEE_ID",
      review_status: "approved",
      metadata: {
        owner: "ADMIN",
        object_name: "EMPLOYEE",
        column_name: "EMPLOYEE_ID",
        data_type: "NUMBER",
        ordinal: 1,
        primary_key: true,
      },
    },
    {
      id: "employee-department-id",
      kind: "column",
      business_name_ja: "所属部署ID",
      technical_name: "ADMIN.EMPLOYEE.DEPARTMENT_ID",
      review_status: "approved",
      metadata: {
        owner: "ADMIN",
        object_name: "EMPLOYEE",
        column_name: "DEPARTMENT_ID",
        data_type: "NUMBER",
        ordinal: 2,
      },
    },
    {
      id: "employee-name",
      kind: "column",
      business_name_ja: "従業員氏名",
      technical_name: "ADMIN.EMPLOYEE.EMPLOYEE_NAME",
      description_ja: "従業員の氏名。",
      review_status: "approved",
      metadata: {
        owner: "ADMIN",
        object_name: "EMPLOYEE",
        column_name: "EMPLOYEE_NAME",
        data_type: "VARCHAR2",
        ordinal: 3,
      },
    },
    {
      id: "employee-hire-date",
      kind: "column",
      business_name_ja: "入社日",
      technical_name: "ADMIN.EMPLOYEE.HIRE_DATE",
      review_status: "approved",
      metadata: {
        owner: "ADMIN",
        object_name: "EMPLOYEE",
        column_name: "HIRE_DATE",
        data_type: "DATE",
        ordinal: 4,
      },
    },
    {
      id: "department-id",
      kind: "column",
      business_name_ja: "部署ID",
      technical_name: "ADMIN.DEPARTMENT.DEPARTMENT_ID",
      review_status: "approved",
      metadata: {
        owner: "ADMIN",
        object_name: "DEPARTMENT",
        column_name: "DEPARTMENT_ID",
        data_type: "NUMBER",
        ordinal: 1,
        primary_key: true,
      },
    },
  ],
  edges: [
    {
      id: "employee-maps-to",
      kind: "maps_to",
      source_node_id: "employee-business",
      target_node_id: "employee-table",
      relationship_name_ja: "物理マッピング",
      review_status: "approved",
      validation_status: "passed",
    },
    {
      id: "employee-department-fk",
      kind: "foreign_key",
      source_node_id: "employee-table",
      target_node_id: "department-table",
      relationship_name_ja: "所属部署を参照",
      cardinality: "many_to_one",
      review_status: "approved",
      validation_status: "passed",
      join_conditions: [
        {
          left: {
            owner: "ADMIN",
            object_name: "EMPLOYEE",
            column_name: "DEPARTMENT_ID",
          },
          right: {
            owner: "ADMIN",
            object_name: "DEPARTMENT",
            column_name: "DEPARTMENT_ID",
          },
          operator: "=",
          ordinal: 1,
        },
      ],
    },
  ],
};

const relationshipRows = Array.from({ length: 30 }, (_, index) => {
  const source = edges[index % edges.length];
  return {
    ...source,
    id: `relationship-row-${index + 1}`,
    relationship_name_ja: `${source.relationship_name_ja} ${index + 1}`,
  };
});

const nodePickerOverflowGraph = {
  nodes: Array.from({ length: 14 }, (_, index) => ({
    id: `picker-node-${index + 1}`,
    kind: index % 3 === 0 ? "business_entity" : index % 3 === 1 ? "business_term" : "metric",
    // 1 件目は 1 行に収まらない名前（折り返した行が切れないことを確かめる。#5962）。
    business_name_ja: index === 0 ? "選択候補 1（1 行に収まらずに折り返す、合成の長い名前。全て架空のデータ）" : `選択候補 ${index + 1}`,
    technical_name: `ADMIN.PICKER_NODE_${index + 1}`,
    review_status: "approved",
  })),
  edges: [],
};

async function openInspector(page: Page) {
  // 何も選んでいない間は閉じている（#7143）。広い幅は「詳細」、狭い幅は「詳細・関係を表示」で開く。
  const inspector = page.getByTestId("ontology-playground-inspector");
  if (!await inspector.isVisible()) {
    await ((page.viewportSize()?.width ?? 0) < 1280 ? page.getByTestId("ontology-open-inspector")
      : page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" }).getByRole("button", { name: "詳細", exact: true })).click();
  }
  return inspector;
}

async function closeInspector(page: Page) {
  if ((page.viewportSize()?.width ?? 0) < 1280) {
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("ontology-playground-inspector")).toBeHidden();
  }
}

async function expectNoHorizontalScroll(page: Page) {
  const size = await page.evaluate(() => ({
    width: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(size.scrollWidth).toBeLessThanOrEqual(size.width + 1);
}

/**
 * 表のカードで描く表示（React Flow）を開く。概念図の「全体」は Cytoscape の探索の画布になったので（#5922）、
 * カード・線・ドラッグを確かめる検査は、質問を入れていない接地の表示（グラフの全体をカードで描く）で見る。
 */
async function openCardGraph(page: Page, playground: Locator) {
  await openGraphIfCollapsed(page, playground);
  const grounding = ontologyViewTab(playground, "接地パス");
  if ((await grounding.getAttribute("aria-selected")) !== "true") await grounding.click();
}

async function openGraphIfCollapsed(page: Page, playground: Locator) {
  await expect(playground.getByTestId("ontology-playground-question")).toBeVisible();
  const viewportWidth = page.viewportSize()?.width ?? 0;
  if (viewportWidth >= 1280) return;
  const toggle = playground.getByRole("button", { name: "グラフを表示" });
  if (await toggle.isVisible()) {
    await toggle.click();
  }
}

async function expectQuestionActionLayoutWithClear(page: Page, playground: Locator) {
  const input = playground.getByTestId("ontology-playground-question");
  const runButton = playground.getByTestId("ontology-playground-run");
  const clearButton = playground.getByTestId("ontology-playground-clear");
  await expect(clearButton).toHaveText("質問・確認結果をクリア");
  await expect(clearButton).toHaveAccessibleName("質問・確認結果をクリア");
  const [inputBox, runBox, clearBox] = await Promise.all([
    input.boundingBox(),
    runButton.boundingBox(),
    clearButton.boundingBox(),
  ]);
  expect(inputBox).not.toBeNull();
  expect(runBox).not.toBeNull();
  expect(clearBox).not.toBeNull();
  // 質問は3行の本文欄。操作ボタンは lg を維持して欄の下端にそろえる。
  const coarse = await page.evaluate(() => window.matchMedia("(pointer: coarse)").matches);
  await expect(input).toHaveAttribute("rows", "3");
  expect(inputBox!.height).toBeGreaterThan(runBox!.height);
  for (const box of [runBox, clearBox]) {
    expect(box!.height).toBeGreaterThanOrEqual(coarse ? 43 : 39);
    expect(box!.height).toBeLessThanOrEqual(coarse ? 45 : 41);
  }

  const viewportWidth = page.viewportSize()?.width ?? 0;
  if (viewportWidth >= 640) {
    expect(runBox!.x).toBeGreaterThan(inputBox!.x + inputBox!.width);
    expect(clearBox!.x).toBeGreaterThan(runBox!.x + runBox!.width);
    expect(Math.abs(runBox!.y + runBox!.height - inputBox!.y - inputBox!.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(clearBox!.y + clearBox!.height - inputBox!.y - inputBox!.height)).toBeLessThanOrEqual(1);
    return;
  }

  expect(runBox!.y).toBeGreaterThan(inputBox!.y + inputBox!.height);
  expect(clearBox!.y).toBeGreaterThan(runBox!.y + runBox!.height);
  expect(Math.abs(runBox!.x - inputBox!.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(clearBox!.x - inputBox!.x)).toBeLessThanOrEqual(1);
  expect(runBox!.width).toBeGreaterThanOrEqual(inputBox!.width - 1);
  expect(clearBox!.width).toBeGreaterThanOrEqual(inputBox!.width - 1);
}

function hasVisibleBoxShadow(value: string) {
  if (value === "none") return false;
  return value
    .replace(/rgba\(0, 0, 0, 0\) 0px 0px 0px 0px/g, "")
    .replace(/,\s*/g, "")
    .trim().length > 0;
}

async function expectGraphSearchFieldLayout(page: Page, playground: Locator) {
  const field = playground.getByTestId("ontology-graph-search-field");
  const input = playground.getByTestId("ontology-graph-search");
  const modeControl = ontologyViewTabs(playground);
  const detailsToggleField = playground.getByTestId("ontology-graph-details-toggle-field");

  await expect(field).toBeVisible();
  await expect(input).toBeVisible();

  const [fieldBox, inputBox, modeBox, detailsBox] = await Promise.all([
    field.boundingBox(),
    input.boundingBox(),
    modeControl.boundingBox(),
    detailsToggleField.boundingBox(),
  ]);
  expect(fieldBox).not.toBeNull();
  expect(inputBox).not.toBeNull();
  expect(modeBox).not.toBeNull();
  expect(detailsBox).not.toBeNull();

  const viewportWidth = page.viewportSize()?.width ?? 0;
  // グラフのツールバーは lg（40px）。画面幅ではなく入力方式で、タッチ端末は 44px（#613）。
  const coarse = await page.evaluate(() => window.matchMedia("(pointer: coarse)").matches);
  expect(fieldBox!.height).toBeGreaterThanOrEqual(coarse ? 43 : 39);
  expect(fieldBox!.height).toBeLessThanOrEqual(45);
  // 表示の切り替えは共有の Tabs（高さは部品の --tab-height。#5949）。操作部品の高さ（lg）とは比べない。
  expect(modeBox!.height).toBeLessThanOrEqual(fieldBox!.height + 1);
  expect(Math.abs(fieldBox!.height - detailsBox!.height)).toBeLessThanOrEqual(1);

  const fieldCenterY = fieldBox!.y + fieldBox!.height / 2;
  const inputCenterY = inputBox!.y + inputBox!.height / 2;
  expect(Math.abs(fieldCenterY - inputCenterY)).toBeLessThanOrEqual(1.5);
  // 共通 SearchField は input 自体が枠とアイコン余白を持つ。
  expect(inputBox!.x).toBeGreaterThanOrEqual(fieldBox!.x);
  expect(inputBox!.x + inputBox!.width).toBeLessThanOrEqual(fieldBox!.x + fieldBox!.width + 1);
  expect(Math.abs(inputBox!.height - fieldBox!.height)).toBeLessThanOrEqual(1);
  await expect(input).toHaveCSS("border-top-width", "1px");
  const leadingPadding = await input.evaluate(element => parseFloat(getComputedStyle(element).paddingLeft));
  expect(leadingPadding).toBeGreaterThanOrEqual(28);
  await expect(input).toHaveAttribute("aria-describedby", /.+/);

  const kindFilter = playground.getByRole("combobox", { name: "概念の種類", exact: true });
  await kindFilter.focus();
  await page.keyboard.press("Tab");
  // Tabs は選んだタブだけが Tab の停止位置（roving tabIndex）。次の Tab で検索欄へ進む。
  await expect(ontologyViewTab(playground, "接地パス")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-testid")))
    .toBe("ontology-graph-search");

  // 共通フォーム規約の枠線と内側の影でキーボードフォーカスを示す。
  await expect(input).toBeFocused();
  const focusShadow = await input.evaluate(element => getComputedStyle(element).boxShadow);
  expect(hasVisibleBoxShadow(focusShadow)).toBe(true);
  await expect(input).toHaveCSS("outline-style", "none");

  if (viewportWidth >= 640) {
    const laneBox = await playground.getByTestId("ontology-graph-lane-business").boundingBox();
    expect(laneBox).not.toBeNull();
    const focusedFieldBox = await field.boundingBox();
    expect(focusedFieldBox!.y + focusedFieldBox!.height + 4).toBeLessThanOrEqual(laneBox!.y);
  }
}

type MockApiOptions = {
  revisionVersion?: number;
  ontologyGraph?: {
    nodes: unknown[];
    edges: unknown[];
    display_limits?: { initial: number; expand: number; max: number };
  };
};

async function mockApi(page: Page, options: MockApiOptions = {}) {
  const ontologyGraph = options.ontologyGraph ?? {
    nodes,
    edges: relationshipRows,
  };

  await page.route("**/api/schema/catalog", (route) =>
    fulfillJson(route, { refreshed_at: "2026-07-12T00:00:00Z", tables: [] })
  );
  await page.route("**/api/nl2sql/profiles", (route) => fulfillJson(route, [profile]));
  await page.route("**/api/nl2sql/profiles/search?*", (route) =>
    fulfillJson(route, {
      items: [
        {
          id: "default",
          name: "既定プロファイル",
          category: "既定",
          description: "",
          archived: false,
          allowed_table_count: 1,
          allowed_view_count: 0,
          glossary_count: 0,
          few_shot_count: 0,
          version: 1,
          etag: "e",
          updated_at: "2026-07-12T00:00:00Z",
        },
      ],
      next_cursor: null,
      total: 1,
      change_token: 1,
    })
  );
  await page.route(/\/api\/nl2sql\/profiles\/[^/?]+$/, (route) =>
    fulfillJson(route, profile)
  );
  await page.route("**/api/nl2sql/profiles/*/ontology-view", (route) =>
    fulfillJson(route, {
      materialized: true,
      stale: false,
      profile_ontology_view: {
        id: "v",
        profile_id: "default",
        ontology_revision_id: "rev1",
        etag: "ve",
      },
      ontology_graph: {
        revision: {
          id: "rev1",
          version: options.revisionVersion ?? 1,
          status: "published",
          schema_fingerprint: "fp",
          etag: "re",
        },
        nodes: ontologyGraph.nodes,
        edges: ontologyGraph.edges,
        display_limits: options.ontologyGraph?.display_limits,
      },
    })
  );
  await page.route("**/api/nl2sql/ontology/revisions", (route) =>
    fulfillJson(route, { revisions: [], active_revision_id: "" })
  );
  await page.route("**/api/nl2sql/profiles/*/ontology-proposals", (route) =>
    fulfillJson(route, { proposals: [] })
  );
  await page.route("**/api/nl2sql/profiles/*/semantic-layer", (route) =>
    fulfillJson(route, {
      draft_layer_json: "",
      published_layer_json: "# 公開済みオントロジー",
      draft_revision: null,
      published_revision: { id: "rev1", version: options.revisionVersion ?? 1, status: "published", etag: "re", schema_fingerprint: "fp" },
      draft_etag: "",
      published_at: null,
    })
  );
  await page.route("**/api/nl2sql/profiles/*/ontology-build-jobs**", (route) =>
    fulfillJson(route, { jobs: [] })
  );
  await page.route("**/api/nl2sql/profiles/*/ontology-source-documents**", (route) =>
    fulfillJson(route, { source_documents: [] })
  );
}

/**
 * 初期表示は読める縮尺（GRAPH_READABLE_MIN_ZOOM = 0.8）を下限にする（#5520・#5908）。
 * 収まらない分は左上の端をそろえて動かして見るので、少なくとも 1 つのノードが画布に見えていればよい。
 */
async function expectReadableFit(playground: Locator) {
  const canvas = playground.getByTestId("ontology-graph-canvas");
  await expect.poll(() => canvas.evaluate(element => {
    const transform = (element.querySelector(".react-flow__viewport") as HTMLElement | null)?.style.transform ?? "";
    const zoom = Number(/scale\(([\d.]+)\)/.exec(transform)?.[1] ?? 0);
    const frame = element.getBoundingClientRect();
    const nodes = [...element.querySelectorAll(".react-flow__node")];
    const inside = nodes.filter(item => {
      const rect = item.getBoundingClientRect();
      return rect.right > frame.left && rect.left < frame.right && rect.bottom > frame.top && rect.top < frame.bottom;
    }).length;
    return zoom >= 0.8 - 1e-6 && nodes.length > 0 && inside > 0;
  })).toBe(true);
}

async function expectOverview(playground: Locator) {
  const canvas = playground.getByTestId("ontology-graph-canvas");
  await expect.poll(() => canvas.evaluate(element => {
    const frame = element.querySelector(".react-flow")!.getBoundingClientRect();
    const controls = element.querySelector('[data-testid="ontology-graph-reset-layout"]')!.parentElement!.getBoundingClientRect();
    // 凡例は画布の外（#7691）なので、下の端は小地図か画布の下端。
    const minimap = element.querySelector(".react-flow__minimap")?.getBoundingClientRect();
    const nodes = [...element.querySelectorAll(".react-flow__node")];
    return !!nodes.length && nodes.every(item => {
      const rect = item.getBoundingClientRect();
      return rect.left >= frame.left && rect.right <= frame.right &&
        rect.top >= controls.bottom && rect.bottom <= (minimap?.top ?? frame.bottom);
    });
  })).toBe(true);
}

test("小さい全画面でも明示した全体表示で操作部と小地図の間に収まり、前の表示に戻せる", { tag: "@responsive" }, async ({ page }, testInfo) => {
  // 範囲を合わせる動きを省き、途中の倍率を読まないようにする。
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mockApi(page, { ontologyGraph: erDetailOntologyGraph });
  await page.goto("/ontology-build?profile=default");
  await page.getByTestId("ontology-view-fetch").click();
  const playground = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await openCardGraph(page, playground);
  await page.setViewportSize(testInfo.project.name === "desktop" ? { width: 844, height: 390 } : { width: 390, height: 844 });
  await playground.getByTestId("graph-fullscreen").click();
  await expect(page.locator("[data-graph-screen]")).toBeVisible();
  const canvas = playground.getByTestId("ontology-graph-canvas");
  const zoom = () => canvas.locator(".react-flow__viewport").evaluate(e => new DOMMatrix(getComputedStyle(e).transform).a);
  // 開いた直後は倍率 1 のまま止まっていて、少し後に範囲を合わせる。合わせた後の倍率を基準にする（#7211）。
  await expect.poll(zoom).not.toBe(1);
  const before = await zoom();
  const fit = playground.getByRole("button", { name: "図全体を収める", exact: true });
  await fit.press("Enter");
  await expectOverview(playground);
  await playground.getByRole("button", { name: "前の表示に戻る", exact: true }).click();
  await expect.poll(zoom).toBeCloseTo(before, 3);
});

for (const theme of ["light", "dark"]) {
  for (const width of [1280, 1920]) {
    test(`概念の種類を先頭にして操作枠を整列する ${theme} ${width}`, { tag: "@responsive" }, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== "desktop" && width !== 1280, "モバイルは375幅で確認");
      if (testInfo.project.name === "desktop") await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((theme) => {
        localStorage.setItem("production-ready-suite.ui", JSON.stringify({
          state: { sidebarCollapsed: false, collapsedSections: {}, theme }, version: 0,
        }));
      }, theme);
      await mockApi(page, { ontologyGraph: erDetailOntologyGraph });
      await page.goto("/ontology-build?profile=default");
      await expect(page.getByTestId("ontology-view-fetch")).toBeVisible();
      await page.keyboard.press("Tab");
      await expect(page.getByRole("link", { name: "本文へスキップ" })).toBeFocused();
      const heading = page.getByRole("heading", { level: 1 });
      const bodyStart = page.locator("main header + div > :first-child");
      const headingBox = await heading.boundingBox();
      const bodyBox = await bodyStart.boundingBox();
      expect(headingBox).not.toBeNull();
      expect(bodyBox).not.toBeNull();
      expect(Math.abs(headingBox!.x - bodyBox!.x)).toBeLessThanOrEqual(1);
      await page.getByTestId("ontology-view-fetch").click();
      const playground = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
      await openCardGraph(page, playground);
      if (testInfo.project.name === "desktop") await openInspector(page);
      await expectGraphSearchFieldLayout(page, playground);
      const toolbar = playground.getByTestId("ontology-graph-toolbar");
      const filter = toolbar.getByRole("combobox", { name: "概念の種類", exact: true });
      await expect(toolbar.locator("select, button, input").first()).toHaveAttribute("aria-label", "概念の種類");
      const controls = [filter, ontologyViewTabs(toolbar), ...["ontology-graph-search-field", "ontology-graph-details-toggle-field"].map(id => toolbar.getByTestId(id))];
      const boxes = await Promise.all(controls.map(control => control.boundingBox()));
      const bottom = (box: { y: number; height: number } | null) => box!.y + box!.height;
      for (const [index, box] of boxes.entries()) {
        expect(box).not.toBeNull();
        // 表示の切り替え（index 1）は共有の Tabs で、高さは部品が決める（#5949）。操作部品（lg）と下端をそろえる。
        if (index !== 1) expect(Math.abs(box!.height - boxes[0]!.height)).toBeLessThanOrEqual(1);
        if (testInfo.project.name === "desktop" && width === 1920) expect(Math.abs(bottom(box) - bottom(boxes[0]))).toBeLessThanOrEqual(1);
      }
      if (testInfo.project.name === "desktop" && width === 1280) {
        // 右側の詳細パネルを含む狭いグラフでは2行。各行で下端を揃える。
        expect(Math.abs(bottom(boxes[0]) - bottom(boxes[1]))).toBeLessThanOrEqual(1);
        expect(Math.abs(boxes[2]!.y - boxes[3]!.y)).toBeLessThanOrEqual(1);
        expect(boxes[2]!.y).toBeGreaterThanOrEqual(boxes[0]!.y + boxes[0]!.height);
      }
      const canvas = playground.getByTestId("ontology-graph-canvas");
      // 狭い画面は画布の外を指で送れるよう、画面の高さの 65% に抑える。
      const canvasRem = await canvas.evaluate(el => el.getBoundingClientRect().height / parseFloat(getComputedStyle(document.documentElement).fontSize));
      const viewportSize = page.viewportSize()!;
      if (viewportSize.width < 640) {
        expect(canvasRem).toBeCloseTo((viewportSize.height * 0.65) / 14, 0);
      } else {
        // ツールバーが折り返す幅でも、画布は右欄の下端までの残りを使う。
        const inspector = page.getByTestId("ontology-playground-inspector");
        await expect(inspector).toBeVisible();
        expect(canvasRem).toBeGreaterThan(50);
        expect(Math.abs(bottom(await canvas.boundingBox()) - bottom(await inspector.boundingBox()))).toBeLessThan(1);
      }
      await expectReadableFit(playground);
      await playground.getByRole("button", { name: "グラフを拡大", exact: true }).click();
      const fit = playground.getByRole("button", { name: "図全体を収める", exact: true });
      await fit.focus();
      await page.keyboard.press("Enter");
      await expectOverview(playground);
      await canvas.screenshot({ path: testInfo.outputPath(`fit-labels-${theme}-${width}.png`) });
      await expect(canvas.locator(".react-flow__attribution")).toHaveCount(0);
      await filter.selectOption("business_entity");
      await expect(filter).toHaveValue("business_entity");
      await filter.selectOption("");
      await expectNoHorizontalScroll(page);
      await toolbar.screenshot({ path: testInfo.outputPath(`toolbar-${theme}-${width}.png`) });
    });
  }
}

for (const version of [1, 2]) {
  test(`公開版 v${version} の接地確認に件数と版番号を表示しない`, async ({ page }, testInfo) => {
    await mockApi(page, { revisionVersion: version });
    await page.goto("/ontology-build?profile=default");
    await page.getByTestId("ontology-view-fetch").click();
    const playground = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
    await expect(playground.getByTestId("ontology-playground-question")).toBeVisible();
    await expect(playground.getByTestId("ontology-playground-graph-summary")).toHaveCount(0);
    await expect(playground.getByTestId("ontology-playground-version")).toHaveCount(0);
    await expect(playground).not.toContainText("確認対象:");
    await expect(playground).not.toContainText("公開済みバージョン:");
    await expect(playground.getByTestId("ontology-playground-ready-state")).toHaveText(
      "質問を入力すると、一致したノードと関係をグラフで強調表示します。"
    );
    await expectNoHorizontalScroll(page);
    await playground.getByRole("heading", { name: "質問のオントロジー接地確認用グラフ", exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`grounding-without-summary-v${version}.png`) });
  });
}

test("グラフ操作部は旧版の外観でモード・凡例・ズーム・検索を操作できる", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockApi(page, { ontologyGraph: erDetailOntologyGraph });
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();
  const playground = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await openCardGraph(page, playground);
  await expectLegacyOntologyControls(page, playground);
  await expectGraphSearchFieldLayout(page, playground);

  const viewport = playground.locator(".react-flow__viewport");
  const initialTransform = await viewport.getAttribute("style");
  await playground.getByRole("button", { name: "グラフを拡大", exact: true }).click();
  await expect.poll(() => viewport.getAttribute("style")).not.toBe(initialTransform);
  const zoomedTransform = await viewport.getAttribute("style");
  await playground.getByRole("button", { name: "グラフを縮小", exact: true }).click();
  await expect.poll(() => viewport.getAttribute("style")).not.toBe(zoomedTransform);
  await playground.getByRole("button", { name: "図全体を収める", exact: true }).click();
  await expect(playground.getByTestId("ontology-graph-reset-layout")).toBeDisabled();

  const search = playground.getByTestId("ontology-graph-search");
  await search.fill("従業員");
  const nav = playground.getByTestId("ontology-graph-search-nav");
  await expect(nav).toHaveCSS("height", testInfo.project.name === "mobile-375" ? "44px" : "40px");
  const next = playground.getByTestId("ontology-graph-search-next");
  const prev = playground.getByTestId("ontology-graph-search-prev");
  await expect(next).toBeEnabled();
  const firstMatch = await nav.innerText();
  await next.click();
  await expect(nav).not.toHaveText(firstMatch);
  await prev.click();
  await expect(nav).toHaveText(firstMatch);
  await search.fill("no-such-ontology-node");
  await expect(next).toBeDisabled();
  await expect(prev).toBeDisabled();
  await search.press("Escape");
  await expect(nav).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  // 長い親領域を撮ると、画布が画面外になり遅延描画の空画像になる。
  const canvas = playground.getByTestId("ontology-graph-canvas");
  const screenshotWidth = page.viewportSize()!.width;
  await page.setViewportSize({ width: screenshotWidth, height: 1200 });
  await canvas.evaluate(element => element.scrollIntoView({ block: "center" }));
  await expect(canvas.locator(".react-flow__node").first()).toBeVisible();
  await playground.getByRole("button", { name: "図全体を収める", exact: true }).click();
  await expectOverview(playground);
  await canvas.screenshot({ path: testInfo.outputPath("ontology-controls-restored.png") });
});

test("グラフはカード表示 + 検索 + 詳細ノードの折畳ができる", { tag: "@responsive" }, async ({ page }, testInfo) => {
  if (testInfo.project.name === "desktop") {
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  await page.addInitScript(() => {
    window.localStorage.setItem(
      "production-ready-suite.ui",
      JSON.stringify({
        state: { sidebarCollapsed: false, collapsedSections: {}, theme: "dark" },
        version: 0,
      })
    );
  });
  await mockApi(page);
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);

  const playground = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await playground.scrollIntoViewIfNeeded();
  await expect(
    playground.getByText("質問を入力すると、一致したノードと関係をグラフで強調表示します。")
  ).toBeVisible();
  await expect(playground).not.toContainText("確認対象:");
  await expect(playground).not.toContainText("公開済みバージョン:");
  await expect(playground.getByTestId("ontology-playground-clear")).toBeDisabled();
  await expectQuestionActionLayoutWithClear(page, playground);
  await expectNoHorizontalScroll(page);
  await openCardGraph(page, playground);
  await expectLegacyOntologyControls(page, playground);
  await expect(ontologyViewTabs(playground)).toBeVisible();
  await expect(ontologyViewTab(playground, "接地パス")).toHaveAttribute("aria-selected", "true");
  await expect(playground.getByTestId("ontology-graph-lane-business")).toContainText("業務概念");
  await expect(playground.getByTestId("ontology-graph-lane-attribute")).toContainText("属性・指標");
  // 詳細(列・列挙値)ノードが畳まれている間は空レーンのラベルを出さない
  await expect(playground.getByTestId("ontology-graph-lane-detail")).toHaveCount(0);
  await expectGraphSearchFieldLayout(page, playground);
  await expectNoHorizontalScroll(page);

  // カードは業務名と技術名を示す（概念図の全体の点は探索の画布。#5922）。
  const customer = playground.locator(".react-flow__node", { hasText: "顧客" }).first();
  await expect(customer).toBeVisible();
  await expect(customer).toContainText("APP.CUSTOMERS");
  const entity = playground.getByTestId("ontology-node-card-e1");
  await expect(entity.locator(".graph-overview-node")).toHaveCSS("background-color", "rgb(35, 63, 96)");
  await customer.focus();
  await customer.press("Enter");
  await closeInspector(page);
  await playground.getByRole("button", { name: "選択を中心に表示" }).click();
  await expect(entity).toHaveCSS(
    "background-color",
    "rgb(35, 63, 96)"
  );
  await expect(playground.getByTestId("ontology-node-card-e1")).toHaveCSS(
    "color",
    "rgb(244, 247, 251)"
  );
  await expect(playground.getByTestId("ontology-node-card-m1")).toHaveCSS(
    "background-color",
    "rgb(64, 54, 95)"
  );

  // 既定では列・列挙値ノード(2 件)は畳まれる
  await expect(playground.locator(".react-flow__node")).toHaveCount(3);
  await playground.getByTestId("ontology-graph-details-toggle").check();
  await expect(playground.locator(".react-flow__node")).toHaveCount(5);
  // 展開すると詳細レーンのラベルが現れる
  await expect(playground.getByTestId("ontology-graph-lane-detail")).toContainText("物理列・列挙値");
  await expect(playground.getByTestId("ontology-node-card-c1")).toHaveCSS(
    "background-color",
    "rgb(48, 59, 75)"
  );
  await expect(playground.getByTestId("ontology-node-card-c1").locator("[data-icon-align-skip]").first()).toHaveCSS("background-color", "rgb(25, 74, 80)");
  await playground.getByTestId("ontology-graph-details-toggle").uncheck();

  // 暗い面で検索範囲外の文字は透過せず、同じ太さの破線で区別する。
  await playground.getByTestId("ontology-graph-search").fill("顧客");
  const orderCard = playground
    .locator(".react-flow__node", { hasText: "売上合計" })
    .locator("div")
    .first();
  await expect(orderCard).toHaveCSS("border-top-style", "dashed");
  await expect(orderCard).toHaveCSS("opacity", "1");
  await playground.getByTestId("ontology-graph-search").fill("");
  await expect(orderCard).toHaveCSS("border-top-style", "solid");
  await expect(orderCard).toHaveCSS("opacity", "1");

  const modeButtons = ontologyViewTabs(playground).getByRole("tab");
  for (const button of await modeButtons.all()) {
    const geometry = await button.evaluate(node => ({
      right: node.getBoundingClientRect().right,
      clipped: node.scrollWidth > node.clientWidth,
      viewport: window.innerWidth,
    }));
    expect(geometry.right).toBeLessThanOrEqual(geometry.viewport);
    expect(geometry.clipped).toBe(false);
  }
  await page.screenshot({ path: testInfo.outputPath(`ontology-graph-dark-${testInfo.project.name}.png`) });
});

test("マウスの下のノードを凡例のキーボード操作で隠しても、離れた後に減光を残さない（#7530）", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "マウスの操作");
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockApi(page);
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();
  const playground = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await openCardGraph(page, playground);
  const order = playground.getByTestId("ontology-node-card-e2");
  const metric = playground.getByTestId("ontology-node-card-m1");
  // 先にフォーカスする（後にすると、画面が送られてマウスがノードから離れる）。
  await playground.getByTestId("ontology-graph-legend").getByRole("button").first().focus();
  // 「注文」の場所には、隠した後にほかのノードが来ない。ノードが消えるので、離れたイベントは届かない。
  await order.hover();
  await expect.poll(() => order.evaluate((card) => card.matches(":hover"))).toBe(true);
  await page.keyboard.press("Space");
  await expect(order).toHaveCount(0);
  await page.mouse.move(0, 0);
  await expect(metric).not.toHaveAttribute("data-graph-dimmed", "true");
});

test("画面がライトで OS がダークでも、接地パスの図は画面の外観の設定の色で描く (#6075)", async ({ page }) => {
  // React Flow 13 の CSS は `.react-flow` に `color-scheme: light dark`（OS の設定に従う）を付ける。共有の CSS が
  // `<html>` の値を継がせないと、図の中だけ light-dark() のトークンがダークの値になる。
  await page.emulateMedia({ colorScheme: "dark" });
  await page.addInitScript(() => {
    window.localStorage.setItem(
      "production-ready-suite.ui",
      JSON.stringify({ state: { sidebarCollapsed: false, collapsedSections: {}, theme: "light" }, version: 0 })
    );
  });
  await mockApi(page);
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  const playground = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await playground.scrollIntoViewIfNeeded();
  await openCardGraph(page, playground);
  await expect(playground.locator(".react-flow").first()).toHaveCSS("color-scheme", "light");
  // ノードの面の色は、OS の設定をライトに変えても同じ（画面の外観の設定だけで決まる）。
  const card = playground.getByTestId("ontology-node-card-e1");
  await expect(card).toBeVisible();
  const whileOsDark = await card.evaluate((element) => getComputedStyle(element).backgroundColor);
  await page.emulateMedia({ colorScheme: "light" });
  await expect(card).toHaveCSS("background-color", whileOsDark);
});

test("縮めた総覧の表示で、関係の件数のラベルは互いにも点にも重ならず、選んだ線のラベルは出る (#6081)", { tag: "@responsive" }, async ({ page }) => {
  // 1 つの業務概念とほかの 6 つの業務概念を、両方の向きの関係でつなぐ。総覧では向きごとに「関係 1 件」のラベルが
  // 12 個でき、画面上の大きさを保つので、間引かないと点の周りで重なる。
  const others = Array.from({ length: 6 }, (_, index) => `e${index + 1}`);
  await mockApi(page, {
    ontologyGraph: {
      nodes: ["e0", ...others].map((id, index) => ({
        id,
        kind: "business_entity",
        business_name_ja: `合成の概念 ${index}`,
        technical_name: `APP.SYNTHETIC_${index}`,
        review_status: "approved",
      })),
      edges: others.flatMap((id) => [
        { id: `to-${id}`, kind: "business_relationship", source_node_id: "e0", target_node_id: id, relationship_name_ja: "参照する", review_status: "approved" },
        { id: `from-${id}`, kind: "business_relationship", source_node_id: id, target_node_id: "e0", relationship_name_ja: "参照される", review_status: "approved" },
      ]),
    },
  });
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();
  const playground = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await playground.scrollIntoViewIfNeeded();
  await openCardGraph(page, playground);
  const flow = playground.locator(".react-flow").first();
  const zoomOut = playground.getByRole("button", { name: "グラフを縮小", exact: true });
  const labels = flow.locator(".react-flow__edge.graph-edge-count .react-flow__edge-textwrapper");
  const layout = () => flow.evaluate((canvas) => {
    const shown = (element: Element) => getComputedStyle(element).visibility !== "hidden";
    const hit = (a: DOMRect, b: DOMRect) => a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
    const all = [...canvas.querySelectorAll(".react-flow__edge.graph-edge-count .react-flow__edge-textwrapper")];
    const boxes = all.filter(shown).map((element) => element.getBoundingClientRect());
    const dots = [...canvas.querySelectorAll(".graph-overview-node")].filter(shown).map((element) => element.getBoundingClientRect());
    return {
      hidden: all.length - boxes.length,
      overlapping: boxes.filter((box, index) => boxes.some((other, at) => at > index && hit(box, other))).length,
      onDot: boxes.filter((box) => dots.some((dot) => hit(box, dot))).length,
    };
  });
  for (let step = 0; step < 12 && (await zoomOut.isEnabled()); step += 1) {
    await zoomOut.click();
    if (!(await flow.evaluate((canvas) => canvas.hasAttribute("data-graph-overview")))) continue;
    await expect(labels).toHaveCount(12);
    // 文字の大きさが決まった後の配置を待つ（重なるラベルが 1 つ以上ある密度の図）。
    await expect.poll(async () => (await layout()).hidden).toBeGreaterThan(0);
    await expect.poll(layout).toMatchObject({ overlapping: 0, onDot: 0 });
  }
  await expect(flow).toHaveAttribute("data-graph-overview", "");

  // 隠したラベルも、線にフォーカスすれば出る。線を選ぶと、そのラベルが場所を取り、重なるほかのラベルは出ない。
  // 選ぶと印（`data-graph-crowded`）が外れるので、線は id で指す。
  const crowdedId = await flow.locator(".react-flow__edge.graph-edge-count:has(.react-flow__edge-textwrapper[data-graph-crowded])").first().getAttribute("data-id");
  const crowded = flow.locator(`.react-flow__edge[data-id="${crowdedId}"]`);
  const crowdedLabel = crowded.locator(".react-flow__edge-textwrapper");
  await expect(crowdedLabel).toHaveCSS("visibility", "hidden");
  await crowded.focus();
  await expect(crowdedLabel).toHaveCSS("visibility", "visible");
  await crowded.press("Enter");
  await expect(crowded).toHaveClass(/selected/);
  await expect(crowdedLabel).toHaveCSS("visibility", "visible");
  await page.locator("body").evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect.poll(async () => (await layout()).overlapping).toBe(0);
});

test("同じ物理名の業務概念と物理表をカード上で区別できる", async ({ page }) => {
  await mockApi(page, { ontologyGraph: employeeOntologyGraph });
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();

  const playground = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await playground.scrollIntoViewIfNeeded();
  await openCardGraph(page, playground);

  const businessCard = playground.getByTestId("ontology-node-card-employee-business");
  await expect(businessCard).toBeVisible();
  await expect(businessCard).toHaveAttribute("data-ontology-node-kind", "business_entity");
  await expect(businessCard).toContainText("業務概念");
  await expect(businessCard).toContainText("従業員");
  await expect(businessCard).toContainText("対応表: ADMIN.EMPLOYEE");

  const tableCard = playground.getByTestId("ontology-node-card-employee-table");
  await expect(tableCard).toBeVisible();
  await expect(tableCard).toHaveAttribute("data-ontology-node-kind", "table");
  await expect(tableCard).toContainText("物理表");
  await expect(tableCard).toContainText("従業員情報");
  await expect(tableCard).toContainText("物理名: ADMIN.EMPLOYEE");

  const legend = playground.getByTestId("ontology-graph-legend");
  await expect(legend).toContainText("業務概念");
  await expect(legend).toContainText("物理表・ビュー");
  await expect(legend).toContainText("物理マッピング = 業務概念と物理表・ビューの対応");
  await expectNoHorizontalScroll(page);
});

test("大文字小文字だけが異なる物理表は別カード・別 cluster として SQL と同じ表記で表示する (#563)", { tag: "@responsive" }, async ({
  page,
}) => {
  const physicalTable = (id: string, objectName: string, technicalName: string, label: string) => ({
    id,
    kind: "table",
    business_name_ja: label,
    technical_name: technicalName,
    review_status: "approved",
    validation_status: "passed",
    metadata: { owner: "ADMIN", object_name: objectName, object_type: "table" },
    physical_mappings: [
      { object_ref: { node_id: id, owner: "ADMIN", object_name: objectName, object_type: "table" } },
    ],
  });
  await mockApi(page, {
    ontologyGraph: {
      nodes: [
        physicalTable("upper-table", "MIXED_CASE", "ADMIN.MIXED_CASE", "大文字の受注"),
        physicalTable("quoted-table", "Mixed_Case", 'ADMIN."Mixed_Case"', "引用名の受注"),
      ],
      edges: [],
    },
  });
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();

  const playground = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await playground.scrollIntoViewIfNeeded();
  await openCardGraph(page, playground);

  const upperCard = playground.getByTestId("ontology-node-card-upper-table");
  const quotedCard = playground.getByTestId("ontology-node-card-quoted-table");
  await expect(upperCard).toContainText("物理名: ADMIN.MIXED_CASE");
  await expect(quotedCard).toContainText('物理名: ADMIN."Mixed_Case"');
  // 大文字化した cluster に潰れると同じ列に重なる。別 cluster なら横位置が異なる。
  const upperBox = await upperCard.boundingBox();
  const quotedBox = await quotedCard.boundingBox();
  expect(upperBox).not.toBeNull();
  expect(quotedBox).not.toBeNull();
  expect(Math.abs((upperBox?.x ?? 0) - (quotedBox?.x ?? 0))).toBeGreaterThan(1);
  await expectNoHorizontalScroll(page);
});

test("質問接地グラフで選択した物理オブジェクトの ER 詳細を段階表示する", { tag: "@responsive" }, async ({ page }, info) => {
  await mockApi(page, { ontologyGraph: erDetailOntologyGraph });
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();

  const playground = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await playground.scrollIntoViewIfNeeded();
  await openCardGraph(page, playground);
  await expect(page.getByTestId("ontology-er-details-panel")).toHaveCount(0);

  await openInspector(page);
  await expect(page.getByTestId("ontology-inspector-node-picker")).toBeVisible();
  await page.getByTestId("ontology-inspector-node-employee-business").click();

  const details = page.getByTestId("ontology-er-details-panel");
  await expect(details).toBeVisible();
  await expect(details.getByRole("heading", { name: "ER 詳細" })).toBeVisible();
  await expect(details.getByTestId("ontology-er-detail-object-name")).toContainText("ADMIN.EMPLOYEE");
  // 列の件数は表の上のツールバーの ListCount（見出しのバッジにしない。#4636）。
  await expect(details.getByTestId("ontology-er-columns-toolbar")).toContainText("全 4 件");

  const columns = details.getByTestId("ontology-er-columns");
  await expect(columns).toContainText("EMPLOYEE_ID");
  await expect(columns).toContainText("DEPARTMENT_ID");
  await expect(columns).toContainText("EMPLOYEE_NAME");
  await expect(columns).toContainText("HIRE_DATE");
  await expect(columns).toContainText("NUMBER");
  await expect(columns).toContainText("VARCHAR2");
  await expect(columns).toContainText("DATE");
  await expect(columns).toContainText("PK");
  await expect(columns).toContainText("FK");
  const keyCell = columns.getByRole("cell", { name: "PK", exact: true }).first();
  const keyBounds = await keyCell.boundingBox();
  const tableBounds = await columns.boundingBox();
  expect(keyBounds!.x + keyBounds!.width).toBeLessThanOrEqual(tableBounds!.x + tableBounds!.width);

  const joins = details.getByTestId("ontology-er-joins");
  await expect(joins).toContainText("所属部署を参照");
  await expect(joins).toContainText("ADMIN.EMPLOYEE.DEPARTMENT_ID = ADMIN.DEPARTMENT.DEPARTMENT_ID");
  if (process.env.GRAPH_ACCEPTANCE_DIR) {
    await details.screenshot({ path: process.env.GRAPH_ACCEPTANCE_DIR + "/physical-keys-" + info.project.name + ".png" });
  }
  await closeInspector(page);
  await expect(playground.getByTestId("ontology-node-card-employee-table")).toContainText("列 4");
  await expect(playground.getByTestId("ontology-node-card-employee-table")).toContainText("Join 1");

  await playground.getByTestId("ontology-graph-details-toggle").check();
  await expect(playground.getByTestId("ontology-node-card-employee-department-id")).toBeVisible();
  await openInspector(page);
  await expect(details).toBeVisible();
  await expectNoHorizontalScroll(page);
});

test("接地確認の長い質問は3行で折り返し、Enterでは実行せずボタンで1回だけ送信する", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockApi(page);
  const requests: Record<string, unknown>[] = [];
  await page.route("**/api/nl2sql/profiles/*/ontology-context/search", route => {
    requests.push(route.request().postDataJSON());
    return fulfillJson(route, { profile_id: "default", profile_view_id: "v", ontology_revision_id: "rev1", hits: [], nodes: [], edges: [], llm_context: "", context_hash: "synthetic-context" });
  });
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();
  const playground = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  const input = playground.getByTestId("ontology-playground-question");
  await expect(input).toHaveJSProperty("tagName", "TEXTAREA");
  await expect(input).toHaveAttribute("rows", "3");
  const first = "合成の対象と関連する項目について、確認条件を詳しく説明してください。".repeat(7);
  await input.fill(first);
  await input.press("End");
  await input.press("Enter");
  await input.pressSequentially("合成の末尾。");
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await expect(input).toHaveValue(first + "\n合成の末尾。");
  expect(requests).toEqual([]);
  await expect(playground.getByTestId("ontology-playground-result")).toHaveCount(0);
  const dimensions = await input.evaluate(el => ({ horizontal: el.scrollWidth <= el.clientWidth + 1, vertical: el.scrollHeight > el.clientHeight, resize: getComputedStyle(el).resize }));
  expect(dimensions).toEqual({ horizontal: true, vertical: true, resize: "vertical" });
  await input.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expectNoHorizontalScroll(page);
  await page.screenshot({ path: testInfo.outputPath("ontology-long-question.png") });
  await playground.getByTestId("ontology-playground-server-search").click();
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]).toMatchObject({ question: first + "\n合成の末尾。" });
});

test("質問を接地すると分類とグラフ強調が表示され、入力削除とクリアで reset できる", { tag: "@responsive" }, async ({
  page,
}, testInfo) => {
  await mockApi(page);
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();

  const playground = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await playground.scrollIntoViewIfNeeded();
  await openGraphIfCollapsed(page, playground);
  await expect(playground.getByTestId("ontology-playground-clear")).toBeDisabled();
  await playground.getByTestId("ontology-playground-question").fill("顧客と注文の関係は?");
  await expect(playground.getByTestId("ontology-playground-clear")).toBeVisible();
  await expect(playground.getByTestId("ontology-playground-clear")).toBeEnabled();
  await expectQuestionActionLayoutWithClear(page, playground);
  await expectNoHorizontalScroll(page);
  await playground.getByTestId("ontology-playground-run").click();

  const result = playground.getByTestId("ontology-playground-result");
  await expect(result).toContainText("関係の一致");
  await expect(result).toContainText("注文する");
  await expect(playground.getByTestId("ontology-playground-ready-state")).toHaveCount(0);
  await expect(ontologyViewTab(playground, "接地パス")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("ontology-grounding-path-panel")).toContainText("接地パス");
  await expect(page.getByTestId("ontology-grounding-path-panel")).toContainText("顧客");
  await expect(page.getByTestId("ontology-grounding-path-panel")).toContainText("注文");
  await page.getByTestId("ontology-playground-inspector").getByRole("tab", { name: /関係一覧/ }).click();
  await expect(page.getByTestId("ontology-inspector-relationships")).toContainText("注文する");
  await closeInspector(page);

  const metricCard = playground
    .locator(".react-flow__node", { hasText: "売上合計" })
    .locator("div")
    .first();
  await expect(metricCard).toHaveCSS("opacity", "1");
  await expect(metricCard).toHaveCSS("border-top-style", "dashed");
  await expect(playground.getByTestId("ontology-playground-clear")).toBeVisible();
  await expectQuestionActionLayoutWithClear(page, playground);
  await expectNoHorizontalScroll(page);

  await playground.getByTestId("ontology-playground-question").fill("");
  await expect(playground.getByTestId("ontology-playground-question")).toHaveValue("");
  await expect(playground.getByTestId("ontology-playground-ready-state")).toBeVisible();
  await expect(playground.getByTestId("ontology-playground-result")).toHaveCount(0);
  // 質問を消すと全体の表示（Cytoscape の探索の画布。#5922）に戻る。
  await expect(ontologyViewTab(playground, "全体")).toHaveAttribute("aria-selected", "true");
  await expect(playground.getByTestId("ontology-concept-graph-canvas")).toBeVisible();
  await openInspector(page);
  await expect(page.getByTestId("ontology-selection-details-panel")).toContainText(
    "グラフのノードか関係の線を選ぶと"
  );
  await closeInspector(page);
  await expect(playground.getByTestId("ontology-playground-clear")).toBeVisible();
  await expect(playground.getByTestId("ontology-playground-clear")).toBeDisabled();

  await playground.getByTestId("ontology-playground-question").fill("顧客と注文の関係は?");
  await expect(playground.getByTestId("ontology-playground-clear")).toBeVisible();
  await expect(playground.getByTestId("ontology-playground-clear")).toBeEnabled();
  await expectQuestionActionLayoutWithClear(page, playground);
  await playground.getByTestId("ontology-playground-run").click();
  await expect(playground.getByTestId("ontology-playground-result")).toContainText("関係の一致");
  await expect(metricCard).toHaveCSS("opacity", "1");
  await expect(metricCard).toHaveCSS("border-top-style", "dashed");
  await closeInspector(page);
  await playground.getByTestId("ontology-playground-clear").focus();
  await page.screenshot({ path: testInfo.outputPath("grounding-clear.png") });
  await playground.getByTestId("ontology-playground-clear").press("Enter");
  await expect(playground.getByTestId("ontology-playground-question")).toHaveValue("");
  await expect(playground.getByTestId("ontology-playground-ready-state")).toBeVisible();
  await expect(playground.getByTestId("ontology-playground-result")).toHaveCount(0);
  // 質問を消すと全体の表示（Cytoscape の探索の画布。#5922）に戻る。
  await expect(ontologyViewTab(playground, "全体")).toHaveAttribute("aria-selected", "true");
  await expect(playground.getByTestId("ontology-concept-graph-canvas")).toBeVisible();
  await openInspector(page);
  await expect(page.getByTestId("ontology-selection-details-panel")).toContainText(
    "グラフのノードか関係の線を選ぶと"
  );
  await closeInspector(page);
  await expect(playground.getByTestId("ontology-playground-clear")).toBeVisible();
  await expect(playground.getByTestId("ontology-playground-clear")).toBeDisabled();
  await expectNoHorizontalScroll(page);
});

test("選択候補一覧は右欄の高さを使い、長い名前でも行を切らない", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockApi(page, { ontologyGraph: nodePickerOverflowGraph });
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();

  const playground = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await playground.scrollIntoViewIfNeeded();
  await openInspector(page);
  const nodePicker = page.getByTestId("ontology-inspector-node-picker");
  await expect(nodePicker).toBeVisible();
  const scrollRegion = nodePicker.getByTestId("ontology-inspector-node-picker-scroll-region");
  await expect(scrollRegion).toHaveAttribute("role", "region");
  await expect(scrollRegion).toHaveAttribute("aria-label", "選択候補");
  await expect(scrollRegion.getByRole("button")).toHaveCount(12);
  await expect(page.getByTestId("ontology-inspector-node-picker-node-13")).toHaveCount(0);

  const body = page.getByTestId("ontology-inspector-scroll");
  await expect(body).toHaveCSS("overflow-y", "auto");
  await expect(scrollRegion).toHaveCSS("overflow-y", "visible");
  if (testInfo.project.name === "desktop") {
    await expect(playground.getByTestId("ontology-graph-canvas")).toBeVisible();
  }
  await expect.poll(() => body.evaluate((el) => el.clientHeight)).toBeGreaterThan(0);
  // 通常画面は画布の最小高を保つので、短い窓ではページを縦に送る（#6500）。
  if (testInfo.project.name === "desktop") {
    const surface = playground.locator(".pr-graph-surface").first();
    await expect.poll(() => surface.evaluate(el => el.clientHeight)).toBeGreaterThanOrEqual(718);
    const inspector = page.getByTestId("ontology-playground-inspector");
    await expect.poll(async () => Math.abs(
      (await inspector.evaluate(el => el.getBoundingClientRect().bottom)) -
      (await surface.evaluate(el => el.getBoundingClientRect().bottom))
    )).toBeLessThan(1);
  } else {
    expect(await body.evaluate(el => el.clientHeight)).toBeLessThanOrEqual(page.viewportSize()!.height);
  }
  // 行は中身の高さになる。領域の上限で行が縮むと、折り返した名前が行の下端で切れる（#5962）。
  const clippedRows = await scrollRegion.getByRole("button").evaluateAll((rows) =>
    rows.filter((row) => row.scrollHeight > row.clientHeight + 1).map((row) => row.textContent),
  );
  expect(clippedRows).toEqual([]);
  const rowHeights = await scrollRegion.getByRole("button").evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
  expect(rowHeights[0]).toBeGreaterThan(rowHeights[1] + 10);
  await scrollRegion.focus();
  await expect(scrollRegion).toBeFocused();
  // 遅延読込の画布が確定した後の寸法で末尾まで移動できることを確認する。
  await expect.poll(() => body.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    return el.scrollHeight - el.clientHeight - el.scrollTop;
  })).toBeCloseTo(0, 0);
  await expectNoHorizontalScroll(page);
});

test("公開済み Ontology がない場合は準備手順を表示する", async ({ page }) => {
  await mockApi(page, { ontologyGraph: { nodes: [], edges: [] } });
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();

  const playground = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await playground.scrollIntoViewIfNeeded();
  await expect(playground.getByText("公開済みオントロジーがまだありません")).toBeVisible();
  await expect(
    playground.getByText("AI 構築の下書きを確認して公開すると、質問がどの業務モデルに接地するかをここで確認できます。")
  ).toBeVisible();
  await expect(playground.getByTestId("ontology-playground-question")).toHaveCount(0);
  await expectNoHorizontalScroll(page);
});

test("Ontology グラフはデスクトップとモバイルで主要ノード・凡例を表示し横スクロールしない", { tag: "@responsive" }, async ({
  page,
}) => {
  await mockApi(page);
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();

  const playground = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await playground.scrollIntoViewIfNeeded();
  await expect(await openInspector(page)).toBeVisible();
  await closeInspector(page);
  await openCardGraph(page, playground);
  await expect(playground.locator(".react-flow")).toBeVisible();
  await expect(playground.locator(".react-flow__node")).toHaveCount(3);
  await expect(playground.getByTestId("ontology-graph-lane-business")).toContainText("業務概念");
  await expect(ontologyViewTab(playground, "接地パス")).toHaveAttribute("aria-selected", "true");
  // 凡例は画布の上の行に置き、ノードと小地図に重ねない（D-7691）。
  const [legendBox, canvasBox] = await Promise.all(
    ["ontology-graph-legend", "ontology-graph-canvas"].map((id) => playground.getByTestId(id).boundingBox()));
  expect(legendBox!.y + legendBox!.height).toBeLessThanOrEqual(canvasBox!.y);
  await expect(playground.locator(".react-flow__node", { hasText: "顧客" })).toBeVisible();
  await expect(playground.locator(".react-flow__node", { hasText: "注文" })).toBeVisible();
  await expectNoHorizontalScroll(page);

  // ドラッグの代わり（WCAG 2.2 の 2.5.7。#6303）: 移動のボタンで表示の範囲が動き、「前の表示に戻る」で戻る。
  const viewport = playground.locator(".react-flow__viewport");
  // 開いた直後の全体表示の動きが止まってから、元の表示を読む。
  let initial = "";
  await expect
    .poll(
      async () => {
        const previous = initial;
        initial = (await viewport.getAttribute("style")) ?? "";
        return previous === initial;
      },
      { intervals: [300] }
    )
    .toBe(true);
  await playground.getByRole("button", { name: "右へ移動" }).click();
  await expect(viewport).not.toHaveAttribute("style", initial);
  await playground.getByRole("button", { name: "前の表示に戻る" }).click();
  await expect(viewport).toHaveAttribute("style", initial);
});

test("業務概念→物理表の対応エッジは縦ハンドルで自己ループしない + FK はカーディナリティ常時表示", async ({ page }) => {
  await mockApi(page, { ontologyGraph: employeeOntologyGraph });
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();
  const playground = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await playground.scrollIntoViewIfNeeded();
  await openCardGraph(page, playground);

  // maps_to(業務概念→物理表)エッジは縦方向ハンドル(下→上)で接続される
  const mappingEdge = playground.locator(
    '.react-flow__edge[data-testid="rf__edge-employee-maps-to"]'
  );
  // 縦優勢ルーティング → smoothstep エッジとして描画される(SVG <g> は visibility 判定不可)
  await expect(mappingEdge).toHaveClass(/react-flow__edge-smoothstep/);
  const path = playground.locator(
    '[data-testid="rf__edge-employee-maps-to"] path.react-flow__edge-path'
  );
  const d = await path.getAttribute("d");
  // 始点と終点の座標: 縦接続なら y 差が x 差より大きい
  const points = [...(d ?? "").matchAll(/(-?\d+(?:\.\d+)?)[, ](-?\d+(?:\.\d+)?)/g)];
  expect(points.length).toBeGreaterThanOrEqual(2);
  const [startX, startY] = points[0]!.slice(1).map(Number);
  const [endX, endY] = points[points.length - 1]!.slice(1).map(Number);
  expect(Math.abs(endY - startY)).toBeGreaterThan(Math.abs(endX - startX));
});

test("FK エッジは hover なしでカーディナリティ短縮ラベルを常時表示する", async ({ page }) => {
  await mockApi(page, { ontologyGraph: erDetailOntologyGraph });
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();
  const playground = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await playground.scrollIntoViewIfNeeded();
  await openCardGraph(page, playground);

  // many_to_one の FK は hover なしで "N:1" を表示する(ラベルはエッジ SVG 内の text)
  await expect(
    playground.locator('[data-testid="rf__edge-employee-department-fk"]')
  ).toContainText("N:1");
  // maps_to(対応)エッジは点線で FK と区別される
  const mappingPath = playground.locator(
    '[data-testid="rf__edge-employee-maps-to"] path.react-flow__edge-path'
  );
  await expect(mappingPath).toHaveAttribute("style", /dasharray/i);
});

const schemaContainsOntologyGraph = {
  nodes: [
    {
      id: "schema-admin",
      kind: "schema",
      business_name_ja: "ADMIN スキーマ",
      technical_name: "ADMIN",
      review_status: "approved",
      validation_status: "passed",
      metadata: { owner: "ADMIN" },
    },
    {
      id: "employee-table",
      kind: "table",
      business_name_ja: "従業員情報",
      technical_name: "ADMIN.EMPLOYEE",
      review_status: "approved",
      validation_status: "passed",
      metadata: { owner: "ADMIN", object_name: "EMPLOYEE", object_type: "TABLE" },
    },
    {
      id: "department-table",
      kind: "table",
      business_name_ja: "部署情報",
      technical_name: "ADMIN.DEPARTMENT",
      review_status: "approved",
      validation_status: "passed",
      metadata: { owner: "ADMIN", object_name: "DEPARTMENT", object_type: "TABLE" },
    },
    {
      id: "employee-business",
      kind: "business_entity",
      business_name_ja: "従業員",
      technical_name: "ADMIN.EMPLOYEE",
      review_status: "approved",
      physical_mappings: [
        {
          object_ref: {
            node_id: "employee-table",
            owner: "ADMIN",
            object_name: "EMPLOYEE",
            object_type: "table",
          },
        },
      ],
    },
    {
      id: "department-business",
      kind: "business_entity",
      business_name_ja: "部署",
      technical_name: "ADMIN.DEPARTMENT",
      review_status: "approved",
      physical_mappings: [
        {
          object_ref: {
            node_id: "department-table",
            owner: "ADMIN",
            object_name: "DEPARTMENT",
            object_type: "table",
          },
        },
      ],
    },
  ],
  edges: [
    {
      id: "contains-employee",
      kind: "contains",
      source_node_id: "schema-admin",
      target_node_id: "employee-table",
      relationship_name_ja: "含む",
      cardinality: "one_to_many",
      review_status: "approved",
    },
    {
      id: "contains-department",
      kind: "contains",
      source_node_id: "schema-admin",
      target_node_id: "department-table",
      relationship_name_ja: "含む",
      cardinality: "one_to_many",
      review_status: "approved",
    },
    {
      id: "belongs-to",
      kind: "business_relationship",
      source_node_id: "employee-business",
      target_node_id: "department-business",
      relationship_name_ja: "所属する",
      review_status: "approved",
    },
    {
      id: "manages",
      kind: "business_relationship",
      source_node_id: "employee-business",
      target_node_id: "department-business",
      relationship_name_ja: "管理される",
      review_status: "approved",
    },
  ],
};

test("schema→表エッジは縦 smoothstep で貫通せず、並行エッジは経路が分離される", { tag: "@responsive" }, async ({
  page,
}) => {
  await mockApi(page, { ontologyGraph: schemaContainsOntologyGraph });
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();
  const playground = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await playground.scrollIntoViewIfNeeded();
  await openCardGraph(page, playground);

  // schema ノードは表と同じ行ではなく専用上段行に置かれる
  const schemaBox = await playground
    .locator('.react-flow__node[data-id="schema-admin"]')
    .boundingBox();
  const tableBox = await playground
    .locator('.react-flow__node[data-id="employee-table"]')
    .boundingBox();
  expect(schemaBox).not.toBeNull();
  expect(tableBox).not.toBeNull();
  expect(schemaBox!.y + schemaBox!.height).toBeLessThanOrEqual(tableBox!.y + 1);

  // contains エッジは縦優先の smoothstep(横一列の bezier 貫通の再発防止)。
  // 経路全体が schema 下端〜表上端の余白帯内に収まる = 表ノードを貫通しない。
  const containsPaths: string[] = [];
  for (const edgeId of ["contains-employee", "contains-department"]) {
    const edge = playground.locator(`.react-flow__edge[data-testid="rf__edge-${edgeId}"]`);
    await expect(edge).toHaveClass(/react-flow__edge-smoothstep/);
    const d = await playground
      .locator(`[data-testid="rf__edge-${edgeId}"] path.react-flow__edge-path`)
      .getAttribute("d");
    const points = [...(d ?? "").matchAll(/(-?\d+(?:\.\d+)?)[, ](-?\d+(?:\.\d+)?)/g)];
    expect(points.length).toBeGreaterThanOrEqual(2);
    const startY = Number(points[0]![2]);
    const endY = Number(points[points.length - 1]![2]);
    expect(endY).toBeGreaterThan(startY);
    for (const point of points) {
      const y = Number(point[2]);
      expect(y).toBeGreaterThanOrEqual(startY - 1);
      expect(y).toBeLessThanOrEqual(endY + 1);
    }
    containsPaths.push(d ?? "");
  }
  // stepPosition の扇形分離で 2 本の経路は一致しない
  expect(containsPaths[0]).not.toEqual(containsPaths[1]);

  // 詳細倍率では並行する関係を個別に表示する。
  await playground.locator('.react-flow__node[data-id="employee-table"]').focus();
  await playground.locator('.react-flow__node[data-id="employee-table"]').press("Enter");
  await closeInspector(page);
  await playground.getByRole("button", { name: "選択を中心に表示" }).click();
  // 同一ノードペア間の並行(horizontal)エッジは専用エッジ型の弧で分離される
  const parallelPaths: string[] = [];
  for (const edgeId of ["belongs-to", "manages"]) {
    const edge = playground.locator(`.react-flow__edge[data-testid="rf__edge-${edgeId}"]`);
    await expect(edge).toHaveClass(/react-flow__edge-ontologyParallel/);
    parallelPaths.push(
      (await playground
        .locator(`[data-testid="rf__edge-${edgeId}"] path.react-flow__edge-path`)
        .getAttribute("d")) ?? ""
    );
  }
  expect(parallelPaths[0]).not.toEqual(parallelPaths[1]);
});

test("Join 条件を持たない関係カードは空枠ではなく物理対応名を表示する", async ({ page }) => {
  await mockApi(page, { ontologyGraph: schemaContainsOntologyGraph });
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();
  const playground = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await playground.scrollIntoViewIfNeeded();

  const inspector = await openInspector(page);
  await inspector.getByRole("tab", { name: /関係一覧/ }).click();
  const containsCard = page.getByTestId("ontology-inspector-relationship-contains-employee");
  await containsCard.scrollIntoViewIfNeeded();
  await expect(containsCard).toBeVisible();
  // contains は構造上 Join 条件を持たないので、物理対応名へ縮退する。
  await expect(containsCard).toContainText("物理対応");
  await expect(containsCard.getByTestId("ontology-inspector-relationship-detail")).toHaveText(
    "ADMIN.EMPLOYEE"
  );

  // ハイフンだけの空枠(旧フォールバック)が残っていないこと。
  const details = page.getByTestId("ontology-inspector-relationship-detail");
  for (const text of await details.allInnerTexts()) {
    expect(text.trim()).not.toBe("-");
  }

  // 選んだ関係カードは、他の画面の選択と同じ淡い accent の面と枠で示し、押下状態を読み上げる（#5522）。
  await expect(containsCard).toHaveAttribute("aria-pressed", "false");
  await containsCard.click();
  await inspector.getByRole("button", { name: "関係一覧に戻る" }).click();
  await expect(containsCard).toHaveAttribute("aria-pressed", "true");
  await expect(containsCard).toHaveAttribute("data-surface-tint", "accent");
  const accentSubtle = await containsCard.evaluate((element) => {
    const probe = document.createElement("span");
    probe.style.backgroundColor = "var(--color-accent-subtle)";
    element.append(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  });
  await expect(containsCard).toHaveCSS("background-color", accentSubtle);
});

test("ノードはドラッグで移動でき、リセットで決定論レイアウトに戻る", async ({ page }, testInfo) => {
  // タッチエミュレーション環境でのマウス合成ドラッグは React Flow のジェスチャ判定と
  // 相性が悪く不安定なため、ドラッグ検証はデスクトップのみで行う(タッチ操作は
  // React Flow がネイティブ対応)。
  test.skip(testInfo.project.name === "mobile-375", "ドラッグ検証はデスクトップのみ");
  await mockApi(page, { ontologyGraph: employeeOntologyGraph });
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();
  const playground = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await playground.scrollIntoViewIfNeeded();
  await openCardGraph(page, playground);

  const node = playground.locator('.react-flow__node[data-id="employee-table"]');
  await expect(node).toBeVisible();
  // 初期 fitView(80ms 遅延 + 300ms アニメーション)が完全に終わってから座標を取る。
  // アニメーション中に boundingBox を取るとポインタ位置からノードがずれ、
  // ノードドラッグではなくキャンバスのパンになってしまう。
  await page.waitForTimeout(700);
  // カードの実測高さで物理表が画面下へ移る場合も、ドラッグ対象を表示して座標を取る。
  await node.scrollIntoViewIfNeeded();
  const initialTransform = await node.evaluate((el) => el.style.transform);
  const resetButton = playground.getByTestId("ontology-graph-reset-layout");
  await expect(resetButton).toBeDisabled();

  const box = await node.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  // hover 再レンダが落ち着いてから押す(直後の mousedown はパン判定になりうる)
  await page.waitForTimeout(120);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width / 2 + 120, box!.y + box!.height / 2 + 80, {
    steps: 8,
  });
  await page.mouse.up();

  // ドラッグ後は transform が変わり、自動 refit にスナップバックされない
  await expect.poll(() => node.evaluate((el) => el.style.transform)).not.toBe(initialTransform);
  await page.waitForTimeout(500);
  expect(await node.evaluate((el) => el.style.transform)).not.toBe(initialTransform);

  // ドラッグ後もクリック選択は生きている(aria-live で通知される)
  await node.click();
  await expect(playground.getByTestId("ontology-graph-selection-announcement")).toContainText(
    "選択中"
  );

  // リセットで決定論レイアウトの座標に戻る
  await expect(resetButton).toBeEnabled();
  await resetButton.click();
  await expect.poll(() => node.evaluate((el) => el.style.transform)).toBe(initialTransform);
});

test("ノードを hover してもエッジが 1 フレームも消えない(点滅回帰防止)", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name === "mobile-375", "hover 検証はマウス前提のためデスクトップのみ");
  await mockApi(page, { ontologyGraph: schemaContainsOntologyGraph });
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();
  const playground = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await playground.scrollIntoViewIfNeeded();
  await openCardGraph(page, playground);
  const node = playground.locator('.react-flow__node[data-id="employee-table"]');
  await expect(node).toBeVisible();
  await page.waitForTimeout(700);

  await node.focus();
  await node.press("Enter");
  await playground.getByRole("button", { name: "選択を中心に表示" }).click();
  await expect(playground.locator(".react-flow__edge")).toHaveCount(4);
  // 毎フレームのエッジ数を記録(handleBounds リセットが起きると 1 フレーム 0 になる)
  await page.evaluate(() => {
    const w = window as unknown as { __edgeCounts: number[]; __raf: number };
    w.__edgeCounts = [];
    const tick = () => {
      w.__edgeCounts.push(document.querySelectorAll(".react-flow__edge").length);
      w.__raf = requestAnimationFrame(tick);
    };
    tick();
  });
  const box = await node.boundingBox();
  expect(box).not.toBeNull();
  for (let i = 0; i < 3; i += 1) {
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2, { steps: 2 });
    await page.waitForTimeout(200);
    await page.mouse.move(box!.x - 60, box!.y - 60, { steps: 2 });
    await page.waitForTimeout(200);
  }
  const counts = await page.evaluate(() => {
    const w = window as unknown as { __edgeCounts: number[]; __raf: number };
    cancelAnimationFrame(w.__raf);
    return w.__edgeCounts;
  });
  expect(counts.length).toBeGreaterThan(10);
  expect(Math.min(...counts)).toBe(4);
  expect(Math.max(...counts)).toBe(4);
});

test("サーバ検索結果のヒット一覧は最大高さを超えると縦スクロールになる", async ({ page }, testInfo) => {
  const invalidCoordinates: string[] = [];
  page.on("console", (message) => { if (message.type() === "error" && /NaN|Infinity/.test(message.text())) invalidCoordinates.push(message.text()); });
  await mockApi(page, { ontologyGraph: employeeOntologyGraph });
  await page.route("**/api/nl2sql/profiles/*/ontology-context/search", (route) =>
    fulfillJson(route, {
      profile_id: "default",
      profile_view_id: "v",
      ontology_revision_id: "rev1",
      hits: Array.from({ length: 12 }, (_, index) => ({
        node: {
          id: `hit-${index + 1}`,
          kind: index < 2 ? "business_entity" : "column",
          business_name_ja: `ヒット概念 ${index + 1}`,
          review_status: "approved",
        },
        score: 1 - index * 0.08,
        matched_terms: ["従業員"],
        sources: ["lexical"],
      })),
      nodes: [],
      edges: [],
      llm_context: "",
      context_hash: "hash",
    })
  );
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();
  const playground = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await playground.scrollIntoViewIfNeeded();
  await playground.getByTestId("ontology-playground-question").fill("従業員");
  await playground.getByTestId("ontology-playground-server-search").click();
  // 即時判定がノードを選ぶので、広い幅では詳細が開く。狭い幅はシートで画面を覆わない（#7143）。
  await expect(page.getByTestId("ontology-playground-inspector")).toHaveCount(testInfo.project.name === "desktop" ? 1 : 0);

  const hitList = playground.getByTestId("ontology-playground-server-hits");
  await expect(hitList.locator("li")).toHaveCount(12);
  // 共通の行リストの高さ（ListScrollRegion。md 未満 17.5rem・md 以上 35rem）で、一覧の中だけをスクロールする（#4636）。
  const hits = hitList.locator("xpath=ancestor::*[@data-list-scroll-region][1]");
  const metrics = await hits.evaluate((el) => ({
    clientHeight: el.clientHeight,
    scrollHeight: el.scrollHeight,
    overflowY: getComputedStyle(el).overflowY,
    maxHeightPx: Number.parseFloat(getComputedStyle(el).maxHeight),
    remPx: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
    wide: innerWidth >= 768,
  }));
  expect(metrics.overflowY).toBe("auto");
  expect(metrics.maxHeightPx).toBeCloseTo((metrics.wide ? 35 : 17.5) * metrics.remPx, 0);
  expect(metrics.clientHeight).toBeLessThanOrEqual(metrics.maxHeightPx + 1);
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
  await hits.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  expect(await hits.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  // 見出しと件数（ツールバーの ListCount）はスクロール外で常時見える
  await expect(playground.getByTestId("ontology-playground-server-hits-toolbar")).toContainText("全 12 件");
  await expect(playground.getByTestId("ontology-playground-server-hits-toolbar")).toBeVisible();
  expect(invalidCoordinates).toEqual([]);
  const expand = playground.getByRole("button", { name: "グラフを表示", exact: true });
  if (await expand.isVisible()) {
    await expand.click();
    await expect(playground.locator(".react-flow__viewport")).toBeVisible();
    await playground.getByRole("button", { name: "グラフを隠す", exact: true }).click();
    await expand.click();
    await expect(playground.locator(".react-flow__viewport")).toBeVisible();
  }
  await expect(playground.locator(".react-flow__viewport")).not.toHaveAttribute("style", /NaN|Infinity/);
  await playground.getByTestId("ontology-playground-graph-region").screenshot({ path: testInfo.outputPath("ontology-visible-viewport.png") });
  expect(invalidCoordinates).toEqual([]);
});

const semanticLayerGraph = {
  nodes: [
    { id: "object", kind: "business_entity", business_name_ja: "受注", technical_name: "ADMIN.ORDERS" },
    { id: "property", kind: "property", business_name_ja: "状態", technical_name: "ADMIN.ORDERS.STATUS" },
  ],
  edges: [
    { id: "attribute", kind: "contains", source_node_id: "object", target_node_id: "property", relationship_name_ja: "属性" },
  ],
};

// 各主要導線の最終状態で全テキスト・入力欄の字体継承を確認する。
test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status === "skipped") return;
  await expectLocalUiFonts(page);
});

for (const theme of ["light", "dark"]) {
  for (const width of [1280, 1920]) {
    test(`公開版のない Profile に物理 graph を表示しない ${theme} ${width}`, { tag: "@responsive" }, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== "desktop" && width !== 1280, "モバイルは375幅で確認");
      if (testInfo.project.name === "desktop") await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript(theme => localStorage.setItem("production-ready-suite.ui", JSON.stringify({state:{theme},version:0})), theme);
      await mockApi(page, { ontologyGraph: employeeOntologyGraph });
      let published = false;
      let wrongRevision = false;
      let fail = false;
      await page.route("**/api/nl2sql/profiles/*/semantic-layer", async route => {
        await new Promise(resolve => setTimeout(resolve, 300));
        if (fail) { await route.fulfill({status:500,contentType:"application/json",body:'{"detail":"Markdown unavailable"}'}); return; }
        await fulfillJson(route, {draft_layer_json:"# 下書き",draft_revision:null,draft_etag:"draft",published_layer_json:published ? "# 公開済み" : "",published_revision:published ? {id:wrongRevision ? "different" : "rev1",version:1,status:"published",etag:"re",schema_fingerprint:"fp"} : null});
      });
      const panel = page.locator("#ontology-query-playground-panel");
      await page.goto("/ontology-build?profile=default");
      await page.getByTestId("ontology-view-fetch").click();
      await expect(panel.getByText("公開済みオントロジーがまだありません", {exact:true})).toBeVisible();
      await expect(panel.locator(".react-flow")).toHaveCount(0);
      await expect(panel.getByTestId("ontology-playground-question")).toHaveCount(0);
      await expect(panel.getByTestId("ontology-playground-server-search")).toHaveCount(0);
      await panel.screenshot({path:testInfo.outputPath(`unpublished-${theme}-${width}.png`)});
      // API が公開版を返して初めて表示する。物理 graph 単体の取得では公開判定しない。
      published = true;
      await page.reload(); await page.getByTestId("ontology-view-fetch").click();
      await expect(panel.getByTestId("ontology-playground-question")).toBeVisible();
      wrongRevision = true;
      await page.reload(); await page.getByTestId("ontology-view-fetch").click();
      await expect(panel.getByText("公開版に対応するグラフを取得できませんでした。再試行してください。", {exact:true})).toBeVisible();
      await expect(panel.locator(".react-flow")).toHaveCount(0);
      wrongRevision = false;
      await panel.getByRole("button", {name:"再試行",exact:true}).click();
      await expect(panel.getByTestId("ontology-playground-question")).toBeVisible();
      fail = true;
      await page.reload(); await page.getByTestId("ontology-view-fetch").click();
      await expect(page.getByText("オントロジーの JSON を読み込めませんでした。", {exact:true})).toBeVisible();
      await expect(panel.locator(".react-flow")).toHaveCount(0);
      await expect(panel.getByTestId("ontology-playground-question")).toHaveCount(0);
    });
  }
}

test("公開済み Profile から未公開 Profile へ切り替えると graph と質問を残さない", async ({ page }) => {
  await mockApi(page);
  await page.route("**/api/nl2sql/profiles/search?*", route => fulfillJson(route, {
    items: ["default", "unpublished"].map(id => ({...profile,id,name:id,allowed_table_count:1,allowed_view_count:0,glossary_count:0,few_shot_count:0,version:1,etag:id,updated_at:"2026-07-12T00:00:00Z"})), next_cursor:null,total:2,change_token:1,
  }));
  await page.route("**/api/nl2sql/profiles/unpublished/semantic-layer", route => fulfillJson(route, {draft_layer_json:"# 別の下書き",draft_revision:null,draft_etag:"draft",published_layer_json:"",published_revision:null}));
  await page.goto("/ontology-build?profile=default");
  await page.getByTestId("ontology-view-fetch").click();
  const panel = page.locator("#ontology-query-playground-panel");
  await panel.getByTestId("ontology-playground-question").fill("公開版の顧客");
  await chooseSelectFieldOption(page.locator("#ontology-build-profile"), "unpublished");
  await page.getByTestId("ontology-view-fetch").click();
  await expect(panel.getByText("公開済みオントロジーがまだありません", {exact:true})).toBeVisible();
  await expect(panel.locator(".react-flow")).toHaveCount(0);
  await expect(panel.getByTestId("ontology-playground-question")).toHaveCount(0);
  await chooseSelectFieldOption(page.locator("#ontology-build-profile"), "default");
  await page.getByTestId("ontology-view-fetch").click();
  await expect(panel.getByTestId("ontology-playground-question")).toHaveValue("");
});

test("ノード種別は共有バッジで長い日本語名を欠けずに表示する", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockApi(page, { ontologyGraph: semanticLayerGraph });
  await page.goto("/ontology-build?profile=default");
  await page.getByTestId("ontology-view-fetch").click();
  const playground = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await openCardGraph(page, playground);
  for (const width of testInfo.project.name === "desktop" ? [1280, 1920] : [375]) {
    await page.setViewportSize({ width, height: 1000 });
    for (const theme of ["light", "dark"]) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      for (const [id, label] of [["object", "業務概念"], ["property", "属性"]]) {
        await playground.getByRole("combobox", { name: "概念の種類", exact: true }).selectOption(id === "object" ? "business_entity" : "property");
        const card = playground.getByTestId(`ontology-node-card-${id}`);
        const badge = card.getByTestId("ontology-node-kind-label").locator("[data-status-variant]");
        await expect(badge).toHaveText(label);
        await expect(badge).toHaveAttribute("data-status-variant", "info");
        const geometry = await badge.evaluate(element => {
          const box = element.getBoundingClientRect();
          const card = element.closest("[data-ontology-node-kind]")!.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(element);
          const text = range.getBoundingClientRect();
          return {
            clipped: element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight,
            fits: text.left >= box.left && text.right <= box.right && text.top >= box.top && text.bottom <= box.bottom,
            inside: box.left >= card.left && box.right <= card.right && box.top >= card.top && box.bottom <= card.bottom,
            opacity: getComputedStyle(element.parentElement!).opacity,
          };
        });
        expect(geometry).toEqual({ clipped: false, fits: true, inside: true, opacity: "1" });
        await playground.getByTestId("ontology-playground-graph-region").screenshot({ path: testInfo.outputPath(`node-kind-${id}-${width}-${theme}.png`) });
      }
      await expectNoHorizontalScroll(page);
      await playground.getByTestId("ontology-playground-graph-region").screenshot({ path: testInfo.outputPath(`node-kind-badges-${width}-${theme}.png`) });
    }
  }
  await playground.getByRole("combobox", { name: "概念の種類", exact: true }).selectOption("business_entity");
  const object = playground.locator('.react-flow__node[data-id="object"]');
  await object.focus();
  await page.keyboard.press("Enter");
  await closeInspector(page);
  await expect(object).toBeFocused();
});

// 線（リンク型）の詳細は、ノードと同じ右（375px ではグラフの上）の詳細のパネルに出す（#1788）。
const linkTypeOntologyGraph = {
  nodes: [
    {
      id: "project",
      kind: "object_type",
      business_name_ja: "プロジェクト",
      technical_name: "ADB_APP_USER.PROJECT",
      review_status: "approved",
      validation_status: "passed",
      metadata: {
        definition: {
          kind: "object_type",
          api_name: "project",
          name_ja: "プロジェクト",
          primary_key: ["project_id"],
          lifecycle_ja: "",
          implements: [],
        },
      },
    },
    {
      id: "department",
      kind: "object_type",
      business_name_ja: "部門",
      technical_name: "ADB_APP_USER.DEPARTMENT",
      review_status: "approved",
      validation_status: "passed",
    },
  ],
  edges: [
    {
      id: "project-department",
      kind: "link_type",
      source_node_id: "project",
      target_node_id: "department",
      relationship_name_ja: "プロジェクト所属部門",
      cardinality: "many_to_one",
      review_status: "approved",
      validation_status: "passed",
      metadata: {
        definition: {
          kind: "link_type",
          api_name: "project_department",
          name_ja: "プロジェクト所属部門",
          source: "project",
          target: "department",
          inverse_name_ja: "部門所属プロジェクト",
          cardinality: "many_to_one",
          optional: false,
          join_expression_sql:
            "ADB_APP_USER.PROJECT.DEPARTMENT_ID = ADB_APP_USER.DEPARTMENT.DEPARTMENT_ID",
          intermediary_object: "",
          valid_time_ja: "",
          mappings: [],
          missing_information_ja: [],
          evidence: [
            {
              source_id: "schema",
              locator: "FK_PROJECT_DEPARTMENT",
              source_kind: "database",
              source_sha256: "",
              verified: true,
            },
          ],
        },
      },
    },
  ],
};

test("線をクリックすると関係の詳細をノードと同じ詳細のパネルに出し、グラフの上には出さない (#1788)", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await mockApi(page, { ontologyGraph: linkTypeOntologyGraph });
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();
  const playground = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await playground.scrollIntoViewIfNeeded();
  await openCardGraph(page, playground);

  await openInspector(page);
  const details = page.getByTestId("ontology-selection-details-panel");
  const inspector = page.getByTestId("ontology-playground-inspector");
  await expect(inspector.getByRole("heading", { name: "詳細", exact: true })).toBeVisible();
  await expect(details).toContainText("グラフのノードか関係の線を選ぶと");

  await closeInspector(page);
  const edge = playground.locator('.react-flow__edge[data-id="project-department"]');
  await expect(edge).toHaveCount(1);
  await clickOntologyEdge(page, edge);

  // 種類と名前は見出しだけに出し、本文では繰り返さない（#7143）。
  await expect(inspector.getByRole("heading", { name: "プロジェクト所属部門", exact: true })).toBeVisible();
  await expect(inspector.getByText("リンク型（Link Type）", { exact: true })).toHaveCount(1);
  const edgeDetails = details.getByTestId("ontology-edge-details");
  await expect(edgeDetails).not.toContainText("リンク型（Link Type）");
  // 関係を理解するのに要る項目（結合のキー・起点・終点・多重度）を先に出す。
  const labels = await edgeDetails.locator("dl > div > dt").allTextContents();
  expect(labels.slice(0, 4)).toEqual([
    "結合のキー（Join Key）",
    "起点（Source）",
    "終点（Target）",
    "多重度（Cardinality）",
  ]);
  await expect(edgeDetails).toContainText(
    "ADB_APP_USER.PROJECT.DEPARTMENT_ID = ADB_APP_USER.DEPARTMENT.DEPARTMENT_ID"
  );
  await expect(edgeDetails).toContainText("N:1");
  await expect(edgeDetails).toContainText("部門所属プロジェクト");
  // 値の無い項目（未設定）は出さない。
  await expect(edgeDetails).not.toContainText("未設定");
  await expect(edgeDetails).not.toContainText("中間のオブジェクト型");
  await expect(edgeDetails).not.toContainText("有効期間");
  // グラフの上（質問の欄の下）には出さない。
  await expect(page.getByText("逆向きの名前（Inverse Name）")).toHaveCount(1);
  await expect(playground.getByRole("region", { name: "リンク型（Link Type）" })).toHaveCount(0);

  // 詳細のパネルは、ノードの詳細と同じ所（desktop は右、375px は下部シート）にある。
  const graphBox = await playground.getByTestId("ontology-playground-graph-region").boundingBox();
  const detailsBox = await details.boundingBox();
  expect(graphBox).not.toBeNull();
  expect(detailsBox).not.toBeNull();
  if ((page.viewportSize()?.width ?? 0) >= 1280) {
    expect(detailsBox!.x).toBeGreaterThanOrEqual(graphBox!.x + graphBox!.width);
  } else {
    await expect(page.getByRole("dialog").getByTestId("ontology-edge-details")).toBeVisible();
  }
  await expectNoHorizontalScroll(page);
  await details.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("edge-details.png") });

  // ノードのクリックは今どおりノードの詳細を出す。
  await closeInspector(page);
  await playground.getByTestId("ontology-node-card-project").click();
  await expect(inspector.getByRole("heading", { level: 3, name: "プロジェクト", exact: true })).toBeVisible();
  await expect(details.getByTestId("ontology-edge-details")).toHaveCount(0);
  await expect(details).toContainText("主キー（Primary Key）");
  await expect(details).not.toContainText("ライフサイクル");
  await expect(details).not.toContainText("未設定");
  await details.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("node-details.png") });
});

test("範囲合わせの動きの途中で詳細を開いても、図は動きの行き先で止まり、ノードが操作の列に隠れない (#7315)", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "図の横に詳細が開くのは広い幅だけ");
  await mockApi(page, { ontologyGraph: linkTypeOntologyGraph });
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();
  const playground = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await playground.scrollIntoViewIfNeeded();
  // 動きの始まり（倍率 1・位置 0 から外れた直後）に合わせて「詳細」を押す。画面の外から押すと、動きの間に間に合わない。
  await page.evaluate(() => {
    const timer = window.setInterval(() => {
      const view = document.querySelector<HTMLElement>('[data-testid="ontology-graph-canvas"] .react-flow__viewport');
      if (!view || new DOMMatrix(view.style.transform).isIdentity) return;
      window.clearInterval(timer);
      [...document.querySelectorAll("button")].find((button) => button.textContent?.trim() === "詳細")?.click();
    }, 4);
  });
  await openCardGraph(page, playground);
  await expect(page.getByTestId("ontology-playground-inspector")).toBeVisible();
  // 読める縮尺で、図の上下の中ほど（操作の列より下）に収まる。
  const node = playground.getByTestId("ontology-node-card-project");
  await expect.poll(async () => {
    const [card, controls] = [await node.boundingBox(), await playground.getByTestId("ontology-graph-reset-layout").locator("..").boundingBox()];
    return card!.y - (controls!.y + controls!.height);
  }).toBeGreaterThan(0);
  await page.screenshot({ path: testInfo.outputPath("fit-interrupted.png") });
  await node.click();
  await expect(page.getByTestId("ontology-playground-inspector").getByRole("heading", { level: 3, name: "プロジェクト", exact: true })).toBeVisible();
});

// 決定 D-7178 を確かめる。
test("256 節点の全体は最初から全部を出し（#7178）、開いた直後は名前を読める縮尺で、全体表示は図の全体を収める", { tag: "@responsive" }, async ({ page }, info) => {
  test.setTimeout(75000);
  const synthetic = Array.from({ length: 256 }, (_, i) => ({
    id: "n" + i, kind: "table", business_name_ja: "合成の対象 " + i, technical_name: "T_" + i,
    review_status: "approved", validation_status: "passed",
  }));
  const links = synthetic.slice(1).map((n, i) => ({
    id: "r" + i, kind: "join", source_node_id: "n0", target_node_id: n.id,
    relationship_name_ja: "合成の参照", cardinality: "one_to_many", join_conditions: [],
  }));
  links.push(...["second", "third", "reverse"].map((id) => ({
    ...links[0], id, relationship_name_ja: id, source_node_id: id === "reverse" ? "n1" : "n0",
    target_node_id: id === "reverse" ? "n0" : "n1",
  })));
  await mockApi(page, { ontologyGraph: { nodes: synthetic, edges: links } });
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();
  const area = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await openGraphIfCollapsed(page, area);
  // 全体の表示は Cytoscape の探索の画布（#5922）。canvas の中は属性で数える。
  const canvas = area.getByTestId("ontology-concept-graph-canvas");
  const count = (key: "graphNodes" | "graphEdges" | "graphZoom") => canvas.evaluate((el, name) => Number((el as HTMLElement).dataset[name] ?? 0), key);
  // 応答の数（300 件）を超えないので、隣接 255 件も最初から全部を出し、続きの操作は出さない。
  await expect.poll(() => count("graphNodes")).toBe(256);
  await expect(area.getByTestId("ontology-graph-more")).toHaveCount(0);
  // 開いた直後は節点の名前を読める縮尺（0.65 以上）で表示する。その縮尺で収まらない図（狭い画面など）は中央を
  // 表示し、下の「グラフ全体を表示」で全体を収める（#5973。収まる図は開いた直後から全体が収まる。#5953）。
  const contained = () => canvas.evaluate((el) => (el as HTMLElement).dataset.graphContained);
  await expect.poll(() => count("graphZoom")).toBeGreaterThanOrEqual(0.65);
  await expect(area.getByTestId("ontology-concept-graph-node-kinds")).toContainText("物理表・ビュー 256");
  await expect(area.getByTestId("ontology-neighbors")).toHaveCount(0);
  // 図内検索で n0 を選ぶ。
  await area.getByTestId("ontology-graph-search").fill("合成の対象 0");
  await area.getByTestId("ontology-graph-search-next").click();
  await expect(area.getByTestId("ontology-graph-selection-announcement")).toContainText("合成の対象 0");
  await canvas.focus();
  // 右クリック（Shift+F10）のメニュー。隣は全部出ているので、折りたたみだけがある。
  await page.keyboard.press("Shift+F10");
  const menu = area.getByRole("menu", { name: "ノードの操作" });
  await expect(menu.getByRole("menuitem", { name: /展開を折りたたむ/ })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /関係の種類を選んで展開/ })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: "選択したノードだけ残す" })).toBeVisible();
  await page.keyboard.press("Escape");
  // 全体表示は図の全体を画布に収める（探索の画布は手で縮める下限まで縮めてよい。#5953。表のカードの図は読める縮尺のまま）。
  await area.getByRole("button", { name: "図全体を収める", exact: true }).click();
  await expect.poll(contained).toBe("true");
  expect(await count("graphZoom")).toBeGreaterThanOrEqual(0.1);
  if (process.env.GRAPH_ACCEPTANCE_DIR) await canvas.screenshot({ path: process.env.GRAPH_ACCEPTANCE_DIR + "/" + info.project.name + "-ontology-256.png" });
  // 物理 ER は表のカード（React Flow）で、隣接をまとめて隠さない。
  await ontologyViewTab(area, "物理 ER").click();
  await expect(area.locator(".react-flow")).toBeVisible();
  await expect(area.getByTestId("ontology-group-point")).toHaveCount(0);
  await ontologyViewTab(area, "全体").click();
  await expect(area.getByTestId("ontology-concept-graph-canvas")).toBeVisible();
});

// 決定 D-7178 を確かめる。
test("全体が最初の数を超えると表を先に出し、「さらに展開」で足し、上限に達すると折りたたみを案内する（#7178）", { tag: "@responsive" }, async ({ page }) => {
  const tables = Array.from({ length: 3 }, (_, t) => ({ id: `t${t}`, kind: "table", business_name_ja: `合成の表 ${t}`, technical_name: `T_${t}`, review_status: "approved" }));
  const columns = tables.flatMap((table, t) => Array.from({ length: 10 }, (_, c) => ({ id: `${table.id}-c${c}`, kind: "column", business_name_ja: `合成の列 ${t}-${c}`, technical_name: `T_${t}.C_${c}`, review_status: "approved" })));
  const links = columns.map((column) => ({ id: `k-${column.id}`, kind: "physical_contains", source_node_id: column.id.slice(0, 2), target_node_id: column.id, relationship_name_ja: "列" }));
  await mockApi(page, { ontologyGraph: { nodes: [...columns, ...tables], edges: links, display_limits: { initial: 12, expand: 8, max: 24 } } });
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();
  const area = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await openGraphIfCollapsed(page, area);
  await ontologyViewTab(area, "全体").click();
  const canvas = area.getByTestId("ontology-concept-graph-canvas");
  const count = () => canvas.evaluate((el) => Number(el.dataset.graphNodes ?? 0));
  const kinds = area.getByTestId("ontology-concept-graph-node-kinds");
  await expect.poll(count).toBe(12);
  await expect(kinds).toContainText("物理表・ビュー 3");
  await expect(area.getByTestId("ontology-graph-details-toggle")).toBeChecked();
  const more = area.getByTestId("ontology-graph-more");
  await expect(more).toHaveText("さらに展開（残り 21 件）");
  const positions = () => canvas.evaluate((el) => {
    const cy = (el.firstElementChild as HTMLElement & { _cyreg?: { cy: { nodes: () => { map: <T>(f: (node: { id: () => string; position: () => { x: number; y: number } }) => T) => T[] } } } })._cyreg!.cy;
    const at = new Map(cy.nodes().map((node) => [node.id(), { ...node.position() }]));
    const origin = at.get("t0")!;
    return Object.fromEntries([...at].map(([id, p]) => [id, [Math.round(p.x - origin.x), Math.round(p.y - origin.y)]]));
  });
  const before = await positions();
  await more.click();
  await expect.poll(count).toBe(20);
  // 足しても、前からあるノードどうしの位置は変わらない。
  expect(await positions()).toMatchObject(before);
  await expect(more).toHaveText("さらに展開（残り 13 件）");
  await expect(more).toBeFocused();
  // 上限の 24 件で止まり、残りの数と続け方を示す。フォーカスは図へ移る。
  await more.click();
  await expect.poll(count).toBe(24);
  await expect(more).toHaveCount(0);
  await expect(area.getByTestId("ontology-graph-full")).toHaveText("図の上限の 24 件です（残り 9 件）。展開を折りたたむと、続きを表示できます。");
  await expect(canvas).toBeFocused();
  await expectNoHorizontalScroll(page);
  // 表 0 の列 10 件を折りたたむと、まだ出していない列から足せる。
  await area.getByTestId("ontology-graph-search").fill("合成の表 0");
  await area.getByTestId("ontology-graph-search-next").click();
  await canvas.focus();
  await page.keyboard.press("Shift+F10");
  await area.getByRole("menuitem", { name: "展開を折りたたむ" }).click();
  await expect.poll(count).toBe(14);
  await expect(more).toHaveText("さらに展開（残り 19 件）");
  await more.click();
  await expect.poll(count).toBe(22);
  // 表 0 の列は、Enter の展開で戻せる（上限まで）。
  await canvas.focus();
  await page.keyboard.press("Enter");
  await expect.poll(count).toBe(24);
  // 物理 ER は列を畳んだままで、続きの操作を持たない。
  await ontologyViewTab(area, "物理 ER").click();
  await expect(area.locator(".react-flow__node")).toHaveCount(3);
  await expect(area.getByTestId("ontology-graph-details-toggle")).not.toBeChecked();
});

test.describe("概念図の全体で、最初の数の外のノードを操作する（#7178）", { tag: "@responsive" }, () => {
  const table = (id: string) => ({ id, kind: "table", business_name_ja: `合成の表 ${id}`, technical_name: id, review_status: "approved" });
  const column = (id: string) => ({ id, kind: "column", business_name_ja: `合成の列 ${id}`, technical_name: id, review_status: "approved" });
  const edge = (source: string, target: string, kind: string) => ({ id: `${source}-${target}`, kind, source_node_id: source, target_node_id: target, relationship_name_ja: kind });
  // 最初に出るのは表 A だけ。表 A には表 B と列 A1〜A3 が、表 C には列 C1・C2 がつながる。
  const graph = {
    nodes: [table("A"), table("B"), table("C"), ...["A1", "A2", "A3", "C1", "C2"].map(column)],
    edges: [edge("A", "B", "foreign_key"), ...["A1", "A2", "A3"].map((id) => edge("A", id, "physical_contains")), ...["C1", "C2"].map((id) => edge("C", id, "physical_contains"))],
    display_limits: { initial: 1, expand: 10, max: 20 },
  };
  async function open(page: Page) {
    await mockApi(page, { ontologyGraph: graph });
    await page.goto("/ontology-build?profile=default");
    await page.getByRole("button", { name: "情報を取得", exact: true }).click();
    const area = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
    await openGraphIfCollapsed(page, area);
    await ontologyViewTab(area, "全体").click();
    const canvas = area.getByTestId("ontology-concept-graph-canvas");
    const count = () => canvas.evaluate((el) => Number(el.dataset.graphNodes ?? 0));
    await expect.poll(count).toBe(1);
    /** 図内の検索で選び、検索を消す（選択だけで図に出ている状態にする）。 */
    const select = async (name: string) => {
      await area.getByTestId("ontology-graph-search").fill(name);
      await area.getByTestId("ontology-graph-search-next").click();
      await expect(area.getByTestId("ontology-graph-selection-announcement")).toContainText(name);
      await area.getByTestId("ontology-graph-search").fill("");
      await canvas.focus();
    };
    return { area, canvas, count, select, menu: area.getByRole("menu") };
  }

  test("選択だけで出ているノードを展開すると、選択を外しても残る", async ({ page }) => {
    const { count, select } = await open(page);
    await select("合成の表 C");
    await expect.poll(count).toBe(2);
    await page.keyboard.press("Enter");
    await expect.poll(count).toBe(4);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    expect(await count()).toBe(4);
  });

  test("選択だけで出ているノードだけを残すと、選択を外しても残る", async ({ page }) => {
    const { area, count, select, menu } = await open(page);
    await select("合成の表 C");
    await page.keyboard.press("Shift+F10");
    await menu.getByRole("menuitem", { name: "選択したノードだけ残す" }).click();
    await expect.poll(count).toBe(1);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    expect(await count()).toBe(1);
    await expect(area.getByTestId("ontology-graph-more")).toHaveText("さらに展開（残り 7 件）");
  });

  test("検索の一致から残したノードは検索を消しても残り、外したノードは次の検索で出る", async ({ page }) => {
    const { area, canvas, count, menu } = await open(page);
    const search = area.getByTestId("ontology-graph-search");
    await search.fill("合成の列");
    await expect.poll(count).toBe(6);
    await area.getByTestId("ontology-graph-search-next").click();
    await canvas.focus();
    await page.keyboard.press("Shift+F10");
    await menu.getByRole("menuitem", { name: "選択したノードだけ残す" }).click();
    await expect.poll(count).toBe(1);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    expect(await count()).toBe(1);
    await search.fill("");
    await page.waitForTimeout(300);
    expect(await count()).toBe(1);
    await search.fill("合成の表");
    await expect.poll(count).toBe(4);
  });

  test("選んだノードを外すと、図から消える", async ({ page }) => {
    const { count, select, menu } = await open(page);
    await select("合成の表 C");
    await expect.poll(count).toBe(2);
    await page.keyboard.press("Shift+F10");
    await menu.getByRole("menuitem", { name: "このノードを外す" }).click();
    await expect.poll(count).toBe(1);
    await page.waitForTimeout(300);
    expect(await count()).toBe(1);
  });

  test("関係の種類を選んで展開すると、その種類の隣だけが増え、残りがある間は「展開できます」と読み上げる", async ({ page }) => {
    const { area, count, select, menu } = await open(page);
    const kinds = area.getByTestId("ontology-concept-graph-node-kinds");
    const spoken = area.getByTestId("ontology-concept-graph-announcement");
    await select("合成の表 A");
    await page.keyboard.press("Shift+F10");
    await menu.getByRole("menuitem", { name: "関係の種類を選んで展開" }).click();
    await expect(menu.getByRole("menuitem")).toHaveCount(2);
    await menu.getByRole("menuitem", { name: "外部キー" }).click();
    await expect.poll(count).toBe(2);
    await expect(kinds).toContainText("物理表・ビュー 2");
    await expect(kinds).not.toContainText("属性・列");
    // 表 B は表 A にだけつながるので折りたためるが、列が残っているので「展開できます」。
    await select("合成の表 A");
    await expect(spoken).toContainText("展開できます");
    await page.keyboard.press("Enter");
    await expect.poll(count).toBe(5);
    await select("合成の表 A");
    await expect(spoken).toContainText("展開済み");
  });

  test("物理 ER の凡例で外した種類は、全体では隠さず、物理 ER に戻ると外れたまま", async ({ page }) => {
    const { area, count } = await open(page);
    await ontologyViewTab(area, "物理 ER").click();
    await expect(area.locator(".react-flow__node")).toHaveCount(3);
    await area.getByTestId("ontology-graph-legend").getByRole("button", { name: "物理表・ビュー" }).click();
    await expect(area.locator(".react-flow__node")).toHaveCount(0);
    await ontologyViewTab(area, "全体").click();
    await expect.poll(count).toBe(1);
    await expect(area.getByTestId("ontology-graph-more")).toHaveText("さらに展開（残り 7 件）");
    await ontologyViewTab(area, "物理 ER").click();
    await expect(area.locator(".react-flow__node")).toHaveCount(0);
  });
});

test("確認欄は図と下端が揃い、絞り込み・戻り先を保ち、明示したときだけ全体へ移る", { tag: "@responsive" }, async ({ page }) => {
  await mockApi(page);
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();
  const area = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await openGraphIfCollapsed(page, area);
  await ontologyViewTab(area, "物理 ER").click();
  const inspector = await openInspector(page);
  const tabs = inspector.getByRole("tablist");
  const detail = tabs.getByRole("tab", { name: "概要" });
  await expect(detail).toHaveAttribute("aria-selected", "true");
  if (page.viewportSize()!.width >= 1280) {
    const surface = area.getByTestId("ontology-graph-canvas");
    await expect.poll(async () => Math.abs(await surface.evaluate(el => el.getBoundingClientRect().bottom)
      - await inspector.evaluate(el => el.getBoundingClientRect().bottom))).toBeLessThan(1);
  }
  await inspector.getByTestId("ontology-inspector-node-e1").click();
  await detail.focus();
  await detail.press("ArrowRight");
  await expect(tabs.getByRole("tab", { name: /関係一覧/ })).toHaveAttribute("aria-selected", "true");
  const filter = inspector.getByRole("checkbox", { name: /顧客/ });
  await filter.check();
  const cards = inspector.getByTestId("ontology-inspector-relationship-list").getByRole("button");
  await expect(cards).toHaveCount(relationshipRows.filter(row => [row.source_node_id, row.target_node_id].includes("e1")).length);
  const body = inspector.getByTestId("ontology-inspector-scroll");
  await cards.last().scrollIntoViewIfNeeded();
  const position = await body.evaluate(el => el.scrollTop);
  expect(position).toBeGreaterThan(0);
  await cards.last().click();
  await expect(inspector.getByText("現在の図にはこの関係が表示されていません。")).toBeVisible();
  await inspector.getByRole("button", { name: "関係一覧に戻る" }).click();
  await expect(filter).toBeChecked();
  // 見出しの高さは選んだものの補足の有無で変わるので、末尾までしか送れないときは末尾に戻る（#7143）。
  await expect.poll(() => body.evaluate((el, top) => Math.abs(el.scrollTop - Math.min(top, el.scrollHeight - el.clientHeight)), position)).toBeLessThanOrEqual(1);
  await cards.last().click();
  await inspector.getByRole("button", { name: "全体で表示" }).click();
  await expect(ontologyViewTab(area, "全体")).toHaveAttribute("aria-selected", "true");
  await expect(area.getByTestId("ontology-concept-graph-canvas")).toBeVisible();
  if (page.viewportSize()!.width < 1280) await expect(inspector).toBeHidden();
  await openInspector(page);
  await expect(inspector.getByRole("button", { name: "関係一覧に戻る" })).toBeVisible();
  await expect(inspector.getByText("現在の図にはこの関係が表示されていません。")).toHaveCount(0);
});

test("詳細は選ぶまで閉じ、選ぶと開き、選択を外しても開いたままで、閉じるとフォーカスが「詳細」へ戻る (#7143)", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "狭い幅はシートで開く（上の試験で確認）");
  await mockApi(page);
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();
  const area = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
  await ontologyViewTab(area, "物理 ER").click();
  const inspector = page.getByTestId("ontology-playground-inspector");
  const toggle = area.getByRole("button", { name: "詳細", exact: true });
  const canvas = area.getByTestId("ontology-graph-canvas");
  await expect(canvas).toBeVisible();
  await expect(inspector).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  const wide = (await canvas.boundingBox())!.width;

  await area.getByTestId("ontology-graph-search").fill("APP.CUSTOMERS.ID");
  await area.getByTestId("ontology-graph-search-next").click();
  await expect(inspector.getByRole("heading", { name: "顧客ID", exact: true })).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect((await canvas.boundingBox())!.width).toBeLessThan(wide - 200);
  // 見出し・タブ・本文の左端がそろう。
  const lefts = await inspector.evaluate((el) => [el.querySelector("h3")!, el.querySelector('[role="tab"]')!, el.querySelector("[data-selection-kind]")!]
    .map((part) => part.getBoundingClientRect().left));
  expect(Math.max(...lefts) - Math.min(...lefts)).toBeLessThanOrEqual(1);

  // 選択を外しても、開いたままで「詳細」に戻る。
  await area.getByTestId("ontology-playground-clear").click();
  await expect(inspector.getByRole("heading", { name: "詳細", exact: true })).toBeVisible();
  await inspector.getByRole("button", { name: "詳細を閉じる", exact: true }).click();
  await expect(inspector).toHaveCount(0);
  await expect(toggle).toBeFocused();
  // 何も選んでいなくても「詳細」で開ける。
  await toggle.click();
  await expect(inspector.getByTestId("ontology-inspector-node-picker")).toBeVisible();
});

test("全画面は図の折りたたみ状態と区別し、画布を下端まで広げる", { tag: "@responsive" }, async ({ page }) => {
  await mockApi(page);
  await page.goto("/ontology-build?profile=default");
  await page.getByRole("button", { name: "情報を取得", exact: true }).click();
  const button = page.getByTestId("graph-fullscreen");
  const graph = page.getByTestId("ontology-playground-graph-region");
  await expect(graph).toBeAttached();
  const visible = await graph.isVisible();
  await button.click();
  await expect(page.locator("[data-graph-screen]")).toBeVisible();
  await expect(graph).toBeVisible();
  const surface = graph.locator(".pr-graph-surface").first();
  await expect(surface).toBeVisible();
  await expect.poll(() => surface.evaluate(el => Math.abs(innerHeight - el.getBoundingClientRect().bottom))).toBeLessThan(36);
  await button.click();
  await expect(page.locator("[data-graph-screen]")).toHaveCount(0);
  await expect(graph).toBeVisible({ visible });
  await expect(button).toBeFocused();
});

test.describe("図の画像比較", { tag: ["@responsive", "@visual"] }, () => {
  test.use({ deviceScaleFactor: 2, reducedMotion: "reduce" });
  test.describe.configure({ retries: 0 });
  for (const theme of ["light", "dark"] as const) {
    test(`ontology ${theme}`, async ({ page, isMobile }) => {
      await page.setViewportSize(visualViewport(isMobile));
      await page.addInitScript((value) => {
        localStorage.setItem("production-ready-suite.ui", JSON.stringify({ state: { theme: value }, version: 0 }));
        Element.prototype.requestFullscreen = () => Promise.reject(new Error());
      }, theme);
      await mockApi(page);
      await page.goto("/ontology-build?profile=default");
      await page.getByRole("button", { name: "情報を取得", exact: true }).click();
      const area = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
      await openGraphIfCollapsed(page, area);
      await ontologyViewTab(area, "全体").click();
      await page.getByTestId("graph-fullscreen").click();
      await expect(area.locator("[data-graph-explorer]").first()).toBeVisible();
      await expect(await openInspector(page)).toBeVisible();
      await expect.poll(() => page.locator("html").evaluate((el) => getComputedStyle(el).colorScheme)).toBe(theme);
      await expect(page.locator("[data-graph-screen]")).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await page.mouse.move(0, 0);
      await area.locator("[data-graph-explorer]").first().evaluate(waitForGraphViewport);
      await area.locator("[data-graph-explorer]").first().evaluate(stabilizeGraph);
      await expect(page).toHaveScreenshot(`ontology-${theme}.png`, visualOptions);
    });
    test(`er ${theme}`, async ({ page, isMobile }) => {
      await page.setViewportSize(visualViewport(isMobile));
      await page.addInitScript((value) => {
        localStorage.setItem("production-ready-suite.ui", JSON.stringify({ state: { theme: value }, version: 0 }));
        Element.prototype.requestFullscreen = () => Promise.reject(new Error());
      }, theme);
      await mockApi(page, { ontologyGraph: erDetailOntologyGraph });
      await page.goto("/ontology-build?profile=default");
      await page.getByRole("button", { name: "情報を取得", exact: true }).click();
      const area = page.getByRole("region", { name: "質問のオントロジー接地確認用グラフ" });
      await openGraphIfCollapsed(page, area);
      await ontologyViewTab(area, "物理 ER").click();
      await page.getByTestId("graph-fullscreen").click();
      await expect(area.locator(".react-flow__node").first()).toBeVisible();
      await area.locator(".react-flow__viewport").evaluate(waitForGraphViewport);
      await area.getByRole("button", { name: "図全体を収める", exact: true }).click();
      await expect(await openInspector(page)).toBeVisible();
      await expect.poll(() => page.locator("html").evaluate((el) => getComputedStyle(el).colorScheme)).toBe(theme);
      await expect(page.locator("[data-graph-screen]")).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await page.mouse.move(0, 0);
      await area.locator(".react-flow__viewport").evaluate(waitForGraphViewport);
      // 動きを減らす設定で土台に transition が付くと、文字の描画が回によって 1px ずれる（#7014）。
      await expect(area.locator(".react-flow__viewport")).toHaveCSS("transition-property", "none");
      await expect(page).toHaveScreenshot(`er-${theme}.png`, visualOptions);
    });
  }
});
