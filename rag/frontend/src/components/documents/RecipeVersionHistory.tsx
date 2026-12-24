import { ArrowLeftRight, RotateCcw } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";

import {
  Banner,
  DataTable,
  type DataTableColumn,
  EmptyState,
  INFORMATION_TABLE_VISIBLE_ROWS,
  ListToolbar,
  PAGE_SIZE_OPTIONS,
  PagedDataTable,
  RowActionMenu,
  SideSheet,
  Skeleton,
  StatusBadge,
  type StatusVariant,
  TimedLoadingState,
} from "@production-ready/ui";

import { ApiErrorState } from "@/components/StateViews";
import { useConfirm } from "@/components/ui/confirm-dialog";
import type { DocumentRecipeView, RecipeVersionSummary } from "@/lib/api";
import { formatDateTime, formatNumber } from "@/lib/format";
import { t, type I18nKey } from "@/lib/i18n";
import { listCountProps, useClientListPaging } from "@/lib/list-paging";
import { paginationLabels } from "@/lib/pagination-labels";
import { useActivateDocumentRecipeVersion, useDocumentRecipeVersions } from "@/lib/queries";
import { toast } from "@/lib/toast";
import { buildingVersionText } from "./DocumentRecipeManager.logic";
import { RetrievalComparison } from "./RetrievalComparison";

const STATE_BADGE: Record<RecipeVersionSummary["state"], { variant: StatusVariant; label: I18nKey }> = {
  serving: { variant: "success", label: "documents.versions.state.serving" },
  retained: { variant: "info", label: "documents.versions.state.retained" },
  expired: { variant: "neutral", label: "documents.versions.state.expired" },
};

const OPERATION_LABEL: Record<NonNullable<RecipeVersionSummary["operation"]>, I18nKey> = {
  INITIAL: "documents.versions.operation.initial",
  REPROCESS: "documents.versions.operation.reprocess",
  ROLLBACK: "documents.versions.operation.rollback",
};

const RISK_LABEL: Record<string, I18nKey> = {
  low: "documents.versions.risk.low",
  medium: "documents.versions.risk.medium",
  high: "documents.versions.risk.high",
};

function versionLabel(version: RecipeVersionSummary) {
  return t("documents.versions.label", { version: version.version_no });
}

function countText(value: number | null) {
  return value == null ? t("documents.versions.unknown") : formatNumber(value);
}

/** 狭い幅の補足の 1 項目。項目の途中では折り返さず、区切りの後で折る。 */
function summaryItem(text: string) {
  return <span className="tnum whitespace-nowrap">{text}</span>;
}

function riskText(version: RecipeVersionSummary) {
  if (!version.quality) return t("documents.versions.unknown");
  const key = RISK_LABEL[version.quality.risk_level];
  return key ? t(key) : version.quality.risk_level;
}

/** 再取込の間に、検索に使っている版と作成中の版を分けて示す（#4170）。 */
export function ServingVersionNotice({
  documentId,
  recipe,
}: {
  documentId: string;
  recipe: DocumentRecipeView;
}) {
  const history = useDocumentRecipeVersions(documentId, recipe, true);
  const serving = history.data?.versions.find((version) => version.state === "serving");
  return (
    <div className="space-y-1">
      <p>
        {serving
          ? t("documents.versions.servingNow", {
              version: versionLabel(serving),
              count: countText(serving.chunk_count),
            })
          : t("documents.versions.servingNowUnnumbered")}
      </p>
      <p>{buildingVersionText(recipe)}</p>
    </div>
  );
}

/** レシピの索引の版の履歴（#4170）。保持している版へ戻す操作と、版どうしの比較を side sheet で扱う。 */
export function RecipeVersionHistory({
  documentId,
  recipe,
  open,
  onClose,
  returnFocusRef,
}: {
  documentId: string;
  recipe: DocumentRecipeView;
  open: boolean;
  onClose: () => void;
  /** 閉じたときのフォーカスの戻し先。null なら開いた操作へ戻す。 */
  returnFocusRef: RefObject<HTMLElement | null>;
}) {
  const recipeId = recipe.recipe_id;
  const confirm = useConfirm();
  const history = useDocumentRecipeVersions(documentId, recipe, open);
  const activate = useActivateDocumentRecipeVersion();
  const [comparedId, setComparedId] = useState<string | null>(null);
  const paging = useClientListPaging("documents.recipeVersionsPaging", `${documentId}:${recipeId}`);
  const data = history.data;
  const versions = data?.versions ?? [];
  const serving = versions.find((version) => version.state === "serving") ?? null;
  // 行の中身が残っている版だけを比べられる。
  const comparable = versions.filter((version) => version.state !== "expired");
  const compared = comparable.find((version) => version.chunk_set_id === comparedId) ?? null;

  const runRestore = async (version: RecipeVersionSummary) => {
    if (!data?.active_chunk_set_id || !serving) return;
    const ok = await confirm({
      title: t("documents.versions.restoreTitle", { version: versionLabel(version) }),
      description: [
        t("documents.versions.restoreDescription"),
        data.discards_unpublished_result ? t("documents.versions.restoreDiscards") : "",
      ].join(""),
      confirmLabel: t("documents.versions.restore"),
      tone: "warning",
    });
    if (!ok) return;
    activate.mutate(
      {
        id: documentId,
        recipeId,
        chunkSetId: version.chunk_set_id,
        expectedActiveChunkSetId: data.active_chunk_set_id,
      },
      {
        onSuccess: () =>
          toast.success(t("documents.versions.restored", { version: versionLabel(version) })),
      }
    );
  };

  const columns: DataTableColumn<RecipeVersionSummary>[] = [
    {
      key: "version",
      header: t("documents.versions.col.version"),
      rowHeader: true,
      render: (version) => {
        const badge = STATE_BADGE[version.state];
        return (
          <span className="block space-y-1">
            <span className="inline-flex flex-wrap items-center gap-2">
              <span className="tnum font-medium text-fg">{versionLabel(version)}</span>
              <StatusBadge variant={badge.variant} label={t(badge.label)} />
            </span>
            <span className="block text-xs font-normal text-fg-muted">
              {version.operation ? (
                <>
                  {t(OPERATION_LABEL[version.operation])}
                  {" ・ "}
                  <span className="tnum">{formatDateTime(version.activated_at)}</span>
                </>
              ) : (
                t("documents.versions.operation.unrecorded")
              )}
            </span>
          </span>
        );
      },
    },
    {
      key: "chunks",
      header: t("documents.versions.chunks"),
      align: "right",
      narrow: "summary",
      render: (version) => <span className="tnum">{countText(version.chunk_count)}</span>,
      renderSummary: (version) =>
        summaryItem(`${t("documents.versions.chunks")} ${countText(version.chunk_count)}`),
    },
    {
      key: "risk",
      header: t("documents.versions.risk"),
      narrow: "summary",
      render: riskText,
      renderSummary: (version) =>
        summaryItem(`${t("documents.versions.risk")} ${riskText(version)}`),
    },
    {
      key: "note",
      header: t("documents.versions.col.restore"),
      narrow: "summary",
      render: (version) => (
        <span className="text-xs">
          {version.state === "serving"
            ? "—"
            : version.state === "retained"
              ? t("documents.versions.restorableUntil", {
                  time: formatDateTime(version.restorable_until),
                })
              : t("documents.versions.expiredReason")}
        </span>
      ),
      renderSummary: (version) =>
        version.state === "serving"
          ? null
          : summaryItem(
              version.state === "retained"
                ? t("documents.versions.restorableUntil", {
                    time: formatDateTime(version.restorable_until),
                  })
                : t("documents.versions.expiredReason")
            ),
    },
    {
      key: "actions",
      header: t("documents.versions.col.actions"),
      render: (version) => {
        const restoring = activate.isPending && activate.variables?.chunkSetId === version.chunk_set_id;
        return (
          <RowActionMenu
            actions={[
              {
                id: "compare",
                label: t("documents.versions.compareWithServing"),
                icon: ArrowLeftRight,
                visible: version.state === "retained" && serving != null,
                onSelect: () => setComparedId(version.chunk_set_id),
              },
              {
                id: "restore",
                label: t("documents.versions.restore"),
                icon: RotateCcw,
                visible: version.state === "retained",
                disabled:
                  data?.switch_blocked_reason != null || history.isPlaceholderData || activate.isPending,
                loading: restoring,
                onSelect: () => void runRestore(version),
              },
            ]}
            ariaLabel={t("common.objectActions.aria", { name: versionLabel(version) })}
            loading={restoring}
            testId={`recipe-version-actions-${version.version_no}`}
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
      returnFocusRef={returnFocusRef}
      title={t("documents.versions.title")}
      closeLabel={t("common.dismiss")}
      id="recipe-version-history"
    >
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto" data-testid="recipe-version-history">
        {data ? (
          <p className="text-xs leading-relaxed text-fg-muted">
            {data.retained_versions > 0 && data.retention_days > 0
              ? t("documents.versions.retention", {
                  versions: data.retained_versions,
                  days: data.retention_days,
                })
              : t("documents.versions.retentionNone")}
          </p>
        ) : null}
        {data?.switch_blocked_reason ? (
          <Banner severity="info" title={t(`documents.versions.blocked.${data.switch_blocked_reason}`)} />
        ) : null}
        {activate.isError ? (
          <ApiErrorState error={activate.error} fallback={t("documents.versions.restoreError")} />
        ) : null}
        {open && history.isPending ? (
          <div className="space-y-2">
            <TimedLoadingState
              label={t("documents.versions.loading")}
              operationKey={`recipe-versions:${recipeId}`}
            />
            <Skeleton className="h-40 w-full" />
          </div>
        ) : null}
        {history.isError && !data ? (
          <ApiErrorState
            error={history.error}
            fallback={t("documents.versions.loadError")}
            onRetry={() => void history.refetch()}
          />
        ) : null}
        {data ? (
          <>
            <ListToolbar
              count={listCountProps({ matchedTotal: versions.length, filtered: false, live: true })}
              testId="recipe-version-toolbar"
            />
            <PagedDataTable<RecipeVersionSummary>
              paginationLabels={paginationLabels()}
              {...paging}
              pageSizeOptions={PAGE_SIZE_OPTIONS}
              paginationAriaLabel={t("documents.versions.paginationLabel")}
              columns={columns}
              rows={versions}
              getRowKey={(version) => version.chunk_set_id}
              selectedRowKey={compared?.chunk_set_id ?? null}
              dense
              empty={<EmptyState title={t("documents.versions.empty")} />}
              ariaLabel={t("documents.versions.title")}
              scrollAriaLabel={t("documents.versions.scrollLabel")}
              scrollTestId="recipe-version-scroll-region"
            />
          </>
        ) : null}
        {compared && serving ? (
          <VersionComparison
            key={compared.chunk_set_id}
            documentId={documentId}
            versions={comparable}
            pair={compared.version_no < serving.version_no ? [compared, serving] : [serving, compared]}
          />
        ) : null}
      </div>
    </SideSheet>
  );
}

function VersionComparison({
  documentId,
  versions,
  pair,
}: {
  documentId: string;
  versions: RecipeVersionSummary[];
  /** 最初に比べる 2 つの版（古い版・新しい版）。 */
  pair: [RecipeVersionSummary, RecipeVersionSummary];
}) {
  // 狭い画面では一覧の下で見えないので、開いたら比較へ移す（版を変えると作り直される）。
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    sectionRef.current?.scrollIntoView({ block: "start" });
  }, []);
  return (
    <section
      ref={sectionRef}
      className="min-w-0 space-y-3 border-t border-border pt-4"
      aria-labelledby="recipe-version-comparison"
      data-testid="recipe-version-comparison"
    >
      <h3 id="recipe-version-comparison" className="text-sm font-semibold text-fg">
        {t("documents.versions.compareTitle")}
      </h3>
      <RetrievalComparison
        idPrefix="recipe-version-compare"
        documentId={documentId}
        targets={versions.map((version) => ({
          id: version.chunk_set_id,
          label: versionLabel(version),
          note: version.state === "serving" ? `（${t("documents.versions.state.serving")}）` : "",
          chunkSetId: version.chunk_set_id,
        }))}
        leftLabel={t("documents.versions.compareLeft")}
        rightLabel={t("documents.versions.compareRight")}
        initialLeftId={pair[0].chunk_set_id}
        initialRightId={pair[1].chunk_set_id}
      >
        {(leftId, rightId) => {
          const left = versions.find((version) => version.chunk_set_id === leftId);
          const right = versions.find((version) => version.chunk_set_id === rightId);
          return left && right ? <VersionMetrics left={left} right={right} /> : null;
        }}
      </RetrievalComparison>
    </section>
  );
}

interface MetricRow {
  key: string;
  label: string;
  left: string;
  right: string;
}

function metricRow(
  key: string,
  label: I18nKey,
  left: number | null | undefined,
  right: number | null | undefined
): MetricRow {
  const difference = left != null && right != null ? right - left : 0;
  const signed = `${difference > 0 ? "+" : "−"}${formatNumber(Math.abs(difference))}`;
  return {
    key,
    label: t(label),
    left: countText(left ?? null),
    right: `${countText(right ?? null)}${difference === 0 ? "" : `（${signed}）`}`,
  };
}

/** 2 つの版の件数・本文の量・抽出の品質。右の版に、左の版との差を添える。 */
function VersionMetrics({ left, right }: { left: RecipeVersionSummary; right: RecipeVersionSummary }) {
  const rows: MetricRow[] = [
    metricRow("chunks", "documents.versions.chunks", left.chunk_count, right.chunk_count),
    metricRow("text", "documents.versions.textChars", left.text_chars, right.text_chars),
    { key: "risk", label: t("documents.versions.risk"), left: riskText(left), right: riskText(right) },
    metricRow(
      "failed",
      "documents.versions.failedSegments",
      left.quality?.failed_segment_count,
      right.quality?.failed_segment_count
    ),
    metricRow(
      "low-confidence",
      "documents.versions.lowConfidence",
      left.quality?.low_confidence_count,
      right.quality?.low_confidence_count
    ),
  ];
  return (
    <DataTable<MetricRow>
      columns={[
        { key: "label", header: t("documents.versions.col.metric"), rowHeader: true },
        { key: "left", header: versionLabel(left), align: "right", className: "tnum" },
        { key: "right", header: versionLabel(right), align: "right", className: "tnum" },
      ]}
      rows={rows}
      getRowKey={(row) => row.key}
      dense
      stickyHeader
      visibleRows={INFORMATION_TABLE_VISIBLE_ROWS}
      ariaLabel={t("documents.versions.metricsLabel")}
      scrollAriaLabel={t("documents.versions.metricsLabel")}
    />
  );
}
