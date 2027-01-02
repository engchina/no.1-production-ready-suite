import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

import { apiErrorMessage, matchesQuery, toast, useActionPending } from "@production-ready/ui";
import {
  useResetExecutionConsent,
  useWorkspaceActive,
  useWorkspaceRevalidation,
  useWorkspaceState,
  useWorkspaceUrlSelection,
} from "@production-ready/system-settings/sql-screens/components/WorkspaceState";
import { listLoadMoreErrorMessage } from "@production-ready/system-settings/sql-screens/lib/load-more-error";
import { useValuesChanged } from "@production-ready/system-settings/sql-screens/lib/render-sync";
import { API_TIMEOUT_MS, requestTimeoutSeconds } from "@production-ready/system-settings/sql-screens/lib/requestPolicy";

import { apiFetch, apiPost, isTimeoutError } from "@/lib/api";
import { t } from "@/lib/i18n";

import { downloadBlob, type DbAdminOperationFailure } from "./components/DbAdminShared";
import {
  compareDbObjectSortValues,
  dbObjectSortValue,
  formatDbObjectName,
  parseDbAdminObjectTarget,
  type DbObjectDetailTab,
  type DbObjectOwnerPrefix,
  type DbObjectSortState,
} from "./components/DbObjectManagementShared";
import { dbAdminObjectCountsFromPage } from "./dbAdminObjectCounts";
import { useDbAdminObjects } from "./incrementalQueries";
import type { DbAdminExecuteData } from "./types";
import { useDbObjectDetailRequest } from "./useDbObjectDetailRequest";
import { useMutationSchemaSync, type MutationSchemaSyncFields } from "./useMutationSchemaSync";

export type DbObjectKind = "table" | "view";

/** 一覧・作業（作成、テーブルだけ取込）の画面の切り替え。 */
export type DbObjectActiveView = "list" | "create" | "import";

export interface DbObjectManagementOptions {
  kind: DbObjectKind;
  /** 詳細（`/<名前>`）と列情報の Excel（`/<名前>/export.xlsx`）の path。 */
  collectionPath: string;
  dropPath: string;
  /** 一覧の読み込みの失敗の文のキー。 */
  listErrorKey: string;
  detailError: string;
  exportError: string;
  dropSuccess: (name: string) => string;
  /**
   * 進行中の操作の名前（無ければ ""）。出力・削除と、画面だけが持つ操作（取込・正確な件数・条件の抽出）は
   * 同じ 1 つの値を使うので、画面が持って渡す。
   */
  operation: string;
  setOperation: Dispatch<SetStateAction<string>>;
  /** 詳細を最初から読み直すとき（別の対象を開く・同じ行をもう一度押す・再試行）に、画面だけが持つ状態を戻す。 */
  onDetailRestart?: () => void;
}

/** 一覧の検索・所有者・並べ替え・件数・取り直し。 */
function useDbObjectList(kind: DbObjectKind, errorKey: string) {
  const [search, setSearch] = useWorkspaceState(`${kind}Search`, "");
  const [ownerPrefix, setOwnerPrefix] = useWorkspaceState<DbObjectOwnerPrefix>(`${kind}OwnerPrefix`, "");
  const [sort, setSort] = useWorkspaceState<DbObjectSortState>(`${kind}Sort`, { key: "name", direction: "asc" });
  // ヘッダーの「最新情報を取得」を押した取り直しの間だけ true（検索・絞り込み・他の操作の後の取り直しでは回さない。#819）。
  const manualRefresh = useActionPending();
  // 失敗の案内の「再試行」。案内を残したまま押したボタンだけを回し、進行は案内の中に出す（#2034）。
  const noticeRetry = useActionPending();
  // ページ先頭の案内は、一覧の読み込みの失敗だけ（「再試行」は一覧の取り直し。#2034）。
  const [message, setMessage] = useState("");
  // 検索語・所有者の接頭辞は SearchField が確定した値（入力が止まって 300ms・Enter・消去。IME の変換中は
  // 確定しない）なので、ここでは遅延させずにそのまま問い合わせに使う（#535）。
  const query = useDbAdminObjects(search, kind, "all", ownerPrefix, "name_comment");
  const loadedItems = useMemo(() => (query.data?.pages ?? []).flatMap((page) => page.items), [query.data]);
  const firstPage = query.data?.pages[0];
  // 絞り込む前の全件（「N 件（全 M 件）」の M。#1891）。絞り込みの無いときは上の問い合わせと同じ queryKey なので
  // キャッシュを共有し、追加の要求は出ない。
  const unfilteredQuery = useDbAdminObjects("", kind, "all", "", "name_comment");

  const items = useMemo(() => {
    const ownerPrefixKey = ownerPrefix.trim().toUpperCase();
    return loadedItems
      .filter((item) => {
        if (ownerPrefixKey && !item.owner.toUpperCase().startsWith(ownerPrefixKey)) return false;
        return matchesQuery(search, item.name, item.comment);
      })
      .sort((left, right) =>
        compareDbObjectSortValues(dbObjectSortValue(left, sort.key), dbObjectSortValue(right, sort.key), sort.direction)
      );
  }, [loadedItems, ownerPrefix, search, sort]);

  // 一覧を取り直し、失敗を message に出す（message は呼び出し側で空にしておく）。
  // state の更新は応答の callback の中だけで行う（effect からも呼ぶため）。
  // refetch は query の observer ごとに固定の関数なので、この関数も固定になる（終端の effect の発火の条件は変わらない）。
  const { refetch: refetchQuery } = query;
  const refetch = useCallback((announce = false) =>
    refetchQuery().then((result) => {
      if (result.error) {
        setMessage(result.error instanceof Error ? result.error.message : t(errorKey));
        return;
      }
      // 失敗の案内の「再試行」で取り直せたら、案内を消す（#2034）。
      setMessage("");
      if (announce) {
        toast.success(t("common.action.refreshed"));
      }
    }), [errorKey, refetchQuery]);

  const refresh = async (announce = false) => {
    setMessage("");
    await refetch(announce);
  };

  return {
    search,
    setSearch,
    ownerPrefix,
    setOwnerPrefix,
    sort,
    setSort,
    /** 絞り込みと並べ替えの後の行。 */
    items,
    /** 読み込んだ行（前後の対象・コメントを探す元）。 */
    loadedItems,
    firstPage,
    totalCount: dbAdminObjectCountsFromPage(firstPage, loadedItems).totalCount,
    unfilteredCount: unfilteredQuery.data
      ? dbAdminObjectCountsFromPage(
          unfilteredQuery.data.pages[0],
          unfilteredQuery.data.pages.flatMap((page) => page.items)
        ).totalCount
      : undefined,
    loading: query.isPending && !query.data,
    /** 一度も取得できていないときの取得中（「最新情報を取得」を押せない）。 */
    firstFetching: !query.data && query.isFetching,
    /** 表示中の一覧の取り直し（「さらに読み込む」を除く）。 */
    refetching: Boolean(query.data) && query.isFetching && !query.isFetchingNextPage,
    error:
      query.error && !query.data
        ? isTimeoutError(query.error)
          ? t("dataMgmt.objectList.timeout", { seconds: requestTimeoutSeconds(API_TIMEOUT_MS.interactiveList) })
          : apiErrorMessage(query.error, t(errorKey))
        : "",
    hasNextPage: Boolean(query.hasNextPage),
    loadingNextPage: query.isFetchingNextPage,
    loadMoreError:
      query.isFetchNextPageError && query.error ? listLoadMoreErrorMessage(query.error, errorKey) : "",
    loadMore: () => void query.fetchNextPage(),
    message,
    setMessage,
    manualRefresh,
    noticeRetry,
    refetch,
    refresh,
  };
}

/**
 * 「テーブルの管理」と「ビューの管理」の、一覧・詳細・タブ・再取得・列情報の出力・削除の状態と通信（#7782）。
 * 表示は `DbObjectManagementPage`。取込・正確な件数・条件の抽出は画面が持つ。
 */
export function useDbObjectManagement({
  kind,
  collectionPath,
  dropPath,
  listErrorKey,
  detailError,
  exportError,
  dropSuccess,
  operation,
  setOperation,
  onDetailRestart,
}: DbObjectManagementOptions) {
  useWorkspaceRevalidation();
  const list = useDbObjectList(kind, listErrorKey);
  const [activeView, setActiveView] = useWorkspaceState<DbObjectActiveView>("activeView", "list");
  const [detailTab, setDetailTab] = useWorkspaceState<DbObjectDetailTab>("detailTab", "columns");
  const [dropTargetName, setDropTargetName] = useState("");
  const [dropConfirmation, setDropConfirmation] = useState("");
  const [dropFailure, setDropFailure] = useState<DbAdminOperationFailure | null>(null);
  // 行・詳細の操作（列情報の出力・正確な件数の取得）の失敗。操作ごとの文で、起点（詳細の操作の行の直下・一覧の表の
  // 直上）に出す。ページ先頭の案内へ送らない（messaging.md §10.1。#6213）。
  const [operationError, setOperationError] = useState<{ error: unknown; summary: string } | null>(null);
  const closeDropDialog = () => {
    setDropTargetName("");
    setDropConfirmation("");
    setDropFailure(null);
  };
  useResetExecutionConsent(closeDropDialog, "");

  const detailRequest = useDbObjectDetailRequest({
    collectionPath,
    loadErrorMessage: detailError,
    timeoutErrorMessage: t("dbAdmin.detail.timeout", {
      seconds: requestTimeoutSeconds(API_TIMEOUT_MS.interactiveDetail),
    }),
  });
  const { detail, clear: clearDetail, load: loadDetail } = detailRequest;
  // 選んだ対象は URL の `?table=` / `?view=` が唯一の情報源（#2281）。先頭の行を自動で選ばない。
  // 全幅の一覧 → 全幅の詳細（#4645）なので、幅に関わらず 1 ペイン。
  const selection = useWorkspaceUrlSelection(kind, { singlePane: true });
  const selectedName = selection.selectedId ?? "";
  // 別の対象を開く・一覧へ戻ると、前の対象の操作の失敗を消す（結果は起点の対象の所にだけ残す）。
  if (useValuesChanged([selectedName]) && operationError) setOperationError(null);

  const restartDetail = async (name: string) => {
    onDetailRestart?.();
    setDetailTab("columns");
    await loadDetail(name);
  };

  // 選択（URL）が変わったら詳細を最初から読み直し、外れたら詳細を消す。画面が表に戻ったとき（keep-alive）は
  // 詳細だけを取り直す。restartDetail は毎レンダー作り直すので、最新のものを ref から呼ぶ。
  const restartDetailRef = useRef(restartDetail);
  useLayoutEffect(() => { restartDetailRef.current = restartDetail; });
  const workspaceActive = useWorkspaceActive();
  const lastSelectedRef = useRef("");
  useEffect(() => {
    if (!workspaceActive) return;
    const changed = lastSelectedRef.current !== selectedName;
    lastSelectedRef.current = selectedName;
    if (!selectedName) {
      clearDetail();
      return;
    }
    if (changed) void restartDetailRef.current(selectedName);
    else void loadDetail(selectedName);
  }, [workspaceActive, selectedName, clearDetail, loadDetail]);

  const loadDdl = () => {
    if (detail) void detailRequest.loadDdl(formatDbObjectName(detail));
  };

  // DDL は重い GET_DDL を伴うため列タブでは取得せず、DDL タブ初回表示時に後追いで取得する。
  const changeDetailTab = (nextTab: DbObjectDetailTab) => {
    setDetailTab(nextTab);
    if (nextTab === "ddl" && !detail?.ddl) loadDdl();
  };

  const returnToList = () => {
    setActiveView("list");
    setDetailTab("columns");
  };

  // 変更の後の DB 構造の同期。一覧の操作（削除）はページの先頭、作成・取込は結果の直下に案内と進行を
  // 1 か所だけ出す。案内の中の「DB 構造を再取得」の進行は、そのボタンの直下に出す（#2031）。
  const schemaSync = useMutationSchemaSync({ noticeOrigin: `${kind}-management-notice`, onDone: list.refetch });
  const taskSchemaSync = useMutationSchemaSync({
    noticeOrigin: `${kind}-management-task-notice`,
    onDone: list.refetch,
  });

  const reloadAfterMutation = (result: MutationSchemaSyncFields) => {
    if (activeView === "list") schemaSync.track(result, { scope: "page" });
    else taskSchemaSync.track(result);
    void list.refresh();
  };

  const exportColumns = async (name: string) => {
    const target = parseDbAdminObjectTarget(name);
    const params = new URLSearchParams();
    if (target.owner) params.set("owner", target.owner);
    const suffix = params.toString() ? `?${params.toString()}` : "";
    setOperation("export");
    list.setMessage("");
    setOperationError(null);
    try {
      const response = await apiFetch(`${collectionPath}/${encodeURIComponent(target.name)}/export.xlsx${suffix}`, {
        headers: {
          Accept: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        },
      });
      if (!response.ok) {
        throw new Error(exportError);
      }
      downloadBlob(`${target.qualifiedName.toLowerCase().replace(".", "_")}_columns.xlsx`, await response.blob());
      toast.success(t("common.action.downloaded"));
    } catch (err) {
      setOperationError({ error: err, summary: exportError });
    } finally {
      setOperation("");
    }
  };

  const openDropDialog = (name: string) => {
    setDropTargetName(name);
    setDropConfirmation("");
    setDropFailure(null);
  };

  const executeDrop = async () => {
    if (!dropTargetName) return;
    const target = parseDbAdminObjectTarget(dropTargetName);
    setOperation("drop");
    list.setMessage("");
    setDropFailure(null);
    try {
      const result = await apiPost<DbAdminExecuteData>(dropPath, {
        [`${kind}_name`]: target.name,
        owner: target.owner,
        confirmation: dropConfirmation,
        reason: `ui-${kind}-management-drop`,
      });
      if (result.executed) {
        closeDropDialog();
        toast.success(dropSuccess(dropTargetName));
        // 削除した対象を選んでいたら選択を外す（詳細の空の状態・1 ペインは一覧へ）。
        selection.removed(dropTargetName);
        reloadAfterMutation(result);
        return;
      }
      setDropFailure({ result });
    } catch (err) {
      setDropFailure({ error: err });
    } finally {
      setOperation("");
    }
  };

  return {
    kind,
    list,
    activeView,
    setActiveView,
    returnToList,
    selection,
    selectedName,
    detailRequest,
    detailTab,
    changeDetailTab,
    restartDetail,
    loadDdl,
    exporting: operation === "export",
    exportColumns,
    operationError,
    setOperationError,
    schemaSync,
    taskSchemaSync,
    reloadAfterMutation,
    drop: {
      targetName: dropTargetName,
      confirmation: dropConfirmation,
      failure: dropFailure,
      running: operation === "drop",
      open: openDropDialog,
      close: closeDropDialog,
      changeConfirmation: (value: string) => {
        setDropConfirmation(value);
        if (dropFailure) setDropFailure(null);
      },
      execute: executeDrop,
    },
  };
}

export type DbObjectManagement = ReturnType<typeof useDbObjectManagement>;
