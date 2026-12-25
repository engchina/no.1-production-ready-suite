import {
  MessageText,
  Banner, ButtonLink, Card, CardContent, CardHeader, CardTitle, FormActionBar, FormGrid, FormSkeleton, FormStatus, PageBody,
  SaveErrorBanner, SelectField, TextField, TimedLoadingState, toast,
} from "@production-ready/ui";
import { REASONING_EFFORT_OPTIONS, type EnterpriseAiReasoningEffort } from "@production-ready/system-settings";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BrainCog, FileKey, RotateCcw, Save, Workflow } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "@/components/security/AuthProvider";
import { ApiErrorState } from "@/components/StateViews";
import { ApiError, request } from "@/lib/api";
import { t } from "@/lib/i18n";
import { useLeaveGuard } from "@/lib/leave-guard";
import { APP_ROUTES } from "@/lib/routes";
import { canOpenRoute } from "@/lib/route-permissions";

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

/** 実行できないときだけ出す案内。直す画面への導線は、その画面を開ける利用者にだけ出す（messaging.md §3.4.1）。 */
function BlockedNotice({ data }: { data: Status }) {
  const { hasPermission } = useAuth();
  if (data.can_start) return null;
  const credential = data.reasons.includes("MISSING_CREDENTIAL");
  const model = data.reasons.includes("MISSING_MODEL");
  const embedding = model && !data.embedding_model;
  const canCredential = canOpenRoute(APP_ROUTES.settingsGraphCredential, hasPermission);
  const canModel = canOpenRoute(APP_ROUTES.settingsModel, hasPermission);
  const causes = [
    data.reasons.includes("DATABASE_UNAVAILABLE") && t("settings.graph.database"),
    data.reasons.includes("MISSING_PROPERTY_GRAPH_PRIVILEGE") && t("settings.graph.privilege"),
    credential && t(canCredential ? "settings.graph.credential" : "settings.graph.credentialAsk"),
    model && !data.policy.generation_model && t("settings.graph.modelMissing"),
    embedding && t(canModel ? "settings.graph.embeddingMissing" : "settings.graph.embeddingAsk"),
  ].filter((cause): cause is string => !!cause);
  return <Banner severity="warning" title={t("settings.graph.blocked")} action={(credential && canCredential) || (embedding && canModel) ? <>
    {credential && canCredential && <ButtonLink linkComponent={Link} variant="secondary" size="sm" icon={FileKey}
      to={APP_ROUTES.settingsGraphCredential}>{t("settings.graph.openCredential")}</ButtonLink>}
    {embedding && canModel && <ButtonLink linkComponent={Link} variant="secondary" size="sm" icon={BrainCog}
      to={APP_ROUTES.settingsModel}>{t("settings.graph.openModel")}</ButtonLink>}
  </> : undefined}>
    {causes.length ? causes.map((cause) => <p key={cause}><MessageText text={cause} /></p>) : <p>{t("settings.graph.other")}</p>}
  </Banner>;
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
      toast.success(t("settings.graph.saved"));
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
    <BlockedNotice data={data} />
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
        <p className="text-sm text-fg-muted [overflow-wrap:anywhere]"><MessageText text={t("settings.graph.embedding", {
          model: data.embedding_model || t("settings.graph.unset"), region: data.embedding_region,
        })} /></p>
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
      status={draft ? <FormStatus tone="warning" message={t("settings.graph.dirty")} /> : null} />
  </div>;
}
