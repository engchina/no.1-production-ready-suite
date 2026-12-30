import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import {
  Fragment,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useId,
  useSyncExternalStore,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from "react";

import { pageBodyRestingBottomInset } from "../app-shell/PageBody";
import { useStickyScrollPadding } from "../app-shell/sticky-scroll-padding";
import { stabilizeMeasuredSize } from "../../lib/measured-size";
import { compareNames } from "../../lib/name-collation";
import { INFORMATION_LIST_MAX_HEIGHT } from "../../lib/list-density";
import { cn } from "../../lib/utils";
import { SelectField } from "../ui/select-field";
import { SKELETON_CLASS } from "../ui/skeleton";

export type SortDirection = "asc" | "desc";

export interface DataTableSort {
  key: string;
  direction: SortDirection;
}

export interface DataTableColumn<T> {
  /** 列キー（sort 識別・fallback 値取得に使う）。 */
  key: string;
  /** 見出し（翻訳済み）。 */
  header: ReactNode;
  /** セル描画。省略時は row[key] を文字列化。 */
  render?: (row: T, index: number) => ReactNode;
  sortable?: boolean;
  /**
   * 並べ替えに使う値（#7461）。`PagedDataTable` / `sortTableRows` が全件をこの値で並べる。文字は名前の順（`compareNames`）、
   * 数は大きさの順、日時は `Date.parse` の値を返す。null・空文字・NaN は、どちらの向きでも末尾に置く。
   * サーバー側で並べ替える一覧（`DataTable` + `OffsetPagination`）は、これを渡さず `sortable` だけを付ける。
   */
  sortValue?: (row: T) => string | number | null | undefined;
  align?: "left" | "right" | "center";
  /** td/th 共通の追加 class。 */
  className?: string;
  headerClassName?: string;
  /** 行を識別する列。`<th scope="row">` として描画する（スクリーンリーダーが行見出しとして読む）。 */
  rowHeader?: boolean;
  /**
   * 行見出しの読み上げ名（`rowHeader` の列だけ）。中身に `IdentifierText` の `<wbr>` があると、Chromium は読み上げ名の
   * 区切りの後に空白を入れる（`server__ tool_ name`）ので、識別子の行見出しは元の値を渡す（#6299）。
   */
  rowHeaderLabel?: (row: T) => string;
  /**
   * 狭い画面（`wideFrom` 未満）での見せ方（#6297）。省略すると常に列で出す（主な列・状態・行の操作）。
   * - `"summary"`: 列を隠し、値を主な列（`rowHeader` の列。無ければ畳まない最初の列）の下の補足に畳む。
   * - `"hidden"`: 列を隠すだけ（主な列が同じ内容を自分で出す列）。
   */
  narrow?: DataTableNarrow;
  /** 列を出し始める幅（既定 `md` = 48rem）。主な列の横に詳細を開く一覧など、列の多い表だけ `lg` / `xl`。 */
  wideFrom?: DataTableBreakpoint;
  /** 補足に出す内容（省略時は `render`）。 */
  renderSummary?: (row: T, index: number) => ReactNode;
  /** 補足に列の見出しを添える（数・日時など、値だけでは何か分からない列）。 */
  summaryLabel?: boolean;
}

/** 狭い画面での列の見せ方（`DataTableColumn.narrow`）。 */
export type DataTableNarrow = "summary" | "hidden";
/** 列を出し始める幅（Tailwind の md = 48rem / lg = 64rem / xl = 80rem）。 */
export type DataTableBreakpoint = "md" | "lg" | "xl";

/** 表示行数。`{ base, md }` は md（48rem）以上で `md` を使う。 */
export type DataTableVisibleRows = number | { base: number; md?: number };

/** 行（`<tr>`）へ渡せる属性。 */
export interface DataTableRowProps {
  className?: string;
  "aria-label"?: string;
  "data-testid"?: string;
}

export interface DataTableProps<T> {
  columns: DataTableColumn<T>[];
  rows: readonly T[];
  getRowKey: (row: T, index: number) => string | number;
  /** 制御式ソート。並べ替え自体は caller が行う（presentational）。 */
  sort?: DataTableSort | null;
  onSortChange?: (sort: DataTableSort) => void;
  /**
   * 行クリック（マウス操作の補助）。行内の button / a / input / label 等を押したときは発火しない。
   * キーボードでは行を選べないため、行を開く・選ぶ操作は行内の button でも提供する。
   */
  onRowClick?: (row: T) => void;
  /** master-detail で詳細に表示中の行。`aria-current="true"` と選択背景を付ける。 */
  selectedRowKey?: string | number | null;
  /** 複数選択（チェックボックス行）で選択背景を付ける。状態はチェックボックス側で伝える。 */
  isRowSelected?: (row: T, index: number) => boolean;
  /** 行ごとの class / aria-label / data-testid。 */
  rowProps?: (row: T, index: number) => DataTableRowProps;
  /** 行の直後に全幅の補足行を描画する（null で描画しない）。 */
  renderRowDetail?: (row: T, index: number) => ReactNode;
  /** 読込中は行の代わりにスケルトンを描画。 */
  loading?: boolean;
  /** 読込中のスケルトン行数（既定は visibleRows の行数、無ければ 3）。 */
  loadingRows?: number;
  /** 行が空かつ非読込のとき表示（EmptyState 等）。 */
  empty?: ReactNode;
  /** 密表示（py を詰める）。 */
  dense?: boolean;
  /** 表頭をスクロール領域の上端に固定する。 */
  stickyHeader?: boolean;
  /**
   * 表頭 + 先頭 N 行の実測高さでスクロール領域の max-height を決め、以降は内部スクロールにする。
   * 2 行セルなどで行高が変わっても N 行ちょうどが見える（固定 rem の計算は行高が変わると行数がずれる）。
   */
  visibleRows?: DataTableVisibleRows;
  /**
   * desktop では後ろのページ送りなどを残し、表示行数の高さから画面（SideSheet の中では本文）の下端まで拡張する。
   * `visibleRows` の無い表（長いセルの `viewport="bounded"`）は、共通の一覧の高さの上限から拡張する（#7462）。
   */
  growToViewport?: boolean;
  /** 縦横のスクロールを親に任せる（全高のシートの本文など）。 */
  scrollWithinParent?: boolean;
  /** visibleRows 未満の行数でも N 行分の高さを確保する（最後の行の高さで補う）。 */
  fillVisibleRows?: boolean;
  /** 外枠（スクロール領域）の追加 class。 */
  className?: string;
  /** `<table>` の追加 class（`table-fixed` / `min-w-[52rem]` 等）。 */
  tableClassName?: string;
  /** テーブルの aria-label（任意）。 */
  ariaLabel?: string;
  /** <table> に付与する data-testid（既存 e2e の getByTestId 互換用）。 */
  testId?: string;
  /** 指定するとスクロール領域を `role="region"` + Tab 到達可能にし、この名前で読み上げる（WCAG 2.1.1）。 */
  scrollAriaLabel?: string;
  /** スクロール領域（外枠）の data-testid。 */
  scrollTestId?: string;
  /** 狭い画面で畳んだ列を並べ替える選択の文言（既定 `DEFAULT_DATA_TABLE_SORT_LABELS`）。 */
  sortLabels?: Partial<DataTableSortLabels>;
  /** 表の上の「並べ替え」の欄の class。枠の無い表（`border-0`）を箱の端まで置くときの余白に使う。 */
  sortSelectClassName?: string;
  /**
   * 列を比べる表（結果の表・プレビュー・比較）。狭い画面でも列を畳まず、表の中で横にスクロールさせる（#6297）。
   * 一覧の表は渡さず、列の `narrow` で畳む。
   */
  horizontalScroll?: boolean;
}

/** 保存していた並べ替え（作業状態）が、今の一覧の列で使えるか。 */
export function isDataTableSort(value: unknown, keys?: readonly string[]): value is DataTableSort {
  if (!value || typeof value !== "object") return false;
  const { key, direction } = value as Partial<DataTableSort>;
  return typeof key === "string" && (direction === "asc" || direction === "desc") && (!keys || keys.includes(key));
}

const isEmptySortValue = (value: string | number | null | undefined) =>
  value == null || value === "" || Number.isNaN(value);

/** 列の `sortValue` で全件を並べた新しい配列。並べ替えが無い・列に `sortValue` が無いときは元の配列のまま（#7461）。 */
export function sortTableRows<T>(
  rows: readonly T[],
  columns: readonly DataTableColumn<T>[],
  sort: DataTableSort | null | undefined
): readonly T[] {
  const sortValue = sort ? columns.find((column) => column.key === sort.key)?.sortValue : undefined;
  if (!sort || !sortValue) return rows;
  return rows
    .map((row) => ({ row, value: sortValue(row) }))
    .sort((left, right) => {
      const leftEmpty = isEmptySortValue(left.value);
      const rightEmpty = isEmptySortValue(right.value);
      if (leftEmpty || rightEmpty) return Number(leftEmpty) - Number(rightEmpty);
      if (typeof left.value === "number" && typeof right.value === "number") {
        return sort.direction === "asc" ? left.value - right.value : right.value - left.value;
      }
      return compareNames(String(left.value), String(right.value), sort.direction);
    })
    .map(({ row }) => row);
}

const ALIGN_CLASS: Record<NonNullable<DataTableColumn<unknown>["align"]>, string> = {
  left: "text-left",
  right: "text-right",
  center: "text-center",
};

/**
 * 選択行: 淡アクセント面 + 先頭セルの左バー（Sidebar の現在地と同じ 0.25rem）。
 * 左バーは選択を背景色の差（1.1:1 程度）だけに頼らず位置と形でも示す（WCAG 1.4.1）。
 * 内側の文字は data-surface-tint="accent"（tokens/colors.css）が淡青面用に 1 段深くする（WCAG 1.4.3）。
 * renderRowDetail の詳細行も、選択行の続きとして同じ面と左バーを持つ。
 */
const SELECTED_ROW_CLASS = "bg-accent-subtle [&>:first-child]:shadow-[inset_0.25rem_0_0_var(--color-accent-fg)]";

/** 行クリックを発火させない行内の操作要素。 */
const INTERACTIVE_SELECTOR =
  'a,button,input,select,textarea,label,summary,[role="button"],[role="checkbox"],[role="link"],[role="menuitem"],[role="switch"],[contenteditable="true"],[data-row-action]';

/** 狭い画面の並べ替えの選択の文言（#6297）。製品の i18n で上書きする。 */
export interface DataTableSortLabels {
  /** 欄のラベル（既定「並べ替え」）。 */
  label: string;
  /** 列を選んでいないとき（一覧の既定の並び）の表示。 */
  unsorted: string;
  /** 選択肢の文言（列の見出しと向き）。 */
  option: (header: string, direction: SortDirection) => string;
}

export const DEFAULT_DATA_TABLE_SORT_LABELS: DataTableSortLabels = {
  label: "並べ替え",
  unsorted: "既定の順",
  option: (header, direction) => `${header}（${direction === "asc" ? "昇順" : "降順"}）`,
};

/**
 * 列を出し始める幅ごとの class（#6297）。Tailwind が class を見つけられるよう、文字列のまま書く。
 * `cell` は列の見出しとセル、`summary` は補足の項目（列が見える幅では隠す）。
 */
const WIDE_FROM_CLASS: Record<DataTableBreakpoint, { cell: string; summary: string }> = {
  md: { cell: "hidden md:table-cell", summary: "md:hidden" },
  lg: { cell: "hidden lg:table-cell", summary: "lg:hidden" },
  xl: { cell: "hidden xl:table-cell", summary: "xl:hidden" },
};
const BREAKPOINT_ORDER: Record<DataTableBreakpoint, number> = { md: 0, lg: 1, xl: 2 };
const WIDE_FROM_QUERY: Record<DataTableBreakpoint, string> = {
  md: "(min-width: 48rem)",
  lg: "(min-width: 64rem)",
  xl: "(min-width: 80rem)",
};
const BREAKPOINTS = Object.keys(WIDE_FROM_QUERY) as DataTableBreakpoint[];
/** 画面の幅が分からない（サーバーの描画・hydration の前）。 */
const WIDTH_UNKNOWN = "unknown";

function subscribeWideFrom(onChange: () => void) {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const lists = BREAKPOINTS.map((breakpoint) => window.matchMedia(WIDE_FROM_QUERY[breakpoint]));
  for (const list of lists) list.addEventListener("change", onChange);
  return () => {
    for (const list of lists) list.removeEventListener("change", onChange);
  };
}

/** 今の画面の幅で列を出せる幅（「md lg」のように空白で区切る）。matchMedia が無い環境は広い画面として扱う。 */
function wideFromSnapshot() {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return BREAKPOINTS.join(" ");
  return BREAKPOINTS.filter((breakpoint) => window.matchMedia(WIDE_FROM_QUERY[breakpoint]).matches).join(" ");
}

/**
 * 畳む列（`narrow`）を今の画面の幅で列に出すか・補足に出すかを決める（#6297）。
 * 隠した側の複製を DOM に置かない（読み上げ・検索・テストの locator が同じ値に 2 回当たらない）。画面の幅が分からない
 * サーバーの描画では両方を描き、CSS（`WIDE_FROM_CLASS`）で片方を隠す。
 */
function useNarrowVisibility() {
  const wide = useSyncExternalStore(subscribeWideFrom, wideFromSnapshot, () => WIDTH_UNKNOWN);
  const known = wide !== WIDTH_UNKNOWN;
  const wideSet = new Set(wide.split(" "));
  const columnShown = <T,>(column: DataTableColumn<T>) =>
    !column.narrow || !known || wideSet.has(column.wideFrom ?? "md");
  const inSummary = <T,>(column: DataTableColumn<T>) =>
    column.narrow === "summary" && (!known || !wideSet.has(column.wideFrom ?? "md"));
  return { columnShown, inSummary };
}

/** 狭い画面で隠す列の class（`narrow` の無い列は空）。 */
function narrowCellClass<T>(column: DataTableColumn<T>) {
  return column.narrow ? WIDE_FROM_CLASS[column.wideFrom ?? "md"].cell : undefined;
}

/**
 * 補足を出す主な列の key（#6297）。`rowHeader` の列、無ければ畳まない最初の列。
 * 補足に畳む列が無ければ undefined。
 */
export function narrowSummaryColumnKey<T>(columns: readonly DataTableColumn<T>[]) {
  if (!columns.some((column) => column.narrow === "summary")) return undefined;
  return (columns.find((column) => column.rowHeader && !column.narrow) ?? columns.find((column) => !column.narrow))?.key;
}

/**
 * 補足に畳む列を、出し始める幅の広い順に並べる（同じ幅の中は列の順）。
 * 幅の広い列ほど狭い画面の長い範囲で補足に出るので、見えている項目が常に先頭に並び、区切りの「·」が先頭に残らない。
 */
export function narrowSummaryColumns<T>(columns: readonly DataTableColumn<T>[]) {
  return columns
    .map((column, index) => ({ column, index }))
    .filter(({ column }) => column.narrow === "summary")
    .sort(
      (a, b) =>
        BREAKPOINT_ORDER[b.column.wideFrom ?? "md"] - BREAKPOINT_ORDER[a.column.wideFrom ?? "md"] || a.index - b.index
    )
    .map(({ column }) => column);
}

/**
 * 見出しの代わりに並べ替える選択（列と向き）。`DataTable` が並べ替えの列を畳む幅で出す。列を置き場所の幅
 * （container query）で隠す表（`RunHistoryTable`）だけが、自分で置く。
 */
export function DataTableSortSelect<T>({
  columns,
  sort,
  onSortChange,
  labels,
  className,
}: {
  columns: readonly DataTableColumn<T>[];
  sort?: DataTableSort | null;
  onSortChange: (sort: DataTableSort) => void;
  labels?: Partial<DataTableSortLabels>;
  className?: string;
}) {
  const id = useId();
  const resolved = { ...DEFAULT_DATA_TABLE_SORT_LABELS, ...labels };
  return (
    <div data-table-narrow-sort="" className={className}>
      <SelectField
        id={id}
        label={resolved.label}
        labelPlacement="inline"
        width="full"
        value={sort ? `${sort.key}:${sort.direction}` : ""}
        placeholder={resolved.unsorted}
        options={columns.flatMap((column) =>
          (["asc", "desc"] as const).map((direction) => ({
            value: `${column.key}:${direction}`,
            label: resolved.option(typeof column.header === "string" ? column.header : column.key, direction),
          }))
        )}
        onValueChange={(next) => {
          const separator = next.lastIndexOf(":");
          onSortChange({ key: next.slice(0, separator), direction: next.slice(separator + 1) as SortDirection });
        }}
      />
    </div>
  );
}

/** md ブレークポイント（Tailwind v4 の md = 48rem。メディアクエリの rem はルート文字サイズに依存しない）。 */
const MD_QUERY = "(min-width: 48rem)";

function ariaSortValue(sort: DataTableSort | null | undefined, key: string) {
  if (!sort || sort.key !== key) return "none" as const;
  return sort.direction === "asc" ? ("ascending" as const) : ("descending" as const);
}

/**
 * 行クリックとして扱わないクリックか。行内の操作要素（行そのものは除く）と、
 * portal で行の外に描画された子（行メニューの項目等。React のイベントは portal からも行へ伝わる）を除く。
 */
export function isInteractiveRowTarget(target: EventTarget | null, row: Element) {
  if (!(target instanceof Element)) return false;
  if (!row.contains(target)) return true;
  const interactive = target.closest(INTERACTIVE_SELECTOR);
  return Boolean(interactive && interactive !== row && row.contains(interactive));
}

/** 表示行数の設定を現在の幅で解決する。 */
export function resolveVisibleRows(visibleRows: DataTableVisibleRows | undefined, isMd: boolean) {
  if (visibleRows == null) return undefined;
  if (typeof visibleRows === "number") return visibleRows;
  return isMd && visibleRows.md != null ? visibleRows.md : visibleRows.base;
}

/**
 * スクロール領域の高さ（border-box）を実測値から求める。
 * tableTop / rowBottoms は同じ座標系（getBoundingClientRect）の値。chrome は border + 横スクロールバー。
 */
export function measureVisibleRowsHeight({
  tableTop,
  headerBottom,
  rowBottoms,
  rows,
  chrome,
  fill,
}: {
  tableTop: number;
  headerBottom: number;
  rowBottoms: readonly number[];
  rows: number;
  chrome: number;
  fill: boolean;
}) {
  if (rows <= 0) return undefined;
  if (rowBottoms.length === 0) return undefined;
  const shown = Math.min(rows, rowBottoms.length);
  let bottom = rowBottoms[shown - 1];
  if (fill && shown < rows) {
    const lastTop = shown >= 2 ? rowBottoms[shown - 2] : headerBottom;
    const lastHeight = Math.max(bottom - lastTop, 0);
    bottom += lastHeight * (rows - shown);
  }
  return Math.ceil(bottom - tableTop + chrome);
}

/**
 * 測り直した高さを、今の値との差が 1px 以内なら大きい方に寄せて変えない（#1222）。
 * 共通の `stabilizeMeasuredSize`（`larger`。中身を収める高さなので欠けさせない）を使う。
 */
export function stabilizeMeasuredHeight(current: number | undefined, next: number | undefined) {
  return stabilizeMeasuredSize(current, next, { prefer: "larger" });
}

/**
 * `ResizeObserver` の通知で測り直すか（#1232）。
 *
 * 測った高さは同じスクロール領域の `max-height` / `height` に書くので、スクロール領域の「高さ」の変化には
 * 自分の書き込みが含まれる。それにも測り直すと、拡大 125% などの丸めで測り直しの値が前と 1〜2px 違う
 * たびに書き直し → 測り直し … と循環し、下までスクロールした画面が揺れ続ける（#1222 のヒステリシスは
 * 1px の往復しか止めない）。スクロール領域は幅が変わったとき（横スクロールバーの出入り・分割ペインの
 * ドラッグ・サイドバーの開閉）だけ測り直し、行の追加・折り返しなど内容の変化は表の通知で測り直す。
 * `widths.scroller` は前回の通知のスクロール領域の幅（content-box）で、この関数が更新する。
 */
export function shouldRemeasureOnResize(
  entries: ReadonlyArray<{ target: unknown; contentRect: { width: number } }>,
  scroller: unknown,
  widths: { scroller?: number }
) {
  let remeasure = false;
  for (const entry of entries) {
    if (entry.target === scroller) {
      const width = entry.contentRect.width;
      if (widths.scroller !== undefined && widths.scroller === width) continue;
      widths.scroller = width;
    }
    remeasure = true;
  }
  return remeasure;
}

/** 要素の上端のページの中の位置（px）。復元済みのページスクロールを高さの余白と取り違えないよう、スクロールの分を足す。 */
export function topInPage(element: Element) {
  let top = element.getBoundingClientRect().top + window.scrollY;
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(parent).overflowY)) top += parent.scrollTop;
  }
  return top;
}

/**
 * スクロール領域を下端まで伸ばしたときの高さ（px。`growToViewport`）。自分の高さには依らない（測り直しで循環しない）。
 *
 * - SideSheet の中: 本文の下端（footer があればその直上）まで。表の後ろの内容（ページ送り・操作）の高さを残す（#7430）。
 * - ページ: 画面の下端まで。ページ送り（4.5rem）と PageBody の通常の下余白（1.5rem）を残す。通知の表示中だけ足す余白
 *   （#5388）は数えない（通知の表示中に測り直しても表が低くならず、通知が消えた後に低いまま残らない）。
 */
export function roomToBottom(scroller: Element) {
  const sheet = scroller.closest("[data-side-sheet-body]");
  if (sheet) {
    const own = scroller.getBoundingClientRect();
    const contentBottom = Math.max(...Array.from(sheet.children, (child) => child.getBoundingClientRect().bottom));
    const padding = Number.parseFloat(getComputedStyle(sheet).paddingBottom) || 0;
    const sheetBottom = sheet.getBoundingClientRect().top + sheet.clientHeight - padding;
    return Math.floor(sheetBottom - (own.top + sheet.scrollTop) - (contentBottom - own.bottom));
  }
  const rootRem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
  const body = scroller.closest("[data-page-body]");
  const bodyBottom = body ? pageBodyRestingBottomInset(body) : 1.5 * rootRem;
  return window.innerHeight - topInPage(scroller) - 4.5 * rootRem - bodyBottom;
}

function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(false);
  useLayoutEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(query);
    setMatches(media.matches);
    const onChange = () => setMatches(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}

/**
 * 共通データテーブル。列定義 + 制御式ソート（aria-sort）+ 空/読込 + 横スクロール内蔵。
 * 一覧に必要な固定表頭・表示行数の固定・行の選択状態も持つ。生 <table> の手書きを置換する。
 */
export function DataTable<T>({
  columns,
  rows,
  getRowKey,
  sort,
  onSortChange,
  onRowClick,
  selectedRowKey,
  isRowSelected,
  rowProps,
  renderRowDetail,
  loading,
  loadingRows,
  empty,
  dense,
  stickyHeader,
  visibleRows,
  growToViewport = false,
  scrollWithinParent = false,
  fillVisibleRows,
  className,
  tableClassName,
  ariaLabel,
  testId,
  scrollAriaLabel,
  scrollTestId,
  sortLabels: sortLabelOverrides,
  sortSelectClassName,
  horizontalScroll = false,
}: DataTableProps<T>) {
  // 行の高さはトークンの最小の高さで決め、上下の余白は詰める（#6150）。`<td>` の height は最小の高さとして働く。
  // dense（根拠の抜粋・原文の表など、文章の中の小さな表）は最小の高さを持たず、今までどおり内容の高さにする。
  const cellPad = dense ? "px-3 py-1.5" : "h-[var(--table-row-height)] px-3 py-1";
  // 表頭の高さは並べ替えの列見出しと同じ（--button-height-sm。マウス 32px・タッチ端末 44px。buttons.md §6.1）。
  const headerPad = "h-[var(--button-height-sm)] px-3 py-1";
  const scrollRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  // 表の中でスクロールするとき、Tab でフォーカスした行の操作を貼り付いた表頭の下に隠さない（WCAG 2.4.11。#6303）。
  const theadRef = useRef<HTMLTableSectionElement>(null);
  useStickyScrollPadding(theadRef);
  const isMd = useMediaQuery(MD_QUERY);
  const rowLimit = resolveVisibleRows(visibleRows, isMd);
  const skeletonRows = loadingRows ?? rowLimit ?? 3;
  const [measuredHeight, setMeasuredHeight] = useState<number>();
  const selectable = selectedRowKey !== undefined || Boolean(isRowSelected);
  // 狭い画面の見せ方（#6297）: 列を畳む表か、列を比べるので横にスクロールさせる表か。
  const narrowLayout = horizontalScroll ? "scroll" : columns.some((column) => column.narrow) ? "collapse" : undefined;
  const summaryKey = narrowSummaryColumnKey(columns);
  const { columnShown, inSummary } = useNarrowVisibility();
  // 今の幅で出す列と、補足に畳む列（隠した側は描かない）。
  const visibleColumns = columns.filter(columnShown);
  const summaryColumns = summaryKey ? narrowSummaryColumns(columns).filter(inSummary) : [];
  // 並べ替えできる列を畳んだ幅では、見出しの代わりに表の上の選択で並べ替える（今の並べ替えもここに出す）。
  const sortableColumns = onSortChange ? columns.filter((column) => column.sortable) : [];
  const showSortSelect = sortableColumns.some((column) => !columnShown(column));
  // 選択を出しうる表（並べ替えできる列を畳む表）は、選択と表を 1 つのかたまり（`data-data-table-group`）に入れる。
  // 選択は表の見出しの代わりなので、表の直上に置く失敗の文などはかたまりの直上に来る。かたまりは幅に関わらず置き、
  // 幅が変わっても表を作り直さない。
  const narrowSortGroup = sortableColumns.some((column) => column.narrow);
  // 補足は、畳む列のうち最も広い幅で出し始める列が見える幅から隠す（並びの先頭がその列）。
  const summaryHideClass = summaryColumns[0] ? WIDE_FROM_CLASS[summaryColumns[0].wideFrom ?? "md"].summary : undefined;

  function renderNarrowSummary(row: T, index: number) {
    const items = summaryColumns.flatMap((column) => {
      const value = column.renderSummary
        ? column.renderSummary(row, index)
        : column.render
          ? column.render(row, index)
          : String((row as Record<string, unknown>)[column.key] ?? "");
      if (value == null || value === false || value === "") return [];
      return [{ column, value }];
    });
    if (items.length === 0) return null;
    return (
      // 補足は主な列の下に、値を「·」で区切って並べる（RowTitleButton の補足と同じ 12px・副次の色）。
      // 区切りは項目の中に持たせ、項目ごとに列が見える幅で隠す（見えている項目が先頭に並ぶ順にしてある）。
      // 主な列が 1 行（whitespace-nowrap）でも補足は折り返し、長い ID・長い文言の StatusBadge でも表の幅を広げない。
      <div
        className={cn("mt-0.5 whitespace-normal text-xs font-normal leading-5 text-fg-muted [overflow-wrap:anywhere] [&_[data-status-variant]]:whitespace-normal", summaryHideClass)}
        data-table-narrow-summary=""
      >
        {items.map(({ column, value }, itemIndex) => (
          <span
            key={column.key}
            data-table-narrow-summary-item={column.key}
            className={WIDE_FROM_CLASS[column.wideFrom ?? "md"].summary}
          >
            {itemIndex > 0 ? <span aria-hidden="true">{" · "}</span> : null}
            {column.summaryLabel ? <>{column.header}{" "}</> : null}
            {value}
            {/* 並べ替えの基準の列は、向きの印を添える（読み上げは表の上の選択が持つ）。 */}
            {sort?.key === column.key ? (
              <SortMark direction={sort.direction} />
            ) : null}
          </span>
        ))}
      </div>
    );
  }

  // growToViewport で高さを決めたときの、下端までの高さ（px）。
  const measuredRoom = useRef(0);
  const measure = useCallback(() => {
    const scroller = scrollRef.current;
    const table = tableRef.current;
    if (!scroller || !table || (rowLimit == null && !(growToViewport && isMd))) {
      setMeasuredHeight(undefined);
      return;
    }
    if (rowLimit == null) {
      measuredRoom.current = roomToBottom(scroller);
      setMeasuredHeight((current) => stabilizeMeasuredHeight(current, measuredRoom.current));
      return;
    }
    const tableTop = table.getBoundingClientRect().top;
    const header = table.tHead?.getBoundingClientRect();
    const body = table.tBodies[0];
    const rowBottoms: number[] = [];
    // 補足行（renderRowDetail）は直前のデータ行に含めて数える。
    for (const row of Array.from(body?.rows ?? [])) {
      if (row.dataset.rowKind === "detail") {
        if (rowBottoms.length > 0) rowBottoms[rowBottoms.length - 1] = row.getBoundingClientRect().bottom;
        continue;
      }
      if (row.dataset.rowKind !== "data" && row.dataset.rowKind !== "skeleton") continue;
      rowBottoms.push(row.getBoundingClientRect().bottom);
    }
    const chrome = scroller.offsetHeight - scroller.clientHeight;
    let next = measureVisibleRowsHeight({
      tableTop,
      headerBottom: header?.bottom ?? tableTop,
      rowBottoms,
      rows: rowLimit,
      chrome,
      fill: Boolean(fillVisibleRows),
    });
    if (growToViewport && isMd && next != null) {
      measuredRoom.current = roomToBottom(scroller);
      next = Math.max(next, measuredRoom.current);
    }
    setMeasuredHeight((current) => {
      const stable = stabilizeMeasuredHeight(current, next);
      return stable === current ? current : stable;
    });
  }, [rowLimit, fillVisibleRows, growToViewport, isMd]);

  useLayoutEffect(() => {
    measure();
    if ((rowLimit == null && !growToViewport) || typeof ResizeObserver === "undefined") return;
    const scroller = scrollRef.current;
    // 自分で書いた高さの変化（スクロール領域の高さだけの変化）では測り直さない（#1232）。
    const widths: { scroller?: number } = {};
    const observer = new ResizeObserver((entries) => {
      if (shouldRemeasureOnResize(entries, scroller, widths)) measure();
    });
    if (tableRef.current) observer.observe(tableRef.current);
    if (scroller) observer.observe(scroller);
    window.addEventListener("resize", measure);
    // 下端まで伸ばす表は、上の内容（後から出る通知・折り返したツールバー）で押し下げられたら測り直す（#7055）。
    // 本文の高さは表自身の伸び縮みでも変わるので、下端までの高さが変わったときだけにする（自分の書き込みで循環しない）。
    // 狭い画面は下端までの高さを使わないので見ない。
    const container = growToViewport && isMd ? scroller?.closest("[data-side-sheet-body], [data-page-body]") : null;
    const bodyObserver = new ResizeObserver(() => {
      if (scroller && Math.abs(roomToBottom(scroller) - measuredRoom.current) > 1) measure();
    });
    if (container) bodyObserver.observe(container);
    // シートの本文は中身が増えても高さが変わらないので、中身も見る。
    if (container?.matches("[data-side-sheet-body]")) for (const child of container.children) bodyObserver.observe(child);
    return () => {
      observer.disconnect();
      bodyObserver.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [measure, rowLimit, growToViewport, isMd, rows, loading]);

  function toggleSort(key: string) {
    if (!onSortChange) return;
    const nextDirection: SortDirection =
      sort?.key === key && sort.direction === "asc" ? "desc" : "asc";
    onSortChange({ key, direction: nextDirection });
  }

  function handleRowClick(event: MouseEvent<HTMLTableRowElement>, row: T) {
    if (!onRowClick || isInteractiveRowTarget(event.target, event.currentTarget)) return;
    onRowClick(row);
  }

  const showEmpty = !loading && rows.length === 0;
  const scrollable = rowLimit != null || Boolean(scrollAriaLabel);
  const scrollStyle: CSSProperties | undefined =
    measuredHeight == null
      ? undefined
      : rowLimit == null
        ? { maxHeight: `max(${INFORMATION_LIST_MAX_HEIGHT}, ${measuredHeight}px)` }
        : fillVisibleRows
          ? { height: measuredHeight, maxHeight: measuredHeight }
          : { maxHeight: measuredHeight };
  // sticky の表頭はスクロールすると tbody の上罫線が離れるため、罫線を th の内側に持たせる。
  const headerCellSticky = stickyHeader ? "shadow-[inset_0_-1px_0_var(--color-border)]" : undefined;

  const sortControl =
    showSortSelect && onSortChange ? (
      <DataTableSortSelect columns={sortableColumns} sort={sort} onSortChange={onSortChange} labels={sortLabelOverrides} className={cn("shrink-0", sortSelectClassName)} />
    ) : null;

  const table = (
    <div
      ref={scrollRef}
      role={scrollAriaLabel ? "region" : undefined}
      aria-label={scrollAriaLabel}
      tabIndex={scrollAriaLabel ? 0 : undefined}
      data-testid={scrollTestId}
      style={scrollStyle}
      className={cn(
        // relative: 行の中の読み上げ専用のラベル（`sr-only` は position: absolute）の包含ブロックを表のスクロール領域にする。
        // 無いと包含ブロックが表の外になり、横スクロールで隠れた列のラベルが本文（main）を横にはみ出させる。
        // 外枠と角丸を持つ白い箱（灰色の地・ほかの箱の上で、表の範囲が分かるように。#6241）。
        "relative rounded-md border border-border bg-surface",
        // 空の表示を、見えている幅（`100cqw`）に合わせるための入れ物（#7185）。
        showEmpty && "@container",
        scrollWithinParent ? "overflow-visible" : scrollable ? "overflow-auto [scrollbar-gutter:stable]" : "overflow-x-auto",
        scrollAriaLabel && "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring",
        className
      )}
      data-data-table=""
      // 高さの決め方。rows: 表示行数で止まる / viewport: 画面・シートの本文の下端まで伸びる（e2e の共通の検査が、伸びない主な一覧を見つける。#7055）。
      data-table-height={growToViewport ? "viewport" : rowLimit == null ? undefined : "rows"}
      data-narrow-layout={narrowLayout}
    >
      <table
        ref={tableRef}
        className={cn("min-w-full text-left text-xs", !stickyHeader && "divide-y divide-border", tableClassName)}
        aria-label={ariaLabel}
        data-testid={testId}
      >
        {/* 表頭は窪みの地で、行と色で分ける（#6239）。 */}
        <thead ref={theadRef} className={cn("bg-surface-sunken text-fg-muted", stickyHeader && "sticky top-0 z-10")}>
          <tr>
            {visibleColumns.map((column) => {
              const alignClass = column.align ? ALIGN_CLASS[column.align] : "text-left";
              if (column.sortable && onSortChange) {
                const active = sort?.key === column.key;
                const Icon = !active ? ArrowUpDown : sort?.direction === "asc" ? ArrowUp : ArrowDown;
                return (
                  <th
                    key={column.key}
                    scope="col"
                    aria-sort={ariaSortValue(sort, column.key)}
                    className={cn("p-0", alignClass, "font-semibold", headerCellSticky, narrowCellClass(column), column.headerClassName)}
                  >
                    {/* 当たり判定は <th> 全体（文字高だけのボタンは 24px の最小タップ領域を割る）。タッチ端末では 44px。 */}
                    <button
                      type="button"
                      onClick={() => toggleSort(column.key)}
                      className={cn(
                        "px-3 py-1",
                        "flex min-h-[var(--button-height-sm)] w-full cursor-pointer items-center gap-1 whitespace-nowrap font-semibold transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring forced-colors:hover:bg-[Highlight] forced-colors:hover:text-[HighlightText]",
                        column.align === "right" ? "justify-end" : column.align === "center" ? "justify-center" : "justify-start",
                        active ? "text-fg" : "text-fg-muted"
                      )}
                    >
                      <span>{column.header}</span>
                      <Icon size={14} className="shrink-0" aria-hidden="true" />
                    </button>
                  </th>
                );
              }
              return (
                <th
                  key={column.key}
                  scope="col"
                  className={cn(headerPad, alignClass, "font-semibold", "whitespace-nowrap", headerCellSticky, narrowCellClass(column), column.headerClassName)}
                >
                  {column.header}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-border/70 text-fg">
          {loading
            ? Array.from({ length: skeletonRows }).map((_, rowIndex) => (
                <tr key={`skeleton-${rowIndex}`} aria-hidden="true" data-row-kind="skeleton">
                  {visibleColumns.map((column) => (
                    <td key={column.key} className={cn(cellPad, narrowCellClass(column))}>
                      <span className={cn(SKELETON_CLASS, "block h-4 w-full rounded-sm")} />
                    </td>
                  ))}
                </tr>
              ))
            : rows.map((row, index) => {
                const rowKey = getRowKey(row, index);
                const current = selectedRowKey != null && rowKey === selectedRowKey;
                const selected = current || Boolean(isRowSelected?.(row, index));
                const extra = rowProps?.(row, index);
                const detail = renderRowDetail?.(row, index);
                return (
                  <Fragment key={rowKey}>
                    <tr
                      data-row-kind="data"
                      data-selected={selectable ? (selected ? "true" : "false") : undefined}
                      data-surface-tint={selected ? "accent" : undefined}
                      // ホバー中だけ灰色の地を塗る行は、その間だけ内側の副次の文字を 1 段深くする（tokens/colors.css。#4639）。
                      data-surface-tint-hover={!selected && onRowClick ? "neutral" : undefined}
                      aria-current={current ? "true" : undefined}
                      aria-label={extra?.["aria-label"]}
                      data-testid={extra?.["data-testid"]}
                      onClick={onRowClick ? (event) => handleRowClick(event, row) : undefined}
                      className={cn(
                        (onRowClick || selectable) && "transition-colors",
                        onRowClick && "cursor-pointer",
                        selected ? SELECTED_ROW_CLASS : onRowClick && "hover:bg-surface-hover",
                        extra?.className
                      )}
                    >
                      {visibleColumns.map((column) => {
                        const alignClass = column.align ? ALIGN_CLASS[column.align] : "text-left";
                        const value = column.render
                          ? column.render(row, index)
                          : String((row as Record<string, unknown>)[column.key] ?? "");
                        const content =
                          column.key === summaryKey ? (
                            <>
                              {value}
                              {renderNarrowSummary(row, index)}
                            </>
                          ) : (
                            value
                          );
                        const cellClass = cn(cellPad, alignClass, column.rowHeader && "font-normal", narrowCellClass(column), column.className);
                        return column.rowHeader ? (
                          <th key={column.key} scope="row" aria-label={column.rowHeaderLabel?.(row)} className={cellClass}>
                            {content}
                          </th>
                        ) : (
                          <td key={column.key} className={cellClass}>
                            {content}
                          </td>
                        );
                      })}
                    </tr>
                    {detail != null && detail !== false ? (
                      <tr
                        data-row-kind="detail"
                        data-surface-tint={selected ? "accent" : undefined}
                        className={selected ? SELECTED_ROW_CLASS : undefined}
                      >
                        {/* 行の下に開く詳細は一覧の行ではないので、行の最小の高さと詰めた余白を使わない（#6150）。 */}
                        <td colSpan={Math.max(visibleColumns.length, 1)} className={dense ? cellPad : "px-3 py-2"}>
                          {detail}
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
          {showEmpty ? (
            <tr>
              <td colSpan={Math.max(visibleColumns.length, 1)} className="px-3 py-6 text-center text-fg-muted">
                {/* 見出しの行が横にあふれても、見えている領域の中央に出す（左右の余白は td の px-3。#7185）。 */}
                <div className="sticky left-3 w-[calc(100cqw-1.5rem)]">{empty}</div>
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
  return narrowSortGroup ? (
    // 高さの決まった列（ListDetailLayout）の中では、表と同じように縮む（縮まないと表の中でスクロールせず、表頭が固定されない）。
    <div className="flex min-h-0 min-w-0 flex-col gap-2" data-data-table-group="">
      {sortControl}
      {table}
    </div>
  ) : (
    table
  );
}

/** 補足の中の並べ替えの向きの印。 */
function SortMark({ direction }: { direction: SortDirection }) {
  const Icon = direction === "asc" ? ArrowUp : ArrowDown;
  return <Icon size={12} className="ml-0.5 inline-block align-[-2px]" aria-hidden="true" data-table-narrow-sort-mark={direction} />;
}
