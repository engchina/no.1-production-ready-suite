import {
  ApiErrorState,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  FormActionBar,
  FormSkeleton,
  MessageText,
  Switch,
  TimedLoadingState,
  apiErrorMessage,
  toast,
} from "@production-ready/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Save, UserPen } from "lucide-react";
import { useId, useState } from "react";

import { useSettingsDraftGuard, type DraftGuardMessages } from "../guards/useSettingsDraftGuard";
import { discardChangesAction, settingsFormStatus } from "../settings-form/formActions";
import { ANSWER_STYLE_SETTINGS_MESSAGES as m } from "./messages";
import { ANSWER_STYLE_SETTINGS_QUERY_KEY, type AnswerStyleSettingsApi } from "./types";

/**
 * 「回答の書き方」（モデル設定の最後のカード。#7304）: 利用者に合わせた書き方の機能を使うか。system_admin の画面だけに
 * 出し、使う製品（RAG）だけが出す。
 */
export function AnswerStyleSettingsCard({
  api,
  draftGuardMessages,
}: {
  api: AnswerStyleSettingsApi;
  draftGuardMessages?: Partial<DraftGuardMessages>;
}) {
  const labelId = useId();
  const hintId = useId();
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ANSWER_STYLE_SETTINGS_QUERY_KEY, queryFn: ({ signal }) => api.get({ signal }) });
  // 保存していない切り替え（無ければ保存済みの値を出す）。
  const [draft, setDraft] = useState<boolean | null>(null);
  const saved = query.data?.enabled ?? false;
  const enabled = draft ?? saved;
  const dirty = enabled !== saved;
  const save = useMutation({
    mutationFn: (value: boolean) => api.update({ enabled: value }),
    onSuccess: (data) => {
      queryClient.setQueryData(ANSWER_STYLE_SETTINGS_QUERY_KEY, data);
      setDraft(null);
      toast.success(m.saved);
    },
  });
  useSettingsDraftGuard(dirty, save.isPending, draftGuardMessages);

  return (
    <Card data-testid="settings-answer-style">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <UserPen size={16} className="text-accent-fg" aria-hidden />
          {m.title}
        </CardTitle>
        <CardDescription>{m.description}</CardDescription>
      </CardHeader>
      <CardContent>
        {query.isPending ? (
          <TimedLoadingState label={m.loading} testId="settings-answer-style-loading">
            <FormSkeleton fields={1} />
          </TimedLoadingState>
        ) : !query.data ? (
          <ApiErrorState
            error={query.error}
            fallback={m.loadError}
            retryLabel={m.retry}
            onRetry={() => void query.refetch()}
          />
        ) : (
          <form
            className="space-y-5"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (dirty && !save.isPending) save.mutate(enabled);
            }}
          >
            <fieldset disabled={save.isPending} aria-busy={save.isPending} className="min-w-0">
              <div data-fieldset-body className="flex items-start justify-between gap-4">
                <div className="min-w-0 space-y-1">
                  <p id={labelId} className="text-sm font-medium text-fg">
                    {m.enabledLabel}
                  </p>
                  <p id={hintId} className="text-xs leading-relaxed text-fg-muted">
                    <MessageText text={m.enabledHint} />
                  </p>
                </div>
                <Switch
                  checked={enabled}
                  aria-labelledby={labelId}
                  aria-describedby={hintId}
                  onCheckedChange={(value) => {
                    save.reset();
                    setDraft(value);
                  }}
                  data-testid="settings-answer-style-enabled"
                />
              </div>
            </fieldset>
            <FormActionBar
              ariaLabel={m.title}
              primaryActions={[
                {
                  id: "save",
                  type: "submit",
                  label: m.save,
                  ariaLabel: `${m.title}: ${m.save}`,
                  icon: Save,
                  loading: save.isPending,
                  disabled: !dirty,
                },
              ]}
              secondaryActions={[
                discardChangesAction({
                  dirty,
                  busy: save.isPending,
                  ariaContext: m.title,
                  onDiscard: () => {
                    save.reset();
                    setDraft(null);
                  },
                }),
              ]}
              status={settingsFormStatus({
                dirty,
                error: save.isError ? apiErrorMessage(save.error, m.saveError) : null,
              })}
            />
          </form>
        )}
      </CardContent>
    </Card>
  );
}
