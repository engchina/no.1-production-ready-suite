import {
  type ChatHistoryMatch,
  type ChatModelOption,
} from "@production-ready/ui";
import {
  type ProfileSelectAiConfig,
  type ClarificationPolicy,
  type Nl2SqlProfile,
  type OffsetPage,
  type HistoryItem,
  type FeedbackRating,
  type SafetyReport,
  type TimingEnvelope,
  type SchemaColumn,
  type QueryResults,
  type DbAdminStatementResult,
  type SampleDataset,
  type SchemaTable,
  type SchemaAnnotation,
  type ColumnSamplingOverride,
} from "@production-ready/system-settings/sql-screens/types";

export {
  type SchemaAnnotation,
  type ColumnSamplingOverride,
  type SchemaColumn,
  type SchemaTable,
  type ProfileSelectAiConfig,
  type Nl2SqlProfile,
  type ProfileSummary,
  type ProfileSummaryPage,
  type SchemaObjectSummary,
  type SchemaObjectPage,
  type SchemaRefreshJob,
  type ClarificationPolicy,
  type QueryResults,
  type PreviewData,
  type HistoryItem,
  type FeedbackRating,
  type DbAdminStatementResult,
  type SampleDataset,
  type SampleDataMutationData,
} from "@production-ready/system-settings/sql-screens/types";


export interface SchemaOwnerSummary {
  owner: string;
  is_current: boolean;
  table_count: number;
  view_count: number;
}


export interface SchemaOwnersData {
  current_owner: string;
  owners: SchemaOwnerSummary[];
  excluded_oracle_maintained_count: number;
}


export interface SelectAiRequestOverrides {
  role: string;
  additional_instructions: string;
}


export interface ProfileUpsertPayload {
  name: string;
  category?: string;
  description?: string;
  allowed_tables: string[];
  allowed_views: string[];
  glossary?: Record<string, string>;
  sql_rules?: string[];
  default_row_limit?: number;
  safety_policy: string;
  few_shot_examples?: Array<Record<string, string>>;
  select_ai_config: ProfileSelectAiConfig;
  clarification_policy: ClarificationPolicy;
  clarification_max_rounds: number;
}


export interface ProfileLearningMaterialImportData {
  profile_id: string;
  profile_name: string;
  mode: string;
  imported_terms: number;
  imported_rules: number;
  imported_examples: number;
  skipped_count: number;
  warnings: string[];
  profile: Nl2SqlProfile;
}


export interface LegacyLearningMaterialData {
  glossary: Record<string, string>;
  rules: string[];
  warnings?: string[];
}


/** 会話の履歴の 1 ページ。`history_days` は一覧を絞った期間（最後の更新が直近 N 日。0 は絞らない。#2340）。 */
export interface ChatHistoryOffsetPage<T> extends OffsetPage<T> {
  history_days?: number;
}


export interface FeedbackListItem extends HistoryItem {
  /** 管理者レビューの編集の版。保存のときに `If-Match` で送る（#7588）。 */
  admin_review_etag: string;
}


export interface FeedbackListData extends OffsetPage<FeedbackListItem> {
  /** 絞り込み（評価・業務プロファイル・検索語）の前の全件（「N 件（全 M 件）」。#1891）。 */
  unfiltered_total: number;
}


export interface FeedbackClearData {
  history_id: string;
  cleared: boolean;
}


export interface FeedbackVectorEntry {
  history_id: string;
  question: string;
  generated_sql: string;
  profile_id: string;
  profile_name: string;
  profile_category?: string;
  feedback_rating?: FeedbackRating | null;
  feedback_comment: string;
  admin_feedback_rating?: FeedbackRating | null;
  admin_feedback_content?: string;
  admin_feedback_updated_at?: string;
  created_at: string;
}


export interface FeedbackEntriesData {
  items: FeedbackVectorEntry[];
  total: number;
  warnings?: string[];
}


export interface DemoLearningData {
  seeded_history_count: number;
  seeded_feedback_count: number;
  history_ids: string[];
  profile_ids: string[];
  message: string;
}


export type QualityEvaluationStatus =
  | "pending"
  | "running"
  | "completed"
  | "completed_with_errors"
  | "failed"
  | "cancelled";

export type QualityEvaluationVerdict =
  | "correct"
  | "incorrect"
  | "uncertain"
  | "not_analyzed";


/** 評価ケースの Excel の検証の結果（誤りがあれば cases は空）。 */
export interface QualityEvaluationImportResult {
  file_name: string;
  cases: {
    case_no: number;
    case_id: string;
    excel_row: number;
    question: string;
    expected_sql: string;
  }[];
  error_count: number;
  errors: { row: number | null; column: string; message: string }[];
}


export interface QualityEvaluationCapabilities {
  generation: {
    available: boolean;
    reason: string;
  };
  judge: {
    available: boolean;
    reason: string;
    provider: string;
  };
  limits: {
    max_file_bytes: number;
    max_cases: number;
    max_attempts: number;
    min_repeat_count: number;
    max_repeat_count: number;
    attempt_timeout_seconds: number;
  };
}


export interface QualityEvaluationResultSummary {
  total_attempts: number;
  generation_successes: number;
  generation_success_rate: number;
  correct: number;
  incorrect: number;
  uncertain: number;
  not_analyzed: number;
  normalized_sql_consistency: number;
  error_count: number;
}


/** 実行中の 1 つの試行（#2059。試行は上限つきの並行で実行する）。 */
export interface QualityEvaluationRunningAttempt {
  case_no: number;
  case_id: string;
  repetition_no: number;
  started_at: string;
  deadline_at?: string | null;
}


export interface QualityEvaluationJobSummary {
  job_id: string;
  profile_id: string;
  profile_name: string;
  profile_category?: string;
  repeat_count: number;
  case_count: number;
  total_attempts: number;
  completed_attempts: number;
  success_count: number;
  error_count: number;
  status: QualityEvaluationStatus;
  current_case_id: string;
  current_repetition: number;
  current_attempt_started_at?: string | null;
  current_attempt_deadline_at?: string | null;
  /** 実行中の試行（開始の順）。current_* はこのうち最も前に始めた試行（#2059）。 */
  running_attempts?: QualityEvaluationRunningAttempt[];
  /** 試行を同時に実行する数の上限（#2059）。 */
  concurrency?: number;
  /** 結果の集計。終わった評価の詳細だけが持つ。 */
  result_summary?: QualityEvaluationResultSummary | null;
  /** 判定の正解率（正しい ÷ 全試行）。終わっていない・結果が無い評価は null。 */
  correct_rate?: number | null;
  /** 実行した利用者の表示名（記録が無ければ null、削除済みは空）。 */
  actor_display_name?: string | null;
  error_message: string;
  heartbeat_at?: string | null;
  lease_expires_at?: string | null;
  attempt_no: number;
  attempt_timeout_seconds: number;
  created_at: string;
  started_at?: string | null;
  finished_at?: string | null;
  updated_at: string;
}


export type QualityEvaluationJobPage = OffsetPage<QualityEvaluationJobSummary>;


export interface QualityEvaluationJudge {
  verdict: Exclude<QualityEvaluationVerdict, "not_analyzed">;
  confidence: number;
  summary: string;
  differences: string[];
  risks: string[];
  correction_suggestion: string;
}


export interface QualityEvaluationResult {
  result_id: string;
  job_id: string;
  case_no: number;
  case_id: string;
  excel_row: number;
  question: string;
  expected_sql: string;
  repetition_no: number;
  generated_sql: string;
  normalized_sql: string;
  deterministic_analysis: {
    is_safe: boolean;
    is_select_only: boolean;
    safety_checked?: boolean;
    referenced_objects: string[];
    structure_summary: string;
    risk_findings: string[];
  };
  generation_elapsed_ms: number;
  judge_elapsed_ms: number;
  total_elapsed_ms: number;
  verdict: QualityEvaluationVerdict;
  judge?: QualityEvaluationJudge | null;
  generation_error: string;
  judge_error: string;
  created_at: string;
}


export type QualityEvaluationResultPage = OffsetPage<QualityEvaluationResult>;


export interface AnalyzeData {
  safety: SafetyReport;
  explanation: string;
  recommendations: string[];
  executable_sql: string;
  repaired_sql: string;
  optimization_hints: string[];
  structure_summary?: string;
  risk_level?: string;
  statement_type?: string;
  object_names?: string[];
  column_names?: string[];
  conditions?: string[];
  group_by?: string[];
  order_by?: string[];
  risk_findings?: string[];
  repair_candidates?: string[];
  operations?: string[];
  filters?: string[];
  joins?: string[];
  aggregations?: string[];
  llm_enhanced?: boolean;
  llm_warnings?: string[];
}


export interface CommentSuggestion {
  object_name: string;
  object_type: string;
  suggested_comment: string;
}


export interface CommentSuggestionData {
  suggestions: CommentSuggestion[];
  source?: string;
  warnings?: string[];
}


export interface CommentApplyItem {
  object_name: string;
  object_type: string;
  comment: string;
}


export interface CommentApplyStatement {
  object_name: string;
  object_type: string;
  comment: string;
  sql: string;
  status: string;
  error_message: string;
}


export interface CommentApplyData {
  executed: boolean;
  runtime: string;
  statements: CommentApplyStatement[];
  schema_refresh_job_id?: string;
  schema_refresh_required?: boolean;
  schema_refresh_reason_code?: string;
  warnings: string[];
  timing: TimingEnvelope;
}


export interface AnnotationSuggestion {
  object_name: string;
  object_type: string;
  annotation_name: string;
  annotation_value: string;
}


export interface AnnotationSuggestionData {
  suggestions: AnnotationSuggestion[];
  source: string;
  warnings: string[];
}


export interface AnnotationApplyItem {
  object_name: string;
  object_type: string;
  annotation_name: string;
  annotation_value: string;
}


export interface AnnotationApplyStatement {
  object_name: string;
  object_type: string;
  annotation_name: string;
  annotation_value: string;
  sql: string;
  status: string;
  error_message: string;
}


export interface AnnotationApplyData {
  executed: boolean;
  runtime: string;
  statements: AnnotationApplyStatement[];
  schema_refresh_job_id?: string;
  schema_refresh_required?: boolean;
  schema_refresh_reason_code?: string;
  warnings: string[];
  timing: TimingEnvelope;
}


export interface DiagnosticCheck {
  name: string;
  status: string;
  message: string;
}


export interface AssetRefreshData {
  refreshed: boolean;
  status: string;
  refreshed_at: string;
  profile_name: string;
  warning: string;
  asset_names: Record<string, string>;
  engine_meta: Record<string, unknown>;
}


export type ProfileSyncJobStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled";


export type ProfileSyncJobPhase =
  | "queued"
  | "syncing_oracle_profile"
  | "verifying"
  | "succeeded"
  | "failed"
  | "cancelled";


export interface ProfileSyncJobData {
  job_id: string;
  profile_id: string;
  profile_etag: string;
  status: ProfileSyncJobStatus;
  phase: ProfileSyncJobPhase;
  oracle_result?: SelectAiDbProfileMutationData | null;
  error_code: string;
  error_message_ja: string;
  /** 失敗した工程（失敗時に phase は failed になるため別に持つ）。古い job には無い。 */
  failed_phase?: ProfileSyncJobPhase | null;
  retry_of_job_id?: string | null;
  created_at: string;
  started_at?: string | null;
  finished_at?: string | null;
}


export interface AssetCleanupData {
  executed: boolean;
  status: string;
  cleaned_at: string;
  profile_name: string;
  warning: string;
  asset_names: Record<string, string>;
  engine_meta: Record<string, unknown>;
  profile_list_refresh_job_id?: string;
  profile_list_refresh_required?: boolean;
  profile_list_refresh_reason_code?: string;
}


export interface ProfileDeleteData {
  profile: Nl2SqlProfile;
  oracle_cleanup: AssetCleanupData[];
}


export interface DbAdminObjectSummary {
  name: string;
  owner: string;
  qualified_name?: string;
  object_type: string;
  row_count?: number | null;
  comment: string;
}


export interface DbAdminObjectDetail extends DbAdminObjectSummary {
  columns: SchemaColumn[];
  constraints?: string[];
  ddl: string;
  warnings: string[];
}


export interface DbAdminObjectsData {
  runtime: string;
  items: DbAdminObjectSummary[];
  refreshed_at: string;
  warnings: string[];
}


export interface DbAdminObjectPage {
  runtime: string;
  owner: string;
  items: DbAdminObjectSummary[];
  total: number;
  table_count: number;
  view_count: number;
  counts_included?: boolean;
  next_cursor: string | null;
  refreshed_at: string;
  catalog_version: number;
  warnings: string[];
}


export interface DbAdminExecuteData {
  executed: boolean;
  runtime: string;
  execution_context?:
    | "deterministic"
    | "oracle_data_plane"
    | "deepsec_data_plane"
    | "admin_control_plane";
  vpd_context_enforced?: boolean;
  select_result?: QueryResults | null;
  statements: DbAdminStatementResult[];
  committed: boolean;
  rolled_back: boolean;
  schema_refresh_job_id?: string;
  schema_refresh_required?: boolean;
  schema_refresh_reason_code?: string;
  warnings: string[];
  timing: TimingEnvelope;
}


/** DB 管理チャット（#2264）の、実行の前の 1 文の分類（文ごとに実行できる。#2333）。 */
export interface DbAdminChatStatementPlan {
  index: number;
  statement_type: string;
  sql: string;
  /** 読み取り専用の SELECT / WITH…SELECT（確認語なしで実行できる）。 */
  select_only: boolean;
  implicit_commit: boolean;
  /** 方針で止める文・製品の object など、実行できない理由（実行できるなら空）。 */
  blocked_reason: string;
  /** データ・構造を変える文（止めない文）は確認語が要る。 */
  requires_confirmation: boolean;
  /** 確認語（ADMIN_EXECUTE、1 つの対象を消す DROP / TRUNCATE は対象の名前）。不要なら空。 */
  confirmation_target: string;
  /** 参照する object に無い列（#2352）。空でなければ実行できない（AI のエラー分析で直せる）。 */
  unknown_columns: string[];
  /** 列を確かめられなかった object など、止めない注意（#2352）。 */
  warnings: string[];
}


/**
 * DB 管理チャットの、実行の前の分類（サーバーが必ず分類する）。文ごとの分類は `statements`、ここの値は
 * 「すべて実行」（上から順に・最初のエラーで止める）の判定。
 */
export interface DbAdminChatPlan {
  sql: string;
  statements: DbAdminChatStatementPlan[];
  /** すべての文が読み取り専用の SELECT。 */
  read_only: boolean;
  /** 「すべて実行」に確認語が要る（変える文を含む）。 */
  requires_confirmation: boolean;
  /** 「すべて実行」の確認語。不要なら空。 */
  confirmation_target: string;
  implicit_commit: boolean;
  /** 止める文を含む（「すべて実行」はできない。ほかの文は 1 文ずつ実行できる）。 */
  blocked: boolean;
  blocked_reasons: string[];
}


export type DbAdminChatStatementStatus =
  | "succeeded"
  | "failed"
  | "blocked"
  | "not_run"
  | "confirmation_required";


/** 1 文の実行の結果（#2333）。`result` はその文だけの結果。実行しなかった文と確認語の待ちは空。 */
export interface DbAdminChatStatementOutcome {
  index: number;
  status: DbAdminChatStatementStatus;
  result: DbAdminExecuteData | null;
}


/** DB 管理チャットの実行の結果（1 文か「すべて実行」。#2333）。 */
export interface DbAdminChatExecuteData {
  mode: "statement" | "all";
  batch_id: string;
  executed: boolean;
  committed: boolean;
  rolled_back: boolean;
  /** 「すべて実行」で止まった文（最初のエラー）の番号。 */
  stopped_at: number | null;
  statements: DbAdminChatStatementOutcome[];
  schema_refresh_job_id?: string;
  schema_refresh_required?: boolean;
  schema_refresh_reason_code?: string;
  warnings: string[];
  timing: TimingEnvelope;
}


/**
 * ターンの 1 文の最後の実行の要約（#2319・#2333）。結果の行は保存しない
 * （`result.select_result` は空。行数・列数・打ち切りだけ）。確認語は保存しない。
 */
export interface DbAdminChatStatementLastExecution {
  index: number;
  executed_at: string;
  mode: "statement" | "all";
  batch_id: string;
  confirmation_given: boolean;
  /** `unconfirmed` は、途中で止まって結果を確認できない実行（#7609）。 */
  status: "succeeded" | "failed" | "blocked" | "not_run" | "unconfirmed";
  row_count: number | null;
  column_count: number | null;
  has_more: boolean;
  outcome: string;
  result: DbAdminExecuteData | null;
}


/** ターンの最後の「すべて実行」の要約（#2333）。 */
export interface DbAdminChatRunAllSummary {
  executed_at: string;
  batch_id: string;
  confirmation_given: boolean;
  succeeded: boolean;
  statement_count: number;
  succeeded_count: number;
  stopped_at: number | null;
  committed: boolean;
  rolled_back: boolean;
  warnings: string[];
}


/**
 * ターンの SQL の実行中の印（#7609）。同じターンの実行は 1 つだけ。`unconfirmed` は、実行の途中で backend が
 * 止まり、結果を確認できない実行（自動ではやり直さない）。
 */
export interface DbAdminChatActiveRun {
  batch_id: string;
  mode: "statement" | "all";
  /** 「すべて実行」は null。 */
  statement_index: number | null;
  started_at: string;
  status: "running" | "unconfirmed";
}

/** DB 管理チャットの保存したターン（#2319）。 */
export interface DbAdminChatTurn {
  turn_id: string;
  question: string;
  created_at: string;
  generated_at: string;
  explanation: string;
  warnings: string[];
  context_tables: string[];
  /** 生成に使ったモデル。 */
  model: string;
  /** 利用者が選んだモデル（空・この機能より前のターンは「既定」）。次の質問に引き継ぐ（D-7510）。 */
  chat_model_id?: string;
  plan: DbAdminChatPlan;
  /** AI のエラー分析で直した SQL に置き換えると進む。 */
  revision: number;
  corrected: boolean;
  /** 文ごとの最後の実行の要約（今の SQL の文のもの。文の番号の順。#2333）。 */
  statement_executions: DbAdminChatStatementLastExecution[];
  last_run_all: DbAdminChatRunAllSummary | null;
  active_run?: DbAdminChatActiveRun | null;
  sender_user_uuid?: string | null;
  /** 会話の持ち主以外（system_admin）が送ったターンだけに付く送り手の表示名（引けなければ空）。 */
  sender_display_name?: string | null;
  /** 回答の注意書き（システム設定の文。#2405）。この機能より前のターンは null / 未指定。 */
  notice?: string | null;
  /**
   * 生成したときの処理の経過の trace id（#3226 の案 A）。span は共通の span の表にあり、処理の経過は
   * `GET .../turns/{turn_id}/trace` で読む。古いターンには無い。
   */
  trace_id?: string;
  trace_dropped_spans?: number;
}


/** DB 管理チャットの会話（#2319）。 */
export interface DbAdminChatConversation {
  id: string;
  title: string;
  created_at: string;
  /** 最後に質問した時刻。 */
  updated_at: string;
  /** 往復の数。 */
  turn_count: number;
  /** 見ている利用者の会話か（system_admin が他の利用者の会話を見るときは false）。 */
  owned?: boolean;
  /** system_admin の一覧だけに付く利用者の表示名。 */
  actor_display_name?: string;
  /** 検索で一致した所（検索の応答だけ。#7301）。 */
  match?: ChatHistoryMatch | null;
}


/** 選べる「回答するモデル」と、選ばないときに使うモデルの名前（D-7510）。 */
export interface DbAdminChatModels {
  models: ChatModelOption[];
  default_model_name: string | null;
}


/** DB 管理チャットの会話の内容。 */
export interface DbAdminChatData {
  conversation: DbAdminChatConversation;
  turns: DbAdminChatTurn[];
}


/** 質問を送った結果（保存したターンと、その会話）。SQL は実行しない。 */
export interface DbAdminChatSendData {
  conversation: DbAdminChatConversation;
  turn: DbAdminChatTurn;
}


export interface DbAdminChatCorrectionAttempt {
  statement_index: number;
  revision: number;
  sql: string;
  error_code: string;
  error_summary: string;
  executed_at: string;
}


/** DB 管理チャットの失敗の分析と直した SQL。 */
export interface DbAdminChatAnalyzeData {
  previous_attempts: DbAdminChatCorrectionAttempt[];
  cause: string;
  fix: string;
  conclusion: string;
  corrected_plan: DbAdminChatPlan | null;
  source: string;
  model: string;
  warnings: string[];
}


export interface SampleDataInfo {
  dataset?: SampleDataset;
  runtime: string;
  profile_id: string;
  confirmation: string;
  objects: string[];
  /** sample object を作成する schema と、objects の所有者付き名前。旧 backend では未返却。 */
  owner?: string;
  object_refs?: Array<{ name: string; owner?: string; qualified_name?: string }>;
  imported_objects: string[];
  /** 同名だが構成がサンプル定義と異なり、利用者のものとみなしたオブジェクト。 */
  conflicting_objects?: string[];
  sql: Record<string, string[]>;
  warnings: string[];
}


export interface DbAdminImportTabularData {
  table_name: string;
  /** 取込先の schema（current schema）。旧 backend では未返却。 */
  owner?: string;
  qualified_name?: string;
  filename: string;
  sheet_name: string;
  mode: string;
  columns: CsvImportColumn[];
  row_count: number;
  executed: boolean;
  preview?: boolean;
  ddl: string;
  insert_sql: string;
  schema_refresh_job_id?: string;
  schema_refresh_required?: boolean;
  schema_refresh_reason_code?: string;
  warnings: string[];
  sample_rows: Array<Record<string, string | null>>;
  timing: TimingEnvelope;
}


export type DbAdminStatementPolicy =
  | "table_ddl"
  | "view_ddl"
  | "data_dml"
  | "comment_sql"
  | "annotation_sql"
  | "domain_sql";


export interface MetadataSqlTarget {
  owner?: string;
  object_name: string;
  object_type: "table" | "view" | "materialized_view";
}


export type DomainOperation = "create" | "update" | "rebuild" | "delete";


export interface DomainAnnotation {
  name: string;
  value: string;
}


export interface DomainColumnRef {
  owner: string;
  table_name: string;
  column_name: string;
}


export interface DomainDefinition {
  owner: string;
  name: string;
  qualified_name?: string;
  domain_type: "single" | "multi_column" | "enumerated" | "flexible";
  data_type: string;
  strict: boolean;
  nullable: boolean;
  constraints: string[];
  display: string;
  order: string;
  annotations: DomainAnnotation[];
  columns: DomainColumnRef[];
}


export interface DomainInventoryPayload {
  targets: MetadataSqlTarget[];
}


export interface DomainInventoryData {
  domains: DomainDefinition[];
  domain_text: string;
  runtime: string;
  warnings: string[];
}


/** データ準備の「情報を取得」（#6355）。選んだ表だけを共通の取得で取り直して保存する。 */
export interface MetadataInputsPayload {
  targets: MetadataSqlTarget[];
  /** ドメイン管理だけ: 既存ドメインの定義も返す。 */
  include_domains?: boolean;
}


export interface MetadataInputObject {
  owner: string;
  name: string;
  qualified_name: string;
  object_type: string;
  comment: string;
  row_count?: number | null;
  columns: SchemaColumn[];
  constraints: string[];
  constraint_details?: SchemaTable["constraint_details"];
  annotations: SchemaAnnotation[];
  view_definition?: string;
  profiled_at?: string;
}


export interface MetadataInputsData {
  objects: MetadataInputObject[];
  domains: DomainDefinition[];
  domain_text: string;
  runtime: string;
  warnings: string[];
}


export interface SchemaSamplingRulePayload {
  owner: string;
  object_name: string;
  column_name: string;
  /** null は上書きを消して既定に戻す。 */
  sampling: ColumnSamplingOverride | null;
}


/** 生成の材料は backend が保存したカタログから読む（#6355）。画面は対象と追加の指示だけを送る。 */
export interface MetadataSqlGeneratePayload {
  targets: MetadataSqlTarget[];
  extra_text: string;
  /** ドメイン管理だけが送る。 */
  operation?: DomainOperation;
  domains?: DomainDefinition[];
}


/** 生成した annotation が、既に付いている値を上書きする所。 */
export interface AnnotationOverwrite {
  object_name: string;
  column_name: string;
  annotation_name: string;
  current_value: string;
  proposed_value: string;
}


export interface MetadataSqlGenerateData {
  sql: string;
  source: string;
  warnings: string[];
  /** OCI Enterprise AI で作れず、規則ベース（名前をそのまま入れた SQL）にしたか（#1719）。 */
  fallback?: boolean;
  /** 規則ベースにした表（一部の組だけ失敗した場合。空 = 全部）。 */
  fallback_objects?: string[];
  /** 利用者向けの理由（1 文）。 */
  fallback_reason?: string;
  /** 「詳細」に出す失敗の元の文（理由・出力の上限・使った token）。 */
  fallback_detail?: string;
  /** アノテーション管理だけ: 既存の annotation を別の値で上書きする所。 */
  annotation_overwrites?: AnnotationOverwrite[];
  timing: TimingEnvelope;
}


export interface DbAdminDataPreviewData {
  runtime: string;
  sql: string;
  results: QueryResults;
  warnings: string[];
}


export interface DbAdminCsvUploadData {
  table_name: string;
  filename: string;
  mode: string;
  matched_columns: string[];
  unmatched_csv_columns: string[];
  row_count: number;
  success_count: number;
  error_count: number;
  row_errors: string[];
  hint: string;
  executed: boolean;
  runtime: string;
  sample_rows: Array<Record<string, string | null>>;
  warnings: string[];
  timing: TimingEnvelope;
}


export type DbAdminJoinWherePromptProfile = "sql_structure";


export interface DbAdminJoinWhereData {
  join_text: string;
  where_text: string;
  source: string;
  warnings: string[];
  prompt_profile: DbAdminJoinWherePromptProfile;
  structure_markdown?: string;
}


export interface SelectAiDbProfile {
  name: string;
  status: string;
  owner: string;
  created_at: string;
  description?: string;
  category?: string;
  object_list?: Array<Record<string, unknown> | string>;
  tables?: string[];
  views?: string[];
  region?: string;
  model?: string;
  embedding_model?: string;
  schema_text?: string;
  context_ddl?: string;
  attributes: Record<string, unknown>;
}


export interface SelectAiDbProfilesData {
  runtime: string;
  profiles: SelectAiDbProfile[];
  warnings: string[];
  profile_list_refresh_required?: boolean;
  profile_list_refresh_reason_code?: string;
}


export interface SelectAiDbProfileDetailData {
  runtime: string;
  profile: SelectAiDbProfile;
  warnings: string[];
}


export type SelectAiDbProfileRefreshMode = "full" | "targeted";


export type SelectAiDbProfileRefreshStatus = "pending" | "running" | "done" | "error";


export type SelectAiDbProfileRefreshPhase = "queued" | "fetching" | "persisting" | "done";


export interface SelectAiDbProfileRefreshTarget {
  profile_name: string;
  expected_state: "present" | "absent" | "unknown";
}


export interface SelectAiDbProfileRefreshJobData {
  job_id: string;
  status: SelectAiDbProfileRefreshStatus;
  mode: SelectAiDbProfileRefreshMode;
  source: string;
  target_profiles: SelectAiDbProfileRefreshTarget[];
  requires_full_refresh: boolean;
  phase: SelectAiDbProfileRefreshPhase;
  created_at: string;
  started_at?: string | null;
  finished_at?: string | null;
  total_profiles: number;
  processed_profiles: number;
  scanned_profiles: number;
  changed_profiles: number;
  deleted_profiles: number;
  error_code: string;
  error_message: string;
}


export interface SelectAiDbProfileMutationData {
  runtime: string;
  executed: boolean;
  status: string;
  profile_name: string;
  original_name: string;
  ddl: string[];
  profile?: SelectAiDbProfile | null;
  warnings: string[];
  engine_meta: Record<string, unknown>;
  profile_list_refresh_job_id?: string;
  profile_list_refresh_required?: boolean;
  profile_list_refresh_reason_code?: string;
}


export interface SelectAiProfilesExportData {
  profiles: SelectAiDbProfile[];
  exported_at: string;
}


export interface SelectAiFeedbackEntry {
  /** 行の ID（表の ROWID）。 */
  entry_id: string;
  content: string;
  sql_id: string;
  sql_text: string;
  attributes: Record<string, unknown>;
  raw_attributes: string;
}


export interface SelectAiFeedbackEntriesData {
  runtime: string;
  /** 読み取りに失敗した（`items` が空でも 0 件ではない。理由は `warnings`。#4217）。 */
  read_failed?: boolean;
  profile_name: string;
  index_name: string;
  table_name: string;
  /** feedback vector table の所有者（current schema）と所有者付き名前。旧 backend では未返却。 */
  table_owner?: string;
  table_qualified_name?: string;
  /** 1 ページ分（offset 型。#1891）。`total` は全件、絞り込みが無いので `unfiltered_total` も同じ。 */
  items: SelectAiFeedbackEntry[];
  total: number;
  limit: number;
  offset: number;
  has_next: boolean;
  unfiltered_total: number;
  warnings: string[];
}


export type SelectAiFeedbackAddType = "positive" | "negative";


export interface SelectAiFeedbackAddData {
  runtime: string;
  executed: boolean;
  status: string;
  profile_name: string;
  index_name: string;
  table_name: string;
  sql_text: string;
  stored_feedback_type: string;
  plsql_preview: string;
  warnings: string[];
  engine_meta: Record<string, unknown>;
}


export interface AdminFeedbackReviewData {
  history_id: string;
  rating: FeedbackRating;
  saved: boolean;
  feedback_content: string;
  etag: string;
  select_ai_feedback?: SelectAiFeedbackAddData | null;
}


export interface SelectAiFeedbackMutationData {
  runtime: string;
  executed: boolean;
  status: string;
  profile_name: string;
  index_name: string;
  table_name: string;
  warnings: string[];
  engine_meta: Record<string, unknown>;
}


export interface SyntheticDataOperationData {
  table_name: string;
  object_list?: string[];
  row_count: number;
  executed: boolean;
  runtime: string;
  status: string;
  message: string;
  warnings: string[];
  engine_meta: Record<string, unknown>;
  timing: TimingEnvelope;
}


export interface SyntheticDataResultsData {
  preview_digest?: string;
  run_id?: string;
  table_name: string;
  runtime: string;
  results: QueryResults;
  warnings: string[];
}


export interface CsvImportColumn {
  source_name: string;
  column_name: string;
  /** 見出しから自動で付けた列名。`column_names`・`column_types` の key に使う。 */
  default_column_name: string;
  data_type: string;
  nullable: boolean;
}
