import { Plus, RefreshCw, Table2 } from "lucide-react";
import { useId, useMemo, useState, type ReactNode } from "react";

import {
  MessageText,
  Button,
  Banner,
  EmptyState,
  LoadMoreFooter,
  Skeleton,
  TimedLoadingState,
  DisclosureChevron,
  IdentifierText,
  ListToolbar,
  SearchField,
  INFORMATION_LIST_SCROLL_CLASS,
  matchesQuery,
} from "@production-ready/ui";

import { t } from "../lib/i18n";
import { SchemaRefreshProcessing } from "./SchemaRefreshFeedback";
import {
  buildSchemaInsertText,
  buildSchemaSqlIdentifierText,
  buildTableInsertText,
  buildTableSqlIdentifierText,
  normalizeObjectIdentifier,
  schemaTableQualifiedName,
} from "../workbenchState";
import { formatDbObjectPart } from "../dbObjectIdentity";
import { DbObjectName } from "./DbObjectName";
import { formatSampleValues, formatSchemaCount } from "../schemaDisplayCore";
import { schemaReferenceListCount } from "../schemaReferenceCount";
import type { SchemaCatalog, SchemaColumn, SchemaTable } from "../types";

type SchemaInsertMode = "logical" | "physical";

/**
 * クエリ/SQL への挿入補助に特化した compact なスキーマピッカー。
 * 業界のスキーマブラウザ慣行に合わせ、密なツリー（名前は切らずに折り返す。#6321） + 行クリック=挿入 +
 * 詳細（型・サンプル・コメント）は tooltip、検索時は一致テーブルを自動展開する。
 */
export function SchemaReferencePanel({
  catalog,
  loading,
  loadingIndicator = true,
  loadFailed = false,
  profileUnselected = false,
  disabled,
  insertMode = "logical",
  allowedTableNames = null,
  scopeAppliedByServer = false,
  onRefreshSchema,
  refreshing = false,
  refreshStarting = false,
  refreshError,
  showRefreshProgress = true,
  searchQuery,
  onSearchQueryChange,
  hasMore = false,
  loadingMore = false,
  loadMoreError = "",
  totalCount,
  unfilteredTotalCount,
  detailLoadError = "",
  onLoadMore,
  onRetryLoadMore,
  onDismissDetailLoadError,
  onExpandTable,
  onInsert,
}: {
  catalog: SchemaCatalog | null;
  loading: boolean;
  /**
   * 表の一覧を読み取れなかった（#4222）。表が 1 件も無いときは「一致する表または項目がありません」・空のスキーマの
   * 案内・件数を出さない（0 件と言い切れない）。原因と再試行はページの先頭の案内が出す。
   */
  loadFailed?: boolean;
  /**
   * 読み込み中に文言と経過時間を出すか（既定 true）。同じ領域の先頭が別の読み込みの経過時間を出している間は
   * false にして、表の一覧の形の Skeleton だけを出す（1 つの領域に経過時間は 1 か所。#4649）。
   */
  loadingIndicator?: boolean;
  /**
   * 業務プロファイルが未選択・使えないので表を取りに行っていない（#3413）。読み込み中にせず、選ぶと表と列を出すと
   * 案内する（検索欄は無効、件数・「スキーマ未取得です」の案内は出さない）。
   */
  profileUnselected?: boolean;
  disabled?: boolean;
  insertMode?: SchemaInsertMode;
  /** 非 null のとき、この表名集合（正規化比較）に絞り込む。null は全表表示。 */
  allowedTableNames?: string[] | null;
  /**
   * API が同じ業務プロファイルの許可する表で絞って返す（`profile_id` を渡している）とき true。
   * `allowedTableNames` で絞っていても、API の total（`totalCount`）をそのまま件数に使う（#1891）。
   */
  scopeAppliedByServer?: boolean;
  /** catalog が空のときに「DB 構造を再取得」導線を出す（POST /api/schema/refresh-jobs）。 */
  onRefreshSchema?: () => void;
  /** スキーマの更新の送信中または job の実行中（進行の表示を出し、更新のボタンを無効にする）。 */
  refreshing?: boolean;
  /**
   * このパネルの「DB 構造を再取得」で始めた更新の送信中。このときだけボタンを loading にする。job の間と、
   * ほかのボタン（ページヘッダーなど）で始めた更新では無効にするだけ（buttons §8、#821）。
   */
  refreshStarting?: boolean;
  /**
   * 更新の進行をこのパネルに出すか（既定 true）。案内の中のボタンで始めた更新は、その案内が進行を出すので
   * false を渡す（同じ処理の詳細表示は 1 つ。messaging §3.7・§10.2、#2034）。
   */
  showRefreshProgress?: boolean;
  /**
   * 「DB 構造を再取得」で始めた再取得の失敗（`OperationErrorBanner`）。押したボタンの直下に出す（進行と同じパネルの中。
   * ページの先頭へ送らない。messaging.md §10.1。#6213）。
   */
  refreshError?: ReactNode;
  searchQuery?: string;
  onSearchQueryChange?: (value: string) => void;
  hasMore?: boolean;
  loadingMore?: boolean;
  loadMoreError?: string;
  /**
   * 今の検索語に一致した全件（API の total。任意）。読み込んだ範囲の外にも続きがあるとき（hasMore）の件数に使う。
   * `allowedTableNames` で画面の側だけが絞るときは API の total が表示の件数と合わないので使わない
   * （`scopeAppliedByServer` のときは使う）。
   */
  totalCount?: number | null;
  /** 絞り込む前の全件（任意。「N 件（全 M 件）」の M）。 */
  unfilteredTotalCount?: number | null;
  detailLoadError?: string;
  onLoadMore?: () => void;
  onRetryLoadMore?: () => void;
  onDismissDetailLoadError?: () => void;
  onExpandTable?: (table: SchemaTable) => void;
  onInsert: (text: string) => void;
}) {
  const [localQuery, setLocalQuery] = useState("");
  const query = searchQuery ?? localQuery;
  const searchId = useId();
  const setQuery = (value: string) => {
    if (onSearchQueryChange) onSearchQueryChange(value);
    else setLocalQuery(value);
  };
  // アコーディオン: 同時に展開できる表は 1 つだけ（外側スクロール量を抑える）。
  const [expandedTable, setExpandedTable] = useState<string | null>(null);

  const allowedSet = useMemo(
    () =>
      allowedTableNames
        ? new Set(allowedTableNames.map(normalizeObjectIdentifier))
        : null,
    [allowedTableNames]
  );

  const catalogEmpty = (catalog?.tables.length ?? 0) === 0;
  const searching = query.trim().length > 0;

  const scopedTables = useMemo(() => {
    if (!catalog) return [];
    if (!allowedSet) return catalog.tables;
    return catalog.tables.filter((table) => {
      const qualifiedName = normalizeObjectIdentifier(schemaTableQualifiedName(table));
      // table_name はカタログ上の名前（引用符なし）。引用が必要な名前だけ `"..."` で囲んで照合する。
      const objectName = formatDbObjectPart(table.table_name);
      // legacy profile は非修飾名、新しい cross-schema profile は OWNER.OBJECT を保持する。
      return allowedSet.has(qualifiedName) || allowedSet.has(objectName);
    });
  }, [catalog, allowedSet]);

  const filteredTables = useMemo(() => {
    // controlled query は server-side 検索済み。summary に未取得の列が無くても結果を隠さない。
    if (!query.trim() || onSearchQueryChange) return scopedTables;
    return scopedTables.filter((table) =>
      matchesQuery(
        query,
        table.owner,
        schemaTableQualifiedName(table),
        table.logical_name,
        ...table.columns.flatMap((column) => [column.column_name, column.logical_name])
      )
    );
  }, [onSearchQueryChange, scopedTables, query]);

  // 絞り込む前の全件（「N 件（全 M 件）」の M）。検索語の無いときに全件を読み終えた件数を覚えておく
  // （検索語は API 側で絞るため、検索中の一覧からは分からない。#1891）。
  const [knownUnfilteredCount, setKnownUnfilteredCount] = useState<number | null>(null);
  // 一覧の読み込み中と業務プロファイルの未選択では、表の一覧・件数・空の案内を出さない。
  const listHidden = loading || profileUnselected;
  // 読み取れずに表が 1 件も無いときは、空の案内と件数を出さない（#4222）。
  const loadUnavailable = !listHidden && loadFailed && (catalog?.tables.length ?? 0) === 0;
  /** 表が 1 件も無く、「DB 構造を再取得」を出す枠を描くか。 */
  const emptyCatalogFrame =
    !listHidden && !loadUnavailable && filteredTables.length === 0 && catalogEmpty && Boolean(onRefreshSchema);
  const loadedAllUnfiltered = !listHidden && !searching && !hasMore && catalog !== null;
  const loadedUnfilteredCount = scopedTables.length;
  // render の中で前の値と比べて合わせる（effect で setState しない。React の「props の変化で state を合わせる」型）。
  if (loadedAllUnfiltered && knownUnfilteredCount !== loadedUnfilteredCount) {
    setKnownUnfilteredCount(loadedUnfilteredCount);
  }
  const listCount = schemaReferenceListCount({
    loading: listHidden || loadUnavailable,
    searching,
    hasMore,
    scoped: allowedSet !== null,
    serverScoped: scopeAppliedByServer,
    shown: filteredTables.length,
    scopedTotal: scopedTables.length,
    serverSearch: Boolean(onSearchQueryChange),
    totalCount,
    unfilteredTotalCount: unfilteredTotalCount ?? knownUnfilteredCount,
  });

  const toggleExpanded = (qualifiedName: string) => {
    setExpandedTable((current) => {
      const next = current === qualifiedName ? null : qualifiedName;
      if (next) {
        const table = catalog?.tables.find(
          (item) => schemaTableQualifiedName(item) === qualifiedName
        );
        if (table) onExpandTable?.(table);
      }
      return next;
    });
  };

  const schemaListSkeleton = (
    <>
      <Skeleton className="h-9" />
      <Skeleton className="h-9" />
      <Skeleton className="h-9" />
    </>
  );

  return (
    <section
      className="grid min-w-0 max-w-full content-start gap-action overflow-hidden"
      aria-label={t("nl2sql.schema.title")}
      data-testid="nl2sql-schema-reference"
    >
      <p className="flex min-w-0 items-center gap-action text-sm font-semibold text-fg">
        <Table2 size={16} className="shrink-0" aria-hidden="true" />
        <span>{t("nl2sql.schema.title")}</span>
        <span className="min-w-0 truncate text-xs font-normal text-fg-muted">
          {t("nl2sql.schema.insertHint")}
        </span>
      </p>

      {/* 表の一覧の絞り込み（入力に合わせて適用。debounce・IME 対応は SearchField。#535）と件数（ListCount。#1891）は
          共通の ListToolbar。狭いパネルでは検索欄を全幅に置き、件数をその下に出す。 */}
      <ListToolbar
        testId="nl2sql-schema-toolbar"
        search={
          <SearchField
            id={`nl2sql-schema-search-${searchId}`}
            label={t("nl2sql.schema.search")}
            value={query}
            onSearch={setQuery}
            clearLabel={t("common.clearSearch")}
            placeholder={t("nl2sql.schema.searchPlaceholder")}
            disabled={disabled || profileUnselected}
            className="min-w-0 max-w-full"
          />
        }
        count={listCount}
      />

      {profileUnselected ? (
        <div data-testid="nl2sql-schema-profile-unselected">
          <EmptyState
            title={t("nl2sql.schema.profileUnselected.title")}
            hint={t("nl2sql.schema.profileUnselected.hint")}
          />
        </div>
      ) : null}

      {loading && !profileUnselected ? (
        loadingIndicator ? (
          <TimedLoadingState
            label={t("nl2sql.schema.loading")}
            operationKey="schema-reference-load"
            placement="panel"
            testId="schema-reference-loading"
          >
            {schemaListSkeleton}
          </TimedLoadingState>
        ) : (
          <div className="grid gap-block" data-testid="schema-reference-skeleton">
            {schemaListSkeleton}
          </div>
        )
      ) : null}
      {!loading && refreshing && showRefreshProgress ? (
        <SchemaRefreshProcessing
          placement="panel"
          testId="schema-reference-refreshing"
        />
      ) : null}

      {/* 失敗は「DB 構造を再取得」の直下（下の空の枠の中）に出す。検索・業務プロファイルの切替で枠が無くなった後も、
          失敗が画面から消えないように、枠が無いときはここに出す（ページの先頭は出さない。#6213）。 */}
      {emptyCatalogFrame ? null : refreshError}

      {!listHidden && detailLoadError ? (
        <div data-testid="nl2sql-schema-detail-error">
          <Banner
            severity="danger"
            action={onDismissDetailLoadError ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={disabled}
                onClick={onDismissDetailLoadError}
              >
                {t("common.dismiss")}
              </Button>
            ) : undefined}
          >
            {detailLoadError}
          </Banner>
        </div>
      ) : null}

      {loadUnavailable ? (
        <p
          className="min-w-0 rounded-md border border-dashed border-border p-frame text-sm text-fg-muted [overflow-wrap:anywhere]"
          data-testid="nl2sql-schema-load-unavailable"
        >
          {t("common.list.loadUnavailable")}
        </p>
      ) : null}

      {emptyCatalogFrame && (
        <div className="grid min-w-0 gap-block rounded-md border border-dashed border-border p-frame text-sm text-fg-muted">
          <p className="[overflow-wrap:anywhere]"><MessageText text={t("nl2sql.schema.emptyCatalog")} /></p>
          <div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={refreshStarting}
              disabled={disabled || (refreshing && !refreshStarting)}
              onClick={onRefreshSchema} icon={RefreshCw}>
              <span>{t("common.action.schemaRefresh")}</span>
            </Button>
          </div>
          {refreshError}
        </div>
      )}

      {!listHidden && !loadUnavailable && filteredTables.length === 0 && !(catalogEmpty && onRefreshSchema) && (
        <p className="min-w-0 rounded-md border border-dashed border-border p-frame text-sm text-fg-muted [overflow-wrap:anywhere]">
          {t("nl2sql.schema.empty")}
        </p>
      )}

      {!listHidden && (
      <div
        // 表の数だけ増えるので、共通の行リストの高さで止める（手書きの max-h にしない。#4636）。
        className={`grid min-w-0 max-w-full content-start gap-text ${INFORMATION_LIST_SCROLL_CLASS} overflow-x-hidden`}
      >
        {filteredTables.map((table) => (
          <SchemaTableItem
            key={schemaTableQualifiedName(table)}
            table={table}
            expanded={searching || expandedTable === schemaTableQualifiedName(table)}
            disabled={disabled}
            onToggleExpanded={toggleExpanded}
            insertMode={insertMode}
            onInsert={onInsert}
          />
        ))}
        {/* 「さらに読み込む」と失敗の再試行は共通の LoadMoreFooter（#1266）。件数は見出しの側で出すので summary は空。
            パネルが無効（実行中）の間は操作も無効にする。 */}
        {((hasMore && onLoadMore) || loadMoreError) && (
          <LoadMoreFooter
            summary=""
            hasMore={hasMore}
            loadingMore={loadingMore}
            loadMoreError={loadMoreError || undefined}
            disabled={disabled}
            onLoadMore={onLoadMore}
            onRetry={onRetryLoadMore}
            loadMoreLabel={t("profiles.action.loadMore")}
            retryLabel={t("common.retry")}
          />
        )}
      </div>
      )}
    </section>
  );
}

function SchemaTableItem({
  table,
  expanded,
  disabled,
  insertMode,
  onToggleExpanded,
  onInsert,
}: {
  table: SchemaTable;
  expanded: boolean;
  disabled?: boolean;
  insertMode: SchemaInsertMode;
  onToggleExpanded: (tableName: string) => void;
  onInsert: (text: string) => void;
}) {
  const tableInsertText =
    insertMode === "physical" ? buildTableSqlIdentifierText(table) : buildTableInsertText(table);
  const qualifiedName = schemaTableQualifiedName(table);
  // Deep Data Security が有効なときは論理名に物理名が入り、行数が無い（#6368）。同じ名前を 2 回出さず、無い行数も出さない（#7691）。
  const logicalName = table.logical_name === table.table_name ? "" : table.logical_name;
  return (
    // overflow-hidden ではなく overflow-clip: hidden はスクロールの入れ物になり、grid の行の最小の高さが 0 になる。名前を
    // 折り返して高さが幅で変わる行では、最大の高さとスクロールの溝（scrollbar-gutter）を持つ一覧の grid が行を中身より
    // 低く見積もり、下の行（修飾名の末尾）が切れていた（#6321）。clip は角の切り抜きだけをして、行の高さは中身に合う。
    <article
      className="min-w-0 max-w-full overflow-clip rounded-md border border-border bg-surface"
      data-testid="nl2sql-schema-table-item"
    >
      {/* 開閉と挿入のボタンは同じ size（sm）で、行の高さはボタンに任せ、間を gap-text 空ける（#5522）。挿入のボタンは名前を
          切らずに折り返して高さを伸ばす（`wrap`。#6321）ので、開閉のボタンも行の高さまで伸ばし、
          印は先頭の行に置く（#7691）。 */}
      <div className="flex w-full min-w-0 items-stretch gap-text">
        {/* chevron=展開/折りたたみ、表名クリック=挿入（列行と同じ「クリック=挿入」で一貫）。 */}
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          wrap
          type="button"
          className="aspect-auto w-[var(--button-height-sm)] shrink-0 items-start justify-center"
          aria-expanded={expanded}
          aria-label={t("nl2sql.schema.toggleTable", { name: table.logical_name })}
          onClick={() => onToggleExpanded(schemaTableQualifiedName(table))}
        >
          <span className="flex h-5 items-center">
            <DisclosureChevron expanded={expanded} size={16} />
          </span>
        </Button>
        {/* 論理名と修飾名は名前として読む値なので末尾を省略しない（#6321）。名前の長さで札の形が変わらないよう、常に
            論理名の下に修飾名を置く（#7691）。入らなければ論理名は折り返し、修飾名は区切りの位置でだけ折る（DbObjectName の既定
            = IdentifierText。decisions-lists-chat.md「識別子の見せ方」）。読み上げ名は見えている中身から作り（aria-label で
            上書きしない。WCAG 2.5.3）、`<wbr>` の空白が入らない元の文字にする（inAccessibleName。#7519）。 */}
        <Button
          variant="ghost"
          size="sm"
          wrap
          type="button"
          disabled={disabled}
          title={table.comment || qualifiedName}
          onClick={() => onInsert(tableInsertText)}
          className="group w-full min-w-0 flex-1"
        >
          <span className="grid min-w-0 flex-1 justify-items-start">
            {logicalName ? <span className="min-w-0 text-sm font-medium text-fg">{logicalName}</span> : null}
            {/* 所有者は修飾名に含まれるため、別の owner バッジは置かない（#555）。 */}
            <DbObjectName
              value={qualifiedName}
              size={logicalName ? "xs" : "sm"}
              interactive
              inAccessibleName
              className="min-w-0"
              data-testid="nl2sql-schema-table-qualified-name"
            />
          </span>
          <span className="flex shrink-0 items-center gap-action text-xs text-fg-muted">
            {table.row_count == null ? null : t("schema.table.rows", { count: formatSchemaCount(table.row_count) })}
            <Plus
              size={14}
              className="text-accent-fg opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 motion-reduce:transition-none"
              aria-hidden="true"
            />
          </span>
        </Button>
      </div>
      {expanded && (
        <ul className="grid min-w-0 content-start gap-text border-t border-border p-text">
          {table.columns.map((column) => (
            <SchemaColumnItem
              key={column.column_name}
              table={table}
              column={column}
              disabled={disabled}
              insertMode={insertMode}
              onInsert={onInsert}
            />
          ))}
        </ul>
      )}
    </article>
  );
}

function columnTooltip(table: SchemaTable, column: SchemaColumn): string {
  const lines = [
    `${schemaTableQualifiedName(table)}.${column.column_name} · ${column.data_type}${column.nullable ? "" : " · NOT NULL"}`,
  ];
  if (column.comment) lines.push(column.comment);
  if (column.sample_values.length > 0) {
    lines.push(`${t("schema.col.sample")}: ${formatSampleValues(column.sample_values)}`);
  }
  return lines.join("\n");
}

function SchemaColumnItem({
  table,
  column,
  disabled,
  insertMode,
  onInsert,
}: {
  table: SchemaTable;
  column: SchemaColumn;
  disabled?: boolean;
  insertMode: SchemaInsertMode;
  onInsert: (text: string) => void;
}) {
  const insertText =
    insertMode === "physical"
      ? buildSchemaSqlIdentifierText(table, column)
      : buildSchemaInsertText(table, column);
  const physicalLabel = `${column.column_name} · ${column.data_type}`;
  return (
    <li className="min-w-0">
      {/* 表の行と同じく、論理名と物理名を切らずに折り返す（#6321）。1 行に入れば論理名を左、物理名を右に置く。 */}
      <Button
        variant="ghost"
        size="sm"
        wrap
        type="button"
        disabled={disabled}
        title={columnTooltip(table, column)}
        onClick={() => onInsert(insertText)}
        className="group w-full min-w-0" trailingIcon={Plus}>
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-action">
          {column.logical_name === column.column_name ? null : <span className="min-w-0 text-sm text-fg">{column.logical_name}</span>}
          <IdentifierText value={physicalLabel} inAccessibleName className="min-w-0 text-xs text-fg-muted" />
        </span>
      </Button>
    </li>
  );
}
