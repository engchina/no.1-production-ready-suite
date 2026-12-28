import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { AI_USE_PERMISSION_CODES, arrangePermissionsByNav, permissionNavSections, type PermissionDefinition } from "../src";

function permission(code: string, group: string, label: string, implies: string[] = []): PermissionDefinition {
  return { code, group, label, description: `${label}の説明`, implies };
}

// backend のカタログは、ナビと違うグループ・順序・名前を持つことがある（#567）。
const CATALOG: PermissionDefinition[] = [
  permission("app.manage", "管理権限", "管理"),
  permission("menu.lookup", "業務", "検索"),
  permission("menu.talk", "業務", "チャット"),
  permission("menu.upload", "取り込み", "文書アップロード"),
  permission("menu.settings", "システム設定", "設定"),
  permission("app.read", "参照権限", "参照", ["menu.lookup"]),
];

describe("permissionNavSections", () => {
  it("見出しはセクション、名前はサイドナビの表示名（sidebarLabelKey を優先）にする", () => {
    const labels: Record<string, string> = {
      "section.use": "利用",
      "nav.upload": "文書アップロード",
      "nav.upload.sidebar": "アップロード",
      "nav.chat": "チャット",
    };
    expect(
      permissionNavSections(
        [
          {
            titleKey: "section.use",
            items: [
              { labelKey: "nav.chat", permission: "menu.talk" },
              { labelKey: "nav.upload", sidebarLabelKey: "nav.upload.sidebar", permission: "menu.upload" },
            ],
          },
        ],
        (key) => labels[key] ?? key,
      ),
    ).toEqual([
      {
        title: "利用",
        items: [
          { label: "チャット", permission: "menu.talk" },
          { label: "アップロード", permission: "menu.upload" },
        ],
      },
    ]);
  });
});

describe("「AI 活用」の共通の権限（#7350）", () => {
  it("backend の共通のカタログと同じコードを同じ順で持つ", () => {
    const source = readFileSync(
      new URL("../../system_settings_backend/src/pr_system_settings/auth/ai_use.py", import.meta.url),
      "utf8",
    );
    const backend = [...source.matchAll(/^[A-Z_]+ = "((?:menu|ai_use)\.[a-z_.]+)"$/gm)].map((match) => match[1]);
    expect(AI_USE_PERMISSION_CODES).toEqual(backend);
  });

  it("製品のナビに無い項目も含めて、先頭に共通の順・名前のまま並べる", () => {
    const shared = [...AI_USE_PERMISSION_CODES].reverse().map((code) => permission(code, "AI 活用", `共通 ${code}`));
    const arranged = arrangePermissionsByNav(
      [permission("menu.upload", "取り込み", "文書アップロード"), ...shared],
      [
        { title: "製品の見出し", items: [{ label: "製品の名前", permission: "menu.history" }] },
        { title: "準備", items: [{ label: "アップロード", permission: "menu.upload" }] },
      ],
    );
    expect(arranged.map(({ code }) => code)).toEqual([...AI_USE_PERMISSION_CODES, "menu.upload"]);
    expect(arranged.slice(0, -1).every(({ group, label, code }) => group === "AI 活用" && label === `共通 ${code}`)).toBe(true);
  });
});

describe("arrangePermissionsByNav", () => {
  const arranged = arrangePermissionsByNav(CATALOG, [
    {
      title: "利用",
      items: [
        { label: "チャット", permission: "menu.talk" },
        { label: "検索", permission: "menu.lookup" },
      ],
    },
    { title: "準備", items: [{ label: "アップロード", permission: "menu.upload" }] },
    // カタログに無い権限はロールに付けられないので出さない。
    { title: "運用", items: [{ label: "未登録", permission: "menu.unknown" }] },
    { title: "システム設定", items: [{ label: "設定", permission: "menu.settings" }] },
  ]);

  it("ナビの権限はナビのグループ・並び順・名前で並べ、ナビに無い権限は backend のまま後ろに置く", () => {
    expect(arranged.map(({ code, group, label }) => [group, label, code])).toEqual([
      ["利用", "チャット", "menu.talk"],
      ["利用", "検索", "menu.lookup"],
      ["準備", "アップロード", "menu.upload"],
      ["システム設定", "設定", "menu.settings"],
      ["管理権限", "管理", "app.manage"],
      ["参照権限", "参照", "app.read"],
    ]);
  });

  it("権限の code・説明・implies は変えない", () => {
    const byCode = new Map(arranged.map((item) => [item.code, item]));
    for (const original of CATALOG) {
      const item = byCode.get(original.code);
      expect(item?.description).toBe(original.description);
      expect(item?.implies).toEqual(original.implies);
    }
    expect(arranged).toHaveLength(CATALOG.length);
  });

  it("同じ権限がナビに 2 回あっても一覧には 1 回だけ出す", () => {
    const twice = arrangePermissionsByNav(CATALOG, [
      { title: "A", items: [{ label: "検索", permission: "menu.lookup" }] },
      { title: "B", items: [{ label: "検索（別の入口）", permission: "menu.lookup" }] },
    ]);
    expect(twice.filter((item) => item.code === "menu.lookup")).toEqual([
      { ...CATALOG[1], group: "A", label: "検索" },
    ]);
  });
});
