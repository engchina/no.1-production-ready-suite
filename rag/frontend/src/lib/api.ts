import {
  type FailureDiagnosis,
  type OriginalSourceInput,
  type OriginalSourceWindow,
  DEFAULT_PAGE_SIZE,
  type RunModelUsageRecord,
} from "@production-ready/ui";
import {
  type GuardrailSettingsData,
  type GuardrailSettingsUpdate,
  type OracleCredentialCreateRequest,
  type OracleCredentialData,
  type TraceRecordingSettingsData,
  type TrustedCaCertificate,
  type TrustedCaUploadResult,
  notifyAuthStatus,
  SYSTEM_TABLES_INITIALIZE_TIMEOUT_MS,
  type BaseCurrentUser,
  type AdbInfoData,
  type AdbSettingsUpdate,
  type AidpIntegrationData,
  type DatabaseConnectionTestResult,
  type DatabaseSettingsData,
  type DatabaseSettingsUpdate,
  type DatabaseWalletDownloadData,
  type ModelSettingsData,
  type ModelSettingsPayload,
  type ModelSettingsTestRequest,
  type ModelSettingsTestResult,
  type ModelUsagesData,
  type ModelUsageSwitchPayload,
  type ModelUsageSwitchResult,
  type OciConfigReadData,
  type OciConfigReadRequest,
  type OciConfigTestResult,
  type OciObjectStorageNamespaceData,
  type OciObjectStorageNamespaceRequest,
  type OciObjectStorageSettingsUpdate,
  type OciPrivateKeyUploadData,
  type OciSettingsData,
  type OciSettingsUpdate,
  type AnswerNoticeSettingsData,
  type AnswerNoticeSettingsUpdate,
  type UploadStorageCheckResult,
  type UploadStorageSettingsData,
  type UploadStorageSettingsUpdate,
  setChatHost,
} from "@production-ready/system-settings";
import { APP_BASE_PATH, appPath } from "./base-path";
import { t } from "./i18n";
import {
  type LanguagePackDocumentStatus,
  type LanguagePackRelation,
  type ExtractionTable,
  type DocumentClassification,
  type KnowledgeBaseRef,
  type JsonValue,
  type ChunkingStrategyName,
  type DocumentExtractionExportFormat,
  type KnowledgeBaseStatus,
  type KnowledgeBaseIngestionConfig,
  type Page,
  type WikiGraphSearchItem,
  type WikiGraphRelationItem,
  type SearchAnswerProfileSummary,
  type DocumentProcessingConfig,
  type SectionRulesMode,
  type RetrievedChunk,
  type SearchDiagnostics,
  type CitationFeedbackReason,
  type CurrentFeedbackItem,
  type FeedbackCitationSnapshot,
  type ParserAdapterBackend,
  type ExternalParserBackendName,
  type ImagePurpose,
  type PreprocessProfileName,
  type ExtractionFieldDefinition,
  type Degradable,
  type DocumentDeleteResult,
  requestDegradable,
  DOCUMENT_DELETE_TIMEOUT_MS,
  ApiError,
  request,
  type DocumentDetail,
  withCsrfHeaders,
  parseEnvelope,
  apiErrorFromEnvelope,
  type IngestionJobPhase,
  type GraphExecutedStrategy,
  type FileStatus,
  type DocumentListSort,
  type DocumentSummary,
  jsonBody,
  type DocumentRecipeView,
  type IngestionJob,
  type DocumentCategory,
  type UploadTransferProgress,
  requestUpload,
  type UploadResult,
  type BatchUploadResult,
  type WikiGraphOverview,
  type WikiGraphTreePage,
  type WikiGraphLocation,
  type TraceSnapshotData,
  type SearchRequestBody,
  type FeedbackListParams,
  api as screensApi,
} from "@production-ready/system-settings/rag-screens/lib/api";

// 共有の画面（チャット・「AI 活用」の RAG の画面）が送る API の path を決める（#7352・#7518）。
setChatHost("rag", APP_BASE_PATH);

// 「AI 活用」の RAG の 4 画面が使う API と型は、Agent でも開くので platform が持つ（#7518）。
export {
  DOCUMENT_DELETE_TIMEOUT_MS,
  API_REQUEST_TIMEOUT_MS,
  type Degradable,
  type JsonValue,
  type FileStatus,
  type KnowledgeBaseStatus,
  type CitationFeedbackRating,
  type CitationFeedbackReason,
  type FeedbackTargetType,
  type FeedbackSourceSurface,
  type SourceModality,
  type SourcePreviewKind,
  type IngestionJobStatus,
  type ParserAdapterBackend,
  type ExternalParserBackendName,
  type ApiResponse,
  type Page,
  type KnowledgeBaseRef,
  type SourceProfile,
  type IngestionJobPhase,
  type IngestionQueueWait,
  type IngestionJob,
  type IngestionParseSegmentStatus,
  type IngestionParseSegmentProgress,
  type IngestionParseProgress,
  type IngestionVisionProgress,
  type IngestionCallProgress,
  type IngestionJobProgress,
  type LanguagePackRelation,
  type LanguagePackDocumentStatus,
  type LanguagePackDocumentUseStatus,
  type LanguagePackRecipeUse,
  type LanguagePackDocumentUse,
  type DocumentListSort,
  type DocumentSummary,
  type DuplicateDocumentRef,
  type DocumentPreprocessArtifact,
  type ExtractionTableCell,
  type ExtractionTable,
  type DocumentContentSummary,
  type DocumentContentSummaryState,
  type DocumentDetail,
  type DocumentClassification,
  type DocumentCategory,
  type DocumentDeleteResult,
  type ParserSourceNotice,
  type UploadResult,
  type BatchUploadFailedItem,
  type DocumentPreviewPage,
  type DocumentPreviewSource,
  type DocumentPreviewPages,
  type DocumentExtractionExportFormat,
  type BatchUploadResult,
  type PersonalDocument,
  type PersonalDocumentDetail,
  type PersonalDocumentUsage,
  type PersonalUploadResult,
  type PersonalDocumentListParams,
  type ExcelOptions,
  type ExcelColumnRoleSetting,
  type ImagePurpose,
  type KnowledgeBaseIngestionConfig,
  type WikiGraphRelation,
  type WikiGraphScope,
  type WikiGraphDocument,
  type WikiGraphOverview,
  type WikiGraphEdge,
  type WikiGraphTreeNode,
  type WikiGraphTreePage,
  type WikiGraphLocation,
  type WikiGraphSearchItem,
  type WikiGraphUnitRef,
  type WikiGraphRelationItem,
  type SearchAnswerProfileStatus,
  DEFAULT_SEARCH_ANSWER_PROFILE_NAME,
  type SearchAnswerProfileRef,
  type SearchAnswerProfileSummary,
  type DocumentProcessingConfig,
  type ActivationMode,
  type SectionRulesMode,
  type DocumentRecipeStepStatus,
  type DocumentRecipeStep,
  type DocumentRecipeView,
  type SearchRequestBody,
  type FileScopeDocument,
  type FileScopeBody,
  type RetrievedChunk,
  type CitationChunk,
  type SearchDiagnostics,
  type FeedbackRequestBody,
  type FeedbackSubmissionResponse,
  type CurrentFeedbackItem,
  type FeedbackCitationSnapshot,
  type FeedbackContentSnapshot,
  type FeedbackListParams,
  type ChunkingStrategyName,
  type PreprocessProfileName,
  type ExtractionFieldValueType,
  type ExtractionFieldDefinition,
  type SearchExtractionFieldsData,
  type ApiFieldError,
  type ApiErrorDetails,
  ApiError,
  apiErrorFromTransport,
  apiErrorFromFetchFailure,
  apiErrorFromEnvelope,
  withCsrfHeaders,
  notifyResponseAuthStatus,
  request,
  type UploadTransferProgress,
  type GraphExecutedStrategy,
  type TraceSnapshotData,
} from "@production-ready/system-settings/rag-screens/lib/api";

// OCI 認証 API の型は platform の共有パッケージが正本（#100）。
// モデル設定の API 型は3製品共通（platform の共有パッケージ。#103）。
// データベース設定の API 型は3製品共通（platform の共有パッケージ。#108）。
export type {
  AdbInfoData,
  AdbOperationStatus,
  AdbSettingsUpdate,
  DatabaseConnectionSecurity,
  DatabaseConnectionTestResult,
  DatabaseConnectionTestStatus,
  DatabasePasswordRevealData,
  DatabaseSettingsData,
  DatabaseSettingsUpdate,
  DatabaseWalletDownloadData,
} from "@production-ready/system-settings";

export type {
  EnterpriseAiConfiguredModel,
  EnterpriseAiModelSettings,
  GenerativeAiModelSettings,
  ModelSettingsData,
  ModelSettingsPayload,
  ModelSettingsSecretSource,
  ModelSettingsTestRequest,
  ModelSettingsTestResult,
  ModelSettingsTestStatus,
  ModelSettingsTestTargetType,
} from "@production-ready/system-settings";

export type {
  OciConfigField,
  OciConfigReadData,
  OciConfigReadRequest,
  OciConfigTestResult,
  OciConfigTestStage,
  OciConfigTestStageKey,
  OciConfigTestStageStatus,
  OciConfigTestStatus,
  OciObjectStorageNamespaceData,
  OciObjectStorageNamespaceRequest,
  OciObjectStorageSettingsUpdate,
  OciPrivateKeyUploadData,
  OciSettingsData,
  OciSettingsUpdate,
} from "@production-ready/system-settings";

// アップロード保存先 API の型は platform の共有パッケージが正本（#97）。
export type {
  UploadStorageBackend,
  UploadStorageCheckResult,
  UploadStorageSettingsData,
  UploadStorageSettingsUpdate,
} from "@production-ready/system-settings";

/**
 * 回答を LLM で生成する `POST /api/search`（非ストリーム）の timeout（#375）。backend は回答生成を
 * `RAG_ANSWER_TIMEOUT_SECONDS`（画面で選べる最大 1200 秒。#5280）で打ち切って 504 と理由（時間切れになった工程）を
 * 返すので、画面は選べる最大より 30 秒長く待つ（設定の値に依らず固定。Nginx は 1260 秒）。SSE（`/api/search/stream`）は画面で打ち切らない。
 */
export const ANSWER_GENERATION_TIMEOUT_MS = 1_230_000;

/**
 * 品質評価の job の状態を取得する間隔（#390）。評価は job（投入 → 状態の取得 → 結果）で動き、
 * 投入と状態の取得は通常の API の timeout に収まる。
 */
export const EVALUATION_JOB_POLL_INTERVAL_MS = 2_000;

export type SearchMode = "hybrid" | "vector" | "keyword";

/** 評価の失敗理由（#591）。保存済みの結果には削除した理由が残るため、表示は string で受ける。 */
export type EvaluationFailureReason =
  | "retrieval_miss"
  | "partial_recall"
  | "unexpected_answer"
  | "unexpected_refusal"
  | "answer_keyword_miss"
  | "low_groundedness"
  | "answer_failed"
  | "answer_evaluation_error"
  | "answer_generation_fallback"
  | "guardrail_warning"
  | "step_missing"
  | "forbidden_action"
  | "condition_missing"
  | "evidence_miss"
  | "known_condition_reasked"
  | "screen_missing"
  | "wrong_screen"
  | "case_error";

/** 評価の指標（#591）。閾値で合否を決める 3 つ（検索 2・回答の正確性）。 */
export type EvaluationMetricName = "required_evidence_recall" | "mrr" | "answer_correctness";

/** 回答の対応（#1231）。回答の記録の自己申告のラベル（observed_outcome）に使う。 */
export type EvaluationOutcome =
  | "answered"
  | "conditional"
  | "needs_clarification"
  | "needs_environment_data"
  | "needs_human"
  | "insufficient_evidence";

export type ParserAdapterBackendName =
  | "docling"
  | "unstructured"
  | "structured_records_jsonl"
  | "xml_tree_json"
  | "dots_ocr";

export type ExternalParserProtocol =
  "openai_chat_completions";

export type ExternalParserConnectionStatus =
  | "available"
  | "unconfigured"
  | "unreachable"
  | "model_missing"
  | "invalid_response";

export type ParserAdapterStatus =
  "active" | "available" | "disabled" | "ignored" | "missing";

export type ParserAdapterScoreBackend = "local" | ParserAdapterBackendName;

export type ParserAdapterScoreStatus =
  "recommended" | "eligible" | "available" | "disabled" | "ignored" | "missing";

export type ParserAdapterSourceKind =
  "pdf" | "image" | "office" | "html" | "email" | "text" | "unknown";

// --- 認証（platform の共通認証。#214） ---

/**
 * `GET /api/auth/me` などが返すログイン中の利用者。`permissions` は implies を展開済み。
 * `allowed_*_ids` が null なら制限なし（SYSTEM_ADMIN・`rag.*.manage`・ローカル DEBUG）。
 */
export interface CurrentUser extends BaseCurrentUser {
  /** 「回答の書き方」を使う設定か（`RAG_ANSWER_STYLE_ENABLED`）。オフなら、アカウントの画面にタブを出さない。 */
  answer_style_enabled: boolean;
  allowed_search_answer_profile_ids: string[] | null;
  allowed_knowledge_base_ids: string[] | null;
}

/** ロール（共通のロール項目に RAG の権限と対象範囲を足したもの）。 */
export interface SecurityRole {
  role_id: string;
  role_code: string;
  display_name: string;
  description: string;
  is_built_in: boolean;
  archived: boolean;
  version: number;
  permissions: string[];
  search_answer_profile_ids: string[];
  knowledge_base_ids: string[];
}

/** 権限管理で選べる対象（検索・回答プロファイル・ナレッジベース）。 */
export interface AccessTarget {
  id: string;
  name: string;
  status: string;
  description: string | null;
}

/** 権限管理の対象の種類（`GET /api/security/access-targets/{kind}`。#608）。 */
export type AccessTargetKind = "search-answer-profiles" | "knowledge-bases";

/** 権限管理の対象の候補の 1 ページ（検索とページング。#608）。 */
export interface AccessTargetPage {
  items: AccessTarget[];
  total: number;
  limit: number;
  offset: number;
  has_next: boolean;
}

/** 権限管理画面の保存（`PUT /api/security/roles/{role_id}/access`）。 */
export interface RoleAccessUpdate {
  role_id: string;
  version: number;
  permissions: string[];
  search_answer_profile_ids: string[];
  knowledge_base_ids: string[];
}

export type DatabaseAvailability =
  "ok" | "not_configured" | "unreachable" | "setup_required";

export interface DatabaseStatusData {
  status: DatabaseAvailability;
  check: string;
  detail: string | null;
  schema_status: SystemTableSchemaStatus | null;
}

export interface DocumentElementTextEdit {
  base_offset?: number;
  base_sha256?: string;
  element_id: string;
  text: string;
  /** 編集を始めたときの文。今の文と違えば、ほかの保存が先に変えていたため 409（#2616）。 */
  base_text: string;
}

export interface DocumentTableCellTextEdit {
  table_id: string;
  row: number;
  col: number;
  text: string;
  /** 編集を始めたときの文。今の文と違えば、ほかの保存が先に変えていたため 409（#2616）。 */
  base_text: string;
}

export interface DocumentReviewEditsRequest {
  element_edits?: DocumentElementTextEdit[];
  table_cell_edits?: DocumentTableCellTextEdit[];
}

/** 抽出の修訂の版 1 件（#2644）。 */
export interface ExtractionRevisionSummary {
  revision_no: number;
  parent_revision_no: number | null;
  /** 基にした解析の版の番号。 */
  base_revision_no: number;
  restored_from_revision_no: number | null;
  kind: "parsed" | "edited" | "restored";
  changed_element_count: number;
  created_at: string;
  is_current: boolean;
  /** 検索に出している chunk_set がこの版の抽出から作られている。 */
  is_serving: boolean;
  /** 今の抽出と違う解析を基にしている。 */
  base_changed: boolean;
  /** 原本か解析の設定が今と違う（復元できない）。 */
  settings_changed: boolean;
}

export interface ExtractionRevisionHistory {
  revisions: ExtractionRevisionSummary[];
  current_revision_no: number | null;
  /** 版があるのに今の抽出が版に無い（解析をやり直した後で、まだ保存していない）。 */
  reparsed_since_last_revision: boolean;
  max_revisions: number;
}

export interface ExtractionRevisionElementChange {
  element_id: string;
  change: "added" | "removed" | "changed";
  page_number: number | null;
  before: string | null;
  after: string | null;
  truncated: boolean;
}

export interface ExtractionRevisionDiff {
  revision_no: number;
  against_revision_no: number | null;
  total: number;
  offset: number;
  limit: number;
  changes: ExtractionRevisionElementChange[];
}

/** レシピの索引の版 1 件（#4170）。 */
export interface RecipeVersionSummary {
  version_no: number;
  chunk_set_id: string;
  /** candidate: 切り替えの確認待ち。serving: 検索に使っている。retained: 戻せる。expired: 保持期間を過ぎた。 */
  state: "candidate" | "serving" | "retained" | "expired";
  /** この版への最後の切り替え。履歴を取り始める前の版は null。 */
  operation: "INITIAL" | "REPROCESS" | "ROLLBACK" | null;
  activated_at: string | null;
  restorable_until: string | null;
  chunk_count: number | null;
  /** 本文の文字数。版の中身を消した後は null。 */
  text_chars: number | null;
  quality: {
    risk_level: string;
    page_count: number;
    failed_segment_count: number;
    low_confidence_count: number;
  } | null;
  /** 切り替えの前の検査で見つけた問題。確認待ちの版だけが持つ。 */
  issues?: RecipeVersionIssue[];
}

export type RecipeVersionIssue = "no_chunks" | "text_decreased" | "failed_segments" | "high_risk";

/** 同じレシピの 2 つの版の、本文で比べた Chunk の件数（#4169）。 */
export interface ChunkSetDiff {
  base_chunk_set_id: string;
  target_chunk_set_id: string;
  added: number;
  removed: number;
  unchanged: number;
  /** 本文の記録が無い版で、件数を比べられないとき false。 */
  comparable: boolean;
}

export interface RecipeVersionHistory {
  versions: RecipeVersionSummary[];
  active_chunk_set_id: string | null;
  /** 今は版を切り替えられない理由。 */
  switch_blocked_reason: "processing" | "awaiting_review" | null;
  retention_days: number;
  retained_versions: number;
  /** 今戻すと、検索に出していない結果か抽出の修正を使わなくなる。 */
  discards_unpublished_result: boolean;
}

export const LANGUAGE_PACK_DOCUMENT_STATUSES = ["current", "equivalent", "different", "unrecorded", "building", "not_built"] as const satisfies readonly LanguagePackDocumentStatus[];

export interface LanguagePackReprocessingTarget {
  document_id: string;
  file_name: string;
  recipe_id: string;
  slot_no: number;
  config_revision: number;
  used_release_id: string | null;
  used_ingest_hash: string | null;
  relation: LanguagePackRelation;
}

export interface LanguagePackReprocessingTargets {
  current_release: LanguagePackRelease;
  targets: LanguagePackReprocessingTarget[];
  unavailable_count: number;
}

export interface LanguagePackReprocessingResult {
  items: { document_id: string; recipe_id: string; job_id: string | null; outcome: "accepted" | "rejected"; reason: string | null }[];
  accepted_count: number;
  rejected_count: number;
}

export interface BulkClassificationResult {
  updated_count: number;
  rejected_count: number;
  items: { document_id: string; updated: boolean; reason: "not_found" | "category_not_found" | null; message: string | null }[];
}

/** 文書を置き換えた新しい版の設定・解除（#1248）。null で解除。 */
export interface DocumentSupersededByRequest {
  superseded_by_document_id: string | null;
}

export interface DocumentElement {
  kind: string;
  text: string;
  order: number;
  element_id?: string | null;
  parent_id?: string | null;
  content_kind?: string | null;
  source_parser?: string | null;
  page_number?: number | null;
  bbox?: number[] | null;
  section_path?: string[];
  confidence?: number | null;
  metadata?: Record<string, string | number | boolean | null>;
}

export interface ExtractionPage {
  page_number: number;
  label?: string | null;
  width?: number | null;
  height?: number | null;
  rotation?: number | null;
  element_ids: string[];
  metadata?: Record<string, string | number | boolean | null>;
}

export interface ExtractionAsset {
  asset_id: string;
  kind: string;
  object_path?: string | null;
  page_number?: number | null;
  bbox?: number[] | null;
  alt_text?: string | null;
  /** 図表 VLM 要約(有効時のみ)。 */
  summary?: string | null;
  metadata?: Record<string, string | number | boolean | null>;
}

/** 章節 navigation tree のノード(ナビゲーション要約 有効時は summary 付き)。 */
export interface DocumentNavigationNode {
  section_id: string;
  title: string;
  section_path: string[];
  depth: number;
  parent_section_id: string | null;
  page_start: number | null;
  page_end: number | null;
  summary: string | null;
}

/** schema 駆動で抽出した項目(メタデータ/項目抽出 有効時のみ)。 */
export interface ExtractionField {
  name: string;
  value: string;
  value_type: string;
  confidence: number | null;
  page_number: number | null;
}

export interface StructuredExtraction {
  raw_text: string;
  document_type: string;
  confidence: number;
  warnings: string[];
  elements: DocumentElement[];
  pages: ExtractionPage[];
  tables: ExtractionTable[];
  assets: ExtractionAsset[];
  parser_artifacts: Record<string, string | number | boolean | null>;
}

/** 文書の分類と有効期間。日付は YYYY-MM-DD、終了日は排他的(当日は期間外)。 */
/** アップロードの form に所属先の KB と、選んだときだけ分類と有効期間（JSON。#5464）を付ける。 */
function appendUploadFields(
  form: FormData,
  knowledgeBaseIds: string[],
  classification: DocumentClassification | null | undefined,
) {
  for (const id of knowledgeBaseIds) {
    form.append("knowledge_base_ids", id);
  }
  if (classification && Object.values(classification).some(Boolean)) {
    form.append("classification", JSON.stringify(classification));
  }
}

/** 一括の投入（#2674）の 1 回の要求に入れられる文書の数。backend の BULK_INGESTION_MAX_DOCUMENTS と同じ。 */
export const BULK_INGESTION_MAX_DOCUMENTS = 10_000;

/**
 * 一括の投入の待ち時間（#2674）。1 万件の判定と登録（失敗の後のやり直しで出力の初期化が要る文書は
 * 1 件の投入と同じ処理）を 1 回の要求で行うため、通常の 30 秒では足りない。Nginx の既定の待ち時間
 * （600 秒）にそろえる。途中で切れても、再送は受付済みの文書を二重に登録しない。
 */
export const BULK_INGESTION_TIMEOUT_MS = 600_000;

/** 一括の投入の 1 文書の結果。 */
export type BulkIngestionOutcome = "accepted" | "already_active" | "skipped" | "rejected";

export interface BulkIngestionItem {
  document_id: string;
  outcome: BulkIngestionOutcome;
  /** 機械が読む理由（not_found / job_active / already_indexed / duplicate_content など）。 */
  reason: string | null;
  /** 利用者向けの文（backend の日本語）。 */
  message: string | null;
  job_id: string | null;
}

export interface BulkIngestionReasonCount {
  outcome: BulkIngestionOutcome;
  reason: string;
  count: number;
  message: string | null;
}

/** 一括の投入の結果。accepted の件数の job は応答の前に永続化済み。 */
export interface BulkIngestionResult {
  requested_count: number;
  unique_count: number;
  accepted_count: number;
  already_active_count: number;
  skipped_count: number;
  rejected_count: number;
  reasons: BulkIngestionReasonCount[];
  items: BulkIngestionItem[];
}

/** 条件に一致する文書の ID（新しい順に最大 limit 件）と、条件に一致する件数。 */
export interface DocumentIdList {
  ids: string[];
  total: number;
  limit: number;
}

/** 削除の前に確認する影響（#303）。正本を参照する重複文書の件数と、その所属ナレッジベース。 */
export interface DocumentDeleteImpact {
  document_id: string;
  duplicate_count: number;
  knowledge_bases: KnowledgeBaseRef[];
}

export interface DerivedChunkSource {
  element_id: string;
  ordinal: number;
  page_number: number | null;
}

export interface DerivedChunkView extends DocumentChunkView {
  content_kind: "document_summary" | "section_summary" | "field";
  source_total: number;
  sources: DerivedChunkSource[];
}

export interface DocumentChunkView {
  document_id: string;
  chunk_id: string;
  chunk_index: number;
  text: string;
  page_start: number | null;
  page_end: number | null;
  bbox: number[] | null;
  section_path: string | null;
  content_kind: string | null;
  chunk_group_id: string | null;
  source_parser: string | null;
  element_ids: string[];
  metadata: Record<string, JsonValue>;
}

/** 文書の chunk_set(variant = 1 レシピのチャンク集合)1 件分。 */
export type DocumentLayerStatusName =
  | "not_requested"
  | "planned_only"
  | "materialized"
  | "needs_reingest"
  | "error";

/** レイヤーの作成後に変わると作り直しが必要になる入力（backend の layer_fingerprint。#550）。 */
export type DocumentLayerRebuildInput =
  | "field_schema_hash"
  | "chunk_metadata_contract"
  | "navigation_summary_max_nodes";

export interface DocumentMaterializationLayerStatus {
  layer_id: string | null;
  requested: boolean;
  status: DocumentLayerStatusName;
  reason: string | null;
  /** 作ったときの入力が今の設定と違う（status とは別の印。指紋の無い古い行は false）。 */
  rebuild_required?: boolean;
  rebuild_inputs?: string[];
}

export interface DocumentChunkSetLayerStatuses {
  metadata: DocumentMaterializationLayerStatus;
  navigation: DocumentMaterializationLayerStatus;
}

export interface DocumentChunkSet {
  chunk_set_id: string;
  extraction_recipe_id: string | null;
  extraction_status: DocumentLayerStatusName;
  extraction_reason: string | null;
  status: string;
  chunk_count: number;
  vector_count: number;
  /** 配信中(serving)か。文書につき 1 つだけ true。candidate(実験)は false。 */
  is_serving: boolean;
  /** chunk_set の作成日時。診断行の「chunk_set 作成」表示に使う。 */
  created_at: string | null;
  /** 親抽出(extraction)の ID。parser×preprocess ごとに分かれる 2 階層の上位キー。 */
  extraction_id: string | null;
  /** 親抽出の parser backend(2 階層表示のラベル)。 */
  parser: string | null;
  /** 親抽出の前処理プロファイル(2 階層表示のラベル)。 */
  preprocess: string | null;
  knowledge_base_ids: string[];
  serving_knowledge_base_ids: string[];
  layer_statuses: DocumentChunkSetLayerStatuses;
}

export interface DocumentChunkPreviewRequest {
  chunking_strategy?: ChunkingStrategyName;
  chunk_size?: number;
  chunk_overlap?: number;
  chunk_min_chars?: number;
  chunk_delimiter?: string[];
  chunk_child_target_chars?: number;
  chunk_table_child_target_chars?: number;
  chunk_parent_target_chars?: number;
  chunk_parent_max_pages?: number;
  chunk_parent_max_children?: number;
}

export interface DocumentChunkPreviewStats {
  chunk_count: number;
  min_chars: number;
  average_chars: number;
  max_chars: number;
  overflow_count: number;
  embedding_overflow_count: number;
}

export interface DocumentChunkPreviewResponse {
  chunks: DocumentChunkView[];
  stats: DocumentChunkPreviewStats;
  warnings: string[];
}

export interface DocumentExtractionExport {
  document_id: string;
  file_name: string;
  format: DocumentExtractionExportFormat;
  content_type: string;
  content: string;
  payload: Record<string, unknown>;
  chunks: DocumentChunkView[];
  parser_backend: string | null;
  parser_profile: string | null;
  page_count: number;
  element_count: number;
  table_count: number;
  asset_count: number;
}

export interface IngestionSegment {
  segment_id: string;
  document_id: string;
  recipe_id: string | null;
  status: string;
  parser_backend: string;
  parser_profile: string;
  page_start: number | null;
  page_end: number | null;
  progress_unit: "page" | "slide" | "sheet" | "source" | string;
  progress_start: number | null;
  progress_end: number | null;
  attempt_count: number;
  artifact_path: string | null;
  error_code: string | null;
  error_message: string | null;
}

// --- ナレッジベース ---
export interface KnowledgeBaseSummary extends KnowledgeBaseRef {
  description: string | null;
  status: KnowledgeBaseStatus;
  default_search_mode: SearchMode;
  document_count: number;
  indexed_document_count: number;
  error_document_count: number;
  /** 一覧では未集計のため null。詳細は正確な件数。 */
  searchable_chunk_count: number | null;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

/** 検索・回答プロファイルの query（適用する欄だけ。ほかの検索方法は全体設定だけで決める。#4784）。 */
export interface KnowledgeBaseQueryConfig {
  /**
   * rerank の後、根拠の起点に採る同じ文書の chunk の上限(0〜20。0 は上限なし。#2167)。超えた chunk は後ろへ回す。
   * null は既定(5)。
   */
  max_anchors_per_document?: number | null;
  /** 業務ガイドの使用。未指定・null は OFF（全体の ON を継承しない）。 */
  support_guide_enabled?: boolean | null;
  /** Wiki の検索の経路の使用（#4941）。未指定・null は OFF。KB の Wiki の構築とは独立。 */
  wiki_search_enabled?: boolean | null;
  /** 原文の参照を二段まで辿る（#6490）。未指定・null は OFF。Wiki とは独立。 */
  graph_search_enabled?: boolean | null;
}

/**
 * プロファイルの窓口の上書きと業務ガイドの引き継ぎ先が空のときに継承する、システム設定の窓口（#2683）。
 * 回答の注意書きが無効なら `enabled: false`（窓口の案内を出さない）で、`contact` は空。
 */
export interface InheritedAnswerContactData {
  enabled: boolean;
  contact: string;
}

/** KB 単位の構築設定。 */
export interface KnowledgeBaseAdapterConfig {
  version: number;
  ingestion: KnowledgeBaseIngestionConfig;
}

/** 所属文書ごとの Wiki の構築状態（#5466）。`failure_code` は構築し直す必要がある失敗だけに付く。 */
export interface KnowledgeBaseWikiDocument {
  document_id: string;
  file_name: string;
  status: string;
  failure_code?: string | null;
  updated_at?: string | null;
}

/** KB の所属文書の Wiki の構築状態（#5466）。 */
export interface KnowledgeBaseWikiData {
  /** 状態ごとの件数（KB 全体）。 */
  counts: Record<string, number>;
  /** 名前の順の 1 ページ分（offset / limit）。 */
  documents: Page<KnowledgeBaseWikiDocument>;
  /** この要求で待機に入れた文書の数（構築の開始の応答だけ）。 */
  queued_count?: number | null;
}

export interface KnowledgeBaseDetail extends KnowledgeBaseSummary {
  searchable_chunk_count: number;
  retrieval_config: Record<string, unknown>;
  adapter_config: KnowledgeBaseAdapterConfig;
}

export const DEFAULT_KNOWLEDGE_BASE_NAME = "DEFAULT";

export interface WikiGraphSearchPage {
  items: WikiGraphSearchItem[];
  total: number;
  offset: number;
}

/** 単位の案内（AI が作った検索用の文。回答の根拠ではない）と、原文の位置と関係。 */
export interface WikiGraphUnitDetail {
  id: string;
  label: string;
  path: string[];
  document_id: string;
  document_name: string;
  context: string;
  possible_questions: string[];
  unresolved: string[];
  source_chunks: { chunk_id: string; chunk_index: number }[];
  relations: WikiGraphRelationItem[];
}

export interface KnowledgeBaseCreateRequest {
  name: string;
  description?: string | null;
  default_search_mode?: SearchMode;
}

export interface KnowledgeBaseUpdateRequest {
  name?: string | null;
  description?: string | null;
  default_search_mode?: SearchMode | null;
}

/** Search Answer Profile の設定一式。query は検索・回答設定。 */
export interface SearchAnswerProfileConfig {
  version: number;
  answer_model_id?: string | null;
  knowledge_base_ids: string[];
  query: KnowledgeBaseQueryConfig;
  /**
   * 回答前の確認の方針（#1839）。confirm = 曖昧な質問を確認してから回答する / assume = 確認せずに前提を示して
   * 回答する。古い保存には無い（confirm として扱う）。
   */
  clarification_policy?: "confirm" | "assume";
  /**
   * 言語資源の上書き（#2181。全体の言語資源に重ねる。検索・回答の項目だけ）。古い保存には無い（上書き無し）。
   */
  language_pack?: LanguagePackSections;
  /**
   * 回答の注意書きの窓口の上書き（#2400。窓口の名前・連絡の方法の 1 行）。空・古い保存に無いときはシステム設定の窓口。
   */
  contact_override?: string;
  /**
   * 追加の指示（#5848）。質問に足す文は、用語・同義語の照合の後に質問の末尾へ足して検索と回答に使う。
   * 回答の指示に足す文は、回答の生成の指示（役割の文の後）に足す。空・古い保存に無いときは何も足さない。
   */
  question_suffix?: string;
  answer_instruction?: string;
  /** 資料で答えた回答の窓口の案内を「資料から分かる仕様を示し、当てはまらなければ窓口へ」の形にするか（#2400。既定 false）。 */
  // system prompt・既定言語は #595 で削除した（回答は回答プロンプトのテンプレートで作る）。
  // 配信モード（serving_mode）は #1331 で削除した（文書の全 active レシピを常に融合する）。
}

/** 検索・回答プロファイルが参照する KB（アーカイブ済みを含む。status で見分ける）。 */
export interface SearchAnswerProfileKnowledgeBaseRef extends KnowledgeBaseRef {
  status: KnowledgeBaseStatus;
}

export interface SearchAnswerProfileDetail extends SearchAnswerProfileSummary {
  config: SearchAnswerProfileConfig;
  knowledge_bases: SearchAnswerProfileKnowledgeBaseRef[];
  /** 参照 KB のうち存在しない ID（#302）。 */
  missing_knowledge_base_ids?: string[];
}

export interface SearchAnswerProfileCreateRequest {
  name: string;
  description?: string | null;
  config?: SearchAnswerProfileConfig;
}

export interface SearchAnswerProfileUpdateRequest {
  name?: string | null;
  description?: string | null;
  config?: SearchAnswerProfileConfig;
}

/** 文書の取込設定スナップショット(3 層モデル: 文書単位の単一レシピ)と global 既定とのドリフト状況。 */
/** 処理設定パネルに渡すレシピの設定（保存した上書きと、global 既定を重ねた有効値）。 */
export interface DocumentProcessingConfigData {
  processing_config: DocumentProcessingConfig;
  effective_processing_config: DocumentProcessingConfig;
}

export interface SectionRule {
  name: string;
  pattern: string;
  level: number;
  enabled: boolean;
}

export interface SectionRulesSettingsData {
  mode: SectionRulesMode;
  rules: SectionRule[];
  presets: Partial<Record<SectionRulesMode, SectionRule[]>>;
  /** 製品の既定（「既定に戻す」が下書きに入れる。#5468）。 */
  default_mode: SectionRulesMode;
  default_rules: SectionRule[];
}

export interface DocumentRecipeDeleteResult {
  recipe_id: string;
  document_id: string;
  removed_chunk_set_count: number;
}

export interface KnowledgeBaseDocumentAssignmentRequest {
  document_ids: string[];
}

export interface DocumentKnowledgeBaseReplaceRequest {
  knowledge_base_ids: string[];
}

/** 回答に選べるモデル（既定のテキストモデルと既定の Vision モデルだけ。先頭が既定。#675）。 */
export interface CompareModel {
  model_id: string;
  display_name: string;
  /** 役割（#675）。既定のテキストモデルが画像対応モデルも兼ねるときは 1 件で `text_vision`（#888）。 */
  kind: "text" | "vision" | "text_vision";
}

export interface SearchResponse {
  answer: string;
  /** 安全チェックが回答を差し替えたか（backend の `answer_replaced`）。 */
  answer_replaced?: boolean;
  citations: RetrievedChunk[];
  trace_id: string;
  guardrail_warnings: string[];
  elapsed_ms: number;
  diagnostics: SearchDiagnostics;
  /** 回答の注意書き（システム設定の文。backend が回答の確定の後に付ける。確認の質問・無効のときは null / 未指定。#2405）。 */
  notice?: string | null;
}

export interface FeedbackReasonCount {
  reason: CitationFeedbackReason;
  count: number;
}

export interface FeedbackSummary {
  question_total?: number;
  resolved_questions?: number;
  unretried_unresolved?: number;
  regenerated_questions?: number;
  resolved_after_retry?: number;
  total: number;
  helpful_count: number;
  not_helpful_count: number;
  helpful_rate: number;
  answer_total: number;
  answer_helpful_rate: number;
  citation_total: number;
  citation_helpful_rate: number;
  reason_counts: FeedbackReasonCount[];
}

export interface FeedbackItem extends CurrentFeedbackItem {
  /** Agent のチャットの回答への評価なら、RAG の回答の使い方（#7352）。 */
  agent_answer?: "as_is" | "rewritten" | "combined" | null;
  search_answer_profile_name: string | null;
  file_name: string | null;
  question_preview: string | null;
  comment_preview: string | null;
  has_comment: boolean;
}

export interface FeedbackExecutionInfo {
  outcome: string | null;
  elapsed_ms: number | null;
  citation_count: number | null;
}

export interface FeedbackDetail extends FeedbackItem {
  content_source: "chat_message" | "search_snapshot" | null;
  question: string | null;
  answer: string | null;
  comment: string | null;
  citations: FeedbackCitationSnapshot[];
  execution: FeedbackExecutionInfo;
}

export type AnswerPromptKey = `${string}.${string}` | "image_retrieval" | "external_ocr" | "heading_levels" | "field_extraction" | "navigation_summary" | "document_summary" | "wiki_build";

/** 機能別の設定画面で編集できるプロンプト。 */
export interface AnswerPromptView {
  key: AnswerPromptKey;
  content: string;
  default_content: string;
  customized: boolean;
  required_placeholders: string[];
  required_tokens?: string[];
  updated_at: string | null;
}

export interface AnswerPromptsData {
  prompts: AnswerPromptView[];
  /** 取込から評価までの各段の読み取り専用プロンプト(コードで管理。処理の順)。 */
  stages: AnswerPromptStage[];
}

/** 処理の順の段の区分（backend の answer_prompts.PROMPT_PHASES）。 */
export type AnswerPromptPhase =
  | "ingestion"
  | "question"
  | "retrieval"
  | "generation"
  | "evaluation";

export interface AnswerPromptStage {
  id: string;
  phase: AnswerPromptPhase;
  prompts: { id: string; content: string; prompt_key?: AnswerPromptKey | null }[];
}

export interface FeedbackApprovedFaqPromotion {
  search_answer_profile_id: string;
  question: string;
  inserted_count: number;
  deleted_count: number;
}

export interface FeedbackDashboard {
  summary: FeedbackSummary;
  previous_summary: FeedbackSummary | null;
  items: Page<FeedbackItem>;
}

// --- 評価 ---
export interface EvaluationCase {
  id: string;
  query: string;
  relevant_document_ids?: string[];
  /** 同じ文書とみなす別の文書の ID（正解の文書の ID → 別の文書の ID。同じ名前の文書。#2086）。 */
  equivalent_document_ids?: Record<string, string[]>;
  /** 標準回答。あるケースは回答を標準回答と LLM で比較する（#591）。 */
  standard_answer?: string | null;
  /** 質問への答えになる判定（#7147）。 */
  expected_verdict?: string | null;
  /** 回答に必要な根拠（#1284）。 */
  required_evidence?: EvaluationEvidence[];
}

/**
 * 回答に必要な根拠（#1284）。引用の chunk が書いた条件（文書・ページ・シート・行・章節・本文）を
 * すべて満たせば取れたとみなす（#2065・#2086）。label は Excel の「期待する根拠」の元の 1 行
 * （採点には使わない）。
 */
export interface EvaluationEvidence {
  id: string;
  document_id?: string | null;
  text?: string | null;
  page_start?: number | null;
  page_end?: number | null;
  section?: string | null;
  sheet?: string | null;
  row_start?: number | null;
  row_end?: number | null;
  label?: string | null;
}

/** 評価リクエストの Excel の誤り（#2065）。行・列はファイル全体の誤りでは null。 */
export interface EvaluationImportIssue {
  row: number | null;
  column: string | null;
  message: string;
}

/** 評価リクエストの Excel の 1 行のプレビュー（#2065）。 */
export interface EvaluationImportRow {
  row: number;
  case_id: string;
  question: string;
  evidence: string[];
  standard_answer_preview: string | null;
  has_standard_answer: boolean;
  expected_verdict?: string | null;
}

/**
 * 評価リクエストの Excel の検証の結果（#2065。サーバーには保存しない）。誤りが 1 つでもあれば
 * cases は空。警告（#2086。形式に合わない位置・同じ名前の文書）があっても評価できる。
 * document_names は根拠に書いた文書の ID → ファイル名。
 */
export interface EvaluationImportResult {
  file_name: string;
  row_count: number;
  cases: EvaluationCase[];
  rows: EvaluationImportRow[];
  errors: EvaluationImportIssue[];
  error_count: number;
  warnings: EvaluationImportIssue[];
  warning_count: number;
  search_answer_profile_id?: string | null;
  knowledge_base_ids: string[];
  document_names: Record<string, string>;
  /** 保存した元のファイルの ID（#4212。結果をこのファイルに足してダウンロードする）。 */
  source_workbook_id?: string | null;
  max_rows: number;
  max_bytes: number;
}

/** ダウンロードしたファイル（Excel のテンプレートなど）。 */
export interface DownloadedFile {
  blob: Blob;
  /** 品質評価の結果の Excel の作り方（`uploaded` / `generated`。#4212）。 */
  resultsSource?: string | null;
  fileName: string;
}

export type EvaluationThresholds = Partial<Record<EvaluationMetricName, number | null>>;

/**
 * 画面からの評価の request（#2065）。評価の基準は設定の既定、
 * 検索・回答の設定は選んだプロファイル。ケースは評価リクエストの Excel の検証の結果。
 */
export interface EvaluationRunRequestBody {
  answer_model_id?: string;
  /** 「拡張あり」で評価する（省略時は false。#7456）。 */
  expanded?: boolean;
  /** false なら回答を生成せず、検索だけを測る（省略時は true。#7469）。 */
  generate_answer?: boolean;
  cases: EvaluationCase[];
  search_answer_profile_id: string;
  /** アップロードした Excel（#4212）。 */
  source_workbook_id?: string | null;
}

/** 標準回答による LLM の評価の要約（詳細は回答の記録）。 */
export interface EvaluationAnswerJudgement {
  /** completed / error / input_too_large / timeout / unavailable */
  status: string;
  /** 正確性が評価の基準の閾値以上か（#680）。保存済みの古い結果は保存した合否のまま。 */
  passed: boolean | null;
  answer_correctness?: number | null;
  /** 網羅すべき要点のうち回答が覆った割合（参考。合否に使わない。#5262）。 */
  answer_coverage?: number | null;
  /** 判定の理由。主張ごとの判定では、矛盾した主張の一覧。 */
  reason?: string | null;
  message: string | null;
  /** 判定の版。無い結果は主張ごとの判定の前の旧方式（#5262）。 */
  rubric_version?: number | null;
  claims?: EvaluationJudgedClaim[];
  points?: EvaluationCoveredPoint[];
}

/** 回答の主張 1 つの判定の印（#5262）。 */
export interface EvaluationJudgedClaim {
  verdict: "supported" | "contradicted" | "not_in_standard";
  /** 判定のモデルが条件・適用範囲ごと 1 文で書いた主張（#5408。rubric 35 から。旧い結果は無い）。 */
  claim?: string;
  answer: string;
  standard: string;
}

/** 網羅の要点 1 つと、回答が覆ったか（#5262）。 */
export interface EvaluationCoveredPoint {
  point: string;
  covered: boolean;
}

/** 判定の一致の集計（#7147）。率は分母が 0 のとき null。 */
export interface EvaluationVerdictSummary {
  case_count: number;
  unstated_count: number;
  accuracy: number;
  macro_f1: number;
  scores: {
    verdict: string;
    expected_count: number;
    stated_count: number;
    correct_count: number;
    precision: number | null;
    recall: number | null;
    f1: number;
  }[];
}

/** 期待する判定と、回答が述べた判定（#7147）。completed で stated が null なら述べていない。 */
export interface EvaluationVerdictReading {
  status: string;
  expected: string;
  stated: string | null;
  evidence: string | null;
  message: string | null;
}

/** 1 ケースの結果。測れない指標は null（保存済みの古い結果では欄が無いことがある）。 */
export interface EvaluationCaseResult extends Partial<Record<EvaluationMetricName, number | null>> {
  case_id: string; trace_id: string; status: "success"|"error";
  retrieved_document_ids: string[]; relevant_document_ids:string[]; hit_document_ids:string[];
  observed_outcome?: EvaluationOutcome|null; outcome_source?:string|null;
  missing_evidence?:string[]; answer_evaluation?:EvaluationAnswerJudgement|null; answer_coverage?:number|null;
  verdict_reading?:EvaluationVerdictReading|null;
  guardrail_warnings:string[]; failure_reasons:string[]; diagnostics:SearchDiagnostics;
  elapsed_ms:number; error_type:string|null; error_stage?:string|null; error_message:string|null;
}

export interface EvaluationThresholdFailure {
  /** 保存済みの結果には削除した指標の名前が残ることがある。 */
  metric: string;
  actual: number;
  threshold: number;
}

/** 評価結果。各指標は測れたケースだけの平均で、測れなかった指標は null。 */
export type EvaluationReferenceMetricName = "answer_coverage" | "precision_at_10" | "ndcg_at_3" | "ndcg_at_10" | "map" | "bleu_1" | "bleu_2" | "bleu_4" | "rouge_1" | "rouge_2" | "rouge_l";

export type EvaluationMetrics = Partial<Record<EvaluationMetricName | EvaluationReferenceMetricName, number | null>> & {
 metrics_version?:string; case_count:number; error_count:number; evaluation_suite:string;
 metric_case_counts?:Partial<Record<EvaluationMetricName | EvaluationReferenceMetricName,number>>; passed:boolean|null;
 applied_thresholds?:Partial<Record<EvaluationMetricName,number>>;
 threshold_failures:EvaluationThresholdFailure[]; failure_reason_counts:Partial<Record<string,number>>;
 verdict_summary?:EvaluationVerdictSummary|null;
 case_results:EvaluationCaseResult[];
};

// run: 品質評価。
export type EvaluationJobKind = "run";

export type EvaluationJobStatus = "RUNNING" | "SUCCEEDED" | "FAILED" | "CANCELLED";

/**
 * 品質評価の job（#390）。進捗は終わったケースの数と今のケース。結果は成功のときだけ（`run_result`）。
 * 失敗・取り消しのときは、それまでに保存したケースの結果を `partial_result` で返す（#4208）。
 */
export interface EvaluationJob {
  job_id: string;
  kind: EvaluationJobKind;
  status: EvaluationJobStatus;
  total_cases: number;
  completed_cases: number;
  current_case_id: string | null;
  current_case_started_at: string | null;
  time_limit_seconds: number;
  error_message: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  heartbeat_at: string | null;
  run_result: EvaluationMetrics | null;
  partial_result: EvaluationMetrics | null;
  /** アップロードした Excel（#4212）。無い job の結果のファイルは、結果だけのファイルになる。 */
  source_workbook_id: string | null;
  /** 使った検索・回答プロファイルと名前（#4811。記録の無い古い job は null）。 */
  search_answer_profile_id: string | null;
  search_answer_profile_name: string | null;
  /** 「拡張あり」で実行したか（#7456）。 */
  expanded: boolean;
  /** 回答を生成したか（#7469）。 */
  generate_answer: boolean;
  /** 回答したモデルの名前（登録が無ければ ID。生成しない・分からない評価は null。#7472）。 */
  answer_model_name: string | null;
  /** 実行した利用者の表示名（分からない古い job は null）。 */
  actor_display_name: string | null;
  /** 見ている利用者が実行した job か、取り消せるか（本人と system_admin。#4811）。 */
  owned: boolean;
  can_manage: boolean;
}

/** 過去の評価の削除の結果（D-7494）。 */
export interface EvaluationJobDeletion {
  /** 一緒に消した Excel の ID（消していなければ null）。 */
  deleted_source_workbook_id: string | null;
}

/** 過去の品質評価の一覧の行（#4811）。結果の本体は持たず、全体の判定（成功した job だけ）を持つ。 */
export interface EvaluationJobSummary {
  job_id: string;
  status: EvaluationJobStatus;
  total_cases: number;
  completed_cases: number;
  created_at: string;
  finished_at: string | null;
  passed: boolean | null;
  search_answer_profile_id: string | null;
  search_answer_profile_name: string | null;
  expanded: boolean;
  generate_answer: boolean;
  answer_model_name: string | null;
  actor_display_name: string | null;
  owned: boolean;
  can_manage: boolean;
}

// --- 設定: モデル ---
// --- 設定: データベース ---

export type SystemTableSchemaStatus =
  "missing" | "partial" | "outdated" | "ready";

export type SystemTableOperationStatus = "idle" | "running" | "stale" | "failed";

export type SystemTableOperationKind = "initialize" | "recreate";

export type SystemTableOperationResult =
  "no_op" | "initialized" | "migrated" | "recreated";

export interface SystemTableObjectData {
  name: string;
  object_type: string;
}

export interface SystemTableMetadata {
  name: string;
  exists: boolean;
  estimated_rows: number | null;
  created_at: string | null;
  last_analyzed_at: string | null;
}

export interface SystemTableOperationState {
  status: SystemTableOperationStatus;
  operation_kind: SystemTableOperationKind | null;
  lease_expires_at: string | null;
  /** 操作の開始時刻（running / stale のときだけ。#5278）。 */
  started_at?: string | null;
  last_error_code: string | null;
  schema_epoch: number;
  updated_at: string | null;
}

export interface SystemTablesStatusData {
  status: SystemTableSchemaStatus;
  schema_version: string;
  schema_head: string;
  applied_versions: string[];
  pending_versions: string[];
  expected_object_count: number;
  existing_object_count: number;
  expected_table_count: number;
  existing_table_count: number;
  missing_objects: SystemTableObjectData[];
  retired_objects: SystemTableObjectData[];
  // 外部キーの差分（不足・参照先のない行は #505、削除規則の違い・無効化は #511）。
  missing_foreign_keys?: SystemTableForeignKeyData[];
  orphaned_foreign_keys?: SystemTableForeignKeyData[];
  mismatched_foreign_keys?: SystemTableForeignKeyData[];
  disabled_foreign_keys?: SystemTableForeignKeyData[];
  tables: SystemTableMetadata[];
  operation_state: SystemTableOperationState;
}

export interface SystemTableForeignKeyData {
  name: string;
  table_name: string;
  columns: string[];
  referenced_table_name: string;
  referenced_columns: string[];
  delete_rule: string;
  orphan_rows: number | null;
  current_name?: string | null;
  current_delete_rule?: string | null;
}

export interface SystemTablesInitializeRequest {
  recreate: boolean;
  confirmation?: string;
}

/** 参照先のない行の削除（#511）。`expected_orphan_rows` は利用者が確認した件数。 */
export interface SystemTablesDeleteOrphansRequest {
  constraint_name: string;
  expected_orphan_rows: number;
}

export interface SystemTablesOrphanDeletionData extends SystemTablesStatusData {
  operation: "no_op" | "orphans_deleted";
  deleted_row_count: number;
  foreign_key: SystemTableForeignKeyData;
}

// --- 設定: アップロード保存先 ---

// --- 設定: Parser adapter ---
export interface ParserAdapterStatusData {
  backend: ParserAdapterBackendName;
  /** roadmap = 準備中（ロードマップ）で、まだ選べない。省略は available。 */
  availability?: ParserAvailability;
  package_name: string;
  import_name: string;
  distribution_name: string | null;
  enabled: boolean;
  selected: boolean;
  installed: boolean;
  status: ParserAdapterStatus;
  version: string | null;
  warning_code: string | null;
}

export interface ParserAdapterScorecardEntryData {
  backend: ParserAdapterScoreBackend;
  rank: number;
  score: number;
  status: ParserAdapterScoreStatus;
  recommended: boolean;
  executable: boolean;
  selected: boolean;
  enabled: boolean;
  installed: boolean;
  metric_source: string;
  metric_count: number;
  signals: Record<string, number>;
  reason_codes: string[];
  warning_codes: string[];
}

export interface ParserAdapterScorecardData {
  selected_backend: ParserAdapterBackend;
  recommended_backend: ParserAdapterScoreBackend;
  metrics_source: string;
  metrics_applied_to: ParserAdapterScoreBackend | null;
  entries: ParserAdapterScorecardEntryData[];
}

export interface ParserAdapterSourceRouteData {
  source_kind: ParserAdapterSourceKind | string;
  candidate_order: ParserAdapterScoreBackend[];
  attempted_order: ParserAdapterScoreBackend[];
  active_order: ParserAdapterScoreBackend[];
  selected_backend: ParserAdapterScoreBackend;
  reason_codes: string[];
  warning_codes: string[];
}

export interface ParserAdapterBackendSourceMatrixData {
  evidence_source: "runtime_routes";
  required_source_kinds: string[];
  covered_source_kinds: string[];
  missing_source_kinds: string[];
  backend_source_kinds: Partial<Record<ParserAdapterScoreBackend, string[]>>;
  route_evidence: ParserAdapterSourceRouteData[];
}

export interface ParserBackendCapabilityData {
  backend: string;
  modalities: string[];
  extensions: string[];
}

export interface ExternalParserConnectionData {
  backend: ExternalParserBackendName;
  protocol: ExternalParserProtocol;
  endpoint: string;
  model: string | null;
  api_key_configured: boolean;
  configured: boolean;
}

export interface ExternalParserConnectionUpdate {
  backend: ExternalParserBackendName;
  endpoint?: string;
  model?: string;
  api_key?: string;
  clear_api_key?: boolean;
}

export interface ExternalParserConnectionStatusData {
  backend: ExternalParserBackendName;
  status: ExternalParserConnectionStatus;
  version: string | null;
  warning_code: string | null;
}

export interface ParserAdapterSettingsData {
  adapter_backend: ParserAdapterBackend;
  effective_order: ParserAdapterBackendName[];
  adapters: ParserAdapterStatusData[];
  scorecard: ParserAdapterScorecardData;
  source_routes: ParserAdapterSourceRouteData[];
  backend_source_kind_matrix: ParserAdapterBackendSourceMatrixData;
  capabilities: ParserBackendCapabilityData[];
  connections: ExternalParserConnectionData[];
  /** 「解析後の処理」の全体の既定（#528）。保存先は backend/.env。 */
  vision_image_purpose: ImagePurpose;
  vision_enabled: boolean;
  /** 見出しの階層の推定（AI。#2277）。 */
  heading_level_inference_enabled?: boolean;
  field_extraction_enabled: boolean;
  navigation_summary_enabled: boolean;
  /** 1 文書の取込で要約する章節数の実効上限。読み取り専用。 */
  navigation_summary_max_nodes?: number;
  /** 取込の後に文書全体の要約を作るか（RAG_DOCUMENT_SUMMARY_ENABLED。全体の設定だけ。#4793）。 */
  document_summary_enabled?: boolean;
  /** 図・表の説明（Vision）を同時に呼ぶ数の上限（RAG_VISION_CONCURRENCY。1〜16。#2002）。 */
  vision_concurrency?: number;
  config_source: "runtime";
}

/** `adapter_backend` を省略すると解析エンジンの設定は変えない（「解析後の処理」だけの保存。#528）。 */
export interface ParserAdapterSettingsUpdate {
  adapter_backend?: ParserAdapterBackend;
  docling_enabled?: boolean;
  unstructured_enabled?: boolean;
  /** true で確認した人・日時を記録し、false で記録を消す（#3359）。 */
  dots_ocr_enabled?: boolean;
  structured_records_jsonl_enabled?: boolean;
  xml_tree_json_enabled?: boolean;
  connections?: ExternalParserConnectionUpdate[];
  vision_image_purpose?: ImagePurpose | null;
  vision_enabled?: boolean;
  heading_level_inference_enabled?: boolean;
  field_extraction_enabled?: boolean;
  navigation_summary_enabled?: boolean;
  document_summary_enabled?: boolean;
  vision_concurrency?: number;
}

/** 設定の概要: 工程の自動進行と、レシピ 11 項目の全体の既定（#528）。 */
export interface PipelineSettingsData {
  auto_parse_after_preprocess_enabled: boolean;
  auto_chunk_after_extract_enabled: boolean;
  auto_index_after_chunk_enabled: boolean;
  /** レシピで何も上書きしないときの実効値（レシピの「グローバル設定に従う」と同じ）。 */
  recipe_defaults: DocumentProcessingConfig;
  /** 検索インデックス画面と同じ、保存済みの検索精度。文書レシピでは上書きしない。 */
  vector_index_profile: VectorIndexProfileName;
  config_source: "runtime";
}

export type PipelineAutoAdvanceField =
  | "auto_parse_after_preprocess_enabled"
  | "auto_chunk_after_extract_enabled"
  | "auto_index_after_chunk_enabled";

export type PipelineSettingsUpdate = Partial<Record<PipelineAutoAdvanceField, boolean>>;

export interface PreprocessProfileStatusData {
  name: PreprocessProfileName;
  origin: string;
  recommended_for: string[];
  selected: boolean;
  in_process: boolean;
  requires_service: boolean;
  available: boolean;
}

export interface PreprocessSettingsData {
  profile: PreprocessProfileName;
  service_enabled: boolean;
  service_url: string;
  canonical_artifact_prefix: string;
  profiles: PreprocessProfileStatusData[];
  config_source: "runtime";
}

export interface PreprocessSettingsUpdate {
  profile: PreprocessProfileName;
}

// --- 設定: 形式別の既定（#4732）---
export type FileTypeName =
  | "pdf"
  | "word"
  | "powerpoint"
  | "excel"
  | "csv"
  | "text"
  | "markdown"
  | "json"
  | "html"
  | "image";

/** 種類の行の保存値。null は全体の既定に従う。 */
export interface FileTypeDefaultEntry {
  preprocess_profile: PreprocessProfileName | null;
  parser_adapter_backend: ParserAdapterBackend | null;
  chunking_strategy: ChunkingStrategyName | null;
}

export interface FileTypeDefaultRow extends FileTypeDefaultEntry {
  file_type: FileTypeName;
  extensions: string[];
  preprocess_options: PreprocessProfileName[];
  unavailable_preprocess_profiles: PreprocessProfileName[];
  /** ファイル準備ごとの、この種類に対応する解析エンジン。 */
  parser_options: Record<string, ParserAdapterBackend[]>;
  unavailable_parser_backends: ParserAdapterBackend[];
  /** 行のファイル準備が未設定のときに、解析エンジンの選択肢を決めるファイル準備。 */
  inherited_preprocess_profile: PreprocessProfileName;
  /** 組み込みの既定（「既定に戻す」で入る値）。この環境で使えない行はすべて null。 */
  builtin: FileTypeDefaultEntry;
  builtin_unavailable_reason: string | null;
}

export interface FileTypeDefaultsSettingsData {
  rows: FileTypeDefaultRow[];
  chunking_options: ChunkingStrategyName[];
  global_defaults: {
    preprocess_profile: PreprocessProfileName;
    parser_adapter_backend: ParserAdapterBackend;
    chunking_strategy: ChunkingStrategyName;
  };
  config_source: "runtime";
}

export interface FileTypeDefaultsUpdate {
  entries: Partial<Record<FileTypeName, FileTypeDefaultEntry>>;
}

// --- サービス管理（各工程のサービスの稼働可視化・起動/停止）---
// カテゴリと工程の設定画面の対応は components/settings/service-stages.ts（並びはサイドナビ。#638）。
export type ServiceCategory = "preprocess" | "parser";

export type ServiceProfile = "cpu" | "gpu";

// systemd の unit の状態 + /health（#286）。starting は unit が動いているが /health にまだ届かない、
// failed は unit が失敗して止まった、not_installed は unit が登録されていない。
export type ServiceRuntimeStatus =
  | "running"
  | "degraded"
  | "starting"
  | "failed"
  | "stopped"
  | "not_installed"
  | "unconfigured";

export type ServiceExecutionPolicy = "selected_adapter" | "default_adapter";

// 解析エンジンの available = 使える、roadmap = 準備中（ロードマップ。Dots.OCR）で、まだ選べない。
export type ParserAvailability = "available" | "roadmap";

// 起動 = systemctl enable --now、停止 = systemctl disable --now、再起動 = systemctl restart。
export type ServiceAction = "start" | "stop" | "restart";

export interface ServiceModelCacheData {
  /** サービスの実行ユーザーのキャッシュ親ディレクトリ（~/.cache）。 */
  path: string;
  editable: false;
}

export interface ServiceCatalogItemData {
  service_id: string;
  category: ServiceCategory;
  profile: ServiceProfile;
  label_key: string;
  execution_policy: ServiceExecutionPolicy;
  configured: boolean;
  /** 起動/停止・ログに使う systemd の unit 名。 */
  systemd_unit: string;
  model_cache: ServiceModelCacheData | null;
}

export interface ServiceStatusData extends ServiceCatalogItemData {
  status: ServiceRuntimeStatus;
}

export type DeploymentMode = "local" | "staging" | "production";

export interface ServiceCatalogData {
  control_enabled: boolean;
  deployment_mode: DeploymentMode;
  services: ServiceCatalogItemData[];
}

export interface ServiceControlResultData {
  service_id: string;
  action: ServiceAction;
  status: ServiceRuntimeStatus;
}

export type ServiceLogsSource = "journald";

export interface ServiceLogsData {
  service_id: string;
  source: ServiceLogsSource;
  lines: number;
  content: string;
}

export interface ChunkingStrategyStatusData {
  name: ChunkingStrategyName;
  origin: string;
  recommended_for: string[];
  selected: boolean;
}

/** 言語資源（#2181）。項目は「節 → 項目 → 値」（値は語の一覧か 1 つの語）。 */
export type LanguagePackFieldKind =
  | "words"
  | "pairs"
  | "number_patterns"
  | "patterns"
  | "char_values"
  | "word_map"
  | "enum_map"
  | "char_ranges"
  | "text";

export interface LanguagePackField {
  section: string;
  key: string;
  kind: LanguagePackFieldKind;
  /** enum_map の値。 */
  choices: string[];
  /** 取込のときに使う書き方か（変えたら文書の再分割が要る）。 */
  ingest: boolean;
  /** 1 つの語の長さの上限（回答の定型文のような文の項目は長い）。 */
  max_chars: number;
  /** 数値マッピングの値の下限。 */
  min_value?: number;
  multiline?: boolean;
}

export type LanguagePackValue = string[] | string;

export type LanguagePackSections = Record<string, Record<string, LanguagePackValue>>;

export interface LanguagePackData {
  fields: LanguagePackField[];
  builtin: LanguagePackSections;
  overrides: LanguagePackSections;
  effective: LanguagePackSections;
  hash: string;
  /** 今の言語資源で分割していない文書の数（分割し直しが要る。DB に届かなければ null）。 */
  outdated_documents?: number | null;
  unrecorded_documents?: number | null;
  current_release?: LanguagePackRelease;
}

export interface LanguagePackPreviewResult {
  references: { label: string; kind: string; key: string; document_title: string | null }[];
  title_keys: string[];
  heading_keys: string[];
}

export interface LanguagePackPreviewData {
  saved: LanguagePackPreviewResult;
  draft: LanguagePackPreviewResult;
}

export interface LanguagePackReleaseSummary {
  id: string;
  version: number;
  hash: string;
  ingest_hash: string;
  published_at: string;
  published_by: string | null;
  previous_id: string | null;
  restored_from: string | null;
  change_note: string;
}

export interface LanguagePackRelease extends LanguagePackReleaseSummary {
  effective: LanguagePackSections;
}

export interface LanguagePackReleaseState {
  draft_revision: number;
  draft_effective: LanguagePackSections;
  current: LanguagePackRelease;
}

export interface LanguagePackReleaseList {
  releases: LanguagePackReleaseSummary[];
  total: number;
}

export interface LanguagePackPublishRequest {
  expected_revision: number;
  expected_current_id: string;
  change_note: string;
}

export interface LanguagePackReleaseComparison {
  before_id: string;
  after_id: string;
  differences: { section: string; key: string; before: LanguagePackValue | null; after: LanguagePackValue | null; ingest: boolean }[];
  ingest_changed: boolean;
  impact_requires_review: boolean;
  affected_stages: string[];
}

export interface ChunkingSettingsData {
  strategy: ChunkingStrategyName;
  chunk_size: number;
  overlap: number;
  min_chars: number;
  delimiter: string[];
  context_header_enabled: boolean;
  /** 親子階層（small-to-big）の分割パラメータ(子と親の大きさの 5 項目)。 */
  chunk_child_target_chars: number;
  chunk_table_child_target_chars: number;
  chunk_parent_target_chars: number;
  chunk_parent_max_pages: number;
  chunk_parent_max_children: number;
  strategies: ChunkingStrategyStatusData[];
  config_source: "runtime";
  /** 製品の既定（既定の分割方式とその推奨のパラメータ）。「既定に戻す」がフォームに入れる（保存はしない）。 */
  builtin: ChunkingSettingsUpdate;
}

export interface ChunkingSettingsUpdate {
  strategy: ChunkingStrategyName;
  chunk_size: number;
  overlap: number;
  min_chars: number;
  delimiter: string[];
  /** 親子階層（small-to-big）の分割パラメータ(子と親の大きさの 5 項目)。 */
  chunk_child_target_chars: number;
  chunk_table_child_target_chars: number;
  chunk_parent_target_chars: number;
  chunk_parent_max_pages: number;
  chunk_parent_max_children: number;
}

/** 回答の検索と生成の全体既定(全体設定だけで決め、検索・回答プロファイルでは上書きしない。#593)。 */
export interface AnsweringSettingsData {
  retrieval_query_limit?: number;
  /** 検索経路ごとの候補に 1 つの文書が占める数の上限（#5854。0〜200、既定 0 = 上限なし）。 */
  retrieval_max_candidates_per_document?: number;
  min_similarity?: number;
  rerank_min_relevance_score?: number;
  hybrid_search_backend?: "oracle_hybrid_index" | "oracle_separate_sql";
  rrf_method_ratio?: [number, number];
  runtime_terms_search_enabled?: boolean;
  runtime_terms_answer_enabled?: boolean;
  neighbor_child_count: number;
  rerank_enabled: boolean;
  entity_expansion_enabled: boolean;
  entity_expansion_max_chunks: number;
  /** 文書全体への参照の参照先を、目次からモデルが選んだ章節で読む（#5263。既定 true。#5296）。 */
  reference_outline_selection_enabled: boolean;
  /**
   * 目次を渡す参照先の文書の数（#5817。既定 3。起点の側と対）。超えるときは根拠の並びで先に出てくる参照先から
   * 渡し、超えた参照先は目次を渡さない。
   */
  reference_outline_selection_max_documents: number;
  /** 起点の文書の目次からモデルが選んだ章節を、Rerank の枠の外で根拠に加える（#5324。既定 true。#5362）。 */
  outline_selection_enabled: boolean;
  /**
   * 目次を渡す起点の文書の数（#5324）。2 つの目次の選択の目次の字数・読む章節の大きさは回答モデルの
   * 入力上限の 1/2 で決め、設定は無い（#5816）。
   */
  outline_selection_max_documents: number;
  section_expansion_enabled: boolean;
  section_expansion_max_levels: number;
  /** 回答生成の通しの上限（秒。#5280）。画面は 150 / 300 / 600 / 1200 から選ぶ（既定 1200）。 */
  answer_timeout_seconds: number;
  /** 質問の対象の名前の役割の判定の段のモデル（#4351。空は回答のモデル）。 */
  /** 段ごとのモデルで選べる登録モデル（接続情報を含まない）。 */
  config_source: "runtime";
}

export type AnsweringSettingsUpdate = Partial<Omit<AnsweringSettingsData, "config_source">>;

/** 回答の記録の保持日数(0 は無期限)。 */
export interface AnswerRecordSettingsData {
  retention_days: number;
  config_source: "runtime";
}

/** 全体の既定の項目の定義。uses_standard なら一度も保存しておらず、fields は標準の項目（#556）。 */
export interface ExtractionFieldsSettingsData {
  fields: ExtractionFieldDefinition[];
  uses_standard: boolean;
  /** 標準の項目（「標準の項目に戻す」が編集欄に入れる。#5543）。 */
  standard_fields: ExtractionFieldDefinition[];
}

/** ナレッジベースの項目抽出の定義（#548）。inherits_default なら fields は全体の既定。 */
export interface KnowledgeBaseExtractionFieldsData {
  inherits_default: boolean;
  fields: ExtractionFieldDefinition[];
  /** 全体の既定の項目（「全体の既定に戻す」が編集欄に入れる。#5543）。 */
  default_fields: ExtractionFieldDefinition[];
}

// --- 設定: Vector Index アダプター ---
export type VectorIndexProfileName = "balanced" | "accurate" | "fast";

/** 実際の索引と推奨ビルドの比較結果(backend の判定。#562)。unknown = 実際の値を確認できない。 */
export type VectorIndexBuildStatus = "match" | "reprovision" | "unknown";

export interface VectorIndexProfileStatusData {
  name: VectorIndexProfileName;
  origin: string;
  recommended_for: string[];
  selected: boolean;
  target_accuracy: number;
  neighbors: number;
  efconstruction: number;
  distance: string;
  index_status: VectorIndexBuildStatus;
}

export interface VectorIndexSettingsData {
  profile: VectorIndexProfileName;
  target_accuracy: number;
  neighbors: number;
  efconstruction: number;
  distance: string;
  requires_reprovision: boolean;
  index_status: VectorIndexBuildStatus;
  /** 実際の索引の値。確認できないときは null。 */
  actual_neighbors: number | null;
  actual_efconstruction: number | null;
  profiles: VectorIndexProfileStatusData[];
  reindex_sql: string;
  config_source: "runtime";
}

export interface VectorIndexSettingsUpdate {
  profile: VectorIndexProfileName;
}

// --- 設定: Evaluation アダプター ---
/** 評価の基準（閾値のプリセット。#591）。 */
export type EvaluationSuiteName = "standard" | "strict";

export interface EvaluationSuiteStatusData {
  name: EvaluationSuiteName;
  origin: string;
  recommended_for: string[];
  selected: boolean;
  thresholds: Record<string, number>;
}

export interface EvaluationSettingsData {
  suite: EvaluationSuiteName;
  thresholds: Record<string, number>;
  suites: EvaluationSuiteStatusData[];
  config_source: "runtime";
}

export interface EvaluationSettingsUpdate {
  suite: EvaluationSuiteName;
}

export interface EntityIndexSettingsData {
  enabled: boolean;
}

/** 通信の失敗と確定した削除失敗を分け、通信の失敗後に文書の残存を確認する。 */
async function deleteDocumentWithConfirmation(id: string, fileName?: string): Promise<Degradable<DocumentDeleteResult>> {
  const path = `/api/documents/${encodeURIComponent(id)}`;
  try {
    return await requestDegradable<DocumentDeleteResult>(path, {method: "DELETE"}, {timeoutMs: DOCUMENT_DELETE_TIMEOUT_MS});
  } catch (error) {
    if (!(error instanceof ApiError) || ![0, 404, 408, 500, 502, 503, 504].includes(error.status)) throw error;
    // DELETE は再送しない。存在確認だけを行い、削除済みと確認できたときだけ一覧から外す。
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        await request<DocumentDetail>(path, undefined, {timeoutMs: 5_000});
      } catch (lookupError) {
        if (lookupError instanceof ApiError && lookupError.status === 404) {
          return {
            id, file_name: fileName ?? id, object_storage_path: null, object_deleted: false,
            artifact_deleted_count: 0, artifact_delete_failed_count: 0,
            warning_messages: [t("fileList.delete.confirmedAfterTransport")],
          };
        }
        if (lookupError instanceof ApiError && [401, 403].includes(lookupError.status)) throw lookupError;
      }
      if (attempt < 9) await new Promise<void>((resolve) => setTimeout(resolve, 2_000));
    }
    throw new ApiError(0, [t("fileList.delete.unconfirmed")], {errorCode: "document_delete_unconfirmed"});
  }
}

/**
 * ファイルを取得する（Excel のテンプレートなど。#2065）。失敗は JSON の envelope を ApiError にする。
 * 認証の通知・CSRF・配信の base は requestEnvelope と同じ。ファイル名は Content-Disposition から取る。
 */
export async function requestFile(
  path: string,
  fallbackName: string,
  options: RequestInit = {},
): Promise<DownloadedFile> {
  const headers = withCsrfHeaders(options.method ?? "GET", options.headers);
  const res = await fetch(appPath(path), { ...options, credentials: "same-origin", headers });
  if (!res.ok) {
    const envelope = await parseEnvelope<null>(res);
    const error = apiErrorFromEnvelope(res.status, envelope, res.headers.get("X-Request-ID"));
    notifyAuthStatus(res.status, error.requestId, error.errorCode);
    throw error;
  }
  return {
    blob: await res.blob(),
    fileName: contentDispositionFileName(res) ?? fallbackName,
    resultsSource: res.headers.get("X-Evaluation-Results-Source"),
  };
}

/** Content-Disposition の filename（無ければ null）。 */
export function contentDispositionFileName(res: Pick<Response, "headers">): string | null {
  const header = res.headers.get("Content-Disposition") ?? "";
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header)?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded.trim());
    } catch {
      // 読めない名前は plain の filename に任せる。
    }
  }
  return /filename="?([^";]+)"?/i.exec(header)?.[1]?.trim() || null;
}

function supportGuidesPath(searchAnswerProfileId: string): string {
  return `/api/search-answer-profiles/${encodeURIComponent(searchAnswerProfileId)}/support-guides`;
}

function ingestionJobSearch(force: boolean, phase: IngestionJobPhase): string {
  const search = new URLSearchParams();
  if (force) search.set("force", "true");
  search.set("phase", phase);
  return search.toString();
}

/**
 * 共通のシステム設定の取得の options。共有の画面は TanStack Query の `signal` を渡し、
 * 画面を離れたら取得を止める（#1117）。
 */
export interface SettingsRequestOptions {
  signal?: AbortSignal;
}

/** Graph Credential で DB の中から OCI に接続できるかの確認（#7199）。 */
export type GraphCredentialCheckData = {
  status: "OK" | "MISSING" | "DENIED" | "MODEL_UNSET" | "MODEL" | "UNKNOWN";
  elapsed_ms: number;
};

export const api = {
  ...screensApi,
  // 認証・ユーザー / ロール・権限管理は securityApi（lib/security-api.ts。#214）。

  // データベース利用可否(設定の有無 + 実接続プローブ)。DB ゲートが参照する。
  getDatabaseStatus: () => request<DatabaseStatusData>("/api/ready/database"),

  // ドキュメント
  listDocuments: (
    params: {
      status?: FileStatus;
      /** レシピ1の取込の job が順番待ちの段（#2677）。`status` とは同時に渡さない。 */
      queued_phase?: IngestionJobPhase;
      q?: string;
      knowledge_base_id?: string;
      language_pack_status?: LanguagePackDocumentStatus;
      current_release_id?: string;
      sort?: DocumentListSort;
      order?: "asc" | "desc";
      limit?: number;
      offset?: number;
    } = {},
  ) => {
    const search = new URLSearchParams();
    if (params.status) search.set("status", params.status);
    if (params.queued_phase) search.set("queued_phase", params.queued_phase);
    if (params.q) search.set("q", params.q);
    if (params.knowledge_base_id)
      search.set("knowledge_base_id", params.knowledge_base_id);
    if (params.limit != null) search.set("limit", String(params.limit));
    if (params.offset != null) search.set("offset", String(params.offset));
    if (params.sort) search.set("sort", params.sort);
    if (params.order) search.set("order", params.order);
    if (params.language_pack_status) search.set("language_pack_status", params.language_pack_status);
    if (params.current_release_id) search.set("current_release_id", params.current_release_id);
    const qs = search.toString();
    return request<Page<DocumentSummary>>(
      `/api/documents${qs ? `?${qs}` : ""}`,
    );
  },
  prepareLanguagePackReprocessing: (document_ids: string[], expected_release_id: string) =>
    request<LanguagePackReprocessingTargets>("/api/documents/language-pack/reprocessing-targets", jsonBody({ document_ids, expected_release_id })),
  enqueueLanguagePackReprocessing: (expected_release_id: string, targets: { document_id: string; recipe_id: string; phase: IngestionJobPhase; expected_config_revision: number }[]) =>
    request<LanguagePackReprocessingResult>("/api/documents/language-pack/reprocessing-jobs", jsonBody({ expected_release_id, targets })),
  listDocumentChunkSets: (id: string) =>
    request<DocumentChunkSet[]>(
      `/api/documents/${encodeURIComponent(id)}/chunk-sets`,
    ),
  createDocumentRecipe: (id: string, copyFromRecipeId: string | null) =>
    request<DocumentRecipeView>(
      `/api/documents/${encodeURIComponent(id)}/recipes`,
      jsonBody({ copy_from_recipe_id: copyFromRecipeId }),
    ),
  updateDocumentRecipe: (
    id: string,
    recipeId: string,
    body: DocumentProcessingConfig,
  ) =>
    request<DocumentRecipeView>(
      `/api/documents/${encodeURIComponent(id)}/recipes/${encodeURIComponent(recipeId)}`,
      { ...jsonBody(body), method: "PUT" },
    ),
  deleteDocumentRecipe: (id: string, recipeId: string) =>
    request<DocumentRecipeDeleteResult>(
      `/api/documents/${encodeURIComponent(id)}/recipes/${encodeURIComponent(recipeId)}`,
      { method: "DELETE" },
    ),
  documentSourceMap: (id: string, chunkId: string, input: OriginalSourceInput, signal: AbortSignal) => {
    const search = new URLSearchParams({ chunk_id: chunkId });
    for (const [key,value] of Object.entries(input)) if (value !== undefined) search.set(key,String(value));
    return request<OriginalSourceWindow>(`/api/documents/${encodeURIComponent(id)}/source-map?${search}`, { signal });
  },
  documentRecipeSourceMap: (id: string, recipeId: string, input: OriginalSourceInput, signal: AbortSignal) => {
    const search = new URLSearchParams();
    for (const [key,value] of Object.entries(input)) if (value !== undefined) search.set(key,String(value));
    return request<OriginalSourceWindow>(`/api/documents/${encodeURIComponent(id)}/recipes/${encodeURIComponent(recipeId)}/source-map?${search}`, { signal });
  },
  documentExtractionView: (id: string, recipeId: string, options: Record<string, string | number>, signal?: AbortSignal) =>
    request<DocumentExtractionExport & { offset: number; total: number; limit: number; text_offset?: number; text_total?: number; cell_offset?: number; cell_total?: number; scope_status?: string; complete?: boolean }>(`/api/documents/${encodeURIComponent(id)}/recipes/${encodeURIComponent(recipeId)}/extraction-view?${new URLSearchParams(Object.entries(options).map(([key,value]) => [key,String(value)]))}`, {signal}),
  documentChunkWindow: (id: string, recipeId: string, options: Record<string, string | number>, signal?: AbortSignal) =>
    request<{items: DocumentChunkView[]; total: number; offset: number; limit: number; scope_status?: string; complete?: boolean; unlocated_items?: DocumentChunkView[]; unlocated_total?: number; unlocated_offset?: number; document_total?: number; located_total?: number; document_unlocated_total?: number; derived_items?: DerivedChunkView[]; derived_total?: number; derived_offset?: number}>(`/api/documents/${encodeURIComponent(id)}/recipes/${encodeURIComponent(recipeId)}/chunk-window?${new URLSearchParams(Object.entries(options).map(([key,value]) => [key,String(value)]))}`, {signal}),
  listDocumentRecipeChunks: (id: string, recipeId: string) =>
    request<DocumentChunkView[]>(
      `/api/documents/${encodeURIComponent(id)}/recipes/${encodeURIComponent(recipeId)}/chunks`,
    ),
  previewDocumentRecipeChunks: (
    id: string,
    recipeId: string,
    body: DocumentChunkPreviewRequest,
  ) =>
    request<DocumentChunkPreviewResponse>(
      `/api/documents/${encodeURIComponent(id)}/recipes/${encodeURIComponent(
        recipeId,
      )}/chunk-preview`,
      jsonBody(body),
    ),
  exportDocumentRecipeExtraction: (
    id: string,
    recipeId: string,
    format: DocumentExtractionExportFormat = "markdown",
  ) => {
    const search = new URLSearchParams({ format });
    return request<DocumentExtractionExport>(
      `/api/documents/${encodeURIComponent(id)}/recipes/${encodeURIComponent(
        recipeId,
      )}/extraction-export?${search.toString()}`,
    );
  },
  /**
   * 抽出エクスポートのダウンロード URL（`download=true` で `Content-Disposition: attachment` の
   * ファイルを返す。ファイル名は backend が文書名とレシピから決める。#561）。
   */
  documentRecipeExtractionExportUrl: (
    id: string,
    recipeId: string,
    format: DocumentExtractionExportFormat,
  ) => {
    const search = new URLSearchParams({ format, download: "true" });
    return appPath(
      `/api/documents/${encodeURIComponent(id)}/recipes/${encodeURIComponent(
        recipeId,
      )}/extraction-export?${search.toString()}`,
    );
  },
  listDocumentIngestionJobs: (id: string) =>
    request<IngestionJob[]>(
      `/api/documents/${encodeURIComponent(id)}/ingestion-jobs`,
    ),
  listDocumentIngestionSegments: (id: string) =>
    request<IngestionSegment[]>(
      `/api/documents/${encodeURIComponent(id)}/ingestion-segments`,
    ),
  // 削除は成功しても原本・artifact の後始末の失敗を warning_messages で返すため、併せて返す（#281）。
  deleteDocument: deleteDocumentWithConfirmation,
  listDocumentKnowledgeBases: (id: string) =>
    request<KnowledgeBaseRef[]>(
      `/api/documents/${encodeURIComponent(id)}/knowledge-bases`,
    ),
  /** 一覧と同じ条件の文書の ID（一括の操作の対象。#2674）。 */
  listDocumentIds: (
    params: {
      status?: FileStatus;
      queued_phase?: IngestionJobPhase;
      q?: string;
      knowledge_base_id?: string;
      language_pack_status?: LanguagePackDocumentStatus;
      current_release_id?: string;
      sort?: DocumentListSort;
      order?: "asc" | "desc";
      limit?: number;
    } = {},
  ) => {
    const search = new URLSearchParams();
    if (params.status) search.set("status", params.status);
    if (params.queued_phase) search.set("queued_phase", params.queued_phase);
    if (params.q) search.set("q", params.q);
    if (params.knowledge_base_id) search.set("knowledge_base_id", params.knowledge_base_id);
    if (params.limit != null) search.set("limit", String(params.limit));
    if (params.sort) search.set("sort", params.sort);
    if (params.order) search.set("order", params.order);
    if (params.language_pack_status) search.set("language_pack_status", params.language_pack_status);
    if (params.current_release_id) search.set("current_release_id", params.current_release_id);
    const qs = search.toString();
    return request<DocumentIdList>(`/api/documents/ids${qs ? `?${qs}` : ""}`);
  },
  /** 文書のファイル準備をまとめて受け付ける（#2674）。受付済みの job は応答の前に永続化される。 */
  bulkEnqueueDocumentIngestionJobs: (documentIds: string[]) =>
    request<BulkIngestionResult>(
      "/api/documents/ingestion-jobs/bulk",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ document_ids: documentIds }),
      },
      { timeoutMs: BULK_INGESTION_TIMEOUT_MS },
    ),
  /** 選んだ文書の分類をまとめて変える（#7271）。1 文書ずつの成否が返る。 */
  changeDocumentClassifications: (documentIds: string[], categories: Partial<Record<string, string>>) =>
    request<BulkClassificationResult>(
      "/api/documents/classifications/bulk",
      { ...jsonBody({ document_ids: documentIds, ...categories }), method: "POST" },
      { timeoutMs: BULK_INGESTION_TIMEOUT_MS },
    ),
  getDocumentDeleteImpact: (ids: string[]) => {
    const search = new URLSearchParams();
    for (const id of ids) search.append("document_id", id);
    return request<DocumentDeleteImpact[]>(`/api/documents/delete-impact?${search.toString()}`);
  },
  getDocumentSections: (id: string, recipeId?: string | null) =>
    request<DocumentSectionsData>(
      `/api/documents/${encodeURIComponent(id)}/sections${
        recipeId ? `?recipe_id=${encodeURIComponent(recipeId)}` : ""
      }`,
    ),
  saveDocumentSections: (id: string, body: DocumentSectionsSaveRequest) =>
    request<DocumentSectionsData>(`/api/documents/${encodeURIComponent(id)}/sections`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  resetDocumentSections: (id: string, recipeId?: string | null) =>
    request<DocumentSectionsData>(
      `/api/documents/${encodeURIComponent(id)}/sections${
        recipeId ? `?recipe_id=${encodeURIComponent(recipeId)}` : ""
      }`,
      { method: "DELETE" },
    ),
  listDocumentSectionRevisions: (id: string, recipeId?: string | null) =>
    request<DocumentSectionRevisionHistory>(
      `/api/documents/${encodeURIComponent(id)}/sections/revisions${
        recipeId ? `?recipe_id=${encodeURIComponent(recipeId)}` : ""
      }`,
    ),
  diffDocumentSectionRevision: (
    id: string,
    revisionNo: number,
    options: { against: number | null; offset: number; limit: number },
  ) => {
    const params = new URLSearchParams({
      offset: String(options.offset),
      limit: String(options.limit),
    });
    if (options.against != null) params.set("against", String(options.against));
    return request<DocumentSectionRevisionDiff>(
      `/api/documents/${encodeURIComponent(id)}/sections/revisions/${revisionNo}/diff?${params.toString()}`,
    );
  },
  restoreDocumentSectionRevision: (
    id: string,
    revisionNo: number,
    body: { expected_revision: number | null; recipe_id: string | null },
  ) =>
    request<DocumentSectionsData>(
      `/api/documents/${encodeURIComponent(id)}/sections/revisions/${revisionNo}/restore`,
      jsonBody(body),
    ),

  getSectionRulesSettings: () => request<SectionRulesSettingsData>("/api/settings/section-rules"),
  saveSectionRulesSettings: (body: { mode: SectionRulesMode; rules: SectionRule[] }) =>
    request<SectionRulesSettingsData>("/api/settings/section-rules", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  createDocumentCategory: (body: { parent_id: string | null; name: string }) =>
    request<DocumentCategory[]>("/api/document-categories", { ...jsonBody(body), method: "POST" }),
  renameDocumentCategory: (id: string, name: string) =>
    request<{ updated_document_count: number }>(`/api/document-categories/${encodeURIComponent(id)}`, {
      ...jsonBody({ name }),
      method: "PATCH",
    }),
  moveDocumentCategory: (id: string, direction: "up" | "down") =>
    request<DocumentCategory[]>(`/api/document-categories/${encodeURIComponent(id)}/move`, {
      ...jsonBody({ direction }),
      method: "POST",
    }),
  deleteDocumentCategory: (id: string) =>
    request<DocumentCategory[]>(`/api/document-categories/${encodeURIComponent(id)}`, { method: "DELETE" }),
  saveDocumentClassification: (id: string, body: DocumentClassification) =>
    request<DocumentDetail>(`/api/documents/${encodeURIComponent(id)}/classification`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  saveDocumentSupersededBy: (id: string, body: DocumentSupersededByRequest) =>
    request<DocumentDetail>(`/api/documents/${encodeURIComponent(id)}/superseded-by`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  replaceDocumentKnowledgeBases: (
    id: string,
    body: DocumentKnowledgeBaseReplaceRequest,
  ) =>
    request<KnowledgeBaseRef[]>(
      `/api/documents/${encodeURIComponent(id)}/knowledge-bases`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    ),
  uploadDocument: (
    file: File,
    knowledgeBaseIds: string[] = [],
    onUploadProgress?: (progress: UploadTransferProgress) => void,
    classification?: DocumentClassification | null,
  ) => {
    const form = new FormData();
    form.append("file", file);
    appendUploadFields(form, knowledgeBaseIds, classification);
    return requestUpload<UploadResult>("/api/documents/upload", form, onUploadProgress);
  },
  batchUploadDocuments: (
    files: File[],
    knowledgeBaseIds: string[] = [],
    onUploadProgress?: (progress: UploadTransferProgress) => void,
    classification?: DocumentClassification | null,
  ) => {
    const form = new FormData();
    for (const file of files) {
      form.append("files", file);
    }
    appendUploadFields(form, knowledgeBaseIds, classification);
    return requestUpload<BatchUploadResult>(
      "/api/documents/batch-upload",
      form,
      onUploadProgress,
    );
  },
  enqueueDocumentIngestionJob: (
    id: string,
    force = false,
    phase: IngestionJobPhase = "PREPROCESS",
  ) =>
    request<IngestionJob>(
      `/api/documents/${encodeURIComponent(id)}/ingestion-jobs?${ingestionJobSearch(force, phase)}`,
      { method: "POST" },
    ),
  enqueueDocumentRecipeJob: (
    id: string,
    recipeId: string,
    phase: IngestionJobPhase = "PREPROCESS",
    expectedLanguagePackReleaseId?: string,
    expectedConfigRevision?: number,
  ) =>
    request<IngestionJob>(
      `/api/documents/${encodeURIComponent(id)}/recipes/${encodeURIComponent(
        recipeId,
      )}/ingestion-jobs?phase=${encodeURIComponent(phase)}${expectedLanguagePackReleaseId ? `&expected_language_pack_release_id=${encodeURIComponent(expectedLanguagePackReleaseId)}` : ""}${expectedConfigRevision != null ? `&expected_config_revision=${expectedConfigRevision}` : ""}`,
      { method: "POST" },
    ),
  retryFailedDocumentIngestionSegments: (
    id: string,
    recipeId?: string | null,
  ) =>
    request<IngestionJob>(
      `/api/documents/${encodeURIComponent(id)}/ingestion-segments/retry${
        recipeId ? `?recipe_id=${encodeURIComponent(recipeId)}` : ""
      }`,
      { method: "POST" },
    ),
  approveDocumentRecipe: (
    id: string,
    recipeId: string,
    payload?: DocumentReviewEditsRequest,
  ) =>
    request<IngestionJob>(
      `/api/documents/${encodeURIComponent(id)}/recipes/${encodeURIComponent(
        recipeId,
      )}/approve`,
      payload ? jsonBody(payload) : { method: "POST" },
    ),
  saveDocumentRecipeReviewEdits: (
    id: string,
    recipeId: string,
    payload: DocumentReviewEditsRequest,
  ) =>
    request<DocumentRecipeView>(
      `/api/documents/${encodeURIComponent(id)}/recipes/${encodeURIComponent(
        recipeId,
      )}/review-edits`,
      { ...jsonBody(payload), method: "PATCH" },
    ),
  listDocumentRecipeExtractionRevisions: (id: string, recipeId: string) =>
    request<ExtractionRevisionHistory>(
      `/api/documents/${encodeURIComponent(id)}/recipes/${encodeURIComponent(
        recipeId,
      )}/extraction-revisions`,
    ),
  diffDocumentRecipeExtractionRevision: (
    id: string,
    recipeId: string,
    revisionNo: number,
    options: { against: number | null; offset: number; limit: number },
  ) => {
    const params = new URLSearchParams({
      offset: String(options.offset),
      limit: String(options.limit),
    });
    if (options.against != null) params.set("against", String(options.against));
    return request<ExtractionRevisionDiff>(
      `/api/documents/${encodeURIComponent(id)}/recipes/${encodeURIComponent(
        recipeId,
      )}/extraction-revisions/${revisionNo}/diff?${params.toString()}`,
    );
  },
  restoreDocumentRecipeExtractionRevision: (
    id: string,
    recipeId: string,
    revisionNo: number,
    expectedExtractionRecipeId: string,
  ) =>
    request<DocumentRecipeView>(
      `/api/documents/${encodeURIComponent(id)}/recipes/${encodeURIComponent(
        recipeId,
      )}/extraction-revisions/${revisionNo}/restore`,
      jsonBody({ expected_extraction_recipe_id: expectedExtractionRecipeId }),
    ),
  listDocumentRecipeVersions: (id: string, recipeId: string) =>
    request<RecipeVersionHistory>(
      `/api/documents/${encodeURIComponent(id)}/recipes/${encodeURIComponent(recipeId)}/versions`,
    ),
  activateDocumentRecipeVersion: (
    id: string,
    recipeId: string,
    chunkSetId: string,
    expectedActiveChunkSetId: string,
  ) =>
    request<DocumentRecipeView>(
      `/api/documents/${encodeURIComponent(id)}/recipes/${encodeURIComponent(
        recipeId,
      )}/versions/${encodeURIComponent(chunkSetId)}/activate`,
      jsonBody({ expected_active_chunk_set_id: expectedActiveChunkSetId }),
    ),
  discardDocumentRecipeVersion: (id: string, recipeId: string, chunkSetId: string) =>
    request<DocumentRecipeView>(
      `/api/documents/${encodeURIComponent(id)}/recipes/${encodeURIComponent(
        recipeId,
      )}/versions/${encodeURIComponent(chunkSetId)}`,
      { method: "DELETE" },
    ),
  getDocumentChunkSetDiff: (id: string, recipeId: string, baseId: string, targetId: string) =>
    request<ChunkSetDiff>(
      `/api/documents/${encodeURIComponent(id)}/recipes/${encodeURIComponent(
        recipeId,
      )}/chunk-set-diff?${new URLSearchParams({
        base_chunk_set_id: baseId,
        target_chunk_set_id: targetId,
      })}`,
    ),
  getIngestionJob: (id: string) =>
    request<IngestionJob>(
      `/api/documents/ingestion-jobs/${encodeURIComponent(id)}`,
    ),

  // ナレッジベース
  listKnowledgeBases: (
    params: {
      status?: KnowledgeBaseStatus;
      q?: string;
      /** 並べ替える列と向き（既定の並びのときは送らない。#7461）。 */
      sort?: string;
      order?: "asc" | "desc";
      limit?: number;
      offset?: number;
      /** 指定した ID の KB だけを返す（選択済みの名前・状態の解決用。#302）。 */
      ids?: string[];
    } = {},
  ) => {
    const search = new URLSearchParams();
    if (params.status) search.set("status", params.status);
    if (params.q) search.set("q", params.q);
    for (const id of params.ids ?? []) search.append("ids", id);
    if (params.sort) search.set("sort", params.sort);
    if (params.order) search.set("order", params.order);
    if (params.limit != null) search.set("limit", String(params.limit));
    if (params.offset != null) search.set("offset", String(params.offset));
    const qs = search.toString();
    return request<Page<KnowledgeBaseSummary>>(
      `/api/knowledge-bases${qs ? `?${qs}` : ""}`,
    );
  },
  countKnowledgeBases: () => request<number>("/api/knowledge-bases/count"),
  getKnowledgeBase: (id: string) =>
    request<KnowledgeBaseDetail>(
      `/api/knowledge-bases/${encodeURIComponent(id)}`,
    ),
  // 文書ごとの状態は offset / limit の 1 ページ分。構築の開始の応答も同じページで返る。
  getKnowledgeBaseWiki: (id: string, offset = 0, limit: number = DEFAULT_PAGE_SIZE) => request<KnowledgeBaseWikiData>(`/api/knowledge-bases/${encodeURIComponent(id)}/wiki?offset=${offset}&limit=${limit}`),
  buildKnowledgeBaseWiki: (id: string, offset = 0, limit: number = DEFAULT_PAGE_SIZE) => request<KnowledgeBaseWikiData>(`/api/knowledge-bases/${encodeURIComponent(id)}/wiki/build?offset=${offset}&limit=${limit}`, { method: "POST" }),
  getWikiGraphOverview: (id: string, offset = 0) =>
    request<WikiGraphOverview>(`/api/knowledge-bases/${encodeURIComponent(id)}/wiki/graph?offset=${offset}&limit=25`),
  getWikiGraphDocumentCount: (id: string) =>
    request<{ total: number }>(`/api/knowledge-bases/${encodeURIComponent(id)}/wiki/graph/document-count`),
  getWikiGraphTree: (id: string, documentId: string, parent: string | null, offset: number, limit: number) =>
    request<WikiGraphTreePage>(`/api/knowledge-bases/${encodeURIComponent(id)}/wiki/graph/documents/${encodeURIComponent(documentId)}/tree?${new URLSearchParams({ offset: String(offset), limit: String(limit), ...(parent ? { parent } : {}) })}`),
  locateWikiGraphNode: (id: string, documentId: string, node: string) =>
    request<WikiGraphLocation>(`/api/knowledge-bases/${encodeURIComponent(id)}/wiki/graph/documents/${encodeURIComponent(documentId)}/locate?node=${encodeURIComponent(node)}`),
  searchWikiGraph: (id: string, q: string, offset: number) =>
    request<WikiGraphSearchPage>(`/api/knowledge-bases/${encodeURIComponent(id)}/wiki/graph/search?q=${encodeURIComponent(q)}&offset=${offset}`),
  getWikiGraphRelations: (id: string, unitId: string, offset: number) =>
    request<{ items: WikiGraphRelationItem[]; has_more: boolean }>(`/api/knowledge-bases/${encodeURIComponent(id)}/wiki/graph/units/${encodeURIComponent(unitId)}/relations?offset=${offset}&limit=25`),
  getWikiGraphUnit: (id: string, unitId: string) =>
    request<WikiGraphUnitDetail>(`/api/knowledge-bases/${encodeURIComponent(id)}/wiki/graph/units/${encodeURIComponent(unitId)}`),
  // KB ごとの項目抽出の定義（#548）。fields: null で全体の既定に戻す。
  getKnowledgeBaseExtractionFields: (id: string) =>
    request<KnowledgeBaseExtractionFieldsData>(
      `/api/knowledge-bases/${encodeURIComponent(id)}/extraction-fields`,
    ),
  updateKnowledgeBaseExtractionFields: (
    id: string,
    body: { fields: ExtractionFieldDefinition[] | null },
  ) =>
    request<KnowledgeBaseExtractionFieldsData>(
      `/api/knowledge-bases/${encodeURIComponent(id)}/extraction-fields`,
      { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
    ),
  createKnowledgeBase: (body: KnowledgeBaseCreateRequest) =>
    request<KnowledgeBaseDetail>("/api/knowledge-bases", jsonBody(body)),
  updateKnowledgeBase: (id: string, body: KnowledgeBaseUpdateRequest) =>
    request<KnowledgeBaseDetail>(
      `/api/knowledge-bases/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    ),
  archiveKnowledgeBase: (id: string) =>
    request<KnowledgeBaseDetail>(
      `/api/knowledge-bases/${encodeURIComponent(id)}/archive`,
      {
        method: "POST",
      },
    ),
  assignDocumentsToKnowledgeBase: (
    id: string,
    body: KnowledgeBaseDocumentAssignmentRequest,
  ) =>
    request<KnowledgeBaseDetail>(
      `/api/knowledge-bases/${encodeURIComponent(id)}/documents`,
      jsonBody(body),
    ),
  removeDocumentFromKnowledgeBase: (
    knowledgeBaseId: string,
    documentId: string,
  ) =>
    request<KnowledgeBaseDetail>(
      `/api/knowledge-bases/${encodeURIComponent(knowledgeBaseId)}/documents/${encodeURIComponent(
        documentId,
      )}`,
      { method: "DELETE" },
    ),
  getSearchAnswerProfile: (id: string) =>
    request<SearchAnswerProfileDetail>(
      `/api/search-answer-profiles/${encodeURIComponent(id)}`,
    ),
  /** 継承するシステム設定の窓口（プロファイルの画面の権限で読む。#2683）。 */
  getInheritedAnswerContact: () =>
    request<InheritedAnswerContactData>("/api/search-answer-profiles/inherited-contact"),
  createSearchAnswerProfile: (body: SearchAnswerProfileCreateRequest) =>
    request<SearchAnswerProfileDetail>("/api/search-answer-profiles", jsonBody(body)),
  updateSearchAnswerProfile: (id: string, body: SearchAnswerProfileUpdateRequest) =>
    request<SearchAnswerProfileDetail>(
      `/api/search-answer-profiles/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    ),
  archiveSearchAnswerProfile: (id: string) =>
    request<SearchAnswerProfileDetail>(
      `/api/search-answer-profiles/${encodeURIComponent(id)}/archive`,
      {
        method: "POST",
      },
    ),
  getApprovedFaq: (id: string) =>
    request<ApprovedFaqListData>(
      `/api/search-answer-profiles/${encodeURIComponent(id)}/approved-faq`,
    ),
  addApprovedFaq: (
    id: string,
    body: {
      question: string;
      answer: string;
    },
  ) =>
    request<ApprovedFaqMutationData>(
      `/api/search-answer-profiles/${encodeURIComponent(id)}/approved-faq`,
      jsonBody(body),
    ),
  deleteApprovedFaq: (id: string, ids: string[]) =>
    request<ApprovedFaqMutationData>(
      `/api/search-answer-profiles/${encodeURIComponent(id)}/approved-faq/delete`,
      jsonBody({ ids }),
    ),
  previewApprovedFaqImport: (id: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<ApprovedFaqImportPreviewData>(
      `/api/search-answer-profiles/${encodeURIComponent(id)}/approved-faq/import/preview`,
      { method: "POST", body: form },
    );
  },
  importApprovedFaq: (id: string, file: File, mode: ApprovedFaqImportMode) => {
    const form = new FormData();
    form.append("file", file);
    form.append("mode", mode);
    return request<ApprovedFaqMutationData>(
      `/api/search-answer-profiles/${encodeURIComponent(id)}/approved-faq/import`,
      { method: "POST", body: form },
    );
  },
  /** 登録済みQ&Aの Excel 取込のテンプレート（QUESTION・ANSWER の 2 列だけ。#5107）。 */
  downloadApprovedFaqTemplate: (id: string) =>
    requestFile(
      `/api/search-answer-profiles/${encodeURIComponent(id)}/approved-faq/import/template`,
      "approved_faq_template.xlsx",
    ),
  /** プロファイルごとの Q&A の設定（回答の前に提示するか）を保存する（#684）。 */
  setApprovedFaqSettings: (id: string, settings: ApprovedFaqSettingsUpdate) =>
    request<ApprovedFaqListData>(
      `/api/search-answer-profiles/${encodeURIComponent(id)}/approved-faq/settings`,
      { ...jsonBody(settings), method: "PUT" },
    ),
  // 実行の詳細（RAG 検索・Wiki 検索・Graph 検索。#1890）。見え方は backend が決める（system_admin は全員、
  // それ以外は自分が実行した実行だけ。#1889）。
  getRun: (runId: string) =>
    request<RunDetail>(`/api/history/runs/${encodeURIComponent(runId)}`),
  /** 実行の処理の経過（実行の詳細と同じ見え方。共通の span の表の snapshot。#3226）。 */
  getRunTrace: (runId: string, signal?: AbortSignal) =>
    request<TraceSnapshotData>(`/api/history/runs/${encodeURIComponent(runId)}/trace`, { signal }),
  getRuntimeKnowledge: (id: string) =>
    request<RuntimeKnowledgeData>(
      `/api/search-answer-profiles/${encodeURIComponent(id)}/runtime-knowledge`,
    ),
  editRuntimeKnowledge: (id: string, body: RuntimeKnowledgeEditRequest) =>
    request<RuntimeKnowledgeData>(
      `/api/search-answer-profiles/${encodeURIComponent(id)}/runtime-knowledge/edit`,
      jsonBody(body),
    ),
  // 業務ガイド（#1237）。下書きの保存は base_revision で照合し、違えば 409。
  listSupportGuides: (id: string) => request<SupportGuideSummary[]>(supportGuidesPath(id)),
  getSupportGuide: (id: string, guideId: string) =>
    request<SupportGuideDetail>(`${supportGuidesPath(id)}/${encodeURIComponent(guideId)}`),
  createSupportGuide: (id: string, draft: SupportGuideContent) =>
    request<SupportGuideDetail>(supportGuidesPath(id), jsonBody({ draft })),
  saveSupportGuideDraft: (
    id: string,
    guideId: string,
    draft: SupportGuideContent,
    baseRevision: number,
  ) =>
    request<SupportGuideDetail>(`${supportGuidesPath(id)}/${encodeURIComponent(guideId)}`, {
      ...jsonBody({ draft, base_revision: baseRevision }),
      method: "PUT",
    }),
  publishSupportGuide: (id: string, guideId: string, baseRevision: number) =>
    request<SupportGuideDetail>(
      `${supportGuidesPath(id)}/${encodeURIComponent(guideId)}/publish`,
      jsonBody({ base_revision: baseRevision }),
    ),
  getSupportGuideRevision: (id: string, guideId: string, revision: number) =>
    request<SupportGuideRevision>(
      `${supportGuidesPath(id)}/${encodeURIComponent(guideId)}/revisions/${revision}`,
    ),
  // 下書きを戻す版の内容で置き換えるので、読み込んだ下書きの版を照合する（違えば 409。#1278）。
  rollbackSupportGuide: (id: string, guideId: string, revision: number, baseRevision: number) =>
    request<SupportGuideDetail>(
      `${supportGuidesPath(id)}/${encodeURIComponent(guideId)}/rollback`,
      jsonBody({ revision, base_revision: baseRevision }),
    ),
  deleteSupportGuide: (id: string, guideId: string) =>
    request<null>(`${supportGuidesPath(id)}/${encodeURIComponent(guideId)}`, { method: "DELETE" }),
  /** 保存した下書きで試しに答える（#1288）。回答を作るので回答生成の timeout を使う。 */
  trySupportGuideDraft: (
    id: string,
    guideId: string,
    body: { query: string; draft_revision: number },
  ) =>
    request<SupportGuideDraftTryData>(
      `${supportGuidesPath(id)}/${encodeURIComponent(guideId)}/try`,
      jsonBody(body),
      { timeoutMs: ANSWER_GENERATION_TIMEOUT_MS },
    ),
  listEvaluationModels: () => request<CompareModel[]>("/api/evaluation/models"),
  listProfileAnswerModels: () => request<CompareModel[]>("/api/search-answer-profiles/answer-models"),

  // 検索
  // 検索・回答プロファイル / KB の範囲外の 403（RAG_SCOPE_FORBIDDEN）は理由をその場で見せる（#214 / #224）。
  search: (body: SearchRequestBody) =>
    request<SearchResponse>("/api/search", jsonBody(body), {
      timeoutMs: ANSWER_GENERATION_TIMEOUT_MS,
    }),
  listFeedback: (params: FeedbackListParams = {}) => {
    const search = new URLSearchParams();
    if (params.search_answer_profile_id)
      search.set("search_answer_profile_id", params.search_answer_profile_id);
    if (params.target_type) search.set("target_type", params.target_type);
    if (params.rating) search.set("rating", params.rating);
    if (params.reason) search.set("reason", params.reason);
    if (params.period_days != null)
      search.set("period_days", String(params.period_days));
    if (params.q) search.set("q", params.q);
    if (params.sort) search.set("sort", params.sort);
    if (params.order) search.set("order", params.order);
    if (params.limit != null) search.set("limit", String(params.limit));
    if (params.offset != null) search.set("offset", String(params.offset));
    const qs = search.toString();
    return request<FeedbackDashboard>(`/api/feedback${qs ? `?${qs}` : ""}`);
  },
  getFeedbackDetail: (id: string) =>
    request<FeedbackDetail>(`/api/feedback/${encodeURIComponent(id)}`),
  getAnswerPrompts: () => request<AnswerPromptsData>("/api/settings/answer-prompts"),
  saveAnswerPrompt: (key: AnswerPromptKey, content: string) =>
    request<AnswerPromptsData>(`/api/settings/answer-prompts/${key}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
    }),
  resetAnswerPrompt: (key: AnswerPromptKey) =>
    request<AnswerPromptsData>(`/api/settings/answer-prompts/${key}`, { method: "DELETE" }),
  promoteFeedbackToApprovedFaq: (id: string) =>
    request<FeedbackApprovedFaqPromotion>(
      `/api/feedback/${encodeURIComponent(id)}/approved-faq`,
      { method: "POST" },
    ),
  // 回答のフィードバックから作る品質評価のケース（評価リクエストの Excel の 1 行。#2065）。
  downloadFeedbackEvaluationCase: (id: string) =>
    requestFile(`/api/feedback/${encodeURIComponent(id)}/evaluation-case`, "evaluation_case.xlsx"),

  // 評価
  // 品質評価は job で実行する（#390）。
  submitRunEvaluationJob: (body: EvaluationRunRequestBody) =>
    request<EvaluationJob>("/api/evaluation/jobs/run", jsonBody(body)),
  // 評価リクエストの Excel（#2065）。テンプレートのダウンロードと、アップロードした Excel の検証。
  // テンプレートは選んだプロファイルが参照する文書の一覧（ファイル名・文書 ID）を「文書一覧」に入れる（#2086）。
  downloadEvaluationTemplate: (searchAnswerProfileId: string | null = null) => {
    const query = new URLSearchParams();
    if (searchAnswerProfileId) query.set("search_answer_profile_id", searchAnswerProfileId);
    const suffix = query.size > 0 ? `?${query.toString()}` : "";
    return requestFile(`/api/evaluation/cases/template${suffix}`, "evaluation_request_template.xlsx");
  },
  importEvaluationCases: (file: File, searchAnswerProfileId: string) => {
    const body = new FormData();
    body.append("file", file);
    body.append("search_answer_profile_id", searchAnswerProfileId);
    return request<EvaluationImportResult>("/api/evaluation/cases/import", { method: "POST", body });
  },
  downloadEvaluationResults: (jobId: string, body: {
    rows: EvaluationImportRow[]; cases: EvaluationCase[];
    profile_name: string | null;
  }) => requestFile(`/api/evaluation/jobs/${encodeURIComponent(jobId)}/results.xlsx`, "evaluation_results.xlsx", jsonBody(body)),
  /** 見られる過去の品質評価（新しい順。offset 型。#4811）。 */
  listEvaluationJobs: (offset: number, limit: number, sort: { sort?: string; order?: "asc" | "desc" } = {}) =>
    request<Page<EvaluationJobSummary>>(
      `/api/evaluation/jobs?${new URLSearchParams({ offset: String(offset), limit: String(limit), ...sort })}`
    ),
  getEvaluationJob: (jobId: string) =>
    request<EvaluationJob>(`/api/evaluation/jobs/${encodeURIComponent(jobId)}`),
  deleteEvaluationJob: (jobId: string) =>
    request<EvaluationJobDeletion>(`/api/evaluation/jobs/${encodeURIComponent(jobId)}`, { method: "DELETE" }),
  cancelEvaluationJob: (jobId: string) =>
    request<EvaluationJob>(`/api/evaluation/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: "POST",
    }),

  // 設定: モデル
  getModelSettings: (options: SettingsRequestOptions = {}) =>
    request<ModelSettingsData>("/api/settings/model", { signal: options.signal }),
  updateModelSettings: (body: ModelSettingsPayload) =>
    request<ModelSettingsData>("/api/settings/model", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  testModelSettings: (body: ModelSettingsTestRequest) =>
    request<ModelSettingsTestResult>(
      "/api/settings/model/test",
      jsonBody(body),
    ),
  listModelUsages: (modelId: string, options: SettingsRequestOptions = {}) =>
    request<ModelUsagesData>(
      `/api/settings/model/usages?model_id=${encodeURIComponent(modelId)}`,
      { signal: options.signal },
    ),
  switchModelUsages: (body: ModelUsageSwitchPayload) =>
    request<{ results: ModelUsageSwitchResult[] }>(
      "/api/settings/model/usages/switch",
      jsonBody(body),
    ),

  // 設定: データベース
  getDatabaseSettings: (options: SettingsRequestOptions = {}) =>
    request<DatabaseSettingsData>("/api/settings/database", { signal: options.signal }),
  updateDatabaseSettings: (body: DatabaseSettingsUpdate) =>
    request<DatabaseSettingsData>("/api/settings/database", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  uploadDatabaseWallet: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<DatabaseSettingsData>("/api/settings/database/wallet", {
      method: "POST",
      body: form,
    });
  },
  downloadDatabaseWallet: (options?: { force?: boolean }) =>
    request<DatabaseWalletDownloadData>(
      `/api/settings/database/wallet/download${options?.force ? "?force=true" : ""}`,
      {
        method: "POST",
      },
    ),
  testDatabaseSettings: (body: DatabaseSettingsUpdate) =>
    request<DatabaseConnectionTestResult>(
      "/api/settings/database/test",
      jsonBody(body),
    ),
  getSystemTablesStatus: () =>
    request<SystemTablesStatusData>("/api/settings/database/system-tables"),
  // 後台の操作を始める（202 と開始した時点の状態。#5278）。この要求だけ時間の上限を 60 秒にする。
  initializeSystemTables: (body: SystemTablesInitializeRequest) =>
    request<SystemTablesStatusData>(
      "/api/settings/database/system-tables/initialize",
      jsonBody(body),
      { timeoutMs: SYSTEM_TABLES_INITIALIZE_TIMEOUT_MS },
    ),
  deleteSystemTableOrphanedRows: (body: SystemTablesDeleteOrphansRequest) =>
    request<SystemTablesOrphanDeletionData>(
      "/api/settings/database/system-tables/orphaned-rows/delete",
      jsonBody(body),
    ),

  // 設定: Autonomous Database 管理
  getAdbInfo: (options: SettingsRequestOptions = {}) =>
    request<AdbInfoData>("/api/settings/database/adb", { signal: options.signal }),
  updateAdbSettings: (body: AdbSettingsUpdate) =>
    request<AdbInfoData>("/api/settings/database/adb/settings", jsonBody(body)),
  startAdb: () =>
    request<AdbInfoData>("/api/settings/database/adb/start", {
      method: "POST",
    }),
  stopAdb: () =>
    request<AdbInfoData>("/api/settings/database/adb/stop", { method: "POST" }),
  // 設定: Oracle AI Data Platform の連携の情報（読み取り専用。#5931）
  getAidpIntegration: (options: SettingsRequestOptions = {}) =>
    request<AidpIntegrationData>("/api/settings/database/aidp", { signal: options.signal }),

  // 設定: 軌跡の記録
  getTraceRecordingSettings: (options: SettingsRequestOptions = {}) =>
    request<TraceRecordingSettingsData>("/api/settings/trace-recording", { signal: options.signal }),
  updateTraceRecordingSettings: (body: { enabled: boolean }) =>
    request<TraceRecordingSettingsData>("/api/settings/trace-recording", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  // 設定: Graph Credential（DB の中の OCI 資格証明。#7005）
  getGraphCredential: (options: SettingsRequestOptions = {}) =>
    request<OracleCredentialData>("/api/settings/graph-credential", { signal: options.signal }),
  createGraphCredential: (body: OracleCredentialCreateRequest) =>
    request<OracleCredentialData>("/api/settings/graph-credential", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  checkGraphCredential: () =>
    request<GraphCredentialCheckData>("/api/settings/graph-credential/check", { method: "POST" }),

  // 設定: 回答の注意書き（3 製品で共通の文。#2405）
  getAnswerNoticeSettings: (options: SettingsRequestOptions = {}) =>
    request<AnswerNoticeSettingsData>("/api/settings/answer-notice", { signal: options.signal }),
  updateAnswerNoticeSettings: (body: AnswerNoticeSettingsUpdate) =>
    request<AnswerNoticeSettingsData>("/api/settings/answer-notice", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  // 設定: アップロード保存先
  getUploadStorageSettings: (options: SettingsRequestOptions = {}) =>
    request<UploadStorageSettingsData>("/api/settings/upload-storage", {
      signal: options.signal,
    }),
  updateUploadStorageSettings: (body: UploadStorageSettingsUpdate) =>
    request<UploadStorageSettingsData>("/api/settings/upload-storage", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  // 入力中の値で OCI Object Storage の bucket と権限を確かめる（保存しない。#2101）。
  testUploadStorageSettings: (body: UploadStorageSettingsUpdate) =>
    request<UploadStorageCheckResult>("/api/settings/upload-storage/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  getParserAdapterSettings: () =>
    request<ParserAdapterSettingsData>("/api/settings/parser-adapters"),
  getExternalParserStatus: (backend: ExternalParserBackendName) =>
    request<ExternalParserConnectionStatusData>(
      `/api/settings/parser-adapters/${encodeURIComponent(backend)}/status`,
    ),
  updateParserAdapterSettings: (body: ParserAdapterSettingsUpdate) =>
    request<ParserAdapterSettingsData>("/api/settings/parser-adapters", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  // サービス管理: 前処理 / Parser マイクロサービスの稼働可視化・起動/停止
  getServiceCatalog: () => request<ServiceCatalogData>("/api/services/catalog"),
  getServiceStatus: (serviceId: string) =>
    request<ServiceStatusData>(
      `/api/services/${encodeURIComponent(serviceId)}/status`,
    ),
  getServiceLogs: (serviceId: string, lines = 200) =>
    request<ServiceLogsData>(
      `/api/services/${encodeURIComponent(serviceId)}/logs?lines=${encodeURIComponent(String(lines))}`,
    ),
  controlService: (serviceId: string, action: ServiceAction) =>
    request<ServiceControlResultData>(
      `/api/services/${encodeURIComponent(serviceId)}/${action}`,
      { method: "POST" },
    ),

  // 設定: Chunking アダプター
  getFileTypeDefaultsSettings: () =>
    request<FileTypeDefaultsSettingsData>("/api/settings/file-type-defaults"),
  updateFileTypeDefaultsSettings: (body: FileTypeDefaultsUpdate) =>
    request<FileTypeDefaultsSettingsData>("/api/settings/file-type-defaults", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  getPreprocessSettings: () =>
    request<PreprocessSettingsData>("/api/settings/preprocess"),
  updatePreprocessSettings: (body: PreprocessSettingsUpdate) =>
    request<PreprocessSettingsData>("/api/settings/preprocess", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  getLanguagePack: () => request<LanguagePackData>("/api/settings/language-pack"),
  getLanguagePackDraft: () => request<LanguagePackReleaseState>("/api/settings/language-pack/draft"),
  compareLanguagePackDraft: (expected_revision: number, expected_current_id: string) =>
    request<LanguagePackReleaseComparison>(`/api/settings/language-pack/draft/comparison?${new URLSearchParams({ expected_revision: String(expected_revision), expected_current_id })}`),
  updateLanguagePackDraft: (expected_revision: number, overrides: LanguagePackSections) =>
    request<LanguagePackReleaseState>("/api/settings/language-pack/draft", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expected_revision, overrides }) }),
  getLanguagePackReleases: (offset: number, limit: number) =>
    request<LanguagePackReleaseList>(`/api/settings/language-pack/releases?offset=${offset}&limit=${limit}`),
  getLanguagePackRelease: (id: string) =>
    request<LanguagePackRelease>(`/api/settings/language-pack/releases/${encodeURIComponent(id)}`),
  compareLanguagePackReleases: (before_id: string, after_id: string) =>
    request<LanguagePackReleaseComparison>(`/api/settings/language-pack/releases/compare?${new URLSearchParams({ before_id, after_id })}`),
  publishLanguagePack: (body: LanguagePackPublishRequest) =>
    request<LanguagePackReleaseState>("/api/settings/language-pack/publish", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  restoreLanguagePackRelease: (id: string, body: LanguagePackPublishRequest) =>
    request<LanguagePackReleaseState>(`/api/settings/language-pack/releases/${encodeURIComponent(id)}/restore`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  previewLanguagePack: (text: string, overrides: LanguagePackSections) =>
    request<LanguagePackPreviewData>("/api/settings/language-pack/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, overrides }),
    }),
  getChunkingSettings: () =>
    request<ChunkingSettingsData>("/api/settings/chunking"),
  updateChunkingSettings: (body: ChunkingSettingsUpdate) =>
    request<ChunkingSettingsData>("/api/settings/chunking", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  // 設定: 回答の検索と生成・回答の記録
  getAnsweringSettings: () => request<AnsweringSettingsData>("/api/settings/answering"),
  updateAnsweringSettings: (body: AnsweringSettingsUpdate) =>
    request<AnsweringSettingsData>("/api/settings/answering", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  getAnswerRecordSettings: () =>
    request<AnswerRecordSettingsData>("/api/settings/answer-records"),
  updateAnswerRecordSettings: (body: { retention_days: number }) =>
    request<AnswerRecordSettingsData>("/api/settings/answer-records", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  // 設定: Guardrail アダプター
  getExtractionFieldsSettings: () =>
    request<ExtractionFieldsSettingsData>("/api/settings/extraction-fields"),
  updateExtractionFieldsSettings: (body: { fields: ExtractionFieldDefinition[] }) =>
    request<ExtractionFieldsSettingsData>("/api/settings/extraction-fields", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  // 保存した全体の既定を消し、標準の項目に戻す（#556）。
  resetExtractionFieldsSettings: () =>
    request<ExtractionFieldsSettingsData>("/api/settings/extraction-fields", { method: "DELETE" }),
  getPipelineSettings: () => request<PipelineSettingsData>("/api/settings/pipeline"),
  updatePipelineSettings: (body: PipelineSettingsUpdate) =>
    request<PipelineSettingsData>("/api/settings/pipeline", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  getGuardrailSettings: (options: SettingsRequestOptions = {}) =>
    request<GuardrailSettingsData>("/api/settings/guardrail", { signal: options.signal }),
  updateGuardrailSettings: (body: GuardrailSettingsUpdate) =>
    request<GuardrailSettingsData>("/api/settings/guardrail", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  // 設定: Vector Index アダプター
  getVectorIndexSettings: () =>
    request<VectorIndexSettingsData>("/api/settings/vector-index"),
  updateVectorIndexSettings: (body: VectorIndexSettingsUpdate) =>
    request<VectorIndexSettingsData>("/api/settings/vector-index", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  // 設定: Evaluation アダプター
  getEvaluationSettings: () =>
    request<EvaluationSettingsData>("/api/settings/evaluation-suite"),
  updateEvaluationSettings: (body: EvaluationSettingsUpdate) =>
    request<EvaluationSettingsData>("/api/settings/evaluation-suite", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  // 設定: 実体・別名索引の構築
  getEntityIndexSettings: () => request<EntityIndexSettingsData>("/api/settings/entity-index"),
  updateEntityIndexSettings: (body: EntityIndexSettingsData) =>
    request<EntityIndexSettingsData>("/api/settings/entity-index", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  // 設定: OCI config
  getOciSettings: (options: SettingsRequestOptions = {}) =>
    request<OciSettingsData>("/api/settings/oci", { signal: options.signal }),
  updateOciSettings: (body: OciSettingsUpdate) =>
    request<OciSettingsData>("/api/settings/oci", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  updateOciObjectStorageSettings: (body: OciObjectStorageSettingsUpdate) =>
    request<UploadStorageSettingsData>("/api/settings/oci/object-storage", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  readOciConfig: (body: OciConfigReadRequest) =>
    request<OciConfigReadData>("/api/settings/oci/config/read", jsonBody(body)),
  testOciConfig: () =>
    request<OciConfigTestResult>("/api/settings/oci/config/test", {
      method: "POST",
    }),
  readOciObjectStorageNamespace: (body: OciObjectStorageNamespaceRequest) =>
    request<OciObjectStorageNamespaceData>(
      "/api/settings/oci/object-storage/namespace",
      jsonBody(body),
    ),
  uploadOciPrivateKey: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<OciPrivateKeyUploadData>("/api/settings/oci/key-file", {
      method: "POST",
      body: form,
    });
  },
  // 信頼する CA 証明書（3 製品で 1 つの登録。system_admin だけ。#6469）。
  listTrustedCa: ({ signal }: { signal?: AbortSignal } = {}) =>
    request<TrustedCaCertificate[]>("/api/settings/trusted-ca", { signal }),
  uploadTrustedCa: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<TrustedCaUploadResult>("/api/settings/trusted-ca", { method: "POST", body: form });
  },
  deleteTrustedCa: (fingerprint: string) =>
    request<null>(`/api/settings/trusted-ca/${encodeURIComponent(fingerprint)}`, { method: "DELETE" }),
};

// --- 検索・回答プロファイルの知識: Approved FAQ(類似問) ---
export type ApprovedFaqImportMode = "INSERT" | "DELETE_THEN_INSERT";

/** 登録済みQ&A 1 件（質問と回答だけ。#5107）。 */
export interface ApprovedFaqRecordData {
  id: string;
  question: string;
  answer: string;
}

export interface ApprovedFaqListData {
  search_answer_profile_id: string;
  records: ApprovedFaqRecordData[];
  /** 回答の前に関連するQ&A を提示するか（検索・回答プロファイルごと。未設定はオン。#684）。 */
  enabled: boolean;
  /** 候補に出す一致度の下限（0〜1。`.env` の RAG_APPROVED_FAQ_MIN_SCORE。説明に出す）。 */
  min_score: number;
  /** 候補の最大件数（`.env` の RAG_APPROVED_FAQ_MAX_SUGGESTIONS。説明に出す）。 */
  max_suggestions: number;
}

/** Q&A の設定の変更。 */
export interface ApprovedFaqSettingsUpdate {
  enabled: boolean;
}

export interface ApprovedFaqMutationData extends ApprovedFaqListData {
  inserted_count: number;
  deleted_count: number;
}

export interface ApprovedFaqImportPreviewData {
  total: number;
  rows: { question: string; answer: string; row: number }[];
}

/** 文書の章節（章節ナビゲーション。#713）。並び順 + 階層（1〜6）で木を表す。 */
export type DocumentSectionOrigin = "extraction" | "manual";

export interface DocumentSection {
  id: string;
  title: string;
  level: number;
  page_start: number | null;
  page_end: number | null;
  origin: DocumentSectionOrigin;
  source_section_id: string | null;
  edited: boolean;
  /** 人の修正の後に新しく抽出され、自動で足した章節（保存すると外れる。#721）。 */
  added_from_extraction?: boolean;
}

export interface DocumentSectionsData {
  document_id: string;
  /** 人の修正（manual）か、抽出結果（extraction）か。 */
  source: DocumentSectionOrigin;
  /** 抽出結果の章節を作った方式（#715）。 */
  rules_mode: SectionRulesMode;
  summary_rules_match?: boolean | null;
  /** 抽出の全章節の要約（抽出の章節 id → 要約。#4094）。 */
  summaries?: Record<string, string>;
  sections: DocumentSection[];
  extraction_section_count: number;
  page_count: number | null;
  revision: number | null;
  updated_at: string | null;
  /** 人の修正の基にした抽出と今の抽出が違う（#4171）。文の修正・再解析で変わる。 */
  base_changed?: boolean;
  /** そのうち、抽出の章節まで変わった（修正の前提が変わった）。 */
  base_outline_changed?: boolean;
}

export interface DocumentSectionsSaveRequest {
  sections: DocumentSection[];
  base_revision: number | null;
  recipe_id?: string | null;
}

/** 人が修正した章節の版 1 件（#4171）。 */
export interface DocumentSectionRevisionSummary {
  revision_no: number;
  parent_revision_no: number | null;
  restored_from_revision_no: number | null;
  /** extracted は修正の前の抽出の章節、reset は抽出結果へ戻した版。 */
  kind: "extracted" | "edited" | "restored" | "reset";
  /** 基にした抽出（履歴の前の修正は不明で null）。 */
  base_extraction_recipe_id: string | null;
  changed_section_count: number;
  created_at: string;
  is_current: boolean;
  base_changed: boolean;
  base_outline_changed: boolean;
}

export interface DocumentSectionRevisionHistory {
  revisions: DocumentSectionRevisionSummary[];
  current_revision_no: number | null;
  max_revisions: number;
}

export interface DocumentSectionRevisionSnapshot {
  title: string;
  level: number;
  page_start: number | null;
  page_end: number | null;
}

export interface DocumentSectionRevisionChange {
  section_id: string;
  change: "added" | "removed" | "changed" | "moved";
  before: DocumentSectionRevisionSnapshot | null;
  after: DocumentSectionRevisionSnapshot | null;
}

export interface DocumentSectionRevisionDiff {
  revision_no: number;
  against_revision_no: number | null;
  total: number;
  offset: number;
  limit: number;
  changes: DocumentSectionRevisionChange[];
}

// --- 検索・回答プロファイルの知識: 用語・同義語(runtime knowledge) ---
export interface RuntimeKnowledgeData {
  search_answer_profile_id: string;
  terms: Record<string, JsonValue>[];
}

export interface RuntimeKnowledgeEditRequest {
  selected?: string | null;
  name?: string;
  labels?: string;
  content?: string;
  source?: string;
  enabled?: boolean;
  delete?: boolean;
}

// --- 業務ガイド（SupportGuide。#1237）。型は backend の app/schemas/support_guide.py と同じ ---

/** 利用者への確認（答えは選択肢から選ぶ）。 */
export interface SupportGuideQuestion {
  id: string;
  question: string;
  options: { id: string; label: string }[];
}

/** 参照する資料の頁の範囲（両端を含む。#2395）。 */
export interface SupportGuidePageRange {
  page_start: number;
  page_end: number;
}

/** 表計算の資料のシートと行の範囲（行が無ければシートの全体。#2663）。 */
export interface SupportGuideSheetRange {
  sheet_name: string;
  row_start: number | null;
  row_end: number | null;
}

/** 手順が見る資料。頁もシートも空なら資料の全体。 */
export interface SupportGuideReference {
  document_id: string;
  title: string;
  page_ranges: SupportGuidePageRange[];
  sheet_ranges: SupportGuideSheetRange[];
}

export interface SupportGuideStep {
  id: string;
  instruction: string;
  /** 空なら、プロファイルのナレッジベースのうち質問した人が見られる資料の全体。 */
  references: SupportGuideReference[];
  /** この場合だけ使う手順（空なら全場合）。 */
  cases: { question_id: string; option_id: string }[];
}

/** 業務ガイドの内容（下書き・公開の版で同じ形）。 */
export interface SupportGuideContent {
  schema_version: 3;
  title: string;
  /** どんなときに使うか（使うガイドを AI が選ぶ手がかり。公開には必須）。 */
  when_to_use: string;
  questions: SupportGuideQuestion[];
  steps: SupportGuideStep[];
  handoff: string;
}

export interface SupportGuideRevisionSummary {
  revision: number;
  title: string;
  content_sha256: string;
  published_at: string;
  published_by: string | null;
  rollback_from: number | null;
}

export interface SupportGuideRevision extends SupportGuideRevisionSummary {
  content: SupportGuideContent;
}

export interface SupportGuideSummary {
  guide_id: string;
  search_answer_profile_id: string;
  title: string;
  draft_revision: number;
  published_revision: number | null;
  /** 下書きが公開の版と違うか（公開していなければ true）。 */
  has_unpublished_changes: boolean;
  updated_at: string;
  updated_by: string | null;
}

export interface SupportGuideDetail extends SupportGuideSummary {
  draft: SupportGuideContent;
  revisions: SupportGuideRevisionSummary[];
  /** 公開の履歴に残す版の数（RAG_SUPPORT_GUIDE_MAX_PUBLISHED_REVISIONS。#2356）。 */
  max_published_revisions: number;
}

/** 業務ガイドで答えたときの要約（回答の診断の guide）。 */
export interface SupportGuideAnswerSummary {
  guide_id: string;
  revision: number;
  title: string;
  decision: "answer" | "branch" | "clarify";
  known_conditions: { id: string; label: string; value: string | null; source?: string | null }[];
  unknown_conditions: { id: string; label: string }[];
  /** 下書きで試し、その下書きを使ったとき true。 */
  draft?: boolean;
}

/** 下書きで試した回答（#1288）。利用者の回答の履歴・評価には入らない。 */
export interface SupportGuideDraftTryData {
  trace_id: string;
  guide_id: string;
  draft_revision: number;
  published_revision: number | null;
  /** この下書きのガイドが回答に使われたか。 */
  guide_used: boolean;
  guide: SupportGuideAnswerSummary | null;
  outcome: string | null;
  notice?: string | null;
  answer: string;
  citations: RetrievedChunk[];
  clarifications: { condition_id: string; label?: string; question?: string; options?: string[] }[];
  elapsed_ms: number;
}

// --- 実行履歴（RAG 検索・Wiki 検索・Graph 検索の実行。#1890） ---
/** 実行の種類（wiki = Wiki 検索の検索ボタンの 1 回。#6128）。 */
export type RunSurface = "search" | "wiki" | "graph";

export type RunStatus = "success" | "blocked" | "error";

export interface RunSummary {
  run_id: string;
  surface: RunSurface;
  search_answer_profile_id: string | null;
  search_answer_profile_name: string | null;
  /** 安全チェックで止めた質問は保存しないので null。一覧は先頭の一部だけ。 */
  question: string | null;
  answer_generated: boolean;
  status: RunStatus;
  answer_outcome: string | null;
  confidence: string | null;
  needs_human_review: boolean | null;
  citation_count: number;
  elapsed_ms: number | null;
  error_stage: string | null;
  model_id: string | null;
  models?: string[];
  created_at: string;
  /** 見ている利用者自身が実行したか（system_admin が見る他の人の実行は false。#1954）。 */
  executed_by_me: boolean;
  /** 実行した利用者（実行者）の表示名。見る人を問わず返る（引けない利用者は空文字。#1954）。 */
  executor_display_name: string;
  /**
   * モデルの利用量の合計（入力 + 出力の token）と計測の状態（#3466。一覧の「token」の列）。利用量の記録の無い実行は
   * どちらも null（「未計測」。0 にしない）、LLM を呼ばなかった実行は 0 と complete。古い backend は返さない。
   */
  total_tokens?: number | null;
  usage_measurement?: RunModelUsage["measurement"] | null;
}

export interface RunFeedback {
  feedback_id: string;
  target_type: "answer" | "citation";
  rating: "helpful" | "not_helpful";
  reason: string | null;
  document_id: string | null;
  created_at: string;
}

/** 作った回答を保存できなかった記録（回答は返す。#2342）。 */
export interface StorageFailure {
  /** 保存できなかったもの（回答の記録）。 */
  step: "answer_record_save";
  error_type: string;
  /** ORA-03146 などのコード（例外の本文は持たない）。 */
  error_code: string | null;
}

/** 実行の記録に残る検索方法。やめた方法の記録も読める（#7171・#7174）。 */
export type GraphRecordedStrategy = GraphExecutedStrategy | "select_ai" | "keyword" | "sql" | "pgq" | "vector" | "hybrid";

/** 以前の記録にだけ残る、検索方法を切り替えた理由（#7174）。 */
export type GraphFallbackReason = "timeout" | "budget" | "scope" | "generation" | "unavailable" | "start" | "start_invalid" | "start_mismatch" | "plan" | "disabled" | "changed" | "vector_read" | "embedding" | "incompatible";

export interface RunDetail extends RunSummary {
  /** 安全な失敗分類。古い記録では未記録。例外本文は含まない。 */
  failure_diagnosis?: FailureDiagnosis | null;
  error_type: string | null;
  /** 失敗のエラーコード（ORA-03146 など。#2342）。古い記録には無い。 */
  error_code?: string | null;
  /** 回答を作ったが保存できなかった記録（#2342）。古い記録には無い。 */
  storage_failures?: StorageFailure[];
  answer: string | null;
  /** 回答の記録が保持期間で消えた・読めないとき false。 */
  answer_available: boolean;
  /** 回答に付けた注意書き（回答の記録から。この機能より前の回答は null / 未指定。#2405）。 */
  answer_notice?: string | null;
  citations: RetrievedChunk[];
  /** 保存した根拠のうち、見ている利用者が今の権限で見られない根拠の数（抜粋・文書は届かない。#3252）。 */
  withheld_evidence_count?: number;
  answer_diagnostics: Record<string, JsonValue> | null;
  feedback: RunFeedback[];
  /** RAG 検索の実行の件数と画面の絞り込み（「RAG 検索で開く」が画面に戻す。#3309）。ほかの検索・古い記録は null。 */
  search_conditions?: RunSearchConditions | null;
  /** 自分の個人用の資料も検索した実行か（#7274）。 */
  personal_documents?: boolean;
  graph_proof_available?: boolean;
  graph_diagnostics?: {
    seeds: number | null; duplicate_refs: number;
    generation_calls: number | null; embedding_calls: number | null;
    stops: ("seeds" | "time" | "visits" | "fanout" | "nodes" | "edges" | "evidence" | "paths")[];
  } | null;
  graph_search?: {
    mode: "question" | "entity"; strategy: GraphRecordedStrategy; nodes: number; edges: number;
    requested_strategy?: GraphRecordedStrategy | null;
    fallback_reason?: GraphFallbackReason | null;
    evidence: number; paths: number; max_hops: number; partial: boolean; truncated: boolean;
    /** 検索を絞ったファイルの数（0 は絞っていない。#7187）。 */
    files?: number;
    /** 検索を絞った文書の分類（#7271）。 */
    filters?: Record<string, string>;
  } | null;
  /** Wiki 検索の実行の KB の範囲と該当件数（#6128）。ほかの実行は null。 */
  wiki_search?: RunWikiSearch | null;
  /**
   * 実行のモデルの呼び出しの回数と利用量（#3419）。この機能より前の記録・trace の始まる前に失敗した実行は null（未計測）。
   * LLM を呼ばなかった実行は `requests` が 0 の実測。
   */
  usage?: RunModelUsage | null;
}

/** 1 回の実行のモデルの利用量（#3419）。形は 3 製品で共通（`@production-ready/ui` の `RunModelUsageRecord`）。 */
export type RunModelUsage = RunModelUsageRecord;

/** Wiki 検索の実行の範囲と件数（#6128）。`total` は該当した原文の数（記録した原文は上位の一部）。 */
export interface RunWikiSearch {
  knowledge_bases: { id: string; name: string }[];
  total: number | null;
  /** 検索を絞った文書の分類（#7271）。 */
  filters?: Record<string, string>;
  /** 検索を絞ったファイルの数（0 は絞っていない。#7187）。 */
  files?: number;
}

/** RAG 検索の実行の条件（#3309）。`filters` は画面が送れる絞り込み（分類・基準日・抽出項目の値）だけ。 */
export interface RunSearchConditions {
  top_k: number | null;
  /** 利用者が選んだ回答のモデル（#7469）。 */
  model_id?: string | null;
  /** 「拡張あり」で実行したか（#7456）。 */
  expanded?: boolean;
  filters: Record<string, string>;
}
