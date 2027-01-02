/**
 * TanStack Query フック。query key を一元管理する。
 */

import { DEFAULT_PAGE_SIZE } from "@production-ready/ui";
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  EVALUATION_JOB_POLL_INTERVAL_MS,
  api,
  ApiError,
  type BatchUploadFailedItem,
  type BatchUploadResult,
  type KnowledgeBaseSummary,
  type DocumentChunkPreviewRequest,
  type DocumentReviewEditsRequest,
  type DocumentDetail,
  type DocumentClassification,
  type AnswerPromptKey,
  type AnsweringSettingsUpdate,
  type AnswerTermSettings,
  type DocumentKnowledgeBaseReplaceRequest,
  type DocumentSupersededByRequest,
  type DocumentProcessingConfig,
  type DocumentRecipeView,
  type DocumentExtractionExportFormat,
  type EvaluationJob,
  type EvaluationRunRequestBody,
  type ExternalParserBackendName,
  type ExternalParserConnectionStatusData,
  type FileStatus,
  type FeedbackListParams,
  type DocumentSectionsSaveRequest,
  type SectionRule,
  type SectionRulesMode,
  type IngestionJobPhase,
  type IngestionJobStatus,
  type KnowledgeBaseCreateRequest,
  type KnowledgeBaseStatus,
  type KnowledgeBaseUpdateRequest,
  type SearchAnswerProfileCreateRequest,
  type SearchAnswerProfileStatus,
  type SearchAnswerProfileUpdateRequest,
  type ParserAdapterSettingsUpdate,
  type ParserAdapterSettingsData,
  type ChunkingSettingsData,
  type ChunkingSettingsUpdate,
  type InheritedLanguagePackData,
  type LanguagePackData,
  type LanguagePackSections,
  type FileTypeDefaultsSettingsData,
  type FileTypeDefaultsUpdate,
  type PreprocessSettingsData,
  type PreprocessSettingsUpdate,
  type ServiceAction,
  type ServiceCatalogData,
  type ServiceControlResultData,
  type ServiceLogsData,
  type ServiceStatusData,
  type ExtractionFieldDefinition,
  type ExtractionFieldsSettingsData,
  type KnowledgeBaseExtractionFieldsData,
  type PipelineSettingsData,
  type PipelineSettingsUpdate,
  type VectorIndexSettingsData,
  type VectorIndexSettingsUpdate,
  type EvaluationSettingsData,
  type EvaluationSettingsUpdate,
  type EntityIndexSettingsData,
  type ApprovedFaqListData,
  type ApprovedFaqMutationData,
  type RuntimeKnowledgeEditRequest,
  type SupportGuideContent,
  type DocumentSummary,
  type Page,
  type SupportGuideDetail,
  type SupportGuideDocumentCandidate,
} from "./api";
import { t } from "./i18n";
import { type ListSortParams } from "@production-ready/system-settings/rag-screens/lib/list-paging";
import {
  failedUploadItem,
  formatByteSize,
  mergeBatchUploadResults,
  planUploadRequests,
  totalUploadBytes,
  uploadProgressOf,
  type UploadProgress,
} from "@production-ready/system-settings/rag-screens/lib/upload-requests";
import {
  queryKeys,
  DOCUMENT_ACTIVE_STATUSES,
  documentsHaveActiveWork,
  ACTIVE_REFETCH_INTERVAL_MS,
  retryUnlessNotFound,
  uploadErrorMessage,
} from "@production-ready/system-settings/rag-screens/lib/queries";

export {
  queryKeys,
  DOCUMENT_ACTIVE_STATUSES,
  ACTIVE_REFETCH_INTERVAL_MS,
  documentsHaveActiveWork,
  retryUnlessNotFound,
  useDocument,
  useDocumentContentSummary,
  invalidateSummaryChunks,
  useRegenerateDocumentContentSummary,
  useDocumentPreviewPages,
  useDocumentPreviewSource,
  useDocumentRecipes,
  useDocumentCategories,
  uploadErrorMessage,
  useSearchExtractionFields,
  useSearchAnswerModels,
  useAllSearchAnswerProfiles,
  useCurrentFeedback,
  useSubmitFeedback,
  useUploadPolicy,
  usePersonalDocumentUsage,
  usePersonalDocuments,
  usePersonalDocument,
  useUploadPersonalDocuments,
  useIngestPersonalDocument,
  useDeletePersonalDocument,
} from "@production-ready/system-settings/rag-screens/lib/queries";

function clearDocumentProcessingCache(qc: QueryClient, documentId: string) {
  qc.setQueryData<DocumentDetail | undefined>(
    queryKeys.document(documentId),
    (current) =>
      current
        ? {
            ...current,
            status: "UPLOADED",
            error_message: null,
            indexed_at: null,
          }
        : current,
  );
  qc.setQueryData(queryKeys.documentIngestionSegments(documentId), []);
  qc.removeQueries({ queryKey: queryKeys.documentChunkSets(documentId) });
}

function invalidateDocumentProcessingQueries(
  qc: QueryClient,
  documentId: string,
) {
  qc.invalidateQueries({ queryKey: ["documents"] });
  qc.invalidateQueries({ queryKey: queryKeys.document(documentId) });
  qc.invalidateQueries({ queryKey: queryKeys.documentChunkSets(documentId) });
  qc.invalidateQueries({
    queryKey: queryKeys.documentIngestionJobs(documentId),
  });
  qc.invalidateQueries({
    queryKey: queryKeys.documentIngestionSegments(documentId),
  });
  qc.invalidateQueries({ queryKey: ["documents", "ingestion-jobs"] });
}

/** 取込 job がまだキュー待ち/実行中か。 */
export function ingestionJobIsActive(
  status: IngestionJobStatus | null | undefined,
): boolean {
  return status === "QUEUED" || status === "RUNNING";
}

export function documentWorkspaceShouldRefresh({
  documentStatus,
  watchProcessing = false,
  localWatchProcessing = false,
  jobStatuses = [],
  segmentStatuses = [],
}: {
  documentStatus: FileStatus | null | undefined;
  watchProcessing?: boolean;
  localWatchProcessing?: boolean;
  jobStatuses?: ReadonlyArray<IngestionJobStatus | null | undefined>;
  segmentStatuses?: ReadonlyArray<string | null | undefined>;
}): boolean {
  if (jobStatuses.some(ingestionJobIsActive)) return true;
  if (
    segmentStatuses.some(
      (status) => status === "QUEUED" || status === "RUNNING",
    )
  )
    return true;
  if (documentStatus != null && DOCUMENT_ACTIVE_STATUSES.has(documentStatus))
    return true;

  // PREPROCESSED / REVIEW / CHUNKED / INDEXED / ERROR は通常は安定状態。ただし job 投入直後の
  // 引き継ぎ窓では mutation 側の job status が上の判定に入るため、ここでは止めてよい。
  const terminal =
    documentStatus === "INDEXED" ||
    documentStatus === "ERROR" ||
    documentStatus === "PREPROCESSED" ||
    documentStatus === "REVIEW";
  const stageReview = documentStatus === "CHUNKED";
  return Boolean(
    (watchProcessing || localWatchProcessing) && !terminal && !stageReview,
  );
}

/**
 * ドキュメント一覧（ページング・絞り込み）。
 *
 * 取込/索引が進行中の文書が 1 件でもある間は自動再取得して状態バッジを更新する。
 * `graceActive` は「取込ジョブ投入直後の UPLOADED→INGESTING 引き継ぎ窓」で、まだ
 * アクティブ状態が現れていない間もポーリングを継続させるためにコンポーネントが渡す。
 */
export function useDocuments(
  params: {
    status?: FileStatus;
    queued_phase?: IngestionJobPhase;
    q?: string;
    knowledge_base_id?: string;
    language_pack_status?: import("./api").LanguagePackDocumentStatus;
    current_release_id?: string;
    sort?: import("./api").DocumentListSort;
    order?: "asc" | "desc";
    limit?: number;
    offset?: number;
  },
  options: { graceActive?: boolean; enabled?: boolean } = {},
) {
  return useQuery({
    enabled: options.enabled ?? true,
    queryKey: queryKeys.documents({
      status: params.status,
      queued_phase: params.queued_phase,
      q: params.q,
      knowledge_base_id: params.knowledge_base_id,
      language_pack_status: params.language_pack_status,
      current_release_id: params.current_release_id,
      sort: params.sort,
      order: params.order,
      limit: params.limit,
      offset: params.offset,
    }),
    queryFn: () => api.listDocuments(params),
    // 検索語・絞り込み・ページを変えている間は、前の一覧を出したまま取り直す（#535。useKnowledgeBases と同じ）。
    placeholderData: keepPreviousData,
    refetchInterval: (query) => {
      // 読み取りに失敗している間は定期の取り直しを止める（混んでいる DB を読み続けない）。戻すのは利用者の再試行（#4217）。
      if (query.state.status === "error") return false;
      return documentsHaveActiveWork(query.state.data?.items) || options.graceActive
        ? ACTIVE_REFETCH_INTERVAL_MS
        : false;
    },
  });
}

/**
 * 一覧の件数の「N 件（全 M 件）」の M（条件を外した全件）を数える（#1891）。絞り込み中（`enabled`）だけ取得する。
 * query key は一覧と同じ接頭辞（`["documents", …]` など）にし、一覧の invalidate で一緒に数え直す。
 * 一覧の query（ポーリング・`keepPreviousData`）とは別の query にして、一覧の再取得・失敗の扱いに影響させない。
 */
export function useListTotal(
  prefix: string,
  params: Record<string, unknown>,
  fetchTotal: () => Promise<number>,
  enabled: boolean,
) {
  return useQuery({
    queryKey: [prefix, "list-total", params] as const,
    queryFn: fetchTotal,
    enabled,
    // 件数の補助なので、失敗しても読み直さない（一覧の読み取りの失敗に重ねて DB を読まない。#4217）。
    retry: false,
  });
}

/**
 * 初回の取得に失敗したときだけエラーを返す(#311)。
 * データがあるときの再取得の失敗では前の内容を出したままにする(UX 契約 messaging.md §3.6)。
 */
export function initialLoadError(query: { data: unknown; error: unknown }): unknown {
  return query.data === undefined ? query.error : null;
}

/** 文書の chunk_set(variant)一覧。展開時のみ lazy 取得する。 */
export function useDocumentChunkSets(id: string | null, enabled = true) {
  return useQuery({
    queryKey: queryKeys.documentChunkSets(id ?? ""),
    queryFn: () => api.listDocumentChunkSets(id as string),
    enabled: id != null && enabled,
    retry: retryUnlessNotFound,
  });
}

/** 文書取込 segment/checkpoint 状態。 */
export function useDocumentIngestionSegments(id: string | null) {
  return useQuery({
    queryKey: queryKeys.documentIngestionSegments(id ?? ""),
    queryFn: () => api.listDocumentIngestionSegments(id as string),
    enabled: id != null,
    retry: retryUnlessNotFound,
  });
}

/** 文書単位の取込 job 履歴。workspace 側の一括ポーリングで更新する。 */
export function useDocumentIngestionJobs(id: string | null) {
  return useQuery({
    queryKey: queryKeys.documentIngestionJobs(id ?? ""),
    queryFn: () => api.listDocumentIngestionJobs(id as string),
    enabled: id != null,
    retry: retryUnlessNotFound,
  });
}

/** 失敗した segment checkpoint のみを再試行する取込 job を投入する。 */
export function useRetryFailedDocumentIngestionSegments() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, recipeId }: { id: string; recipeId: string | null }) =>
      api.retryFailedDocumentIngestionSegments(id, recipeId),
    onSuccess: (job, variables) => {
      qc.invalidateQueries({ queryKey: queryKeys.document(variables.id) });
      qc.invalidateQueries({
        queryKey: queryKeys.documentRecipes(variables.id),
      });
      qc.invalidateQueries({
        queryKey: queryKeys.documentIngestionJobs(variables.id),
      });
      qc.invalidateQueries({
        queryKey: queryKeys.documentIngestionSegments(variables.id),
      });
      qc.invalidateQueries({ queryKey: ["documents", "ingestion-jobs"] });
      qc.invalidateQueries({
        queryKey: ["documents", "ingestion-jobs", job.id],
      });
    },
  });
}

/** 文書が所属するナレッジベース一覧。 */
export function useDocumentKnowledgeBases(id: string | null) {
  return useQuery({
    queryKey: queryKeys.documentKnowledgeBases(id ?? ""),
    queryFn: () => api.listDocumentKnowledgeBases(id as string),
    enabled: id != null,
  });
}

/** 文書の章節（章節ナビゲーション。#713）。人の修正が無ければ抽出結果の章節。 */
export function useDocumentSections(id: string | null, recipeId: string | null) {
  return useQuery({
    queryKey: queryKeys.documentSections(id ?? "", recipeId),
    queryFn: () => api.getDocumentSections(id as string, recipeId),
    enabled: id != null,
  });
}

/** 人が修正した章節の保存と、抽出結果への戻し（#713）。章節はすべての処理レシピで共有する。 */
export function useSaveDocumentSections(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: DocumentSectionsSaveRequest) => api.saveDocumentSections(id, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["documents", id, "sections"] }),
  });
}

export function useResetDocumentSections(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (recipeId: string | null) => api.resetDocumentSections(id, recipeId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["documents", id, "sections"] }),
  });
}

/** 人が修正した章節の履歴（#4171）。`documents/{id}/sections` の下のキーなので保存・戻しで読み直す。 */
export function useDocumentSectionRevisions(
  id: string,
  recipeId: string | null,
  enabled: boolean,
) {
  return useQuery({
    queryKey: [...queryKeys.documentSectionRevisions(id), recipeId],
    queryFn: () => api.listDocumentSectionRevisions(id, recipeId),
    enabled,
    retry: retryUnlessNotFound,
  });
}

export function documentSectionRevisionDiffQuery(
  id: string,
  revisionNo: number,
  options: { against: number | null; offset: number; limit: number },
) {
  return {
    queryKey: [...queryKeys.documentSectionRevisions(id), revisionNo, "diff", options],
    queryFn: () => api.diffDocumentSectionRevision(id, revisionNo, options),
    retry: retryUnlessNotFound,
  };
}

export function useRestoreDocumentSectionRevision(id: string) {
  const qc = useQueryClient();
  const invalidate = () => qc.invalidateQueries({ queryKey: ["documents", id, "sections"] });
  return useMutation({
    mutationFn: ({
      revisionNo,
      expectedRevision,
      recipeId,
    }: {
      revisionNo: number;
      expectedRevision: number | null;
      recipeId: string | null;
    }) =>
      api.restoreDocumentSectionRevision(id, revisionNo, {
        expected_revision: expectedRevision,
        recipe_id: recipeId,
      }),
    onSuccess: invalidate,
    // 409（ほかの保存が先に入った）は今の状態を読み込み直す。
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) void invalidate();
    },
  });
}

/** 章節の抽出規則の全体の既定（#715）。 */
export function useSectionRulesSettings() {
  return useQuery({
    queryKey: ["settings", "section-rules"] as const,
    queryFn: () => api.getSectionRulesSettings(),
  });
}

/** 章節の抽出規則の保存（#715。「既定に戻す」も既定値の保存。#5468）。章節ナビゲーションは取得のたびに規則を当てるので読み直す。 */
export function useSaveSectionRulesSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ version, ...body }: { version: string; mode: SectionRulesMode; rules: SectionRule[] }) =>
      api.saveSectionRulesSettings(version, body),
    onSuccess: (data) => {
      qc.setQueryData(["settings", "section-rules"], data);
      void qc.invalidateQueries({ queryKey: ["documents"] });
    },
  });
}

export function useDocumentRecipeChunks(
  id: string | null,
  recipeId: string | null,
) {
  return useQuery({
    queryKey: queryKeys.documentRecipeChunks(id ?? "", recipeId ?? ""),
    queryFn: () =>
      api.listDocumentRecipeChunks(id as string, recipeId as string),
    enabled: id != null && recipeId != null,
    retry: retryUnlessNotFound,
  });
}

export function usePreviewDocumentRecipeChunks() {
  return useMutation({
    mutationFn: ({
      id,
      recipeId,
      payload,
    }: {
      id: string;
      recipeId: string;
      payload: DocumentChunkPreviewRequest;
    }) => api.previewDocumentRecipeChunks(id, recipeId, payload),
  });
}

export function useDocumentRecipeExtractionExport(
  id: string | null,
  recipeId: string | null,
  format: DocumentExtractionExportFormat,
) {
  return useQuery({
    queryKey: queryKeys.documentRecipeExtractionExport(
      id ?? "",
      recipeId ?? "",
      format,
    ),
    queryFn: () =>
      api.exportDocumentRecipeExtraction(
        id as string,
        recipeId as string,
        format,
      ),
    enabled: id != null && recipeId != null,
    retry: retryUnlessNotFound,
  });
}

function invalidateDocumentRecipeQueries(qc: QueryClient, documentId: string) {
  qc.invalidateQueries({ queryKey: queryKeys.documentRecipes(documentId) });
  qc.invalidateQueries({ queryKey: ["documents", documentId, "recipes"] });
  qc.invalidateQueries({
    queryKey: queryKeys.documentIngestionJobs(documentId),
  });
  qc.invalidateQueries({
    queryKey: queryKeys.documentIngestionSegments(documentId),
  });
  qc.invalidateQueries({ queryKey: queryKeys.document(documentId) });
}

export function useCreateDocumentRecipe() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, copyFrom }: { id: string; copyFrom: string | null }) =>
      api.createDocumentRecipe(id, copyFrom),
    onSuccess: (recipe, variables) => {
      // 取り直しの応答を待つ間も、追加したレシピを一覧から選べるようにする（#7658）。
      qc.setQueryData(
        queryKeys.documentRecipes(variables.id),
        (current: Array<typeof recipe> | undefined) =>
          current && [...current, recipe].sort((a, b) => a.slot_no - b.slot_no),
      );
      invalidateDocumentRecipeQueries(qc, variables.id);
    },
  });
}

export function useDeleteDocumentRecipe() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, recipeId }: { id: string; recipeId: string }) =>
      api.deleteDocumentRecipe(id, recipeId),
    onSuccess: (_result, variables) =>
      invalidateDocumentRecipeQueries(qc, variables.id),
  });
}

export function useUpdateDocumentRecipe() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      recipeId,
      version,
      config,
    }: {
      id: string;
      recipeId: string;
      version: string;
      config: DocumentProcessingConfig;
    }) => api.updateDocumentRecipe(id, recipeId, version, config),
    onSuccess: (recipe, variables) => {
      qc.setQueryData(
        queryKeys.documentRecipes(variables.id),
        (current: Array<typeof recipe> | undefined) =>
          current?.map((item) =>
            item.recipe_id === recipe.recipe_id ? recipe : item,
          ),
      );
    },
  });
}

export function useEnqueueDocumentRecipeJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      recipeId,
      phase,
    }: {
      id: string;
      recipeId: string;
      phase: IngestionJobPhase;
    }) => api.enqueueDocumentRecipeJob(id, recipeId, phase),
    onSuccess: (_job, variables) =>
      invalidateDocumentRecipeQueries(qc, variables.id),
  });
}

export function useApproveDocumentRecipe() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      recipeId,
      payload,
    }: {
      id: string;
      recipeId: string;
      payload?: DocumentReviewEditsRequest;
    }) => api.approveDocumentRecipe(id, recipeId, payload),
    onSuccess: (_job, variables) =>
      invalidateDocumentRecipeQueries(qc, variables.id),
  });
}

export function useSaveDocumentRecipeReviewEdits() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      recipeId,
      payload,
    }: {
      id: string;
      recipeId: string;
      payload: DocumentReviewEditsRequest;
    }) => api.saveDocumentRecipeReviewEdits(id, recipeId, payload),
    onSuccess: (_recipe, variables) =>
      invalidateDocumentRecipeQueries(qc, variables.id),
    // 409（ほかの保存が先に同じ箇所を変えた・承認済み）は、今の抽出結果と状態を読み込み直す（#2616）。
    onError: (error, variables) => {
      if (error instanceof ApiError && error.status === 409) {
        invalidateDocumentRecipeQueries(qc, variables.id);
      }
    },
  });
}

/**
 * レシピの索引の版の履歴（#4170）。レシピか最新の job の状態が変わったら読み直す（どちらも文書の画面が
 * 読み直しているので、この一覧のための定期の読み直しはしない）。読み直す間は、同じレシピの前の内容を出す。
 */
export function useDocumentRecipeVersions(id: string, recipe: DocumentRecipeView, enabled: boolean) {
  const jobs = useDocumentIngestionJobs(id);
  const recipeId = recipe.recipe_id;
  // 切替でレシピが索引済みになった後に job が終わるので、job の状態も見る。
  const job = jobs.data?.find((item) => item.recipe_id === recipeId);
  return useQuery({
    queryKey: [
      ...queryKeys.documentRecipeVersions(id, recipeId),
      recipe.status,
      recipe.active_chunk_set_id,
      recipe.candidate_chunk_set_id,
      job?.id,
      job?.status,
    ],
    queryFn: () => api.listDocumentRecipeVersions(id, recipeId),
    enabled,
    staleTime: 0,
    placeholderData: (previous, query) =>
      query?.queryKey[1] === id && query.queryKey[3] === recipeId ? previous : undefined,
    retry: retryUnlessNotFound,
  });
}

export function useActivateDocumentRecipeVersion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      recipeId,
      chunkSetId,
      expectedActiveChunkSetId,
    }: {
      id: string;
      recipeId: string;
      chunkSetId: string;
      expectedActiveChunkSetId: string;
    }) => api.activateDocumentRecipeVersion(id, recipeId, chunkSetId, expectedActiveChunkSetId),
    // 失敗でも読み直す（ほかの切り替えが先に入った・期限を過ぎた・応答だけが届かなかった）。
    onSettled: (_recipe, _error, variables) => invalidateDocumentRecipeQueries(qc, variables.id),
  });
}

/** 確認待ちの版の破棄（#4170）。 */
export function useDiscardDocumentRecipeVersion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, recipeId, chunkSetId }: { id: string; recipeId: string; chunkSetId: string }) =>
      api.discardDocumentRecipeVersion(id, recipeId, chunkSetId),
    // 失敗でも読み直す（ほかの操作か再処理で、確認待ちが先に終わった）。
    onSettled: (_recipe, _error, variables) => invalidateDocumentRecipeQueries(qc, variables.id),
  });
}

/** 2 つの版の Chunk の差（#4170）。版の中身は変わらないので、画面を開いている間は読み直さない。 */
export function useDocumentChunkSetDiff(
  id: string,
  recipeId: string,
  baseId: string,
  targetId: string
) {
  return useQuery({
    queryKey: [...queryKeys.documentRecipeVersions(id, recipeId), "diff", baseId, targetId],
    queryFn: () => api.getDocumentChunkSetDiff(id, recipeId, baseId, targetId),
    retry: retryUnlessNotFound,
  });
}

/** 抽出の修正の履歴（#2644）。保存・復元で読み直す（`documents/{id}/recipes` の下のキー）。 */
export function useDocumentRecipeExtractionRevisions(
  id: string,
  recipeId: string | null,
  enabled: boolean,
) {
  return useQuery({
    queryKey: queryKeys.documentRecipeExtractionRevisions(id, recipeId ?? ""),
    queryFn: () => api.listDocumentRecipeExtractionRevisions(id, recipeId as string),
    enabled: enabled && recipeId != null,
    retry: retryUnlessNotFound,
  });
}

export function documentRecipeExtractionRevisionDiffQuery(
  id: string,
  recipeId: string,
  revisionNo: number,
  options: { against: number | null; offset: number; limit: number },
) {
  return {
    queryKey: [
      ...queryKeys.documentRecipeExtractionRevisions(id, recipeId),
      revisionNo,
      "diff",
      options,
    ],
    queryFn: () => api.diffDocumentRecipeExtractionRevision(id, recipeId, revisionNo, options),
    retry: retryUnlessNotFound,
  };
}

export function useRestoreDocumentRecipeExtractionRevision() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      recipeId,
      revisionNo,
      expectedExtractionRecipeId,
    }: {
      id: string;
      recipeId: string;
      revisionNo: number;
      expectedExtractionRecipeId: string;
    }) =>
      api.restoreDocumentRecipeExtractionRevision(
        id,
        recipeId,
        revisionNo,
        expectedExtractionRecipeId,
      ),
    onSuccess: (_recipe, variables) => invalidateDocumentRecipeQueries(qc, variables.id),
    // 409（ほかの保存が先に入った・確認待ちでなくなった）は今の状態を読み込み直す。
    onError: (error, variables) => {
      if (error instanceof ApiError && error.status === 409) {
        invalidateDocumentRecipeQueries(qc, variables.id);
      }
    },
  });
}

/** 分類の一覧を変える操作（作成・名前の変更・並べ替え・削除）。終わったら一覧と文書を読み直す。 */
export function useDocumentCategoryMutation<TVariables, TResult>(
  mutationFn: (variables: TVariables) => Promise<TResult>,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.documentCategories });
      // 名前の変更は文書の分類の値も変える（文書の詳細・一覧を読み直す。どちらも "documents" で始まる）。
      qc.invalidateQueries({ queryKey: ["documents"] });
    },
  });
}

/** 文書の分類と有効期間を保存する。 */
export function useSaveDocumentClassification() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, version, payload }: { id: string; version: string; payload: DocumentClassification }) =>
      api.saveDocumentClassification(id, version, payload),
    onSuccess: (detail) => {
      qc.setQueryData(queryKeys.document(detail.id), detail);
      // 分類の一覧の文書の数を読み直す。
      qc.invalidateQueries({ queryKey: queryKeys.documentCategories });
    },
  });
}

/** 文書を置き換えた新しい版を設定・解除する（#1248）。一覧の旧版の印も変わるので取り直す。 */
export function useSaveDocumentSupersededBy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: DocumentSupersededByRequest }) =>
      api.saveDocumentSupersededBy(id, payload),
    onSuccess: (detail) => {
      qc.setQueryData(queryKeys.document(detail.id), detail);
      // 一覧（key の 2 番目が条件の object）だけを取り直す。開いている文書の詳細・レシピなどは取り直さない。
      qc.invalidateQueries({
        predicate: (query) =>
          query.queryKey[0] === "documents" &&
          typeof query.queryKey[1] === "object" &&
          query.queryKey[1] !== null,
      });
    },
  });
}

export function useReplaceDocumentKnowledgeBases() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      version,
      payload,
    }: {
      id: string;
      version: string;
      payload: DocumentKnowledgeBaseReplaceRequest;
    }) => api.replaceDocumentKnowledgeBases(id, version, payload),
    onSuccess: (data, variables) => {
      qc.setQueryData(queryKeys.documentKnowledgeBases(variables.id), data);
      qc.invalidateQueries({ queryKey: queryKeys.document(variables.id) });
      qc.invalidateQueries({
        queryKey: queryKeys.documentChunkSets(variables.id),
      });
      qc.invalidateQueries({ queryKey: ["documents"] });
      qc.invalidateQueries({ queryKey: ["knowledge-bases"] });
    },
  });
}

/** ドキュメント本体と検索 index を削除する。 */
export function useDeleteDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({id, fileName}: {id: string; fileName: string}) => api.deleteDocument(id, fileName),
    onSuccess: (result) => {
      qc.removeQueries({ queryKey: queryKeys.document(result.id) });
      qc.invalidateQueries({ queryKey: ["documents"] });
      qc.invalidateQueries({ queryKey: ["documents", "ingestion-jobs"] });
      qc.invalidateQueries({ queryKey: ["knowledge-bases"] });
    },
  });
}

/** 1 件も送り終えないうちに、利用者が送信を中止した（#7985）。 */
export function isUploadCancelled(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

/** ファイルアップロード。失敗・中止でも、サーバーが保存したものがあれば一覧に出す。 */
export function useUploadDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      file,
      knowledgeBaseIds = [],
      classification,
      onProgress,
      signal,
    }: {
      file: File;
      knowledgeBaseIds?: string[];
      /** すべてのファイルに設定する分類と有効期間（未選択なら設定しない。#5464）。 */
      classification?: DocumentClassification | null;
      /** 送信の進み具合（送信済み / 合計のバイト数。#306）。 */
      onProgress?: (progress: UploadProgress) => void;
      signal?: AbortSignal;
    }) =>
      api.uploadDocument(
        file,
        knowledgeBaseIds,
        (transfer) => onProgress?.(uploadProgressOf(0, file.size, transfer, file.size)),
        classification,
        signal,
      ),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["documents"] });
      qc.invalidateQueries({ queryKey: ["knowledge-bases"] });
    },
  });
}

/**
 * 複数ファイルアップロード。
 *
 * 1 リクエストの合計が 1 ファイルの上限以内になるよう分けて送り（前段 nginx の body 上限で一括全体が
 * 413 にならないように）、上限を超えるファイルは送らずに失敗として返す（#280）。途中のまとまりが
 * 失敗しても、それまでに保存できたファイルの結果は残す。認証切れ・権限なしは中断して投げ直す。
 * 送信の進み具合は、送るファイル全体のバイト数に対する送信済みのバイト数で通知する（#306）。
 *
 * `signal` で中止すると、送っている途中のまとまりを止めて残りを送らず、送らなかったファイルを失敗として返す（#7985）。
 * 1 つのまとまりも終わっていなければ `AbortError` を投げる（`isUploadCancelled`）。
 */
export function useBatchUploadDocuments() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      files,
      knowledgeBaseIds = [],
      classification,
      maxUploadBytes,
      onProgress,
      signal,
    }: {
      files: File[];
      knowledgeBaseIds?: string[];
      /** すべてのファイルに設定する分類と有効期間（未選択なら設定しない。#5464）。 */
      classification?: DocumentClassification | null;
      /** 1 ファイルの上限（upload-policy の `max_bytes`）。 */
      maxUploadBytes: number;
      /** 送信の進み具合（送信済み / 合計のバイト数。#306）。 */
      onProgress?: (progress: UploadProgress) => void;
      signal?: AbortSignal;
    }): Promise<BatchUploadResult> => {
      const { groups, oversized } = planUploadRequests(files, maxUploadBytes);
      const results: BatchUploadResult[] = [];
      const failed: BatchUploadFailedItem[] = oversized.map((file) =>
        failedUploadItem(
          file,
          413,
          t("upload.error.fileTooLarge", { size: formatByteSize(maxUploadBytes) }),
        ),
      );
      const totalBytes = totalUploadBytes(groups.flat());
      let doneBytes = 0;
      let finishedGroups = 0;
      const notSent = (group: File[]) =>
        group.map((file) => failedUploadItem(file, 0, t("upload.cancelled.notSent")));
      for (const group of groups) {
        if (signal?.aborted) {
          failed.push(...notSent(group));
          continue;
        }
        const groupBytes = totalUploadBytes(group);
        try {
          results.push(
            await api.batchUploadDocuments(
              group,
              knowledgeBaseIds,
              (transfer) => onProgress?.(uploadProgressOf(doneBytes, groupBytes, transfer, totalBytes)),
              classification,
              signal,
            ),
          );
          finishedGroups += 1;
        } catch (error) {
          if (isUploadCancelled(error)) {
            if (finishedGroups === 0) throw error;
            failed.push(...notSent(group));
            continue;
          }
          if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
            throw error;
          }
          const status = error instanceof ApiError ? error.status : 0;
          const message = uploadErrorMessage(error);
          failed.push(...group.map((file) => failedUploadItem(file, status, message)));
          finishedGroups += 1;
        } finally {
          // 失敗したまとまりも「送信を終えた」量として数え、進み具合を後戻りさせない。
          doneBytes += groupBytes;
          onProgress?.({ sentBytes: doneBytes, totalBytes });
        }
      }
      return mergeBatchUploadResults(results, failed);
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["documents"] });
      qc.invalidateQueries({ queryKey: ["knowledge-bases"] });
    },
  });
}

/** 取込 job 詳細。 */
export function useIngestionJob(id: string | null) {
  return useQuery({
    queryKey: ["documents", "ingestion-jobs", id] as const,
    queryFn: () => api.getIngestionJob(id as string),
    enabled: id != null,
    refetchInterval: (query) =>
      ingestionJobIsActive(query.state.data?.status) ? 2000 : false,
  });
}

/** ナレッジベース一覧。 */
export function useKnowledgeBases(params: {
  status?: KnowledgeBaseStatus;
  q?: string;
  limit?: number;
  offset?: number;
} & ListSortParams) {
  return useQuery({
    queryKey: queryKeys.knowledgeBases(params),
    queryFn: () => api.listKnowledgeBases(params),
    // 検索語・絞り込み・ページを変えている間は、前の一覧を出したまま取り直す（表を Skeleton に戻さない。#535）。
    // 応答は query key ごとに持つので、遅れて返った古い条件の応答が新しい条件の一覧を上書きしない。
    placeholderData: keepPreviousData,
  });
}

/** ナレッジベース詳細(adapter_config を含む)。 */
export function useKnowledgeBase(id: string | null) {
  return useQuery({
    queryKey: queryKeys.knowledgeBase(id ?? ""),
    queryFn: () => api.getKnowledgeBase(id as string),
    enabled: id != null,
    // URL の対象が無い（404）ときは再試行せず、すぐ「対象が見つかりません」を出す（検索・回答プロファイルと同じ。#555）。
    retry: retryUnlessNotFound,
  });
}

/** ナレッジベースの項目抽出の定義（#548）。 */
export function useKnowledgeBaseExtractionFields(id: string) {
  return useQuery<KnowledgeBaseExtractionFieldsData>({
    queryKey: queryKeys.knowledgeBaseExtractionFields(id),
    queryFn: () => api.getKnowledgeBaseExtractionFields(id),
    retry: false,
  });
}

/** ナレッジベースの項目抽出の定義を保存する（#548）。 */
export function useUpdateKnowledgeBaseExtractionFields(id: string) {
  const onSuccess = useKnowledgeBaseExtractionFieldsSaved(id);
  return useMutation({
    mutationFn: ({ version, fields }: { version: string; fields: ExtractionFieldDefinition[] }) =>
      api.updateKnowledgeBaseExtractionFields(id, version, { fields }),
    onSuccess,
  });
}

/** ナレッジベースの項目抽出の定義を消し、全体の既定に戻す（#548。「全体の既定に戻す」の後の保存。#5543）。 */
export function useResetKnowledgeBaseExtractionFields(id: string) {
  const onSuccess = useKnowledgeBaseExtractionFieldsSaved(id);
  return useMutation({
    mutationFn: (version: string) =>
      api.updateKnowledgeBaseExtractionFields(id, version, { fields: null }),
    onSuccess,
  });
}

function useKnowledgeBaseExtractionFieldsSaved(id: string) {
  const qc = useQueryClient();
  return (data: KnowledgeBaseExtractionFieldsData) => {
    qc.setQueryData(queryKeys.knowledgeBaseExtractionFields(id), data);
    void qc.invalidateQueries({ queryKey: ["search", "extraction-fields"] });
  };
}

/** KB 詳細の Wiki の図の総覧（#5502）。開いたときだけ読む（`id` が null の間は読まない）。 */
export function useWikiGraphOverview(id: string | null, offset: number) {
  return useQuery({
    queryKey: [...queryKeys.knowledgeBaseWikiGraph(id ?? ""), offset],
    queryFn: () => api.getWikiGraphOverview(id as string, offset),
    enabled: id != null,
  });
}

/** ナレッジベース作成。 */
export function useCreateKnowledgeBase() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: KnowledgeBaseCreateRequest) =>
      api.createKnowledgeBase(payload),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["knowledge-bases"] });
    },
  });
}

/** ナレッジベース更新。 */
export function useUpdateKnowledgeBase() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      version,
      payload,
    }: {
      id: string;
      version: string;
      payload: KnowledgeBaseUpdateRequest;
    }) => api.updateKnowledgeBase(id, version, payload),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["knowledge-bases"] });
    },
  });
}

/** ナレッジベースをアーカイブする。 */
export function useArchiveKnowledgeBase() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.archiveKnowledgeBase(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["knowledge-bases"] });
      qc.invalidateQueries({ queryKey: ["documents"] });
    },
  });
}

/** 選択肢として 1 回に取得する KB の件数。これを超える分は「さらに表示」で次のページを取る。 */
export const KNOWLEDGE_BASE_SEARCH_PAGE_SIZE = DEFAULT_PAGE_SIZE;

/**
 * KB を選ぶ UI 用のサーバー側検索（名前・説明の部分一致 + ページング。#302）。
 * 先頭のページだけで打ち切らず、`fetchNextPage` で続きを取れる。検索語を変えている間は
 * 直前の結果を出したままにする（一覧が空に戻ってちらつかないように）。
 */
export function useKnowledgeBaseSearch(
  params: { status?: KnowledgeBaseStatus; q?: string },
  { enabled = true }: { enabled?: boolean } = {},
) {
  return useInfiniteQuery({
    queryKey: queryKeys.knowledgeBaseSearch(params),
    queryFn: ({ pageParam }) =>
      api.listKnowledgeBases({
        ...params,
        limit: KNOWLEDGE_BASE_SEARCH_PAGE_SIZE,
        offset: pageParam,
      }),
    initialPageParam: 0,
    getNextPageParam: (lastPage) =>
      lastPage.has_next ? lastPage.offset + lastPage.items.length : undefined,
    placeholderData: keepPreviousData,
    enabled,
  });
}

/** 文書を選ぶ一覧（`DocumentPicker`）で 1 回に取得する件数。続きは「さらに読み込む」で取る（#600）。 */
export const DOCUMENT_CANDIDATE_PAGE_SIZE = 100;

/** 文書を選ぶ一覧の候補の取り方（どの範囲の文書を、どの API から取るか）。 */
export interface DocumentCandidateSource<T> {
  queryKey: (q: string | undefined) => readonly unknown[];
  listPage: (params: { q?: string; limit: number; offset: number }) => Promise<Page<T>>;
}

/** すべての文書から選ぶ（ナレッジベースの「文書を追加」）。 */
export const ALL_DOCUMENT_CANDIDATES: DocumentCandidateSource<DocumentSummary> = {
  queryKey: (q) => [...queryKeys.documents({ q, limit: DOCUMENT_CANDIDATE_PAGE_SIZE }), "candidates"],
  listPage: (params) => api.listDocuments(params),
};

/**
 * 業務ガイドの資料に選べる文書。範囲（プロファイルのナレッジベース）は backend が決め、文書の一覧の権限が
 * 無い利用者も選べる（D-7644）。
 */
export function supportGuideDocumentCandidates(
  searchAnswerProfileId: string,
): DocumentCandidateSource<SupportGuideDocumentCandidate> {
  return {
    queryKey: (q) => ["search-answer-profiles", searchAnswerProfileId, "document-candidates", q ?? ""],
    listPage: (params) => api.listSupportGuideDocumentCandidates(searchAnswerProfileId, params),
  };
}

/**
 * 文書を選ぶ一覧の候補（文書名のサーバー側検索 + ページング。#600）。数千〜数万件の文書を一度に読まず、
 * `fetchNextPage` で続きを積む。検索語を変えている間は直前の候補を出したままにする。
 */
export function useDocumentCandidates<T>(
  source: DocumentCandidateSource<T>,
  q: string | undefined,
  options: { enabled?: boolean } = {},
) {
  return useInfiniteQuery({
    queryKey: source.queryKey(q),
    queryFn: ({ pageParam }) => source.listPage({ q, limit: DOCUMENT_CANDIDATE_PAGE_SIZE, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (lastPage) =>
      lastPage.has_next ? lastPage.offset + lastPage.items.length : undefined,
    placeholderData: keepPreviousData,
    enabled: options.enabled ?? true,
  });
}

/**
 * 画面側で絞り込む KB の件数の上限（= 一覧 API の `limit` の最大値。1 回の取得で全件が揃う）。
 * これを超えるときはサーバー側の検索（`GET /api/knowledge-bases?q=`）に切り替え、全件を読まない（#578）。
 */
export const KNOWLEDGE_BASE_LOCAL_FILTER_LIMIT = 200;

/**
 * KB の選択肢（検索できる選択部品用。#578）。
 *
 * - まず先頭の 200 件（`KNOWLEDGE_BASE_LOCAL_FILTER_LIMIT`）を 1 回で取る。全件がそこに収まれば、
 *   選択肢は手元の全件で、検索は画面側で絞り込む（`remote: false`。1 文字ごとに問い合わせない）。
 * - 収まらない（201 件以上）ときは、検索語 `q` でサーバー側を検索し、100 件ずつ続きを読む（`remote: true`）。
 *   全件をページ送りで読み切らない（数百件でも最初の表示と検索が遅くならない）。
 */
export function useKnowledgeBaseChoices(params: { status?: KnowledgeBaseStatus; q: string }) {
  const head = useQuery({
    queryKey: queryKeys.knowledgeBases({
      status: params.status,
      limit: KNOWLEDGE_BASE_LOCAL_FILTER_LIMIT,
      offset: 0,
    }),
    queryFn: () =>
      api.listKnowledgeBases({
        status: params.status,
        limit: KNOWLEDGE_BASE_LOCAL_FILTER_LIMIT,
        offset: 0,
      }),
  });
  const remote = Boolean(head.data?.has_next);
  const search = useKnowledgeBaseSearch(
    { status: params.status, q: params.q || undefined },
    { enabled: remote },
  );
  const items: KnowledgeBaseSummary[] = remote
    ? (search.data?.pages.flatMap((page) => page.items) ?? [])
    : (head.data?.items ?? []);
  return {
    /** サーバー側で検索している（全件を持たない）。 */
    remote,
    items,
    /** 条件（status）に合う KB の総数（検索語によらない）。 */
    total: head.data?.total ?? 0,
    /** 検索語に一致する件数（サーバー側の検索のとき）。 */
    matchedTotal: remote ? (search.data?.pages[0]?.total ?? 0) : items.length,
    isPending: head.isPending || (remote && search.isPending),
    isError: head.isError || (remote && search.isError),
    /** 候補を 1 件も読み取れないまま失敗した（候補なしと分けて、欄の直下に失敗と再試行を出す。#4817）。 */
    loadFailed:
      (head.isError && head.data === undefined) || (remote && search.isError && search.data === undefined),
    error: head.error ?? search.error,
    isFetching: head.isFetching || search.isFetching,
    /** 検索語を変えて取り直している（前の結果を出したまま）。 */
    searching: remote && search.isPlaceholderData && search.isFetching,
    hasMore: remote && Boolean(search.hasNextPage),
    loadingMore: remote && search.isFetchingNextPage,
    loadMore: () => void search.fetchNextPage(),
    refetch: () => {
      void head.refetch();
      if (remote) void search.refetch();
    },
  };
}

/** 一覧 API の `ids` の上限（backend の `MAX_KNOWLEDGE_BASE_ID_FILTER`）。 */
const KNOWLEDGE_BASE_ID_LOOKUP_LIMIT = 200;

/**
 * 選択済みの KB を ID で引く（アーカイブ済みを含む。#302）。検索結果のページに無い選択済みの
 * KB もチップに名前と状態を出すために使う。返らない ID は、存在しないか利用者の範囲外。
 */
export function useKnowledgeBasesByIds(ids: string[]) {
  const sorted = [...new Set(ids)].sort().slice(0, KNOWLEDGE_BASE_ID_LOOKUP_LIMIT);
  return useQuery({
    queryKey: queryKeys.knowledgeBases({ ids: sorted, limit: KNOWLEDGE_BASE_ID_LOOKUP_LIMIT }),
    queryFn: () => api.listKnowledgeBases({ ids: sorted, limit: KNOWLEDGE_BASE_ID_LOOKUP_LIMIT }),
    enabled: sorted.length > 0,
    placeholderData: keepPreviousData,
  });
}

/** 検索・回答プロファイル(Search Answer Profile)一覧。 */
export function useSearchAnswerProfiles(params: {
  status?: SearchAnswerProfileStatus;
  q?: string;
  limit?: number;
  offset?: number;
} & ListSortParams) {
  return useQuery({
    queryKey: queryKeys.searchAnswerProfiles(params),
    queryFn: () => api.listSearchAnswerProfiles(params),
    // 検索語・絞り込み・ページを変えている間は、前の一覧を出したまま取り直す（#535。useKnowledgeBases と同じ）。
    placeholderData: keepPreviousData,
  });
}

/** 検索・回答プロファイル詳細(config・参照 KB を含む)。 */
export function useSearchAnswerProfile(id: string | null) {
  return useQuery({
    queryKey: queryKeys.searchAnswerProfile(id ?? ""),
    queryFn: () => api.getSearchAnswerProfile(id as string),
    enabled: id != null,
    // URL の `?id=` の対象が無い（404）ときは再試行せず、すぐ「見つかりません」を出す。
    retry: retryUnlessNotFound,
  });
}

/**
 * プロファイルの窓口の上書きと業務ガイドの引き継ぎ先が継承する、システム設定の窓口（#2683）。
 * 空の欄の placeholder と「有効な窓口」の出どころに使う（値は入力欄にコピーしない）。
 */
export function useInheritedAnswerContact() {
  return useQuery({
    queryKey: queryKeys.inheritedAnswerContact(),
    queryFn: () => api.getInheritedAnswerContact(),
    staleTime: 30_000,
  });
}

/** 検索・回答プロファイルの登録済みQ&A(類似問)。 */
export function useApprovedFaq(searchAnswerProfileId: string) {
  return useQuery({
    queryKey: ["search-answer-profiles", searchAnswerProfileId, "approved-faq"],
    queryFn: () => api.getApprovedFaq(searchAnswerProfileId),
  });
}

/** FAQ の追加・削除・取込。成功時は一覧 cache を結果で置き換える。 */
export function useApprovedFaqMutation<TArgs, TData extends ApprovedFaqListData = ApprovedFaqMutationData>(
  searchAnswerProfileId: string,
  mutationFn: (args: TArgs) => Promise<TData>,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: (data) => {
      qc.setQueryData(["search-answer-profiles", searchAnswerProfileId, "approved-faq"], data);
    },
  });
}

/** 検索・回答プロファイルの用語・同義語と回答ルール。 */
export function useRuntimeKnowledge(searchAnswerProfileId: string) {
  return useQuery({
    queryKey: ["search-answer-profiles", searchAnswerProfileId, "runtime-knowledge"],
    queryFn: () => api.getRuntimeKnowledge(searchAnswerProfileId),
  });
}

/** 用語・同義語と回答ルールの 1 行追加・更新・削除。 */
export function useEditRuntimeKnowledge(searchAnswerProfileId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ version, body }: { version: string; body: RuntimeKnowledgeEditRequest }) =>
      api.editRuntimeKnowledge(searchAnswerProfileId, version, body),
    onSuccess: (data) => {
      qc.setQueryData(
        ["search-answer-profiles", searchAnswerProfileId, "runtime-knowledge"],
        data,
      );
    },
  });
}

// --- 業務ガイド（#1237） ---

function supportGuideKeys(searchAnswerProfileId: string) {
  const root = ["search-answer-profiles", searchAnswerProfileId, "support-guides"] as const;
  return {
    root,
    list: [...root, "list"] as const,
    detail: (guideId: string) => [...root, "detail", guideId] as const,
    revision: (guideId: string, revision: number) =>
      [...root, "revision", guideId, revision] as const,
  };
}

/** 業務ガイドの一覧。 */
export function useSupportGuides(searchAnswerProfileId: string) {
  return useQuery({
    queryKey: supportGuideKeys(searchAnswerProfileId).list,
    queryFn: () => api.listSupportGuides(searchAnswerProfileId),
  });
}

/** 業務ガイドの下書き・公開の版・履歴。 */
export function useSupportGuide(searchAnswerProfileId: string, guideId: string | null) {
  return useQuery({
    queryKey: supportGuideKeys(searchAnswerProfileId).detail(guideId ?? ""),
    queryFn: () => api.getSupportGuide(searchAnswerProfileId, guideId as string),
    enabled: guideId != null,
  });
}

/** 公開した版の内容（「この版を見る」）。 */
export function useSupportGuideRevision(
  searchAnswerProfileId: string,
  guideId: string | null,
  revision: number | null,
) {
  return useQuery({
    queryKey: supportGuideKeys(searchAnswerProfileId).revision(guideId ?? "", revision ?? 0),
    queryFn: () =>
      api.getSupportGuideRevision(searchAnswerProfileId, guideId as string, revision as number),
    enabled: guideId != null && revision != null,
  });
}

/**
 * 業務ガイドを変える操作（作成・下書きの保存・公開・ロールバック）。
 * 返った詳細を詳細の cache に入れ、一覧を読み直す。
 */
export function useSupportGuideMutation<TArgs>(
  searchAnswerProfileId: string,
  mutationFn: (args: TArgs) => Promise<SupportGuideDetail>,
) {
  const qc = useQueryClient();
  const keys = supportGuideKeys(searchAnswerProfileId);
  return useMutation({
    mutationFn,
    onSuccess: (data) => {
      qc.setQueryData(keys.detail(data.guide_id), data);
      void qc.invalidateQueries({ queryKey: keys.list });
    },
  });
}

/** 業務ガイドの削除（下書き・公開の版・履歴とも）。 */
export function useDeleteSupportGuide(searchAnswerProfileId: string) {
  const qc = useQueryClient();
  const keys = supportGuideKeys(searchAnswerProfileId);
  return useMutation({
    mutationFn: (guideId: string) => api.deleteSupportGuide(searchAnswerProfileId, guideId),
    // ほかの人が先に消していた失敗（404）でも、一覧を今の状態にする。
    onSettled: () => qc.invalidateQueries({ queryKey: keys.list }),
  });
}

/** 下書きの保存（guideId が無ければ作成）。 */
export function useSaveSupportGuide(searchAnswerProfileId: string) {
  return useSupportGuideMutation(
    searchAnswerProfileId,
    ({
      guideId,
      draft,
      baseRevision,
    }: {
      guideId: string | null;
      draft: SupportGuideContent;
      baseRevision: number | null;
    }) =>
      guideId && baseRevision != null
        ? api.saveSupportGuideDraft(searchAnswerProfileId, guideId, draft, baseRevision)
        : api.createSupportGuide(searchAnswerProfileId, draft),
  );
}

/**
 * 保存した下書きで試しに答える（#1288）。公開の版・一覧は変わらないので、キャッシュは無効にしない。
 */
export function useTrySupportGuideDraft(searchAnswerProfileId: string) {
  return useMutation({
    mutationFn: (args: {
      guideId: string;
      query: string;
      draftRevision: number;
    }) =>
      api.trySupportGuideDraft(searchAnswerProfileId, args.guideId, {
        query: args.query,
        draft_revision: args.draftRevision,
      }),
  });
}

/** 編集できるプロンプトと、回答フローの各段の読み取り専用プロンプト。 */
export function useAnswerPrompts() {
  return useQuery({ queryKey: ["settings", "answer-prompts"], queryFn: api.getAnswerPrompts });
}

/** 編集できるプロンプトの保存(content あり)と既定値への復帰(content なし)。 */
export function useSaveAnswerPrompt() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ key, version, content }: { key: AnswerPromptKey; version: string; content: string | null }) =>
      content === null ? api.resetAnswerPrompt(key, version) : api.saveAnswerPrompt(key, version, content),
    onSuccess: (data) => qc.setQueryData(["settings", "answer-prompts"], data),
  });
}

/** 回答 feedback を検索・回答プロファイルの Approved FAQ へ登録する(同じ質問は置き換える)。 */
export function usePromoteFeedbackToApprovedFaq() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (feedbackId: string) => api.promoteFeedbackToApprovedFaq(feedbackId),
    onSuccess: (result) => {
      qc.invalidateQueries({ queryKey: ["search-answer-profiles", result.search_answer_profile_id, "approved-faq"] });
    },
  });
}

/** 回答 feedback から品質評価のケース（評価リクエストの Excel の 1 行）を作ってダウンロードする（#2065）。 */
export function useFeedbackEvaluationCase() {
  return useMutation({
    mutationFn: (feedbackId: string) => api.downloadFeedbackEvaluationCase(feedbackId),
  });
}

/** 回答の検索と生成の全体既定(#593)。 */
export function useAnsweringSettings() {
  return useQuery({
    queryKey: ["settings", "answering"],
    queryFn: api.getAnsweringSettings,
    retry: false,
  });
}

/** 回答の検索と生成の全体既定を保存する(送った項目だけを変える)。 */
export function useUpdateAnsweringSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ version, body }: { version: string; body: AnsweringSettingsUpdate }) =>
      api.updateAnsweringSettings(version, body),
    onSuccess: (data) => {
      qc.setQueryData(["settings", "answering"], data);
    },
  });
}

/** 登録した用語・同義語を回答の補助情報に使うか(「回答プロンプト」の画面。#7643)。 */
export function useAnswerTermSettings() {
  return useQuery({
    queryKey: ["settings", "answer-terms"],
    queryFn: api.getAnswerTermSettings,
    retry: false,
  });
}

/** 用語・同義語の使用を保存する。 */
export function useUpdateAnswerTermSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: AnswerTermSettings) => api.updateAnswerTermSettings(body),
    onSuccess: (data) => {
      qc.setQueryData(["settings", "answer-terms"], data);
    },
  });
}

/** 回答の記録の保持日数。 */
export function useAnswerRecordSettings() {
  return useQuery({
    queryKey: ["settings", "answer-records"],
    queryFn: api.getAnswerRecordSettings,
  });
}

/** 回答の記録の保持日数を保存する(期限切れは backend が削除する)。 */
export function useUpdateAnswerRecordSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (retentionDays: number) =>
      api.updateAnswerRecordSettings({ retention_days: retentionDays }),
    onSuccess: (data) => {
      qc.setQueryData(["settings", "answer-records"], data);
      qc.invalidateQueries({ queryKey: ["answer-records"] });
    },
  });
}

/** 検索・回答プロファイル作成。 */
export function useCreateSearchAnswerProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: SearchAnswerProfileCreateRequest) =>
      api.createSearchAnswerProfile(payload),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["search-answer-profiles"] });
    },
  });
}

/** 検索・回答プロファイル更新。 */
export function useUpdateSearchAnswerProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      version,
      payload,
    }: {
      id: string;
      version: string;
      payload: SearchAnswerProfileUpdateRequest;
    }) => api.updateSearchAnswerProfile(id, version, payload),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["search-answer-profiles"] });
    },
  });
}

/** 管理者向けフィードバック集計。 */
export function useFeedbackDashboard(params: FeedbackListParams) {
  return useQuery({
    queryKey: queryKeys.feedback(params),
    queryFn: () => api.listFeedback(params),
    // 並べ替え・ページを変えている間は、前の一覧を出したまま取り直す（見出しのフォーカスを失わない。#7461）。
    placeholderData: keepPreviousData,
  });
}

/** 管理者向けフィードバック本文・実行情報を、drawer を開いた時だけ取得する。 */
export function useFeedbackDetail(id: string | null) {
  return useQuery({
    queryKey: queryKeys.feedbackDetail(id ?? ""),
    queryFn: () => api.getFeedbackDetail(id as string),
    enabled: id != null,
  });
}

/** 検索・回答プロファイルに保存できる登録モデル。 */
export function useProfileAnswerModels() {
  return useQuery({
    queryKey: ["search-answer-profiles", "answer-models"],
    queryFn: () => api.listProfileAnswerModels(),
  });
}

/** 検索・回答プロファイルをアーカイブする。 */
export function useArchiveSearchAnswerProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.archiveSearchAnswerProfile(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["search-answer-profiles"] });
    },
  });
}

/** KB へ文書を追加する API の 1 回の上限（backend の `AssignDocumentsRequest.document_ids`）。 */
const ASSIGN_DOCUMENTS_BATCH_SIZE = 200;

/**
 * 文書の追加が 2 回目以降の送信で失敗した（それまでの回の文書は追加済み）。
 * `cause` は失敗した送信の例外、`assignedIds` は追加できた文書の ID。
 */
export class AssignDocumentsPartialError extends Error {
  readonly assignedIds: string[];
  readonly total: number;

  constructor(cause: unknown, assignedIds: string[], total: number) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "AssignDocumentsPartialError";
    this.assignedIds = assignedIds;
    this.total = total;
  }
}

/** 既存文書をナレッジベースへ追加する。 */
export function useAssignDocumentsToKnowledgeBase() {
  const qc = useQueryClient();
  return useMutation({
    // API は 1 回に 200 件まで（`document_ids` の max_length）。それを超える選択は 200 件ずつ順に送る（#600）。
    // 途中の回で失敗したら、それまでに追加できた文書の ID を `AssignDocumentsPartialError` で返す。
    mutationFn: async ({ id, documentIds }: { id: string; documentIds: string[] }) => {
      for (let start = 0; start < documentIds.length; start += ASSIGN_DOCUMENTS_BATCH_SIZE) {
        try {
          await api.assignDocumentsToKnowledgeBase(id, {
            document_ids: documentIds.slice(start, start + ASSIGN_DOCUMENTS_BATCH_SIZE),
          });
        } catch (error) {
          if (start === 0) throw error;
          throw new AssignDocumentsPartialError(
            error,
            documentIds.slice(0, start),
            documentIds.length
          );
        }
      }
    },
    // 途中で失敗しても、それまでの回の分は追加済みなので、成功・失敗のどちらでも一覧を取り直す。
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["knowledge-bases"] });
      qc.invalidateQueries({ queryKey: ["documents"] });
      qc.invalidateQueries({ queryKey: ["knowledge-base-wiki"] });
    },
  });
}

/** 文書をナレッジベースから外す。 */
export function useRemoveDocumentFromKnowledgeBase() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      knowledgeBaseId,
      documentId,
    }: {
      knowledgeBaseId: string;
      documentId: string;
    }) => api.removeDocumentFromKnowledgeBase(knowledgeBaseId, documentId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["knowledge-bases"] });
      qc.invalidateQueries({ queryKey: ["documents"] });
      qc.invalidateQueries({ queryKey: ["knowledge-base-wiki"] });
    },
  });
}

/** 文書を取込 job へ投入する。 */
export function useEnqueueDocumentIngestionJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      force,
      phase,
    }: {
      id: string;
      force?: boolean;
      phase?: IngestionJobPhase;
    }) => api.enqueueDocumentIngestionJob(id, force, phase),
    onSuccess: (job) => {
      if (
        (job.phase === "PREPROCESS" || job.phase === "EXTRACT") &&
        job.status === "QUEUED"
      ) {
        clearDocumentProcessingCache(qc, job.document_id);
      }
      invalidateDocumentProcessingQueries(qc, job.document_id);
    },
  });
}

/** 品質評価の job の query key（#390）。 */
export const evaluationJobQueryKey = (jobId: string) => ["evaluation", "jobs", jobId] as const;

/** 過去の品質評価の一覧の query key（#4811。job の key と前方一致させない）。 */
export const evaluationJobListQueryKey = ["evaluation", "job-list"] as const;

/** RAG golden set 評価を job として投入する（#390）。 */
export function useSubmitRunEvaluationJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: EvaluationRunRequestBody) => api.submitRunEvaluationJob(payload),
    onSuccess: (job) => {
      qc.setQueryData(evaluationJobQueryKey(job.job_id), job);
      void qc.invalidateQueries({ queryKey: evaluationJobListQueryKey });
    },
  });
}

/** 評価リクエストの Excel を検証してケースにする（#2065。サーバーには保存しない）。 */
export function useImportEvaluationCases() {
  return useMutation({
    mutationFn: ({ file, searchAnswerProfileId }: { file: File; searchAnswerProfileId: string }) =>
      api.importEvaluationCases(file, searchAnswerProfileId),
  });
}

/**
 * 実行中の品質評価の job は状態を取得し続け、終わったら止める。
 * 取得の失敗（再起動・502 / 503・通信断）では止めず、最後に分かっている状態が実行中なら取得を続ける
 * （止めると、回復しても画面が「実行中」のまま変わらない。#977）。見つからない job（404）だけは止める。
 */
export function evaluationJobRefetchInterval(
  job: EvaluationJob | undefined,
  error: unknown = null
): number | false {
  if (error instanceof ApiError && error.status === 404) return false;
  return job?.status === "RUNNING" ? EVALUATION_JOB_POLL_INTERVAL_MS : false;
}

/**
 * 品質評価の job の状態（進捗・結果）。画面を離れて戻っても、保存した job id でサーバーの状態を
 * 確かめる（workspace-state.md）。見つからない job（404）は再試行しない。
 */
export function useEvaluationJob(jobId: string | null) {
  return useQuery({
    queryKey: evaluationJobQueryKey(jobId ?? ""),
    queryFn: () => api.getEvaluationJob(jobId ?? ""),
    enabled: Boolean(jobId),
    retry: (failureCount, error) =>
      !(error instanceof ApiError && error.status === 404) && failureCount < 3,
    refetchInterval: (query) =>
      evaluationJobRefetchInterval(query.state.data, query.state.error),
  });
}

/** 終わった品質評価を結果ごと削除する（D-7494）。 */
export function useDeleteEvaluationJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (jobId: string) => api.deleteEvaluationJob(jobId),
    onSuccess: (_, jobId) => {
      // 表示していない評価の結果は手元からも消す（「戻る」で消えた結果を出さない）。表示中のものは
      // 消すと読み直しになるので、次に開いたときに確かめ直す印だけを付ける。
      qc.removeQueries({ queryKey: evaluationJobQueryKey(jobId), type: "inactive" });
      void qc.invalidateQueries({ queryKey: evaluationJobQueryKey(jobId), refetchType: "none" });
      void qc.invalidateQueries({ queryKey: evaluationJobListQueryKey });
    },
  });
}

/** 品質評価の job を中止する。 */
export function useCancelEvaluationJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (jobId: string) => api.cancelEvaluationJob(jobId),
    onSuccess: (job) => {
      qc.setQueryData(evaluationJobQueryKey(job.job_id), job);
      void qc.invalidateQueries({ queryKey: evaluationJobListQueryKey });
    },
  });
}

/**
 * 見られる過去の品質評価の一覧（#4811。offset 型）。ページを移る間は前のページを出したままにし、
 * 実行中の評価がある間は状態を取り直す（状態の列を進める）。
 */
export function useEvaluationJobs(offset: number, limit: number, sort: ListSortParams = {}) {
  return useQuery({
    queryKey: [...evaluationJobListQueryKey, offset, limit, sort],
    queryFn: () => api.listEvaluationJobs(offset, limit, sort),
    placeholderData: keepPreviousData,
    refetchInterval: (query) =>
      !query.state.error && query.state.data?.items.some((job) => job.status === "RUNNING")
        ? EVALUATION_JOB_POLL_INTERVAL_MS
        : false,
  });
}

/** モデル設定。 */
export function useModelSettings() {
  return useQuery({
    queryKey: queryKeys.modelSettings,
    queryFn: api.getModelSettings,
  });
}

/** アップロード原本の保存先設定。 */
export function useUploadStorageSettings() {
  return useQuery({
    queryKey: queryKeys.uploadStorageSettings,
    queryFn: api.getUploadStorageSettings,
  });
}

/** 任意 parser adapter の runtime readiness。 */
export function useParserAdapterSettings(enabled = true) {
  return useQuery<ParserAdapterSettingsData>({
    queryKey: queryKeys.parserAdapterSettings,
    queryFn: api.getParserAdapterSettings,
    enabled,
    retry: false,
  });
}

export function useExternalParserStatus(
  backend: ExternalParserBackendName,
  enabled = false,
) {
  return useQuery<ExternalParserConnectionStatusData>({
    queryKey: queryKeys.externalParserStatus(backend),
    queryFn: () => api.getExternalParserStatus(backend),
    enabled,
    retry: false,
  });
}

/** 実体・別名索引を構築する全体の既定。 */
export function useEntityIndexSettings() {
  return useQuery({
    queryKey: queryKeys.entityIndexSettings,
    queryFn: api.getEntityIndexSettings,
    retry: false,
  });
}

export function useUpdateEntityIndexSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: EntityIndexSettingsData) => api.updateEntityIndexSettings(payload),
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.entityIndexSettings, data);
      void qc.invalidateQueries({ queryKey: queryKeys.pipelineSettings });
    },
  });
}

/** Evaluation アダプター(評価の基準 = 閾値のプリセット)の runtime 設定。 */
export function useEvaluationSettings() {
  return useQuery<EvaluationSettingsData>({
    queryKey: queryKeys.evaluationSettings,
    queryFn: api.getEvaluationSettings,
    retry: false,
  });
}

/** Evaluation アダプター設定をランタイム保存。 */
export function useUpdateEvaluationSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: EvaluationSettingsUpdate) =>
      api.updateEvaluationSettings(payload),
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.evaluationSettings, data);
    },
  });
}

/** Vector Index アダプター(索引/検索精度)の runtime 設定。 */
export function useVectorIndexSettings() {
  return useQuery<VectorIndexSettingsData>({
    queryKey: queryKeys.vectorIndexSettings,
    queryFn: api.getVectorIndexSettings,
    retry: false,
  });
}

/** Vector Index アダプター設定をランタイム保存。 */
export function useUpdateVectorIndexSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: VectorIndexSettingsUpdate) =>
      api.updateVectorIndexSettings(payload),
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.vectorIndexSettings, data);
      void qc.invalidateQueries({ queryKey: queryKeys.pipelineSettings });
    },
  });
}

/** メタデータ/項目抽出のスキーマ定義。項目抽出トグルの警告表示などに使う。 */
export function useExtractionFieldsSettings(enabled = true) {
  return useQuery<ExtractionFieldsSettingsData>({
    queryKey: queryKeys.extractionFieldsSettings,
    queryFn: api.getExtractionFieldsSettings,
    enabled,
    retry: false,
  });
}

/** Chunking アダプター(分割戦略)の runtime 設定。 */
export function usePreprocessSettings() {
  return useQuery<PreprocessSettingsData>({
    queryKey: queryKeys.preprocessSettings,
    queryFn: api.getPreprocessSettings,
    retry: false,
  });
}

/** マイクロサービス一覧の静的メタデータ。稼働プローブは行わず、画面初期表示を軽くする。 */
export function useServiceCatalog(
  options: { refetchInterval?: number | false } = {},
) {
  return useQuery<ServiceCatalogData>({
    queryKey: queryKeys.serviceCatalog,
    queryFn: api.getServiceCatalog,
    retry: false,
    refetchInterval: options.refetchInterval ?? false,
  });
}

/** マイクロサービスの稼働状態をサービス単位で取得する。 */
export function useServiceStatusQueries(
  serviceIds: string[],
  options: { refetchInterval?: number | false } = {},
): UseQueryResult<ServiceStatusData>[] {
  return useQueries({
    queries: serviceIds.map((serviceId) => ({
      queryKey: queryKeys.serviceStatus(serviceId),
      queryFn: () => api.getServiceStatus(serviceId),
      retry: false,
      refetchInterval: options.refetchInterval ?? 5000,
    })),
  }) as UseQueryResult<ServiceStatusData>[];
}

/** サービスログ末尾。ユーザーがログを開いた時だけ取得する。 */
export function useServiceLogs(serviceId: string | null, lines = 200) {
  return useQuery<ServiceLogsData>({
    queryKey: queryKeys.serviceLogs(serviceId ?? "", lines),
    queryFn: () => api.getServiceLogs(serviceId ?? "", lines),
    enabled: Boolean(serviceId),
    retry: false,
  });
}

/** サービスを起動/停止/再起動する(成功時に一覧を即時 invalidate)。 */
export function useControlService() {
  const qc = useQueryClient();
  return useMutation<
    ServiceControlResultData,
    unknown,
    { serviceId: string; action: ServiceAction }
  >({
    mutationFn: ({ serviceId, action }) =>
      api.controlService(serviceId, action),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: queryKeys.services });
    },
  });
}

/** 前処理(Preprocess)アダプター設定をランタイム保存。 */
export function useUpdatePreprocessSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: PreprocessSettingsUpdate) =>
      api.updatePreprocessSettings(payload),
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.preprocessSettings, data);
    },
  });
}

export function useFileTypeDefaultsSettings() {
  return useQuery<FileTypeDefaultsSettingsData>({
    queryKey: queryKeys.fileTypeDefaultsSettings,
    queryFn: api.getFileTypeDefaultsSettings,
    retry: false,
  });
}

export function useUpdateFileTypeDefaultsSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ version, body }: { version: string; body: FileTypeDefaultsUpdate }) =>
      api.updateFileTypeDefaultsSettings(version, body),
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.fileTypeDefaultsSettings, data);
    },
  });
}

export function useChunkingSettings() {
  return useQuery<ChunkingSettingsData>({
    queryKey: queryKeys.chunkingSettings,
    queryFn: api.getChunkingSettings,
    retry: false,
  });
}

/** 言語資源（#2181）。 */
export function useLanguagePack() {
  return useQuery<LanguagePackData>({
    queryKey: queryKeys.languagePack,
    queryFn: api.getLanguagePack,
    retry: false,
  });
}

/** プロファイルが継承する言語資源（#7637）。key は言語資源の下に置き、公開の後の取り直しに含める。 */
export function useInheritedLanguagePack() {
  return useQuery<InheritedLanguagePackData>({
    queryKey: [...queryKeys.languagePack, "inherited"],
    queryFn: api.getInheritedLanguagePack,
    retry: false,
  });
}

/** 例の文を、保存した言語資源と編集中の上書きのそれぞれで読む（保存しない）。 */
export function usePreviewLanguagePack() {
  return useMutation({
    mutationFn: ({ text, overrides }: { text: string; overrides: LanguagePackSections }) =>
      api.previewLanguagePack(text, overrides),
  });
}

/** Chunking アダプター設定をランタイム保存。 */
export function useUpdateChunkingSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ version, body }: { version: string; body: ChunkingSettingsUpdate }) =>
      api.updateChunkingSettings(version, body),
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.chunkingSettings, data);
    },
  });
}

/** 任意 parser adapter 設定をランタイム保存。 */
export function useUpdateParserAdapterSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ version, body }: { version: string; body: ParserAdapterSettingsUpdate }) =>
      api.updateParserAdapterSettings(version, body),
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.parserAdapterSettings, data);
      void qc.resetQueries({ queryKey: queryKeys.externalParserStatuses });
      // 設定の概要の全体の既定（解析エンジン・解析後の処理）も変わる（#528）。
      void qc.invalidateQueries({ queryKey: queryKeys.pipelineSettings });
    },
  });
}

/** 設定の概要: 工程の自動進行と、レシピ 11 項目の全体の既定（#528）。 */
export function usePipelineSettings() {
  return useQuery<PipelineSettingsData>({
    queryKey: queryKeys.pipelineSettings,
    queryFn: api.getPipelineSettings,
    retry: false,
  });
}

/** 工程の自動進行を保存する（#528）。 */
export function useUpdatePipelineSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ version, body }: { version: string; body: PipelineSettingsUpdate }) =>
      api.updatePipelineSettings(version, body),
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.pipelineSettings, data);
    },
  });
}

/** 抽出項目の定義を保存する（文書解析の「解析後の処理」。#528）。 */
export function useUpdateExtractionFieldsSettings() {
  const onSuccess = useExtractionFieldsSettingsSaved();
  return useMutation({
    mutationFn: ({ version, fields }: { version: string; fields: ExtractionFieldDefinition[] }) =>
      api.updateExtractionFieldsSettings(version, { fields }),
    onSuccess,
  });
}

/** 保存した全体の既定を消し、標準の項目に戻す（#556。「標準の項目に戻す」の後の保存。#5543）。 */
export function useResetExtractionFieldsSettings() {
  const onSuccess = useExtractionFieldsSettingsSaved();
  return useMutation({ mutationFn: (version: string) => api.resetExtractionFieldsSettings(version), onSuccess });
}

function useExtractionFieldsSettingsSaved() {
  const qc = useQueryClient();
  return (data: ExtractionFieldsSettingsData) => {
    qc.setQueryData(queryKeys.extractionFieldsSettings, data);
    // 全体の既定は、定義を持たない KB と検索の項目の候補にも効く（#548）。
    void qc.invalidateQueries({
      predicate: (query) =>
        query.queryKey[0] === "knowledge-bases" && query.queryKey[2] === "extraction-fields",
    });
    void qc.invalidateQueries({ queryKey: ["search", "extraction-fields"] });
  };
}
