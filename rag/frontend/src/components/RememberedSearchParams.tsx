import { useEffect, type ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";

import { readWorkspace, writeWorkspace, type WorkspaceField } from "@production-ready/system-settings/rag-screens/lib/workspace-state";

function isSearchString(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("?") && value.length <= 2000;
}

/**
 * URL の検索パラメータで絞り込み・並べ替え・ページを持つ画面の作業状態を、
 * サイドナビなどでパラメータなしの URL へ戻ったときにも復元する（workspace-state.md）。
 * 再読込は URL がそのまま残るため、ここでは同じタブ内のページ往復だけを補う。
 * `omit` は復元しないパラメータ（開いていた詳細。サイドナビからは一覧を開く。#7916）。
 */
export function RememberedSearchParams({
  field,
  omit,
  children,
}: {
  field: WorkspaceField;
  omit?: string;
  children: ReactNode;
}) {
  const location = useLocation();
  const saved = location.search ? null : readWorkspace(field, "", isSearchString);

  useEffect(() => {
    if (!location.search) return;
    const params = new URLSearchParams(location.search);
    if (omit) params.delete(omit);
    // 「?」だけを残すと、復元の移動先が今の URL と同じになり、画面が空白のまま止まる。
    writeWorkspace(field, params.size ? `?${params.toString()}` : "");
  }, [field, location.search, omit]);

  if (saved) {
    return <Navigate to={{ pathname: location.pathname, search: saved, hash: location.hash }} replace />;
  }
  return children;
}
