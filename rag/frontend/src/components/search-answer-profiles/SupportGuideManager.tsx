import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";

import {
  Button,
  EmptyState,
  ListToolbar,
  MessageText,
  PAGE_SIZE_OPTIONS,
  PagedDataTable,
  RowActionMenu,
  RowTitleButton,
  StatusBadge,
  TableSkeleton,
  TimedLoadingState,
  toast,
  useConfirm,
} from "@production-ready/ui";

import { OperationErrorBanner } from "@/components/OperationErrorBanner";
import { ErrorState } from "@production-ready/system-settings/rag-screens/StateViews";
import { ApiError, type SupportGuideSummary } from "@/lib/api";
import { formatDateTime } from "@production-ready/system-settings/rag-screens/lib/format";
import { t, type I18nKey } from "@/lib/i18n";
import { listCountProps, useClientListPaging } from "@production-ready/system-settings/rag-screens/lib/list-paging";
import { paginationLabels } from "@production-ready/system-settings/rag-screens/lib/pagination-labels";
import { initialLoadError, useDeleteSupportGuide, useSupportGuides } from "@/lib/queries";
import { SUPPORT_GUIDE_STATE_VARIANT, supportGuideState } from "@/lib/support-guide-form";

import { SupportGuideEditor } from "./SupportGuideEditor";

/**
 * 検索・回答プロファイルの業務ガイド（#1237・#7229）。一覧と、選んだガイドの編集が入れ替わる
 * （一覧の下に編集を開かない）。
 */
export function SupportGuideManager({ searchAnswerProfileId }: { searchAnswerProfileId: string }) {
  const [open, setOpen] = useState<{ guideId: string } | "new" | null>(null);
  if (open) {
    return (
      <SupportGuideEditor
        searchAnswerProfileId={searchAnswerProfileId}
        guideId={open === "new" ? null : open.guideId}
        onClose={() => setOpen(null)}
      />
    );
  }
  return (
    <SupportGuideList
      searchAnswerProfileId={searchAnswerProfileId}
      onOpen={(guideId) => setOpen({ guideId })}
      onNew={() => setOpen("new")}
    />
  );
}

function SupportGuideList({
  searchAnswerProfileId,
  onOpen,
  onNew,
}: {
  searchAnswerProfileId: string;
  onOpen: (guideId: string) => void;
  onNew: () => void;
}) {
  const query = useSupportGuides(searchAnswerProfileId);
  const paging = useClientListPaging("supportGuides.listPaging", searchAnswerProfileId);
  const remove = useDeleteSupportGuide(searchAnswerProfileId);
  const confirm = useConfirm();
  const loadError = initialLoadError(query);

  const handleDelete = async (row: SupportGuideSummary) => {
    const ok = await confirm({
      title: t("supportGuides.deleteConfirm.title"),
      description: t("supportGuides.deleteConfirm.description", { name: row.title }),
      confirmLabel: t("supportGuides.delete"),
      tone: "danger",
      dismissOnOverlay: false,
    });
    if (!ok) return;
    // 失敗は一覧の直下に出す（messaging.md §10.1）。
    remove.mutate(row.guide_id, { onSuccess: () => toast.success(t("supportGuides.deleted")) });
  };

  return (
    <div className="space-y-5">
      <p className="text-xs leading-relaxed text-fg-muted">
        <MessageText text={t("supportGuides.hint")} />
      </p>
      <ListToolbar
        count={query.data ? listCountProps({ matchedTotal: query.data.length, filtered: false, live: true }) : undefined}
        actions={
          <Button icon={Plus} onClick={onNew}>
            {t("supportGuides.new")}
          </Button>
        }
        testId="support-guides-toolbar"
      />
      {query.isPending ? (
        <TimedLoadingState
          label={t("supportGuides.loading")}
          operationKey={`support-guides-${searchAnswerProfileId}`}
          testId="support-guides-loading"
        >
          <TableSkeleton columns={5} rows={{ base: 3, md: 5 }} />
        </TimedLoadingState>
      ) : loadError ? (
        <ErrorState
          message={loadError instanceof ApiError ? loadError.message : t("supportGuides.loadError")}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <PagedDataTable<SupportGuideSummary>
          // 0 件・1 ページでもページ送りを出す例外（#3719。page-archetypes.md「基準から外す例外」）。
          showSinglePagePagination
          paginationLabels={paginationLabels()}
          {...paging}
          defaultSort={{ key: "title", direction: "asc" }}
          pageSizeOptions={PAGE_SIZE_OPTIONS}
          paginationAriaLabel={t("supportGuides.paginationLabel")}
          columns={[
            {
              key: "title",
              header: t("supportGuides.column.title"),
              sortable: true,
              sortValue: (row) => row.title,
              rowHeader: true,
              render: (row) => (
                <RowTitleButton
                  title={row.title}
                  aria-label={t("supportGuides.editNamed", { name: row.title })}
                  onClick={() => onOpen(row.guide_id)}
                />
              ),
            },
            {
              key: "status",
              header: t("supportGuides.column.status"),
              sortable: true,
              sortValue: (row) => t(`supportGuides.state.${supportGuideState(row)}` as I18nKey),
              render: (row) => {
                const state = supportGuideState(row);
                return (
                  <StatusBadge
                    variant={SUPPORT_GUIDE_STATE_VARIANT[state]}
                    label={t(`supportGuides.state.${state}` as I18nKey)}
                  />
                );
              },
            },
            {
              key: "published",
              header: t("supportGuides.column.published"),
              sortable: true,
              sortValue: (row) => row.published_revision,
              narrow: "summary",
              render: (row) => (
                <span className="tnum text-sm">
                  {row.published_revision != null
                    ? t("supportGuides.revisionLabel", { revision: row.published_revision })
                    : t("supportGuides.noRevision")}
                </span>
              ),
            },
            {
              key: "updated",
              header: t("supportGuides.column.updated"),
              sortable: true,
              sortValue: (row) => Date.parse(row.updated_at),
              narrow: "summary",
              render: (row) => (
                <span className="tnum text-xs text-fg-muted">
                  {row.updated_by
                    ? t("supportGuides.updatedBy", { at: formatDateTime(row.updated_at), by: row.updated_by })
                    : formatDateTime(row.updated_at)}
                </span>
              ),
            },
            {
              key: "actions",
              header: t("supportGuides.column.actions"),
              align: "right",
              render: (row) => (
                <RowActionMenu
                  actions={[
                    {
                      id: "delete",
                      label: t("supportGuides.delete"),
                      icon: Trash2,
                      tone: "danger",
                      loading: remove.isPending && remove.variables === row.guide_id,
                      onSelect: () => handleDelete(row),
                    },
                  ]}
                  ariaLabel={t("common.objectActions.aria", { name: row.title })}
                  loading={remove.isPending && remove.variables === row.guide_id}
                  testId={`support-guide-row-actions-${row.guide_id}`}
                />
              ),
            },
          ]}
          rows={query.data ?? []}
          getRowKey={(row) => row.guide_id}
          onRowClick={(row) => onOpen(row.guide_id)}
          dense
          empty={<EmptyState title={t("supportGuides.empty")} hint={t("supportGuides.emptyHint")} />}
          ariaLabel={t("supportGuides.listAria")}
          scrollAriaLabel={t("supportGuides.scrollLabel")}
          scrollTestId="support-guides-scroll-region"
          paginationTestId="support-guides-pagination"
        />
      )}
      <OperationErrorBanner
        error={remove.isError ? remove.error : null}
        operation={t("supportGuides.deleteError")}
        testId="support-guide-delete-error"
      />
    </div>
  );
}
