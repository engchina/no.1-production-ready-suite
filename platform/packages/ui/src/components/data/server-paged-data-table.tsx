import { INFORMATION_TABLE_ROW_CLASS, INFORMATION_TABLE_VISIBLE_ROWS } from "../../lib/list-density";
import { cn } from "../../lib/utils";
import { DataTable, type DataTableProps } from "./data-table";
import { PAGE_SIZE_OPTIONS } from "./page-size-select";
import { OffsetPagination } from "./pagination";

export type ServerPagedDataTableProps<T> = Omit<
  DataTableProps<T>,
  "rows" | "loading" | "stickyHeader" | "visibleRows"
> & {
  /** サーバーが返した 1 ページ（共通の `Page`）。 */
  page: { items: T[]; total: number; limit: number; offset: number };
  /** ページの移動（1-based のページ番号と、その offset）。 */
  onPageChange: (page: number, offset: number) => void;
  /** 表示件数を変えたとき。呼び出し側は 1 ページ目へ戻す。 */
  onPageSizeChange: (size: number) => void;
  /** 前の条件・前のページの行を出したまま取り直している間（ページを移らせず、`aria-busy` で伝える）。 */
  stale?: boolean;
  paginationTestId?: string;
  paginationAriaLabel?: string;
};

/**
 * サーバー側（offset / limit / total）でページングする一覧の標準形（#7513。手元で全件を持つ一覧は `PagedDataTable`）。
 * 表頭の固定・表の中の縦スクロール・行の最小の高さと、直下のページ送り（1 件以上なら 1 ページでも出す）を部品が持つ。
 * 保存していたページが範囲外で 0 件が返ったら、`OffsetPagination` が最後のページへ寄せるまで、「ありません」でなく
 * 読み込み中の形を出す。
 */
export function ServerPagedDataTable<T>({
  page,
  onPageChange,
  onPageSizeChange,
  stale = false,
  paginationTestId,
  paginationAriaLabel,
  rowProps,
  ...props
}: ServerPagedDataTableProps<T>) {
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-action" aria-busy={stale || undefined}>
      <DataTable<T>
        {...props}
        rows={page.items}
        loading={page.items.length === 0 && page.total > 0}
        rowProps={(row, index) => {
          const extra = rowProps?.(row, index);
          return { ...extra, className: cn(INFORMATION_TABLE_ROW_CLASS, extra?.className) };
        }}
        stickyHeader
        visibleRows={INFORMATION_TABLE_VISIBLE_ROWS}
      />
      <OffsetPagination
        offset={page.offset}
        limit={page.limit}
        total={page.total}
        count={page.items.length}
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
        pageSizeOptions={PAGE_SIZE_OPTIONS}
        disabled={stale}
        ariaLabel={paginationAriaLabel}
        testId={paginationTestId}
      />
    </div>
  );
}
