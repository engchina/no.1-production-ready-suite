"use client";

import {
  MessageText,
  PageBody,
  PageHeader,
  Banner,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ServerPagedDataTable,
  type DataTableColumn,
  type DataTableSort,
  type EntityAction,
  FieldError,
  FormActionBar,
  FormStatus,
  ObjectActionBar,
  RowActionMenu,
  EDIT_CONFLICT_CODE,
  SaveErrorBanner,
  SearchableSelectField,
  SelectField,
  type SelectFieldOption,
  StatusBadge,
  TableSkeleton,
  FormSkeleton,
  TimedLoadingState,
  ToggleChip,
  Switch,
  FilterChipGroup,
  isDataTableSort,
  isFilterActive,
  DEFAULT_PAGE_SIZE,
  RowTitleButton,
  ClearActionButton,
  SearchField,
  TextField,
  TextareaField,
  ListToolbar,
  FormGrid,
  type FieldWidth,
  dataLoadView,
} from "@production-ready/ui";
import { Archive, Plus, RotateCcw, Save, Sparkles } from "lucide-react";
import { useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";

import { DataLoadFailure, DataLoadStaleNotice } from "@production-ready/system-settings/rag-screens/DataLoadStates";
import { ContactGuidanceFieldset } from "@/components/search-answer-profiles/ContactGuidanceFieldset";
import {
  ANSWER_INSTRUCTION_FIELD_ID,
  ANSWER_INSTRUCTION_MAX_CHARS,
  ExtraInstructionsFieldset,
  QUESTION_SUFFIX_FIELD_ID,
  QUESTION_SUFFIX_MAX_CHARS,
  extraInstructionLengthError,
} from "@/components/search-answer-profiles/ExtraInstructionsFieldset";
import { EmptyState } from "@production-ready/system-settings/rag-screens/StateViews";
import {
  KnowledgeBaseScopePicker,
  useKnowledgeBaseSelectionHealth,
} from "@/components/knowledge-bases/KnowledgeBaseScopePicker";
import {
  EditorDraftNotice,
  EditorTargetState,
} from "@production-ready/system-settings/rag-screens/layout/EntityLayout";
import {
  readEditorDraft,
  useEntityEditorDraft,
  useFreshEditorTarget,
} from "@/components/layout/use-entity-editor-draft";
import { useAuth } from "@/components/security/AuthProvider";
import { useConfirm } from "@/components/ui/confirm-dialog";
import {
  api,
  ApiError,
  DEFAULT_SEARCH_ANSWER_PROFILE_NAME,
  type SearchAnswerProfileConfig,
  type SearchAnswerProfileDetail,
  type SearchAnswerProfileStatus,
  type SearchAnswerProfileSummary,
  type KnowledgeBaseQueryConfig,
} from "@/lib/api";
import { useEditorRoute } from "@/lib/editor-route";
import type { KnowledgeBaseSelectionHealth } from "@/lib/knowledge-base-refs";
import { formatDateTime, formatNumber } from "@production-ready/system-settings/rag-screens/lib/format";
import { confirmPendingLeave } from "@/lib/leave-guard";
import { t } from "@/lib/i18n";
import { searchableSelectLabels } from "@production-ready/system-settings/rag-screens/lib/searchable-select-labels";
import { isPageSize, listCountProps, listSortParams } from "@production-ready/system-settings/rag-screens/lib/list-paging";
import { listToolbarLabels } from "@production-ready/system-settings/rag-screens/lib/pagination-labels";
import { CAPABILITY_PERMISSIONS } from "@/lib/permissions";
import {
  firstInvalidFieldId,
  focusFirstInvalidField,
  requiredTextError,
} from "@/lib/required-fields";
import {
  useArchiveSearchAnswerProfile,
  useSearchAnswerProfile,
  useSearchAnswerProfiles,
  useProfileAnswerModels,
  useListTotal,
  useCreateSearchAnswerProfile,
  useUpdateSearchAnswerProfile,
} from "@/lib/queries";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { useWorkspaceState } from "@production-ready/system-settings/rag-screens/lib/workspace-state";
import { SearchAnswerProfileKnowledgePanel } from "./SearchAnswerProfileKnowledgePanel";
import { LanguagePackOverridesFieldset } from "@/components/search-answer-profiles/LanguagePackOverridesFieldset";


/**
 * 一覧の絞り込み・検索・ページ。編集対象は URL の `?id=` が唯一の情報源なので、ここには持たない（#147）。
 * #132 の保存値に残る `editingId` は読み捨てる。
 */
interface SearchAnswerProfileListView {
  filter: SearchAnswerProfileStatus | "ALL";
  q: string;
  offset: number;
  /** 1 ページの件数（表示件数。#1891）。 */
  limit: number;
  /** 見出しで選んだ並べ替え（選んでいなければ無い。#7461）。 */
  sort?: DataTableSort;
}
/** 並べ替えられる列（API の `sort` の値）と、既定の並び（DEFAULT を先頭にした名前の順）。 */
const SORT_KEYS = ["name", "status", "knowledge_base_count", "updated_at"];
const DEFAULT_SORT: DataTableSort = { key: "name", direction: "asc" };
const INITIAL_VIEW: SearchAnswerProfileListView = { filter: "ACTIVE", q: "", offset: 0, limit: DEFAULT_PAGE_SIZE };

function isSearchAnswerProfileListView(value: unknown): value is SearchAnswerProfileListView {
  const view = value as SearchAnswerProfileListView;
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

interface SearchAnswerProfileDraft {
  name: string;
  description: string;
  config: SearchAnswerProfileConfig;
}

function isSearchAnswerProfileDraft(value: unknown): value is SearchAnswerProfileDraft {
  const draft = value as SearchAnswerProfileDraft;
  return (
    typeof draft === "object" &&
    draft !== null &&
    typeof draft.name === "string" &&
    typeof draft.description === "string" &&
    typeof draft.config === "object" &&
    draft.config !== null &&
    Array.isArray(draft.config.knowledge_base_ids) &&
    typeof draft.config.query === "object"
  );
}

/** KB の並び順は意味を持たないため、集合として比べる。 */
function draftSignature(draft: SearchAnswerProfileDraft) {
  return JSON.stringify({
    ...draft,
    name: draft.name.trim(),
    description: draft.description.trim(),
    config: {
      ...draft.config,
      knowledge_base_ids: [...draft.config.knowledge_base_ids].sort(),
    },
  });
}
const FILTERS: (SearchAnswerProfileStatus | "ALL")[] = ["ALL", "ACTIVE", "ARCHIVED"];
const SCOPE_ERROR_ID = "search-answer-profile-scope-error";
// API（SearchAnswerProfileCreateRequest / UpdateRequest）の上限。超えると 422 の英語の検証メッセージに
// なるため入力で止める。
const NAME_MAX_LENGTH = 256;
const DESCRIPTION_MAX_LENGTH = 2000;

function emptyQueryConfig(): KnowledgeBaseQueryConfig {
  return {};
}

/** 旧保存 JSON に無い項目は null(継承)で補う。 */
function normalizeSearchAnswerProfileConfig(config: SearchAnswerProfileConfig): SearchAnswerProfileConfig {
  const retained = { ...config };
  delete (retained as Record<string, unknown>).spec_then_contact;
  return {
    ...retained,
    clarification_policy: config.clarification_policy ?? "confirm",
    language_pack: config.language_pack ?? {},
    contact_override: config.contact_override ?? "",
    question_suffix: config.question_suffix ?? "",
    answer_instruction: config.answer_instruction ?? "",
  };
}

/** 回答前の確認の方針（#1839）。 */
const CLARIFICATION_POLICY_OPTIONS: SelectFieldOption<"confirm" | "assume">[] = [
  { value: "confirm", label: t("searchAnswerProfiles.clarification.policy.confirm") },
  { value: "assume", label: t("searchAnswerProfiles.clarification.policy.assume") },
];

function emptyConfig(): SearchAnswerProfileConfig {
  return {
    version: 1,
    knowledge_base_ids: [],
    query: emptyQueryConfig(),
    clarification_policy: "confirm",
    language_pack: {},
    contact_override: "",
    question_suffix: "",
    answer_instruction: "",
  };
}


/**
 * 検索・回答プロファイル(Search Answer Profile)管理。複数 KB を業務視点で束ね、回答の設定と安全チェックを上書きする。
 * A 型（一覧 → 全画面エディタ）。編集対象は URL の `?id=`（なし = 一覧 / `new` = 新規 / `<id>` = 編集）。
 */
export function SearchAnswerProfileManagementClient() {
  const editor = useEditorRoute();
  const { target } = editor;
  const canManage = useCanManageSearchAnswerProfiles();

  // 作成は検索・回答プロファイル管理の権限がある利用者だけ（`?id=new` を直接開いても一覧を出す。#214）。
  if (target.kind === "list" || (target.kind === "new" && !canManage)) {
    return (
      <SearchAnswerProfileList
        onOpen={(id) => editor.openItem(id)}
        itemHref={editor.itemHref}
        onCreate={canManage ? editor.openNew : undefined}
      />
    );
  }
  if (target.kind === "new") {
    return (
      <SearchAnswerProfileEditor
        key="new"
        onBack={() => editor.backToList()}
        onSaved={(id) => editor.openItem(id, { replace: true })}
        onArchived={() => editor.backToList({ replace: true })}
      />
    );
  }
  return (
    <SearchAnswerProfileEditRoute
      key={target.id}
      id={target.id}
      onBack={() => editor.backToList()}
      onArchived={() => editor.backToList({ replace: true })}
    />
  );
}

/**
 * 検索・回答プロファイル 1 件の操作。一覧の行（RowActionMenu）とエディタ（ObjectActionBar）で同じ定義を使う
 * （buttons.md §5.1）。編集は選択の導線なので、名前のボタンと行のクリックに置く。
 */
/** 検索・回答プロファイルの作成・アーカイブは `rag.search_answer_profiles.manage` を持つ利用者だけ（#214）。 */
function useCanManageSearchAnswerProfiles(): boolean {
  return useAuth().hasPermission(CAPABILITY_PERMISSIONS.searchAnswerProfilesManage);
}

function useSearchAnswerProfileActions(onArchived?: (id: string) => void) {
  const confirm = useConfirm();
  const archive = useArchiveSearchAnswerProfile();
  const canManage = useCanManageSearchAnswerProfiles();

  const handleArchive = async (view: SearchAnswerProfileSummary) => {
    const ok = await confirm({
      title: t("searchAnswerProfiles.confirm.archive.title"),
      description: t("searchAnswerProfiles.confirm.archive.description", { name: view.name }),
      confirmLabel: t("searchAnswerProfiles.actions.archive"),
      tone: "danger",
      dismissOnOverlay: false,
    });
    if (!ok) return;
    archive.mutate(view.id, {
      onSuccess: () => {
        toast.success(t("searchAnswerProfiles.toast.archived"));
        onArchived?.(view.id);
      },
      onError: (error) =>
        toast.error(error instanceof ApiError ? error.message : t("searchAnswerProfiles.error.archive")),
    });
  };

  return (target: SearchAnswerProfileSummary): EntityAction[] => {
    const isDefault = target.name === DEFAULT_SEARCH_ANSWER_PROFILE_NAME;
    return [
      {
        id: "archive",
        label: t("searchAnswerProfiles.actions.archive"),
        ariaLabel: isDefault ? t("searchAnswerProfiles.default.archiveDisabled") : undefined,
        icon: Archive,
        tone: "danger",
        visible: canManage && target.status !== "ARCHIVED",
        disabled: isDefault || archive.isPending,
        loading: archive.isPending && archive.variables === target.id,
        testId: `search-answer-profile-archive-${target.id}`,
        onSelect: () => handleArchive(target),
      },
    ];
  };
}

function SearchAnswerProfileList({
  onOpen,
  itemHref,
  onCreate,
}: {
  onOpen: (id: string) => void;
  /** 検索・回答プロファイルのエディタの URL（名前のリンク。新しいタブで開ける。#583）。 */
  itemHref: (id: string) => string;
  /** 作成できない利用者（検索・回答プロファイル管理の権限なし）では undefined。 */
  onCreate?: () => void;
}) {
  // 絞り込み・検索・ページは、ページを行き来しても再読込しても残す（workspace-state.md）。
  const [view, setView] = useWorkspaceState("searchAnswerProfiles.view", INITIAL_VIEW, isSearchAnswerProfileListView);
  const { filter, q, offset, limit } = view;
  const sort = isDataTableSort(view.sort, SORT_KEYS) ? view.sort : DEFAULT_SORT;
  const setFilter = (next: SearchAnswerProfileStatus | "ALL") =>
    setView((current) => ({ ...current, filter: next, offset: 0 }));
  const setQ = (next: string) => setView((current) => ({ ...current, q: next, offset: 0 }));
  const setOffset = (next: number) => setView((current) => ({ ...current, offset: next }));

  const status = filter === "ALL" ? undefined : filter;
  const query = useSearchAnswerProfiles({ status, q: q || undefined, limit, offset, ...listSortParams(sort, DEFAULT_SORT) });
  // 件数の「N 件（全 M 件）」の M（状態・検索語を外した全件）。絞り込み中だけ 1 件ぶんの取得で数える（#1891）。
  const filtered = q !== "" || filter !== "ALL";
  const allTotal = useListTotal(
    "search-answer-profiles",
    {},
    async () => (await api.listSearchAnswerProfiles({ limit: 1, offset: 0 })).total,
    filtered
  );
  const page = query.data;
  const items = useMemo(() => page?.items ?? [], [page?.items]);
  // 読み取れていない間は 0 件と言わず、重ねて作らせない（#4217）。
  const load = dataLoadView(query, { isEmpty: page?.total === 0 });
  const actionsFor = useSearchAnswerProfileActions();
  // 参照 KB がアーカイブ・削除されて検索対象から外れている検索・回答プロファイル（#302）。
  const hasKnowledgeBaseIssues = items.some(
    (item) => item.status !== "ARCHIVED" && knowledgeBaseIssueCount(item) > 0
  );
  // 新規作成の下書きはエディタを閉じても同じタブに残る。一覧から再開できるようにする。
  const [newDraft] = useState(() => readEditorDraft("searchAnswerProfiles.draft", "new", isSearchAnswerProfileDraft));

  return (
    <div>
      <PageHeader
        title={t("nav.searchAnswerProfiles")}
        subtitle={t("searchAnswerProfiles.subtitle")}
        actions={
          onCreate
            ? [
                {
                  id: "create",
                  kind: "primary",
                  label: t("searchAnswerProfiles.actions.newView"),
                  icon: Plus,
                  onClick: onCreate,
                  disabled: load.blockCreate,
                },
              ]
            : []
        }
      />
      <PageBody className="grid grid-cols-1">
        {load.phase === "stale" ? (
          <DataLoadStaleNotice
            error={query.error}
            dataUpdatedAt={query.dataUpdatedAt}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
            testId="search-answer-profiles-stale"
          />
        ) : null}

        {hasKnowledgeBaseIssues ? (
          <Banner
            severity="warning"
            title={t("searchAnswerProfiles.knowledgeBaseIssues.listTitle")}
          >
            <p>{t("searchAnswerProfiles.knowledgeBaseIssues.listHint")}</p>
          </Banner>
        ) : null}

        {newDraft && onCreate ? (
          <EditorDraftNotice message={t("searchAnswerProfiles.draftPending")} onOpen={onCreate} />
        ) : null}

        {/* 一覧のツールバー: 左に検索、その右に状態の絞り込み（page-archetypes.md「一覧のツールバー」。#600）。
            一覧の絞り込みは入力に合わせて適用する（検索ボタンを置かない。#535）。 */}
        <ListToolbar
          search={
            <SearchField
              id="search-answer-profile-search"
              label={t("searchAnswerProfiles.search.placeholder")}
              value={q}
              onSearch={(next) => {
                if (next !== q) setQ(next);
              }}
              clearLabel={t("common.clearSearch")}
              resultCountLabel={
                page && load.phase !== "failed"
                  ? t("common.searchResultCount", { count: formatNumber(page.total) })
                  : ""
              }
              placeholder={t("searchAnswerProfiles.search.placeholder")}
            />
          }
          filters={
            <FilterChipGroup
              label={t("searchAnswerProfiles.filter.aria")}
              value={filter}
              options={FILTERS.map((item) => ({
                value: item,
                label:
                  item === "ALL"
                    ? t("searchAnswerProfiles.filter.all")
                    : item === "ACTIVE"
                      ? t("searchAnswerProfiles.filter.active")
                      : t("searchAnswerProfiles.filter.archived"),
              }))}
              onValueChange={setFilter}
            />
          }
          activeFilterCount={isFilterActive(filter, "ALL") ? 1 : 0}
          searchActive={q !== ""}
          onClearFilters={() => setView((current) => ({ ...current, q: "", filter: "ALL", offset: 0 }))}
          labels={listToolbarLabels()}
          count={listCountProps({
            matchedTotal: load.phase === "failed" ? undefined : page?.total,
            filtered,
            allTotal: allTotal.data,
          })}
          testId="search-answer-profile-list-toolbar"
        />

        {load.phase === "failed" ? (
          <DataLoadFailure
            error={query.error}
            fallback={t("searchAnswerProfiles.error.title")}
            onRetry={() => void query.refetch()}
            testId="search-answer-profiles-load-failure"
          />
        ) : query.isPending ? (
          <TimedLoadingState
            label={t("searchAnswerProfiles.loading")}
            operationKey="search-answer-profiles-load"
            testId="search-answer-profiles-loading"
          >
            <TableSkeleton columns={5} />
          </TimedLoadingState>
        ) : (page?.total ?? 0) === 0 && !query.isFetching ? (
          <Card>
            {q ? (
              <EmptyState
                title={t("searchAnswerProfiles.search.noResultsTitle")}
                hint={t("searchAnswerProfiles.search.noResultsHint")}
                action={
                  <ClearActionButton
                    label={t("common.clearSearch")}
                    onClick={() => setQ("")}
                  />
                }
              />
            ) : (
              <EmptyState
                title={t("searchAnswerProfiles.empty.title")}
                hint={
                  onCreate
                    ? t("searchAnswerProfiles.empty.description")
                    : t("searchAnswerProfiles.empty.restrictedDescription")
                }
                // 空の一覧から次の行動へ進めるよう、作成の入口を空の状態にも置く（ヘッダーの「新規作成」と同じ。#555）。
                action={
                  onCreate ? (
                    <Button variant="secondary" icon={Plus} onClick={onCreate}>
                      {t("searchAnswerProfiles.actions.createFirst")}
                    </Button>
                  ) : undefined
                }
              />
            )}
          </Card>
        ) : (
          <ServerPagedDataTable<SearchAnswerProfileSummary>
            page={{ items, total: page?.total ?? 0, limit, offset }}
            onPageChange={(_page, nextOffset) => setOffset(nextOffset)}
            onPageSizeChange={(nextLimit) => setView((current) => ({ ...current, limit: nextLimit, offset: 0 }))}
            columns={searchAnswerProfileColumns({ onOpen, itemHref, actionsFor })}
            sort={sort}
            onSortChange={(next) => setView((current) => ({ ...current, sort: next, offset: 0 }))}
            getRowKey={(item) => item.id}
            // 行の操作以外の領域のクリックでエディタを開く（page-archetypes.md §0-7）。
            // アーカイブ済みは編集できないため開かない。
            onRowClick={(item) => {
              if (item.status !== "ARCHIVED") onOpen(item.id);
            }}
            rowProps={(item) => ({
              className: cn("align-top", item.status === "ARCHIVED" && "cursor-default"),
              "data-testid": `search-answer-profile-row-${item.id}`,
            })}
            growToViewport
            scrollAriaLabel={t("searchAnswerProfiles.list.scrollLabel")}
            scrollTestId="search-answer-profiles-scroll-region"
            // 狭い画面は名前・状態・操作だけを列で出し、ほかは名前の下の補足に畳む（#6297）。
            tableClassName="w-full text-sm md:min-w-[51.43rem]"
            ariaLabel={t("searchAnswerProfiles.list.aria")}
            paginationAriaLabel={t("searchAnswerProfiles.paginationLabel")}
            paginationTestId="search-answer-profiles-pagination"
          />
        )}
      </PageBody>
    </div>
  );
}

/** 一覧の列定義。名前列を行見出しにし、操作列は右寄せにする。 */
/** 参照するナレッジベースの数（アーカイブ・見つからないものがあれば警告のバッジを添える）。 */
function knowledgeBaseCount(view: SearchAnswerProfileSummary, testId?: string) {
  const archived = view.archived_knowledge_base_count ?? 0;
  const missing = view.missing_knowledge_base_count ?? 0;
  // アーカイブ済みの検索・回答プロファイルは検索に使われないため、参照 KB の警告は出さない。
  if (view.status === "ARCHIVED" || archived + missing === 0) {
    return formatNumber(view.knowledge_base_count);
  }
  return (
    <span className="inline-flex items-center justify-end gap-action" data-testid={testId}>
      <StatusBadge variant="warning" label={t("searchAnswerProfiles.knowledgeBaseIssues.badge")} />
      <span aria-hidden>{formatNumber(view.knowledge_base_count)}</span>
      <span className="sr-only">
        {t("searchAnswerProfiles.knowledgeBaseIssues.badgeAria", {
          total: view.knowledge_base_count,
          archived,
          missing,
        })}
      </span>
    </span>
  );
}

function searchAnswerProfileColumns({
  onOpen,
  itemHref,
  actionsFor,
}: {
  onOpen: (id: string) => void;
  itemHref: (id: string) => string;
  actionsFor: (view: SearchAnswerProfileSummary) => EntityAction[];
}): DataTableColumn<SearchAnswerProfileSummary>[] {
  return [
    {
      key: "name",
      header: t("searchAnswerProfiles.col.name"),
      sortable: true,
      rowHeader: true,
      className: "md:max-w-[22rem]",
      render: (view) =>
        view.status === "ARCHIVED" ? (
          <div className="space-y-text min-w-0">
            <p className="break-words font-medium text-fg-muted">{view.name}</p>
            {view.description ? (
              // アーカイブ済みは行を開けず、ほかで説明を読めないので省略せずに折り返す（#6320）。
              <p className="text-xs text-fg-muted [overflow-wrap:anywhere]">{view.description}</p>
            ) : null}
          </div>
        ) : (
          <RowTitleButton
            title={view.name}
            subtitle={view.description ?? undefined}
            aria-label={t("searchAnswerProfiles.actions.editNamed", { name: view.name })}
            href={itemHref(view.id)}
            onClick={() => onOpen(view.id)}
          />
        ),
    },
    {
      key: "status",
      header: t("searchAnswerProfiles.col.status"),
      sortable: true,
      render: (view) => (
        <StatusBadge
          variant={view.status === "ARCHIVED" ? "neutral" : "success"}
          label={t(`searchAnswerProfiles.status.${view.status}` as const)}
        />
      ),
    },
    {
      key: "knowledge_base_count",
      header: t("searchAnswerProfiles.col.knowledgeBases"),
      sortable: true,
      narrow: "summary",
      summaryLabel: true,
      align: "right",
      className: "tnum text-fg-muted",
      render: (view) => knowledgeBaseCount(view, `search-answer-profile-kb-issues-${view.id}`),
    },
    {
      key: "updated_at",
      header: t("searchAnswerProfiles.col.updated"),
      sortable: true,
      narrow: "summary",
      summaryLabel: true,
      className: "tnum whitespace-nowrap text-fg-muted",
      render: (view) => formatDateTime(view.updated_at),
    },
    {
      key: "actions",
      header: t("searchAnswerProfiles.col.actions"),
      align: "right",
      render: (view) => (
        <RowActionMenu
          actions={actionsFor(view)}
          ariaLabel={t("common.objectActions.aria", { name: view.name })}
          testId={`search-answer-profile-row-actions-${view.id}`}
        />
      ),
    },
  ];
}

/** `?id=<id>` の対象を読み込んでエディタを出す。見つからないときは一覧へ戻る導線を出す（別の対象へ置き換えない）。 */
function SearchAnswerProfileEditRoute({
  id,
  onBack,
  onArchived,
}: {
  id: string;
  onBack: () => void;
  onArchived: () => void;
}) {
  const detail = useSearchAnswerProfile(id);
  const initial = useFreshEditorTarget(detail);

  if (initial) {
    return (
      <SearchAnswerProfileEditor
        initial={initial}
        onReload={() => detail.refetch({ throwOnError: true })}
        onBack={onBack}
        onSaved={() => undefined}
        onArchived={onArchived}
      />
    );
  }

  return (
    <EditorTargetState
      id={id}
      listLabel={t("nav.searchAnswerProfiles")}
      error={detail.error}
      loadingLabel={t("searchAnswerProfiles.detail.loading")}
      loadingTestId="search-answer-profile-detail-loading"
      errorFallback={t("searchAnswerProfiles.error.title")}
      skeleton={<FormSkeleton fields={6} />}
      onBack={onBack}
      onRetry={() => void detail.refetch()}
    />
  );
}

/** 検索・回答プロファイルの全画面エディタ（新規 / 編集）。上部に 戻る / 保存、エディタの見出しに対象の操作を置く。 */
function SearchAnswerProfileEditor({
  initial,
  onReload,
  onBack,
  onSaved,
  onArchived,
}: {
  initial?: SearchAnswerProfileDetail;
  /** 詳細を読み直す（競合の後の「最新の内容を読み込む」。読めなければ reject する）。 */
  onReload?: () => Promise<unknown>;
  onBack: () => void;
  onSaved: (id: string) => void;
  onArchived: () => void;
}) {
  const mode: "create" | "edit" = initial ? "edit" : "create";
  const answerModels = useProfileAnswerModels();
  const registeredModels = Array.isArray(answerModels.data) ? answerModels.data : [];
  // モデルの候補を読み取れないまま、候補なしと見せない（欄の直下に失敗と再試行を出す。#4817）。
  const answerModelsFailed = answerModels.isError && answerModels.data === undefined;
  const create = useCreateSearchAnswerProfile();
  const update = useUpdateSearchAnswerProfile();
  const actionsFor = useSearchAnswerProfileActions(onArchived);
  const formRef = useRef<HTMLFormElement>(null);
  const pending = create.isPending || update.isPending;
  // 未保存の下書き（`?id=` の値ごと）と離脱の確認は、ナレッジベースのエディタと共有の部品で持つ（#555）。
  const editor = useEntityEditorDraft<SearchAnswerProfileDraft>({
    field: "searchAnswerProfiles.draft",
    scope: initial?.id ?? "new",
    initial: {
      name: initial?.name ?? "",
      description: initial?.description ?? "",
      config: initial?.config ? normalizeSearchAnswerProfileConfig(initial.config) : emptyConfig(),
    },
    version: initial?.etag,
    saving: pending,
    isDraft: isSearchAnswerProfileDraft,
    signature: draftSignature,
    leaveDescription: t("searchAnswerProfiles.leaveGuard.description"),
  });
  const { draft, setDraft, dirty } = editor;
  const { name, description, config } = draft;
  const setName = (value: string) => setDraft((current) => ({ ...current, name: value }));
  const setDescription = (value: string) =>
    setDraft((current) => ({ ...current, description: value }));
  const setConfig = (next: SearchAnswerProfileConfig | ((current: SearchAnswerProfileConfig) => SearchAnswerProfileConfig)) =>
    setDraft((current) => ({
      ...current,
      config: typeof next === "function" ? next(current.config) : next,
    }));
  const [touched, setTouched] = useState(false);
  // 説明はフォーカスが外れたとき・送信したときから検証結果を出す（messaging.md §3.2。#521）。
  const [descriptionTouched, setDescriptionTouched] = useState(false);

  // 左上の「一覧へ戻る」は、エディタのフォームだけでなくページのほかの未保存（知識の節・構築設定など）も
  // リンク・戻るボタンと同じく 1 回だけ確認する（#586 / #618）。
  const back = async () => {
    if (await confirmPendingLeave()) onBack();
  };

  const discard = () => {
    editor.discard();
    setTouched(false);
    setDescriptionTouched(false);
  };

  const isDefault = initial?.name === DEFAULT_SEARCH_ANSWER_PROFILE_NAME;
  const isArchived = initial?.status === "ARCHIVED";
  // 選択中（下書きを含む）の参照 KB のうち、アーカイブ済み・見つからないもの（#302）。
  // 範囲外の KB も名前で出せるよう、詳細が返す tenant 内の参照を併せて使う。
  const knowledgeBaseHealth = useKnowledgeBaseSelectionHealth(config.knowledge_base_ids, {
    known: initial?.knowledge_bases,
    knownMissingIds: initial?.missing_knowledge_base_ids,
  });

  // 保存の失敗は欄に結び付かないため、確定の行の直上の 1 か所だけに出す（messaging.md §3.3.1。#585）。
  const saveMutation = mode === "edit" ? update : create;
  const saveError = saveMutation.isError
    ? saveMutation.error instanceof ApiError
      ? saveMutation.error.message
      : t(mode === "edit" ? "searchAnswerProfiles.error.update" : "searchAnswerProfiles.error.create")
    : null;
  const editConflict = saveMutation.error instanceof ApiError && saveMutation.error.errorCode === EDIT_CONFLICT_CODE;
  const reloadLatest = async () => {
    await onReload?.();
    editor.acceptLatest();
    update.reset();
  };
  // アーカイブ済みは保存できないので、入力できないようにする（入力しても保存できない欄を出さない。#555）。
  const locked = pending || isArchived;
  const nameError = touched && !isDefault ? validateSearchAnswerProfileName(name) : null;
  // 説明は必須（#521）。説明が空の既存の検索・回答プロファイル（DEFAULT を含む）は、保存するときに入力を求める。
  const descriptionError = descriptionTouched ? validateSearchAnswerProfileDescription(description) : null;
  const scopeError =
    touched && config.knowledge_base_ids.length === 0
      ? t("searchAnswerProfiles.knowledgeBasesRequired")
      : null;

  // 追加の指示（#5848）。上限を超えた欄は入力のたびに欄の下で知らせる。保存で返った欄のエラー（使えない
  // 文字列など）は、その値を直すまで欄の下に出す。
  const questionSuffix = config.question_suffix ?? "";
  const answerInstruction = config.answer_instruction ?? "";
  const submittedConfig = mode === "edit" ? update.variables?.payload.config : create.variables?.config;
  const savedFieldError = (field: "question_suffix" | "answer_instruction") => {
    const error = saveMutation.error;
    if (!(error instanceof ApiError) || (submittedConfig?.[field] ?? "") !== (config[field] ?? "")) return null;
    return error.fieldErrors.find((item) => item.pointer.endsWith(`/${field}`))?.message ?? null;
  };
  const questionSuffixLengthError = extraInstructionLengthError(
    t("searchAnswerProfiles.extraInstructions.questionSuffix"),
    questionSuffix,
    QUESTION_SUFFIX_MAX_CHARS
  );
  const answerInstructionLengthError = extraInstructionLengthError(
    t("searchAnswerProfiles.extraInstructions.answerInstruction"),
    answerInstruction,
    ANSWER_INSTRUCTION_MAX_CHARS
  );

  const updateQuery = (patch: Partial<KnowledgeBaseQueryConfig>) =>
    setConfig((current) => ({ ...current, query: { ...current.query, ...patch } }));

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isArchived) return;
    setTouched(true);
    setDescriptionTouched(true);
    const fieldErrors = [
      ["search-answer-profile-name", validateSearchAnswerProfileName(name, isDefault)],
      ["search-answer-profile-description", validateSearchAnswerProfileDescription(description)],
      [QUESTION_SUFFIX_FIELD_ID, questionSuffixLengthError],
      [ANSWER_INSTRUCTION_FIELD_ID, answerInstructionLengthError],
    ] as const;
    if (firstInvalidFieldId(fieldErrors)) {
      focusFirstInvalidField(fieldErrors);
      return;
    }
    if (config.knowledge_base_ids.length === 0) return;
    if (mode === "edit" && initial) {
      update.mutate(
        {
          id: initial.id,
          version: editor.version,
          payload: {
            ...(!isDefault ? { name: name.trim() } : {}),
            description: description.trim(),
            config,
          },
        },
        {
          onSuccess: (detail) => {
            // 保存した値を基準にして dirty を判定し直す（下書きも消える）。
            editor.markSaved(draft, detail.etag);
            toast.success(t("searchAnswerProfiles.toast.updated"));
            onSaved(detail.id);
          },
        }
      );
      return;
    }
    create.mutate(
      { name: name.trim(), description: description.trim(), config },
      {
        onSuccess: (detail) => {
          editor.markSaved(draft);
          toast.success(t("searchAnswerProfiles.toast.created"));
          // 作成した対象のエディタへ履歴を積まずに移る（戻るで空の新規フォームへ戻さない）。
          onSaved(detail.id);
        },
      }
    );
  };

  const title = initial?.name ?? t("searchAnswerProfiles.create.title");

  return (
    <div>
      <PageHeader
        title={title}
        status={
          initial ? (
            <StatusBadge
              variant={initial.status === "ARCHIVED" ? "neutral" : "success"}
              label={t(`searchAnswerProfiles.status.${initial.status}` as const)}
            />
          ) : undefined
        }
        subtitle={initial ? initial.description || t("searchAnswerProfiles.subtitle") : t("searchAnswerProfiles.subtitle")}
        meta={
          initial ? (
            <span className="tnum flex flex-wrap gap-x-block gap-y-text" data-testid="search-answer-profile-meta">
              <span>
                {t("searchAnswerProfiles.meta.knowledgeBases", {
                  count: formatNumber(initial.knowledge_base_count),
                })}
              </span>
              <span>{t("editor.meta.updated", { date: formatDateTime(initial.updated_at) })}</span>
            </span>
          ) : undefined
        }
        // 一覧へ戻るは左上（#618）。確定（作成・保存と変更を破棄）はフォームの末尾の FormActionBar（#1786）。
        back={{
          label: t("common.backToList"),
          ariaLabel: t("editor.backToListOf", { list: t("nav.searchAnswerProfiles") }),
          onClick: () => void back(),
          testId: "editor-back",
        }}
      />
      <PageBody className="grid grid-cols-1">
        {isArchived ? (
          <Banner severity="warning">{t("searchAnswerProfiles.archivedReadonly")}</Banner>
        ) : (
          <KnowledgeBaseIssuesBanner
            health={knowledgeBaseHealth}
            selectedCount={config.knowledge_base_ids.length}
          />
        )}
        <Card>
          <CardHeader className="flex-row flex-wrap items-start justify-between gap-block">
            <CardTitle className="flex items-center gap-action">
              <Sparkles size={20} aria-hidden />
              {t("searchAnswerProfiles.form.title")}
            </CardTitle>
            {initial ? (
              <ObjectActionBar
                actions={actionsFor(initial)}
                ariaLabel={t("common.objectActions.aria", { name: initial.name })}
                moreLabel={t("common.objectActions.more")}
                testId="search-answer-profile-detail-actions"
              />
            ) : null}
          </CardHeader>
          <CardContent>
            <form ref={formRef} onSubmit={handleSubmit} className="space-y-block">
              {editor.restored ? (
                <FormStatus tone="info" message={t("editor.draftRestored")} />
              ) : null}
              {/* 名前は名前の幅（md）、説明は文章（全幅）。フォームの読みやすい最大幅（FormGrid）で止める（#1891）。 */}
              <FormGrid columns={1}>
                <TextField
                  id="search-answer-profile-name"
                  width="md"
                  label={t("searchAnswerProfiles.field.name")}
                  required={!isDefault && !isArchived}
                  value={name}
                  onValueChange={setName}
                  onBlur={() => setTouched(true)}
                  readOnly={isDefault || isArchived}
                  aria-readonly={isDefault || isArchived || undefined}
                  placeholder={isArchived ? undefined : t("searchAnswerProfiles.field.namePlaceholder")}
                  helper={isDefault ? t("searchAnswerProfiles.default.nameFixed") : undefined}
                  error={nameError || undefined}
                  maxLength={NAME_MAX_LENGTH}
                  inputClassName={isDefault || isArchived ? "cursor-default text-fg-muted" : undefined}
                />
                <TextareaField
                  id="search-answer-profile-description"
                  rows={3}
                  width="full"
                  label={t("searchAnswerProfiles.field.description")}
                  required={!isArchived}
                  value={description}
                  onValueChange={setDescription}
                  onBlur={() => setDescriptionTouched(true)}
                  readOnly={isArchived}
                  aria-readonly={isArchived || undefined}
                  placeholder={isArchived ? undefined : t("searchAnswerProfiles.field.descriptionPlaceholder")}
                  helper={t("searchAnswerProfiles.field.descriptionHelper")}
                  error={descriptionError || undefined}
                  maxLength={DESCRIPTION_MAX_LENGTH}
                  showCount={!isArchived}
                  textareaClassName={isArchived ? "cursor-default text-fg-muted" : undefined}
                />
              </FormGrid>

              <div className="space-y-text">
                <KnowledgeBaseScopePicker
                  knownKnowledgeBases={initial?.knowledge_bases}
                  knownMissingIds={initial?.missing_knowledge_base_ids}
                  selectedIds={config.knowledge_base_ids}
                  onChange={(ids) => setConfig((current) => ({ ...current, knowledge_base_ids: ids }))}
                  disabled={locked || isDefault}
                  // 対象の選択（ナレッジベース）は lg（#1891）。
                  width="lg"
                  label={t("searchAnswerProfiles.field.knowledgeBases")}
                  helper={isDefault ? t("searchAnswerProfiles.default.knowledgeBaseFixed") : null}
                  emptySelectionText={t("searchAnswerProfiles.knowledgeBasesRequired")}
                  required={!isDefault}
                  errorId={scopeError ? SCOPE_ERROR_ID : undefined}
                />
                <FieldError id={SCOPE_ERROR_ID} message={scopeError} />
              </div>

              <fieldset className="space-y-text">
                <legend className="text-sm font-semibold text-fg">
                  {t("searchAnswerProfiles.query.title")}
                </legend>
                <div data-fieldset-body className="space-y-block">
                  <p className="text-xs text-fg-muted">{t("searchAnswerProfiles.query.helper")}</p>
                  <div className="space-y-block">
                    {/* 「1 つの文書から採る根拠の上限」（query.max_anchors_per_document）は画面に出さない（#5443。
                        全体設定の既定は上限なし）。保存済みの値は config に残し、そのまま保存し直す。 */}
                    <QuerySelectRow
                      id="search-answer-profile-answer-model"
                      width="md"
                      searchable
                      label={t("searchAnswerProfiles.field.answerModel")}
                      helper={t("searchAnswerProfiles.field.answerModelHelper")}
                      failure={
                        answerModelsFailed ? (
                          <DataLoadFailure
                            error={answerModels.error}
                            fallback={t("searchAnswerProfiles.field.answerModelLoadError")}
                            onRetry={() => void answerModels.refetch()}
                            layout="field"
                            testId="search-answer-profile-answer-model-load-failed"
                          />
                        ) : null
                      }
                      value={config.answer_model_id ?? null}
                      options={[
                        ...registeredModels.map((model) => ({ value: model.model_id, label: model.display_name })),
                        ...(config.answer_model_id && !registeredModels.some((model) => model.model_id === config.answer_model_id)
                          ? [{ value: config.answer_model_id, label: t("searchAnswerProfiles.field.unavailableModel", { model: config.answer_model_id }) }]
                          : []),
                      ]}
                      defaultOnOverride={registeredModels[0]?.model_id ?? ""}
                      disabled={locked || (!config.answer_model_id && !registeredModels.length)}
                      onChange={(value) => setConfig((current) => ({ ...current, answer_model_id: value || null }))}
                    />
                    <div
                      className="flex items-start justify-between gap-block rounded-lg border border-border p-frame"
                      data-testid="search-answer-profile-guide-matching"
                    >
                      <div className="min-w-0 space-y-text">
                        <h3 className="text-sm font-medium text-fg">
                          {t("searchAnswerProfiles.field.guideEnabled")}
                        </h3>
                        <p id="search-answer-profile-guide-enabled-helper" className="text-xs leading-relaxed text-fg-muted">
                          <MessageText text={t("searchAnswerProfiles.field.guideEnabledHelper")} />
                        </p>
                      </div>
                      <Switch
                        aria-label={t("searchAnswerProfiles.field.guideEnabled")}
                        aria-describedby="search-answer-profile-guide-enabled-helper"
                        checked={config.query.support_guide_enabled === true}
                        disabled={locked}
                        onCheckedChange={(value) => updateQuery({ support_guide_enabled: value })}
                        className="shrink-0"
                      />
                    </div>
                    {/* Wiki の検索の経路（#4941）。KB で構築した案内をチャットで使うかの指定。 */}
                    <div
                      className="flex items-start justify-between gap-block rounded-lg border border-border p-frame"
                      data-testid="search-answer-profile-wiki-search"
                    >
                      <div className="min-w-0 space-y-text">
                        <h3 className="text-sm font-medium text-fg">{t("searchAnswerProfiles.field.wikiSearch")}</h3>
                        <p id="search-answer-profile-wiki-search-helper" className="text-xs leading-relaxed text-fg-muted">
                          <MessageText text={t("searchAnswerProfiles.field.wikiSearchHelper")} />
                        </p>
                      </div>
                      <Switch
                        aria-label={t("searchAnswerProfiles.field.wikiSearch")}
                        aria-describedby="search-answer-profile-wiki-search-helper"
                        checked={config.query.wiki_search_enabled === true}
                        disabled={locked}
                        onCheckedChange={(value) => updateQuery({ wiki_search_enabled: value })}
                        className="shrink-0"
                      />
                    </div>
                    <div
                      className="flex items-start justify-between gap-block rounded-lg border border-border p-frame"
                      data-testid="search-answer-profile-graph-search"
                    >
                      <div className="min-w-0 space-y-text">
                        <h3 className="text-sm font-medium text-fg">{t("searchAnswerProfiles.field.graphSearch")}</h3>
                        <p id="search-answer-profile-graph-search-helper" className="text-xs leading-relaxed text-fg-muted">
                          <MessageText text={t("searchAnswerProfiles.field.graphSearchHelper")} />
                        </p>
                      </div>
                      <Switch
                        aria-label={t("searchAnswerProfiles.field.graphSearch")}
                        aria-describedby="search-answer-profile-graph-search-helper"
                        checked={config.query.graph_search_enabled === true}
                        disabled={locked}
                        onCheckedChange={(value) => updateQuery({ graph_search_enabled: value })}
                        className="shrink-0"
                      />
                    </div>
                  </div>
                </div>
              </fieldset>
              {/* 追加の指示（#5848。すべての質問に足す文と、回答の書き方の指示に足す文）。 */}
              <ExtraInstructionsFieldset
                questionSuffix={questionSuffix}
                answerInstruction={answerInstruction}
                questionSuffixError={questionSuffixLengthError ?? savedFieldError("question_suffix")}
                answerInstructionError={answerInstructionLengthError ?? savedFieldError("answer_instruction")}
                disabled={locked}
                onChange={(patch) => setConfig((current) => ({ ...current, ...patch }))}
              />
              {/* 回答前の確認（#1839。3 製品で業務の単位に置く設定）。ルールごとの確認は下の「プロファイルの知識」。 */}
              <fieldset
                className="space-y-text"
                data-testid="search-answer-profile-clarification"
              >
                <legend className="text-sm font-semibold text-fg">
                  {t("searchAnswerProfiles.clarification.title")}
                </legend>
                <div data-fieldset-body className="space-y-block">
                  <p className="text-xs text-fg-muted">{t("searchAnswerProfiles.clarification.helper")}</p>
                  <div className="grid gap-block md:grid-cols-[minmax(10rem,14rem)_minmax(0,1fr)]">
                    <h3 className="text-sm font-medium text-fg">{t("searchAnswerProfiles.clarification.policy")}</h3>
                    <SelectField
                      id="search-answer-profile-clarification-policy"
                      label={t("searchAnswerProfiles.clarification.policy")}
                      value={config.clarification_policy ?? "confirm"}
                      options={CLARIFICATION_POLICY_OPTIONS}
                      helper={t("searchAnswerProfiles.clarification.policyHelper")}
                      disabled={locked}
                      onValueChange={(value) =>
                        setConfig((current) => ({ ...current, clarification_policy: value }))
                      }
                      width="md"
                      className="min-w-0 [&>label]:sr-only"
                    />
                  </div>
                </div>
              </fieldset>
              {/* 回答の末尾の窓口の案内（#2400。回答の注意書きの窓口を、このプロファイルの回答だけ上書きする）。 */}
              <ContactGuidanceFieldset
                contactOverride={config.contact_override ?? ""}
                disabled={locked}
                onChange={(patch) => setConfig((current) => ({ ...current, ...patch }))}
              />
              {/* 言語資源の上書き（#2181。検索・回答の項目だけ。全体の値に重ねる）。 */}
              <LanguagePackOverridesFieldset
                value={config.language_pack ?? {}}
                disabled={locked}
                onChange={(overrides) => setConfig((current) => ({ ...current, language_pack: overrides }))}
              />
              {/* 保存の失敗は確定の行の直上の 1 か所だけ（messaging.md §3.3.1。#585 / #1786）。 */}
              <SaveErrorBanner
                message={saveError}
                attemptKey={saveMutation.submittedAt}
                testId="search-answer-profile-save-error"
                onReloadLatest={editConflict && onReload ? reloadLatest : undefined}
              />
              {/* 確定はフォームの末尾の左（作成・保存 → 変更を破棄）。画面の下端に貼り付けず、内容と
                  一緒にスクロールする（#1786 / #2715）。下の「プロファイルの知識」は節ごとに保存する。 */}
              <FormActionBar
                ariaLabel={t("editor.actions.formLabel")}
                testId="search-answer-profile-form-actions"
                primaryActions={[
                  {
                    id: "save",
                    label: mode === "edit" ? t("searchAnswerProfiles.actions.save") : t("searchAnswerProfiles.actions.create"),
                    icon: mode === "edit" ? Save : Sparkles,
                    type: "submit",
                    loading: pending,
                    disabled: isArchived,
                  },
                ]}
                secondaryActions={
                  isArchived
                    ? []
                    : [
                        {
                          id: "discard",
                          label: t("editor.actions.discard"),
                          icon: RotateCcw,
                          disabled: !dirty || pending,
                          onClick: discard,
                        },
                      ]
                }
              />
            </form>
          </CardContent>
        </Card>
        {initial ? (
          <SearchAnswerProfileKnowledgePanel key={`knowledge-${initial.id}`} searchAnswerProfileId={initial.id} />
        ) : null}
      </PageBody>
    </div>
  );
}

/** 参照 KB のうち検索対象にならない件数（一覧の要約）。 */
function knowledgeBaseIssueCount(view: SearchAnswerProfileSummary): number {
  return (view.archived_knowledge_base_count ?? 0) + (view.missing_knowledge_base_count ?? 0);
}

// 警告に名前を並べる上限。超えた分は件数だけにする。
const ISSUE_NAMES_LIMIT = 5;

function issueNames(names: string[]): string {
  const shown = names.slice(0, ISSUE_NAMES_LIMIT).join("、");
  const rest = names.length - ISSUE_NAMES_LIMIT;
  return rest > 0 ? `${shown}${t("searchAnswerProfiles.knowledgeBaseIssues.more", { count: rest })}` : shown;
}

/**
 * 参照 KB にアーカイブ済み・見つからないものがあるときの警告（#302）。これらは検索されず、
 * すべてが該当すると検索・回答は 0 件になる。
 */
function KnowledgeBaseIssuesBanner({
  health,
  selectedCount,
}: {
  health: KnowledgeBaseSelectionHealth;
  selectedCount: number;
}) {
  const { archived, missing } = health;
  if (archived.length + missing.length === 0) return null;
  const allUnavailable = selectedCount > 0 && archived.length + missing.length >= selectedCount;
  return (
    <Banner
      severity="warning"
      title={t("searchAnswerProfiles.knowledgeBaseIssues.title")}
    >
      <div className="space-y-text" data-testid="search-answer-profile-kb-issues">
        {archived.length > 0 ? (
          <p className="break-words">
            {t("searchAnswerProfiles.knowledgeBaseIssues.archived", {
              count: archived.length,
              names: issueNames(archived.map((item) => item.name)),
            })}
          </p>
        ) : null}
        {missing.length > 0 ? (
          <p className="break-words">
            <MessageText text={t("searchAnswerProfiles.knowledgeBaseIssues.missing", {
              count: missing.length,
              names: issueNames(missing.map((item) => item.id)),
            })} />
          </p>
        ) : null}
        {allUnavailable ? (
          <p className="font-medium">{t("searchAnswerProfiles.knowledgeBaseIssues.allUnavailable")}</p>
        ) : null}
        <p><MessageText text={t("searchAnswerProfiles.knowledgeBaseIssues.hint")} /></p>
      </div>
    </Banner>
  );
}

/** 説明の検証（作成・編集で共通。#521）。空・空白だけは入力を求める。 */
function validateSearchAnswerProfileDescription(description: string) {
  return requiredTextError(description, t("searchAnswerProfiles.descriptionRequired"));
}

function validateSearchAnswerProfileName(name: string, allowDefault = false) {
  const cleaned = name.trim();
  if (!cleaned) return t("searchAnswerProfiles.nameRequired");
  if (!allowDefault && cleaned.toUpperCase() === DEFAULT_SEARCH_ANSWER_PROFILE_NAME) {
    return t("searchAnswerProfiles.nameReserved");
  }
  return null;
}

/** 継承/上書きトグル + 上書き時のみ表示する選択欄(段階的開示)。 */
function QuerySelectRow<T extends string>({
  id,
  label,
  value,
  options,
  width,
  defaultOnOverride,
  helper,
  failure,
  disabled = false,
  searchable = false,
  onChange,
}: {
  id: string;
  label: string;
  /** 選択肢がデータから来る（登録モデルなど）とき、検索して選ぶ選択にする（#5266）。固定の段階・方式は渡さない。 */
  searchable?: boolean;
  /** 項目の説明（継承・上書きのどちらでも出す）。 */
  helper?: string;
  /** 候補の読み取りの失敗（共有の `DataLoadFailure` の `layout="field"`。欄の直下に出す。#4817）。 */
  failure?: ReactNode;
  value: T | null;
  options: readonly SelectFieldOption<T>[];
  /** 選択欄の幅（値の種類。#1891）。 */
  width: FieldWidth;
  defaultOnOverride: T;
  disabled?: boolean;
  onChange: (value: T | null) => void;
}) {
  const overriding = value !== null;
  return (
    <div className="grid gap-block md:grid-cols-[minmax(10rem,14rem)_minmax(0,1fr)]">
      <h3 className="text-sm font-medium text-fg">{label}</h3>
      <div className="min-w-0 space-y-action">
        <div className="flex flex-wrap gap-action" role="group" aria-label={label}>
          <ToggleChip selected={!overriding} disabled={disabled} onClick={() => onChange(null)}>
            {t("searchAnswerProfiles.inherit")}
          </ToggleChip>
          <ToggleChip
            selected={overriding}
            disabled={disabled}
            onClick={() => {
              if (!overriding) onChange(defaultOnOverride);
            }}
          >
            {t("searchAnswerProfiles.override")}
          </ToggleChip>
        </div>
        {helper ? <p className="text-xs text-fg-muted"><MessageText text={helper} /></p> : null}
        {overriding && searchable ? (
          <SearchableSelectField
            labels={searchableSelectLabels()}
            id={id}
            label={label}
            value={value ?? ""}
            options={options}
            // 選択肢は `options` の値だけなので、受け取った値は T のどれか。
            onValueChange={(next) => onChange(next as T)}
            disabled={disabled}
            width={width}
            className="[&>label]:sr-only"
          />
        ) : overriding ? (
          <SelectField
            id={id}
            label={label}
            value={value}
            options={options}
            onValueChange={(next) => onChange(next)}
            // 継承 / 上書きの切り替えと同じく、保存中・アーカイブ済みは値も変えられないようにする
            // （読み取り専用の画面で未保存の変更を作らない）。
            disabled={disabled}
            width={width}
            className="[&>label]:sr-only"
          />
        ) : null}
        {failure}
      </div>
    </div>
  );
}
