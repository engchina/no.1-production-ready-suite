import { expect, test, type Page } from "./fixtures/test";
import { DB_STATUS_OK, LOCAL_AUTH_ME, expandSidebarSections } from "./_helpers";

async function mockApi(page: Page) {
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/auth/me") {
      await route.fulfill({ json: LOCAL_AUTH_ME });
      return;
    }
    if (url.pathname === "/api/settings/answer-prompts") {
      await route.fulfill({ json: { data: { prompts: [], stages: [] }, error_messages: [], warning_messages: [] } });
      return;
    }
    // 取込・検索・回答設定は DB ゲートを通す（#325）。
    if (url.pathname === "/api/ready/database") {
      await route.fulfill({ json: DB_STATUS_OK });
      return;
    }
    await route.fulfill({ json: { data: null, error_messages: [], warning_messages: [] } });
  });
}

test("サイドバーのセクション再編とラベルを確認", { tag: "@responsive" }, async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mockApi(page);
  await page.goto("/settings/retrieval");

  const sidebar = page.getByRole("complementary", { name: "サイドナビゲーション" });
  const pipelineSection = sidebar.locator("#nav-section-nav-section-pipeline");
  // 既定では「AI 活用」と今のページのセクションだけが開いている（#1563）。すべて開いて項目を確かめる。
  await expandSidebarSections(sidebar);

  // 新セクション見出し
  await expect(sidebar.getByText("取込・検索・回答設定", { exact: true })).toBeVisible();
  await expect(sidebar.getByText("システム設定", { exact: true })).toBeVisible();

  // 取込・検索・回答設定のユーザー向けラベル（表示テキスト）
  for (const label of [
    "文書解析",
    "文書分割",
    "検索インデックス",
    "検索方法",
    "回答プロンプト",
    "評価の基準",
  ]) {
    await expect(pipelineSection.getByText(label, { exact: true })).toBeVisible();
  }
  // 根拠確認・回答スタイル・高度な検索の画面は削除した（#595）。
  for (const removed of ["根拠確認", "回答スタイル", "高度な検索"]) {
    await expect(pipelineSection.getByText(removed, { exact: true })).toHaveCount(0);
  }

  // セクションは 3 製品で同じ並び方で「… → 取込・検索・回答設定 → 改善・運用 → セキュリティ設定 →
  // ユーザーとロール → 運用設定 → システム設定」の順に並ぶ（#80 / #214 / #658）。
  const sectionIds = await sidebar
    .locator('[id^="nav-section-nav-section-"]')
    .evaluateAll((elements) => elements.map((element) => element.id));
  // 「改善・運用」（品質評価・フィードバック）は取込・検索・回答設定の後、セキュリティ設定の前（#409）。
  expect(sectionIds.slice(-6)).toEqual([
    "nav-section-nav-section-pipeline",
    "nav-section-nav-section-improve",
    "nav-section-nav-section-security",
    "nav-section-nav-section-userRoles",
    "nav-section-nav-section-operations",
    "nav-section-nav-section-settings",
  ]);

  // セキュリティ設定は権限管理と安全チェック、ユーザーとロールは3製品共通の2項目と、RAG / NL2SQL の API キー（#1805）を持つ。
  await expect(sidebar.getByText("セキュリティ設定", { exact: true })).toBeVisible();
  // 安全チェックは 3 製品で共通の設定で、権限管理の下（#5061）。
  await expect(sidebar.locator("#nav-section-nav-section-security").getByRole("link")).toHaveText([
    "権限管理",
    "安全チェック",
  ]);
  await expect(pipelineSection.getByText("安全チェック", { exact: true })).toHaveCount(0);
  const userRolesSection = sidebar.locator("#nav-section-nav-section-userRoles");
  await expect(userRolesSection.getByRole("link")).toHaveCount(3);
  for (const label of ["ユーザー管理", "ロール管理", "API キー"]) {
    await expect(userRolesSection.getByText(label, { exact: true })).toBeVisible();
  }

  // 運用設定は NL2SQL と同じくシステムテーブルが先頭で、その下に監査ログ（#7231）・軌跡の記録と
  // 回答の注意書き（#658・#2449）。チャットの添付の設定は Agent だけが持つ（#7354）。
  const operationsSection = sidebar.locator("#nav-section-nav-section-operations");
  await expect(sidebar.getByText("運用設定", { exact: true })).toBeVisible();
  await expect(operationsSection.getByRole("link")).toHaveCount(6);
  await expect(operationsSection.getByRole("link").first()).toHaveAccessibleName(/システムテーブル/);
  await expect(operationsSection.getByRole("link").nth(1)).toHaveAccessibleName("監査ログ");
  await expect(operationsSection.getByRole("link").nth(2)).toHaveAccessibleName("軌跡の記録");
  await expect(operationsSection.getByRole("link").nth(3)).toHaveAccessibleName("回答の注意書き");
  await expect(operationsSection.getByRole("link").nth(4)).toHaveAccessibleName("Graph Credential");
  // モデルは配備のスクリプトが取得するため、HuggingFace の設定は置かない（#7007）。
  await expect(operationsSection.getByRole("link", { name: /HuggingFace/ })).toHaveCount(0);
  await expect(operationsSection.getByRole("link", { name: /サービス管理/ })).toBeVisible();

  // システム設定は3製品で共通の5項目だけを持つ（回答の注意書きは運用設定。#2449）。
  const settingsSection = sidebar.locator("#nav-section-nav-section-settings");
  await expect(settingsSection.getByRole("link")).toHaveCount(5);
  for (const label of ["OCI 認証", "アップロード保存先", "モデル", "データベース", "外観と証明書"]) {
    await expect(settingsSection.getByText(label, { exact: true })).toBeVisible();
  }

  // ページタイトルもユーザー向けの業務語にする。
  await expect(page.getByRole("heading", { name: "検索方法" })).toBeVisible();
  // 取込・検索・回答設定は「システム設定」とは別セクションへ移設されている。
  await expect(sidebar.getByText("設定", { exact: true })).toHaveCount(0);
});

test("セクション見出しクリックで配下項目を開閉できる", { tag: "@responsive" }, async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mockApi(page);
  // システム設定が現在地。取込・検索・回答設定は非アクティブなので折りたためる。
  await page.goto("/settings/oci");

  const sidebar = page.getByRole("complementary", { name: "サイドナビゲーション" });
  const parserLink = sidebar.getByText("文書解析", { exact: true });
  // 取込・検索・回答設定は既定で閉じている（#1563）。
  const expandToggle = sidebar.getByRole("button", { name: "取込・検索・回答設定 を展開" });
  await expect(expandToggle).toHaveAttribute("aria-expanded", "false");
  await expect(parserLink).toBeHidden();

  // クリックで展開 → 配下が現れる。
  await expandToggle.click();
  await expect(parserLink).toBeVisible();

  // もう一度クリックで折りたたむ → 配下が隠れる。
  const collapseToggle = sidebar.getByRole("button", { name: "取込・検索・回答設定 を折りたたむ" });
  await expect(collapseToggle).toHaveAttribute("aria-expanded", "true");
  await collapseToggle.click();
  await expect(parserLink).toBeHidden();
});

test("閉じたセクションは、開き直しても閉じたままで、別のセクションから移ると自動展開する（#7517）", { tag: "@responsive" }, async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mockApi(page);
  await page.goto("/settings/oci");

  const sidebar = page.getByRole("complementary", { name: "サイドナビゲーション" });
  // まず取込・検索・回答設定を開いてから畳む（localStorage に折りたたみ状態を保持。既定でも閉じている。#1563）。
  await sidebar.getByRole("button", { name: "取込・検索・回答設定 を展開" }).click();
  await sidebar.getByRole("button", { name: "取込・検索・回答設定 を折りたたむ" }).click();
  await expect(sidebar.getByText("文書解析", { exact: true })).toBeHidden();

  // 開き直した直後は、現在地を含んでいても、閉じたセクションを開かない。
  await page.goto("/settings/retrieval");
  const expandToggle = sidebar.getByRole("button", { name: /^取込・検索・回答設定 を展開/ });
  await expect(expandToggle).toHaveAttribute("aria-expanded", "false");
  await expect(expandToggle).toHaveAccessibleName(/現在のページを含む/);

  // 画面の中で別のセクションから移ると、保存状態に関わらず自動展開して現在地を表示する。
  const ociLink = sidebar.getByRole("link", { name: "OCI 認証", exact: false });
  await ociLink.click();
  // URL は画面より先に変わる。ナビが移ったことを確かめてから戻る。
  await expect(ociLink).toHaveAttribute("aria-current", "page");
  await page.goBack();
  await expect(sidebar.getByText("検索方法", { exact: true })).toBeVisible();
  await expect(
    sidebar.getByRole("button", { name: "取込・検索・回答設定 を折りたたむ" })
  ).toHaveAttribute("aria-expanded", "true");
});
