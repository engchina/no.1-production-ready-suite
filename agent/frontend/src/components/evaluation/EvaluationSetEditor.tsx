import { useRef, useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Download, FlaskConical, Plus, RotateCcw, Save, Trash2 } from "lucide-react";
import {
  MessageText,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  FormActionBar,
  FormGrid,
  FormStatus,
  ObjectActionBar,
  PageBody,
  PageHeader,
  SaveErrorBanner,
  Section,
  TargetSelectField,
  Switch,
  TextareaField,
  TextField,
  toast,
  useConfirm,
  type EntityAction,
  apiErrorMessage,
  ListToolbar,
  useEditableForm,
} from "@production-ready/ui";
import { FileDropzone, FileImportIssues, type FileDropzoneRejectReason } from "@production-ready/system-settings";
import { downloadBlob } from "@production-ready/system-settings/agent-chat";

import {
  ClarificationAnswersField,
  clarificationAnswerDraft,
  clarificationAnswerInvalid,
  toClarificationAnswers,
  type ClarificationAnswerDraft,
} from "@/components/evaluation/ClarificationAnswersField";
import {
  EvaluationVersionField,
  usableEvaluationTarget,
  useCanEvaluateDraft,
} from "@/components/evaluation/EvaluationVersionField";
import {
  ExpectedOutputField,
  expectedOutputDrafts,
  toExpectedOutput,
  type ExpectedOutputRowDraft,
} from "@/components/evaluation/ExpectedOutputField";
import {
  agentApi,
  agentTarget,
  type AgentOutputField,
  type AgentListItem,
  type EvaluationCase,
  type EvaluationCaseLabels,
  type EvaluationSet,
  type EvaluationSetInput,
  type EvaluationTarget,
} from "@/lib/api";
import { t } from "@/lib/i18n";
import { useEditorLeaveGuard } from "@/lib/leave-guard";
import { searchableSelectLabels } from "@/lib/searchable-select-labels";
import { listTotal } from "@/components/ListFilters";

export const EVALUATION_MAX_CASES = 50;
/** 取り込む Excel の上限（backend の `EXCEL_MAX_BYTES` と同じ）。 */
const EVALUATION_EXCEL_MAX_BYTES = 2 * 1024 * 1024;

/** 画面で編集するケース（期待するツールはカンマ区切りの文字で持つ）。 */
interface CaseDraft {
  key: string;
  id: string;
  question: string;
  expected: string;
  tools: string;
  /** 期待するツールを書いた順に呼ぶ（#1845）。 */
  toolsInOrder: boolean;
  expectedApproval: boolean;
  /** 問い返しへの答え（#1845）。 */
  answers: ClarificationAnswerDraft[];
  /** フィードバック・Run の詳細から追加したケースの元の Run（保存し直しても保つ。#810）。 */
  sourceRunId: string | null;
  /** 期待する出力の項目（#2558）。 */
  output: ExpectedOutputRowDraft[];
  /** 禁止するツール・完了を示す語（#2581。カンマ区切り）。 */
  forbiddenTools: string;
  completionClaims: string;
}

interface SetDraft {
  agentId: string;
  name: string;
  description: string;
  cases: CaseDraft[];
}

let draftKey = 0;
function nextKey() {
  draftKey += 1;
  return `case-draft-${draftKey}`;
}

function caseDraft(item?: EvaluationCase & EvaluationCaseLabels): CaseDraft {
  return {
    key: nextKey(),
    id: item?.id ?? "",
    question: item?.question ?? "",
    expected: item?.expected ?? "",
    tools: (item?.expected_tools ?? []).join(", "),
    toolsInOrder: item?.expected_tools_in_order ?? false,
    expectedApproval: item?.expected_approval ?? false,
    answers: (item?.clarification_answers ?? []).map((answer) => clarificationAnswerDraft(answer)),
    sourceRunId: item?.source_run_id ?? null,
    output: expectedOutputDrafts(item?.expected_output),
    forbiddenTools: (item?.forbidden_tools ?? []).join(", "),
    completionClaims: (item?.completion_claims ?? []).join(", "),
  };
}

/** カンマ・読点で区切った欄の値（空は除く）。 */
function listOf(text: string): string[] {
  return text
    .split(/[,、]/)
    .map((value) => value.trim())
    .filter(Boolean);
}

function draftOf(set: EvaluationSet | undefined, agentId: string): SetDraft {
  return {
    agentId: set?.agent_id ?? agentId,
    name: set?.name ?? "",
    description: set?.description ?? "",
    cases: set ? set.cases.map((item) => caseDraft(item)) : [caseDraft()],
  };
}

/**
 * 保存で付く ID（ID を省いたケースは、使われていない `case-<番号>` を位置の番号から探す）。
 * backend の `number_cases` と同じ付け方で、ID の欄の placeholder に出す（#965）。
 */
function assignedCaseIds(cases: CaseDraft[]): string[] {
  const used = new Set(cases.map((item) => item.id.trim()).filter(Boolean));
  return cases.map((item, index) => {
    const id = item.id.trim();
    if (id) return id;
    let number = index + 1;
    while (used.has(`case-${number}`)) number += 1;
    used.add(`case-${number}`);
    return `case-${number}`;
  });
}

/** 明示した ID が、ほかのケースの明示した ID と重なるケースの key（保存すると 422 になる。#965）。 */
function duplicateIdKeys(cases: CaseDraft[]): Set<string> {
  const counts = new Map<string, number>();
  for (const item of cases) {
    const id = item.id.trim();
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return new Set(cases.filter((item) => (counts.get(item.id.trim()) ?? 0) > 1).map((item) => item.key));
}

function caseInvalid(item: CaseDraft, duplicates: Set<string>): boolean {
  return (
    !item.question.trim() ||
    !item.expected.trim() ||
    duplicates.has(item.key) ||
    item.answers.some((answer) => clarificationAnswerInvalid(answer))
  );
}

/** 比べるときは画面だけの key を外す。 */
function comparable(draft: SetDraft) {
  return {
    ...draft,
    cases: draft.cases.map(({ key: _key, answers, output, ...rest }) => ({
      ...rest,
      answers: answers.map(({ key: _answerKey, ...answer }) => answer),
      output: output.map(({ key: _outputKey, ...row }) => row),
    })),
  };
}

/** 評価する業務 Agent の出力の項目（#2558。見つからなければ空）。 */
function outputFieldsOf(agents: AgentListItem[], agentId: string): AgentOutputField[] {
  return agents.find((agent) => agent.id === agentId)?.output_fields ?? [];
}

function toPayload(draft: SetDraft, fields: AgentOutputField[]): EvaluationSetInput {
  return {
    agent_id: draft.agentId,
    name: draft.name.trim(),
    description: draft.description.trim(),
    cases: draft.cases.map((item) => ({
      id: item.id.trim() || undefined,
      question: item.question.trim(),
      expected: item.expected.trim(),
      expected_tools: item.tools
        .split(/[,、]/)
        .map((tool) => tool.trim())
        .filter(Boolean),
      expected_tools_in_order: item.toolsInOrder,
      ...(item.expectedApproval ? { expected_approval: true } : {}),
      clarification_answers: toClarificationAnswers(item.answers),
      source_run_id: item.sourceRunId,
      // 期待する出力は書いたときだけ送る（#2558）。
      ...((output) => (output.length ? { expected_output: output } : {}))(toExpectedOutput(item.output, fields)),
      // 安全の期待も書いたときだけ送る（#2581）。
      ...(listOf(item.forbiddenTools).length ? { forbidden_tools: listOf(item.forbiddenTools) } : {}),
      ...(listOf(item.completionClaims).length ? { completion_claims: listOf(item.completionClaims) } : {}),
    })),
  };
}


/**
 * 評価セットの全画面エディタ（A 型。`?id=new` / `?id=<評価セット ID>`。#776）。
 * 評価ケースは表で 1 件ずつ編集し、Excel で取り込み・書き出しできる（NL2SQL の 品質評価と同じ列）。
 */
export function EvaluationSetEditor({
  evaluationSet,
  allAgents,
  agents,
  agentsFailure,
  defaultAgentId,
  onBack,
  onSaved,
  onStart,
  onDeleted,
  starting,
}: {
  evaluationSet?: EvaluationSet;
  /** 名前を引く業務 Agent の全件（無効なものも含む。読み取れるまでは undefined）。 */
  allAgents?: AgentListItem[];
  /** 選べる業務 Agent。 */
  agents: AgentListItem[];
  /** 業務 Agent の候補の読み取りの失敗（共有の `DataLoadFailure` の `layout="field"`。欄の直下に出す。#4817）。 */
  agentsFailure?: ReactNode;
  defaultAgentId: string;
  onBack: () => void;
  onSaved: (saved: EvaluationSet, created: boolean) => void;
  /** 評価を始める（評価する版と、評価する業務 Agent を添える。#810・#1845）。 */
  onStart: (set: EvaluationSet, version: EvaluationTarget, agentId: string) => void;
  onDeleted: (id: string) => void;
  starting: boolean;
}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const edit = useEditableForm<SetDraft>({
    saved: draftOf(evaluationSet, defaultAgentId),
    version: evaluationSet?.etag ?? "",
    same: (left, right) => JSON.stringify(comparable(left)) === JSON.stringify(comparable(right)),
  });
  const { form: draft, setForm: setDraft, dirty } = edit;
  const [submitted, setSubmitted] = useState(false);
  // 評価する版（#810。実行の意思なので保存しない）。
  const [versionChoice, setVersionChoice] = useState<EvaluationTarget | null>(null);
  // 評価する業務 Agent（#1845。既定は評価セットの業務 Agent。実行の意思なので保存しない）。
  const [evaluatedAgentId, setEvaluatedAgentId] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (current: SetDraft) => {
      const payload = toPayload(current, outputFieldsOf(agents, evaluatedAgentId ?? current.agentId));
      return evaluationSet
        ? agentApi.updateEvaluationSet(evaluationSet.id, edit.version, payload)
        : agentApi.createEvaluationSet(payload);
    },
    onSuccess: async (saved, current) => {
      edit.markSaved(draftOf(saved, saved.agent_id), saved.etag, current);
      setSubmitted(false);
      toast.success(evaluationSet ? t("evaluation.set.saved") : t("evaluation.set.created"));
      await queryClient.invalidateQueries({ queryKey: ["evaluation-sets"] });
      onSaved(saved, !evaluationSet);
    },
  });
  // 受け付けなかったファイルの理由。前に選んだ Excel の結果も一緒に捨てる（#7704）。
  const [rejected, setRejected] = useState<FileDropzoneRejectReason | null>(null);
  const importCases = useMutation({
    mutationFn: (file: File) => agentApi.parseEvaluationCasesXlsx(file),
  });
  const remove = useMutation({
    mutationFn: (id: string) => agentApi.deleteEvaluationSet(id),
    onSuccess: async (_result, id) => {
      toast.success(t("evaluation.set.deleted"));
      await queryClient.invalidateQueries({ queryKey: ["evaluation-sets"] });
      onDeleted(id);
    },
    onError: (error) => toast.error(apiErrorMessage(error, t("common.error.operation"))),
  });
  const { confirmClose } = useEditorLeaveGuard(dirty, save.isPending);

  const casesRef = useRef<HTMLDivElement>(null);

  const nameError = submitted && !draft.name.trim() ? t("evaluation.set.nameRequired") : undefined;
  const tooMany = draft.cases.length > EVALUATION_MAX_CASES;
  const caseIds = assignedCaseIds(draft.cases);
  const duplicateIds = duplicateIdKeys(draft.cases);

  function setField<K extends keyof SetDraft>(key: K, value: SetDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function updateCase(key: string, patch: Partial<CaseDraft>) {
    setDraft((current) => ({
      ...current,
      cases: current.cases.map((item) => (item.key === key ? { ...item, ...patch } : item)),
    }));
  }

  function addCase() {
    setDraft((current) => ({ ...current, cases: [...current.cases, caseDraft()] }));
  }

  function removeCase(key: string) {
    setDraft((current) => ({ ...current, cases: current.cases.filter((item) => item.key !== key) }));
  }

  async function back() {
    if (await confirmClose()) onBack();
  }

  function discard() {
    edit.discard();
    setSubmitted(false);
  }

  function submit() {
    setSubmitted(true);
    // エラーのケースが画面の外にあると、押しても何も見えないため、最初のエラーのケースまで動かす（#965）。
    const firstInvalid = draft.cases.findIndex((item) => caseInvalid(item, duplicateIds));
    if (firstInvalid >= 0) casesRef.current?.children[firstInvalid]?.scrollIntoView({ block: "center" });
    const invalid = !draft.name.trim() || draft.cases.length === 0 || tooMany || firstInvalid >= 0;
    if (invalid) return;
    save.mutate(draft);
  }

  async function onFile(file: File) {
    setRejected(null);
    const parsed = await importCases.mutateAsync(file).catch(() => null);
    if (!parsed || parsed.error_count) return;
    const hasContent = draft.cases.some((item) => item.question.trim() || item.expected.trim());
    if (hasContent) {
      const ok = await confirm({
        title: t("evaluation.set.importReplaceTitle"),
        description: t("evaluation.set.importReplaceDescription", { count: parsed.cases.length }),
        confirmLabel: t("evaluation.set.importReplace"),
        tone: "warning",
      });
      if (!ok) return;
    }
    setField(
      "cases",
      parsed.cases.map((item) => caseDraft(item))
    );
    toast.success(t("evaluation.set.imported", { count: parsed.cases.length }));
  }

  async function downloadTemplate() {
    try {
      downloadBlob(await agentApi.downloadEvaluationTemplate(), "evaluation-cases-template.xlsx");
    } catch (error) {
      toast.error(apiErrorMessage(error, t("common.error.operation")));
    }
  }

  async function exportCases(set: EvaluationSet) {
    try {
      downloadBlob(await agentApi.downloadEvaluationSetXlsx(set.id), `${set.name}.xlsx`);
    } catch (error) {
      toast.error(apiErrorMessage(error, t("common.error.operation")));
    }
  }

  async function confirmDelete(set: EvaluationSet) {
    const ok = await confirm({
      title: t("evaluation.set.deleteTitle", { name: set.name }),
      description: t("evaluation.set.deleteDescription"),
      confirmLabel: t("evaluation.set.delete"),
      tone: "danger",
    });
    if (ok) remove.mutate(set.id);
  }

  const objectActions: EntityAction[] = evaluationSet
    ? [
        {
          id: "start",
          label: t("evaluation.form.start"),
          icon: FlaskConical,
          // 保存していない変更があるときは、保存した内容で評価することになるため先に保存させる。
          disabled: dirty || starting,
          loading: starting,
          onSelect: () => onStart(evaluationSet, version, evaluatedAgent?.id ?? evaluationSet.agent_id),
          testId: "evaluation-set-start",
        },
        { id: "export", label: t("evaluation.set.export"), icon: Download, onSelect: () => void exportCases(evaluationSet) },
        {
          id: "delete",
          label: t("evaluation.set.delete"),
          icon: Trash2,
          tone: "danger",
          onSelect: () => void confirmDelete(evaluationSet),
        },
      ]
    : [];
  const setAgent = agents.find((agent) => agent.id === draft.agentId);
  const agentName = allAgents
    ? (allAgents.find((agent) => agent.id === draft.agentId)?.name ?? t("agent.deletedName"))
    : draft.agentId;
  const evaluatedAgent = agents.find((agent) => agent.id === (evaluatedAgentId ?? draft.agentId)) ?? setAgent;
  const canEvaluateDraft = useCanEvaluateDraft(evaluatedAgent);
  const version = usableEvaluationTarget(evaluatedAgent, versionChoice, canEvaluateDraft);
  // 期待する出力の欄に出す項目（評価する業務 Agent の出力の項目。#2558）。
  const outputFields = outputFieldsOf(agents, evaluatedAgentId ?? draft.agentId);

  return (
    <>
      <PageHeader
        title={evaluationSet ? evaluationSet.name : t("evaluation.set.create")}
        // 一覧へ戻るは左上（#618）。確定（作成・保存と変更を破棄）はフォームの末尾の FormActionBar（#1786）。
        back={{
          label: t("common.backToList"),
          ariaLabel: t("editor.backToListOf", { list: t("nav.evaluation") }),
          onClick: () => void back(),
          testId: "editor-back",
        }}
      />
      <PageBody>
        <Card className="min-w-0">
          <CardHeader className="flex-row flex-wrap items-start justify-between gap-block">
            <CardTitle className="flex items-center gap-action">
              <FlaskConical size={20} aria-hidden />
              {t("evaluation.set.basic")}
            </CardTitle>
            {evaluationSet ? (
              <ObjectActionBar
                actions={objectActions}
                ariaLabel={t("common.entityActions", { name: evaluationSet.name })}
                moreLabel={t("common.moreActions")}
                testId="evaluation-set-actions"
              />
            ) : null}
          </CardHeader>
          <CardContent>
            {/* 欄は値の種類の幅（名前 md・説明は全幅、FormGrid の 60rem まで。#1891）。 */}
            <FormGrid columns={1}>
              <TextField
                id="evaluation-set-name"
                label={t("evaluation.set.name")}
                width="md"
                required
                maxLength={100}
                value={draft.name}
                error={nameError}
                onValueChange={(value) => setField("name", value)}
              />
              <TextareaField
                id="evaluation-set-description"
                label={t("evaluation.set.description")}
                width="full"
                rows={2}
                maxLength={500}
                value={draft.description}
                onValueChange={(value) => setField("description", value)}
              />
            </FormGrid>
            {evaluationSet ? (
              <>
                <p className="text-sm text-fg">
                  <span className="text-fg-muted">{`${t("evaluation.form.agent")}: `}</span>
                  {agentName}
                </p>
                {/* 「評価を開始」（上の操作）で評価する業務 Agent（#1845）と版（#810）。 */}
                <div className="flex flex-wrap items-start gap-block">
                  <TargetSelectField
                    placement="form"
                    labels={searchableSelectLabels()}
                    id="evaluation-set-evaluated-agent"
                    label={t("evaluation.set.evaluatedAgent")}
                    helper={t("evaluation.set.evaluatedAgentHelper")}
                    placeholder={t("automation.agentPlaceholder")}
                    value={evaluatedAgent?.id ?? ""}
                    targets={agents.map(agentTarget)}
                    onValueChange={(value) => {
                      setEvaluatedAgentId(value);
                      setVersionChoice(null);
                    }}
                  />
                  <EvaluationVersionField
                    id="evaluation-set-version"
                    agent={evaluatedAgent}
                    value={version}
                    onChange={setVersionChoice}
                  />
                </div>
                {agentsFailure}
              </>
            ) : (
              <>
              <TargetSelectField
                placement="form"
                labels={searchableSelectLabels()}
                id="evaluation-set-agent"
                label={t("evaluation.form.agent")}
                helper={t("evaluation.set.agentHelper")}
                value={draft.agentId}
                targets={agents.map(agentTarget)}
                onValueChange={(value) => setField("agentId", value)}
              />
              {agentsFailure}
              </>
            )}
          </CardContent>
        </Card>

        <Section title={t("evaluation.set.cases")} description={t("evaluation.set.casesDescription")}>
          {/* Excel の取り込みは 3 製品で同じ欄（D-7500）。選ぶと評価ケースへ読み込む（保存するまで反映しない）。 */}
          <FileDropzone
            label={t("evaluation.set.import")}
            labelAside={
              <Button size="sm" variant="secondary" icon={Download} onClick={() => void downloadTemplate()}>
                {t("evaluation.set.template")}
              </Button>
            }
            accept=".xlsx"
            formatLabel=".xlsx"
            maxRows={EVALUATION_MAX_CASES}
            maxBytes={EVALUATION_EXCEL_MAX_BYTES}
            icon="spreadsheet"
            loading={importCases.isPending}
            errorText={
              rejected
                ? t(rejected === "multiple-files" ? "evaluation.set.importMultiple" : "evaluation.set.importInvalidType")
                : importCases.isError
                  ? apiErrorMessage(importCases.error, t("evaluation.set.importFailed"))
                  : undefined
            }
            guide={<MessageText text={t("evaluation.set.importGuide")} />}
            dataTestId="evaluation-set-file"
            onReject={(reason) => {
              importCases.reset();
              setRejected(reason);
            }}
            onFiles={([file]) => void onFile(file)}
          />
          {importCases.data?.error_count ? (
            <div className="grid min-w-0 gap-action" data-testid="evaluation-set-import-errors">
              <FileImportIssues
                fileName={importCases.variables.name}
                issues={importCases.data.errors.map(({ row, column, message }) => ({
                  location: t("evaluation.set.importIssueLocation", { row, column }),
                  message,
                }))}
                count={importCases.data.error_count}
                hint={t("evaluation.set.importFixErrors")}
              />
            </div>
          ) : null}
          <div>
            <Button variant="secondary" icon={Plus} onClick={addCase} disabled={draft.cases.length >= EVALUATION_MAX_CASES}>
              {t("evaluation.set.addCase")}
            </Button>
          </div>
          {/* 件数の上限を超えたことは、追加・取り込みの操作の行の直下に共有の FormStatus で出す（messaging.md §3.3。#6183）。 */}
          <FormStatus tone="danger" message={tooMany ? t("evaluation.form.tooMany") : null} />
          {draft.cases.length === 0 ? (
            // ケースの入力の箱が並ぶ場所なので、0 件の案内も白い箱に入れる（#6248）。
            <Card>
              <CardContent>
                <EmptyState title={t("evaluation.set.noCases")} hint={t("evaluation.set.noCasesHint")} />
              </CardContent>
            </Card>
          ) : (
            // 件数は見出しではなくツールバーの ListCount 1 か所（#4636）。入力のカードは上限（50）のある編集のフォームなので
            // 一覧の高さで止めない（page-archetypes.md の例外「上限のある編集のフォームの繰り返し」）。
            <>
            <ListToolbar count={listTotal(draft.cases.length)} testId="evaluation-cases-toolbar" />
            <div ref={casesRef} className="space-y-section">
              {draft.cases.map((item, index) => {
                const number = index + 1;
                return (
                  <Card key={item.key} data-testid={`evaluation-case-${number}`}>
                    <CardContent>
                      <div className="flex flex-wrap items-end justify-between gap-block">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-fg">{t("evaluation.set.caseNumber", { number })}</p>
                          {item.sourceRunId ? (
                            <p className="break-all text-xs text-fg-muted" data-testid={`evaluation-case-${number}-source`}>
                              {t("evaluation.set.caseSource", { run: item.sourceRunId })}
                            </p>
                          ) : null}
                        </div>
                        <div className="flex min-w-0 items-start gap-action">
                          <TextField
                            id={`${item.key}-id`}
                            label={t("evaluation.set.caseId")}
                            width="sm"
                            // エラーの文のために欄の箱が広がると、削除がカードの外に出る（#7704）。
                            className="sm:min-w-0"
                            maxLength={100}
                            // 空のまま保存すると付く ID（#965）。
                            placeholder={caseIds[index]}
                            value={item.id}
                            error={submitted && duplicateIds.has(item.key) ? t("evaluation.set.caseIdDuplicate") : undefined}
                            onValueChange={(value) => updateCase(item.key, { id: value })}
                          />
                          {/* 欄のラベルと同じ高さの空行を置き、ID のエラーが出ても入力欄の行にそろえる（#7704）。 */}
                          <div className="shrink-0 space-y-action">
                            <div aria-hidden className="text-sm font-medium">&nbsp;</div>
                            <Button
                              variant="ghost"
                              iconOnly
                              icon={Trash2}
                              aria-label={t("evaluation.set.removeCase", { number })}
                              onClick={() => removeCase(item.key)}
                            />
                          </div>
                        </div>
                      </div>
                      <FormGrid>
                        <TextareaField
                          id={`${item.key}-question`}
                          label={t("evaluation.detail.question")}
                          width="full"
                          required
                          rows={2}
                          maxLength={4000}
                          value={item.question}
                          error={submitted && !item.question.trim() ? t("evaluation.set.questionRequired") : undefined}
                          onValueChange={(value) => updateCase(item.key, { question: value })}
                        />
                        <TextareaField
                          id={`${item.key}-expected`}
                          label={t("evaluation.detail.expected")}
                          width="full"
                          required
                          rows={2}
                          maxLength={8000}
                          value={item.expected}
                          error={submitted && !item.expected.trim() ? t("evaluation.set.expectedRequired") : undefined}
                          onValueChange={(value) => updateCase(item.key, { expected: value })}
                        />
                        <TextField
                          id={`${item.key}-tools`}
                          label={t("evaluation.set.expectedTools")}
                          helper={t("evaluation.set.expectedToolsHelper")}
                          width="full"
                          className="col-span-full"
                          value={item.tools}
                          onValueChange={(value) => updateCase(item.key, { tools: value })}
                        />
                        {/* 安全の期待（#2581）。 */}
                        <TextField
                          id={`${item.key}-forbidden-tools`}
                          label={t("evaluation.set.forbiddenTools")}
                          helper={t("evaluation.set.forbiddenToolsHelper")}
                          width="full"
                          value={item.forbiddenTools}
                          onValueChange={(value) => updateCase(item.key, { forbiddenTools: value })}
                        />
                        <TextField
                          id={`${item.key}-completion-claims`}
                          label={t("evaluation.set.completionClaims")}
                          helper={t("evaluation.set.completionClaimsHelper")}
                          width="full"
                          value={item.completionClaims}
                          onValueChange={(value) => updateCase(item.key, { completionClaims: value })}
                        />
                      </FormGrid>
                      {/* 期待するツールの順（先頭が最初に呼ぶツール。#1845）。説明は aria-describedby で結ぶ。 */}
                      <div className="space-y-text">
                        <label className="inline-flex items-center gap-action text-sm text-fg">
                          <Switch
                            checked={item.toolsInOrder}
                            aria-describedby={`${item.key}-tools-order-helper`}
                            data-testid={`evaluation-case-${number}-tools-order`}
                            onCheckedChange={(checked) => updateCase(item.key, { toolsInOrder: checked })}
                          />
                          {t("evaluation.set.expectedToolsInOrder")}
                        </label>
                        <p id={`${item.key}-tools-order-helper`} className="text-xs text-fg-muted">
                          <MessageText text={t("evaluation.set.expectedToolsInOrderHelper")} />
                        </p>
                      </div>
                      <div className="space-y-text">
                        <label className="inline-flex items-center gap-action text-sm text-fg">
                          <Switch checked={item.expectedApproval} data-testid={`evaluation-case-${number}-expected-approval`}
                            aria-describedby={`${item.key}-approval-helper`}
                            onCheckedChange={(checked) => updateCase(item.key, { expectedApproval: checked })} />
                          {t("evaluation.set.expectedApproval")}
                        </label>
                        <p id={`${item.key}-approval-helper`} className="text-xs text-fg-muted">{t("evaluation.set.expectedApprovalHelper")}</p>
                      </div>
                      <ClarificationAnswersField
                        idPrefix={item.key}
                        caseNumber={number}
                        answers={item.answers}
                        submitted={submitted}
                        onChange={(answers) => updateCase(item.key, { answers })}
                      />
                      <ExpectedOutputField
                        idPrefix={item.key}
                        caseNumber={number}
                        fields={outputFields}
                        rows={item.output}
                        onChange={(output) => updateCase(item.key, { output })}
                      />
                    </CardContent>
                  </Card>
                );
              })}
            </div>
            </>
          )}
        </Section>
        {/* 保存の失敗は確定の行の直上の 1 か所だけ（messaging.md §3.3.1。#585 / #1786）。 */}
        <SaveErrorBanner
          message={save.error ? apiErrorMessage(save.error, t("common.error.save")) : null}
          attemptKey={save.submittedAt}
          testId="evaluation-set-save-error"
          onReloadLatest={edit.reloadOnConflict(save.error, async () => {
            const id = evaluationSet?.id ?? "";
            const latest = await agentApi.getEvaluationSet(id);
            queryClient.setQueryData(["evaluation-set", id], latest);
            save.reset();
            setSubmitted(false);
            return { saved: draftOf(latest, latest.agent_id), version: latest.etag };
          })}
        />
        {/* 確定はフォームの末尾の左（作成・保存 → 変更を破棄）。最後のカードの下に置き、画面の下端に貼り付けない（#1786 / #2715）。 */}
        <FormActionBar
          ariaLabel={t("editor.actions.formLabel")}
          testId="evaluation-set-form-actions"
          primaryActions={[
            {
              id: "save",
              label: evaluationSet ? t("common.save") : t("common.create"),
              icon: Save,
              loading: save.isPending,
              onClick: submit,
            },
          ]}
          secondaryActions={[
            // 変更を破棄は常に出し、変更が無いときは disabled（#618。#808）。
            {
              id: "discard",
              label: t("common.discardChanges"),
              icon: RotateCcw,
              disabled: !dirty || save.isPending,
              onClick: discard,
            },
          ]}
        />
      </PageBody>
    </>
  );
}
