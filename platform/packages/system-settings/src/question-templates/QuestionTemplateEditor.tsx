import { useRef, useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Plus, RotateCcw, Save, TextQuote } from "lucide-react";
import {
  apiErrorMessage,
  Banner,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Fieldset,
  FormActionBar,
  FormGrid,
  ObjectActionBar,
  PageBody,
  PageHeader,
  RadioOptionGroup,
  SaveErrorBanner,
  StatusBadge,
  TextareaField,
  TextField,
  toast,
  useConfirm,
  type EntityAction,
} from "@production-ready/ui";

import { CHOICE_CLASS } from "../api-keys/MyApiKeysPanel";
import { useUnsavedChangesGuard } from "../guards/useUnsavedChangesGuard";
import { useFocusAfterCommit } from "../users-roles/shared";
import { QUESTION_TEMPLATE_MESSAGES as m } from "./messages";
import {
  QUESTION_TEMPLATE_KIND_LABELS,
  QUESTION_TEMPLATE_LIMITS,
  QUESTION_TEMPLATE_PRODUCT_LABELS,
  QUESTION_TEMPLATE_PRODUCTS,
  questionTemplateItemPath,
  questionTemplatePath,
  type QuestionTemplate,
  type QuestionTemplateContent,
  type QuestionTemplateKind,
  type QuestionTemplateProduct,
  type QuestionTemplatesApi,
} from "./types";

interface Draft extends QuestionTemplateContent {
  kind: QuestionTemplateKind;
}
type DraftErrors = Partial<Record<"name" | "body" | "products", string>>;

function draftFrom(template: QuestionTemplate | null | undefined, kind?: QuestionTemplateKind): Draft {
  return {
    name: template?.name ?? "",
    description: template?.description ?? "",
    body: template?.body ?? "",
    products: template?.products ?? [...QUESTION_TEMPLATE_PRODUCTS],
    kind: kind ?? template?.kind ?? "personal",
  };
}

export interface QuestionTemplateEditorProps {
  api: QuestionTemplatesApi;
  /** 編集する対象。新規作成は null。 */
  template: QuestionTemplate | null;
  /** 新規作成の最初の内容にする、引用元のテンプレート。 */
  source?: QuestionTemplate;
  canManageShared: boolean;
  actionsFor: (template: QuestionTemplate) => EntityAction[];
  onBack: () => void;
  onSaved: (template: QuestionTemplate, isNew: boolean) => void;
}

/** 質問テンプレートの作成・編集（権限が無ければ読み取り専用。#7273）。 */
export function QuestionTemplateEditor({
  api,
  template,
  source,
  canManageShared,
  actionsFor,
  onBack,
  onSaved,
}: QuestionTemplateEditorProps) {
  const confirm = useConfirm();
  const [saved, setSaved] = useState(template);
  const [baseline, setBaseline] = useState<Draft>(() => draftFrom(template ?? source, template ? undefined : "personal"));
  const [draft, setDraft] = useState<Draft>(baseline);
  const [errors, setErrors] = useState<DraftErrors>({});
  const [attempt, setAttempt] = useState(0);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);
  const productsRef = useRef<HTMLDivElement | null>(null);

  const save = useMutation({
    mutationFn: ({ kind, ...content }: Draft) =>
      saved
        ? api.update<QuestionTemplate>(questionTemplateItemPath(saved.template_id), {
            ...content,
            version: saved.version,
          })
        : api.create<QuestionTemplate>(questionTemplatePath(), { ...content, kind }),
    onSuccess: (result) => {
      const next = draftFrom(result);
      setSaved(result);
      setBaseline(next);
      setDraft(next);
      toast.success(m.saved);
      onSaved(result, !saved);
    },
  });

  const readOnly = saved !== null && !saved.can_edit;
  const locked = readOnly || save.isPending;
  const dirty = !readOnly && JSON.stringify(draft) !== JSON.stringify(baseline);
  const confirmLeave = async () =>
    !save.isPending &&
    (!dirty ||
      (await confirm({
        title: m.leaveTitle,
        description: m.leaveDescription,
        confirmLabel: m.leaveConfirm,
        tone: "danger",
        dismissOnOverlay: false,
      })));
  useUnsavedChangesGuard(dirty || save.isPending, confirmLeave);
  // 離脱ガードが外れた commit の後で一覧へ戻る（確認を二重に出さない）。
  const scheduleLeave = useFocusAfterCommit(!dirty);

  async function back() {
    if (!(await confirmLeave())) return;
    if (!dirty) {
      onBack();
      return;
    }
    setDraft(baseline);
    scheduleLeave(onBack);
  }

  function change(next: Partial<Draft>) {
    setDraft((current) => ({ ...current, ...next }));
    setErrors((current) =>
      Object.fromEntries(Object.entries(current).filter(([field]) => !(field in next)))
    );
  }

  function toggleProduct(product: QuestionTemplateProduct, checked: boolean) {
    change({
      products: QUESTION_TEMPLATE_PRODUCTS.filter((value) =>
        value === product ? checked : draft.products.includes(value)
      ),
    });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (locked) return;
    setAttempt((current) => current + 1);
    const next: DraftErrors = {
      ...(draft.name.trim() ? {} : { name: m.nameRequired }),
      ...(draft.products.length ? {} : { products: m.productsRequired }),
      ...(draft.body.trim() ? {} : { body: m.bodyRequired }),
    };
    setErrors(next);
    if (next.name) nameRef.current?.focus();
    else if (next.products) productsRef.current?.querySelector("input")?.focus();
    else if (next.body) bodyRef.current?.focus();
    else save.mutate(draft);
  }

  const kindBadge = saved ? (
    <StatusBadge
      icon={false}
      variant={saved.kind === "shared" ? "info" : "neutral"}
      label={QUESTION_TEMPLATE_KIND_LABELS[saved.kind]}
    />
  ) : undefined;

  return (
    <>
      <PageHeader
        wide
        title={saved ? saved.name : m.createTitle}
        status={kindBadge}
        back={{ label: m.back, onClick: () => void back(), disabled: save.isPending, testId: "question-template-back" }}
      />
      <PageBody wide className="grid grid-cols-1 gap-5">
        {readOnly ? (
          <Banner severity="info">{saved.kind === "shared" ? m.readOnlyShared : m.readOnlyOthers}</Banner>
        ) : null}
        <Card data-testid="question-template-editor">
          <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
            <CardTitle id="question-template-form-heading" className="flex items-center gap-2">
              <TextQuote size={20} aria-hidden="true" />
              {m.section}
            </CardTitle>
            {saved ? (
              <ObjectActionBar
                actions={actionsFor(saved)}
                ariaLabel={saved.name}
                testId="question-template-object-actions"
              />
            ) : null}
          </CardHeader>
          <CardContent>
            <form className="grid gap-6" onSubmit={submit} aria-labelledby="question-template-form-heading" noValidate>
              {!saved && canManageShared ? (
                <RadioOptionGroup<QuestionTemplateKind>
                  id="question-template-kind"
                  legend={m.kind}
                  value={draft.kind}
                  disabled={locked}
                  onValueChange={(kind) => change({ kind })}
                  options={[
                    { value: "personal", label: m.kindPersonal, description: m.kindPersonalHint },
                    { value: "shared", label: m.kindShared, description: m.kindSharedHint },
                  ]}
                />
              ) : null}
              <FormGrid>
                <TextField
                  ref={nameRef}
                  id="question-template-name"
                  label={m.name}
                  required={!readOnly}
                  width="lg"
                  maxLength={QUESTION_TEMPLATE_LIMITS.name}
                  disabled={locked}
                  error={errors.name}
                  value={draft.name}
                  onValueChange={(name) => change({ name })}
                />
                <TextField
                  id="question-template-description"
                  label={m.description}
                  width="full"
                  className="col-span-full"
                  maxLength={QUESTION_TEMPLATE_LIMITS.description}
                  disabled={locked}
                  value={draft.description}
                  onValueChange={(description) => change({ description })}
                />
                <div ref={productsRef} className="col-span-full">
                  <Fieldset legend={m.products} required={!readOnly} error={errors.products}>
                    <div className="flex flex-wrap gap-2">
                      {QUESTION_TEMPLATE_PRODUCTS.map((product) => (
                        <label key={product} data-surface-tint="accent" className={CHOICE_CLASS}>
                          <input
                            type="checkbox"
                            name="question-template-products"
                            value={product}
                            checked={draft.products.includes(product)}
                            disabled={locked}
                            onChange={(event) => toggleProduct(product, event.currentTarget.checked)}
                            className="accent-accent-emphasis"
                          />
                          {QUESTION_TEMPLATE_PRODUCT_LABELS[product]}
                        </label>
                      ))}
                    </div>
                  </Fieldset>
                </div>
                <TextareaField
                  ref={bodyRef}
                  id="question-template-body"
                  label={m.body}
                  required={!readOnly}
                  width="full"
                  className="col-span-full"
                  rows={10}
                  maxLength={QUESTION_TEMPLATE_LIMITS.body}
                  showCount={!readOnly}
                  // 読み取り専用でも、本文を選んで写せる。
                  readOnly={readOnly}
                  disabled={save.isPending}
                  error={errors.body}
                  value={draft.body}
                  onValueChange={(body) => change({ body })}
                />
              </FormGrid>
              <SaveErrorBanner
                message={save.error ? apiErrorMessage(save.error, m.saveFailed) : ""}
                attemptKey={attempt}
                testId="question-template-save-error"
              />
              {readOnly ? null : (
                <FormActionBar
                  ariaLabel={m.formActions}
                  primaryActions={[
                    {
                      id: "save",
                      label: saved ? m.save : m.submitCreate,
                      icon: saved ? Save : Plus,
                      type: "submit",
                      loading: save.isPending,
                      testId: "question-template-submit",
                    },
                  ]}
                  secondaryActions={[
                    {
                      id: "discard",
                      label: m.discard,
                      icon: RotateCcw,
                      disabled: !dirty || save.isPending,
                      onClick: () => {
                        setDraft(baseline);
                        setErrors({});
                        save.reset();
                      },
                    },
                  ]}
                />
              )}
            </form>
          </CardContent>
        </Card>
      </PageBody>
    </>
  );
}
