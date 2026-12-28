import { PageBody, PageHeader } from "@production-ready/ui";

import { AgentViewerGate } from "./AgentViewerGate";
import { ChatPage } from "./ChatPage";
import { t } from "./messages";

/** RAG・NL2SQL の画面で開く、Agent のチャット（D-7348・#7352）。 */
export function EmbeddedChatPage() {
  return (
    <AgentViewerGate
      allowed={(capabilities) => capabilities.operateRuns}
      fallback={(state) => (
        <>
          <PageHeader wide title={t("chat.title")} subtitle={t("chat.subtitle")} />
          <PageBody wide>{state}</PageBody>
        </>
      )}
    >
      <ChatPage />
    </AgentViewerGate>
  );
}
