import { PageBody, PageHeader, TraceDetailsLabelsProvider } from "@production-ready/ui";

import { AgentViewerGate } from "./AgentViewerGate";
import { AGENT_TRACE_DETAILS_LABELS } from "./chat-progress";
import { ChatPage } from "./ChatPage";
import { t } from "./messages";

/** RAG・NL2SQL の画面で開く、Agent のチャット（D-7348・#7352）。 */
export function EmbeddedChatPage() {
  return (
    <AgentViewerGate
      allowed={(capabilities) => capabilities.operateRuns}
      fallback={(state) => (
        <>
          <PageHeader title={t("chat.title")} subtitle={t("chat.subtitle")} />
          <PageBody>{state}</PageBody>
        </>
      )}
    >
      <TraceDetailsLabelsProvider labels={AGENT_TRACE_DETAILS_LABELS}>
        <ChatPage />
      </TraceDetailsLabelsProvider>
    </AgentViewerGate>
  );
}
