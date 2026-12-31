import {
  type ListCountLabels,
  type ListToolbarLabels,
} from "@production-ready/ui";

import { t } from "./i18n";

/** 共通の `ListCount`（`ListToolbar` の `count`）に渡す文言（「全 N 件」「N 件（全 M 件）」。#1891）。 */
export function listCountLabels(): ListCountLabels {
  return {
    total: (total) => t("listCount.total", { total }),
    filtered: (matched, total) => t("listCount.filtered", { matched, total }),
  };
}

/** 共通の `ListToolbar` の絞り込みに渡す文言（「条件をクリア」・狭い画面の「絞り込み（N）」とシート。#1933）。 */
export function listToolbarLabels(): ListToolbarLabels {
  return {
    clearFilters: t("listToolbar.clearFilters"),
    filtersButton: (count) =>
      count > 0 ? t("listToolbar.filtersActive", { count }) : t("listToolbar.filters"),
    filtersSheetTitle: t("listToolbar.filters"),
    filtersSheetClose: t("listToolbar.filtersSheetClose"),
    showResults: (matched) =>
      matched === undefined
        ? t("listToolbar.showResultsUnknown")
        : t("listToolbar.showResults", { count: matched }),
  };
}

/** 一覧のスクロール領域（`ListScrollRegion` / `DataTable` の `scrollAriaLabel`）の読み上げ名（#4636）。 */
export function listScrollLabel(list: string): string {
  return t("common.listScrollLabel", { list });
}
