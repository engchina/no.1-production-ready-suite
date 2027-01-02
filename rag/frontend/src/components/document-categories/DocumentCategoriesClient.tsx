import {
  Button,
  Card,
  CardContent,
  ClearActionButton,
  ColumnBrowser,
  FieldError,
  ListSkeleton,
  ListToolbar,
  PageBody,
  PageHeader,
  restoreMovedRowFocus,
  RowActionMenu,
  SearchField,
  TextField,
  TimedLoadingState,
  toast,
  type ColumnBrowserColumn,
  type ColumnBrowserItem,
  type EntityAction,
  normalizeForMatch,
} from "@production-ready/ui";
import { ArrowDown, ArrowUp, Pencil, Plus, Save, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";

import { useAuth } from "@/components/security/AuthProvider";
import { ApiErrorState, EmptyState } from "@production-ready/system-settings/rag-screens/StateViews";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { api, ApiError, type DocumentCategory } from "@/lib/api";
import { formatNumber } from "@production-ready/system-settings/rag-screens/lib/format";
import { t } from "@/lib/i18n";
import { listCountProps } from "@production-ready/system-settings/rag-screens/lib/list-paging";
import { listToolbarLabels } from "@production-ready/system-settings/rag-screens/lib/pagination-labels";
import { MENU_PERMISSIONS } from "@/lib/permissions";
import { useDocumentCategories, useDocumentCategoryMutation } from "@/lib/queries";

/** 段（1 = 大分類、2 = 中分類、3 = 小分類）の名前の i18n キー。 */
const LEVEL_KEYS = {
  1: "documentCategories.level.large",
  2: "documentCategories.level.middle",
  3: "documentCategories.level.small",
} as const;
const MAX_LEVEL = 3;
const NAME_MAX_LENGTH = 200;
/** 選んだ大分類・中分類を残す URL の query（共有・再読込で同じ位置を開く）。 */
const SELECTION_PARAMS = { 1: "large", 2: "middle" } as const;

/** 開いている入力（新しい分類の追加・名前の変更）。同時に 1 つだけ開く。 */
type Editing = { mode: "add"; parentId: string | null; level: number } | { mode: "rename"; node: DocumentCategory };

function levelLabel(level: number): string {
  return t(LEVEL_KEYS[level as keyof typeof LEVEL_KEYS] ?? LEVEL_KEYS[1]);
}

function failureMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}

/** 削除できない理由と、先にすること（下に分類がある・文書が使っている）。削除できるなら `undefined`。 */
function deleteBlockedReason(node: DocumentCategory): string | undefined {
  const children = node.children.length;
  const documents = node.document_count ?? 0;
  if (!children && !documents) return undefined;
  const params = {
    level: levelLabel(node.level + 1),
    children: formatNumber(children),
    count: formatNumber(documents),
  };
  if (!children) return t("documentCategories.delete.blocked.documents", params);
  return t(documents ? "documentCategories.delete.blocked.both" : "documentCategories.delete.blocked.children", params);
}

function findCategory(nodes: readonly DocumentCategory[], id: string): DocumentCategory | undefined {
  for (const node of nodes) {
    const found = node.id === id ? node : findCategory(node.children, id);
    if (found) return found;
  }
  return undefined;
}

function isMatch(node: DocumentCategory, keyword: string): boolean {
  return normalizeForMatch(node.name).includes(keyword);
}

/**
 * 検索語に一致する分類の数を返し、検索中に列へ出す分類を `shown`（ID → その分類と下の段で一致した数）に入れる。
 * 出すのは、名前が一致した分類・下の段に一致がある分類（たどる道）・一致した分類の下の段の全部（#7065）。
 * 空の検索語は全部に一致する（全件の数になる）。
 */
function collectMatches(
  nodes: readonly DocumentCategory[],
  keyword: string,
  shown: Map<string, number>,
  underMatch = false,
): number {
  let total = 0;
  for (const node of nodes) {
    const matched = isMatch(node, keyword);
    const count = (matched ? 1 : 0) + collectMatches(node.children, keyword, shown, underMatch || matched);
    if (count > 0 || underMatch) shown.set(node.id, count);
    total += count;
  }
  return total;
}

/**
 * 文書の分類の一覧（大分類 → 中分類 → 小分類。#2131）を、段ごとの 3 列のカラムブラウザで管理する（#2141）。
 * 大分類を選ぶと右の列にその下の中分類、中分類を選ぶと小分類を出す。各列は中で縦にスクロールし、ページ全体を
 * 伸ばさない（広い画面は画面の下端まで使う）。選んだ位置は URL（`?large=` / `?middle=`）に残す。上の検索欄は全段の
 * 名前を対象にし、3 列のまま列の中を絞り込む（#7065）。広い画面は一致した最初の位置まで自動で開き、1 列ずつの狭い
 * 画面は大分類の列からたどる。
 *
 * ここで作った分類を、文書の詳細と RAG 検索で選ぶ（どちらも必須ではない）。操作はその場で保存する（1 件ずつの
 * 操作で、まとめて保存するフォームではない）。名前を変えると、その分類を使っている文書の分類の値も変わる。下に
 * 分類がある・文書が使っている分類は「削除」を押せず、理由をメニューに出す（#7076）。開いた後に使われ始めた分類は
 * backend が 409 で止め、理由を通知に出す。
 */
export function DocumentCategoriesClient() {
  const query = useDocumentCategories({ alwaysFresh: true });
  const confirm = useConfirm();
  const canManage = useAuth().hasPermission(MENU_PERMISSIONS.documentCategories);
  const [searchParams, setSearchParams] = useSearchParams();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [search, setSearch] = useState("");
  // 1 列ずつ出す狭い画面で、出している列の段。null は開いている一番右の列。
  const [narrowLevel, setNarrowLevel] = useState<number | null>(null);
  // 検索を始める前に出していた段。検索中に列をたどったら忘れる（たどった先に留まる）。
  const [levelBeforeSearch, setLevelBeforeSearch] = useState<number | null>(null);
  // 追加した分類の行へフォーカスを移す。一覧の読み直しの後に描かれるので、行が出るまで待つ。
  const pendingFocus = useRef<string | null>(null);
  // 並べ替えた分類。並びが変わった後に、その行のメニューへフォーカスを戻す（#7838）。
  const movedId = useRef<string | null>(null);
  const create = useDocumentCategoryMutation(api.createDocumentCategory);
  const rename = useDocumentCategoryMutation(({ id, name }: { id: string; name: string }) =>
    api.renameDocumentCategory(id, name),
  );
  const move = useDocumentCategoryMutation(({ id, direction }: { id: string; direction: "up" | "down" }) =>
    api.moveDocumentCategory(id, direction),
  );
  const remove = useDocumentCategoryMutation(api.deleteDocumentCategory);
  const busy = create.isPending || rename.isPending || move.isPending || remove.isPending;

  const tree = useMemo(() => query.data ?? [], [query.data]);
  const keyword = normalizeForMatch(search.trim());
  const { shown, matchedTotal, allTotal } = useMemo(() => {
    const shown = new Map<string, number>();
    return {
      shown,
      matchedTotal: collectMatches(tree, keyword, shown),
      allTotal: collectMatches(tree, "", new Map()),
    };
  }, [tree, keyword]);

  // URL の選択は、今の一覧にある分類だけを使う（削除された・別の大分類の中分類は選んでいないものとして扱う）。
  // 検索中は、選んだ分類が絞り込みに残っていなければ、一致した最初の位置を開く。
  const visible = (nodes: readonly DocumentCategory[]) => nodes.filter((node) => shown.has(node.id));
  const larges = visible(tree);
  const large =
    larges.find((node) => node.id === searchParams.get(SELECTION_PARAMS[1])) ?? (keyword ? larges[0] : undefined) ?? null;
  const middles = large ? visible(large.children) : null;
  const middle =
    middles?.find((node) => node.id === searchParams.get(SELECTION_PARAMS[2])) ??
    (keyword && large && !isMatch(large, keyword) ? middles?.[0] : undefined) ??
    null;
  const smalls = middle ? visible(middle.children) : null;

  /** 大分類・中分類の選択を URL に残す（履歴を積まない）。`null` は外す。下の段の選択は外す。 */
  const select = (selection: { large: string | null; middle?: string | null }) =>
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        for (const [key, value] of [
          [SELECTION_PARAMS[1], selection.large],
          [SELECTION_PARAMS[2], selection.middle ?? null],
        ] as const) {
          if (value) next.set(key, value);
          else next.delete(key);
        }
        return next;
      },
      { replace: true },
    );

  const onSearch = (value: string) => {
    if (value.trim()) {
      if (!keyword) setLevelBeforeSearch(Math.min(narrowLevel ?? MAX_LEVEL, middle ? 3 : large ? 2 : 1));
      setNarrowLevel(1);
    } else if (keyword) {
      // 検索の前の選択が残っていれば、狭い画面の段も戻す（一致が無かったときは、選択も検索の前のまま）。
      const [urlLarge, urlMiddle] = [searchParams.get(SELECTION_PARAMS[1]), searchParams.get(SELECTION_PARAMS[2])];
      const kept = !large || (large.id === urlLarge && (!urlMiddle || middle?.id === urlMiddle));
      if (kept && levelBeforeSearch) setNarrowLevel(levelBeforeSearch);
      // 検索中に開いていた位置を残す。
      if (large) select({ large: large.id, middle: middle?.id });
    }
    setSearch(value);
  };

  useEffect(() => {
    if (!pendingFocus.current) return;
    const row = document.querySelector<HTMLButtonElement>(
      `[data-testid="document-category-${CSS.escape(pendingFocus.current)}"] [data-column-browser-row]`,
    );
    if (!row) return;
    row.focus();
    pendingFocus.current = null;
  });

  useEffect(() => {
    if (!movedId.current) return;
    const trigger = document.querySelector<HTMLButtonElement>(
      `[data-testid="document-category-actions-${CSS.escape(movedId.current)}-trigger"]`,
    );
    movedId.current = null;
    restoreMovedRowFocus({ current: trigger });
  }, [tree]);

  const onDelete = async (node: DocumentCategory) => {
    const confirmed = await confirm({
      title: t("documentCategories.delete.title", { name: node.name }),
      description: t("documentCategories.delete.description"),
      confirmLabel: t("common.delete"),
      tone: "danger",
    });
    if (!confirmed) return;
    remove.mutate(node.id, {
      onSuccess: () => {
        toast.success(t("documentCategories.delete.done", { name: node.name }));
        // 選んでいた分類を消したら、その段から下の選択を外す。
        if (node.id === large?.id) select({ large: null });
        else if (node.id === middle?.id) select({ large: large?.id ?? null });
      },
      onError: (error) => toast.error(failureMessage(error, t("documentCategories.error.delete"))),
    });
  };

  const onMove = (node: DocumentCategory, direction: "up" | "down") => {
    movedId.current = node.id;
    move.mutate(
      { id: node.id, direction },
      {
        onError: (error) => {
          movedId.current = null;
          toast.error(failureMessage(error, t("documentCategories.error.move")));
        },
      },
    );
  };

  const rowActions = (node: DocumentCategory, index: number, siblingCount: number): EntityAction[] => [
    {
      id: "rename",
      label: t("documentCategories.action.rename"),
      icon: Pencil,
      disabled: busy,
      onSelect: () => setEditing({ mode: "rename", node }),
    },
    // 検索中は間の行が隠れていて、どこへ動くか分からないので並べ替えを出さない。
    ...(keyword ? [] : moveActions(node, index, siblingCount)),
    {
      id: "delete",
      label: t("documentCategories.action.delete"),
      icon: Trash2,
      tone: "danger",
      disabled: busy,
      disabledReason: deleteBlockedReason(node),
      onSelect: () => void onDelete(node),
    },
  ];

  const moveActions = (node: DocumentCategory, index: number, siblingCount: number): EntityAction[] => [
    {
      id: "up",
      label: t("documentCategories.action.moveUp"),
      icon: ArrowUp,
      disabled: busy || index === 0,
      onSelect: () => onMove(node, "up"),
    },
    {
      id: "down",
      label: t("documentCategories.action.moveDown"),
      icon: ArrowDown,
      disabled: busy || index === siblingCount - 1,
      onSelect: () => onMove(node, "down"),
    },
  ];

  const nameForm = (current: Editing) => (
    <CategoryNameForm
      key={current.mode === "rename" ? `rename-${current.node.id}` : `add-${current.parentId ?? "root"}`}
      idSuffix={current.mode === "rename" ? current.node.id : (current.parentId ?? "root")}
      label={
        current.mode === "rename"
          ? t("documentCategories.field.rename", { level: levelLabel(current.node.level) })
          : t("documentCategories.field.add", { level: levelLabel(current.level) })
      }
      initialName={current.mode === "rename" ? current.node.name : ""}
      submitLabel={current.mode === "rename" ? t("documentCategories.action.saveName") : t("documentCategories.action.add")}
      pending={create.isPending || rename.isPending}
      onCancel={() => setEditing(null)}
      onSubmit={(name, setError) => {
        if (current.mode === "rename") {
          rename.mutate(
            { id: current.node.id, name },
            {
              onSuccess: (result) => {
                setEditing(null);
                toast.success(
                  result.updated_document_count > 0
                    ? t("documentCategories.rename.doneWithDocuments", { count: result.updated_document_count })
                    : t("documentCategories.rename.done"),
                );
              },
              onError: (error) => setError(failureMessage(error, t("documentCategories.error.save"))),
            },
          );
          return;
        }
        create.mutate(
          { parent_id: current.parentId, name },
          {
            onSuccess: (updated) => {
              setEditing(null);
              // 検索語に一致しない名前でも、追加した行が見えるようにする（狭い画面は追加した段を出したままにする）。
              onSearch("");
              showLevel(current.level);
              const siblings = current.parentId ? findCategory(updated, current.parentId)?.children : updated;
              const before = current.parentId ? findCategory(tree, current.parentId)?.children : tree;
              pendingFocus.current =
                siblings?.find((node) => !before?.some((item) => item.id === node.id))?.id ?? null;
              toast.success(t("documentCategories.add.done", { name }));
            },
            onError: (error) => setError(failureMessage(error, t("documentCategories.error.save"))),
          },
        );
      }}
    />
  );

  /** 1 つの段の列。`parent` は上の段で選んだ分類（大分類の列は `null`）、`nodes` はこの段の分類（検索中は出す分だけ）。 */
  const column = (
    level: number,
    parent: DocumentCategory | null,
    nodes: readonly DocumentCategory[] | null,
    selectedId: string | null,
    onSelect?: (id: string) => void,
  ): ColumnBrowserColumn => {
    const parentId = parent?.id ?? null;
    const adding = editing?.mode === "add" && editing.parentId === parentId && editing.level === level;
    const total = (parent?.children ?? tree).length;
    const items: ColumnBrowserItem[] = (nodes ?? []).map((node) => ({
      id: node.id,
      label: node.name,
      meta: (
        <>
          {keyword && shown.get(node.id) ? (
            <span className="font-medium text-fg">
              {t("documentCategories.meta.matches", { count: formatNumber(shown.get(node.id) ?? 0) })}
              {" · "}
            </span>
          ) : null}
          {node.level < MAX_LEVEL
            ? t("documentCategories.meta.withChildren", {
                level: levelLabel(node.level + 1),
                children: formatNumber(node.children.length),
                count: formatNumber(node.document_count ?? 0),
              })
            : t("documentCategories.documentCount", { count: formatNumber(node.document_count ?? 0) })}
        </>
      ),
      hasChildren: node.level < MAX_LEVEL,
      testId: `document-category-${node.id}`,
      actions: canManage ? (
        <RowActionMenu
          actions={rowActions(node, (nodes ?? []).indexOf(node), (nodes ?? []).length)}
          ariaLabel={t("documentCategories.actions.aria", { name: node.name })}
          testId={`document-category-actions-${node.id}`}
        />
      ) : undefined,
    }));
    return {
      id: `document-category-level-${level}`,
      testId: `document-category-column-${level}`,
      title: parent
        ? t("documentCategories.column.childrenOf", { parent: parent.name, level: levelLabel(level) })
        : levelLabel(level),
      count: !nodes
        ? undefined
        : nodes.length === total
          ? t("documentCategories.column.count", { count: formatNumber(total) })
          : t("documentCategories.column.filteredCount", { count: formatNumber(nodes.length), total: formatNumber(total) }),
      headerAction:
        canManage && nodes ? (
          <Button
            size="sm"
            variant="secondary"
            icon={Plus}
            disabled={busy || adding}
            onClick={() => setEditing({ mode: "add", parentId, level })}
          >
            {t("documentCategories.action.addChild", { level: levelLabel(level) })}
          </Button>
        ) : undefined,
      items,
      selectedId,
      onSelect,
      placeholder: nodes
        ? undefined
        : t("documentCategories.column.placeholder", { parent: levelLabel(level - 1), level: levelLabel(level) }),
      before: adding && editing ? <div className="border-b border-border p-action">{nameForm(editing)}</div> : undefined,
      empty: adding ? undefined : (
        <EmptyState
          title={t("documentCategories.column.empty", { level: levelLabel(level) })}
          hint={
            canManage
              ? t("documentCategories.column.emptyHint", {
                  action: t("documentCategories.action.addChild", { level: levelLabel(level) }),
                })
              : undefined
          }
        />
      ),
      renderItem: (item) =>
        editing?.mode === "rename" && editing.node.id === item.id ? <div className="p-text">{nameForm(editing)}</div> : undefined,
    };
  };

  const showLevel = (level: number) => {
    setLevelBeforeSearch(null);
    setNarrowLevel(level);
  };
  const columns = [
    column(1, null, larges, large?.id ?? null, (id) => {
      showLevel(2);
      select({ large: id });
    }),
    column(2, large, middles, middle?.id ?? null, (id) => {
      showLevel(3);
      select({ large: large?.id ?? null, middle: id });
    }),
    // 小分類は下の段が無いので選ばない。
    column(3, middle, smalls, null),
  ];

  return (
    <div>
      <PageHeader title={t("nav.documentCategories")} subtitle={t("documentCategories.subtitle")} />
      <PageBody>
        <Card>
          <CardContent>
            <p className="text-xs leading-relaxed text-fg-muted">{t("documentCategories.description")}</p>
            <ListToolbar
              search={
                <SearchField
                  id="document-category-search"
                  label={t("documentCategories.search.label")}
                  value={search}
                  onSearch={onSearch}
                  clearLabel={t("common.clearSearch")}
                  resultCountLabel={
                    keyword ? t("common.searchResultCount", { count: formatNumber(matchedTotal) }) : ""
                  }
                  placeholder={t("documentCategories.search.placeholder")}
                />
              }
              searchActive={keyword !== ""}
              labels={listToolbarLabels()}
              count={listCountProps({
                matchedTotal: query.data ? matchedTotal : undefined,
                filtered: keyword !== "",
                allTotal,
              })}
              testId="document-category-toolbar"
            />
            {query.isPending ? (
              <TimedLoadingState label={t("documentCategories.loading")} operationKey="document-categories">
                <ListSkeleton />
              </TimedLoadingState>
            ) : query.isError ? (
              <ApiErrorState
                error={query.error}
                fallback={t("documentCategories.error.load")}
                onRetry={() => void query.refetch()}
              />
            ) : keyword && matchedTotal === 0 ? (
              <EmptyState
                title={t("documentCategories.search.empty")}
                action={<ClearActionButton label={t("common.clearSearch")} onClick={() => onSearch("")} />}
              />
            ) : (
              <ColumnBrowser
                columns={columns}
                ariaLabel={t("documentCategories.browser.label")}
                activeColumnId={narrowLevel ? `document-category-level-${narrowLevel}` : undefined}
                backLabel={(index) => t("documentCategories.back", { level: levelLabel(index) })}
                onBack={(index) => {
                  showLevel(index);
                  // 検索中は選択を外しても最初の一致が開くので、出す列だけを戻す。
                  if (keyword) return;
                  if (index === 1) select({ large: null });
                  else select({ large: large?.id ?? null });
                }}
                growToViewport
                testId="document-category-browser"
              />
            )}
          </CardContent>
        </Card>
      </PageBody>
    </div>
  );
}

/** 分類の名前の入力（追加・名前の変更）。列の幅に収まるよう、欄の下に操作を置く。保存の失敗は欄の下に出す。 */
function CategoryNameForm({
  idSuffix,
  label,
  initialName,
  submitLabel,
  pending,
  onCancel,
  onSubmit,
}: {
  idSuffix: string;
  label: string;
  initialName: string;
  submitLabel: string;
  pending: boolean;
  onCancel: () => void;
  onSubmit: (name: string, setError: (message: string) => void) => void;
}) {
  const [name, setName] = useState(initialName);
  const [error, setError] = useState("");
  const errorId = `document-category-name-${idSuffix}-error`;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t("documentCategories.error.nameRequired"));
      return;
    }
    setError("");
    onSubmit(trimmed, setError);
  };
  return (
    <form
      onSubmit={submit}
      className="space-y-action"
      data-testid="document-category-form"
    >
      <TextField
        id={`document-category-name-${idSuffix}`}
        label={label}
        width="full"
        value={name}
        maxLength={NAME_MAX_LENGTH}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        autoFocus
        disabled={pending}
        onValueChange={(value) => {
          setName(value);
          if (error) setError("");
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") onCancel();
        }}
      />
      <FieldError id={errorId} message={error} />
      <div className="flex flex-wrap gap-action">
        <Button type="submit" icon={Save} loading={pending}>
          {submitLabel}
        </Button>
        <Button type="button" variant="secondary" icon={X} disabled={pending} onClick={onCancel}>
          {t("common.cancel")}
        </Button>
      </div>
    </form>
  );
}
