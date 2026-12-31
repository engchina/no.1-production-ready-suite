import { isChatHost } from "../../index";

import { useAuth } from "../../auth/AuthProvider";

/** RAG だけにある管理の画面。 */
const ADMIN_SCREENS = {
  searchAnswerProfiles: { path: "/search-answer-profiles", permission: "menu.search_answer_profiles" },
  graphCredential: { path: "/settings/graph-credential", permission: "menu.settings_graph_credential" },
} as const;

/**
 * RAG の管理の画面の path。開けないときは null（利用者に権限が無いとき、ほかの製品の「AI 活用」から開いているとき）。
 * null のときは、どの製品のどの画面かを文で案内し、ほかの製品へは移さない（D-7516）。
 */
export function useRagAdminScreen(screen: keyof typeof ADMIN_SCREENS): string | null {
  const { hasPermission } = useAuth();
  const { path, permission } = ADMIN_SCREENS[screen];
  return isChatHost("rag") && hasPermission(permission) ? path : null;
}
