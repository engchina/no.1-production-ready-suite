import { useEffect, useState, type ReactNode } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  ApiErrorState,
  ChatHistoryList,
  ChatReadOnlyNotice,
  ChatSkeleton,
  DEFAULT_PAGE_SIZE,
  DISPLAY_DATE_TIME,
  displayDateTimeFormat,
  TabPanel,
  Tabs,
  TimedLoadingState,
  WithoutDownloads,
} from "@production-ready/ui";

import { deletedUserLabel } from "../users-roles/userDisplayName";
import { CHAT_SHARING_MESSAGES as m } from "./messages";
import {
  SHARED_CHATS_QUERY_KEY,
  sharedChatPath,
  type ChatSharingApi,
  type SharedChatPage,
  type SharedChatRef,
} from "./types";

const TABS_ID = "chat-history";
// 製品の会話の履歴の日時と同じ形。
const dateFormatter = displayDateTimeFormat(DISPLAY_DATE_TIME);

export interface ChatHistoryTabsProps {
  api: ChatSharingApi;
  /** 開いている「共有された会話」。 */
  sharedChat: SharedChatRef | null;
  onSelect: (chat: SharedChatRef) => void;
  /** 「共有された会話」のタブを表示しているか（検索は自分の会話だけなので、見出しの期間を検索中の表示にしない）。 */
  onReceivedShownChange: (shown: boolean) => void;
  /** 会話を選べない間（送信の要求中など）。 */
  disabled?: boolean;
  /** システム管理者（ほかの利用者の会話も一覧に出る）。 */
  seesAllUsers?: boolean;
  /** 自分の会話の一覧（`ChatHistoryList`）。 */
  children: ReactNode;
}

/** 会話の履歴の「自分の会話 / 共有された会話」（3 製品共通。`ChatLayout` の `historyContent` に渡す。D-7303）。 */
export function ChatHistoryTabs({
  api,
  sharedChat,
  onSelect,
  onReceivedShownChange,
  disabled = false,
  seesAllUsers = false,
  children,
}: ChatHistoryTabsProps) {
  const [tab, setTab] = useState(sharedChat ? "received" : "mine");
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    onReceivedShownChange(tab === "received");
    // 狭い画面では、履歴を閉じるとタブも消える。
    return () => onReceivedShownChange(false);
  }, [onReceivedShownChange, tab]);
  const received = useQuery({
    queryKey: [...SHARED_CHATS_QUERY_KEY, offset],
    queryFn: ({ signal }) =>
      api.get<SharedChatPage>(`/api/shared-chats?limit=${DEFAULT_PAGE_SIZE}&offset=${offset}`, { signal }),
    enabled: tab === "received",
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
  const items = received.data?.items ?? [];
  const panelClass = "flex min-h-0 flex-1 flex-col";
  return (
    <>
      <Tabs
        items={[
          { id: "mine", label: seesAllUsers ? m.everyone : m.mine },
          { id: "received", label: m.received },
        ]}
        value={tab}
        onChange={setTab}
        ariaLabel={m.tabs}
        idPrefix={TABS_ID}
        className="shrink-0"
      />
      <TabPanel id="mine" value={tab} idPrefix={TABS_ID} gap="block" className={panelClass}>
        {children}
      </TabPanel>
      <TabPanel id="received" value={tab} idPrefix={TABS_ID} gap="block" className={panelClass}>
        <ChatHistoryList
          items={items.map((item) => ({
            id: item.conversation_id,
            title: item.title,
            meta: m.receivedMeta
              .replace("{date}", item.shared_at ? dateFormatter.format(item.shared_at) : "")
              .replace("{name}", item.owner_name || deletedUserLabel()),
          }))}
          currentId={sharedChat?.conversation_id}
          onSelect={(row) => {
            const item = items.find((candidate) => candidate.conversation_id === row.id);
            if (item) onSelect({ conversation_id: item.conversation_id, title: item.title, owner_name: item.owner_name });
          }}
          disabled={disabled}
          loading={received.isPending}
          error={received.isError ? received.error : null}
          onRetry={() => void received.refetch()}
          retrying={received.isFetching}
          labels={{
            list: m.received,
            loading: m.receivedLoading,
            error: m.receivedFailed,
            retry: m.retry,
            empty: m.receivedEmpty,
          }}
          operationKey="shared-chats-load"
          testIds={{ list: "shared-chats-list", loading: "shared-chats-loading", error: "shared-chats-error" }}
          pagination={
            received.data
              ? {
                  type: "offset",
                  offset,
                  limit: DEFAULT_PAGE_SIZE,
                  total: received.data.total,
                  count: items.length,
                  onPageChange: (_page, next) => setOffset(next),
                  ariaLabel: m.receivedPager,
                }
              : undefined
          }
        />
      </TabPanel>
    </>
  );
}

/**
 * 共有された会話を開いている間、`ChatLayout` の自分の会話の props を置き換えるもの（最後に展開する）。
 * 続きの質問・共有・書き出し・対象の選択は持ち主だけなので出さない。
 */
export function sharedChatLayoutProps(chat: SharedChatRef) {
  return {
    conversationTitle: chat.title,
    conversationTitleLoading: false,
    targetSelector: null,
    share: null,
    download: null,
    composer: (
      <ChatReadOnlyNotice
        labels={{ title: m.noticeTitle.replace("{name}", chat.owner_name || deletedUserLabel()), message: m.noticeMessage }}
        testIdPrefix="shared-chat"
      />
    ),
  };
}

/** 共有された会話の中身を読み、製品の往復の表示へ渡す（`ChatLayout` の `children`。D-7303）。 */
export function SharedChatContent<T>({
  api,
  chat,
  children,
}: {
  api: ChatSharingApi;
  chat: SharedChatRef;
  children: (data: T) => ReactNode;
}) {
  const query = useQuery({
    queryKey: [...SHARED_CHATS_QUERY_KEY, "detail", chat.conversation_id],
    queryFn: ({ signal }) => api.get<T>(sharedChatPath(chat.conversation_id), { signal }),
    // 取り消した後に、前に読んだ中身を出さない。
    staleTime: 0,
    gcTime: 0,
  });
  if (query.isPending) {
    return (
      <TimedLoadingState label={m.conversationLoading} testId="shared-chat-loading">
        <ChatSkeleton />
      </TimedLoadingState>
    );
  }
  if (query.isError) {
    return (
      <ApiErrorState
        error={query.error}
        fallback={m.conversationFailed}
        retryLabel={m.retry}
        retrying={query.isFetching}
        onRetry={() => void query.refetch()}
        testId="shared-chat-error"
      />
    );
  }
  // 閲覧だけなので、回答の表・グラフも持ち出せない。
  return <WithoutDownloads>{children(query.data)}</WithoutDownloads>;
}
