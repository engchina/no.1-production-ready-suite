import { withoutFields } from "./_fixture-fields";
import { expect, type Locator, type Page, type Route, test } from "./fixtures/test";
import { findToolbarMisalignment } from "../../../platform/packages/ui/e2e/layout-checks";
import { expectBelowOrigin, expectNoPageOverflow, mockAuthUser, mockDatabaseReady, mockLocalAuth } from "./_helpers";

// 業務ガイド（#1237）: 検索・回答プロファイルの知識の「業務ガイド」タブ。
// 一覧・作成・保存・公開・削除・409 の競合・履歴と前の版に戻す・試す（#7229・#7253）。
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
  requests: { method: string; path: string; body: unknown }[] = [];
  /** 資料の選択が候補の API に渡した条件（範囲は渡さない。D-7644）。 */
  candidateQueries: Record<string, string>[] = [];
  /** 文書を読む API（一覧・原文）への要求。資料の選択では使わない（D-7644）。 */
  documentRequests: string[] = [];
  /** 下書きで試した回答の本文。 */
  tryAnswer = "社員の場合は、ポータルの「パスワードを忘れた」から再設定します。";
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
      return route.fulfill({ json: envelope(this.guides.map((guide) => this.summary(guide))) });
    }
    if (rest === "" && method === "POST") {
      const guide: Guide = {
        guide_id: `guide-${this.guides.length + 1}`,
        draft_revision: 1,
        draft: body.draft,
        published_revision: null,
        revisions: [],
      };
      this.guides.push(guide);
      return route.fulfill({ status: 201, json: envelope(this.detail(guide)) });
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
          answer: this.tryAnswer,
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
    if (action === "" && method === "DELETE") {
      this.guides = this.guides.filter((item) => item !== guide);
      return route.fulfill({ json: envelope(null) });
    }
    return route.fulfill(failure(404, ["見つかりません。"]));
  }

  handleOther(route: Route, path: string) {
    if (path.endsWith("/bv-1/document-candidates")) {
      const params = Object.fromEntries(new URL(route.request().url()).searchParams);
      this.candidateQueries.push(params);
      const items = referenceDocuments.filter((document) => document.file_name.includes(params.q ?? ""));
      return route.fulfill({
        json: envelope({ items, total: items.length, limit: 100, offset: 0, has_next: false }),
      });
    }
    if (path.endsWith("/approved-faq")) {
      return route.fulfill({ json: envelope({ search_answer_profile_id: "bv-1", enabled: true, records: [] }) });
    }
    if (path.endsWith("/bv-1")) return route.fulfill({ json: envelope(profileDetail) });
    return route.fulfill({
      json: envelope({ items: [profileSummary], total: 1, limit: 50, offset: 0, has_next: false }),
    });
  }
}

/** 資料に選べる文書（プロファイルのナレッジベースの文書。backend が絞って、この項目だけを返す。D-7644）。 */
const referenceDocuments = [
  { id: "doc-1", file_name: "運用手順書" },
  { id: "doc-a", file_name: "文書 A.pdf" },
  { id: "doc-b", file_name: "画面の説明" },
  { id: "doc-s", file_name: "一覧 A.xlsx" },
].map((document) => ({
  ...document,
  status: "INDEXED",
  category_name: null,
  uploaded_at: "2026-10-01T00:00:00Z",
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
  await page.getByRole("link", { name: `${title} を編集` }).click();
  const editor = page.getByTestId("support-guide-editor");
  await expect(editor.getByRole("heading", { name: title })).toBeFocused();
  // 一覧は編集と入れ替わる（一覧の下に編集を開かない。#7229）。
  await expect(page.getByTestId("support-guides-toolbar")).toHaveCount(0);
  return editor;
}

/** `user` を渡すと、その権限の利用者で開く（文書を読む API は 403。backend の `ROUTE_PERMISSIONS`）。 */
async function openSupportGuides(
  page: Page,
  guides: Guide[] = [],
  setup?: (api: SupportGuideApi) => void,
  user?: Parameters<typeof mockAuthUser>[1],
) {
  const api = new SupportGuideApi();
  api.guides = guides;
  setup?.(api);
  await mockDatabaseReady(page);
  await mockLocalAuth(page);
  if (user) await mockAuthUser(page, user);
  await page.route("**/api/knowledge-bases**", (route) =>
    route.fulfill({ json: envelope({ items: [], total: 0, limit: 50, offset: 0, has_next: false }) }),
  );
  await page.route(/\/api\/(documents|figures)([/?]|$)/, (route) => {
    api.documentRequests.push(new URL(route.request().url()).pathname);
    return route.fulfill(
      user
        ? { status: 403, json: { ...failure(403, ["この機能を利用する権限がありません。"]).json, error_code: "SECURITY_ROUTE_FORBIDDEN" } }
        : failure(404, ["文書が見つかりません。"]),
    );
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

test("業務ガイドの一覧のツールバーは件数とボタンが同じ高さで並ぶ（#4560）", { tag: "@responsive" }, async ({ page }, testInfo) => {
  await openSupportGuides(page);
  const toolbar = page.getByTestId("support-guides-toolbar");
  await expect(toolbar.getByRole("button", { name: "業務ガイドを追加" })).toBeVisible();
  expect(await findToolbarMisalignment(page)).toEqual([]);
  await toolbar.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("support-guides-toolbar.png") });
});

test("新しい業務ガイドを入力して、保存・公開できる", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const api = await openSupportGuides(page);
  await expect(page.getByText("業務ガイドはまだありません")).toBeVisible();
  await page.getByRole("button", { name: "業務ガイドを追加" }).click();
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

  await editor.getByRole("button", { name: "確認を追加" }).click();
  const question = editor.getByRole("listitem", { name: "確認 1" });
  await question.getByLabel("質問").fill("社員ですか、派遣ですか？");
  await question.getByRole("textbox", { name: "選択肢 1" }).fill("社員");
  await question.getByRole("textbox", { name: "選択肢 2" }).fill("派遣");

  await editor.getByRole("button", { name: "手順を追加" }).click();
  const step2 = editor.getByRole("listitem", { name: "手順 2" });
  await step2.getByLabel("内容").fill("派遣元の窓口を案内する");
  await step2.getByRole("button", { name: "派遣", exact: true }).click();
  await expect(step2.getByRole("button", { name: "派遣", exact: true })).toHaveAttribute("aria-pressed", "true");
  // 空の手順は保存に入れない。
  await editor.getByRole("button", { name: "手順を追加" }).click();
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
  expect(api.guides).toHaveLength(1);
  expect(api.guides[0].revisions.at(-1)?.title).toBe("パスワードの再設定（社内）");

  await editor.getByRole("button", { name: "業務ガイドの一覧へ戻る" }).click();
  await expect(page.getByRole("link", { name: "パスワードの再設定（社内） を編集" })).toBeVisible();
});

test("資料を選び、ページかシートと行を入れて保存できる", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const api = await openSupportGuides(page, [publishedGuide()]);
  const editor = await openGuide(page);
  const step = editor.getByRole("listitem", { name: "手順 1" });
  await pickReferenceDocuments(page, step, "資料を追加", ["文書 A.pdf", "一覧 A.xlsx"]);
  // 文書を読む権限がある人も、プロファイルの候補の API から選ぶ。範囲は画面から渡さない（D-7644）。
  expect(api.candidateQueries.at(-1)).toEqual({ limit: "100", offset: "0" });
  expect(api.documentRequests).toEqual([]);

  await step.getByLabel("ページ").fill("五頁");
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect(step.getByText("「3-5, 8」の形で入れてください。")).toBeVisible();
  await expect(step.getByLabel("ページ")).toBeFocused();
  // エラーが出ても、削除はページの入力欄の行に置く（#7704）。
  const pagesBox = (await step.getByLabel("ページ").boundingBox())!;
  const removeBox = (await step
    .getByTestId("support-guide-reference")
    .filter({ has: page.getByLabel("ページ") })
    .getByRole("button")
    .boundingBox())!;
  expect(Math.abs(removeBox.y + removeBox.height / 2 - (pagesBox.y + pagesBox.height / 2))).toBeLessThanOrEqual(2);
  const referenceBox = (await step.getByTestId("support-guide-reference").first().boundingBox())!;
  expect(removeBox.x + removeBox.width).toBeLessThan(referenceBox.x + referenceBox.width);

  await step.getByLabel("ページ").fill("３〜５、8");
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
  await editor.getByRole("button", { name: "確認 1 の操作" }).click();
  await page.getByRole("menuitem", { name: "削除" }).click();
  await expect(editor.getByText("この場合だけ")).toHaveCount(0);
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("下書きを保存しました。")).toBeVisible();
  expect(api.guides[0].draft).toMatchObject({ questions: [], steps: [{ cases: [] }] });
});

test("手順を並べ替えても、動かした手順の操作にフォーカスが残る（#7253）", async ({ page }) => {
  const guide = publishedGuide();
  guide.draft = content("パスワードの再設定（改訂）", {
    steps: ["本人を確かめる", "再設定の画面を開く"].map((instruction, index) => ({
      id: `s${index + 1}`,
      instruction,
      references: [],
      cases: [],
    })),
  });
  await openSupportGuides(page, [guide]);
  const editor = await openGuide(page);
  const steps = [1, 2].map((n) => editor.getByRole("listitem", { name: `手順 ${n}` }).getByLabel("内容"));
  for (const [from, item, to] of [
    [2, "上へ", 1],
    [1, "下へ", 2],
  ] as const) {
    await editor.getByRole("button", { name: `手順 ${from} の操作` }).click();
    await page.getByRole("menuitem", { name: item }).click();
    await expect(steps[to - 1]).toHaveValue("再設定の画面を開く");
    await expect(editor.getByRole("button", { name: `手順 ${to} の操作` })).toBeFocused();
  }
  // 手順が 1 つになったら、できる操作が無いのでメニューを出さない。
  await editor.getByRole("button", { name: "手順 2 の操作" }).click();
  await page.getByRole("menuitem", { name: "削除" }).click();
  await expect(steps[0]).toHaveValue("本人を確かめる");
  await expect(editor.getByRole("button", { name: "手順 1 の操作" })).toHaveCount(0);
});

test("並べ替えた手順が画面の外へ出ず、続けて動かせる（#7838）", { tag: "@responsive" }, async ({ page }) => {
  const guide = publishedGuide();
  guide.draft = content("パスワードの再設定（改訂）", {
    steps: [1, 2, 3, 4, 5, 6].map((n) => ({ id: `s${n}`, instruction: `操作 ${n}`, references: [], cases: [] })),
  });
  await openSupportGuides(page, [guide]);
  const editor = await openGuide(page);
  for (const [from, item, to] of [
    [2, "下へ", 3],
    [3, "下へ", 4],
    [4, "上へ", 3],
  ] as const) {
    await editor.getByRole("button", { name: `手順 ${from} の操作` }).click();
    await page.getByRole("menuitem", { name: item }).click();
    await expect(editor.getByRole("listitem", { name: `手順 ${to}` }).getByLabel("内容")).toHaveValue("操作 2");
    const menu = editor.getByRole("button", { name: `手順 ${to} の操作` });
    await expect(menu).toBeFocused();
    await expect(menu).toBeInViewport({ ratio: 0.9 });
  }
});

test("編集中の業務ガイドは URL が持ち、再読込・戻る・一覧へ戻るで同じ場所に戻る（#7839）", { tag: "@responsive" }, async ({ page }) => {
  await openSupportGuides(page, [publishedGuide()]);
  const title = "パスワードの再設定（改訂）";
  const row = page.getByRole("link", { name: `${title} を編集` });
  const editor = await openGuide(page);
  await expect(page).toHaveURL(/\?id=bv-1&tab=guides&guide=guide-1$/);
  await page.reload();
  await expect(editor.getByRole("heading", { name: title })).toBeFocused();

  // 未保存の変更があれば、ブラウザーの「戻る」でも確かめる。
  await editor.getByLabel("人へ引き継ぐ場合").fill("担当へ連絡する");
  await page.goBack();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await expect(page).toHaveURL(/guide=guide-1$/);
  await expect(editor.getByLabel("人へ引き継ぐ場合")).toHaveValue("担当へ連絡する");
  await page.goBack();
  await dialog.getByRole("button", { name: "破棄して移動" }).click();
  await expect(page).toHaveURL(/\?id=bv-1&tab=guides$/);
  await expect(row).toBeFocused();

  // 「一覧へ戻る」も同じ。未保存なら確認は 1 回だけ出す。
  await openGuide(page);
  await editor.getByLabel("人へ引き継ぐ場合").fill("担当へ連絡する");
  await editor.getByRole("button", { name: "業務ガイドの一覧へ戻る" }).click();
  await dialog.getByRole("button", { name: "破棄して移動" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row).toBeFocused();

  // プロファイルの一覧から開き直すと、前のガイドは開かない。
  await openGuide(page);
  await page.getByRole("button", { name: /^検索・回答プロファイル.*一覧へ戻る$|^一覧へ戻る$/ }).first().click();
  await expect(page).toHaveURL(/\/search-answer-profiles$/);
});

test("作成した業務ガイドは、保存した後もそのまま編集を続け、URL が ID に変わる（#7839）", async ({ page }) => {
  const api = await openSupportGuides(page);
  await page.getByRole("button", { name: "業務ガイドを追加" }).click();
  await expect(page).toHaveURL(/guide=new$/);
  const editor = page.getByTestId("support-guide-editor");
  await editor.getByLabel("タイトル").fill("新しいガイド");
  await editor.getByLabel("どんなときに使うか").fill("困ったとき");
  await editor.getByRole("listitem", { name: "手順 1" }).getByLabel("内容").fill("確かめる");
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("下書きを保存しました。")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`guide=${api.guides[0].guide_id}$`));
  await editor.getByRole("button", { name: "業務ガイドの一覧へ戻る" }).click();
  await expect(page.getByRole("link", { name: "新しいガイド を編集" })).toBeFocused();
});

test("一覧から業務ガイドを削除でき、失敗は一覧の直下に出す（#7253）", { tag: "@responsive" }, async ({ page }, testInfo) => {
  const api = await openSupportGuides(page, [publishedGuide()]);
  const path = "**/api/search-answer-profiles/bv-1/support-guides/guide-1";
  await page.route(path, (route) => route.fulfill(failure(500, ["合成の削除の失敗の理由。"])));
  // 使う・使わないの絞り込みと、作り方の切替は持たない。
  await expect(page.getByTestId("support-guides-toolbar").getByRole("button")).toHaveText(["業務ガイドを追加"]);
  await expect(page.getByTestId("support-guides-toolbar")).toContainText("全 1 件");

  // 375px でも、横にスクロールせずに行の操作が見える。
  const table = page.getByTestId("support-guides-scroll-region");
  await expect.poll(() => table.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);

  const remove = async (button: "削除" | "キャンセル") => {
    await page.getByRole("button", { name: "パスワードの再設定（改訂） の操作" }).click();
    await page.getByRole("menuitem", { name: "削除" }).click();
    const dialog = page.getByRole("alertdialog", { name: "この業務ガイドを削除しますか？" });
    await expect(dialog).toContainText("公開の履歴も含めて削除します。元に戻せません。");
    await dialog.getByRole("button", { name: button }).click();
    await expect(dialog).toBeHidden();
  };
  await remove("キャンセル");
  expect(api.guides).toHaveLength(1);

  await remove("削除");
  const result = page.getByTestId("support-guide-delete-error");
  await expect(result).toContainText("業務ガイドを削除できませんでした。");
  await expect(result).toContainText("合成の削除の失敗の理由。");
  await expectBelowOrigin(result, page.getByTestId("support-guides-scroll-region"));

  await page.unroute(path);
  await remove("削除");
  await expect(page.getByText("業務ガイドを削除しました。")).toBeVisible();
  await expect(page.getByText("業務ガイドはまだありません")).toBeVisible();
  await expect(result).toHaveCount(0);
  expect(api.guides).toHaveLength(0);
  await expectNoPageOverflow(page);
  await page.screenshot({ path: testInfo.outputPath("support-guide-deleted.png") });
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

test("前の版に戻す失敗は、押した場所の直下に、失敗した操作の文で出す（#6212）", { tag: "@responsive" }, async ({ page }) => {
  await openSupportGuides(page, [publishedGuide()]);
  await page.route("**/api/search-answer-profiles/bv-1/support-guides/guide-1/rollback", (route) =>
    route.fulfill(failure(500, ["合成の戻しの失敗の理由。"])),
  );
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
  await expect(formResult.getByRole("alert")).toHaveCount(0);
  await expectNoPageOverflow(page);
});

/** 検索・回答プロファイルの画面の権限だけを持つ利用者（#7644・D-7644）。 */
const PROFILE_ONLY_USER = { permissions: ["menu.search_answer_profiles"], allowed_search_answer_profile_ids: ["bv-1"] };

async function expectStaysInEditor(page: Page, api: SupportGuideApi) {
  await expect(page).toHaveURL(/\/search-answer-profiles\?id=bv-1/);
  await expect(page.getByRole("heading", { name: "この機能を利用する権限がありません" })).toHaveCount(0);
  expect(api.documentRequests).toEqual([]);
}

test("検索・回答プロファイルの権限だけの利用者が、編集中の内容を失わずに資料を選んで保存できる（#7644）", { tag: "@responsive" }, async ({ page }) => {
  const api = await openSupportGuides(page, [publishedGuide()], undefined, PROFILE_ONLY_USER);
  const editor = await openGuide(page);
  await editor.getByLabel("タイトル").fill("編集中のタイトル");
  const step = editor.getByRole("listitem", { name: "手順 1" });
  await step.getByRole("button", { name: "資料を追加", exact: true }).click();
  const sheet = page.getByRole("dialog");
  const option = sheet.getByRole("option", { name: "一覧 A.xlsx" });
  await expect(option.or(page.getByRole("heading", { name: "この機能を利用する権限がありません" }))).toBeVisible();
  await expectStaysInEditor(page, api);

  // 検索は backend が行う。選んだ文書は検索語を変えても残る。
  await option.click();
  await sheet.getByRole("searchbox").fill("文書");
  await expect(option).toHaveCount(0);
  expect(api.candidateQueries.at(-1)).toEqual({ q: "文書", limit: "100", offset: "0" });
  await sheet.getByRole("option", { name: "文書 A.pdf" }).click();
  await expectNoPageOverflow(page);
  await sheet.getByRole("button", { name: "2 件を追加" }).click();
  await expect(sheet).toBeHidden();

  await expect(editor.getByLabel("タイトル")).toHaveValue("編集中のタイトル");
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("下書きを保存しました。")).toBeVisible();
  expect(api.guides[0].draft).toMatchObject({
    title: "編集中のタイトル",
    steps: [{ references: [{ document_id: "doc-s" }, { document_id: "doc-a" }] }],
  });
  await expectStaysInEditor(page, api);
});

test("原文を読む権限が無い利用者の「試す」は、根拠の抜粋だけを出す（#7644）", { tag: "@responsive" }, async ({ page }) => {
  const api = await openSupportGuides(
    page,
    [publishedGuide()],
    (value) => {
      value.tryAnswer = "ポータルから再設定します。\n根拠：運用手順書.pdf";
    },
    PROFILE_ONLY_USER,
  );
  const editor = await openGuide(page);
  await openPanel(editor, "試す");
  const panel = editor.getByTestId("support-guide-try");
  const query = panel.getByRole("textbox", { name: /^質問/ });
  await query.fill("社員です。パスワードを忘れました");
  await panel.getByRole("button", { name: "試す", exact: true }).click();
  const result = panel.getByTestId("support-guide-try-answer");
  const card = result.getByTestId("evidence-card");
  await expect(card).toContainText("パスワードを忘れた場合は、ログイン画面のリンクから再設定する。");
  // 回答の引用は文字だけで、押しても何も開かない。
  const source = result.getByText("運用手順書.pdf").first();
  await expect(source).toBeVisible();
  await source.click();
  await expectStaysInEditor(page, api);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(result.getByRole("button", { name: /根拠を表示|運用手順書/ })).toHaveCount(0);
  await expect(query).toHaveValue("社員です。パスワードを忘れました");
  await expectNoPageOverflow(page);
});

test("原文を読む権限がある利用者の「試す」は、根拠と回答の引用から原文を開ける（#7644）", async ({ page }) => {
  const api = await openSupportGuides(page, [publishedGuide()], (value) => {
    value.tryAnswer = "ポータルから再設定します。\n根拠：運用手順書.pdf";
  });
  const editor = await openGuide(page);
  await openPanel(editor, "試す");
  const panel = editor.getByTestId("support-guide-try");
  await panel.getByRole("textbox", { name: /^質問/ }).fill("社員です。パスワードを忘れました");
  await panel.getByRole("button", { name: "試す", exact: true }).click();
  const result = panel.getByTestId("support-guide-try-answer");
  const sheet = page.getByRole("dialog");
  for (const opener of [
    result.getByTestId("evidence-card").getByRole("button", { name: "運用手順書.pdf の根拠を表示" }),
    result.getByRole("button", { name: /運用手順書\.pdf/ }).first(),
  ]) {
    await opener.click();
    await expect(sheet).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
  }
  expect(api.documentRequests.length).toBeGreaterThan(0);
});

async function useTheme(page: Page, theme: "light" | "dark") {
  await page.addInitScript((value) => {
    window.localStorage.setItem("production-ready-suite.ui", JSON.stringify({ state: { theme: value }, version: 0 }));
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
