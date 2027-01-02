import { WarningsBanner } from "@/components/WarningsBanner";
import { useEffect, useRef, useState } from "react";
import { Eye, RefreshCw, Sparkles } from "lucide-react";

import {
  CodeBlock,
  MessageText,
  apiErrorMessage,
  Banner,
  Button,
  Disclosure,
  StatusBadge,
  ContentActionBar,
  Skeleton,
  TextareaField,
  TimedLoadingState,
} from "@production-ready/ui";

import { apiPost } from "@/lib/api";
import { t } from "@/lib/i18n";
import { DbObjectManagementPage } from "../components/DbObjectManagementPage";
import { formatDbObjectName } from "../components/DbObjectManagementShared";
import type { DbAdminJoinWhereData, DbAdminJoinWherePromptProfile, DbAdminObjectDetail } from "../types";
import { useDbObjectManagement } from "../useDbObjectManagement";

const JOIN_WHERE_PROMPT_PROFILE: DbAdminJoinWherePromptProfile = "sql_structure";
const JOIN_WHERE_OUTPUT_SCOPE_KEYS = ["join", "where", "structure"] as const;

function joinWherePromptProfileLabel() {
  return t("viewMgmt.joinWhere.profile.sqlStructure");
}

function joinWhereSourceLabel(source: string) {
  return source === "oci_enterprise_ai"
    ? t("viewMgmt.joinWhere.source.ociEnterpriseAi")
    : t("viewMgmt.joinWhere.source.deterministic");
}

function ViewJoinWherePanel({
  detail,
  result,
  loading,
  ddlLoading,
  ddlError,
  extractError,
  onExtract,
  onRetryDdl,
}: {
  detail: DbAdminObjectDetail | null;
  result: DbAdminJoinWhereData | null;
  loading: boolean;
  ddlLoading: boolean;
  ddlError: string;
  /** 抽出の失敗。抽出のボタンの直下に出す（messaging.md §10.1、#724）。 */
  extractError: string;
  onExtract: () => void;
  onRetryDdl: () => void;
}) {
  const ddlStatusId = "view-join-where-ddl-status";
  const ddlReady = Boolean(detail?.ddl);
  const ddlStatus = !detail
    ? t("viewMgmt.joinWhere.ddlStatus.noView")
    : ddlLoading
      ? t("viewMgmt.joinWhere.ddlStatus.loading")
      : ddlError
        ? t("viewMgmt.joinWhere.ddlStatus.failed", { message: ddlError })
        : ddlReady
          ? t("viewMgmt.joinWhere.ddlStatus.ready")
          : t("viewMgmt.joinWhere.ddlStatus.missing");

  return (
    <div className="grid gap-block">
      <section
        aria-label={t("viewMgmt.joinWhere.advancedSettings")}
        className="grid gap-block"
        data-testid="view-join-where-advanced-settings"
      >
        <div className="flex flex-wrap items-start justify-between gap-block">
          <h3 className="min-w-0 text-sm font-semibold text-fg">
            {t("viewMgmt.joinWhere.advancedSettings")}
          </h3>
          <StatusBadge icon={false} variant="info" label={joinWherePromptProfileLabel()} />
        </div>
        <div className="grid gap-action rounded-md border border-border bg-surface p-frame">
          <p className="text-sm font-medium text-fg">
            {t("viewMgmt.joinWhere.profileLabel")}
          </p>
          <div
            role="list"
            className="flex flex-wrap gap-action"
            aria-label={t("viewMgmt.joinWhere.outputScope")}
          >
            {JOIN_WHERE_OUTPUT_SCOPE_KEYS.map((scope) => (
              <span
                key={scope}
                data-surface-tint="info"
                role="listitem"
                className="inline-flex min-h-8 items-center rounded-full border border-info-border bg-info-subtle px-frame text-xs font-medium text-info-fg"
              >
                {t(`viewMgmt.joinWhere.outputScope.${scope}`)}
              </span>
            ))}
          </div>
        </div>
      </section>

      <ContentActionBar
        ariaLabel={t("viewMgmt.joinWhere.actions")}
        title={t("viewMgmt.joinWhere.ddlStatus.title")}
        description={
          <span
            id={ddlStatusId}
            className={ddlError ? "text-warning-fg" : undefined}
            aria-live={ddlLoading || ddlError ? "polite" : undefined}
          >
            <MessageText text={ddlStatus} />
          </span>
        }
        actionsClassName="w-full sm:w-auto"
        testId="view-join-where-actions"
      >
        {detail && ddlError ? (
          <Button
            type="button"
            variant="secondary"
            size="lg"
            className="w-full sm:w-auto"
            disabled={ddlLoading}
            onClick={onRetryDdl} icon={RefreshCw}>
            <span>{t("viewMgmt.joinWhere.ddlRetry")}</span>
          </Button>
        ) : null}
        <Button
          type="button"
          variant="secondary"
          size="lg"
          className="w-full sm:w-auto"
          loading={loading}
          disabled={!ddlReady || ddlLoading}
          aria-describedby={ddlStatusId}
          onClick={onExtract} icon={Sparkles}>
          <span>{t("viewMgmt.joinWhere.extract")}</span>
        </Button>
      </ContentActionBar>

      {!loading && extractError ? <Banner severity="danger">{extractError}</Banner> : null}
      {loading ? (
        // 抽出の結果（方式の印・JOIN と WHERE の 5 行の欄・構造の分析の開閉）の形の Skeleton。汎用の詳細の形は結果より
        // 大幅に高く、読み込み後に領域が縮むので使わない（#4649）。
        <TimedLoadingState
          label={t("viewMgmt.joinWhere.loading")}
          placement="result"
          testId="view-join-where-result-detail-skeleton"
        >
          <div className="grid gap-block" aria-hidden="true">
            <Skeleton className="h-6 w-64 max-w-full" />
            <div className="grid gap-block lg:grid-cols-2">
              {[0, 1].map((field) => (
                <div key={field} className="grid gap-action">
                  <Skeleton className="h-5 w-32" />
                  <Skeleton className="h-34" />
                </div>
              ))}
            </div>
            <Skeleton className="h-10" />
          </div>
        </TimedLoadingState>
      ) : result ? (
        <section className="grid gap-block border-t border-border pt-block text-sm" aria-label={t("viewMgmt.joinWhere.result")}>
          <div className="flex flex-wrap gap-action">
            {/* 抽出の方式は API の内部値（oci_enterprise_ai / deterministic）を出さず、文言で出す（#934）。 */}
            <StatusBadge
              icon={false}
              variant={result.source === "oci_enterprise_ai" ? "success" : "neutral"}
              label={joinWhereSourceLabel(result.source)}
            />
            <StatusBadge
              icon={false}
              variant="info"
              label={joinWherePromptProfileLabel()}
            />
          </div>
          <WarningsBanner warnings={result.warnings} />
          <div className="grid gap-block lg:grid-cols-2">
            <TextareaField
              id="view-join-where-join-result"
              label={t("viewMgmt.joinWhere.join")}
              readOnly
              value={result.join_text}
              rows={5}
              monospace
              width="full"
            />
            <TextareaField
              id="view-join-where-where-result"
              label={t("viewMgmt.joinWhere.where")}
              readOnly
              value={result.where_text}
              rows={5}
              monospace
              width="full"
            />
          </div>
          {result.structure_markdown ? (
            <Disclosure summary={t("viewMgmt.joinWhere.structureResult")}>
              <CodeBlock language="markdown" label={t("viewMgmt.joinWhere.structureResult")}>
                {result.structure_markdown}
              </CodeBlock>
            </Disclosure>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

export function ViewManagementPage() {
  // 進行中の操作（出力・削除・条件の抽出）の名前。同時に 1 つだけ。
  const [operation, setOperation] = useState("");
  const [joinWhere, setJoinWhere] = useState<DbAdminJoinWhereData | null>(null);
  const [joinWhereError, setJoinWhereError] = useState("");
  const joinWhereRequest = useRef(0);
  useEffect(() => () => { joinWhereRequest.current += 1; }, []);
  const autoJoinWhereDdlName = useRef("");
  const management = useDbObjectManagement({
    kind: "view",
    collectionPath: "/api/nl2sql/db-admin/views",
    dropPath: "/api/nl2sql/db-admin/drop-view",
    listErrorKey: "viewMgmt.error.load",
    detailError: t("viewMgmt.error.detail"),
    exportError: t("viewMgmt.error.export"),
    dropSuccess: (name) => t("viewMgmt.drop.success", { name }),
    operation,
    setOperation,
    // 抽出の途中なら止め、前のビューの抽出の結果と失敗を消す（messaging.md §10.4）。
    onDetailRestart: () => {
      joinWhereRequest.current += 1;
      setOperation((current) => current === "join-where" ? "" : current);
      autoJoinWhereDdlName.current = "";
      setJoinWhere(null);
      setJoinWhereError("");
    },
  });
  const { detailTab } = management;
  const { detail, ddlLoading, ddlError, loadDdl } = management.detailRequest;

  // loadDdl は detail を deps に持つ useCallback なので、detail が変わるたびに作り直される。
  // deps を detail?.name / detail?.ddl から detail に広げても、発火の条件は元と同じ。
  useEffect(() => {
    // JOIN・WHERE 条件のタブを開いたら、抽出に要る DDL を後追いで取る（#4645。詳細のタブに移した）。
    if (
      detailTab !== "joinWhere" ||
      !detail ||
      detail.ddl ||
      ddlLoading ||
      ddlError ||
      autoJoinWhereDdlName.current === formatDbObjectName(detail)
    ) {
      return;
    }
    autoJoinWhereDdlName.current = formatDbObjectName(detail);
    void loadDdl(formatDbObjectName(detail));
  }, [
    detailTab,
    detail,
    ddlLoading,
    ddlError,
    loadDdl,
  ]);

  const extractJoinWhere = async () => {
    if (!detail?.ddl || operation === "join-where") return;
    const sequence = ++joinWhereRequest.current;
    setOperation("join-where");
    setJoinWhereError("");
    setJoinWhere(null);
    try {
      const result = await apiPost<DbAdminJoinWhereData>("/api/nl2sql/db-admin/extract-join-where", {
          ddl: detail.ddl,
          prompt_profile: JOIN_WHERE_PROMPT_PROFILE,
        });
      if (sequence === joinWhereRequest.current) setJoinWhere(result);
    } catch (err) {
      if (sequence === joinWhereRequest.current) {
        setJoinWhereError(apiErrorMessage(err, t("viewMgmt.error.extract")));
      }
    } finally {
      if (sequence === joinWhereRequest.current) setOperation("");
    }
  };

  return (
    <DbObjectManagementPage
      management={management}
      icon={Eye}
      labels={{
        title: t("nav.viewManagement"),
        backToList: t("viewMgmt.action.backToList"),
        headerActions: t("viewMgmt.tabs.label"),
        listRegion: t("viewMgmt.workspace.label"),
        detailRegion: t("viewMgmt.detail.label"),
        taskRegion: t("viewMgmt.toolbar.taskPanel"),
        refreshing: t("viewMgmt.workspace.refreshing"),
        retryHint: t("viewMgmt.error.retryHint"),
        list: {
          title: t("viewMgmt.list.title"),
          comment: t("viewMgmt.grid.comment"),
          actions: t("viewMgmt.grid.actions"),
          loading: t("viewMgmt.list.loading"),
          emptyTitle: t("viewMgmt.list.emptyTitle"),
          emptyHint: t("viewMgmt.list.emptyHint"),
          noResultsTitle: t("viewMgmt.list.noResultsTitle"),
          noResultsHint: t("viewMgmt.list.noResultsHint"),
          objectName: t("viewMgmt.grid.viewName"),
          rows: t("viewMgmt.grid.rows"),
          owner: t("viewMgmt.grid.owner"),
          showObject: (name) => t("viewMgmt.grid.showView", { name }),
        },
        detail: {
          actions: t("viewMgmt.grid.actions"),
          loading: t("viewMgmt.detail.loading"),
          ddlLoading: t("viewMgmt.detail.ddlLoading"),
          tabsLabel: t("viewMgmt.detailTabs.label"),
          columns: t("viewMgmt.detailTabs.columns"),
          ddl: t("viewMgmt.detailTabs.ddl"),
          export: t("viewMgmt.export"),
          drop: t("viewMgmt.grid.drop"),
        },
        dropError: t("viewMgmt.error.drop"),
        drop: {
          title: t("viewMgmt.dropDialog.title"),
          subtitle: t("viewMgmt.dropDialog.subtitle"),
          close: t("viewMgmt.dropDialog.close"),
          target: t("viewMgmt.dropDialog.target"),
          executeTitle: t("viewMgmt.dropDialog.executeTitle"),
          executeHint: t("viewMgmt.dropDialog.executeHint"),
          cancel: t("viewMgmt.dropDialog.cancel"),
          run: t("viewMgmt.drop.run"),
        },
        create: {
          title: t("viewMgmt.create.title"),
          description: t("viewMgmt.create.note"),
          placeholder: t("viewMgmt.create.placeholder"),
          steps: t("viewMgmt.create.steps"),
          stepSql: t("viewMgmt.create.stepSql"),
          stepExecute: t("viewMgmt.create.stepExecute"),
          executeTitle: t("viewMgmt.create.executeTitle"),
        },
      }}
      // JOIN・WHERE 条件の抽出は、選んだビューの詳細のタブ（#4645。以前は PageHeader の操作で、先に一覧で
      // ビューを選んでおく必要があった）。
      extraTabs={[
        {
          id: "joinWhere",
          label: t("viewMgmt.detailTabs.joinWhere"),
          icon: Sparkles,
          content: (
            <ViewJoinWherePanel
              detail={detail}
              result={joinWhere}
              loading={operation === "join-where"}
              ddlLoading={ddlLoading}
              ddlError={ddlError}
              extractError={joinWhereError}
              onExtract={() => void extractJoinWhere()}
              onRetryDdl={() => {
                autoJoinWhereDdlName.current = "";
                management.loadDdl();
              }}
            />
          ),
        },
      ]}
    />
  );
}
