import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { AI_USE_PERMISSION_CODES, type PermissionDefinition } from "@production-ready/system-settings";
import { describe, expect, it } from "vitest";

import { visibleNavSections } from "@/components/layout/nav-config";
import { t } from "./i18n";
import { CAPABILITY_PERMISSIONS } from "./permissions";
import { arrangeRagPermissions } from "./permission-targets";

// 権限管理の機能の一覧は、左のナビを正本にしてグループ・並び順・名前をそろえる（Issue 567）。
// backend のカタログ（app/security/permissions.py）の code を、ナビと違うグループ・名前・逆順で渡しても、
// 一覧はサイドナビと同じになることを確かめる。

const isShared = (code: string) => AI_USE_PERMISSION_CODES.includes(code);

const backendCodes = [
  // 「AI 活用」は 3 製品で共通のカタログ（platform の `ai_use.py`。#7350）。
  ...AI_USE_PERMISSION_CODES.map((code) => ["", code]),
  ...readFileSync(resolve(__dirname, "../../../backend/app/security/permissions.py"), "utf8").matchAll(
    /^[A-Z_]+ = "((?:menu|rag)\.[a-z_.]+)"$/gm,
  ),
].map((match) => match[1]);

const scrambledCatalog: PermissionDefinition[] = backendCodes
  .map((code) => ({
    code,
    group: isShared(code) ? "AI 活用" : code.startsWith("menu.") ? "backend のグループ" : "管理権限",
    label: `backend の名前 ${code}`,
    description: `${code} の説明`,
    implies: [],
  }))
  .reverse();

/** サイドナビに出る見出しと項目の名前（Sidebar.tsx と同じ規則: sidebarLabelKey を優先）。 */
function sidebarGroups(): [string, string[]][] {
  return visibleNavSections(() => true).map((section) => [
    t(section.titleKey),
    section.items.map((item) => t(item.sidebarLabelKey ?? item.labelKey)),
  ]);
}

function permissionGroups(permissions: PermissionDefinition[]): [string, string[]][] {
  const groups = new Map<string, string[]>();
  for (const permission of permissions) {
    groups.set(permission.group, [...(groups.get(permission.group) ?? []), permission.label]);
  }
  return [...groups.entries()];
}

describe("権限管理の機能の一覧と左のナビ", () => {
  const arranged = arrangeRagPermissions(scrambledCatalog);

  it("メニュー権限は、サイドナビと同じグループ・並び順・名前になる", () => {
    const menuGroups = permissionGroups(
      arranged.filter(({ code }) => code.startsWith("menu.") && !isShared(code)),
    );
    expect(menuGroups).toEqual(sidebarGroups().slice(1));
  });

  it("「AI 活用」は 3 製品で同じ一覧で、ナビの項目はその中で同じ順に並ぶ", () => {
    const [section] = visibleNavSections(() => true);
    expect(t(section.titleKey)).toBe("AI 活用");
    expect(arranged.slice(0, AI_USE_PERMISSION_CODES.length).map(({ code }) => code)).toEqual(AI_USE_PERMISSION_CODES);
    const navCodes: string[] = section.items.map((item) => item.permission);
    expect(AI_USE_PERMISSION_CODES.filter((code) => navCodes.includes(code))).toEqual(navCodes);
  });

  it("ナビに無い権限は capability だけで、ナビの後ろに backend のグループのまま置く", () => {
    const firstCapability = arranged.findIndex((permission) => permission.code.startsWith("rag."));
    const rest = arranged.slice(firstCapability);
    expect(rest.every((permission) => permission.group === "管理権限")).toBe(true);
    expect(rest.map((permission) => permission.code).sort()).toEqual(
      Object.values(CAPABILITY_PERMISSIONS).filter((code) => !isShared(code)).sort(),
    );
  });

  it("カタログの権限を落とさず、code・説明は変えない", () => {
    expect(arranged.map((permission) => permission.code).sort()).toEqual([...backendCodes].sort());
    for (const permission of arranged) {
      expect(permission.description).toBe(`${permission.code} の説明`);
    }
  });
});
