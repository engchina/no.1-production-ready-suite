import {
  ApiErrorBanner,
  ApiErrorState,
  Banner,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  FormActionBar,
  FormGrid,
  FormSkeleton,
  MessageText,
  ObjectActionBar,
  Switch,
  TextareaField,
  TimedLoadingState,
  apiErrorMessage,
  displayDateTimeFormat,
  toast,
  useConfirm,
} from "@production-ready/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { History, RefreshCw, Save, Trash2 } from "lucide-react";
import { useId, useRef, useState } from "react";

import { formatMessage } from "../auth/messages";
import { useSettingsDraftGuard } from "../guards/useSettingsDraftGuard";
import { discardChangesAction, settingsFormStatus } from "../settings-form/formActions";
import { ANSWER_STYLE_MESSAGES as m } from "./messages";
import { ANSWER_STYLE_QUERY_KEY, type AnswerStyleApi, type AnswerStyleData } from "./types";

const dateTimeFormat = displayDateTimeFormat({
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

/** 保存していない変更。無い項目は保存済みの値を出す。 */
interface Draft {
  enabled?: boolean;
  text?: string;
  /** 「自動に戻す」を押した（保存で確定する）。 */
  auto?: boolean;
}

function stateText(data: AnswerStyleData, enabled: boolean, draft: Draft): string {
  if (!enabled) return m.stateOff;
  if (draft.auto) return m.stateResume;
  if (!data.text) return formatMessage(m.stateEmpty, { count: data.questions_per_update });
  const date = data.updated_at ? dateTimeFormat.format(data.updated_at) : "—";
  return formatMessage(data.edited ? m.stateEdited : m.stateAuto, { date });
}

/** 製品の `ApiError` と同じ形の、版の競合。ほかの 409（機能がオフ・表が無い）は、サーバーの理由をそのまま出す。 */
const CONFLICT = { errorCode: "ANSWER_STYLE_VERSION_CONFLICT" };

function isConflict(error: unknown): boolean {
  return (error as { errorCode?: unknown } | null)?.errorCode === CONFLICT.errorCode;
}

/** アカウントの画面の「回答の書き方」（#7304）。本人だけが、自分のプロファイルを見て・直して・消す。 */
export function AnswerStylePanel({ api }: { api: AnswerStyleApi }) {
  const labelId = useId();
  const hintId = useId();
  const textRef = useRef<HTMLTextAreaElement>(null);
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ANSWER_STYLE_QUERY_KEY, queryFn: ({ signal }) => api.get({ signal }) });
  const [draft, setDraft] = useState<Draft>({});
  const [textError, setTextError] = useState<string>();
  // 編集を始めたときの内容。編集の間に読み直しても、送る版と比べる相手を変えない（相手の変更を上書きしない）。
  // stale は、その間に本文が別の操作で変わったこと（読み込み直すまで、本文と「自動に戻す」を送らない）。
  const [base, setBase] = useState<AnswerStyleData & { stale?: boolean }>();
  const data = base ?? query.data;
  const enabled = draft.enabled ?? data?.enabled ?? false;
  const text = draft.text ?? data?.text ?? "";
  const textDirty = data !== undefined && text.trim() !== data.text;
  const dirty = data !== undefined && (enabled !== data.enabled || textDirty || draft.auto === true);

  function applied(next: AnswerStyleData) {
    queryClient.setQueryData(ANSWER_STYLE_QUERY_KEY, next);
  }

  const save = useMutation({
    mutationFn: async () => {
      let next = data!;
      let stale = base?.stale ?? false;
      if (enabled !== next.enabled) {
        next = await api.setEnabled(enabled);
        applied(next);
        // 本文の保存が失敗しても、スイッチは保存した値と比べる（オフに戻す操作を送り漏らさない）。
        stale ||= next.text !== data!.text;
        setBase({ ...data!, enabled: next.enabled, version: next.version, stale });
      }
      if (stale && (textDirty || draft.auto)) throw CONFLICT;
      if (draft.auto) next = await api.resumeAuto();
      else if (textDirty) next = await api.save({ text: text.trim(), version: next.version });
      return next;
    },
    onSuccess: (next) => {
      applied(next);
      setBase(undefined);
      setDraft({});
      toast.success(m.saved);
    },
  });
  const clear = useMutation({
    mutationFn: () => api.clear(),
    onSuccess: (next) => {
      applied(next);
      setBase(undefined);
      setDraft({});
      toast.success(m.deleted);
    },
  });
  const reload = useMutation({
    mutationFn: () => api.get(),
    onSuccess: (next) => {
      applied(next);
      discard();
      toast.success(m.reloaded);
    },
  });
  const busy = save.isPending || clear.isPending || reload.isPending;
  useSettingsDraftGuard(dirty, busy);

  function resetFailures() {
    save.reset();
    clear.reset();
    reload.reset();
    setTextError(undefined);
  }

  function discard() {
    resetFailures();
    setBase(undefined);
    setDraft({});
  }

  function change(next: Draft) {
    if (busy) return;
    resetFailures();
    setBase((current) => current ?? query.data);
    setDraft((current) => ({ ...current, ...next }));
  }

  async function confirmClear() {
    const accepted = await confirm({
      title: m.deleteTitle,
      description: m.deleteDescription,
      confirmLabel: m.delete,
      tone: "danger",
    });
    if (!accepted) return;
    resetFailures();
    clear.mutate();
  }

  // 裏の更新・別の画面の変更と重なったら、相手の内容を見ないまま上書きさせない。
  async function confirmReload() {
    const accepted = await confirm({
      title: m.reloadTitle,
      description: m.reloadDescription,
      confirmLabel: m.reloadConfirm,
      tone: "danger",
    });
    if (accepted) reload.mutate();
  }

  const locked = !data?.available;
  return (
    <Card data-testid="account-answer-style">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1.5">
          <CardTitle>{m.title}</CardTitle>
          <CardDescription>{m.description}</CardDescription>
        </div>
        {data?.text ? (
          <ObjectActionBar
            actions={[
              {
                id: "delete",
                label: m.delete,
                icon: Trash2,
                tone: "danger",
                disabled: busy,
                onSelect: () => void confirmClear(),
              },
            ]}
            ariaLabel={m.actionsLabel}
            testId="answer-style-object-actions"
          />
        ) : null}
      </CardHeader>
      <CardContent>
        {query.isPending ? (
          <TimedLoadingState label={m.loading} testId="answer-style-loading">
            <FormSkeleton fields={2} />
          </TimedLoadingState>
        ) : !data ? (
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
              if (!dirty || busy) return;
              if (textDirty && !draft.auto && !text.trim()) {
                setTextError(m.validationRequired);
                textRef.current?.focus();
                return;
              }
              resetFailures();
              save.mutate();
            }}
          >
            {clear.isError ? (
              <ApiErrorBanner error={clear.error} fallback={m.retryHint} summary={m.deleteError} testId="answer-style-action-error" />
            ) : locked ? (
              <Banner severity="info"><MessageText text={m.unavailable} /></Banner>
            ) : null}
            <fieldset disabled={busy} aria-busy={busy} className="min-w-0">
              <div data-fieldset-body className="space-y-5">
                <div className="flex items-start justify-between gap-4">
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
                    // 機能がオフの間も、本人はオフにできる。
                    disabled={locked && !enabled}
                    aria-labelledby={labelId}
                    aria-describedby={hintId}
                    onCheckedChange={(value) => change({ enabled: value })}
                    data-testid="answer-style-enabled"
                  />
                </div>
                <FormGrid columns={1}>
                  <TextareaField
                    ref={textRef}
                    id="answer-style-text"
                    label={m.fieldText}
                    value={text}
                    onValueChange={(value) => change({ text: value, auto: undefined })}
                    helper={
                      <>
                        <MessageText text={m.helperText} />
                        {/* 機能がオフのときは、案内の枠が同じことを書いている。 */}
                        {locked ? null : (
                          <span className="mt-1 block" data-testid="answer-style-state">
                            <MessageText text={stateText(data, enabled, draft)} />
                          </span>
                        )}
                      </>
                    }
                    error={textError}
                    disabled={locked || !enabled}
                    rows={5}
                    maxLength={data.max_chars}
                    showCount
                    width="full"
                  />
                </FormGrid>
              </div>
            </fieldset>
            <FormActionBar
              ariaLabel={m.actionsLabel}
              primaryActions={[
                { id: "save", type: "submit", label: m.save, icon: Save, loading: save.isPending, disabled: !dirty },
              ]}
              secondaryActions={[
                discardChangesAction({ dirty, busy, onDiscard: discard }),
                ...(isConflict(save.error)
                  ? [
                      {
                        id: "reload-latest",
                        label: m.reload,
                        icon: RefreshCw,
                        loading: reload.isPending,
                        onClick: confirmReload,
                      },
                    ]
                  : []),
              ]}
              restoreDefaultsAction={{
                id: "auto",
                label: m.resumeAuto,
                icon: History,
                disabled: !data.edited || draft.auto === true || busy,
                onClick: () => change({ text: undefined, auto: true }),
              }}
              status={settingsFormStatus({
                dirty,
                error: reload.isError
                  ? apiErrorMessage(reload.error, m.loadError)
                  : isConflict(save.error)
                    ? m.conflict
                    : save.isError
                      ? apiErrorMessage(save.error, m.saveError)
                      : null,
              })}
            />
          </form>
        )}
      </CardContent>
    </Card>
  );
}
