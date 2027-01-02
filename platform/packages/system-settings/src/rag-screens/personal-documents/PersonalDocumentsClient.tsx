import {
  Banner,
  Card,
  ClearActionButton,
  CombinedBanner,
  ServerPagedDataTable,
  FilterSelect,
  isFilterActive,
  ListToolbar,
  notifyRefreshSuccess,
  PageBody,
  PageHeader,
  RowActionMenu,
  StatusBadge as UiStatusBadge,
  SearchField,
  TableSkeleton,
  TimedLoadingState,
  DEFAULT_PAGE_SIZE,
  dataLoadView,
  useActionPending,
  type DataTableColumn,
  STATUS_COLUMN_WRAP_CLASS,
  confirmReturnFocus,
  useConfirm,
  toast,
  type DataTableSort,
  isDataTableSort,
} from "@production-ready/ui";
import { useQueryClient } from "@tanstack/react-query";
import { Copy, RefreshCw, RotateCcw, Sparkles, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";

import { DataLoadFailure, DataLoadStaleNotice } from "../DataLoadStates";
import { useAuth } from "../../auth/AuthProvider";
import { EmptyState, ErrorState } from "../StateViews";
import { StatusBadge } from "../StatusBadge";
import { Dropzone } from "../upload/Dropzone";
import { UploadSendingState } from "../upload/UploadProgress";
import { UPLOAD_POLICY_ERROR_ID, UploadSelectionList } from "../upload/UploadSelectionList";
import { BatchUploadFailureList } from "../upload/BatchUploadFailureList";
import { ApiError, type FileStatus, type PersonalDocument, type PersonalDocumentUsage } from "../lib/api";
import { formatBytes, formatDateTime, formatNumber } from "../lib/format";
import { t } from "../lib/i18n";
import { isPageSize, listCountProps } from "../lib/list-paging";
import { listToolbarLabels } from "../lib/pagination-labels";
import {
  queryKeys,
  uploadErrorMessage,
  useDeletePersonalDocument,
  useIngestPersonalDocument,
  usePersonalDocuments,
  usePersonalDocumentUsage,
  useUploadPersonalDocuments,
  useUploadPolicy,
} from "../lib/queries";
import { deletedUserLabel } from "../../users-roles/userDisplayName";
import { RAG_SCREEN_PATHS } from "../lib/screen-paths";
import { ingestionSkipReasonLabel } from "../lib/source-profile-labels";
import { isUningestedDuplicate } from "./uningested-duplicate";
import { formatByteSize, totalUploadBytes, type UploadProgress } from "../lib/upload-requests";
import { mergeUploadSelection } from "../lib/upload-selection";
import { isOneOf, useWorkspaceState } from "../lib/workspace-state";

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
      <PageBody>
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
        const started = result.uploaded_count - result.duplicate_count - result.not_started_count;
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
      {upload.data ? (
        <CombinedBanner
          items={[
            upload.data.duplicate_count > 0 && {
              id: "duplicate",
              severity: "warning",
              children: t("personalDocuments.uploaded.duplicate", { count: upload.data.duplicate_count }),
            },
            upload.data.not_started_count > 0 && {
              id: "not-started",
              severity: "warning",
              children: t("personalDocuments.uploaded.notStarted", { count: upload.data.not_started_count }),
            },
          ]}
        />
      ) : null}
    </>
  );
}

const STATUS_FILTERS = ["ALL", "UPLOADED", "INDEXED", "ERROR"] as const satisfies readonly ("ALL" | FileStatus)[];
type StatusFilter = (typeof STATUS_FILTERS)[number];
const OWNER_FILTERS = ["all", "deleted"] as const;
type OwnerFilter = (typeof OWNER_FILTERS)[number];
const SORT_COLUMNS = { fileName: "file_name", size: "size", uploadedAt: "uploaded_at" } as const;
type PersonalDocumentSort = DataTableSort & { key: keyof typeof SORT_COLUMNS };
const isPersonalDocumentSort = (value: unknown): value is PersonalDocumentSort => isDataTableSort(value, Object.keys(SORT_COLUMNS));

interface PersonalDocumentListView {
  q: string;
  status: StatusFilter;
  owner: OwnerFilter;
  sort: PersonalDocumentSort;
  offset: number;
  limit: number;
}
const INITIAL_VIEW: PersonalDocumentListView = {
  q: "", status: "ALL", owner: "all", sort: { key: "fileName", direction: "asc" }, offset: 0, limit: DEFAULT_PAGE_SIZE,
};
function isPersonalDocumentListView(value: unknown): value is PersonalDocumentListView {
  const view = value as PersonalDocumentListView;
  return (
    typeof view === "object" && view !== null && typeof view.q === "string" &&
    isOneOf(STATUS_FILTERS)(view.status) && isOneOf(OWNER_FILTERS)(view.owner) && isPersonalDocumentSort(view.sort) &&
    Number.isInteger(view.offset) && view.offset >= 0 && isPageSize(view.limit)
  );
}

function PersonalDocumentList() {
  // 全員の資料が見えるのは SYSTEM_ADMIN だけ（利用者の列と「持ち主は削除済み」を出す）。
  const isAdmin = useAuth().user?.is_system_admin === true;
  // 検索・絞り込み・並び・ページは、詳細と行き来しても再読込しても残す（workspace-state.md。#7865）。
  const [view, setView] = useWorkspaceState("personalDocuments.view", INITIAL_VIEW, isPersonalDocumentListView);
  const { q, status, owner, sort, offset, limit } = view;
  const change = (next: Partial<PersonalDocumentListView>) => setView((current) => ({ ...current, offset: 0, ...next }));
  const query = usePersonalDocuments({
    q: q || undefined,
    status: status === "ALL" ? undefined : status,
    owner: isAdmin ? owner : "all",
    sort: SORT_COLUMNS[sort.key],
    order: sort.direction,
    offset,
    limit,
  });
  const filtered = q !== "" || status !== "ALL" || owner !== "all";
  const allTotal = usePersonalDocuments({ limit: 1, offset: 0 }, filtered);
  const load = dataLoadView(query, { isEmpty: query.data?.total === 0 });
  const items = query.data?.items ?? [];
  const stale = query.isPlaceholderData;
  const actions = usePersonalDocumentActions();
  return (
    <section className="space-y-block" aria-label={t("personalDocuments.list")}>
      <ListToolbar
        search={
          <SearchField id="personal-documents-search" label={t("personalDocuments.search")} placeholder={t("personalDocuments.search")}
            value={q} onSearch={(next) => { if (next !== q) change({ q: next }); }} clearLabel={t("common.clearSearch")} maxLength={200}
            resultCountLabel={query.data && !stale ? t("common.searchResultCount", { count: formatNumber(query.data.total) }) : ""} />
        }
        filters={
          <>
            <FilterSelect id="personal-documents-status" label={t("fileList.statusFilter.label")} value={status} width="md"
              options={STATUS_FILTERS.map((value) => ({ value, label: value === "ALL" ? t("fileList.filterAll") : t(`status.${value}`) }))}
              onValueChange={(value) => change({ status: value })} />
            {isAdmin ? (
              <FilterSelect id="personal-documents-owner" label={t("personalDocuments.owner.filter")} value={owner} width="md"
                options={[{ value: "all", label: t("personalDocuments.owner.all") }, { value: "deleted", label: t("personalDocuments.owner.deleted") }]}
                onValueChange={(value) => change({ owner: value })} />
            ) : null}
          </>
        }
        filtersLayout="sheet"
        activeFilterCount={[isFilterActive(status, "ALL"), isFilterActive(owner, "all")].filter(Boolean).length}
        searchActive={q !== ""}
        onClearFilters={() => change({ q: "", status: "ALL", owner: "all" })}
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
        <ServerPagedDataTable<PersonalDocument>
          page={{ items, total: query.data.total, limit, offset }}
          onPageChange={(_page, next) => change({ offset: next })}
          onPageSizeChange={(next) => change({ limit: next })}
          stale={stale}
          columns={documentColumns(isAdmin, actions, stale)}
          getRowKey={(doc) => doc.id}
          sort={sort}
          onSortChange={(next) => { if (isPersonalDocumentSort(next)) change({ sort: next }); }}
          growToViewport
          scrollAriaLabel={t("personalDocuments.list")}
          scrollTestId="personal-documents-scroll-region"
          tableClassName="w-full text-sm md:min-w-[50rem]"
          paginationAriaLabel={t("fileList.paginationLabel")}
          paginationTestId="personal-documents-pagination"
        />
      ) : (
        <Card>
          <div className="p-card">
            <EmptyState
              title={t(filtered ? "personalDocuments.noMatch" : "personalDocuments.empty")}
              action={q ? <ClearActionButton label={t("common.clearSearch")} onClick={() => change({ q: "" })} /> : undefined}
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
      onSuccess: (job) => {
        if (job.status === "SKIPPED") {
          toast.warning(t("personalDocuments.ingest.skipped", { name: doc.file_name }), { description: ingestionSkipReasonLabel(job.skip_reason) });
        } else toast.info(t("personalDocuments.ingest.started", { name: doc.file_name }));
      },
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
    render: (doc) => doc.owner_display_name || (doc.owner_deleted ? deletedUserLabel() : ""),
  };
  return [
    {
      key: "fileName",
      header: t("fileList.col.fileName"),
      sortable: true,
      rowHeader: true,
      render: (doc) => (
        <Link to={`${RAG_SCREEN_PATHS.personalDocuments}/${doc.id}`} className="block font-medium text-accent-fg [overflow-wrap:anywhere] hover:underline">
          {doc.file_name}
        </Link>
      ),
    },
    ...(isAdmin ? [owner] : []),
    {
      key: "status",
      header: t("fileList.col.status"),
      className: STATUS_COLUMN_WRAP_CLASS,
      render: (doc) => (
        <div className="flex flex-wrap items-center gap-action">
          <StatusBadge status={doc.status} queuedPhase={doc.queue_wait?.phase} />
          {isUningestedDuplicate(doc) ? (
            <span title={t("personalDocuments.duplicateTitle")}>
              <UiStatusBadge variant="warning" icon={Copy} label={t("personalDocuments.duplicate")} />
            </span>
          ) : null}
        </div>
      ),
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
              // 重複の資料は、投入しても必ず飛ばされる。
              visible: doc.owned && !isUningestedDuplicate(doc) && (doc.status === "UPLOADED" || doc.status === "ERROR") && doc.ingestion_active !== true,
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
