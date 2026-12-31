import { lazy, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { PageLoadingState, TraceDetailsLabelsProvider } from "@production-ready/ui";
import { NL2SQL_TRACE_DETAILS_LABELS } from "@production-ready/system-settings/sql-screens/chatProgress";
import { KeepAlivePages, type KeepAlivePage } from "@production-ready/system-settings/sql-screens/components/KeepAlivePages";
import { WorkspaceBoundary, WorkspaceDraftWarning } from "@production-ready/system-settings/sql-screens/components/WorkspaceState";
import { apiGet } from "@production-ready/system-settings/sql-screens/lib/api";
import { useAuth } from "@production-ready/system-settings/sql-screens/lib/permissions";
import { SchemaRefreshCoordinator } from "@production-ready/system-settings/sql-screens/SchemaRefreshCoordinator";

import { MENU_PERMISSIONS } from "@/lib/permissions";
import { APP_ROUTES } from "@/lib/routes";
import { t } from "@/lib/i18n";

const Nl2SqlWorkbench = lazy(() =>
  import("@production-ready/system-settings/sql-screens/Nl2SqlWorkbench").then((module) => ({ default: module.Nl2SqlWorkbench }))
);
const DirectSqlPage = lazy(() =>
  import("@production-ready/system-settings/sql-screens/pages/DirectSqlPage").then((module) => ({ default: module.DirectSqlPage }))
);
const SqlToQuestionPage = lazy(() =>
  import("@production-ready/system-settings/sql-screens/pages/SqlToQuestionPage").then((module) => ({ default: module.SqlToQuestionPage }))
);

const PAGES: readonly KeepAlivePage[] = [
  { path: APP_ROUTES.query, permission: MENU_PERMISSIONS.query, element: <Nl2SqlWorkbench /> },
  { path: APP_ROUTES.directSql, permission: MENU_PERMISSIONS.directSql, element: <DirectSqlPage /> },
  { path: APP_ROUTES.sqlToQuestion, permission: MENU_PERMISSIONS.sqlToQuestion, element: <SqlToQuestionPage /> },
];

/** 下書きの区切り。NL2SQL の画面と同じ値にするため、NL2SQL の API から読む（Agent の `context_id` とは作り方が違う）。 */
function useSqlContextId() {
  // 一度決めた区切りは変えない（変わると 3 画面が作り直され、入力・結果・実行中の処理の追跡が消える）。
  const [contextId, setContextId] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ["nl2sql", "database-context"],
    queryFn: ({ signal }) => apiGet<{ context_id?: string }>("/api/ready/database", { signal, timeoutMs: 10_000 }),
    enabled: contextId === null,
    retry: 1,
    staleTime: Infinity,
  });
  // 読めないときも画面は開く（画面ごとの失敗と再試行を出す）。
  if (contextId === null && !query.isPending) setContextId(query.data?.context_id || "legacy");
  return contextId;
}

/**
 * 「AI 活用」の NL2SQL の 3 画面（#7519。D-7516）。NL2SQL の App と同じ枠で包み、一度開いた画面は離れても残す
 * （実行中の処理と結果を保つ）。
 */
export function SqlScreens() {
  const { hasPermission } = useAuth();
  const contextId = useSqlContextId();
  const loading = <PageLoadingState label={t("app.route.loading")} operationKey="route-loading" testId="route-loading" />;
  if (contextId === null) return loading;
  return (
    <TraceDetailsLabelsProvider labels={NL2SQL_TRACE_DETAILS_LABELS}>
      <SchemaRefreshCoordinator discoveryEnabled={hasPermission("nl2sql.schema.read")}>
        <WorkspaceBoundary contextId={contextId}>
          <WorkspaceDraftWarning />
          <KeepAlivePages pages={PAGES} serviceName="production-ready-agent" loading={loading} />
        </WorkspaceBoundary>
      </SchemaRefreshCoordinator>
    </TraceDetailsLabelsProvider>
  );
}
