import { prepareNewChat } from "@production-ready/system-settings";
import { Button } from "@production-ready/ui";
import { MessagesSquare } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/components/security/AuthProvider";
import { t } from "@/lib/i18n";
import { MENU_PERMISSIONS } from "@/lib/permissions";
import { APP_ROUTES } from "@/lib/routes";

/** 資料から答える組み込みの業務 Agent（Agent の `RAG_CHAT_AGENT_ID`）。 */
const RAG_CHAT_AGENT_ID = "rag-chat";

/** 質問を新しい会話に渡す。選んだファイルは 3 画面で共有しているので、チャットでもそのまま使う（D-7188）。 */
export function AskChatButton({ profileId, question }: { profileId: string; question?: string }) {
  const auth = useAuth();
  const navigate = useNavigate();
  if (!profileId || !auth.hasPermission(MENU_PERMISSIONS.chat)) return null;
  function open() {
    prepareNewChat({ agentId: RAG_CHAT_AGENT_ID, question });
    navigate(APP_ROUTES.chat);
  }
  return <Button size="md" variant="secondary" icon={MessagesSquare} className="max-sm:w-full" onClick={open}>{t("fileScope.askChat")}</Button>;
}
