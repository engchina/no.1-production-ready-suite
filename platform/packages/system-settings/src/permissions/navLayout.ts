import type { PermissionDefinition } from "./types";

/**
 * 「AI 活用」の権限（3 製品で 1 つ。backend の `pr_system_settings.auth.ai_use` と同じ並び。#7350）。
 * どの製品の権限管理でも同じ一覧を出す（ほかの製品の画面の権限も、ここで付けられる）。
 */
export const AI_USE_PERMISSION_CODES: readonly string[] = [
  "menu.chat",
  "menu.search",
  "menu.wiki_search",
  "menu.graph_search",
  "menu.personal_documents",
  "menu.query",
  "menu.direct_sql",
  "menu.sql_to_question",
  "menu.question_templates",
  "menu.history",
  "ai_use.chat.share",
  "ai_use.question_templates.manage",
];

/**
 * 権限管理の機能の一覧を、左のナビにそろえるための形（#567）。
 * 見出し（`title`）と項目の名前（`label`）は、ナビに表示している文言をそのまま使う。
 */
export interface PermissionNavSection {
  title: string;
  items: readonly { label: string; permission: string }[];
}

/** 製品の nav config のセクション（i18n の key と、画面を開くのに必要な権限）。 */
export interface NavConfigSectionLike<K extends string> {
  titleKey: K;
  items: readonly { labelKey: K; sidebarLabelKey?: K; permission: string }[];
}

/**
 * 製品の nav config から、権限管理の一覧の見出しと名前を作る。名前はサイドナビに表示する文言
 * （`sidebarLabelKey` があればそれ、なければ `labelKey`。共通の Sidebar と同じ規則）にする。
 */
export function permissionNavSections<K extends string>(
  sections: readonly NavConfigSectionLike<K>[],
  translate: (key: K) => string,
): PermissionNavSection[] {
  return sections.map((section) => ({
    title: translate(section.titleKey),
    items: section.items.map((item) => ({
      label: translate(item.sidebarLabelKey ?? item.labelKey),
      permission: item.permission,
    })),
  }));
}

/**
 * 権限カタログ（`GET /api/security/permissions`）を、左のナビのグループ・並び順・名前に並べ替える（#567）。
 *
 * - 「AI 活用」の権限は先頭に、3 製品で同じ並び・グループ・名前のまま置く（ナビに無い項目も含む。#7350）。
 * - ナビにある権限は、ナビのセクションを `group`、ナビの項目の名前を `label` にして、ナビの順に並べる。
 * - ナビに無い権限（画面ではなく画面の中の操作を許可する capability など）は、ナビの後ろに
 *   backend のグループ・名前・順序のまま置く。
 * - ナビにあってもカタログに無い権限は出さない（ロールに付けられない）。権限の code・説明・implies は変えない。
 */
export function arrangePermissionsByNav(
  catalog: readonly PermissionDefinition[],
  sections: readonly PermissionNavSection[],
): PermissionDefinition[] {
  const byCode = new Map(catalog.map((permission) => [permission.code, permission]));
  const arranged = AI_USE_PERMISSION_CODES.flatMap((code) => byCode.get(code) ?? []);
  const placed = new Set(arranged.map((permission) => permission.code));
  for (const section of sections) {
    for (const item of section.items) {
      const permission = byCode.get(item.permission);
      if (!permission || placed.has(permission.code)) continue;
      placed.add(permission.code);
      arranged.push({ ...permission, group: section.title, label: item.label });
    }
  }
  return [...arranged, ...catalog.filter((permission) => !placed.has(permission.code))];
}
