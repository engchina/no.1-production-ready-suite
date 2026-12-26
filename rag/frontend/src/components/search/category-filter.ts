import { useCallback, useEffect, useMemo } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { CATEGORY_KEYS, type CategoryKey, type CategoryValues } from "@/components/documents/CategorySelectFields";
import { api } from "@/lib/api";
import { t } from "@/lib/i18n";
import { useWorkspaceState } from "@/lib/workspace-state";
import type { FileScopeControl } from "./file-scope";

/**
 * 分類の条件（#7271）。同じ段の中はどれか、段の間はすべてに一致する。値は API の `filters` と同じ形の文字列で、
 * 名前 1 つか、`[["経理","申請"], …]` のように大分類からの名前の並びの配列（別の大分類の下の同じ名前を区別する）。
 */
export type CategoryFilters = CategoryValues;
export const NO_CATEGORY_FILTERS: CategoryFilters = { large_category: "", middle_category: "", small_category: "" };

/** 要求に載せる形（選んだ段だけ）。 */
export type ActiveCategoryFilters = Partial<Record<CategoryKey, string>>;

export type CategoryPath = readonly string[];
export const samePath = (a: CategoryPath, b: CategoryPath) => a.length === b.length && a.every((name, i) => name === b[i]);

export function parseCategoryPaths(value: string | undefined): CategoryPath[] {
  const text = value?.trim() ?? "";
  if (!text) return [];
  if (text.startsWith("[")) {
    try {
      const items: unknown = JSON.parse(text);
      if (Array.isArray(items)) {
        const paths = items.map((item: unknown) => (Array.isArray(item) ? item : [item]));
        if (paths.length && paths.every((path) => path.length && path.every((name) => typeof name === "string"))) return paths as string[][];
      }
    } catch {
      // `[` で始まる名前の分類。
    }
  }
  return [[text]];
}

export function formatCategoryPaths(paths: readonly CategoryPath[]): string {
  const [first] = paths;
  if (!first) return "";
  return paths.length === 1 && first.length === 1 && !first[0].startsWith("[") ? first[0] : JSON.stringify(paths);
}

/** 画面に出す名前。別の親の同じ名前が並ぶときだけ、親の名前を添える。 */
export function categoryPathLabel(path: CategoryPath, among: readonly CategoryPath[]): string {
  const name = path.at(-1) ?? "";
  return among.some((other) => other.at(-1) === name && !samePath(other, path)) ? path.join(" > ") : name;
}

/** 1 つの段の値の文（例「申請、届出」）。 */
export function categoryFilterText(value: string | undefined): string {
  const paths = parseCategoryPaths(value);
  return paths.map((path) => categoryPathLabel(path, paths)).join("、");
}

/** 全部の段の文（例「経理、総務 / 申請」）。何も選んでいなければ空。 */
export function categoryFiltersText(filters: Partial<Record<string, string>> | null | undefined): string {
  return CATEGORY_KEYS.map((key) => categoryFilterText(filters?.[key])).filter(Boolean).join(" / ");
}

/** 要求に載せる条件（選んでいない段は送らない）。 */
export function activeCategoryFilters(filters: CategoryFilters): ActiveCategoryFilters {
  return Object.fromEntries(CATEGORY_KEYS.filter((key) => filters[key]).map((key) => [key, filters[key]]));
}

type Saved = { profileId: string; filters: CategoryFilters };
const none: Saved = { profileId: "", filters: NO_CATEGORY_FILTERS };
function isSaved(value: unknown): value is Saved {
  const saved = value as Partial<Saved> | null;
  return typeof saved?.profileId === "string" && !!saved.filters && CATEGORY_KEYS.every((key) => typeof saved.filters?.[key] === "string");
}

/** 選んだ分類。選んだファイルと同じく、Graph 検索・Wiki 検索・チャットで共有し、プロファイルを変えると外れる（D-7188）。 */
export function useCategoryScope(profileId: string) {
  const [saved, setSaved] = useWorkspaceState("categoryScope.selection", none, isSaved);
  const stale = !!profileId && !!saved.profileId && saved.profileId !== profileId;
  useEffect(() => { if (stale) setSaved(none); }, [stale, setSaved]);
  const filters = saved.profileId === profileId ? saved.filters : NO_CATEGORY_FILTERS;
  const active = useMemo(() => activeCategoryFilters(filters), [filters]);
  return { filters, active, set: (next: CategoryFilters) => setSaved({ profileId, filters: next }) };
}
export type CategoryScope = ReturnType<typeof useCategoryScope>;

/**
 * 図に出した文書が、選んだファイルか分類の外のものか。どちらでも絞っていなければ undefined。
 * 図は当たった文書の相手も出すので、外の相手を「選んでいないファイル」と示す（D-7187）。
 */
export function useOutsideScope(control: Pick<FileScopeControl, "scope" | "categories"> | undefined, documentIds: readonly string[]) {
  const categories = control?.categories;
  const ids = useMemo(() => [...new Set(documentIds)].sort(), [documentIds]);
  const narrowed = !!categories && Object.keys(categories).length > 0;
  const outside = useQuery({
    queryKey: ["category-outside", categories, ids],
    queryFn: () => api.documentsOutsideCategories(ids, categories ?? {}),
    enabled: narrowed && ids.length > 0,
    // 図に足して取り直す間も、前の印を消さない。
    placeholderData: keepPreviousData,
  }).data;
  const others = useMemo(() => new Set(narrowed ? outside?.document_ids : []), [narrowed, outside]);
  const chosen = control?.scope.chosen;
  const test = useCallback(
    (list: readonly string[]) => list.every((id) => others.has(id) || (!!chosen?.size && !chosen.has(id))),
    [others, chosen],
  );
  return others.size || chosen?.size ? test : undefined;
}

/** 絞った検索で何も当たらないときの、次の操作の案内。絞っていなければ undefined。 */
export function narrowedNoResultHint(control: Pick<FileScopeControl, "scope" | "categories"> | undefined) {
  if (control?.scope.files.length) return t("fileScope.noResultHint");
  return control?.categories && Object.keys(control.categories).length ? t("categoryFilter.noResultHint") : undefined;
}
