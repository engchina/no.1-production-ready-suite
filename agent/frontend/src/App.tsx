import { lazy, Suspense, useState, type ReactNode } from "react";
import { Navigate, Outlet, Route, Routes, useLocation, useParams } from "react-router-dom";

import { AppShell, PageBody, PageHeader, PageLoadingState, RenderErrorBoundary } from "@production-ready/ui";
import { AuditLogPage, QuestionTemplatesPage, RequireAuth, useForbiddenRedirect, usePageViewRecorder } from "@production-ready/system-settings";
import { ChatPage, questionTemplatesApi } from "@production-ready/system-settings/agent-chat";

import { AppSidebar } from "@/components/layout/AppSidebar";
import { ForbiddenPage, LoginPage, PasswordChangePage } from "@/components/security/AuthPages";
import { agentIdentityKey, useAuth } from "@/components/security/AuthProvider";
import { CapabilityGate } from "@/components/security/CapabilityGate";
import { DatabaseGate } from "@/components/system/DatabaseGate";
import { useCapabilities, type AgentCapabilities } from "@/lib/permissions";
import { canOpenRoute, defaultEntryRoute, firstAllowedRoute, routeRequiredPermissions } from "@/lib/route-permissions";
import { APP_ROUTES } from "@/lib/routes";
import { SQL_SCREEN_PATHS } from "@production-ready/system-settings/sql-screens/lib/screen-paths";
import { auditLogApi, recordPageView } from "@/lib/security-api";
import { t, type I18nKey } from "@/lib/i18n";

// 画面は route ごとに分けて読む（NL2SQL と同じ。#818）。最初に開いた画面のコードだけを読み、残りは移動したときに読む。
// チャットは、部品をほかの画面と共有していて分けられないので、初めから読む（#7352）。
const AccountRoute = lazy(() =>
  import("@/components/security/AccountPage").then((module) => ({ default: module.AccountRoute }))
);
const SecurityPermissionsPage = lazy(() =>
  import("@/components/security/SecurityPermissionsPage").then((module) => ({ default: module.SecurityPermissionsPage }))
);
const SecurityApiKeysPage = lazy(() =>
  import("@/components/security/SecurityApiKeysPage").then((module) => ({ default: module.SecurityApiKeysPage }))
);
const SecurityRolesPage = lazy(() =>
  import("@/components/security/SecurityRolesPage").then((module) => ({ default: module.SecurityRolesPage }))
);
const SecurityUsersPage = lazy(() =>
  import("@/components/security/SecurityUsersPage").then((module) => ({ default: module.SecurityUsersPage }))
);
const DatabaseSettingsClient = lazy(() =>
  import("@/components/settings/DatabaseSettingsClient").then((module) => ({ default: module.DatabaseSettingsClient }))
);
const SystemTablesCard = lazy(() =>
  import("@/components/settings/SystemTablesCard").then((module) => ({ default: module.SystemTablesCard }))
);
const AppearanceSettings = lazy(() =>
  import("@/components/settings/AppearanceSettings").then((module) => ({ default: module.AppearanceSettings }))
);
const ModelSettingsClient = lazy(() =>
  import("@/components/settings/ModelSettingsClient").then((module) => ({ default: module.ModelSettingsClient }))
);
const OciSettingsClient = lazy(() =>
  import("@/components/settings/OciSettingsClient").then((module) => ({ default: module.OciSettingsClient }))
);
const AnswerNoticeSettingsClient = lazy(() =>
  import("@/components/settings/AnswerNoticeSettingsClient").then((module) => ({ default: module.AnswerNoticeSettingsClient }))
);
const GuardrailSettingsClient = lazy(() =>
  import("@/components/settings/GuardrailSettingsClient").then((module) => ({default: module.GuardrailSettingsClient})),
);
const TraceRecordingSettingsClient = lazy(() =>
  import("@/components/settings/TraceRecordingSettingsClient").then((module) => ({default: module.TraceRecordingSettingsClient})),
);
const ChatAttachmentSettingsClient = lazy(() =>
  import("@/components/settings/ChatAttachmentSettingsClient").then((module) => ({
    default: module.ChatAttachmentSettingsClient,
  }))
);
const UploadStorageSettingsClient = lazy(() =>
  import("@/components/settings/UploadStorageSettingsClient").then((module) => ({ default: module.UploadStorageSettingsClient }))
);
const FeedbackPage = lazy(() =>
  import("@/pages/FeedbackPage").then((module) => ({ default: module.FeedbackPage }))
);
const AutomationsPage = lazy(() =>
  import("@/pages/AutomationsPage").then((module) => ({ default: module.AutomationsPage }))
);
const EvaluationPage = lazy(() =>
  import("@/pages/EvaluationPage").then((module) => ({ default: module.EvaluationPage }))
);
const UsagePage = lazy(() =>
  import("@/pages/UsagePage").then((module) => ({ default: module.UsagePage }))
);
const AgentsPage = lazy(() =>
  import("@/pages/agents/AgentsPage").then((module) => ({ default: module.AgentsPage }))
);
const ApprovalsPage = lazy(() =>
  import("@/pages/approvals/ApprovalsPage").then((module) => ({ default: module.ApprovalsPage }))
);
const McpConnectionsPage = lazy(() =>
  import("@/pages/settings/McpConnectionsPage").then((module) => ({ default: module.McpConnectionsPage }))
);
const RuntimesPage = lazy(() =>
  import("@/pages/runtimes/RuntimesPage").then((module) => ({ default: module.RuntimesPage }))
);
const RunsPage = lazy(() =>
  import("@/pages/runs/RunsPage").then((module) => ({ default: module.RunsPage }))
);
const SkillsPage = lazy(() =>
  import("@/pages/skills/SkillsPage").then((module) => ({ default: module.SkillsPage }))
);
const ToolPolicySettingsPage = lazy(() =>
  import("@/pages/settings/ToolPolicySettingsPage").then((module) => ({ default: module.ToolPolicySettingsPage }))
);
const ToolsPage = lazy(() =>
  import("@/pages/tools/ToolsPage").then((module) => ({ default: module.ToolsPage }))
);

// 「AI 活用」の RAG の画面（#7518）。
const RagScreenLayout = lazy(() =>
  import("@/pages/RagScreenLayout").then((module) => ({ default: module.RagScreenLayout }))
);
const SearchClient = lazy(() =>
  import("@production-ready/system-settings/rag-screens/search/SearchClient").then((module) => ({ default: module.SearchClient }))
);
const WikiSearchClient = lazy(() =>
  import("@production-ready/system-settings/rag-screens/wiki-search/WikiSearchClient").then((module) => ({ default: module.WikiSearchClient }))
);
const GraphSearchClient = lazy(() =>
  import("@production-ready/system-settings/rag-screens/graph-search/GraphSearchClient").then((module) => ({ default: module.GraphSearchClient }))
);
const PersonalDocumentsClient = lazy(() =>
  import("@production-ready/system-settings/rag-screens/personal-documents/PersonalDocumentsClient").then((module) => ({
    default: module.PersonalDocumentsClient,
  }))
);
const PersonalDocumentDetailPage = lazy(() =>
  import("@production-ready/system-settings/rag-screens/personal-documents/PersonalDocumentDetailPage").then((module) => ({
    default: module.PersonalDocumentDetailPage,
  }))
);

// 「AI 活用」の NL2SQL の 3 画面（#7519）。
const SqlScreens = lazy(() => import("@/pages/SqlScreens").then((module) => ({ default: module.SqlScreens })));
const SQL_PATHS: readonly string[] = Object.values(SQL_SCREEN_PATHS);

/** 認証画面とルートの保護が使う URL（共通の RequireAuth へ渡す。#215）。 */
const AUTH_ROUTES = {
  login: APP_ROUTES.login,
  passwordChange: APP_ROUTES.passwordChange,
  forbidden: APP_ROUTES.forbidden,
};

export function App() {
  // API の 403 は共通のイベントで受け、request ID を載せて権限なしの画面へ移す（#215）。
  useForbiddenRedirect(APP_ROUTES.forbidden);

  return (
    <Routes>
      <Route path={APP_ROUTES.login} element={<LoginPage />} />
      <Route path={APP_ROUTES.passwordChange} element={<PasswordChangePage />} />
      <Route path={APP_ROUTES.forbidden} element={<ForbiddenPage />} />
      <Route element={<ProtectedLayout />}>
        {/* `/` は画面を持たず、ナビの並び順で最初に開ける画面へ移す（ダッシュボードは廃止。#262）。 */}
        <Route path={APP_ROUTES.home} element={<HomeRedirect />} />
        <Route
          path={APP_ROUTES.agents}
          element={
            <Capability need="viewRuns" titleKey="nav.agents">
              <AgentsPage />
            </Capability>
          }
        />
        {/* 実行環境の状態は Run のデータではないので、メニュー権限（route の保護）だけで開ける（#1041）。 */}
        <Route path={APP_ROUTES.runtimes} element={<RuntimesPage />} />
        <Route
          path={APP_ROUTES.chat}
          element={
            <Capability need="operateRuns" titleKey="nav.chat">
              <ChatPage />
            </Capability>
          }
        />
        <Route element={<RagScreenLayout />}>
          <Route path={APP_ROUTES.search} element={<SearchClient />} />
          <Route path={APP_ROUTES.wikiSearch} element={<WikiSearchClient />} />
          <Route path={APP_ROUTES.graphSearch} element={<GraphSearchClient />} />
          <Route path={APP_ROUTES.personalDocuments} element={<PersonalDocumentsClient />} />
          <Route path={`${APP_ROUTES.personalDocuments}/:documentId`} element={<PersonalDocumentDetailRoute />} />
        </Route>
        {/* 実体は SqlScreensSlot が残したまま出す。ここでは URL の一致だけを成り立たせる（NL2SQL と同じ）。 */}
        {SQL_PATHS.map((path) => (
          <Route key={path} path={path} element={null} />
        ))}
        <Route
          path={APP_ROUTES.runs}
          element={<RunsPage />}
        />
        <Route
          path={APP_ROUTES.approvals}
          element={
            <Capability need="viewRuns" titleKey="nav.approvals">
              <ApprovalsPage />
            </Capability>
          }
        />
        <Route path={APP_ROUTES.tools} element={<ToolsPage />} />
        <Route
          path={APP_ROUTES.skills}
          element={
            <Capability need="viewRuns" titleKey="nav.skills">
              <SkillsPage />
            </Capability>
          }
        />
        <Route path={APP_ROUTES.feedback} element={<FeedbackPage />} />
        <Route path={APP_ROUTES.automations} element={<AutomationsPage />} />
        <Route path={APP_ROUTES.evaluation} element={<EvaluationPage />} />
        <Route path={APP_ROUTES.usage} element={<UsagePage />} />
        <Route path={APP_ROUTES.settingsSystemTables} element={<SettingsSystemTablesRoute />} />
        <Route path={APP_ROUTES.settingsOci} element={<SettingsOciRoute />} />
        <Route path={APP_ROUTES.settingsUploadStorage} element={<SettingsUploadStorageRoute />} />
        <Route path={APP_ROUTES.settingsModel} element={<ModelSettingsClient />} />
        <Route path={APP_ROUTES.settingsDatabase} element={<SettingsDatabaseRoute />} />
        <Route path={APP_ROUTES.settingsMcpConnections} element={<McpConnectionsPage />} />
        <Route path={APP_ROUTES.settingsToolPolicy} element={<ToolPolicySettingsPage />} />
        <Route path={APP_ROUTES.settingsAppearance} element={<AppearanceSettings />} />
        <Route path={APP_ROUTES.settingsAnswerNotice} element={<SettingsAnswerNoticeRoute />} />
        <Route path={APP_ROUTES.questionTemplates} element={<QuestionTemplatesPage api={questionTemplatesApi} />} />
        <Route path={APP_ROUTES.settingsAuditLogs} element={<AuditLogRoute />} />
        <Route path={APP_ROUTES.settingsTraceRecording} element={<SettingsTraceRecordingRoute />} />
        <Route path={APP_ROUTES.settingsChatAttachments} element={<SettingsChatAttachmentsRoute />} />
        <Route path={APP_ROUTES.securityUsers} element={<SecurityUsersPage />} />
        <Route path={APP_ROUTES.securityRoles} element={<SecurityRolesPage />} />
        <Route path={APP_ROUTES.securityApiKeys} element={<SecurityApiKeysPage />} />
        <Route path={APP_ROUTES.securityPermissions} element={<SecurityPermissionsPage />} />
        <Route path={APP_ROUTES.settingsGuardrail} element={<SettingsGuardrailRoute />} />
        {/* アカウントの画面（API キー / パスワード変更のタブ。#1873）。ログインだけで開ける。 */}
        <Route path={APP_ROUTES.account} element={<AccountRoute />} />
        <Route path="*" element={<EntryRedirect />} />
      </Route>
    </Routes>
  );
}

/** `/` は、ナビの並び順で最初に開ける画面へ（NL2SQL と同じ。#262）。 */
function HomeRedirect() {
  const { hasPermission } = useAuth();
  return <Navigate to={firstAllowedRoute(hasPermission)} replace />;
}

/** 未知の URL は既定入口（チャットを開ければチャット、開けなければ `/` 経由で最初に開ける画面。#215 / #262 / #791）。 */
function EntryRedirect() {
  const { hasPermission } = useAuth();
  return <Navigate to={defaultEntryRoute(hasPermission)} replace />;
}

/**
 * 認証が必要な画面の入口。確認中・未認証・強制パスワード変更の振り分けは共通の RequireAuth（#220）、
 * URL ごとの権限（ナビに出さない画面を含む）はここで判定する（#215）。
 */
function ProtectedLayout() {
  return (
    <RequireAuth routes={AUTH_ROUTES}>
      <RoutePermissionGuard>
        <AuthorizedLayout />
      </RoutePermissionGuard>
    </RequireAuth>
  );
}

function RoutePermissionGuard({ children }: { children: ReactNode }) {
  const { hasPermission } = useAuth();
  const { pathname } = useLocation();
  if (!canOpenRoute(pathname, hasPermission)) {
    return <Navigate to={APP_ROUTES.forbidden} replace />;
  }
  return <>{children}</>;
}

function AuthorizedLayout() {
  const { user, hasPermission } = useAuth();
  const { pathname } = useLocation();
  usePageViewRecorder(routeRequiredPermissions(pathname)?.find(hasPermission), recordPageView);
  // 利用者や権限・対象範囲が変わったら、画面の state ごと作り直す（cache は AuthProvider が破棄する）。
  return (
    <AppShell
      key={user ? agentIdentityKey(user) : ""}
      sidebar={<AppSidebar />}
      mainClassName="[contain:layout]"
      skipLinkLabel={t("common.skipToMain")}
    >
      {/* DB が使えるまで本文だけを案内に替える（サイドナビは残し、システム設定の 5 画面は開ける。#325）。 */}
      <DatabaseGate>
        <SqlScreensSlot />
        {/* 本文の描画の例外を main の中に閉じ込め、サイドナビと画面の移動を残す（#4800）。
            pathname を key にして、別の画面へ移ったらエラーの状態を解く。 */}
        <RenderErrorBoundary key={pathname} serviceName="production-ready-agent" placement="page">
          <Suspense fallback={<RouteLoadingFallback />}>
            <Outlet />
          </Suspense>
        </RenderErrorBoundary>
      </DatabaseGate>
    </AppShell>
  );
}

/** NL2SQL の 3 画面の置き場所。最初に開いたときに描き、離れた後は隠して残す（入力・実行中の処理を消さない）。 */
function SqlScreensSlot() {
  const active = SQL_PATHS.includes(useLocation().pathname);
  const [opened, setOpened] = useState(active);
  if (active && !opened) setOpened(true);
  if (!opened) return null;
  return (
    <div hidden={!active}>
      <RenderErrorBoundary serviceName="production-ready-agent" placement="page">
        <Suspense fallback={<RouteLoadingFallback />}>
          <SqlScreens />
        </Suspense>
      </RenderErrorBoundary>
    </div>
  );
}

/** 画面のコードを読んでいる間（UX 契約 messaging.md §3.7 の placement="page"。白い画面にしない）。 */
function RouteLoadingFallback() {
  return (
    <PageLoadingState label={t("app.route.loading")} operationKey="route-loading" testId="route-loading" />
  );
}

function PersonalDocumentDetailRoute() {
  const { documentId = "" } = useParams();
  return <PersonalDocumentDetailPage key={documentId} documentId={documentId} />;
}

/** 監査ログの「AI の実行」から、実行履歴の詳細を開く（#7232）。 */
const runHref = (runId: string) => `${APP_ROUTES.runs}?id=${encodeURIComponent(runId)}`;

/** 監査の権限は「実行履歴」を含まない（#7350）。開けない人には、実行の ID を文字だけで出す。 */
function AuditLogRoute() {
  const { openRuns } = useCapabilities();
  return <AuditLogPage api={auditLogApi} runHref={openRuns ? runHref : undefined} />;
}

const CAPABILITY_REQUIREMENTS = {
  viewRuns: "capability.viewRuns",
  operateRuns: "capability.operateRuns",
  decideApprovals: "capability.decideApprovals",
  viewAudit: "capability.viewAudit",
  buildAgents: "capability.buildAgents",
  admin: "capability.admin",
} satisfies Partial<Record<keyof AgentCapabilities, I18nKey>>;

/** 画面の実データの閲覧に必要な capability が無ければ、データを取らずに権限不足を説明する（#215）。 */
function Capability({
  need,
  titleKey,
  children,
}: {
  need: keyof typeof CAPABILITY_REQUIREMENTS;
  titleKey: I18nKey;
  children: ReactNode;
}) {
  const capabilities = useCapabilities();
  return (
    <CapabilityGate allowed={capabilities[need]} title={t(titleKey)} requirement={t(CAPABILITY_REQUIREMENTS[need])}>
      {children}
    </CapabilityGate>
  );
}

function SettingsOciRoute() {
  return (
    <div>
      <PageHeader title={t("nav.settingsOci")} />
      <OciSettingsClient />
    </div>
  );
}

function SettingsAnswerNoticeRoute() {
  return (
    <div>
      <PageHeader title={t("nav.settingsAnswerNotice")} subtitle={t("settings.answerNotice.subtitle")} />
      <AnswerNoticeSettingsClient />
    </div>
  );
}

function SettingsGuardrailRoute() {
  return (
    <div>
      <PageHeader title={t("nav.settingsGuardrail")} />
      <GuardrailSettingsClient />
    </div>
  );
}

function SettingsTraceRecordingRoute() {
  return (
    <div>
      <PageHeader title={t("nav.settingsTraceRecording")} />
      <TraceRecordingSettingsClient />
    </div>
  );
}

function SettingsChatAttachmentsRoute() {
  return (
    <div>
      <PageHeader title={t("nav.settingsChatAttachments")} subtitle={t("settings.chatAttachments.subtitle")} />
      <ChatAttachmentSettingsClient />
    </div>
  );
}

function SettingsUploadStorageRoute() {
  return (
    <div>
      <PageHeader title={t("nav.settingsUploadStorage")} />
      <UploadStorageSettingsClient />
    </div>
  );
}

/** システムテーブル（運用設定の先頭。構成は RAG / NL2SQL と同じ。#658 / #751）。 */
function SettingsSystemTablesRoute() {
  return (
    <div>
      <PageHeader title={t("nav.settingsSystemTables")} />
      <PageBody>
        {/* 保存先の案内はカードの案内の枠に並べる（同じ区画の案内の枠は 1 つ。#5183）。 */}
        <SystemTablesCard />
      </PageBody>
    </div>
  );
}

function SettingsDatabaseRoute() {
  return (
    <div>
      <PageHeader title={t("nav.settingsDatabase")} />
      <DatabaseSettingsClient />
    </div>
  );
}
