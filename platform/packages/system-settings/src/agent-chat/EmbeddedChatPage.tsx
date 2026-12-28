import { ApiErrorState, EmptyState, PageBody, PageHeader, PageLoadingState } from "@production-ready/ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { request, type CurrentUser } from "./api";
import { ChatPage } from "./ChatPage";
import { t } from "./messages";
import { CAPABILITY_PERMISSIONS, ChatViewerContext, type ChatViewer } from "./viewer";

/**
 * RAG・NL2SQL の画面で開く、Agent のチャット（D-7348・#7352）。利用者の権限は Agent の API から読む
 * （業務 Agent の利用の可否は Agent だけが知っている）。届かないときは、その理由と再試行を出す。
 */
export function EmbeddedChatPage() {
  const me = useQuery({
    queryKey: ["agent-chat-viewer"],
    queryFn: ({ signal }) => request<CurrentUser>("/api/auth/me", { signal }),
    staleTime: 60_000,
  });
  const viewer = useMemo<ChatViewer | null>(
    () => (me.data ? { user: me.data, hasPermission: (permission) => me.data.permissions.includes(permission) } : null),
    [me.data]
  );
  if (viewer?.hasPermission(CAPABILITY_PERMISSIONS.runsOperate)) {
    return (
      <ChatViewerContext value={viewer}>
        <ChatPage />
      </ChatViewerContext>
    );
  }
  return (
    <>
      <PageHeader wide title={t("chat.title")} subtitle={t("chat.subtitle")} />
      <PageBody wide>
        {viewer ? (
          <EmptyState title={t("chat.viewer.forbidden.title")} hint={t("chat.viewer.forbidden.hint")} />
        ) : me.isError ? (
          <ApiErrorState
            error={me.error}
            fallback={t("chat.viewer.failed")}
            testId="chat-viewer-error"
            onRetry={() => void me.refetch()}
            retrying={me.isFetching}
          />
        ) : (
          <PageLoadingState label={t("chat.viewer.loading")} operationKey="agent-chat-viewer" testId="chat-viewer-loading" />
        )}
      </PageBody>
    </>
  );
}
