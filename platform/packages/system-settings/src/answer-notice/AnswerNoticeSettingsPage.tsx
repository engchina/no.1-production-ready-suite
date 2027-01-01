import {
  MessageText,
  AnswerNotice,
  Banner,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ChatAnswer,
  ErrorState,
  FormActionBar,
  FormGrid,
  FormSkeleton,
  PageBody,
  SaveErrorBanner,
  Switch,
  TextField,
  TextareaField,
  TimedLoadingState,
  toast,
  useEditableForm,
} from "@production-ready/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Eye, History, MessageSquareWarning, RefreshCw, Save } from "lucide-react";
import { useId, useRef, useState } from "react";

import { formatMessage } from "../auth/messages";
import { useSettingsDraftGuard, type DraftGuardMessages } from "../guards/useSettingsDraftGuard";
import { discardChangesAction, settingsFormStatus } from "../settings-form/formActions";
import { ANSWER_NOTICE_MESSAGES, type AnswerNoticeMessages } from "./messages";
import {
  ANSWER_NOTICE_QUERY_KEY,
  type AnswerNoticeApi,
  type AnswerNoticeSettingsData,
  type AnswerNoticeSettingsUpdate,
} from "./types";

interface AnswerNoticeForm {
  enabled: boolean;
  text: string;
  contact: string;
}

const EMPTY_FORM: AnswerNoticeForm = { enabled: true, text: "", contact: "" };
/** 窓口の案内の 1 行の既定の雛形（古い backend の応答に無いとき。backend の `ANSWER_NOTICE_CONTACT_TEMPLATE`）。 */
const DEFAULT_CONTACT_TEMPLATE = "解決しない場合は、{contact}へお問い合わせください。";

export interface AnswerNoticeSettingsPageProps {
  /** 製品の API 関数（GET / PUT /api/settings/answer-notice）。 */
  api: AnswerNoticeApi;
  /** API エラーから画面に出すメッセージを取り出す（製品の ApiError など）。undefined なら既定の文言。 */
  errorMessage?: (error: unknown) => string | undefined;
  /** 既定の文言の上書き。 */
  messages?: Partial<AnswerNoticeMessages>;
  /** 離脱確認ダイアログの文言の上書き。 */
  draftGuardMessages?: Partial<DraftGuardMessages>;
}

/** 改行をそろえ、行末の空白と前後の空行を除く（backend の `normalize_notice_text` と同じ規則）。 */
export function normalizeAnswerNoticeText(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""))
    .join("\n")
    .trim();
}

/** 窓口は 1 行（改行・連続の空白を 1 つの空白にそろえる。backend の `normalize_notice_contact` と同じ）。 */
export function normalizeAnswerNoticeContact(value: string): string {
  return value.split(/\s+/).filter(Boolean).join(" ");
}

/** 本文の後に窓口の案内の 1 行を続けた、回答に付ける文（backend の `compose_answer_notice` と同じ）。 */
export function composeAnswerNotice(body: string, contact: string, template = DEFAULT_CONTACT_TEMPLATE): string {
  const line = contact ? template.replace("{contact}", contact) : "";
  return [body, line].filter(Boolean).join("\n");
}

/** 保存する本文と窓口。既定と同じなら null（既定は DB に書き込まない）。 */
export function answerNoticePayload(
  form: AnswerNoticeForm,
  defaultText: string,
  defaultContact = "",
): AnswerNoticeSettingsUpdate {
  const text = normalizeAnswerNoticeText(form.text);
  const contact = normalizeAnswerNoticeContact(form.contact);
  return {
    enabled: form.enabled,
    text: text === defaultText ? null : text,
    contact: !contact || contact === defaultContact ? null : contact,
  };
}

/** 空白・改行だけの違いは変更にしない（保存で除くため）。 */
const sameForm = (left: AnswerNoticeForm, right: AnswerNoticeForm) =>
  left.enabled === right.enabled &&
  normalizeAnswerNoticeText(left.text) === normalizeAnswerNoticeText(right.text) &&
  normalizeAnswerNoticeContact(left.contact) === normalizeAnswerNoticeContact(right.contact);

function formFromSettings(data: AnswerNoticeSettingsData): AnswerNoticeForm {
  return {
    enabled: data.enabled,
    text: data.text ?? data.default_text,
    contact: data.contact ?? data.default_contact ?? "",
  };
}

/**
 * 回答の注意書きの設定（画面は 3 製品で共通。#2405）。
 *
 * - 設定（出す / 出さない・本文・窓口）は製品ごと（共通の表の製品の行。#2449）。保存したら次の回答から効く。
 * - 「既定の文に戻す」は入力欄を既定の文にする（保存すると既定に戻り、既定の文は DB に書き込まない）。
 * - 下の「表示の確認」に、回答の末尾に出す見た目（`AnswerNotice`）を入力中の値で出す。
 */
export function AnswerNoticeSettingsPage({
  api,
  errorMessage,
  messages,
  draftGuardMessages,
}: AnswerNoticeSettingsPageProps) {
  const m = { ...ANSWER_NOTICE_MESSAGES, ...messages };
  const enabledLabelId = useId();
  const enabledHintId = useId();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ANSWER_NOTICE_QUERY_KEY,
    queryFn: ({ signal }) => api.get({ signal }),
  });
  const edit = useEditableForm({
    saved: query.data ? formFromSettings(query.data) : EMPTY_FORM,
    version: query.data ? query.data.etag : "",
    same: sameForm,
  });
  const { form, setForm, dirty } = edit;
  const save = useMutation({
    mutationFn: (payload: AnswerNoticeSettingsUpdate) => api.update(edit.version, payload),
    onSuccess: (data) => {
      queryClient.setQueryData(ANSWER_NOTICE_QUERY_KEY, data);
    },
  });
  const [error, setError] = useState<string | undefined>();
  const [contactError, setContactError] = useState<string | undefined>();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  useSettingsDraftGuard(dirty, save.isPending, draftGuardMessages);

  function updateForm(update: Partial<AnswerNoticeForm>) {
    if (save.isPending) return;
    setForm((current) => ({ ...current, ...update }));
    if ("text" in update) setError(undefined);
    if ("contact" in update) setContactError(undefined);
    save.reset();
  }

  function submit() {
    if (save.isPending || !query.data) return;
    const text = normalizeAnswerNoticeText(form.text);
    const validation = !text
      ? m.validationRequired
      : text.length > query.data.max_chars
        ? formatMessage(m.validationTooLong, { max: query.data.max_chars })
        : undefined;
    const contactMax = query.data.contact_max_chars ?? 200;
    const contactValidation =
      normalizeAnswerNoticeContact(form.contact).length > contactMax
        ? formatMessage(m.validationContactTooLong, { max: contactMax })
        : undefined;
    if (validation || contactValidation) {
      setError(validation);
      setContactError(contactValidation);
      if (validation) textareaRef.current?.focus();
      else document.getElementById("answer-notice-contact")?.focus();
      return;
    }
    setError(undefined);
    setContactError(undefined);
    save.mutate(answerNoticePayload(form, query.data.default_text, query.data.default_contact ?? ""), {
      onSuccess: (data) => {
        edit.markSaved(formFromSettings(data), data.etag, form);
        toast.success(m.saved);
      },
    });
  }

  if (query.isPending) {
    return (
      <PageBody>
        <TimedLoadingState label={m.loading} operationKey="answer-notice-settings" testId="settings-answer-notice-loading">
          <FormSkeleton fields={2} />
        </TimedLoadingState>
      </PageBody>
    );
  }

  if (query.isError && !query.data) {
    return (
      <PageBody>
        <ErrorState
          message={errorMessage?.(query.error) ?? m.loadError}
          onRetry={() => void query.refetch()}
          retryLabel={m.retry}
        />
      </PageBody>
    );
  }

  const data = query.data;
  const normalizedText = normalizeAnswerNoticeText(form.text);
  const normalizedContact = normalizeAnswerNoticeContact(form.contact);
  const defaultContact = data.default_contact ?? "";
  const contactTemplate = data.contact_template ?? DEFAULT_CONTACT_TEMPLATE;
  const isDefaultText =
    normalizedText === data.default_text && (normalizedContact || defaultContact) === defaultContact;
  const previewText = composeAnswerNotice(normalizedText, normalizedContact || defaultContact, contactTemplate);
  const saveError = (save.error && errorMessage?.(save.error)) || m.saveError;
  const reloadLatest = edit.reloadOnConflict(save.error, async () => {
    const latest = await api.get();
    queryClient.setQueryData(ANSWER_NOTICE_QUERY_KEY, latest);
    save.reset();
    return { saved: formFromSettings(latest), version: latest.etag };
  });

  return (
    <PageBody>
      {query.isError ? (
        <Banner
          severity="warning"
          action={
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={RefreshCw}
              loading={query.isFetching}
              onClick={() => void query.refetch()}
            >
              {m.retry}
            </Button>
          }
        >
          {m.refetchError}
        </Banner>
      ) : null}
      <div className="space-y-section">
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-action">
                    <MessageSquareWarning size={16} className="text-accent-fg" aria-hidden />
                    {m.settingsTitle}
                  </CardTitle>
                  <CardDescription>{m.settingsDescription}</CardDescription>
                </CardHeader>
                <CardContent>
                  {/* 保存中は入力欄だけを fieldset で無効にし、操作の行は外に置く（押した保存がネイティブの disabled になると
                      フォーカスが body へ外れる。buttons.md §8・#6313）。 */}
                  <fieldset disabled={save.isPending} aria-busy={save.isPending} className="min-w-0">
                    <div data-fieldset-body className="space-y-block">
                  <div className="flex items-start justify-between gap-block">
                    <div className="min-w-0 space-y-text">
                      <p id={enabledLabelId} className="text-sm font-medium text-fg">
                        {m.enabledLabel}
                      </p>
                      <p id={enabledHintId} className="text-xs leading-relaxed text-fg-muted">
                        <MessageText text={m.enabledHint} />
                      </p>
                    </div>
                    <Switch
                      checked={form.enabled}
                      aria-labelledby={enabledLabelId}
                      aria-describedby={enabledHintId}
                      onCheckedChange={(enabled) => updateForm({ enabled })}
                      data-testid="answer-notice-enabled"
                    />
                  </div>
                  {/* 本文と窓口は普通の欄なので、フォームの最大幅（60rem）で止める（#1891・#5851）。 */}
                  <FormGrid columns={1}>
                    <TextareaField
                      ref={textareaRef}
                      id="answer-notice-text"
                      label={m.fieldText}
                      value={form.text}
                      onValueChange={(text) => updateForm({ text })}
                      helper={
                        <>
                          {m.helperText}
                          <span className="block pt-text" data-testid="answer-notice-source">
                            {isDefaultText ? m.usingDefault : m.usingCustom}
                          </span>
                        </>
                      }
                      error={error}
                      rows={4}
                      maxLength={data.max_chars}
                      showCount
                      width="full"
                      required
                    />
                    <TextField
                      id="answer-notice-contact"
                      label={m.fieldContact}
                      value={form.contact}
                      onValueChange={(contact) => updateForm({ contact })}
                      helper={formatMessage(m.helperContact, {
                        line: contactTemplate.replace("{contact}", `〈${m.fieldContact}〉`),
                      })}
                      placeholder={defaultContact}
                      error={contactError}
                      maxLength={data.contact_max_chars ?? 200}
                      width="full"
                    />
                  </FormGrid>
                    </div>
                  </fieldset>
                  <SaveErrorBanner
                    message={reloadLatest ? saveError : null}
                    attemptKey={save.submittedAt}
                    onReloadLatest={reloadLatest}
                    testId="answer-notice-save-error"
                  />
                  <FormActionBar
                    ariaLabel={m.actionsLabel}
                    // 設定のカードのフォームは、変更が無いと保存と変更を破棄を押せない（#6312・#6313）。
                    primaryActions={[{ id: "save", type: "submit", label: m.save, icon: Save, loading: save.isPending, disabled: !dirty }]}
                    secondaryActions={[
                      discardChangesAction({
                        dirty,
                        busy: save.isPending,
                        onDiscard: () => {
                          save.reset();
                          setError(undefined);
                          setContactError(undefined);
                          edit.discard();
                        },
                      }),
                    ]}
                    restoreDefaultsAction={{
                      id: "reset",
                      label: m.resetToDefault,
                      icon: History,
                      disabled: isDefaultText || save.isPending,
                      onClick: () => updateForm({ text: data.default_text, contact: defaultContact }),
                    }}
                    status={settingsFormStatus({ dirty, error: save.isError && !reloadLatest ? saveError : null })}
                  />
                </CardContent>
              </Card>
        </form>
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-action">
              <Eye size={16} className="text-accent-fg" aria-hidden />
              {m.previewTitle}
            </CardTitle>
            <CardDescription>{m.previewDescription}</CardDescription>
          </CardHeader>
          <CardContent>
            <ChatAnswer testId="answer-notice-preview">
              <p className="text-sm text-fg-muted">{m.previewAnswer}</p>
              {form.enabled ? (
                <AnswerNotice notice={previewText} label={m.noticeLabel} testId="answer-notice-preview-notice" />
              ) : (
                <p className="text-xs text-fg-muted"><MessageText text={m.previewDisabled} /></p>
              )}
            </ChatAnswer>
          </CardContent>
        </Card>
      </div>
    </PageBody>
  );
}
