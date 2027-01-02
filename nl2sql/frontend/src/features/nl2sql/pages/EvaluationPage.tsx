import {
  ApiErrorBanner,
  apiErrorMessage,
  Button,
  Banner,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DataTable,
  DEFAULT_PAGE_SIZE,
  Disclosure,
  EmptyState,
  FormSkeleton,
  toast,
  StatusBadge,
  PageHeader,
  FormGrid,
  FormStatus,
  PageBody,
  MessageText,
  MetricTile,
  useConfirm,
  ProcessingIndicator,
  RowActionMenu,
  RowTitleButton,
  ListSkeleton,
  ListToolbar,
  OffsetPagination,
  TableSkeleton,
  TimedLoadingState,
  TargetSelectField,
  TextField,
  formatDisplayDateTime,
  INFORMATION_TABLE_ROW_CLASS,
  INFORMATION_TABLE_VISIBLE_ROWS,
  CombinedBanner,
  type DataTableColumn,
  type DataTableSort,
  DISPLAY_DATE_TIME,
  ServerPagedDataTable,
  type ServerPagedDataTableProps,
  useAfterNavigation,
  useRemovedTarget,
} from "@production-ready/ui";
import { useEffect, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CircleStop,
  ClipboardCheck,
  Download,
  History,
  ListChecks,
  Play,
  Trash2,
} from "lucide-react";
import { useSearchParams } from "react-router-dom";

import { selectAiCredentialPreconditionItem } from "@production-ready/system-settings/sql-screens/components/SelectAiCredentialPrecondition";
import { useSelectAiCredentialReadiness } from "@production-ready/system-settings/sql-screens/useSelectAiCredentialReadiness";

import { ErrorState, LoadingState } from "@/components/StateViews";
import { deletedUserLabel, FileDropzone, FileImportIssues } from "@production-ready/system-settings";
import { ApiError, apiDelete, apiFetch, apiGet, apiPost, apiPostForm } from "@/lib/api";
import { downloadBlob, downloadFilename } from "@/lib/download";
import { t } from "@/lib/i18n";
import { listCountLabels } from "@production-ready/system-settings/sql-screens/lib/pagination-labels";
import { APP_ROUTES } from "@/lib/routes";
import { formatElapsedDuration as formatElapsed } from "@/lib/operationTiming";
import { useWorkspacePaging } from "@/lib/use-workspace-paging";
import { useWorkspaceState } from "@production-ready/system-settings/sql-screens/components/WorkspaceState";
import { XLSX_TEMPLATE_FILE_FORMATS } from "@/lib/tabular-file-formats";
import { searchableSelectLabels } from "@production-ready/system-settings/sql-screens/lib/searchable-select-labels";
import { profileRecordDisplayLabel, profileTarget } from "@production-ready/system-settings/sql-screens/profileDisplay";
import { QuestionText } from "@production-ready/system-settings/sql-screens/components/QuestionText";
import {
  qualityEvaluationAttemptTimedOut,
  qualityEvaluationLeaseExpired,
  qualityEvaluationPollingInterval,
  validateQualityEvaluationInput,
  type QualityEvaluationValidationCode,
} from "../qualityEvaluationLogic";
import type {
  ProfileSummaryPage,
  QualityEvaluationCapabilities,
  QualityEvaluationImportResult,
  QualityEvaluationJobPage,
  QualityEvaluationJobSummary,
  QualityEvaluationResult,
  QualityEvaluationResultPage,
  QualityEvaluationResultSummary,
  QualityEvaluationStatus,
  QualityEvaluationVerdict,
} from "../types";

const TERMINAL_STATUSES = new Set<QualityEvaluationStatus>([
  "completed",
  "completed_with_errors",
  "failed",
  "cancelled",
]);
const ACTIVE_STATUSES = new Set<QualityEvaluationStatus>(["pending", "running"]);
/** 「評価を開始」の aria-describedby が指す、Select AI の Credential の事前条件（#1688）。 */
const EVALUATION_CREDENTIAL_PRECONDITION_ID = "quality-evaluation-credential-precondition";

const EVALUATION_FILE_ID = "quality-evaluation-file";

type FormErrors = Partial<Record<"profile" | "file" | "repeat", string>>;
/** 過去の評価の、並べ替えられる列（API の `sort` の値）と既定の並び（新しい順。D-7494）。 */
const JOB_SORT_KEYS = ["created_at", "profile", "status", "case_count", "correct_rate"];
const DEFAULT_JOB_SORT: DataTableSort = { key: "created_at", direction: "desc" };

function sortQuery(sort: DataTableSort | null) {
  return sort ? `&sort=${sort.key}&order=${sort.direction}` : "";
}

/** 評価を直接開く URL（共有・新しいタブで開ける）。 */
function evaluationJobHref(jobId: string) {
  return `${APP_ROUTES.evaluation}?${new URLSearchParams({ job: jobId })}`;
}

function qualityEvaluationQueryPollingInterval(
  status: QualityEvaluationStatus | undefined,
  error: unknown
) {
  if (error) return false;
  return qualityEvaluationPollingInterval(status);
}

function retryQualityEvaluationJob(failureCount: number, error: unknown) {
  if (error instanceof ApiError && error.status === 404) return false;
  return failureCount < 3;
}

export function EvaluationPage() {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const [searchParams, setSearchParams] = useSearchParams();
  // 表示する評価は URL の `job`、無ければ同じタブで見ていた評価（3 製品で同じ。D-7494）。
  const [storedJobId, setStoredJobId] = useWorkspaceState("jobId", "");
  const urlJobId = searchParams.get("job");
  const currentJobId = urlJobId ?? storedJobId;
  const showJobInUrl = (jobId: string | null) => {
    const next = new URLSearchParams(searchParams);
    if (jobId) next.set("job", jobId);
    else next.delete("job");
    setSearchParams(next, { replace: true });
  };
  const { removed: closeRemovedJob, removedId: removedJobId } = useRemovedTarget(currentJobId || null, () => {
    setStoredJobId("");
    showJobInUrl(null);
  });
  // ダウンロードの失敗は押したボタンの直下に出す（template = テンプレート、results = 結果。messaging.md §10.1、#724）。
  const [downloadError, setDownloadError] = useState<{ origin: "template" | "results"; message: string } | null>(null);
  const [profileId, setProfileId] = useState("");
  const [repeatCount, setRepeatCount] = useState(1);
  const [formErrors, setFormErrors] = useState<FormErrors>({});
  const [startError, setStartError] = useState("");
  // 過去の評価とケース別結果のページ番号・表示件数（offset 型。作業状態に残す。#1266 / #1891）。並べ替えも残す（#7461）。
  const jobPages = useWorkspacePaging("recentJobsPaging", DEFAULT_PAGE_SIZE, JOB_SORT_KEYS);
  const resultPages = useWorkspacePaging("resultsPaging", DEFAULT_PAGE_SIZE, RESULT_SORT_KEYS);
  // どのボタンが始めたダウンロードか。スピナーは押したボタンだけが出し、もう一方は無効にするだけ（#819）。
  const [downloading, setDownloading] = useState<"template" | "results" | null>(null);

  const capabilitiesQuery = useQuery({
    queryKey: ["quality-evaluations", "capabilities", profileId],
    queryFn: () => {
      const query = profileId ? `?profile_id=${encodeURIComponent(profileId)}` : "";
      return apiGet<QualityEvaluationCapabilities>(
        `/api/nl2sql/quality-evaluations/capabilities${query}`
      );
    },
    // 業務プロファイルを切り替えて取り直す間も、前の結果で条件のフォームを出したままにする。以前は取り直しのたびに
    // フォームが読み込み中の表示に置き換わり、選択欄のフォーカスが外れていた（#995）。
    placeholderData: keepPreviousData,
  });
  const profilesQuery = useQuery({
    queryKey: ["nl2sql", "profiles", "quality-evaluation"],
    queryFn: () =>
      apiGet<ProfileSummaryPage>("/api/nl2sql/profiles/search?limit=100"),
  });
  const recentJobsQuery = useQuery({
    queryKey: [
      "quality-evaluations",
      "jobs",
      jobPages.offset,
      jobPages.pageSize,
      jobPages.sort?.key,
      jobPages.sort?.direction,
    ],
    queryFn: () =>
      apiGet<QualityEvaluationJobPage>(
        `/api/nl2sql/quality-evaluations?limit=${jobPages.pageSize}&offset=${jobPages.offset}${sortQuery(jobPages.sort)}`
      ),
    // ページを移る間も前のページを出したままにする（ページ送りの位置が跳ねない）。
    placeholderData: keepPreviousData,
    refetchInterval: (query) =>
      query.state.error
        ? false
        : query.state.data?.items.some((job) => ACTIVE_STATUSES.has(job.status))
        ? qualityEvaluationPollingInterval("running")
        : false,
  });
  const currentJobQuery = useQuery({
    queryKey: ["quality-evaluations", "job", currentJobId],
    queryFn: () =>
      apiGet<QualityEvaluationJobSummary>(
        `/api/nl2sql/quality-evaluations/${encodeURIComponent(currentJobId)}`
      ),
    enabled: Boolean(currentJobId) && currentJobId !== removedJobId,
    retry: retryQualityEvaluationJob,
    refetchInterval: (query) =>
      qualityEvaluationQueryPollingInterval(query.state.data?.status, query.state.error),
  });
  // 見つからない評価（削除された・見えなくなった）は、手元に残る前の結果も出さない。
  const jobGone = currentJobQuery.error instanceof ApiError && currentJobQuery.error.status === 404;
  const currentJob = jobGone ? null : (currentJobQuery.data ?? null);
  const loadedJobId = currentJob?.job_id ?? "";
  // 同じタブで見ていた評価が消えていれば、何も選ばない状態に戻す（URL で開いた評価は案内を出す）。
  const storedJobGone = urlJobId === null && jobGone;
  useEffect(() => {
    if (storedJobGone) setStoredJobId("");
  }, [storedJobGone, setStoredJobId]);
  const recentJobs = recentJobsQuery.data?.items ?? [];
  const recentJobsTotal = recentJobsQuery.data?.total ?? 0;
  const finishedJob = currentJob && TERMINAL_STATUSES.has(currentJob.status) ? currentJob : null;
  const resultsQuery = useQuery({
    queryKey: [
      "quality-evaluations",
      "results",
      currentJobId,
      resultPages.offset,
      resultPages.pageSize,
      resultPages.sort?.key,
      resultPages.sort?.direction,
    ],
    queryFn: () =>
      apiGet<QualityEvaluationResultPage>(
        `/api/nl2sql/quality-evaluations/${encodeURIComponent(
          currentJobId
        )}/results?limit=${resultPages.pageSize}&offset=${resultPages.offset}${sortQuery(resultPages.sort)}`
      ),
    enabled: Boolean(finishedJob?.result_summary),
    placeholderData: keepPreviousData,
  });

  // 未選択のまま profile の一覧が届いたレンダーで先頭を選ぶ（effect で setState しない）。
  const firstProfileId = profilesQuery.data?.items[0]?.id;
  if (!profileId && firstProfileId) setProfileId(firstProfileId);

  // job が変わったレンダーで結果のページ位置を先頭に戻す。ページを残した job（作業状態）と同じ job を開き直したとき
  // （再読込・画面の移動）は、残したページのまま。
  const [resultsJobId, setResultsJobId] = useWorkspaceState("resultsJobId", currentJobId);
  if (resultsJobId !== currentJobId) {
    setResultsJobId(currentJobId);
    resultPages.reset();
  }
  const currentJobStatus = currentJob?.status;
  useEffect(() => {
    if (currentJobStatus && TERMINAL_STATUSES.has(currentJobStatus)) {
      void queryClient.invalidateQueries({ queryKey: ["quality-evaluations", "jobs"] });
    }
  }, [currentJobStatus, currentJobId, queryClient]);

  // 開始・削除の応答を待つ間に別の画面へ移っていたら URL を変えず（引き戻さない）、待つ間に開いた評価は閉じない。
  const openStarted = useAfterNavigation((jobId: string) => showJobInUrl(jobId));

  // 選んだ Excel は、選んだ時点で backend が検証する（保存しない。D-7500）。選び直すと、最後に選んだファイルの結果だけが残る。
  const importMutation = useMutation({
    mutationFn: (selected: File) => {
      const form = new FormData();
      form.append("file", selected);
      return apiPostForm<QualityEvaluationImportResult>("/api/nl2sql/quality-evaluations/cases/import", form);
    },
  });
  const file = importMutation.variables ?? null;
  const imported = importMutation.data ?? null;
  const readyCases = imported && imported.error_count === 0 ? imported.cases : null;

  const startMutation = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error(t("qualityEvaluation.file.required"));
      const form = new FormData();
      form.append("profile_id", profileId);
      form.append("repeat_count", String(repeatCount));
      form.append("file", file);
      return apiPostForm<QualityEvaluationJobSummary>(
        "/api/nl2sql/quality-evaluations",
        form
      );
    },
    onSuccess: (job) => {
      setStartError("");
      queryClient.setQueryData(["quality-evaluations", "job", job.job_id], job);
      void queryClient.invalidateQueries({ queryKey: ["quality-evaluations", "jobs"] });
      setStoredJobId(job.job_id);
      openStarted(job.job_id);
      toast.success(t("qualityEvaluation.notice.started"));
    },
    onError: (cause) => {
      setStartError(qualityEvaluationStartErrorMessage(cause));
      selectAiCredential.refreshAfterError(cause);
    },
  });

  const deleteJobMutation = useMutation({
    mutationFn: (job: QualityEvaluationJobSummary) =>
      apiDelete<QualityEvaluationJobSummary>(
        `/api/nl2sql/quality-evaluations/${encodeURIComponent(job.job_id)}`
      ),
    onSuccess: (deleted) => {
      void queryClient.invalidateQueries({ queryKey: ["quality-evaluations", "jobs"] });
      queryClient.removeQueries({ queryKey: ["quality-evaluations", "job", deleted.job_id] });
      queryClient.removeQueries({
        queryKey: ["quality-evaluations", "results", deleted.job_id],
      });
      // 画面を離れた後も、消えた評価を覚えたままにしない。
      if (deleted.job_id === storedJobId) setStoredJobId("");
      closeRemovedJob(deleted.job_id);
      toast.success(t("qualityEvaluation.notice.deleted"));
    },
  });
  // 開けた評価を、別の画面から戻ったときのために覚える。削除した評価は、URL から外れるまでの間に覚え直さない。
  useEffect(() => {
    if (urlJobId && loadedJobId === urlJobId && urlJobId !== removedJobId) setStoredJobId(urlJobId);
  }, [urlJobId, loadedJobId, removedJobId, setStoredJobId]);
  const cancelJobMutation = useMutation({
    mutationFn: (job: QualityEvaluationJobSummary) =>
      apiPost<QualityEvaluationJobSummary>(
        `/api/nl2sql/quality-evaluations/${encodeURIComponent(job.job_id)}/cancel`
      ),
    onSuccess: (cancelled) => {
      queryClient.setQueryData(["quality-evaluations", "job", cancelled.job_id], cancelled);
      void queryClient.invalidateQueries({ queryKey: ["quality-evaluations", "jobs"] });
      void queryClient.invalidateQueries({
        queryKey: ["quality-evaluations", "results", cancelled.job_id],
      });
      toast.success(t("qualityEvaluation.notice.cancelled"));
    },
  });

  const capabilities = capabilitiesQuery.data;
  const running = Boolean(currentJob && ACTIVE_STATUSES.has(currentJob.status));
  const cancelling = cancelJobMutation.isPending && cancelJobMutation.variables.job_id === currentJobId;
  const conditionsLocked = running || startMutation.isPending;
  // 業務プロファイルの切り替えの取り直しの間（isPlaceholderData）は、前の profile の実行可否で開始させない。
  const capabilitiesRefreshing = capabilitiesQuery.isPlaceholderData;
  const pageLoading = capabilitiesQuery.isPending || profilesQuery.isPending;
  const pageError = capabilitiesQuery.error || profilesQuery.error;

  const validate = () => {
    const codes = validateQualityEvaluationInput({
      profileId,
      file,
      repeatCount,
      maxFileBytes: capabilities?.limits.max_file_bytes ?? 10 * 1024 * 1024,
    });
    const next: FormErrors = Object.fromEntries(
      Object.entries(codes).map(([field, code]) => [
        field,
        validationMessage(code as QualityEvaluationValidationCode, capabilities),
      ])
    );
    if (!next.file && imported?.error_count) next.file = t("qualityEvaluation.import.fixErrors");
    setFormErrors(next);
    if (!next.profile && (next.file || !readyCases)) document.getElementById(EVALUATION_FILE_ID)?.focus();
    return Object.keys(next).length === 0 && readyCases !== null;
  };

  // SQL の生成は Select AI の Credential が前提（#1688）。無いと分かったら「評価を開始」の直前に
  // 事前条件を示し、開始を止める。
  const selectAiCredential = useSelectAiCredentialReadiness();
  const selectAiCredentialBlocked = selectAiCredential.missing;

  const startEvaluation = () => {
    if (conditionsLocked || importMutation.isPending || selectAiCredentialBlocked) return;
    setDownloadError(null);
    setStartError("");
    if (validate()) startMutation.mutate();
  };

  const openJob = (jobId: string) => {
    const next = new URLSearchParams(searchParams);
    next.set("job", jobId);
    setSearchParams(next);
  };

  const deleteJob = async (job: QualityEvaluationJobSummary) => {
    if (!TERMINAL_STATUSES.has(job.status)) return;
    const confirmed = await confirm({
      title: t("qualityEvaluation.confirm.delete.title"),
      description: t("qualityEvaluation.confirm.delete.description", {
        time: formatDate(job.created_at),
      }),
      confirmLabel: t("qualityEvaluation.action.delete"),
      tone: "danger",
    });
    if (!confirmed) return;
    cancelJobMutation.reset();
    // 失敗は Toast ではなく一覧の上に、backend の理由とともに残す（messaging.md §10。#995）。
    deleteJobMutation.mutate(job);
  };

  const cancelJob = async (job: QualityEvaluationJobSummary) => {
    if (!ACTIVE_STATUSES.has(job.status)) return;
    const confirmed = await confirm({
      title: t("qualityEvaluation.confirm.cancel.title"),
      description: t("qualityEvaluation.confirm.cancel.description"),
      confirmLabel: t("qualityEvaluation.confirm.cancel.confirm"),
      tone: "danger",
    });
    if (!confirmed) return;
    deleteJobMutation.reset();
    cancelJobMutation.mutate(job);
  };

  const downloadFile = async (path: string, fallbackName: string, origin: "template" | "results") => {
    setDownloading(origin);
    setDownloadError(null);
    try {
      const response = await apiFetch(path);
      if (!response.ok) throw new Error(t("qualityEvaluation.error.download"));
      const blob = await response.blob();
      const filename = downloadFilename(response, fallbackName);
      downloadBlob(filename, blob);
      toast.success(t("qualityEvaluation.notice.downloaded"));
    } catch (cause) {
      setDownloadError({
        origin,
        message: apiErrorMessage(cause, t("qualityEvaluation.error.download")),
      });
    } finally {
      setDownloading(null);
    }
  };

  return (
    <>
      <PageHeader title={t("nav.evaluation")} subtitle={t("qualityEvaluation.subtitle")} />
      <PageBody>
        {pageError ? (
          <ErrorState
            message={t("qualityEvaluation.error.load")}
            onRetry={() => {
              void capabilitiesQuery.refetch();
              void profilesQuery.refetch();
            }}
          />
        ) : null}

        <Card className="min-w-0" role="region" aria-labelledby="quality-evaluation-conditions">
          <CardHeader>
            <CardTitle id="quality-evaluation-conditions" className="flex items-center gap-action">
              <ClipboardCheck size={16} className="text-accent-fg" aria-hidden />
              {t("qualityEvaluation.conditions.title")}
            </CardTitle>
          </CardHeader>
          <CardContent>
          {pageLoading ? (
            // 読み込み中は条件のフォームの形の Skeleton で領域を予約する（messaging.md §3.6）。
            <TimedLoadingState
              label={t("qualityEvaluation.conditions.loading")}
              operationKey="quality-evaluation-conditions"
              placement="panel"
              testId="quality-evaluation-conditions-loading"
            >
              <FormSkeleton fields={4} title={false} />
            </TimedLoadingState>
          ) : pageError ? null : (
            <form
              className="grid min-w-0 gap-block"
              aria-label={t("qualityEvaluation.conditions.title")}
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                startEvaluation();
              }}
            >
              {/* 条件の欄の並びは共通の FormGrid（最大 60rem・置き場所 42rem 以上で 2 列。#1891）。 */}
              <FormGrid className="items-start" data-testid="quality-evaluation-input-row">
                <div className="min-w-0" data-testid="quality-evaluation-profile-field">
                  <TargetSelectField
                    placement="form"
                    labels={searchableSelectLabels()}
                    id="quality-evaluation-profile"
                    label={t("qualityEvaluation.profile.label")}
                    required
                    value={profileId}
                    placeholder={t("qualityEvaluation.profile.placeholder")}
                    targets={(profilesQuery.data?.items ?? [])
                      .filter((profile) => !profile.archived)
                      .map(profileTarget)}
                    onValueChange={(nextProfileId) => {
                      setProfileId(nextProfileId);
                      setFormErrors((current) => ({ ...current, profile: undefined }));
                    }}
                    error={formErrors.profile}
                    disabled={conditionsLocked}
                  />
                </div>
              </FormGrid>

              <div className="grid min-w-0 gap-action">
                <FileDropzone
                  id={EVALUATION_FILE_ID}
                  label={t("qualityEvaluation.file.label")}
                  labelAside={
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      icon={Download}
                      loading={downloading === "template"}
                      disabled={downloading === "results"}
                      onClick={() =>
                        void downloadFile(
                          "/api/nl2sql/quality-evaluations/template.xlsx",
                          "nl2sql_quality_evaluation_template.xlsx",
                          "template"
                        )
                      }
                    >
                      {t("qualityEvaluation.template.download")}
                    </Button>
                  }
                  hint={t("qualityEvaluation.file.hint")}
                  accept={XLSX_TEMPLATE_FILE_FORMATS.accept}
                  formatLabel={XLSX_TEMPLATE_FILE_FORMATS.formatLabel}
                  maxRows={capabilities?.limits.max_cases}
                  maxBytes={capabilities?.limits.max_file_bytes}
                  selectedText={file?.name}
                  errorText={
                    formErrors.file ??
                    (importMutation.isError
                      ? apiErrorMessage(importMutation.error, t("qualityEvaluation.import.error"))
                      : undefined)
                  }
                  guide={<MessageText text={t("qualityEvaluation.file.guide")} />}
                  icon="spreadsheet"
                  required
                  disabled={conditionsLocked}
                  dataTestId="quality-evaluation-file"
                  onReject={(reason) => {
                    importMutation.reset();
                    setFormErrors((current) => ({
                      ...current,
                      file:
                        reason === "multiple-files"
                          ? t("common.fileDropzone.error.multiple", {
                              formats: XLSX_TEMPLATE_FILE_FORMATS.formatLabel,
                            })
                          : t("qualityEvaluation.file.invalidExtension"),
                    }));
                  }}
                  onFiles={([selected]) => {
                    const code = validateQualityEvaluationInput({
                      profileId,
                      file: selected,
                      repeatCount,
                      maxFileBytes: capabilities?.limits.max_file_bytes ?? 10 * 1024 * 1024,
                    }).file;
                    setFormErrors((current) => ({
                      ...current,
                      file: code ? validationMessage(code, capabilities) : undefined,
                    }));
                    // 受け付けないときは、前の Excel で評価を始めないよう前の検証の結果も捨てる。
                    if (code) importMutation.reset();
                    else importMutation.mutate(selected);
                  }}
                />
                {downloadError?.origin === "template" ? (
                  <FormStatus tone="danger" message={downloadError.message} />
                ) : null}
                {importMutation.isPending ? (
                  <ProcessingIndicator
                    active
                    label={t("qualityEvaluation.import.validating")}
                    operationKey="quality-evaluation-import"
                    placement="action"
                    testId="quality-evaluation-import-processing"
                  />
                ) : imported ? (
                  <ImportedCases result={imported} />
                ) : null}
              </div>

              <div
                className="grid min-w-0 gap-block border-t border-border pt-block lg:grid-cols-[minmax(13rem,20rem)_minmax(0,1fr)] lg:items-start"
                data-testid="quality-evaluation-run-summary"
              >
                <div className="min-w-0" data-testid="quality-evaluation-repeat-field">
                  <TextField
                    id="quality-evaluation-repeat"
                    label={t("qualityEvaluation.repeat.label")}
                    type="number"
                    min={1}
                    max={10}
                    step={1}
                    inputMode="numeric"
                    // 回数（数値）は xs（#1891 の幅の段）。
                    width="xs"
                    value={repeatCount}
                    disabled={conditionsLocked}
                    helper={t("qualityEvaluation.repeat.hint")}
                    error={formErrors.repeat}
                    onChange={(event) => {
                      setRepeatCount(Number(event.currentTarget.value));
                      setFormErrors((current) => ({ ...current, repeat: undefined }));
                    }}
                  />
                </div>
                <div
                  className="grid min-w-0 content-start gap-action text-sm"
                  data-testid="quality-evaluation-estimate-summary"
                >
                  <div
                    className="font-medium text-fg"
                    data-testid="quality-evaluation-estimate-label"
                  >
                    {t("qualityEvaluation.estimate.title")}
                  </div>
                  <p
                    className="flex min-h-11 min-w-0 items-center break-words leading-6 text-fg-muted"
                    data-testid="quality-evaluation-estimate-value"
                  >
                    {readyCases
                      ? t("qualityEvaluation.estimate.confirmed", {
                          generations: readyCases.length * (repeatCount || 0),
                          analyses: readyCases.length * (repeatCount || 0),
                        })
                      : t("qualityEvaluation.estimate.formula", {
                          repeats: repeatCount || 0,
                        })}
                  </p>
                </div>
              </div>

              {/* 開始の操作の前の案内（SQL の生成・LLM Judge の使えない理由・判定の扱いと、Select AI の Credential の事前条件。#1688）は
                  1 つの枠（messaging.md §3.4.3。#5192 / #5226）。事前条件の項目の id を開始の操作の aria-describedby に結ぶ。 */}
              <div data-testid="quality-evaluation-judge-note">
                <CombinedBanner
                  items={[
                    // Credential が無いときは、下の事前条件が同じ理由を示す。
                    capabilities && !capabilities.generation.available && !selectAiCredentialBlocked
                      ? {
                          id: "generation-unavailable",
                          severity: "warning",
                          title: t("qualityEvaluation.generation.unavailableTitle"),
                          children: capabilities.generation.reason,
                          testId: "quality-evaluation-generation-unavailable",
                        }
                      : null,
                    capabilities && !capabilities.judge.available
                      ? {
                          id: "judge-unavailable",
                          severity: "warning",
                          title: t("qualityEvaluation.judge.unavailableTitle"),
                          children: capabilities.judge.reason,
                          testId: "quality-evaluation-judge-unavailable",
                        }
                      : null,
                    selectAiCredentialBlocked
                      ? selectAiCredentialPreconditionItem({
                          id: EVALUATION_CREDENTIAL_PRECONDITION_ID,
                          testId: "quality-evaluation-credential-precondition",
                          operation: t("selectAiCredential.precondition.operation.evaluation"),
                          action: t("selectAiCredential.precondition.action.evaluationStart"),
                          credentialName: selectAiCredential.credentialName,
                          canOpenSettings: selectAiCredential.canOpenSettings,
                          rechecking: selectAiCredential.rechecking,
                          onRecheck: () => void selectAiCredential.recheck(),
                        })
                      : null,
                    { id: "judge-note", severity: "info", children: t("qualityEvaluation.judge.note") },
                  ]}
                />
              </div>
              <div
                className="grid min-w-0 justify-items-start gap-action border-t border-border pt-block"
                data-testid="quality-evaluation-action-footer"
              >
                <Button
                  type="submit"
                  variant="primary"
                  loading={startMutation.isPending}
                  disabled={
                    running ||
                    startMutation.isPending ||
                    importMutation.isPending ||
                    capabilitiesRefreshing ||
                    !capabilities?.generation.available ||
                    !capabilities.judge.available ||
                    selectAiCredentialBlocked
                  }
                  aria-describedby={
                    selectAiCredentialBlocked ? EVALUATION_CREDENTIAL_PRECONDITION_ID : undefined
                  }
                  icon={Play}>
                  {t("qualityEvaluation.action.start")}
                </Button>
                {startMutation.isPending ? (
                  // 評価ファイルの送信と検証の間。ジョブの作成後は進捗の表示（placement="job"）が引き継ぐ。
                  <ProcessingIndicator
                    active
                    label={t("qualityEvaluation.progress.starting")}
                    operationKey="quality-evaluation-start"
                    placement="action"
                    activityIcon="none"
                    className="w-full justify-self-stretch"
                    testId="quality-evaluation-start-processing"
                  />
                ) : null}
                <FormStatus
                  tone="danger"
                  message={startError}
                  className="w-full justify-self-stretch"
                />
              </div>
            </form>
          )}
          </CardContent>
        </Card>

        <Card className="min-w-0" role="region" aria-labelledby="quality-evaluation-recent">
          <CardHeader>
            <CardTitle id="quality-evaluation-recent" className="flex items-center gap-action">
              <History size={16} className="text-accent-fg" aria-hidden />
              {t("qualityEvaluation.recent.title")}
            </CardTitle>
            <CardDescription>{t("qualityEvaluation.recent.description")}</CardDescription>
          </CardHeader>
          <CardContent className="grid min-w-0">
            {deleteJobMutation.error ? (
              <ApiErrorBanner
                error={deleteJobMutation.error}
                fallback={t("qualityEvaluation.error.delete")}
                testId="quality-evaluation-recent-job-action-error"
              />
            ) : null}
            {recentJobsQuery.isLoading ? (
              <TimedLoadingState
                label={t("qualityEvaluation.recent.loading")}
                operationKey="quality-evaluation-recent-jobs"
                placement="panel"
                testId="quality-evaluation-recent-jobs-loading"
              >
                <TableSkeleton columns={4} />
              </TimedLoadingState>
            ) : recentJobsQuery.isError ? (
              <ErrorState
                message={t("qualityEvaluation.error.load")}
                onRetry={() => void recentJobsQuery.refetch()}
              />
            ) : recentJobsTotal === 0 ? (
              <EmptyState
                title={t("qualityEvaluation.recent.emptyTitle")}
                hint={t("qualityEvaluation.recent.emptyHint")}
              />
            ) : (
              <>
                <ListToolbar
                  count={{
                    total: recentJobsTotal,
                    labels: listCountLabels(),
                    testId: "quality-evaluation-recent-jobs-count",
                  }}
                />
                <JobTable
                  paging={{
                    page: { items: recentJobs, total: recentJobsTotal, limit: jobPages.pageSize, offset: jobPages.offset },
                    onPageChange: jobPages.setPage,
                    onPageSizeChange: jobPages.setPageSize,
                    stale: recentJobsQuery.isPlaceholderData,
                    paginationAriaLabel: t("qualityEvaluation.pagination.jobsLabel"),
                    paginationTestId: "quality-evaluation-recent-jobs-pagination",
                  }}
                  sort={jobPages.sort ?? DEFAULT_JOB_SORT}
                  onSortChange={jobPages.setSort}
                  currentJobId={currentJobId}
                  onSelect={openJob}
                  onDelete={(job) => void deleteJob(job)}
                  deletingJobId={deleteJobMutation.isPending ? deleteJobMutation.variables.job_id : null}
                />
              </>
            )}
          </CardContent>
        </Card>

        {/* 空の案内は画面に 1 つだけ: 評価が 1 件も無ければ「過去の評価」の案内、あれば選ぶまでこの案内（D-7494）。 */}
        {!currentJobId && recentJobsTotal > 0 ? (
          <Card className="min-w-0">
            <CardContent>
              <EmptyState
                title={t("qualityEvaluation.summary.emptyTitle")}
                hint={t("qualityEvaluation.summary.emptyHint")}
              />
            </CardContent>
          </Card>
        ) : null}

        {currentJobId ? (
          <Card className="min-w-0" role="region" aria-labelledby="quality-evaluation-progress">
            <CardHeader className="flex-row flex-wrap items-center justify-between gap-block">
              <CardTitle id="quality-evaluation-progress" className="flex items-center gap-action">
                <ListChecks size={16} className="text-accent-fg" aria-hidden />
                {t("qualityEvaluation.progress.title")}
              </CardTitle>
              {currentJob && running ? (
                <Button
                  type="button"
                  variant="secondary"
                  tone="danger"
                  icon={CircleStop}
                  loading={cancelling}
                  disabled={cancelling}
                  onClick={() => void cancelJob(currentJob)}
                >
                  {t("qualityEvaluation.action.cancel")}
                </Button>
              ) : null}
            </CardHeader>
            <CardContent>
              {currentJobQuery.isLoading ? (
                <LoadingState label={t("qualityEvaluation.progress.loading")} placement="job">
                  {/* 文言と経過時間の行の下を、進行の表示の形の Skeleton で覆う（#2510）。 */}
                  <ListSkeleton rows={2} />
                </LoadingState>
              ) : currentJobQuery.isError || !currentJob ? (
                <ErrorState
                  message={t("qualityEvaluation.error.load")}
                  onRetry={() => void currentJobQuery.refetch()}
                />
              ) : (
                <JobProgress
                  job={currentJob}
                  cancelling={cancelling}
                  error={
                    cancelJobMutation.error && cancelJobMutation.variables?.job_id === currentJobId
                      ? apiErrorMessage(cancelJobMutation.error, t("qualityEvaluation.error.cancel"))
                      : ""
                  }
                />
              )}
            </CardContent>
          </Card>
        ) : null}

        {finishedJob ? (
          <Card className="min-w-0" role="region" aria-labelledby="quality-evaluation-summary">
            <CardHeader className="flex-row flex-wrap items-center justify-between gap-block">
              <CardTitle id="quality-evaluation-summary">{t("qualityEvaluation.summary.title")}</CardTitle>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                icon={Download}
                loading={downloading === "results"}
                disabled={downloading === "template"}
                onClick={() =>
                  void downloadFile(
                    `/api/nl2sql/quality-evaluations/${encodeURIComponent(finishedJob.job_id)}/results.xlsx`,
                    "nl2sql_quality_evaluation.xlsx",
                    "results"
                  )
                }
              >
                {t("qualityEvaluation.action.download")}
              </Button>
            </CardHeader>
            <CardContent className="grid min-w-0">
              {downloading === "results" ? (
                // 結果の Excel は件数に比例して生成に数秒以上かかる。スピナーはボタンの loading が担う。
                <ProcessingIndicator
                  active
                  label={t("qualityEvaluation.progress.downloading")}
                  operationKey="quality-evaluation-download"
                  placement="action"
                  activityIcon="none"
                  testId="quality-evaluation-download-processing"
                />
              ) : null}
              {downloadError?.origin === "results" ? (
                <Banner severity="danger">{downloadError.message}</Banner>
              ) : null}
              {finishedJob.result_summary ? (
                <ResultSummary summary={finishedJob.result_summary} correctRate={finishedJob.correct_rate} />
              ) : (
                <EmptyState
                  title={t("qualityEvaluation.summary.emptyTitle")}
                  hint={t("qualityEvaluation.summary.noAttemptsHint")}
                />
              )}
            </CardContent>
          </Card>
        ) : null}

        {finishedJob?.result_summary ? (
          <Card className="min-w-0" role="region" aria-labelledby="quality-evaluation-details">
            <CardHeader>
              <CardTitle id="quality-evaluation-details">{t("qualityEvaluation.details.title")}</CardTitle>
            </CardHeader>
            <CardContent className="grid min-w-0">
              {resultsQuery.isError ? (
                <ErrorState
                  message={t("qualityEvaluation.error.load")}
                  onRetry={() => void resultsQuery.refetch()}
                />
              ) : !resultsQuery.data ? (
                <TimedLoadingState
                  label={t("qualityEvaluation.details.loading")}
                  operationKey={`quality-evaluation-results-${currentJobId}`}
                  placement="result"
                  testId="quality-evaluation-results-loading"
                >
                  <TableSkeleton columns={6} className="hidden md:block" />
                  <ListSkeleton rowClassName="h-[7rem]" className="md:hidden" />
                </TimedLoadingState>
              ) : (
                <>
                  {/* 件数は一覧の上の 1 か所（ListCount。#1891）。 */}
                  <ListToolbar
                    count={{
                      total: resultsQuery.data.total,
                      labels: listCountLabels(),
                      testId: "quality-evaluation-results-count",
                    }}
                  />
                  <ResultTable
                    results={resultsQuery.data.items}
                    sort={resultPages.sort}
                    onSortChange={resultPages.setSort}
                  />
                  <OffsetPagination
                    offset={resultPages.offset}
                    limit={resultPages.pageSize}
                    total={resultsQuery.data.total}
                    count={resultsQuery.data.items.length}
                    onPageChange={(page) => resultPages.setPage(page)}
                    onPageSizeChange={resultPages.setPageSize}
                    disabled={resultsQuery.isPlaceholderData}
                    ariaLabel={t("qualityEvaluation.pagination.resultsLabel")}
                    testId="quality-evaluation-results-pagination"
                  />
                </>
              )}
            </CardContent>
          </Card>
        ) : null}
      </PageBody>
    </>
  );
}

/** 過去の評価の表。行を選ぶと、保存済みの結果を下に出す。 */
function JobTable({
  paging,
  sort,
  onSortChange,
  currentJobId,
  onSelect,
  onDelete,
  deletingJobId,
}: {
  /** サーバーの 1 ページと、ページ送りの操作。 */
  paging: Pick<
    ServerPagedDataTableProps<QualityEvaluationJobSummary>,
    "page" | "onPageChange" | "onPageSizeChange" | "stale" | "paginationAriaLabel" | "paginationTestId"
  >;
  sort: DataTableSort;
  onSortChange: (sort: DataTableSort) => void;
  currentJobId: string;
  onSelect: (jobId: string) => void;
  onDelete: (job: QualityEvaluationJobSummary) => void;
  deletingJobId: string | null;
}) {
  return (
    <ServerPagedDataTable<QualityEvaluationJobSummary>
      ariaLabel={t("qualityEvaluation.recent.title")}
      {...paging}
      getRowKey={(job) => job.job_id}
      sort={sort}
      onSortChange={onSortChange}
      onRowClick={(job) => onSelect(job.job_id)}
      selectedRowKey={currentJobId || null}
      rowProps={(job) => ({
        "data-testid": `quality-evaluation-recent-job-${job.job_id}`,
      })}
      scrollAriaLabel={t("qualityEvaluation.recent.scrollRegion")}
      scrollTestId="quality-evaluation-recent-jobs-scroll-region"
      tableClassName="w-full"
      columns={[
        {
          key: "created_at",
          header: t("qualityEvaluation.recent.createdAt"),
          sortable: true,
          rowHeader: true,
          render: (job) => (
            <RowTitleButton
              title={formatDate(job.created_at)}
              // 狭い幅では列を畳み、業務プロファイル・状態・正解率を日時の下にまとめる。
              subtitle={
                <>
                  {profileRecordDisplayLabel(job)} · {statusLabel(job.status)}
                  {job.correct_rate == null
                    ? ""
                    : ` · ${t("qualityEvaluation.summary.correctRate")} ${formatPercent(job.correct_rate)}`}
                </>
              }
              wideFrom="lg"
              titleSize="inherit"
              href={evaluationJobHref(job.job_id)}
              current={job.job_id === currentJobId}
              aria-label={t("qualityEvaluation.recent.open", { time: formatDate(job.created_at) })}
              onClick={() => onSelect(job.job_id)}
            />
          ),
        },
        {
          key: "profile",
          header: t("qualityEvaluation.profile.label"),
          sortable: true,
          narrow: "hidden",
          wideFrom: "lg",
          className: "break-words",
          render: (job) => profileRecordDisplayLabel(job),
        },
        {
          key: "repeat_count",
          header: t("qualityEvaluation.repeat.label"),
          align: "right",
          narrow: "hidden",
          wideFrom: "lg",
          className: "tnum whitespace-nowrap",
          render: (job) => t("qualityEvaluation.recent.repeats", { count: job.repeat_count }),
        },
        {
          key: "status",
          header: t("qualityEvaluation.recent.status"),
          sortable: true,
          narrow: "hidden",
          className: "whitespace-nowrap",
          render: (job) => <StatusBadge variant={statusVariant(job.status)} label={statusLabel(job.status)} />,
        },
        {
          key: "case_count",
          header: t("qualityEvaluation.recent.cases"),
          sortable: true,
          align: "right",
          narrow: "hidden",
          className: "tnum whitespace-nowrap",
          render: (job) => t("qualityEvaluation.recent.caseCount", { count: job.case_count }),
        },
        {
          key: "correct_rate",
          header: t("qualityEvaluation.summary.correctRate"),
          sortable: true,
          align: "right",
          narrow: "hidden",
          className: "tnum whitespace-nowrap",
          render: (job) => formatPercent(job.correct_rate),
        },
        {
          key: "actor",
          header: t("qualityEvaluation.recent.actor"),
          narrow: "hidden",
          wideFrom: "lg",
          className: "break-words",
          render: (job) => actorName(job) ?? "—",
        },
        {
          key: "actions",
          header: t("qualityEvaluation.recent.actions"),
          align: "right",
          render: (job) => (
            <RowActionMenu
              ariaLabel={t("qualityEvaluation.action.rowActions", { time: formatDate(job.created_at) })}
              testId={`quality-evaluation-job-actions-${job.job_id}`}
              loading={deletingJobId === job.job_id}
              actions={[
                {
                  id: "delete",
                  label: t("qualityEvaluation.action.delete"),
                  icon: Trash2,
                  tone: "danger",
                  disabledReason: ACTIVE_STATUSES.has(job.status)
                    ? t("qualityEvaluation.action.deleteDisabled")
                    : undefined,
                  onSelect: () => onDelete(job),
                },
              ]}
            />
          ),
        },
      ]}
    />
  );
}

function JobProgress({
  job,
  cancelling,
  error,
}: {
  job: QualityEvaluationJobSummary;
  cancelling: boolean;
  /** 「中止」の失敗。見出しの行の直下に出す（messaging.md §10）。 */
  error: string;
}) {
  const active = ACTIVE_STATUSES.has(job.status);
  const attemptTimeoutSeconds = Math.round(Math.max(1, job.attempt_timeout_seconds || 0));
  const attemptTimedOut = qualityEvaluationAttemptTimedOut(job);
  const leaseExpired = qualityEvaluationLeaseExpired(job);
  const percentage = job.total_attempts
    ? Math.round((job.completed_attempts / job.total_attempts) * 100)
    : 0;
  return (
    <div className="grid min-w-0 gap-block">
      <div className="flex min-w-0 flex-wrap items-center gap-action">
        <StatusBadge variant={statusVariant(job.status)} label={statusLabel(job.status)} />
        <span className="text-sm font-semibold tabular-nums text-fg">
          {t("qualityEvaluation.progress.count", {
            completed: job.completed_attempts,
            total: job.total_attempts,
          })}
        </span>
      </div>
      <FormStatus tone="danger" message={error} />
      <ProcessingIndicator
        active={active}
        operationKey={job.job_id}
        startedAt={job.started_at ?? job.created_at}
        finishedAt={job.finished_at}
        label={t("qualityEvaluation.progress.processing")}
        finalLabel={statusLabel(job.status)}
        placement="job"
        testId="quality-evaluation-timing"
        // 「中止」の要求中は、そのボタンの loading がスピナーを出す（同じ処理のスピナーは 1 つ。#416）。
        activityIcon={cancelling ? "none" : "spinner"}
      />
      <div
        className="flex flex-wrap gap-x-block gap-y-text text-xs text-fg-muted"
        data-testid="quality-evaluation-job-diagnostics"
      >
        <span>{t("qualityEvaluation.progress.createdAt", { time: formatDate(job.created_at) })}</span>
        <span className="break-words">
          {t("qualityEvaluation.progress.profile", { profile: profileRecordDisplayLabel(job) })}
        </span>
        {actorName(job) ? (
          <span className="break-words">
            {t("qualityEvaluation.progress.actor", { actor: actorName(job) ?? "" })}
          </span>
        ) : null}
        <span>{t("qualityEvaluation.progress.attemptTimeout", { seconds: attemptTimeoutSeconds })}</span>
        {job.status === "running" ? (
          <span data-testid="quality-evaluation-running-attempts">
            {t("qualityEvaluation.progress.runningAttempts", {
              running: job.running_attempts?.length ?? 0,
              limit: Math.max(1, job.concurrency ?? 1),
            })}
          </span>
        ) : null}
      </div>
      {/* 実行状況の案内（失敗・中止と、試行の時間切れ・処理の停止）は 1 つの枠（messaging.md §3.4.3。#5192）。
          role は枠の 1 か所だけ（入れ物に重ねない）。 */}
      <CombinedBanner
        testId="quality-evaluation-progress-notice"
        items={[
          job.error_message
            ? {
                id: "error",
                severity: job.status === "cancelled" ? "info" : "danger",
                title: statusLabel(job.status),
                children: job.error_message,
              }
            : null,
          attemptTimedOut
            ? {
                id: "attempt-timed-out",
                severity: "warning",
                title: t("qualityEvaluation.progress.attemptTimedOutTitle"),
                children: t("qualityEvaluation.progress.attemptTimedOutHint", { seconds: attemptTimeoutSeconds }),
              }
            : leaseExpired
              ? {
                  id: "lease-expired",
                  severity: "warning",
                  title: t("qualityEvaluation.progress.leaseExpiredTitle"),
                  children: t("qualityEvaluation.progress.leaseExpiredHint"),
                }
              : null,
        ]}
      />
      <div
        data-surface-tint="neutral"
        className="h-2 overflow-hidden rounded-full bg-surface-hover"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={job.total_attempts}
        aria-valuenow={job.completed_attempts}
        aria-label={t("qualityEvaluation.progress.title")}
      >
        <div
          className="h-full rounded-full bg-accent-emphasis transition-[width] duration-300"
          style={{ width: `${percentage}%` }}
        />
      </div>
      <div className="grid grid-cols-2 gap-block lg:grid-cols-4">
        <MetricTile
          label={t("qualityEvaluation.progress.currentCase")}
          // 評価ケースの ID は等幅（#5522）。
          value={job.current_case_id ? <span className="break-all font-mono">{job.current_case_id}</span> : "—"}
        />
        <MetricTile
          label={t("qualityEvaluation.progress.currentRepeat")}
          value={job.current_repetition ? `${job.current_repetition} / ${job.repeat_count}` : "—"}
        />
        <MetricTile label={t("qualityEvaluation.progress.success")} value={job.success_count} />
        <MetricTile label={t("qualityEvaluation.progress.errors")} value={job.error_count} />
      </div>
    </div>
  );
}

function ResultSummary({
  summary,
  correctRate,
}: {
  summary: QualityEvaluationResultSummary;
  correctRate?: number | null;
}) {
  return (
    <div className="grid min-w-0 gap-block" data-testid="quality-evaluation-result-summary">
      <StatusBadge
        variant={summary.error_count ? "warning" : "success"}
        label={t("qualityEvaluation.summary.errors", { count: summary.error_count })}
        className="justify-self-start"
      />
      <div className="grid grid-cols-2 gap-block lg:grid-cols-4">
        <MetricTile label={t("qualityEvaluation.summary.correctRate")} value={formatPercent(correctRate)} />
        <MetricTile
          label={t("qualityEvaluation.summary.successRate")}
          value={formatPercent(summary.generation_success_rate)}
        />
        <MetricTile
          label={t("qualityEvaluation.summary.consistency")}
          value={formatPercent(summary.normalized_sql_consistency)}
        />
      </div>
      <div className="space-y-action">
        <div className="text-xs font-medium text-fg-muted">
          {t("qualityEvaluation.summary.verdicts")}
        </div>
        <div className="flex flex-wrap gap-action">
          <VerdictBadge verdict="correct" count={summary.correct} />
          <VerdictBadge verdict="incorrect" count={summary.incorrect} />
          <VerdictBadge verdict="uncertain" count={summary.uncertain} />
          <VerdictBadge verdict="not_analyzed" count={summary.not_analyzed} />
        </div>
      </div>
    </div>
  );
}

/**
 * ケース別結果の列。並べ替えはサーバー側（#7461）。既定は評価の Excel の行の順で、どの列でも表せないので、見出しの矢印なしから
 * 始める。
 */
const RESULT_COLUMNS: Array<DataTableColumn<QualityEvaluationResult>> = [
  {
    key: "case",
    header: t("qualityEvaluation.details.case"),
    sortable: true,
    className: "max-w-56 py-frame align-top",
    render: (result) => (
      <div className="space-y-text">
        <div className="break-all font-mono font-semibold text-fg">{result.case_id}</div>
        {/* 結果の行には詳細が無いので、質問は省略せずに折り返す（decisions-lists-chat.md。#6320）。 */}
        <QuestionText value={result.question} variant="compact" maxLines={0} className="text-fg-muted" />
      </div>
    ),
  },
  {
    key: "repetition",
    header: t("qualityEvaluation.details.repetition"),
    sortable: true,
    className: "whitespace-nowrap py-frame align-top text-fg-muted",
    render: (result) => `#${result.repetition_no}`,
  },
  {
    key: "expectedSql",
    header: t("qualityEvaluation.details.expectedSql"),
    className: "max-w-72 py-frame align-top",
    render: (result) => <SqlBlock sql={result.expected_sql} label={t("qualityEvaluation.details.expectedSql")} />,
  },
  {
    key: "generatedSql",
    header: t("qualityEvaluation.details.generatedSql"),
    className: "max-w-72 py-frame align-top",
    render: (result) => <SqlBlock sql={result.generated_sql} error={result.generation_error} label={t("qualityEvaluation.details.generatedSql")} />,
  },
  {
    key: "judgement",
    header: t("qualityEvaluation.details.judgement"),
    sortable: true,
    className: "max-w-64 py-frame align-top",
    render: (result) => <ResultJudgement result={result} showAnalysis={false} />,
  },
  {
    key: "elapsed",
    header: t("qualityEvaluation.details.elapsed"),
    sortable: true,
    className: "whitespace-nowrap py-frame align-top text-fg-muted",
    render: (result) => formatElapsed(result.total_elapsed_ms),
  },
];
const RESULT_SORT_KEYS = RESULT_COLUMNS.filter((column) => column.sortable).map((column) => column.key);

function ResultTable({
  results,
  sort,
  onSortChange,
}: {
  results: QualityEvaluationResult[];
  sort: DataTableSort | null;
  onSortChange: (sort: DataTableSort) => void;
}) {
  return (
    <>
      {/* 高さは固定の 30.5rem（className。page-archetypes.md の例外「LLM 判定の結果明細」。#4636）。 */}
      {/* eslint-disable-next-line design-system/list-height -- 固定の高さの例外（className の max-h） */}
      <DataTable
        columns={RESULT_COLUMNS}
        rows={results}
        sort={sort}
        onSortChange={onSortChange}
        getRowKey={(result) => result.result_id}
        renderRowDetail={(result) =>
          hasResultAnalysis(result) ? (
            <div className="pb-action">
              <ResultAnalysisDetails result={result} />
            </div>
          ) : null
        }
        tableClassName="w-full min-w-[74rem]"
        className="hidden max-h-[30.5rem] md:block"
        scrollAriaLabel={t("qualityEvaluation.details.scrollRegion")}
        scrollTestId="quality-evaluation-results-table"
        stickyHeader
      />
      {/* ケース別結果の md 未満のカード（同じ例外の固定の高さ）。 */}
      {/* eslint-disable-next-line design-system/list-height -- 固定の高さの例外（LLM 判定の結果明細） */}
      <div
        className="grid max-h-[37.5rem] min-w-0 gap-block overflow-auto pr-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring md:hidden"
        role="region"
        aria-label={t("qualityEvaluation.details.scrollRegion")}
        tabIndex={0}
        data-testid="quality-evaluation-results-cards-scroll-region"
      >
        {results.map((result) => (
          <article key={result.result_id} className="grid min-w-0 gap-block rounded-lg border border-border p-frame">
            <div className="flex min-w-0 flex-wrap items-start justify-between gap-action">
              <div className="min-w-0 space-y-text">
                <h3 className="break-all font-mono font-semibold text-fg">{result.case_id}</h3>
                {/* 表と同じく、詳細が無いので質問は省略せずに折り返す（#6320）。 */}
                <QuestionText value={result.question} variant="compact" maxLines={0} className="text-fg-muted" />
              </div>
              <VerdictBadge verdict={result.verdict} />
            </div>
            <div className="text-xs font-medium text-fg-muted">
              #{result.repetition_no} / {formatElapsed(result.total_elapsed_ms)}
            </div>
            <div className="space-y-text">
              <div className="text-xs font-medium text-fg-muted">
                {t("qualityEvaluation.details.expectedSql")}
              </div>
              <SqlBlock sql={result.expected_sql} label={t("qualityEvaluation.details.expectedSql")} />
            </div>
            <div className="space-y-text">
              <div className="text-xs font-medium text-fg-muted">
                {t("qualityEvaluation.details.generatedSql")}
              </div>
              <SqlBlock sql={result.generated_sql} error={result.generation_error} label={t("qualityEvaluation.details.generatedSql")} />
            </div>
            <ResultJudgement result={result} />
          </article>
        ))}
      </div>
    </>
  );
}

function ResultJudgement({
  result,
  showAnalysis = true,
}: {
  result: QualityEvaluationResult;
  showAnalysis?: boolean;
}) {
  const hasAnalysis = hasResultAnalysis(result);
  return (
    <div className="grid min-w-0 gap-action">
      <ResultJudgementSummary result={result} />
      {showAnalysis && hasAnalysis ? <ResultAnalysisDetails result={result} /> : null}
    </div>
  );
}

function ResultJudgementSummary({ result }: { result: QualityEvaluationResult }) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-action">
        <VerdictBadge verdict={result.verdict} />
        {result.judge ? (
          <span className="text-xs tabular-nums text-fg-muted">
            {Math.round(result.judge.confidence * 100)}%
          </span>
        ) : null}
        <StatusBadge
          variant={
            !result.deterministic_analysis.is_safe
              ? "danger"
              : result.deterministic_analysis.safety_checked === false
                ? "neutral"
                : "success"
          }
          label={t(
            !result.deterministic_analysis.is_safe
              ? "qualityEvaluation.details.unsafe"
              : result.deterministic_analysis.safety_checked === false
                ? "qualityEvaluation.details.safetySkipped"
                : "qualityEvaluation.details.safe"
          )}
        />
      </div>
      {result.judge?.summary ? (
        <p className="break-words text-xs leading-5 text-fg">{result.judge.summary}</p>
      ) : null}
    </>
  );
}

function ResultAnalysisDetails({ result }: { result: QualityEvaluationResult }) {
  const errors = [result.generation_error, result.judge_error].filter(Boolean);
  return (
    <Disclosure
      variant="plain"
      size="sm"
      summary={t("qualityEvaluation.details.analysis")}
      summaryClassName="text-accent-fg"
      summaryProps={{ "data-testid": "quality-evaluation-analysis-toggle" }}
    >
      <div
        data-surface-tint="neutral"
        className="grid min-w-0 gap-action rounded-md bg-surface-hover p-frame text-fg-muted"
        data-testid="quality-evaluation-analysis-detail"
      >
        <AnalysisList
          label={t("qualityEvaluation.details.differences")}
          items={result.judge?.differences ?? []}
        />
        <AnalysisList
          label={t("qualityEvaluation.details.risks")}
          items={[...(result.judge?.risks ?? []), ...result.deterministic_analysis.risk_findings]}
        />
        {result.judge?.correction_suggestion ? (
          <div className="space-y-text">
            <div className="font-medium text-fg">
              {t("qualityEvaluation.details.suggestion")}
            </div>
            <p className="break-words">{result.judge.correction_suggestion}</p>
          </div>
        ) : null}
        <AnalysisList label={t("qualityEvaluation.details.error")} items={errors} danger />
      </div>
    </Disclosure>
  );
}

function hasResultAnalysis(result: QualityEvaluationResult) {
  return Boolean(
    result.judge ||
      result.generation_error ||
      result.judge_error ||
      result.deterministic_analysis.risk_findings.length
  );
}

function AnalysisList({
  label,
  items,
  danger = false,
}: {
  label: string;
  items: string[];
  danger?: boolean;
}) {
  if (!items.length) return null;
  return (
    <div className="space-y-text">
      <div className={`font-medium ${danger ? "text-danger-fg" : "text-fg"}`}>{label}</div>
      <ul className="list-disc space-y-text pl-5">
        {items.map((item, index) => (
          <li key={`${index}-${item}`} className="break-words">
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** スクロールする SQL の表示。キーボードで届くよう focus 可能にし、`label`（列の名前）で読み上げる（WCAG 2.1.1。#6293）。 */
function SqlBlock({ sql, error, label }: { sql: string; error?: string; label: string }) {
  if (!sql) {
    return (
      <span className={`break-words text-xs ${error ? "text-danger-fg" : "text-fg-muted"}`}>
        {error || "-"}
      </span>
    );
  }
  return (
    // eslint-disable-next-line design-system/restricted-syntax -- CodeBlock の例外（#7509）。表のセルの中の短い SQL なので、行が高くならない低い枠にする。
    <pre tabIndex={0} role="region" aria-label={label} data-surface-tint="neutral" className="max-h-32 min-w-0 overflow-auto whitespace-pre-wrap break-all rounded-md bg-surface-hover p-action font-mono text-xs leading-5 text-fg">
      {sql}
    </pre>
  );
}

function VerdictBadge({
  verdict,
  count,
}: {
  verdict: QualityEvaluationVerdict;
  count?: number;
}) {
  return (
    <StatusBadge
      variant={verdictVariant(verdict)}
      label={`${verdictLabel(verdict)}${count === undefined ? "" : ` ${count}`}`}
    />
  );
}

/** 評価を実行した利用者（記録が無ければ null、削除済みは「（削除済みのユーザー）」）。 */
function actorName(job: Pick<QualityEvaluationJobSummary, "actor_display_name">): string | null {
  return job.actor_display_name === "" ? deletedUserLabel() : (job.actor_display_name ?? null);
}

function statusLabel(status: QualityEvaluationStatus) {
  return t(`qualityEvaluation.status.${status}`);
}

function statusVariant(status: QualityEvaluationStatus) {
  if (status === "completed") return "success" as const;
  if (status === "completed_with_errors") return "warning" as const;
  if (status === "failed") return "danger" as const;
  if (status === "running") return "info" as const;
  return "neutral" as const;
}

function verdictLabel(verdict: QualityEvaluationVerdict) {
  return t(`qualityEvaluation.verdict.${verdict}`);
}

function verdictVariant(verdict: QualityEvaluationVerdict) {
  if (verdict === "correct") return "success" as const;
  if (verdict === "incorrect") return "danger" as const;
  if (verdict === "uncertain") return "warning" as const;
  return "neutral" as const;
}

function formatPercent(value: number | null | undefined) {
  return value == null ? "—" : `${Math.round(value * 100)}%`;
}

function formatDate(value: string) {
  return formatDisplayDateTime(value, DISPLAY_DATE_TIME, value);
}

/** Excel の検証の結果。誤りがあれば行・列・内容の表、無ければ読み込んだケースのプレビュー（RAG の品質評価と同じ。D-7500）。 */
function ImportedCases({ result }: { result: QualityEvaluationImportResult }) {
  if (result.error_count > 0) {
    return (
      <div className="grid min-w-0 gap-action" data-testid="quality-evaluation-import-errors">
        <FileImportIssues
          fileName={result.file_name}
          issues={result.errors.map((issue) => ({ location: importIssueLocation(issue), message: issue.message }))}
          count={result.error_count}
          hint={t("qualityEvaluation.import.fixErrors")}
        />
      </div>
    );
  }
  return (
    <div className="grid min-w-0 gap-action" data-testid="quality-evaluation-import-ready">
      <FormStatus
        tone="success"
        message={t("qualityEvaluation.import.ready", { file: result.file_name, total: result.cases.length })}
      />
      <DataTable
        ariaLabel={t("qualityEvaluation.import.previewLabel")}
        scrollAriaLabel={t("qualityEvaluation.import.previewLabel")}
        rows={result.cases}
        getRowKey={(item) => item.case_id}
        rowProps={() => ({ className: INFORMATION_TABLE_ROW_CLASS })}
        stickyHeader
        visibleRows={INFORMATION_TABLE_VISIBLE_ROWS}
        tableClassName="w-full text-sm"
        columns={[
          {
            key: "row",
            header: t("qualityEvaluation.import.column.row"),
            className: "tnum whitespace-nowrap text-fg-muted",
            render: (item) => item.excel_row,
          },
          {
            key: "case",
            header: t("qualityEvaluation.import.column.caseId"),
            className: "break-words text-fg-muted",
            narrow: "summary",
            render: (item) => item.case_id,
          },
          {
            key: "question",
            header: t("qualityEvaluation.import.column.question"),
            rowHeader: true,
            className: "break-words font-medium text-fg",
            render: (item) => item.question,
          },
          {
            key: "expected_sql",
            header: t("qualityEvaluation.details.expectedSql"),
            className: "whitespace-pre-wrap break-words text-xs text-fg-muted",
            narrow: "summary",
            render: (item) => item.expected_sql,
          },
        ]}
      />
    </div>
  );
}

function importIssueLocation({ row, column }: QualityEvaluationImportResult["errors"][number]) {
  if (row === null) return t("qualityEvaluation.import.issue.file");
  return column
    ? t("qualityEvaluation.import.issue.rowColumn", { row, column })
    : t("qualityEvaluation.import.issue.row", { row });
}

function validationMessage(
  code: QualityEvaluationValidationCode,
  capabilities?: QualityEvaluationCapabilities
) {
  if (code === "profile_required") return t("qualityEvaluation.profile.required");
  if (code === "file_required") return t("qualityEvaluation.file.required");
  if (code === "file_extension") return t("qualityEvaluation.file.invalidExtension");
  if (code === "file_size") {
    return t("qualityEvaluation.file.tooLarge", {
      size: Math.floor((capabilities?.limits.max_file_bytes ?? 10 * 1024 * 1024) / 1024 / 1024),
    });
  }
  return t("qualityEvaluation.repeat.invalid");
}

function qualityEvaluationStartErrorMessage(cause: unknown) {
  if (cause instanceof ApiError) return cause.messages.join(" ");
  if (cause instanceof Error && cause.message) return cause.message;
  return t("qualityEvaluation.error.start");
}
