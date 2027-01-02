import { useQuery } from "@tanstack/react-query";
import { ArrowLeftRight, RotateCcw } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import {
  MessageText,
  DEFAULT_PAGE_SIZE,
  type DataTableColumn,
  EmptyState,
  ListToolbar,
  OffsetPagination,
  PAGE_SIZE_OPTIONS,
  PagedDataTable,
  RowActionMenu,
  SearchableSelectField,
  SideSheet,
  Skeleton,
  StatusBadge,
  TimedLoadingState,
  offsetForPage,
} from "@production-ready/ui";

import { ApiErrorState } from "@production-ready/system-settings/rag-screens/StateViews";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { formatDateTime } from "@production-ready/system-settings/rag-screens/lib/format";
import { t, type I18nKey } from "@/lib/i18n";
import { listCountProps, type useClientListPaging } from "@production-ready/system-settings/rag-screens/lib/list-paging";
import { toast } from "@/lib/toast";
import { searchableSelectLabels } from "@production-ready/system-settings/rag-screens/lib/searchable-select-labels";

interface RevisionRow {
  revision_no: number;
  restored_from_revision_no: number | null;
  kind: string;
  created_at: string;
  is_current: boolean;
  base_changed: boolean;
}

interface RevisionChange<TValue> {
  change: "added" | "removed" | "changed" | "moved";
  before: TValue | null;
  after: TValue | null;
}

interface RevisionDiffData<TChange> {
  against_revision_no: number | null;
  total: number;
  offset: number;
  limit: number;
  changes: TChange[];
}

/** 差分の中身（履歴の種類ごとに違う部分）。 */
interface RevisionDiffContent<TValue, TChange extends RevisionChange<TValue>> {
  query: (
    revisionNo: number,
    options: { against: number | null; offset: number; limit: number },
  ) => {
    queryKey: readonly unknown[];
    queryFn: () => Promise<RevisionDiffData<TChange>>;
    retry: (failureCount: number, error: unknown) => boolean;
  };
  changeKey: (change: TChange) => string;
  renderValue: (value: TValue) => ReactNode;
  /** 変更の種類のバッジに続ける情報。 */
  renderMeta?: (change: TChange) => ReactNode;
  renderFooter?: (change: TChange) => ReactNode;
}

const CHANGE_LABEL: Record<RevisionChange<unknown>["change"], I18nKey> = {
  added: "documents.revisions.change.added",
  removed: "documents.revisions.change.removed",
  changed: "documents.revisions.change.changed",
  moved: "documents.revisions.change.moved",
};

function revisionLabel(revisionNo: number) {
  return t("documents.revisions.label", { revision: revisionNo });
}

/**
 * 修正の履歴のシート（抽出 #2644・章節 #4171 で共通。#7783）。版の一覧・版の差分・旧版の復元を扱う。
 *
 * 復元は新しい版を作る（過去の版を書き換えない）。復元できる条件・印・案内・差分の中身は、履歴の種類ごとに渡す。
 */
export function RevisionHistorySheet<
  TRow extends RevisionRow,
  TValue,
  TChange extends RevisionChange<TValue>,
>({
  idPrefix,
  targetId,
  labels,
  kindLabels,
  open,
  onClose,
  history,
  loading,
  error,
  onRetry,
  paging,
  retentionNote,
  notices,
  renderBadge,
  rowNotes,
  canRestoreRow = () => true,
  restoreDisabled = false,
  restore,
  onRestore,
  diff,
}: {
  /** DOM の id と test id の先頭（`extraction-revision` など）。 */
  idPrefix: string;
  /** 履歴を持つもの（文書・レシピ）の id。読み込みの経過時間を対象ごとに数える。 */
  targetId: string;
  /** 履歴の種類ごとに違う文。 */
  labels: Record<
    "title" | "scroll" | "pagination" | "restoreDescription" | "restoreDescriptionBaseChanged" | "noChanges",
    I18nKey
  >;
  kindLabels: Record<TRow["kind"], I18nKey>;
  open: boolean;
  onClose: () => void;
  history: { revisions: TRow[]; max_revisions: number } | undefined;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  paging: ReturnType<typeof useClientListPaging>;
  /** 残す版の数に続ける案内。 */
  retentionNote?: string | null;
  notices?: ReactNode;
  /** 「今の版」に続ける印。 */
  renderBadge?: (row: TRow) => ReactNode;
  /** 「版 N から復元」に続ける内容。 */
  rowNotes: (row: TRow) => string[];
  /** 今の版でない版のうち、復元の操作を出すもの。 */
  canRestoreRow?: (row: TRow) => boolean;
  restoreDisabled?: boolean;
  restore: { isPending: boolean; isError: boolean; error: unknown; variables: { revisionNo: number } | undefined };
  /** 無ければ、復元を選んでも何もしない。 */
  onRestore: ((revisionNo: number, options: { onSuccess: () => void }) => void) | undefined;
  diff: RevisionDiffContent<TValue, TChange>;
}) {
  const confirm = useConfirm();
  const [viewedRevision, setViewedRevision] = useState<number | null>(null);
  const revisions = history?.revisions ?? [];
  const viewed = revisions.find((row) => row.revision_no === viewedRevision) ?? null;
  const kindLabel = (row: TRow) => t(kindLabels[row.kind as TRow["kind"]]);

  const runRestore = async (row: TRow) => {
    if (!onRestore) return;
    const ok = await confirm({
      title: t("documents.revisions.restoreTitle", { revision: row.revision_no }),
      description: t(row.base_changed ? labels.restoreDescriptionBaseChanged : labels.restoreDescription),
      confirmLabel: t("documents.revisions.restore"),
      tone: "warning",
    });
    if (!ok) return;
    onRestore(row.revision_no, {
      onSuccess: () => {
        toast.success(t("documents.revisions.restored", { revision: row.revision_no }));
        setViewedRevision(null);
      },
    });
  };

  const columns: DataTableColumn<TRow>[] = [
    {
      key: "revision",
      header: t("documents.revisions.col.revision"),
      rowHeader: true,
      // 375px でも読めるよう、種類と日時は版の下に置く（列を増やさない）。
      render: (row) => (
        <span className="block space-y-text">
          <span className="inline-flex flex-wrap items-center gap-action">
            <span className="tnum font-medium text-fg">{revisionLabel(row.revision_no)}</span>
            {row.is_current ? (
              <StatusBadge variant="success" label={t("documents.revisions.current")} />
            ) : null}
            {renderBadge?.(row)}
          </span>
          <span className="block text-xs font-normal text-fg-muted">
            {kindLabel(row)}
            {" ・ "}
            <span className="tnum">{formatDateTime(row.created_at)}</span>
          </span>
        </span>
      ),
    },
    {
      key: "note",
      header: t("documents.revisions.col.note"),
      render: (row) => (
        <span className="block min-w-[9rem] space-y-text text-xs">
          {[
            ...(row.restored_from_revision_no != null
              ? [t("documents.revisions.restoredFrom", { revision: row.restored_from_revision_no })]
              : []),
            ...rowNotes(row),
          ].map((note) => (
            <span key={note} className="block break-words">
              <MessageText text={note} />
            </span>
          ))}
        </span>
      ),
    },
    {
      key: "actions",
      header: t("documents.revisions.col.actions"),
      render: (row) => {
        const restoring = restore.isPending && restore.variables?.revisionNo === row.revision_no;
        return (
          <RowActionMenu
            actions={[
              {
                id: "diff",
                label: t("documents.revisions.viewDiff"),
                icon: ArrowLeftRight,
                onSelect: () => setViewedRevision(row.revision_no),
              },
              {
                id: "restore",
                label: t("documents.revisions.restore"),
                icon: RotateCcw,
                visible: !row.is_current && canRestoreRow(row),
                disabled: restoreDisabled || restore.isPending,
                loading: restoring,
                onSelect: () => void runRestore(row),
              },
            ]}
            ariaLabel={t("common.objectActions.aria", { name: revisionLabel(row.revision_no) })}
            loading={restoring}
            testId={`${idPrefix}-actions-${row.revision_no}`}
          />
        );
      },
    },
  ];

  return (
    <SideSheet
      open={open}
      onClose={onClose}
      side="right"
      size="wide"
      initialFocus="dialog"
      title={t(labels.title)}
      closeLabel={t("common.dismiss")}
      id={`${idPrefix}-history`}
    >
      <div className="space-y-block" data-testid={`${idPrefix}-history`}>
        {history || retentionNote ? (
          <p className="text-xs leading-relaxed text-fg-muted">
            {history ? t("documents.revisions.retention", { count: history.max_revisions }) : null}
            {retentionNote}
          </p>
        ) : null}
        {notices}
        {restore.isError ? (
          <ApiErrorState error={restore.error} fallback={t("documents.revisions.restoreError")} />
        ) : null}
        {loading && !history ? (
          <div className="space-y-action">
            <TimedLoadingState
              label={t("documents.revisions.loading")}
              operationKey={`${idPrefix}s:${targetId}`}
            />
            <Skeleton className="h-40 w-full" />
          </div>
        ) : null}
        {error && !history ? (
          <ApiErrorState
            error={error}
            fallback={t("documents.revisions.loadError")}
            onRetry={onRetry}
          />
        ) : null}
        {history ? (
          <>
            <ListToolbar
              count={listCountProps({ matchedTotal: revisions.length, filtered: false, live: true })}
              testId={`${idPrefix}-toolbar`}
            />
            <PagedDataTable<TRow>
              {...paging}
              pageSizeOptions={PAGE_SIZE_OPTIONS}
              paginationAriaLabel={t(labels.pagination)}
              columns={columns}
              rows={revisions}
              getRowKey={(row) => String(row.revision_no)}
              selectedRowKey={viewedRevision == null ? null : String(viewedRevision)}
              dense
              empty={<EmptyState title={t("documents.revisions.empty")} />}
              ariaLabel={t(labels.title)}
              scrollAriaLabel={t(labels.scroll)}
              scrollTestId={`${idPrefix}-scroll-region`}
              // 差分を下に開いている間は、差分が見えるように下端まで伸ばさない。
              growToViewport={!viewed}
            />
          </>
        ) : null}
        {viewed ? (
          <RevisionDiff
            key={viewed.revision_no}
            idPrefix={idPrefix}
            targetId={targetId}
            revisionNo={viewed.revision_no}
            againstOptions={revisions
              .filter((row) => row.revision_no !== viewed.revision_no)
              .map((row) => ({
                value: String(row.revision_no),
                label: `${revisionLabel(row.revision_no)}（${kindLabel(row)}）`,
              }))}
            noChanges={t(labels.noChanges)}
            content={diff}
          />
        ) : null}
      </div>
    </SideSheet>
  );
}

function RevisionDiff<TValue, TChange extends RevisionChange<TValue>>({
  idPrefix,
  targetId,
  revisionNo,
  againstOptions,
  noChanges,
  content,
}: {
  idPrefix: string;
  targetId: string;
  revisionNo: number;
  againstOptions: { value: string; label: string }[];
  noChanges: string;
  content: RevisionDiffContent<TValue, TChange>;
}) {
  // 比べる版の既定は親の版（API に任せる）。選ぶと、その版と比べる。
  const [against, setAgainst] = useState<number | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const diff = useQuery(
    content.query(revisionNo, { against, offset: offsetForPage(page, pageSize), limit: pageSize }),
  );
  const data = diff.data;
  const selected = against ?? data?.against_revision_no ?? null;
  // 狭い画面では一覧の下で見えないので、開いたら差分へ移す（版を変えると作り直される）。
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    sectionRef.current?.scrollIntoView({ block: "start" });
  }, []);
  return (
    <section
      ref={sectionRef}
      className="min-w-0 space-y-block border-t border-border pt-block"
      aria-labelledby={`${idPrefix}-diff`}
      data-testid={`${idPrefix}-diff`}
    >
      <h3 id={`${idPrefix}-diff`} className="text-sm font-semibold text-fg">
        {t("documents.revisions.diffTitle", { revision: revisionNo })}
      </h3>
      <SearchableSelectField
        labels={searchableSelectLabels()}
        id={`${idPrefix}-against`}
        label={t("documents.revisions.against")}
        width="md"
        value={selected == null ? "" : String(selected)}
        placeholder={t("documents.revisions.againstPlaceholder")}
        options={againstOptions}
        onValueChange={(value) => {
          setAgainst(Number(value));
          setPage(1);
        }}
      />
      {diff.isPending ? (
        <div className="space-y-action">
          <TimedLoadingState
            label={t("documents.revisions.diffLoading")}
            operationKey={`${idPrefix}-diff:${targetId}:${revisionNo}`}
          />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : null}
      {diff.isError ? (
        <ApiErrorState
          error={diff.error}
          fallback={t("documents.revisions.diffError")}
          onRetry={() => void diff.refetch()}
        />
      ) : null}
      {data && data.against_revision_no == null ? (
        <EmptyState title={t("documents.revisions.noBaseline")} />
      ) : null}
      {data && data.against_revision_no != null && data.total === 0 ? <EmptyState title={noChanges} /> : null}
      {data && data.total > 0 ? (
        <>
          <ul className="space-y-block">
            {data.changes.map((change) => {
              const badge = (
                <StatusBadge
                  variant={change.change === "removed" ? "warning" : "info"}
                  label={t(CHANGE_LABEL[change.change])}
                />
              );
              return (
                <li
                  key={content.changeKey(change)}
                  className="min-w-0 space-y-action rounded-md border border-border bg-surface p-frame"
                >
                  {content.renderMeta ? (
                    <div className="flex flex-wrap items-center gap-action text-xs text-fg-muted">
                      {badge}
                      {content.renderMeta(change)}
                    </div>
                  ) : (
                    badge
                  )}
                  <div className="grid min-w-0 gap-action md:grid-cols-2">
                    {(["before", "after"] as const).map((side) => {
                      const value = change[side];
                      return (
                        <div key={side} className="min-w-0 space-y-text">
                          <p className="text-xs font-medium text-fg-muted">{t(`documents.revisions.${side}`)}</p>
                          {value == null ? (
                            <p className="text-sm text-fg-muted">{t("documents.revisions.noValue")}</p>
                          ) : (
                            content.renderValue(value)
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {content.renderFooter?.(change)}
                </li>
              );
            })}
          </ul>
          <OffsetPagination
            offset={data.offset}
            limit={data.limit}
            total={data.total}
            count={data.changes.length}
            onPageChange={setPage}
            pageSizeOptions={PAGE_SIZE_OPTIONS}
            onPageSizeChange={(size) => {
              setPageSize(size);
              setPage(1);
            }}
            ariaLabel={t("documents.revisions.diffPaginationLabel")}
            testId={`${idPrefix}-diff-pagination`}
          />
        </>
      ) : null}
    </section>
  );
}
