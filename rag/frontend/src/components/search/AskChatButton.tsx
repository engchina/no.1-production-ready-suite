import { Button, isChatQuestionEdit } from "@production-ready/ui";
import { MessagesSquare } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/components/security/AuthProvider";
import { t } from "@/lib/i18n";
import { MENU_PERMISSIONS } from "@/lib/permissions";
import { APP_ROUTES } from "@/lib/routes";
import { readWorkspace, removeWorkspace, writeWorkspace } from "@/lib/workspace-state";

/** 質問とプロファイルを新しい会話に渡す。選んだファイルは 3 画面で共有しているので、チャットでもそのまま使う（D-7188）。 */
export function AskChatButton({ profileId, question }: { profileId: string; question?: string }) {
  const auth = useAuth();
  const navigate = useNavigate();
  if (!profileId || !auth.hasPermission(MENU_PERMISSIONS.chat)) return null;
  function open() {
    // 過去の質問を編集していたら、編集していた質問ではなく書きかけの質問に戻す（#7236）。
    const edit = readWorkspace("chat.questionEdit", null, isChatQuestionEdit);
    const draft = question || edit?.previousDraft;
    const personal = (edit?.previousExtras as { includePersonal?: boolean } | undefined)?.includePersonal;
    if (personal !== undefined) writeWorkspace("chat.includePersonalDocuments", personal);
    if (draft !== undefined) writeWorkspace("chat.composer", draft);
    for (const key of ["chat.conversationId", "chat.modelChoice", "chat.faqChoice", "chat.clarifyChoice", "chat.questionEdit"] as const) removeWorkspace(key);
    navigate(`${APP_ROUTES.chat}?search_answer_profile_id=${encodeURIComponent(profileId)}`);
  }
  return <Button size="md" variant="secondary" icon={MessagesSquare} className="max-sm:w-full" onClick={open}>{t("fileScope.askChat")}</Button>;
}
