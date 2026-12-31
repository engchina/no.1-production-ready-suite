import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Database, HardDrive, RefreshCw, Server, SlidersHorizontal, SquareTerminal, type LucideIcon } from "lucide-react";
import {
  MessageText,
  notifyRefreshSuccess,
  Banner,
  CombinedBanner,
  ButtonLink,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Skeleton,
  PageHeader,
  StatusBadge,
  PageBody,
  TimedLoadingState,
  useActionPending,
} from "@production-ready/ui";
import { agentApi, type RuntimeStorageStatus } from "@/lib/api";
import { QueryState } from "@/components/ListViews";
import { storageFixKey, storageReasonKey, useRuntimeStorage } from "@/components/system/StorageNotice";
import { t } from "@/lib/i18n";
import { MENU_PERMISSIONS } from "@/lib/permissions";
import { canOpenRoute } from "@/lib/route-permissions";
import { APP_ROUTES } from "@/lib/routes";
import { useAuth } from "@/components/security/AuthProvider";
import { SANDBOX_QUERY_KEY, SandboxCard } from "@/pages/runtimes/SandboxCard";

/** 保存先をデータベースにする設定（agent/backend/.env。既定の auto なら要らない。#764 / #839）。 */
const PERSISTENT_STORAGE_SETTING = "AGENT_RUNTIME_REPOSITORY_BACKEND=oracle_checkpoint";

/**
 * Runtime（組み込み Runtime の状態。#754）。業務 Agent は Control Plane の中の OpenAI Agents SDK で実行し、
 * モデルは「システム設定 > モデル」の OCI Enterprise AI を使う。外部 Runtime の登録・Docker の操作は無い。
 */

// 375px の暗黙の列も sm 以上の値の列も minmax(0,1fr) にし、改行の機会の無い長い値をカードの中で折り返す（#4801）。
const RUNTIME_FACTS_CLASS =
  "grid grid-cols-[minmax(0,1fr)] gap-x-section gap-y-action text-sm sm:grid-cols-[max-content_minmax(0,1fr)] [&_dd]:min-w-0 [&_dd]:[overflow-wrap:anywhere]";
export function RuntimesPage() {
  const { hasPermission } = useAuth();
  const status = useQuery({ queryKey: ["runtime-status"], queryFn: agentApi.getRuntimeStatus });
  const storage = useRuntimeStorage();
  // OCI への確認があり遅いことがあるので、ほかの 2 枚のカードを待たせない（#5128）。
  const sandbox = useQuery({ queryKey: SANDBOX_QUERY_KEY, queryFn: agentApi.getSandbox });
  // 「最新情報を取得」は押した取り直しの間だけ回す（定期の取り直し・他の操作の後の invalidate・条件の切り替えでは回さない。#819）。
  const manualRefresh = useActionPending();
  const data = status.data;
  // 実行環境と保存先は同じ時に読み込む。経過時間は 1 か所だけにし、2 つのカードの形で寸法を予約する（#4649）。
  const initialLoading = status.isLoading || storage.isLoading;
  return (
    <>
      <PageHeader
        title={t("nav.runtimes")}
        actions={[
          {
            // 外部の状態（モデルの設定）の再確認。ページツールなので utility（buttons.md §5）。文言は製品のまま。
            id: "refresh",
            kind: "utility",
            label: t("runtime.refresh"),
            icon: RefreshCw,
            loading: manualRefresh.pending,
            onClick: () => void manualRefresh.track(() => notifyRefreshSuccess(
              t("common.action.refreshed"), status.refetch(), storage.refetch(), sandbox.refetch(),
            )),
          },
        ]}
      />
      <PageBody>
        {initialLoading ? (
          <TimedLoadingState label={t("loading.runtimes")} testId="runtimes-loading">
            <div className="space-y-section">
              <RuntimeCardSkeleton
                icon={Server}
                title={t("runtime.builtin.title")}
                terms={[
                  t("runtime.builtin.sdk"),
                  t("runtime.builtin.provider"),
                  t("runtime.builtin.defaultModel"),
                  t("runtime.builtin.models"),
                ]}
                testId="builtin-runtime-card-skeleton"
              />
              <RuntimeCardSkeleton
                icon={HardDrive}
                title={t("storage.card.title")}
                terms={[t("storage.card.backend"), t("storage.card.database")]}
                testId="runtime-storage-card-skeleton"
              />
            </div>
          </TimedLoadingState>
        ) : (
          <>
            <QueryState query={status} loadingLabel={t("loading.runtimes")} skeleton={null}>
              {data ? (
                <Card className="min-w-0" data-testid="builtin-runtime-card">
                  <CardHeader className="flex-row items-start justify-between gap-block">
                    <div className="min-w-0">
                      <CardTitle className="flex items-center gap-action">
                        <Server size={20} aria-hidden />
                        {t("runtime.builtin.title")}
                      </CardTitle>
                    </div>
                    <StatusBadge
                      variant={data.ready ? "success" : "warning"}
                      label={data.ready ? t("runtime.builtin.ready") : t("runtime.builtin.notReady")}
                    />
                  </CardHeader>
                  <CardContent>
                    <dl className={RUNTIME_FACTS_CLASS}>
                      <dt className="text-fg-muted">{t("runtime.builtin.sdk")}</dt>
                      <dd className="break-words">
                        <code>{`${data.sdk} ${data.sdk_version}`}</code>
                      </dd>
                      <dt className="text-fg-muted">{t("runtime.builtin.provider")}</dt>
                      <dd>{data.model_provider}</dd>
                      <dt className="text-fg-muted">{t("runtime.builtin.defaultModel")}</dt>
                      <dd className={data.model_id ? "break-words font-mono" : "break-words"}>{data.model_id || t("runtime.builtin.modelUnset")}</dd>
                      <dt className="text-fg-muted">{t("runtime.builtin.models")}</dt>
                      <dd className="break-words">
                        {data.models.length
                          ? data.models.map((model) => model.display_name).join("、")
                          : t("runtime.builtin.modelsEmpty")}
                      </dd>
                    </dl>
                    {!data.ready ? (
                      // 実行できない理由と、直す場所を出す（モデルの設定はシステム設定の権限がある利用者だけが開ける）。
                      <Banner severity="warning" title={t("runtime.builtin.notReadyTitle")}>
                        <div className="space-y-block">
                          <p><MessageText text={data.message ?? t("runtime.builtin.notReadyDefault")} /></p>
                          {hasPermission(MENU_PERMISSIONS.settingsModel) ? (
                            <ButtonLink
                              to={APP_ROUTES.settingsModel}
                              linkComponent={Link}
                              size="sm"
                              icon={SlidersHorizontal}
                              testId="builtin-runtime-open-model-settings"
                            >
                              {t("runtime.builtin.openModelSettings")}
                            </ButtonLink>
                          ) : (
                            <p className="text-fg-muted">{t("runtime.builtin.askAdmin")}</p>
                          )}
                        </div>
                      </Banner>
                    ) : null}
                  </CardContent>
                </Card>
              ) : null}
            </QueryState>
            <QueryState query={storage} loadingLabel={t("loading.runtimes")} skeleton={null}>
              {storage.data ? <StorageCard status={storage.data} /> : null}
            </QueryState>
            <QueryState
              query={sandbox}
              loadingLabel={t("loading.runtimes")}
              skeleton={
                <RuntimeCardSkeleton
                  icon={SquareTerminal}
                  title={t("sandbox.title")}
                  terms={[]}
                  testId="sandbox-card-skeleton"
                />
              }
            >
              {sandbox.data ? <SandboxCard data={sandbox.data} /> : null}
            </QueryState>
          </>
        )}
      </PageBody>
    </>
  );
}

/**
 * 保存先（#839）。業務 Agent・スキル・MCP 接続・実行などが再起動の後も残るかを StatusBadge で出し
 * （messaging.md §10.2）、残らないときは理由と直し方を warning の Banner で出す（§3.4）。
 * 他の画面の案内（`NonPersistentStorageNotice`）はここへ案内する。
 */
function StorageCard({ status }: { status: RuntimeStorageStatus }) {
  const { hasPermission } = useAuth();
  const canOpenDatabase = canOpenRoute(APP_ROUTES.settingsDatabase, hasPermission);
  // 起動時の読み込みの結果（#853）。古いバックエンドは返さないので 0 とみなす。
  const repairedRuns = status.repaired_runs ?? 0;
  const skippedRuns = status.skipped_runs ?? 0;
  const skippedAgents = status.skipped_agents ?? 0;
  return (
    <Card className="min-w-0" data-testid="runtime-storage-card">
      <CardHeader className="flex-row items-start justify-between gap-block">
        <div className="min-w-0">
          <CardTitle className="flex items-center gap-action">
            <HardDrive size={20} aria-hidden />
            {t("storage.card.title")}
          </CardTitle>
        </div>
        <StatusBadge
          variant={status.persistent ? "success" : "warning"}
          label={status.persistent ? t("storage.card.persistent") : t("storage.card.notPersistent")}
        />
      </CardHeader>
      <CardContent>
        <dl className={RUNTIME_FACTS_CLASS}>
          <dt className="text-fg-muted">{t("storage.card.backend")}</dt>
          <dd data-testid="runtime-storage-backend">{t(`storage.backend.${status.backend}`)}</dd>
          <dt className="text-fg-muted">{t("storage.card.database")}</dt>
          <dd>
            {status.database_configured
              ? t("storage.card.databaseConfigured")
              : t("storage.card.databaseNotConfigured")}
          </dd>
          {repairedRuns > 0 ? (
            <>
              <dt className="text-fg-muted">{t("storage.card.repairedRuns")}</dt>
              <dd data-testid="runtime-storage-repaired">
                <p>{t("storage.card.count", { count: repairedRuns })}</p>
                <p className="text-fg-muted"><MessageText text={t("storage.card.repairedRunsHint")} /></p>
              </dd>
            </>
          ) : null}
        </dl>
        {/* 保存先の案内は保存先のカードの 1 つの枠（読み込めなかった記録と保存しないことを並べる。messaging.md §3.4.3。#5183）。 */}
        <CombinedBanner
          items={[
            skippedRuns + skippedAgents > 0
              ? {
                  id: "skipped",
                  severity: "warning",
                  title: t("storage.skipped.title"),
                  children: (
                    <div className="space-y-action" data-testid="runtime-storage-skipped">
                      <p><MessageText text={t("storage.skipped.body", { runs: skippedRuns, agents: skippedAgents })} /></p>
                      <p><MessageText text={t("storage.skipped.fix")} /></p>
                    </div>
                  ),
                }
              : null,
            !status.persistent
              ? {
                  id: "not-persistent",
                  severity: "warning",
                  title: t("storage.notice.title"),
                  action:
                    status.reason === "database_not_configured" && canOpenDatabase ? (
                      <ButtonLink
                        to={APP_ROUTES.settingsDatabase}
                        linkComponent={Link}
                        size="sm"
                        icon={Database}
                        testId="runtime-storage-open-database-settings"
                      >
                        {t("storage.fix.openDatabaseSettings")}
                      </ButtonLink>
                    ) : undefined,
                  children: (
                    <div className="space-y-action" data-testid="runtime-storage-fix">
                      <p><MessageText text={t(storageReasonKey(status))} /></p>
                      <p><MessageText text={t(storageFixKey(status))} /></p>
                      {/* 既定（auto）なら設定は要らない。メモリなどを明示しているときだけ、直す値を出す。 */}
                      {status.configured_backend !== "auto" && status.reason !== "restart_required" ? (
                        <p className="flex flex-wrap items-baseline gap-x-action gap-y-text">
                          <span>{t("storage.fix.setting")}</span>
                          <code className="break-all font-mono">{PERSISTENT_STORAGE_SETTING}</code>
                        </p>
                      ) : null}
                    </div>
                  ),
                }
              : null,
          ]}
        />
      </CardContent>
    </Card>
  );
}

/**
 * 実行環境・保存先のカードの形（#4649）。見出し（題名・説明）と項目名は決まった文なのでそのまま出し、
 * 読み込んで決まる右の状態と値だけを Skeleton にする（文字の行の高さ 1lh で、読み込み後のカードと同じ高さ）。
 */
function RuntimeCardSkeleton({
  icon: Icon,
  title,
  terms,
  testId,
}: {
  icon: LucideIcon;
  title: string;
  /** 項目名（`dt`）の文。 */
  terms: string[];
  testId?: string;
}) {
  return (
    <Card className="min-w-0" aria-hidden="true" data-skeleton="card" data-testid={testId}>
      <CardHeader className="flex-row items-start justify-between gap-block">
        <div className="min-w-0">
          <CardTitle className="flex items-center gap-action">
            <Icon size={20} aria-hidden />
            {title}
          </CardTitle>
        </div>
        <Skeleton className="h-[1lh] w-24 shrink-0 text-sm" />
      </CardHeader>
      <CardContent>
        <dl className={RUNTIME_FACTS_CLASS}>
          {terms.map((term, row) => (
            <div key={term} className="contents">
              <dt className="text-fg-muted">{term}</dt>
              <dd>
                <Skeleton className={row % 2 === 0 ? "h-[1lh] w-1/2" : "h-[1lh] w-2/3"} />
              </dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  );
}
