import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileCheck2, FileUp, RefreshCw } from "lucide-react";
import {
  ApiErrorState,
  Banner,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  ExecutionConfirmationField,
  FilterChipGroup,
  FormActionBar,
  FormSkeleton,
  ListToolbar,
  MessageText,
  PAGE_SIZE_OPTIONS,
  PageBody,
  PageHeader,
  PagedDataTable,
  RadioOptionGroup,
  StatusBadge,
  TimedLoadingState,
  toast,
  type DataTableColumn,
} from "@production-ready/ui";

import { useUnsavedChangesGuard } from "../guards/useUnsavedChangesGuard";
import { FileDropzone } from "../oci/FileDropzone";
import { auditCount } from "../audit-log/format";
import { t } from "./messages";
import { roleDisplayName } from "./RoleNameBadges";
import { SecurityActionErrorBanner, securityActionError, type SecurityActionError } from "./shared";
import type {
  SecurityRole,
  UserImportApi,
  UserImportChange,
  UserImportKind,
  UserImportPreview,
  UserImportProblem,
} from "./types";
import { userAffiliation } from "./userDisplayName";

const KIND_VARIANT: Record<UserImportKind, "success" | "info" | "warning"> = {
  add: "success",
  update: "info",
  disable: "warning",
  enable: "success",
};
/** backend の `USER_IMPORT_MAX_BYTES`（pr_system_settings/auth/user_import.py）と同じ値。 */
const USER_IMPORT_MAX_BYTES = 5 * 1024 * 1024;
const KIND_FILTERS = ["all", "add", "update", "disable", "enable"] as const;
type KindFilter = (typeof KIND_FILTERS)[number];

const previousText = (previous: string) =>
  t("security.userImport.previous", { value: previous || t("security.common.none") });
const previousAffiliation = (change: UserImportChange) =>
  userAffiliation({ department: change.previous_department, group_name: change.previous_group_name });
const affiliationChanged = (change: UserImportChange) =>
  change.kind === "update" && userAffiliation(change) !== previousAffiliation(change);

/** 変わった値だけ、変更前の値を下に添える。 */
function ChangedValue({ value, previous, changed }: { value: string; previous: string; changed: boolean }) {
  return (
    <div className="min-w-0 break-words text-sm">
      <span>{value}</span>
      {changed ? (
        <span className="block text-xs text-fg-muted">
          {previousText(previous)}
        </span>
      ) : null}
    </div>
  );
}

const PROBLEM_COLUMNS: DataTableColumn<UserImportProblem>[] = [
  {
    key: "line",
    header: t("security.userImport.line"),
    headerClassName: "w-[5rem]",
    render: (problem) => problem.line ?? t("security.userImport.lineWhole"),
  },
  {
    key: "column",
    header: t("security.userImport.csvColumn"),
    headerClassName: "w-[10rem]",
    narrow: "summary",
    render: (problem) => problem.column,
    renderSummary: (problem) => problem.column,
  },
  {
    key: "reason",
    header: t("security.userImport.reason"),
    rowHeader: true,
    render: (problem) => <span className="break-words font-normal"><MessageText text={problem.message} /></span>,
  },
];

const CHANGE_COLUMNS: DataTableColumn<UserImportChange>[] = [
  {
    key: "user",
    header: t("security.users.column.user"),
    rowHeader: true,
    className: "align-top",
    render: (change) => (
      <div className="min-w-0">
        <ChangedValue
          value={change.display_name}
          previous={change.previous_display_name}
          changed={change.kind === "update" && change.display_name !== change.previous_display_name}
        />
        <code className="block break-all font-mono text-xs text-fg-muted">{change.login_user_id}</code>
      </div>
    ),
  },
  {
    key: "affiliation",
    header: t("security.users.column.affiliation"),
    narrow: "summary",
    className: "align-top",
    render: (change) => (
      <ChangedValue
        value={userAffiliation(change)}
        previous={previousAffiliation(change)}
        changed={affiliationChanged(change)}
      />
    ),
    // 狭い画面でも、変更前の所属を見て確認できるようにする。
    renderSummary: (change) =>
      affiliationChanged(change)
        ? `${userAffiliation(change)}（${previousText(previousAffiliation(change))}）`
        : userAffiliation(change),
  },
  {
    key: "kind",
    header: t("security.userImport.kind"),
    headerClassName: "w-[8rem]",
    className: "align-top",
    render: (change) => (
      <StatusBadge variant={KIND_VARIANT[change.kind]} label={t(`security.userImport.kind.${change.kind}`)} />
    ),
  },
];

/** CSV からのユーザーの取り込み（#7233）。確認するまで何も変えない。 */
export function UserImportView({
  api,
  roleOptions,
  onBack,
  onImported,
}: {
  api: UserImportApi;
  /** 割り当てられるロール（SYSTEM_ADMIN を除き、名前の順）。 */
  roleOptions: readonly SecurityRole[];
  onBack: () => void;
  onImported: () => void;
}) {
  const settings = useQuery({
    queryKey: ["security", "user-import-settings"],
    queryFn: ({ signal }) => api.settings({ signal }),
  });
  const [file, setFile] = useState<File | null>(null);
  const [roleId, setRoleId] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ file?: string; role?: string }>({});
  const [preview, setPreview] = useState<UserImportPreview | null>(null);
  const [kind, setKind] = useState<KindFilter>("all");
  const [confirmation, setConfirmation] = useState("");
  const [running, setRunning] = useState<"check" | "apply" | null>(null);
  const [checkError, setCheckError] = useState<SecurityActionError | null>(null);
  const [applyError, setApplyError] = useState<SecurityActionError | null>(null);
  const resultRef = useRef<HTMLDivElement | null>(null);
  // 反映の途中で画面を離れると、結果が分からなくなる。
  useUnsavedChangesGuard(running === "apply", () => Promise.resolve(false));

  // 確認の結果は操作の下に出る。読み上げと狭い画面のため、結果へフォーカスを移す。
  useEffect(() => {
    if (preview) resultRef.current?.focus();
  }, [preview]);

  const resetPreview = () => {
    setPreview(null);
    setKind("all");
    setConfirmation("");
    setCheckError(null);
    setApplyError(null);
  };

  const form = () => {
    const body = new FormData();
    if (file) body.append("file", file);
    body.append("role_id", roleId ?? "");
    return body;
  };

  const check = async (event: FormEvent) => {
    event.preventDefault();
    if (running) return;
    const errors = {
      file: file ? undefined : t("security.userImport.fileRequired"),
      role: roleId ? undefined : t("security.users.roleRequired"),
    };
    setFieldErrors(errors);
    if (errors.file || errors.role) return;
    resetPreview();
    setRunning("check");
    try {
      setPreview(await api.preview(form()));
    } catch (cause) {
      setCheckError(
        securityActionError(cause, t("security.userImport.checkError"), t("security.userImport.retryHint")),
      );
    } finally {
      setRunning(null);
    }
  };

  const apply = async () => {
    if (!preview || running) return;
    setApplyError(null);
    setRunning("apply");
    try {
      const body = form();
      body.append("digest", preview.digest);
      body.append("confirmation", confirmation.trim());
      const result = await api.apply(body);
      toast.success(
        t("security.userImport.applied", {
          added: auditCount(result.added),
          updated: auditCount(result.updated),
          disabled: auditCount(result.disabled),
          enabled: auditCount(result.enabled),
        }),
      );
      onImported();
    } catch (cause) {
      setApplyError(
        securityActionError(cause, t("security.userImport.applyError"), t("security.userImport.retryHint")),
      );
    } finally {
      setRunning(null);
    }
  };

  const changes = preview?.changes ?? [];
  const problems = preview?.problems ?? [];
  const shown = kind === "all" ? changes : changes.filter((change) => change.kind === kind);
  const countOf = (value: KindFilter) =>
    value === "all" ? changes.length : changes.filter((change) => change.kind === value).length;
  const disabling = countOf("disable");
  const confirmed = !preview?.confirmation_required || confirmation.trim() === settings.data?.confirmation;

  return (
    <>
      <PageHeader
        wide
        title={t("security.userImport.title")}
        back={{
          label: t("security.common.backToList"),
          onClick: onBack,
          disabled: running === "apply",
          testId: "security-users-back",
        }}
      />
      <PageBody wide className="grid grid-cols-1 gap-5">
        <Card data-testid="user-import-source">
          <CardHeader>
            <CardTitle>{t("security.userImport.source")}</CardTitle>
          </CardHeader>
          <CardContent>
            {settings.isPending ? (
              <TimedLoadingState
                label={t("security.users.loading")}
                operationKey="user-import-settings"
                testId="user-import-loading"
              >
                <FormSkeleton />
              </TimedLoadingState>
            ) : settings.isError ? (
              <ApiErrorState
                error={settings.error}
                fallback={t("security.userImport.settingsError")}
                onRetry={() => void settings.refetch()}
              />
            ) : (
              <form className="grid gap-5" noValidate onSubmit={check} aria-label={t("security.userImport.source")}>
                <FileDropzone
                  label={t("security.userImport.file")}
                  accept=".csv,text/csv"
                  formatLabel=".csv"
                  maxBytes={USER_IMPORT_MAX_BYTES}
                  icon="spreadsheet"
                  required
                  selectedText={file?.name}
                  hint={t("security.userImport.fileHint", { columns: settings.data.columns.join("・") })}
                  errorText={fieldErrors.file}
                  disabled={running !== null}
                  dataTestId="user-import-file"
                  onFiles={([next]) => {
                    if (!next) return;
                    setFile(next);
                    setFieldErrors((current) => ({ ...current, file: undefined }));
                    resetPreview();
                  }}
                  onClear={() => {
                    setFile(null);
                    resetPreview();
                  }}
                />
                {roleOptions.length === 0 ? (
                  <Banner severity="warning">{t("security.users.noRole")}</Banner>
                ) : (
                  <RadioOptionGroup
                    id="user-import-role"
                    legend={t("security.userImport.role")}
                    required
                    options={roleOptions.map((role) => ({ value: role.role_id, label: roleDisplayName(role) }))}
                    value={roleId}
                    error={fieldErrors.role}
                    disabled={running !== null}
                    onValueChange={(next) => {
                      setRoleId(next);
                      setFieldErrors((current) => ({ ...current, role: undefined }));
                      resetPreview();
                    }}
                  />
                )}
                <SecurityActionErrorBanner error={checkError} testId="user-import-check-error" />
                <FormActionBar
                  ariaLabel={t("security.userImport.check")}
                  primaryActions={[
                    {
                      id: "check",
                      type: "submit",
                      label: t("security.userImport.check"),
                      icon: preview ? RefreshCw : FileCheck2,
                      loading: running === "check",
                      disabled: running === "apply" || roleOptions.length === 0,
                      testId: "user-import-check",
                    },
                  ]}
                />
              </form>
            )}
          </CardContent>
        </Card>

        {preview ? (
          <div ref={resultRef} tabIndex={-1} className="rounded-md" data-testid="user-import-result">
            <Card>
              <CardHeader>
                <CardTitle>
                  {t(problems.length ? "security.userImport.problemList" : "security.userImport.review")}
                </CardTitle>
              </CardHeader>
              <CardContent className="grid gap-4">
                {problems.length > 0 ? (
                  <>
                    <Banner
                      severity="danger"
                      title={t("security.userImport.problems", { count: auditCount(problems.length) })}
                    >
                      {t("security.userImport.problemsHint")}
                    </Banner>
                    <PagedDataTable
                      rows={problems}
                      columns={PROBLEM_COLUMNS}
                      getRowKey={(problem) => `${problem.line}:${problem.column}:${problem.message}`}
                      ariaLabel={t("security.userImport.problemList")}
                      pageSizeOptions={PAGE_SIZE_OPTIONS}
                    />
                  </>
                ) : changes.length === 0 ? (
                  <EmptyState title={t("security.userImport.noChanges")} />
                ) : (
                  <>
                    {disabling > 0 ? (
                      <Banner severity="warning" title={t("security.userImport.disableTitle", { count: auditCount(disabling) })}>
                        {t("security.userImport.disableHint", { days: settings.data?.delete_after_days ?? 0 })}
                      </Banner>
                    ) : null}
                    <ListToolbar
                      filters={
                        <FilterChipGroup
                          label={t("security.userImport.kind")}
                          value={kind}
                          options={KIND_FILTERS.map((value) => ({
                            value,
                            label: t(`security.userImport.kind.${value}`),
                            count: countOf(value),
                          }))}
                          onValueChange={setKind}
                        />
                      }
                      count={kind === "all" ? { total: changes.length } : { total: changes.length, matched: shown.length }}
                    />
                    <PagedDataTable
                      rows={shown}
                      columns={CHANGE_COLUMNS}
                      getRowKey={(change) => change.login_user_id}
                      ariaLabel={t("security.userImport.changeList")}
                      testId="user-import-changes"
                      pageSizeOptions={PAGE_SIZE_OPTIONS}
                      resetKey={kind}
                      empty={<EmptyState title={t("security.userImport.noMatch")} />}
                    />
                    <p className="text-sm text-fg-muted" data-testid="user-import-unchanged">
                      {t("security.userImport.unchanged", { count: auditCount(preview.unchanged) })}
                    </p>
                    {preview.confirmation_required && settings.data ? (
                      <ExecutionConfirmationField
                        id="user-import-confirmation"
                        value={confirmation}
                        onChange={setConfirmation}
                        confirmed={confirmed}
                        expectedLabel={settings.data.confirmation}
                        helper={t("security.userImport.confirmHint", {
                          count: auditCount(disabling),
                          total: auditCount(preview.active_imported),
                        })}
                        disabled={running !== null}
                      />
                    ) : null}
                    <SecurityActionErrorBanner error={applyError} testId="user-import-apply-error" />
                    <FormActionBar
                      ariaLabel={t("security.userImport.actions")}
                      primaryActions={[
                        {
                          id: "apply",
                          label: t("security.userImport.apply"),
                          icon: FileUp,
                          loading: running === "apply",
                          disabled: !confirmed || running === "check",
                          testId: "user-import-apply",
                          onClick: apply,
                        },
                      ]}
                    />
                  </>
                )}
              </CardContent>
            </Card>
          </div>
        ) : null}
      </PageBody>
    </>
  );
}
