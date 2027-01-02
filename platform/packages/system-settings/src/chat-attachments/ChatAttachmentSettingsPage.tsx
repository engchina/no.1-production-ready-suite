import { formatAttachmentSize } from "@production-ready/ui";
import { Paperclip } from "lucide-react";

import { formatMessage } from "../auth/messages";
import type { DraftGuardMessages } from "../guards/useSettingsDraftGuard";
import { SettingFacts, SettingFormPage, SettingSwitchField } from "../settings-form/SettingFormPage";
import { useSettingForm } from "../settings-form/useSettingForm";
import { CHAT_ATTACHMENT_SETTINGS_MESSAGES, type ChatAttachmentSettingsMessages } from "./messages";
import { CHAT_ATTACHMENT_SETTINGS_QUERY_KEY, type ChatAttachmentSettingsApi } from "./types";

export interface ChatAttachmentSettingsPageProps {
  /** 製品の API 関数（GET / PUT /api/settings/chat-attachments）。 */
  api: ChatAttachmentSettingsApi;
  /** API エラーから画面に出すメッセージを取り出す（製品の ApiError など）。undefined なら既定の文言。 */
  errorMessage?: (error: unknown) => string | undefined;
  /** 既定の文言の上書き（製品のチャットの説明など）。 */
  messages?: Partial<ChatAttachmentSettingsMessages>;
  /** 離脱確認ダイアログの文言の上書き。 */
  draftGuardMessages?: Partial<DraftGuardMessages>;
}

/**
 * チャットの添付の設定（画面は 3 製品で共通。設定は製品ごと。#2517）。
 *
 * - 「チャットでファイルを添付できるようにする」を切り替えて保存する（既定は無効）。
 * - 上限（大きさ・件数・期限）は共通の `.env` の値を読み取り専用で示す。
 */
export function ChatAttachmentSettingsPage({
  api,
  errorMessage,
  messages,
  draftGuardMessages,
}: ChatAttachmentSettingsPageProps) {
  const m = { ...CHAT_ATTACHMENT_SETTINGS_MESSAGES, ...messages };
  const setting = useSettingForm({
    queryKey: CHAT_ATTACHMENT_SETTINGS_QUERY_KEY,
    get: api.get,
    update: (enabled) => api.update({ enabled }),
    toForm: (data) => data.enabled,
    empty: false,
    draftGuardMessages,
  });
  const { data } = setting;

  return (
    <SettingFormPage setting={setting} name="chat-attachments" icon={Paperclip} messages={m} errorMessage={errorMessage}>
      <SettingSwitchField
        label={m.enabledLabel}
        hint={m.enabledHint}
        checked={setting.form}
        onCheckedChange={(enabled) => setting.change(() => enabled)}
        testId="chat-attachments-enabled"
      />
      {data ? (
        <SettingFacts
          title={m.limitsTitle}
          description={m.limitsDescription}
          items={[
            { label: m.maxBytes, value: formatAttachmentSize(data.max_bytes) },
            { label: m.maxFiles, value: formatMessage(m.maxFilesValue, { count: data.max_files }) },
            { label: m.ttl, value: formatMessage(m.ttlValue, { hours: data.ttl_hours }) },
            { label: m.formats, value: m.formatsValue },
          ]}
          testId="chat-attachments-limits"
        />
      ) : null}
    </SettingFormPage>
  );
}
