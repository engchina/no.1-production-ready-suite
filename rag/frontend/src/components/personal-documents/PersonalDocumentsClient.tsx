import {
  Banner,
  Card,
  ClearActionButton,
  DataTable,
  FilterSelect,
  INFORMATION_TABLE_ROW_CLASS,
  INFORMATION_TABLE_VISIBLE_ROWS,
  isFilterActive,
  ListToolbar,
  notifyRefreshSuccess,
  OffsetPagination,
  PageBody,
  PageHeader,
  RowActionMenu,
  SearchField,
  TableSkeleton,
  TimedLoadingState,
  DEFAULT_PAGE_SIZE,
  dataLoadView,
  useActionPending,
  type DataTableColumn,
} from "@production-ready/ui";
import { useQueryClient } from "@tanstack/react-query";
import { RefreshCw, RotateCcw, Sparkles, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";

import { DataLoadFailure, DataLoadStaleNotice } from "@/components/DataLoadStates";
import { useAuth } from "@/components/security/AuthProvider";
import { EmptyState, ErrorState } from "@/components/StateViews";
import { StatusBadge } from "@/components/StatusBadge";
import { confirmReturnFocus, useConfirm } from "@/components/ui/confirm-dialog";
import { Dropzone } from "@/components/upload/Dropzone";
import { UploadSendingState } from "@/components/upload/UploadProgress";
import { UPLOAD_POLICY_ERROR_ID, UploadSelectionList } from "@/components/upload/UploadSelectionList";
import { BatchUploadFailureList } from "@/components/upload/UploadWorkspace";
import { ApiError, type FileStatus, type PersonalDocument, type PersonalDocumentUsage } from "@/lib/api";
import { formatBytes, formatDateTime, formatNumber } from "@/lib/format";
import { t } from "@/lib/i18n";
import { listCountProps } from "@/lib/list-paging";
import { listToolbarLabels, paginationLabels } from "@/lib/pagination-labels";
import {
  queryKeys,
  uploadErrorMessage,
  useDeletePersonalDocument,
  useIngestPersonalDocument,
  usePersonalDocuments,
  usePersonalDocumentUsage,
  useUploadPersonalDocuments,
  useUploadPolicy,
} from "@/lib/queries";
import { APP_ROUTES } from "@/lib/routes";
import { toast } from "@/lib/toast";
import { formatByteSize, totalUploadBytes, type UploadProgress } from "@/lib/upload-requests";
import { mergeUploadSelection } from "@/lib/upload-selection";

/**
 * 個人用の資料（#7274）。自分だけの資料を登録し、取り込みの状態を確かめ、削除する。部品と並びは
 * 「文書アップロード」（選ぶ → 確かめる → 登録）と「文書インデックス」（一覧）に合わせる。
 * SYSTEM_ADMIN には全員の資料が出て、表示と削除だけができる。
 */
export function PersonalDocumentsClient() {
  const usage = usePersonalDocumentUsage(true);
  const qc = useQueryClient();
  const refresh = useActionPending();
  const refetchAll = async () => {
    await qc.refetchQueries({ queryKey: queryKeys.personalDocuments, type: "active" });
    const active = qc.getQueryCache().findAll({ queryKey: queryKeys.personalDocuments, type: "active" });
    return { isSuccess: active.every((item) => item.state.status === "success") };
  };
  return (
    <div>
      <PageHeader
        wide
        title={t("nav.personalDocuments")}
        subtitle={t("personalDocuments.subtitle")}
        meta={usage.data ? <UsageText usage={usage.data} /> : undefined}
        actions={[{
          id: "refresh",
          kind: "utility",
          label: t("fileList.refresh"),
          icon: RefreshCw,
          loading: refresh.pending,
          onClick: () => void refresh.track(() => notifyRefreshSuccess(t("common.action.refreshed"), refetchAll())),
          testId: "personal-documents-refresh",
        }]}
      />
      <PageBody wide>
        {usage.isError && !usage.data ? (
          <DataLoadFailure layout="field" error={usage.error} fallback={t("personalDocuments.usage.loadError")}
            onRetry={() => void usage.refetch()} retrying={usage.isFetching} testId="personal-documents-usage-failed" />
        ) : null}
        <PersonalUpload usage={usage.data} />
        <PersonalDocumentList />
      </PageBody>
    </div>
  );
}

function UsageText({ usage }: { usage: PersonalDocumentUsage }) {
  return (
    <span className="tnum" data-testid="personal-documents-usage">
      {t("personalDocuments.usage.label")}{" "}
      {t("personalDocuments.usage", {
        files: formatNumber(usage.files),
        maxFiles: formatNumber(usage.max_files),
        size: formatByteSize(usage.total_bytes),
        maxSize: formatByteSize(usage.max_bytes),
      })}
    </span>
  );
}

function PersonalUpload({ usage }: { usage: PersonalDocumentUsage | undefined }) {
  const policy = useUploadPolicy();
  const upload = useUploadPersonalDocuments();
  const [selected, setSelected] = useState<File[]>([]);
  const [sending, setSending] = useState<File[]>([]);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const allowedContentTypes = policy.data?.allowed_content_types;
  const remaining = usage && {
    files: Math.max(0, usage.max_files - usage.files),
    bytes: Math.max(0, usage.max_bytes - usage.total_bytes),
  };
  const full = remaining !== undefined && (remaining.files === 0 || remaining.bytes === 0);
  const start = (files: File[]) => {
    setSending(files);
    setProgress({ sentBytes: 0, totalBytes: totalUploadBytes(files) });
    upload.mutate({ files, onProgress: setProgress }, {
      onSuccess: (result) => {
        // 登録できなかったファイルは選択に残し、理由の下からそのまま送り直せるようにする。
        const failed = new Set(result.failed_items.map((item) => item.file_name));
        setSelected((current) => current.filter((file) => failed.has(file.name)));
        const started = result.uploaded_count - result.not_started_count;
        if (started > 0) toast.success(t("personalDocuments.uploaded", { count: started }));
      },
    });
  };
  return (
    <>
      {full ? <Banner severity="warning">{t("personalDocuments.limit.reached")}</Banner> : null}
      <Dropzone
        allowedContentTypes={allowedContentTypes}
        limits={policy.data}
        disabled={upload.isPending || full || allowedContentTypes?.length === 0}
        onFiles={(files) => setSelected((current) => mergeUploadSelection(current, files))}
      />
      {policy.isError && !policy.data ? (
        <div id={UPLOAD_POLICY_ERROR_ID}>
          <DataLoadFailure layout="field" error={policy.error} fallback={t("upload.policy.loadError")}
            onRetry={() => void policy.refetch()} retrying={policy.isFetching} testId="upload-policy-load-failed" />
        </div>
      ) : null}
      {upload.isPending ? (
        <UploadSendingState fileCount={sending.length} files={sending} progress={progress} />
      ) : (
        <UploadSelectionList
          allowedContentTypes={allowedContentTypes}
          files={selected}
          limits={policy.data}
          remaining={remaining}
          onRemove={(file) => setSelected((current) => current.filter((item) => item !== file))}
          onClear={() => setSelected([])}
          onStart={start}
        />
      )}
      {upload.error ? <ErrorState message={uploadErrorMessage(upload.error)} /> : null}
      {upload.data?.failed_items.length ? (
        <BatchUploadFailureList failedItems={upload.data.failed_items} allFailed={upload.data.items.length === 0} />
      ) : null}
      {upload.data?.not_started_count ? (
        <Banner severity="warning">{t("personalDocuments.uploaded.notStarted", { count: upload.data.not_started_count })}</Banner>
      ) : null}
    </>
  );
}

const STATUS_FILTERS = ["ALL", "UPLOADED", "INDEXED", "ERROR"] as const satisfies readonly ("ALL" | FileStatus)[];
type StatusFilter = (typeof STATUS_FILTERS)[number];
type OwnerFilter = "all" | "deleted";
type SortKey = "fileName" | "size" | "uploadedAt";
const SORT_COLUMNS = { fileName: "file_name", size: "size", uploadedAt: "uploaded_at" } as const;
const isSortKey = (key: string): key is SortKey => Object.hasOwn(SORT_COLUMNS, key);

function PersonalDocumentList() {
  // 全員の資料が見えるのは SYSTEM_ADMIN だけ（利用者の列と「持ち主は削除済み」を出す）。
  const isAdmin = useAuth().user?.is_system_admin === true;
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<StatusFilter>("ALL");
  const [owner, setOwner] = useState<OwnerFilter>("all");
  const [sort, setSort] = useState<{ key: SortKey; direction: "asc" | "desc" }>({ key: "fileName", direction: "asc" });
  const [paging, setPaging] = useState({ offset: 0, limit: DEFAULT_PAGE_SIZE as number });
  const reset = (change: () => void) => {
    change();
    setPaging((current) => ({ ...current, offset: 0 }));
  };
  const query = usePersonalDocuments({
    q: q || undefined,
    status: status === "ALL" ? undefined : status,
    owner: isAdmin ? owner : "all",
    sort: SORT_COLUMNS[sort.key],
    order: sort.direction,
    ...paging,
  });
  const filtered = q !== "" || status !== "ALL" || owner !== "all";
  const allTotal = usePersonalDocuments({ limit: 1, offset: 0 }, filtered);
  const load = dataLoadView(query, { isEmpty: query.data?.total === 0 });
  const items = query.data?.items ?? [];
  const stale = query.isPlaceholderData;
  const actions = usePersonalDocumentActions();
  return (
    <section className="space-y-3" aria-label={t("personalDocuments.list")}>
      <ListToolbar
        search={
          <SearchField id="personal-documents-search" label={t("personalDocuments.search")} placeholder={t("personalDocuments.search")}
            value={q} onSearch={(next) => { if (next !== q) reset(() => setQ(next)); }} clearLabel={t("common.clearSearch")} maxLength={200}
            resultCountLabel={query.data && !stale ? t("common.searchResultCount", { count: formatNumber(query.data.total) }) : ""} />
        }
        filters={
          <>
            <FilterSelect id="personal-documents-status" label={t("fileList.statusFilter.label")} value={status} width="md"
              options={STATUS_FILTERS.map((value) => ({ value, label: value === "ALL" ? t("fileList.filterAll") : t(`status.${value}`) }))}
              onValueChange={(value) => reset(() => setStatus(value))} />
            {isAdmin ? (
              <FilterSelect id="personal-documents-owner" label={t("personalDocuments.owner.filter")} value={owner} width="md"
                options={[{ value: "all", label: t("personalDocuments.owner.all") }, { value: "deleted", label: t("personalDocuments.owner.deleted") }]}
                onValueChange={(value) => reset(() => setOwner(value))} />
            ) : null}
          </>
        }
        filtersLayout="sheet"
        activeFilterCount={[isFilterActive(status, "ALL"), isFilterActive(owner, "all")].filter(Boolean).length}
        searchActive={q !== ""}
        onClearFilters={() => reset(() => { setQ(""); setStatus("ALL"); setOwner("all"); })}
        labels={listToolbarLabels()}
        count={listCountProps({ matchedTotal: stale || load.phase === "failed" ? undefined : query.data?.total, filtered, allTotal: allTotal.data?.total })}
        testId="personal-documents-toolbar"
      />
      {load.phase === "stale" ? (
        <DataLoadStaleNotice error={query.error} dataUpdatedAt={query.dataUpdatedAt} onRetry={() => void query.refetch()}
          retrying={query.isFetching} testId="personal-documents-stale" />
      ) : null}
      {load.phase === "failed" ? (
        <DataLoadFailure error={query.error} fallback={t("personalDocuments.loadError")} onRetry={() => void query.refetch()} testId="personal-documents-load-failed" />
      ) : query.isPending ? (
        <TimedLoadingState label={t("personalDocuments.loading")} operationKey="personal-documents-load" testId="personal-documents-loading">
          <TableSkeleton columns={isAdmin ? 6 : 5} />
        </TimedLoadingState>
      ) : query.data?.total ? (
        <div className="grid gap-2" aria-busy={stale || undefined}>
          <DataTable<PersonalDocument>
            loading={items.length === 0}
            columns={documentColumns(isAdmin, actions, stale)}
            rows={items}
            getRowKey={(doc) => doc.id}
            sort={sort}
            onSortChange={(next) => { if (isSortKey(next.key)) reset(() => setSort({ key: next.key as SortKey, direction: next.direction })); }}
            rowProps={() => ({ className: INFORMATION_TABLE_ROW_CLASS })}
            stickyHeader
            visibleRows={INFORMATION_TABLE_VISIBLE_ROWS}
            growToViewport
            scrollAriaLabel={t("personalDocuments.list")}
            scrollTestId="personal-documents-scroll-region"
            tableClassName="w-full text-sm md:min-w-[50rem]"
          />
          <OffsetPagination
            offset={paging.offset}
            limit={paging.limit}
            total={query.data.total}
            count={items.length}
            disabled={stale}
            onPageChange={(_page, offset) => setPaging((current) => ({ ...current, offset }))}
            onPageSizeChange={(limit) => setPaging({ offset: 0, limit })}
            labels={paginationLabels()}
            ariaLabel={t("fileList.paginationLabel")}
            testId="personal-documents-pagination"
          />
        </div>
      ) : (
        <Card>
          <div className="p-5">
            <EmptyState
              title={t(filtered ? "personalDocuments.noMatch" : "personalDocuments.empty")}
              action={q ? <ClearActionButton label={t("common.clearSearch")} onClick={() => reset(() => setQ(""))} /> : undefined}
            />
          </div>
        </Card>
      )}
    </section>
  );
}

/** 1 件の操作（取り込みのやり直し・削除）。 */
function usePersonalDocumentActions() {
  const confirm = useConfirm();
  const ingest = useIngestPersonalDocument();
  const remove = useDeletePersonalDocument();
  return {
    busy: (id: string) => (ingest.isPending && ingest.variables === id) || (remove.isPending && remove.variables === id),
    ingest: (doc: PersonalDocument) => ingest.mutate(doc.id, {
      onSuccess: () => toast.info(t("personalDocuments.ingest.started", { name: doc.file_name })),
      onError: (error) => toast.error(t("personalDocuments.ingest.failed", { name: doc.file_name }), {
        description: error instanceof ApiError ? `${error.message} ${t("personalDocuments.ingest.askAdmin")}` : undefined,
      }),
    }),
    remove: async (doc: PersonalDocument) => {
      const returnFocus = confirmReturnFocus();
      const confirmed = await confirm({
        returnFocus,
        title: t("personalDocuments.delete.title"),
        description: t("personalDocuments.delete.description", { name: doc.file_name }),
        confirmLabel: t("fileList.delete.confirm.confirm"),
        tone: "danger",
        dismissOnOverlay: false,
      });
      if (!confirmed) return;
      try {
        const result = await remove.mutateAsync(doc.id);
        const warnings = result.warning_messages ?? [];
        const done = t("personalDocuments.delete.done", { name: doc.file_name });
        if (warnings.length) toast.warning(done, { description: warnings.join(" ") });
        else toast.success(done);
      } catch (error) {
        toast.error(error instanceof ApiError ? error.message : t("personalDocuments.delete.failed"));
      }
    },
  };
}

function documentColumns(isAdmin: boolean, actions: ReturnType<typeof usePersonalDocumentActions>, disabled: boolean): DataTableColumn<PersonalDocument>[] {
  const owner: DataTableColumn<PersonalDocument> = {
    key: "owner",
    header: t("personalDocuments.col.owner"),
    narrow: "summary",
    summaryLabel: true,
    className: "text-fg-muted",
    render: (doc) => (doc.owner_deleted ? t("personalDocuments.owner.deleted") : doc.owner_display_name),
  };
  return [
    {
      key: "fileName",
      header: t("fileList.col.fileName"),
      sortable: true,
      rowHeader: true,
      render: (doc) => (
        <Link to={`${APP_ROUTES.personalDocuments}/${doc.id}`} className="block font-medium text-accent-fg [overflow-wrap:anywhere] hover:underline">
          {doc.file_name}
        </Link>
      ),
    },
    ...(isAdmin ? [owner] : []),
    {
      key: "status",
      header: t("fileList.col.status"),
      className: "max-md:[&_[data-status-variant]]:min-w-[5em] max-md:[&_[data-status-variant]]:whitespace-normal",
      render: (doc) => <StatusBadge status={doc.status} queuedPhase={doc.queue_wait?.phase} />,
    },
    {
      key: "size",
      header: t("fileList.col.size"),
      sortable: true,
      narrow: "summary",
      summaryLabel: true,
      align: "right",
      className: "tnum text-fg-muted",
      render: (doc) => formatBytes(doc.file_size_bytes),
    },
    {
      key: "uploadedAt",
      header: t("fileList.col.uploadedAt"),
      sortable: true,
      narrow: "summary",
      summaryLabel: true,
      className: "tnum text-fg-muted",
      render: (doc) => formatDateTime(doc.uploaded_at),
    },
    {
      key: "actions",
      header: t("fileList.col.actions"),
      align: "right",
      render: (doc) => (
        <RowActionMenu
          actions={[
            {
              id: "ingest",
              label: t(doc.status === "ERROR" ? "personalDocuments.action.retry" : "personalDocuments.action.ingest"),
              icon: doc.status === "ERROR" ? RotateCcw : Sparkles,
              // 他の利用者の資料（SYSTEM_ADMIN の一覧）は、表示と削除だけ。
              visible: doc.owned && (doc.status === "UPLOADED" || doc.status === "ERROR") && doc.ingestion_active !== true,
              onSelect: () => actions.ingest(doc),
            },
            {
              id: "delete",
              label: t("fileList.delete.action"),
              ariaLabel: t("fileList.delete.aria", { name: doc.file_name }),
              icon: Trash2,
              tone: "danger",
              onSelect: () => void actions.remove(doc),
            },
          ]}
          ariaLabel={t("common.objectActions.aria", { name: doc.file_name })}
          loading={actions.busy(doc.id)}
          disabled={disabled}
          testId={`personal-documents-row-actions-${doc.id}`}
        />
      ),
    },
  ];
}
