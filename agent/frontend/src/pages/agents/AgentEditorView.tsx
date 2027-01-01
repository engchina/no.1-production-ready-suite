import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Bot, FlaskConical, Rocket, RotateCcw, Save } from "lucide-react";
import {
  MessageText,
  FieldSkeleton,
  Banner,
  CombinedBanner,
  Button,
  ButtonLink,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  FormActionBar,
  FormGrid,
  ListPicker,
  ListSkeleton,
  ObjectActionBar,
  TimedLoadingState,
  PageHeader,
  EDIT_CONFLICT_CODE,
  SaveErrorBanner,
  Section,
  StatusBadge,
  Switch,
  toast,
  useConfirm,
  type EntityAction,
  PageBody,
  SearchableSelectField,
  SelectField,
  TabPanel,
  Tabs,
  TextareaField,
  TextField,
  type ListPickerItem,
  type SelectFieldOption,
  apiErrorMessage,
} from "@production-ready/ui";
import {
  ApiError,
  agentApi,
  type ClarificationPolicy,
  type UngroundedAnswerPolicy,
  type AgentDataScopes,
  type AgentOutputField,
  type AgentDraftSuggestion,
  type AgentProfile,
  type AgentTemplate,
  type AgentProfilePatchPayload,
  type AgentSkill,
  type BuiltinRuntimeModel,
  type SkillPolicy,
} from "@/lib/api";
import { DataLoadFailure } from "@/components/DataLoadStates";
import { matchesSearch } from "@/components/ListFilters";
import { AgentDataScopeSection, normalizeDataScopes } from "@/components/agents/AgentDataScopeSection";
import {
  AgentOutputFieldsSection,
  normalizeOutputFields,
  outputFieldErrors,
  type OutputFieldErrors,
} from "@/components/agents/AgentOutputFieldsSection";
import { AgentDraftAssistant } from "@/components/agents/AgentDraftAssistant";
import { AgentTemplatePicker } from "@/components/agents/AgentTemplatePicker";
import { SkillUpdateDiffDisclosure } from "@/components/agents/SkillUpdateDiff";
import { evaluationHref, useSkillUpdatePublish } from "@/components/agents/SkillUpdatesPanel";
import { useCanEditEvaluationSets } from "@/components/evaluation/AddToEvaluationCase";
import { AgentChat, formatNumber } from "@production-ready/system-settings/agent-chat";
import { t } from "@/lib/i18n";
import { sameDraft, useDirtySources, useEditorLeaveGuard } from "@/lib/leave-guard";
import { searchableSelectLabels } from "@/lib/searchable-select-labels";
import { AgentVersionBadges, AgentVersionsSection } from "@/pages/agents/AgentsPage";
import { focusField, formatDate } from "@/pages/shared/page-helpers";
import { skillSourceLabel, skillSourceVariant } from "@/pages/skills/skill-labels";

interface AgentDraft {
  name: string;
  description: string;
  instructions: string;
  skill_ids: string[];
  model_id: string;
  /** データの範囲（#1378。ID を並べ替え、空の接続は持たない形）。 */
  data_scopes: AgentDataScopes;
  /** 回答前の確認（#1839）。曖昧な質問の扱いと確認の上限（往復）。 */
  clarification_policy: ClarificationPolicy;
  clarification_max_rounds: number;
  /** 資料・データで確かめていない回答の扱い（#5859）。 */
  ungrounded_answer_policy: UngroundedAnswerPolicy;
  /** スキルの更新の扱い（#1867。固定 / 常に最新）。 */
  skill_policy: SkillPolicy;
  /** 出力の項目（#2549）。 */
  output_fields: AgentOutputField[];
}

/**
 * 確認の上限（往復）の選択肢と、新しく作るときの値。NL2SQL の業務プロファイルと同じく 1〜6 回・既定 3 回（#6455）。
 * backend の `confirmation.DEFAULT_MAX_ROUNDS` / `MAX_ROUNDS_LIMIT`。
 */
const DEFAULT_CLARIFICATION_MAX_ROUNDS = 3;
const CLARIFICATION_MAX_ROUNDS_OPTIONS = [1, 2, 3, 4, 5, 6] as const;

/** 保存済みの内容と版が変わったかを比べる値。 */
function savedKeyOf(agent: AgentProfile | undefined): string {
  return JSON.stringify([agentDraftOf(agent), agent?.etag]);
}

function agentDraftOf(agent: AgentProfile | undefined): AgentDraft {
  return {
    name: agent?.name ?? "",
    description: agent?.description ?? "",
    instructions: agent?.instructions ?? "",
    // Skill の選択は集合なので並べ替えて比べる。
    skill_ids: [...(agent?.skill_ids ?? [])].sort(),
    model_id: agent?.model_id ?? "",
    data_scopes: normalizeDataScopes(agent?.data_scopes),
    clarification_policy: agent?.clarification_policy === "assume" ? "assume" : "confirm",
    clarification_max_rounds: agent?.clarification_max_rounds ?? DEFAULT_CLARIFICATION_MAX_ROUNDS,
    // この項目の無い保存済みの業務 Agent は既定（注意を付けて表示する）。
    ungrounded_answer_policy: agent?.ungrounded_answer_policy === "refuse" ? "refuse" : "annotate",
    skill_policy: agent?.skill_policy === "latest" ? "latest" : "pinned",
    output_fields: normalizeOutputFields(agent?.output_fields ?? []),
  };
}

/** 編集画面のタブ（#2515）。「試す」は保存済みの下書きで会話する。 */
type EditorTab = "settings" | "try";

/** エディタの dirty を親へ知らせる。unmount 時は false を知らせる。 */
function useReportDirty(dirty: boolean, onDirtyChange: (dirty: boolean) => void) {
  const callbackRef = useRef(onDirtyChange);
  // 最新の callback を commit 時に入れる（render 中に ref を書かない）。下の effect より先に走る。
  useLayoutEffect(() => {
    callbackRef.current = onDirtyChange;
  });
  useEffect(() => {
    callbackRef.current(dirty);
  }, [dirty]);
  useEffect(() => () => callbackRef.current(false), []);
}

/**
 * 業務 Agent の全画面エディタ（A 型。`?id=new` / `?id=<agent id>`）。
 * 有効 / 無効は対象の操作（一覧の行メニュー・概要の ObjectActionBar）で切り替え、フォームの下書きには含めない
 * （切り替えで一覧を取り直しても、編集中の内容を上書きしない）。新規作成だけは初期状態をフォームで選ぶ。
 */
export function AgentEditorView({
  agent,
  availableSkills,
  skillsLoading,
  skillsError,
  onRetrySkills,
  models,
  defaultModelId,
  modelsLoading,
  modelsError,
  onRetryModels,
  ungroundedNotice,
  actions,
  readOnly,
  sharing,
  onBack,
  onCreated,
}: {
  agent?: AgentProfile;
  availableSkills: AgentSkill[];
  /** Skill を取得中は「取得できません」と誤って出さず、読み込み中の表示にする。 */
  skillsLoading: boolean;
  skillsError: Error | null;
  /** スキルの候補の取り直し（読み取りの失敗の再試行。#4222）。 */
  onRetrySkills: () => void;
  /** 組み込み Runtime で選べるモデル（システム設定 > モデル の登録モデル。#754）。 */
  models: BuiltinRuntimeModel[];
  /** 空を選んだときに使う既定のテキストモデル（表示用）。 */
  defaultModelId: string;
  modelsLoading: boolean;
  /** モデルの候補の読み取りの失敗（候補なしと分けて再試行を出す。#4222）。 */
  modelsError: Error | null;
  onRetryModels: () => void;
  /** 資料・データで確かめていない回答に付ける注意の文（backend の文。案内に差し込む。#5859）。 */
  ungroundedNotice: string;
  actions: EntityAction[];
  /** 変更の権限がない利用者は閲覧だけ（保存を出さず、入力を無効にする）。 */
  readOnly: boolean;
  /** 個人の業務 Agent の共有（申請・承認。#2523）。概要の下に出す。 */
  sharing?: ReactNode;
  onBack: () => void;
  onCreated: (agent: AgentProfile) => void;
}) {
  const queryClient = useQueryClient();
  const saved = agentDraftOf(agent);
  const savedKey = savedKeyOf(agent);
  const [name, setName] = useState(saved.name);
  const [agentDescription, setAgentDescription] = useState(saved.description);
  const [instructions, setInstructions] = useState(saved.instructions);
  const [newEnabled, setNewEnabled] = useState(true);
  const [skillIds, setSkillIds] = useState<string[]>(saved.skill_ids);
  const [modelId, setModelId] = useState(saved.model_id);
  const [dataScopes, setDataScopes] = useState<AgentDataScopes>(saved.data_scopes);
  const [clarificationPolicy, setClarificationPolicy] = useState<ClarificationPolicy>(saved.clarification_policy);
  const [clarificationMaxRounds, setClarificationMaxRounds] = useState(saved.clarification_max_rounds);
  const [ungroundedAnswerPolicy, setUngroundedAnswerPolicy] = useState<UngroundedAnswerPolicy>(
    saved.ungrounded_answer_policy,
  );
  const [skillPolicy, setSkillPolicy] = useState<SkillPolicy>(saved.skill_policy);
  const [outputFields, setOutputFields] = useState<AgentOutputField[]>(saved.output_fields);
  const [outputErrors, setOutputErrors] = useState<OutputFieldErrors>({});
  // スキルの更新だけを公開する（#1867。下書きの変更は公開しない）。
  const publishSkillUpdates = useSkillUpdatePublish();
  const [baseline, setBaseline] = useState<AgentDraft>(saved);
  // 最後に取り込んだ保存済みの内容と、保存で `If-Match` に送る下書きの版（#7584）。
  const [seenKey, setSeenKey] = useState(savedKey);
  const [version, setVersion] = useState(agent?.etag ?? "");
  const [nameError, setNameError] = useState<string | null>(null);
  // 新規作成で選んだ業種テンプレート（#780）。作成した業務 Agent に残す（#810）。
  const [templateId, setTemplateId] = useState<string | null>(null);
  // テンプレートの評価ケースで評価セットを作るか（既定はオン。品質評価の権限を持つ利用者だけ。#810）。
  const canCreateEvaluationSet = useCanEditEvaluationSets();
  const [templateEvaluationSet, setTemplateEvaluationSet] = useState(true);
  // 説明から作った下書きの評価の問い（#2519）。作成と同時に評価セットとして保存できる（既定はオン）。
  const [draftCases, setDraftCases] = useState<AgentDraftSuggestion["evaluation_cases"]>([]);
  const [saveDraftCases, setSaveDraftCases] = useState(true);
  const confirmTemplate = useConfirm();
  // 「設定」と「試す」（#2515）。タブを移ってもフォームの入力はこの画面が持つので残る。
  const [tab, setTab] = useState<EditorTab>("settings");

  async function applyTemplate(template: AgentTemplate) {
    const touched = Boolean(name.trim() || agentDescription.trim() || instructions.trim() || skillIds.length);
    if (touched && templateId !== template.id) {
      const ok = await confirmTemplate({
        title: t("agent.template.replaceTitle"),
        description: t("agent.template.replaceDescription", { name: template.name }),
        confirmLabel: t("agent.template.replace"),
        tone: "warning",
      });
      if (!ok) return;
    }
    // 使えない（登録されていない）Skill は外して知らせる。
    const known = new Set(availableSkills.map((skill) => skill.id));
    const usable = template.skill_ids.filter((skillId) => known.has(skillId));
    const missing = template.skill_ids.filter((skillId) => !known.has(skillId));
    setName(template.name);
    setNameError(null);
    setAgentDescription(template.description);
    setInstructions(template.instructions);
    setSkillIds([...usable].sort());
    setOutputFields(normalizeOutputFields(template.output_fields ?? []));
    setOutputErrors({});
    setTemplateId(template.id);
    setDraftCases([]);
    toast.success(t("agent.template.applied", { name: template.name }), {
      description: missing.length ? t("agent.template.skillsMissing", { skills: missing.join("、") }) : undefined,
    });
  }

  /** 説明から作った下書きをフォームに入れる（#2519・#2561。入力済みなら確認してから置き換える。保存はしない）。 */
  async function applyDraftSuggestion(suggestion: AgentDraftSuggestion) {
    const touched = Boolean(
      name.trim() || agentDescription.trim() || instructions.trim() || skillIds.length || outputFields.length,
    );
    if (touched) {
      const ok = await confirmTemplate({
        title: t("agent.draftAssistant.replaceTitle"),
        description: t("agent.draftAssistant.replaceDescription"),
        confirmLabel: t("agent.template.replace"),
        tone: "warning",
      });
      if (!ok) return;
    }
    const known = new Set(availableSkills.map((skill) => skill.id));
    setName(suggestion.name);
    setNameError(null);
    setAgentDescription(suggestion.description);
    setInstructions(suggestion.instructions);
    setSkillIds(suggestion.skill_ids.filter((skillId) => known.has(skillId)).sort());
    setDataScopes(normalizeDataScopes(suggestion.data_scopes));
    setOutputFields(normalizeOutputFields(suggestion.output_fields ?? []));
    setTemplateId(null);
    setDraftCases(suggestion.evaluation_cases);
    toast.success(t("agent.draftAssistant.applied"));
  }

  const createAgent = useMutation({
    mutationFn: agentApi.createAgent,
    onSuccess: async (created) => {
      toast.success(t("agent.created"));
      setBaseline(draft);
      if (created.template_id && canCreateEvaluationSet && templateEvaluationSet) {
        // 評価セットの作成に失敗しても業務 Agent は作れている。品質評価の画面から作り直せる（#810）。
        try {
          const evaluationSet = await agentApi.createEvaluationSetFromTemplate(created.id);
          void queryClient.invalidateQueries({ queryKey: ["evaluation-sets"] });
          toast.success(t("evaluation.sets.fromTemplateCreated", { name: evaluationSet.name }));
        } catch (error) {
          toast.error(t("agent.template.evaluationSetFailed"), {
            description: apiErrorMessage(error, t("common.error.retryLater")),
          });
        }
      } else if (!created.template_id && draftCases.length && canCreateEvaluationSet && saveDraftCases) {
        // 説明から作った評価の問い（#2519）。失敗しても業務 Agent は作れている。品質評価の画面から作り直せる。
        try {
          const evaluationSet = await agentApi.createEvaluationSet({
            agent_id: created.id,
            name: t("agent.draftAssistant.setName", { name: created.name }),
            description: t("agent.draftAssistant.setDescription"),
            cases: draftCases,
          });
          void queryClient.invalidateQueries({ queryKey: ["evaluation-sets"] });
          toast.success(t("evaluation.sets.fromTemplateCreated", { name: evaluationSet.name }));
        } catch (error) {
          toast.error(t("agent.template.evaluationSetFailed"), {
            description: apiErrorMessage(error, t("common.error.retryLater")),
          });
        }
      }
      // 一覧を取り直してから作成した Agent のエディタへ移る（戻るで空の新規フォームへ戻さない）。
      await queryClient.invalidateQueries({ queryKey: ["agents"] });
      onCreated(created);
    },
  });
  const patchAgent = useMutation({
    mutationFn: (payload: AgentProfilePatchPayload) => agentApi.patchAgent(agent?.id ?? "", version, payload),
    onSuccess: (updated, payload) => {
      toast.success(t("agent.saved"));
      // 保存に成功した内容と版を基準にする（一覧の再取得を待たずに dirty を解く）。
      setVersion(updated.etag);
      // 保存で上書きした前の一覧の内容を、取り直しが届くまでフォームへ戻さない。
      setSeenKey(savedKey);
      setBaseline({
        name: payload.name ?? "",
        description: payload.description ?? "",
        instructions: payload.instructions ?? "",
        skill_ids: [...(payload.skill_ids ?? [])].sort(),
        model_id: payload.model_id ?? "",
        data_scopes: normalizeDataScopes(payload.data_scopes),
        clarification_policy: payload.clarification_policy ?? "confirm",
        clarification_max_rounds: payload.clarification_max_rounds ?? DEFAULT_CLARIFICATION_MAX_ROUNDS,
        ungrounded_answer_policy: payload.ungrounded_answer_policy ?? "annotate",
        skill_policy: payload.skill_policy ?? "pinned",
        output_fields: normalizeOutputFields(payload.output_fields ?? []),
      });
      void queryClient.invalidateQueries({ queryKey: ["agents"] });
    },
  });
  const pending = createAgent.isPending || patchAgent.isPending;

  /** 保存済みの内容と、その版を、フォームと基準に取り込む。 */
  function takeSaved(latest: AgentProfile) {
    const next = agentDraftOf(latest);
    setSeenKey(savedKeyOf(latest));
    setVersion(latest.etag);
    setBaseline(next);
    fillForm(next);
  }

  function fillForm(next: AgentDraft) {
    setName(next.name);
    setAgentDescription(next.description);
    setInstructions(next.instructions);
    setSkillIds(next.skill_ids);
    setModelId(next.model_id);
    setDataScopes(next.data_scopes);
    setClarificationPolicy(next.clarification_policy);
    setClarificationMaxRounds(next.clarification_max_rounds);
    setUngroundedAnswerPolicy(next.ungrounded_answer_policy);
    setSkillPolicy(next.skill_policy);
    setOutputFields(next.output_fields);
    setOutputErrors({});
    setNameError(null);
  }

  const draft: AgentDraft = {
    name,
    description: agentDescription,
    instructions,
    skill_ids: [...skillIds].sort(),
    model_id: modelId,
    data_scopes: normalizeDataScopes(dataScopes),
    clarification_policy: clarificationPolicy,
    clarification_max_rounds: clarificationMaxRounds,
    ungrounded_answer_policy: ungroundedAnswerPolicy,
    skill_policy: skillPolicy,
    output_fields: normalizeOutputFields(outputFields),
  };
  // Agent のフォームの dirty を 1 つの離脱ガードで守る（#87）。
  const dirtySources = useDirtySources();
  const formDirty = !sameDraft(draft, baseline) || (!agent && !newEnabled);
  // 保存済みの内容が変わったら、変更していないときだけフォームを取り直す。編集中の内容は上書きせず、編集を始めた
  // ときの版のまま送る（ほかの人が先に保存していれば、サーバーが断る。#87・#7584）。
  if (agent && savedKey !== seenKey && !formDirty) takeSaved(agent);
  useReportDirty(formDirty, (dirty) => dirtySources.report("agent", dirty));
  const { confirmClose } = useEditorLeaveGuard(dirtySources.anyDirty, pending);

  async function back() {
    if (await confirmClose()) onBack();
  }

  function setSkillSelected(skillId: string, selected: boolean) {
    setSkillIds((current) => {
      const next = current.filter((id) => id !== skillId);
      return selected ? [...next, skillId].sort() : next;
    });
  }

  /** 「変更を破棄」: 保存済みの内容（新規は空のフォーム）に戻す（#618。確認は出さない。RAG と同じ）。 */
  function discardChanges() {
    fillForm(baseline);
    setNewEnabled(true);
    setTemplateId(null);
    setDraftCases([]);
  }

  // スキルの選択は ListPicker（検索・表示中をすべて選択・選択中だけ表示・キーボード。page-archetypes.md「大量の候補から選ぶ」）。
  const [skillSearch, setSkillSearch] = useState("");
  const skillItem = (skill: AgentSkill): ListPickerItem => ({
    key: skill.id,
    label: skill.name,
    textValue: skill.name,
    description: skill.description || skill.id,
    meta: (
      <span className="flex shrink-0 flex-wrap items-center gap-action">
        <StatusBadge variant={skillSourceVariant(skill.source)} label={skillSourceLabel(skill.source)} icon={false} />
        {/* RAG の回答をそのまま返すスキル（#5342）。選ぶ前に分かるよう候補にも出す。 */}
        {skill.final_answer_tools?.length ? (
          <StatusBadge variant="info" label={t("agent.finalAnswer.badge")} icon={false} />
        ) : null}
        {skill.enabled ? null : <StatusBadge variant="neutral" label={t("agent.disabled")} />}
      </span>
    ),
  });
  // 割り当て済みで登録から消えたスキル（スキルの削除・宣言の変更による）。選択の一覧に出さないと
  // 外せず、保存・公開が「登録されていないスキル」で断られ続けるため、ID を名前にした行で出す（#925）。
  const knownSkillIds = new Set(availableSkills.map((skill) => skill.id));
  const missingSkillIds = skillsLoading || skillsError ? [] : skillIds.filter((skillId) => !knownSkillIds.has(skillId));
  const missingSkillItem = (skillId: string): ListPickerItem => ({
    key: skillId,
    label: skillId,
    textValue: skillId,
    description: t("agent.skillPicker.missingDescription", { id: skillId }),
    meta: <StatusBadge variant="danger" label={t("agent.skillPicker.missing")} />,
  });
  const missingSkillItems = missingSkillIds.map(missingSkillItem);
  const skillItems = [
    ...missingSkillItems.filter((item) => matchesSearch(skillSearch, [item.key])),
    ...availableSkills
      .filter((skill) => matchesSearch(skillSearch, [skill.name, skill.id, skill.description]))
      .map(skillItem),
  ];
  const selectedSkillItems = [
    ...missingSkillItems,
    ...availableSkills.filter((skill) => skillIds.includes(skill.id)).map(skillItem),
  ];
  // 削除されたスキル（#5342）: 下書きの選択の見つからないスキルと、API の下書き・公開中の版の unavailable_skill_ids。
  // 公開中の版のものは、選び直して公開するまで残る。
  const unavailableSkillIds = [...new Set([...missingSkillIds, ...(agent?.unavailable_skill_ids ?? [])])];
  // RAG の回答をそのまま返すスキル（final_answer_tools。#5342）を選んでいたら、回答の書き方の置き場を示す。
  // モデルが回答を書くスキル（判定は backend。スキルの一覧の model_writes_answer。#5867）も選んでいれば示さない。
  const selectedSkills = availableSkills.filter((skill) => skillIds.includes(skill.id));
  const modelWritesAnswer = selectedSkills.some((skill) => skill.enabled && skill.model_writes_answer);
  // 「資料・データで確かめていない回答」は、資料・業務データのツールを宣言したスキルを選んだときだけ効く（#5859）。
  const usesGroundingSkills = selectedSkills.some((skill) => skill.enabled && skill.grounding);
  const finalAnswerSkillNames = modelWritesAnswer
    ? []
    : selectedSkills.filter((skill) => skill.final_answer_tools?.length).map((skill) => skill.name);
  // 公開は保存済みの下書きを版にする。画面の入力と違う内容を公開しないよう、未保存の変更があるあいだは
  // 押せなくする（自動実行の「今すぐ実行」と同じ。#925）。
  const publishBlocked = formDirty && actions.some((action) => action.id === "publish" && action.visible !== false);
  const editorActions = actions.map((action) =>
    action.id === "publish" ? { ...action, disabled: Boolean(action.disabled) || formDirty } : action
  );

  function saveAgent() {
    setNameError(null);
    if (!name.trim()) {
      setNameError(t("agent.nameRequired"));
      focusField(`${fieldId}-agent-name`);
      return;
    }
    // 出力の項目の key の形・重なり・表示名の空は、保存の前に欄で知らせる（#2549）。
    const fieldErrors = outputFieldErrors(outputFields);
    setOutputErrors(fieldErrors);
    const firstInvalid = Object.keys(fieldErrors).map(Number).sort((a, b) => a - b)[0];
    if (firstInvalid !== undefined) {
      focusField(`${fieldId}-output-${firstInvalid}-${fieldErrors[firstInvalid].label ? "label" : "key"}`);
      return;
    }
    const payload = {
      name: name.trim(),
      description: agentDescription.trim(),
      instructions: instructions.trim(),
      skill_ids: skillIds,
      model_id: modelId,
      data_scopes: normalizeDataScopes(dataScopes),
      clarification_policy: clarificationPolicy,
      clarification_max_rounds: clarificationMaxRounds,
      ungrounded_answer_policy: ungroundedAnswerPolicy,
      skill_policy: skillPolicy,
      output_fields: normalizeOutputFields(outputFields),
    };
    if (agent) {
      setName(payload.name);
      setAgentDescription(payload.description);
      setInstructions(payload.instructions);
      patchAgent.mutate(payload);
      return;
    }
    createAgent.mutate({ ...payload, enabled: newEnabled, ...(templateId ? { template_id: templateId } : {}) });
  }

  const fieldId = agent?.id ?? "new";
  const title = agent ? agent.name : t("agent.create");
  // 試せるのは保存済みの業務 Agent を変更できる利用者（下書きの実行は Agent 管理だけ。#770）。
  const canTry = Boolean(agent) && !readOnly;
  const activeTab: EditorTab = canTry ? tab : "settings";
  // 試すのは保存した下書き。画面の入力と違う内容で試さないよう、未保存の変更があるあいだは送らない（公開と同じ）。
  const tryBlockedReason = !agent
    ? null
    : !agent.enabled
      ? t("agent.try.disabled")
      : formDirty
        ? t("agent.try.unsaved")
        : null;
  const error = createAgent.error ?? patchAgent.error;
  const saveAttemptKey = Math.max(createAgent.submittedAt, patchAgent.submittedAt);
  const reloadLatest = async () => {
    await queryClient.refetchQueries({ queryKey: ["agents"], exact: true }, { throwOnError: true });
    // 確認を待つ間にも一覧が届くので、描画のときの値ではなく、読み直した内容をそのまま取り込む。
    const latest = queryClient
      .getQueryData<Awaited<ReturnType<typeof agentApi.listAgents>>>(["agents"])
      ?.agents.find((item) => item.id === agent?.id);
    if (!latest) throw new Error("agent not found");
    takeSaved(latest);
    patchAgent.reset();
  };
  const onReloadLatest =
    error instanceof ApiError && error.errorCode === EDIT_CONFLICT_CODE ? reloadLatest : undefined;

  return (
    <>
      <PageHeader
        title={title}
        subtitle={agent ? agent.id : t("page.agents.subtitle")}
        // 一覧へ戻るは左上（#618）。確定（作成・保存と変更を破棄）はフォームの末尾の FormActionBar（#1786）。
        back={{ label: t("common.backToList"), ariaLabel: t("editor.backToListOf", { list: t("nav.agents") }), onClick: () => void back(), testId: "editor-back" }}
        tabs={
          canTry ? (
            <Tabs
              idPrefix="agent-editor"
              ariaLabel={t("agent.editor.tabs")}
              value={activeTab}
              onChange={(id) => setTab(id === "try" ? "try" : "settings")}
              items={[
                { id: "settings", label: t("agent.editor.tab.settings") },
                { id: "try", label: t("agent.editor.tab.try") },
              ]}
            />
          ) : undefined
        }
      />
      <PageBody>
        {agent && canTry ? (
          <TabPanel idPrefix="agent-editor" id="try" value={activeTab}>
            <Section title={t("agent.try.title")}>
              {tryBlockedReason ? (
                <div data-testid="agent-try-blocked">
                  <Banner
                    severity="warning"
                    action={
                      formDirty && agent.enabled ? (
                        <Button size="sm" icon={Save} loading={pending} onClick={saveAgent} data-testid="agent-try-save">
                          {t("common.save")}
                        </Button>
                      ) : undefined
                    }
                  >
                    {tryBlockedReason}
                  </Banner>
                </div>
              ) : null}
              <SaveErrorBanner
                message={error ? apiErrorMessage(error, t("common.error.save")) : null}
                attemptKey={saveAttemptKey}
                testId="agent-try-save-error"
                onReloadLatest={onReloadLatest}
              />
              <AgentChat tryTarget={{ agent, blocked: Boolean(tryBlockedReason) }} />
            </Section>
          </TabPanel>
        ) : null}
        <TabPanel idPrefix="agent-editor" id="settings" value={activeTab}>
        {!agent && !readOnly ? (
          <>
            <AgentDraftAssistant disabled={pending} onApply={(suggestion) => void applyDraftSuggestion(suggestion)} />
            {draftCases.length ? (
              <Section
                title={t("agent.draftAssistant.casesTitle", { count: draftCases.length })}
                description={t("agent.draftAssistant.casesDescription")}
              >
                <div className="space-y-block" data-testid="agent-draft-cases">
                  <ol className="list-decimal space-y-action pl-5 text-sm text-fg">
                    {draftCases.map((item, index) => (
                      <li key={`${index}-${item.question}`} className="break-words">
                        <span className="block">{item.question}</span>
                        <span className="block text-xs text-fg-muted">
                          {t("agent.draftAssistant.expected", { expected: item.expected })}
                        </span>
                      </li>
                    ))}
                  </ol>
                  {canCreateEvaluationSet ? (
                    <label
                      className="flex min-h-11 items-start gap-action rounded-md border border-border px-frame py-action text-sm text-fg"
                      data-testid="agent-draft-evaluation-set"
                    >
                      <span className="pr-icon-line">
                        <input
                          type="checkbox"
                          checked={saveDraftCases}
                          onChange={(event) => setSaveDraftCases(event.target.checked)}
                          className="h-4 w-4 shrink-0 accent-accent-emphasis"
                        />
                      </span>
                      <span className="min-w-0 font-medium">
                        {t("agent.draftAssistant.saveCases", { count: draftCases.length })}
                      </span>
                    </label>
                  ) : null}
                </div>
              </Section>
            ) : null}
            <AgentTemplatePicker
            selectedId={templateId}
            onApply={(template) => void applyTemplate(template)}
            evaluationSet={
              canCreateEvaluationSet
                ? { checked: templateEvaluationSet, onChange: setTemplateEvaluationSet }
                : undefined
            }
          />
          </>
        ) : null}
        {agent ? (
          <Card className="min-w-0">
            <CardHeader className="flex-row flex-wrap items-start justify-between gap-block">
              <CardTitle className="flex items-center gap-action">
                <Bot size={20} aria-hidden />
                {t("editor.overview")}
              </CardTitle>
              <ObjectActionBar
                actions={editorActions}
                ariaLabel={t("common.entityActions", { name: agent.name })}
                moreLabel={t("common.moreActions")}
                testId="agent-object-actions"
              />
            </CardHeader>
            <CardContent className="grid min-w-0 grid-cols-1">
              <div className="flex flex-wrap items-center gap-action">
                <StatusBadge
                  variant={agent.enabled ? "success" : "neutral"}
                  label={agent.enabled ? t("agent.enabled") : t("agent.disabled")}
                />
                <AgentVersionBadges agent={agent} />
                <span className="text-xs text-fg-muted">{`${t("common.updatedAt")}: ${formatDate(agent.updated_at)}`}</span>
              </div>
              {publishBlocked ? (
                <p className="text-xs text-fg-muted" data-testid="agent-save-before-publish">
                  <MessageText text={t("agent.version.saveBeforePublish")} />
                </p>
              ) : null}
              {/* 公開の状態の案内は版の区画の 1 つの枠（messaging.md §3.4.3。#5183）。 */}
              <CombinedBanner
                items={[
                  agent.published_version !== null && agent.skill_updates?.length
                    ? {
                        // 公開中の版に固定したスキルが変わった（#1855）。利用者の Run は固定した中身で動く。
                        id: "skills-updated",
                        severity: "warning",
                        title: t("agent.version.skillsUpdated"),
                        testId: "agent-skills-updated",
                        children: (
                        <div className="min-w-0 space-y-action">
                          <p>
                            <MessageText text={t("agent.version.skillsUpdatedHint", {
                              version: agent.published_version,
                              skills: agent.skill_updates
                                .map((id) => availableSkills.find((skill) => skill.id === id)?.name ?? id)
                                .join("、"),
                            })} />
                          </p>
                          {/* 差分 → 評価で比べる → スキルの更新だけを公開（#1867）。 */}
                          <div className="flex flex-wrap items-center gap-action">
                            {!readOnly ? (
                              <Button
                                size="sm"
                                icon={Rocket}
                                loading={publishSkillUpdates.isPending}
                                onClick={() => publishSkillUpdates.mutate([agent.id])}
                                data-testid="agent-publish-skill-updates"
                              >
                                {t("agent.skillUpdates.publishOne")}
                              </Button>
                            ) : null}
                            <ButtonLink
                              to={evaluationHref(agent.id)}
                              linkComponent={Link}
                              variant="secondary"
                              size="sm"
                              icon={FlaskConical}
                              testId="agent-skill-updates-evaluate"
                            >
                              {t("agent.skillUpdates.evaluateShort")}
                            </ButtonLink>
                          </div>
                          <SkillUpdateDiffDisclosure agentId={agent.id} testId="agent-skill-updates-diff" />
                        </div>
                        ),
                      }
                    : null,
                  agent.published_version !== null && agent.skills_pinned === false
                    ? {
                        id: "skills-not-pinned",
                        severity: "info",
                        testId: "agent-skills-not-pinned",
                        children: t("agent.version.skillsNotPinned", { version: agent.published_version }),
                      }
                    : null,
                  // 公開するまで利用者のチャット・Run には使えない（管理者は Run の画面の「下書きで実行」で試せる）。
                  agent.published_version === null
                    ? { id: "unpublished", severity: "info", children: t("agent.version.unpublishedHint") }
                    : null,
                ]}
              />
            </CardContent>
          </Card>
        ) : null}
        {sharing}
        {/* 保存の対象（基本・スキル・データの範囲）を包み、その末尾に確定の行を置く（#1786）。 */}
        <div className="min-w-0 space-y-section">
          <fieldset disabled={readOnly} className="min-w-0">
            <div data-fieldset-body className="space-y-section">
              <Section title={t("agent.basic")}>
                <Card className="min-w-0">
                  {/* 欄の並びは FormGrid（最大 60rem・2 列）。欄は値の種類の幅（名前 md・説明 full・モデル lg。指示は別の全幅区画。#1891）。 */}
                  <CardContent>
                    <FormGrid>
                      <TextField
                        id={`${fieldId}-agent-name`}
                        label={t("agent.name")}
                        width="md"
                        required
                        error={nameError ?? undefined}
                        value={name}
                        onValueChange={(value) => {
                          setName(value);
                          setNameError(null);
                        }}
                      />
                      <TextareaField
                        id={`${fieldId}-agent-description`}
                        rows={3}
                        label={t("agent.description")}
                        width="full"
                        className="col-span-full"
                        value={agentDescription}
                        onValueChange={setAgentDescription}
                      />
                    </FormGrid>
                    <FormGrid columns={1} width="full">
                      <TextareaField
                        id={`${fieldId}-agent-instructions`}
                        label={t("agent.instructions")}
                        width="full"
                        className="col-span-full"
                        value={instructions}
                        onValueChange={setInstructions}
                        rows={8}
                      />
                    </FormGrid>
                    <FormGrid>
                      {/* 実行は組み込み Runtime（#754）。空は「既定のテキストモデル」（システム設定 > モデル）。
                          候補の読み込み中は、無効の空の欄ではなく欄の形で場所を確保する（#4649）。 */}
                      {modelsLoading ? (
                        <FieldSkeleton
                          width="lg"
                          fieldLabel={t("agent.model")}
                          helperText={t("agent.modelHint")}
                          label={t("loading.models")}
                          testId="agent-model-loading"
                        />
                      ) : (
                        <SearchableSelectField
                          labels={searchableSelectLabels()}
                          id={`${fieldId}-agent-model`}
                          label={t("agent.model")}
                          helper={t("agent.modelHint")}
                          width="lg"
                          value={modelId}
                          // 業務 Agent のモデルは任意。「既定のモデル」（空の値）を先頭の選択肢にする。
                          options={[
                            {
                              value: "",
                              label: defaultModelId
                                ? t("agent.modelDefaultWith", { model: defaultModelId })
                                : t("agent.modelDefault"),
                            },
                            ...agentModelOptions(models, modelId),
                          ]}
                          onValueChange={setModelId}
                        />
                      )}
                      {modelsError ? (
                        // 既定のモデルだけを候補なしと見せず、欄の直下に失敗と再試行を出す（#4222）。保存は既定か今の値のまま。
                        <div className="col-span-full min-w-0">
                          <DataLoadFailure
                            error={modelsError}
                            fallback={t("agent.modelLoadError")}
                            onRetry={onRetryModels}
                            layout="field"
                            testId="agent-model-load-failed"
                          />
                        </div>
                      ) : null}
                      {!agent ? (
                        // 有効は Switch（スキルのエディタと同じ形）。作成した後は対象の操作（有効にする / 無効にする）で切り替える。
                        <label className="flex items-center gap-action self-end text-sm text-fg">
                          <Switch
                            checked={newEnabled}
                            aria-label={t("agent.enabled")}
                            onCheckedChange={setNewEnabled}
                            data-testid="agent-new-enabled"
                          />
                          {t("agent.enabled")}
                        </label>
                      ) : null}
                    </FormGrid>
                  </CardContent>
                </Card>
              </Section>
              <Section title={t("agent.skills")}>
                {skillsError ? (
                  // 候補を読み取れなかったことを、再試行と一緒に出す（#4222）。
                  <DataLoadFailure
                    error={skillsError}
                    fallback={t("agent.skillsLoadError")}
                    onRetry={onRetrySkills}
                    layout="field"
                    testId="agent-skills-load-failed"
                  />
                ) : null}
                {/* スキルの区画の案内は 1 つの枠（messaging.md §3.4.3。#5183）。 */}
                <CombinedBanner
                  testId="agent-skill-notices"
                  items={[
                    // 候補が 1 つも無い（読み取りの失敗は上の欄の失敗の表示）。
                    !skillsLoading && !skillsError && !availableSkills.length && !missingSkillIds.length
                      ? { id: "no-skills", severity: "warning", children: t("agent.skillsUnavailable") }
                      : null,
                    unavailableSkillIds.length
                      ? {
                          id: "unavailable",
                          severity: "warning",
                          title: t("agent.skillUnavailable.title"),
                          testId: "agent-skills-unavailable",
                          children: t("agent.skillUnavailable.message", {
                            skills: unavailableSkillIds.join("、"),
                          }),
                        }
                      : null,
                    finalAnswerSkillNames.length
                      ? {
                          id: "final-answer",
                          severity: "info",
                          testId: "agent-final-answer-notice",
                          children: t("agent.finalAnswer.notice", { skills: finalAnswerSkillNames.join("、") }),
                        }
                      : null,
                  ]}
                />
                {skillsLoading ? (
                  <TimedLoadingState label={t("loading.skills")} testId="agent-skills-loading">
                    <ListSkeleton rows={4} />
                  </TimedLoadingState>
                ) : availableSkills.length || missingSkillIds.length ? (
                  <ListPicker
                    id={`${fieldId}-agent-skills`}
                    label={t("agent.skillPicker.label")}
                    items={skillItems}
                    selectedKeys={new Set(skillIds)}
                    selectedItems={selectedSkillItems}
                    onToggle={(item, selected) => setSkillSelected(item.key, selected)}
                    onSelectMany={(items) =>
                      setSkillIds((current) => [...new Set([...current, ...items.map((item) => item.key)])].sort())
                    }
                    onClearSelection={() => setSkillIds([])}
                    search={{
                      id: `${fieldId}-agent-skill-search`,
                      label: t("agent.skillPicker.search"),
                      placeholder: t("agent.skillPicker.search"),
                      value: skillSearch,
                      onSearch: setSkillSearch,
                    }}
                    disabled={readOnly || pending}
                    labels={{
                      resultCount: ({ visible, total, selected }) =>
                        t("agent.skillPicker.count", {
                          visible: formatNumber(visible),
                          total: formatNumber(total),
                          selected: formatNumber(selected),
                        }),
                      emptyTitle: t("agent.skillPicker.empty"),
                      noResultsTitle: t("agent.skillPicker.noMatch"),
                      selectedEmpty: t("agent.skillPicker.selectedEmpty"),
                      clearSearch: t("common.clearSearch"),
                    }}
                    testId="agent-skill-picker"
                  />
                ) : null}
                {/* スキルの更新の扱い（#1867。版の項目なので、変えたら公開で反映する）。 */}
                <SelectField<SkillPolicy>
                  id={`${fieldId}-agent-skill-policy`}
                  label={t("agent.skillPolicy.label")}
                  helper={t("agent.skillPolicy.helper")}
                  width="lg"
                  value={skillPolicy}
                  options={[
                    { value: "pinned", label: t("agent.skillPolicy.pinned") },
                    { value: "latest", label: t("agent.skillPolicy.latest") },
                  ]}
                  onValueChange={(value) => setSkillPolicy(value === "latest" ? "latest" : "pinned")}
                  data-testid="agent-skill-policy"
                />
              </Section>
              <AgentDataScopeSection
                fieldId={fieldId}
                value={dataScopes}
                onChange={setDataScopes}
                readOnly={readOnly}
                disabled={pending}
              />
              <AgentOutputFieldsSection
                fieldId={fieldId}
                value={outputFields}
                onChange={(fields) => {
                  setOutputFields(fields);
                  setOutputErrors({});
                }}
                errors={outputErrors}
                readOnly={readOnly}
              />
              {/* 回答前の確認（#1839。3 製品で業務の単位に置く設定。用語は UX 契約 confirm-before-answer.md）。 */}
              <Section title={t("agent.clarification.title")} description={t("agent.clarification.description")}>
                <Card className="min-w-0">
                  <CardContent>
                    <FormGrid data-testid="agent-clarification">
                      <SelectField
                        id={`${fieldId}-agent-clarification-policy`}
                        label={t("agent.clarification.policy")}
                        helper={t("agent.clarification.policyHint")}
                        width="md"
                        value={clarificationPolicy}
                        options={[
                          { value: "confirm", label: t("agent.clarification.policy.confirm") },
                          { value: "assume", label: t("agent.clarification.policy.assume") },
                        ]}
                        onValueChange={(value) => setClarificationPolicy(value === "assume" ? "assume" : "confirm")}
                      />
                      <SelectField
                        id={`${fieldId}-agent-clarification-max-rounds`}
                        label={t("agent.clarification.maxRounds")}
                        helper={t("agent.clarification.maxRoundsHint")}
                        width="sm"
                        // 前提を示して回答するときは確認しないので、上限は使わない。
                        disabled={clarificationPolicy === "assume"}
                        value={String(clarificationMaxRounds)}
                        options={CLARIFICATION_MAX_ROUNDS_OPTIONS.map((rounds) => ({
                          value: String(rounds),
                          label: t("agent.clarification.maxRounds.value", { count: rounds }),
                        }))}
                        onValueChange={(value) => setClarificationMaxRounds(Number(value))}
                      />
                    </FormGrid>
                  </CardContent>
                </Card>
              </Section>
              {/* 資料・データで確かめていない回答（#5859）。資料・業務データのツールを宣言したスキルを選んだときだけ出す。 */}
              {/* 区画は data-fieldset-body の中で出し入れする（fieldset の直下で足し引きすると、Chromium で先頭の FormGrid の箱が消えることがある。#5910・#6083）。 */}
              {usesGroundingSkills ? (
                <Section
                  title={t("agent.ungroundedAnswer.title")}
                  description={t("agent.ungroundedAnswer.description")}
                >
                  <Card className="min-w-0">
                    <CardContent>
                      <FormGrid data-testid="agent-ungrounded-answer">
                        <SelectField
                          id={`${fieldId}-agent-ungrounded-answer-policy`}
                          // フォームの欄なので見えるラベルを置く（区画の見出しの語は繰り返さない。#5948）。
                          label={t("agent.ungroundedAnswer.policy")}
                          helper={ungroundedNotice ? t("agent.ungroundedAnswer.policyHint", { notice: ungroundedNotice }) : undefined}
                          width="lg"
                          value={ungroundedAnswerPolicy}
                          options={[
                            { value: "annotate", label: t("agent.ungroundedAnswer.policy.annotate") },
                            { value: "refuse", label: t("agent.ungroundedAnswer.policy.refuse") },
                          ]}
                          onValueChange={(value) => setUngroundedAnswerPolicy(value === "refuse" ? "refuse" : "annotate")}
                        />
                      </FormGrid>
                    </CardContent>
                  </Card>
                </Section>
              ) : null}
            </div>
          </fieldset>
          {/* 保存の失敗は確定の行の直上の 1 か所だけ（messaging.md §3.3.1。#585 / #1786）。 */}
          <SaveErrorBanner
            message={error ? apiErrorMessage(error, t("common.error.save")) : null}
            attemptKey={saveAttemptKey}
            testId="agent-save-error"
            onReloadLatest={onReloadLatest}
          />
          {!readOnly ? (
            // 確定はフォームの末尾の左（作成・保存 → 変更を破棄）。複数のカードを 1 つの保存で確定するので、
            // 最後のカードの下に置く。画面の下端に貼り付けない（#1786 / #2715）。
            <FormActionBar
              ariaLabel={t("editor.actions.formLabel")}
              testId="agent-form-actions"
              primaryActions={[
                {
                  id: "save",
                  label: agent ? t("common.save") : t("common.create"),
                  icon: Save,
                  loading: pending,
                  onClick: saveAgent,
                },
              ]}
              secondaryActions={[
                {
                  id: "discard",
                  label: t("editor.actions.discard"),
                  icon: RotateCcw,
                  disabled: !formDirty || pending,
                  onClick: discardChanges,
                },
              ]}
            />
          ) : null}
        </div>
        {agent ? <AgentVersionsSection agent={agent} readOnly={readOnly} /> : null}
        </TabPanel>
      </PageBody>
    </>
  );
}

/** モデルの選択肢（空 =「既定のテキストモデル」は emptyOptionLabel）。登録から消えた保存済みの値も残す。 */
function agentModelOptions(models: BuiltinRuntimeModel[], current: string): SelectFieldOption[] {
  const options: SelectFieldOption[] = models.map((model) => ({
    value: model.model_id,
    label: model.display_name,
  }));
  if (current && !models.some((model) => model.model_id === current)) {
    options.push({ value: current, label: t("agent.modelMissing", { model: current }) });
  }
  return options;
}
