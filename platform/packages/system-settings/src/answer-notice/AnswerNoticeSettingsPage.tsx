import {
  AnswerNotice,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ChatAnswer,
  FormGrid,
  MessageText,
  TextField,
  TextareaField,
} from "@production-ready/ui";
import { Eye, History, MessageSquareWarning } from "lucide-react";
import { useRef, useState } from "react";

import { formatMessage } from "../auth/messages";
import type { DraftGuardMessages } from "../guards/useSettingsDraftGuard";
import { SettingFormPage, SettingSwitchField } from "../settings-form/SettingFormPage";
import { useSettingForm } from "../settings-form/useSettingForm";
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
  const setting = useSettingForm({
    queryKey: ANSWER_NOTICE_QUERY_KEY,
    get: api.get,
    update: (form, { version, data }) =>
      api.update(version, answerNoticePayload(form, data.default_text, data.default_contact ?? "")),
    toForm: formFromSettings,
    empty: EMPTY_FORM,
    versionOf: (data) => data.etag,
    same: sameForm,
    draftGuardMessages,
  });
  const { data, form } = setting;
  const [error, setError] = useState<string | undefined>();
  const [contactError, setContactError] = useState<string | undefined>();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const text = normalizeAnswerNoticeText(form.text);
  const contact = normalizeAnswerNoticeContact(form.contact);
  const contactMax = data?.contact_max_chars ?? 200;
  const defaultContact = data?.default_contact ?? "";
  const contactTemplate = data?.contact_template ?? DEFAULT_CONTACT_TEMPLATE;
  const isDefaultText = text === data?.default_text && (contact || defaultContact) === defaultContact;

  function updateForm(update: Partial<AnswerNoticeForm>) {
    setting.change((current) => ({ ...current, ...update }));
    if ("text" in update) setError(undefined);
    if ("contact" in update) setContactError(undefined);
  }

  function validate() {
    const validation = !text
      ? m.validationRequired
      : data && text.length > data.max_chars
        ? formatMessage(m.validationTooLong, { max: data.max_chars })
        : undefined;
    const contactValidation =
      contact.length > contactMax ? formatMessage(m.validationContactTooLong, { max: contactMax }) : undefined;
    setError(validation);
    setContactError(contactValidation);
    if (validation) textareaRef.current?.focus();
    else if (contactValidation) document.getElementById("answer-notice-contact")?.focus();
    return !validation && !contactValidation;
  }

  return (
    <SettingFormPage
      setting={setting}
      name="answer-notice"
      icon={MessageSquareWarning}
      messages={m}
      errorMessage={errorMessage}
      validate={validate}
      onDiscard={() => {
        setError(undefined);
        setContactError(undefined);
      }}
      restoreDefaultsAction={{
        id: "reset",
        label: m.resetToDefault,
        icon: History,
        disabled: isDefaultText || setting.saving,
        onClick: () => updateForm({ text: data?.default_text ?? "", contact: defaultContact }),
      }}
      after={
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
                <AnswerNotice
                  notice={composeAnswerNotice(text, contact || defaultContact, contactTemplate)}
                  label={m.noticeLabel}
                  testId="answer-notice-preview-notice"
                />
              ) : (
                <p className="text-xs text-fg-muted"><MessageText text={m.previewDisabled} /></p>
              )}
            </ChatAnswer>
          </CardContent>
        </Card>
      }
    >
      <SettingSwitchField
        label={m.enabledLabel}
        hint={m.enabledHint}
        checked={form.enabled}
        onCheckedChange={(enabled) => updateForm({ enabled })}
        testId="answer-notice-enabled"
      />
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
          maxLength={data?.max_chars}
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
          maxLength={contactMax}
          width="full"
        />
      </FormGrid>
    </SettingFormPage>
  );
}
