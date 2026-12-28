/**
 * e2e の認証・権限のデータ（#215）。
 *
 * 権限コードとカタログは backend `app/security/permissions.py` の `PERMISSION_CATALOG` と同じ
 * （`permission-catalog.spec.ts` が backend の定義・frontend の `lib/permissions.ts` と一致することを確かめる）。
 * mock-api.ts の既定の利用者はローカル（`PLATFORM_AUTH_MODE=local`）の全権限の利用者なので、
 * 認証を扱わない既存の spec はログインなしで全画面を使える。
 */

type Json = Record<string, unknown>;

export const MENU_PERMISSION_CODES = [
  "menu.chat",
  "menu.search",
  "menu.wiki_search",
  "menu.graph_search",
  "menu.personal_documents",
  "menu.query",
  "menu.direct_sql",
  "menu.sql_to_question",
  "menu.question_templates",
  "menu.history",
  "menu.approvals",
  "menu.agents",
  "menu.skills",
  "menu.automations",
  "menu.evaluation",
  "menu.feedback",
  "menu.usage",
  "menu.security_permissions",
  "menu.settings_guardrail",
  "menu.security_users",
  "menu.security_roles",
  "menu.security_api_keys",
  "menu.settings_system_tables",
  "menu.audit_logs",
  "menu.settings_trace_recording",
  "menu.settings_chat_attachments",
  "menu.settings_answer_notice",
  "menu.runtimes",
  "menu.settings_external_mcp",
  "menu.settings_oci",
  "menu.settings_upload_storage",
  "menu.settings_model",
  "menu.settings_database",
  "menu.settings_appearance",
] as const;

export const CAPABILITY_PERMISSION_CODES = [
  "agent.runs.view",
  "agent.audit.view",
  "agent.runs.operate",
  "agent.approvals.decide",
  "agent.agents.build",
  "agent.admin",
  "ai_use.chat.share",
  "ai_use.question_templates.manage",
] as const;

export const ALL_PERMISSION_CODES: string[] = [...MENU_PERMISSION_CODES, ...CAPABILITY_PERMISSION_CODES];

const ADMIN_MENUS = [
  "menu.security_api_keys",
  "menu.approvals",
  "menu.agents",
  "menu.skills",
  "menu.automations",
  "menu.evaluation",
  "menu.feedback",
  "menu.usage",
  "menu.settings_system_tables",
  "menu.audit_logs",
  "menu.settings_trace_recording",
  "menu.settings_chat_attachments",
  "menu.settings_answer_notice",
  "menu.runtimes",
  "menu.settings_external_mcp",
  "menu.settings_oci",
  "menu.settings_upload_storage",
  "menu.settings_model",
  "menu.settings_database",
  "menu.settings_appearance",
];

const MENU_LABELS: Record<(typeof MENU_PERMISSION_CODES)[number], [group: string, label: string]> = {
  "menu.chat": ["AI 活用", "チャット"],
  "menu.search": ["AI 活用", "RAG 検索"],
  "menu.wiki_search": ["AI 活用", "Wiki 検索"],
  "menu.graph_search": ["AI 活用", "Graph 検索"],
  "menu.personal_documents": ["AI 活用", "個人用の資料"],
  "menu.query": ["AI 活用", "SQL 生成"],
  "menu.direct_sql": ["AI 活用", "SELECT SQL を実行"],
  "menu.sql_to_question": ["AI 活用", "SQL から質問を生成"],
  "menu.approvals": ["改善・運用", "承認"],
  "menu.question_templates": ["AI 活用", "質問テンプレート"],
  "menu.history": ["AI 活用", "実行履歴"],
  "menu.agents": ["Agent 構築", "業務 Agent"],
  "menu.skills": ["Agent 構築", "スキル"],
  "menu.automations": ["Agent 構築", "自動実行"],
  "menu.evaluation": ["改善・運用", "品質評価"],
  "menu.feedback": ["改善・運用", "フィードバック"],
  "menu.usage": ["改善・運用", "利用状況"],
  "menu.security_permissions": ["セキュリティ設定", "権限管理"],
  "menu.settings_guardrail": ["セキュリティ設定", "安全チェック"],
  "menu.settings_system_tables": ["運用設定", "システムテーブル"],
  "menu.audit_logs": ["運用設定", "監査ログ"],
  "menu.settings_trace_recording": ["運用設定", "軌跡の記録"],
  "menu.settings_chat_attachments": ["運用設定", "チャットの添付"],
  "menu.settings_answer_notice": ["運用設定", "回答の注意書き"],
  "menu.runtimes": ["運用設定", "実行環境"],
  "menu.settings_external_mcp": ["運用設定", "外部接続"],
  "menu.security_users": ["ユーザーとロール", "ユーザー管理"],
  "menu.security_roles": ["ユーザーとロール", "ロール管理"],
  "menu.security_api_keys": ["ユーザーとロール", "API キー"],
  "menu.settings_oci": ["システム設定", "OCI 認証"],
  "menu.settings_upload_storage": ["システム設定", "アップロード保存先"],
  "menu.settings_model": ["システム設定", "モデル"],
  "menu.settings_database": ["システム設定", "データベース"],
  "menu.settings_appearance": ["システム設定", "外観と証明書"],
};

// capability のグループは NL2SQL / RAG と同じ「参照権限 / 実行権限 / 管理権限」（#791）。
const READ_GROUP = "参照権限";
const EXECUTE_GROUP = "実行権限";
const MANAGE_GROUP = "管理権限";

/** 「AI 活用」の権限が Agent で含む権限（backend と同じ。#7350）。 */
const MENU_IMPLIES: Record<string, string[]> = {
  "menu.chat": ["menu.question_templates", "agent.runs.operate"],
  "menu.query": ["menu.question_templates"],
  "menu.history": ["agent.runs.view"],
};

/** `GET /api/security/permissions` の応答（backend の PERMISSION_CATALOG と同じ並び・implies）。 */
export const PERMISSION_CATALOG: Json[] = [
  ...MENU_PERMISSION_CODES.map((code) => {
    const [group, label] = MENU_LABELS[code];
    return { code, group, label, description: `「${label}」の画面を表示し、関連操作を利用できます。`, implies: MENU_IMPLIES[code] ?? [] };
  }),
  {
    code: "agent.runs.view",
    group: READ_GROUP,
    label: "実行履歴の参照",
    description: "利用できる業務 Agent の実行（Run）・イベント・成果物を読めます（画面を開くには「実行履歴」の権限を付けます）。",
    implies: [],
  },
  {
    code: "agent.audit.view",
    group: READ_GROUP,
    label: "実行の監査記録の参照",
    description: "実行履歴の詳細で、ツールの判断・権限・承認と内部の記録を表示できます（画面を開くには「実行履歴」の権限を付けます）。",
    implies: [],
  },
  {
    code: "agent.runs.operate",
    group: EXECUTE_GROUP,
    label: "業務 Agent の実行",
    description:
      "利用できる業務 Agent で、実行（Run）の作成・取消・再開・再実行ができます（「チャット」の権限に含まれます）。",
    implies: [],
  },
  {
    code: "agent.approvals.decide",
    group: EXECUTE_GROUP,
    label: "承認の判断",
    description: "利用できる業務 Agent の実行の承認・却下ができます（実行履歴の参照を含みます）。",
    implies: ["menu.approvals"],
  },
  {
    code: "agent.agents.build",
    group: MANAGE_GROUP,
    label: "自分の業務 Agent の作成",
    description:
      "自分の業務 Agent を作り、試し、公開して自分で使えます。ほかの業務 Agent・スキル・設定は変えられません。部署などに共有するには、Agent 管理の承認を申請します（業務 Agent の実行と品質評価を含みます）。",
    implies: ["menu.agents", "menu.evaluation", "agent.runs.operate"],
  },
  {
    code: "ai_use.chat.share",
    group: "AI 活用",
    label: "チャットの共有",
    description: "自分の会話を、選んだ人にだけ閲覧専用で見せられます。",
    implies: ["menu.chat"],
  },
  {
    code: "ai_use.question_templates.manage",
    group: "AI 活用",
    label: "共通の質問テンプレートの管理",
    description:
      "「共通」の質問テンプレートを作成・変更・削除できます（個人用のテンプレートは、この権限が無くても作れます）。",
    implies: ["menu.question_templates"],
  },
  {
    code: "agent.admin",
    group: MANAGE_GROUP,
    label: "Agent 管理",
    description:
      "業務 Agent・スキル・運用設定・システム設定の変更と、すべての操作ができます（業務 Agent の対象範囲の制限を受けません）。",
    implies: ADMIN_MENUS,
  },
];

/** implies を展開した実効権限（backend の `expand_permissions` と同じ）。 */
export function expandPermissions(codes: readonly string[]): string[] {
  const byCode = new Map(PERMISSION_CATALOG.map((item) => [item.code as string, item.implies as string[]]));
  const expanded = new Set<string>();
  const pending = [...codes];
  while (pending.length) {
    const code = pending.pop() as string;
    if (expanded.has(code)) continue;
    expanded.add(code);
    pending.push(...(byCode.get(code) ?? []));
  }
  return [...expanded].sort();
}

export interface CurrentUserPayload {
  user_uuid: string;
  login_user_id: string;
  display_name: string;
  status: string;
  force_password_change: boolean;
  role_codes: string[];
  role_display_names: string[];
  is_system_admin: boolean;
  permissions: string[];
  allowed_agent_ids: string[] | null;
  debug_mode: boolean;
  password_change_allowed: boolean;
  /** システムの時間帯（PLATFORM_TIMEZONE）。無ければ画面は既定の UTC で表示する（#3274）。 */
  timezone?: string;
}

/** ローカル（`PLATFORM_AUTH_MODE=local`）の利用者。ログインなしで全画面を使える。 */
export const LOCAL_CURRENT_USER: CurrentUserPayload = {
  user_uuid: "00000000-0000-0000-0000-000000000000",
  login_user_id: "local",
  display_name: "ローカル利用者",
  status: "ACTIVE",
  force_password_change: false,
  role_codes: ["SYSTEM_ADMIN"],
  role_display_names: ["システム管理者"],
  is_system_admin: true,
  permissions: ALL_PERMISSION_CODES,
  allowed_agent_ids: null,
  debug_mode: true,
  password_change_allowed: false,
};

/**
 * ログイン済みの DB ユーザー。既定は権限なし・範囲なし。`permissions` は直接付けたコードを渡せば
 * implies を展開する（backend の `/auth/me` と同じ）。
 */
export function dbUser(overrides: Partial<CurrentUserPayload> = {}): CurrentUserPayload {
  const user: CurrentUserPayload = {
    user_uuid: "11111111-1111-1111-1111-111111111111",
    login_user_id: "user01",
    display_name: "利用者 一郎",
    status: "ACTIVE",
    force_password_change: false,
    role_codes: ["AGENT_USER"],
    is_system_admin: false,
    permissions: [],
    allowed_agent_ids: [],
    debug_mode: false,
    password_change_allowed: true,
    ...overrides,
    // ロールの表示名を渡さずに role_codes だけを変えた利用者は、表示名を code にする（表示名の無いロールと同じ）。
    role_display_names: overrides.role_display_names ?? [...(overrides.role_codes ?? ["AGENT_USER"])],
  };
  return { ...user, permissions: expandPermissions(user.permissions) };
}

export const SYSTEM_ADMIN_ROLE: Json = {
  role_id: "role-admin",
  role_code: "SYSTEM_ADMIN",
  display_name: "システム管理者",
  description: "すべての権限",
  is_built_in: true,
  archived: false,
  version: 1,
  permissions: [],
  agent_ids: [],
};

export const OPERATOR_ROLE: Json = {
  role_id: "role-operator",
  role_code: "AGENT_OPERATOR",
  display_name: "Agent 実行担当",
  description: "Run の実行と閲覧",
  is_built_in: false,
  archived: false,
  version: 3,
  permissions: ["agent.runs.operate", "menu.agents"],
  agent_ids: ["default"],
};

export const SECURITY_USERS: Json[] = [
  {
    user_uuid: "u-admin",
    login_user_id: "admin",
    display_name: "管理 太郎",
    status: "ACTIVE",
    force_password_change: false,
    locked_until: null,
    version: 1,
    role_ids: ["role-admin"],
    assigned_roles: [
      { role_id: "role-admin", role_code: "SYSTEM_ADMIN", display_name: "システム管理者", is_built_in: true, archived: false },
    ],
    is_bootstrap_admin: true,
  },
  {
    user_uuid: "u-operator",
    login_user_id: "operator.user",
    display_name: "実行 花子",
    status: "ACTIVE",
    force_password_change: false,
    locked_until: null,
    version: 2,
    role_ids: ["role-operator"],
    assigned_roles: [
      {
        role_id: "role-operator",
        role_code: "AGENT_OPERATOR",
        display_name: "Agent 実行担当",
        is_built_in: false,
        archived: false,
      },
    ],
    is_bootstrap_admin: false,
  },
];

/**
 * 権限管理の対象の候補（`GET /api/security/access-targets/agents` の元データ。#608）。
 */
export const ACCESS_TARGETS: Json = {
  agents: [
    { id: "default", name: "RAG チャット＋データアシスタント", description: "既定 Agent", status: "enabled" },
    { id: "finance", name: "経理 Agent", description: null, status: "disabled" },
  ],
};
