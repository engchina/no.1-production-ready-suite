import type { ReactNode } from "react";
import { Code2, Download, RefreshCw, Trash2, type LucideIcon } from "lucide-react";

import {
  PageBody,
  PageHeader,
  ProcessingIndicator,
  REFRESH_REVEAL_DELAY_MS,
  type EntityAction,
  type PageHeaderAction,
} from "@production-ready/ui";
import { useSchemaRefreshCoordinator } from "@production-ready/system-settings/sql-screens/SchemaRefreshCoordinator";
import {
  OperationErrorBanner,
  RetryPageNotice,
} from "@production-ready/system-settings/sql-screens/components/page-notice";
import { formatDateTime } from "@production-ready/system-settings/sql-screens/lib/format";

import { t } from "@/lib/i18n";

import type { DbAdminObjectSummary } from "../types";
import type { DbObjectManagement } from "../useDbObjectManagement";
import { StatementRunnerCard } from "./DbAdminShared";
import {
  DbObjectDetailPanel,
  DbObjectHeaderBadges,
  DbObjectListDetail,
  DbObjectManagementPanelShell,
  DbObjectStepIndicator,
  DropDbObjectDialog,
  formatDbObjectName,
  type DbObjectDetailExtraTab,
  type DbObjectDetailLabels,
  type DbObjectDropDialogLabels,
  type DbObjectGridLabels,
} from "./DbObjectManagementShared";
import { SchemaRefreshHeaderStatus, SchemaRefreshProcessing, SchemaSyncNotice } from "./SchemaRefreshFeedback";

export interface DbObjectManagementLabels {
  title: string;
  backToList: string;
  headerActions: string;
  listRegion: string;
  detailRegion: string;
  taskRegion: string;
  refreshing: string;
  retryHint: string;
  list: DbObjectGridLabels;
  detail: DbObjectDetailLabels;
  dropError: string;
  drop: DbObjectDropDialogLabels;
  create: {
    title: string;
    description: string;
    placeholder: string;
    steps: string;
    stepSql: string;
    stepExecute: string;
    executeTitle: string;
  };
}

/**
 * 「テーブルの管理」と「ビューの管理」の画面の骨格（#7782）。状態と通信は `useDbObjectManagement`。
 * 画面ごとの違い（取込・正確な件数・JOIN・WHERE 条件の抽出）は、操作・タブ・作業の内容として受け取る。
 */
export function DbObjectManagementPage({
  management,
  icon,
  labels,
  taskActions = [],
  taskContent,
  rowActions,
  exactCount,
  extraTabs,
}: {
  management: DbObjectManagement;
  icon: LucideIcon;
  labels: DbObjectManagementLabels;
  /** 作成の後に足す、ヘッダーの操作（テーブルの取込）。 */
  taskActions?: PageHeaderAction[];
  /** 作成のほかの作業の内容（テーブルの取込）。 */
  taskContent?: ReactNode;
  /** 行の操作のうち、出力・削除の前に置くもの（正確な件数）。 */
  rowActions?: (name: string) => EntityAction[];
  /** 詳細の「正確な件数を取得」（テーブルだけ）。 */
  exactCount?: { running: boolean; onSelect: (name: string) => void };
  /** 列情報 / DDL の後に足す詳細のタブ（ビューの JOIN・WHERE 条件）。 */
  extraTabs?: DbObjectDetailExtraTab[];
}) {
  const { kind, list, activeView, selection, selectedName, detailRequest, schemaSync, drop } = management;
  const { manualRefresh, noticeRetry } = list;
  const { detail } = detailRequest;
  const pageId = `${kind}-management`;
  const schemaRefreshHeader = `${pageId}-header`;
  const sharedSchemaRefresh = useSchemaRefreshCoordinator();
  const schemaRefreshing = sharedSchemaRefresh.isRefreshing;
  const headerSchemaRefreshStarting = sharedSchemaRefresh.startingOrigin === schemaRefreshHeader;
  // 案内が進行を出していない、DB 構造の再取得（一覧のパネルの上に 1 つだけ出す）。
  const schemaRefreshInPanel = schemaRefreshing && !schemaSync.ownsProgress;
  const selectedListItem = list.loadedItems.find((item) => formatDbObjectName(item) === selectedName);
  const showingDetail = activeView === "list" && Boolean(selectedName);
  // 操作の失敗は 1 か所だけに出す: 詳細を開いているときは詳細の操作の行の直下、一覧のときは表の直上。
  const operationFailure = management.operationError ? (
    <OperationErrorBanner
      error={management.operationError.error}
      operation={management.operationError.summary}
      testId={`${pageId}-operation-error`}
    />
  ) : null;

  /** 一覧の行の操作（詳細の ObjectActionBar と同じ操作。page-archetypes.md §0-6）。 */
  const listRowActions = (item: DbAdminObjectSummary): EntityAction[] => {
    const name = formatDbObjectName(item);
    return [
      ...(rowActions?.(name) ?? []),
      {
        id: "export",
        label: labels.detail.export ?? "",
        icon: Download,
        loading: management.exporting,
        onSelect: () => void management.exportColumns(name),
      },
      {
        id: "drop",
        label: labels.detail.drop,
        icon: Trash2,
        tone: "danger",
        onSelect: () => drop.open(name),
      },
    ];
  };

  return (
    <>
      <PageHeader
        // 全幅の詳細（#4645）は見出しを対象名にし、種類・列数・行数のバッジとコメントを添える。
        title={showingDetail ? selectedName : labels.title}
        // コメントは一覧の行の値を使い、前へ / 次へで読み込む間も見出しの高さを変えない（押す位置を動かさない）。
        subtitle={showingDetail ? selectedListItem?.comment || detail?.comment || undefined : undefined}
        meta={
          !showingDetail && list.firstPage?.refreshed_at
            ? t("common.schemaRefreshedAt", { date: formatDateTime(list.firstPage.refreshed_at) })
            : undefined
        }
        status={
          showingDetail ? (
            detail && formatDbObjectName(detail) === selectedName ? <DbObjectHeaderBadges detail={detail} /> : undefined
          ) : (
            <SchemaRefreshHeaderStatus testId={`${kind}-schema-refresh-status`} />
          )
        }
        // 作業（作成・取込）の画面と、詳細の「一覧へ戻る」はページの左上（#618・#2281）。
        back={
          activeView !== "list"
            ? { label: labels.backToList, onClick: management.returnToList, testId: `${pageId}-back` }
            : selectedName
              ? { label: labels.backToList, onClick: selection.clear, testId: `${pageId}-detail-back` }
              : undefined
        }
        actionsLabel={labels.headerActions}
        actionsTestId={`${pageId}-actions`}
        actions={
          activeView === "list" && !showingDetail
            ? [
                {
                  id: `create-${kind}`,
                  kind: "primary",
                  label: labels.create.title,
                  icon: Code2,
                  onClick: () => management.setActiveView("create"),
                },
                ...taskActions,
                {
                  id: `refresh-${kind}-list`,
                  kind: "utility",
                  label: t("common.action.refresh"),
                  icon: RefreshCw,
                  // 初回の読込は一覧の Skeleton がスピナーを出す（このボタンは狭い画面では「その他の操作」の中で
                  // 見えない）。ボタンは押した再読込の間だけ回す（同じ処理のスピナーは 1 つ。messaging §3.7、#416）。
                  // 検索・絞り込み・他の操作の後の取り直しでは回さず、一覧の処理中の表示がスピナーを出す（#819）。
                  loading: manualRefresh.pending,
                  disabled: list.firstFetching,
                  onClick: () => void manualRefresh.track(() => list.refresh(true)),
                },
                {
                  id: `refresh-${kind}-schema`,
                  kind: "utility",
                  label: t("common.action.schemaRefresh"),
                  icon: RefreshCw,
                  // 押したときの送信の間だけ回し、job の間は無効にするだけ（スピナーは進行の表示。#821）。
                  loading: headerSchemaRefreshStarting,
                  disabled: schemaRefreshing && !headerSchemaRefreshStarting,
                  onClick: () => void schemaSync.refreshFrom(schemaRefreshHeader),
                },
              ]
            : []
        }
      />
      <PageBody className="grid">
        <RetryPageNotice
          notice={list.message ? { tone: "danger", message: `${list.message} ${labels.retryHint}` } : null}
          retrying={noticeRetry.pending}
          disabled={manualRefresh.pending}
          onRetry={() => void noticeRetry.track(() => list.refetch())}
          operationKey={`${kind}-list-retry`}
          testId={`${pageId}-notice-retry`}
        />
        <SchemaSyncNotice
          sync={schemaSync}
          scope="page"
          testId={`${pageId}-schema-sync-notice`}
          processingTestId={`${pageId}-schema-sync-processing`}
        />
        {activeView === "list" ? (
          <DbObjectManagementPanelShell
            id={`${pageId}-panel-list`}
            role="region"
            idPrefix={pageId}
            ariaLabel={labels.listRegion}
            framed={false}
            processing={
              schemaRefreshInPanel ? <SchemaRefreshProcessing testId={`${pageId}-workspace-processing`} /> : undefined
            }
          >
            <DbObjectListDetail
              showComments
              idPrefix={pageId}
              refreshIndicator={
                // 一覧の取り直しは、最初の読み込みと同じ一覧の領域の先頭に出す（DB 構造の再取得はパネルの上のまま）。
                list.refetching && !noticeRetry.pending && !schemaRefreshInPanel ? (
                  <ProcessingIndicator
                    active
                    label={labels.refreshing}
                    operationKey={`${kind}-list-refresh`}
                    placement="workspace"
                    testId={`${pageId}-workspace-processing`}
                    activityIcon={manualRefresh.pending ? "none" : "spinner"}
                    revealDelayMs={REFRESH_REVEAL_DELAY_MS}
                  />
                ) : undefined
              }
              actionResult={showingDetail ? null : operationFailure}
              headingId={`${kind}-grid-heading`}
              icon={icon}
              items={list.items}
              selectedName={selectedName}
              loading={list.loading}
              error={list.error}
              search={list.search}
              ownerPrefix={list.ownerPrefix}
              sort={list.sort}
              totalCount={list.totalCount}
              unfilteredTotalCount={list.unfilteredCount}
              hasNextPage={list.hasNextPage}
              loadingNextPage={list.loadingNextPage}
              loadMoreError={list.loadMoreError}
              labels={labels.list}
              onSearchChange={list.setSearch}
              onOwnerPrefixChange={list.setOwnerPrefix}
              onSortChange={list.setSort}
              // ビューは行数を持たない。
              showRowCount={kind === "table"}
              rowActions={listRowActions}
              // 選んでいる行をもう一度押すと詳細を取り直す（取消・失敗の後の読み直し）。
              onSelect={(name) =>
                name === selectedName ? void management.restartDetail(name) : selection.select(name)
              }
              onLoadMore={list.loadMore}
              onRetryLoadMore={list.loadMore}
              onRetry={() => void list.refresh()}
              onFetchSchema={
                list.firstPage?.catalog_version === 0 ? (origin) => void schemaSync.refreshFrom(origin) : undefined
              }
              detailLabel={labels.detailRegion}
              detail={(pager) => (
                <DbObjectDetailPanel
                  pager={pager}
                  actionResult={operationFailure}
                  idPrefix={pageId}
                  operationKey={selectedName}
                  headingId={`${kind}-detail-heading`}
                  detail={detail}
                  loading={detailRequest.loading || list.loading}
                  // 一覧の初回の読込では、スピナーは一覧の Skeleton の 1 つだけにする（#416）。
                  loadingActivityIcon={list.loading ? "none" : undefined}
                  ddlLoading={detailRequest.ddlLoading}
                  error={detailRequest.error}
                  ddlError={detailRequest.ddlError}
                  exporting={management.exporting}
                  countingRows={exactCount?.running}
                  tab={management.detailTab}
                  labels={labels.detail}
                  onTabChange={management.changeDetailTab}
                  onRetry={() => void management.restartDetail(selectedName)}
                  onRetryDdl={management.loadDdl}
                  onCancel={detailRequest.cancel}
                  onExport={(name) => void management.exportColumns(name)}
                  onExactCount={exactCount?.onSelect}
                  onDrop={drop.open}
                  extraTabs={extraTabs}
                />
              )}
            />
          </DbObjectManagementPanelShell>
        ) : (
          <DbObjectManagementPanelShell
            id={`${pageId}-panel-${activeView}`}
            role="region"
            idPrefix={pageId}
            ariaLabel={labels.taskRegion}
          >
            {activeView === "create" ? (
              <StatementRunnerCard
                policy={`${kind}_ddl`}
                title={labels.create.title}
                description={labels.create.description}
                placeholder={labels.create.placeholder}
                progress={({ hasSql }) => (
                  <DbObjectStepIndicator
                    steps={[labels.create.stepSql, labels.create.stepExecute]}
                    activeIndex={hasSql ? 1 : 0}
                    ariaLabel={labels.create.steps}
                    dataTestId={`${kind}-create-steps`}
                  />
                )}
                confirmationTitle={labels.create.executeTitle}
                executeOnly
                framed={false}
                footerProcessing={
                  <SchemaSyncNotice
                    sync={management.taskSchemaSync}
                    testId={`${kind}-create-schema-sync-notice`}
                    processingTestId={`${kind}-create-schema-refresh-processing`}
                    fallbackProgress={!schemaSync.ownsProgress}
                  />
                }
                onExecuted={management.reloadAfterMutation}
              />
            ) : (
              taskContent
            )}
          </DbObjectManagementPanelShell>
        )}
      </PageBody>

      {drop.targetName && (
        <DropDbObjectDialog
          objectName={drop.targetName}
          confirmation={drop.confirmation}
          loading={drop.running}
          failure={drop.failure}
          operation={labels.dropError}
          labels={labels.drop}
          onConfirmationChange={drop.changeConfirmation}
          onExecute={() => void drop.execute()}
          onClose={drop.close}
        />
      )}
    </>
  );
}
