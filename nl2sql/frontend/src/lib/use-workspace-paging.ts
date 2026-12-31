import { DEFAULT_PAGE_SIZE, isDataTableSort, PAGE_SIZE_OPTIONS, type DataTableSort } from "@production-ready/ui";
import { useCallback, useMemo } from "react";

import { useWorkspaceState } from "@production-ready/system-settings/sql-screens/components/WorkspaceState";

interface StoredPaging {
  page: number;
  pageSize: number;
  /** 利用者が見出しで選んだ並べ替え（選んでいなければ無い。#7461）。 */
  sort?: DataTableSort;
}

const NO_SORT_KEYS: readonly string[] = [];

/** 保存していた値が壊れていても（古い版・手で書き換えた値）、1 ページ目・既定の件数・既定の並びとして読む。 */
function normalizePaging(value: unknown, defaultPageSize: number, sortKeys: readonly string[]): StoredPaging {
  const record = value && typeof value === "object" ? (value as Partial<StoredPaging>) : {};
  const page = typeof record.page === "number" && Number.isSafeInteger(record.page) && record.page >= 1 ? record.page : 1;
  const pageSize =
    typeof record.pageSize === "number" && (PAGE_SIZE_OPTIONS as readonly number[]).includes(record.pageSize)
      ? record.pageSize
      : defaultPageSize;
  return isDataTableSort(record.sort, sortKeys) ? { page, pageSize, sort: record.sort } : { page, pageSize };
}

/**
 * 一覧のページ番号・表示件数・並べ替えを作業状態に残す（#1891。UX 契約 workspace-state.md「検索・フィルター・ソート・ページ」）。
 *
 * - 再読込・画面の移動のあとも同じページ・同じ表示件数に戻る（同じタブ・同じユーザー・同じ DB の一時草稿）。
 * - 表示件数・並べ替えを変えたら 1 ページ目へ戻す。絞り込みを変えたら呼び出し側が `reset()` で 1 ページ目へ戻す。
 * - 見出しで並べ替える一覧は `sortKeys` に列の key を渡す（module の定数）。`sort` は選んでいなければ null（既定の並び。#7461）。
 * - サーバー側のページング（`OffsetPagination`）は `offset` / `pageSize` を API に渡し、クライアント側の一覧
 *   （`PagedDataTable` / `usePagination`）は `page` / `pageSize` を制御式で渡す。
 * - 保存したページが範囲の外になったとき（行が減った）は、共通の部品が最後のページへ寄せる。
 */
export function useWorkspacePaging(
  field: string,
  defaultPageSize: number = DEFAULT_PAGE_SIZE,
  sortKeys: readonly string[] = NO_SORT_KEYS
) {
  const [stored, setStored] = useWorkspaceState<StoredPaging>(field, { page: 1, pageSize: defaultPageSize });
  const { page, pageSize, sort } = useMemo(
    () => normalizePaging(stored, defaultPageSize, sortKeys),
    [stored, defaultPageSize, sortKeys]
  );

  const setPage = useCallback(
    (next: number) =>
      setStored((current) => {
        const normalized = normalizePaging(current, defaultPageSize, sortKeys);
        const target = Math.max(1, Math.floor(next));
        return normalized.page === target ? current : { ...normalized, page: target };
      }),
    [defaultPageSize, setStored, sortKeys]
  );
  const setPageSize = useCallback(
    (next: number) =>
      setStored((current) => {
        const normalized = normalizePaging(current, defaultPageSize, sortKeys);
        if (normalized.pageSize === next && normalized.page === 1) return current;
        return { ...normalized, page: 1, pageSize: next };
      }),
    [defaultPageSize, setStored, sortKeys]
  );
  const setSort = useCallback(
    (next: DataTableSort) =>
      setStored((current) => ({ ...normalizePaging(current, defaultPageSize, sortKeys), page: 1, sort: next })),
    [defaultPageSize, setStored, sortKeys]
  );
  const reset = useCallback(
    () =>
      setStored((current) => {
        const normalized = normalizePaging(current, defaultPageSize, sortKeys);
        return normalized.page === 1 ? current : { ...normalized, page: 1 };
      }),
    [defaultPageSize, setStored, sortKeys]
  );

  return { page, pageSize, sort: sort ?? null, offset: (page - 1) * pageSize, setPage, setPageSize, setSort, reset };
}

export type WorkspacePaging = ReturnType<typeof useWorkspacePaging>;
