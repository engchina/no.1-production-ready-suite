import {
  MessageText,
  Banner,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ErrorState,
  FormActionBar,
  FormSkeleton,
  PageBody,
  RoadmapBadge,
  Switch,
  TimedLoadingState,
  formatAttachmentSize,
  toast,
} from "@production-ready/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Paperclip, RefreshCw, Save } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { formatMessage } from "../auth/messages";
import { useSettingsDraftGuard, type DraftGuardMessages } from "../guards/useSettingsDraftGuard";
import { discardChangesAction, settingsFormStatus } from "../settings-form/formActions";
import { CHAT_ATTACHMENT_SETTINGS_MESSAGES, type ChatAttachmentSettingsMessages } from "./messages";
import { CHAT_ATTACHMENT_SETTINGS_QUERY_KEY, type ChatAttachmentSettingsApi } from "./types";

// 準備中（ロードマップ。#5103）。切り替えを OFF のまま操作させず、保存の操作を出さない。
// 添付の内容が入力の安全チェックを通るように作り直したら（#5101）false にする。
const CHAT_ATTACHMENTS_ROADMAP = true;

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
 *   準備中（`CHAT_ATTACHMENTS_ROADMAP`）の間は OFF のまま操作させない。
 * - 上限（大きさ・件数・期限）は共通の `.env` の値を読み取り専用で示す。
 */
export function ChatAttachmentSettingsPage({
  api,
  errorMessage,
  messages,
  draftGuardMessages,
}: ChatAttachmentSettingsPageProps) {
  const m = { ...CHAT_ATTACHMENT_SETTINGS_MESSAGES, ...messages };
  const enabledLabelId = useId();
  const enabledHintId = useId();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: CHAT_ATTACHMENT_SETTINGS_QUERY_KEY,
    queryFn: ({ signal }) => api.get({ signal }),
  });
  const baseline = useRef(false);
  const save = useMutation({
    mutationFn: (enabled: boolean) => api.update({ enabled }),
    onSuccess: (data) => {
      // 基準は描き直しを起こす更新（setQueryData）より先に変える。値が同じ setEnabled は描き直さないので、
      // 後で変えると保存の後も「変更あり」のまま残る（#6313）。
      baseline.current = data.enabled;
      queryClient.setQueryData(CHAT_ATTACHMENT_SETTINGS_QUERY_KEY, data);
    },
  });
  const [enabled, setEnabled] = useState(false);
  const dirty = enabled !== baseline.current;
  useSettingsDraftGuard(dirty, save.isPending, draftGuardMessages);

  useEffect(() => {
    if (!query.data) return;
    const previous = baseline.current;
    baseline.current = query.data.enabled;
    // 背景の再取得では、利用者が切り替えていないときだけ更新する。
    setEnabled((current) => (current === previous ? query.data.enabled : current));
  }, [query.data]);

  if (query.isPending) {
    return (
      <PageBody wide>
        <TimedLoadingState
          label={m.loading}
          operationKey="chat-attachment-settings"
          testId="settings-chat-attachments-loading"
        >
          <FormSkeleton fields={2} />
        </TimedLoadingState>
      </PageBody>
    );
  }

  if (query.isError && !query.data) {
    return (
      <PageBody wide>
        <ErrorState
          message={errorMessage?.(query.error) ?? m.loadError}
          onRetry={() => void query.refetch()}
          retryLabel={m.retry}
        />
      </PageBody>
    );
  }

  const data = query.data;
  const saveError = (save.error && errorMessage?.(save.error)) || m.saveError;
  const limits = [
    { label: m.maxBytes, value: formatAttachmentSize(data.max_bytes) },
    { label: m.maxFiles, value: formatMessage(m.maxFilesValue, { count: data.max_files }) },
    { label: m.ttl, value: formatMessage(m.ttlValue, { hours: data.ttl_hours }) },
    { label: m.formats, value: m.formatsValue },
  ];

  return (
    <PageBody wide>
      {query.isError ? (
        <Banner
          severity="warning"
          className="mb-5"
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
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (save.isPending) return;
          save.mutate(enabled, {
            onSuccess: (saved) => {
              setEnabled(saved.enabled);
              toast.success(m.saved);
            },
          });
        }}
      >
        <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Paperclip size={16} className="text-accent-fg" aria-hidden />
                {m.settingsTitle}
                {CHAT_ATTACHMENTS_ROADMAP ? <RoadmapBadge /> : null}
              </CardTitle>
              <CardDescription>{m.settingsDescription}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              {/* 保存中は入力欄だけを fieldset で無効にし、操作の行は外に置く（押した保存がネイティブの disabled になると
                  フォーカスが body へ外れる。buttons.md §8・#6313）。 */}
              <fieldset disabled={save.isPending} aria-busy={save.isPending} className="min-w-0">
                <div data-fieldset-body className="space-y-5">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0 space-y-1">
                  <p id={enabledLabelId} className="text-sm font-medium text-fg">
                    {m.enabledLabel}
                  </p>
                  <p id={enabledHintId} className="text-xs leading-relaxed text-fg-muted">
                    <MessageText text={CHAT_ATTACHMENTS_ROADMAP ? m.roadmapHint : m.enabledHint} />
                  </p>
                </div>
                <Switch
                  checked={CHAT_ATTACHMENTS_ROADMAP ? false : enabled}
                  disabled={CHAT_ATTACHMENTS_ROADMAP}
                  aria-labelledby={enabledLabelId}
                  aria-describedby={enabledHintId}
                  onCheckedChange={(value) => {
                    if (save.isPending) return;
                    setEnabled(value);
                    save.reset();
                  }}
                  data-testid="chat-attachments-enabled"
                />
              </div>
              <section className="space-y-2" aria-labelledby="chat-attachments-limits-title">
                <div className="space-y-1">
                  <h3 id="chat-attachments-limits-title" className="text-sm font-semibold text-fg">
                    {m.limitsTitle}
                  </h3>
                  <p className="text-xs text-fg-muted">{m.limitsDescription}</p>
                </div>
                <dl className="grid grid-cols-[minmax(0,1fr)] gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_minmax(0,1fr)] [&_dd]:min-w-0 [&_dd]:[overflow-wrap:anywhere]" data-testid="chat-attachments-limits">
                  {limits.map((item) => (
                    <div key={item.label} className="contents">
                      <dt className="text-fg-muted">{item.label}</dt>
                      <dd className="text-fg">{item.value}</dd>
                    </div>
                  ))}
                </dl>
              </section>
                </div>
              </fieldset>
              {CHAT_ATTACHMENTS_ROADMAP ? null : (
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
                        setEnabled(baseline.current);
                      },
                    }),
                  ]}
                  status={settingsFormStatus({ dirty, error: save.isError ? saveError : null })}
                />
              )}
            </CardContent>
        </Card>
      </form>
    </PageBody>
  );
}
