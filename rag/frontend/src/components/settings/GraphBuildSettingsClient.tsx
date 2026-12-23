import {
  Banner, Card, CardContent, CardHeader, CardTitle, FormActionBar, FormGrid, FormSkeleton, FormStatus, PageBody,
  SaveErrorBanner, SelectField, TextField, TimedLoadingState,
} from "@production-ready/ui";
import { REASONING_EFFORT_OPTIONS, type EnterpriseAiReasoningEffort } from "@production-ready/system-settings";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCcw, Save, Workflow } from "lucide-react";
import { useState } from "react";
import { ApiErrorState } from "@/components/StateViews";
import { ApiError, request } from "@/lib/api";
import { t, type I18nKey } from "@/lib/i18n";
import { useLeaveGuard } from "@/lib/leave-guard";

export const graphPolicyKey = ["graph-policy"] as const;
const path = "/api/settings/graph-policy";
const limits = {
  max_concurrent: [1, 64], timeout_seconds: [60, 86400], max_documents: [1, 1_000_000],
} as const;
const fields = Object.keys(limits) as (keyof typeof limits)[];
type Policy = Record<keyof typeof limits, number> & {
  generation_model: string; generation_region: string; reasoning_effort: EnterpriseAiReasoningEffort;
};
type Status = {
  policy: Policy; revision: number; generation_regions: string[]; embedding_model: string; embedding_region: string;
  credential_configured: boolean; database_ready: boolean; can_start: boolean; reasons: string[];
};
type Draft = Omit<Policy, keyof typeof limits> & Record<keyof typeof limits, string>;
function asDraft(policy: Policy): Draft {
  return {
    ...policy,
    max_concurrent: String(policy.max_concurrent), timeout_seconds: String(policy.timeout_seconds),
    max_documents: String(policy.max_documents),
  };
}
const reasons: Record<string, I18nKey> = {
  MISSING_CREDENTIAL: "settings.graph.credential", MISSING_MODEL: "settings.graph.modelMissing",
  DATABASE_UNAVAILABLE: "settings.graph.database",
};
function message(field: keyof typeof limits, value: string) {
  const [min, max] = limits[field];
  return /^\d+$/.test(value) && Number(value) >= min && Number(value) <= max
    ? undefined : t("settings.graph.range", { min, max });
}

/** Graph の構築の共通設定（抽出モデルと処理の上限）。ナレッジベースごとの構築の設定は持たない（#7045）。 */
export function GraphBuildSettingsClient() {
  return <PageBody wide>
    <Card data-testid="graph-policy">
      <CardHeader>
        <div className="flex items-center gap-3">
          <div data-surface-tint="info" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-info-subtle text-info-fg">
            <Workflow size={20} aria-hidden />
          </div>
          <CardTitle>{t("settings.graph.title")}</CardTitle>
        </div>
      </CardHeader>
      <CardContent><PolicyForm /></CardContent>
    </Card>
  </PageBody>;
}

function PolicyForm() {
  const cache = useQueryClient();
  const query = useQuery({
    queryKey: graphPolicyKey, retry: false,
    queryFn: ({ signal }) => request<Status>(path, { signal }),
  });
  const [draft, setDraft] = useState<{ revision: number; fields: Draft } | null>(null);
  const save = useMutation({
    retry: false,
    mutationFn: (body: { revision: number; policy: Policy }) => request<Status>(path, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }),
    onSuccess: async (result) => {
      await cache.cancelQueries({ queryKey: graphPolicyKey });
      cache.setQueryData(graphPolicyKey, result);
      setDraft(null);
    },
  });
  const error = query.error ?? save.error;
  const denied = error instanceof ApiError && [401, 403, 404].includes(error.status);
  useLeaveGuard(!!draft && !denied, save.isPending);
  function reload() {
    setDraft(null);
    save.reset();
    void query.refetch();
  }
  const data = query.data;
  if (query.isPending) return <TimedLoadingState operationKey="graph-policy" label={t("settings.graph.loading")}>
    <FormSkeleton fields={6} />
  </TimedLoadingState>;
  if (query.isError || !data || denied) return <ApiErrorState error={error} fallback={t("settings.graph.failure")}
    onRetry={reload} retrying={query.isFetching} />;
  const current = asDraft(data.policy);
  const value = draft?.fields ?? current;
  const conflict = (save.error instanceof ApiError && save.error.status === 409) || (!!draft && draft.revision !== data.revision);
  function change(next: Draft) {
    setDraft(JSON.stringify(next) === JSON.stringify(current) ? null : { revision: draft?.revision ?? data!.revision, fields: next });
    if (!conflict) save.reset();
  }
  const invalid = fields.some((name) => !!message(name, value[name]));
  function commit() {
    if (!draft || conflict || invalid || save.isPending) return;
    save.mutate({ revision: draft.revision, policy: {
      ...value, generation_model: value.generation_model.trim(),
      max_concurrent: Number(value.max_concurrent), timeout_seconds: Number(value.timeout_seconds),
      max_documents: Number(value.max_documents),
    } });
  }
  return <div className="min-w-0 space-y-4">
    <Banner severity={data.can_start ? "success" : "warning"} title={t(data.can_start ? "settings.graph.ready" : "settings.graph.blocked")}>
      {data.reasons.map((reason) => <p key={reason}>{t(Object.hasOwn(reasons, reason) ? reasons[reason] : "settings.graph.other")}</p>)}
    </Banner>
    <fieldset disabled={save.isPending} className="min-w-0">
      <div data-fieldset-body className="space-y-4">
        <FormGrid>
          <TextField id="graph-model" width="md" label={t("settings.graph.model")} maxLength={512}
            value={value.generation_model} onValueChange={(generation_model) => change({ ...value, generation_model })} />
          <SelectField id="graph-region" width="md" label={t("settings.graph.region")} value={value.generation_region}
            options={data.generation_regions.map((region) => ({ label: region, value: region }))}
            // 選べなくなった保存済みの値は選び直しを案内する。ほかの項目の保存は止めない（#7041）。
            error={data.generation_regions.includes(value.generation_region) ? undefined
              : t("settings.graph.regionReselect", { region: value.generation_region })}
            onValueChange={(generation_region) => change({ ...value, generation_region })} />
          <SelectField id="graph-reasoning-effort" width="sm" label={t("settings.graph.reasoningEffort")} value={value.reasoning_effort}
            options={REASONING_EFFORT_OPTIONS} helper={t("settings.graph.reasoningEffortHelp")}
            onValueChange={(reasoning_effort) => change({ ...value, reasoning_effort })} />
        </FormGrid>
        <p className="text-sm text-fg-muted [overflow-wrap:anywhere]">{t("settings.graph.embedding", {
          model: data.embedding_model || t("settings.graph.unset"), region: data.embedding_region,
        })}</p>
        <h3 className="border-t border-border pt-4 text-sm font-semibold">{t("settings.graph.limits")}</h3>
        <FormGrid>
          {fields.map((name) => <TextField key={name} id={`graph-${name}`} width="sm" label={t(`settings.graph.${name}`)}
            required inputMode="numeric" value={value[name]} error={message(name, value[name])}
            onValueChange={(next) => change({ ...value, [name]: next })} />)}
        </FormGrid>
      </div>
    </fieldset>
    <SaveErrorBanner message={conflict ? t("settings.graph.conflict") : save.isError ? t("settings.graph.failed") : null}
      attemptKey={save.submittedAt} />
    <FormActionBar ariaLabel={t("settings.graph.title")}
      primaryActions={[{ id: "save", icon: Save, label: t("settings.graph.save"), loading: save.isPending,
        disabled: !draft || invalid || conflict, onClick: commit }]}
      secondaryActions={[{ id: "discard", icon: RotateCcw,
        label: t(conflict ? "settings.graph.reload" : "editor.actions.discard"),
        disabled: (!draft && !conflict) || save.isPending, onClick: reload }]}
      status={draft ? <FormStatus tone="warning" message={t("settings.graph.dirty")} />
        : save.isSuccess ? <FormStatus tone="success" message={t("settings.graph.saved")} /> : null} />
  </div>;
}
