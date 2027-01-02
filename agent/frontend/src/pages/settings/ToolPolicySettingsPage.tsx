import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { PlugZap, RotateCcw, Save } from "lucide-react";
import {
  MessageText,
  FieldSkeleton,
  Banner,
  ButtonLink,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  FormActionBar,
  FormStatus,
  Skeleton,
  ListToolbar,
  TableSkeleton,
  PageHeader,
  StatusBadge,
  apiErrorMessage,
  toast,
  PageBody,
  SelectField,
  type DataTableColumn,
  type SelectFieldOption,
  SaveErrorBanner,
  useEditableForm,
} from "@production-ready/ui";
import { ToolDescription } from "@/components/tools/ToolDescription";
import { useAuth } from "@/components/security/AuthProvider";
import { agentApi, type ToolPolicyConnection, type ToolPolicySettings, type ToolPolicyTool } from "@/lib/api";
import { PagedDataTable, QueryState } from "@/components/ListViews";
import { ListSearchField, listCount, matchesSearch, NoMatchState, useListSearch } from "@/components/ListFilters";
import { t } from "@/lib/i18n";
import { permissionView, policyDecisionView } from "@production-ready/system-settings/agent-chat";
import { canOpenRoute } from "@/lib/route-permissions";
import { APP_ROUTES } from "@/lib/routes";
import { sameDraft, useSettingsLeaveGuard } from "@/lib/leave-guard";
import { NonPersistentStorageNotice } from "@/components/system/StorageNotice";

type ToolPolicyChoice = "default" | "allow" | "ask" | "deny";

/**
 * 設定のカードのフォームの確定の行。変更が無いと保存と変更を破棄を押せず、変更があると状態に未保存を出す
 * （共有の設定の画面と同じ形。#6312・#6313）。
 */
function SettingsSaveBar({
  section,
  onSave,
  onDiscard,
  dirty,
  saving,
}: {
  section: string;
  onSave: () => void;
  onDiscard: () => void;
  dirty: boolean;
  saving: boolean;
}) {
  return (
    <FormActionBar
      ariaLabel={t("settings.saveActions", { section })}
      primaryActions={[{ id: "save", label: t("common.save"), icon: Save, loading: saving, disabled: !dirty, onClick: onSave }]}
      secondaryActions={[
        { id: "discard", label: t("common.discardChanges"), icon: RotateCcw, disabled: !dirty || saving, onClick: onDiscard },
      ]}
      status={
        dirty ? (
          <FormStatus tone="warning" message={t("settings.unsavedChanges")} />
        ) : null
      }
    />
  );
}

interface ToolPolicyForm {
  defaultMode: "approval" | "deny";
  policies: Record<string, ToolPolicyChoice>;
}

function toolPolicyFormOf(settings: ToolPolicySettings | undefined): ToolPolicyForm {
  const entries = (names: string[] | undefined, choice: ToolPolicyChoice) =>
    (names ?? []).map((name): [string, ToolPolicyChoice] => [name, choice]);
  return {
    defaultMode: settings?.default_mode ?? "approval",
    policies: Object.fromEntries([
      ...entries(settings?.allow, "allow"),
      ...entries(settings?.ask, "ask"),
      ...entries(settings?.deny, "deny"),
    ]),
  };
}

/** 判定の理由（#1832）。個別に指定していれば「ツール権限で指定」、既定に従うなら backend の理由。 */
function policyReasonLabel(tool: ToolPolicyTool, choice: ToolPolicyChoice | undefined): string {
  if (choice && choice !== "default") return t("settings.toolPolicy.reason.policy");
  switch (tool.default_reason) {
    case "standard":
      return t("settings.toolPolicy.reason.standard");
    case "trusted_connection":
      // 信頼した接続の外部の Agent（A2A。既定で承認なし・送信後の失敗では再送しない。#5932）。
      return t("settings.toolPolicy.reason.trusted_connection");
    case "read_only":
      return tool.server_id === "control-plane"
        ? t("settings.toolPolicy.reason.read_only")
        : t("settings.toolPolicy.reason.annotation");
    case "untrusted_annotation":
      return t("settings.toolPolicy.reason.untrusted_annotation");
    case "default_mode":
      return t("settings.toolPolicy.reason.default_mode");
    default:
      return "-";
  }
}

function connectionLabel(tool: ToolPolicyTool): string {
  return tool.server_id === "control-plane"
    ? t("settings.toolPolicy.builtin")
    : tool.server_label || tool.server_id;
}

/** 一覧を取れなかった MCP 接続（#1814）。保存したポリシーは一覧に無い行として残る。 */
function ConnectionErrors({
  connections,
  canOpenMcpConnections,
}: {
  connections: ToolPolicyConnection[];
  canOpenMcpConnections: boolean;
}) {
  return (
    <div data-testid="tool-policy-connection-errors">
      <Banner
        severity="warning"
        title={t("settings.toolPolicy.connectionErrorsTitle")}
        action={
          canOpenMcpConnections ? (
            <ButtonLink
              to={APP_ROUTES.settingsMcpConnections}
              linkComponent={Link}
              size="sm"
              icon={PlugZap}
              testId="tool-policy-open-mcp-connections"
            >
              {t("settings.toolPolicy.openMcpConnections")}
            </ButtonLink>
          ) : undefined
        }
      >
        <div className="space-y-action">
          <ul className="space-y-text">
            {connections.map((connection) => (
              <li key={connection.server_id} className="pr-break-anywhere">
                {t("settings.toolPolicy.connectionError", { label: connection.label, error: connection.error ?? "" })}
              </li>
            ))}
          </ul>
          <p><MessageText text={t("settings.toolPolicy.connectionErrorsBody")} /></p>
        </div>
      </Banner>
    </div>
  );
}

/** 「既定」は未指定と同じ意味なので外し、ツール名で並べて比べる。 */
function toolPolicyDraftOf({ defaultMode, policies }: ToolPolicyForm) {
  return {
    defaultMode,
    policies: Object.entries(policies)
      .filter(([, policy]) => policy !== "default")
      .sort(([left], [right]) => left.localeCompare(right)),
  };
}

export function ToolPolicySettingsPage() {
  const queryClient = useQueryClient();
  // 組み込みのツールと MCP 接続のツール（`tools/list`。取れない接続は理由つき。#1814）。
  const tools = useQuery({ queryKey: ["settings", "tool-policy", "tools"], queryFn: agentApi.listToolPolicyTools });
  const { hasPermission } = useAuth();
  const canOpenMcpConnections = canOpenRoute(APP_ROUTES.settingsMcpConnections, hasPermission);
  const settings = useQuery({
    queryKey: ["settings", "tool-policy"],
    queryFn: agentApi.getToolPolicySettings,
  });
  const edit = useEditableForm<ToolPolicyForm>({
    saved: toolPolicyFormOf(settings.data),
    version: settings.data?.etag ?? "",
    same: (left, right) => sameDraft(toolPolicyDraftOf(left), toolPolicyDraftOf(right)),
  });
  const { form, setForm, dirty } = edit;
  const { defaultMode, policies: toolPolicies } = form;
  const mutation = useMutation({
    mutationFn: (submitted: ToolPolicyForm) => {
      const namesOf = (choice: ToolPolicyChoice) =>
        Object.keys(submitted.policies)
          .filter((name) => submitted.policies[name] === choice)
          .sort();
      return agentApi.patchToolPolicySettings(edit.version, {
        default_mode: submitted.defaultMode,
        allow: namesOf("allow"),
        ask: namesOf("ask"),
        deny: namesOf("deny"),
      });
    },
    onSuccess: (saved, submitted) => {
      edit.markSaved(toolPolicyFormOf(saved), saved.etag, submitted);
      toast.success(t("common.saved"));
      void queryClient.invalidateQueries({ queryKey: ["settings", "tool-policy"] });
    },
  });
  useSettingsLeaveGuard(dirty, mutation.isPending);

  // ツールは件数が増えるので、他の一覧と同じく検索・ページングの表にする（page-archetypes.md §0-4 / #535。#818）。
  const [toolQuery, setToolQuery] = useListSearch("toolPolicy");
  const allTools = useMemo(() => tools.data?.tools ?? [], [tools.data?.tools]);
  const visibleTools = allTools.filter((tool) =>
    matchesSearch(toolQuery, [tool.name, tool.title, tool.description, connectionLabel(tool)])
  );
  const failedConnections = (tools.data?.connections ?? []).filter((connection) => connection.error);

  function setPolicy(toolName: string, policy: ToolPolicyChoice) {
    setForm((current) => ({ ...current, policies: { ...current.policies, [toolName]: policy } }));
  }

  // 「既定に従う」には、選んだときの判定（MCP のツールは readOnlyHint と既定の動作で決まる）を添える。
  const toolPolicyOptions = (tool: ToolPolicyTool): SelectFieldOption<ToolPolicyChoice>[] => [
    {
      value: "default",
      label: tool.default_decision
        ? t("settings.toolPolicy.defaultWith", { decision: policyDecisionView(tool.default_decision).label })
        : t("settings.toolPolicy.default"),
    },
    { value: "allow", label: t("settings.toolPolicy.allow") },
    { value: "ask", label: t("settings.toolPolicy.ask") },
    { value: "deny", label: t("settings.toolPolicy.deny") },
  ];

  const toolPolicyColumns: DataTableColumn<ToolPolicyTool>[] = [
    {
      key: "name",
      header: t("common.tool"),
      sortable: true,
      sortValue: (tool) => tool.name,
      rowHeader: true,
      render: (tool) => (
        <div className="min-w-0 space-y-text">
          <p className="break-all text-sm font-medium text-fg">{tool.name}</p>
          {tool.title ? <p className="text-xs leading-5 text-fg [overflow-wrap:anywhere]">{tool.title}</p> : null}
          <ToolDescription name={tool.name} text={tool.description} />
          {tool.available ? null : (
            <StatusBadge variant="neutral" label={t("settings.toolPolicy.unavailable")} icon={false} />
          )}
        </div>
      ),
    },
    {
      key: "connection",
      header: t("settings.toolPolicy.connection"),
      sortable: true,
      sortValue: connectionLabel,
      narrow: "summary",
      summaryLabel: true,
      className: "text-xs text-fg",
      render: (tool) => connectionLabel(tool),
    },
    {
      key: "permission",
      header: t("common.permission"),
      sortable: true,
      sortValue: (tool) => (tool.permission_level ? permissionView(tool.permission_level).label : null),
      narrow: "summary",
      render: (tool) =>
        tool.permission_level ? <StatusBadge {...permissionView(tool.permission_level)} icon={false} /> : "-",
      renderSummary: (tool) =>
        tool.permission_level ? <StatusBadge {...permissionView(tool.permission_level)} icon={false} /> : null,
    },
    {
      key: "side_effects",
      header: t("settings.toolPolicy.sideEffects"),
      sortable: true,
      sortValue: (tool) => (tool.side_effects ? t("status.sideEffects") : null),
      narrow: "summary",
      render: (tool) =>
        tool.side_effects ? <StatusBadge variant="warning" label={t("status.sideEffects")} icon={false} /> : "-",
      renderSummary: (tool) =>
        tool.side_effects ? <StatusBadge variant="warning" label={t("status.sideEffects")} icon={false} /> : null,
    },
    {
      key: "policy",
      header: t("settings.toolPolicy.policy"),
      // 行の操作（方針の選択）なので狭い画面でも列で出す。狭い画面は欄の幅を固定して（選んだ値は省略）、
      // 名前の列に幅を残す。選択欄は選んだ値の文言の幅を最小の幅に持つので、セルの幅だけでは縮まない（#6297）。
      className: "md:w-56",
      render: (tool) => (
        <div className="w-36 md:w-auto">
          <SelectField<ToolPolicyChoice>
            id={`tool-policy-${tool.name}`}
            label={t("settings.toolPolicy.policyFor", { name: tool.name })}
            labelHidden
            size="sm"
            value={toolPolicies[tool.name] ?? "default"}
            options={toolPolicyOptions(tool)}
            onValueChange={(value) => setPolicy(tool.name, value)}
          />
        </div>
      ),
    },
    {
      // 判定の理由（ツール権限の指定 / 注釈 / 既定。#1832）。選んだ値に合わせて変わる。
      key: "reason",
      header: t("settings.toolPolicy.reasonHeader"),
      narrow: "summary",
      summaryLabel: true,
      className: "text-xs leading-5 text-fg-muted",
      render: (tool) => (
        <span data-testid={`tool-policy-reason-${tool.name}`}>{policyReasonLabel(tool, toolPolicies[tool.name])}</span>
      ),
    },
  ];

  return (
    <>
      <PageHeader title={t("nav.settingsToolPolicy")} subtitle={t("page.settings.toolPolicy.subtitle")} />
      <PageBody>
        <NonPersistentStorageNotice />
        <div className="space-y-section">
        {/* 既定の扱いとツールの一覧は同じ時に読み込む。経過時間は 1 か所で続けて数え、途中で文言を替えない（#4649）。 */}
        <QueryState
          query={{
            isLoading: settings.isLoading || tools.isLoading,
            error: settings.error,
            data: settings.data,
            refetch: settings.refetch,
            dataUpdatedAt: settings.dataUpdatedAt,
            isFetching: settings.isFetching,
          }}
          loadingLabel={t("loading.toolPolicy")}
          skeleton={<ToolPolicySkeleton />}
        >
          <Card className="min-w-0">
            <CardHeader>
              <CardTitle>{t("nav.settingsToolPolicy")}</CardTitle>
              <CardDescription>{t("page.settings.toolPolicy.subtitle")}</CardDescription>
            </CardHeader>
            <CardContent>
              <SelectField<"approval" | "deny">
                id="tool-policy-default-mode"
                label={t("settings.toolPolicy.defaultMode")}
                width="md"
                value={defaultMode}
                options={[
                  { value: "approval", label: t("settings.toolPolicy.defaultModeApproval") },
                  { value: "deny", label: t("settings.toolPolicy.defaultModeDeny") },
                ]}
                onValueChange={(defaultMode) => setForm((current) => ({ ...current, defaultMode }))}
              />

              {failedConnections.length ? (
                <ConnectionErrors connections={failedConnections} canOpenMcpConnections={canOpenMcpConnections} />
              ) : null}
              <ListToolbar
                search={
                  <ListSearchField
                    id="tool-policy-search"
                    label={t("settings.toolPolicy.search")}
                    value={toolQuery}
                    onSearch={setToolQuery}
                  />
                }
                count={tools.data ? listCount(allTools.length, visibleTools.length, Boolean(toolQuery.trim())) : undefined}
                testId="tool-policy-toolbar"
              />
              <QueryState
                query={tools}
                loadingLabel={t("loading.tools")}
                skeleton={<TableSkeleton columns={4} />}
                testId="tool-policy-tools-loading"
              >
                <PagedDataTable<ToolPolicyTool>
                  rows={visibleTools}
                  columns={toolPolicyColumns}
                  defaultSort={{ key: "name", direction: "asc" }}
                  getRowKey={(tool) => tool.name}
                  rowProps={() => ({ className: "align-top" })}
                  tableClassName="w-full md:min-w-[68rem]"
                  ariaLabel={t("nav.settingsToolPolicy")}
                  resetKey={toolQuery}
                  empty={
                    allTools.length ? (
                      <NoMatchState title={t("tool.noMatch")} onClear={() => setToolQuery("")} />
                    ) : (
                      <EmptyState title={t("common.empty.title")} />
                    )
                  }
                />
              </QueryState>

              <SaveErrorBanner
                message={mutation.error ? apiErrorMessage(mutation.error, t("common.error.save")) : null}
                attemptKey={mutation.submittedAt}
                testId="tool-policy-save-error"
                onReloadLatest={edit.reloadOnConflict(mutation.error, async () => {
                  const latest = await agentApi.getToolPolicySettings();
                  queryClient.setQueryData(["settings", "tool-policy"], latest);
                  mutation.reset();
                  return { saved: toolPolicyFormOf(latest), version: latest.etag };
                })}
              />
              <SettingsSaveBar
                section={t("nav.settingsToolPolicy")}
                onSave={() => mutation.mutate(form)}
                dirty={dirty}
                onDiscard={() => {
                  mutation.reset();
                  edit.discard();
                }}
                saving={mutation.isPending}
              />
            </CardContent>
          </Card>
        </QueryState>
        </div>
      </PageBody>
    </>
  );
}

/**
 * ツール権限のカードの形（#4649）。見出し → 既定の扱いの欄 → 一覧の検索の行 → ツールの表 → 保存の行を、
 * 読み込み後のカードと同じ並びで置く（見出しと項目名は決まった文なのでそのまま出す）。
 */
function ToolPolicySkeleton() {
  return (
    <Card className="min-w-0" aria-hidden="true" data-skeleton="card">
      <CardHeader>
        <CardTitle>{t("nav.settingsToolPolicy")}</CardTitle>
        <CardDescription>{t("page.settings.toolPolicy.subtitle")}</CardDescription>
      </CardHeader>
      <CardContent>
        <FieldSkeleton width="md" fieldLabel={t("settings.toolPolicy.defaultMode")} />
        <Skeleton className="h-[var(--control-height-md)] w-full sm:w-[var(--field-width-lg)]" />
        <TableSkeleton columns={4} />
        <div className="flex justify-end">
          <Skeleton className="h-[var(--button-height-md)] w-24" />
        </div>
      </CardContent>
    </Card>
  );
}
