import { withoutFields } from "./_fixture-fields";
import { expect, type Locator, type Page, type Route, test } from "./fixtures/test";
import { findToolbarMisalignment } from "../../../platform/packages/ui/e2e/layout-checks";
import { expectBelowOrigin, expectNoPageOverflow, mockDatabaseReady, mockLocalAuth } from "./_helpers";

// 業務ガイド（#1237）: 検索・回答プロファイルの知識の「業務ガイド」タブ。
// 一覧・作成（文章 / Excel / 自分で入力）・保存・公開・409 の競合・履歴と前の版に戻す・試す（#7229）。
// desktop / mobile（375px）の 2 つの project で動かす。

const envelope = (data: unknown) => ({ data, error_messages: [], warning_messages: [] });
const failure = (status: number, messages: string[]) => ({
  status,
  json: { data: null, error_messages: messages, warning_messages: [] },
});

const profileSummary = {
  id: "bv-1",
  name: "受注サポート",
  description: null,
  status: "ACTIVE",
  knowledge_base_count: 1,
  created_at: "2026-09-25T00:00:00Z",
  updated_at: "2026-09-25T00:00:00Z",
  archived_at: null,
};

const profileDetail = {
  ...profileSummary,
  config: {
    version: 1,
    knowledge_base_ids: ["kb-1"],
    query: { guardrail_policy: null, answer_engine: "grounded" },
  },
  knowledge_bases: [{ id: "kb-1", name: "受注マニュアル" }],
};

type Content = Record<string, unknown> & { title: string };
type Revision = {
  revision: number;
  title: string;
  content_sha256: string;
  published_at: string;
  published_by: string | null;
  rollback_from: number | null;
  content: Content;
};
type Guide = {
  guide_id: string;
  status: "active" | "archived";
  draft_revision: number;
  draft: Content;
  published_revision: number | null;
  revisions: Revision[];
};

function content(title: string, overrides: Partial<Content> = {}): Content {
  return {
    schema_version: 3,
    title,
    when_to_use: "パスワードを忘れたとき",
    questions: [],
    steps: [{ id: "s1", instruction: "本人を確かめる", references: [], cases: [] }],
    handoff: "",
    ...overrides,
  };
}

const ACCOUNT_QUESTION = {
  id: "q1",
  question: "社員ですか、派遣ですか？",
  options: [
    { id: "o1", label: "社員" },
    { id: "o2", label: "派遣" },
  ],
};

/** 公開の履歴に残す版の数（backend の RAG_SUPPORT_GUIDE_MAX_PUBLISHED_REVISIONS の既定。#2356）。 */
const MAX_PUBLISHED_REVISIONS = 5;

/** 業務ガイドの API の状態を持つ mock（ほかの知識の API と検索・回答プロファイルも返す）。 */
class SupportGuideApi {
  guides: Guide[] = [];
  /** 公開を資料の問題で断るか（資料が索引済みになったら false）。 */
  referenceBroken = false;
  /** 次の下書きの保存を 409 にする（ほかの人が先に保存した）。 */
  conflictNext = false;
  /** Excel で読めなかった行の案内。あれば読めた行は 1 件だけにする。 */
  workbookIssues: string[] = [];
  requests: { method: string; path: string; body: unknown }[] = [];
  /** 資料の選択が文書の一覧に渡したナレッジベース（#2749）。 */
  documentQueries: (string | null)[] = [];
  /** 下書きで試したとき、この下書きのガイドで答えたか（#1288）。 */
  tryUsesDraft = true;
  /** 下書きで試す応答を遅らせる時間（ms。処理中の表示を確かめる）。 */
  tryDelayMs = 0;

  detail(guide: Guide) {
    const published = guide.revisions.find((item) => item.revision === guide.published_revision);
    const draftJson = JSON.stringify(guide.draft);
    return {
      guide_id: guide.guide_id,
      search_answer_profile_id: "bv-1",
      status: guide.status,
      title: guide.draft.title,
      draft_revision: guide.draft_revision,
      published_revision: guide.published_revision,
      has_unpublished_changes: !published || JSON.stringify(published.content) !== draftJson,
      updated_at: "2026-10-07T01:00:00Z",
      updated_by: "管理者",
      draft: guide.draft,
      revisions: [...guide.revisions]
        .sort((a, b) => b.revision - a.revision)
        .map(({ content: _content, ...rest }) => rest),
      max_published_revisions: MAX_PUBLISHED_REVISIONS,
    };
  }

  summary(guide: Guide) {
    return withoutFields(this.detail(guide), "draft", "revisions", "max_published_revisions");
  }

  publish(guide: Guide, rollbackFrom: number | null = null) {
    const revision = (guide.revisions.at(-1)?.revision ?? 0) + 1;
    guide.revisions.push({
      revision,
      title: guide.draft.title,
      content_sha256: `sha-${revision}`,
      published_at: `2026-10-0${Math.min(revision, 9)}T02:00:00Z`,
      published_by: "管理者",
      rollback_from: rollbackFrom,
      content: guide.draft,
    });
    guide.published_revision = revision;
    // backend と同じく、公開した版を残して直近の版だけを保存する（番号は振り直さない。#2356）。
    guide.revisions = guide.revisions.slice(-MAX_PUBLISHED_REVISIONS);
  }

  async handle(route: Route) {
    const request = route.request();
    const method = request.method();
    const path = new URL(request.url()).pathname;
    const isJson = (request.headers()["content-type"] ?? "").includes("application/json");
    const body = isJson && request.postData() ? JSON.parse(request.postData() as string) : null;
    const base = "/api/search-answer-profiles/bv-1/support-guides";
    if (path.endsWith("/runtime-knowledge/edit")) {
      this.requests.push({ method, path, body });
      return route.fulfill({ json: envelope({ search_answer_profile_id: "bv-1", terms: [] }) });
    }
    if (!path.startsWith(base)) return this.handleOther(route, path);
    this.requests.push({ method, path, body });
    const rest = path.slice(base.length);
    if (rest === "" && method === "GET") {
      const includeArchived = new URL(request.url()).searchParams.get("include_archived") === "true";
      return route.fulfill({
        json: envelope(
          this.guides
            .filter((guide) => includeArchived || guide.status === "active")
            .map((guide) => this.summary(guide)),
        ),
      });
    }
    if (rest === "" && method === "POST") {
      const guide: Guide = {
        guide_id: `guide-${this.guides.length + 1}`,
        status: "active",
        draft_revision: 1,
        draft: body.draft,
        published_revision: null,
        revisions: [],
      };
      this.guides.push(guide);
      return route.fulfill({ status: 201, json: envelope(this.detail(guide)) });
    }
    if (rest === "/import/process/workbook") {
      // 手順を書いた Excel（#2397）。列を選んでいれば選んだ列で読んだ行を返す。
      const chosen = (request.postData() ?? "").includes('name="process_column"');
      const rows = chosen
        ? [
            { row: 2, question: "", process: "設定画面 A を開く" },
            { row: 3, question: "", process: "画面 B から出力する" },
            { row: 4, question: "", process: "読めない文" },
          ]
        : [];
      return route.fulfill({
        json: envelope({
          file_name: "process.xlsx",
          sheets: [
            {
              name: "手順",
              columns: [
                { index: 0, letter: "A", header: "番号" },
                { index: 1, letter: "B", header: "手順の文章" },
              ],
              row_count: 3,
            },
          ],
          sheet: chosen ? "手順" : null,
          rows: this.workbookIssues.length > 0 ? rows.slice(0, 1) : rows,
          issues: this.workbookIssues,
          max_rows: 30,
          truncated: false,
          next_start_row: null,
        }),
      });
    }
    if (rest === "/import/process/preview") {
      const rows = body.rows as { row: number; process: string }[];
      return route.fulfill({
        json: envelope({
          items: rows.map((row, index) =>
            index === 2
              ? { row: row.row, content: null, notes: ["手順を読み取れませんでした。"] }
              : {
                  row: row.row,
                  content: content(`下書き ${index + 1}`, {
                    steps: [{ id: "s1", instruction: row.process, references: [], cases: [] }],
                  }),
                  notes: index === 0 ? ["資料「資料 B」が見つかりません。資料を選んでください。"] : [],
                },
          ),
        }),
      });
    }
    const match = /^\/([^/]+)(\/.*)?$/.exec(rest);
    const guide = this.guides.find((item) => item.guide_id === match?.[1]);
    if (!guide) return route.fulfill(failure(404, ["業務ガイドが見つかりません。"]));
    const action = match?.[2] ?? "";
    if (action === "" && method === "GET") return route.fulfill({ json: envelope(this.detail(guide)) });
    if (action === "" && method === "PUT") {
      if (this.conflictNext || body.base_revision !== guide.draft_revision) {
        this.conflictNext = false;
        guide.draft = content("別の人が直したタイトル");
        guide.draft_revision += 1;
        return route.fulfill(
          failure(409, [
            `読み込んだ後にほかの人が業務ガイドを保存しました。最新の内容（版 ${guide.draft_revision}）を読み込み直してから保存してください。`,
          ]),
        );
      }
      guide.draft = body.draft;
      guide.draft_revision += 1;
      return route.fulfill({ json: envelope(this.detail(guide)) });
    }
    if (action === "/try") {
      // 下書きで試す（#1288）。公開の版・下書きは変えない。
      if (body.draft_revision !== guide.draft_revision) {
        return route.fulfill(
          failure(409, [
            `読み込んだ後にほかの人が業務ガイドを保存しました。最新の内容（版 ${guide.draft_revision}）を読み込み直してから試してください。`,
          ]),
        );
      }
      if (this.tryDelayMs) await new Promise((resolve) => setTimeout(resolve, this.tryDelayMs));
      return route.fulfill({
        json: envelope({
          trace_id: "guide-preview-0001",
          guide_id: guide.guide_id,
          draft_revision: guide.draft_revision,
          published_revision: guide.published_revision,
          guide_used: this.tryUsesDraft,
          guide: this.tryUsesDraft
            ? {
                guide_id: guide.guide_id,
                revision: guide.draft_revision,
                title: guide.draft.title,
                decision: "branch",
                known_conditions: [
                  { id: "guide:guide-1:q1", label: "社員ですか、派遣ですか？", value: "社員", source: "question" },
                ],
                unknown_conditions: [{ id: "guide:guide-1:q2", label: "画面に入れますか？" }],
                draft: true,
              }
            : null,
          outcome: "answered",
          notice: "変更前に管理窓口へ確認してください。",
          answer: "社員の場合は、ポータルの「パスワードを忘れた」から再設定します。",
          citations: [
            {
              document_id: "doc-1",
              chunk_id: "doc-1:c1",
              text: "パスワードを忘れた場合は、ログイン画面のリンクから再設定する。",
              score: 0.91,
              rerank_score: null,
              file_name: "運用手順書.pdf",
              category_name: null,
              metadata: {},
            },
          ],
          clarifications: [],
          elapsed_ms: 4200,
        }),
      });
    }
    if (action === "/publish") {
      if (this.referenceBroken) {
        return route.fulfill(
          failure(422, ["次を直してから公開してください。", "手順 1 の資料「運用手順書」は、索引が済んでいません。"]),
        );
      }
      this.publish(guide);
      return route.fulfill({ json: envelope(this.detail(guide)) });
    }
    const revisionMatch = /^\/revisions\/(\d+)$/.exec(action);
    if (revisionMatch) {
      const revision = guide.revisions.find((item) => item.revision === Number(revisionMatch[1]));
      return revision
        ? route.fulfill({ json: envelope(revision) })
        : route.fulfill(failure(404, ["業務ガイドが見つかりません。"]));
    }
    if (action === "/rollback") {
      const target = guide.revisions.find((item) => item.revision === body.revision);
      if (!target) return route.fulfill(failure(404, ["業務ガイドが見つかりません。"]));
      // 下書きを置き換えるので、読み込んだ下書きの版を照合する（#1278）。
      if (this.conflictNext || body.base_revision !== guide.draft_revision) {
        this.conflictNext = false;
        guide.draft = content("別の人が直したタイトル");
        guide.draft_revision += 1;
        return route.fulfill(
          failure(409, [
            `読み込んだ後にほかの人が業務ガイドを保存しました。最新の内容（版 ${guide.draft_revision}）を読み込み直してから戻してください。`,
          ]),
        );
      }
      guide.draft = target.content;
      guide.draft_revision += 1;
      this.publish(guide, target.revision);
      return route.fulfill({ json: envelope(this.detail(guide)) });
    }
    if (action === "/archive" || action === "/restore") {
      guide.status = action === "/archive" ? "archived" : "active";
      return route.fulfill({ json: envelope(this.detail(guide)) });
    }
    return route.fulfill(failure(404, ["見つかりません。"]));
  }

  handleOther(route: Route, path: string) {
    if (path.endsWith("/approved-faq")) {
      return route.fulfill({ json: envelope({ search_answer_profile_id: "bv-1", enabled: true, records: [] }) });
    }
    if (path.endsWith("/bv-1")) return route.fulfill({ json: envelope(profileDetail) });
    return route.fulfill({
      json: envelope({ items: [profileSummary], total: 1, limit: 50, offset: 0, has_next: false }),
    });
  }
}

/** 資料に選ぶ文書（#2749）。kb-1（プロファイルのナレッジベース）の文書だけを候補に返す。 */
const referenceDocuments = [
  { id: "doc-1", file_name: "運用手順書", knowledge_base_ids: ["kb-1"] },
  { id: "doc-a", file_name: "文書 A.pdf", knowledge_base_ids: ["kb-1"] },
  { id: "doc-b", file_name: "画面の説明", knowledge_base_ids: ["kb-1"] },
  { id: "doc-s", file_name: "一覧 A.xlsx", knowledge_base_ids: ["kb-1"] },
  { id: "doc-x", file_name: "ほかの文書.pdf", knowledge_base_ids: ["kb-2"] },
].map((document) => ({
  id: document.id,
  file_name: document.file_name,
  status: "INDEXED",
  category_name: null,
  uploaded_at: "2026-10-01T00:00:00Z",
  knowledge_bases: document.knowledge_base_ids.map((id) => ({ id, name: id })),
}));

/** 資料を選んで足すシート（ナレッジベースの「文書を追加」と同じ部品。#5279）を開き、文書名で選んで足す。 */
async function pickReferenceDocuments(
  page: Page,
  container: Locator,
  addButton: string,
  names: string[],
) {
  const opener = container.getByRole("button", { name: addButton, exact: true });
  await opener.click();
  const sheet = page.getByRole("dialog");
  const listbox = sheet.getByRole("listbox", { name: "追加する文書の候補" });
  for (const name of names) await listbox.getByRole("option", { name }).click();
  await sheet.getByRole("button", { name: `${names.length} 件を追加` }).click();
  // 足したらシートを閉じ、開いたボタンへフォーカスを戻す。
  await expect(sheet).toBeHidden();
  await expect(opener).toBeFocused();
}

/** 普段は閉じている「公開の履歴」「試す」を開く。 */
async function openPanel(editor: Locator, name: "公開の履歴" | "試す") {
  await editor.locator("summary").filter({ hasText: name }).click();
}

async function openGuide(page: Page, title = "パスワードの再設定（改訂）") {
  await page.getByRole("button", { name: `${title} を編集` }).click();
  const editor = page.getByTestId("support-guide-editor");
  await expect(editor.getByRole("heading", { name: title })).toBeFocused();
  // 一覧は編集と入れ替わる（一覧の下に編集を開かない。#7229）。
  await expect(page.getByTestId("support-guides-toolbar")).toHaveCount(0);
  return editor;
}

async function openSupportGuides(page: Page, guides: Guide[] = [], setup?: (api: SupportGuideApi) => void) {
  const api = new SupportGuideApi();
  api.guides = guides;
  setup?.(api);
  await mockDatabaseReady(page);
  await mockLocalAuth(page);
  await page.route("**/api/knowledge-bases**", (route) =>
    route.fulfill({ json: envelope({ items: [], total: 0, limit: 50, offset: 0, has_next: false }) }),
  );
  await page.route("**/api/documents?**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    api.documentQueries.push(params.get("knowledge_base_id"));
    const bases = (params.get("knowledge_base_id") ?? "").split(",").filter(Boolean);
    const items = referenceDocuments.filter(
      (document) => bases.length === 0 || document.knowledge_bases.some((kb) => bases.includes(kb.id)),
    );
    return route.fulfill({
      json: envelope({ items, total: items.length, limit: 100, offset: 0, has_next: false }),
    });
  });
  await page.route("**/api/search-answer-profiles**", (route) => api.handle(route));
  await page.goto("/search-answer-profiles?id=bv-1");
  await page.getByRole("tab", { name: "業務ガイド" }).click();
  await expect(page.getByRole("tab", { name: "業務ガイド" })).toHaveAttribute("aria-selected", "true");
  return api;
}

function publishedGuide(): Guide {
  const first = content("パスワードの再設定");
  const second = content("パスワードの再設定（改訂）");
  return {
    guide_id: "guide-1",
    status: "active",
    draft_revision: 3,
    draft: second,
    published_revision: 2,
    revisions: [
      {
        revision: 1,
        title: first.title,
        content_sha256: "sha-1",
        published_at: "2026-10-01T02:00:00Z",
        published_by: "管理者",
        rollback_from: null,
        content: first,
      },
      {
        revision: 2,
        title: second.title,
        content_sha256: "sha-2",
        published_at: "2026-10-02T02:00:00Z",
        published_by: "管理者",
        rollback_from: null,
        content: second,
      },
    ],
  };
}

test("業務ガイドの一覧のツールバーはチップとボタンが同じ高さで並ぶ（#4560）", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await openSupportGuides(page);
  const toolbar = page.getByTestId("support-guides-toolbar");
  await expect(toolbar.getByRole("button", { name: "新しい業務ガイド" })).toBeVisible();
  expect(await findToolbarMisalignment(page)).toEqual([]);
  await toolbar.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("support-guides-toolbar.png") });
});

test("業務ガイドを自分で入力して作り、保存・公開できる", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const api = await openSupportGuides(page);
  await expect(page.getByText("業務ガイドはまだありません")).toBeVisible();
  await page.getByRole("button", { name: "新しい業務ガイド" }).click();
  await page.getByRole("button", { name: "自分で入力する" }).click();
  const editor = page.getByTestId("support-guide-editor");

  // 必須の未入力は送る前に止め、欄の直下に出して最初の欄へフォーカスを移す。
  await editor.getByRole("button", { name: "公開", exact: true }).click();
  await expect(editor.getByText("タイトルを入れてください。")).toBeVisible();
  await expect(editor.getByText("どんなときに使うかを入れてください。")).toBeVisible();
  await expect(editor.getByText("内容を入れてください。")).toBeVisible();
  await expect(editor.getByLabel("タイトル")).toBeFocused();
  expect(api.requests.filter((item) => item.method === "POST")).toHaveLength(0);

  await editor.getByLabel("タイトル").fill("パスワードの再設定");
  await editor.getByLabel("どんなときに使うか").fill("パスワードを忘れたとき");
  const step1 = editor.getByRole("listitem", { name: "手順 1" });
  await step1.getByLabel("内容").fill("本人を確かめる");
  // 確認を足すまでは「この場合だけ」を出さない。
  await expect(step1.getByText("この場合だけ")).toHaveCount(0);

  await editor.getByRole("button", { name: "確認を足す" }).click();
  const question = editor.getByRole("listitem", { name: "確認 1" });
  await question.getByLabel("質問").fill("社員ですか、派遣ですか？");
  await question.getByRole("textbox", { name: "選択肢 1" }).fill("社員");
  await question.getByRole("textbox", { name: "選択肢 2" }).fill("派遣");

  await editor.getByRole("button", { name: "手順を足す" }).click();
  const step2 = editor.getByRole("listitem", { name: "手順 2" });
  await step2.getByLabel("内容").fill("派遣元の窓口を案内する");
  await step2.getByRole("button", { name: "派遣", exact: true }).click();
  await expect(step2.getByRole("button", { name: "派遣", exact: true })).toHaveAttribute("aria-pressed", "true");
  // 空の手順は保存に入れない。
  await editor.getByRole("button", { name: "手順を足す" }).click();
  await editor.getByLabel("人へ引き継ぐ場合").fill("本人を確かめられないとき");
  await expectNoPageOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("support-guide-new.png"), fullPage: true });

  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("下書きを保存しました。")).toBeVisible();
  expect(api.guides[0].draft).toEqual({
    schema_version: 3,
    title: "パスワードの再設定",
    when_to_use: "パスワードを忘れたとき",
    questions: [ACCOUNT_QUESTION],
    steps: [
      { id: "s1", instruction: "本人を確かめる", references: [], cases: [] },
      {
        id: "s2",
        instruction: "派遣元の窓口を案内する",
        references: [],
        cases: [{ question_id: "q1", option_id: "o2" }],
      },
    ],
    handoff: "本人を確かめられないとき",
  });

  // 保存していない変更は、公開の前に保存する。
  await editor.getByLabel("タイトル").fill("パスワードの再設定（社内）");
  await editor.getByRole("button", { name: "公開", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "公開", exact: true }).click();
  await expect(editor.getByText("公開中", { exact: true }).first()).toBeVisible();
  expect(api.guides[0].revisions.at(-1)?.title).toBe("パスワードの再設定（社内）");

  await editor.getByRole("button", { name: "業務ガイドの一覧へ戻る" }).click();
  await expect(page.getByRole("button", { name: "パスワードの再設定（社内） を編集" })).toBeVisible();
});

test("資料を選び、頁かシートと行を入れて保存できる", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const api = await openSupportGuides(page, [publishedGuide()]);
  const editor = await openGuide(page);
  const step = editor.getByRole("listitem", { name: "手順 1" });
  await pickReferenceDocuments(page, step, "資料を足す", ["文書 A.pdf", "一覧 A.xlsx"]);
  // 候補はプロファイルのナレッジベースの文書だけ。
  expect(api.documentQueries.at(-1)).toBe("kb-1");

  await step.getByLabel("頁").fill("五頁");
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect(step.getByText("「3-5, 8」の形で入れてください。")).toBeVisible();
  await expect(step.getByLabel("頁")).toBeFocused();

  await step.getByLabel("頁").fill("３〜５、8");
  // 直した欄のエラーは、保存し直さなくても消える。
  await expect(step.getByText("「3-5, 8」の形で入れてください。")).toHaveCount(0);
  await step.getByLabel("シートと行").fill("品目!2-10");
  await expectNoPageOverflow(page);
  await step.screenshot({ path: testInfo.outputPath("support-guide-references.png") });
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("下書きを保存しました。")).toBeVisible();
  expect((api.guides[0].draft.steps as { references: unknown }[])[0].references).toEqual([
    {
      document_id: "doc-a",
      title: "文書 A.pdf",
      page_ranges: [
        { page_start: 3, page_end: 5 },
        { page_start: 8, page_end: 8 },
      ],
      sheet_ranges: [],
    },
    {
      document_id: "doc-s",
      title: "一覧 A.xlsx",
      page_ranges: [],
      sheet_ranges: [{ sheet_name: "品目", row_start: 2, row_end: 10 }],
    },
  ]);
});

test("公開できない理由は操作の直下に一覧で出し、入力を残す", async ({ page }) => {
  const api = await openSupportGuides(page, [publishedGuide()], (setup) => {
    setup.referenceBroken = true;
  });
  const editor = await openGuide(page);
  await editor.getByLabel("タイトル").fill("直したタイトル");
  await editor.getByRole("button", { name: "公開", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "公開", exact: true }).click();
  const result = page.getByTestId("support-guide-result");
  await expect(result).toContainText("次を直してから公開してください。");
  await expect(result.getByRole("listitem")).toHaveText(["手順 1 の資料「運用手順書」は、索引が済んでいません。"]);
  await expect(editor.getByLabel("タイトル")).toHaveValue("直したタイトル");
  expect(api.guides[0].published_revision).toBe(2);
});

test("確認を消すと、それを使う「この場合だけ」も消える", async ({ page }) => {
  const guide = publishedGuide();
  guide.draft = content("パスワードの再設定（改訂）", {
    questions: [ACCOUNT_QUESTION],
    steps: [
      { id: "s1", instruction: "本人を確かめる", references: [], cases: [{ question_id: "q1", option_id: "o1" }] },
    ],
  });
  const api = await openSupportGuides(page, [guide]);
  const editor = await openGuide(page);
  await expect(editor.getByRole("button", { name: "社員", exact: true })).toHaveAttribute("aria-pressed", "true");
  await editor.getByRole("button", { name: "確認 1 を消す" }).click();
  await expect(editor.getByText("この場合だけ")).toHaveCount(0);
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("下書きを保存しました。")).toBeVisible();
  expect(api.guides[0].draft).toMatchObject({ questions: [], steps: [{ cases: [] }] });
});

test("文章から AI で下書きを作り、確かめて保存できる", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const api = await openSupportGuides(page);
  await page.getByRole("button", { name: "新しい業務ガイド" }).click();
  const create = page.getByTestId("support-guide-create");
  await expect(create.getByRole("button", { name: "文章から作る" })).toHaveAttribute("aria-pressed", "true");
  await create.getByRole("button", { name: "AI で下書きを作る" }).click();
  await expect(create.getByText("手順の文章を入れてください。")).toBeVisible();

  await create.getByLabel("手順の文章").fill("設定画面 A を開き、通知を有効にする。");
  await expectNoPageOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("support-guide-create-text.png") });
  await create.getByRole("button", { name: "AI で下書きを作る" }).click();

  const editor = page.getByTestId("support-guide-editor");
  await expect(editor.getByLabel("タイトル")).toHaveValue("下書き 1");
  await expect(editor.getByTestId("support-guide-draft-notes")).toContainText("資料「資料 B」が見つかりません。");
  // まだ保存していないので、一覧へ戻る前に確かめる。
  expect(api.guides).toHaveLength(0);
  await editor.getByRole("button", { name: "業務ガイドの一覧へ戻る" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "キャンセル" }).click();
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("下書きを保存しました。")).toBeVisible();
  expect(api.guides[0].draft.title).toBe("下書き 1");
  await expect(editor.getByTestId("support-guide-draft-notes")).toHaveCount(0);
});

test("Excel の行ごとに下書きを作り、選んだものだけ保存できる", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const api = await openSupportGuides(page);
  await page.getByRole("button", { name: "新しい業務ガイド" }).click();
  const create = page.getByTestId("support-guide-create");
  await create.getByRole("button", { name: "Excel から作る" }).click();
  await create.getByLabel("Excel ファイル（.xlsx）").setInputFiles({
    name: "process.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from("synthetic"),
  });
  await create.getByRole("button", { name: /^手順の列/ }).click();
  await page.getByRole("option", { name: "B: 手順の文章" }).click();
  // 1 回で作れる行の数に収まるので、開始の行は出さない。
  await expect(create.getByLabel("開始の行")).toHaveCount(0);
  await create.getByRole("button", { name: "AI で下書きを作る" }).click();

  await expect(create.getByTestId("support-guide-create-item-4")).toContainText("手順を読み取れませんでした。");
  await expect(create.getByRole("checkbox")).toHaveCount(2);
  await create.getByRole("checkbox", { name: "2 行目: 下書き 1" }).uncheck();
  await expectNoPageOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("support-guide-create-excel.png"), fullPage: true });
  await create.getByRole("button", { name: "選んだ 1 件を下書きに保存" }).click();
  await expect(page.getByText("業務ガイド 1 件を下書きにしました。")).toBeVisible();
  await expect(page.getByRole("button", { name: "下書き 2 を編集" })).toBeVisible();
  expect(api.guides.map((guide) => guide.draft.title)).toEqual(["下書き 2"]);
});

test("Excel の一部の行を読めなかったら、下書きが 1 件でも案内を残す", async ({ page }) => {
  const api = await openSupportGuides(page);
  api.workbookIssues = ["3 行目: 手順の文章が長すぎます。"];
  await page.getByRole("button", { name: "新しい業務ガイド" }).click();
  const create = page.getByTestId("support-guide-create");
  await create.getByRole("button", { name: "Excel から作る" }).click();
  await create.getByLabel("Excel ファイル（.xlsx）").setInputFiles({
    name: "手順.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from("synthetic"),
  });
  await create.getByRole("button", { name: /^手順の列/ }).click();
  await page.getByRole("option", { name: "B: 手順の文章" }).click();
  await create.getByRole("button", { name: "AI で下書きを作る" }).click();
  await expect(create.getByText("3 行目: 手順の文章が長すぎます。")).toBeVisible();
  await expect(create.getByRole("checkbox")).toHaveCount(1);
});

test("ほかの人が先に保存していたら、読み込み直しを案内し、最新の内容を読み込める", async ({ page }) => {
  const api = await openSupportGuides(page, [publishedGuide()]);
  const editor = await openGuide(page, "パスワードの再設定（改訂）");
  await expect(editor.getByText("未公開の変更あり")).toHaveCount(0);
  await editor.getByLabel("タイトル").fill("手元で直したタイトル");
  api.conflictNext = true;
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  const result = page.getByTestId("support-guide-result");
  await expect(result.getByText("ほかの人が先に保存しました")).toBeVisible();
  await expect(result).toContainText("最新の内容（版 4）を読み込み直してから保存してください。");

  // 画面へ戻って最新の版を取り直しても、読み込み直すまでは、ほかの人の保存を上書きしない。
  const refetched = page.waitForResponse((response) => /\/support-guides\/[^/]+$/.test(new URL(response.url()).pathname));
  await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await refetched;
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect(result.getByText("ほかの人が先に保存しました")).toBeVisible();
  expect(api.guides[0].draft.title).toBe("別の人が直したタイトル");

  await result.getByRole("button", { name: "最新の内容を読み込む" }).click();
  const dialog = page.getByRole("alertdialog", { name: "保存していない変更を破棄しますか？" });
  await dialog.getByRole("button", { name: "最新の内容を読み込む" }).click();
  await expect(page.getByText("最新の内容を読み込みました。")).toBeVisible();
  await expect(editor.getByLabel("タイトル")).toHaveValue("別の人が直したタイトル");
  await expectNoPageOverflow(page);
});

test("公開の履歴から前の版を見て、その版に戻せる", async ({ page }) => {
  const api = await openSupportGuides(page, [publishedGuide()]);
  const editor = await openGuide(page, "パスワードの再設定（改訂）");
  await openPanel(editor, "公開の履歴");
  await expect(page.getByRole("rowheader", { name: "版 2 公開中" })).toBeVisible();

  await page.getByRole("button", { name: "版 1 の操作" }).click();
  await page.getByRole("menuitem", { name: "この版を見る" }).click();
  const view = page.getByTestId("support-guide-revision-view");
  await expect(view.getByRole("heading", { name: "版 1 の内容" })).toBeVisible();
  await expect(view.getByTestId("support-guide-content")).toContainText("パスワードの再設定");
  await expect(view.getByTestId("support-guide-content")).toContainText("本人を確かめる");

  await view.getByRole("button", { name: "この版に戻す" }).click();
  const dialog = page.getByRole("alertdialog", { name: "版 1 に戻しますか？" });
  await expect(dialog).toContainText("下書きも版 1 の内容になります。");
  await dialog.getByRole("button", { name: "この版に戻す" }).click();
  await expect(page.getByText("版 1 の内容を版 3 として公開しました。")).toBeVisible();
  expect(api.requests.find((item) => item.path.endsWith("/rollback"))?.body).toEqual({
    revision: 1,
    base_revision: 3,
  });
  await expect(page.getByRole("rowheader", { name: "版 3 公開中" })).toBeVisible();
  await expect(page.getByText("版 1 に戻した").filter({ visible: true })).toBeVisible();
  await expect(editor.getByLabel("タイトル")).toHaveValue("パスワードの再設定");
  await expectNoPageOverflow(page);
});

test("公開の履歴は直近 5 版を残し、前の版に戻すと古い版から消える（#2356）", async ({ page }, testInfo) => {
  const base = publishedGuide();
  const revisions = Array.from({ length: 5 }, (_, index) => ({
    ...base.revisions[0],
    revision: index + 1,
    title: `ガイド A の版 ${index + 1}`,
    content_sha256: `sha-${index + 1}`,
    published_at: `2026-10-0${index + 1}T02:00:00Z`,
    content: content(`ガイド A の版 ${index + 1}`),
  }));
  await openSupportGuides(page, [
    { ...base, draft: revisions[4].content, draft_revision: 1, published_revision: 5, revisions },
  ]);
  const editor = await openGuide(page, "ガイド A の版 5");
  await openPanel(editor, "公開の履歴");
  // 上限は API の値（max_published_revisions）で案内する。
  await expect(editor).toContainText("直近 5 版を保存します（公開中の版は常に残ります）。");
  await expect(page.getByTestId("support-guide-history-toolbar")).toContainText("全 5 件");
  await expect(page.getByRole("rowheader", { name: "版 1" })).toBeVisible();

  await page.getByRole("button", { name: "版 2 の操作" }).click();
  await page.getByRole("menuitem", { name: "この版に戻す" }).click();
  await page.getByRole("alertdialog", { name: "版 2 に戻しますか？" }).getByRole("button", { name: "この版に戻す" }).click();
  await expect(page.getByText("版 2 の内容を版 6 として公開しました。")).toBeVisible();

  // 版 1 が消え、番号は振り直さない（版 2〜6）。
  await expect(page.getByRole("rowheader", { name: "版 6 公開中" })).toBeVisible();
  await expect(page.getByRole("rowheader", { name: "版 1", exact: true })).toHaveCount(0);
  await expect(page.getByTestId("support-guide-history-toolbar")).toContainText("全 5 件");
  await expectNoPageOverflow(page);
  await page.getByTestId("support-guide-history-toolbar").scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("support-guide-history-retention.png") });
});

test("ほかの人が先に下書きを保存していたら、前の版に戻さずに読み込み直しを案内する", async ({ page }) => {
  const api = await openSupportGuides(page, [publishedGuide()]);
  const editor = await openGuide(page, "パスワードの再設定（改訂）");
  await openPanel(editor, "公開の履歴");
  await expect(page.getByRole("rowheader", { name: "版 2 公開中" })).toBeVisible();

  api.conflictNext = true;
  await page.getByRole("button", { name: "版 1 の操作" }).click();
  await page.getByRole("menuitem", { name: "この版に戻す" }).click();
  await page
    .getByRole("alertdialog", { name: "版 1 に戻しますか？" })
    .getByRole("button", { name: "この版に戻す" })
    .click();
  // 失敗は起点（公開の履歴の表の行メニュー）の直下に出す。フォームの末尾の操作の行の下には出さない（#6212）。
  const result = page.getByTestId("support-guide-history-result");
  await expect(result.getByText("ほかの人が先に保存しました")).toBeVisible();
  await expect(result).toContainText("最新の内容（版 4）を読み込み直してから戻してください。");
  await expectBelowOrigin(result, page.getByTestId("support-guide-history-scroll-region"));
  await expect(page.getByTestId("support-guide-result").getByText("ほかの人が先に保存しました")).toHaveCount(0);
  // 戻していない（公開の版は 2 のまま）。
  await expect(page.getByRole("rowheader", { name: "版 2 公開中" })).toBeVisible();
  await expect(page.getByRole("rowheader", { name: /版 3/ })).toHaveCount(0);

  await result.getByRole("button", { name: "最新の内容を読み込む" }).click();
  await expect(page.getByText("最新の内容を読み込みました。")).toBeVisible();
  await expect(editor.getByLabel("タイトル")).toHaveValue("別の人が直したタイトル");
  await expectNoPageOverflow(page);
});

test("前の版に戻す・アーカイブの失敗は、押した場所の直下に、失敗した操作の文で出す（#6212）", { tag: "@responsive" }, async ({ page }) => {
  await openSupportGuides(page, [publishedGuide()]);
  await page.route("**/api/search-answer-profiles/bv-1/support-guides/guide-1/rollback", (route) =>
    route.fulfill(failure(500, ["合成の戻しの失敗の理由。"])),
  );
  await page.route("**/api/search-answer-profiles/bv-1/support-guides/guide-1/archive", (route) => route.fulfill(failure(500, [])));
  const editor = await openGuide(page, "パスワードの再設定（改訂）");
  await openPanel(editor, "公開の履歴");
  const formResult = editor.getByTestId("support-guide-result");
  await expect(page.getByRole("rowheader", { name: "版 2 公開中" })).toBeVisible();

  // 表の行メニューから: 表の直下。
  await page.getByRole("button", { name: "版 1 の操作" }).click();
  await page.getByRole("menuitem", { name: "この版に戻す" }).click();
  await page.getByRole("alertdialog", { name: "版 1 に戻しますか？" }).getByRole("button", { name: "この版に戻す" }).click();
  const tableResult = editor.getByTestId("support-guide-history-result");
  await expect(tableResult.getByRole("alert")).toContainText("この版に戻せませんでした。 合成の戻しの失敗の理由。");
  await expectBelowOrigin(tableResult, page.getByTestId("support-guide-history-scroll-region"));
  await expect(formResult.getByRole("alert")).toHaveCount(0);

  // 開いた版の「この版に戻す」から: そのボタンの行の直下（表の下の結果は入れ替わって消える）。
  await page.getByRole("button", { name: "版 1 の操作" }).click();
  await page.getByRole("menuitem", { name: "この版を見る" }).click();
  const view = page.getByTestId("support-guide-revision-view");
  const rollback = view.getByRole("button", { name: "この版に戻す" });
  await rollback.click();
  await page.getByRole("alertdialog", { name: "版 1 に戻しますか？" }).getByRole("button", { name: "この版に戻す" }).click();
  const viewResult = view.getByTestId("support-guide-revision-view-result");
  await expect(viewResult.getByRole("alert")).toContainText("この版に戻せませんでした。 合成の戻しの失敗の理由。");
  await expectBelowOrigin(viewResult, rollback);
  await expect(tableResult).toHaveCount(0);
  await expect(page.getByText("合成の戻しの失敗の理由。", { exact: false })).toHaveCount(1);
  // 開く版を替えたら、前に開いていた版の失敗は出さない（別の版の失敗に見える）。
  await page.getByRole("button", { name: "版 2 の操作" }).click();
  await page.getByRole("menuitem", { name: "この版を見る" }).click();
  await expect(viewResult).toHaveCount(0);

  // アーカイブ: 見出しの右の操作の直下（フォームの欄より上）。
  const actions = editor.getByTestId("support-guide-object-actions");
  await actions.getByRole("button", { name: "アーカイブ", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "アーカイブ", exact: true }).click();
  const archiveResult = editor.getByTestId("support-guide-archive-result");
  await expect(archiveResult.getByRole("alert")).toContainText("業務ガイドをアーカイブできませんでした。");
  await expectBelowOrigin(archiveResult, actions);
  await expectBelowOrigin(editor.getByLabel("タイトル"), archiveResult);
  await expect(viewResult).toHaveCount(0);
  await expect(formResult.getByRole("alert")).toHaveCount(0);
  await expectNoPageOverflow(page);
});

async function useTheme(page: Page, theme: "light" | "dark") {
  await page.addInitScript((value) => {
    window.localStorage.setItem("production-ready-rag.ui", JSON.stringify({ state: { theme: value }, version: 0 }));
  }, theme);
}

for (const theme of ["light", "dark"] as const) {
  test(`試すと、公開の版を変えずに保存した下書きの答えを示す（${theme}）`, { tag: "@responsive" }, async ({ page }, testInfo) => {
    await useTheme(page, theme);
    const api = await openSupportGuides(page, [publishedGuide()]);
    api.tryDelayMs = 400;
    const editor = await openGuide(page);
    await openPanel(editor, "試す");
    const panel = editor.getByTestId("support-guide-try");
    await panel.getByRole("button", { name: "試す", exact: true }).click();
    await expect(panel.getByText("質問を入れてください。")).toBeVisible();
    expect(api.requests.filter((item) => item.path.endsWith("/try"))).toHaveLength(0);

    await panel.getByRole("textbox", { name: /^質問/ }).fill("社員です。パスワードを忘れました");
    await panel.getByRole("button", { name: "試す", exact: true }).click();
    await expect(panel.getByTestId("support-guide-try-processing")).toBeVisible();
    const result = panel.getByTestId("support-guide-try-answer");
    await expect(result.getByText("この業務ガイドで答えました。")).toBeVisible();
    await expect(result.getByTestId("support-guide-try-known")).toHaveText("社員ですか、派遣ですか？: 社員");
    await expect(result).toContainText("画面に入れますか？");
    await expect(result).toContainText("ポータルの「パスワードを忘れた」から再設定します。");
    expect(api.requests.find((item) => item.path.endsWith("/try"))?.body).toEqual({
      query: "社員です。パスワードを忘れました",
      draft_revision: 3,
    });
    expect(api.requests.some((item) => /\/(publish|rollback)$/.test(item.path))).toBe(false);
    await expectNoPageOverflow(page);
    await panel.screenshot({ path: testInfo.outputPath(`support-guide-try-${theme}.png`) });

    // このガイドが使われなかったときは、直す欄を示す。
    api.tryUsesDraft = false;
    api.tryDelayMs = 0;
    await panel.getByRole("button", { name: "試す", exact: true }).click();
    await expect(result.getByText("この質問では、業務ガイドを使わずに答えました。")).toBeVisible();
    await expect(result).toContainText("「どんなときに使うか」");

    // 試すのは保存した下書きなので、保存していない変更があるうちは押せない。
    await editor.getByLabel("タイトル").fill("手元で直したタイトル");
    await expect(panel.getByRole("button", { name: "試す", exact: true })).toBeDisabled();
    await expect(panel.getByTestId("support-guide-try-save-first")).toBeVisible();
  });
}
