import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  DEFAULT_PAGE_SIZE,
  NO_CHAT_HISTORY_SEARCH,
  isChatHistorySearchState,
} from "@production-ready/ui";

import { useWorkspaceState } from "@production-ready/system-settings/sql-screens/components/WorkspaceState";
import { apiGet, apiPost } from "@/lib/api";
import { API_TIMEOUT_MS } from "@production-ready/system-settings/sql-screens/lib/requestPolicy";

import { normalizeHistoryOffset, type Nl2SqlConversationItem } from "./components/ChatScaffold";
import type { ChatHistoryOffsetPage } from "./types";

/**
 * 会話の履歴の 1 ページと検索（#1265・#1891・#7301）。ページの位置と検索語は
 * 作業状態に残す（再読込・画面の移動で同じ一覧に戻る）。検索は本人の会話を期間の外まで探し、語は URL に書かず本文で送る。
 */
export function useChatHistoryPage<T extends Nl2SqlConversationItem>({
  chatKey,
  path,
  active,
}: {
  /** 会話の query の key の先頭（名前の変更・削除の後に、検索の結果も一緒に取り直す）。 */
  chatKey: readonly unknown[];
  /** 一覧の API。検索は `/search` を付ける。 */
  path: string;
  active: boolean;
}) {
  const [storedOffset, setOffset] = useWorkspaceState<number>("historyOffset", 0);
  const [storedSearch, setSearch] = useWorkspaceState("historySearch", NO_CHAT_HISTORY_SEARCH);
  const search = isChatHistorySearchState(storedSearch) ? storedSearch : NO_CHAT_HISTORY_SEARCH;
  const listOffset = normalizeHistoryOffset(storedOffset);
  const pageQuery = (offset: number, query: string) => ({
    // 会話の key（[...chatKey, 会話の ID]）と重ならないよう、一覧は object の要素で分ける。
    queryKey: [...chatKey, { list: offset, query }],
    enabled: active,
    queryFn: ({ signal }: { signal: AbortSignal }) => {
      const params = new URLSearchParams({ limit: String(DEFAULT_PAGE_SIZE), offset: String(offset) }).toString();
      const options = { signal, timeoutMs: API_TIMEOUT_MS.interactiveList };
      return query
        ? apiPost<ChatHistoryOffsetPage<T>>(`${path}/search?${params}`, { query }, options)
        : apiGet<ChatHistoryOffsetPage<T>>(`${path}?${params}`, options);
    },
    // 次のページ・検索の結果を取得している間は、表示中のページを出したままにする。
    placeholderData: keepPreviousData,
  });
  const list = useQuery(pageQuery(listOffset, ""));
  // 語が無い間は上の一覧と同じ query（取得は 1 回）。
  const offset = search.query ? search.offset : listOffset;
  const history = useQuery(pageQuery(offset, search.query));
  return {
    page: history.data,
    /** `Nl2SqlChatLayout` の `history` に渡す、見出しの横の補足。 */
    caption: { historyDays: list.data?.history_days, searching: Boolean(search.query) },
    /** 普通の一覧に戻す（新しい会話は検索の結果に無い）。 */
    clearSearch: () => setSearch(NO_CHAT_HISTORY_SEARCH),
    /** `Nl2SqlChatHistoryList` に渡す一覧の状態。 */
    listProps: {
      page: history.data,
      loading: history.isPending,
      error: history.isError ? history.error : null,
      onRetry: () => void history.refetch(),
      retrying: history.isFetching,
      stale: history.isPlaceholderData,
      search: {
        value: search.query,
        onSearch: (query: string) => setSearch({ target: "", query, offset: 0 }),
      },
      offset,
      onOffsetChange: (next: number) => (search.query ? setSearch({ ...search, offset: next }) : setOffset(next)),
    },
  };
}
