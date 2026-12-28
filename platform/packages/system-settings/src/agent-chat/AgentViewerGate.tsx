import { ApiErrorState, EmptyState, PageLoadingState } from "@production-ready/ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo, type ReactNode } from "react";

import { useAuth as useHostAuth } from "../auth/AuthProvider";
import { request, type CurrentUser } from "./api";
import { isChatHost } from "./base-path";
import { t } from "./messages";
import { agentCapabilities, ChatViewerContext, type AgentCapabilities, type ChatViewer } from "./viewer";

/**
 * Agent のデータを、開いている製品の画面の中で見せる（D-7348・#7352）。RAG・NL2SQL では、利用者の権限を Agent の API から
 * 読む（業務 Agent の利用の可否は Agent だけが知っている）。届かないとき・権限が無いときは、その理由を出す。
 */
export function AgentViewerGate({
  allowed,
  fallback,
  children,
}: {
  allowed: (capabilities: AgentCapabilities) => boolean;
  /** 中身の代わりに出す表示（読み込み中・失敗・権限なし）を、画面の見出しで包む。 */
  fallback: (state: ReactNode) => ReactNode;
  children: ReactNode;
}) {
  const host = useHostAuth<CurrentUser>();
  const inAgent = isChatHost("agent");
  const me = useQuery({
    queryKey: ["agent-chat-viewer"],
    queryFn: ({ signal }) => request<CurrentUser>("/api/auth/me", { signal }),
    staleTime: 60_000,
    enabled: !inAgent,
  });
  const viewer = useMemo<ChatViewer | null>(() => {
    if (inAgent) return host;
    return me.data ? { user: me.data, hasPermission: (permission) => me.data.permissions.includes(permission) } : null;
  }, [host, inAgent, me.data]);
  if (viewer && allowed(agentCapabilities(viewer.hasPermission))) {
    return <ChatViewerContext value={viewer}>{children}</ChatViewerContext>;
  }
  return fallback(
    viewer ? (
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
    )
  );
}
