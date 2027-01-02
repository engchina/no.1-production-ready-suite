import { DATABASE_STATUS_QUERY_KEY, SYSTEM_TABLES_QUERY_KEY } from "../../index";
import { retryDataLoad } from "@production-ready/ui";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import {
  api,
  ApiError,
  type DocumentSummary,
  type DocumentExtractionExportFormat,
  type ExternalParserBackendName,
  type FileStatus,
  type FeedbackListParams,
  type FeedbackRequestBody,
  type IngestionJobPhase,
  type KnowledgeBaseStatus,
  type SearchAnswerProfileStatus,
  type SearchExtractionFieldsData,
  type PersonalDocumentListParams,
} from "./api";
import { t } from "./i18n";
import { type ListSortParams } from "./list-paging";
import { totalUploadBytes, uploadProgressOf, type UploadProgress } from "./upload-requests";

export const queryKeys = {
  // DB の状態は3製品共通の query key（#325）。
  databaseStatus: DATABASE_STATUS_QUERY_KEY,
  documents: (params: {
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
  }) => ["documents", params] as const,
  document: (id: string) => ["documents", id] as const,
  documentCategories: ["document-categories"] as const,
  documentChunkSets: (id: string) => ["documents", id, "chunk-sets"] as const,
  documentContentSummary: (id: string) => ["documents", id, "content-summary"] as const,
  documentRecipes: (id: string) => ["documents", id, "recipes"] as const,
  documentPreviewSource: (id: string | null, recipeId: string | null, chunkSetId: string | null) =>
    ["documents", id, "preview-source", recipeId, chunkSetId] as const,
  documentPreviewPages: (
    id: string,
    recipeId: string | null,
    variant: string,
    chunkSetId: string | null = null,
  ) => ["documents", id, "preview-pages", recipeId ?? "", variant, chunkSetId ?? ""] as const,
  documentRecipeChunks: (id: string, recipeId: string) =>
    ["documents", id, "recipes", recipeId, "chunks"] as const,
  documentRecipeVersions: (id: string, recipeId: string) =>
    ["documents", id, "recipes", recipeId, "versions"] as const,
  documentRecipeExtractionRevisions: (id: string, recipeId: string) =>
    ["documents", id, "recipes", recipeId, "extraction-revisions"] as const,
  documentRecipeExtractionExport: (
    id: string,
    recipeId: string,
    format: DocumentExtractionExportFormat,
  ) =>
    [
      "documents",
      id,
      "recipes",
      recipeId,
      "extraction-export",
      format,
    ] as const,
  documentIngestionJobs: (id: string) =>
    ["documents", id, "ingestion-jobs"] as const,
  documentIngestionSegments: (id: string) =>
    ["documents", id, "ingestion-segments"] as const,
  documentKnowledgeBases: (id: string) =>
    ["documents", id, "knowledge-bases"] as const,
  documentSections: (id: string, recipeId: string | null) =>
    ["documents", id, "sections", recipeId] as const,
  documentSectionRevisions: (id: string) =>
    ["documents", id, "sections", "revisions"] as const,
  knowledgeBases: (params: {
    status?: KnowledgeBaseStatus;
    q?: string;
    limit?: number;
    offset?: number;
    ids?: string[];
  } & ListSortParams) => ["knowledge-bases", params] as const,
  knowledgeBaseSearch: (params: { status?: KnowledgeBaseStatus; q?: string }) =>
    ["knowledge-bases", "search", params] as const,
  knowledgeBase: (id: string) => ["knowledge-bases", id] as const,
  knowledgeBaseWikiGraph: (id: string) => ["knowledge-bases", id, "wiki-graph"] as const,
  knowledgeBaseExtractionFields: (id: string) =>
    ["knowledge-bases", id, "extraction-fields"] as const,
  searchExtractionFields: (searchAnswerProfileId: string) =>
    ["search", "extraction-fields", searchAnswerProfileId] as const,
  searchAnswerProfiles: (params: {
    status?: SearchAnswerProfileStatus;
    q?: string;
    limit?: number;
    offset?: number;
  } & ListSortParams) => ["search-answer-profiles", params] as const,
  searchAnswerProfile: (id: string) => ["search-answer-profiles", id] as const,
  inheritedAnswerContact: () => ["search-answer-profiles", "inherited-contact"] as const,
  currentFeedback: (traceId: string) =>
    ["feedback", "current", traceId] as const,
  feedback: (params: FeedbackListParams) => ["feedback", params] as const,
  feedbackDetail: (id: string) => ["feedback", "detail", id] as const,
  searchAnswerModels: ["search", "models"] as const,
  modelSettings: ["settings", "model"] as const,
  databaseSettings: ["settings", "database"] as const,
  systemTables: SYSTEM_TABLES_QUERY_KEY,
  adbInfo: ["settings", "database", "adb"] as const,
  uploadStorageSettings: ["settings", "upload-storage"] as const,
  uploadPolicy: ["documents", "upload-policy"] as const,
  personalDocuments: ["personal-documents"] as const,
  personalDocumentUsage: ["personal-documents", "usage"] as const,
  parserAdapterSettings: ["settings", "parser-adapters"] as const,
  externalParserStatuses: ["settings", "parser-adapters", "status"] as const,
  externalParserStatus: (backend: ExternalParserBackendName) =>
    ["settings", "parser-adapters", "status", backend] as const,
  preprocessSettings: ["settings", "preprocess"] as const,
  fileTypeDefaultsSettings: ["settings", "file-type-defaults"] as const,
  chunkingSettings: ["settings", "chunking"] as const,
  languagePack: ["settings", "language-pack"] as const,
  languagePackHistory: ["settings", "language-pack", "history"] as const,
  extractionFieldsSettings: ["settings", "extraction-fields"] as const,
  pipelineSettings: ["settings", "pipeline"] as const,
  vectorIndexSettings: ["settings", "vector-index"] as const,
  evaluationSettings: ["settings", "evaluation-suite"] as const,
  entityIndexSettings: ["settings", "entity-index"] as const,
  services: ["services"] as const,
  serviceCatalog: ["services", "catalog"] as const,
  serviceStatus: (serviceId: string) =>
    ["services", "status", serviceId] as const,
  serviceLogs: (serviceId: string, lines: number) =>
    ["services", "logs", serviceId, lines] as const,
};

/**
 * 自動更新(条件付きポーリング)の遷移状態判定。
 *
 * `refetchInterval` を関数形式で使い、状態遷移中だけポーリングして安定/終了したら
 * 止める。純粋関数として切り出し Vitest で境界を検証する。
 */

/** 取込/索引が進行中で一覧を再取得すべき文書状態。 */
export const DOCUMENT_ACTIVE_STATUSES: ReadonlySet<FileStatus> =
  new Set<FileStatus>(["PREPROCESSING", "INGESTING", "CHUNKING", "INDEXING"]);

/** ポーリング間隔(ms)。 */
export const ACTIVE_REFETCH_INTERVAL_MS = 4000;

/**
 * 文書一覧に取込/索引進行中の文書が含まれるか。一覧の状態はレシピ1の状態（詳細と同じ正本。#2012）で、
 * 待機中の job（worker が拾う前で状態がまだ変わらない）がある文書も進行中に数える。
 */
export function documentsHaveActiveWork(
  items: ReadonlyArray<Pick<DocumentSummary, "status" | "ingestion_active">> | undefined,
): boolean {
  return Boolean(
    items?.some(
      (item) => item.ingestion_active === true || DOCUMENT_ACTIVE_STATUSES.has(item.status),
    ),
  );
}

/** 404 は再試行しない。それ以外は共通の方針（`retryDataLoad`）に従う。 */
export function retryUnlessNotFound(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && error.status === 404) return false;
  return retryDataLoad(failureCount, error);
}

/** ドキュメント詳細。 */
export function useDocument(
  id: string | null,
  options: { refetchInterval?: number | false } = {},
) {
  return useQuery({
    queryKey: queryKeys.document(id ?? ""),
    queryFn: () => api.getDocument(id as string),
    enabled: id != null,
    // 削除済み・存在しない文書(404)は再試行しても変わらない。既定の 3 回の再試行で
    // 数秒 Skeleton のままにせず、すぐに見つからない旨を出す(#281)。
    retry: retryUnlessNotFound,
    refetchInterval: options.refetchInterval,
  });
}

/** 作成中の文書の要約を読み直す間隔（ms）。 */
export const DOCUMENT_CONTENT_SUMMARY_POLL_MS = 3000;

/**
 * 文書全体の要約（#4793）。作成中の間だけ定期的に読み直す。`awaiting` は、取込が終わった直後で
 * 後段がまだ要約の行を作っていない間も読み直すための印（呼び出し側が、取込の完了からの短い間だけ渡す）。
 */
export function useDocumentContentSummary(id: string | null, options: { awaiting?: boolean } = {}) {
  return useQuery({
    queryKey: queryKeys.documentContentSummary(id ?? ""),
    queryFn: () => api.getDocumentContentSummary(id as string),
    enabled: id != null,
    retry: retryUnlessNotFound,
    refetchInterval: (query) =>
      query.state.data?.summary?.generating || (options.awaiting && !query.state.data?.summary)
        ? DOCUMENT_CONTENT_SUMMARY_POLL_MS
        : false,
  });
}

// 文書の要約は各レシピの索引にも反映される。直接リンク用の取得も含めて更新する。
export function invalidateSummaryChunks(qc: QueryClient, id: string) {
  return qc.invalidateQueries({
    queryKey: ["documents", id, "recipes"],
    predicate: ({ queryKey }) => queryKey[4] === "chunk-window",
  });
}

/** 文書全体の要約を作り直す（#4793）。 */
export function useRegenerateDocumentContentSummary() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.regenerateDocumentContentSummary(id),
    onSuccess: (state, id) => {
      qc.setQueryData(queryKeys.documentContentSummary(id), state);
      if (!state.summary?.generating) return invalidateSummaryChunks(qc, id);
    },
  });
}

/** 文書の1〜3件の独立処理レシピ。 */
/** PDF のページ画像プレビュー用のページ一覧。描けないファイル（422）は案内を出すので、自動では再試行しない。 */
export function useDocumentPreviewPages(
  id: string | null,
  options: {
    recipeId?: string | null;
    variant?: "original" | "prepared";
    enabled?: boolean;
    chunkSetId?: string | null;
  } = {},
) {
  const variant = options.variant ?? "original";
  const chunkSetId = options.chunkSetId ?? null;
  return useQuery({
    queryKey: queryKeys.documentPreviewPages(id ?? "", options.recipeId ?? null, variant, chunkSetId),
    queryFn: () =>
      api.getDocumentPreviewPages(id as string, { recipeId: options.recipeId, variant, chunkSetId }),
    enabled: id != null && (options.enabled ?? true),
    retry: false,
    staleTime: 5 * 60_000,
  });
}

export function useDocumentPreviewSource(id: string | null, recipeId: string | null, chunkSetId: string | null) {
  return useQuery({
    queryKey: queryKeys.documentPreviewSource(id, recipeId, chunkSetId),
    queryFn: () => api.getDocumentPreviewSource(id as string, recipeId as string, chunkSetId as string),
    enabled: id != null && recipeId != null && chunkSetId != null,
    retry: false,
    staleTime: 5 * 60_000,
  });
}

export function useDocumentRecipes(id: string | null) {
  return useQuery({
    queryKey: queryKeys.documentRecipes(id ?? ""),
    queryFn: () => api.listDocumentRecipes(id as string),
    enabled: id != null,
    retry: retryUnlessNotFound,
    refetchInterval: (query) => {
      const recipes = query.state.data;
      return recipes?.some((recipe) =>
        recipe.steps.some(
          (step) => step.status === "QUEUED" || step.status === "RUNNING",
        ),
      )
        ? 1_500
        : false;
    },
  });
}

/** 文書の分類の一覧（大分類 → 中分類 → 小分類。#2131）。文書の詳細・RAG 検索の選択肢と管理の画面で使う。
 *
 * `alwaysFresh` は、キャッシュが新しくても開いたとき・画面に戻ったときに読み直す。管理の画面は文書の数で「削除」を
 * 押せるかを決めるので、文書の削除や別の利用者の変更の後に古い数で止めない（#7076）。
 */
export function useDocumentCategories({ alwaysFresh = false }: { alwaysFresh?: boolean } = {}) {
  return useQuery({
    queryKey: queryKeys.documentCategories,
    queryFn: () => api.listDocumentCategories(),
    staleTime: 60_000,
    ...(alwaysFresh ? { refetchOnMount: "always" as const, refetchOnWindowFocus: "always" as const } : {}),
  });
}

export function uploadErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    // 前段の proxy が返す 413 は ApiResponse の本文を持たないため、既定の「API エラー (413)」を言い換える。
    if (error.status === 413 && error.isFallbackMessage) {
      return t("upload.error.requestTooLarge");
    }
    return error.message;
  }
  return t("upload.error.failed");
}

/** 検索の絞り込みに使える項目（選んだ検索・回答プロファイルの KB の定義の和集合。#549）。 */
export function useSearchExtractionFields(searchAnswerProfileId: string | null, enabled = true) {
  return useQuery<SearchExtractionFieldsData>({
    queryKey: queryKeys.searchExtractionFields(searchAnswerProfileId ?? ""),
    queryFn: () => api.getSearchExtractionFields(searchAnswerProfileId ?? ""),
    enabled: enabled && Boolean(searchAnswerProfileId),
    retry: false,
  });
}

/** RAG 検索の「回答するモデル」。プロファイルを替えている間は前の選択肢を残す（欄を消さない。#7469）。 */
export function useSearchAnswerModels(searchAnswerProfileId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: [...queryKeys.searchAnswerModels, searchAnswerProfileId],
    queryFn: () => api.listSearchAnswerModels(searchAnswerProfileId),
    enabled,
    placeholderData: keepPreviousData,
  });
}

/** 単一選択の候補。後続ページも揃えてから、名前・参照 KB・選択中の対象を解決する。 */
export function useAllSearchAnswerProfiles(params: { status?: SearchAnswerProfileStatus }, enabled = true) {
  return useQuery({
    enabled,
    queryKey: ["search-answer-profiles", { ...params, scope: "all-choices" }],
    queryFn: async () => {
      const first = await api.listSearchAnswerProfiles({ ...params, limit: 50, offset: 0 });
      const items = [...first.items];
      let page = first;
      while (page.has_next && page.items.length > 0) {
        page = await api.listSearchAnswerProfiles({
          ...params,
          limit: 50,
          offset: page.offset + page.items.length,
        });
        items.push(...page.items);
      }
      return { ...first, items, has_next: page.has_next };
    },
  });
}

/** trace ごとの自分の最新フィードバック。 */
export function useCurrentFeedback(traceId: string | null) {
  return useQuery({
    queryKey: queryKeys.currentFeedback(traceId ?? ""),
    queryFn: () => api.getCurrentFeedback(traceId as string),
    enabled: Boolean(traceId),
  });
}

/** 回答/引用フィードバックを追記する。 */
export function useSubmitFeedback() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: FeedbackRequestBody) => api.submitFeedback(payload),
    onSuccess: (saved) => {
      qc.setQueryData(
        queryKeys.currentFeedback(saved.trace_id),
        (current: unknown) => {
          const items = Array.isArray(current) ? current : [];
          const remaining = items.filter((item) => {
            if (!item || typeof item !== "object") return false;
            const candidate = item as Partial<typeof saved>;
            return !(
              candidate.target_type === saved.target_type &&
              (candidate.document_id ?? null) === (saved.document_id ?? null) &&
              (candidate.chunk_id ?? null) === (saved.chunk_id ?? null)
            );
          });
          return [
            ...remaining,
            { ...saved, created_at: new Date().toISOString() },
          ];
        },
      );
      qc.invalidateQueries({ queryKey: ["feedback"] });
    },
  });
}

/** 文書を送る前に、サーバーが現在許可している MIME type を確認する。 */
export function useUploadPolicy() {
  return useQuery({
    queryKey: queryKeys.uploadPolicy,
    queryFn: ({ signal }) => api.getUploadPolicy({ signal }),
  });
}

/** 自分の個人用の資料の件数・大きさと上限（#7274）。権限が無い利用者では読まない。 */
export function usePersonalDocumentUsage(enabled: boolean) {
  return useQuery({ queryKey: queryKeys.personalDocumentUsage, queryFn: api.getPersonalDocumentUsage, enabled });
}

/** 個人用の資料の一覧。取り込みの途中は、文書インデックスと同じ間隔で取り直す。 */
export function usePersonalDocuments(params: PersonalDocumentListParams, enabled = true) {
  return useQuery({
    queryKey: [...queryKeys.personalDocuments, "list", params],
    queryFn: () => api.listPersonalDocuments(params),
    enabled,
    placeholderData: keepPreviousData,
    refetchInterval: (query) =>
      query.state.status !== "error" && documentsHaveActiveWork(query.state.data?.items) ? ACTIVE_REFETCH_INTERVAL_MS : false,
  });
}

export function usePersonalDocument(id: string) {
  return useQuery({
    queryKey: [...queryKeys.personalDocuments, "detail", id],
    queryFn: () => api.getPersonalDocument(id),
    refetchInterval: (query) =>
      query.state.status !== "error" && query.state.data && documentsHaveActiveWork([query.state.data]) ? ACTIVE_REFETCH_INTERVAL_MS : false,
  });
}

/** 個人用の資料を登録する。1 つの要求で送り、上限を超える登録は backend が保存の前に止める。 */
export function useUploadPersonalDocuments() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ files, onProgress }: { files: File[]; onProgress?: (progress: UploadProgress) => void }) => {
      const total = totalUploadBytes(files);
      return api.uploadPersonalDocuments(files, (transfer) => onProgress?.(uploadProgressOf(0, total, transfer, total)));
    },
    onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.personalDocuments }),
  });
}

export function useIngestPersonalDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.ingestPersonalDocument(id),
    onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.personalDocuments }),
  });
}

export function useDeletePersonalDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deletePersonalDocument(id),
    onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.personalDocuments }),
  });
}

/** 実行履歴の詳細（回答・根拠・処理の経過・フィードバック）。 */
export function useRunHistoryDetail(runId: string | null) {
  return useQuery({
    queryKey: ["run-history", "detail", runId],
    queryFn: () => api.getRun(runId as string),
    enabled: Boolean(runId),
    // 見え方の外・保存期間を過ぎた実行は 404。理由をすぐに出す（再試行しない）。
    retry: retryUnlessNotFound,
  });
}
