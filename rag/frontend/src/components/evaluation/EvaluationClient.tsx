import {
  MessageText,
  InfoChip,
  PageBody,
  PageHeader,
  Banner,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DataTable,
  Disclosure,
  FormGrid,
  ProcessingIndicator,
  Skeleton,
  StatusBadge,
  Switch,
  TabPanel,
  Tabs,
  TimedLoadingState,
  useConfirm,
  ListToolbar,
  SearchableSelectField,
  SelectField,
  PagedDataTable,
  PAGE_SIZE_OPTIONS,
  INFORMATION_TABLE_VISIBLE_ROWS,
  RadioOptionGroup,
} from "@production-ready/ui";
import {
  BarChart3,
  CheckCircle2,
  ClipboardCheck,
  Download,
  Minus,
  Settings2,
  TrendingDown,
  TrendingUp,
  XCircle,
} from "lucide-react";
import { type FormEvent, type ReactNode, createContext, useContext, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";

import { listCountProps, useClientListPaging } from "@/lib/list-paging";
import { paginationLabels } from "@/lib/pagination-labels";
import { DataLoadFailure } from "@/components/DataLoadStates";
import { EmptyState } from "@/components/StateViews";
import {
  SearchAnswerProfileSelect,
  SearchAnswerProfileSelectSkeleton,
} from "@/components/search-answer-profiles/SearchAnswerProfileSelect";
import {
  api,
  ApiError,
  EVALUATION_ANSWER_MODES,
  type EvaluationAnswerMode,
  type EvaluationJob,
  type EvaluationJobStatus,
  type EvaluationAnswerJudgement,
  type EvaluationCaseResult,
  type EvaluationCategorySummary,
  type EvaluationGroupSummary,
  type EvaluationVerdictReading,
  type EvaluationImportResult,
  type EvaluationMetricName,
  type EvaluationMetrics,
} from "@/lib/api";
import { saveDownloadedFile } from "@/lib/download";
import { t } from "@/lib/i18n";
import { isNullableString, useWorkspaceState } from "@/lib/workspace-state";
import {
  evaluationJobListQueryKey,
  useCancelEvaluationJob,
  useEvaluationJob,
  useEvaluationSettings,
  useImportEvaluationCases,
  useAllSearchAnswerProfiles,
  useSubmitRunEvaluationJob,
} from "@/lib/queries";
import { APP_ROUTES } from "@/lib/routes";
import { toast } from "@/lib/toast";

import {
  evaluationAnswerModeLabel,
  evaluationCaseErrorSummary,
  evaluationHistoryProfileLabel,
  evaluationJobShownResult,
  isEvaluationJobActive,
  isEvaluationJobId,
} from "./evaluation-job";
import {
  buildEvaluationCaseLabels,
  evaluationCaseRowLabel,
  evaluationEvidenceSummary,
  type EvaluationCaseLabel,
  type EvaluationCaseLabels,
} from "./evaluation-input";
import {
  comparisonRows,
  EVALUATION_PERSPECTIVES,
  formatMetricDelta,
  isPerspectiveShown,
  LOWER_IS_BETTER_METRICS,
  type ComparisonDirection,
  type EvaluationComparisonRow,
  STANDARD_ANSWER_METRICS,
  failureReasonLabel,
  formatMetricValue,
  metricCaseCount,
  metricDescription,
  metricLabel,
  referenceMetricLabel,
  EVALUATION_REFERENCE_METRICS,
  metricValue,
  orderedThresholdEntries,
  perspectiveDescription,
  perspectiveLabel,
  suiteLabel,
} from "./evaluation-metrics";
import {
  EvaluationJobError,
  EvaluationJobLoading,
  EvaluationJobPanel,
  EvaluationResultSkeleton,
} from "./EvaluationJobPanel";
import { testsetApi } from "@/lib/testset-api";
import { searchableSelectLabels } from "@/lib/searchable-select-labels";
import { TestSetTab } from "./testsets/TestSetTab";
import { EvaluationHistory } from "./EvaluationHistory";
import {
  EVALUATION_UPLOAD_ID,
  EvaluationRequestUpload,
  evaluationUploadSelectionError,
} from "./EvaluationRequestUpload";

const ResultExportContext = createContext<{
  jobId: string;
  hasSourceWorkbook: boolean;
  input: EvaluationImportResult | null;
  profileName: string | null;
  compareProfileName: string | null;
} | null>(null);

const COMPARE_SWITCH_ID = "evaluation-compare-switch";
const COMPARE_PROFILE_ID = "evaluation-compare-profile";
/** アップロードの上限（backend の `EVALUATION_EXCEL_MAX_ROWS` / `_BYTES`。検証の前の案内に出す）。 */
const EVALUATION_EXCEL_MAX_ROWS = 200;
const EVALUATION_EXCEL_MAX_MEGABYTES = 10;
const PAGE_TABS_PREFIX = "evaluation-page";
type PageTab = "run" | "testsets";

/**
 * 品質評価（改善・運用 › 品質評価。#2065）。評価する検索・回答プロファイル（必須）と評価リクエストの Excel
 * （テンプレートのダウンロード・アップロード・検証）を条件に評価を実行し、評価の基準は設定の既定を
 * 表示だけする。評価は job で動き（#390）、結果は Excel の行（質問・期待する根拠）に合わせて出す。
 */
export function EvaluationClient() {
  // 既存 URL は保ち、テストセットの作成を直接開ける（#4396）。
  const [searchParams, setSearchParams] = useSearchParams();
  const pageTab: PageTab = searchParams.get("tab") === "testsets" ? "testsets" : "run";
  const changePageTab = (value: string) => {
    const next = new URLSearchParams(searchParams);
    if (value === "testsets") next.set("tab", "testsets");
    else next.delete("tab");
    setSearchParams(next, { replace: true });
  };
  const runMutation = useSubmitRunEvaluationJob();
  const importMutation = useImportEvaluationCases();
  const settingsQuery = useEvaluationSettings();
  // 表示する評価（#4811）。正本は URL の `job`（別のブラウザー・共有のリンクから開ける）。URL に無ければ、
  // 同じタブで続ける便利さとして作業状態の job id（#390）を使う。開くだけで評価を送り直さない。
  const urlJobId = searchParams.get("job");
  const openJob = (jobId: string) => {
    const next = new URLSearchParams(searchParams);
    next.set("job", jobId);
    next.delete("tab");
    setSearchParams(next);
  };
  const runJob = useEvaluationJobState(urlJobId, openJob);
  // 評価の条件（プロファイル・検証した Excel）は、ページを行き来しても再読込しても残す
  // （workspace-state.md）。選んだファイルそのものはメモリだけに持つ（プロファイルを変えたら検証し直す）。
  const [profileId, setProfileId] = useWorkspaceState<string | null>(
    "evaluation.profileId",
    null,
    isNullableString
  );
  const [importResult, setImportResult] = useWorkspaceState<EvaluationImportResult | null>(
    "evaluation.import",
    null,
    isImportResult
  );
  const [runInputSnapshot, setRunInputSnapshot] = useWorkspaceState<EvaluationImportResult | null>(
    "evaluation.runInput", null, isImportResult
  );
  // 実行した評価のケースの見出し（結果の表の質問・期待する根拠）。Excel を差し替えても結果と合う。
  const [runCaseLabels, setRunCaseLabels] = useWorkspaceState<EvaluationCaseLabels>(
    "evaluation.runCaseLabels",
    {},
    isCaseLabels
  );
  // 見出し・実行時の入力・名前をどの評価のものとして残したか（#4811）。一覧・URL で別の評価を開いたら
  // 使わない（質問の本文は job に保存しないので、別の評価のケースは「N 行目」で出す。#4107）。
  const [runLabelsJobId, setRunLabelsJobId] = useWorkspaceState<string>(
    "evaluation.runLabelsJobId",
    "",
    isEvaluationJobId
  );
  // 検索・回答プロファイルでも評価して比較するか（#2402）。条件と同じく作業状態に残す。
  const [compareEnabled, setCompareEnabled] = useWorkspaceState<boolean>(
    "evaluation.compareEnabled",
    false,
    isBoolean
  );
  const [compareProfileId, setCompareProfileId] = useWorkspaceState<string | null>(
    "evaluation.compareProfileId",
    null,
    isNullableString
  );
  // 実行した評価の比べたプロファイルの名前（結果の見出し。条件を変えても結果と合う）。
  const [runProfileName, setRunProfileName] = useWorkspaceState<string | null>(
    "evaluation.runProfileName",
    null,
    isNullableString
  );
  const [runCompareName, setRunCompareName] = useWorkspaceState<string | null>(
    "evaluation.runCompareName",
    null,
    isNullableString
  );
  const [compareError, setCompareError] = useState<string | null>(null);
  const profilesQuery = useAllSearchAnswerProfiles({ status: "ACTIVE" });
  const profiles = profilesQuery.data?.items ?? [];
  // 選んだファイル（プロファイルを変えたときに検証し直す）。再読込の後は無い（検証の結果だけが残る）。
  const [file, setFile] = useState<File | null>(null);
  const importSequence = useRef(0);
  const [fileName, setFileName] = useState<string | null>(importResult?.file_name ?? null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [runError, setRunError] = useState("");
  const [templateDownloading, setTemplateDownloading] = useState(false);
  const [templateError, setTemplateError] = useState<string | null>(null);

  const runActive = runMutation.isPending || isEvaluationJobActive(runJob.job);
  const validating = importMutation.isPending;
  // プロファイルを変えた後の検証の結果は、期待する根拠のファイル名の照合が変わるため使えない。
  const savedTestsetId = searchParams.get("testset");
  const testsets = useQuery({ queryKey: ["testsets"], queryFn: testsetApi.list, enabled: pageTab === "run" && Boolean(savedTestsetId) });
  const selectedSet = useQuery({ queryKey: ["testset", savedTestsetId], queryFn: () => testsetApi.get(savedTestsetId!), enabled: Boolean(savedTestsetId && savedTestsetId !== "choose") });
  const preparedSet = useQuery({ queryKey: ["testset-prepared", savedTestsetId, selectedSet.data?.revision, profileId], queryFn: () => testsetApi.prepare(savedTestsetId!, selectedSet.data!.revision, profileId!), enabled: Boolean(savedTestsetId && selectedSet.data && profileId) });
  const [answerModelId, setAnswerModelId] = useWorkspaceState<string>("evaluation.answerModelId", "", (value): value is string => typeof value === "string");
  // 回答の方法（#5340）。既定は MCP の `rag_chat` と同じ経路（チャット）。
  const [answerMode, setAnswerMode] = useWorkspaceState<EvaluationAnswerMode>("evaluation.answerMode", "chat", isAnswerMode);
  const models = useQuery({ queryKey: ["evaluation-models"], queryFn: api.listEvaluationModels, enabled: pageTab === "run" });
  const importStale =
    importResult !== null && importResult.search_answer_profile_id !== profileId;
  const shownResult = savedTestsetId ? preparedSet.data ?? null : importStale ? null : importResult;
  const uploadNotice = validating
    ? null
    : fileName && !profileId
      ? t("evaluation.import.needsKnowledgeBase")
      : importStale && !file
        ? t("evaluation.import.staleKnowledgeBase")
        : null;

  const validate = (target: File, id: string) => {
    importSequence.current += 1;
    const sequence = importSequence.current;
    setUploadError(null);
    setRunError("");
    importMutation.mutate(
      { file: target, searchAnswerProfileId: id },
      {
        // 検証中に別のファイル・プロファイルに変えたときは、前の結果を捨てる。
        onSuccess: (result) => {
          if (sequence !== importSequence.current) return;
          setImportResult(result);
        },
        onError: (error) => {
          if (sequence !== importSequence.current) return;
          setImportResult(null);
          setUploadError(error instanceof ApiError ? error.message : t("evaluation.import.error"));
        },
      }
    );
  };

  const selectFiles = (files: File[]) => {
    const selectionError = evaluationUploadSelectionError(files);
    if (selectionError) {
      setUploadError(selectionError);
      return;
    }
    const [selected] = files;
    if (!selected) return;
    setFile(selected);
    setFileName(selected.name);
    setImportResult(null);
    if (profileId) validate(selected, profileId);
    else setUploadError(null);
  };

  const changeProfile = (id: string) => {
    importSequence.current += 1;
    setProfileId(id);
    setProfileError(null);
    if (compareProfileId === id) setCompareProfileId(null);
    if (file) validate(file, id);
  };

  const downloadTemplate = async () => {
    setTemplateError(null);
    setTemplateDownloading(true);
    try {
      saveDownloadedFile(await api.downloadEvaluationTemplate(profileId));
      toast.success(t("evaluation.import.templateDone"));
    } catch (error) {
      setTemplateError(
        error instanceof ApiError ? error.message : t("evaluation.import.templateError")
      );
    } finally {
      setTemplateDownloading(false);
    }
  };

  const runEvaluation = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (runActive || validating) return;
    // 未選択・未検証・誤りは、押したときに欄の直下へ出し、画面の並び順で最初の欄へ移す（#541）。
    const nextProfileError = profileId
      ? null
      : t("evaluation.knowledgeBaseScope.required");
    const nextUploadError = savedTestsetId ? (!preparedSet.data ? t("evaluation.testsets.choose") : null) : !fileName
      ? t("evaluation.import.required")
      : !shownResult
        ? importStale && !file
          ? t("evaluation.import.staleKnowledgeBase")
          : profileId
            ? (uploadError ?? t("evaluation.import.required"))
            : null
        : shownResult.error_count > 0
          ? t("evaluation.import.fixErrors")
          : null;
    const nextCompareError =
      compareEnabled && (!compareProfileId || compareProfileId === profileId)
        ? t("evaluation.compare.profileRequired")
        : null;
    setProfileError(nextProfileError);
    setUploadError(nextUploadError);
    setCompareError(nextCompareError);
    if (nextProfileError) {
      document.getElementById("evaluation-profile")?.focus();
      return;
    }
    if (nextUploadError || !shownResult) {
      document.getElementById(EVALUATION_UPLOAD_ID)?.focus();
      return;
    }
    if (nextCompareError) {
      document.getElementById(COMPARE_PROFILE_ID)?.focus();
      return;
    }
    if (!profileId) return;
    const compareId = compareEnabled ? compareProfileId : null;
    setRunError("");
    runMutation.reset();
    try {
      const job = await runMutation.mutateAsync({
        cases: savedTestsetId ? [] : shownResult.cases,
        ...(savedTestsetId && selectedSet.data ? { testset_id: savedTestsetId, testset_revision: selectedSet.data.revision } : {}),
        ...(answerModelId ? { answer_model_id: answerModelId } : {}),
        answer_mode: answerMode,
        search_answer_profile_id: profileId,
        ...(!savedTestsetId && shownResult.source_workbook_id ? { source_workbook_id: shownResult.source_workbook_id } : {}),
        ...(compareId ? { compare_search_answer_profile_id: compareId } : {}),
      });
      setRunCaseLabels(buildEvaluationCaseLabels(shownResult));
      setRunLabelsJobId(job.job_id);
      setRunInputSnapshot(shownResult);
      setRunProfileName(profiles.find((profile) => profile.id === profileId)?.name ?? profileId);
      setRunCompareName(
        compareId ? (profiles.find((profile) => profile.id === compareId)?.name ?? compareId) : null
      );
      runJob.start(job);
      toast.info(t("evaluation.toast.started"));
    } catch (error) {
      setRunError(error instanceof ApiError ? error.message : t("evaluation.error.run"));
    }
  };

  if (pageTab === "testsets") return <TestSetTab />;

  return (
    <div>
      <PageHeader
        wide
        title={t("nav.evaluation")}
        subtitle={t("evaluation.subtitle")}
        tabs={
          <Tabs
            idPrefix={PAGE_TABS_PREFIX}
            ariaLabel={t("evaluation.tabs.label")}
            value={pageTab}
            onChange={changePageTab}
            items={[
              { id: "run", label: t("evaluation.tabs.run") },
              { id: "testsets", label: t("evaluation.tabs.testsets") },
            ]}
          />
        }
      />
      <PageBody wide>
        <TabPanel id="run" value={pageTab} idPrefix={PAGE_TABS_PREFIX} className="grid min-w-0 gap-4">
        {/* 評価の基準をコンパクトな 1 行帯で示し、条件フォームと過去の評価へすぐ到達できる順にする（#3295・#6114）。 */}
        <SuiteSummary query={settingsQuery} />
        <Card className="min-w-0" data-testid="evaluation-conditions">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ClipboardCheck size={16} className="text-accent-fg" aria-hidden />
              {t("evaluation.conditions.title")}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form
              className="grid min-w-0 gap-4"
              aria-label={t("evaluation.conditions.title")}
              noValidate
              onSubmit={(event) => void runEvaluation(event)}
            >
              <FormGrid>
                <div className="min-w-0" data-testid="evaluation-profile">
                  {profilesQuery.isPending ? (
                    <TimedLoadingState
                      label={t("searchAnswerProfiles.loading")}
                      operationKey="evaluation-profiles-load"
                    >
                      <SearchAnswerProfileSelectSkeleton />
                    </TimedLoadingState>
                  ) : <>
                    {(!profilesQuery.isError || profilesQuery.data) ? <SearchAnswerProfileSelect
                      id="evaluation-profile"
                      items={profiles}
                      value={profileId}
                      onChange={changeProfile}
                      disabled={runActive}
                      error={profileError ?? undefined}
                    /> : null}
                    {profilesQuery.isError ? (
                    // 候補を読み取れなかったことを、候補なしと分けて再試行と一緒に出す（#4222）。
                    <DataLoadFailure
                      error={profilesQuery.error}
                      fallback={t("evaluation.compare.profilesLoadError")}
                      onRetry={() => void profilesQuery.refetch()}
                      layout="field"
                      testId="evaluation-profiles-load-failed"
                    />
                    ) : null}
                  </>}
                  <p className="mt-1 text-xs text-fg-muted">{t("evaluation.knowledgeBaseScope.helper")}</p>
                </div>

                <SelectField width="lg" id="evaluation-input-source" label={t("evaluation.testsets.runData")} value={savedTestsetId ? "saved" : "excel"} disabled={runActive} options={[{ value: "excel", label: t("evaluation.testsets.inputExcel") }, { value: "saved", label: t("evaluation.testsets.inputSaved") }]} onValueChange={value => { const next = new URLSearchParams(searchParams); if (value === "excel") next.delete("testset"); else next.set("testset", "choose"); setSearchParams(next); }} />
              </FormGrid>
              {savedTestsetId ? <>
                {testsets.isError ? <DataLoadFailure layout="field" error={testsets.error} fallback={t("evaluation.testsets.loadError")} onRetry={() => void testsets.refetch()} /> : <SearchableSelectField labels={searchableSelectLabels()} width="lg" id="evaluation-testset" label={t("evaluation.testsets.choose")} value={savedTestsetId === "choose" ? "" : savedTestsetId} disabled={runActive || testsets.isPending} options={[{ value: "", label: t("evaluation.testsets.choose") }, ...(testsets.data ?? []).map(value => ({ value: value.draft_id, label: value.name }))]} onValueChange={value => { const next = new URLSearchParams(searchParams); next.set("testset", value); setSearchParams(next); }} />}
                {selectedSet.data ? <Banner severity="info">{t("evaluation.testsets.runHelp", { confirmed: selectedSet.data.items.filter(value => value.confirmed).length, pending: selectedSet.data.items.filter(value => !value.confirmed).length })}</Banner> : null}
                {selectedSet.isError || preparedSet.isError ? <DataLoadFailure error={selectedSet.error ?? preparedSet.error} fallback={t("evaluation.testsets.loadError")} onRetry={() => { void selectedSet.refetch(); void preparedSet.refetch(); }} /> : null}
                {/* 読み込んだ内容は実行の確認にだけ使い、この場所には何も出ない。Skeleton で場所を取らない（#7341）。 */}
                {preparedSet.isFetching ? <TimedLoadingState label={t("evaluation.testsets.loading")} testId="evaluation-prepared-set-loading" /> : null}
              </> : <EvaluationRequestUpload
                fileName={fileName}
                result={shownResult}
                validating={validating}
                disabled={runMutation.isPending}
                error={uploadError}
                notice={uploadNotice}
                maxRows={EVALUATION_EXCEL_MAX_ROWS}
                maxMegabytes={EVALUATION_EXCEL_MAX_MEGABYTES}
                templateDownloading={templateDownloading}
                templateError={templateError}
                onFiles={selectFiles}
                onDownloadTemplate={() => void downloadTemplate()}
              />}
              {/* 回答の方法（#5340）。回答のモデルの真上に置き、実行中は変えられない。 */}
              <RadioOptionGroup<EvaluationAnswerMode>
                id="evaluation-answer-mode"
                legend={t("evaluation.answerMode.legend")}
                options={EVALUATION_ANSWER_MODES.map((mode) => ({
                  value: mode,
                  label: evaluationAnswerModeLabel(mode),
                  description: t(`evaluation.answerMode.${mode}Description`),
                }))}
                value={answerMode}
                onValueChange={setAnswerMode}
                disabled={runActive}
                testId="evaluation-answer-mode"
              />
              <FormGrid>
                {models.isError ? <DataLoadFailure layout="field" error={models.error} fallback={t("evaluation.testsets.modelLoadError")} onRetry={() => void models.refetch()} /> : <SearchableSelectField labels={searchableSelectLabels()} width="lg" id="evaluation-answer-model" label={t("evaluation.testsets.model")} value={answerModelId} disabled={runActive || models.isPending} options={[{ value: "", label: t("evaluation.testsets.modelDefault") }, ...(models.data ?? []).map(value => ({ value: value.model_id, label: value.display_name }))]} onValueChange={setAnswerModelId} />}
                <CompareOption
                  enabled={compareEnabled}
                  onEnabledChange={(enabled) => {
                    setCompareEnabled(enabled);
                    setCompareError(null);
                  }}
                  profileId={compareProfileId}
                  onProfileChange={(id) => {
                    setCompareProfileId(id);
                    setCompareError(null);
                  }}
                  query={profilesQuery}
                  baseProfileId={profileId}
                  error={compareError}
                  disabled={runMutation.isPending}
                />
              </FormGrid>
              <div className="grid min-w-0 gap-3">
                <div>
                  <Button
                    type="submit"
                    loading={runMutation.isPending}
                    disabled={runActive || validating}
                    icon={BarChart3}
                  >
                    {t("evaluation.actions.run")}
                  </Button>
                </div>
                {/* 投入の失敗は操作の行の直下に出す（messaging.md §10）。 */}
                {runError ? <Banner severity="danger">{runError}</Banner> : null}
                {runMutation.isPending ? (
                  // job の投入（検証と作成）の間。ボタンの loading がスピナーを担うので、ここは文言と
                  // 経過時間だけを出す（messaging.md §3.7）。作成後は実行状況（placement="job"）が引き継ぐ。
                  <ProcessingIndicator
                    active
                    label={t("evaluation.actions.starting")}
                    operationKey="evaluation-run"
                    placement="action"
                    activityIcon="none"
                    testId="evaluation-run-processing"
                  />
                ) : null}
              </div>
            </form>
          </CardContent>
        </Card>

        <EvaluationHistory selectedJobId={runJob.jobId || null} onSelect={openJob} />

        {runJob.invalid ? (
          <EvaluationJobError notFound message={null} onRetry={() => undefined} />
        ) : runJob.jobId ? (
          <EvaluationJobSection
            state={runJob}
            renderResult={(job, metrics) => {
              // この画面で実行した評価だけ、残した見出し・入力を使う。別の評価は保存済みの結果だけで出す。
              const local = job.job_id === runLabelsJobId;
              const baseName = job.search_answer_profile_name ?? (local ? runProfileName : null);
              const comparedName =
                job.compare_search_answer_profile_name ?? (local ? runCompareName : null);
              const caseLabels = local ? runCaseLabels : {};
              return (
                <ResultExportContext.Provider
                  value={{
                    jobId: job.job_id,
                    hasSourceWorkbook: Boolean(job.source_workbook_id),
                    input: local ? runInputSnapshot : null,
                    profileName: baseName,
                    compareProfileName: comparedName,
                  }}
                >
                  {metrics.comparison ? (
                    <EvaluationComparisonResult
                      metrics={metrics}
                      baseName={baseName}
                      comparedName={comparedName}
                      caseLabels={caseLabels}
                    />
                  ) : (
                    <EvaluationResult metrics={metrics} caseLabels={caseLabels} />
                  )}
                </ResultExportContext.Provider>
              );
            }}
          />
        ) : runMutation.isPending ? (
          <EvaluationResultSkeleton />
        ) : (
          <Card>
            <CardContent className="pt-5">
              <EmptyState
                title={t("evaluation.result.empty")}
                hint={t("evaluation.result.emptyHint")}
              />
            </CardContent>
          </Card>
        )}
        </TabPanel>
      </PageBody>
    </div>
  );
}

function isAnswerMode(value: unknown): value is EvaluationAnswerMode {
  return EVALUATION_ANSWER_MODES.includes(value as EvaluationAnswerMode);
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 作業状態に残した検証の結果の形（古い版・壊れた値は捨てる）。 */
function isImportResult(value: unknown): value is EvaluationImportResult | null {
  if (value === null) return true;
  return (
    isRecord(value) &&
    typeof value.file_name === "string" &&
    typeof value.error_count === "number" &&
    Array.isArray(value.cases) &&
    Array.isArray(value.rows) &&
    Array.isArray(value.errors) &&
    isStringArray(value.knowledge_base_ids) &&
    isRecord(value.document_names)
  );
}

function isCaseLabels(value: unknown): value is EvaluationCaseLabels {
  return (
    isRecord(value) &&
    Object.values(value).every(
      (label) => isRecord(label) && typeof label.question === "string" && Array.isArray(label.evidence)
    )
  );
}

interface EvaluationJobState {
  jobId: string;
  /** URL の `job` が ID の形でない（中身を問い合わせず「見つからない」を出す）。 */
  invalid: boolean;
  job: EvaluationJob | null;
  query: ReturnType<typeof useEvaluationJob>;
  start: (job: EvaluationJob) => void;
  cancel: (job: EvaluationJob) => Promise<void>;
  cancelling: boolean;
}

/**
 * 評価の job の状態。表示する job は URL の `job`（#4811）、無ければ作業状態の job id。実行中は状態を
 * 取得し続け、実行中から終わりへ移ったときだけ、完了・失敗を 1 回通知する（messaging.md §4.2）。
 */
function useEvaluationJobState(
  urlJobId: string | null,
  openJob: (jobId: string) => void
): EvaluationJobState {
  const [storedJobId, setStoredJobId] = useWorkspaceState<string>(
    "evaluation.runJobId",
    "",
    isEvaluationJobId
  );
  const invalid = urlJobId !== null && (urlJobId === "" || !isEvaluationJobId(urlJobId));
  const jobId = invalid ? "" : (urlJobId ?? storedJobId);
  // URL で開いた評価も、同じタブで戻ったときの続きにする（正本は URL とサーバー）。
  useEffect(() => {
    if (!invalid && urlJobId && urlJobId !== storedJobId) setStoredJobId(urlJobId);
  }, [invalid, urlJobId, storedJobId, setStoredJobId]);
  const query = useEvaluationJob(jobId || null);
  const cancelMutation = useCancelEvaluationJob();
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const job = query.data ?? null;
  const observed = useRef<{ jobId: string; status: EvaluationJobStatus } | null>(null);

  useEffect(() => {
    if (!job) return;
    const previous = observed.current;
    observed.current = { jobId: job.job_id, status: job.status };
    if (previous?.jobId !== job.job_id || previous.status !== "RUNNING") return;
    // 終わった評価の状態・判定を一覧にも反映する。
    void queryClient.invalidateQueries({ queryKey: evaluationJobListQueryKey });
    if (job.status === "SUCCEEDED") {
      toast.success(t("evaluation.toast.succeeded"));
    } else if (job.status === "FAILED") {
      toast.error(t("evaluation.toast.failed"));
    }
  }, [job, queryClient]);

  const cancel = async (target: EvaluationJob) => {
    const confirmed = await confirm({
      title: t("evaluation.job.cancelConfirm.title"),
      description: t("evaluation.job.cancelConfirm.description"),
      confirmLabel: t("evaluation.job.cancelConfirm.confirm"),
      tone: "danger",
    });
    if (!confirmed) return;
    cancelMutation.mutate(target.job_id, {
      onSuccess: () => toast.success(t("evaluation.toast.cancelled")),
      onError: (error) =>
        toast.error(error instanceof ApiError ? error.message : t("evaluation.error.cancel")),
    });
  };

  return {
    jobId,
    invalid,
    job,
    query,
    start: (started) => {
      observed.current = { jobId: started.job_id, status: started.status };
      // URL だけを変える（作業状態は URL から写す）。URL より先に作業状態の id で表示すると、URL の
      // 遷移が後から確定して、その間に開いた確認のダイアログが閉じる。
      openJob(started.job_id);
    },
    cancel,
    cancelling: cancelMutation.isPending,
  };
}

/** job の実行状況と、実行中は結果の Skeleton、結果（成功か途中までの結果。#4208）があれば結果を出す。 */
function EvaluationJobSection({
  state,
  renderResult,
}: {
  state: EvaluationJobState;
  renderResult: (job: EvaluationJob, metrics: EvaluationMetrics) => ReactNode;
}) {
  const { job, query } = state;
  if (!job) {
    if (query.isError) {
      const error = query.error;
      return (
        <EvaluationJobError
          notFound={error instanceof ApiError && error.status === 404}
          message={error instanceof ApiError ? error.message : null}
          onRetry={() => void query.refetch()}
        />
      );
    }
    return <EvaluationJobLoading />;
  }
  // 実行中に状態の取得が失敗したとき（再起動・通信断など）。取得は自動で続けるので、最後に分かっている
  // 状態のまま、パネルの直下に取得できていないことを出す（取得できたら消える。#977）。
  const pollError = query.isError && job.status === "RUNNING" ? query.error : null;
  const shownResult = evaluationJobShownResult(job);
  return (
    <>
      <EvaluationJobPanel
        job={job}
        // 取り消しは実行した本人と system_admin だけ（#4811。他の利用者の評価は閲覧とダウンロードだけ）。
        onCancel={job.can_cancel ? (target) => void state.cancel(target) : undefined}
        cancelling={state.cancelling}
        meta={[
          t("evaluation.job.profile", { profile: evaluationHistoryProfileLabel(job) }),
          t("evaluation.job.answerMode", { mode: evaluationAnswerModeLabel(job.answer_mode) }),
          t("evaluation.job.actor", { actor: job.actor_display_name ?? "—" }),
        ]}
      />
      {pollError ? (
        <Banner severity="warning">
          {pollError instanceof ApiError && pollError.status === 404
            ? t("evaluation.job.notFound")
            : t("evaluation.job.pollError")}
        </Banner>
      ) : null}
      {job.status === "RUNNING" ? <EvaluationResultSkeleton /> : null}
      {shownResult ? renderResult(job, shownResult) : null}
    </>
  );
}

/**
 * 評価の基準（表示だけ。#2065）。評価は常に設定の既定の基準を使うので、画面では選ばせず、適用される
 * 閾値と設定の画面（取込・検索・回答設定 › 評価の基準）へのリンクだけを出す。
 */
function SuiteSummary({ query }: { query: ReturnType<typeof useEvaluationSettings> }) {
  const suite = query.data?.suite ?? null;
  const status = suite ? (query.data?.suites.find((item) => item.name === suite) ?? null) : null;
  const thresholdEntries = orderedThresholdEntries(status?.thresholds ?? query.data?.thresholds);
  return (
    <Card className="min-w-0" data-testid="evaluation-suite">
      <CardContent className="space-y-2 py-3">
        {query.isPending ? (
          <TimedLoadingState
            label={t("settings.loading")}
            operationKey="evaluation-suite-load"
            testId="evaluation-suite-loading"
          >
            <Skeleton className="h-6 w-full" aria-hidden="true" />
          </TimedLoadingState>
        ) : query.isError ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Banner severity="warning" className="min-w-0 flex-1">
              {query.error instanceof ApiError ? query.error.message : t("evaluation.error.run")}
            </Banner>
            <Link
              to={APP_ROUTES.settingsEvaluation}
              className="inline-flex shrink-0 items-center gap-1.5 text-sm font-medium text-accent-fg hover:underline"
            >
              <Settings2 size={14} aria-hidden />
              {t("evaluation.suite.settingsLink")}
            </Link>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
              <h2 className="inline-flex shrink-0 items-center gap-1.5 text-sm font-semibold text-fg">
                <ClipboardCheck size={16} className="text-accent-fg" aria-hidden />
                {t("evaluation.suite.title")}
              </h2>
              {suite ? (
                <span className="shrink-0 text-sm font-medium text-fg" data-testid="evaluation-suite-current">
                  {t("evaluation.suite.current", { suite: suiteLabel(suite) })}
                </span>
              ) : null}
              {thresholdEntries.length ? (
                <ul className="flex flex-wrap items-center gap-1.5" aria-label={t("evaluation.suite.thresholdsPreview")} data-testid="evaluation-suite-thresholds">
                  {thresholdEntries.map(([metric, value]) => (
                    <li
                      key={metric}
                      className="inline-flex min-h-6 items-center rounded-md border border-border bg-surface-sunken px-2 text-xs font-medium text-fg"
                    >
                      {metricLabel(metric)}
                      <span className="tnum ml-1 font-semibold text-accent-fg">
                        {formatMetricValue(value)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-fg-muted">{t("evaluation.suite.noThresholds")}</p>
              )}
            </div>
            <Link
              to={APP_ROUTES.settingsEvaluation}
              className="inline-flex shrink-0 items-center gap-1.5 text-sm font-medium text-accent-fg hover:underline"
            >
              <Settings2 size={14} aria-hidden />
              {t("evaluation.suite.settingsLink")}
            </Link>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * 検索・回答プロファイルでも評価して比較する選択（#2402）。オンにしたときだけ、比べる
 * プロファイルの欄を出す（段階的に開く）。
 */
function CompareOption({
  enabled,
  onEnabledChange,
  profileId,
  onProfileChange,
  query,
  baseProfileId,
  error,
  disabled,
}: {
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  profileId: string | null;
  onProfileChange: (id: string) => void;
  query: ReturnType<typeof useAllSearchAnswerProfiles>;
  baseProfileId: string | null;
  error: string | null;
  disabled: boolean;
}) {
  return (
    <div className="grid min-w-0 gap-3" data-testid="evaluation-compare">
      <div className="flex items-start gap-3">
        <Switch
          id={COMPARE_SWITCH_ID}
          checked={enabled}
          disabled={disabled}
          aria-describedby={`${COMPARE_SWITCH_ID}-help`}
          onCheckedChange={onEnabledChange}
        />
        <div className="min-w-0">
          <label htmlFor={COMPARE_SWITCH_ID} className="cursor-pointer text-sm font-medium text-fg">
            {t("evaluation.compare.toggle")}
          </label>
          <p id={`${COMPARE_SWITCH_ID}-help`} className="text-xs text-fg-muted">
            {t("evaluation.compare.helper")}
          </p>
        </div>
      </div>
      {enabled ? (
        query.isPending ? (
          // RAG 検索と同じく、先頭に文言と経過時間の行、その下に欄の形の Skeleton（#2510）。
          <TimedLoadingState
            label={t("searchAnswerProfiles.loading")}
            operationKey="evaluation-compare-profiles-load"
            testId="evaluation-compare-profiles-loading"
          >
            <SearchAnswerProfileSelectSkeleton />
          </TimedLoadingState>
        ) : <>
          {(!query.isError || query.data) ? <SearchAnswerProfileSelect
            id={COMPARE_PROFILE_ID}
            label={t("evaluation.compare.profileLabel")}
            items={(query.data?.items ?? []).filter((profile) => profile.id !== baseProfileId)}
            value={profileId}
            onChange={onProfileChange}
            disabled={disabled}
            error={error ?? undefined}
          /> : null}
          {query.isError ? (
          <DataLoadFailure
            error={query.error}
            fallback={t("evaluation.compare.profilesLoadError")}
            onRetry={() => void query.refetch()}
            layout="field"
            testId="evaluation-compare-profiles-load-failed"
          />
          ) : null}
        </>
      ) : null}
    </div>
  );
}

/**
 * 二つの検索・回答プロファイルの結果を並べる（#2402）。指標の表（差はポイントと
 * 改善・悪化の文言とアイコンで示し、色だけに頼らない）と、どちらの結果の詳細を見るかのタブ。
 */
function EvaluationComparisonResult({
  metrics,
  baseName,
  comparedName,
  caseLabels,
}: {
  metrics: EvaluationMetrics;
  baseName: string | null;
  comparedName: string | null;
  caseLabels: EvaluationCaseLabels;
}) {
  const [tab, setTab] = useState("base");
  const compared = metrics.comparison?.metrics;
  if (!compared) return null;
  const name = comparedName ?? metrics.comparison?.search_answer_profile_id ?? "";
  const rows = comparisonRows(metrics, compared);
  const tabs = [
    { id: "base", label: t("evaluation.compare.tab.base", { name: baseName ?? "" }) },
    { id: "compared", label: t("evaluation.compare.tab.compared", { name }) },
  ];
  return (
    <div className="min-w-0 space-y-4">
      <Card className="min-w-0" role="region" aria-labelledby="evaluation-compare-title" data-testid="evaluation-comparison-card">
        <CardHeader>
          <CardTitle id="evaluation-compare-title">
            {t("evaluation.compare.title")}
          </CardTitle>
          <CardDescription>
            {t("evaluation.compare.description", { name, baseName: baseName ?? "" })}
          </CardDescription>
          {/* 指標の差は技術エラーを除いて計算するので、各条件の判定と技術エラーを見出しに分けて示す（#5074）。 */}
          <div className="flex flex-wrap items-center gap-2" data-testid="evaluation-compare-verdicts">
            <ComparisonVerdict label={t("evaluation.compare.verdict.base", { name: baseName ?? "" })} metrics={metrics} />
            <ComparisonVerdict label={t("evaluation.compare.verdict.compared", { name })} metrics={compared} />
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div data-testid="evaluation-compare-table">
            <DataTable<EvaluationComparisonRow> visibleRows={INFORMATION_TABLE_VISIBLE_ROWS} stickyHeader
              ariaLabel={t("evaluation.compare.title")}
              rows={rows}
              getRowKey={(row) => row.metric}
              columns={[
                {
                  key: "metric",
                  header: t("evaluation.compare.column.metric"),
                  rowHeader: true,
                  className: "min-w-[9rem] font-medium text-fg",
                  render: (row) => (
                    <span className="grid gap-0.5">
                      <span>{metricLabel(row.metric)}</span>
                      {LOWER_IS_BETTER_METRICS.has(row.metric) ? (
                        <span className="text-xs font-normal text-fg-muted">
                          {t("evaluation.compare.lowerIsBetter")}
                        </span>
                      ) : null}
                    </span>
                  ),
                },
                {
                  key: "base",
                  header: t("evaluation.compare.column.base", { name: baseName ?? "" }),
                  className: "tnum whitespace-nowrap",
                  render: (row) => formatMetricValue(row.base),
                },
                {
                  key: "compared",
                  header: t("evaluation.compare.column.compared", { name }),
                  className: "tnum whitespace-nowrap",
                  render: (row) => formatMetricValue(row.compared),
                },
                {
                  key: "delta",
                  header: t("evaluation.compare.column.delta"),
                  className: "whitespace-nowrap",
                  render: (row) => <DeltaCell delta={row.delta} direction={row.direction} />,
                },
              ]}
            />
          </div>
          <Tabs
            items={tabs}
            value={tab}
            onChange={setTab}
            ariaLabel={t("evaluation.compare.tabsLabel")}
            idPrefix="evaluation-compare"
          />
        </CardContent>
      </Card>
      <TabPanel id="base" value={tab} idPrefix="evaluation-compare">
        <EvaluationResult metrics={metrics} caseLabels={caseLabels} />
      </TabPanel>
      <TabPanel id="compared" value={tab} idPrefix="evaluation-compare">
        <EvaluationResult metrics={compared} caseLabels={caseLabels} />
      </TabPanel>
    </div>
  );
}

const DIRECTION_KEYS = {
  better: "evaluation.compare.better",
  worse: "evaluation.compare.worse",
  same: "evaluation.compare.same",
} as const;

/** 差（ポイント）と向き。向きはアイコンと文言で示す（色だけに頼らない）。 */
function DeltaCell({
  delta,
  direction,
}: {
  delta: number | null;
  direction: ComparisonDirection | null;
}) {
  if (direction === null) return <span className="text-fg-muted">—</span>;
  const Icon = direction === "better" ? TrendingUp : direction === "worse" ? TrendingDown : Minus;
  const tone =
    direction === "better"
      ? "text-success-fg"
      : direction === "worse"
        ? "text-danger-fg"
        : "text-fg-muted";
  return (
    <span className="inline-flex items-center gap-1.5" data-testid="evaluation-compare-delta">
      <Icon size={14} className={`shrink-0 ${tone}`} aria-hidden />
      <span className="tnum">{formatMetricDelta(delta)}</span>
      <span className="text-xs text-fg-muted">{t(DIRECTION_KEYS[direction])}</span>
    </span>
  );
}

function EvaluationResult({
  metrics,
  caseLabels,
}: {
  metrics: EvaluationMetrics;
  caseLabels: EvaluationCaseLabels;
}) {
  const failedMetrics = new Set(metrics.threshold_failures.map((failure) => failure.metric));
  const failureReasons = Object.entries(metrics.failure_reason_counts).filter(
    (entry): entry is [string, number] => typeof entry[1] === "number" && entry[1] > 0
  );
  return (
    <Card className="min-w-0" role="region" aria-labelledby="evaluation-result-title" data-testid="evaluation-result-card">
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-3">
        <CardTitle id="evaluation-result-title">
          {t("evaluation.result.title")}
        </CardTitle>
        <div className="flex flex-wrap items-center gap-2">
          {metrics.evaluation_suite ? (
            <InfoChip icon={ClipboardCheck} className="font-medium">
              {t("evaluation.suite.applied")}: {suiteLabel(metrics.evaluation_suite)}
            </InfoChip>
          ) : null}
          {metrics.error_count > 0 ? (
            <StatusBadge
              variant="danger"
              label={t("evaluation.errors", {
                count: metrics.error_count,
                total: metrics.case_count,
              })}
            />
          ) : null}
          <PassedBadge passed={metrics.passed} />
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {EVALUATION_PERSPECTIVES.filter((perspective) => isPerspectiveShown(metrics, perspective)).map((perspective) => (
          <MetricGroup
            key={perspective.id}
            groupId={perspective.id}
            title={perspectiveLabel(perspective.id)}
            description={perspectiveDescription(perspective.id)}
            metricNames={perspective.metrics}
            metrics={metrics}
            failedMetrics={failedMetrics}
          />
        ))}

        <VerdictMetrics metrics={metrics} />
        <ReferenceMetrics metrics={metrics} />
        <GroupBreakdown metrics={metrics} />
        <CategoryBreakdown metrics={metrics} />

        {failureReasons.length ? (
          <div className="text-sm">
            <p className="font-medium text-fg">{t("evaluation.failureReasons")}</p>
            <ul className="mt-3 flex flex-wrap gap-2" data-testid="evaluation-failure-reasons">
              {/* 未知の理由は原文のまま出るので、長い値もチップの中で折り返す（#6344）。 */}
              {failureReasons.map(([reason, count]) => (
                <InfoChip key={reason} as="li">
                  {failureReasonLabel(reason)}: <span className="tnum">{count}</span>
                </InfoChip>
              ))}
            </ul>
          </div>
        ) : null}

        <CaseTable metrics={metrics} caseLabels={caseLabels} />
      </CardContent>
    </Card>
  );
}

/** 1 つの観点（検索・根拠・回答・案内）の指標。測れなかった指標は「—」と「対象のケースなし」。 */
function MetricGroup({
  groupId,
  title,
  description,
  metricNames,
  metrics,
  failedMetrics,
}: {
  groupId: string;
  title: string;
  description: string;
  metricNames: readonly EvaluationMetricName[];
  metrics: EvaluationMetrics;
  failedMetrics: ReadonlySet<string>;
}) {
  const titleId = `evaluation-perspective-${groupId}`;
  // 標準回答はあるのに判定を完了できなかったケース（接続の誤り・時間切れなど。#5781）。
  // 「標準回答が必要」と分けて出す。保存済みの結果もケースの結果から数える。
  const judgeIncomplete = metrics.case_results.filter(
    (item) => item.answer_evaluation != null && item.answer_evaluation.status !== "completed"
  ).length;
  return (
    <section aria-labelledby={titleId} className="space-y-2" data-testid={titleId}>
      <div>
        <h3 id={titleId} className="text-sm font-semibold text-fg">
          {title}
        </h3>
        <p className="text-xs text-fg-muted"><MessageText text={description} /></p>
      </div>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {metricNames.map((metric) => {
          const value = metricValue(metrics, metric);
          const count = metricCaseCount(metrics, metric);
          const threshold = metrics.applied_thresholds?.[metric]
            ?? metrics.threshold_failures.find(failure => failure.metric === metric)?.threshold;
          return (
            <Card key={metric} data-testid={`evaluation-metric-${metric}`}>
              <CardContent className="space-y-1.5 pt-5">
                <p className="text-xs font-medium text-fg-muted" title={metricDescription(metric)}>
                  {metricLabel(metric)}
                </p>
                <p className="tnum text-2xl font-semibold text-fg">
                  {formatMetricValue(value)}
                  {threshold != null ? (
                    <span className="text-sm font-normal text-fg-muted"
                      aria-label={t("evaluation.metric.threshold", {value:formatMetricValue(threshold)})}
                      data-testid={`evaluation-threshold-${metric}`}>
                      {" / "}{formatMetricValue(threshold)}
                    </span>
                  ) : null}
                </p>
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-fg-muted">
                  {value === null &&
                  !(STANDARD_ANSWER_METRICS.has(metric as EvaluationMetricName) && judgeIncomplete > 0) ? (
                    <span>
                      {STANDARD_ANSWER_METRICS.has(metric as EvaluationMetricName)
                        ? t("evaluation.metric.needsStandardAnswer")
                        : t("evaluation.metric.notMeasured")}
                    </span>
                  ) : null}
                  {STANDARD_ANSWER_METRICS.has(metric as EvaluationMetricName) && judgeIncomplete > 0 ? (
                    <span data-testid={`evaluation-judge-incomplete-${metric}`}>
                      {t("evaluation.metric.judgeIncomplete", { count: judgeIncomplete })}
                    </span>
                  ) : null}
                  {count !== null ? (
                    <span className="tnum">{t("evaluation.metric.caseCount", { count })}</span>
                  ) : null}
                  {failedMetrics.has(metric) ? (
                    <StatusBadge variant="warning" label={t("evaluation.metric.belowThreshold")} />
                  ) : null}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </section>
  );
}

/** 判定の一致（#7147）。期待する判定のあるケースが無い評価では出さない。 */
function VerdictMetrics({ metrics }: { metrics: EvaluationMetrics }) {
  const readings = metrics.case_results.flatMap((item) => item.verdict_reading ?? []);
  if (!readings.length) return null;
  const summary = metrics.verdict_summary;
  const incomplete = readings.filter((reading) => reading.status !== "completed").length;
  const titleId = "evaluation-perspective-verdict";
  return (
    <section aria-labelledby={titleId} className="space-y-2" data-testid={titleId}>
      <div>
        <h3 id={titleId} className="text-sm font-semibold text-fg">{t("evaluation.verdict.title")}</h3>
        <p className="text-xs text-fg-muted"><MessageText text={t("evaluation.verdict.description")} /></p>
      </div>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {([["macroF1", summary?.macro_f1], ["accuracy", summary?.accuracy]] as const).map(([key, value]) => (
          <Card key={key} data-testid={`evaluation-verdict-${key}`}>
            <CardContent className="space-y-1.5 pt-5">
              <p className="text-xs font-medium text-fg-muted"><MessageText text={t(`evaluation.verdict.${key}`)} /></p>
              <p className="tnum text-xl font-semibold text-fg">{formatMetricValue(value)}</p>
              <p className="tnum flex flex-wrap gap-x-2 text-xs text-fg-muted">
                <span>{t("evaluation.metric.caseCount", { count: summary?.case_count ?? 0 })}</span>
                {summary?.unstated_count ? <span>{t("evaluation.verdict.unstated", { count: summary.unstated_count })}</span> : null}
                {incomplete ? <span>{t("evaluation.verdict.incomplete", { count: incomplete })}</span> : null}
              </p>
            </CardContent>
          </Card>
        ))}
      </div>
      {summary ? (
        <DataTable visibleRows={INFORMATION_TABLE_VISIBLE_ROWS} stickyHeader
          ariaLabel={t("evaluation.verdict.byValue")}
          rows={summary.scores}
          getRowKey={(row) => row.verdict}
          columns={[
            { key: "verdict", header: t("evaluation.verdict.column.value"), rowHeader: true, render: (row) => row.verdict },
            { key: "expected", header: t("evaluation.verdict.column.expected"), className: "tnum", render: (row) => String(row.expected_count) },
            { key: "stated", header: t("evaluation.verdict.column.stated"), className: "tnum", render: (row) => String(row.stated_count) },
            ...(["precision", "recall", "f1"] as const).map((key) => ({
              key, header: t(`evaluation.verdict.column.${key}`), className: "tnum whitespace-nowrap",
              render: (row: (typeof summary.scores)[number]) => row[key] === null ? "—" : formatMetricValue(row[key]),
            })),
          ]}
        />
      ) : null}
    </section>
  );
}

/** 合否と閾値に使わない参考の指標。閾値・未達の印は持たない。 */
function ReferenceMetrics({ metrics }: { metrics: EvaluationMetrics }) {
  const titleId = "evaluation-perspective-reference";
  return (
    <section aria-labelledby={titleId} className="space-y-2" data-testid={titleId}>
      <div>
        <h3 id={titleId} className="text-sm font-semibold text-fg">
          {t("evaluation.reference.title")}
        </h3>
        <p className="text-xs text-fg-muted">{t("evaluation.reference.description")}</p>
      </div>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {EVALUATION_REFERENCE_METRICS.map((metric) => {
          const count = metricCaseCount(metrics, metric);
          return (
            <Card key={metric} data-testid={`evaluation-reference-${metric}`}>
              <CardContent className="space-y-1.5 pt-5">
                <p className="text-xs font-medium text-fg-muted">{referenceMetricLabel(metric)}</p>
                <p className="tnum text-xl font-semibold text-fg">{formatMetricValue(metricValue(metrics, metric))}</p>
                {count !== null ? (
                  <p className="tnum text-xs text-fg-muted">{t("evaluation.metric.caseCount", { count })}</p>
                ) : null}
              </CardContent>
            </Card>
          );
        })}
      </div>
    </section>
  );
}

function CaseTable({
  metrics,
  caseLabels,
}: {
  metrics: EvaluationMetrics;
  caseLabels: EvaluationCaseLabels;
}) {
  const exportContext = useContext(ResultExportContext);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const download = async () => {
    if (!exportContext || downloading) return;
    setDownloading(true);
    setDownloadError(null);
    try {
      const input = exportContext.input;
      const fallbackRows = Object.entries(caseLabels).map(([case_id, label]) => ({
        row: Number(case_id.replace("row-", "")) || 0, case_id,
        question: label.question, evidence: label.evidence.map(item => item.label),
        standard_answer_preview: null, has_standard_answer: false,
      }));
      const file = await api.downloadEvaluationResults(exportContext.jobId, {
        rows: input?.rows ?? fallbackRows, cases: input?.cases ?? [],
        profile_name: exportContext.profileName, compare_profile_name: exportContext.compareProfileName,
      });
      saveDownloadedFile(file);
      if (exportContext.hasSourceWorkbook && file.resultsSource !== "uploaded") {
        toast.warning(t("evaluation.export.fallback"));
      } else {
        toast.success(t("evaluation.export.done"));
      }
    } catch (error) {
      setDownloadError(error instanceof ApiError ? error.message : t("evaluation.export.error"));
    } finally { setDownloading(false); }
  };
  const results = metrics.case_results;
  // 評価の結果ごとに 1 ページ目から。結果は trace の ID（ケースごとに一意）で見分ける（#1891）。
  const paging = useClientListPaging(
    "evaluation.casesPaging",
    `${results.length}:${results[0]?.trace_id ?? ""}:${results.at(-1)?.trace_id ?? ""}`
  );
  const hasEvidence = results.some((result) => (caseLabels[result.case_id]?.evidence.length ?? 0) > 0);
  return (
    <section aria-labelledby="evaluation-cases-title">
      {/* 見出しの右に件数（ListCount。#1891）。 */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 id="evaluation-cases-title" className="text-sm font-semibold text-fg">
          {t("evaluation.cases")}
        </h3>
        <ListToolbar
          count={listCountProps({ matchedTotal: results.length, filtered: false, live: true })}
          // 見出しの残りの幅を持たせる（ListToolbar は container query の箱なので、幅を内容から決めない）。
          // 狭い幅では見出しの下の行に回す。
          className="min-w-0 grow basis-64"
          actions={
            exportContext ? (
              <Button type="button" variant="secondary" icon={Download}
                loading={downloading} onClick={() => void download()}>
                {t("evaluation.export.action")}
              </Button>
            ) : undefined
          }
          testId="evaluation-case-toolbar"
        />
      </div>
      {exportContext ? (
        <p className="mb-2 text-xs text-fg-muted" data-testid="evaluation-export-helper">
          <MessageText text={t(
            exportContext.hasSourceWorkbook
              ? "evaluation.export.helperUploaded"
              : "evaluation.export.helperGenerated"
          )} />
        </p>
      ) : null}
      {downloadError ? <Banner severity="danger">{downloadError}</Banner> : null}
      <PagedDataTable<EvaluationCaseResult>
        viewport="bounded"
        paginationLabels={paginationLabels()}
        {...paging}
        pageSizeOptions={PAGE_SIZE_OPTIONS}
        paginationAriaLabel={t("evaluation.case.paginationLabel")}
        // ケースごとの指標を列で見比べる表なので、狭い画面でも横にスクロールさせる（#6297）。
        horizontalScroll
        columns={[
          {
            key: "question",
            header: t("evaluation.case.question"),
            sortable: true,
            sortValue: (result) => caseLabels[result.case_id]?.question ?? evaluationCaseRowLabel(result.case_id),
            rowHeader: true,
            // 375px でも質問が 1 文字ずつ折り返さない幅（表は横にスクロールする）。
            className: "min-w-[10rem] break-words font-medium text-fg",
            render: (result) => (
              <CaseQuestionCell result={result} label={caseLabels[result.case_id]} />
            ),
          },
          ...(hasEvidence
            ? [
                {
                  key: "evidence",
                  header: t("evaluation.case.evidence"),
                  className: "min-w-[10rem]",
                  render: (result: EvaluationCaseResult) => (
                    <EvidenceCell result={result} label={caseLabels[result.case_id]} />
                  ),
                },
              ]
            : []),
          ...EVALUATION_PERSPECTIVES.flatMap(group => group.metrics.map(metric => ({
            key: metric, header: `${perspectiveLabel(group.id)}: ${metricLabel(metric)}`,
            className: "tnum whitespace-nowrap",
            sortable: true,
            sortValue: (result: EvaluationCaseResult) => result[metric],
            render: (result: EvaluationCaseResult) => formatMetricValue(result[metric]),
          }))),
          {
            key: "coverage",
            header: t("evaluation.case.coverage"),
            sortable: true,
            sortValue: (result) => (isLegacyJudgement(result.answer_evaluation) ? null : result.answer_coverage),
            className: "tnum whitespace-nowrap",
            render: (result: EvaluationCaseResult) =>
              isLegacyJudgement(result.answer_evaluation)
                ? t("evaluation.case.judgement.legacy")
                : formatMetricValue(result.answer_coverage),
          },
          {
            key: "failures",
            header: t("evaluation.case.failures"),
            narrow: "hidden",
            className: "break-words text-xs text-fg-muted",
            render: (result) =>
              result.failure_reasons.length
                ? result.failure_reasons.map(failureReasonLabel).join("、")
                : "-",
          },
          {
            key: "trace",
            header: t("evaluation.case.trace"),
            narrow: "hidden",
            wideFrom: "xl",
            className: "tnum whitespace-nowrap text-xs text-fg-muted",
            render: (result) => result.trace_id.slice(0, 12),
          },
        ]}
        rows={results}
        getRowKey={(result) => result.case_id}
        scrollAriaLabel={t("evaluation.case.scrollLabel")}
        scrollTestId="evaluation-case-scroll-region"
        paginationTestId="evaluation-case-pagination"
        tableClassName="w-full min-w-[22.86rem] text-sm md:min-w-[48.57rem]"
      />
    </section>
  );
}

/**
 * ケースの質問（Excel の行と質問）と、失敗したケース（status=error）の理由・時間切れになった工程（#383）。
 * 375px でも見えるよう、狭い幅で隠す「理由」の列ではなく質問の列に出す。見出しの無い結果は Excel の行（#4811）。
 */
function CaseQuestionCell({
  result,
  label,
}: {
  result: EvaluationCaseResult;
  label: EvaluationCaseLabel | undefined;
}) {
  const error = evaluationCaseErrorSummary(result);
  return (
    <div className="grid min-w-0 gap-1" data-testid="evaluation-case-question">
      {label ? (
        <>
          <span className="tnum text-xs font-normal text-fg-muted">
            {evaluationCaseRowLabel(result.case_id)}
          </span>
          <span>{label.question}</span>
        </>
      ) : (
        // 見出しの無い結果（一覧・URL で開いた評価。質問の本文は job に保存しない。#4107・#4811）は
        // Excel の行（「5 行目」）で出す。Excel から作ったケースでなければ id のまま。
        <span>{evaluationCaseRowLabel(result.case_id)}</span>
      )}
      {error ? (
        <div className="grid min-w-0 gap-1.5" data-testid="evaluation-case-error">
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge variant="danger" label={t("evaluation.case.error")} />
            {error.stageLabel ? (
              <span className="inline-flex items-center rounded-md bg-surface-sunken px-2 py-0.5 text-xs font-medium text-fg-muted ring-1 ring-border">
                {t("evaluation.case.errorStage", { stage: error.stageLabel })}
              </span>
            ) : null}
          </div>
          <p className="break-words text-xs font-normal text-fg-muted"><MessageText text={error.message} /></p>
        </div>
      ) : null}
      {result.answer_evaluation ? (
        <CaseJudgement
          judgement={result.answer_evaluation}
          generationFallback={result.failure_reasons.includes(ANSWER_GENERATION_FALLBACK)}
        />
      ) : null}
      {result.verdict_reading ? <CaseVerdict reading={result.verdict_reading} /> : null}
    </div>
  );
}

/** 期待する判定と回答が述べた判定（#7147）。一致は文字のバッジで示す。 */
function CaseVerdict({ reading }: { reading: EvaluationVerdictReading }) {
  const completed = reading.status === "completed";
  const match = completed && reading.stated === reading.expected;
  return (
    <div className="grid min-w-0 gap-1 text-xs font-normal text-fg-muted" data-testid="evaluation-case-verdict">
      <div className="flex flex-wrap items-center gap-1.5">
        <span>{t("evaluation.case.verdict")}</span>
        <StatusBadge
          variant={completed ? (match ? "success" : "danger") : "neutral"}
          label={t(completed ? (match ? "evaluation.case.verdict.match" : "evaluation.case.verdict.mismatch") : "evaluation.case.judgement.incomplete")}
        />
      </div>
      <p className="break-words">
        {completed
          ? t("evaluation.case.verdict.detail", { expected: reading.expected, stated: reading.stated ?? t("evaluation.case.verdict.none") })
          : reading.message}
      </p>
      {reading.evidence ? <p className="break-words">「{reading.evidence}」</p> : null}
    </div>
  );
}

/** 主張ごとの判定（#5262）の前に保存した結果か（判定は完了しているが版が無い）。 */
function isLegacyJudgement(judgement: EvaluationAnswerJudgement | null | undefined): boolean {
  return judgement?.status === "completed" && judgement.rubric_version == null;
}

/** 回答文を生成できず参考情報へ退避した問の失敗理由（この問は不合格。#4104・#5320）。 */
const ANSWER_GENERATION_FALLBACK = "answer_generation_fallback";

/**
 * この問の合否（正確性で決め、退避した問は不合格）と、開いて見る判定の理由・網羅の要点（#5262）。
 * 375px でも見えるよう質問の列に出す。合否は文字のバッジで示し、色だけに頼らない。
 */
function CaseJudgement({
  judgement,
  generationFallback,
}: {
  judgement: EvaluationAnswerJudgement;
  generationFallback: boolean;
}) {
  const legacy = isLegacyJudgement(judgement);
  const completed = judgement.status === "completed" && judgement.passed !== null;
  const reasons = (judgement.reason ?? judgement.message ?? "").split("\n").filter(Boolean);
  // 退避で不合格にした問は、その理由（失敗理由の文）を判定の理由の先頭に出す（#5320）。
  if (completed && judgement.passed === false && generationFallback) {
    reasons.unshift(failureReasonLabel(ANSWER_GENERATION_FALLBACK));
  }
  const points = legacy ? [] : (judgement.points ?? []);
  return (
    <div className="grid min-w-0 gap-1.5" data-testid="evaluation-case-judgement">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-xs font-normal text-fg-muted">{t("evaluation.case.judgement")}</span>
        <StatusBadge
          variant={completed ? (judgement.passed ? "success" : "danger") : "neutral"}
          label={t(
            completed
              ? judgement.passed
                ? "evaluation.case.judgement.passed"
                : "evaluation.case.judgement.failed"
              : "evaluation.case.judgement.incomplete"
          )}
        />
        {legacy ? <StatusBadge variant="neutral" label={t("evaluation.case.judgement.legacy")} /> : null}
      </div>
      {reasons.length || points.length || legacy ? (
        <Disclosure variant="plain" size="sm" summary={t("evaluation.case.judgement.reason")}
          summaryProps={{ "data-testid": "evaluation-case-judgement-toggle" }}>
          <div className="grid min-w-0 gap-2 text-xs font-normal text-fg-muted">
            {legacy ? <p><MessageText text={t("evaluation.case.judgement.legacyNote")} /></p> : null}
            {reasons.length ? (
              <ul className="grid gap-1" data-testid="evaluation-case-judgement-reason">
                {/* 食い違いの項目は「N. 回答: …」の次の行に字下げした「標準回答: …」が続く。字下げを保つ（#6100）。 */}
                {reasons.map((line, index) => (
                  <li key={`${index}:${line}`} className="whitespace-pre-wrap break-words">{line}</li>
                ))}
              </ul>
            ) : null}
            {points.length ? (
              <div className="grid gap-1">
                <p className="font-medium text-fg">{t("evaluation.case.judgement.coverage")}</p>
                <ul className="grid gap-0.5" data-testid="evaluation-case-judgement-points">
                  {points.map((point, index) => (
                    <li key={`${index}:${point.point}`} className="flex min-w-0 items-start gap-1">
                      <span className="pr-icon-line">
                        {point.covered ? (
                          <CheckCircle2 size={12} className="text-success-fg" aria-hidden />
                        ) : (
                          <XCircle size={12} className="text-danger-fg" aria-hidden />
                        )}
                      </span>
                      <span className="min-w-0 break-words">
                        <span className="sr-only">
                          {t(point.covered ? "evaluation.case.judgement.covered" : "evaluation.case.judgement.notCovered")}
                          :{" "}
                        </span>
                        {point.point}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </Disclosure>
      ) : null}
    </div>
  );
}

/**
 * 期待する根拠の照合の結果（#2065）。見つかった数と、根拠ごとの見つかった / 見つからない（アイコンと
 * 読み上げの文言で示し、色だけに頼らない）。測れないケース（検索をしない回答・失敗）は「測れず」。
 */
function EvidenceCell({
  result,
  label,
}: {
  result: EvaluationCaseResult;
  label: EvaluationCaseLabel | undefined;
}) {
  const summary = evaluationEvidenceSummary(result, label);
  if (!summary) return <span className="text-fg-muted">—</span>;
  if (!summary.measured) {
    return <span className="text-xs text-fg-muted">{t("evaluation.case.evidenceNotMeasured")}</span>;
  }
  return (
    <div className="grid min-w-0 gap-1" data-testid="evaluation-case-evidence">
      <span className="tnum text-sm font-medium text-fg">
        {t("evaluation.case.evidenceFound", { found: summary.found, total: summary.total })}
      </span>
      <ul className="grid gap-0.5">
        {summary.items.map((item, index) => (
          <li
            key={`${index}:${item.label}`}
            className="flex min-w-0 items-start gap-1 text-xs text-fg-muted"
          >
            <span className="pr-icon-line">
              {item.found ? (
                <CheckCircle2 size={12} className="text-success-fg" aria-hidden />
              ) : (
                <XCircle size={12} className="text-danger-fg" aria-hidden />
              )}
            </span>
            <span className="min-w-0 break-all">
              <span className="sr-only">
                {t(item.found ? "evaluation.case.evidenceItemFound" : "evaluation.case.evidenceItemMissing")}
                :{" "}
              </span>
              {item.label}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * 業務支援の採点（#1231）。回答の対応と期待どおりか（アイコンと文言）、不足の手順・危険な表現・
 * 触れていない条件。推定した対応は「（推定）」を付ける。
 */
/** 比較の 1 条件の判定と技術エラー（見出しの状態。色だけでなく文字で示す。#5074）。 */
function ComparisonVerdict({ label, metrics }: { label: string; metrics: EvaluationMetrics }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-xs text-fg-muted">
      <span>{label}</span>
      <PassedBadge passed={metrics.passed} />
      {metrics.error_count > 0 ? (
        <StatusBadge
          variant="danger"
          label={t("evaluation.errors", { count: metrics.error_count, total: metrics.case_count })}
        />
      ) : null}
    </span>
  );
}

function PassedBadge({ passed }: { passed: boolean | null }) {
  if (passed === null) return <StatusBadge variant="neutral" label={t("evaluation.metric.unassessed")} />;
  return (
    <StatusBadge
      variant={passed ? "success" : "danger"}
      label={passed ? t("evaluation.status.passed") : t("evaluation.status.failed")}
    />
  );
}

/** 自由な分類ごとの結果（#7147）。ケースに分類があるときだけ出す。判定の列は測れた分類があるときだけ。 */
function GroupBreakdown({ metrics }: { metrics: EvaluationMetrics }) {
  const rows = Object.entries(metrics.group_breakdown ?? {})
    .filter((entry): entry is [string, EvaluationGroupSummary] => Boolean(entry[1]))
    .map(([name, summary]) => ({ name, ...summary }));
  if (!rows.length) return null;
  const className = "tnum whitespace-nowrap";
  return (
    <div className="space-y-2" data-testid="evaluation-group-breakdown">
      <p className="text-sm font-medium text-fg">{t("evaluation.group.title")}</p>
      <DataTable visibleRows={INFORMATION_TABLE_VISIBLE_ROWS} stickyHeader
        ariaLabel={t("evaluation.group.title")}
        rows={rows}
        getRowKey={(row) => row.name}
        columns={[
          { key: "group", header: t("evaluation.group.column"), rowHeader: true, render: (row) => row.name || t("evaluation.group.none") },
          { key: "count", header: t("evaluation.category.column.count"), className: "tnum", render: breakdownCount },
          ...(rows.some((row) => row.verdict_macro_f1 !== null)
            ? [
                { key: "accuracy", header: t("evaluation.verdict.accuracy"), className, render: (row: (typeof rows)[number]) => formatMetricValue(row.metrics.verdict_accuracy) },
                { key: "macroF1", header: t("evaluation.verdict.macroF1"), className, render: (row: (typeof rows)[number]) => formatMetricValue(row.verdict_macro_f1) },
              ]
            : []),
          ...EVALUATION_PERSPECTIVES.flatMap(group => group.metrics.map(metric => ({
            key: metric, header: `${perspectiveLabel(group.id)}: ${metricLabel(metric)}`, className,
            render: (row: (typeof rows)[number]) => formatMetricValue(row.metrics[metric]),
          }))),
        ]}
      />
    </div>
  );
}

function breakdownCount(row: EvaluationCategorySummary): string {
  return row.error_count
    ? t("evaluation.category.countWithErrors", { count: row.case_count, errors: row.error_count })
    : String(row.case_count);
}

/** 質問の種類（固定の 5 種）ごとの結果（#1226）。ケースに種類があるときだけ出す。 */
function CategoryBreakdown({ metrics }: { metrics: EvaluationMetrics }) {
  const rows = Object.entries(metrics.category_breakdown ?? {})
    .filter((entry): entry is [string, EvaluationCategorySummary] => Boolean(entry[1]))
    .map(([category, summary]) => ({ category, ...summary }));
  if (!rows.length) return null;
  return (
    <div className="space-y-2" data-testid="evaluation-category-breakdown">
      <p className="text-sm font-medium text-fg">{t("evaluation.category.title")}</p>
      <DataTable visibleRows={INFORMATION_TABLE_VISIBLE_ROWS} stickyHeader
        ariaLabel={t("evaluation.category.title")}
        rows={rows}
        getRowKey={(row) => row.category}
        columns={[
          {
            key: "category",
            header: t("evaluation.category.column.category"),
            render: (row) => categoryLabel(row.category),
          },
          {
            key: "count",
            header: t("evaluation.category.column.count"),
            className: "tnum",
            render: breakdownCount,
          },
          ...EVALUATION_PERSPECTIVES.flatMap(group => group.metrics.map(metric => ({
            key: metric, header: `${perspectiveLabel(group.id)}: ${metricLabel(metric)}`,
            className: "tnum whitespace-nowrap",
            render: (row: (typeof rows)[number]) => formatMetricValue(row.metrics[metric]),
          }))),
        ]}
      />
    </div>
  );
}

const CATEGORY_KEYS = {
  document_answerable: "evaluation.category.document_answerable",
  clarification_required: "evaluation.category.clarification_required",
  environment_data_required: "evaluation.category.environment_data_required",
  knowledge_missing: "evaluation.category.knowledge_missing",
  conflicting_sources: "evaluation.category.conflicting_sources",
  uncategorized: "evaluation.category.uncategorized",
} as const;

function categoryLabel(category: string): string {
  return category in CATEGORY_KEYS ? t(CATEGORY_KEYS[category as keyof typeof CATEGORY_KEYS]) : category;
}
