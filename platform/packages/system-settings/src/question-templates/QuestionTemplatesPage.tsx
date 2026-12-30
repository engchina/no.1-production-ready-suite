import { useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Download, FileSpreadsheet, FileText, Plus, RefreshCw, Trash2 } from "lucide-react";
import {
  ActionMenuButton,
  ApiErrorState,
  apiErrorMessage,
  DataTable,
  displayDateTimeFormat,
  EmptyState,
  FilterSelect,
  INFORMATION_TABLE_ROW_CLASS,
  INFORMATION_TABLE_VISIBLE_ROWS,
  isFilterActive,
  ListToolbar,
  isDataTableSort,
  OffsetPagination,
  PAGE_SIZE_OPTIONS,
  PageBody,
  PageHeader,
  RowActionMenu,
  RowTitleButton,
  SearchField,
  StatusBadge,
  TableSkeleton,
  TimedLoadingState,
  toast,
  useConfirm,
  type DataTableColumn,
  type DataTableSort,
  type EntityAction,
} from "@production-ready/ui";

import { saveCsv } from "../lists/csv";
import { usePersistedListPaging } from "../lists/listPaging";
import {
  SECURITY_NEW_ENTITY_ID,
  SecurityEditorFallback,
  useReturnFocusToRow,
  useSecurityEditorSelection,
} from "../users-roles/shared";
import { QUESTION_TEMPLATE_MESSAGES as m } from "./messages";
import { QuestionTemplateEditor } from "./QuestionTemplateEditor";
import {
  QUESTION_TEMPLATE_KIND_LABELS,
  QUESTION_TEMPLATE_PRODUCT_LABELS,
  QUESTION_TEMPLATE_PRODUCTS,
  QUESTION_TEMPLATE_QUERY_KEY,
  questionTemplateItemPath,
  questionTemplatePath,
  type QuestionTemplate,
  type QuestionTemplateFormat,
  type QuestionTemplateKind,
  type QuestionTemplatePageData,
  type QuestionTemplateProduct,
  type QuestionTemplatesApi,
} from "./types";

/** URL の `?template=` のうち、共通のテンプレートを引用した新規作成（`copy-<id>`）。 */
const COPY_PREFIX = "copy-";

interface FilterState {
  keyword: string;
  kind: QuestionTemplateKind | "all";
  product: QuestionTemplateProduct | "all";
}
const DEFAULT_FILTERS: FilterState = { keyword: "", kind: "all", product: "all" };

const dateTimeFormat = displayDateTimeFormat({
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

const productNames = (products: readonly QuestionTemplateProduct[]) =>
  products.map((product) => QUESTION_TEMPLATE_PRODUCT_LABELS[product]).join("、");

function options<T extends string>(labels: Record<T, string>, order: readonly T[]) {
  return [{ value: "all" as const, label: m.all }, ...order.map((value) => ({ value, label: labels[value] }))];
}

/** ファイル名に使えない文字を除いた、保存するファイルの名前。 */
export function questionTemplateFileName(name: string, format: QuestionTemplateFormat): string {
  return `${name.replace(/[\\/:*?"<>|\p{Cc}]/gu, "_")}.${format}`;
}

export interface QuestionTemplatesPageProps {
  api: QuestionTemplatesApi;
}

/**
 * 質問テンプレート（「AI 活用」の下。3 製品共通。#7273）。全幅の一覧 → 全幅のエディタ（A 型）。
 * 開いている対象は URL の `?template=`（`new` は新規作成、`copy-<id>` は引用して新規作成）が唯一の情報源。
 */
const SORT_KEYS = ["name", "kind", "updated_at"];
const DEFAULT_SORT: DataTableSort = { key: "name", direction: "asc" };

export function QuestionTemplatesPage({ api }: QuestionTemplatesPageProps) {
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const selection = useSecurityEditorSelection("template");
  const target = selection.selectedId;
  const [filters, setFilters] = useState<FilterState>(DEFAULT_FILTERS);
  const [lastOpenedId, setLastOpenedId] = useState<string | null>(null);
  // 作成した後も同じエディタに残る（読み直しで入力欄とフォーカスを失わない）。
  const [created, setCreated] = useState<{ id: string; editorKey: string } | null>(null);
  const paging = usePersistedListPaging("questionTemplates");
  const { page, pageSize, setPage, setPageSize } = paging;
  const sort = isDataTableSort(paging.sort, SORT_KEYS) ? paging.sort : DEFAULT_SORT;
  const offset = (page - 1) * pageSize;

  const apiFilters = {
    keyword: filters.keyword,
    kind: filters.kind === "all" ? undefined : filters.kind,
    product: filters.product === "all" ? undefined : filters.product,
  };
  const listPath = questionTemplatePath("", {
    ...apiFilters,
    ...(sort === DEFAULT_SORT ? {} : { sort: sort.key, order: sort.direction }),
    limit: pageSize,
    offset,
  });
  const list = useQuery({
    queryKey: [...QUESTION_TEMPLATE_QUERY_KEY, "list", listPath],
    queryFn: ({ signal }) => api.get<QuestionTemplatePageData>(listPath, { signal }),
    placeholderData: keepPreviousData,
  });

  const creating = target === SECURITY_NEW_ENTITY_ID;
  const copying = Boolean(target?.startsWith(COPY_PREFIX));
  const loadId = !target || creating ? null : copying ? target.slice(COPY_PREFIX.length) : target;
  const keptCreated = created && created.id === target ? created : null;
  // 作成したエディタを離れたら忘れる（同じ行を開き直すと、読み直した内容で編集する）。
  if (created && !keptCreated && target !== created.editorKey) setCreated(null);
  const detail = useQuery({
    queryKey: [...QUESTION_TEMPLATE_QUERY_KEY, "detail", loadId],
    queryFn: ({ signal }) => api.get<QuestionTemplate>(questionTemplateItemPath(loadId ?? ""), { signal }),
    enabled: loadId !== null && !keptCreated,
    staleTime: 0,
  });
  // 前に開いたときの古い版を編集させない（読み直してから出す）。
  const loaded = detail.isFetchedAfterMount ? detail.data : undefined;

  if (loadId && !copying && loadId !== lastOpenedId) setLastOpenedId(loadId);
  useReturnFocusToRow(!target, lastOpenedId);

  const refreshLists = () => queryClient.invalidateQueries({ queryKey: QUESTION_TEMPLATE_QUERY_KEY });

  const download = useMutation({
    mutationFn: ({ format, template }: { format: QuestionTemplateFormat; template?: QuestionTemplate }) =>
      api.download(
        template
          ? `${questionTemplateItemPath(template.template_id)}/export?format=${format}`
          : questionTemplatePath("/export", { ...apiFilters, format })
      ),
    onSuccess: (blob, { format, template }) => {
      saveCsv(blob, questionTemplateFileName(template?.name ?? m.title, format));
      toast.success(m.downloaded);
    },
    onError: (error) => toast.error(m.downloadFailed, { description: apiErrorMessage(error, m.retryLater) }),
  });

  const remove = useMutation({
    mutationFn: (template: QuestionTemplate) =>
      api.remove(questionTemplateItemPath(template.template_id), template.version),
    onSuccess: (_result, template) => {
      // 開いていた対象のエディタは閉じて一覧へ戻す。
      if (target === template.template_id) selection.replace(null);
      setLastOpenedId(null);
      toast.success(m.deleted);
    },
    onError: (error) => toast.error(m.deleteFailed, { description: apiErrorMessage(error, m.retryLater) }),
    onSettled: () => void refreshLists(),
  });

  async function confirmRemove(template: QuestionTemplate) {
    const ok = await confirm({
      title: m.deleteTitle,
      description: (template.kind === "shared" ? m.deleteShared : m.deletePersonal).replace("{name}", template.name),
      confirmLabel: m.delete,
      tone: "danger",
      dismissOnOverlay: false,
    });
    if (ok) remove.mutate(template);
  }

  /** 対象への操作（行のメニューとエディタの見出しで同じ定義）。 */
  const actionsFor = (template: QuestionTemplate): EntityAction[] => [
    {
      id: "copy",
      label: m.copy,
      icon: Copy,
      visible: template.kind === "shared",
      onSelect: () => selection.open(`${COPY_PREFIX}${template.template_id}`),
    },
    ...(["docx", "csv"] as const).map((format) => ({
      id: `download-${format}`,
      label: format === "docx" ? m.downloadDocx : m.downloadCsv,
      icon: format === "docx" ? FileText : FileSpreadsheet,
      menuOnly: true,
      disabled: download.isPending,
      onSelect: () => download.mutate({ format, template }),
    })),
    {
      id: "delete",
      label: m.delete,
      icon: Trash2,
      tone: "danger",
      visible: template.can_delete,
      disabled: remove.isPending,
      onSelect: () => confirmRemove(template),
    },
  ];

  if (target) {
    if (creating || keptCreated || loaded) {
      return (
        <QuestionTemplateEditor
          key={keptCreated?.editorKey ?? target}
          api={api}
          template={creating || copying ? null : (loaded ?? null)}
          source={copying ? loaded : undefined}
          canManageShared={Boolean(list.data?.can_manage_shared)}
          actionsFor={actionsFor}
          onBack={selection.close}
          onSaved={(saved, isNew) => {
            if (isNew) {
              setCreated({ id: saved.template_id, editorKey: target });
              selection.replace(saved.template_id);
            }
            void refreshLists();
          }}
        />
      );
    }
    const back = { label: m.back, onClick: selection.close, testId: "question-template-back" };
    const missing = (detail.error as { status?: number } | null)?.status === 404;
    return (
      <>
        <PageHeader wide title={m.title} back={back} />
        <PageBody wide>
          {detail.error && !missing ? (
            <ApiErrorState
              error={detail.error}
              fallback={m.loadFailed}
              retryLabel={m.retry}
              onRetry={() => void detail.refetch()}
            />
          ) : (
            <SecurityEditorFallback
              loading={!detail.error}
              loadingLabel={m.loading}
              title={m.notFound}
              hint={m.notFoundHint}
              onBack={selection.close}
              testId="question-template-not-found"
            />
          )}
        </PageBody>
      </>
    );
  }

  function change(next: Partial<FilterState>) {
    setFilters((current) => ({ ...current, ...next }));
    setPage(1);
  }

  async function refresh() {
    const result = await list.refetch();
    if (result.isSuccess) toast.success(m.refreshed);
  }

  const total = list.data?.total ?? 0;
  const activeFilterCount = [filters.kind, filters.product].filter((value) => isFilterActive(value, "all")).length;
  const narrowed = Boolean(filters.keyword) || activeFilterCount > 0;

  const columns: DataTableColumn<QuestionTemplate>[] = [
    {
      key: "name",
      header: m.name,
      sortable: true,
      rowHeader: true,
      className: "align-top md:min-w-56",
      render: (item) => (
        <RowTitleButton
          title={item.name}
          subtitle={item.description ? <span className="line-clamp-2 break-words">{item.description}</span> : undefined}
          href={selection.hrefFor(item.template_id)}
          data-security-row-id={item.template_id}
          onClick={(event) => {
            event.stopPropagation();
            selection.open(item.template_id);
          }}
        />
      ),
    },
    {
      key: "kind",
      header: m.kind,
      sortable: true,
      narrow: "summary",
      className: "align-top whitespace-nowrap",
      render: (item) => (
        <StatusBadge
          icon={false}
          variant={item.kind === "shared" ? "info" : "neutral"}
          label={QUESTION_TEMPLATE_KIND_LABELS[item.kind]}
        />
      ),
      renderSummary: (item) => QUESTION_TEMPLATE_KIND_LABELS[item.kind],
    },
    {
      key: "products",
      header: m.products,
      narrow: "summary",
      className: "align-top text-fg",
      render: (item) => productNames(item.products),
    },
    ...(list.data?.includes_others
      ? [
          {
            key: "owner",
            header: m.owner,
            narrow: "summary",
            className: "align-top break-words text-fg",
            render: (item) => item.owner_name || m.none,
            renderSummary: (item) => item.owner_name,
          } satisfies DataTableColumn<QuestionTemplate>,
        ]
      : []),
    {
      key: "updated_at",
      header: m.updatedAt,
      sortable: true,
      narrow: "summary",
      className: "align-top whitespace-nowrap text-xs tabular-nums text-fg-muted",
      render: (item) => (item.updated_at ? dateTimeFormat.format(item.updated_at) : m.none),
    },
    {
      key: "actions",
      header: <span className="sr-only">{m.actions}</span>,
      align: "right",
      headerClassName: "w-[3.5rem]",
      className: "align-top",
      render: (item) => (
        <RowActionMenu
          actions={actionsFor(item)}
          ariaLabel={`${m.actions}: ${item.name}`}
          testId={`question-template-actions-${item.template_id}`}
        />
      ),
    },
  ];

  return (
    <>
      <PageHeader
        wide
        title={m.title}
        subtitle={m.subtitle}
        actions={[
          {
            id: "create",
            kind: "primary",
            label: m.create,
            icon: Plus,
            onClick: () => selection.open(SECURITY_NEW_ENTITY_ID),
          },
          {
            id: "refresh",
            kind: "utility",
            label: m.refresh,
            icon: RefreshCw,
            loading: list.isRefetching,
            onClick: () => void refresh(),
          },
        ]}
      />
      <PageBody wide className="grid grid-cols-1 gap-3">
        <ListToolbar
          testId="question-templates-toolbar"
          search={
            <SearchField
              id="question-templates-search"
              label={m.search}
              placeholder={m.search}
              value={filters.keyword}
              maxLength={200}
              onSearch={(keyword) => change({ keyword })}
              clearLabel={m.clearSearch}
              resultCountLabel={m.count.replace("{count}", String(total))}
            />
          }
          searchActive={Boolean(filters.keyword)}
          filters={
            <>
              <FilterSelect<QuestionTemplateKind | "all">
                id="question-templates-kind"
                label={m.kind}
                value={filters.kind}
                options={options(QUESTION_TEMPLATE_KIND_LABELS, ["shared", "personal"])}
                onValueChange={(kind) => change({ kind })}
              />
              <FilterSelect<QuestionTemplateProduct | "all">
                id="question-templates-product"
                label={m.products}
                value={filters.product}
                options={options(QUESTION_TEMPLATE_PRODUCT_LABELS, QUESTION_TEMPLATE_PRODUCTS)}
                onValueChange={(product) => change({ product })}
              />
            </>
          }
          filtersLayout="sheet"
          activeFilterCount={activeFilterCount}
          onClearFilters={() => change(DEFAULT_FILTERS)}
          count={list.data ? { total } : undefined}
          actions={
            <ActionMenuButton
              label={m.downloadAll}
              icon={Download}
              size="md"
              loading={download.isPending}
              disabled={total === 0}
              testId="question-templates-download"
              actions={[
                {
                  id: "docx",
                  label: m.formatDocx,
                  icon: FileText,
                  onSelect: () => download.mutate({ format: "docx" }),
                },
                {
                  id: "csv",
                  label: m.formatCsv,
                  icon: FileSpreadsheet,
                  onSelect: () => download.mutate({ format: "csv" }),
                },
              ]}
            />
          }
        />
        {list.isLoading ? (
          <TimedLoadingState label={m.loading} testId="question-templates-loading">
            <TableSkeleton columns={5} />
          </TimedLoadingState>
        ) : list.error ? (
          <ApiErrorState
            error={list.error}
            fallback={m.loadFailed}
            retryLabel={m.retry}
            onRetry={() => void list.refetch()}
          />
        ) : (
          <>
            <DataTable
              columns={columns}
              sort={sort}
              onSortChange={paging.setSort}
              rows={list.data?.items ?? []}
              getRowKey={(item) => item.template_id}
              onRowClick={(item) => selection.open(item.template_id)}
              rowProps={() => ({ className: INFORMATION_TABLE_ROW_CLASS })}
              empty={
                <EmptyState title={narrowed ? m.noMatch : m.empty} hint={narrowed ? m.noMatchHint : m.emptyHint} />
              }
              stickyHeader
              visibleRows={INFORMATION_TABLE_VISIBLE_ROWS}
              growToViewport
              tableClassName="w-full"
              ariaLabel={m.list}
              scrollAriaLabel={m.list}
              testId="question-templates-table"
            />
            <OffsetPagination
              offset={offset}
              limit={pageSize}
              total={total}
              count={list.data?.items.length ?? 0}
              onPageChange={setPage}
              onPageSizeChange={setPageSize}
              pageSizeOptions={PAGE_SIZE_OPTIONS}
              ariaLabel={m.pagerLabel}
              testId="question-templates-pagination"
            />
          </>
        )}
      </PageBody>
    </>
  );
}
