import { callBodyPath, sortByName, type CallBodyRequest, type ChatHistoryMatch, type FileScopeDocument, type FileScopeSummary, type ProductId } from "@production-ready/ui";
import { DEFAULT_API_ERROR_DETAIL_LABELS, apiErrorDetail, httpApiErrorPresentation, isAbortError, toApiTransportError, type ApiErrorDetailLabels, type ApiErrorPresentable, type ApiErrorPresentation } from "@production-ready/ui";
import { csrfHeader, notifyAuthResponse, type BaseCurrentUser } from "../index";
import { productPath } from "./base-path";
import type { ChatAttachmentApiNotice, ChatAttachmentApiReference, ChatDownloadFormat, ChatModelOption, SelectTarget } from "@production-ready/ui";

export interface ApiResponse<T> {
  data: T;
}

export interface ToolDefinition {
  name: string;
  /** 人が読む表示名（モデルには渡さない）。 */
  title?: string | null;
  description: string;
  input_schema: Record<string, unknown>;
  output_schema: Record<string, unknown>;
  permission_level: "read" | "write" | "sensitive";
  side_effects: boolean;
  timeout_seconds: number;
  max_retries: number;
  audit_tags: string[];
}

export interface ToolCall {
  name: string;
  arguments: Record<string, unknown>;
  trace_id?: string;
  /** 業務 Agent のデータの範囲を当てた記録（#1378。範囲が効かなければ null）。 */
  data_scope?: ToolCallDataScope | null;
  /** 渡す登録済みの資料のうち、同じ名前の別の資料と見分ける説明（文書 ID → 説明。#7268）。 */
  registered_file_notes?: Record<string, string> | null;
  /** 外部への書き込みの論理操作の ID（#2601。副作用のあり得る呼び出しだけ）。 */
  operation_key?: string | null;
}


/** データの範囲を当てた記録（使ったプロファイルと、埋めた / 上書きした / 拒否した / 絞った）。 */
export interface ToolCallDataScope {
  connection: string;
  allowed_profile_ids: string[];
  action?: "filled" | "overridden" | "kept" | "rejected" | "filtered";
  argument?: string;
  profile_id?: string;
  requested_profile_id?: string;
  ignored_knowledge_base_ids?: string[];
}

export interface ToolResult {
  name: string;
  success: boolean;
  output?: Record<string, unknown> | null;
  error?: string | null;
  error_code?: string | null;
  error_details: Record<string, unknown>;
  started_at: string;
  completed_at: string;
  duration_ms: number;
  policy_decision: "allow" | "ask" | "deny";
  approval_required: boolean;
  approval_id?: string | null;
  guardrail_warnings: string[];
  audit_metadata: Record<string, unknown>;
}

export interface RunStep {
  id: string;
  run_id: string;
  kind: string;
  status:
    | "pending"
    | "running"
    | "waiting_approval"
    | "completed"
    | "failed"
    | "cancelled";
  tool_call?: ToolCall | null;
  tool_result?: ToolResult | null;
  approval_id?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
}

export interface RunEvent {
  id: string;
  run_id: string;
  type: string;
  message: string;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface ApprovalRequest {
  id: string;
  run_id: string;
  step_id: string;
  tool_call: ToolCall;
  status: "pending" | "approved" | "rejected" | "cancelled";
  reason: string;
  decided_by?: string | null;
  decided_at?: string | null;
  created_at: string;
}

/** 回答前の確認（#1839）の選択肢・確認事項・答え。backend の `confirmation.py` と同じ形。 */
export interface ConfirmationOption {
  id: string;
  label: string;
  description?: string;
}

export interface ConfirmationItem {
  id: string;
  prompt: string;
  reason?: string;
  selection: "single" | "multiple";
  options: ConfirmationOption[];
}

export interface ConfirmationAnswer {
  item_id: string;
  option_ids: string[];
  other_text: string;
}

/**
 * 回答前の確認の出所。`agent` は Agent 自身の確認（`ask_user_confirmation`。Run は確認待ちで止まる）、
 * `nl2sql` / `rag` はツールの結果の確認（完了した回答に出し、答えで次の回答を作る）。
 */
export type ConfirmationSource = "agent" | "nl2sql" | "rag";

export interface ConfirmationRequest {
  id: string;
  source: ConfirmationSource;
  call_id?: string;
  items: ConfirmationItem[];
  /** 確認の往復の何回目か（1 から）と上限。 */
  round: number;
  max_rounds: number;
  /** 「確認せずに回答」を出すか（backend が決める。今は 3 つの出所とも出す）。 */
  can_skip: boolean;
  status: "pending" | "answered" | "skipped" | "cancelled" | "expired";
  answers: ConfirmationAnswer[];
  created_at: string;
  decided_at?: string | null;
}

/**
 * 回答前の確認の操作。確認を終えるのは「確認せずに回答」（`skip`）だけで、画面は「確認をやめる」を持たない
 * （質問を取り消すのは入力欄の「停止」。#2311）。
 */
export type ConfirmationAction = "answer" | "skip";

export interface ConfirmationDecisionPayload {
  action: ConfirmationAction;
  answers?: ConfirmationAnswer[];
}

/** 回答前の確認の操作の結果。答え・スキップで作った次の回答（ツールの結果の確認）。 */
export interface ConfirmationOutcome {
  run: RunState;
  next_run?: RunState | null;
}

/** ツールの結果の確認に答えて作った回答の、答えの記録（Run の metadata `clarification_response`）。 */
export interface ConfirmationResponseRecord {
  confirmation_id: string;
  source: ConfirmationSource;
  action: "answer" | "skip";
  /** `free_text_only` は選択肢の無い（自由入力だけで答える）確認事項（#3410）。 */
  entries: { item_id: string; prompt: string; selected: string[]; other_text?: string; free_text_only?: boolean }[];
}

export interface RunState {
  id: string;
  goal: string;
  agent_id: string;
  /** 実行した Runtime（新しい Run は組み込み Runtime の "builtin"。#754）。 */
  runtime_id: string;
  status:
    | "queued"
    | "running"
    | "waiting_approval"
    | "waiting_confirmation"
    | "completed"
    | "failed"
    | "cancelled";
  steps: RunStep[];
  events: RunEvent[];
  approvals: ApprovalRequest[];
  /** 回答前の確認（#1839）。古い Run・確認の無い Run は無し / 空。 */
  confirmations?: ConfirmationRequest[];
  artifacts: Artifact[];
  pending_tool_calls: ToolCall[];
  metadata: Record<string, unknown>;
  /** Run を作った利用者（共通認証の user_uuid）。 */
  created_by_user_uuid?: string | null;
  /** 会話（スレッド。#768）。チャットの 1 往復が 1 Run。 */
  thread_id?: string | null;
  /** 質問に添付したファイル（#2517）。 */
  attachments?: ChatAttachmentApiReference[];
  /** 添付を使わなかった・一部だけ使ったことの知らせ（#7123）。 */
  attachment_notices?: ChatAttachmentApiNotice[];
  // 以下は見ている利用者から見た事実（backend の `RunViewer`。#1954）。詳細（`GET /api/runs/{id}`）と会話の Run に
  // 付く。操作の応答の Run には無いことがある（無ければ自分の Run として扱う）。
  /** 見ている利用者が実行した Run か。 */
  executed_by_me?: boolean;
  /** 実行した人の表示名（見る人を問わず。引けなければ空）。 */
  executor_display_name?: string;
  /** 会話の持ち主が見ている利用者か（会話の無い Run は null）。 */
  owned_by_me?: boolean | null;
  /** 会話の持ち主の表示名（会話の無い Run は null。引けなければ空）。 */
  conversation_owner_display_name?: string | null;
  /** 承認・再開・Agent 自身の確認への回答を、見ている利用者ができるか（実行した人と system_admin だけ。#1928）。 */
  can_decide?: boolean;
  /** 保存した根拠のうち、見ている利用者が今の権限で見られない根拠の数（抜粋・文書は届かない。#3252）。 */
  withheld_evidence_count?: number;
  /**
   * 取り消した人と入口（取り消した Run だけ。#3348）。API キーの名前は見ている利用者が見られるキーだけで、見られなければ空
   * （画面は「MCP」だけ）。詳細（`GET /api/runs/{id}`）と会話の Run に付く。
   */
  cancellation?: RunCancellationView | null;
  /** 承認を判断した人の表示名（承認の ID → 表示名。自動の処理と、名前の残っていない利用者は入らない。#7753）。 */
  approval_decider_names?: Record<string, string>;
  /** 回答を評価できるか（backend の `run_ratable`。確認の問いだけの返答は false。#7678）。詳細と会話の Run に付く。 */
  ratable?: boolean;
  /** 回答への評価（#774）。評価していない Run は null / 無し。 */
  feedback?: RunFeedback | null;
  /** 管理者の評価（本人の評価とは別。#774）。 */
  admin_review?: RunFeedback | null;
  /** モデルの利用量（#772）。モデルを呼ぶ前の Run・記録を始める前の Run は null / 無し。 */
  usage?: RunUsage | null;
  /**
   * 処理の経過の span を共通の span の表に書く Run か（#3226 の案 A）。false・無しは古い形式の記録（画面は古い形式の
   * 案内を出す）。処理の経過は `GET /api/runs/{id}/trace`（`agentApi.getRunTrace`）で読む。
   */
  trace_store?: boolean;
  /** 実行の全体の span の trace id（受け付けただけ・開始の前に終わった Run は null）。 */
  trace_id?: string | null;
  /** 表に書けなかった span の数（1 以上なら一部だけの記録）。 */
  trace_dropped_spans?: number;
  created_at: string;
  updated_at: string;
}

/** 出力の項目の型（#2549）。 */
export type AgentOutputFieldType = "text" | "number" | "date" | "boolean";
/** 品質評価での比べ方（#2562）。meaning は文字の項目だけ（ほかの型は backend が exact にする）。 */
export type AgentOutputFieldMatch = "exact" | "meaning";

/** 業務 Agent の出力の項目（#2549。Run に record_output を渡し、記録した値を表で返す）。 */
export interface AgentOutputField {
  key: string;
  label: string;
  type: AgentOutputFieldType;
  required: boolean;
  description: string;
  match?: AgentOutputFieldMatch;
}

/** Run が使ったモデルの量（承認待ちからの再開を含めた累計。#772）。 */
/** 実行の詳細の「取消」（backend の `RunCancellationView`。#3348）。 */
export interface RunCancellationView {
  /** 画面の操作・外部の MCP（API キー）・操作した人の記録の無い自動の取消。 */
  via: "screen" | "mcp" | "system";
  /** 取り消した人の表示名（引けない利用者は空）。 */
  actor_display_name: string;
  by_me: boolean;
  api_key_name: string;
}

export interface RunUsage {
  model: string;
  requests: number;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
}

/** Run の RAG の根拠の原文のプレビュー（#2389。URL は RAG が利用者・根拠・版に縛って署名した短命の URL）。 */
export interface RunSourcePreview {
  kind: "pdf" | "image" | "text" | "unsupported";
  file_name: string;
  pages: { page_number: number; width: number; height: number }[];
  /** ページの画像の URL のひな形（`{page}` をページ番号に置き換え、query の `dpi` で解像度）。 */
  page_url_template: string | null;
  content_url: string;
  /** 強調する位置を決める根拠の metadata（頁・bbox・要素の表示領域）。 */
  highlight_metadata: Record<string, unknown>;
  /** 引用した版が消えていて、今の版で本文が同じ箇所を表示しているか（#4169）。 */
  carried_over: boolean;
  expires_at: string;
  expires_in_seconds: number;
}

export interface Artifact {
  id: string;
  name: string;
  kind: string;
  content: Record<string, unknown>;
  content_ref?: {
    backend: string;
    uri: string;
    content_type: string;
    size_bytes?: number | null;
    sha256?: string | null;
  } | null;
  created_at: string;
}

/**
 * 業務 Agent の一覧の 1 件（`GET /api/agents`）。選ぶ・名前で示す・状態を示すための要約で、指示・データの範囲・版の
 * 中身は無い（編集できる人が詳細の API で読む）。編集できない人には、公開中の版の内容が届く。
 */
export interface AgentListItem {
  id: string;
  /** 下書きの編集の版（`AgentProfile.etag`）。編集できない業務 Agent では空。 */
  etag: string;
  name: string;
  description: string;
  skill_ids: string[];
  /** モデル（空なら既定のテキストモデル）。編集できる人には下書きのモデル。 */
  model_id: string;
  /** 公開中の版のモデル（空なら既定のテキストモデル）。 */
  published_model_id: string;
  published_version: number | null;
  /** 最後に公開した版の番号（無ければ 0）。 */
  latest_version: number;
  unpublished_changes: boolean;
  draft_changed: boolean;
  skill_updates: string[];
  unavailable_skill_ids: string[];
  skill_policy: SkillPolicy;
  output_fields: AgentOutputField[];
  template_id: string;
  enabled: boolean;
  source: string;
  created_at: string;
  owner_user_uuid: string | null;
  /** 共有の申請の状態。編集できない業務 Agent では null。 */
  share_request: AgentShareRequest | null;
}

/** 業務 Agent の下書き・版・設定のすべて（編集できる人だけが読む）。 */
export interface AgentProfile {
  id: string;
  /** 下書きの編集の版。保存・公開のときに `If-Match` で送る（#7584。有効 / 無効では変わらない）。 */
  etag: string;
  name: string;
  description: string;
  instructions: string;
  skill_ids: string[];
  /** 組み込み Runtime で使うモデル（空なら既定のテキストモデル。#754）。 */
  model_id?: string;
  /** 公開した版（#770）。利用者の Run は公開中の版（published_version）で実行する。 */
  versions: AgentVersion[];
  published_version: number | null;
  /** 下書きに公開していない変更があるか（公開した版が無いときも true。スキルの更新も含む。#1855）。 */
  unpublished_changes: boolean;
  /** 下書きの項目（名前・指示・スキルの選択など）が公開中の版と違うか（スキルの更新は含めない）。 */
  draft_changed?: boolean;
  /** 公開中の版に固定した後に中身が変わった（消えた）スキルの ID（#1855）。 */
  skill_updates?: string[];
  /**
   * 下書き・公開中の版が選んだのに、今は無いスキルの ID（#5342。組み込みのスキルの廃止など）。無ければ空として扱う。
   * 下書き・常に最新のスキルを使う版の実行は失敗する（`runtime.skill_unavailable`）。
   */
  unavailable_skill_ids?: string[];
  /** 公開中の版がスキルの中身を固定しているか（false は #1855 より前の版）。 */
  skills_pinned?: boolean;
  /** スキルの更新の扱い（#1867）。pinned = 公開の版に固定（既定）、latest = 常に今のスキル。 */
  skill_policy?: SkillPolicy;
  /** 出力の項目（#2549）。 */
  output_fields?: AgentOutputField[];
  /** 参照付きレポートの形式（API だけで設定する。画面では中身をそのまま示す）。 */
  output_contract?: unknown;
  /** 作成に使った業種テンプレート（#810。空は使っていない）。 */
  template_id?: string;
  /** データの範囲（#1378。接続 → 使えるプロファイルと既定）。無い接続は範囲なし。 */
  data_scopes?: AgentDataScopes;
  /** 回答前の確認（#1839）。曖昧な質問の扱い（既定は確認してから回答する）。 */
  clarification_policy?: ClarificationPolicy;
  /** 確認の上限（往復。1〜6 回、新しく作るときは 3 回。NL2SQL の業務プロファイルと同じ。#6455）。 */
  clarification_max_rounds?: number;
  /** 資料・データで確かめていない回答の扱い（#5859。既定は注意を付けて表示する）。 */
  ungrounded_answer_policy?: UngroundedAnswerPolicy;
  enabled: boolean;
  /** 由来。組み込み（builtin）は削除できない。 */
  source: string;
  created_at: string;
  updated_at: string;
  /** 個人の業務 Agent の持ち主（#2523）。null は組織の業務 Agent。 */
  owner_user_uuid?: string | null;
  /** 共有の申請と承認の記録。 */
  share_request?: AgentShareRequest | null;
  /** 共有の申請と公開中の版の版。承認・却下のときに `If-Match` で送る。 */
  share_etag: string;
}

export interface AgentShareRequest {
  status: "requested" | "rejected" | "approved";
  requested_by_user_uuid?: string;
  approved_name?: string;
  /** 申請したときの公開中の版。今の公開中の版と違う・記録が無い申請は承認できない。 */
  published_version?: number | null;
  note: string;
  requested_at: string;
  /** 却下の理由（status が rejected のとき）。 */
  reason: string;
  decided_at: string | null;
}

/** 曖昧な質問の扱い（#1839）。`confirm` = 確認してから回答する、`assume` = 前提を示して回答する。 */
export type ClarificationPolicy = "confirm" | "assume";

/**
 * 資料・データで確かめていない回答の扱い（#5859）。資料・業務データのツールを 1 つも呼ばずに作った回答を、
 * `annotate` = 注意を付けて表示する（既定）、`refuse` = 表示せず「お答えできません」と返す。
 */
export type UngroundedAnswerPolicy = "annotate" | "refuse";

/** データの範囲を持てる接続（標準の MCP 接続。#1378）。 */
export type AgentDataScopeConnection = "nl2sql" | "rag";

export interface AgentDataScope {
  profile_ids: string[];
  default_profile_id: string;
}

export type AgentDataScopes = Partial<Record<AgentDataScopeConnection, AgentDataScope>>;

/** 公開した業務 Agent の版（#770）。 */
export interface AgentVersion {
  version: number;
  name: string;
  description: string;
  instructions: string;
  skill_ids: string[];
  model_id: string;
  note: string;
  published_at: string;
  published_by?: string | null;
  /** 公開のときに固定したスキルの中身（#1855。null は固定していない版）。 */
  skills?: PinnedSkill[] | null;
  /** スキルの更新の扱い（#1867）。 */
  skill_policy?: SkillPolicy;
  /** 資料・データで確かめていない回答の扱い（#5859）。 */
  ungrounded_answer_policy?: UngroundedAnswerPolicy;
  /** 出力の項目（#2549）。 */
  output_fields?: AgentOutputField[];
  /** 参照付きレポートの形式（API だけで設定する。画面では中身をそのまま示す）。 */
  output_contract?: unknown;
  data_scopes?: AgentDataScopes;
  clarification_policy?: ClarificationPolicy;
  clarification_max_rounds?: number;
}

/** スキルの更新の扱い（#1867）。 */
export type SkillPolicy = "pinned" | "latest";

/** 業務 Agent の公開の版に固定したスキル（#1855）。 */
export interface PinnedSkill {
  id: string;
  name: string;
  description: string;
  content_hash: string;
  skill_updated_at?: string | null;
}

export interface CreateRunPayload {
  goal: string;
  /** 送信の ID（UUID）。同じ ID・同じ内容の送り直しは、前に受け付けた Run が返る（#7603）。 */
  client_request_id?: string;
  agent_id?: string;
  metadata?: Record<string, unknown>;
  /** 利用者がチャットで選んだモデル（#7234）。省略すると業務 Agent のモデル。 */
  model_id?: string;
  /** 公開前の下書きで実行する（Agent 管理の権限が要る。#770）。 */
  draft?: boolean;
  /** 続ける会話（#768）。省略すると新しい会話を始める。 */
  thread_id?: string;
  /** 質問を付ける 1 つ前の Run（`root` は会話の最初のやり直し。省略すると最後に使った分岐。#7236）。 */
  parent_run_id?: string;
  /**
   * 確認の取り消しの操作（#1441・#1445）。`nl2sql` は「データベースの検索は不要」、`rag` は「資料の検索は不要」。
   * この Run ではその種類のツールを使わずに続ける。
   */
  clarification_cancel?: ClarificationKind;
  /** 質問に添付するファイル（添付の API の `attachment_id`。#2517）。 */
  attachment_ids?: string[];
  /** 資料を選んで送り直す質問の範囲（#6057。同じ会話の回答から選ぶ）か、選んだファイル（D-7188・#7352）。 */
  file_scope?: RunFileScopeBody;
  /** 個人用の資料も調べるか（省略すると調べる。#7352）。 */
  include_personal_documents?: boolean;
}

/** 資料を選んで送り直す質問の、RAG の資料の範囲（#6057）。処理は通常の送信と同じで、範囲だけが変わる。 */
export interface RunFileScopeBody {
  /** only = 選んだ資料の中だけを探す / mix = 選んだ資料は必ず使い、外していない残りからも探す。 */
  method: "only" | "mix";
  selected: FileScopeDocument[];
  /** 一覧に出ていて選ばなかった資料。会話で外している資料に足す（明示的に戻すまで使わない）。 */
  excluded?: FileScopeDocument[];
  /** 資料を選んだ元の回答の実行（「選んだファイル」の質問には無い）。 */
  source_run_id?: string;
  /** ファイルを選んだ検索・回答プロファイル（「選んだファイル」の質問だけ）。 */
  search_answer_profile_id?: string;
}

/** 送り直した実行に付く範囲の写し（Run の metadata `file_scope`。通常の質問は method が無い）。 */
export function runFileScope(run: Pick<RunState, "metadata">): FileScopeSummary | null {
  const scope = run.metadata?.file_scope as
    | { method?: unknown; selected?: unknown; excluded_count?: unknown }
    | undefined;
  if (!scope || (scope.method !== "only" && scope.method !== "mix")) return null;
  return {
    method: scope.method,
    selected: Array.isArray(scope.selected) ? scope.selected.length : 0,
    excluded: typeof scope.excluded_count === "number" ? scope.excluded_count : 0,
  };
}

/** 確認の種類（NL2SQL の SQL の生成前の確認・RAG の確認。#1441・#1445）。 */
export type ClarificationKind = "nl2sql" | "rag";

/** チャットの会話の一覧の 1 件（#768）。 */
/** 回答の評価（RAG と同じ値。#774）。 */
export type FeedbackRating = "helpful" | "not_helpful";

/** 解決しなかった理由（表示の順。#774）。 */
export const FEEDBACK_REASONS = [
  "incorrect",
  "incomplete",
  "not_relevant",
  "answer_untrusted",
  "ambiguous_question",
  "wrong_action",
] as const;
export type FeedbackReason = (typeof FEEDBACK_REASONS)[number];

export interface RunFeedback {
  rating: FeedbackRating;
  reason: FeedbackReason | null;
  comment: string;
  /** 利用者が書いた正しい回答（#7352）。 */
  corrected_answer?: string | null;
  /** 評価が届かなかった製品（送り直せる。#7352）。 */
  undelivered?: ("rag" | "nl2sql")[];
  user_uuid: string | null;
  updated_at: string;
  /** 管理者の評価の編集の版。保存のときに `If-Match` で送る（#7588。評価が無いときは `unrated`）。 */
  etag?: string;
}

export interface RunFeedbackPayload {
  rating: FeedbackRating;
  reason?: FeedbackReason;
  comment?: string;
  corrected_answer?: string;
}

export interface ThreadSummary {
  thread_id: string;
  agent_id: string;
  /** 最初の質問の 1 行目。 */
  title: string;
  run_count: number;
  last_status: RunState["status"];
  created_at: string;
  updated_at: string;
  /** 見ている利用者の会話か。system_admin が他の利用者の会話を見るときは false（#1889）。 */
  owned?: boolean;
  /** system_admin の一覧だけに付く利用者の表示名（引けない利用者は空。#1889・#1696）。 */
  actor_display_name?: string;
  /** 検索で一致した所（検索の応答だけ。#7301）。 */
  match?: ChatHistoryMatch | null;
}

/**
 * 会話の一覧の 1 ページ（新しい順。共通の Page。#1265 / #1266）。`history_days` は一覧を絞った期間
 * （最後の更新が直近 N 日。0 は絞らない。#2340）。
 */
export type ThreadsData = Page<ThreadSummary> & { history_days?: number };

export interface ThreadData {
  thread_id: string;
  agent_id: string;
  /** 会話の名前（一覧の `ThreadSummary.title` と同じ）。送信の応答から作った会話は、取り直すまで無い。 */
  title?: string;
  /** 会話の Run（古い順）。 */
  runs: RunState[];
  /** 見ている利用者の会話か（#1889）。 */
  owned?: boolean;
  /** system_admin が見るときの利用者の表示名（#1889）。 */
  actor_display_name?: string;
  /**
   * 持ち主以外（system_admin）が送った往復の、送った人の表示名（Run の ID → 表示名。#1928）。
   * 引けない利用者は空の文字列。
   */
  sender_display_names?: Record<string, string>;
  /** 会話で外している資料（#6057。明示的に戻すまで、この会話の RAG の検索に使わない）。 */
  excluded_documents?: FileScopeDocument[];
  /** 同じ所から分かれた、前と後の質問（Run の ID → 前後の Run の ID。分かれていない Run は無い。#7236）。 */
  branches?: Record<string, { previous_run_id: string | null; next_run_id: string | null }>;
}

/**
 * 承認の判断。決定者（`decided_by`）はログイン中の利用者から server が決めるため送らない（#215）。
 */
export interface ApprovalDecisionPayload {
  approved: boolean;
  comment?: string;
  /** 承認して、今後このツールは自動で実行（ツール権限の allow に足す。Agent 管理だけ。#1832）。 */
  always_allow?: boolean;
}

// --- 認証（platform の共通認証。#215） ---

/**
 * `GET /api/auth/me` などが返すログイン中の利用者。`permissions` は implies を展開済み。
 * `allowed_*_ids` が null なら制限なし（SYSTEM_ADMIN・`agent.admin`・ローカル DEBUG）。
 */
export interface CurrentUser extends BaseCurrentUser {
  allowed_agent_ids: string[] | null;
}


/** サーバー側でページングする一覧の共通の形（backend の `pr_backend_core.Page[T]`。#1266）。 */
export interface Page<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
  has_next: boolean;
}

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
  /** backend の内部の文（英語・技術的な原文）。本文には出さず「詳細」の「元のメッセージ」に出す。 */
  rawMessage?: string;
}

export class ApiError extends Error implements ApiErrorPresentable {
  readonly status: number;
  readonly messages: string[];
  readonly errorCode?: string;
  readonly fieldErrors: ApiFieldError[];
  readonly requestId?: string;
  readonly rawMessage?: string;
  /** 応答に理由がなく、代用の文（「API エラー (状態コード)」）にしたか。文の一致では判定しない。 */
  readonly isFallbackMessage: boolean;

  constructor(status: number, messages: string[], details: ApiErrorDetails = {}) {
    super(messages[0] ?? `API エラー (${status})`);
    this.name = "ApiError";
    this.status = status;
    this.isFallbackMessage = messages.length === 0;
    this.messages = messages.length > 0 ? messages : [`API エラー (${status})`];
    this.errorCode = details.errorCode;
    this.fieldErrors = details.fieldErrors ?? [];
    this.requestId = details.requestId;
    this.rawMessage = details.rawMessage;
  }

  /** 失敗の面の要約と「詳細」（共通の `ApiErrorBanner` / `presentApiError`。#906）。 */
  toApiErrorPresentation(labels: ApiErrorDetailLabels = DEFAULT_API_ERROR_DETAIL_LABELS): ApiErrorPresentation {
    // 理由の無い応答の代用の文は要約にしない（要約は画面の既定の文、状態コードは「詳細」にだけ出る。#6223）。
    const presentation = httpApiErrorPresentation(
      this.isFallbackMessage ? { ...this, messages: [] } : this,
      labels,
    );
    return {
      ...presentation,
      details: [...presentation.details, ...apiErrorDetail(labels.rawMessage, this.rawMessage)],
    };
  }
}

interface ErrorBody {
  detail?: unknown;
  error_messages?: unknown;
  error_code?: unknown;
  /** Control Plane の error code の付いたエラーの補足（`reason` は内部の原文）。 */
  error_details?: { reason?: unknown } | null;
  problem?: { field_errors?: unknown; request_id?: unknown } | null;
}

function fieldErrorsOf(value: unknown): ApiFieldError[] {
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

/** エラー応答（ApiResponse envelope / FastAPI の detail）から ApiError を作る。 */
async function apiErrorFrom(response: Response): Promise<ApiError> {
  // 本文が無い・JSON でない応答（前段の proxy の 502 / 504 など）は、英語の statusText（`Bad Gateway` 等）を
  // 出さず、ApiError の既定の文にする（#906）。
  let detail = "";
  let body: ErrorBody = {};
  try {
    body = ((await response.json()) ?? {}) as ErrorBody;
    if (Array.isArray(body.error_messages) && typeof body.error_messages[0] === "string") {
      detail = body.error_messages[0];
    } else if (typeof body.detail === "string") {
      detail = body.detail;
    } else if (
      body.detail &&
      typeof body.detail === "object" &&
      "message" in body.detail &&
      typeof body.detail.message === "string"
    ) {
      detail = body.detail.message;
    }
  } catch {
    // Ignore non-JSON error bodies.
  }
  const problemRequestId =
    typeof body.problem?.request_id === "string" ? body.problem.request_id : undefined;
  return new ApiError(response.status, detail ? [detail] : [], {
    errorCode: typeof body.error_code === "string" ? body.error_code : undefined,
    fieldErrors: fieldErrorsOf(body.problem?.field_errors),
    requestId: response.headers.get("X-Request-ID") || problemRequestId,
    rawMessage: typeof body.error_details?.reason === "string" ? body.error_details.reason : undefined,
  });
}

/** 状態を変える method のとき Cookie の CSRF token を `X-CSRF-Token` として付けた headers を作る。 */
function withCsrfHeaders(method: string | undefined, headers: Headers): Headers {
  for (const [name, value] of Object.entries(csrfHeader(method ?? "GET"))) {
    headers.set(name, value);
  }
  return headers;
}


/**
 * Cookie セッションで API を呼ぶ（#215）。状態を変える method には CSRF header を付け、
 * 401 / 403 は共通の認証イベントで通知する。
 */
async function fetchWithSession(path: string, init: RequestInit = {}, product: ProductId = "agent"): Promise<Response> {
  const isFormData = init.body instanceof FormData;
  const headers = new Headers(isFormData ? undefined : { "Content-Type": "application/json" });
  new Headers(init.headers).forEach((value, name) => headers.set(name, value));
  let response: Response;
  try {
    // 配信の基点（`/agent/` など。#1316）はここで付ける。各 API の path は `/api/...` のまま書く。
    response = await fetch(productPath(product, path), {
      ...init,
      credentials: "same-origin",
      headers: withCsrfHeaders(init.method, headers),
    });
  } catch (cause) {
    throw transportFailure(cause, path, init.method);
  }
  // 403 は error_code が経路の権限拒否のときだけ権限なしの画面へ移す。権限の付与の制限などは
  // 呼び出した画面がその場で理由を表示する（#224）。本文は消費しない。
  if (!response.ok) void notifyAuthResponse(response);
  return response;
}

/**
 * fetch・本文の読み取りが投げた例外のうち、timeout・通信断（`TypeError: Failed to fetch` など）を利用者向けの
 * `ApiTransportError`（日本語の文 + 次の操作。英語の元の文は「詳細」に出す）にする。中止などはそのまま返す（#906）。
 */
function transportFailure(cause: unknown, path: string, method: string | undefined): unknown {
  if (isAbortError(cause)) return cause;
  return toApiTransportError(cause, { method: (method ?? "GET").toUpperCase(), path }) ?? cause;
}

/** backend の組み込みの業務 Agent（`DEFAULT_AGENT_ID`）。 */
const DEFAULT_AGENT_ID = "default";

/** 業務 Agent を共有の選択欄（`TargetSelectField` / `targetOptions`）の対象にする（#7501）。 */
export function agentTarget(agent: Pick<AgentProfile, "id" | "name" | "description">): SelectTarget {
  return {
    id: agent.id,
    name: agent.name,
    description: agent.description,
    isDefault: agent.id === DEFAULT_AGENT_ID,
  };
}

/**
 * 一覧は名前の順（#2765）なので、既定の選択に「先頭」を使わない。業務 Agent の既定は最初に作られたもの
 * （backend の作成の順の先頭＝組み込みの既定）、評価セットの既定は最後に更新したもの。
 */
export function oldestCreated<T extends { created_at: string }>(items: readonly T[]): T | undefined {
  return items.reduce<T | undefined>((first, item) => (!first || item.created_at < first.created_at ? item : first), undefined);
}

/** ApiResponse を展開し data のみ返す。エラー時は ApiError を投げる。`product` はほかの製品の API を読むとき（#7352）。 */
export async function request<T>(path: string, init?: RequestInit, product?: ProductId): Promise<T> {
  const response = await fetchWithSession(path, init, product);
  if (!response.ok) {
    throw await apiErrorFrom(response);
  }
  let json: ApiResponse<T>;
  try {
    json = (await response.json()) as ApiResponse<T>;
  } catch (cause) {
    throw transportFailure(cause, path, init?.method);
  }
  return json.data;
}

/** ファイルの応答（CSV など）を Blob で受け取る。エラー時は ApiError を投げる。 */
export async function requestBlob(path: string): Promise<Blob> {
  const response = await fetchWithSession(path);
  if (!response.ok) {
    throw await apiErrorFrom(response);
  }
  try {
    return await response.blob();
  } catch (cause) {
    throw transportFailure(cause, path, "GET");
  }
}

/** ダウンロードの本体と、応答の `Content-Disposition` の名前（無ければ `fallbackName`）。 */
export async function requestDownload(path: string, fallbackName: string): Promise<{ blob: Blob; fileName: string }> {
  const response = await fetchWithSession(path);
  if (!response.ok) {
    throw await apiErrorFrom(response);
  }
  const disposition = response.headers.get("content-disposition") ?? "";
  // 日本語の名前は `filename*`（UTF-8）にだけ入る。
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
  const fileName = encoded
    ? decodeURIComponent(encoded)
    : (/filename="([^"]+)"/.exec(disposition)?.[1] ?? fallbackName);
  try {
    return { blob: await response.blob(), fileName };
  } catch (cause) {
    throw transportFailure(cause, path, "GET");
  }
}

export function requestRun(path: string, init?: RequestInit): Promise<RunState> {
  return request<RunState>(path, init);
}

/**
 * Run の処理の経過（共通の span の表の snapshot。#3226 の案 A）。`events` は未検証の入力で、
 * `useTraceProgressSnapshot` が検証する。
 */
export interface RunTraceData {
  target_id: string;
  trace_id: string | null;
  events: unknown;
  /** 表に書けなかった span の数（1 以上なら「一部の処理だけを記録しています。」）。 */
  dropped_spans: number;
  read_truncated?: boolean;
}

export interface ToolAuditRecord {
  step_id: string;
  tool_name: string;
  status: string;
  approval_id?: string | null;
  approval_status?: string | null;
  policy_decision?: string | null;
  permission_level?: string | null;
  side_effects?: boolean | null;
  started_at?: string | null;
  completed_at?: string | null;
  duration_ms?: number | null;
  success?: boolean | null;
  error?: string | null;
  error_code?: string | null;
  guardrail_warnings: string[];
  trace_id?: string | null;
  artifact_ids: string[];
  audit_metadata: Record<string, unknown>;
}

export interface RunAuditData {
  run_id: string;
  goal: string;
  status: string;
  records: ToolAuditRecord[];
}

export const agentApi = {
  getRun: (runId: string) => requestRun(`/api/runs/${encodeURIComponent(runId)}`),
  getRunAudit: (runId: string) => request<RunAuditData>(`/api/runs/${encodeURIComponent(runId)}/audit`),
  resumeRun: (runId: string) => requestRun(`/api/runs/${encodeURIComponent(runId)}/resume`, { method: "POST" }),
  /**
   * 会話の一覧。`draft` は業務 Agent の編集画面で下書きを試した会話（#2515。Agent 管理だけ）。`query` があれば、
   * 本人の会話をその語で探す（期間の外も。語は URL に書かず本文で送る。#7301）。
   */
  listThreads: (
    agentId: string | undefined,
    page: { limit: number; offset: number },
    options: { draft?: boolean; query?: string; signal?: AbortSignal } = {}
  ) => {
    const params = new URLSearchParams({ limit: String(page.limit), offset: String(page.offset) });
    if (agentId) params.set("agent_id", agentId);
    if (options.draft) params.set("draft", "true");
    return request<ThreadsData>(`/api/threads${options.query ? "/search" : ""}?${params.toString()}`, {
      ...(options.query ? { method: "POST", body: JSON.stringify({ query: options.query }) } : {}),
      signal: options.signal,
    });
  },
  /** 会話の名前の変更（#1817。作った利用者だけ。前後の空白を除いて 1〜80 文字）。 */
  renameThread: (threadId: string, title: string) =>
    request<ThreadSummary>(`/api/threads/${encodeURIComponent(threadId)}`, {
      method: "PATCH",
      body: JSON.stringify({ title }),
    }),
  /** 会話で外した資料を戻し、残りを返す（#6057。次に送る質問から検索に使う）。 */
  restoreThreadDocuments: (threadId: string, documentIds: string[], runId?: string) =>
    request<FileScopeDocument[]>(`/api/threads/${encodeURIComponent(threadId)}/excluded-documents/restore`, {
      method: "POST",
      body: JSON.stringify({ document_ids: documentIds, ...(runId ? { run_id: runId } : {}) }),
    }),
  /** 会話の削除（#1817。Run は残し、会話からだけ外す。回答の作成中・承認待ちは 409）。 */
  deleteThread: (threadId: string) =>
    request<null>(`/api/threads/${encodeURIComponent(threadId)}`, { method: "DELETE" }),
  /** チャットの回答への評価（#774）。会話をした利用者だけ。付け直すと上書きする。 */
  putRunFeedback: (runId: string, payload: RunFeedbackPayload) =>
    requestRun(`/api/runs/${encodeURIComponent(runId)}/feedback`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  /** 管理者の評価（#774。Agent 管理の権限）。 */
  putRunAdminReview: (runId: string, version: string, payload: RunFeedbackPayload) =>
    requestRun(`/api/runs/${encodeURIComponent(runId)}/admin-review`, {
      method: "PUT",
      headers: { "If-Match": `"${version}"` },
      body: JSON.stringify(payload),
    }),
  /** 会話（Run の一覧）。チャットは取り直しの `signal`（中止・待ち時間の上限）を渡す（#1160）。 */
  /** 会話の Run（最後に使った分岐。`runId` があれば、その Run を含む分岐。#7236）。 */
  getThread: (threadId: string, options: { signal?: AbortSignal; runId?: string } = {}) =>
    request<ThreadData>(
      `/api/threads/${encodeURIComponent(threadId)}${options.runId ? `?run_id=${encodeURIComponent(options.runId)}` : ""}`,
      { signal: options.signal }
    ),
  /** 会話を Word か Excel で保存する（`lastRunId` は画面に出ている最後の Run。そこまでの分岐だけ。#7302）。 */
  exportThread: (threadId: string, lastRunId: string, format: ChatDownloadFormat) =>
    requestDownload(
      `/api/threads/${encodeURIComponent(threadId)}/export?format=${format}&run_id=${encodeURIComponent(lastRunId)}`,
      `chat.${format}`
    ),
  /** 1 つの回答とその質問を Word か Excel で保存する（#7302）。 */
  exportRun: (threadId: string, runId: string, format: ChatDownloadFormat) =>
    requestDownload(
      `/api/threads/${encodeURIComponent(threadId)}/runs/${encodeURIComponent(runId)}/export?format=${format}`,
      `chat.${format}`
    ),
  /** 会話の分岐を選ぶ（会話の持ち主だけ。#7236）。 */
  selectThreadBranch: (threadId: string, runId: string) =>
    request<ThreadData>(`/api/threads/${encodeURIComponent(threadId)}/branch`, {
      method: "POST",
      body: JSON.stringify({ run_id: runId }),
    }),
  createRun: (payload: CreateRunPayload) =>
    requestRun("/api/runs", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  /** 利用者がチャットで選べるモデル（3 製品共通。#7234）。 */
  listChatModels: () => request<ChatModelOption[]>("/api/chat-models"),
  /** Run の処理の経過（共通の span の表の snapshot。実行中は画面が読み直す。#3226 の案 A）。 */
  getRunTraceBody: (runId: string, body: CallBodyRequest) =>
    request<unknown>(callBodyPath(`/api/runs/${encodeURIComponent(runId)}/trace`, body), {signal: body.signal}),
  getRunTrace: (runId: string, options: { signal?: AbortSignal } = {}) =>
    request<RunTraceData>(`/api/runs/${encodeURIComponent(runId)}/trace`, { signal: options.signal }),
  /** Run の RAG の根拠の原文のプレビュー（#2389。画面を見ている利用者として RAG が作る）。 */
  getRunSourcePreview: (runId: string, documentId: string, chunkId: string, sharedConversationId?: string | null) =>
    request<RunSourcePreview>(
      // 共有された会話の Run は、見る人には実行の API が 404 なので、共有の API から取る（D-7303）。
      `/api/${sharedConversationId ? `shared-chats/${encodeURIComponent(sharedConversationId)}/` : ""}runs/${encodeURIComponent(runId)}/source-preview?${new URLSearchParams({
        document_id: documentId,
        chunk_id: chunkId,
      }).toString()}`
    ),
  /** 成果物のファイル（#5837）。Cookie セッションで取得する（リンクの直打ちにしない）。 */
  downloadRunArtifactFile: (runId: string, artifactId: string) =>
    requestBlob(`/api/runs/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(artifactId)}/download`),
  cancelRun: (runId: string) =>
    requestRun(`/api/runs/${runId}/cancel`, { method: "POST" }),
  /** 回答前の確認（#1839）に答える・確認せずに回答する。 */
  decideConfirmation: (runId: string, confirmationId: string, payload: ConfirmationDecisionPayload) =>
    request<ConfirmationOutcome>(`/api/runs/${runId}/confirmations/${confirmationId}`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  decideApproval: (approvalId: string, payload: ApprovalDecisionPayload) =>
    requestRun(`/api/approvals/${approvalId}/decision`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  // `model_display_names` は一覧の業務 Agent のモデル（空は既定のテキストモデル）→ 表示名（#7432）。
  listAgents: () =>
    request<{
      agents: AgentListItem[];
      share_approvals?: Array<{ agent_id: string; name: string; decided_at: string | null }>;
      model_display_names?: Record<string, string>;
    }>("/api/agents").then((data) => ({
      ...data,
      // 業務 Agent の選択肢（チャット・実行履歴・品質評価・自動実行）は名前の順（#2765）。
      agents: sortByName(data.agents, (agent) => agent.name, (agent) => agent.id),
    })),
};
