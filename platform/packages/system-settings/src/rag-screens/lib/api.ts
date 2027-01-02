import {
  type ChatModelOption,
  type EvidenceReadingInput,
  type EvidenceReadingWindow,
  type FailureDiagnosis,
  type RunModelUsageRecord,
  ApiTransportError,
  httpApiErrorPresentation,
  isAbortError,
  parseSuccessEnvelope,
  toApiTransportError,
  type ApiErrorDetail,
  type ApiErrorDetailLabels,
  type ApiErrorPresentable,
  type ApiErrorPresentation,
  type ApiTransportRequest,
} from "@production-ready/ui";
import { appPath } from "./base-path";
import { t } from "./i18n";
import { csrfHeader, notifyAuthResponse, notifyAuthStatus } from "../../index";

/** 削除 transaction と保存先の後始末を待つ。通信不明時は文書の残存を別途確認する。 */
export const DOCUMENT_DELETE_TIMEOUT_MS = 120_000;

export const API_REQUEST_TIMEOUT_MS = 30_000;

/** 成功しても warning_messages を併せて返す応答（削除の後始末の失敗など）。 */
export type Degradable<T> = T & { warning_messages: string[] };

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export type FileStatus =
  | "UPLOADED"
  | "PREPROCESSING"
  | "PREPROCESSED"
  | "INGESTING"
  | "REVIEW"
  | "CHUNKING"
  | "CHUNKED"
  | "INDEXING"
  | "INDEXED"
  | "ERROR";

export type KnowledgeBaseStatus = "ACTIVE" | "ARCHIVED";

export type CitationFeedbackRating = "helpful" | "not_helpful";

export type CitationFeedbackReason =
  | "incorrect"
  | "incomplete"
  | "missing_evidence"
  | "not_relevant"
  | "answer_untrusted"
  | "missing_knowledge"
  | "outdated_source"
  | "ambiguous_question";

export type FeedbackTargetType = "answer" | "citation";

export type FeedbackSourceSurface = "search" | "chat";

export type SourceModality =
  "pdf" | "image" | "text" | "html" | "email" | "office" | "unknown";

export type SourcePreviewKind =
  "pdf" | "image" | "text" | "html" | "email" | "office" | "unsupported";

export type IngestionJobStatus =
  "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED" | "SKIPPED" | "CANCELLED";

export type ParserAdapterBackend =
  | "local"
  | "docling"
  | "unstructured"
  | "structured_records_jsonl"
  | "xml_tree_json"
  | "dots_ocr";

export type ExternalParserBackendName = "dots_ocr";

export interface ApiResponse<T> {
  data: T | null;
  error_messages: string[];
  warning_messages: string[];
}

export interface Page<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
  has_next: boolean;
}

// --- ドキュメント ---
export interface KnowledgeBaseRef {
  id: string;
  name: string;
}

export interface SourceProfile {
  original_file_name: string;
  sanitized_file_name: string;
  extension: string | null;
  content_type: string;
  inferred_content_type: string | null;
  file_size_bytes: number;
  content_sha256: string;
  modality: SourceModality;
  parser_profile: string;
  parser_backend: string;
  parser_version: string;
  preview_kind: SourcePreviewKind;
  text_charset: string | null;
  duplicate_of_document_id: string | null;
  unsupported_reason: string | null;
  quality_status: "ready" | "warning" | string;
  quality_warnings: string[];
}

export type IngestionJobPhase = "PREPROCESS" | "EXTRACT" | "CHUNK" | "INDEX";

/**
 * 取込の job が worker の空きを待っている（順番待ち）ことの情報（#2026）。一覧と詳細で同じ値。
 * 「人の確認が要る（確認待ち）」と分けて出す。
 */
export interface IngestionQueueWait {
  phase: IngestionJobPhase;
  /** 待っている job。抽出の完了から自動進行の job の投入までの猶予の間（#733）は null。 */
  job_id: string | null;
  queued_at: string | null;
  /** worker が claim する順（FIFO）で前にある、claim できる QUEUED の job の数。猶予の間は null。 */
  jobs_ahead: number | null;
  /** 同時に処理できる job の数（`RAG_INGESTION_QUEUE_WORKER_CONCURRENCY`）。 */
  concurrency: number;
}

export interface IngestionJob {
  id: string;
  document_id: string;
  /** 文書のファイル名。一覧・取得の応答だけが持つ（作成直後の応答などでは null。#306）。 */
  document_file_name?: string | null;
  recipe_id: string | null;
  recipe_revision: number | null;
  status: IngestionJobStatus;
  phase: IngestionJobPhase;
  parser_profile: string;
  quality_warnings: string[];
  skip_reason: string | null;
  error_message: string | null;
  attempt_count: number;
  max_attempts: number;
  queued_at: string;
  started_at: string | null;
  finished_at: string | null;
  /** 実行中の抽出の段（解析・図表の説明）の進捗（#1999）。無い・古い backend は null / 省略。 */
  progress?: IngestionJobProgress | null;
}

export type IngestionParseSegmentStatus =
  | "QUEUED"
  | "RUNNING"
  | "SUCCEEDED"
  | "FAILED"
  | "CANCELLED";

/**
 * PDF の段（ページの範囲）1 つの解析の状態（#2001）。worker は抽出セグメントの行と同じ時に
 * 書き換え、段の帯・「抽出: N / M ページ」・段のカードはこの記録から作る。
 */
export interface IngestionParseSegmentProgress {
  segment_id: string;
  page_start: number;
  page_end: number;
  status: IngestionParseSegmentStatus;
  /** 解析中の段の中で終わったページの数。 */
  completed: number;
  /** 前の試行で成功した段の抽出結果を使った（解析し直していない）。 */
  reused: boolean;
}

/**
 * 抽出の中の解析の段（Docling などの解析サービス）のページの進捗（#1999・#2001）。
 * PDF を段ごとに解析するときは `segments` に段ごとの状態を持ち、`completed` / `total` は
 * 解析中の段の中のページの数（終わったら原本全体のページ数）。
 */
export interface IngestionParseProgress {
  engine: string | null;
  unit: "page";
  completed: number;
  failed: number;
  /** 解析サービスがページ数を返すまで null。 */
  total: number | null;
  finished: boolean;
  /** 段ごとの状態（段に分けずに解析するときは空・省略）。 */
  segments?: IngestionParseSegmentProgress[];
}

/** 抽出の中の図・表の説明（Vision）の段の件数の進捗（#1999）。 */
export interface IngestionVisionProgress {
  phase: string | null;
  succeeded: number;
  failed: number;
  skipped: number;
  running: number;
  pending: number;
  /** 見つかった対象の数（表は図の後に見つかるため、total_final が偽の間は増えうる）。 */
  total_known: number;
  total_final: boolean;
  current_page: number | null;
  current_kind: "picture" | "table" | null;
  finished: boolean;
  /**
   * 段ごとの解析と並べて説明するとき（#2002）: 今説明している段のページの範囲と、説明の終わった段の数・
   * 段の数（並べないときは 0 / 省略）。
   */
  segment_page_start?: number | null;
  segment_page_end?: number | null;
  segments_completed?: number;
  segments_total?: number;
}

/** 取込の段の AI の呼び出しの状態（待ちの理由・並行の数。#2002）。 */
export interface IngestionCallProgress {
  stage:
    | "vision"
    | "heading_levels"
    | "field_extraction"
    | "navigation_summary"
    | "embedding"
    | "rerank";
  succeeded: number;
  failed: number;
  retries: number;
  total: number | null;
  /** 今の同時の呼び出しの数（429 で減らし、成功が続くと max_concurrency まで戻す）。 */
  concurrency: number;
  max_concurrency: number;
  in_flight: number;
  /**
   * 待っている理由（rate_limited = API の流量の制限、breaker_open = 失敗が続いたための一時停止、
   * final_retry = 失敗した件の最後の再試行の前、ほかはエラーの種類ごとの再試行の待ち）。
   */
  waiting_reason: string | null;
  waiting_seconds: number | null;
  finished: boolean;
}

export interface IngestionJobProgress {
  stage: "parse" | "vision";
  parse: IngestionParseProgress | null;
  vision: IngestionVisionProgress | null;
  /** 今の（最後の）段の AI の呼び出しの状態（#2002）。 */
  calls?: IngestionCallProgress | null;
  /** worker が最後に進捗を書いた時刻。 */
  updated_at: string;
}

export type LanguagePackRelation = "current" | "equivalent" | "different" | "unrecorded";

/** 文書の言語資源の状態（文書インデックスの列・絞り込み。backend の LanguagePackDocumentStatus。#4566）。 */
export type LanguagePackDocumentStatus = LanguagePackRelation | "building" | "not_built";

/**
 * 一覧の列・文書の詳細のバッジの状態（backend の `LanguagePackDocumentUse.status`）。
 * 新しい版に置き換えた文書（旧版）は superseded で、絞り込みの 6 つの状態に入れない（#4601）。
 */
export type LanguagePackDocumentUseStatus = LanguagePackDocumentStatus | "superseded";

export interface LanguagePackRecipeUse {
  recipe_id: string | null;
  chunk_set_id: string | null;
  release_id: string | null;
  version: number | null;
  ingest_hash: string | null;
  relation: LanguagePackRelation;
  built_at: string | null;
  job_id: string | null;
  target_release_id: string | null;
  /** 構築中の job が固定した版の番号。版の行が無ければ null（版の数から推定しない）。 */
  target_version: number | null;
}

export interface LanguagePackDocumentUse {
  current_release_id: string;
  current_version: number;
  recipes: LanguagePackRecipeUse[];
  /** 新しい版に置き換えた文書（旧版）か（#4601）。 */
  superseded: boolean;
  /** 文書の状態。backend が絞り込みと同じ規則で決める（画面で優先順を判定しない）。 */
  status: LanguagePackDocumentUseStatus;
}

/** 文書の一覧の並べ替えの列（#7271）。 */
export type DocumentListSort = "file_name" | "category" | "size" | "uploaded_at" | "updated_at";

export interface DocumentSummary {
  language_pack?: LanguagePackDocumentUse | null;
  id: string;
  file_name: string;
  status: FileStatus;
  category_name: string | null;
  content_type: string | null;
  file_size_bytes: number | null;
  content_sha256: string | null;
  duplicate_of_document_id: string | null;
  uploaded_at: string;
  indexed_at: string | null;
  knowledge_bases: KnowledgeBaseRef[];
  source_profile: SourceProfile | null;
  /** 検索対象のレシピの派生情報レイヤーに、作り直しが必要なものがあるか（一覧だけが返す。#550）。 */
  layers_rebuild_required?: boolean;
  /**
   * 待機中・実行中の取込 job があるか（一覧だけが返す。#2012）。投入直後の job は worker が拾うまで
   * 状態が変わらないため、一覧の定期の取り直しの判定に使う。
   */
  ingestion_active?: boolean;
  /** 一覧に出す状態（レシピ1）の取込の job が順番待ちのとき（#2026）。一覧の API だけが埋める。 */
  queue_wait?: IngestionQueueWait | null;
  /** この文書を置き換えた新しい版の文書（#1248）。null は今有効な版。 */
  superseded_by_document_id?: string | null;
  /** 新しい版の文書名（利用者が見られる文書のときだけ）。 */
  superseded_by_file_name?: string | null;
  superseded_at?: string | null;
  /** 新しい版に置き換えた文書（旧版）か。旧版は既定で回答の検索の対象から外れる。 */
  is_superseded?: boolean;
  /** 文書の分類と、文書の情報か取り込みが最後に変わった時刻（一覧だけが返す。#7271）。 */
  classification?: DocumentClassification | null;
  updated_at?: string | null;
  /** 個人用の資料か（#7274）。 */
  personal?: boolean;
}

export interface DuplicateDocumentRef {
  id: string;
  file_name: string;
  status: FileStatus;
  uploaded_at: string;
  indexed_at: string | null;
}

export interface DocumentPreprocessArtifact {
  derivation_id: string;
  profile: string;
  converted: boolean;
  converter_name: string | null;
  converter_version: string | null;
  source_content_type: string | null;
  source_sha256: string | null;
  object_storage_path: string | null;
  content_type: string | null;
  sha256: string | null;
  file_name: string;
  page_map: Record<string, number>;
  warnings: string[];
}

export interface ExtractionTableCell {
  row: number;
  col: number;
  text: string;
  row_span: number;
  col_span: number;
  page_number?: number | null;
  bbox?: number[] | null;
  confidence?: number | null;
  metadata?: Record<string, string | number | boolean | null>;
}

export interface ExtractionTable {
  table_id: string;
  element_id?: string | null;
  page_number?: number | null;
  caption?: string | null;
  cells: ExtractionTableCell[];
  metadata?: Record<string, string | number | boolean | null>;
}

/** 文書全体の要約（#4793）。取込の後に 1 文書 1 回の LLM で作る文書の説明。 */
export interface DocumentContentSummary {
  /** 保存済みの結果。pending はまだ結果が無い。 */
  status: "pending" | "ready" | "failed";
  /** 今作っている途中か（作り直しの途中は、前の要約を出したまま true）。 */
  generating: boolean;
  text: string | null;
  topics: string[];
  /** 入力の予算を超えたため、文書の先頭の本文と見出しの一覧から作った要約か。 */
  input_truncated: boolean;
  /** 最後の失敗の理由（成功すると null）。 */
  failure_code: string | null;
  generated_at: string | null;
}

/** 文書の詳細に出す文書全体の要約の状態（#4793）。 */
export interface DocumentContentSummaryState {
  /** 取込の後に要約を作る設定が有効か。無効なら作り直せない。 */
  enabled: boolean;
  /** まだ作っていない文書は null。 */
  summary: DocumentContentSummary | null;
}

export interface DocumentDetail extends DocumentSummary {
  object_storage_path: string | null;
  error_message: string | null;
  duplicate_source: DuplicateDocumentRef | null;
  /** 文書の分類と有効期間(検索の分類フィルタと基準日に使う)。未設定は null。 */
  classification?: DocumentClassification | null;
  /** 分類と有効期間の編集の版。保存のときに `If-Match` で送る（#7588）。 */
  classification_etag: string;
}

export interface DocumentClassification {
  large_category: string | null;
  middle_category: string | null;
  small_category: string | null;
  effective_from: string | null;
  effective_to: string | null;
}

/** 文書の分類の一覧の 1 件（1 = 大分類、2 = 中分類、3 = 小分類）と、その下の分類（並び順。#2131）。 */
export interface DocumentCategory {
  id: string;
  name: string;
  level: number;
  parent_id: string | null;
  /** この分類（とその下の分類）を使っている文書の数。「文書の分類」の画面の権限が無ければ null。 */
  document_count: number | null;
  children: DocumentCategory[];
}

export interface DocumentDeleteResult {
  id: string;
  file_name: string;
  object_storage_path: string | null;
  object_deleted: boolean;
  artifact_deleted_count: number;
  artifact_delete_failed_count: number;
}

/**
 * 選んだ文書解析エンジン（既定は Docling。PDF と画像だけ）で扱えない形式の案内（#286）。
 * 取込は始めず、処理レシピで Unstructured を選ぶよう案内する。
 */
export interface ParserSourceNotice {
  code: string;
  backend: string;
  file_format: string;
  suggested_backend: string | null;
  message: string;
}

export interface UploadResult {
  id: string;
  file_name: string;
  status: FileStatus;
  file_size_bytes: number;
  content_sha256: string;
  duplicate_of_document_id: string | null;
  knowledge_bases: KnowledgeBaseRef[];
  source_profile: SourceProfile;
  ingestion_started: boolean;
  parser_notice?: ParserSourceNotice | null;
}

export interface BatchUploadFailedItem {
  file_name: string;
  status_code: number;
  message: string;
  source_profile: SourceProfile | null;
}

/** プレビューのページ画像 1 ページの表示寸法（pt。ページの /Rotate を反映した向き）。 */
export interface DocumentPreviewPage {
  page_number: number;
  width: number;
  height: number;
}

export interface DocumentPreviewSource {
  file_name: string;
  content_type: string | null;
  is_pdf: boolean;
  is_structured_records?: boolean;
}

export interface DocumentPreviewPages {
  page_count: number;
  pages: DocumentPreviewPage[];
}

export function documentPreviewPagesBase(id: string, recipeId?: string | null): string {
  const base = `/api/documents/${encodeURIComponent(id)}`;
  return recipeId
    ? `${base}/recipes/${encodeURIComponent(recipeId)}/preview-pages`
    : `${base}/preview-pages`;
}

export type DocumentExtractionExportFormat =
  "json" | "markdown" | "html" | "chunks";

export interface BatchUploadResult {
  items: UploadResult[];
  failed_items: BatchUploadFailedItem[];
  total_count: number;
  uploaded_count: number;
  failed_count: number;
}

// --- 個人用の資料（#7274） ---
export interface PersonalDocument extends DocumentSummary {
  /** 自分の資料か。SYSTEM_ADMIN が見る他の利用者の資料は false（表示と削除だけ）。 */
  owned: boolean;
  /** 削除済みの持ち主は「名前（削除済み）」。名前が残っていなければ空（D-7684）。 */
  owner_display_name: string;
  owner_deleted: boolean;
}

export interface PersonalDocumentDetail extends PersonalDocument {
  error_message: string | null;
  /** 同じ内容のため取り込まない資料の、重複元（同じ持ち主の資料だけ）。 */
  duplicate_source: DuplicateDocumentRef | null;
}

/** 自分の個人用の資料の件数・大きさと上限。 */
export interface PersonalDocumentUsage {
  files: number;
  total_bytes: number;
  searchable_files: number;
  max_files: number;
  max_bytes: number;
}

export interface PersonalUploadResult extends BatchUploadResult {
  duplicate_count: number;
  not_started_count: number;
}

export interface PersonalDocumentListParams {
  q?: string;
  status?: FileStatus;
  owner?: "all" | "deleted";
  sort?: DocumentListSort;
  order?: "asc" | "desc";
  limit: number;
  offset: number;
}

/** KB 単位の取込上書き(Parser/Chunking)。null はグローバル継承。 */
/** 前処理 excel_to_jsonl の選択肢（#1221）。 */
export interface ExcelOptions {
  /** auto は帳票なら form、手順書なら procedure、密な表なら table（#2516）。 */
  mode: "auto" | "table" | "procedure" | "form";
  /** 表頭の行（1 始まり）。null は先頭の行から推定する。 */
  header_row: number | null;
  header_row_count: number;
  sheets: string[];
  exclude_sheets: string[];
  include_hidden_sheets: boolean;
  /** 非表示の行・列のセルも読むか（#2526。オートフィルターで隠れた行は読む）。 */
  include_hidden_cells: boolean;
  exclude_columns: string[];
  /** 読む範囲（`A3:F200` か `シート名!A3:F200`。空はシート全体。#1229）。 */
  ranges: string[];
  /** 1 シートの空の行・列で分かれた表を別々に読むか（#2516）。 */
  split_tables: boolean;
  /** 表を分ける空の行・列の数（1〜20。これ以上続いたら別の表）。 */
  table_gap_rows: number;
  table_gap_columns: number;
  /** auto で帳票と判定する点数の下限（0〜1。#2516）。 */
  form_detection_threshold: number;
  /** 列の役割（既定値・例示など）を表頭の語から決めるか（#1281）。 */
  column_role_detection?: "auto" | "off";
  /** 列の役割の指定（列名か列の記号 → 役割。none は付けない。#1281）。 */
  column_roles?: Record<string, ExcelColumnRoleSetting>;
}

/** Excel の列の役割（#1281。backend の `ColumnRoleSetting`）。 */
export type ExcelColumnRoleSetting =
  | "definition"
  | "default"
  | "example"
  | "current"
  | "recommended"
  | "allowed"
  | "none";

export type ImagePurpose = "record" | "example";

export interface KnowledgeBaseIngestionConfig {
  /** null / 未設定は全体の既定を継承。保存済みの解析版の用途とは別。 */
  vision_image_purpose?: ImagePurpose | null;
  preprocess_profile: PreprocessProfileName | null;
  /** 前処理 excel_to_jsonl の選択肢（#1221）。null は全体の既定に従う。 */
  excel_options?: ExcelOptions | null;
  parser_adapter_backend: ParserAdapterBackend | null;
  parser_docling_enabled: boolean | null;
  parser_unstructured_enabled: boolean | null;
  parser_dots_ocr_enabled: boolean | null;
  parser_structured_records_jsonl_enabled?: boolean | null;
  parser_xml_tree_json_enabled?: boolean | null;
  /** 図・画像を AI で読み取る(Vision)。解析エンジンに関係なく使える(#497)。 */
  vision_enabled: boolean | null;
  /** 見出しの階層の推定（AI。#2277）。null は全体の既定（無効）に従う。 */
  heading_level_inference_enabled?: boolean | null;
  chunking_strategy: ChunkingStrategyName | null;
  chunk_size: number | null;
  chunk_overlap: number | null;
  chunk_min_chars: number | null;
  /** 固定分割の分割符（優先度順。escape 表現。#2457）。null は全体の既定に従う。 */
  chunk_delimiter?: string[] | null;
  /** 親子階層（small-to-big）の分割パラメータ(分割方式が small_to_big のときだけ効く)。 */
  chunk_child_target_chars?: number | null;
  chunk_table_child_target_chars?: number | null;
  chunk_parent_target_chars?: number | null;
  chunk_parent_max_pages?: number | null;
  chunk_parent_max_children?: number | null;
  /**
   * 実体・別名索引（#1362 / #1388）。索引の保存の後に、表の行・本文の定義の形から実体を作る。null は全体の
   * 既定（無効）に従う。列名は表の行の名前・属性にする列（空は列名で決める）。
   */
  entity_index_enabled?: boolean | null;
  entity_name_columns?: string[] | null;
  entity_attribute_columns?: string[] | null;
  field_extraction_enabled: boolean | null;
  navigation_summary_enabled: boolean | null;
  auto_parse_after_preprocess_enabled: boolean | null;
  auto_chunk_after_extract_enabled: boolean | null;
  auto_index_after_chunk_enabled: boolean | null;
}

/** Wiki の図の関係の種類（終点が起点に対して持つ役割。#5492・#5502）。 */
export type WikiGraphRelation = "prerequisite" | "continuation" | "warning" | "exception" | "reference" | "expected_result";

/** 同じ文書の依存（`page_json.navigation.dependencies`）か、別の文書への参照（`RAG_WIKI_REFERENCES`。#5784）か。 */
export type WikiGraphScope = "same_document" | "cross_document";

/** 案内のある文書。関連の数は文書をまたぐ関連（起点 = outgoing / 終点 = incoming）。 */
export interface WikiGraphDocument {
  id: string;
  document_id: string;
  name: string;

}

export interface WikiGraphOverview {
  has_more?: boolean;
  status: "ok" | "empty";
  documents: WikiGraphDocument[];
}

/** 単位から出る線（起点 → 終点）。 */
export interface WikiGraphEdge {
  target: string;
  relation: WikiGraphRelation;
  scope: WikiGraphScope;
}

/** 木の 1 節点。章節は `section_path` の階層、単位は原文単位（ID は単位 ID）。 */
export interface WikiGraphTreeNode {
  id: string;
  kind: "section" | "unit";
  label: string;
  path: string[];
  document_id: string;
  document_name: string;
  parent_id: string | null;
  child_count: number;
  unit_count: number;
  outgoing_links: number;
  incoming_links: number;
  outgoing: WikiGraphEdge[];
  /** 単位の案内の要約（AI が作った検索用の文）。章節は空。 */
  summary: string;
  excerpt?: string;
  page?: number | string | null;
  line?: number | string | null;
}

export interface WikiGraphTreePage {
  items: WikiGraphTreeNode[];
  total: number;
  offset: number;
}

/** 文書の直下から節点までの段と、各段の中の位置（最後が節点）。 */
export interface WikiGraphLocation {
  path: { id: string; index: number }[];
}

export interface WikiGraphSearchItem {
  id: string;
  label: string;
  document_id: string;
  document_name: string;
}

export interface WikiGraphUnitRef {
  id: string;
  label: string;
  path: string[];
  document_id: string;
  document_name: string;
}

export interface WikiGraphRelationItem {
  direction: "outgoing" | "incoming";
  relation: WikiGraphRelation;
  scope: WikiGraphScope;
  /** 開ける相手の単位。別の文書への参照で、参照先がこの KB に無ければ null（開けない。#5784）。 */
  unit: WikiGraphUnitRef | null;
  /** 参照先の文書は KB にあるが章節に当たらないとき、その文書（単位でなく文書へ結ぶ。#6127）。 */
  document?: { document_id: string; name: string } | null;
  /** 別の文書への参照（出る向き）の、原文の表記（文書名と章節）。 */
  target_name?: string | null;
  target_section?: string | null;
}

export type SearchAnswerProfileStatus = "ACTIVE" | "ARCHIVED";

export const DEFAULT_SEARCH_ANSWER_PROFILE_NAME = "DEFAULT";

export interface SearchAnswerProfileRef {
  id: string;
  name: string;
}

export interface SearchAnswerProfileSummary extends SearchAnswerProfileRef {
  description: string | null;
  status: SearchAnswerProfileStatus;
  knowledge_base_count: number;
  /** 参照 KB のうちアーカイブ済みの件数（検索対象にならない。#302）。 */
  archived_knowledge_base_count?: number;
  /** 参照 KB のうち存在しない件数（検索対象にならない。#302）。 */
  missing_knowledge_base_count?: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

export interface DocumentProcessingConfig extends KnowledgeBaseIngestionConfig {
  /** 章節の抽出規則の方式（#715）。null は全体の既定に従う。 */
  section_rules_mode?: SectionRulesMode | null;
  /** 再処理でできた新しい版への切り替え方（#4170）。null は自動。 */
  activation_mode?: ActivationMode | null;
}

/** auto: 自動。confirm_on_issue: 検査で問題があるときだけ確認する。confirm: 必ず確認する。 */
export type ActivationMode = "auto" | "confirm_on_issue" | "confirm";

/** 章節の抽出規則（#715）。parser は解析エンジンの見出し、custom は独自の規則。 */
export type SectionRulesMode = "parser" | "legal" | "official" | "numbered" | "custom";

export type DocumentRecipeStepStatus =
  | "PENDING"
  | "QUEUED"
  | "RUNNING"
  | "NEEDS_REVIEW"
  | "SUCCEEDED"
  | "FAILED"
  | "CANCELLED";

export interface DocumentRecipeStep {
  phase: IngestionJobPhase;
  status: DocumentRecipeStepStatus;
  started_at: string | null;
  finished_at: string | null;
  error_message: string | null;
  /** status が QUEUED の工程の順番待ちの情報（#2026）。 */
  queue_wait?: IngestionQueueWait | null;
}

export interface DocumentRecipeView {
  recipe_id: string;
  document_id: string;
  slot_no: 1 | 2 | 3;
  status: FileStatus;
  failed_phase: IngestionJobPhase | null;
  /** 明示設定（processing_config）の編集の版。保存のときに `If-Match` で送る（#7588）。 */
  etag: string;
  processing_config: DocumentProcessingConfig;
  effective_processing_config: DocumentProcessingConfig;
  preprocess_artifact: DocumentPreprocessArtifact | null;
  active_extraction_recipe_id: string | null;
  active_chunk_set_id: string | null;
  /** Embedding / 索引の前の保存済み chunk_set(最新の CHUNKED)。INDEX の再実行が使う(#2467)。 */
  pending_chunk_set_id?: string | null;
  /** 切り替えの確認を待っている版（#4170）。 */
  candidate_chunk_set_id?: string | null;
  chunk_count: number;
  vector_count: number;
  config_revision: number;
  materialized_revision: number | null;
  searchable: boolean;
  needs_reprocessing: boolean;
  reprocessing_changed_fields?: string[];
  error_message: string | null;
  /** 抽出の確認で止める理由になる品質の warning（表頭を推定できない Excel など。#7679）。 */
  review_warnings?: string[];
  /** 再処理を始められる最も遅い工程と、それより後から始められない理由（#7700）。 */
  latest_start_phase?: IngestionJobPhase;
  start_phase_reason?: string | null;
  steps: DocumentRecipeStep[];
  created_at: string;
  updated_at: string;
  started_at: string | null;
  finished_at: string | null;
}

// --- 検索 ---
export interface SearchRequestBody {
  // 検索の方式（mode / strategy）・rerank の件数・回答スタイルは、回答エンジンが使わないため送らない（#595）。
  query: string;
  top_k?: number;
  filters?: Record<string, string>;
  include_personal_documents?: boolean;
  knowledge_base_ids?: string[];
  /** 検索対象の検索・回答プロファイル（1 つ。#635）。 */
  search_answer_profile_id?: string | null;
  /** 回答を作らずに検索だけを行う(LLM を呼ばない。#593)。 */
  retrieval_only?: boolean;
  /** false なら回答を生成しない（RAG 検索の画面。回答の LLM を使わない。#649）。 */
  generate_answer?: boolean;
  /** 「拡張あり」。業務ガイドと根拠の拡張も使う（省略時は false。#7456）。 */
  expanded?: boolean;
  /** 回答のモデル（既定のテキストモデルか既定の Vision モデル。未指定はテキスト。#675）。 */
  model_id?: string;
  /** 利用者が選んだ登録済みQ&Aの id。付けると検索も回答の生成もせず、Q&A の回答を原文のまま返す（#5107）。 */
  approved_faq_id?: string;
  /** 検索の範囲は絞らずに、必ず根拠に渡す文書（資料を選んで検索し直す「ほかの資料も探して回答」。#6053）。 */
  required_document_ids?: string[];
  /** 資料を選んで検索し直したときの、元の回答の trace_id（回答の記録を元の質問へ結び付ける。#6058）。 */
  resend_of_trace_id?: string;
}

/** 検索の範囲に出てくる資料（文書 ID と、画面に出すファイル名。#6053）。 */
export interface FileScopeDocument {
  document_id: string;
  file_name: string;
}

/**
 * 資料を選んで送り直す質問の検索の範囲（#6053）。`only` は選んだ資料の中だけを探し、`mix` は選んだ資料を必ず使い、
 * 外していない残りからも探す。`excluded`（一覧に出ていて選ばなかった資料）は、戻すまで検索に使わない。
 */
export interface FileScopeBody {
  method: "only" | "mix";
  selected: FileScopeDocument[];
  excluded: FileScopeDocument[];
  /** 資料を選んだ元の回答の trace_id（送り直しの回答の記録を、元の質問の回答へ結び付ける。#6058）。 */
  source_trace_id?: string;
}

export interface RetrievedChunk {
  document_id: string;
  chunk_id: string;
  text: string;
  score: number;
  rerank_score: number | null;
  file_name: string | null;
  category_name: string | null;
  metadata: Record<string, JsonValue>;
}

/** 引用した根拠を ID で読んだ結果。 */
export interface CitationChunk extends RetrievedChunk {
  /** 引用した版が消えていて、今の版で本文が同じ箇所を返したときの、引用した chunk の ID（#4169）。 */
  carried_over_from_chunk_id?: string | null;
}

export interface SearchDiagnostics {
  /** 回答エンジンの名前（"grounded"）。 */
  retrieval_strategy: string;
  /** "grounded"（回答）/ "retrieval_only"（検索だけ）/ "blocked"（安全チェックで止めた）。 */
  retrieval_strategy_adapter?: string;
  guardrails_input_enabled?: boolean;
  guardrails_output_enabled?: boolean;
  guardrail_degraded?: boolean;
  filter_keys: string[];
  knowledge_base_count: number;
  search_answer_profile_applied?: string | null;
  config_fingerprint: string;
  /** 回答エンジンの記録（検索の工程・根拠の評価など）。 */
  answer?: Record<string, JsonValue> | null;
}

export interface FeedbackRequestBody {
  trace_id: string;
  search_answer_profile_id: string | null;
  target_type: FeedbackTargetType;
  source_surface: FeedbackSourceSurface;
  document_id?: string | null;
  chunk_id?: string | null;
  content_snapshot?: FeedbackContentSnapshot | null;
  rating: CitationFeedbackRating;
  reason?: CitationFeedbackReason | null;
  comment?: string | null;
  /** 修正した回答(回答を「役に立たなかった」と評価したときだけ)。 */
  corrected_answer?: string | null;
}

/** 応答は画面の snapshot を返さない（backend が除外する）。 */
export interface FeedbackSubmissionResponse extends Omit<FeedbackRequestBody, "content_snapshot"> {
  feedback_id: string;
}

export interface CurrentFeedbackItem extends Omit<
  FeedbackSubmissionResponse,
  "search_answer_profile_id" | "source_surface"
> {
  search_answer_profile_id: string | null;
  source_surface: FeedbackSourceSurface | null;
  created_at: string;
}

export interface FeedbackCitationSnapshot {
  document_id: string;
  chunk_id: string;
  file_name: string | null;
  section_title: string | null;
  page_number: number | null;
  content_preview: string | null;
  rerank_score: number | null;
}

export interface FeedbackContentSnapshot {
  question: string;
  /** 回答を生成しない検索（検索結果だけ）では null（#978）。 */
  answer: string | null;
  citations: FeedbackCitationSnapshot[];
}

export interface FeedbackListParams {
  search_answer_profile_id?: string;
  target_type?: FeedbackTargetType;
  rating?: CitationFeedbackRating;
  reason?: CitationFeedbackReason;
  period_days?: number | null;
  q?: string;
  sort?: string;
  order?: "asc" | "desc";
  limit?: number;
  offset?: number;
}

// --- 設定: Chunking アダプター ---
export type ChunkingStrategyName =
  | "structure_aware"
  | "recursive_character"
  | "small_to_big"
  | "markdown_heading"
  | "page_level"
  | "fixed_size"
  | "fixed_delimiter";

// --- 設定: 前処理(Preprocess)アダプター ---
export type PreprocessProfileName =
  | "passthrough"
  | "office_to_pdf"
  | "csv_to_jsonl"
  | "excel_to_jsonl"
  | "word_to_jsonl";

// --- 設定: Guardrail アダプター ---
/** メタデータ/項目抽出のスキーマ定義(取込・検索・回答設定)。 */
export type ExtractionFieldValueType = "string" | "number" | "date" | "bool";

export interface ExtractionFieldDefinition {
  name: string;
  description: string;
  value_type: ExtractionFieldValueType;
}

/** 検索の絞り込みに使える項目（#549）。 */
export interface SearchExtractionFieldsData {
  fields: ExtractionFieldDefinition[];
}

// --- 設定: OCI config ---

/** API 由来のエラー。`messages` は日本語のユーザー向け文言。 */
/** 入力項目に結び付く API の問題（JSON Pointer と表示文言）。 */
export interface ApiFieldError {
  pointer: string;
  message: string;
  /** 入力の検証エラー（422）の Pydantic の種別と技術的な原文（「詳細」に出す。#1065）。 */
  code?: string;
  raw_location?: string;
  raw_message?: string;
}

export interface ApiErrorDetails {
  /** 機械判定用のエラーコード（共通認証・ユーザー / ロール操作の `error_code`）。 */
  errorCode?: string;
  fieldErrors?: ApiFieldError[];
  requestId?: string;
  /** 応答が届かなかった失敗（timeout・通信断）の `ApiTransportError`（#906）。 */
  cause?: ApiTransportError;
  /**
   * 「詳細」に足す技術的な項目（stream の失敗の trace_id・エラーの種類・工程・理由など。#2023）。
   * HTTP ステータス・エラーコード・request ID の後ろに並べる。
   */
  extraDetails?: ApiErrorDetail[];
}

export class ApiError extends Error implements ApiErrorPresentable {
  readonly status: number;
  readonly messages: string[];
  readonly errorCode?: string;
  readonly fieldErrors: ApiFieldError[];
  readonly requestId?: string;
  readonly extraDetails: ApiErrorDetail[];
  /** 応答に理由がなく、既定の文言（「API エラー (状態コード)」）にしたか。文言の一致で判定しない。 */
  readonly isFallbackMessage: boolean;

  constructor(status: number, messages: string[], details: ApiErrorDetails = {}) {
    const isFallbackMessage = messages.length === 0;
    const resolved = isFallbackMessage
      ? [t("common.apiError", { status })]
      : messages;
    super(resolved[0], details.cause ? { cause: details.cause } : undefined);
    this.name = "ApiError";
    this.status = status;
    this.messages = resolved;
    this.isFallbackMessage = isFallbackMessage;
    this.errorCode = details.errorCode;
    this.fieldErrors = details.fieldErrors ?? [];
    this.requestId = details.requestId;
    this.extraDetails = (details.extraDetails ?? []).filter((item) => item.value.trim());
  }

  /** 失敗の面の要約と「詳細」（共通の `ApiErrorBanner` / `presentApiError`。#906）。 */
  toApiErrorPresentation(labels?: ApiErrorDetailLabels): ApiErrorPresentation {
    // 理由の無い応答の代用の文（「API エラー (状態コード)」）は要約にしない。要約は画面の既定の文になり、状態コードは
    // 「詳細」にだけ出る（要約と詳細で同じ値を二重に出さない。messaging.md §10.3 の 4。#6223）。
    const presentation = httpApiErrorPresentation(
      this.isFallbackMessage ? { ...this, messages: [] } : this,
      labels,
    );
    return { ...presentation, details: [...presentation.details, ...this.extraDetails] };
  }
}

/**
 * 応答が届かなかった失敗（timeout・通信断）を `ApiError` にする（#906）。
 *
 * 画面の多くは `error instanceof ApiError ? error.message : 既定の文` で失敗を出すため、`message` を
 * 利用者向けの日本語（何が起きたか + 次の操作）にした `ApiError` で投げる。ブラウザの英語の文
 * （`Failed to fetch` など）は `cause` の `ApiTransportError` に残し、`ApiErrorBanner` の「詳細」にだけ出す。
 * status は timeout が 408、通信断が 0（応答なし）。
 */
export function apiErrorFromTransport(transport: ApiTransportError): ApiError {
  return new ApiError(transport.kind === "timeout" ? 408 : 0, [transport.message], {
    cause: transport,
  });
}

/**
 * fetch・本文の読み取りが投げた例外が timeout・通信断なら、利用者向けの `ApiError` を返す。
 * 利用者の中止（`AbortError`）などは `null` を返し、呼び出し側はそのまま投げる。stream の直接 fetch も使う。
 */
export function apiErrorFromFetchFailure(
  cause: unknown,
  request: ApiTransportRequest,
): ApiError | null {
  if (cause instanceof ApiError) return cause;
  const transport = toApiTransportError(cause, request);
  return transport ? apiErrorFromTransport(transport) : null;
}

export interface ErrorEnvelope {
  error_messages?: unknown;
  error_code?: unknown;
  problem?: { field_errors?: unknown; request_id?: unknown } | null;
}

export function fieldErrorsOf(value: unknown): ApiFieldError[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const record = item as Record<string, unknown>;
    const { pointer, message } = record;
    if (typeof message !== "string") return [];
    const fieldError: ApiFieldError = { pointer: typeof pointer === "string" ? pointer : "", message };
    for (const key of ["code", "raw_location", "raw_message"] as const) {
      const value = record[key];
      if (typeof value === "string" && value) fieldError[key] = value;
    }
    return [fieldError];
  });
}

/** エラー応答（ApiResponse envelope）から ApiError を作る。stream の直接 fetch も使う。 */
export function apiErrorFromEnvelope(
  status: number,
  envelope: unknown,
  requestId?: string | null,
): ApiError {
  const body = (envelope && typeof envelope === "object" ? envelope : {}) as ErrorEnvelope;
  const messages = Array.isArray(body.error_messages)
    ? body.error_messages.filter((item): item is string => typeof item === "string")
    : [];
  const problemRequestId =
    typeof body.problem?.request_id === "string" ? body.problem.request_id : undefined;
  return new ApiError(status, messages, {
    errorCode: typeof body.error_code === "string" ? body.error_code : undefined,
    fieldErrors: fieldErrorsOf(body.problem?.field_errors),
    requestId: requestId || problemRequestId,
  });
}

/** 状態を変える method のとき Cookie の CSRF token を `X-CSRF-Token` として付けた headers を作る。 */
export function withCsrfHeaders(method: string | undefined, headers?: HeadersInit): Headers {
  const merged = new Headers(headers);
  for (const [name, value] of Object.entries(csrfHeader(method ?? "GET"))) {
    merged.set(name, value);
  }
  return merged;
}

/**
 * 応答の 401 / 403 を共通の認証イベント（ログインへ / 権限なしの画面へ）として通知する。
 * 403 は error_code が経路の権限拒否のときだけ権限なしの画面へ移し、検索・回答プロファイル / KB の範囲外
 * （`RAG_SCOPE_FORBIDDEN`）や権限の付与の制限などは呼び出した画面がその場で表示する（#224）。
 * 本文を読む前に呼ぶ（本文は消費しない）。
 */
export function notifyResponseAuthStatus(res: Response): void {
  void notifyAuthResponse(res);
}

export function runtimeApiTimeoutOverrideMs(): number | null {
  if (typeof window === "undefined") return null;
  const value = Number(
    (window as unknown as { __RAG_API_TIMEOUT_MS__?: string | number })
      .__RAG_API_TIMEOUT_MS__,
  );
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** 応答の本文を envelope にする。成功の応答の読めない本文は投げ（#7961）、失敗の応答は状態コードの文に任せる。 */
function envelopeFromText<T>(text: string, ok: boolean): ApiResponse<T> {
  const empty: ApiResponse<T> = { data: null, error_messages: [], warning_messages: [] };
  if (ok) return (parseSuccessEnvelope(text) as ApiResponse<T> | null) ?? empty;
  try {
    return JSON.parse(text) as ApiResponse<T>;
  } catch {
    return empty;
  }
}

/** 本文の読み取り中の中止・timeout・通信断は、空の成功にせず呼び出し側で失敗にする（#906）。 */
export async function parseEnvelope<T>(res: Response): Promise<ApiResponse<T>> {
  return envelopeFromText<T>(await res.text(), res.ok);
}

export interface RequestOptions {
  timeoutMs?: number;
}

/**
 * ApiResponse エンベロープを取得し、エラー時は ApiError を投げる。
 * Cookie セッションの CSRF header の付与と、401 / 403 の認証イベントの通知もここで行う（#214）。
 */
export async function requestEnvelope<T>(
  path: string,
  init?: RequestInit,
  options: RequestOptions = {},
): Promise<ApiResponse<T>> {
  const timeoutMs =
    runtimeApiTimeoutOverrideMs() ??
    options.timeoutMs ??
    API_REQUEST_TIMEOUT_MS;
  const controller = new AbortController();
  const externalSignal = init?.signal;
  let timedOut = false;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;

  const abortFromExternal = () => controller.abort(externalSignal?.reason);
  if (externalSignal?.aborted) {
    abortFromExternal();
  } else {
    externalSignal?.addEventListener("abort", abortFromExternal, {
      once: true,
    });
  }

  if (timeoutMs > 0) {
    timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  const headers = withCsrfHeaders(init?.method, init?.headers);
  if (!headers.has("Accept")) headers.set("Accept", "application/json");

  try {
    // 送る URL には配信の base を付ける（`/rag/` の下で配信するとき。#1316）。エラーの表示の path は付けない。
    const res = await fetch(appPath(path), {
      ...init,
      credentials: "same-origin",
      signal: controller.signal,
      headers,
    });
    const envelope = await parseEnvelope<T>(res);
    if (!res.ok) {
      const error = apiErrorFromEnvelope(res.status, envelope, res.headers.get("X-Request-ID"));
      // 本文は読み終えているので、読み取った error_code で通知する（#224）。
      notifyAuthStatus(res.status, error.requestId, error.errorCode);
      throw error;
    }
    return envelope;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    const request = { method: (init?.method ?? "GET").toUpperCase(), path, timeoutMs };
    if (timedOut) {
      throw apiErrorFromTransport(new ApiTransportError("timeout", request, error));
    }
    if (isAbortError(error)) throw error;
    throw apiErrorFromFetchFailure(error, request) ?? error;
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
    externalSignal?.removeEventListener("abort", abortFromExternal);
  }
}

/** ApiResponse を展開し data のみ返す。エラー時は ApiError を投げる。 */
export async function request<T>(
  path: string,
  init?: RequestInit,
  options: RequestOptions = {},
): Promise<T> {
  const envelope = await requestEnvelope<T>(path, init, options);
  return envelope.data as T;
}

/** 成功しても warning_messages を返す API 用。data オブジェクトへ `warning_messages` を併設して返す。 */
export async function requestDegradable<T extends object>(
  path: string,
  init?: RequestInit,
  options: RequestOptions = {},
): Promise<Degradable<T>> {
  const envelope = await requestEnvelope<T>(path, init, options);
  return {
    ...(envelope.data as T),
    warning_messages: envelope.warning_messages ?? [],
  };
}

/** アップロードの送信済みバイト数（multipart の本文全体に対する値）。 */
export interface UploadTransferProgress {
  loaded: number;
  total: number;
}

/**
 * 文書アップロード用の multipart 送信（#306）。
 *
 * `fetch` では送信（request body）の進み具合を取れないため、XHR の `upload.onprogress` で送信済みの
 * バイト数を通知する。CSRF header・401 / 403 の認証イベント・エラーの ApiError 化は `requestEnvelope` と
 * 同じにする。大きなファイルの送信・保存は既定の 30 秒を超えるため、時間では打ち切らない（#280。途中で
 * 打ち切ると、backend では保存済みなのに画面は失敗と表示し、再送で同じ文書が二重に登録される）。
 *
 * `signal` で中止できるのは本文を送り終えるまで（`AbortError`）。送り終えた後は、止めてもサーバーが保存を続けるので、
 * 中止せずに応答を待ち、保存されたかどうかを確かな結果で返す（#7985）。
 */
export function requestUpload<T>(
  path: string,
  body: FormData,
  onUploadProgress?: (progress: UploadTransferProgress) => void,
  signal?: AbortSignal,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    signal?.throwIfAborted();
    const xhr = new XMLHttpRequest();
    xhr.open("POST", appPath(path));
    const headers = withCsrfHeaders("POST");
    if (!headers.has("Accept")) headers.set("Accept", "application/json");
    headers.forEach((value, name) => xhr.setRequestHeader(name, value));
    let bodySent = false;
    xhr.upload.addEventListener("load", () => {
      bodySent = true;
    });
    signal?.addEventListener("abort", () => {
      if (!bodySent) xhr.abort();
    }, { once: true });
    if (onUploadProgress) {
      xhr.upload.addEventListener("progress", (event) => {
        if (event.lengthComputable && event.total > 0) {
          onUploadProgress({ loaded: event.loaded, total: event.total });
        }
      });
    }
    xhr.addEventListener("load", () => {
      const ok = xhr.status >= 200 && xhr.status < 300;
      let envelope: ApiResponse<T>;
      try {
        envelope = envelopeFromText<T>(xhr.responseText, ok);
      } catch (cause) {
        reject(cause);
        return;
      }
      if (!ok) {
        const error = apiErrorFromEnvelope(
          xhr.status,
          envelope,
          xhr.getResponseHeader("X-Request-ID"),
        );
        notifyAuthStatus(xhr.status, error.requestId, error.errorCode);
        reject(error);
        return;
      }
      resolve(envelope.data as T);
    });
    // 接続の失敗は fetch の通信断と同じく、利用者向けの文の ApiError にする（#906）。
    xhr.addEventListener("error", () =>
      reject(
        apiErrorFromTransport(
          new ApiTransportError(
            "network",
            { method: "POST", path },
            new TypeError("upload request failed"),
          ),
        ),
      ),
    );
    xhr.addEventListener("abort", () => reject(new DOMException("upload aborted", "AbortError")));
    xhr.send(body);
  });
}

export function jsonBody(body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

export type GraphExecutedStrategy = "graph" | "traversal" | "browse";

/**
 * 処理の経過の snapshot（共通の span の表を、記録の判定を通して読んだもの。#3226）。`events` は span の段のイベント
 * （未検証の入力）。`dropped_spans` は書けなかった span の数（1 以上のときだけ。「一部の処理だけを記録しています。」）。
 */
export interface TraceSnapshotData {
  events: unknown[];
  dropped_spans?: number | null;
  read_truncated?: boolean;
}

/** 4 画面が使う RAG の API。残り（管理の画面の API）は RAG の `lib/api.ts` が足す。 */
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
    /** 公開中の Graph が無いナレッジベースを含んだ（#7672）。 */
    unbuilt?: boolean;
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

export const api = {
  getDocumentCitationChunk: (id: string, chunkId: string) =>
    request<CitationChunk>(`/api/documents/${encodeURIComponent(id)}/chunks/${encodeURIComponent(chunkId)}`),
  getDocument: (id: string) =>
    request<DocumentDetail>(`/api/documents/${encodeURIComponent(id)}`),
  getDocumentContentSummary: (id: string) =>
    request<DocumentContentSummaryState>(`/api/documents/${encodeURIComponent(id)}/summary`),
  /** 文書全体の要約を作り直す（LLM を 1 回呼ぶ。失敗の理由は応答の `summary.failure_code`）。 */
  regenerateDocumentContentSummary: (id: string) =>
    request<DocumentContentSummaryState>(`/api/documents/${encodeURIComponent(id)}/summary`, {
      method: "POST",
    }),
  listDocumentRecipes: (id: string) =>
    request<DocumentRecipeView[]>(
      `/api/documents/${encodeURIComponent(id)}/recipes`,
    ),
  documentReader: (id: string, chunkId: string, input: EvidenceReadingInput, signal: AbortSignal) => {
    const search = new URLSearchParams({ chunk_id: chunkId, ...input });
    return request<EvidenceReadingWindow>(`/api/documents/${encodeURIComponent(id)}/reader?${search}`, { signal });
  },
  documentRecipeReader: (id: string, recipeId: string, revision: string, elementId: string | null, elementIds: readonly string[], input: EvidenceReadingInput, signal: AbortSignal) => {
    const search = new URLSearchParams({expected_revision:revision});
    if(elementId) search.set("element_id",elementId);
    for(const value of elementIds) search.append("element_ids",value);
    for(const [key,value] of Object.entries(input)) if(value !== undefined) search.set(key,String(value));
    return request<EvidenceReadingWindow>(`/api/documents/${encodeURIComponent(id)}/recipes/${encodeURIComponent(recipeId)}/reader?${search}`,{signal});
  },
  documentTextWindow: (id: string, recipeId: string | null, body: { offset: number; limit: number; variant: string; focus?: string | null; element_id?: string | null; element_ids?: readonly string[]; section_id?: string | null }, signal: AbortSignal) =>
    request<{ text: string; offset: number; total: number; limit: number; highlights?: [number, number][]; revision?: string; previous_offset?: number | null; next_offset?: number | null }>(`/api/documents/${encodeURIComponent(id)}${recipeId ? `/recipes/${encodeURIComponent(recipeId)}` : ""}/text-window`, { ...jsonBody(body), signal }),
  listDocumentCategories: () => request<DocumentCategory[]>("/api/document-categories"),
  /** 渡した文書のうち、分類の条件（検索の `filters` と同じ形）に合わないもの（#7271）。 */
  documentsOutsideCategories: (documentIds: readonly string[], filters: Partial<Record<string, string>>) =>
    request<{ document_ids: string[] }>("/api/document-categories/outside", {
      ...jsonBody({ document_ids: documentIds, filters }),
      method: "POST",
    }),
  getUploadPolicy: (options: { signal?: AbortSignal } = {}) =>
    request<{ allowed_content_types: string[]; max_bytes: number; max_files: number }>("/api/documents/upload-policy", {
      signal: options.signal,
    }),
  listPersonalDocuments: (params: PersonalDocumentListParams) => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value != null) search.set(key, String(value));
    return request<Page<PersonalDocument>>(`/api/personal-documents?${search}`);
  },
  getPersonalDocument: (id: string) => request<PersonalDocumentDetail>(`/api/personal-documents/${encodeURIComponent(id)}`),
  getPersonalDocumentUsage: () => request<PersonalDocumentUsage>("/api/personal-documents/usage"),
  uploadPersonalDocuments: (files: File[], onUploadProgress?: (progress: UploadTransferProgress) => void) => {
    const form = new FormData();
    for (const file of files) form.append("files", file);
    return requestUpload<PersonalUploadResult>("/api/personal-documents", form, onUploadProgress);
  },
  ingestPersonalDocument: (id: string) =>
    request<IngestionJob>(`/api/personal-documents/${encodeURIComponent(id)}/ingestion`, { method: "POST" }),
  deletePersonalDocument: (id: string) =>
    requestDegradable<DocumentDeleteResult>(`/api/personal-documents/${encodeURIComponent(id)}`, { method: "DELETE" }, { timeoutMs: DOCUMENT_DELETE_TIMEOUT_MS }),
  /** 原本/処理後ファイルの配信 URL（プレビュー/ダウンロード用）。 */
  documentContentUrl: (
    id: string,
    options: {
      variant?: "original" | "prepared";
      disposition?: "inline" | "attachment";
    } = {},
  ) => {
    const search = new URLSearchParams();
    if (options.variant) search.set("variant", options.variant);
    if (options.disposition) search.set("disposition", options.disposition);
    const qs = search.toString();
    return appPath(`/api/documents/${encodeURIComponent(id)}/content${qs ? `?${qs}` : ""}`);
  },
  documentRecipeContentUrl: (
    id: string,
    recipeId: string,
    options: {
      variant?: "original" | "prepared";
      disposition?: "inline" | "attachment";
      /** 引用の版（処理後のファイルをその版のものにする。#4168）。 */
      chunkSetId?: string | null;
    } = {},
  ) => {
    const search = new URLSearchParams();
    if (options.variant) search.set("variant", options.variant);
    if (options.disposition) search.set("disposition", options.disposition);
    if (options.chunkSetId) search.set("chunk_set_id", options.chunkSetId);
    const qs = search.toString();
    return appPath(
      `/api/documents/${encodeURIComponent(id)}/recipes/${encodeURIComponent(
        recipeId,
      )}/content${qs ? `?${qs}` : ""}`,
    );
  },
  getDocumentPreviewSource: (id: string, recipeId: string, chunkSetId: string) =>
    request<DocumentPreviewSource>(
      `/api/documents/${encodeURIComponent(id)}/recipes/${encodeURIComponent(recipeId)}/preview-source?${new URLSearchParams({ chunk_set_id: chunkSetId })}`,
    ),
  /** PDF をページ画像で表示するためのページ一覧（bbox の強調を重ねる。#349）。 */
  getDocumentPreviewPages: (
    id: string,
    options: {
      recipeId?: string | null;
      variant?: "original" | "prepared";
      chunkSetId?: string | null;
    } = {},
  ) => {
    const search = new URLSearchParams();
    if (options.variant) search.set("variant", options.variant);
    if (options.recipeId && options.chunkSetId) search.set("chunk_set_id", options.chunkSetId);
    const qs = search.toString();
    return request<DocumentPreviewPages>(
      `${documentPreviewPagesBase(id, options.recipeId)}${qs ? `?${qs}` : ""}`,
    );
  },
  documentPreviewPageImageUrl: (
    id: string,
    pageNumber: number,
    options: {
      recipeId?: string | null;
      variant?: "original" | "prepared";
      dpi?: number;
      chunkSetId?: string | null;
    } = {},
  ) => {
    const search = new URLSearchParams();
    if (options.variant) search.set("variant", options.variant);
    if (options.dpi) search.set("dpi", String(options.dpi));
    if (options.recipeId && options.chunkSetId) search.set("chunk_set_id", options.chunkSetId);
    const qs = search.toString();
    return appPath(`${documentPreviewPagesBase(id, options.recipeId)}/${pageNumber}${qs ? `?${qs}` : ""}`);
  },
  // 検索の絞り込みに使える項目（選んだ検索・回答プロファイルの KB の定義の和集合。#549）。
  getSearchExtractionFields: (searchAnswerProfileId: string) =>
    request<SearchExtractionFieldsData>(
      `/api/search/extraction-fields?${new URLSearchParams({
        search_answer_profile_id: searchAnswerProfileId,
      }).toString()}`,
    ),

  // 検索・回答プロファイル(Search Answer Profile)
  listSearchAnswerProfiles: (
    params: {
      status?: SearchAnswerProfileStatus;
      q?: string;
      sort?: string;
      order?: "asc" | "desc";
      limit?: number;
      offset?: number;
    } = {},
  ) => {
    const search = new URLSearchParams();
    if (params.status) search.set("status", params.status);
    if (params.q) search.set("q", params.q);
    if (params.sort) search.set("sort", params.sort);
    if (params.order) search.set("order", params.order);
    if (params.limit != null) search.set("limit", String(params.limit));
    if (params.offset != null) search.set("offset", String(params.offset));
    const qs = search.toString();
    return request<Page<SearchAnswerProfileSummary>>(
      `/api/search-answer-profiles${qs ? `?${qs}` : ""}`,
    );
  },

  /** 資料を選んで検索し直す面で、一度に選べる資料の数の上限（#5981・#6053）。 */
  getFileScopeLimits: () => request<{ selection_limit: number }>("/api/search/file-scope"),
  /** RAG 検索の実行（配信の `run` の trace_id）の処理の経過（実行中は表を実行の id で引く。#3226）。 */
  getSearchRunTrace: (runId: string, signal?: AbortSignal) =>
    request<TraceSnapshotData>(`/api/search/runs/${encodeURIComponent(runId)}/trace`, { signal }),
  /** RAG 検索の「回答するモデル」（`searchAnswerProfileId` は「既定」のモデルの名前に使う。#7469）。 */
  listSearchAnswerModels: (searchAnswerProfileId: string | null) =>
    request<{ models: ChatModelOption[]; default_model_name: string | null }>(
      `/api/search/models${searchAnswerProfileId ? `?search_answer_profile_id=${encodeURIComponent(searchAnswerProfileId)}` : ""}`
    ),
  submitFeedback: (body: FeedbackRequestBody) =>
    request<FeedbackSubmissionResponse>("/api/feedback", jsonBody(body)),
  getCurrentFeedback: (traceId: string) => {
    const search = new URLSearchParams({ trace_id: traceId });
    return request<CurrentFeedbackItem[]>(
      `/api/feedback/current?${search.toString()}`,
    );
  },
  // 実行の詳細（RAG 検索・Wiki 検索・Graph 検索。#1890）。見え方は backend が決める（system_admin は全員、
  // それ以外は自分が実行した実行だけ。#1889）。
  getRun: (runId: string) =>
    request<RunDetail>(`/api/history/runs/${encodeURIComponent(runId)}`),
  /** 実行の処理の経過（実行の詳細と同じ見え方。共通の span の表の snapshot。#3226）。 */
  getRunTrace: (runId: string, signal?: AbortSignal) =>
    request<TraceSnapshotData>(`/api/history/runs/${encodeURIComponent(runId)}/trace`, { signal }),
};
