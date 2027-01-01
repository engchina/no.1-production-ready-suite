import {
  MessageText,
  Banner,
  ButtonLink,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ErrorState,
  Fieldset,
  FormActionBar,
  FormSkeleton,
  FormStatus,
  PageBody,
  SaveErrorBanner,
  TimedLoadingState,
  toast,
  useEditableForm,
} from "@production-ready/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCcw, Save, ShieldCheck } from "lucide-react";
import { Link } from "react-router-dom";

import { useSettingsDraftGuard, type DraftGuardMessages } from "../guards/useSettingsDraftGuard";
import { SYSTEM_SETTINGS_PATHS } from "../paths";
import { GUARDRAIL_SETTINGS_MESSAGES, type GuardrailSettingsMessages } from "./messages";
import { GUARDRAIL_SETTINGS_QUERY_KEY, type GuardrailSettingsApi, type GuardrailSettingsData, type GuardrailSettingsUpdate } from "./types";

const OFFICIAL_DOCS_URL = "https://docs.oracle.com/en-us/iaas/Content/generative-ai/guardrails.htm";

const selectionOf = (data?: GuardrailSettingsData): GuardrailSettingsUpdate => ({
  input_enabled: data?.input_enabled ?? false,
  output_enabled: data?.output_enabled ?? false,
});

export interface GuardrailSettingsPageProps {
  /** 製品の API 関数（GET / PATCH /api/settings/guardrail）。 */
  api: GuardrailSettingsApi;
  /** API エラーから画面に出すメッセージを取り出す（製品の ApiError など）。undefined なら既定の文言。 */
  errorMessage?: (error: unknown) => string | undefined;
  /** 既定の文言の上書き。 */
  messages?: Partial<GuardrailSettingsMessages>;
  /** 離脱確認ダイアログの文言の上書き。 */
  draftGuardMessages?: Partial<DraftGuardMessages>;
}

/** 3製品共通の安全チェック（OCI Guardrails）の入力・出力の検査の有効・無効（#5061）。 */
export function GuardrailSettingsPage({ api, errorMessage, messages, draftGuardMessages }: GuardrailSettingsPageProps) {
  const m = { ...GUARDRAIL_SETTINGS_MESSAGES, ...messages };
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: GUARDRAIL_SETTINGS_QUERY_KEY, queryFn: ({ signal }) => api.get({ signal }) });
  const settings = query.data;
  const edit = useEditableForm({ saved: selectionOf(settings), version: settings ? settings.etag : "" });
  const { form: selection, setForm: setSelection, dirty } = edit;
  const save = useMutation({
    mutationFn: (payload: GuardrailSettingsUpdate) => api.update(edit.version, payload),
    onSuccess: (data) => queryClient.setQueryData(GUARDRAIL_SETTINGS_QUERY_KEY, data),
  });
  useSettingsDraftGuard(dirty, save.isPending, draftGuardMessages);

  if (query.isPending) {
    return (
      <PageBody>
        <TimedLoadingState label={m.loading} operationKey="settings-guardrail-load" placement="page" testId="settings-guardrail-loading">
          <FormSkeleton />
        </TimedLoadingState>
      </PageBody>
    );
  }
  if (query.isError || !settings) {
    return (
      <PageBody>
        <ErrorState message={errorMessage?.(query.error) ?? m.loadError} onRetry={() => void query.refetch()} retryLabel={m.retry} />
      </PageBody>
    );
  }
  const warning = (selection.input_enabled || selection.output_enabled) && !settings.oci_configured
    ? settings.oci_warning_code === "oci_guardrails_compartment_missing" ? m.compartmentMissing : m.credentialsInvalid
    : null;
  const saveError = (save.error && errorMessage?.(save.error)) || m.saveError;
  const reloadLatest = edit.reloadOnConflict(save.error, async () => {
    const latest = await api.get();
    queryClient.setQueryData(GUARDRAIL_SETTINGS_QUERY_KEY, latest);
    save.reset();
    return { saved: selectionOf(latest), version: latest.etag };
  });
  const sides = [
    { key: "input_enabled", label: m.input, description: m.inputDescription, id: "guardrail-input-description" },
    { key: "output_enabled", label: m.output, description: m.outputDescription, id: "guardrail-output-description" },
  ] as const;

  return (
    <PageBody>
      <Card>
        <CardHeader>
          <div className="flex items-start gap-action">
            <div data-surface-tint="info" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-info-subtle text-info-fg">
              <ShieldCheck size={20} aria-hidden />
            </div>
            <div className="min-w-0 space-y-text">
              <CardTitle>{m.ociLabel}</CardTitle>
              <CardDescription>{m.ociDescription}</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <Fieldset legend={m.selection}>
            <div className="space-y-block">
              {sides.map((side) => (
                <div key={side.key} className="space-y-text">
                  <label className="flex cursor-pointer items-center gap-action rounded-md border border-border px-frame py-frame text-sm text-fg">
                    <input type="checkbox" aria-label={side.label} aria-describedby={side.id}
                      className="accent-accent-emphasis focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                      checked={selection[side.key]} disabled={save.isPending}
                      onChange={(event) => { save.reset(); setSelection({ ...selection, [side.key]: event.target.checked }); }} />
                    {side.label}
                  </label>
                  <p id={side.id} className="text-sm text-fg-muted"><MessageText text={side.description} /></p>
                </div>
              ))}
            </div>
          </Fieldset>
          <p className="text-sm leading-relaxed text-fg-muted">{m.resultHandling}</p>
          <p>
            <a href={OFFICIAL_DOCS_URL} target="_blank" rel="noopener noreferrer" className="text-sm text-accent-fg underline underline-offset-2">
              {m.officialDocs}
            </a>
          </p>
          {/* 設定の範囲と効く時期は常設の補足（messaging.md §3.8）。案内の枠はカードに 1 つで、OCI の不足だけを出す
              （§3.4.3。#5183）。未保存の変更は確定の行の FormStatus（起点の状態。枠ではない）。 */}
          <p className="text-sm leading-relaxed text-fg-muted"><MessageText text={m.overview} /></p>
          {warning ? (
            <Banner
              severity="warning"
              action={<ButtonLink to={SYSTEM_SETTINGS_PATHS.oci} linkComponent={Link} variant="secondary" size="sm">{m.ociSettingsLink}</ButtonLink>}
            >
              {warning}
            </Banner>
          ) : null}
          <SaveErrorBanner message={reloadLatest ? saveError : null} attemptKey={save.submittedAt} onReloadLatest={reloadLatest} testId="guardrail-save-error" />
          <FormActionBar
            ariaLabel={m.actionsLabel}
            primaryActions={[{
              id: "save", label: m.save, icon: Save, loading: save.isPending, disabled: !dirty,
              onClick: () => save.mutate(selection, {
                onSuccess: (data) => {
                  edit.markSaved(selectionOf(data), data.etag, selection);
                  toast.success(m.saved);
                },
              }),
            }]}
            secondaryActions={[{
              id: "reset", label: m.reset, icon: RotateCcw, disabled: !dirty || save.isPending,
              onClick: () => { save.reset(); edit.discard(); },
            }]}
            status={save.isError && !reloadLatest ? <FormStatus tone="danger" message={saveError} />
              : dirty ? <FormStatus tone="warning" message={m.unsaved} /> : null}
          />
        </CardContent>
      </Card>
    </PageBody>
  );
}
