import {
  Banner, Disclosure, FormActionBar, FormGrid, FormSkeleton, FormStatus, PageBody,
  SaveErrorBanner, SelectField, Switch, TextField, TimedLoadingState,
} from "@production-ready/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Network, RotateCcw, Save } from "lucide-react";
import { useState } from "react";
import { ApiErrorState } from "@/components/StateViews";
import { ApiError, request } from "@/lib/api";
import { t, type I18nKey } from "@/lib/i18n";
import { useLeaveGuard } from "@/lib/leave-guard";

export const graphPolicyKey = ["graph-policy"] as const;
const path = "/api/settings/graph-policy";
const limits = {
  max_concurrent: [1, 64], max_daily_runs: [1, 1_000_000], timeout_seconds: [60, 86400],
  max_documents: [1, 1_000_000], max_characters: [1, 1_000_000_000], max_daily_characters: [1, 1_000_000_000_000],
} as const;
const fields = Object.keys(limits) as (keyof typeof limits)[];
type Policy = Record<keyof typeof limits, number> & {
  generation_model: string; generation_region: string; allow_unknown_cost: boolean; hard_cost_limit_usd: number | null;
};
type Status = {
  policy: Policy; revision: number; generation_regions: string[]; embedding_model: string; embedding_region: string;
  credential_configured: boolean; database_ready: boolean; can_start: boolean; reasons: string[];
};
type Draft = Omit<Policy, keyof typeof limits | "hard_cost_limit_usd"> & Record<keyof typeof limits | "hard_cost_limit_usd", string>;
function asDraft(policy: Policy): Draft {
  return {
    ...policy, hard_cost_limit_usd: String(policy.hard_cost_limit_usd ?? ""),
    max_concurrent: String(policy.max_concurrent), max_daily_runs: String(policy.max_daily_runs),
    max_documents: String(policy.max_documents), max_characters: String(policy.max_characters),
    max_daily_characters: String(policy.max_daily_characters), timeout_seconds: String(policy.timeout_seconds),
  };
}
const reasons: Record<string, I18nKey> = {
  MISSING_CREDENTIAL: "settings.graph.credential", MISSING_MODEL: "settings.graph.modelMissing",
  DATABASE_UNAVAILABLE: "settings.graph.database", UNKNOWN_COST: "settings.graph.unknown",
  HARD_COST_LIMIT: "settings.graph.limit",
};
function message(field: keyof typeof limits, value: string) {
  const [min, max] = limits[field];
  return /^\d+$/.test(value) && Number(value) >= min && Number(value) <= max
    ? undefined : t("settings.graph.range", { min, max });
}

export function GraphPolicy() {
  const [visited, setVisited] = useState(false);
  return <PageBody wide className="pt-0">
    <Disclosure icon={Network} summary={t("settings.graph.title")} description={t("settings.graph.scope")}
      data-testid="graph-policy" onOpenChange={(open) => { if (open) setVisited(true); }}>
      {visited && <PolicyForm />}
    </Disclosure>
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
    <FormSkeleton fields={8} />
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
  const amount = value.hard_cost_limit_usd.trim();
  const invalidCost = amount !== "" && (!/^(?:\d+\.?\d*|\.\d+)$/.test(amount) || Number(amount) > 1_000_000_000);
  const invalid = invalidCost || fields.some((name) => !!message(name, value[name]));
  function commit() {
    if (!draft || conflict || invalid || save.isPending) return;
    save.mutate({ revision: draft.revision, policy: {
      ...value, generation_model: value.generation_model.trim(), hard_cost_limit_usd: amount === "" ? null : Number(amount),
      max_concurrent: Number(value.max_concurrent), max_daily_runs: Number(value.max_daily_runs),
      max_documents: Number(value.max_documents), max_characters: Number(value.max_characters),
      max_daily_characters: Number(value.max_daily_characters), timeout_seconds: Number(value.timeout_seconds),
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
            onValueChange={(generation_region) => change({ ...value, generation_region })} />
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
        <h3 className="border-t border-border pt-4 text-sm font-semibold">{t("settings.graph.cost")}</h3>
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={value.allow_unknown_cost} disabled={save.isPending}
            onCheckedChange={(allow_unknown_cost) => change({ ...value, allow_unknown_cost })} />
          {t("settings.graph.allow")}
        </label>
        <p className="text-sm text-fg-muted">{t("settings.graph.consent")}</p>
        <TextField id="graph-cost" width="sm" label={t("settings.graph.usd")} inputMode="decimal"
          value={value.hard_cost_limit_usd} error={invalidCost ? t("settings.graph.money") : undefined}
          onValueChange={(hard_cost_limit_usd) => change({ ...value, hard_cost_limit_usd })} />
        <p className="text-sm text-fg-muted">{t("settings.graph.costHint")}</p>
        {amount && !invalidCost && draft && <Banner severity="warning" title={t("settings.graph.limit")} />}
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
