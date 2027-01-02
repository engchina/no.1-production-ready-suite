import {
  type RunModelUsageRecord,
  type RunUsageMeasurement,
} from "@production-ready/ui";
import {
  type OntologyGraph,
} from "./ontology/types";


export type JobStatus = "pending" | "running" | "done" | "error";

export type JobStepStatus = "pending" | "running" | "done" | "error" | "skipped";


export interface JobStepData {
  stage: string;
  status: JobStepStatus;
  elapsed_ms?: number | null;
  /** 段階の開始・終了の時刻（ISO 8601。#1145。古いジョブには無い）。 */
  started_at?: string | null;
  finished_at?: string | null;
}


export interface StageTiming {
  stage: string;
  elapsed_ms: number;
}


export interface TimingEnvelope {
  created_at: string;
  started_at?: string | null;
  finished_at?: string | null;
  elapsed_ms?: number | null;
  stage_timings: StageTiming[];
}


/** 表・ビュー・列に付いた Oracle の annotation（#6355）。 */
export interface SchemaAnnotation {
  name: string;
  value: string;
}


export type ColumnSamplingStatus =
  | "sampled"
  | "pii"
  | "excluded"
  | "unsampled_type"
  | "empty"
  | "failed"
  | "not_profiled";


export type ColumnSamplingOverride = "include" | "exclude";


/** 列の値の採取の結果（#6355）。`sampled` の列だけ値の例を持つ。 */
export interface SchemaColumnProfile {
  sampling: ColumnSamplingStatus;
  pii_category?: string;
  pii_source?: "" | "rules" | "llm";
  sampling_override?: ColumnSamplingOverride | null;
  distinct_ratio?: number | null;
  is_unique?: boolean | null;
  /** 値の例が、この列の全部の異なる値か。 */
  complete_values?: boolean;
  value_format?: string;
  mixed_date_formats?: string[];
}


export interface SchemaColumn {
  column_name: string;
  logical_name: string;
  data_type: string;
  nullable: boolean;
  comment: string;
  sample_values: string[];
  /** 列に関連付いた SQL ドメイン(OWNER.NAME)。SQL ドメインに対応したバージョンの dictionary から取得。無ければ空。 */
  domain_name?: string;
  annotations?: SchemaAnnotation[];
  profile?: SchemaColumnProfile | null;
}


export interface SchemaTable {
  table_name: string;
  qualified_name?: string;
  logical_name: string;
  owner: string;
  table_type: string;
  comment: string;
  row_count?: number | null;
  columns: SchemaColumn[];
  constraints: string[];
  constraint_details?: Array<{
    constraint_name: string;
    constraint_type: "P" | "R" | "U" | "C";
    owner?: string;
    table_name: string;
    columns: string[];
    referenced_owner?: string | null;
    referenced_table?: string | null;
    referenced_columns: string[];
    delete_rule?: string;
    status?: string;
    deferrable?: string;
  }>;
}


export interface SchemaCatalog {
  refreshed_at: string;
  schema_fingerprint?: string;
  tables: SchemaTable[];
  current_owner?: string;
  excluded_oracle_maintained_count?: number;
  view_dependencies?: Array<{
    owner?: string;
    view_name: string;
    referenced_owner?: string;
    referenced_name: string;
    referenced_type?: string;
  }>;
}


export interface AllowedObjects {
  table_names: string[];
  columns: Record<string, string[]>;
}


export interface ProfileSelectAiConfig {
  profile_name: string;
  previous_profile_name?: string;
  region: string;
  model: string;
  embedding_model: string;
  max_tokens: number;
  enforce_object_list: boolean;
  comments: boolean;
  annotations: boolean;
  constraints: boolean;
  role: string;
  additional_instructions: string;
}


export interface Nl2SqlProfile {
  id: string;
  name: string;
  category?: string;
  description: string;
  allowed_tables: string[];
  allowed_views: string[];
  glossary: Record<string, string>;
  sql_rules: string[];
  default_row_limit: number;
  safety_policy: string;
  few_shot_examples: Array<Record<string, string>>;
  select_ai_config: ProfileSelectAiConfig;
  /**
   * 回答前の確認（#1839）の方針。`confirm` は曖昧な質問を確認してから SQL を生成し、`assume` は確認せずに
   * 前提を示して生成する（Agent のチャットと MCP。SQL 生成の画面は使わない）。
   */
  clarification_policy?: ClarificationPolicy;
  /** 確認の上限（往復。最初の確認を 1 回目に数える）。1〜6 回（#6455）。 */
  clarification_max_rounds?: number;
  archived: boolean;
  object_scope_version?: number;
  version?: number;
  etag?: string;
  updated_at?: string;
}


/**
 * 公開版のオントロジーが今の範囲で使えるか（SQL 生成と同じ照合。#7701）。
 * changed = 公開の後に範囲が変わって使えない / unresolved = 使えるか確定できない。
 */
export type OntologyPublicationStatus = "none" | "current" | "changed" | "unresolved";

export interface ProfileSummary {
  id: string;
  name: string;
  category: string;
  description: string;
  archived: boolean;
  allowed_table_count: number;
  allowed_view_count: number;
  glossary_count: number;
  few_shot_count: number;
  version: number;
  etag: string;
  updated_at: string;
  ontology_status?: OntologyPublicationStatus;
}


export interface ProfileSummaryPage {
  items: ProfileSummary[];
  next_cursor: string | null;
  total: number;
  change_token: number;
}


export interface ProfileUsageContext {
  id: string;
  name: string;
  category: string;
  description: string;
  allowed_tables: string[];
  allowed_views: string[];
  /** 回答前の確認の方針（#1839）。`assume` なら Agent のチャットと MCP は確認事項を聞かずに作る。 */
  clarification_policy?: ClarificationPolicy;
  archived: boolean;
  object_scope_version: number;
  version: number;
  etag: string;
  updated_at: string;
}


export interface SchemaCatalogHead {
  catalog_version: number;
  schema_fingerprint: string;
  refreshed_at: string;
  object_count: number;
  column_count: number;
  change_token: number;
  etag: string;
}


export interface SchemaObjectSummary {
  owner: string;
  object_name: string;
  object_type: string;
  logical_name: string;
  comment: string;
  row_count?: number | null;
  column_count: number;
  last_ddl_at: string;
}


export interface SchemaObjectPage {
  items: SchemaObjectSummary[];
  next_cursor: string | null;
  total: number | null;
  table_count?: number;
  view_count?: number;
  counts_included?: boolean;
  catalog_version: number;
}


export interface SchemaObjectDetail {
  table: SchemaTable;
  dependencies: NonNullable<SchemaCatalog["view_dependencies"]>;
  catalog_version: number;
  etag: string;
}


export type SchemaRefreshJobStatus = "pending" | "running" | "done" | "error";

export type SchemaRefreshJobMode = "full" | "targeted";


export interface SchemaRefreshTargetObject {
  owner: string;
  object_name: string;
  object_type?: "table" | "view" | "materialized_view" | "unknown";
  expected_state?: "present" | "absent" | "unknown";
}


export interface SchemaRefreshJob {
  job_id: string;
  status: SchemaRefreshJobStatus;
  mode?: SchemaRefreshJobMode;
  source?: string;
  target_objects?: SchemaRefreshTargetObject[];
  requires_full_refresh?: boolean;
  created_at: string;
  started_at?: string | null;
  finished_at?: string | null;
  worker_id?: string;
  heartbeat_at?: string | null;
  lease_expires_at?: string | null;
  attempt?: number;
  phase?: "queued" | "scanning" | "fetching" | "persisting" | "done";
  processed_objects?: number;
  total_objects?: number;
  scanned_objects: number;
  changed_objects: number;
  deleted_objects: number;
  catalog_version: number;
  error_code: string;
}


export interface SchemaRefreshActiveJobData {
  active_job: SchemaRefreshJob | null;
}


/** 回答前の確認の方針（#1839）。 */
export type ClarificationPolicy = "confirm" | "assume";


/**
 * offset 型の一覧の 1 ページ（backend の `pr_backend_core.schemas.Page`。#1891）。任意のページへ移れる一覧
 * （共通の `OffsetPagination`）で使う。
 */
export interface OffsetPage<T> {
  items: T[];
  /** 絞り込みを適用した全件。 */
  total: number;
  limit: number;
  offset: number;
  has_next: boolean;
}


export interface RewriteData {
  original_question: string;
  rewritten_question: string;
  source: string;
  model: string;
  warnings: string[];
}


export interface SafetyReport {
  is_safe: boolean;
  is_select_only: boolean;
  row_limit_applied: number;
  blocked_reason: string;
  warnings: string[];
  referenced_tables: string[];
  referenced_columns: string[];
  /** 安全性の確認をしたか。Select AI の SQL は省略する（#1523）。旧い結果には無い。 */
  safety_checked?: boolean;
  /** 安全性の確認を省略した理由（省略しなかったときは空）。 */
  safety_check_skip_reason?: string;
}


export interface QueryResults {
  /** 列の情報。`data_type` は日付・日時の列だけに入る（ほかは空）。 */
  column_metadata?: { name: string; data_type?: string }[];
  columns: string[];
  rows: Array<Record<string, unknown>>;
  total: number;
  returned_count?: number | null;
  has_more?: boolean;
  truncated?: boolean;
  execution_context?: "deterministic" | "oracle_data_plane" | "deepsec_data_plane" | "admin_control_plane";
  vpd_context_enforced?: boolean;
}


export interface Nl2SqlQuestionInterpretation {
  available: boolean;
  source: string;
  original_question: string;
  rewritten_question: string;
  profile_id: string;
  profile_name: string;
  profile_category?: string;
  target_objects: string[];
  filters: string[];
  group_by: string[];
  order_by: string[];
  aggregations: string[];
  row_limit?: number | null;
  confidence: number;
  warnings: string[];
}


export interface Nl2SqlSqlInterpretation {
  available: boolean;
  source: string;
  summary: string;
  statement_type: string;
  tables: string[];
  columns: string[];
  joins: string[];
  filters: string[];
  aggregations: string[];
  group_by: string[];
  order_by: string[];
  limit?: number | null;
  /** 生成 SQL を業務向けに説明する決定論の処理手順(処理手順を表示 ON のとき非空)。 */
  logical_steps?: string[];
  /** 同じ処理手順を業務者向け/技術者向けで併記した構造化版。 */
  logical_step_details?: Nl2SqlLogicalStep[];
  semantic_graph: Record<string, unknown>;
  warnings: string[];
}


/** 処理手順 1 件の業務者向け(business)/技術者向け(technical)併記。 */
export interface Nl2SqlLogicalStep {
  kind?: string;
  business?: string;
  technical?: string;
}


/** SQL 論理構造 1 項目の業務者向け/技術者向け併記。 */
export interface Nl2SqlLogicalStructureItem {
  kind?: string;
  business?: string;
  technical?: string;
}


export interface Nl2SqlInterpretationArtifact {
  available: boolean;
  question: Nl2SqlQuestionInterpretation;
  sql: Nl2SqlSqlInterpretation;
  ontology_graph?: OntologyGraph | null;
  /** use_ontology_context のエコー。false のとき Ontology 接地確認を表示しない(未指定は互換で表示)。 */
  ontology_grounding_enabled?: boolean;
  /**
   * 接地確認を有効にしたが行わなかった理由。"no_published_ontology" は業務プロファイルに公開された
   * オントロジーが無いこと(ジョブはその場で同期・構築しない。#1168)。空・未指定は接地確認をした。
   */
  ontology_grounding_skip_reason?: "" | "no_published_ontology";
  warnings: string[];
}


export interface Nl2SqlShowPromptArtifact {
  available: boolean;
  action: string;
  prompt: string;
  unavailable_reason: string;
  warnings: string[];
}


export interface Nl2SqlResult {
  history_id?: string;
  engine_meta: Record<string, unknown>;
  original_question: string;
  rewritten_question: string;
  generated_sql: string;
  executable_sql: string;
  explanation: string;
  safety: SafetyReport;
  /** 説明の文の安全チェック（OCI Guardrails）の警告（伏せた・止めた。#5063）。 */
  guardrail_warnings?: string[];
  recommendations: string[];
  repaired_sql: string;
  optimization_hints: string[];
  results: QueryResults;
  timing: TimingEnvelope;
  interpretation?: Nl2SqlInterpretationArtifact | null;
  show_prompt?: Nl2SqlShowPromptArtifact | null;
  /** 回答の注意書き（システム設定の文。SQL を実行して答えた job だけ。#2405）。 */
  notice?: string | null;
}


export interface GeneratedSqlPanelData {
  engine_meta: Record<string, unknown>;
  generated_sql: string;
  executable_sql: string;
  explanation: string;
  safety: SafetyReport;
  recommendations: string[];
  repaired_sql: string;
  optimization_hints: string[];
  rewritten_question: string;
  interpretation?: Nl2SqlInterpretationArtifact | null;
  show_prompt?: Nl2SqlShowPromptArtifact | null;
}


export interface PreviewData {
  sql: string;
  is_safe: boolean;
  row_limit: number;
  note: string;
  engine_meta: Record<string, unknown>;
  rewritten_question: string;
  executable_sql: string;
  safety?: SafetyReport | null;
  recommendations: string[];
  repaired_sql: string;
  optimization_hints: string[];
  timing?: TimingEnvelope | null;
}


export interface JobCreateData {
  job_id: string;
  status: JobStatus;
  created_at: string;
  steps: JobStepData[];
}


export interface JobData {
  /**
   * 処理の経過の trace id（#3226 の案 A）。span は共通の span の表にあり、処理の経過は
   * `GET /api/nl2sql/jobs/{job_id}/trace` で読む。worker が受け取る前は空。
   */
  trace_id?: string;
  /** 書けなかった span の数（1 以上なら「一部の処理だけを記録しています」）。 */
  trace_dropped_spans?: number;
  job_id: string;
  question?: string;
  /** 回答前の確認で確かめた質問の文（反映したジョブだけ。#1442）。 */
  requirement_question?: string;
  profile_id?: string;
  status: JobStatus;
  created_at: string;
  started_at?: string | null;
  finished_at?: string | null;
  elapsed_ms?: number | null;
  result?: Nl2SqlResult | null;
  error_message?: string | null;
  /** 機械判定用の失敗分類(例: SCHEMA_CATALOG_EMPTY)。表示は error_message が正本。 */
  error_code?: string | null;
  /** 失敗の技術的な詳細（例外・Oracle のエラーの元の文）。画面は「詳細」に畳んで出す（#1072）。 */
  error_detail?: string | null;
  warning_message?: string | null;
  timing?: TimingEnvelope | null;
  steps: JobStepData[];
  /**
   * 実行の回数（worker が claim するたびに増える。0 は未着手）。lease の切れたジョブを別の実行が引き継ぐと
   * 段階は初めからになる（#1358）。
   */
  attempt?: number;
}


export interface HistoryItem {
  /** 実行したジョブと処理の経過の trace id（#3226 の案 A。処理の経過は `GET /api/nl2sql/history/{id}/trace`）。 */
  job_id?: string;
  trace_id?: string;
  trace_dropped_spans?: number;
  generation_only?: boolean;
  id: string;
  question: string;
  generated_sql: string;
  created_at: string;
  elapsed_ms?: number | null;
  generation_elapsed_ms?: number | null;
  stage_timings?: StageTiming[];
  feedback_rating?: "good" | "bad" | null;
  /** Agent のチャットの回答への評価なら、NL2SQL の結果の使い方（#7352）。 */
  feedback_agent_answer?: "as_is" | "rewritten" | "combined" | null;
  profile_id: string;
  profile_name: string;
  profile_category?: string;
  rewritten_question: string;
  executable_sql: string;
  safety_is_safe: boolean;
  result_row_count: number;
  result_columns: string[];
  feedback_comment: string;
  feedback_updated_at?: string;
  admin_feedback_rating?: FeedbackRating | null;
  admin_feedback_content?: string;
  admin_feedback_updated_at?: string;
  /** 実行した人（executor）。 */
  actor_user_uuid?: string;
  /** system_admin の応答だけに入るログイン ID・表示名（#1696）。 */
  actor_login_user_id?: string;
  actor_display_name?: string;
  /** 見ている利用者が実行した行か（#1954）。 */
  executed_by_me?: boolean;
  /** 実行した人の表示名（見る人を問わず入る。引けなければ空。#1954）。 */
  executor_display_name?: string;
  /** 実行のきっかけ（画面は空、MCP の入口は `mcp`、Agent の品質評価の Run は `evaluation`。#1986）。 */
  run_source?: "" | "mcp" | "evaluation";
  /** MCP の呼び出し元（外部の MCP クライアントの API キーの名前・Agent の Run の ID。#1986）。 */
  api_key_name?: string;
  agent_run_id?: string;
  /** 種類（SQL 生成 / MCP / 品質評価。きっかけで backend が決める。#1955・#1986）。 */
  kind?: "query" | "mcp" | "evaluation" | null;
  /**
   * SQL を実行せずに終わった行の理由。空・無しは SQL を実行した行。停止（#3348）と、MCP の SQL の生成前の確認で
   * SQL を作らずに終えた行（確認待ち・回答不可。#6030）は SQL・実行結果・評価を持たない。
   */
  run_status?: "" | "cancelled" | "needs_clarification" | "unanswerable";
  /** SQL を作ったが、実行に失敗した（#7353）。 */
  execution_failed?: boolean;
  /** 取り消した人と入口（停止の行だけ。backend の `HistoryCancellation`。#3348）。 */
  cancellation?: HistoryCancellation | null;
  /**
   * 実行のモデルの呼び出しの回数と利用量（ジョブの中の LLM の呼び出し。3 製品で共通の形。#3543）。この機能より前の行は
   * null（「未計測」。0 にしない）。Select AI の DB の中の呼び出しは数を作らず `unmeasured_sources` に出る。
   */
  usage?: RunModelUsageRecord | null;
  /** 一覧の「token」の列: 合計の token と計測の状態（記録の無い行はどちらも null）。 */
  total_tokens?: number | null;
  usage_measurement?: RunUsageMeasurement | null;
}


/** 実行履歴の「取消」（API キーの名前は見ている利用者が見られるキーだけ。見られなければ空。#3348）。 */
export interface HistoryCancellation {
  via: "screen" | "mcp" | "agent_run";
  /** 取り消した人を記録しているか（認証無効の期間の取消は false）。 */
  actor_recorded: boolean;
  /** 取り消した人の表示名（引けない利用者〔削除済み〕・記録の無い取消は空）。 */
  actor_display_name: string;
  by_me: boolean;
  api_key_name: string;
}


export interface HistoryData extends OffsetPage<HistoryItem> {
  /** 絞り込み（検索語・状態・種類・期間・実行者）の前の全件（「N 件（全 M 件）」。#1891・#1954）。 */
  unfiltered_total: number;
  /** 他の人が実行した行が見えるか（「実行者」の列と絞り込みを出す。#1955）。 */
  others_visible?: boolean;
  /** 種類の既定（品質評価以外）で見える行が 0 件のときだけ、隠している品質評価の行の数（空の状態の案内。#1986）。 */
  hidden_evaluation_total?: number;
}


export type FeedbackRating = "good" | "bad";


export interface FeedbackData {
  history_id: string;
  rating: FeedbackRating;
  saved: boolean;
  comment: string;
  feedback_content: string;
}


export interface ReverseSqlData {
  question: string;
  explanation: string;
  referenced_tables: string[];
  sql_structure?: string;
  logical_structure?: string;
  logical_structure_items?: Nl2SqlLogicalStructureItem[];
  logical_steps?: string[];
  logical_step_details?: Nl2SqlLogicalStep[];
  source?: string;
  warnings?: string[];
}


/** Select AI の Credential の事前条件（`GET /api/nl2sql/select-ai/credential-readiness`。#1683 / #1688）。 */
export interface SelectAiCredentialReadinessData {
  /** Oracle runtime で Credential 名が設定されているときだけ true。 */
  credential_required: boolean;
  credential_name: string;
  /** USER_CREDENTIALS で確かめた結果。確かめられなかったときは null。 */
  credential_exists: boolean | null;
}


export interface DbAdminStatementResult {
  index: number;
  statement_type: string;
  status: string;
  sql: string;
  row_count?: number | null;
  message: string;
  elapsed_ms: number;
  error_message: string;
  error_code?: string;
}


export type SampleDataset = "hr" | "sales" | "inquiries";


export interface SampleDataMutationData {
  dataset?: SampleDataset;
  operation: string;
  step: "tables" | "views" | "data" | "all";
  runtime: string;
  executed: boolean;
  objects: string[];
  statements: DbAdminStatementResult[];
  warnings: string[];
  profile_id: string;
  schema_refresh_job_id?: string;
  schema_refresh_required?: boolean;
  schema_refresh_reason_code?: string;
  timing: TimingEnvelope;
}
