"use client";

import {
  PageBody,
  PageHeader,
  Button,
  Card,
  DataTable,
  type DataTableColumn,
  type DataTableSort,
  type EntityAction,
  ClearActionButton,
  RowActionMenu,
  SearchField,
  TableSkeleton,
  TimedLoadingState,
  ClampedText,
  FilterChipGroup,
  isDataTableSort,
  isFilterActive,
  DEFAULT_PAGE_SIZE,
  INFORMATION_TABLE_ROW_CLASS,
  INFORMATION_TABLE_VISIBLE_ROWS,
  OffsetPagination,
  ListToolbar,
  dataLoadView,
} from "@production-ready/ui";
import { Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";

import { DataLoadFailure, DataLoadStaleNotice } from "@production-ready/system-settings/rag-screens/DataLoadStates";
import { EditorDraftNotice } from "@production-ready/system-settings/rag-screens/layout/EntityLayout";
import { readEditorDraft } from "@/components/layout/use-entity-editor-draft";
import { useAuth } from "@/components/security/AuthProvider";
import { EmptyState } from "@production-ready/system-settings/rag-screens/StateViews";
import { api, type KnowledgeBaseStatus, type KnowledgeBaseSummary } from "@/lib/api";
import { useEditorRoute } from "@/lib/editor-route";
import { formatDateTime, formatNumber } from "@production-ready/system-settings/rag-screens/lib/format";
import { t } from "@/lib/i18n";
import { isPageSize, listCountProps, listSortParams } from "@production-ready/system-settings/rag-screens/lib/list-paging";
import { listToolbarLabels, paginationLabels } from "@production-ready/system-settings/rag-screens/lib/pagination-labels";
import { CAPABILITY_PERMISSIONS } from "@/lib/permissions";
import { useKnowledgeBases, useListTotal } from "@/lib/queries";
import { APP_ROUTES } from "@/lib/routes";
import { useWorkspaceState } from "@production-ready/system-settings/rag-screens/lib/workspace-state";
import { isKnowledgeBaseDraft, KnowledgeBaseEditor } from "./KnowledgeBaseEditor";
import {
  KnowledgeBaseStatusPill,
  knowledgeBaseStatusLabel,
} from "./KnowledgeBaseStatusPill";
import { useKnowledgeBaseActions } from "./knowledge-base-actions";

interface KnowledgeBaseListView {
  filter: KnowledgeBaseStatus | "ALL";
  q: string;
  offset: number;
  /** 1 ページの件数（表示件数。#1891）。 */
  limit: number;
  /** 見出しで選んだ並べ替え（選んでいなければ無い。#7461）。 */
  sort?: DataTableSort;
}
/** 並べ替えられる列（API の `sort` の値）と、既定の並び（DEFAULT を先頭にした名前の順）。 */
const SORT_KEYS = ["name", "status", "document_count", "indexed_document_count", "updated_at"];
const DEFAULT_SORT: DataTableSort = { key: "name", direction: "asc" };
const INITIAL_VIEW: KnowledgeBaseListView = { filter: "ACTIVE", q: "", offset: 0, limit: DEFAULT_PAGE_SIZE };

function isKnowledgeBaseListView(value: unknown): value is KnowledgeBaseListView {
  const view = value as KnowledgeBaseListView;
  return (
    typeof view === "object" &&
    view !== null &&
    (FILTERS as unknown[]).includes(view.filter) &&
    typeof view.q === "string" &&
    Number.isInteger(view.offset) &&
    view.offset >= 0 &&
    isPageSize(view.limit)
  );
}
const FILTERS: (KnowledgeBaseStatus | "ALL")[] = ["ALL", "ACTIVE", "ARCHIVED"];

/** ナレッジベースの作成・アーカイブは `rag.knowledge_bases.manage` を持つ利用者だけ（#214）。 */
function useCanManageKnowledgeBases(): boolean {
  return useAuth().hasPermission(CAPABILITY_PERMISSIONS.knowledgeBasesManage);
}

/**
 * ナレッジベース（`/knowledge-bases`）。検索・回答プロファイルと同じ A 型（一覧 → 全画面エディタ。#555）。
 * `?id=` なし = 一覧 / `new` = 作成の画面。詳細（編集）は既存の URL `/knowledge-bases/:id` のまま
 * （`?id=<id>` で開かれたら詳細の URL へ置き換える）。
 */
export function KnowledgeBaseManagementClient() {
  const editor = useEditorRoute();
  const navigate = useNavigate();
  const { target } = editor;
  const canManage = useCanManageKnowledgeBases();
  const detailPath = (id: string) => `${APP_ROUTES.knowledgeBases}/${encodeURIComponent(id)}`;

  if (target.kind === "edit") return <Navigate to={detailPath(target.id)} replace />;
  // 作成は管理の権限がある利用者だけ（`?id=new` を直接開いても一覧を出す。検索・回答プロファイルと同じ）。
  if (target.kind === "new" && canManage) {
    return (
      <KnowledgeBaseEditor
        key="new"
        onBack={() => editor.backToList()}
        // 作成した対象の詳細へ履歴を積まずに移る（戻るで空の作成の画面へ戻さない）。
        onCreated={(id) => navigate(detailPath(id), { replace: true })}
      />
    );
  }
  return (
    <KnowledgeBaseList
      onOpen={(id) => navigate(detailPath(id))}
      onCreate={canManage ? editor.openNew : undefined}
    />
  );
}

/** ナレッジベースの一覧。絞り込み・検索・ページ・行の操作（アーカイブ）。名前のリンク・行のクリックで詳細へ。 */
function KnowledgeBaseList({
  onOpen,
  onCreate,
}: {
  onOpen: (id: string) => void;
  /** 作成できない利用者（ナレッジベース管理の権限なし）では undefined。 */
  onCreate?: () => void;
}) {
  // 絞り込み・検索・ページは、ページを行き来しても再読込しても残す（workspace-state.md）。
  const [view, setView] = useWorkspaceState("knowledgeBases.view", INITIAL_VIEW, isKnowledgeBaseListView);
  const { filter, q, offset, limit } = view;
  const sort = isDataTableSort(view.sort, SORT_KEYS) ? view.sort : DEFAULT_SORT;
  const setFilter = (next: KnowledgeBaseStatus | "ALL") => setView((current) => ({ ...current, filter: next }));
  const setQ = (next: string) => setView((current) => ({ ...current, q: next }));
  const setOffset = (next: number) => setView((current) => ({ ...current, offset: next }));

  const status = filter === "ALL" ? undefined : filter;
  const query = useKnowledgeBases({ status, q: q || undefined, limit, offset, ...listSortParams(sort, DEFAULT_SORT) });
  // 件数の「N 件（全 M 件）」の M（状態・検索語を外した全件）。絞り込み中だけ、統計を含まない件数専用 API で数える。
  const filtered = q !== "" || filter !== "ALL";
  const allTotal = useListTotal(
    "knowledge-bases",
    {},
    async () => api.countKnowledgeBases(),
    filtered
  );
  const page = query.data;
  const items = useMemo(() => page?.items ?? [], [page?.items]);
  // 読み取れていない間は 0 件と言わず、重ねて作らせない（#4217）。
  const load = dataLoadView(query, { isEmpty: page?.total === 0 });

  // 行の操作（アーカイブ）は詳細ページの ObjectActionBar と同じ定義を使う。
  const knowledgeBaseActions = useKnowledgeBaseActions();
  // 新規作成の下書きは作成の画面を閉じても同じタブに残る。一覧から再開できるようにする。
  const [newDraft] = useState(() => readEditorDraft("knowledgeBases.draft", "new", isKnowledgeBaseDraft));

  const resetView = (fn: () => void) => {
    fn();
    setOffset(0);
  };
  // 検索語は入力に合わせて適用する（SearchField の debounce・IME 対応。#535）。変わったときだけ先頭のページへ戻す。
  const applySearch = (next: string) => {
    if (next !== q) resetView(() => setQ(next));
  };

  return (
    <div>
      <PageHeader
        title={t("nav.knowledgeBases")}
        subtitle={t("knowledgeBases.subtitle")}
        actions={
          onCreate
            ? [
                {
                  id: "create",
                  kind: "primary",
                  label: t("knowledgeBases.actions.newKnowledgeBase"),
                  icon: Plus,
                  onClick: onCreate,
                  disabled: load.blockCreate,
                },
              ]
            : []
        }
      />
      <PageBody className="grid grid-cols-1 gap-5">
        {load.phase === "stale" ? (
          <DataLoadStaleNotice
            error={query.error}
            dataUpdatedAt={query.dataUpdatedAt}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
            testId="knowledge-bases-stale"
          />
        ) : null}

        {newDraft && onCreate ? (
          <EditorDraftNotice message={t("knowledgeBases.draftPending")} onOpen={onCreate} />
        ) : null}

        {/* 一覧のツールバー: 左に検索、その右に状態の絞り込み（page-archetypes.md「一覧のツールバー」。#600）。 */}
        <ListToolbar
          search={
            <SearchField
              id="knowledge-base-search"
              label={t("knowledgeBases.search.placeholder")}
              value={q}
              onSearch={applySearch}
              clearLabel={t("common.clearSearch")}
              resultCountLabel={
                page && load.phase !== "failed"
                  ? t("common.searchResultCount", { count: formatNumber(page.total) })
                  : ""
              }
              placeholder={t("knowledgeBases.search.placeholder")}
            />
          }
          filters={
            <FilterChipGroup
              label={t("knowledgeBases.filter.aria")}
              value={filter}
              options={FILTERS.map((item) => ({
                value: item,
                label: item === "ALL" ? t("knowledgeBases.filter.all") : knowledgeBaseStatusLabel(item),
              }))}
              onValueChange={(item) => resetView(() => setFilter(item))}
            />
          }
          activeFilterCount={isFilterActive(filter, "ALL") ? 1 : 0}
          searchActive={q !== ""}
          onClearFilters={() => resetView(() => setView((current) => ({ ...current, q: "", filter: "ALL" })))}
          labels={listToolbarLabels()}
          count={listCountProps({
            matchedTotal: load.phase === "failed" ? undefined : page?.total,
            filtered,
            allTotal: allTotal.data,
          })}
          testId="knowledge-base-list-toolbar"
        />

        {load.phase === "failed" ? (
          <DataLoadFailure
            error={query.error}
            fallback={t("knowledgeBases.error.load")}
            onRetry={() => void query.refetch()}
            testId="knowledge-bases-load-failure"
          />
        ) : query.isPending ? (
          <TimedLoadingState
            label={t("knowledgeBases.loading")}
            operationKey="knowledge-bases-load"
            testId="knowledge-bases-loading"
          >
            <TableSkeleton columns={6} />
          </TimedLoadingState>
        ) : (page?.total ?? 0) > 0 ? (
          <div className="grid gap-2">
            <DataTable<KnowledgeBaseSummary>
              columns={knowledgeBaseColumns({ actionsFor: knowledgeBaseActions })}
              sort={sort}
              onSortChange={(next) => setView((current) => ({ ...current, sort: next, offset: 0 }))}
              rows={items}
              // アーカイブなどで件数が減り、保存したページが範囲外になったら OffsetPagination が最後のページへ戻す。
              // 戻る間は「ナレッジベースがありません」を出さず、表の形の読み込み中にする。
              loading={items.length === 0}
              getRowKey={(knowledgeBase) => knowledgeBase.id}
              // 行の操作以外の領域のクリックで詳細を開く（page-archetypes.md §0-7。検索・回答プロファイルと同じ）。
              // キーボードでは先頭セルの名前のリンクで開く。アーカイブ済みも詳細は閲覧できる。
              onRowClick={(knowledgeBase) => onOpen(knowledgeBase.id)}
              rowProps={(knowledgeBase) => ({
                className: INFORMATION_TABLE_ROW_CLASS,
                "data-testid": `knowledge-base-row-${knowledgeBase.id}`,
              })}
              stickyHeader
              visibleRows={INFORMATION_TABLE_VISIBLE_ROWS}
              growToViewport
              scrollAriaLabel={t("knowledgeBases.scrollLabel")}
              scrollTestId="knowledge-bases-scroll-region"
              // 狭い画面は名前・状態・操作だけを列で出し、ほかは名前の下の補足に畳む（#6297）。
              tableClassName="w-full text-sm md:min-w-[54.29rem]"
              ariaLabel={t("knowledgeBases.list.aria")}
            />
            <OffsetPagination
              offset={offset}
              limit={limit}
              total={page?.total ?? 0}
              count={items.length}
              onPageChange={(_page, nextOffset) => setOffset(nextOffset)}
              onPageSizeChange={(nextLimit) => setView((current) => ({ ...current, limit: nextLimit, offset: 0 }))}
              labels={paginationLabels()}
              ariaLabel={t("knowledgeBases.paginationLabel")}
              testId="knowledge-bases-pagination"
            />
          </div>
        ) : (
          <Card>
            {q ? (
              <EmptyState
                title={t("knowledgeBases.search.noResultsTitle")}
                hint={t("knowledgeBases.search.noResultsHint")}
                action={
                  <ClearActionButton
                    label={t("common.clearSearch")}
                    onClick={() => applySearch("")}
                  />
                }
              />
            ) : (
              <EmptyState
                title={t("knowledgeBases.empty.title")}
                hint={
                  onCreate ? t("knowledgeBases.empty.hint") : t("knowledgeBases.empty.restrictedHint")
                }
                // 空の一覧から次の行動へ進めるよう、作成の入口を空の状態にも置く（ヘッダーの「新規作成」と同じ）。
                action={
                  onCreate ? (
                    <Button variant="secondary" icon={Plus} onClick={onCreate}>
                      {t("knowledgeBases.actions.createFirst")}
                    </Button>
                  ) : undefined
                }
              />
            )}
          </Card>
        )}
      </PageBody>
    </div>
  );
}

/** 一覧の列定義。名前列を行見出しにし、操作列は右寄せにする。 */
function knowledgeBaseColumns({
  actionsFor,
}: {
  actionsFor: (knowledgeBase: KnowledgeBaseSummary) => EntityAction[];
}): DataTableColumn<KnowledgeBaseSummary>[] {
  return [
    {
      key: "name",
      header: t("knowledgeBases.col.name"),
      sortable: true,
      rowHeader: true,
      className: "md:max-w-[18rem]",
      render: (knowledgeBase) => (
        <>
          <Link
            to={`${APP_ROUTES.knowledgeBases}/${knowledgeBase.id}`}
            className="block max-w-full font-medium text-accent-fg hover:underline"
          >
            {/* 名前は切らずに列の幅で折り返す（#6320）。 */}
            <span className="block [overflow-wrap:anywhere]">{knowledgeBase.name}</span>
          </Link>
          {/* 説明は 2 行で省略する。全文は名前のリンク先の詳細で読める（#6320）。 */}
          {knowledgeBase.description ? (
            <ClampedText text={knowledgeBase.description} className="mt-1 text-xs text-fg-muted" />
          ) : null}
        </>
      ),
    },
    {
      key: "status",
      header: t("knowledgeBases.col.status"),
      sortable: true,
      render: (knowledgeBase) => <KnowledgeBaseStatusPill status={knowledgeBase.status} />,
    },
    {
      key: "document_count",
      header: t("knowledgeBases.col.documents"),
      sortable: true,
      narrow: "summary",
      summaryLabel: true,
      align: "right",
      className: "tnum text-fg-muted",
      render: (knowledgeBase) => formatNumber(knowledgeBase.document_count),
    },
    {
      key: "indexed_document_count",
      header: t("knowledgeBases.col.indexed"),
      sortable: true,
      narrow: "summary",
      summaryLabel: true,
      align: "right",
      className: "tnum text-fg-muted",
      render: (knowledgeBase) => formatNumber(knowledgeBase.indexed_document_count),
    },
    {
      key: "updated_at",
      header: t("knowledgeBases.col.updated"),
      sortable: true,
      narrow: "summary",
      summaryLabel: true,
      className: "tnum text-fg-muted",
      render: (knowledgeBase) => formatDateTime(knowledgeBase.updated_at),
    },
    {
      key: "actions",
      header: t("knowledgeBases.col.actions"),
      align: "right",
      render: (knowledgeBase) => (
        <RowActionMenu
          actions={actionsFor(knowledgeBase)}
          ariaLabel={t("common.objectActions.aria", { name: knowledgeBase.name })}
          testId={`knowledge-base-row-actions-${knowledgeBase.id}`}
        />
      ),
    },
  ];
}
