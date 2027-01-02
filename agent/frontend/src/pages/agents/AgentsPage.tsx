import { type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Bot, Plus, Power, PowerOff, Rocket, RotateCcw, Trash2 } from "lucide-react";
import {
  MessageText,
  Button,
  EDIT_CONFLICT_CODE,
  Banner,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  FormSkeleton,
  IdentifierText,
  ListToolbar,
  TableSkeleton,
  PageHeader,
  RowActionMenu,
  Section,
  StatusBadge,
  toast,
  useConfirm,
  type DataTableColumn,
  type EntityAction,
  PageBody,
  publishedVersionColumns,
  RowTitleButton,
  RunFactList,
  ApiErrorState,
  apiErrorMessage,
  compareNames,
  ListScrollRegion,
  dataLoadView,
} from "@production-ready/ui";
import { actorDisplayName, deletedUserLabel } from "@production-ready/system-settings";
import { ApiError, agentApi, type AgentDetail, type AgentListItem, type AgentProfile, type AgentVersion } from "@/lib/api";
import { MissingEditorTarget } from "@/components/EntityLayout";
import { listScrollLabel, PagedDataTable, QueryState } from "@/components/ListViews";
import {
  ListSearchField,
  listCount,
  listTotal,
  matchesSearch,
  NoMatchState,
  useListSearch,
} from "@/components/ListFilters";
import { useEditorRoute } from "@/lib/editor-route";
import { t } from "@/lib/i18n";
import { useCapabilities } from "@/lib/permissions";
import { AgentEditorView } from "@/pages/agents/AgentEditorView";
import { AgentSharingSection, isShareRequestOutdated } from "@/components/agents/AgentSharingSection";
import { useAuth } from "@/components/security/AuthProvider";
import { formatDate } from "@/pages/shared/page-helpers";
import { NonPersistentStorageNotice } from "@/components/system/StorageNotice";
import { SkillUpdatesPanel } from "@/components/agents/SkillUpdatesPanel";

export function AgentsPage() {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const editor = useEditorRoute();
  // 業務 Agent の変更は Agent 管理の権限（admin）と、個人の業務 Agent の持ち主だけ。それ以外は閲覧だけ
  // にする（#215・#2523）。作成は Agent 管理か、自分の業務 Agent の作成の権限。
  const { admin: canManage, buildAgents: canCreate } = useCapabilities();
  const { user } = useAuth();
  const managesAgent = (agent: AgentListItem) =>
    canManage || (canCreate && Boolean(agent.owner_user_uuid) && agent.owner_user_uuid === user?.user_uuid);
  const agents = useQuery({ queryKey: ["agents"], queryFn: agentApi.listAgents });
  const skills = useQuery({ queryKey: ["skills"], queryFn: agentApi.listSkills });
  // 組み込み Runtime で選べるモデル（システム設定 > モデル の登録モデル。#754）。
  const runtimeStatus = useQuery({ queryKey: ["runtime-status"], queryFn: agentApi.getRuntimeStatus });
  const toggleAgent = useMutation({
    mutationFn: (agent: AgentListItem) => agentApi.setAgentEnabled(agent.id, !agent.enabled),
    onSuccess: () => {
      toast.success(t("agent.enabledUpdated"));
      void queryClient.invalidateQueries({ queryKey: ["agents"] });
    },
    onError: (error) => toast.error(apiErrorMessage(error, t("common.error.operation"))),
  });

  const publishAgent = useMutation({
    mutationFn: (agent: AgentListItem) => agentApi.publishAgent(agent.id, agent.etag),
    onSuccess: (published) => {
      toast.success(t("agent.version.published", { version: published.published_version ?? 0 }));
      void queryClient.invalidateQueries({ queryKey: ["agents"] });
    },
    onError: (error) => {
      if (error instanceof ApiError && error.errorCode === EDIT_CONFLICT_CODE) {
        // 見ていない変更は公開しない。最新を読み直し、確かめてから公開し直してもらう（#7584）。
        void queryClient.invalidateQueries({ queryKey: ["agents"] });
        toast.error(t("agent.version.publishConflict"));
        return;
      }
      toast.error(apiErrorMessage(error, t("common.error.operation")));
    },
  });

  async function confirmPublish(agent: AgentListItem) {
    const ok = await confirm({
      title: t("agent.version.publishTitle", { version: agent.latest_version + 1 }),
      description: t("agent.version.publishMessage"),
      confirmLabel: t("agent.version.publish"),
      cancelLabel: t("common.cancel"),
    });
    if (ok) publishAgent.mutate(agent);
  }

  const deleteAgent = useMutation({
    mutationFn: (agentId: string) => agentApi.deleteAgent(agentId),
    onSuccess: () => {
      toast.success(t("agent.deleted"));
      // 一覧だけを読み直す（開いている詳細を読むと、削除した業務 Agent の 404 になる）。
      void queryClient.invalidateQueries({ queryKey: ["agents"], exact: true });
    },
    onError: (error) => toast.error(apiErrorMessage(error, t("common.error.operation"))),
  });

  async function confirmDelete(agent: AgentListItem) {
    const ok = await confirm({
      title: t("agent.deleteTitle", { name: agent.name }),
      description: t("agent.deleteDescription"),
      confirmLabel: t("common.delete"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    // エディタから削除したら、消えた対象へ戻れないよう履歴を置き換えて一覧へ戻る。
    if (ok) deleteAgent.mutate(agent.id, { onSuccess: () => editor.removed(agent.id) });
  }

  // 一覧の行と詳細（エディタの概要）で同じ定義を使う（UX 契約 buttons.md §5.1）。
  const agentActions = (agent: AgentListItem): EntityAction[] =>
    managesAgent(agent)
      ? [
          {
            // 下書きを版として公開する（#770）。公開していない変更があるときだけ出す。
            id: "publish",
            label: t("agent.version.publish"),
            icon: Rocket,
            visible: agent.unpublished_changes,
            disabled: publishAgent.isPending,
            onSelect: () => void confirmPublish(agent),
          },
          {
            id: "toggle-enabled",
            label: agent.enabled ? t("agent.disable") : t("agent.enable"),
            icon: agent.enabled ? PowerOff : Power,
            disabled: toggleAgent.isPending,
            onSelect: () => toggleAgent.mutate(agent),
          },
          {
            id: "delete",
            label: t("common.delete"),
            icon: Trash2,
            tone: "danger",
            visible: agent.source !== "builtin",
            disabled: deleteAgent.isPending,
            onSelect: () => void confirmDelete(agent),
          },
        ]
      : [];

  const agentList = agents.data?.agents ?? [];
  const shareApprovals = agents.data?.share_approvals ?? [];
  // 一覧の絞り込み（名前・ID・説明。#808）。検索語は作業状態に残し、変わったら 1 ページ目へ戻す。
  const [agentQuery, setAgentQuery] = useListSearch("agents");
  // 全件を名前の自然順にしてからページングする。同名は ID で安定させ、取得順に依存させない。
  const visibleAgents = agentList
    .filter((agent) => matchesSearch(agentQuery, [agent.name, agent.id, agent.description]))
    .sort((left, right) => compareNames(left.name, right.name) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  // 作成できない利用者が `?id=new` を開いたら一覧を出す。
  const target = !canCreate && editor.target.kind === "new" ? ({ kind: "list" } as const) : editor.target;

  const listed = target.kind === "edit" ? agentList.find((candidate) => candidate.id === target.id) : undefined;
  const editable = listed !== undefined && managesAgent(listed);
  // 下書き・版の履歴は一覧に無いので、編集できる業務 Agent を開いたときだけ詳細を読む。
  const detail = useQuery({
    queryKey: ["agents", "detail", listed?.id],
    queryFn: () => agentApi.getAgent(listed?.id ?? ""),
    enabled: editable,
  });

  const selectedApproval = target.kind === "edit" ? shareApprovals.find((notice) => notice.agent_id === target.id) : undefined;

  if (target.kind === "list") {
    return (
      <>
        <PageHeader
          title={t("nav.agents")}
          subtitle={t("page.agents.subtitle")}
          actions={
            canCreate
              ? [
                  {
                    id: "create",
                    kind: "primary",
                    label: t("agent.create"),
                    icon: Plus,
                    // 一覧を読み取れていない間は作らない（同じものを重ねて作るおそれ。messaging.md §3.6.1。#4222）。
                    disabled: dataLoadView(agents, { isEmpty: agents.data?.agents.length === 0 }).blockCreate,
                    onClick: editor.openNew,
                  },
                ]
              : []
          }
        />
        <PageBody>
          <NonPersistentStorageNotice />
          {/* 承認された共有のお知らせは 1 つの Banner にまとめ、名前の一覧は行リストの高さで止める（承認の数だけ
              Banner を並べない。#4636）。 */}
          {shareApprovals.length === 1 ? (
            <div data-testid="agent-share-approved-notice"><Banner severity="info">
              {t("agent.share.approvedNotice", { name: shareApprovals[0].name })}
            </Banner></div>
          ) : shareApprovals.length > 1 ? (
            <div data-testid="agent-share-approved-notice"><Banner severity="info">
              <div className="space-y-action">
                <p><MessageText text={t("agent.share.approvedNoticeMany", { count: shareApprovals.length })} /></p>
                <ListScrollRegion label={listScrollLabel(t("agent.share.approvedList")) ?? ""}>
                  <ul className="list-disc space-y-text pl-5">
                    {shareApprovals.map((notice) => <li key={notice.agent_id} className="break-words">{notice.name}</li>)}
                  </ul>
                </ListScrollRegion>
              </div>
            </Banner></div>
          ) : null}
          {/* スキルの一覧の読み取りの失敗は領域の失敗の表示（「再試行」・閉じた「詳細」。messaging.md §3.6。#5937）。 */}
          {skills.error ? (
            <ApiErrorState
              error={skills.error}
              fallback={t("common.error.load")}
              testId="agents-skills-error"
              onRetry={() => void skills.refetch()}
              retrying={skills.isFetching}
              retryLabel={t("common.retry")}
            />
          ) : null}
          {/* スキルの更新があります（N 件）と、確かめてまとめて再公開する（#1867）。 */}
          <SkillUpdatesPanel agents={agentList} skills={skills.data?.skills ?? []} canManage={canManage} />
          <Section title={t("agent.list")}>
            <ListToolbar
              search={
                <ListSearchField
                  id="agent-search"
                  label={t("agent.search")}
                  value={agentQuery}
                  onSearch={setAgentQuery}
                />
              }
              count={agents.data ? listCount(agentList.length, visibleAgents.length, Boolean(agentQuery.trim())) : undefined}
              testId="agent-list-toolbar"
            />
            <QueryState query={agents} loadingLabel={t("loading.agents")} skeleton={<TableSkeleton columns={7} />}>
              <AgentTable
                agents={visibleAgents}
                resetKey={agentQuery}
                onOpen={(agent) => editor.openItem(agent.id)}
                hrefFor={(agent) => editor.itemHref(agent.id)}
                actionsFor={agentActions}
                empty={
                  agentList.length ? (
                    <NoMatchState title={t("agent.noMatch")} onClear={() => setAgentQuery("")} />
                  ) : (
                    <EmptyState
                      title={t("agent.empty.title")}
                      hint={canCreate ? t("agent.empty.hint") : t("agent.empty.restrictedHint")}
                      action={
                        canCreate ? (
                          <Button variant="secondary" icon={Plus} onClick={editor.openNew}>
                            {t("agent.createFirst")}
                          </Button>
                        ) : undefined
                      }
                    />
                  )
                }
              />
            </QueryState>
          </Section>
        </PageBody>
      </>
    );
  }

  if (target.kind === "edit" && !listed) {
    return (
      <>
        <PageHeader
          title={t("nav.agents")}
        />
        <PageBody>
          <QueryState query={agents} loadingLabel={t("loading.agents")} skeleton={<FormSkeleton fields={3} />}>
            {selectedApproval ? (
              <div data-testid="agent-share-approved-notice"><Banner severity="info">
                <div className="grid gap-block">
                  <p><MessageText text={t("agent.share.approvedNotice", { name: selectedApproval.name })} /></p>
                  <Button variant="secondary" icon={ArrowLeft} onClick={() => editor.backToList()}>
                    {t("common.backToList")}
                  </Button>
                </div>
              </Banner></div>
            ) : <MissingEditorTarget id={target.id} onBack={() => editor.backToList()} />}
          </QueryState>
        </PageBody>
      </>
    );
  }

  const backToList = {
    label: t("common.backToList"),
    ariaLabel: t("editor.backToListOf", { list: t("nav.agents") }),
    onClick: () => editor.backToList(),
    testId: "editor-back",
  };
  if (listed && !editable) {
    const model = runtimeStatus.data?.models?.find((item) => item.model_id === listed.model_id);
    return (
      <>
        <PageHeader title={listed.name} subtitle={listed.id} back={backToList} />
        <PageBody>
          <AgentSummary
            agent={listed}
            modelName={listed.model_id ? (model?.display_name ?? listed.model_id) : t("agent.modelDefault")}
            skillNames={listed.skill_ids.map((id) => skills.data?.skills.find((skill) => skill.id === id)?.name ?? id)}
          />
        </PageBody>
      </>
    );
  }
  if (listed && !detail.data) {
    return (
      <>
        <PageHeader title={listed.name} subtitle={listed.id} back={backToList} />
        <PageBody>
          <QueryState query={detail} loadingLabel={t("loading.agents")} skeleton={<FormSkeleton fields={3} />}>
            {null}
          </QueryState>
        </PageBody>
      </>
    );
  }

  const agent = listed ? detail.data?.agent : undefined;
  return (
    <AgentEditorView
      key={agent?.id ?? "new"}
      detail={listed ? detail.data : undefined}
      availableSkills={skills.data?.skills ?? []}
      skillsLoading={skills.isLoading}
      skillsError={skills.error}
      onRetrySkills={() => void skills.refetch()}
      models={runtimeStatus.data?.models ?? []}
      defaultModelId={runtimeStatus.data?.model_id ?? ""}
      modelsLoading={runtimeStatus.isLoading}
      modelsError={runtimeStatus.data === undefined ? runtimeStatus.error : null}
      onRetryModels={() => void runtimeStatus.refetch()}
      ungroundedNotice={runtimeStatus.data?.ungrounded_notice ?? ""}
      actions={listed && agent ? agentActions({ ...listed, ...agent }) : []}
      sharing={
        agent && (agent.owner_user_uuid || (canManage && agent.share_request?.status === "approved")) ? (
          <AgentSharingSection
            agent={agent}
            // 持ち主は申請、Agent 管理は承認・却下。Agent 管理が自分の個人の Agent を開いたときも承認の側だが、
            // 今の版で申請し直すまでは申請の側を出す（申請し直せるのは自分だけのため）。
            mode={
              canManage && !(agent.owner_user_uuid === user?.user_uuid && isShareRequestOutdated(agent)) ? "admin" : "owner"
            }
            ownerName={detail.data?.owner_display_name || deletedUserLabel()}
          />
        ) : null
      }
      onBack={() => editor.backToList()}
      onCreated={(created) => editor.openItem(created.id, { replace: true })}
    />
  );
}

/** 編集できない業務 Agent の画面。公開中の版の要約だけを出す（指示・版の履歴は編集できる人の画面にある）。 */
function AgentSummary({ agent, modelName, skillNames }: { agent: AgentListItem; modelName: string; skillNames: string[] }) {
  return (
    <Card className="min-w-0" data-testid="agent-summary">
      <CardHeader>
        <CardTitle className="flex items-center gap-action">
          <Bot size={20} aria-hidden />
          {t("editor.overview")}
        </CardTitle>
      </CardHeader>
      <CardContent className="grid min-w-0 grid-cols-1">
        <div className="flex flex-wrap items-center gap-action">
          <AgentEnabledBadge enabled={agent.enabled} />
          <AgentVersionBadges agent={agent} />
        </div>
        {agent.published_version === null ? (
          <Banner severity="info">{t("agent.version.unpublishedHint")}</Banner>
        ) : (
          <RunFactList
            facts={[
              { id: "description", label: t("agent.description"), value: agent.description || "-", wide: true },
              { id: "model", label: t("agent.model"), value: modelName },
              { id: "skills", label: t("agent.skills"), value: skillNames.join("、") || "-", wide: true },
            ]}
          />
        )}
      </CardContent>
    </Card>
  );
}

export function AgentEnabledBadge({ enabled }: { enabled: boolean }) {
  return (
    <StatusBadge variant={enabled ? "success" : "neutral"} label={enabled ? t("agent.enabled") : t("agent.disabled")} />
  );
}

/** 状態のバッジに使う項目（一覧の要約と、詳細の両方が持つ）。 */
type AgentStatusFields = Pick<
  AgentProfile,
  | "owner_user_uuid"
  | "share_request"
  | "published_version"
  | "unpublished_changes"
  | "draft_changed"
  | "skill_updates"
  | "skill_policy"
  | "unavailable_skill_ids"
>;

/** 公開の状態（公開中 vN / 未公開 / 公開していない変更あり。#770）。 */
export function AgentVersionBadges({ agent }: { agent: AgentStatusFields }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-text">
      <AgentOwnershipBadges agent={agent} />
      <AgentPublishBadges agent={agent} />
      {/* 下書き・公開中の版が削除されたスキルを選んでいる（#5342）。選び直して公開するまで出す。 */}
      {agent.unavailable_skill_ids?.length ? (
        <StatusBadge variant="warning" label={t("agent.version.skillsUnavailable")} />
      ) : null}
    </span>
  );
}

/** 個人の業務 Agent と共有の申請の状態（#2523）。組織の業務 Agent には何も出さない。 */
function AgentOwnershipBadges({ agent }: { agent: AgentStatusFields }) {
  if (!agent.owner_user_uuid) return null;
  const request = agent.share_request;
  return (
    <>
      <StatusBadge variant="neutral" label={t("agent.share.personalBadge")} icon={false} />
      {isShareRequestOutdated(agent) ? (
        <StatusBadge variant="warning" label={t("agent.share.outdatedBadge")} />
      ) : request?.status === "requested" ? (
        <StatusBadge variant="info" label={t("agent.share.requestedBadge")} />
      ) : request?.status === "rejected" ? (
        <StatusBadge variant="warning" label={t("agent.share.rejectedBadge")} />
      ) : null}
    </>
  );
}

function AgentPublishBadges({ agent }: { agent: AgentStatusFields }) {
  if (agent.published_version === null) {
    return <StatusBadge variant="warning" label={t("agent.version.unpublished")} />;
  }
  return (
    <>
      <StatusBadge
        variant="success"
        label={t("agent.version.publishedBadge", { version: agent.published_version })}
      />
      {(agent.draft_changed ?? agent.unpublished_changes) ? (
        <StatusBadge variant="info" label={t("agent.version.changed")} icon={false} />
      ) : null}
      {/* 公開中の版に固定したスキルが変わった（#1855）。再公開で取り込む。 */}
      {agent.skill_updates?.length ? (
        <StatusBadge variant="warning" label={t("agent.version.skillsUpdated")} />
      ) : null}
      {/* 常に最新のスキルを使う業務 Agent（#1867）。 */}
      {agent.skill_policy === "latest" ? (
        <StatusBadge variant="info" label={t("agent.version.latestBadge")} icon={false} />
      ) : null}
    </>
  );
}

/** 公開した版の一覧と「この版に戻す」（#770）。 */
export function AgentVersionsSection({ detail }: { detail: AgentDetail }) {
  const { agent } = detail;
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const restore = useMutation({
    mutationFn: (version: number) => agentApi.restoreAgentVersion(agent.id, version),
    onSuccess: (restored) => {
      toast.success(t("agent.version.restored", { version: restored.published_version ?? 0 }));
      void queryClient.invalidateQueries({ queryKey: ["agents"] });
    },
    onError: (error) => toast.error(apiErrorMessage(error, t("common.error.operation"))),
  });

  async function confirmRestore(version: AgentVersion) {
    const ok = await confirm({
      title: t("agent.version.restoreTitle", { version: version.version }),
      description: t("agent.version.restoreMessage"),
      confirmLabel: t("agent.version.restore"),
      cancelLabel: t("common.cancel"),
    });
    if (ok) restore.mutate(version.version);
  }

  const rows = [...(agent.versions ?? [])].reverse();
  // 版の履歴は直近 N 版（AGENT_MAX_PUBLISHED_VERSIONS。公開中の版は常に残る。#2356）。N は API の値。
  const maxVersions = detail.max_published_versions;
  // 列の並びとバッジは RAG の業務ガイドの公開の履歴と同じ共通の列（#2356）。
  const columns = publishedVersionColumns<AgentVersion>({
    getVersion: (version) => version.version,
    currentVersion: agent.published_version,
    formatVersion: (version) => `v${version}`,
    labels: {
      version: t("agent.version.number"),
      current: t("agent.version.current"),
      publishedAt: t("agent.version.publishedAt"),
      publishedBy: t("agent.version.publishedBy"),
      note: t("agent.version.note"),
      actions: t("settings.mcpServers.actions"),
    },
    renderPublishedAt: (version) => formatDate(version.published_at),
    // 公開者は表示名で出す（ログイン ID は出さない。#1696）。
    renderPublishedBy: (version) => actorDisplayName(version.published_by, detail.publisher_display_names[`${agent.id}:${version.version}`]) ?? "-",
    renderNote: (version) => version.note || "-",
    extraColumns: [
      {
        key: "skills",
        header: t("agent.version.pinnedSkills"),
        className: "max-w-xs break-words text-fg-muted",
        // 公開のときに固定したスキル（#1855）。固定していない版は今のスキルで動く。
        render: (version) =>
          version.skills ? version.skills.map((skill) => skill.name).join("、") || "-" : t("agent.version.notPinned"),
      },
    ],
    renderActions: (version) => (
      <RowActionMenu
        actions={[
          {
            id: "restore",
            label: t("agent.version.restore"),
            icon: RotateCcw,
            visible: version.version !== agent.published_version || agent.unpublished_changes,
            disabled: restore.isPending,
            onSelect: () => void confirmRestore(version),
          },
        ]}
        ariaLabel={t("common.entityActions", { name: `v${version.version}` })}
        testId={`agent-version-actions-${version.version}`}
      />
    ),
  });
  const description = [
    t("agent.version.description"),
    maxVersions ? t("agent.version.retention", { count: maxVersions }) : null,
  ]
    .filter(Boolean)
    .join("");

  return (
    <Section title={t("agent.version.title")} description={description}>
      {rows.length === 0 ? (
        // 版の表（白い箱）が出る場所なので、0 件の案内も白い箱に入れる（#6248）。
        <Card>
          <CardContent>
            <EmptyState title={t("agent.version.empty")} />
          </CardContent>
        </Card>
      ) : (
        <>
          {/* 件数は一覧の上の右に 1 か所（ListCount。RAG の公開の履歴と同じ。#1891・#2356）。 */}
          <ListToolbar count={listTotal(rows.length)} testId="agent-version-toolbar" />
          {/* 表頭を固定して表の中を縦スクロールにし、直下にページ送りを置く（#2135）。 */}
          <PagedDataTable
            rows={rows}
            columns={columns}
            getRowKey={(version) => String(version.version)}
            resetKey={agent.id}
            paginationTestId="agent-version-pagination"
            rowProps={() => ({ className: "align-top" })}
            // 狭い画面は版と操作だけを列で出し、ほかは版の下の補足に畳む（#6297）。表の最小の幅は md 以上だけ。
            tableClassName="w-full md:min-w-[40rem]"
            ariaLabel={t("agent.version.title")}
            // 表の中の縦スクロールにキーボードでも届くよう、スクロール領域に名前と Tab を付ける
            // （WCAG 2.1.1。axe の scrollable-region-focusable。#1671）。
            scrollAriaLabel={listScrollLabel(t("agent.version.title"))}
          />
        </>
      )}
    </Section>
  );
}

function AgentTable({
  agents,
  resetKey,
  empty,
  onOpen,
  hrefFor,
  actionsFor,
}: {
  agents: AgentListItem[];
  /** 検索語など、変わったら 1 ページ目へ戻す契機。 */
  resetKey?: unknown;
  /** 0 件のときの表示（データが無い / 検索に一致しない）。 */
  empty: ReactNode;
  onOpen: (agent: AgentListItem) => void;
  /** 名前のリンクの URL（新しいタブで開ける。#583）。 */
  hrefFor: (agent: AgentListItem) => string;
  actionsFor: (agent: AgentListItem) => EntityAction[];
}) {
  const columns: DataTableColumn<AgentListItem>[] = [
    {
      key: "name",
      header: t("agent.name"),
      sortable: true,
      sortValue: (agent) => agent.name,
      rowHeader: true,
      render: (agent) => (
        <RowTitleButton title={agent.name} subtitle={agent.id} href={hrefFor(agent)} onClick={() => onOpen(agent)} />
      ),
    },
    {
      key: "description",
      header: t("agent.description"),
      // 長い文なので、狭い画面では補足に畳まず隠す（詳細の画面で読む。#6297）。
      narrow: "hidden",
      className: "max-w-xs text-fg-muted",
      render: (agent) => agent.description || "-",
    },
    {
      key: "skills",
      header: t("agent.skillCount"),
      sortable: true,
      sortValue: (agent) => agent.skill_ids.length,
      narrow: "summary",
      summaryLabel: true,
      align: "right",
      className: "tabular-nums",
      render: (agent) => agent.skill_ids.length,
    },
    {
      key: "model",
      header: t("agent.model"),
      sortable: true,
      sortValue: (agent) => agent.model_id || t("agent.modelDefault"),
      narrow: "summary",
      summaryLabel: true,
      // モデルの ID の代表的な長さ（30 文字ほど）の幅。表が狭いときは縮んで、ID の省略が増える。
      className: "w-64 min-w-40",
      // 空は「既定のテキストモデル」（システム設定 > モデル）。モデルの ID は 1 行に収め、長い ID は省略して title で見せる（#6299）。
      render: (agent) =>
        agent.model_id ? (
          <IdentifierText value={agent.model_id} truncate className="text-xs text-fg" />
        ) : (
          <span className="text-xs text-fg">{t("agent.modelDefault")}</span>
        ),
      // 補足では省略せず、区切りの位置で折る（1 行に省略すると補足の行の幅を決められない）。
      renderSummary: (agent) =>
        agent.model_id ? <IdentifierText value={agent.model_id} className="text-xs" /> : t("agent.modelDefault"),
    },
    {
      key: "enabled",
      header: t("common.status"),
      sortable: true,
      sortValue: (agent) => (agent.enabled ? t("agent.enabled") : t("agent.disabled")),
      render: (agent) => <AgentEnabledBadge enabled={agent.enabled} />,
    },
    {
      key: "version",
      header: t("agent.version.column"),
      sortable: true,
      // 公開中の版の番号の順。未公開は末尾。
      sortValue: (agent) => agent.published_version,
      narrow: "summary",
      render: (agent) => <AgentVersionBadges agent={agent} />,
    },
    {
      key: "actions",
      header: t("settings.mcpServers.actions"),
      align: "right",
      render: (agent) => (
        <RowActionMenu
          actions={actionsFor(agent)}
          ariaLabel={t("common.entityActions", { name: agent.name })}
          testId={`agent-row-actions-${agent.id}`}
        />
      ),
    },
  ];

  return (
    <PagedDataTable
      pageKey="agents"
      defaultSort={{ key: "name", direction: "asc" }}
      growToViewport
      scrollTestId="agents-scroll-region"
      resetKey={resetKey}
      rows={agents}
      columns={columns}
      getRowKey={(agent) => agent.id}
      onRowClick={onOpen}
      rowProps={(agent) => ({ className: "align-top", "data-testid": `agent-row-${agent.id}` })}
      // 狭い画面は名前・状態・操作だけを列で出し、ほかは名前の下の補足に畳む（#6297）。表の最小の幅は md 以上だけ。
      tableClassName="w-full md:min-w-[46rem]"
      ariaLabel={t("agent.list")}
      paginationTestId="agent-list-pagination"
      empty={empty}
    />
  );
}
