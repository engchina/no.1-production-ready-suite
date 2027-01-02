import { MessageText } from "@production-ready/ui";
import { Waypoints } from "lucide-react";

import type { DraftGuardMessages } from "../guards/useSettingsDraftGuard";
import { SettingFacts, SettingFormPage, SettingSwitchField } from "../settings-form/SettingFormPage";
import { useSettingForm } from "../settings-form/useSettingForm";
import { TRACE_RECORDING_SETTINGS_MESSAGES, type TraceRecordingSettingsMessages } from "./messages";
import { TRACE_RECORDING_SETTINGS_QUERY_KEY, type TraceRecordingSettingsApi } from "./types";

export interface TraceRecordingSettingsPageProps {
  /** 製品の API 関数（GET / PUT /api/settings/trace-recording）。 */
  api: TraceRecordingSettingsApi;
  /** API エラーから画面に出すメッセージを取り出す（製品の ApiError など）。undefined なら既定の文言。 */
  errorMessage?: (error: unknown) => string | undefined;
  /** 既定の文言の上書き（製品のチャットの説明など）。 */
  messages?: Partial<TraceRecordingSettingsMessages>;
  /** 離脱確認ダイアログの文言の上書き。 */
  draftGuardMessages?: Partial<DraftGuardMessages>;
}

/** 3製品共通の軌跡の本文記録。既存の運用設定と同じ保存・離脱確認を使う。 */
export function TraceRecordingSettingsPage({
  api,
  errorMessage,
  messages,
  draftGuardMessages,
}: TraceRecordingSettingsPageProps) {
  const m = { ...TRACE_RECORDING_SETTINGS_MESSAGES, ...messages };
  const setting = useSettingForm({
    queryKey: TRACE_RECORDING_SETTINGS_QUERY_KEY,
    get: api.get,
    update: (enabled) => api.update({ enabled }),
    toForm: (data) => data.enabled,
    empty: false,
    draftGuardMessages,
  });

  return (
    <SettingFormPage setting={setting} name="trace-recording" icon={Waypoints} messages={m} errorMessage={errorMessage}>
      <SettingSwitchField
        label={m.enabledLabel}
        hint={m.enabledHint}
        checked={setting.form}
        onCheckedChange={(enabled) => setting.change(() => enabled)}
        testId="trace-recording-enabled"
      />
      <SettingFacts
        title={m.scopeTitle}
        items={[
          { label: m.bodyLabel, value: m.bodyValue },
          { label: m.metadataLabel, value: m.metadataValue },
        ]}
        testId="trace-recording-scope"
      />
      <p className="text-xs leading-relaxed text-fg-muted">
        <MessageText text={m.historyHint} />
      </p>
    </SettingFormPage>
  );
}
