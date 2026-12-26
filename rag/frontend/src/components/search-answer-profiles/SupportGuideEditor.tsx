import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Eye,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import {
  Banner,
  Button,
  Disclosure,
  EmptyState,
  Fieldset,
  FormActionBar,
  FormGrid,
  FormSkeleton,
  FormStatus,
  ListToolbar,
  MessageText,
  ObjectActionBar,
  PAGE_SIZE_OPTIONS,
  PagedDataTable,
  publishedVersionColumns,
  RowActionMenu,
  StatusBadge,
  TableSkeleton,
  TextareaField,
  TextField,
  TimedLoadingState,
  toast,
  ToggleChip,
  useConfirm,
} from "@production-ready/ui";

import { ErrorState } from "@/components/StateViews";
import {
  api,
  ApiError,
  type SupportGuideContent,
  type SupportGuideDetail,
  type SupportGuideRevisionSummary,
} from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { t, type I18nKey } from "@/lib/i18n";
import { useLeaveGuard } from "@/lib/leave-guard";
import { listCountProps, useClientListPaging } from "@/lib/list-paging";
import { operationErrorMessage } from "@/lib/operation-error";
import { paginationLabels } from "@/lib/pagination-labels";
import {
  initialLoadError,
  useSaveSupportGuide,
  useSupportGuide,
  useSupportGuideMutation,
  useSupportGuideRevision,
} from "@/lib/queries";
import {
  caseQuestions,
  emptyGuideForm,
  fieldId,
  guideContentFromForm,
  guideFormErrors,
  guideFormFromContent,
  guideFormSnapshot,
  withoutBlankRows,
  isSpreadsheet,
  MAX_OPTIONS,
  MAX_QUESTIONS,
  MAX_STEP_REFERENCES,
  MAX_STEPS,
  MIN_OPTIONS,
  moveItem,
  newOption,
  newQuestion,
  newStep,
  removeOption,
  removeQuestion,
  SUPPORT_GUIDE_STATE_VARIANT,
  supportGuideState,
  type GuideForm,
  type GuideFormErrors,
  type QuestionForm,
  type StepForm,
} from "@/lib/support-guide-form";

import { SupportGuideContentView } from "./SupportGuideContentView";
import { SupportGuideDraftTry } from "./SupportGuideDraftTry";
import { SupportGuideReferencePicker } from "./SupportGuideReferencePicker";

/** 資料を選んで足すシートの id（開くボタンの aria-controls）。 */
const REFERENCE_PICKER_SHEET_ID = "support-guide-reference-picker";

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}

type Failure = {
  kind: "conflict" | "refused" | "error";
  message: string;
  details: string[];
};

/** 保存・公開・ロールバックの失敗を、画面に出す形にする（409 は読み込み直しを案内する）。 */
function failureOf(error: unknown, fallback: string): Failure {
  if (error instanceof ApiError) {
    if (error.status === 409) return { kind: "conflict", message: error.message, details: [] };
    if (error.status === 422 && error.messages.length > 1) {
      // 公開・ロールバックの検証の失敗は、1 つ目が要約、2 つ目以降が問題の文。
      return { kind: "refused", message: error.messages[0], details: error.messages.slice(1) };
    }
    return {
      kind: "error",
      // 要約は失敗した操作の文を先頭にし、API が返した理由を続ける（#6212）。
      message: operationErrorMessage(error, fallback),
      details: error.messages.slice(1).concat(
        error.fieldErrors.map((field) => field.message).filter((text) => !error.messages.includes(text)),
      ),
    };
  }
  return { kind: "error", message: fallback, details: [] };
}

/**
 * 失敗した操作の起点（#6212）。失敗は起点の直下に出す（messaging.md §10.1）: フォームの末尾の操作の行（保存・
 * 公開）、見出しの右の操作（アーカイブ・戻す）、公開の履歴の表の行メニュー・開いた版の「前の版に戻す」。
 */
type FailureOrigin = "form" | "archive" | "history-table" | "history-view";

/** 保存・公開・ロールバック・アーカイブの失敗の表示（409 は読み込み直し、検証の失敗は問題の一覧）。 */
function SupportGuideFailure({ failure, onReload }: { failure: Failure; onReload: () => void }) {
  if (failure.kind === "conflict") {
    return (
      <Banner
        severity="warning"
        title={t("supportGuides.conflict.title")}
        action={
          <Button size="sm" variant="secondary" icon={RefreshCw} onClick={onReload}>
            {t("supportGuides.conflict.reload")}
          </Button>
        }
      >
        {failure.message}
      </Banner>
    );
  }
  if (failure.kind === "refused") {
    return (
      <Banner severity="danger" title={failure.message}>
        <ul className="list-disc space-y-1 pl-5" data-testid="support-guide-refused-issues">
          {failure.details.map((detailText, index) => (
            <li key={`${index}-${detailText}`} className="break-words">
              <MessageText text={detailText} />
            </li>
          ))}
        </ul>
      </Banner>
    );
  }
  return (
    <div className="space-y-1">
      <FormStatus tone="danger" message={failure.message} />
      {failure.details.length > 0 ? (
        <ul className="list-disc space-y-1 pl-5 text-sm text-fg">
          {failure.details.map((detailText, index) => (
            <li key={`${index}-${detailText}`} className="break-words">
              <MessageText text={detailText} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** 業務ガイドの編集の見出し（一覧へ戻る・名前・状態・操作）。開いたら見出しへフォーカスを移す。 */
export function SupportGuideHeader({
  title,
  onBack,
  backDisabled = false,
  children,
  actions,
}: {
  title: string;
  onBack: () => void | Promise<void>;
  backDisabled?: boolean;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="space-y-2">
      <Button size="sm" variant="ghost" icon={ArrowLeft} disabled={backDisabled} onClick={() => void onBack()}>
        {t("supportGuides.editor.back")}
      </Button>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h4
            id="support-guide-editor-title"
            ref={focusOnMount}
            tabIndex={-1}
            className="min-w-0 break-words text-base font-semibold text-fg outline-none"
          >
            {title}
          </h4>
          {children}
        </div>
        {actions}
      </div>
    </div>
  );
}

// 一覧と入れ替わると、押したボタンが消えてフォーカスを失うため。
function focusOnMount(element: HTMLElement | null) {
  element?.focus();
}

/**
 * 業務ガイドの編集（#1237・#7229）。guideId が null なら新しく作る（``initial`` は AI の下書き）。
 * 保存した後も同じフォームを使い続ける。
 */
export function SupportGuideEditor({
  searchAnswerProfileId,
  guideId: openedId,
  initial,
  chooser,
  onClose,
}: {
  searchAnswerProfileId: string;
  guideId: string | null;
  initial?: { content: SupportGuideContent; notes: string[] };
  /** 作り方の選択（保存する前の新しいガイドだけに出す）。 */
  chooser?: ReactNode;
  onClose: () => void;
}) {
  const [guideId, setGuideId] = useState(openedId);
  const query = useSupportGuide(searchAnswerProfileId, guideId);
  // 409 のあと「最新の内容を読み込む」で、読み直した内容からフォームを作り直す。
  const [reloadToken, setReloadToken] = useState(0);
  if (guideId && query.isPending) {
    return (
      <TimedLoadingState
        label={t("supportGuides.editor.loading")}
        operationKey={`support-guide-${guideId}`}
        testId="support-guide-editor-loading"
      >
        <FormSkeleton fields={6} />
      </TimedLoadingState>
    );
  }
  const loadError = guideId ? initialLoadError(query) : null;
  if (guideId && (loadError || !query.data)) {
    return (
      <div className="space-y-3">
        <SupportGuideHeader title={t("supportGuides.title")} onBack={onClose} />
        <ErrorState
          message={errorMessage(loadError, t("supportGuides.editor.loadError"))}
          onRetry={() => void query.refetch()}
        />
      </div>
    );
  }
  return (
    <SupportGuideForm
      key={reloadToken}
      searchAnswerProfileId={searchAnswerProfileId}
      detail={guideId ? (query.data ?? null) : null}
      initial={initial}
      chooser={chooser}
      onCreated={setGuideId}
      onClose={onClose}
      onReload={async () => {
        await query.refetch();
        setReloadToken((value) => value + 1);
      }}
    />
  );
}

function SupportGuideForm({
  searchAnswerProfileId,
  detail,
  initial,
  chooser,
  onCreated,
  onClose,
  onReload,
}: {
  searchAnswerProfileId: string;
  detail: SupportGuideDetail | null;
  initial?: { content: SupportGuideContent; notes: string[] };
  chooser?: ReactNode;
  onCreated: (guideId: string) => void;
  onClose: () => void;
  onReload: () => Promise<void>;
}) {
  const confirm = useConfirm();
  const [form, setForm] = useState<GuideForm>(() => {
    const content = detail?.draft ?? initial?.content;
    return content ? guideFormFromContent(content) : emptyGuideForm();
  });
  // AI の下書きは、保存するまで未保存の変更として扱う。
  const [baseline, setBaseline] = useState(() => guideFormSnapshot(detail ? form : emptyGuideForm()));
  // この画面の内容の元にした下書きの版。再取得で `detail` が新しくなっても変えない（ほかの人の保存を
  // 上書き・公開しないように、保存・公開・戻すの版の確認に使う）。
  const [draftRevision, setDraftRevision] = useState(detail?.draft_revision ?? null);
  const [checked, setChecked] = useState<{ publish: boolean; ids: string[] } | null>(null);
  // 押したときに見つけた問題のうち、まだ直していないものだけを出す。
  const remaining = checked ? guideFormErrors(form, checked) : {};
  const errors: GuideFormErrors = Object.fromEntries(
    Object.entries(remaining).filter(([id]) => checked?.ids.includes(id)),
  );
  // 失敗は 1 つだけ持ち（次の操作を始めると消す）、起点ごとの場所に出す。
  const [failure, setFailure] = useState<(Failure & { origin: FailureOrigin }) | null>(null);
  const fail = (origin: FailureOrigin, error: unknown, fallback: string) =>
    setFailure({ ...failureOf(error, fallback), origin });
  const [viewRevision, setViewRevision] = useState<number | null>(null);
  // 資料を選んでいる手順の key。`picking` は閉じる間（シートが滑って消える間）も中身を残すために分ける（#5279）。
  const [picker, setPicker] = useState<{ stepKey: string; open: boolean } | null>(null);

  const save = useSaveSupportGuide(searchAnswerProfileId);
  const publish = useSupportGuideMutation(searchAnswerProfileId, (args: { guideId: string; base: number }) =>
    api.publishSupportGuide(searchAnswerProfileId, args.guideId, args.base),
  );
  const rollback = useSupportGuideMutation(
    searchAnswerProfileId,
    (args: { guideId: string; revision: number; base: number }) =>
      api.rollbackSupportGuide(searchAnswerProfileId, args.guideId, args.revision, args.base),
  );
  const setArchived = useSupportGuideMutation(
    searchAnswerProfileId,
    (args: { guideId: string; archived: boolean }) =>
      api.setSupportGuideArchived(searchAnswerProfileId, args.guideId, args.archived),
  );

  const dirty = guideFormSnapshot(form) !== baseline;
  const busy = save.isPending || publish.isPending || rollback.isPending || setArchived.isPending;
  const confirmLeave = useLeaveGuard(dirty, busy);
  const archived = detail?.status === "archived";
  const state = detail ? supportGuideState(detail) : null;

  const update = (patch: Partial<GuideForm>) => setForm((current) => ({ ...current, ...patch }));
  const updateQuestion = (key: string, patch: Partial<QuestionForm>) =>
    setForm((current) => ({
      ...current,
      questions: current.questions.map((row) => (row.key === key ? { ...row, ...patch } : row)),
    }));
  const updateStep = (key: string, change: (row: StepForm) => Partial<StepForm>) =>
    setForm((current) => ({
      ...current,
      steps: current.steps.map((row) => (row.key === key ? { ...row, ...change(row) } : row)),
    }));

  /** 画面で分かる問題を欄に出し、無ければ true。 */
  const check = (options: { publish: boolean }): boolean => {
    setFailure(null);
    const ids = Object.keys(guideFormErrors(form, options));
    setChecked({ ...options, ids });
    const [first] = ids;
    if (first) document.getElementById(first)?.focus();
    else setForm(withoutBlankRows);
    return !first;
  };

  const saveDraft = async (): Promise<SupportGuideDetail | null> => {
    try {
      const saved = await save.mutateAsync({
        guideId: detail?.guide_id ?? null,
        draft: guideContentFromForm(form),
        baseRevision: draftRevision,
      });
      setBaseline(guideFormSnapshot(form));
      setDraftRevision(saved.draft_revision);
      onCreated(saved.guide_id);
      return saved;
    } catch (error) {
      fail("form", error, t("supportGuides.saveError"));
      return null;
    }
  };

  const runSave = async () => {
    if (check({ publish: false }) && (await saveDraft())) toast.success(t("supportGuides.saved"));
  };

  /** 未保存の変更があれば保存してから公開する。 */
  const runPublish = async () => {
    if (!check({ publish: true })) return;
    const ok = await confirm({
      title: t("supportGuides.publishConfirm.title"),
      description: t("supportGuides.publishConfirm.description"),
      confirmLabel: t("supportGuides.publish"),
      tone: "info",
    });
    if (!ok) return;
    const saved =
      dirty || !detail || draftRevision === null
        ? await saveDraft()
        : { ...detail, draft_revision: draftRevision };
    if (!saved) return;
    try {
      const published = await publish.mutateAsync({ guideId: saved.guide_id, base: saved.draft_revision });
      setDraftRevision(published.draft_revision);
      toast.success(t("supportGuides.published", { revision: published.published_revision ?? "" }));
    } catch (error) {
      fail("form", error, t("supportGuides.publishError"));
    }
  };

  const runRollback = async (revision: number, origin: "history-table" | "history-view") => {
    if (!detail || draftRevision === null) return;
    setFailure(null);
    setChecked(null);
    const ok = await confirm({
      title: t("supportGuides.rollbackConfirm.title", { revision }),
      description: t(dirty ? "supportGuides.rollbackConfirm.dirty" : "supportGuides.rollbackConfirm.description", {
        revision,
      }),
      confirmLabel: t("supportGuides.history.rollback"),
      tone: "warning",
      dismissOnOverlay: false,
    });
    if (!ok) return;
    rollback.mutate(
      { guideId: detail.guide_id, revision, base: draftRevision },
      {
        onSuccess: (rolled) => {
          const next = guideFormFromContent(rolled.draft);
          setForm(next);
          setBaseline(guideFormSnapshot(next));
          setDraftRevision(rolled.draft_revision);
          setViewRevision(null);
          toast.success(
            t("supportGuides.rolledBack", { from: revision, revision: rolled.published_revision ?? "" }),
          );
        },
        onError: (error) => fail(origin, error, t("supportGuides.rollbackError")),
      },
    );
  };

  const runArchive = async (next: boolean) => {
    if (!detail) return;
    setFailure(null);
    if (next) {
      const ok = await confirm({
        title: t("supportGuides.archiveConfirm.title"),
        description: t("supportGuides.archiveConfirm.description", { name: detail.title }),
        confirmLabel: t("supportGuides.archive"),
        tone: "warning",
        dismissOnOverlay: false,
      });
      if (!ok) return;
    }
    setArchived.mutate(
      { guideId: detail.guide_id, archived: next },
      {
        onSuccess: () => toast.success(t(next ? "supportGuides.archived" : "supportGuides.restored")),
        onError: (error) =>
          fail("archive", error, t(next ? "supportGuides.archiveError" : "supportGuides.restoreError")),
      },
    );
  };

  const reloadLatest = async () => {
    if (dirty) {
      const ok = await confirm({
        title: t("supportGuides.discardConfirm.title"),
        description: t("supportGuides.conflict.reloadConfirm.description"),
        confirmLabel: t("supportGuides.conflict.reload"),
        tone: "warning",
      });
      if (!ok) return;
    }
    // 読み直す前に基準をそろえ、作り直しの間に離脱の確認が出ないようにする。
    setBaseline(guideFormSnapshot(form));
    await onReload();
    toast.success(t("supportGuides.reloaded"));
  };

  const failureAt = (origin: FailureOrigin) =>
    failure?.origin === origin ? (
      <SupportGuideFailure failure={failure} onReload={() => void reloadLatest()} />
    ) : null;
  const cases = caseQuestions(form);
  const pickerStep = form.steps.find((row) => row.key === picker?.stepKey) ?? null;

  return (
    <section
      className="min-w-0 space-y-5"
      aria-labelledby="support-guide-editor-title"
      data-testid="support-guide-editor"
    >
      <SupportGuideHeader
        title={detail?.title ?? t("supportGuides.editor.newTitle")}
        backDisabled={busy}
        onBack={async () => {
          if (await confirmLeave()) onClose();
        }}
        actions={
          detail ? (
            <ObjectActionBar
              ariaLabel={t("supportGuides.editor.actionsAria")}
              moreLabel={t("common.objectActions.more")}
              testId="support-guide-object-actions"
              actions={[
                {
                  id: "archive",
                  label: t("supportGuides.archive"),
                  icon: Archive,
                  visible: !archived,
                  disabled: busy,
                  loading: setArchived.isPending,
                  onSelect: () => runArchive(true),
                },
                {
                  id: "restore",
                  label: t("supportGuides.restore"),
                  icon: ArchiveRestore,
                  visible: archived,
                  disabled: busy,
                  loading: setArchived.isPending,
                  onSelect: () => runArchive(false),
                },
              ]}
            />
          ) : null
        }
      >
        {state ? (
          <StatusBadge
            variant={SUPPORT_GUIDE_STATE_VARIANT[state]}
            label={t(`supportGuides.state.${state}` as I18nKey)}
          />
        ) : null}
      </SupportGuideHeader>

      {/* アーカイブ・戻すの失敗は、起点（見出しの右の操作）の直下に出す（#6212）。 */}
      {failure?.origin === "archive" ? (
        <div data-testid="support-guide-archive-result">{failureAt("archive")}</div>
      ) : null}
      {archived ? <Banner severity="info">{t("supportGuides.editor.archivedNotice")}</Banner> : null}
      {!detail && chooser}
      {!detail && initial ? (
        initial.notes.length > 0 ? (
          <Banner severity="warning" title={t("supportGuides.create.notesTitle")}>
            <ul className="list-disc space-y-1 pl-5" data-testid="support-guide-draft-notes">
              {initial.notes.map((note) => (
                <li key={note} className="break-words">
                  {note}
                </li>
              ))}
            </ul>
          </Banner>
        ) : (
          <Banner severity="info">{t("supportGuides.create.drafted")}</Banner>
        )
      ) : null}

      {/* アーカイブしたガイドは読むだけ（戻すと編集・公開できる）。 */}
      <fieldset disabled={archived || busy} className="min-w-0">
        <div data-fieldset-body className="space-y-6">
          <FormGrid columns={1}>
            <TextField
              id={fieldId("title")}
              width="lg"
              label={t("supportGuides.field.title")}
              value={form.title}
              maxLength={200}
              required
              error={errors[fieldId("title")]}
              onChange={(event) => update({ title: event.target.value })}
            />
            <TextareaField
              id={fieldId("when")}
              width="full"
              rows={2}
              label={t("supportGuides.field.whenToUse")}
              helper={t("supportGuides.field.whenToUseHelp")}
              placeholder={t("supportGuides.field.whenToUsePlaceholder")}
              value={form.whenToUse}
              maxLength={2000}
              required
              error={errors[fieldId("when")]}
              onChange={(event) => update({ whenToUse: event.target.value })}
            />
          </FormGrid>

          <FormSection title={t("supportGuides.section.questions")} help={t("supportGuides.section.questionsHelp")}>
            {form.questions.length > 0 ? (
              <ol className="space-y-3" data-testid="support-guide-questions">
                {form.questions.map((row, index) => (
                  <Row
                    key={row.key}
                    name={t("supportGuides.row.question", { n: index + 1 })}
                    onRemove={() => setForm((current) => removeQuestion(current, row.id))}
                  >
                    <FormGrid columns={1}>
                      <TextField
                        id={fieldId("question", row.key)}
                        width="full"
                        label={t("supportGuides.field.question")}
                        value={row.question}
                        maxLength={200}
                        required
                        error={errors[fieldId("question", row.key)]}
                        onChange={(event) => updateQuestion(row.key, { question: event.target.value })}
                      />
                      <Fieldset legend={t("supportGuides.field.options")} required>
                        <div className="space-y-2">
                          {row.options.map((option, optionIndex) => {
                            const name = t("supportGuides.field.option", { n: optionIndex + 1 });
                            return (
                              <div key={option.key} className="flex items-start gap-2">
                                <TextField
                                  id={fieldId("option", option.key)}
                                  width="md"
                                  label={name}
                                  labelHidden
                                  value={option.label}
                                  maxLength={80}
                                  error={errors[fieldId("option", option.key)]}
                                  onChange={(event) =>
                                    updateQuestion(row.key, {
                                      options: row.options.map((item) =>
                                        item.key === option.key ? { ...item, label: event.target.value } : item,
                                      ),
                                    })
                                  }
                                />
                                <Button
                                  variant="ghost"
                                  tone="danger"
                                  iconOnly
                                  className="shrink-0"
                                  icon={Trash2}
                                  aria-label={t("supportGuides.row.remove", { name })}
                                  disabled={row.options.length <= MIN_OPTIONS}
                                  onClick={() => setForm((current) => removeOption(current, row.id, option.id))}
                                />
                              </div>
                            );
                          })}
                          <Button
                            size="sm"
                            variant="secondary"
                            icon={Plus}
                            disabled={row.options.length >= MAX_OPTIONS}
                            onClick={() =>
                              updateQuestion(row.key, { options: [...row.options, newOption(row.options)] })
                            }
                          >
                            {t("supportGuides.add.option")}
                          </Button>
                        </div>
                      </Fieldset>
                    </FormGrid>
                  </Row>
                ))}
              </ol>
            ) : null}
            <Button
              size="sm"
              variant="secondary"
              icon={Plus}
              disabled={form.questions.length >= MAX_QUESTIONS}
              onClick={() => update({ questions: [...form.questions, newQuestion(form.questions)] })}
            >
              {t("supportGuides.add.question")}
            </Button>
          </FormSection>

          <FormSection title={t("supportGuides.section.steps")}>
            <ol className="space-y-3" data-testid="support-guide-steps">
              {form.steps.map((row, index) => (
                <Row
                  key={row.key}
                  name={t("supportGuides.row.step", { n: index + 1 })}
                  onMove={{
                    up: index > 0 ? () => update({ steps: moveItem(form.steps, index, -1) }) : undefined,
                    down:
                      index < form.steps.length - 1
                        ? () => update({ steps: moveItem(form.steps, index, 1) })
                        : undefined,
                  }}
                  onRemove={
                    form.steps.length > 1
                      ? () => update({ steps: form.steps.filter((item) => item.key !== row.key) })
                      : undefined
                  }
                >
                  <FormGrid columns={1}>
                    <TextareaField
                      id={fieldId("step", row.key)}
                      width="full"
                      rows={3}
                      label={t("supportGuides.field.instruction")}
                      helper={t("supportGuides.field.instructionHelp")}
                      value={row.instruction}
                      maxLength={2000}
                      required
                      error={errors[fieldId("step", row.key)]}
                      onChange={(event) => updateStep(row.key, () => ({ instruction: event.target.value }))}
                    />
                    {cases.length > 0 ? (
                      <Fieldset legend={t("supportGuides.field.cases")} helper={t("supportGuides.field.casesHelp")}>
                        <div className="space-y-2">
                          {cases.map((question) => (
                            <div
                              key={question.key}
                              role="group"
                              aria-label={question.question}
                              className="flex flex-wrap items-center gap-2"
                            >
                              <span className="text-xs text-fg-muted">{question.question}</span>
                              {question.options.map((option) => {
                                const selected = row.cases.some(
                                  (item) => item.questionId === question.id && item.optionId === option.id,
                                );
                                return (
                                  <ToggleChip
                                    key={option.key}
                                    selected={selected}
                                    onClick={() =>
                                      updateStep(row.key, (current) => ({
                                        cases: selected
                                          ? current.cases.filter(
                                              (item) =>
                                                item.questionId !== question.id || item.optionId !== option.id,
                                            )
                                          : [...current.cases, { questionId: question.id, optionId: option.id }],
                                      }))
                                    }
                                  >
                                    {option.label}
                                  </ToggleChip>
                                );
                              })}
                            </div>
                          ))}
                        </div>
                      </Fieldset>
                    ) : null}
                    <Fieldset
                      legend={t("supportGuides.field.references")}
                      helper={t("supportGuides.field.referencesHelp")}
                    >
                      <div className="space-y-2">
                        {row.references.map((reference) => {
                          const sheets = isSpreadsheet(reference);
                          const location = fieldId("location", reference.key);
                          return (
                            <div
                              key={reference.key}
                              className="flex flex-col gap-2 rounded-md border border-border p-2 sm:flex-row sm:items-end"
                              data-testid="support-guide-reference"
                            >
                              <p className="min-w-0 flex-1 break-words text-sm text-fg sm:self-center">
                                {reference.title || reference.documentId}
                              </p>
                              <div className="flex items-end gap-2">
                                <TextField
                                  id={location}
                                  width={sheets ? "md" : "sm"}
                                  label={t(sheets ? "supportGuides.field.sheets" : "supportGuides.field.pages")}
                                  placeholder={t(
                                    sheets
                                      ? "supportGuides.field.sheetsPlaceholder"
                                      : "supportGuides.field.pagesPlaceholder",
                                  )}
                                  value={reference.location}
                                  error={errors[location]}
                                  onChange={(event) =>
                                    updateStep(row.key, (current) => ({
                                      references: current.references.map((item) =>
                                        item.key === reference.key ? { ...item, location: event.target.value } : item,
                                      ),
                                    }))
                                  }
                                />
                                <Button
                                  variant="ghost"
                                  tone="danger"
                                  iconOnly
                                  className="shrink-0"
                                  icon={Trash2}
                                  aria-label={t("supportGuides.row.remove", {
                                    name: reference.title || reference.documentId,
                                  })}
                                  onClick={() =>
                                    updateStep(row.key, (current) => ({
                                      references: current.references.filter((item) => item.key !== reference.key),
                                    }))
                                  }
                                />
                              </div>
                            </div>
                          );
                        })}
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={Plus}
                          aria-haspopup="dialog"
                          aria-controls={REFERENCE_PICKER_SHEET_ID}
                          disabled={row.references.length >= MAX_STEP_REFERENCES}
                          onClick={() => setPicker({ stepKey: row.key, open: true })}
                        >
                          {t("supportGuides.add.reference")}
                        </Button>
                      </div>
                    </Fieldset>
                  </FormGrid>
                </Row>
              ))}
            </ol>
            <Button
              size="sm"
              variant="secondary"
              icon={Plus}
              disabled={form.steps.length >= MAX_STEPS}
              onClick={() => update({ steps: [...form.steps, newStep(form.steps)] })}
            >
              {t("supportGuides.add.step")}
            </Button>
          </FormSection>

          <FormGrid columns={1}>
            <TextareaField
              id={fieldId("handoff")}
              width="full"
              rows={2}
              label={t("supportGuides.field.handoff")}
              placeholder={t("supportGuides.field.handoffPlaceholder")}
              value={form.handoff}
              maxLength={2000}
              onChange={(event) => update({ handoff: event.target.value })}
            />
          </FormGrid>
        </div>
      </fieldset>

      {archived ? null : (
        <div className="space-y-3">
          <FormActionBar
            ariaLabel={t("supportGuides.editor.formActions")}
            testId="support-guide-form-actions"
            primaryActions={[
              {
                id: "save",
                label: t("supportGuides.save"),
                icon: Save,
                loading: save.isPending,
                disabled: busy && !save.isPending,
                onClick: runSave,
              },
            ]}
            secondaryActions={[
              {
                id: "publish",
                label: t("supportGuides.publish"),
                icon: Send,
                loading: publish.isPending,
                disabled: (busy && !publish.isPending) || (!dirty && detail?.has_unpublished_changes === false),
                onClick: runPublish,
              },
            ]}
          />
          {/* 操作の結果は操作行の直下に出し、次の操作まで残す（UX 契約 messaging.md §10）。 */}
          <div aria-live="polite" data-testid="support-guide-result">
            {failureAt("form")}
          </div>
        </div>
      )}

      {detail ? (
        <div className="space-y-3">
          {archived ? null : (
            <Disclosure summary={t("supportGuides.try.title")} data-testid="support-guide-try-panel">
              <SupportGuideDraftTry
                searchAnswerProfileId={searchAnswerProfileId}
                guideId={detail.guide_id}
                draftRevision={draftRevision ?? detail.draft_revision}
                dirty={dirty}
                disabled={busy}
              />
            </Disclosure>
          )}
          <Disclosure summary={t("supportGuides.history.title")} data-testid="support-guide-history">
            <SupportGuideHistory
              searchAnswerProfileId={searchAnswerProfileId}
              detail={detail}
              viewRevision={viewRevision}
              onView={(revision) => {
                // 開く版を替えたら、前に開いていた版の「この版に戻す」の失敗は消す（別の版の失敗に見える）。
                setFailure((current) => (current?.origin === "history-view" ? null : current));
                setViewRevision(revision);
              }}
              onRollback={(revision, origin) => void runRollback(revision, origin)}
              // 「この版に戻す」の失敗は、押した場所（表の行メニュー・開いた版）の直下に出す（#6212）。
              tableResult={failureAt("history-table")}
              viewResult={failureAt("history-view")}
              rollbackPending={rollback.isPending ? (rollback.variables?.revision ?? null) : null}
              disabled={busy || archived}
            />
          </Disclosure>
        </div>
      ) : null}

      <SupportGuideReferencePicker
        open={Boolean(picker?.open && pickerStep)}
        id={REFERENCE_PICKER_SHEET_ID}
        testId="support-guide-reference-picker"
        title={t("supportGuides.referencePicker.stepTitle", {
          step: pickerStep ? form.steps.indexOf(pickerStep) + 1 : 1,
        })}
        searchAnswerProfileId={searchAnswerProfileId}
        references={pickerStep?.references ?? []}
        maxSelection={MAX_STEP_REFERENCES - (pickerStep?.references.length ?? 0)}
        onAdd={(added) => {
          if (pickerStep) updateStep(pickerStep.key, (row) => ({ references: [...row.references, ...added] }));
          setPicker((current) => current && { ...current, open: false });
        }}
        onClose={() => setPicker((current) => current && { ...current, open: false })}
      />
    </section>
  );
}

function FormSection({ title, help, children }: { title: string; help?: string; children: ReactNode }) {
  return (
    <section className="min-w-0 space-y-3">
      <div className="space-y-0.5">
        <h5 className="text-sm font-semibold text-fg">{title}</h5>
        {help ? <p className="text-xs leading-relaxed text-fg-muted">{help}</p> : null}
      </div>
      {children}
    </section>
  );
}

/** 確認・手順の 1 行（名前と、並べ替え・消す操作）。 */
function Row({
  name,
  onMove,
  onRemove,
  children,
}: {
  name: string;
  onMove?: { up?: () => void; down?: () => void };
  onRemove?: () => void;
  children: ReactNode;
}) {
  return (
    <li className="min-w-0 space-y-3 rounded-md border border-border bg-surface p-3" aria-label={name}>
      <div className="flex min-w-0 items-center gap-2">
        <p className="min-w-0 flex-1 text-sm font-medium text-fg">{name}</p>
        {onMove ? (
          <>
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon={ArrowUp}
              aria-label={t("supportGuides.row.moveUp", { name })}
              disabled={!onMove.up}
              onClick={onMove.up}
            />
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon={ArrowDown}
              aria-label={t("supportGuides.row.moveDown", { name })}
              disabled={!onMove.down}
              onClick={onMove.down}
            />
          </>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          tone="danger"
          iconOnly
          className="shrink-0"
          icon={Trash2}
          aria-label={t("supportGuides.row.remove", { name })}
          disabled={!onRemove}
          onClick={onRemove}
        />
      </div>
      {children}
    </li>
  );
}

function SupportGuideHistory({
  searchAnswerProfileId,
  detail,
  viewRevision,
  onView,
  onRollback,
  tableResult,
  viewResult,
  rollbackPending,
  disabled,
}: {
  searchAnswerProfileId: string;
  detail: SupportGuideDetail;
  viewRevision: number | null;
  onView: (revision: number | null) => void;
  onRollback: (revision: number, origin: "history-table" | "history-view") => void;
  /** 表の行メニューから始めた「前の版に戻す」の結果（表の直下）。 */
  tableResult: ReactNode;
  /** 開いた版の「前の版に戻す」の結果（そのボタンの行の直下）。 */
  viewResult: ReactNode;
  rollbackPending: number | null;
  disabled: boolean;
}) {
  const revision = useSupportGuideRevision(searchAnswerProfileId, detail.guide_id, viewRevision);
  const revisionError = initialLoadError(revision);
  // ガイドごとに 1 ページ目から。ページと表示件数は作業状態に残す（#1891）。
  const paging = useClientListPaging("supportGuides.revisionsPaging", `${searchAnswerProfileId}:${detail.guide_id}`);
  return (
    <div className="min-w-0 space-y-3">
      <div>
        {/* 公開の履歴は直近 N 版（RAG_SUPPORT_GUIDE_MAX_PUBLISHED_REVISIONS。公開中の版は常に残る。#2356）。 */}
        {detail.max_published_revisions ? (
          <p className="text-xs leading-relaxed text-fg-muted">
            {t("supportGuides.history.retention", { count: detail.max_published_revisions })}
          </p>
        ) : null}
      </div>
      {/* 件数は一覧の上の右に 1 か所（ListCount。#1891）。 */}
      <ListToolbar
        count={listCountProps({ matchedTotal: detail.revisions.length, filtered: false, live: true })}
        testId="support-guide-history-toolbar"
      />
      <PagedDataTable<SupportGuideRevisionSummary>
        paginationLabels={paginationLabels()}
        {...paging}
        pageSizeOptions={PAGE_SIZE_OPTIONS}
        paginationAriaLabel={t("supportGuides.history.paginationLabel")}
        // 列の並びとバッジは Agent の業務 Agent の版の履歴と同じ共通の列（#2356）。
        columns={publishedVersionColumns<SupportGuideRevisionSummary>({
          getVersion: (row) => row.revision,
          currentVersion: detail.published_revision,
          formatVersion: (revision) => t("supportGuides.revisionLabel", { revision }),
          labels: {
            version: t("supportGuides.history.revision"),
            current: t("supportGuides.history.current"),
            publishedAt: t("supportGuides.history.publishedAt"),
            publishedBy: t("supportGuides.history.publishedBy"),
            note: t("supportGuides.history.note"),
            actions: t("supportGuides.history.actions"),
          },
          renderPublishedAt: (row) => <span className="text-xs">{formatDateTime(row.published_at)}</span>,
          renderPublishedBy: (row) => <span className="text-xs">{row.published_by || "-"}</span>,
          extraColumns: [
            {
              key: "title",
              header: t("supportGuides.column.title"),
              render: (row) => <span className="break-words">{row.title}</span>,
            },
          ],
          renderNote: (row) =>
            row.rollback_from != null ? (
              <span className="text-xs">{t("supportGuides.history.rollbackFrom", { revision: row.rollback_from })}</span>
            ) : null,
          renderActions: (row) => (
            <RowActionMenu
              actions={[
                {
                  id: "view",
                  label: t("supportGuides.history.view"),
                  icon: Eye,
                  onSelect: () => onView(row.revision),
                },
                {
                  id: "rollback",
                  label: t("supportGuides.history.rollback"),
                  icon: RotateCcw,
                  visible: row.revision !== detail.published_revision,
                  disabled,
                  loading: rollbackPending === row.revision,
                  onSelect: () => onRollback(row.revision, "history-table"),
                },
              ]}
              ariaLabel={t("common.objectActions.aria", {
                name: t("supportGuides.revisionLabel", { revision: row.revision }),
              })}
              loading={rollbackPending === row.revision}
              testId={`support-guide-revision-actions-${row.revision}`}
            />
          ),
        })}
        rows={detail.revisions}
        getRowKey={(row) => String(row.revision)}
        selectedRowKey={viewRevision == null ? null : String(viewRevision)}
        dense
        empty={<EmptyState title={t("supportGuides.history.empty")} />}
        ariaLabel={t("supportGuides.history.aria")}
        scrollAriaLabel={t("supportGuides.history.scrollLabel")}
        scrollTestId="support-guide-history-scroll-region"
        paginationTestId="support-guide-history-pagination"
      />
      {tableResult ? <div data-testid="support-guide-history-result">{tableResult}</div> : null}
      {viewRevision != null ? (
        <section
          className="min-w-0 space-y-3"
          aria-labelledby="support-guide-revision-view"
          data-testid="support-guide-revision-view"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h5 id="support-guide-revision-view" className="text-sm font-semibold text-fg">
              {t("supportGuides.history.viewTitle", { revision: viewRevision })}
            </h5>
            <div className="flex flex-wrap gap-2">
              {viewRevision !== detail.published_revision ? (
                <Button
                  size="sm"
                  variant="secondary"
                  icon={RotateCcw}
                  disabled={disabled}
                  loading={rollbackPending === viewRevision}
                  onClick={() => onRollback(viewRevision, "history-view")}
                >
                  {t("supportGuides.history.rollback")}
                </Button>
              ) : null}
              <Button size="sm" variant="ghost" icon={X} onClick={() => onView(null)}>
                {t("supportGuides.history.closeView")}
              </Button>
            </div>
          </div>
          {viewResult ? <div data-testid="support-guide-revision-view-result">{viewResult}</div> : null}
          {revision.isPending ? (
            <TimedLoadingState
              label={t("supportGuides.history.viewLoading")}
              operationKey={`support-guide-revision-${viewRevision}`}
              testId="support-guide-revision-loading"
            >
              <TableSkeleton columns={2} rows={{ base: 3, md: 4 }} />
            </TimedLoadingState>
          ) : revisionError || !revision.data ? (
            <ErrorState
              message={errorMessage(revisionError, t("supportGuides.history.viewError"))}
              onRetry={() => void revision.refetch()}
            />
          ) : (
            <SupportGuideContentView content={revision.data.content} />
          )}
        </section>
      ) : null}
    </div>
  );
}
