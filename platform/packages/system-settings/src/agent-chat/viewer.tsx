import { createContext, useContext, useMemo } from "react";

import { useAuth as useHostAuth, type AuthContextValue } from "../auth/AuthProvider";
import type { HasPermission } from "../index";
import type { CurrentUser } from "./api";

export type ChatViewer = Pick<AuthContextValue<CurrentUser>, "user" | "hasPermission">;

/** ほかの製品でチャットを開いたときの、Agent の API が返した利用者と権限（#7352）。 */
export const ChatViewerContext = createContext<ChatViewer | null>(null);

/** チャットを見ている利用者。Agent の画面では、その画面の認証をそのまま使う。 */
export function useAuth(): ChatViewer {
  const host = useHostAuth<CurrentUser>();
  return useContext(ChatViewerContext) ?? host;
}

/** 「AI 活用」の権限のうち、チャットの中で見るもの（コードは 3 製品で同じ。#7350）。 */
export const MENU_PERMISSIONS = {
  chat: "menu.chat",
  questionTemplates: "menu.question_templates",
  runs: "menu.history",
  personalDocuments: "menu.personal_documents",
} as const;
export const DIRECT_SQL_PERMISSION = "menu.direct_sql";

export const CAPABILITY_PERMISSIONS = {
  /** Run・イベント・成果物の閲覧（viewer）。 */
  runsView: "agent.runs.view",
  /** Run の作成・取消・再開・再実行（operator）。 */
  runsOperate: "agent.runs.operate",
  /** 承認・却下（approver）。 */
  approvalsDecide: "agent.approvals.decide",
  /** 実行履歴の詳細の監査記録の閲覧（auditor）。 */
  auditView: "agent.audit.view",
  /** 自分の業務 Agent の作成（#2523。持ち主として自分の Agent だけを管理する）。 */
  buildAgents: "agent.agents.build",
  /** 共通の質問テンプレートの作成・変更・削除（3 製品共通）。 */
  questionTemplatesManage: "ai_use.question_templates.manage",
  /** 自分の会話を、選んだ人に見せる（既定はどのロールにも付けない。Agent 管理にも含めない。D-7303）。 */
  chatShare: "ai_use.chat.share",
  /** 業務 Agent・スキル・運用設定・システム設定の変更とすべての操作（admin）。 */
  admin: "agent.admin",
} as const;

export type CapabilityPermission =
  (typeof CAPABILITY_PERMISSIONS)[keyof typeof CAPABILITY_PERMISSIONS];

/**
 * 画面で使う capability の判定（backend の `require_*` と同じ組み合わせ）。
 * `agent.admin` はすべての操作を含む（backend の `_require_actor_roles` が admin を常に通す）。
 */
export interface AgentCapabilities {
  /** Control Plane の実データ（Run・Agent・スキル・Runtime など）を読める（viewer 相当のいずれか）。 */
  viewRuns: boolean;
  /** 「実行履歴」の画面を開ける（「AI 活用」の権限。ほかの画面からの導線に使う。#7350）。 */
  openRuns: boolean;
  operateRuns: boolean;
  decideApprovals: boolean;
  viewAudit: boolean;
  /** 業務 Agent を作れる（Agent 管理か、自分の業務 Agent の作成。#2523）。 */
  buildAgents: boolean;
  admin: boolean;
}

export function agentCapabilities(hasPermission: HasPermission): AgentCapabilities {
  const admin = hasPermission(CAPABILITY_PERMISSIONS.admin);
  const operateRuns = admin || hasPermission(CAPABILITY_PERMISSIONS.runsOperate);
  const decideApprovals = admin || hasPermission(CAPABILITY_PERMISSIONS.approvalsDecide);
  const viewAudit = admin || hasPermission(CAPABILITY_PERMISSIONS.auditView);
  return {
    viewRuns:
      operateRuns || decideApprovals || viewAudit || hasPermission(CAPABILITY_PERMISSIONS.runsView),
    openRuns: hasPermission(MENU_PERMISSIONS.runs),
    operateRuns,
    decideApprovals,
    viewAudit,
    buildAgents: admin || hasPermission(CAPABILITY_PERMISSIONS.buildAgents),
    admin,
  };
}

/** ログイン中の利用者の capability。ローカル DEBUG（SYSTEM_ADMIN）はすべて true。 */
export function useCapabilities(): AgentCapabilities {
  const { hasPermission } = useAuth();
  return useMemo(() => agentCapabilities(hasPermission), [hasPermission]);
}
