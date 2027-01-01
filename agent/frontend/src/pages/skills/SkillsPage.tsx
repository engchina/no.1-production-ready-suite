import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Blocks, Download, Plus, RotateCcw, RefreshCw, Save, Trash2 } from "lucide-react";
import {
  Banner,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  FormActionBar,
  FormGrid,
  FormSkeleton,
  ListToolbar,
  MarkdownText,
  INFORMATION_CARD_LIST_SCROLL_CLASS,
  INFORMATION_TABLE_FOCUS_CLASS,
  ObjectActionBar,
  TableSkeleton,
  PageHeader,
  RowActionMenu,
  SaveErrorBanner,
  Section,
  StatusBadge,
  Switch,
  toast,
  useConfirm,
  type DataTableColumn,
  type EntityAction,
  PageBody,
  RowTitleButton,
  TextareaField,
  TextField,
  apiErrorMessage,
  compareNames,
  dataLoadView,
  useEditableForm,
} from "@production-ready/ui";
import { downloadBlob } from "@production-ready/system-settings/agent-chat";
import { agentApi, type AgentSkill } from "@/lib/api";
import { MissingEditorTarget } from "@/components/EntityLayout";
import { PagedDataTable, QueryState } from "@/components/ListViews";
import {
  ListSearchField,
  listCount,
  matchesSearch,
  NoMatchState,
  useListSearch,
} from "@/components/ListFilters";
import { useEditorRoute } from "@/lib/editor-route";
import { focusFirstInvalidField, parseJsonField } from "@/lib/field-validation";
import { t } from "@/lib/i18n";
import { useCapabilities } from "@/lib/permissions";
import { useEditorLeaveGuard } from "@/lib/leave-guard";
import { JsonPanel } from "@/pages/shared/page-helpers";
import { skillSourceLabel, skillSourceVariant } from "@/pages/skills/skill-labels";
import { NonPersistentStorageNotice } from "@/components/system/StorageNotice";

interface SkillFormState {
  id: string;
  name: string;
  description: string;
  instructions: string;
  tags: string;
  enabled: boolean;
  mcpRequirementsJson: string;
}

/** 作るスキルの ID（URL の path にも使う。backend の `SKILL_ID_PATTERN` と同じ。#926）。 */
const SKILL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;

function skillIdError(value: string): string | undefined {
  const id = value.trim();
  if (!id) return t("skills.idRequired");
  return SKILL_ID_PATTERN.test(id) ? undefined : t("skills.idInvalid");
}

const EMPTY_SKILL_FORM: SkillFormState = {
  id: "",
  name: "",
  description: "",
  instructions: "",
  tags: "",
  enabled: true,
  mcpRequirementsJson: "[]",
};

function skillFormOf(skill: AgentSkill | undefined): SkillFormState {
  if (!skill) return EMPTY_SKILL_FORM;
  return {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    instructions: skill.instructions,
    tags: skill.tags.join(", "),
    enabled: skill.enabled,
    mcpRequirementsJson: JSON.stringify(skill.mcp_requirements, null, 2),
  };
}

export function SkillsPage() {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const editor = useEditorRoute();
  // スキルの追加・変更・削除・再読込は Agent 管理の権限（admin）だけ（#215）。
  const { admin: canManage } = useCapabilities();
  const skills = useQuery({ queryKey: ["skills"], queryFn: agentApi.listSkills });

  function invalidate() {
    return queryClient.invalidateQueries({ queryKey: ["skills"] });
  }

  const deleteMutation = useMutation({
    mutationFn: (skillId: string) => agentApi.deleteSkill(skillId),
    onSuccess: () => {
      toast.success(t("skills.deleted"));
      void invalidate();
    },
    onError: (error) => toast.error(apiErrorMessage(error, t("common.error.operation"))),
  });

  const reloadMutation = useMutation({
    mutationFn: () => agentApi.reloadSkills(),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["skills"] }, { throwOnError: true });
      toast.success(t("common.action.refreshed"));
    },
    // ヘッダーの操作で固定の面が無いため、失敗は danger の Toast（messaging.md §1「失敗を黙って捨てない」）。
    onError: (error) => toast.error(t("skills.reloadFailed"), { description: apiErrorMessage(error, t("common.error.retryLater")) }),
  });

  async function remove(skill: AgentSkill) {
    const ok = await confirm({
      title: t("skills.confirmDeleteTitle"),
      description: t("skills.confirmDeleteMessage", { id: skill.id }),
      confirmLabel: t("skills.delete"),
      cancelLabel: t("common.cancel"),
      tone: "danger",
    });
    if (!ok) return;
    // エディタから削除したら、消えた対象へ戻れないよう履歴を置き換えて一覧へ戻る。
    deleteMutation.mutate(skill.id, { onSuccess: () => editor.removed(skill.id) });
  }

  // Agent Skills 形式でダウンロードする（#1874。外部の Agent に入れる。組み込みは skills/ と同じ内容）。
  const exportMutation = useMutation({
    mutationFn: (skill: AgentSkill) => agentApi.exportSkill(skill.id),
    onSuccess: ({ blob, fileName }) => {
      downloadBlob(blob, fileName);
      toast.success(t("skills.exported", { name: fileName }));
    },
    // 一覧の行・概要の操作で固定の面が無いため、失敗は danger の Toast。
    onError: (error) => toast.error(t("skills.exportFailed"), { description: apiErrorMessage(error, t("common.error.retryLater")) }),
  });

  // 一覧の行と詳細（エディタの概要）で同じ定義を使う。ビルトイン / ファイル / env は読み取り専用。
  const skillActions = (skill: AgentSkill): EntityAction[] => [
    {
      id: "export",
      label: t("skills.export"),
      icon: Download,
      disabled: exportMutation.isPending,
      onSelect: () => exportMutation.mutate(skill),
    },
    {
      id: "delete",
      label: t("skills.delete"),
      icon: Trash2,
      tone: "danger",
      visible: canManage && skill.source === "runtime",
      disabled: deleteMutation.isPending,
      onSelect: () => remove(skill),
    },
  ];

  const list = skills.data?.skills ?? [];
  const [skillQuery, setSkillQuery] = useListSearch("skills");
  // 管理一覧は由来を優先せず、全件の名前順を決めてからページングする。同名は ID で安定させる。
  const visibleSkills = list
    .filter((skill) => matchesSearch(skillQuery, [skill.name, skill.id, skill.description, skill.tags.join(" ")]))
    .sort((left, right) => compareNames(left.name, right.name) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  // 追加できない利用者が `?id=new` を開いたら一覧を出す。
  const target = !canManage && editor.target.kind === "new" ? ({ kind: "list" } as const) : editor.target;

  if (target.kind === "list") {
    return (
      <>
        <PageHeader
          title={t("skills.title")}
          subtitle={t("page.skills.subtitle")}
          actions={
            canManage
              ? [
                  {
                    id: "reload",
                    kind: "utility",
                    label: t("skills.reload"),
                    icon: RefreshCw,
                    loading: reloadMutation.isPending,
                    onClick: () => reloadMutation.mutate(),
                  },
                  {
                    id: "create",
                    kind: "primary",
                    label: t("skills.add"),
                    icon: Plus,
                    // 一覧を読み取れていない間は作らない（messaging.md §3.6.1。#4222）。
                    disabled: dataLoadView(skills, { isEmpty: skills.data?.skills.length === 0 }).blockCreate,
                    onClick: editor.openNew,
                  },
                ]
              : []
          }
          moreActionsLabel={t("common.moreActions")}
        />
        <PageBody>
          <NonPersistentStorageNotice />
          <Section title={t("skills.list")}>
            <ListToolbar
              search={
                <ListSearchField
                  id="skill-search"
                  label={t("skills.search")}
                  value={skillQuery}
                  onSearch={setSkillQuery}
                />
              }
              count={skills.data ? listCount(list.length, visibleSkills.length, Boolean(skillQuery.trim())) : undefined}
              testId="skill-list-toolbar"
            />
            <QueryState query={skills} loadingLabel={t("loading.skills")} skeleton={<TableSkeleton columns={5} />}>
              <SkillTable
                skills={visibleSkills}
                resetKey={skillQuery}
                empty={
                  list.length ? (
                    <NoMatchState title={t("skills.noMatch")} onClear={() => setSkillQuery("")} />
                  ) : (
                    <EmptyState
                      title={t("skills.empty")}
                      hint={canManage ? t("skills.emptyHint") : undefined}
                      action={
                        canManage ? (
                          <Button variant="secondary" icon={Plus} onClick={editor.openNew}>
                            {t("skills.addFirst")}
                          </Button>
                        ) : undefined
                      }
                    />
                  )
                }
                onOpen={(skill) => editor.openItem(skill.id)}
                hrefFor={(skill) => editor.itemHref(skill.id)}
                actionsFor={skillActions}
              />
            </QueryState>
          </Section>
        </PageBody>
      </>
    );
  }

  const skill = target.kind === "edit" ? list.find((candidate) => candidate.id === target.id) : undefined;
  if (target.kind === "edit" && !skill) {
    return (
      <>
        <PageHeader
          title={t("skills.title")}
        />
        <PageBody>
          <QueryState query={skills} loadingLabel={t("loading.skills")} skeleton={<FormSkeleton fields={4} />}>
            <MissingEditorTarget id={target.id} onBack={() => editor.backToList()} />
          </QueryState>
        </PageBody>
      </>
    );
  }

  return (
    <SkillEditor
      key={skill?.id ?? "new"}
      skill={skill}
      actions={skill ? skillActions(skill) : []}
      readOnly={!canManage}
      onBack={() => editor.backToList()}
      onSaved={async (skillId) => {
        await invalidate();
        editor.openItem(skillId, { replace: true });
      }}
    />
  );
}

/**
 * Skill の全画面エディタ（A 型。`?id=new` / `?id=<skill id>`）。
 * 実行時に追加した Skill だけを編集でき、ビルトイン / ファイル / env の Skill は読み取り専用の詳細を出す。
 */
type SkillFieldErrors = {
  id?: string;
  name?: string;
  mcpRequirements?: string;
};

function SkillEditor({
  skill,
  actions,
  readOnly,
  onBack,
  onSaved,
}: {
  skill?: AgentSkill;
  actions: EntityAction[];
  /** 変更の権限がない利用者は、実行時に追加したスキルも読み取り専用の詳細で出す。 */
  readOnly: boolean;
  onBack: () => void;
  onSaved: (skillId: string) => Promise<void>;
}) {
  const edit = useEditableForm<SkillFormState>({ saved: skillFormOf(skill), version: skill?.etag ?? "" });
  const { form, setForm } = edit;
  const queryClient = useQueryClient();
  const [fieldErrors, setFieldErrors] = useState<SkillFieldErrors>({});
  const editingId = skill?.id ?? null;
  const editable = !readOnly && (!skill || skill.source === "runtime");

  // 送る内容は mutate の引数で渡す（クリック直前の入力を closure の古い state で送らない）。
  const saveMutation = useMutation({
    mutationFn: (current: SkillFormState) => {
      const payload = {
        name: current.name,
        description: current.description,
        instructions: current.instructions,
        tags: current.tags
          .split(",")
          .map((tag) => tag.trim())
          .filter(Boolean),
        enabled: current.enabled,
        mcp_requirements: JSON.parse(current.mcpRequirementsJson) as { server_id: string; tool_names: string[] }[],
      };
      if (editingId) {
        return agentApi.updateSkill(editingId, edit.version, payload);
      }
      return agentApi.createSkill({ id: current.id.trim(), ...payload });
    },
    onSuccess: async (saved, current) => {
      toast.success(editingId ? t("skills.updated") : t("skills.created"));
      edit.markSaved(editingId ? skillFormOf(saved) : current, saved.etag, current);
      await onSaved(saved.id);
    },
  });

  const formDirty = editable && edit.dirty;
  const { confirmClose } = useEditorLeaveGuard(formDirty, saveMutation.isPending);

  async function back() {
    if (await confirmClose()) onBack();
  }

  function save() {
    // 未入力・JSON の形式のエラーは欄の下に出し、画面の並び順で最初のエラーの欄へフォーカスする（#531 / #541）。
    const mcpRequirements = parseJsonField(form.mcpRequirementsJson, t("skills.mcpRequirements"), {
      required: true,
      expect: "array",
    });
    const errors: SkillFieldErrors = {
      id: editingId ? undefined : skillIdError(form.id),
      name: form.name.trim() ? undefined : t("skills.nameRequired"),
      mcpRequirements: mcpRequirements.ok ? undefined : mcpRequirements.error,
    };
    setFieldErrors(errors);
    if (
      focusFirstInvalidField([
        ["skill-id", errors.id],
        ["skill-name", errors.name],
        ["skill-mcp-requirements", errors.mcpRequirements],
      ])
    ) {
      return;
    }
    saveMutation.mutate(form);
  }

  const title = skill ? skill.name : t("skills.addTitle");
  return (
    <>
      <PageHeader
        title={title}
        subtitle={skill ? skill.id : t("page.skills.subtitle")}
        // 一覧へ戻るは左上（#618）。確定（作成・保存と変更を破棄）はフォームの末尾の FormActionBar（#1786）。
        back={{ label: t("common.backToList"), ariaLabel: t("editor.backToListOf", { list: t("skills.title") }), onClick: () => void back(), testId: "editor-back" }}
      />
      <PageBody>
        {skill ? (
          // 見出しはタイトルと対象の操作だけにし、利用者が書いた説明は状態の下の本文に全文で出す（#4537）。
          <Card className="min-w-0">
            <CardHeader className="flex-row flex-wrap items-start justify-between gap-block">
              <CardTitle className="flex items-center gap-action">
                <Blocks size={20} aria-hidden />
                {t("editor.overview")}
              </CardTitle>
              <ObjectActionBar
                actions={actions}
                ariaLabel={t("common.entityActions", { name: skill.name })}
                moreLabel={t("common.moreActions")}
                testId="skill-object-actions"
              />
            </CardHeader>
            <CardContent className="grid min-w-0 grid-cols-1">
              <div className="flex flex-wrap items-center gap-action">
                <StatusBadge variant={skillSourceVariant(skill.source)} label={skillSourceLabel(skill.source)} icon={false} />
                <StatusBadge
                  variant={skill.enabled ? "success" : "neutral"}
                  label={skill.enabled ? t("agent.enabled") : t("agent.disabled")}
                />
              </div>
              {skill.description ? (
                <p className="min-w-0 text-sm text-fg [overflow-wrap:anywhere]" data-testid="skill-overview-description">
                  {skill.description}
                </p>
              ) : null}
              {!editable && !readOnly ? <Banner severity="info">{t("skills.readOnly")}</Banner> : null}
            </CardContent>
          </Card>
        ) : null}
        {skill && !editable ? (
          <SkillReadOnlyDetail skill={skill} />
        ) : (
          // 保存の対象（基本・依存）を包み、その末尾に確定の行を置く（#1786）。
          <div className="min-w-0 space-y-section">
            <Section title={t("skills.basic")}>
              <Card className="min-w-0">
                {/* 通常の欄は FormGrid の既定幅、指示だけ所属カードの全幅にする。 */}
                <CardContent>
                  <FormGrid>
                    {/* ID は作成時だけ入力でき、必須（backend の create_agent_skill と送信ガード）。 */}
                    <TextField
                      id="skill-id"
                      width="md"
                      label={t("skills.id")}
                      required={!editingId}
                      helper={editingId ? undefined : t("skills.idHint")}
                      error={fieldErrors.id}
                      value={form.id}
                      disabled={Boolean(editingId)}
                      onValueChange={(value) => {
                        setForm({ ...form, id: value });
                        setFieldErrors((current) => ({ ...current, id: undefined }));
                      }}
                    />
                    <TextField
                      id="skill-name"
                      width="md"
                      label={t("skills.name")}
                      required
                      error={fieldErrors.name}
                      value={form.name}
                      onValueChange={(value) => {
                        setForm({ ...form, name: value });
                        setFieldErrors((current) => ({ ...current, name: undefined }));
                      }}
                    />
                    <TextareaField
                      id="skill-description"
                      rows={3}
                      width="full"
                      label={t("agent.description")}
                      className="col-span-full"
                      value={form.description}
                      onValueChange={(value) => setForm({ ...form, description: value })}
                    />
                    <TextField
                      id="skill-tags"
                      width="lg"
                      label={t("skills.tags")}
                      className="col-span-full"
                      helper={t("skills.tagsHint")}
                      value={form.tags}
                      onValueChange={(value) => setForm({ ...form, tags: value })}
                    />
                  </FormGrid>
                  <FormGrid columns={1} width="full">
                    <TextareaField
                      id="skill-instructions"
                      width="full"
                      label={t("skills.instructions")}
                      className="col-span-full"
                      rows={8}
                      value={form.instructions}
                      onValueChange={(value) => setForm({ ...form, instructions: value })}
                    />
                  </FormGrid>
                  <FormGrid>
                    <label className="col-span-full flex items-center gap-action text-sm text-fg">
                      <Switch
                        checked={form.enabled}
                        aria-label={t("skills.enabledLabel")}
                        onCheckedChange={(checked) => setForm({ ...form, enabled: checked })}
                      />
                      {t("skills.enabledLabel")}
                    </label>
                  </FormGrid>
                </CardContent>
              </Card>
            </Section>
            <Section title={t("skills.dependencies")}>
              <Card className="min-w-0">
                <CardContent>
                  <FormGrid columns={1}>
                    <TextareaField
                      id="skill-mcp-requirements"
                      width="full"
                      label={t("skills.mcpRequirements")}
                      required
                      error={fieldErrors.mcpRequirements}
                      helper={t("skills.mcpRequirementsHint")}
                      value={form.mcpRequirementsJson}
                      rows={8}
                      monospace
                      spellCheck={false}
                      onValueChange={(value) => {
                        setForm({ ...form, mcpRequirementsJson: value });
                        setFieldErrors((current) => ({ ...current, mcpRequirements: undefined }));
                      }}
                    />
                  </FormGrid>
                </CardContent>
              </Card>
            </Section>
            {/* 保存の失敗は確定の行の直上の 1 か所だけ（messaging.md §3.3.1。#585 / #1786）。 */}
            <SaveErrorBanner
              message={saveMutation.error ? apiErrorMessage(saveMutation.error, t("common.error.operation")) : null}
              attemptKey={saveMutation.submittedAt}
              testId="skill-save-error"
              onReloadLatest={edit.reloadOnConflict(saveMutation.error, async () => {
                const latest = await agentApi.getSkill(skill?.id ?? "");
                void queryClient.invalidateQueries({ queryKey: ["skills"] });
                saveMutation.reset();
                setFieldErrors({});
                return { saved: skillFormOf(latest), version: latest.etag };
              })}
            />
            {/* 確定はフォームの末尾の左（作成・保存 → 変更を破棄）。最後のカードの下に置き、画面の下端に貼り付けない（#1786 / #2715）。 */}
            {editable ? (
            <FormActionBar
              ariaLabel={t("editor.actions.formLabel")}
              testId="skill-form-actions"
              primaryActions={[
                {
                  id: "save",
                  label: editingId ? t("common.save") : t("common.create"),
                  icon: Save,
                  loading: saveMutation.isPending,
                  onClick: save,
                },
              ]}
              secondaryActions={[
                {
                  id: "discard",
                  label: t("editor.actions.discard"),
                  icon: RotateCcw,
                  disabled: !formDirty || saveMutation.isPending,
                  onClick: () => {
                    edit.discard();
                    setFieldErrors({});
                  },
                },
              ]}
            />
            ) : null}
          </div>
        )}
      </PageBody>
    </>
  );
}

function SkillTable({
  skills,
  resetKey,
  empty,
  onOpen,
  hrefFor,
  actionsFor,
}: {
  skills: AgentSkill[];
  resetKey?: unknown;
  empty: ReactNode;
  onOpen: (skill: AgentSkill) => void;
  /** 名前のリンクの URL（新しいタブで開ける。#583）。 */
  hrefFor: (skill: AgentSkill) => string;
  actionsFor: (skill: AgentSkill) => EntityAction[];
}) {
  const columns: DataTableColumn<AgentSkill>[] = [
    {
      key: "name",
      header: t("skills.skill"),
      sortable: true,
      sortValue: (skill) => skill.name,
      rowHeader: true,
      render: (skill) => (
        <RowTitleButton title={skill.name} subtitle={skill.id} href={hrefFor(skill)} onClick={() => onOpen(skill)} />
      ),
    },
    {
      key: "source",
      header: t("skills.source"),
      sortable: true,
      sortValue: (skill) => skillSourceLabel(skill.source),
      narrow: "summary",
      render: (skill) => (
        <StatusBadge variant={skillSourceVariant(skill.source)} label={skillSourceLabel(skill.source)} icon={false} />
      ),
    },
    {
      key: "enabled",
      header: t("common.status"),
      sortable: true,
      sortValue: (skill) => (skill.enabled ? t("agent.enabled") : t("agent.disabled")),
      render: (skill) => (
        <StatusBadge
          variant={skill.enabled ? "success" : "neutral"}
          label={skill.enabled ? t("agent.enabled") : t("agent.disabled")}
        />
      ),
    },
    {
      key: "tags",
      header: t("skills.tags"),
      narrow: "summary",
      className: "text-xs text-fg-muted",
      render: (skill) => (skill.tags.length ? skill.tags.join(", ") : "-"),
      renderSummary: (skill) => (skill.tags.length ? skill.tags.join(", ") : null),
    },
    {
      key: "actions",
      header: t("settings.mcpServers.actions"),
      align: "right",
      render: (skill) => (
        <RowActionMenu
          actions={actionsFor(skill)}
          ariaLabel={t("common.entityActions", { name: skill.name })}
          testId={`skill-row-actions-${skill.id}`}
        />
      ),
    },
  ];

  return (
    <PagedDataTable
      pageKey="skills"
      defaultSort={{ key: "name", direction: "asc" }}
      growToViewport
      scrollTestId="skills-scroll-region"
      resetKey={resetKey}
      rows={skills}
      columns={columns}
      getRowKey={(skill) => skill.id}
      onRowClick={onOpen}
      rowProps={(skill) => ({ className: "align-top", "data-testid": `skill-row-${skill.id}` })}
      // 狭い画面は名前・状態・操作だけを列で出し、ほかは名前の下の補足に畳む（#6297）。表の最小の幅は md 以上だけ。
      tableClassName="w-full md:min-w-[44rem]"
      ariaLabel={t("skills.list")}
      empty={empty}
    />
  );
}

function SkillReadOnlyDetail({ skill }: { skill: AgentSkill }) {
  return (
    <>
      <Section title={t("skills.instructions")}>
        <Card className="min-w-0">
          <CardContent
            className={`${INFORMATION_CARD_LIST_SCROLL_CLASS} ${INFORMATION_TABLE_FOCUS_CLASS}`}
            role="region"
            aria-label={t("skills.instructions")}
            tabIndex={0}
          >
            {/* 指示は Markdown（手順・結果ごとの対応）として表示する（#1795）。 */}
            {skill.instructions.trim() ? (
              // 共有の MarkdownText（#1808）。Section（h2）の下なので最上位の見出しは h3。
              <MarkdownText text={skill.instructions} headingLevel={3} testId="skill-instructions-view" />
            ) : (
              <p className="text-sm text-fg">-</p>
            )}
            <p className="text-xs text-fg-muted">{`${t("skills.tags")}: ${skill.tags.length ? skill.tags.join(", ") : "-"}`}</p>
          </CardContent>
        </Card>
      </Section>
      <Section title={t("skills.dependencies")}>
        <Card className="min-w-0">
          <CardContent>
            <div className="grid min-w-0 gap-block md:grid-cols-2">
              <JsonPanel title={t("skills.mcpRequirements")} value={skill.mcp_requirements} />
              {/* SKILL.md と同じディレクトリの references/ の参照文書（本文は Run のときだけ読む。#1803）。 */}
              <JsonPanel title={t("skills.references")} value={skill.references} />
            </div>
          </CardContent>
        </Card>
      </Section>
    </>
  );
}
