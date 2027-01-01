import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Save, SquareTerminal } from "lucide-react";
import { useState } from "react";
import {
  MessageText,
  apiErrorMessage,
  Banner,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  FormActionBar,
  FormGrid,
  SelectField,
  StatusBadge,
  Switch,
  TextField,
  toast,
  SaveErrorBanner,
  useEditableForm,
} from "@production-ready/ui";
import { agentApi, type SandboxData, type SandboxSettings, type SandboxStatus } from "@/lib/api";
import { t } from "@/lib/i18n";
import { useCapabilities } from "@/lib/permissions";
import { focusField } from "@/pages/shared/page-helpers";

export const SANDBOX_QUERY_KEY = ["runtime-sandbox"] as const;
const PROJECT_OCID_PREFIX = "ocid1.generativeaiproject.";
const NETWORK_LABELS: Record<string, string> = {
  ALLOW_ALL: t("sandbox.network.ALLOW_ALL"),
  DENY_ALL: t("sandbox.network.DENY_ALL"),
  ALLOW: t("sandbox.network.ALLOW"),
  CUSTOM: t("sandbox.network.CUSTOM"),
};

function sandboxBadge({ enabled, status }: SandboxData) {
  if (!enabled) return { variant: "neutral", label: t("sandbox.badge.off") } as const;
  if (!status || status.reason === "unreachable") {
    return { variant: "warning", label: t("sandbox.badge.unknown") } as const;
  }
  if (!status.usable) return { variant: "danger", label: t("sandbox.badge.unavailable") } as const;
  return status.network_mode === "ALLOW_ALL"
    ? ({ variant: "warning", label: t("sandbox.badge.open") } as const)
    : ({ variant: "success", label: t("sandbox.badge.ready") } as const);
}

function sandboxFormOf(data: SandboxData): SandboxSettings {
  return { enabled: data.enabled, project_ocid: data.project_ocid ?? "", region: data.region ?? "" };
}

/**
 * Sandbox（#5128。D-5128）。既定はオフで、オンの間だけ状態と設定の欄を出す（RAG の検索方法と同じ作り。
 * オフにしても入力した値は消さない）。変えられるのは管理者だけで、ほかの利用者には状態だけを出す。
 * 状態の取り直しは、ページの「最新情報を取得」がまとめて行う。
 */
export function SandboxCard({ data }: { data: SandboxData }) {
  const { admin } = useCapabilities();
  const queryClient = useQueryClient();
  // 状態を取り直しても、保存していない入力を消さない。
  const edit = useEditableForm<SandboxSettings>({ saved: sandboxFormOf(data), version: data.etag ?? "" });
  const { form, setForm, dirty } = edit;
  const [checked, setChecked] = useState(false);
  const projectError =
    form.enabled && !form.project_ocid.trim().startsWith(PROJECT_OCID_PREFIX) ? t("sandbox.projectOcidError") : undefined;
  const regionError = form.enabled && !form.region ? t("sandbox.regionError") : undefined;
  const save = useMutation({
    mutationFn: (submitted: SandboxSettings) =>
      agentApi.putSandbox(edit.version, { ...submitted, project_ocid: submitted.project_ocid.trim() }),
    onSuccess: (next, submitted) => {
      queryClient.setQueryData(SANDBOX_QUERY_KEY, next);
      edit.markSaved(sandboxFormOf(next), next.etag ?? "", submitted);
      setChecked(false);
      toast.success(t("sandbox.saved"));
    },
  });

  function submit() {
    setChecked(true);
    if (projectError || regionError) {
      focusField(projectError ? "sandbox-project" : "sandbox-region");
      return;
    }
    save.mutate(form);
  }

  return (
    <Card className="min-w-0" data-testid="sandbox-card">
      <CardHeader className="flex-row items-start justify-between gap-block">
        <div className="min-w-0 space-y-text">
          <CardTitle className="flex items-center gap-action">
            <SquareTerminal size={20} aria-hidden />
            {t("sandbox.title")}
          </CardTitle>
          <CardDescription>{t("sandbox.description")}</CardDescription>
        </div>
        <StatusBadge {...sandboxBadge(data)} />
      </CardHeader>
      {admin || data.enabled ? (
        <CardContent>
          {admin ? (
            <div className="flex items-start justify-between gap-block">
              <div className="min-w-0 space-y-text">
                <p id="sandbox-enable" className="text-sm font-medium text-fg">
                  {t("sandbox.enable")}
                </p>
                <p id="sandbox-enable-helper" className="text-xs leading-relaxed text-fg-muted">
                  <MessageText text={t("sandbox.enableHelper")} />
                </p>
              </div>
              <Switch
                checked={form.enabled}
                aria-labelledby="sandbox-enable"
                aria-describedby="sandbox-enable-helper"
                disabled={save.isPending}
                onCheckedChange={(enabled) => setForm({ ...form, enabled })}
              />
            </div>
          ) : null}
          {form.enabled && data.enabled && data.status ? <SandboxStatusSection status={data.status} /> : null}
          {admin && form.enabled ? (
            <FormGrid>
              <TextField
                id="sandbox-project"
                label={t("sandbox.projectOcid")}
                helper={t("sandbox.projectOcidHelper")}
                value={form.project_ocid}
                error={checked ? projectError : undefined}
                onValueChange={(project_ocid) => setForm({ ...form, project_ocid })}
                disabled={save.isPending}
                autoComplete="off"
                width="full"
                className="col-span-full"
                required
              />
              <SelectField
                id="sandbox-region"
                label={t("sandbox.region")}
                placeholder={t("sandbox.regionPlaceholder")}
                value={form.region}
                options={data.regions.map((region) => ({ value: region, label: region }))}
                error={checked ? regionError : undefined}
                onValueChange={(region) => setForm({ ...form, region })}
                disabled={save.isPending}
                width="sm"
                required
              />
            </FormGrid>
          ) : null}
          <SaveErrorBanner
            message={save.error ? apiErrorMessage(save.error, t("common.error.save")) : null}
            attemptKey={save.submittedAt}
            testId="sandbox-save-error"
            onReloadLatest={edit.reloadOnConflict(save.error, async () => {
              const latest = await agentApi.getSandbox();
              queryClient.setQueryData(SANDBOX_QUERY_KEY, latest);
              save.reset();
              setChecked(false);
              return { saved: sandboxFormOf(latest), version: latest.etag ?? "" };
            })}
          />
          {admin ? (
            <FormActionBar
              ariaLabel={t("sandbox.actions")}
              primaryActions={[
                {
                  id: "save",
                  type: "button",
                  label: t("common.save"),
                  icon: Save,
                  loading: save.isPending,
                  disabled: !dirty,
                  onClick: submit,
                  testId: "sandbox-save",
                },
              ]}
            />
          ) : null}
        </CardContent>
      ) : null}
    </Card>
  );
}

function SandboxStatusSection({ status }: { status: SandboxStatus }) {
  const unknown = t("sandbox.unknownValue");
  const facts: [string, string][] = [
    [
      t("sandbox.project"),
      status.project_enabled === null
        ? unknown
        : t(status.project_enabled ? "sandbox.project.enabled" : "sandbox.project.disabled"),
    ],
    [t("sandbox.network"), status.network_mode ? (NETWORK_LABELS[status.network_mode] ?? status.network_mode) : unknown],
    [
      t("sandbox.access"),
      status.accessible === null ? unknown : t(status.accessible ? "sandbox.access.ok" : "sandbox.access.denied"),
    ],
  ];
  return (
    <section className="space-y-block" data-testid="sandbox-status">
      {status.reason ? (
        <Banner severity={status.reason === "unreachable" ? "warning" : "danger"}>
          {t(`sandbox.reason.${status.reason}`)}
        </Banner>
      ) : status.network_mode === "ALLOW_ALL" ? (
        <Banner severity="warning">
          <div className="space-y-text">
            <p><MessageText text={t("sandbox.openNetwork")} /></p>
            <p>{t("sandbox.openNetworkFix")}</p>
          </div>
        </Banner>
      ) : null}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-section gap-y-action text-sm">
        {facts.map(([term, value]) => (
          <div key={term} className="contents">
            <dt className="text-fg-muted">{term}</dt>
            <dd className="text-fg">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
