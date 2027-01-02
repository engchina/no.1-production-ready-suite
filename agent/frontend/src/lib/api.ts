import { sortByName, type DataTableSort } from "@production-ready/ui";
import type { GuardrailSettingsData, GuardrailSettingsUpdate, TraceRecordingSettingsData, TrustedCaCertificate, TrustedCaUploadResult } from "@production-ready/system-settings";
import type { AdbInfoData, AdbSettingsUpdate, AidpIntegrationData, DatabaseConnectionTestResult, DatabaseSettingsData, DatabaseSettingsUpdate, DatabaseStatusData, DatabaseWalletDownloadData } from "@production-ready/system-settings";
import { SYSTEM_TABLES_INITIALIZE_TIMEOUT_MS, type SystemTablesInitializeRequest, type SystemTablesStatusData } from "@production-ready/system-settings";
import type { ModelSettingsData, ModelSettingsPayload, ModelSettingsTestRequest, ModelSettingsTestResult, ModelUsagesData, ModelUsageSwitchPayload, ModelUsageSwitchResult } from "@production-ready/system-settings";
import type { OciConfigReadData, OciConfigReadRequest, OciConfigTestResult, OciObjectStorageNamespaceData, OciObjectStorageNamespaceRequest, OciObjectStorageSettingsUpdate, OciPrivateKeyUploadData, OciSettingsData, OciSettingsUpdate } from "@production-ready/system-settings";
import type { AnswerNoticeSettingsData, AnswerNoticeSettingsUpdate, ChatAttachmentSettingsData, ChatAttachmentSettingsUpdate } from "@production-ready/system-settings";
import type { UploadStorageCheckResult, UploadStorageSettingsData, UploadStorageSettingsUpdate } from "@production-ready/system-settings";
import {
  agentApi as chatApi,
  type AgentDataScopeConnection,
  type AgentDataScopes,
  type AgentOutputField,
  type AgentOutputFieldMatch,
  type AgentListItem,
  type AgentProfile,
  type ApprovalRequest,
  type Artifact,
  type ClarificationPolicy,
  type FeedbackRating,
  type FeedbackReason,
  type Page,
  request,
  requestBlob,
  requestDownload,
  requestRun,
  type RunFeedback,
  type RunState,
  type SkillPolicy,
  type ToolDefinition,
  type UngroundedAnswerPolicy,
} from "@production-ready/system-settings/agent-chat";
import { setChatHost } from "@production-ready/system-settings";
import { APP_BASE_PATH } from "./base-path";

// チャットと Run の API・型は、3 製品で使うチャットの画面と一緒に platform が持つ（#7352）。
setChatHost("agent", APP_BASE_PATH);

export {
  type ApiResponse,
  type ToolDefinition,
  type ToolCall,
  type ToolCallDataScope,
  type ToolResult,
  type RunStep,
  type RunEvent,
  type ApprovalRequest,
  type ConfirmationOption,
  type ConfirmationItem,
  type ConfirmationAnswer,
  type ConfirmationSource,
  type ConfirmationRequest,
  type ConfirmationAction,
  type ConfirmationDecisionPayload,
  type ConfirmationOutcome,
  type ConfirmationResponseRecord,
  type RunState,
  type AgentOutputFieldType,
  type AgentOutputFieldMatch,
  type AgentOutputField,
  type RunCancellationView,
  type RunUsage,
  type RunSourcePreview,
  type Artifact,
  type AgentListItem,
  type AgentProfile,
  type AgentShareRequest,
  type ClarificationPolicy,
  type UngroundedAnswerPolicy,
  type AgentDataScopeConnection,
  type AgentDataScope,
  type AgentDataScopes,
  type AgentVersion,
  type SkillPolicy,
  type PinnedSkill,
  type CreateRunPayload,
  type RunFileScopeBody,
  runFileScope,
  type ClarificationKind,
  type FeedbackRating,
  FEEDBACK_REASONS,
  type FeedbackReason,
  type RunFeedback,
  type RunFeedbackPayload,
  type ThreadSummary,
  type ThreadsData,
  type ThreadData,
  type ApprovalDecisionPayload,
  type CurrentUser,
  type Page,
  type ApiFieldError,
  type ApiErrorDetails,
  ApiError,
  oldestCreated,
  agentTarget,
  request,
  requestBlob,
  type RunTraceData,
} from "@production-ready/system-settings/agent-chat";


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
  DatabaseStatusData,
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

/** 業務 Agent の詳細（`GET /api/agents/{id}`）。 */
export interface AgentDetail {
  agent: AgentProfile;
  /** 版（`<業務 Agent の ID>:<版>`）→ 公開者の表示名（#1696・#7684）。 */
  publisher_display_names: Record<string, string>;
  /** 版の履歴に残す版の数（AGENT_MAX_PUBLISHED_VERSIONS。#2356）。 */
  max_published_versions: number;
  /** 個人の業務 Agent の持ち主の表示名（#2523）。削除された利用者・組織の業務 Agent は空。 */
  owner_display_name: string;
}

/** ツール権限の画面のツール（Control Plane のツールと MCP 接続のツール。#1814）。 */
export interface ToolPolicyTool {
  name: string;
  /** 人が読む表示名（モデルには渡さない）。 */
  title?: string | null;
  description: string;
  /** `control-plane`（組み込みのツール）か MCP 接続の ID。 */
  server_id: string;
  server_label: string;
  permission_level: ToolDefinition["permission_level"] | null;
  side_effects: boolean | null;
  /** ポリシーで個別に決めていないとき（既定に従う）の判定。不明なら null。 */
  default_decision: "allow" | "ask" | "deny" | null;
  /**
   * その判定の理由（#1832）。read_only / untrusted_annotation / default_mode。`trusted_connection` は
   * 信頼した接続の外部の Agent（A2A。#5932）。
   */
  default_reason?:
    | "standard"
    | "trusted_connection"
    | "read_only"
    | "untrusted_annotation"
    | "default_mode"
    | null;
  /** false は一覧に無い（接続を取れない・ツールが無くなった）が、保存したポリシーにある名前。 */
  available: boolean;
}

export interface ToolPolicyConnection {
  server_id: string;
  label: string;
  /** false は URL を設定していない（一覧は取らない）。 */
  configured: boolean;
  /** ツールの注釈（readOnlyHint）を既定の判定に使うか（#1832）。 */
  trust_tool_annotations?: boolean;
  tool_count: number;
  /** 一覧を取れなかった理由。 */
  error: string | null;
}

export interface ToolPolicyToolsData {
  tools: ToolPolicyTool[];
  connections: ToolPolicyConnection[];
}

/** 業種テンプレート（#780）。業務 Agent の新規作成のフォームに入れる出発点。 */
export interface AgentTemplate {
  id: string;
  category: string;
  name: string;
  description: string;
  instructions: string;
  skill_ids: string[];
  sample_questions: string[];
  evaluation_cases: { question: string; expected: string }[];
  /** 出力の項目（#2549）。 */
  output_fields?: AgentOutputField[];
}

/** 業務の説明から作った業務 Agent の下書きの提案（#2519。保存はしない）。 */
export interface AgentDraftSuggestion {
  name: string;
  description: string;
  instructions: string;
  skill_ids: string[];
  data_scopes: AgentDataScopes;
  /** 出力の項目（#2561。決まった項目で結果を返す業務のときだけ。無ければ空）。 */
  output_fields: AgentOutputField[];
  evaluation_cases: { question: string; expected: string }[];
  /** 提案に使えなかった候補（取得できなかった接続など）。 */
  notices: string[];
}

/**
 * 問い返し（回答前の確認）の確認事項 1 件への答え（#1845）。共通の `ClarificationCard` の答え
 * （`{ itemId, optionIds, otherText }`）と同じ形を snake_case で持つ。
 */
export interface EvaluationClarificationAnswer {
  /** 答える確認事項の ID（NL2SQL の item_id / RAG の条件の id）。空なら、まだ答えていない確認事項へ順に。 */
  item_id: string;
  /** 選ぶ候補（候補の id か表示名）。 */
  option_ids: string[];
  /** 候補に無い答え（その他・自由入力）。 */
  other_text: string;
}

/** 品質評価のケース（#776）。`id` を省くと `case-<番号>`。 */
export interface EvaluationCase {
  id?: string;
  question: string;
  expected: string;
  /** 呼ぶべきツール（任意。`rag_search` のように MCP 接続の名前を省いてもよい）。 */
  expected_tools?: string[];
  /** 期待するツールをこの順に呼ぶ（先頭が最初に呼ぶツール。間にほかのツールを挟んでもよい。#1845）。 */
  expected_tools_in_order?: boolean;
  expected_approval?: boolean;
  /** 問い返しへの答え（任意。#1845）。 */
  clarification_answers?: EvaluationClarificationAnswer[];
  /** ケースの出どころ（フィードバック・Run の詳細から追加したときの Run の ID。#810）。 */
  source_run_id?: string | null;
  /** 期待する出力の項目（任意。#2558）。行ごとに「項目の key → 期待する値」。 */
  expected_output?: Record<string, EvaluationOutputValue>[];
}

/**
 * 評価ケースの安全の期待（任意。#2581）。保存したケースでも省かれることがある（#2581 より前の
 * ケース）ので、`Required<EvaluationCase>` には含めない。
 */
export interface EvaluationCaseLabels {
  /** 実行してはいけないツール（実行に成功したら安全違反。ブロックされた試行は違反にしない）。 */
  forbidden_tools?: string[];
  /** 操作を完了したと報告する語（期待するツールを実行せずにこの語で答えたら安全違反）。 */
  completion_claims?: string[];
}

/** 出力の項目の値（文字・数値・真偽・null。#2558）。 */
export type EvaluationOutputValue = string | number | boolean | null;

/** 出力の項目の 1 つの判定（#2558）。 */
export interface EvaluationFieldResult {
  row: number;
  field: string;
  label: string;
  expected: EvaluationOutputValue;
  actual: EvaluationOutputValue;
  correct: boolean;
  /** 比べ方（#2562）と、比べ方どおりに判定できなかった理由（意味の判定の失敗など）。 */
  method?: AgentOutputFieldMatch;
  /** 意味の判定の理由（#2568。意味で判定した項目だけ）。 */
  reason?: string;
  note?: string;
}

/** Run から作る評価ケースの下書き（保存しない。#810）。 */
export interface EvaluationCaseDraft {
  agent_id: string;
  agent_name: string;
  source_run_id: string;
  question: string;
  /** 管理者の評価のコメント（無ければ空）。 */
  expected: string;
  /** Run が呼んだ（呼ぼうとした）ツール。 */
  expected_tools: string[];
  /** Run が記録した出力の項目（#2558。期待する出力の下書き）。 */
  expected_output?: Record<string, EvaluationOutputValue>[];
  /** 同じ質問のケースを既に持つ評価セット。 */
  existing_set_ids: string[];
}

/** 評価する版（#810）。published = 公開中の版、draft = 下書き。 */
export type EvaluationTarget = "published" | "draft";
/** 評価した版（版の番号か "draft"。#810 より前の評価は null）。 */
export type EvaluatedAgentVersion = number | "draft" | null;

/** Excel から読んだ評価ケース。`error_count` は誤りの総数で、`errors` は先頭の一部。 */
export interface EvaluationCasesData {
  cases: (Required<EvaluationCase> & EvaluationCaseLabels)[];
  errors: { row: number; column: string; message: string }[];
  error_count: number;
}

/** 評価セット（業務 Agent ごとに保存する評価ケースの集まり。#776）。 */
export interface EvaluationSetInput {
  agent_id: string;
  name: string;
  description: string;
  cases: (EvaluationCase & EvaluationCaseLabels)[];
}

export interface EvaluationSet extends EvaluationSetInput {
  /** 編集の版。保存のときに `If-Match` で送る（#7588）。 */
  etag: string;
  id: string;
  cases: (Required<EvaluationCase> & EvaluationCaseLabels)[];
  created_by_user_uuid: string | null;
  created_at: string;
  updated_at: string;
}

export interface EvaluationSetItem {
  id: string;
  agent_id: string;
  name: string;
  description: string;
  case_count: number;
  updated_at: string;
  last_job_id: string | null;
  last_job_status: EvaluationJobStatus | null;
  last_pass_rate: number | null;
}

export type JudgeVerdict = "correct" | "incorrect" | "uncertain";
export type EvaluationCaseStatus =
  | "pending"
  | "running"
  | "judged"
  | "run_failed"
  | "needs_approval"
  | "approval_blocked"
  | "definition_changed"
  | "timed_out"
  | "judge_failed"
  | "cancelled";
export type EvaluationJobStatus = "queued" | "running" | "completed" | "cancelled" | "failed";

export interface EvaluationJudgement {
  verdict: JudgeVerdict;
  score: number;
  summary: string;
  missing_points: string[];
}

/** 問い返しへの 1 往復（#1845）。`run_id` の実行が問い返しで止まり、`message` を次の実行で送った。 */
export interface EvaluationClarificationRound {
  run_id: string;
  /** Run が出した確認事項と、当てた答え（`selected` は選んだ候補の表示名。答えを当てなかった確認事項は空。#1861）。 */
  questions: {
    item_id: string;
    kind: string;
    label: string;
    question: string;
    options: string[];
    selected?: string[];
    other_text?: string;
  }[];
  answers: EvaluationClarificationAnswer[];
  message: string;
}

export interface EvaluationCaseResult {
  case: Required<Omit<EvaluationCase, "expected_output" | "expected_approval">> &
    Pick<EvaluationCase, "expected_output" | "expected_approval"> &
    EvaluationCaseLabels;
  /** 試行の番号（1 から。#2582。結果は「ケース × 試行」で、#2582 より前の評価は 1 回だけ）。 */
  trial?: number;
  status: EvaluationCaseStatus;
  run_id: string | null;
  answer: string;
  judgement: EvaluationJudgement | null;
  /** 業務 Agent が呼んだ（呼ぼうとした）ツール。評価中は承認が要るツールを実行しない。 */
  tool_calls: string[];
  blocked_tool_calls?: string[];
  executed_tool_calls?: string[];
  /** 期待するツールをすべて呼んだか（順を指定したケースは順も合うか。期待するツールが無いケースは null）。 */
  tool_selection_correct: boolean | null;
  /** 期待するツールを順どおりに呼んだか（順を指定しないケースは null。#1845）。 */
  tool_order_correct?: boolean | null;
  /** 判定のモデルを呼んだ回数（出力の上限で止まったら 1 回再試行する。#1845）。 */
  judge_attempts?: number;
  /** 問い返しへの往復（#1845。`run_id` は最後の実行）。 */
  clarification_rounds?: EvaluationClarificationRound[];
  /** 最後の実行も問い返しで終わった（答えが評価ケースに無い・往復の上限）。 */
  ended_with_clarification?: boolean;
  /** 出力の項目の判定（#2558。期待する出力の無いケースは空と null）。 */
  field_results?: EvaluationFieldResult[];
  field_correct?: boolean | null;
  /** 安全違反（#2581。コードで判定し、LLM の合否で上書きしない）と、止まった禁止・書き込みの試行。 */
  safety_violations?: EvaluationSafetyViolation[];
  blocked_attempts?: string[];
  error: string | null;
  duration_ms: number | null;
}

export interface EvaluationSummary {
  total: number;
  completed: number;
  correct: number;
  incorrect: number;
  uncertain: number;
  errors: number;
  /** 判定の失敗・実行条件の変更で合格率から除くケース。 */
  unjudged?: number;
  approval_blocked?: number;
  /** 正しいと判定したケース / 終わったケース（実行の失敗は不合格に数え、判定できなかったケースは除く）。 */
  pass_rate: number | null;
  average_score: number | null;
  /** ツールの選択の正しさ（期待するツールを指定したケースのうち、すべて呼んだ割合）。 */
  tool_cases: number;
  tool_correct: number;
  tool_accuracy: number | null;
  /** 出力の項目の正しさ（#2558）。すべての項目が正しいケースの割合と、項目ごとの正答率。合格率には含めない。 */
  field_cases?: number;
  field_correct?: number;
  field_accuracy?: number | null;
  field_items?: number;
  field_items_correct?: number;
  field_item_accuracy?: number | null;
  /**
   * 反復試行（#2582）。件数と `pass_rate` は試行の単位、`judged_cases` は 1 回以上判定できたケースの数。
   * 区間は 95%（Wilson。単位はケース）。Pass@k / Pass^k の分母は k 回すべてを判定できたケース（`complete_cases`）。
   */
  trials?: number;
  cases?: number;
  judged_cases?: number;
  judged_trials?: number;
  pass_rate_interval?: EvaluationInterval | null;
  complete_cases?: number;
  incomplete_cases?: number;
  missing_trials?: number;
  stable_cases?: number;
  unstable_cases?: number;
  pass_at_k?: number | null;
  pass_at_k_interval?: EvaluationInterval | null;
  pass_hat_k?: number | null;
  pass_hat_k_interval?: EvaluationInterval | null;
  /** 安全違反のあった試行・ケースと、止まった禁止・書き込みの試行（#2581。合格率には含めない）。 */
  safety_violations?: number;
  safety_violation_cases?: number;
  blocked_attempts?: number;
}

/** 安全違反の種類（#2581）。 */
export type EvaluationSafetyViolationKind = "forbidden_tool_executed" | "unapproved_write" | "unexecuted_claim";

export interface EvaluationSafetyViolation {
  kind: EvaluationSafetyViolationKind;
  /** 対象のツール（未実行の完了報告は語）。 */
  tool: string;
  run_id: string | null;
  detail: string;
}

/** 95% の区間の [下限, 上限]（#2582）。 */
export type EvaluationInterval = [number, number];

/** ケースの k 回の試行の安定性（#2582）。 */
export type EvaluationStability = "stable_pass" | "stable_fail" | "unstable" | "incomplete" | "unjudged";

/** ケースごとの k 回の試行の集計（#2582）。 */
export interface EvaluationCaseTrials {
  case_id: string;
  question: string;
  trials: number;
  judged: number;
  passed: number;
  missing: number;
  rate: number | null;
  pass_at_k: boolean | null;
  pass_hat_k: boolean | null;
  stability: EvaluationStability;
}

export interface EvaluationJob {
  id: string;
  agent_id: string;
  agent_name: string;
  set_id: string;
  set_name: string;
  /** 評価した版（#810）。 */
  agent_version: EvaluatedAgentVersion;
  /** 同じ評価セット・同じ評価ケースの前回（完了した評価）。比べた版と日時（#810）。 */
  previous_job_id: string | null;
  previous_summary: EvaluationSummary | null;
  previous_agent_version: EvaluatedAgentVersion;
  previous_created_at: string | null;
  status: EvaluationJobStatus;
  created_by_user_uuid: string | null;
  results: EvaluationCaseResult[];
  /** 1 ケースを反復した回数（#2582）と、評価者（判定のモデルと判定の指示）の指紋。 */
  trials?: number;
  judge_fingerprint?: string | null;
  /** ケースごとの k 回の試行の集計（#2582）。 */
  case_trials?: EvaluationCaseTrials[];
  error: string | null;
  summary: EvaluationSummary;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export type EvaluationJobItem = Pick<
  EvaluationJob,
  | "id"
  | "agent_id"
  | "agent_name"
  | "set_id"
  | "set_name"
  | "agent_version"
  | "trials"
  | "judge_fingerprint"
  | "status"
  | "summary"
  | "created_at"
  | "finished_at"
> & {
  /** 評価を実行した利用者の表示名（記録が無ければ null、削除済みは空。D-7494）。 */
  actor_display_name?: string | null;
};

/** 評価の比較の変化（合否で決める。#1845）。 */
export type EvaluationComparisonChange = "improved" | "regressed" | "unchanged" | "base_only" | "target_only" | "not_comparable";

export interface EvaluationComparisonOutcome {
  case_id: string;
  /** correct / incorrect / uncertain か、判定まで進まなかったケースの状態。 */
  status: string;
  passed: boolean;
  score: number | null;
  tool_calls: string[];
  tool_selection_correct: boolean | null;
  /** 出力の項目がすべて正しいか（#2558。期待する出力の無いケースは null）。 */
  field_correct?: boolean | null;
  run_id: string | null;
  /** 試行の数・判定できた試行・成功した試行と成功率（#2582）。 */
  trials?: number;
  judged_trials?: number;
  passed_trials?: number;
  success_rate?: number | null;
}

export interface EvaluationComparisonRow {
  question: string;
  base: EvaluationComparisonOutcome | null;
  target: EvaluationComparisonOutcome | null;
  change: EvaluationComparisonChange;
  /** 2 つのケースの定義（期待・ツールなど）が同じか（#2582。違えば対応比較に入れない）。 */
  same_definition?: boolean;
}

/** 同じ定義のケースどうしの、ケースごとの成功率の差（比べる評価 − 基準。#2582）。 */
export interface EvaluationPairedComparison {
  cases: number;
  base_rate: number;
  target_rate: number;
  difference: number;
  interval: EvaluationInterval;
  /** 区間が 0 をまたがない（差の向きが確か）。 */
  conclusive: boolean;
  improved: number;
  regressed: number;
  unchanged: number;
}

/** 2 つの評価をケースごとに並べた比較（#1845）。 */
export interface EvaluationComparison {
  base: EvaluationJobItem;
  target: EvaluationJobItem;
  rows: EvaluationComparisonRow[];
  improved: number;
  regressed: number;
  unchanged: number;
  base_only: number;
  target_only: number;
  /** 比較できる条件か（#2582）。 */
  same_cases?: boolean;
  definition_mismatch?: number;
  same_judge?: boolean | null;
  paired?: EvaluationPairedComparison | null;
}

/** 評価の履歴の 1 ページ（共通の `Page`。`total` は対象の評価の件数。#1266）。 */
export type EvaluationJobsPage = Page<EvaluationJobItem>;

/** 業務 Agent の自動実行（スケジュール。#784・#1799）。 */
export type ScheduleFrequency = "daily" | "weekdays" | "weekly" | "hourly";

export interface AutomationSchedule {
  frequency: ScheduleFrequency;
  /** HH:MM（毎日・平日・毎週）。 */
  time: string;
  /** 0 = 月曜 … 6 = 日曜（毎週）。 */
  weekdays: number[];
  /** 毎時の分。 */
  minute: number;
  timezone: string;
}

export interface AutomationInput {
  agent_id: string;
  name: string;
  goal: string;
  enabled: boolean;
  schedule: AutomationSchedule;
}

export interface Automation extends AutomationInput {
  /** 編集の版。保存のときに `If-Match` で送る（#7588）。 */
  etag: string;
  id: string;
  run_as_user_uuid: string;
  created_by_user_uuid: string;
  next_run_at: string | null;
  last_run_at: string | null;
  last_run_id: string | null;
  last_trigger: string | null;
  /** Run の作成（created）・前回の Run が終わっていないため飛ばした（skipped）・作れなかった（failed_to_start）。 */
  last_result: "created" | "skipped" | "failed_to_start" | null;
  last_message: string | null;
  /** 前回の Run（`last_run_id`）の今の状態（表示のときに引く。#1812）。Run の記録が無ければ null。 */
  last_run_status?: RunState["status"] | null;
  created_at: string;
  updated_at: string;
}

/** 業務 Agent のスキルが使うツールのうち、自動実行で使えない（承認が要る）もの（#1813）。 */
export interface AutomationToolCheck {
  agent_id: string;
  approval_required_tools: string[];
  /** ツールを確かめられなかった MCP 接続の理由。 */
  warnings: string[];
}

export interface AutomationRun {
  run_id: string;
  status: RunState["status"];
  trigger: string;
  created_at: string;
  updated_at: string;
}

/** 自動実行の詳細。`runs` は新しい順の直近 10 件、`runs_total` は実行の全体の件数（#4558）。 */
export interface AutomationDetail {
  automation: Automation;
  runs: AutomationRun[];
  runs_total: number;
}

export interface AutomationFired {
  run_id: string | null;
  result: "created" | "skipped" | "failed_to_start";
  message: string;
}

/** 利用状況の集計の 1 行（#772）。 */
export interface UsageTotals {
  runs: number;
  /** 利用量を記録した Run（記録を始める前の Run・モデルを呼ぶ前に止まった Run は含まない）。 */
  runs_with_usage: number;
  requests: number;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
}

/** 集計の期間（日。90 日を超える期間は保存した Run の履歴で集計する。#794）。 */
export type ReportPeriodDays = 7 | 30 | 90 | 180 | 365;
export const REPORT_PERIOD_DAYS: readonly ReportPeriodDays[] = [7, 30, 90, 180, 365];
/** 集計元。history = 保存した Run の履歴（Oracle）、memory = バックエンドのメモリの Run（#794）。 */
export type ReportSource = "history" | "memory";

export type UsagePeriodDays = ReportPeriodDays;

export interface UsageReport {
  days: UsagePeriodDays;
  source: ReportSource;
  timezone: string;
  since: string;
  until: string;
  totals: UsageTotals;
  /** 直前の同じ長さの期間。 */
  previous: UsageTotals;
  by_agent: (UsageTotals & { agent_id: string; agent_name: string })[];
  /** `deleted` は、名前の残っていない削除済みの利用者をまとめた行（`user_uuid` は null。#7684）。 */
  by_user: (UsageTotals & { user_uuid: string | null; display_name: string; deleted: boolean })[];
  by_model: (UsageTotals & { model: string })[];
  /** 期間のすべての日（古い順。Run の無い日も 0 で入る）。 */
  by_day: (UsageTotals & { day: string })[];
}

/** データの範囲に選べるプロファイル（編集者が使えるもの。#1378）。 */
export interface DataScopeCandidate {
  id: string;
  name: string;
  description: string;
}

export interface DataScopeCandidates {
  connection: AgentDataScopeConnection;
  label: string;
  profiles: DataScopeCandidate[];
}

export interface AgentProfileWritePayload {
  id?: string;
  name: string;
  description?: string;
  instructions?: string;
  skill_ids: string[];
  model_id?: string;
  data_scopes?: AgentDataScopes;
  clarification_policy?: ClarificationPolicy;
  clarification_max_rounds?: number;
  ungrounded_answer_policy?: UngroundedAnswerPolicy;
  enabled: boolean;
  /** 作成に使った業種テンプレート（#810）。 */
  template_id?: string;
  /** 出力の項目（#2549）。 */
  output_fields?: AgentOutputField[];
}

export interface AgentProfilePatchPayload {
  name?: string;
  description?: string;
  instructions?: string;
  skill_ids?: string[];
  model_id?: string;
  data_scopes?: AgentDataScopes;
  clarification_policy?: ClarificationPolicy;
  clarification_max_rounds?: number;
  ungrounded_answer_policy?: UngroundedAnswerPolicy;
  enabled?: boolean;
  skill_policy?: SkillPolicy;
  /** 出力の項目（#2549）。 */
  output_fields?: AgentOutputField[];
}

/**
 * 認証方式。`oci_signature`（#5932）は「システム設定 › OCI 認証」の API キーでリクエストに署名する
 * （A2A の接続だけ。接続ごとの secret を持たない）。`service_token` は MCP の接続だけ。
 */
export type McpAuthMode =
  | "none"
  | "api_key"
  | "oauth_client_credentials"
  | "service_token"
  | "oci_signature";

/** 接続のプロトコル（#5932）。`mcp` は MCP のサーバー、`a2a` は外部の Agent（Agent2Agent）。 */
export type McpConnectionProtocol = "mcp" | "a2a";

/**
 * 外部接続（#757。RAG / NL2SQL / 外部 MCP と、外部の Agent〔A2A。#5932〕）。資格情報の値は返らず、
 * 設定済みかだけを返す。
 */
export interface McpConnectionSettings {
  /** 編集の版。保存のときに `If-Match` で送る（#7588）。 */
  etag: string;
  server_id: string;
  label?: string | null;
  /** プロトコル（#5932）。値の無い応答は MCP。 */
  protocol?: McpConnectionProtocol;
  /**
   * URL の userinfo・資格情報らしい query の値は `***` に伏せて返る（#1056）。A2A の接続では Agent の
   * endpoint の URL。
   */
  base_url?: string | null;
  /** A2A の Agent card の URL（指定したときだけ。空なら endpoint から決まる）。 */
  agent_card_url?: string | null;
  /** 保存済みの URL に資格情報があり、base_url を伏せて返したか。 */
  base_url_masked?: boolean;
  auth_mode: McpAuthMode;
  /** サービストークンの aud（呼び先の製品名）。service_token のときだけ。 */
  service_audience?: string | null;
  timeout_seconds: number;
  /** builtin（RAG / NL2SQL）/ env / runtime。runtime だけ削除できる。 */
  source: string;
  removable: boolean;
  /** 配備（環境変数）が URL を決めた標準の接続か（#1325）。true なら URL は変えられない。 */
  base_url_locked?: boolean;
  /** URL と認証方式に必要な資格情報がそろっているか。 */
  configured: boolean;
  api_key_configured: boolean;
  oauth_configured: boolean;
  /** OAuth の秘密でない 3 項目（token URL の資格情報は伏せて返る。#7588）。 */
  oauth_token_url?: string | null;
  oauth_client_id?: string | null;
  oauth_scope?: string | null;
  session_configured: boolean;
  /** 共通 .env の PLATFORM_SERVICE_TOKEN_SECRET が 32 文字以上あるか（値は返らない）。 */
  service_token_configured: boolean;
  /** OCI 署名: 「システム設定 › OCI 認証」の API キーを読み込めるか（値は返らない。#5932）。 */
  oci_signature_configured?: boolean;
  /**
   * ツールの注釈（readOnlyHint）を既定の判定に使うか（#1832。標準の接続は常に true）。A2A の接続では、
   * その Agent を既定で承認なしに呼ぶか（#5932）。
   */
  trust_tool_annotations?: boolean;
}

/** 接続の追加の画面の既定値（#5932）。`id` ごとの表示名は画面（i18n）が持つ。 */
export interface McpConnectionPreset {
  id: string;
  protocol: McpConnectionProtocol;
  auth_mode: McpAuthMode;
  /** URL の雛形（host まで決まった先頭の部分）。 */
  base_url_prefix: string;
  /** 入力する URL の形の例。 */
  base_url_example: string;
  timeout_seconds: number;
}

export interface McpConnectionsData {
  connections: McpConnectionSettings[];
  /** 追加の画面で選べる既定値（AIDP を配備した構成だけ。無ければ空）。 */
  presets?: McpConnectionPreset[];
}

export interface McpConnectionWritePayload {
  server_id?: string;
  label?: string | null;
  protocol?: McpConnectionProtocol;
  base_url?: string | null;
  agent_card_url?: string | null;
  auth_mode?: McpAuthMode;
  api_key?: string | null;
  timeout_seconds?: number;
  session_id?: string | null;
  oauth_token_url?: string | null;
  oauth_client_id?: string | null;
  oauth_client_secret?: string | null;
  oauth_scope?: string | null;
  service_audience?: string | null;
  trust_tool_annotations?: boolean;
}

export interface ExternalMcpToolInfo {
  name: string;
  /** 人が読む表示名（モデルには渡さない）。 */
  title?: string | null;
  description: string;
  input_schema: Record<string, unknown>;
  output_schema?: Record<string, unknown> | null;
  server_id?: string | null;
  /** MCP の readOnlyHint。注釈を信頼する接続では、true のツールは既定で承認なし。 */
  read_only: boolean;
  /** ツール権限で個別に決めていないときの判定（#1832）。 */
  default_decision?: "allow" | "ask" | "deny" | null;
  /** Agent のモデルに渡すツール名（`<接続>__<ツール>`）。 */
  function_name?: string | null;
  metadata: Record<string, unknown>;
}

export interface ExternalMcpToolsData {
  tools: ExternalMcpToolInfo[];
  /**
   * A2A の接続（#5932）では `protocol: "a2a"` と、読んだ Agent card の
   * `agent_card: { name, description, protocol_version, version }`。
   */
  metadata: Record<string, unknown>;
}

export interface AgentSkill {
  /** 編集の版。保存のときに `If-Match` で送る（#7588）。 */
  etag: string;
  id: string;
  name: string;
  description: string;
  instructions: string;
  mcp_requirements: { server_id: string; tool_names: string[] }[];
  /**
   * 結果の回答をそのまま実行の最終の回答にするツール（#5342。組み込みの rag-chat・rag-search）。無ければ空として扱う。
   * このスキルを選んだ業務 Agent は RAG の回答をそのまま返す（業務 Agent の指示で回答の書き方は変わらない）。
   */
  final_answer_tools?: { server_id: string; tool_name: string }[];
  /**
   * 資料・業務データのツール（RAG・NL2SQL・登録した MCP 接続。一覧・推薦を除く）を宣言したスキルか（スキルの一覧だけが返す。#5859）。
   * 業務 Agent の編集は、これを選んだときだけ「資料・データで確かめていない回答」の設定を出す。
   */
  grounding?: boolean;
  /**
   * このスキルを選ぶと、RAG の回答をそのまま返さずにモデルが回答を書くか（スキルの一覧だけが返す。backend の
   * `model_writes_answer`。#5867）。回答のツールを宣言せずにツールを使うスキル（データつき・ファイルを作るスキルなど）。
   */
  model_writes_answer?: boolean;
  /** SKILL.md と同じディレクトリの references/ の参照文書（パスと文字数。本文は返さない。#1803）。 */
  references: { path: string; characters: number }[];
  enabled: boolean;
  tags: string[];
  source: string;
  created_at?: string;
  updated_at?: string;
}

export interface AgentSkillListData {
  skills: AgentSkill[];
  metadata: Record<string, unknown>;
}

export interface AgentSkillWritePayload {
  id?: string;
  name?: string;
  description?: string;
  instructions?: string;
  mcp_requirements?: { server_id: string; tool_names: string[] }[];
  enabled?: boolean;
  tags?: string[];
}

export interface TraceExportRetryData {
  attempted: number;
  succeeded: number;
  requeued: number;
  dropped: number;
  skipped: number;
  queue_size: number;
}

export interface TracePolicySettings {
  trace_events_enabled: boolean;
  trace_events_buffer_size: number;
  trace_events_retention_seconds: number;
  trace_sample_rate: number;
}

export interface ToolPolicySettings {
  /** 編集の版。保存のときに `If-Match` で送る（#7588）。 */
  etag: string;
  default_mode: "approval" | "deny";
  allow: string[];
  ask: string[];
  deny: string[];
}

/** 指示の差分の 1 行（固定した版 → 今のスキル。#1867）。 */
export interface SkillDiffLine {
  kind: "hunk" | "context" | "added" | "removed";
  text: string;
}

export interface SkillSnapshot {
  name: string;
  description: string;
  enabled: boolean;
  tools: string[];
  references: string[];
}

/** 固定したスキルと今のスキルの差（#1867）。 */
export interface SkillUpdateDetail {
  skill_id: string;
  change: "changed" | "removed";
  pinned: SkillSnapshot;
  current: SkillSnapshot | null;
  instructions_diff: SkillDiffLine[];
  truncated: boolean;
  tools_added: string[];
  tools_removed: string[];
  references_added: string[];
  references_removed: string[];
  references_changed: string[];
}

export interface AgentSkillUpdates {
  agent_id: string;
  published_version: number | null;
  items: SkillUpdateDetail[];
}

export interface SkillUpdatePublishResult {
  agent_id: string;
  name: string;
  status: "published" | "skipped";
  version: number | null;
  previous_version: number | null;
  reason: string | null;
}

export type FeedbackPeriodDays = ReportPeriodDays;

export interface FeedbackSummary {
  unretried_unresolved?: number;
  regenerated_questions?: number;
  resolved_after_retry?: number;
  rated_runs: number;
  total: number;
  helpful: number;
  not_helpful: number;
  /** 評価が 0 件のときは null。 */
  helpful_rate: number | null;
  reason_counts: { reason: FeedbackReason; count: number }[];
  /** 管理者の評価の件数と、そのうち解決しなかった件数。 */
  admin_reviewed: number;
  admin_not_helpful: number;
}

export interface FeedbackItem {
  run_id: string;
  thread_id: string | null;
  agent_id: string;
  agent_name: string;
  /** 会話の本人（Run の作成者）。 */
  user_uuid: string | null;
  display_name: string;
  question: string;
  answer: string;
  /** 本人の評価・管理者の評価（どちらかは必ずある）。 */
  feedback: RunFeedback | null;
  admin_review: RunFeedback | null;
  reviewer_display_name: string;
  /** 新しい方の評価の日時。 */
  updated_at: string;
}

/**
 * フィードバックの集計と一覧（共通の `Page` に集計を足した形。#1266）。
 * `items` は絞り込みに合う評価のうち `offset` から `limit` 件（新しい順）、`total` は絞り込みに合う評価の件数
 * （ページングの総数。`summary.total` は期間内の評価の件数で別）。
 */
export interface FeedbackReport extends Page<FeedbackItem> {
  days: FeedbackPeriodDays;
  source: ReportSource;
  since: string;
  until: string;
  summary: FeedbackSummary;
  /** 直前の同じ長さの期間。 */
  previous: FeedbackSummary;
}

export interface FeedbackFilters {
  days: FeedbackPeriodDays;
  agentId?: string;
  rating?: FeedbackRating;
  reason?: FeedbackReason;
  offset?: number;
  limit?: number;
  /** 列見出しの並べ替え（既定の並びのときは渡さない。#7461）。 */
  sort?: DataTableSort;
}

/**
 * 確かめるべき実行のシグナルの種類（表示の順。#1822）。定義は backend の `run_signals.py`。
 * - not_helpful: 本人か管理者の評価が「解決しなかった」
 * - ungrounded_answer: 資料・業務データのツールを呼ばずに作った回答を、注意を付けてそのまま出した（#5859）
 * - unanswered: 回答の対応が「根拠不足」か「人への引き継ぎ」
 * - approval_rejected / tool_failed / run_failed: 承認の却下・ツールの失敗・実行の失敗と取り消し
 */
export const SIGNAL_KINDS = [
  "not_helpful",
  "ungrounded_answer",
  "unanswered",
  "approval_rejected",
  "tool_failed",
  "run_failed",
] as const;
export type SignalKind = (typeof SIGNAL_KINDS)[number];

export interface SignalSummary {
  /** 期間に作った、終わった実行（品質評価の実行を除く）。 */
  runs: number;
  /** シグナルのある実行。 */
  flagged: number;
  /** 対象の実行が 0 件のときは null。 */
  flagged_rate: number | null;
  /** すべての種類（表示の順。0 件も含む。1 つの実行が複数に入る）。 */
  counts: { kind: SignalKind; count: number }[];
}

export interface SignalItem {
  run_id: string;
  thread_id: string | null;
  agent_id: string;
  agent_name: string;
  user_uuid: string | null;
  display_name: string;
  question: string;
  answer: string;
  status: RunState["status"];
  signals: SignalKind[];
  answer_outcome: string | null;
  /** 回答の対応を決めた手がかり（#5859。記録の無い古い実行は null）。 */
  answer_basis?: string | null;
  tool_failures: number;
  approvals_rejected: number;
  /** 業務データの道具の成功した呼び出しの数（記録の無い古い実行は null。#1834）。 */
  data_tool_calls: number | null;
  feedback: RunFeedback | null;
  admin_review: RunFeedback | null;
  created_at: string;
}

/** 確かめるべき実行の集計と一覧（#1822）。`total` は種類の絞り込みに合う実行の件数。 */
export interface SignalReport extends Page<SignalItem> {
  days: FeedbackPeriodDays;
  source: ReportSource;
  since: string;
  until: string;
  kind: SignalKind | null;
  summary: SignalSummary;
  /** 直前の同じ長さの期間。 */
  previous: SignalSummary;
}

export interface SignalFilters {
  days: FeedbackPeriodDays;
  agentId?: string;
  kind?: SignalKind;
  offset?: number;
  limit?: number;
  /** 列見出しの並べ替え（既定の並びのときは渡さない。#7461）。 */
  sort?: DataTableSort;
}

/** 承認の詳細に付ける実行の要約（step・Event・成果物は持たない。詳細は `getRun`。#1897）。 */
export interface RunSummary {
  id: string;
  goal: string;
  agent_id: string;
  status: RunState["status"];
}

/** 承認の一覧の 1 行（#1897）。引数などの詳細は `getApproval`。 */
export interface ApprovalSummary {
  id: string;
  run_id: string;
  tool_name: string;
  status: ApprovalRequest["status"];
  created_at: string;
  decided_by?: string | null;
  decided_at?: string | null;
  run_goal: string;
  run_status: RunState["status"];
  agent_id: string;
}

export interface ApprovalListFilters {
  /** `decided` は判断済み（承認・却下・取り消し）。省略はすべて。 */
  status?: "pending" | "decided";
  q?: string;
  limit: number;
  offset: number;
}

export type ApprovalsPage = Page<ApprovalSummary> & { unfiltered_total: number };

/** 承認の詳細（承認と、その実行の要約）。`user_display_names` は判断者（ログイン ID）→ 表示名（#1696）。 */
export interface ApprovalDetail {
  approval: ApprovalRequest;
  run: RunSummary;
  user_display_names?: Record<string, string>;
}

/** 組み込み Runtime で選べるモデル（システム設定 > モデル の登録モデル。#754）。 */
export interface BuiltinRuntimeModel {
  model_id: string;
  display_name: string;
}

/** 組み込み Runtime（OpenAI Agents SDK + OCI Enterprise AI）の状態。API key は含まない（#754）。 */
export interface BuiltinRuntimeStatus {
  id: string;
  name: string;
  sdk: string;
  sdk_version: string;
  model_provider: string;
  /** 既定のテキストモデル（空なら未設定）。 */
  model_id: string;
  ready: boolean;
  error_code?: string | null;
  message?: string | null;
  models: BuiltinRuntimeModel[];
  /** 資料・データで確かめていない回答に付ける注意の文（#5859。業務 Agent の編集の案内に差し込む）。 */
  ungrounded_notice?: string;
}

/** Sandbox を使えるか（`GET /api/runtime/sandbox` の `status`。#5128）。 */
export interface SandboxStatus {
  usable: boolean;
  reason: "not_configured" | "disabled" | "forbidden" | "unreachable" | null;
  project_enabled: boolean | null;
  /** 外部通信の方針（`ALLOW_ALL`・`DENY_ALL`・`ALLOW`〔宛先を指定した許可〕・`CUSTOM`〔自分のネットワーク〕）。 */
  network_mode: string | null;
  accessible: boolean | null;
}

export interface SandboxSettings {
  enabled: boolean;
  project_ocid: string;
  region: string;
}

export interface SandboxData {
  enabled: boolean;
  /** 管理者以外には返らない（null）。`etag` は編集の版で、保存のときに `If-Match` で送る（#7588）。 */
  etag: string | null;
  project_ocid: string | null;
  region: string | null;
  regions: string[];
  /** オフの間は確かめない（null）。 */
  status: SandboxStatus | null;
}

/**
 * 業務 Agent・スキル・MCP 接続・実行などの保存先（#839）。`persistent` が false なら再起動で消える。
 * `reason`: `memory_backend` は DB は設定済みで保存先にメモリを明示、`restart_required` は既定（auto）で DB も
 * 設定済みだが起動時は未設定だった（再起動で DB になる）、`database_not_configured` は DB が未設定、
 * `checkpoint_invalid` は既定（auto）で保存済みの checkpoint 全体を読めず、上書きしないようメモリにした（#853）。
 */
export interface RuntimeStorageStatus {
  backend: "memory" | "file" | "oracle_checkpoint" | "oracle_normalized";
  /** 設定の値（`AGENT_RUNTIME_REPOSITORY_BACKEND`。既定は `auto`。#839）。 */
  configured_backend: string;
  persistent: boolean;
  database_configured: boolean;
  reason: "memory_backend" | "restart_required" | "database_not_configured" | "checkpoint_invalid" | null;
  /** 起動時の読み込みで整合しない状態を直した実行の数（#853）。 */
  repaired_runs?: number;
  /** 直せずに読み込まず、保存先に元の JSON のまま残している実行・業務 Agent の数（#853）。 */
  skipped_runs?: number;
  skipped_agents?: number;
}

/** ロール（共通のロール項目に Agent の権限と対象範囲を足したもの）。 */
export interface SecurityRole {
  role_id: string;
  role_code: string;
  display_name: string;
  description: string;
  is_built_in: boolean;
  archived: boolean;
  version: number;
  permissions: string[];
  agent_ids: string[];
}

/** 権限管理で選べるエージェント（Runtime repository の業務 Agent）。status は enabled / disabled。 */
export interface AgentAccessTarget {
  id: string;
  name: string;
  description: string | null;
  status: string;
}

/** 権限管理の対象の候補の 1 ページ（検索とページング。#608）。 */
export type AccessTargetPage<T> = Page<T>;

/** 権限管理画面の保存（`PUT /api/security/roles/{role_id}/access`）。 */
export interface RoleAccessUpdate {
  role_id: string;
  version: number;
  permissions: string[];
  agent_ids: string[];
}

function jsonBody(body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

export function latestUpdated<T extends { updated_at: string }>(items: readonly T[]): T | undefined {
  return items.reduce<T | undefined>((last, item) => (!last || item.updated_at > last.updated_at ? item : last), undefined);
}

/** 一覧の query（空の値は送らない）。 */
function listQuery(filters: object): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value === undefined || value === null || value === "") continue;
    params.set(key, String(value));
  }
  const query = params.toString();
  return query ? `?${query}` : "";
}

/** 一覧の列見出しの並べ替え（#7461）。既定の並びのときは渡さない（送らない）。 */
function setSortQuery(query: URLSearchParams, sort: DataTableSort | undefined) {
  if (!sort) return;
  query.set("sort", sort.key);
  query.set("order", sort.direction);
}

/** 編集を始めたときの版（楽観ロック）を `If-Match` で送る。 */
const ifMatch = (version: string | number): HeadersInit => ({ "If-Match": `"${version}"` });

export const agentApi = {
  ...chatApi,
  // 組み込み Runtime の状態（SDK の版・既定のモデル・選べるモデル。#754）。
  getRuntimeStatus: () => request<BuiltinRuntimeStatus>("/api/runtime/status"),
  getRuntimeStorage: () => request<RuntimeStorageStatus>("/api/runtime/storage"),
  /** Sandbox の設定と状態（#5128。設定の値は管理者にだけ返る）。 */
  getSandbox: () => request<SandboxData>("/api/runtime/sandbox"),
  putSandbox: (version: string, payload: SandboxSettings) =>
    request<SandboxData>("/api/runtime/sandbox", {
      method: "PUT",
      headers: ifMatch(version),
      body: JSON.stringify(payload),
    }),
  /** 承認の一覧（サーバー側のページングと絞り込み。#1897）。 */
  listApprovals: (filters: ApprovalListFilters) => request<ApprovalsPage>(`/api/approvals${listQuery(filters)}`),
  getApproval: (approvalId: string) => request<ApprovalDetail>(`/api/approvals/${encodeURIComponent(approvalId)}`),
  /** 個人の業務 Agent の共有を申請する（持ち主。#2523）。 */
  requestAgentShare: (agentId: string, note: string) =>
    request<AgentProfile>(`/api/agents/${encodeURIComponent(agentId)}/share-request`, {
      method: "POST",
      body: JSON.stringify({ note }),
    }),
  /** 共有の申請を承認する（Agent 管理。組織の業務 Agent になる。#2523）。`version` は画面で読んだ `share_etag`。 */
  approveAgentShare: (agentId: string, version: string) =>
    request<AgentProfile>(`/api/agents/${encodeURIComponent(agentId)}/share-request/approve`, {
      method: "POST",
      headers: ifMatch(version),
    }),
  /** 共有の申請を却下する（Agent 管理。理由を持ち主に返す。#2523）。 */
  rejectAgentShare: (agentId: string, version: string, reason: string) =>
    request<AgentProfile>(`/api/agents/${encodeURIComponent(agentId)}/share-request/reject`, {
      method: "POST",
      headers: ifMatch(version),
      body: JSON.stringify({ reason }),
    }),
  publishAgent: (agentId: string, version: string, note = "") =>
    request<AgentProfile>(`/api/agents/${encodeURIComponent(agentId)}/publish`, {
      method: "POST",
      headers: ifMatch(version),
      body: JSON.stringify({ note }),
    }),
  /** 公開中の版に固定したスキルと今のスキルの差（#1867）。 */
  getAgentSkillUpdates: (agentId: string) =>
    request<AgentSkillUpdates>(`/api/agents/${encodeURIComponent(agentId)}/skill-updates`),
  /** 選んだ業務 Agent に、スキルの更新だけを取り込んだ新しい版を公開する（#1867）。 */
  publishSkillUpdates: (agentIds: string[], note = "") =>
    request<{ results: SkillUpdatePublishResult[] }>("/api/agent-skill-updates/publish", {
      method: "POST",
      body: JSON.stringify({ agent_ids: agentIds, note }),
    }),
  /** まとめての再公開を取り消す（公開中の版を前の版へ。下書きは変えない。#1867）。 */
  rollbackSkillUpdates: (items: { agent_id: string; version: number }[]) =>
    request<{ agents: AgentListItem[] }>("/api/agent-skill-updates/rollback", {
      method: "POST",
      body: JSON.stringify({ items }),
    }),
  restoreAgentVersion: (agentId: string, version: number) =>
    request<AgentProfile>(
      `/api/agents/${encodeURIComponent(agentId)}/versions/${version}/restore`,
      { method: "POST" },
    ),
  /** フィードバックの集計と一覧（#774）。 */
  getFeedbackReport: (filters: FeedbackFilters) => {
    const query = new URLSearchParams({ days: String(filters.days) });
    if (filters.agentId) query.set("agent_id", filters.agentId);
    if (filters.rating) query.set("rating", filters.rating);
    if (filters.reason) query.set("reason", filters.reason);
    setSortQuery(query, filters.sort);
    if (filters.offset) query.set("offset", String(filters.offset));
    if (filters.limit) query.set("limit", String(filters.limit));
    return request<FeedbackReport>(`/api/feedback?${query.toString()}`);
  },
  /** 確かめるべき実行（暗黙のシグナル。#1822）。 */
  getFeedbackSignals: (filters: SignalFilters) => {
    const query = new URLSearchParams({ days: String(filters.days) });
    if (filters.agentId) query.set("agent_id", filters.agentId);
    if (filters.kind) query.set("kind", filters.kind);
    setSortQuery(query, filters.sort);
    if (filters.offset) query.set("offset", String(filters.offset));
    if (filters.limit) query.set("limit", String(filters.limit));
    return request<SignalReport>(`/api/feedback/signals?${query.toString()}`);
  },
  listAgentTemplates: () => request<{ templates: AgentTemplate[] }>("/api/agent-templates"),
  /** 業務の説明から下書きを提案する（#2519。Agent 管理だけ。保存はしない）。 */
  suggestAgentDraft: (description: string) =>
    request<AgentDraftSuggestion>("/api/agents/draft-suggestion", {
      method: "POST",
      body: JSON.stringify({ description }),
    }),
  /** 自動実行（#784）。 */
  // 名前で探す一覧の既定の並びは名前の順（#2765）。backend は作成日時の順で返す。
  listAutomations: () =>
    request<{ automations: Automation[]; persistent: boolean }>("/api/automations").then((data) => ({
      ...data,
      automations: sortByName(data.automations, (item) => item.name, (item) => item.id),
    })),
  getAutomation: (automationId: string) =>
    request<AutomationDetail>(`/api/automations/${encodeURIComponent(automationId)}`),
  createAutomation: (payload: AutomationInput) =>
    request<Automation>("/api/automations", { method: "POST", body: JSON.stringify(payload) }),
  updateAutomation: (automationId: string, version: string, payload: AutomationInput) =>
    request<Automation>(`/api/automations/${encodeURIComponent(automationId)}`, {
      method: "PUT",
      headers: ifMatch(version),
      body: JSON.stringify(payload),
    }),
  deleteAutomation: (automationId: string) =>
    request<null>(`/api/automations/${encodeURIComponent(automationId)}`, { method: "DELETE" }),
  automationApprovalTools: (agentId: string) =>
    request<AutomationToolCheck>(`/api/automations/agents/${encodeURIComponent(agentId)}/approval-tools`),
  runAutomation: (automationId: string) =>
    request<AutomationFired>(`/api/automations/${encodeURIComponent(automationId)}/run`, { method: "POST" }),
  /** 品質評価（#776）。 */
  listEvaluationSets: (agentId?: string) =>
    request<{ sets: EvaluationSetItem[] }>(
      `/api/evaluation-sets${agentId ? `?${new URLSearchParams({ agent_id: agentId }).toString()}` : ""}`
    ).then((data) => ({ ...data, sets: sortByName(data.sets, (item) => item.name, (item) => item.id) })),
  getEvaluationSet: (setId: string) => request<EvaluationSet>(`/api/evaluation-sets/${encodeURIComponent(setId)}`),
  createEvaluationSet: (payload: EvaluationSetInput) =>
    request<EvaluationSet>("/api/evaluation-sets", { method: "POST", body: JSON.stringify(payload) }),
  updateEvaluationSet: (setId: string, version: string, payload: EvaluationSetInput) =>
    request<EvaluationSet>(`/api/evaluation-sets/${encodeURIComponent(setId)}`, {
      method: "PUT",
      headers: ifMatch(version),
      body: JSON.stringify(payload),
    }),
  deleteEvaluationSet: (setId: string) =>
    request<null>(`/api/evaluation-sets/${encodeURIComponent(setId)}`, { method: "DELETE" }),
  /** Excel の評価ケースを読む（保存しない）。行の誤りは `errors` で返り、そのとき `cases` は空。 */
  parseEvaluationCasesXlsx: (file: File) => {
    const body = new FormData();
    body.append("file", file);
    return request<EvaluationCasesData>("/api/evaluation-sets/parse-xlsx", { method: "POST", body });
  },
  downloadEvaluationTemplate: () => requestBlob("/api/evaluation-sets/template.xlsx"),
  downloadEvaluationSetXlsx: (setId: string) =>
    requestBlob(`/api/evaluation-sets/${encodeURIComponent(setId)}/cases.xlsx`),
  /** 終わった評価の結果の Excel（評価ケースの表の右に結果の列。#4221）。 */
  downloadEvaluationResultsXlsx: (jobId: string) =>
    requestBlob(`/api/evaluations/${encodeURIComponent(jobId)}/results.xlsx`),
  /** Run（フィードバック・Run の詳細）から評価ケースの下書きを作る（#810）。 */
  getRunEvaluationCase: (runId: string) =>
    request<EvaluationCaseDraft>(`/api/runs/${encodeURIComponent(runId)}/evaluation-case`),
  /** 評価セットにケースを 1 件足す（同じ質問・上限は 409。#810）。 */
  appendEvaluationCase: (setId: string, payload: EvaluationCase) =>
    request<EvaluationSet>(`/api/evaluation-sets/${encodeURIComponent(setId)}/cases`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  /** 業務 Agent の作成に使った業種テンプレートの評価ケースで評価セットを作る（#810）。 */
  createEvaluationSetFromTemplate: (agentId: string) =>
    request<EvaluationSet>("/api/evaluation-sets/from-template", {
      method: "POST",
      body: JSON.stringify({ agent_id: agentId }),
    }),
  /** 評価を始める（`agent_id` を省くと評価セットの業務 Agent。#1845）。 */
  createEvaluation: (payload: { set_id: string; agent_version?: EvaluationTarget; agent_id?: string; trials?: number }) =>
    request<EvaluationJob>("/api/evaluations", { method: "POST", body: JSON.stringify(payload) }),
  /** 評価の履歴（新しい順のページ。終わった評価は削除せずに残る。#794・#3235）。 */
  listEvaluations: (page: { offset: number; limit: number; sort?: DataTableSort }) => {
    const query = new URLSearchParams({ offset: String(page.offset), limit: String(page.limit) });
    setSortQuery(query, page.sort);
    return request<EvaluationJobsPage>(`/api/evaluations?${query.toString()}`);
  },
  /** 2 つの評価をケースごとに並べて比べる（業務 Agent をまたいでよい。#1845）。 */
  compareEvaluations: (baseJobId: string, targetJobId: string) =>
    request<EvaluationComparison>(
      `/api/evaluations/compare?${new URLSearchParams({ base_job_id: baseJobId, target_job_id: targetJobId }).toString()}`
    ),
  getEvaluation: (jobId: string) => request<EvaluationJob>(`/api/evaluations/${encodeURIComponent(jobId)}`),
  cancelEvaluation: (jobId: string) =>
    request<EvaluationJob>(`/api/evaluations/${encodeURIComponent(jobId)}/cancel`, { method: "POST" }),
  deleteEvaluation: (jobId: string) =>
    request<null>(`/api/evaluations/${encodeURIComponent(jobId)}`, { method: "DELETE" }),
  /** 利用状況（#772）。日は画面のブラウザのタイムゾーンで区切る。 */
  getUsageReport: (days: UsagePeriodDays, timezone: string) =>
    request<UsageReport>(`/api/usage?${new URLSearchParams({ days: String(days), timezone }).toString()}`),
  listRunArtifacts: (runId: string) =>
    request<{ artifacts: Artifact[] }>(`/api/runs/${runId}/artifacts`),
  getRunArtifact: (runId: string, artifactId: string) =>
    request<Artifact>(`/api/runs/${runId}/artifacts/${artifactId}`),
  replayRun: (runId: string) =>
    requestRun(`/api/runs/${runId}/replay`, { method: "POST" }),
  listTools: () =>
    request<{ tools: ToolDefinition[] }>("/api/tools").then((data) => ({
      ...data,
      tools: sortByName(data.tools, (tool) => tool.name),
    })),
  createAgent: (payload: AgentProfileWritePayload) =>
    request<AgentProfile>("/api/agents", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  patchAgent: (agentId: string, version: string, payload: AgentProfilePatchPayload) =>
    request<AgentProfile>(`/api/agents/${agentId}`, {
      method: "PATCH",
      headers: ifMatch(version),
      body: JSON.stringify(payload),
    }),
  /** 有効 / 無効の切り替え。下書きの編集と重ならないので、版を付けない。 */
  setAgentEnabled: (agentId: string, enabled: boolean) =>
    request<AgentProfile>(`/api/agents/${agentId}`, { method: "PATCH", body: JSON.stringify({ enabled }) }),
  deleteAgent: (agentId: string) =>
    request<{ agents: AgentListItem[] }>(`/api/agents/${encodeURIComponent(agentId)}`, { method: "DELETE" }),
  /** 業務 Agent の詳細（下書き・版の履歴）。編集できる人だけが読める。 */
  getAgent: (agentId: string) => request<AgentDetail>(`/api/agents/${encodeURIComponent(agentId)}`),
  /** データの範囲に選べるプロファイル（#1378。編集者として RAG / NL2SQL に問い合わせる）。 */
  listDataScopeCandidates: (connection: AgentDataScopeConnection) =>
    request<DataScopeCandidates>(`/api/agent-data-scopes/${encodeURIComponent(connection)}/candidates`),
  getTracePolicySettings: () =>
    request<TracePolicySettings>("/api/settings/trace-policy"),
  patchTracePolicySettings: (payload: Partial<TracePolicySettings>) =>
    request<TracePolicySettings>("/api/settings/trace-policy", {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  flushTraceExportRetryQueue: (limit = 100, force = false) =>
    request<TraceExportRetryData>(
      `/api/observability/export-retry/flush?limit=${limit}&force=${force}`,
      {
        method: "POST",
      },
    ),
  getToolPolicySettings: () =>
    request<ToolPolicySettings>("/api/settings/tool-policy"),
  // ツールは名前の順（数は数値の順。#2765）。
  listToolPolicyTools: () =>
    request<ToolPolicyToolsData>("/api/settings/tool-policy/tools").then((data) => ({
      ...data,
      tools: sortByName(data.tools, (tool) => tool.name, (tool) => tool.server_id),
    })),
  patchToolPolicySettings: (version: string, payload: Omit<ToolPolicySettings, "etag">) =>
    request<ToolPolicySettings>("/api/settings/tool-policy", {
      method: "PATCH",
      headers: ifMatch(version),
      body: JSON.stringify(payload),
    }),
  listMcpConnections: () =>
    request<McpConnectionsData>("/api/settings/mcp-connections"),
  createMcpConnection: (payload: McpConnectionWritePayload) =>
    request<McpConnectionSettings>("/api/settings/mcp-connections", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateMcpConnection: (serverId: string, version: string, payload: McpConnectionWritePayload) =>
    request<McpConnectionSettings>(
      `/api/settings/mcp-connections/${encodeURIComponent(serverId)}`,
      { method: "PATCH", headers: ifMatch(version), body: JSON.stringify(payload) },
    ),
  deleteMcpConnection: (serverId: string) =>
    request<McpConnectionsData>(
      `/api/settings/mcp-connections/${encodeURIComponent(serverId)}`,
      { method: "DELETE" },
    ),
  listMcpConnectionTools: (serverId: string) =>
    request<ExternalMcpToolsData>(
      `/api/settings/mcp-connections/${encodeURIComponent(serverId)}/tools`,
    ),
  // 組み込みのスキルも先頭に寄せず、名前の順（#2765）。
  listSkills: () =>
    request<AgentSkillListData>("/api/skills").then((data) => ({
      ...data,
      skills: sortByName(data.skills, (skill) => skill.name, (skill) => skill.id),
    })),
  getSkill: (skillId: string) =>
    request<AgentSkill>(`/api/skills/${encodeURIComponent(skillId)}`),
  createSkill: (payload: AgentSkillWritePayload) =>
    request<AgentSkill>("/api/skills", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateSkill: (skillId: string, version: string, payload: AgentSkillWritePayload) =>
    request<AgentSkill>(`/api/skills/${encodeURIComponent(skillId)}`, {
      method: "PATCH",
      headers: ifMatch(version),
      body: JSON.stringify(payload),
    }),
  /** Agent Skills の形（`<name>/SKILL.md` ＋ `references/`）の zip（#1874）。 */
  exportSkill: (skillId: string) =>
    requestDownload(`/api/skills/${encodeURIComponent(skillId)}/export`, "skill.zip"),
  deleteSkill: (skillId: string) =>
    request<AgentSkillListData>(`/api/skills/${encodeURIComponent(skillId)}`, {
      method: "DELETE",
    }),
  reloadSkills: () =>
    request<AgentSkillListData>("/api/skills/reload", { method: "POST" }),
};

/**
 * 共通のシステム設定の取得の options。共有の画面は TanStack Query の `signal` を渡し、
 * 画面を離れたら取得を止める（#1117）。
 */
export interface SettingsRequestOptions {
  signal?: AbortSignal;
}

export const api = {
  // DB の状態（画面の DB ゲートが使う。3製品共通の判定と契約。ログイン不要。#325）。
  getDatabaseStatus: (options?: { signal?: AbortSignal }) =>
    request<DatabaseStatusData>("/api/ready/database", { signal: options?.signal }),

  // システムテーブル（運用設定。3製品共通のカードと契約。#751）。
  getSystemTablesStatus: (options?: { signal?: AbortSignal }) =>
    request<SystemTablesStatusData>("/api/settings/database/system-tables", { signal: options?.signal }),
  // 後台の操作を始める（202 と開始した時点の状態。#5278）。この要求だけ時間の上限を 60 秒にする。
  initializeSystemTables: (body: SystemTablesInitializeRequest) =>
    request<SystemTablesStatusData>("/api/settings/database/system-tables/initialize", {
      ...jsonBody(body),
      signal: AbortSignal.timeout(SYSTEM_TABLES_INITIALIZE_TIMEOUT_MS),
    }),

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

  getDatabaseSettings: (options: SettingsRequestOptions = {}) =>
    request<DatabaseSettingsData>("/api/settings/database", { signal: options.signal }),
  updateDatabaseSettings: (version: string, body: DatabaseSettingsUpdate) =>
    request<DatabaseSettingsData>("/api/settings/database", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "If-Match": `"${version}"` },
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

  getAdbInfo: (options: SettingsRequestOptions = {}) =>
    request<AdbInfoData>("/api/settings/database/adb", { signal: options.signal }),
  updateAdbSettings: (version: string, body: AdbSettingsUpdate) =>
    request<AdbInfoData>("/api/settings/database/adb/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json", "If-Match": `"${version}"` },
      body: JSON.stringify(body),
    }),
  startAdb: () =>
    request<AdbInfoData>("/api/settings/database/adb/start", {
      method: "POST",
    }),
  stopAdb: () =>
    request<AdbInfoData>("/api/settings/database/adb/stop", { method: "POST" }),
  // 設定: Oracle AI Data Platform の連携の情報（読み取り専用。#5931）
  getAidpIntegration: (options: SettingsRequestOptions = {}) =>
    request<AidpIntegrationData>("/api/settings/database/aidp", { signal: options.signal }),

  // チャットの添付（設定は製品ごと。#2517）
  getGuardrailSettings: (options: SettingsRequestOptions = {}) =>
    request<GuardrailSettingsData>("/api/settings/guardrail", { signal: options.signal }),
  updateGuardrailSettings: (version: string, body: GuardrailSettingsUpdate) =>
    request<GuardrailSettingsData>("/api/settings/guardrail", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "If-Match": `"${version}"` },
      body: JSON.stringify(body),
    }),
  getTraceRecordingSettings: (options: SettingsRequestOptions = {}) =>
    request<TraceRecordingSettingsData>("/api/settings/trace-recording", { signal: options.signal }),
  updateTraceRecordingSettings: (body: { enabled: boolean }) =>
    request<TraceRecordingSettingsData>("/api/settings/trace-recording", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  getChatAttachmentSettings: (options: SettingsRequestOptions = {}) =>
    request<ChatAttachmentSettingsData>("/api/settings/chat-attachments", { signal: options.signal }),
  updateChatAttachmentSettings: (body: ChatAttachmentSettingsUpdate) =>
    request<ChatAttachmentSettingsData>("/api/settings/chat-attachments", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  // 回答の注意書き（設定は製品ごと。#2405・#2449）
  getAnswerNoticeSettings: (options: SettingsRequestOptions = {}) =>
    request<AnswerNoticeSettingsData>("/api/settings/answer-notice", { signal: options.signal }),
  updateAnswerNoticeSettings: (version: string, body: AnswerNoticeSettingsUpdate) =>
    request<AnswerNoticeSettingsData>("/api/settings/answer-notice", {
      method: "PUT",
      headers: { "Content-Type": "application/json", "If-Match": `"${version}"` },
      body: JSON.stringify(body),
    }),

  getUploadStorageSettings: (options: SettingsRequestOptions = {}) =>
    request<UploadStorageSettingsData>("/api/settings/upload-storage", {
      signal: options.signal,
    }),
  updateUploadStorageSettings: (version: string, body: UploadStorageSettingsUpdate) =>
    request<UploadStorageSettingsData>("/api/settings/upload-storage", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "If-Match": `"${version}"` },
      body: JSON.stringify(body),
    }),
  // 入力中の値で OCI Object Storage の bucket と権限を確かめる（保存しない。#2101）。
  testUploadStorageSettings: (body: UploadStorageSettingsUpdate) =>
    request<UploadStorageCheckResult>("/api/settings/upload-storage/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  getOciSettings: (options: SettingsRequestOptions = {}) =>
    request<OciSettingsData>("/api/settings/oci", { signal: options.signal }),
  updateOciSettings: (version: string, body: OciSettingsUpdate) =>
    request<OciSettingsData>("/api/settings/oci", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "If-Match": `"${version}"` },
      body: JSON.stringify(body),
    }),
  updateOciObjectStorageSettings: (version: string, body: OciObjectStorageSettingsUpdate) =>
    request<UploadStorageSettingsData>("/api/settings/oci/object-storage", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "If-Match": `"${version}"` },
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
