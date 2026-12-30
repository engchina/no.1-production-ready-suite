import type { ReactNode } from "react";
import {
  DataTable,
  DEFAULT_PAGE_SIZE,
  INFORMATION_TABLE_ROW_CLASS,
  INFORMATION_TABLE_VISIBLE_ROWS,
  isDataTableSort,
  OffsetPagination,
  PAGE_SIZE_OPTIONS,
  PagedDataTable as SharedPagedDataTable,
  TimedLoadingState,
  cn,
  type DataTableProps,
  type DataTableSort,
  type PagedDataTableProps as SharedPagedDataTableProps,
  type CollapsedListLabels,
  type ListCountLabels,
  type ListToolbarLabels,
  offsetForPage,
} from "@production-ready/ui";

import { DataLoadFailure, DataLoadStaleNotice } from "@/components/DataLoadStates";
import { t } from "@/lib/i18n";
import {
  agentPaginationLabels,
  useWorkspaceState,
  type WorkspaceField,
  type WorkspaceValidator,
} from "@production-ready/system-settings/agent-chat";


/** 共通の `ListCount`（`ListToolbar` の `count`）に渡す文言（「全 N 件」「N 件（全 M 件）」。#1891）。 */
export function listCountLabels(): ListCountLabels {
  return {
    total: (total) => t("listCount.total", { total }),
    filtered: (matched, total) => t("listCount.filtered", { matched, total }),
  };
}

/** 増えるブロックを畳む `CollapsedListToggle` の文言（#4636）。 */
export function collapsedListLabels(): CollapsedListLabels {
  return {
    showAll: (total) => t("collapsedList.showAll", { total }),
    showEarlier: (hidden) => t("collapsedList.showEarlier", { hidden }),
    collapse: t("collapsedList.collapse"),
  };
}

/** 共通の `ListToolbar` の `labels`（条件のクリア・狭い置き場所の絞り込みのシート。#1933）。 */
export function listToolbarLabels(): ListToolbarLabels {
  return {
    clearFilters: t("listToolbar.clearFilters"),
    filtersButton: (count) => (count > 0 ? t("listToolbar.filtersActive", { count }) : t("listToolbar.filters")),
    filtersSheetTitle: t("listToolbar.filters"),
    filtersSheetClose: t("listToolbar.filtersSheetClose"),
    showResults: (count) => (count === undefined ? t("listToolbar.showResultsUnknown") : t("listToolbar.showResults", { count })),
  };
}

const isPageNumber: WorkspaceValidator<number> = (value): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1;

export type ListPageKey = WorkspaceField<"lists">;
export type ListPageSizeKey = WorkspaceField<"listPageSize">;

const isPageSize: WorkspaceValidator<number> = (value): value is number =>
  typeof value === "number" && (PAGE_SIZE_OPTIONS as readonly number[]).includes(value);

/**
 * 作業状態に残す一覧の表示件数（`listPageSize` の field。10 / 25 / 50 / 100、既定 100。#1891・#7208）。
 * 選択肢に無い値（壊れた・古い値）は既定に戻す。
 */
export function usePersistedPageSize(key: ListPageSizeKey): [number, (size: number) => void] {
  const [size, setSize] = useWorkspaceState("listPageSize", key, DEFAULT_PAGE_SIZE, isPageSize);
  return [size, setSize];
}

const isStoredSort: WorkspaceValidator<DataTableSort | null> = (value): value is DataTableSort | null =>
  value === null || isDataTableSort(value);

/**
 * 作業状態に残す一覧の並べ替え（`listSort` の field。#7461）。選んでいなければ null（一覧の既定の並び）。
 * 今の一覧に無い列は、`PagedDataTable` が既定の並びに戻す。
 */
export function usePersistedSort(key: ListPageKey): [DataTableSort | null, (sort: DataTableSort) => void] {
  const [sort, setSort] = useWorkspaceState<"listSort", DataTableSort | null>("listSort", key, null, isStoredSort);
  return [sort, setSort];
}

export type PagedDataTableProps<T> = Omit<
  SharedPagedDataTableProps<T>,
  "paginationLabels" | "page" | "onPageChange" | "pageSizeOptions" | "onPageSizeChange"
> & {
  /**
   * ページ番号・表示件数・並べ替えを作業状態（このタブの sessionStorage）に残す一覧の名前（UX 契約 workspace-state.md）。
   * 一覧 → エディタ → 一覧と移動しても、再読込しても同じページ・同じ件数・同じ並びに戻る。
   * 省略すると、ページ・件数・並べ替えは表示している間だけ保つ（開いている対象ごとに変わる一覧など）。
   * 並べ替えを呼び出し側が持つ一覧（`onSortChange`）では、並べ替えはここでは残さない。
   */
  pageKey?: ListPageKey;
  /** 表示件数の選択（10 / 25 / 50 / 100。#1891）を出すか（既定 true）。行が少ないと決まっている一覧だけ false にする。 */
  pageSizeSelectable?: boolean;
};

/**
 * クライアント側で全件を持つ一覧の標準形（#265、NL2SQL が基準）。
 * 共有の PagedDataTable（表頭の固定・md 未満 5 行 / md 以上 10 行の縦スクロール・既定 100 件/ページ・表示件数の選択）に
 * Agent の文言を渡す。定期的な再取得（Run・承認の 5 秒ごと）で行が変わってもページを戻さない
 * （戻すのは `resetKey` か表示件数が変わったときだけ）。
 */
export function PagedDataTable<T>({
  pageKey,
  pageSizeSelectable = true,
  scrollAriaLabel,
  ...props
}: PagedDataTableProps<T>) {
  // 0 件の空の状態（EmptyState など）は表の外に出す。表の中に置くと、横スクロールする幅の広い表の中央に寄り、
  // 375px で文言と「検索語をクリア」が切れる（RAG / NL2SQL も 0 件は表の代わりに空の状態を出す。#808）。
  // 表の外が灰色の地なら、`EmptyState` は自分で白い箱になる（`Card` の中なら枠を持たない。#6251）。
  if (props.rows.length === 0 && props.empty !== undefined && typeof props.empty !== "string") {
    return <>{props.empty}</>;
  }
  const shared = {
    ...props,
    // 表の中の縦スクロール領域に Tab で到達して読み上げられるようにする（WCAG 2.1.1）。
    scrollAriaLabel: scrollAriaLabel ?? listScrollLabel(props.ariaLabel),
    paginationLabels: agentPaginationLabels(),
    pageSizeOptions: pageSizeSelectable ? PAGE_SIZE_OPTIONS : undefined,
  };
  if (!pageKey) return <SharedPagedDataTable<T> {...shared} />;
  const persisted = { ...shared, pageKey, pageSizeSelectable };
  return props.onSortChange ? (
    <PersistedPagedDataTable<T> {...persisted} />
  ) : (
    <PersistedSortPagedDataTable<T> {...persisted} />
  );
}

type PersistedPagedDataTableProps<T> = Omit<
  SharedPagedDataTableProps<T>,
  "page" | "onPageChange" | "onPageSizeChange"
> & {
  pageKey: ListPageKey;
  pageSizeSelectable: boolean;
};

function PersistedSortPagedDataTable<T>(props: PersistedPagedDataTableProps<T>) {
  const [sort, setSort] = usePersistedSort(props.pageKey);
  return <PersistedPagedDataTable<T> {...props} sort={sort} onSortChange={setSort} />;
}

function PersistedPagedDataTable<T>({
  pageKey,
  pageSizeSelectable,
  ...props
}: PersistedPagedDataTableProps<T>) {
  const [page, setPage] = useWorkspaceState("lists", pageKey, 1, isPageNumber);
  const [pageSize, setPageSize] = usePersistedPageSize(pageKey);
  return (
    <SharedPagedDataTable<T>
      {...props}
      page={page}
      onPageChange={setPage}
      pageSize={pageSizeSelectable ? pageSize : props.pageSize}
      onPageSizeChange={pageSizeSelectable ? setPageSize : undefined}
    />
  );
}

/** 一覧の縦スクロール領域の読み上げ名（「〇〇一覧。スクロールできます。」）。 */
export function listScrollLabel(name: string | undefined): string | undefined {
  return name ? t("list.scrollLabel", { name }) : undefined;
}

/** 前回の内容が 0 件か（配列・`items` を持つページ）。残す内容が無いので失敗の表示にする。 */
function isEmptyData(data: unknown): boolean {
  if (Array.isArray(data)) return data.length === 0;
  const items = (data as { items?: unknown } | null)?.items;
  return Array.isArray(items) && items.length === 0;
}

/**
 * TanStack Query の初回の取得・失敗・成功で表示を分ける（UX 契約 messaging.md §3.6 / §3.7）。
 * 読み込み中は「〜を読み込んでいます」と経過時間（`TimedLoadingState`）の下に、内容の形の Skeleton を置いて寸法を予約する。
 * 同じ取得を別の領域でも待つときは、片方を `skeletonOnly` にして経過時間を 1 か所だけにする。
 */
export function QueryState<T>({
  query,
  loadingLabel,
  skeleton,
  skeletonOnly = false,
  testId = "query-loading",
  children,
}: {
  query: {
    isLoading: boolean;
    error: Error | null;
    data?: T;
    refetch?: () => unknown;
    /** 前回の内容を読み取った時刻。渡すと、再取得の失敗で前回の内容を残す（#4217）。 */
    dataUpdatedAt?: number;
    isFetching?: boolean;
  };
  /** i18n 済みの「〜を読み込んでいます」。 */
  loadingLabel: string;
  /** 読み込み後の内容の形をした Skeleton（`TableSkeleton` / `ListSkeleton` / `FormSkeleton` など）。 */
  skeleton: ReactNode;
  skeletonOnly?: boolean;
  testId?: string;
  children: ReactNode;
}) {
  if (query.isLoading) {
    if (skeletonOnly) {
      return (
        <div aria-busy="true" aria-label={loadingLabel} data-testid={testId}>
          {skeleton}
        </div>
      );
    }
    return (
      <TimedLoadingState label={loadingLabel} testId={testId}>
        {skeleton}
      </TimedLoadingState>
    );
  }
  if (query.error) {
    // 取得の失敗は領域だけを占め、再試行を出す（messaging.md §3.6.1）。0 件の空の状態にしない（#4217）。
    const refetch = query.refetch;
    const retry = () => void refetch?.();
    if (query.data !== undefined && query.dataUpdatedAt && !isEmptyData(query.data)) {
      // 前回の内容があれば残し、いつの内容かを示す。
      return (
        <>
          <DataLoadStaleNotice
            error={query.error}
            dataUpdatedAt={query.dataUpdatedAt}
            onRetry={retry}
            retrying={query.isFetching}
          />
          {children}
        </>
      );
    }
    // 接続の失敗は、開ける利用者にだけデータベース設定への導線を再試行の前に出す（#4222）。
    return <DataLoadFailure error={query.error} fallback={t("common.error.load")} onRetry={retry} />;
  }
  return <>{children}</>;
}

/** 作業状態に残す一覧のページ番号（`lists` の field）。サーバー側でページングする一覧で使う（#794）。 */
export function usePersistedPage(pageKey: ListPageKey): [number, (page: number) => void] {
  const [page, setPage] = useWorkspaceState("lists", pageKey, 1, isPageNumber);
  return [page, setPage];
}

/**
 * サーバー側でページングする一覧のページ番号と表示件数（作業状態に残す。#1891）。
 * `offset` / `limit` は API に渡す値。表示件数を変えたら 1 ページ目へ戻す。
 */
export function usePersistedServerPaging(pageKey: ListPageKey) {
  const [page, setPage] = usePersistedPage(pageKey);
  const [pageSize, setPageSize] = usePersistedPageSize(pageKey);
  return {
    page,
    setPage,
    pageSize,
    setPageSize: (size: number) => {
      setPageSize(size);
      setPage(1);
    },
    limit: pageSize,
    offset: offsetForPage(page, pageSize),
  };
}

/**
 * サーバー側でページングする一覧の並べ替え（作業状態に残す。#7461）。`columns` は並べ替えられる列（API の `sort` の値と
 * 同じ列の key）。壊れた値・知らない列は `defaultSort` に戻す。`query` は API に渡す値で、既定の並びのときは
 * undefined（送らない）。並べ替えを変えたら `onChange` で 1 ページ目へ戻す。
 */
export function usePersistedServerSort(
  pageKey: ListPageKey,
  columns: readonly string[],
  defaultSort: DataTableSort,
  onChange: () => void
) {
  const [stored, setStored] = usePersistedSort(pageKey);
  const sort = isDataTableSort(stored, columns) ? stored : defaultSort;
  const isDefault = sort.key === defaultSort.key && sort.direction === defaultSort.direction;
  return {
    sort,
    query: isDefault ? undefined : sort,
    setSort: (next: DataTableSort) => {
      setStored(next);
      onChange();
    },
  };
}

export type ServerPagedDataTableProps<T> = Omit<DataTableProps<T>, "rows" | "stickyHeader" | "visibleRows"> & {
  /** サーバーが返した 1 ページ（共通の `Page`。`items` / `total` / `limit` / `offset`）。 */
  page: { items: T[]; total: number; limit: number; offset: number };
  /** ページの移動（1-based）。作業状態に残すページ番号を変える。 */
  onPageChange: (page: number) => void;
  /** 表示件数を変えたとき（渡すと 10 / 25 / 50 / 100 の選択を出す。#1891）。呼び出し側は 1 ページ目へ戻す。 */
  onPageSizeChange?: (size: number) => void;
  paginationTestId?: string;
  paginationAriaLabel?: string;
};

/**
 * サーバー側でページングする一覧の標準形（#1897。クライアント側の `PagedDataTable` と同じ見た目）。
 * 表頭の固定・表の中の縦スクロール（`INFORMATION_TABLE_VISIBLE_ROWS`）と、直下の共通の `OffsetPagination`。
 * 0 件の空の状態は表の外に出し、範囲外のページ（行が減った・残していたページが無い）は最後のページへ寄せる。
 */
export function ServerPagedDataTable<T>({
  page,
  onPageChange,
  onPageSizeChange,
  paginationTestId,
  paginationAriaLabel,
  rowProps,
  scrollAriaLabel,
  empty,
  ...props
}: ServerPagedDataTableProps<T>) {
  const pager = (
    <OffsetPagination
      offset={page.offset}
      limit={page.limit}
      total={page.total}
      count={page.items.length}
      onPageChange={(next) => onPageChange(next)}
      onPageSizeChange={onPageSizeChange}
      pageSizeOptions={PAGE_SIZE_OPTIONS}
      labels={agentPaginationLabels()}
      ariaLabel={paginationAriaLabel}
      testId={paginationTestId}
    />
  );
  if (page.items.length === 0) {
    return (
      <>
        {empty}
        {pager}
      </>
    );
  }
  return (
    <div className="grid min-w-0 gap-2">
      <DataTable<T>
        {...props}
        rows={page.items}
        rowProps={(row, index) => {
          const extra = rowProps?.(row, index);
          return { ...extra, className: cn(INFORMATION_TABLE_ROW_CLASS, extra?.className) };
        }}
        scrollAriaLabel={scrollAriaLabel ?? listScrollLabel(props.ariaLabel)}
        stickyHeader
        visibleRows={INFORMATION_TABLE_VISIBLE_ROWS}
      />
      {pager}
    </div>
  );
}
