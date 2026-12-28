/**
 * RAG の権限コード（backend `app/security/permissions.py` の `PERMISSION_CATALOG` と同じ。#214）。
 *
 * - メニュー権限（`menu.*`）は画面の表示を許可する。ナビ項目とルートの保護に使う。
 * - capability（`rag.*`）はページ内の操作を許可する。backend は `implies` を展開済みの
 *   `permissions` を返すため、frontend は一覧に含まれるか（SYSTEM_ADMIN は常に true）だけを見る。
 * システム設定・ユーザーとロールのコードは NL2SQL と同じ（3製品共通の画面）。
 */
export const MENU_PERMISSIONS = {
  search: "menu.search",
  graphSearch: "menu.graph_search",
  wikiSearch: "menu.wiki_search",
  chat: "menu.chat",
  // 自分だけの資料の登録・表示・削除と、その資料の検索（#7274）。
  personalDocuments: "menu.personal_documents",
  // 実行履歴（チャット・RAG 検索の実行の一覧と詳細。#1890）。
  questionTemplates: "menu.question_templates",
  history: "menu.history",
  searchAnswerProfiles: "menu.search_answer_profiles",
  evaluation: "menu.evaluation",
  feedback: "menu.feedback",
  upload: "menu.upload",
  fileList: "menu.file_list",
  knowledgeBases: "menu.knowledge_bases",
  documentCategories: "menu.document_categories",
  settingsPipeline: "menu.settings_pipeline",
  settingsPreprocess: "menu.settings_preprocess",
  settingsParserAdapters: "menu.settings_parser_adapters",
  settingsChunking: "menu.settings_chunking",
  settingsFileTypeDefaults: "menu.settings_file_type_defaults",
  settingsLanguagePack: "menu.settings_language_pack",
  settingsVectorIndex: "menu.settings_vector_index",
  settingsRetrieval: "menu.settings_retrieval",
  settingsPrompts: "menu.settings_prompts",
  settingsGuardrail: "menu.settings_guardrail",
  settingsEvaluation: "menu.settings_evaluation",
  settingsEntityIndex: "menu.settings_entity_index",
  settingsGraphBuild: "menu.settings_graph_build",
  settingsSystemTables: "menu.settings_system_tables",
  settingsServices: "menu.settings_services",
  settingsOci: "menu.settings_oci",
  settingsUploadStorage: "menu.settings_upload_storage",
  settingsModel: "menu.settings_model",
  settingsDatabase: "menu.settings_database",
  settingsAppearance: "menu.settings_appearance",
  settingsAnswerNotice: "menu.settings_answer_notice",
  settingsGraphCredential: "menu.settings_graph_credential",
  settingsAuditLogs: "menu.audit_logs",
  settingsTraceRecording: "menu.settings_trace_recording",
  settingsChatAttachments: "menu.settings_chat_attachments",
  securityUsers: "menu.security_users",
  securityRoles: "menu.security_roles",
  // 全員の API キー（管理の画面）。自分のキーはメニュー権限なしで使える（#1805）。
  securityApiKeys: "menu.security_api_keys",
  securityPermissions: "menu.security_permissions",
} as const;

export const CAPABILITY_PERMISSIONS = {
  /** 文書の一覧・詳細・プレビュー・原本のダウンロードだけ（変更はできない。#7272）。 */
  documentsView: "rag.documents.view",
  /** 検索・回答プロファイルの作成・アーカイブと、すべての検索・回答プロファイルの利用。 */
  searchAnswerProfilesManage: "rag.search_answer_profiles.manage",
  /** ナレッジベースの作成・アーカイブと、すべてのナレッジベースの利用。 */
  knowledgeBasesManage: "rag.knowledge_bases.manage",
  /** Wiki の構築の開始。 */
  wikiBuild: "rag.wiki.build",
  graphEdit: "rag.graph.edit",
  graphDisplay: "rag.graph.display",
  graphBuild: "rag.graph.build",
  graphPublish: "rag.graph.publish",
  /** 自分の会話を、選んだ人に見せる（既定はどのロールにも付けない。D-7303）。 */
  chatShare: "ai_use.chat.share",
  /** フィードバックの回答を登録済みQ&Aへ反映する。 */
  feedbackManage: "rag.feedback.manage",
  /** 共通の質問テンプレートの作成・変更・削除。 */
  questionTemplatesManage: "ai_use.question_templates.manage",
  /** RAG のシステムテーブルの初期化・全再作成。 */
  systemTablesManage: "rag.system_tables.manage",
} as const;

export type MenuPermission = (typeof MENU_PERMISSIONS)[keyof typeof MENU_PERMISSIONS];
export type CapabilityPermission =
  (typeof CAPABILITY_PERMISSIONS)[keyof typeof CAPABILITY_PERMISSIONS];
