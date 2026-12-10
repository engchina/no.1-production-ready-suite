import { useId, useState } from "react";
import { RefreshCw } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { SelectField, ApiErrorBanner, ProcessingIndicator, Button } from "@production-ready/ui";
import { useAuth } from "@/features/security/AuthProvider";
import { apiGet, apiPut } from "@/lib/api";
import { t } from "@/lib/i18n";
import { formatDbObjectPart } from "../dbObjectIdentity";

type Policy = "include" | "exclude" | null;
interface SamplingOptions {
  owner: string;
  object_name: string;
  columns: Record<string, Policy>;
}

export function OntologySamplingSettings({ profileId, objects }: { profileId: string; objects: string[] }) {
  const id = useId();
  const [target, setTarget] = useState("");
  const [column, setColumn] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { hasPermission } = useAuth();
  const canSave = ["menu.comment_management", "menu.annotation_management", "menu.domain_management"].some((permission) => hasPermission(permission));
  const options = useQuery({
    queryKey: ["ontology-sampling-options", profileId, target],
    enabled: Boolean(target) && objects.includes(target),
    queryFn: ({ signal }) => apiGet<SamplingOptions>(`/api/nl2sql/profiles/${encodeURIComponent(profileId)}/sampling-options?${new URLSearchParams({ object_name: target })}`, { signal }),
  });
  const data = target && objects.includes(target) ? options.data : undefined;
  const policy = data?.columns[column] ?? "default";
  if (!objects.length) return null;
  async function save(value: string) {
    if (!data || !column || saving || !canSave) return;
    setSaving(true);
    setError(null);
    try {
      await apiPut("/api/nl2sql/metadata-inputs/sampling-rules", {
        owner: formatDbObjectPart(data.owner),
        object_name: formatDbObjectPart(data.object_name),
        column_name: column,
        sampling: value === "default" ? null : value,
      });
      await options.refetch();
    } catch (cause) {
      setError(cause);
    } finally {
      setSaving(false);
    }
  }
  const placeholder = { value: "", label: t("profiles.ontologyBuild.samplingSelect") };
  return (
    <div className="grid min-w-0 gap-2">
      <SelectField id={id + "-table"} label={t("profiles.ontologyBuild.samplingTable")} width="full"
        value={target} disabled={saving} options={[placeholder, ...objects.map(name => ({ value: name, label: name }))]}
        onValueChange={name => { setTarget(name); setColumn(""); setError(null); }} />
      {options.isFetching && <ProcessingIndicator active label={t("profiles.ontologyBuild.samplingLoading")} />}
      {options.error && <ApiErrorBanner error={options.error} fallback={t("metadataSql.error.load")} action={<Button type="button" icon={RefreshCw} variant="secondary" onClick={() => void options.refetch()}>{t("common.action.retry")}</Button>} />}
      {data && <SelectField id={id + "-column"} label={t("profiles.ontologyBuild.samplingColumn")} width="full"
        value={column} disabled={saving} onValueChange={name => { setColumn(name); setError(null); }}
        options={[placeholder, ...Object.keys(data.columns).map(name => ({ value: name, label: name }))]} />}
      {data && column && <SelectField id={id + "-policy"} label={t("profiles.ontologyBuild.samplingPolicy")} width="full"
        helper={t("profiles.ontologyBuild.samplingHint")} value={policy} disabled={saving || !canSave} onValueChange={value => void save(value)}
        options={[
          { value: "default", label: t("metadataSql.sampling.option.default") },
          ...(policy === "include" ? [{ value: "include", label: t("metadataSql.sampling.option.include") }] : []),
          { value: "exclude", label: t("metadataSql.sampling.option.exclude") },
        ]} />}
      {error != null && <ApiErrorBanner error={error} fallback={t("metadataSql.sampling.saveFailed")} />}
    </div>
  );
}
