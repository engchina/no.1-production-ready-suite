import { Plus } from "lucide-react";
import { useState } from "react";

import {
  Button,
  EmptyState,
  FilterChipGroup,
  ListToolbar,
  MessageText,
  PAGE_SIZE_OPTIONS,
  PagedDataTable,
  RowTitleButton,
  StatusBadge,
  TableSkeleton,
  TimedLoadingState,
} from "@production-ready/ui";

import { ErrorState } from "@/components/StateViews";
import { ApiError, type SupportGuideSummary } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { t, type I18nKey } from "@/lib/i18n";
import { listCountProps, useClientListPaging } from "@/lib/list-paging";
import { listToolbarLabels, paginationLabels } from "@/lib/pagination-labels";
import { initialLoadError, useSupportGuides } from "@/lib/queries";
import { SUPPORT_GUIDE_STATE_VARIANT, supportGuideState } from "@/lib/support-guide-form";
import { useWorkspaceState } from "@/lib/workspace-state";

import { SupportGuideCreate } from "./SupportGuideCreate";
import { SupportGuideEditor } from "./SupportGuideEditor";

/**
 * 検索・回答プロファイルの業務ガイド（#1237・#7229）。一覧と、選んだガイドの編集が入れ替わる
 * （一覧の下に編集を開かない）。
 */
export function SupportGuideManager({ searchAnswerProfileId }: { searchAnswerProfileId: string }) {
  const [open, setOpen] = useState<{ guideId: string } | "new" | null>(null);
  const close = () => setOpen(null);
  if (open === "new") return <SupportGuideCreate searchAnswerProfileId={searchAnswerProfileId} onClose={close} />;
  if (open) {
    return (
      <SupportGuideEditor searchAnswerProfileId={searchAnswerProfileId} guideId={open.guideId} onClose={close} />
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
  // 一覧の表示（アーカイブ済みを含むか）は作業状態に残す（page-archetypes.md「一覧の絞り込みの部品」規則 9。#1933）。
  const [includeArchived, setIncludeArchived] = useWorkspaceState(
    "supportGuides.includeArchived",
    false,
    (value): value is boolean => typeof value === "boolean",
  );
  const query = useSupportGuides(searchAnswerProfileId, includeArchived);
  // 件数の「N 件（全 M 件）」の M（アーカイブ済みを含む全件）。アーカイブ済みを隠している間だけ数える（#1891）。
  const allGuides = useSupportGuides(searchAnswerProfileId, true, { enabled: !includeArchived });
  const paging = useClientListPaging(
    "supportGuides.listPaging",
    `${searchAnswerProfileId}:${includeArchived ? "all" : "active"}`,
  );
  const loadError = initialLoadError(query);

  return (
    <div className="space-y-5">
      <p className="text-xs leading-relaxed text-fg-muted">
        <MessageText text={t("supportGuides.hint")} />
      </p>
      <ListToolbar
        filters={
          <FilterChipGroup
            label={t("supportGuides.filterAria")}
            value={includeArchived ? "all" : "active"}
            options={[
              { value: "active", label: t("supportGuides.filter.active") },
              { value: "all", label: t("supportGuides.includeArchived") },
            ]}
            onValueChange={(value) => setIncludeArchived(value === "all")}
          />
        }
        activeFilterCount={includeArchived ? 1 : 0}
        onClearFilters={() => setIncludeArchived(false)}
        labels={listToolbarLabels()}
        count={listCountProps({
          matchedTotal: query.data?.length,
          filtered: !includeArchived,
          allTotal: allGuides.data?.length,
          live: true,
        })}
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
          <TableSkeleton columns={4} rows={{ base: 3, md: 5 }} />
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
          pageSizeOptions={PAGE_SIZE_OPTIONS}
          paginationAriaLabel={t("supportGuides.paginationLabel")}
          columns={[
            {
              key: "title",
              header: t("supportGuides.column.title"),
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
              render: (row) => (
                <span className="tnum text-xs text-fg-muted">
                  {row.updated_by
                    ? t("supportGuides.updatedBy", { at: formatDateTime(row.updated_at), by: row.updated_by })
                    : formatDateTime(row.updated_at)}
                </span>
              ),
            },
          ]}
          rows={query.data ?? []}
          getRowKey={(row) => row.guide_id}
          onRowClick={(row) => onOpen(row.guide_id)}
          dense
          empty={
            includeArchived ? (
              <EmptyState title={t("supportGuides.emptyArchived")} />
            ) : (
              <EmptyState title={t("supportGuides.empty")} hint={t("supportGuides.emptyHint")} />
            )
          }
          ariaLabel={t("supportGuides.listAria")}
          scrollAriaLabel={t("supportGuides.scrollLabel")}
          scrollTestId="support-guides-scroll-region"
          paginationTestId="support-guides-pagination"
        />
      )}
    </div>
  );
}
