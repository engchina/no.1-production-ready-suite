import { Button, SearchableMultiSelect, SideSheet, type SearchableSelectOption } from "@production-ready/ui";
import { Tags, X } from "lucide-react";
import { useId, useState } from "react";
import { DataLoadFailure } from "@/components/DataLoadStates";
import { CATEGORY_KEYS, type CategoryKey } from "@/components/documents/CategorySelectFields";
import type { DocumentCategory } from "@/lib/api";
import { t } from "@/lib/i18n";
import { useDocumentCategories } from "@/lib/queries";
import { searchableSelectLabels } from "@/lib/searchable-select-labels";
import {
  categoryFiltersText, categoryPathLabel, formatCategoryPaths, NO_CATEGORY_FILTERS, parseCategoryPaths, samePath,
  type CategoryFilters, type CategoryPath,
} from "./category-filter";

type Choice = { path: CategoryPath; children: readonly DocumentCategory[] };
const choices = (nodes: readonly DocumentCategory[], parent: CategoryPath): Choice[] =>
  nodes.map((node) => ({ path: [...parent, node.name], children: node.children }));

/** 名前だけの条件（1 値の `filters`）を、候補にある大分類からの並びにする。候補に無ければそのまま残す。 */
function resolve(paths: readonly CategoryPath[], candidates: readonly Choice[]): CategoryPath[] {
  return paths.flatMap((path) => {
    if (path.length > 1 || candidates.some((item) => samePath(item.path, path))) return [path];
    const named = candidates.filter((item) => item.path.at(-1) === path[0]).map((item) => item.path);
    return named.length ? named : [path];
  });
}

/** 段ごとの候補と選択。候補は、1 つ上の段で選んだ分類の下にあるもの。 */
function levelsOf(filters: CategoryFilters, tree: readonly DocumentCategory[]) {
  return CATEGORY_KEYS.reduce<{ key: CategoryKey; candidates: Choice[]; paths: CategoryPath[] }[]>((levels, key) => {
    const above = levels.at(-1);
    const candidates = above
      ? above.candidates.filter((item) => above.paths.some((path) => samePath(path, item.path))).flatMap((item) => choices(item.children, item.path))
      : choices(tree, []);
    return [...levels, { key, candidates, paths: resolve(parseCategoryPaths(filters[key]), candidates) }];
  }, []);
}

/**
 * 分類で絞る 3 つの複数選択（RAG 検索・チャット・Wiki 検索・Graph 検索で共通。#7271）。中分類は選んだ大分類の下、
 * 小分類は選んだ中分類の下から選ぶ。上の段を外したら、その下の選択も外す。
 */
export function CategoryFilterFields({ idPrefix, filters, onChange, disabled }: {
  idPrefix: string; filters: CategoryFilters; onChange: (filters: CategoryFilters) => void; disabled?: boolean;
}) {
  const categories = useDocumentCategories();
  const levels = levelsOf(filters, categories.data ?? []);
  const change = (index: number, paths: CategoryPath[]) => {
    const next = { ...filters, [levels[index].key]: formatCategoryPaths(paths) };
    let kept = paths;
    for (const level of levels.slice(index + 1)) {
      kept = level.paths.filter((path) => kept.some((parent) => samePath(path.slice(0, -1), parent)));
      next[level.key] = formatCategoryPaths(kept);
    }
    onChange(next);
  };
  return <>
    {levels.map(({ key, candidates: items, paths }, index) => {
      const all = [...items.map((item) => item.path), ...paths.filter((path) => !items.some((item) => samePath(item.path, path)))];
      const options: SearchableSelectOption[] = all.map((path) => ({ value: JSON.stringify(path), label: categoryPathLabel(path, all) }));
      const waiting = index > 0 && !levels[index - 1].paths.length && !paths.length;
      return <SearchableMultiSelect key={key} id={`${idPrefix}-${key}`} width="md" label={t(`search.filters.${key}`)}
        options={options} value={paths.map((path) => JSON.stringify(path))} disabled={disabled || waiting}
        helper={waiting ? t(`documentCategories.select.parentFirst.${key as Exclude<CategoryKey, "large_category">}`) : undefined}
        onValueChange={(values) => change(index, values.map((value) => JSON.parse(value) as string[]))}
        labels={{ ...searchableSelectLabels(), noneSelected: t("documentCategories.select.none") }} />;
    })}
    {categories.isError && categories.data === undefined ? (
      <div className="col-span-full min-w-0">
        <DataLoadFailure error={categories.error} fallback={t("documentCategories.select.loadError")} onRetry={() => void categories.refetch()}
          layout="field" testId={`${idPrefix}-category-load-failed`} />
      </div>
    ) : null}
  </>;
}

/** 分類の条件を開くボタンとシート（チャット・Wiki 検索・Graph 検索で共通）。選んだ分類はボタンに出す。 */
export function CategoryFilterButton({ idPrefix, filters, onChange, disabled }: {
  idPrefix: string; filters: CategoryFilters; onChange: (filters: CategoryFilters) => void; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const sheetId = useId();
  const text = categoryFiltersText(filters);
  const label = t("categoryFilter.button", { value: text || t("categoryFilter.all") });
  return <>
    <Button size="sm" variant="secondary" icon={Tags} disabled={disabled} title={text || undefined} className="max-w-full"
      aria-haspopup="dialog" aria-expanded={open} aria-controls={sheetId} onClick={() => setOpen(true)} data-testid={`${idPrefix}-category-button`}>
      <span className="max-w-60 truncate">{label}</span>
    </Button>
    <SideSheet open={open} onClose={() => setOpen(false)} title={t("search.filters.classificationGroup")} closeLabel={t("categoryFilter.close")}
      side="right" id={sheetId} data-testid={`${idPrefix}-category-sheet`}
      footer={<div className="flex flex-wrap items-center gap-2">
        <Button size="md" onClick={() => setOpen(false)}>{t("categoryFilter.done")}</Button>
        <Button size="md" variant="ghost" icon={X} disabled={!text} onClick={() => onChange(NO_CATEGORY_FILTERS)}>{t("fileScope.clear")}</Button>
      </div>}>
      {/* 閉じている間もシートは描かれるので、候補は開いてから読む。 */}
      {open ? <div className="grid gap-4">
        <p className="text-xs leading-relaxed text-fg-muted">{t("search.filters.classificationHelper")}</p>
        <CategoryFilterFields idPrefix={idPrefix} filters={filters} onChange={onChange} />
      </div> : null}
    </SideSheet>
  </>;
}
