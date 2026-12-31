import {
  type CollapsedListLabels,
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

/** 共通の `ListToolbar` の「条件をクリア」・狭い置き場所の絞り込みのシートの文言（#1933）。 */
export function listToolbarLabels(): ListToolbarLabels {
  return {
    clearFilters: t("listToolbar.clearFilters"),
    filtersButton: (activeCount) =>
      activeCount > 0 ? t("listToolbar.filtersActive", { count: activeCount }) : t("listToolbar.filters"),
    filtersSheetTitle: t("listToolbar.filters"),
    filtersSheetClose: t("listToolbar.filtersClose"),
    showResults: (matched) =>
      matched === undefined ? t("listToolbar.showResults") : t("listToolbar.showMatched", { matched }),
  };
}

/** 一覧のスクロール領域（`ListScrollRegion` / `DataTable` の `scrollAriaLabel`）の読み上げ名（#4636）。 */
export function listScrollLabel(list: string): string {
  return t("security.common.listScrollLabel", { list });
}

/** 増えるブロックを畳む `CollapsedListToggle` の文言（#4636）。 */
export function collapsedListLabels(): CollapsedListLabels {
  return {
    showAll: (total) => t("collapsedList.showAll", { total }),
    showEarlier: (hidden) => t("collapsedList.showEarlier", { hidden }),
    collapse: t("collapsedList.collapse"),
  };
}
