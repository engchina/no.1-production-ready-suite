import { WarningsBanner, warningsBannerItem } from "@/components/WarningsBanner";
import { useWorkspaceState, useWorkspaceRevalidation, useWorkspaceActivation } from "@production-ready/system-settings/sql-screens/components/WorkspaceState";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Database,
  Code2,
  FileText,
  RefreshCw,
  Table2,
  Wand2,
} from "lucide-react";

import {
  MessageText,
  apiErrorMessage,
  compareNames,
  ApiErrorDetailList,
  Button,
  CombinedBanner,
  type CombinedBannerItem,
  EmptyState,
  toast,
  StatusBadge,
  PageHeader,
  PageBody,
  ContentActionBar,
  ListPicker,
  type ListPickerItem,
  TextareaField,
  FormGrid,
  DataTable,
  type DataTableColumn,
  SelectField,
  FilterSelect,
  FormStatus,
  isFilterActive,
  useActionPending,
  matchesQuery,
  INFORMATION_TABLE_FIXED_VISIBLE_ROWS,
  INFORMATION_TABLE_VISIBLE_ROWS,
} from "@production-ready/ui";

import { OperationErrorBanner, RetryPageNotice } from "@production-ready/system-settings/sql-screens/components/page-notice";
import { apiPost, apiPut, isTimeoutError } from "@/lib/api";
import { formatDateTime } from "@production-ready/system-settings/sql-screens/lib/format";
import { useValuesChanged } from "@production-ready/system-settings/sql-screens/lib/render-sync";
import { t } from "@/lib/i18n";
import { listLoadMoreErrorMessage } from "@production-ready/system-settings/sql-screens/lib/load-more-error";
import { API_TIMEOUT_MS, requestTimeoutSeconds } from "@production-ready/system-settings/sql-screens/lib/requestPolicy";
import {
  DbManagementLoadingSkeleton,
  DbManagementSelectField,
  DbObjectManagementPanelShell,
  DbObjectManagementTabs,
  DbObjectSelectorToolbar,
  DbObjectPanelHeader,
  DbObjectStepIndicator,
  type DbObjectTab,
  dbObjectListCount,
  formatDbObjectName,
  parseDbAdminObjectTarget,
} from "../components/DbObjectManagementShared";
import { DbObjectName } from "@production-ready/system-settings/sql-screens/components/DbObjectName";
import { StatementRunnerCard } from "../components/DbAdminShared";
import { buildMetadataInputTexts, samplingRows, type SamplingRow } from "../metadataSql";
import { useDbAdminObjects } from "../incrementalQueries";
import { dbAdminObjectCountsFromPage } from "../dbAdminObjectCounts";
import { useSchemaRefreshCoordinator } from "@production-ready/system-settings/sql-screens/SchemaRefreshCoordinator";
import {
  SchemaRefreshHeaderStatus,
  SchemaRefreshProcessing,
  SchemaSyncNotice,
} from "../components/SchemaRefreshFeedback";
import { useMutationSchemaSync, type MutationSchemaSync } from "../useMutationSchemaSync";

const METADATA_TARGET_LIMIT = 100;
import type {
  AnnotationOverwrite,
  ColumnSamplingOverride,
  DbAdminExecuteData,
  DbAdminObjectSummary,
  DbAdminStatementPolicy,
  DomainInventoryData,
  DomainOperation,
  MetadataInputObject,
  MetadataInputsData,
  MetadataInputsPayload,
  MetadataSqlGenerateData,
  MetadataSqlGeneratePayload,
  MetadataSqlTarget,
  SchemaSamplingRulePayload,
} from "../types";

/** ヘッダーの「DB 構造を再取得」の起点（SchemaRefreshCoordinator の start(origin)。#821）。 */
const METADATA_SCHEMA_REFRESH_HEADER = "metadata-sql-header";
/** SQL の実行の結果の直下の案内の「DB 構造を再取得」の起点（#2031）。 */
const METADATA_SCHEMA_REFRESH_NOTICE = "metadata-sql-notice";

type MetadataMode = "comment" | "annotation" | "domain";
type MetadataPanel = "targets" | "input" | "execute";
type TargetFilter = "all" | "table" | "view";
interface MetadataTargetItem extends MetadataSqlTarget {
  key: string;
  qualifiedName: string;
  owner: string;
  row_count?: number | null;
  comment: string;
}

const MODE_CONFIG = {
  comment: {
    pageId: "comment-management",
    policy: "comment_sql",
    generatePath: "/api/nl2sql/comments/generate-sql",
    titleKey: "nav.commentManagement",
    subtitleKey: "metadataSql.comment.subtitle",
    runnerKey: "metadataSql.comment.runner",
    placeholderKey: "metadataSql.comment.placeholder",
  },
  annotation: {
    pageId: "annotation-management",
    policy: "annotation_sql",
    generatePath: "/api/nl2sql/annotations/generate-sql",
    titleKey: "nav.annotationManagement",
    subtitleKey: "metadataSql.annotation.subtitle",
    runnerKey: "metadataSql.annotation.runner",
    placeholderKey: "metadataSql.annotation.placeholder",
  },
  domain: {
    pageId: "domain-management",
    policy: "domain_sql",
    generatePath: "/api/nl2sql/domains/generate-sql",
    titleKey: "nav.domainManagement",
    subtitleKey: "metadataSql.domain.subtitle",
    runnerKey: "metadataSql.domain.runner",
    placeholderKey: "metadataSql.domain.placeholder",
  },
} as const satisfies Record<
  MetadataMode,
  {
    pageId: string;
    policy: DbAdminStatementPolicy;
    generatePath: string;
    titleKey: Parameters<typeof t>[0];
    subtitleKey: Parameters<typeof t>[0];
    runnerKey: Parameters<typeof t>[0];
    placeholderKey: Parameters<typeof t>[0];
  }
>;

export function CommentManagementPage() {
  return <MetadataSqlManagementPage mode="comment" />;
}

export function AnnotationManagementPage() {
  return <MetadataSqlManagementPage mode="annotation" />;
}

export function DomainManagementPage() {
  return <MetadataSqlManagementPage mode="domain" />;
}

function objectListErrorMessage(error: unknown, fallbackKey: Parameters<typeof t>[0]) {
  if (isTimeoutError(error)) {
    return t("dataMgmt.objectList.timeout", {
      seconds: requestTimeoutSeconds(API_TIMEOUT_MS.interactiveList),
    });
  }
  return apiErrorMessage(error, t(fallbackKey));
}

function MetadataSqlManagementPage({ mode }: { mode: MetadataMode }) {
  const { pageId, policy, generatePath } = MODE_CONFIG[mode];
  useWorkspaceRevalidation();
  const [activePanel, setActivePanel] = useWorkspaceState<MetadataPanel>("activePanel", "targets");
  const [selectedKeys, setSelectedKeys] = useWorkspaceState<string[]>("selectedKeys", []);
  const [details, setDetails] = useState<MetadataInputObject[]>([]);
  // 「情報を取得」の警告（取り直せなかった表・カタログに無い表など。#6355）。
  const [inputWarnings, setInputWarnings] = useState<string[]>([]);
  const [domainInventory, setDomainInventory] = useState<DomainInventoryData | null>(null);
  const [domainOperation, setDomainOperation] = useWorkspaceState<DomainOperation>("domainOperation", "create");
  // 値の採取の上書きを保存している列（その行の選択欄だけ無効にする）。
  const [savingSamplingKey, setSavingSamplingKey] = useState("");
  const [extraText, setExtraText] = useWorkspaceState<string>("extraText", "");
  const [generated, setGenerated] = useState<MetadataSqlGenerateData | null>(null);
  const [generationResetSignal, setGenerationResetSignal] = useWorkspaceState("generationResetSignal", 0);
  const [targetSearch, setTargetSearch] = useWorkspaceState("targetSearch", "");
  const [targetOwnerPrefix, setTargetOwnerPrefix] = useWorkspaceState("targetOwnerPrefix", "");
  const [targetFilter, setTargetFilter] = useWorkspaceState<TargetFilter>("targetFilter", "all");
  // 検索語・所有者の接頭辞は SearchField が確定した値（入力が止まって 300ms・Enter・消去。IME の変換中は
  // 確定しない）なので、ここでは遅延させずにそのまま問い合わせに使う（#535）。
  const objectsQuery = useDbAdminObjects(
    targetSearch,
    targetFilter,
    "all",
    targetOwnerPrefix,
    "name_comment"
  );
  const objectItems = useMemo(
    () => (objectsQuery.data?.pages ?? []).flatMap((page) => page.items),
    [objectsQuery.data]
  );
  const firstObjectPage = objectsQuery.data?.pages[0];
  const totalTargetCount = dbAdminObjectCountsFromPage(firstObjectPage, objectItems).totalCount;
  // 絞り込む前の全件（「N 件（全 M 件）」の M。#1891）。絞り込みの無いときは上の問い合わせと同じ queryKey なので
  // キャッシュを共有し、追加の要求は出ない。
  const allObjectsQuery = useDbAdminObjects("", "all", "all", "", "name_comment");
  const unfilteredTargetCount = allObjectsQuery.data
    ? dbAdminObjectCountsFromPage(
        allObjectsQuery.data.pages[0],
        allObjectsQuery.data.pages.flatMap((page) => page.items)
      ).totalCount
    : undefined;
  const validationSequence = useRef(0);
  const selectionSignature = JSON.stringify([...selectedKeys].sort());
  const currentSelection = useRef(selectionSignature);
  // 最新の選択を commit 時に入れる（render 中に ref を書かない）。
  useLayoutEffect(() => { currentSelection.current = selectionSignature; });
  // unmount 時に sequence を進める cleanup は置かない。開発モードの StrictMode は mount → 疑似 unmount → 再 mount で
  // effect を二重実行するため、cleanup で sequence が進むと再活性化時の唯一の応答が「古い」と判定されて破棄され、
  // loading が解除されない(#675)。画面は keep-alive で実 unmount はアプリ終了時だけなので不要。
  const [validated, setValidated] = useState(false);
  const [loading, setLoading] = useState("");
  // 情報の取得をどこから始めたか。スピナーは押したボタンだけが出し、実行の後・画面へ戻ったときの取り直し
  // （"auto"）は入力の領域の読込表示が出す（#819）。
  const [detailsOrigin, setDetailsOrigin] = useState<"fetch" | "auto">("auto");
  // ヘッダーの「最新情報を取得」を押した取り直しの間だけ true（検索・絞り込み・他の操作の後の取り直しでは回さない。#819）。
  const manualRefresh = useActionPending();
  // 失敗の案内の「再試行」。案内を残したまま押したボタンだけを回し、進行は案内の中に出す（#2034）。
  const noticeRetry = useActionPending();
  // ページ先頭の案内は、対象の一覧の読み込みの失敗だけ（「再試行」は一覧の取り直し。#2034）。
  const [message, setMessage] = useState("");
  // 操作の失敗は操作ごとに持ち、押した後に結果が出る区画（対象情報の取得は入力情報、SQL 生成は SQL 実行）に出す
  // （messaging.md §10.1。#6213）。ページ先頭の案内へ送らない。
  const [detailsError, setDetailsError] = useState<unknown>(null);
  const [generateError, setGenerateError] = useState<unknown>(null);
  // 選択の上限などの入力の検証は失敗ではないので、対象の一覧の直下に案内として出す（#6213）。
  const [selectionNotice, setSelectionNotice] = useState("");
  const clearOperationResults = () => {
    setDetailsError(null);
    setGenerateError(null);
  };
  const sharedSchemaRefresh = useSchemaRefreshCoordinator();
  const schemaRefreshing = sharedSchemaRefresh.isRefreshing;
  const headerSchemaRefreshStarting = sharedSchemaRefresh.startingOrigin === METADATA_SCHEMA_REFRESH_HEADER;

  const allTargets = useMemo(
    () => targetItemsFromObjects(objectItems),
    [objectItems]
  );
  const selectedTargets = useMemo(
    () => selectedKeys.map((key) => targetFromKey(key)).filter(Boolean) as MetadataSqlTarget[],
    [selectedKeys]
  );
  const inputTexts = useMemo(() => buildMetadataInputTexts(details), [details]);
  const generationSequence = useRef(0);
  const generationSignature = JSON.stringify([
    selectionSignature,
    inputTexts,
    extraText,
    mode === "domain" ? [domainOperation, domainInventory?.domain_text ?? ""] : null,
  ]);
  const currentGenerationSignature = useRef(generationSignature);
  // 最新の生成条件を commit 時に入れる（render 中に ref を書かない）。
  useLayoutEffect(() => { currentGenerationSignature.current = generationSignature; });
  // 生成条件が変わったら、生成中の表示を render 中に解除し、実行中の生成の応答は effect で捨てる。
  if (useValuesChanged([generationSignature]) && loading === "generate") setLoading("");
  useEffect(() => {
    generationSequence.current += 1;
  }, [generationSignature]);
  const panels = useMemo(
    () =>
      [
        { id: "targets", label: t("metadataSql.tabs.targets"), icon: Table2 },
        { id: "input", label: t("metadataSql.tabs.input"), icon: FileText },
        { id: "execute", label: t("metadataSql.tabs.execute"), icon: Code2 },
      ] satisfies Array<DbObjectTab<MetadataPanel>>,
    []
  );
  const activePanelIndex = Math.max(
    0,
    panels.findIndex((panel) => panel.id === activePanel)
  );
  const renderStepIndicator = (panel: MetadataPanel) =>
    activePanel === panel ? (
      <DbObjectStepIndicator
        steps={panels.map((item) => item.label)}
        activeIndex={activePanelIndex}
        ariaLabel={t("metadataSql.steps.label")}
        dataTestId={`${pageId}-steps`}
      />
    ) : null;

  const filteredTargets = useMemo(() => {
    const ownerPrefixKey = targetOwnerPrefix.trim().toUpperCase();
    return allTargets
      .filter((item) => {
        if (ownerPrefixKey && !item.owner.toUpperCase().startsWith(ownerPrefixKey)) return false;
        if (targetFilter === "view" && !isViewLikeTarget(item.object_type)) return false;
        if (targetFilter === "table" && item.object_type !== "table") return false;
        return matchesQuery(targetSearch, item.object_name, item.comment);
      })
      // 候補の一覧（ListPicker）は名前の順に並べる（列の並べ替えは持たない。#608）。
      .sort((left, right) => compareNames(left.qualifiedName, right.qualifiedName));
  }, [allTargets, targetFilter, targetOwnerPrefix, targetSearch]);

  // 応答の反映は then の callback で行う（effect から呼んでも同期の setState にしない）。
  // refetch は TanStack Query の observer に束縛された安定した参照なので、reloadObjects も作り直されない。
  const { refetch: refetchObjects } = objectsQuery;
  const reloadObjects = useCallback((announce = false) =>
    refetchObjects().then((result) => {
      if (result.error) {
        setMessage(result.error instanceof Error ? result.error.message : t("metadataSql.error.load"));
        return;
      }
      // 失敗の案内の「再試行」で取り直せたら、案内を消す（#2034）。
      setMessage("");
      if (announce) {
        toast.success(t("common.action.refreshed"));
      }
    }), [refetchObjects]);
  const refreshObjects = async (announce = false) => {
    setMessage("");
    await reloadObjects(announce);
  };

  // SQL の実行の後の DB 構造の同期の案内と進行は、実行の結果の直下の 1 か所に出す。案内の中の
  // 「DB 構造を再取得」の進行は、そのボタンの直下に出す（#2031）。
  const schemaSync = useMutationSchemaSync({
    noticeOrigin: METADATA_SCHEMA_REFRESH_NOTICE,
    onDone: reloadObjects,
  });

  const reloadAfterMutation = (result: DbAdminExecuteData) => {
    schemaSync.track(result);
    void refreshObjects();
    // 実行で列のコメント・annotation・ドメインが変わるため、構造と既存ドメインを取り直す。
    // 古いままだと続けて更新/削除を生成したときに実行前の関連付けを材料にしてしまう。
    if (selectedTargets.length > 0) void fetchDetails(true, "auto");
  };

  const toggleTarget = (target: MetadataSqlTarget) => {
    const key = targetKey(target);
    if (!selectedKeys.includes(key) && selectedKeys.length >= METADATA_TARGET_LIMIT) {
      setSelectionNotice(t("metadataSql.error.targetLimit", { limit: METADATA_TARGET_LIMIT }));
      return;
    }
    setMessage("");
    setSelectionNotice("");
    clearOperationResults();
    setSelectedKeys((current) =>
      current.includes(key) ? current.filter((item) => item !== key) : [...current, key]
    );
    setValidated(false);
    setDetails([]);
    setInputWarnings([]);
    setDomainInventory(null);
    setGenerated(null);
  };

  const bulkSelectTargets = (targets: MetadataSqlTarget[], selected: boolean) => {
    const targetKeys = targets.map((target) => targetKey(target));
    const targetKeySet = new Set(targetKeys);
    if (selected) {
      const currentSet = new Set(selectedKeys);
      const additions = targetKeys.filter((key) => !currentSet.has(key));
      const available = Math.max(0, METADATA_TARGET_LIMIT - selectedKeys.length);
      const limitedAdditions = additions.slice(0, available);
      setSelectedKeys([...selectedKeys, ...limitedAdditions]);
      setSelectionNotice(
        additions.length > available
          ? t("metadataSql.error.targetLimit", { limit: METADATA_TARGET_LIMIT })
          : ""
      );
    } else {
      setSelectedKeys(selectedKeys.filter((key) => !targetKeySet.has(key)));
      setSelectionNotice("");
    }
    setMessage("");
    clearOperationResults();
    setValidated(false);
    setDetails([]);
    setInputWarnings([]);
    setDomainInventory(null);
    setGenerated(null);
  };

  const clearTargets = () => {
    setSelectedKeys([]);
    setMessage("");
    setSelectionNotice("");
    clearOperationResults();
    setValidated(false);
    setDetails([]);
    setInputWarnings([]);
    setDomainInventory(null);
    setGenerated(null);
  };

  const fetchDetails = async (
    preserveWork = false,
    origin: "fetch" | "auto" = "fetch"
  ) => {
    generationSequence.current += 1;
    if (selectedTargets.length === 0) {
      setSelectionNotice(t("metadataSql.error.noTarget"));
      return;
    }
    if (selectedTargets.length > METADATA_TARGET_LIMIT) {
      setSelectionNotice(t("metadataSql.error.targetLimit", { limit: METADATA_TARGET_LIMIT }));
      return;
    }
    const sequence = ++validationSequence.current;
    const validatingSelection = selectionSignature;
    if (!preserveWork) setActivePanel("input");
    setValidated(false);
    setLoading("details");
    setDetailsOrigin(origin);
    setMessage("");
    setSelectionNotice("");
    clearOperationResults();
    try {
      // 選んだ表だけを DB から取り直して保存し（構造・注釈・値の採取。#6355）、保存したものを受け取る。
      const payload: MetadataInputsPayload = {
        targets: selectedTargets,
        include_domains: mode === "domain",
      };
      const data = await apiPost<MetadataInputsData>("/api/nl2sql/metadata-inputs", payload);
      const nextDetails = data.objects;
      const nextInventory: DomainInventoryData | null =
        mode === "domain"
          ? { domains: data.domains, domain_text: data.domain_text, runtime: data.runtime, warnings: [] }
          : null;
      if (sequence !== validationSequence.current || validatingSelection !== currentSelection.current) return;
      setDetails(nextDetails);
      setInputWarnings(data.warnings);
      setDomainInventory(nextInventory);
      setValidated(true);
      if (!preserveWork) setGenerated(null);
      if (!preserveWork) toast.success(t("metadataSql.toast.detailsLoaded", { count: nextDetails.length }));
    } catch (err) {
      if (sequence !== validationSequence.current || validatingSelection !== currentSelection.current) return;
      setDetailsError(err);
    } finally {
      if (sequence === validationSequence.current) setLoading("");
    }
  };

  useWorkspaceActivation(() => {
    if (selectedTargets.length > 0) void fetchDetails(true, "auto");
  });

  const generateSql = async () => {
    if (loading || !validated) return;
    if (selectedTargets.length === 0) {
      setSelectionNotice(t("metadataSql.error.noTarget"));
      return;
    }
    if (selectedTargets.length > METADATA_TARGET_LIMIT || details.length > METADATA_TARGET_LIMIT) {
      setSelectionNotice(t("metadataSql.error.targetLimit", { limit: METADATA_TARGET_LIMIT }));
      return;
    }
    const sequence = ++generationSequence.current;
    const submittedSignature = generationSignature;
    const isCurrent = () => sequence === generationSequence.current &&
      submittedSignature === currentGenerationSignature.current;
    setActivePanel("execute");
    setLoading("generate");
    setMessage("");
    setGenerateError(null);
    try {
      // 生成の材料（構造・注釈・値の採取の結果）は backend が保存したカタログから読む（#6355）。
      const payload: MetadataSqlGeneratePayload = {
        targets: selectedTargets,
        extra_text: extraText,
        ...(mode === "domain"
          ? { operation: domainOperation, domains: domainInventory?.domains ?? [] }
          : {}),
      };
      const generatedSql = await apiPost<MetadataSqlGenerateData>(generatePath, payload);
      if (!isCurrent()) return;
      setGenerated(generatedSql);
      setGenerationResetSignal((value) => value + 1);
      // AI で作れずに規則ベースにした結果（#1719）は、SQL 実行の区画の danger の Banner だけで示す
      // （同じ結果を成功の Toast と重ねない。messaging.md §4.2）。
      if (!generatedSql.fallback) toast.success(t("metadataSql.toast.generated"));
    } catch (err) {
      if (isCurrent()) setGenerateError(err);
    } finally {
      if (sequence === generationSequence.current) setLoading("");
    }
  };

  const saveSamplingRule = async (row: SamplingRow, sampling: ColumnSamplingOverride | null) => {
    const payload: SchemaSamplingRulePayload = {
      owner: row.owner,
      object_name: row.objectName,
      column_name: row.column.column_name,
      sampling,
    };
    setSavingSamplingKey(row.key);
    try {
      await apiPut("/api/nl2sql/metadata-inputs/sampling-rules", payload);
      toast.success(t("metadataSql.sampling.saved"));
      // 次の取得から使う設定なので、選んだ表を取り直して状態をそろえる。
      await fetchDetails(true, "auto");
    } catch (err) {
      toast.error(apiErrorMessage(err, t("metadataSql.sampling.error")));
    } finally {
      setSavingSamplingKey("");
    }
  };

  return (
    <>
      <PageHeader
        title={t(MODE_CONFIG[mode].titleKey)}
        subtitle={t(MODE_CONFIG[mode].subtitleKey)}
        meta={
          firstObjectPage?.refreshed_at
            ? t("common.schemaRefreshedAt", {
                date: formatDateTime(firstObjectPage.refreshed_at),
              })
            : undefined
        }
        status={<SchemaRefreshHeaderStatus testId={`${pageId}-schema-refresh-status`} />}
        actions={[
            {
              id: "refresh",
              kind: "utility",
              label: t("common.action.refresh"),
              icon: RefreshCw,
              onClick: () => void manualRefresh.track(() => refreshObjects(true)),
              // 初回の読込は対象の一覧の Skeleton がスピナーを出す（このボタンは狭い画面では「その他の操作」の中で
              // 見えない）。ボタンは押した再読込の間だけ回す（同じ処理のスピナーは 1 つ。messaging §3.7、#416）。
              // 検索・絞り込み・他の操作の後の取り直しでは回さず、一覧の処理中の表示がスピナーを出す（#819）。
              loading: manualRefresh.pending,
              disabled: !objectsQuery.data && objectsQuery.isFetching,
            },
          {
            id: "schema-refresh",
            kind: "utility",
            label: t("common.action.schemaRefresh"),
            icon: RefreshCw,
            onClick: () => void schemaSync.refreshFrom(METADATA_SCHEMA_REFRESH_HEADER),
            // 押したときの送信の間だけ回し、job の間は無効にするだけ（スピナーは進行の表示。#821）。
            loading: headerSchemaRefreshStarting,
            disabled: schemaRefreshing && !headerSchemaRefreshStarting,
          },
        ]}
      />
      <PageBody className="grid">
        <RetryPageNotice
          notice={
            message
              ? { tone: "danger", message: `${message} ${t("metadataSql.error.retryHint")}` }
              : null
          }
          retrying={noticeRetry.pending}
          disabled={manualRefresh.pending}
          onRetry={() => void noticeRetry.track(() => reloadObjects())}
          operationKey="metadata-objects-retry"
          testId="metadata-sql-notice-retry"
        />
        <SchemaSyncNotice
          sync={schemaSync}
          scope="page"
          testId={`${pageId}-schema-sync-notice`}
          processingTestId={`${pageId}-schema-sync-processing`}
        />
        {/* 対象の一覧の取り直しは、最初の読み込みと同じ一覧の先頭に 1 か所だけ出す（ListPicker の refreshing）。
            ここ（タブの上）にも出すと 2 か所になり、位置も最初の読み込みと変わる。DB 構造の再取得はページの処理なのでここ。 */}
        {schemaRefreshing && !schemaSync.ownsProgress ? (
          <SchemaRefreshProcessing testId={`${pageId}-workspace-processing`} />
        ) : null}

        <DbObjectManagementTabs
          activeView={activePanel}
          tabs={panels}
          idPrefix={pageId}
          ariaLabel={t("metadataSql.tabs.label")}
          onViewChange={setActivePanel}
        />

        <DbObjectManagementPanelShell
          id={`${pageId}-panel-targets`}
          labelledBy={`${pageId}-tab-targets`}
          idPrefix={pageId}
          ariaLabel={t("metadataSql.workspace.targets")}
          className={activePanel === "targets" ? "" : "hidden"}
          topContent={renderStepIndicator("targets")}
        >
          <MetadataTargetGrid
            pageId={pageId}
            items={filteredTargets}
            totalCount={totalTargetCount}
            unfilteredTotalCount={unfilteredTargetCount}
            selectedKeys={selectedKeys}
            loading={objectsQuery.isPending && !objectsQuery.data}
            refreshing={objectsQuery.isFetching && !objectsQuery.isFetchingNextPage && Boolean(objectsQuery.data)}
            error={
              objectsQuery.error && !objectsQuery.data
                ? objectListErrorMessage(objectsQuery.error, "metadataSql.error.load")
                : ""
            }
            search={targetSearch}
            ownerPrefix={targetOwnerPrefix}
            filter={targetFilter}
            hasNextPage={Boolean(objectsQuery.hasNextPage)}
            loadingNextPage={objectsQuery.isFetchingNextPage}
            loadMoreError={
              objectsQuery.isFetchNextPageError && objectsQuery.error
                ? listLoadMoreErrorMessage(objectsQuery.error, "metadataSql.error.load")
                : ""
            }
            onSearchChange={setTargetSearch}
            onOwnerPrefixChange={setTargetOwnerPrefix}
            onFilterChange={setTargetFilter}
            onToggle={toggleTarget}
            onBulkSelect={bulkSelectTargets}
            onClearSelection={clearTargets}
            onRetry={() => void refreshObjects()}
            onLoadMore={() => void objectsQuery.fetchNextPage()}
            onRetryLoadMore={() => void objectsQuery.fetchNextPage()}
            onFetchDetails={() => void fetchDetails(false, "fetch")}
            fetchingDetails={loading === "details" && detailsOrigin === "fetch"}
            selectionNotice={selectionNotice}
            detailsError={detailsError}
          />
        </DbObjectManagementPanelShell>

        <DbObjectManagementPanelShell
          id={`${pageId}-panel-input`}
          labelledBy={`${pageId}-tab-input`}
          idPrefix={pageId}
          ariaLabel={t("metadataSql.workspace.input")}
          className={activePanel === "input" ? "" : "hidden"}
          topContent={renderStepIndicator("input")}
        >
          <MetadataInputPanel
            pageId={pageId}
            inputTexts={inputTexts}
            detailsReady={validated && details.length > 0}
            detailsLoading={loading === "details"}
            detailsError={detailsError}
            // 押した「情報を取得」が回るときは、領域はスピナーを出さない（同じ処理の
            // スピナーは 1 つ。SQL 生成と同じ）。実行の後・画面へ戻ったときの取り直しは領域が出す（#819）。
            detailsButtonSpinning={detailsOrigin !== "auto"}
            selectedCount={selectedTargets.length}
            objects={details}
            warnings={inputWarnings}
            savingSamplingKey={savingSamplingKey}
            onSamplingChange={(row, sampling) => void saveSamplingRule(row, sampling)}
            extraText={extraText}
            loading={loading === "generate"}
            generateError={generateError}
            domain={
              mode === "domain"
                ? {
                    operation: domainOperation,
                    inventory: domainInventory,
                    onOperationChange: setDomainOperation,
                  }
                : null
            }
            onExtraTextChange={setExtraText}
            onGenerate={() => void generateSql()}
          />
        </DbObjectManagementPanelShell>

        <DbObjectManagementPanelShell
          id={`${pageId}-panel-execute`}
          labelledBy={`${pageId}-tab-execute`}
          idPrefix={pageId}
          ariaLabel={t("metadataSql.workspace.execute")}
          className={activePanel === "execute" ? "" : "hidden"}
          topContent={renderStepIndicator("execute")}
        >
          <MetadataExecutePanel
            pageId={pageId}
            mode={mode}
            generated={generated}
            executionBlocked={selectedTargets.length > 0 && !validated}
            draftScope={selectionSignature}
            loading={loading === "generate"}
            detailsError={detailsError}
            generateError={generateError}
            policy={policy}
            resetSignal={generationResetSignal}
            schemaSync={schemaSync}
            onExecuted={reloadAfterMutation}
          />
        </DbObjectManagementPanelShell>
      </PageBody>
    </>
  );
}

/**
 * 対象の表・ビューの選択（#608）。大量の候補から複数を選ぶ共通の `ListPicker` に、読み込んだ候補（カーソルの追加読み込み）を
 * 渡す。検索・所有者・種類の絞り込みは DB オブジェクトの一覧で共通のツールバー（`DbObjectSelectorToolbar`）が持ち、
 * 行の描画・仮想スクロール・キーボード操作・「選択中だけ表示」・追加読み込みのフッターは ListPicker が持つ
 * （業務プロファイルの「許可する表・ビュー」と同じ型。#600）。
 */
function MetadataTargetGrid({
  pageId,
  items,
  totalCount,
  unfilteredTotalCount,
  selectedKeys,
  loading,
  refreshing,
  error,
  search,
  ownerPrefix,
  filter,
  hasNextPage,
  loadingNextPage,
  loadMoreError,
  fetchingDetails,
  selectionNotice,
  detailsError,
  onSearchChange,
  onOwnerPrefixChange,
  onFilterChange,
  onToggle,
  onBulkSelect,
  onClearSelection,
  onRetry,
  onLoadMore,
  onRetryLoadMore,
  onFetchDetails,
}: {
  pageId: string;
  items: MetadataTargetItem[];
  totalCount: number;
  /** 絞り込む前の全件（「N 件（全 M 件）」の M。まだ分からないときは undefined）。 */
  unfilteredTotalCount?: number;
  selectedKeys: string[];
  loading: boolean;
  refreshing: boolean;
  error: string;
  search: string;
  ownerPrefix: string;
  filter: TargetFilter;
  hasNextPage: boolean;
  loadingNextPage: boolean;
  loadMoreError: string;
  fetchingDetails: boolean;
  /** 選択の検証の案内（上限を超えて選べなかったなど）。一覧の直下に出す（#6213）。 */
  selectionNotice: string;
  /** 対象情報の取得の失敗（この区画へ戻ったとき・画面へ戻ったときの取り直しの失敗を、「情報を取得」の直下に出す。#6213）。 */
  detailsError: unknown;
  onSearchChange: (value: string) => void;
  onOwnerPrefixChange: (value: string) => void;
  onFilterChange: (value: TargetFilter) => void;
  onToggle: (target: MetadataSqlTarget) => void;
  onBulkSelect: (targets: MetadataSqlTarget[], selected: boolean) => void;
  onClearSelection: () => void;
  onRetry: () => void;
  onLoadMore: () => void;
  onRetryLoadMore: () => void;
  onFetchDetails: () => void;
}) {
  const hasActiveFilter = Boolean(search.trim()) || Boolean(ownerPrefix.trim()) || filter !== "all";
  const selectedSet = useMemo(() => new Set(selectedKeys), [selectedKeys]);
  const pickerItems = useMemo(() => items.map(targetPickerItem), [items]);
  // 読み込んだ範囲の外にある選択（検索語を変えた後など）も「選択中だけ表示」で確かめられるよう、key から作る。
  const selectedPickerItems = useMemo(() => {
    const loaded = new Map(items.map((item) => [item.key, item]));
    return selectedKeys.flatMap((key) => {
      const item = loaded.get(key);
      if (item) return [targetPickerItem(item)];
      const target = targetFromKey(key);
      return target ? [targetPickerItem(targetItemFromTarget(target))] : [];
    });
  }, [items, selectedKeys]);
  const targetOf = (key: string) => items.find((item) => item.key === key) ?? targetFromKey(key);

  return (
    <section className="grid min-w-0 content-start gap-block" aria-labelledby={`${pageId}-targets-heading`}>
      <DbObjectPanelHeader
        headingId={`${pageId}-targets-heading`}
        icon={Table2}
        title={t("metadataSql.targets.title")}
        // 件数は見出しのバッジではなく、ツールバーの右の ListCount 1 か所に出す（#1891）。選択の数は状態なので見出しに残す。
        action={<StatusBadge icon={false} variant="info" label={t("metadataSql.targets.selected", { count: selectedKeys.length })} />}
      />

      <DbObjectSelectorToolbar
        searchLabel={t("dbAdmin.search.label")}
        searchPlaceholder={t("dbAdmin.search.placeholder")}
        searchValue={search}
        onSearchChange={onSearchChange}
        dataTestId={`${pageId}-target-toolbar`}
        count={dbObjectListCount({
          matched: totalCount,
          unfilteredTotal: unfilteredTotalCount,
          filtered: hasActiveFilter,
          ready: !loading && !error,
        })}
        ownerPrefixField={{
          label: t("dbAdmin.owner.label"),
          placeholder: t("dbAdmin.ownerPrefix.placeholder"),
          value: ownerPrefix,
          onChange: onOwnerPrefixChange,
        }}
        activeFilterCount={isFilterActive(filter, "all") ? 1 : 0}
        onClearFilters={() => {
          onSearchChange("");
          onOwnerPrefixChange("");
          onFilterChange("all");
        }}
        // 検索・所有者・種類の 3 つ。狭い置き場所では「絞り込み（N）」のシートにまとめる（#1933）。
        filtersLayout="sheet"
      >
        <FilterSelect
          id={`${pageId}-target-type-filter`}
          label={t("metadataSql.targets.typeFilter")}
          value={filter}
          options={[
            { value: "all", label: t("metadataSql.targets.typeFilterAll") },
            { value: "table", label: t("metadataSql.targets.typeFilterTables") },
            { value: "view", label: t("metadataSql.targets.typeFilterViews") },
          ]}
          onValueChange={onFilterChange}
        />
      </DbObjectSelectorToolbar>

      <ListPicker
        id={`${pageId}-target-picker`}
        label={t("metadataSql.targets.title")}
        items={pickerItems}
        selectedKeys={selectedSet}
        selectedItems={selectedPickerItems}
        onToggle={(item) => {
          const target = targetOf(item.key);
          if (target) onToggle(target);
        }}
        onSelectMany={(visible) =>
          onBulkSelect(
            visible.flatMap((item) => {
              const target = targetOf(item.key);
              return target ? [target] : [];
            }),
            true
          )
        }
        onClearSelection={onClearSelection}
        total={totalCount}
        hasActiveFilter={hasActiveFilter}
        loading={loading}
        refreshing={refreshing}
        error={error || undefined}
        onRetry={onRetry}
        hasMore={hasNextPage}
        loadingMore={loadingNextPage}
        loadMoreError={loadMoreError || undefined}
        onLoadMore={loadMoreError ? onRetryLoadMore : onLoadMore}
        fixedHeight
        labels={{
          resultCount: ({ visible, total, selected }) =>
            t("objectSelector.resultCountWithSelected", { visible, total, selected }),
          loading: t("metadataSql.targets.loading"),
          loadMore: t("objectSelector.loadMore"),
          retry: t("common.retry"),
          emptyTitle: t("metadataSql.targets.emptyTitle"),
          emptyHint: t("metadataSql.targets.emptyHint"),
          noResultsTitle: t("metadataSql.targets.noResultsTitle"),
          noResultsHint: t("metadataSql.targets.noResultsHint"),
          clearSearch: t("common.clearSearch"),
          keyboardHint: t("objectSelector.keyboardHint"),
        }}
        testId={`${pageId}-target`}
      />
      {/* 選択の検証は失敗ではないので、選択の欄（一覧）の直下に案内として出す（ページ先頭の失敗の案内に送らない。#6213）。 */}
      {selectionNotice ? (
        <div data-testid={`${pageId}-target-selection-notice`}>
          <FormStatus tone="warning" message={selectionNotice} />
        </div>
      ) : null}
      {!loading && (
        <ContentActionBar
          ariaLabel={t("metadataSql.targets.actions")}
          title={t("metadataSql.targets.fetchActionTitle")}
          description={
            selectedKeys.length > 0
              ? t("metadataSql.targets.fetchActionReady", { count: selectedKeys.length })
              : t("metadataSql.targets.fetchActionDisabled")
          }
          actionsClassName="w-full sm:w-auto"
          testId={`${pageId}-target-actions`}
        >
          <Button icon={Database}
            type="button"
            variant="primary"
            size="lg"
            className="w-full sm:w-auto"
            loading={fetchingDetails}
            disabled={selectedKeys.length === 0}
            onClick={onFetchDetails}
          >
            <span>{t("metadataSql.action.fetchInfo")}</span>
          </Button>
        </ContentActionBar>
      )}
      <OperationErrorBanner
        error={detailsError}
        operation={t("metadataSql.error.details")}
        testId={`${pageId}-target-details-error`}
      />
    </section>
  );
}

/** 候補の 1 行（名前は SQL と同じ表記、下にコメント、右端に種類）。 */
function targetPickerItem(item: MetadataTargetItem): ListPickerItem {
  return {
    key: item.key,
    label: <DbObjectName value={item.qualifiedName} size="xs" truncate className="block" />,
    textValue: item.qualifiedName,
    description: item.comment || undefined,
    meta: <StatusBadge icon={false} variant="neutral" label={targetTypeLabel(item.object_type)} />,
  };
}

/** 読み込んだ範囲の外にある選択（key だけ）を候補の形にする（コメントは読んでいないので出さない）。 */
function targetItemFromTarget(target: MetadataSqlTarget): MetadataTargetItem {
  return {
    ...target,
    key: targetKey(target),
    qualifiedName: parseDbAdminObjectTarget(target.object_name, target.owner).qualifiedName,
    owner: target.owner ?? "",
    comment: "",
  };
}

function MetadataInputPanel({
  pageId,
  inputTexts,
  detailsReady,
  detailsLoading,
  detailsError,
  detailsButtonSpinning,
  selectedCount,
  objects,
  warnings,
  savingSamplingKey,
  onSamplingChange,
  extraText,
  loading,
  generateError,
  domain,
  onExtraTextChange,
  onGenerate,
}: {
  pageId: string;
  inputTexts: ReturnType<typeof buildMetadataInputTexts>;
  detailsReady: boolean;
  detailsLoading: boolean;
  /** 対象情報の取得の失敗。取得した情報が出るこの区画の先頭に出す（#6213）。 */
  detailsError: unknown;
  /** SQL 生成の失敗（生成の間にこの区画へ戻っていても見えるように、「SQL 生成」の直下にも出す。#6213）。 */
  generateError: unknown;
  /** 情報の取得を始めた「情報を取得」のボタンが回っているか。 */
  detailsButtonSpinning: boolean;
  selectedCount: number;
  /** 「情報を取得」で取り直した表（列ごとの値の採取の表に使う）。 */
  objects: MetadataInputObject[];
  warnings: string[];
  savingSamplingKey: string;
  onSamplingChange: (row: SamplingRow, sampling: ColumnSamplingOverride | null) => void;
  extraText: string;
  loading: boolean;
  /** ドメイン管理だけ: 操作種別と既存ドメイン。 */
  domain: {
    operation: DomainOperation;
    inventory: DomainInventoryData | null;
    onOperationChange: (value: DomainOperation) => void;
  } | null;
  onExtraTextChange: (value: string) => void;
  onGenerate: () => void;
}) {
  return (
    <div className="grid gap-block">
      <DbObjectPanelHeader
        icon={FileText}
        title={t("metadataSql.input.title")}
      />

      {detailsLoading ? (
        <DbManagementLoadingSkeleton
          idPrefix={`${pageId}-input`}
          ariaLabel={t("metadataSql.input.loading")}
          variant="detail"
          placement="result"
          // 実行の後・画面へ戻ったときの取り直しはボタンが回らないため、この表示がスピナーを出す（#819）。
          activityIcon={detailsButtonSpinning ? "none" : "spinner"}
        />
      ) : (
        <>
          {/* 「情報を取得」は押すとこの区画へ移るので、取得の失敗は結果の出るここ（読込表示と同じ位置）に出す
              （messaging.md §10.1。#6213）。 */}
          <OperationErrorBanner
            error={detailsError}
            operation={t("metadataSql.error.details")}
            testId={`${pageId}-details-error`}
          />
          {!detailsReady && (
            <EmptyState title={t("metadataSql.input.emptyTitle")} hint={t("metadataSql.input.emptyHint")} />
          )}

          <div className="flex flex-col gap-action sm:flex-row sm:items-end sm:justify-between">
            {domain ? (
              <DbManagementSelectField
                label={t("metadataSql.domain.operation")}
                value={domain.operation}
                options={[
                  { value: "create", label: t("metadataSql.domain.operation.create") },
                  { value: "update", label: t("metadataSql.domain.operation.update") },
                  { value: "rebuild", label: t("metadataSql.domain.operation.rebuild") },
                  { value: "delete", label: t("metadataSql.domain.operation.delete") },
                ]}
                // 操作（作成・更新・再構築・削除）は短い選択なので sm（#1891）。
                width="sm"
                onChange={domain.onOperationChange}
              />
            ) : null}
            <StatusBadge icon={false} variant={detailsReady ? "info" : "neutral"} label={t("metadataSql.targets.selected", { count: selectedCount })} />
          </div>

          {/* 生成の材料（読み取り専用）と追加の指示は FormGrid（最大 60rem・置き場所 42rem 以上で 2 列。#1891）。 */}
          <FormGrid>
            <MetadataTextarea label={t("metadataSql.input.structure")} value={inputTexts.structureText} rows={8} />
            <MetadataTextarea label={t("metadataSql.input.sample")} value={inputTexts.sampleText} rows={8} />
            <MetadataTextarea label={t("metadataSql.input.pk")} value={inputTexts.primaryKeyText} rows={5} />
            <MetadataTextarea label={t("metadataSql.input.fk")} value={inputTexts.foreignKeyText} rows={5} />
            <MetadataTextarea
              label={t("metadataSql.input.annotations")}
              value={inputTexts.annotationText || (detailsReady ? t("metadataSql.input.annotationsEmpty") : "")}
              rows={5}
            />
            {domain ? (
              <MetadataTextarea
                label={t("metadataSql.input.domains")}
                value={domain.inventory?.domain_text || (detailsReady ? t("metadataSql.input.domainsEmpty") : "")}
                rows={8}
              />
            ) : null}
          </FormGrid>
          <WarningsBanner warnings={[...warnings, ...(domain?.inventory?.warnings ?? [])]} />
          {detailsReady ? (
            <SamplingRulesTable
              pageId={pageId}
              objects={objects}
              savingKey={savingSamplingKey}
              onChange={onSamplingChange}
            />
          ) : null}

          <FormGrid columns={1}>
            <TextareaField
              id={`${pageId}-extra-text`}
              label={t("metadataSql.input.extra")}
              value={extraText}
              onChange={(event) => onExtraTextChange(event.currentTarget.value)}
              placeholder={t("metadataSql.input.extraPlaceholder")}
              rows={4}
              width="full"
            />
          </FormGrid>

          <ContentActionBar
            ariaLabel={t("metadataSql.input.actions")}
            title={t("metadataSql.input.generateActionTitle")}
            description={
              detailsReady
                ? t("metadataSql.input.generateActionReady", { count: selectedCount })
                : t("metadataSql.input.generateActionDisabled")
            }
            actionsClassName="w-full sm:w-auto"
            testId={`${pageId}-input-actions`}
          >
            <Button
              type="button"
              variant="primary"
              size="lg"
              className="w-full sm:w-auto"
              loading={loading}
              disabled={!detailsReady}
              onClick={onGenerate} icon={Wand2}>
              <span>{t("metadataSql.action.generate")}</span>
            </Button>
          </ContentActionBar>
          <OperationErrorBanner
            error={generateError}
            operation={t("metadataSql.error.generate")}
            testId={`${pageId}-input-generate-error`}
          />
        </>
      )}
    </div>
  );
}

function MetadataExecutePanel({
  pageId,
  mode,
  generated,
  executionBlocked,
  draftScope,
  loading,
  detailsError,
  generateError,
  policy,
  resetSignal,
  schemaSync,
  onExecuted,
}: {
  pageId: string;
  mode: MetadataMode;
  generated: MetadataSqlGenerateData | null;
  loading: boolean;
  /**
   * 対象情報の取得の失敗。実行の後・画面へ戻ったときの取り直しは区画を移さないので、この区画を開いていても見える
   * ように先頭に出す（取り直せないと「SQL 実行」を押せない。その理由。#6213）。
   */
  detailsError: unknown;
  /** SQL 生成の失敗。生成した SQL が出るこの区画の先頭に出す（#6213）。 */
  generateError: unknown;
  policy: DbAdminStatementPolicy;
  resetSignal: number;
  executionBlocked: boolean;
  draftScope: string;
  /** SQL の実行の後の DB 構造の同期（案内と進行は実行の結果の直下に出す。#2031）。 */
  schemaSync: MutationSchemaSync;
  onExecuted: (result: DbAdminExecuteData) => void | Promise<void>;
}) {
  return (
    <div className="grid gap-block">
      <DbObjectPanelHeader
        icon={Code2}
        title={t("metadataSql.execute.title")}
        action={
          generated ? (
            <StatusBadge icon={false} variant={metadataSourceVariant(generated)} label={metadataSourceLabel(generated)} />
          ) : null
        }
      />

      {loading ? (
        <DbManagementLoadingSkeleton
          idPrefix={`${pageId}-execute-result`}
          ariaLabel={t("metadataSql.execute.loading")}
          variant="detail"
          placement="result"
        />
      ) : (
        <>
          {/* 「SQL 生成」は押すとこの区画へ移るので、生成の失敗は結果の出るここ（読込表示と同じ位置）に出す
              （messaging.md §10.1。#6213）。 */}
          <OperationErrorBanner
            error={detailsError}
            operation={t("metadataSql.error.details")}
            testId={`${pageId}-execute-details-error`}
          />
          <OperationErrorBanner
            error={generateError}
            operation={t("metadataSql.error.generate")}
            testId={`${pageId}-generate-error`}
          />
          {!generated && (
            <EmptyState title={t("metadataSql.execute.emptyTitle")} hint={t("metadataSql.execute.emptyHint")} />
          )}

          <CombinedBanner
            items={[
              generated?.fallback && metadataFallbackItem(pageId, generated),
              warningsBannerItem(generated?.warnings),
              generated?.annotation_overwrites?.length
                ? annotationOverwritesItem(pageId, generated.annotation_overwrites)
                : null,
            ]}
          />

          <StatementRunnerCard
            policy={policy}
            executionBlocked={executionBlocked}
            // 対象情報を取得するまで実行のボタンは押せない。理由はボタンの直上の説明に出す（#2314）。
            executionBlockedHint={t("metadataSql.execute.blockedHint")}
            draftScope={draftScope}
            title={t(MODE_CONFIG[mode].runnerKey)}
            placeholder={t(MODE_CONFIG[mode].placeholderKey)}
            initialSql={generated?.sql}
            resetSignal={resetSignal}
            executeOnly
            framed={false}
            footerProcessing={
              <SchemaSyncNotice
                sync={schemaSync}
                testId={`${pageId}-execute-schema-sync-notice`}
                processingTestId={`${pageId}-execute-schema-refresh-processing`}
              />
            }
            onExecuted={onExecuted}
          />
        </>
      )}
    </div>
  );
}

/**
 * SQL を生成した方式（API の内部値）を利用者向けの文言にする（#962。ビュー管理の #949 と同じ）。
 * AI で作れずに規則ベースにした結果（#1719）は、AI を使わなかった場合と分けて示す。
 */
function metadataSourceLabel(generated: MetadataSqlGenerateData) {
  if (generated.source === "oci_enterprise_ai") {
    return generated.fallback
      ? t("metadataSql.source.partialFallback")
      : t("metadataSql.source.ociEnterpriseAi");
  }
  return generated.fallback
    ? t("metadataSql.source.fallback")
    : t("metadataSql.source.deterministic");
}

function metadataSourceVariant(generated: MetadataSqlGenerateData) {
  if (generated.fallback) return "warning" as const;
  return generated.source === "oci_enterprise_ai" ? ("success" as const) : ("neutral" as const);
}

/**
 * AI で作れずに規則ベース（表・列の名前をそのまま入れた SQL）にしたことを、danger の Banner で出す（#1719。
 * messaging.md §10.3）。1 文目に何が起きたか、次に仮の SQL であることと理由、失敗の内容（理由・出力の上限・
 * 使った token）は「詳細」に畳み、失敗なので開いて出す。
 */
function metadataFallbackItem(pageId: string, generated: MetadataSqlGenerateData): CombinedBannerItem {
  const objects = generated.fallback_objects ?? [];
  const detail = generated.fallback_detail?.trim() ?? "";
  return {
    id: "fallback",
    testId: `${pageId}-ai-fallback`,
    severity: "danger",
    title: objects.length > 0 ? t("metadataSql.fallback.partialTitle") : t("metadataSql.fallback.title"),
    children: (
      <div className="min-w-0 space-y-action">
        <p><MessageText text={t("metadataSql.fallback.body")} /></p>
        {objects.length > 0 ? (
          <p>{t("metadataSql.fallback.objects", { objects: objects.join(", ") })}</p>
        ) : null}
        {generated.fallback_reason ? <p>{generated.fallback_reason}</p> : null}
        <ApiErrorDetailList
          details={detail ? [{ label: t("metadataSql.fallback.detailLabel"), value: detail }] : []}
        />
      </div>
    ),
  };
}

/**
 * 列ごとの値の採取の状態と上書き（#6355）。個人情報と判定した列・「採らない」にした列は値を採らず、AI にも渡さない。
 * 選んだ表の全部の列を 1 つの表に並べ、狭い置き場所では表の中で横にスクロールする（列一覧の表と同じ）。
 */
function SamplingRulesTable({
  pageId,
  objects,
  savingKey,
  onChange,
}: {
  pageId: string;
  objects: MetadataInputObject[];
  savingKey: string;
  onChange: (row: SamplingRow, sampling: ColumnSamplingOverride | null) => void;
}) {
  const rows = useMemo(() => samplingRows(objects), [objects]);
  const columns: Array<DataTableColumn<SamplingRow>> = [
    {
      key: "column",
      header: t("metadataSql.sampling.column"),
      rowHeader: true,
      headerClassName: "w-[30%]",
      className: "break-all font-mono",
      render: (row) => `${row.qualifiedName}.${row.column.column_name}`,
    },
    {
      key: "status",
      header: t("metadataSql.sampling.status"),
      // 最も長い状態の文言（個人情報のため採らない）を切らない幅（表の幅の割合だと 375px の画面で切れる）。
      headerClassName: "w-[12rem]",
      render: (row) => <SamplingStatusBadge row={row} />,
    },
    {
      key: "values",
      header: t("metadataSql.sampling.values"),
      className: "break-words text-fg-muted",
      render: (row) => row.column.sample_values.join(", ") || "-",
    },
    {
      key: "override",
      header: t("metadataSql.sampling.override"),
      headerClassName: "w-[9rem]",
      render: (row) => (
        <SelectField<"default" | ColumnSamplingOverride>
          id={`${pageId}-sampling-${row.key}`}
          label={t("metadataSql.sampling.overrideLabel", { column: `${row.qualifiedName}.${row.column.column_name}` })}
          labelHidden
          size="sm"
          value={row.column.profile?.sampling_override ?? "default"}
          options={[
            { value: "default", label: t("metadataSql.sampling.option.default") },
            { value: "include", label: t("metadataSql.sampling.option.include") },
            { value: "exclude", label: t("metadataSql.sampling.option.exclude") },
          ]}
          disabled={Boolean(savingKey)}
          onValueChange={(value) => onChange(row, value === "default" ? null : value)}
          data-testid={`${pageId}-sampling-override-${row.key}`}
        />
      ),
    },
  ];
  return (
    <section className="grid min-w-0 gap-action" aria-labelledby={`${pageId}-sampling-heading`}>
      <div className="grid gap-text">
        <h3 id={`${pageId}-sampling-heading`} className="text-sm font-semibold text-fg">
          {t("metadataSql.sampling.title")}
        </h3>
        <p className="text-sm text-fg-muted"><MessageText text={t("metadataSql.sampling.hint")} /></p>
      </div>
      <DataTable
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.key}
        tableClassName="w-full min-w-[44rem] table-fixed"
        scrollAriaLabel={t("metadataSql.sampling.scrollLabel")}
        scrollTestId={`${pageId}-sampling-table`}
        stickyHeader
        visibleRows={INFORMATION_TABLE_VISIBLE_ROWS}
        dense
      />
    </section>
  );
}

function SamplingStatusBadge({ row }: { row: SamplingRow }) {
  const profile = row.column.profile;
  const status = profile?.sampling ?? "not_profiled";
  const variant =
    status === "sampled" ? "success" : status === "pii" || status === "excluded" ? "warning" : "neutral";
  return (
    <span className="flex flex-wrap gap-text">
      <StatusBadge icon={false} variant={variant} label={t(`metadataSql.sampling.status.${status}`)} />
      {profile?.complete_values ? (
        <StatusBadge icon={false} variant="info" label={t("metadataSql.sampling.allValues")} />
      ) : null}
      {profile?.is_unique ? <StatusBadge icon={false} variant="neutral" label={t("metadataSql.sampling.unique")} /> : null}
    </span>
  );
}

/** 生成した annotation が既存の値を上書きする所（#6355）。実行の前に確かめられるよう、警告の Banner の中に表で出す。 */
function annotationOverwritesItem(pageId: string, overwrites: AnnotationOverwrite[]): CombinedBannerItem {
  const columns: Array<DataTableColumn<AnnotationOverwrite>> = [
    {
      key: "target",
      header: t("metadataSql.overwrites.target"),
      rowHeader: true,
      headerClassName: "w-[30%]",
      className: "break-all font-mono",
      render: (row) => (row.column_name ? `${row.object_name}.${row.column_name}` : row.object_name),
    },
    {
      key: "name",
      header: t("metadataSql.overwrites.name"),
      headerClassName: "w-[16%]",
      className: "break-all font-mono",
      render: (row) => row.annotation_name,
    },
    {
      key: "current",
      header: t("metadataSql.overwrites.current"),
      className: "break-words text-fg-muted",
      render: (row) => row.current_value || "-",
    },
    {
      key: "proposed",
      header: t("metadataSql.overwrites.proposed"),
      className: "break-words",
      render: (row) => row.proposed_value,
    },
  ];
  return {
    id: "overwrites",
    testId: `${pageId}-annotation-overwrites`,
    severity: "warning",
    title: t("metadataSql.overwrites.title", { count: overwrites.length }),
    children: (
      <div className="grid min-w-0 gap-action">
        <p><MessageText text={t("metadataSql.overwrites.body")} /></p>
        <DataTable
          columns={columns}
          rows={overwrites}
          getRowKey={(row) => `${row.object_name}.${row.column_name}.${row.annotation_name}`}
          tableClassName="w-full min-w-[36rem] table-fixed"
          scrollAriaLabel={t("metadataSql.overwrites.scrollLabel")}
          stickyHeader
          visibleRows={INFORMATION_TABLE_FIXED_VISIBLE_ROWS}
          dense
        />
      </div>
    ),
  };
}

function MetadataTextarea({ label, value, rows }: { label: string; value: string; rows: number }) {
  // 同じ画面に複数並ぶ読み取り専用の欄なので、ラベルと結び付ける id は React で一意に作る。
  const id = useId();
  return <TextareaField id={id} label={label} className="min-w-0" readOnly value={value} rows={rows} monospace width="full" />;
}

function targetItemsFromObjects(items: DbAdminObjectSummary[]) {
  return items.map((item): MetadataTargetItem => {
    const objectType = normalizeMetadataTargetType(item.object_type);
    const qualifiedName = formatDbObjectName(item);
    const target: MetadataSqlTarget = {
      owner: item.owner,
      object_name: item.name,
      object_type: objectType,
    };
    return {
      ...target,
      key: targetKey(target),
      qualifiedName,
      owner: item.owner,
      row_count: item.row_count,
      comment: item.comment,
    };
  });
}

function targetTypeLabel(objectType: MetadataSqlTarget["object_type"]) {
  if (objectType === "materialized_view") return t("metadataSql.targets.type.materializedView");
  return objectType === "view" ? t("metadataSql.targets.type.view") : t("metadataSql.targets.type.table");
}

function targetKey(target: MetadataSqlTarget) {
  const qualifiedName = parseDbAdminObjectTarget(target.object_name, target.owner).qualifiedName;
  return `${target.object_type}:${qualifiedName}`;
}

function targetFromKey(key: string): MetadataSqlTarget | null {
  const [objectType, ...nameParts] = key.split(":");
  const qualifiedName = nameParts.join(":");
  if (!isMetadataTargetType(objectType) || !qualifiedName) return null;
  const target = parseDbAdminObjectTarget(qualifiedName);
  return { owner: target.owner, object_name: target.name, object_type: objectType };
}

function normalizeMetadataTargetType(value: string): MetadataSqlTarget["object_type"] {
  const normalized = value.replace(/[\s_-]+/gu, "_").toLowerCase();
  if (normalized === "materialized_view" || normalized === "materializedview" || normalized === "mview") {
    return "materialized_view";
  }
  return normalized === "view" ? "view" : "table";
}

function isMetadataTargetType(value: string): value is MetadataSqlTarget["object_type"] {
  return value === "table" || value === "view" || value === "materialized_view";
}

function isViewLikeTarget(value: MetadataSqlTarget["object_type"]) {
  return value === "view" || value === "materialized_view";
}
