
import { MOCK_NOW, expect, test, type MockApi } from "./fixtures/mock-api";
import { expectNoPageHorizontalOverflow } from "./fixtures/page-overflow";
import { findClippedNameTexts } from "../../../platform/packages/ui/e2e/layout-checks";

// #925: 業務 Agent のエディタ。登録から消えたスキルを外せること、未保存の変更があるあいだは公開できないこと。

const AGENT_ID = "agent-925";

function seedAgent(mockApi: MockApi, overrides: Record<string, unknown> = {}) {
  mockApi.state.agents.push({
    id: AGENT_ID,
    name: "経理の Agent",
    description: "経理の質問に答える",
    instructions: "v1 の指示",
    skill_ids: [],
    model_id: "",
    enabled: true,
    source: "runtime",
    versioned: true,
    versions: [],
    published_version: null,
    unpublished_changes: true,
    created_at: MOCK_NOW,
    updated_at: MOCK_NOW,
    ...overrides,
  });
}

test("登録から消えたスキルが「見つかりません」として出て、外して保存できる", async ({ page, mockApi }) => {
  const knownSkill = String(mockApi.state.skills[0]?.id);
  seedAgent(mockApi, { skill_ids: ["deleted_skill_925", knownSkill].sort() });
  await page.goto(`/agents?id=${AGENT_ID}`);

  await expect(page.getByRole("heading", { name: "経理の Agent", level: 1 })).toBeVisible();
  // 削除されたスキルの案内は、スキルの区画の 1 つの枠（#5351）。
  await expect(page.getByTestId("agent-skills-unavailable")).toContainText(
    "次のスキルは削除されたため使えません: deleted_skill_925"
  );
  const missing = page.getByRole("option", { name: /deleted_skill_925/ });
  await expect(missing).toHaveAttribute("aria-checked", "true");
  await expect(missing).toContainText("見つかりません");
  await expect(page.getByTestId("agent-skill-picker")).toContainText("選択 2 件");
  await expectNoPageHorizontalOverflow(page);

  // 外さずに保存すると backend と同じく断られる（外す手段が画面にあることを確かめる前提）。
  await page.getByLabel("指示").fill("v2 の指示");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByTestId("agent-save-error")).toContainText("登録されていないスキルがあります: deleted_skill_925");

  await missing.click();
  await expect(missing).toHaveCount(0);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("Agent を保存しました")).toBeVisible();
  const saved = mockApi.lastRequest("PATCH", `/api/agents/${AGENT_ID}`);
  expect(saved?.body).toMatchObject({ skill_ids: [knownSkill], instructions: "v2 の指示" });
  await expect(page.getByTestId("agent-skills-unavailable")).toHaveCount(0);
});

test("保存していない変更があるあいだは公開できない", async ({ page, mockApi }) => {
  seedAgent(mockApi);
  await page.goto(`/agents?id=${AGENT_ID}`);
  await expect(page.getByRole("heading", { name: "経理の Agent", level: 1 })).toBeVisible();

  const actions = page.getByTestId("agent-object-actions");
  const publish = actions.getByRole("button", { name: "公開" });
  await expect(publish).toBeEnabled();
  await expect(page.getByTestId("agent-save-before-publish")).toHaveCount(0);

  await page.getByLabel("指示").fill("保存していない指示");
  await expect(publish).toBeDisabled();
  await expect(page.getByTestId("agent-save-before-publish")).toHaveText(
    "保存していない変更があります。公開するには先に保存してください。"
  );

  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("Agent を保存しました")).toBeVisible();
  await expect(publish).toBeEnabled();
  await publish.click();
  const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
  await dialog.getByRole("button", { name: "公開", exact: true }).click();
  await expect(page.getByText("v1 として公開しました")).toBeVisible();
  const agent = mockApi.state.agents.find((item) => item.id === AGENT_ID);
  expect((agent?.versions as Array<Record<string, unknown>>)[0]?.instructions).toBe("保存していない指示");
});


test("Agent の指示は全幅、通常の名前欄は既定幅を保つ", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  seedAgent(mockApi, { name: "合成の Agent", description: "合成の説明", instructions: "## Step 1: 合成の指示" });
  await page.goto(`/agents?id=${AGENT_ID}`);
  const field = page.getByLabel("指示", { exact: true });
  await expect(field).toBeEditable();
  const widths = testInfo.project.name === "desktop" ? [1280, 1920] : [375];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ["light", "dark"]) {
      await page.evaluate(theme => document.documentElement.classList.toggle("dark", theme === "dark"), theme);
      const delta = await field.evaluate(node => {
        const parent = node.closest("[data-form-grid]")!.parentElement!;
        const style = getComputedStyle(parent);
        return node.getBoundingClientRect().width - (parent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
      });
      expect(Math.abs(delta)).toBeLessThanOrEqual(2);
      if (width === 1920) expect((await page.locator('input[id$="-agent-name"]').boundingBox())!.width).toBeLessThan((await field.boundingBox())!.width);
      await expectNoPageHorizontalOverflow(page);
      await field.screenshot({ path: testInfo.outputPath(`agent-instructions-${width}-${theme}.png`) });
    }
  }
});

test("スキルの候補の名前は状態のバッジに押しつぶされず、狭い一覧ではバッジが補足の行へ回る（#6318）", { tag: "@responsive" }, async ({ page, mockApi }, testInfo) => {
  seedAgent(mockApi, { name: "合成の Agent" });
  await page.goto(`/agents?id=${AGENT_ID}`);
  const picker = page.getByTestId("agent-skill-picker");
  await expect(picker.getByRole("option").first()).toBeVisible();
  const rows = await picker.locator("[data-list-picker-row='item']").evaluateAll((nodes) =>
    nodes
      .filter((row) => row.querySelector("[data-list-picker-meta]"))
      .map((row) => {
        const label = row.querySelector<HTMLElement>("[data-list-picker-label]")!.getBoundingClientRect();
        const meta = row.querySelector<HTMLElement>("[data-list-picker-meta]")!.getBoundingClientRect();
        return { rowWidth: row.clientWidth, labelWidth: label.width, labelRight: label.right, labelBottom: label.bottom, metaLeft: meta.left, metaTop: meta.top };
      })
  );
  // 状態のバッジの付いた合成のスキル（ビルトイン・RAG の回答をそのまま返す）がある。
  expect(rows.length).toBeGreaterThan(0);
  const narrow = testInfo.project.name !== "desktop";
  for (const row of rows) {
    if (narrow) {
      // 375px: 名前は行の幅いっぱい（左右の余白と印の分を除く）、バッジは名前の下の行。
      expect(row.labelWidth).toBeGreaterThan(row.rowWidth * 0.75);
      expect(row.metaTop).toBeGreaterThanOrEqual(row.labelBottom - 1);
    } else {
      // desktop: 今までどおり、バッジは名前の右。
      expect(row.metaLeft).toBeGreaterThanOrEqual(row.labelRight);
    }
  }
  expect(await findClippedNameTexts(page)).toEqual([]);
  await picker.screenshot({ path: testInfo.outputPath(`agent-skill-picker-${testInfo.project.name}.png`) });
});
