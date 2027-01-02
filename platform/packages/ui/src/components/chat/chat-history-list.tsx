import { useEffect, useId, useRef, type ReactNode } from "react";

import { INFORMATION_LIST_ROW_CLASS } from "../../lib/list-density";
import { cn } from "../../lib/utils";
import {
  CursorPagination,
  OffsetPagination,
  type CursorPaginationProps,
  type OffsetPaginationProps,
} from "../data/pagination";
import { CodepointHighlight } from "../document-preview/codepoint-highlight";
import { ApiErrorState } from "../feedback/api-error-banner";
import {
  ProcessingIndicator,
  REFRESH_REVEAL_DELAY_MS,
  TimedLoadingState,
  staleContentClass,
} from "../feedback/processing-state";
import { EmptyState } from "../feedback/state-views";
import { ClearActionButton } from "../ui/clear-action-button";
import { ListSkeleton } from "../ui/skeleton";
import { MessageText } from "../ui/message-text";
import { SearchField } from "../ui/search-field";
import { CHAT_HISTORY_QUERY_MAX_LENGTH, CHAT_HISTORY_SEARCH_LABELS, type ChatHistoryMatch } from "./chat-history-search";

/** 履歴の 1 行（製品の会話・スレッドの型から写す）。 */
export interface ChatHistoryItem {
  id: string;
  /** 会話の名前（翻訳済み。名前の無い会話は「無題の会話」などを製品が入れる）。 */
  title: string;
  /** 名前の下の補足（更新日時・件数など。翻訳済み）。 */
  meta?: ReactNode;
  /** 補足の後ろの状態（`StatusBadge` など。完了以外の状態だけを出す）。 */
  badge?: ReactNode;
  /** 検索で一致した所（`search` のとき。会話名の強調と、一致した前後の文を 1 行。#7301）。 */
  match?: ChatHistoryMatch | null;
}

/** 会話名・質問・回答の検索（3 製品共通。#7301）。検索語とページの位置は製品の作業状態に持つ。 */
export interface ChatHistorySearchControl {
  /** 適用中の検索語（空なら普通の一覧）。 */
  value: string;
  onSearch: (value: string) => void;
  disabled?: boolean;
}

export interface ChatHistoryListLabels {
  /** 一覧の名前（例:「会話の履歴」）。 */
  list: string;
  /** 読み込み中の文（例:「会話を読み込んでいます」）。 */
  loading: string;
  /** 読み込めなかったときの文（例:「会話の一覧を読み込めませんでした。」）。 */
  error: string;
  /** 再試行のボタン（例:「再試行」）。 */
  retry: string;
  /** 0 件の文（例:「まだ会話がありません」）。 */
  empty: string;
}

/**
 * 会話の履歴のページング（3 製品共通。#1265 / #1266）。共通の `OffsetPagination` / `CursorPagination` で出す。
 * offset の API（3 製品。NL2SQL も #1891 で移した）は `type: "offset"`（今のページが空になったら最後のページへ寄せる）、
 * カーソルの API は `type: "cursor"`（前へ戻るカーソルは製品が積む）。1 ページしかないときは出さない。
 */
export type ChatHistoryPagination =
  | ({ type: "offset" } & Omit<OffsetPaginationProps, "testId" | "className">)
  | ({ type: "cursor" } & Omit<CursorPaginationProps, "testId" | "className">);

export interface ChatHistoryListTestIds {
  /** 対象の一覧を待っている間の形だけの Skeleton（`waiting`）。 */
  skeleton?: string;
  loading?: string;
  error?: string;
  list?: string;
  pagination?: string;
  noMatch?: string;
}

export interface ChatHistoryListProps {
  items: ChatHistoryItem[];
  /** 開いている会話（`aria-current` と行の地の色）。 */
  currentId?: string | null;
  /** 会話を選ぶ。lg 未満のシートは製品がここで閉じる（`ChatHistoryPanel.closeSheet`）。 */
  onSelect: (item: ChatHistoryItem) => void;
  /** 選べない間（送信の要求中など）。 */
  disabled?: boolean;
  /**
   * 画面の対象（検索・回答プロファイル / 業務 Agent など）を読み込んでいて、履歴をまだ取得できない（#1153）。
   * 「まだ会話がありません」と出さず、一覧の形の Skeleton だけを出す（経過時間は対象のカードが出すので重ねない）。
   */
  waiting?: boolean;
  /** 最初の読み込み中。 */
  loading?: boolean;
  /** 一覧を読めなかったときの失敗（読めていない一覧を「まだ会話がありません」と出さない）。 */
  error?: unknown;
  onRetry?: () => void;
  retrying?: boolean;
  /** 一覧の上の検索欄（#7301）。一覧の状態に関わらず出し、入力中に外さない。 */
  search?: ChatHistorySearchControl;
  /** 前の検索語・ページの一覧を出したまま取り直している（react-query の `isPlaceholderData`）。 */
  stale?: boolean;
  labels: ChatHistoryListLabels;
  /** 行の右の操作（名前の変更・削除など。API がある製品だけ）。sm 以上はホバー・フォーカスの間と開いている会話で出す。 */
  renderActions?: (item: ChatHistoryItem, current: boolean) => ReactNode;
  /** 行をその場で編集している間の中身（名前の変更の欄）。`null` なら通常の行。 */
  renderEditor?: (item: ChatHistoryItem) => ReactNode | null;
  /** 一覧の下のページング（共通の `Pagination`。#1265）。一覧の下に常に見せる。 */
  pagination?: ChatHistoryPagination;
  testIds?: ChatHistoryListTestIds;
  /** 読み込み中の経過時間の key（同じ取得の経過時間を 1 か所に出す）。 */
  operationKey?: string;
}

/**
 * チャットの会話の履歴の一覧（3 製品共通。UX 契約 page-archetypes.md §6、#1161）。`ChatLayout` の `historyContent` に渡す。
 *
 * - 行は名前（1 行で省略し `title` で全文）・補足（更新日時・件数）・状態のバッジ。開いている会話は地の色と `aria-current`。
 * - 読み込み中は文言と経過時間と行の形の `Skeleton`、失敗は `ApiErrorState`（再試行・閉じた「詳細」）、0 件は短い文（messaging.md §3.6）。
 * - `search` を渡すと、一覧の上に検索欄を出す（#7301）。結果の行は会話名の一致を強調し、本文に一致したときは前後の文を
 *   1 行足す。結果が無いときは入れた語と「検索語をクリア」。検索語・ページの取り直しの間は前の一覧を薄くして残す（`stale`）。
 * - 「新しい会話」は一覧に置かない（会話の領域の上端の行の 1 か所。#889）。
 * - パネル・シートの高さまで伸ばし、超えたら一覧の中をスクロールする。`pagination` のページ送りは一覧の下に常に見せる
 *   （3 製品とも 100 件/ページ。件数「a - b / n 件」と「前へ / N / M ページ / 次へ」。#1265）。
 */
const HISTORY_PAGINATION_CLASS = "shrink-0 border-t border-border pt-action";

function HistoryPagination({ pagination, testId }: { pagination: ChatHistoryPagination; testId?: string }) {
  if (pagination.type === "cursor") {
    return <CursorPagination {...pagination} testId={testId} className={HISTORY_PAGINATION_CLASS} />;
  }
  return <OffsetPagination {...pagination} hideSinglePage testId={testId} className={HISTORY_PAGINATION_CLASS} />;
}

/**
 * 開いていない行の操作は、ホバー・フォーカスの間だけ見せる（sm 以上で、ホバーできる端末だけ。タッチ端末は常に見せる）。
 * 見えない間は押せないようにし、Tab では届くように場所は残す。会話名は同じ条件で操作の列へ広げる（#7677）。
 */
const HIDDEN_ACTIONS_CLASS =
  "sm:[@media(hover:hover)]:pointer-events-none sm:[@media(hover:hover)]:opacity-0 sm:group-focus-within:pointer-events-auto sm:group-focus-within:opacity-100 sm:group-hover:pointer-events-auto sm:group-hover:opacity-100";
const HIDDEN_ACTIONS_TITLE_CLASS =
  "sm:[@media(hover:hover)]:col-end-3 sm:group-focus-within:col-end-2 sm:group-hover:col-end-2";

export function ChatHistoryList(props: ChatHistoryListProps) {
  const { search, stale = false, loading, waiting, error, items, pagination } = props;
  const id = useId();
  if (!search) return <HistoryBody {...props} />;
  const total = pagination?.type === "offset" ? pagination.total : items.length;
  return (
    <>
      <SearchField
        id={`${id}-search`}
        label={CHAT_HISTORY_SEARCH_LABELS.field}
        value={search.value}
        onSearch={search.onSearch}
        clearLabel={CHAT_HISTORY_SEARCH_LABELS.clear}
        maxLength={CHAT_HISTORY_QUERY_MAX_LENGTH}
        disabled={search.disabled}
        // 取り直しの間も領域を残す（外して付け直すと、件数を読まないことがある）。
        resultCountLabel={stale || loading || waiting || error ? "" : CHAT_HISTORY_SEARCH_LABELS.resultCount(total)}
      />
      <HistoryBody {...props} />
    </>
  );
}

function HistoryBody({
  items,
  currentId,
  onSelect,
  disabled = false,
  waiting = false,
  loading = false,
  error,
  onRetry,
  retrying = false,
  search,
  stale = false,
  labels,
  renderActions,
  renderEditor,
  pagination,
  testIds,
  operationKey,
}: ChatHistoryListProps) {
  // 検索語・ページを変えた結果が届いたら、一覧の先頭から見せる。
  const listRef = useRef<HTMLUListElement>(null);
  const query = search?.value;
  useEffect(() => {
    if (!stale && listRef.current) listRef.current.scrollTop = 0;
  }, [stale, query]);
  if (waiting) return <ListSkeleton rows={3} rowClassName="h-12" testId={testIds?.skeleton} />;
  // 前の一覧が空のまま検索しているときは、結果が分かるまで「ありません」と言わない。
  if (loading || (stale && items.length === 0)) {
    return (
      <TimedLoadingState label={labels.loading} operationKey={operationKey} testId={testIds?.loading}>
        <ListSkeleton rows={3} rowClassName="h-12" />
      </TimedLoadingState>
    );
  }
  if (error) {
    // 一覧の読み取りの失敗は領域の失敗の表示（帯・「詳細」は閉じる。messaging.md §3.6 / §10.3。#5937）。
    return (
      <ApiErrorState
        error={error}
        fallback={labels.error}
        testId={testIds?.error}
        onRetry={onRetry}
        retrying={retrying}
        retryLabel={labels.retry}
      />
    );
  }
  if (items.length === 0 && search?.value && !(pagination?.type === "offset" && pagination.total > 0)) {
    return (
      <div data-testid={testIds?.noMatch}>
        <EmptyState
          title={CHAT_HISTORY_SEARCH_LABELS.noMatch(search.value)}
          action={<ClearActionButton label={CHAT_HISTORY_SEARCH_LABELS.clear} onClick={() => search.onSearch("")} />}
        />
      </div>
    );
  }
  if (items.length === 0) {
    return (
      <>
        <p className="px-text text-sm text-fg-muted"><MessageText text={labels.empty} /></p>
        {pagination ? <HistoryPagination pagination={pagination} testId={testIds?.pagination} /> : null}
      </>
    );
  }
  return (
    <>
      <div className="relative flex min-h-0 flex-1 flex-col">
        {/* 前の検索語・ページの一覧を残した取り直しは、一覧の先頭に出す（`ListPicker` と同じ。#7301）。
            `ProcessingIndicator` は container query の入れ物で中身の幅を外へ伝えないので、外枠の幅を決める（#7356）。 */}
        {stale ? (
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 p-action">
            <ProcessingIndicator
              active
              label={query ? CHAT_HISTORY_SEARCH_LABELS.refreshing : labels.loading}
              placement="action"
              revealDelayMs={REFRESH_REVEAL_DELAY_MS}
              className="shadow-sm"
            />
          </div>
        ) : null}
        <ul
          ref={listRef}
          className={cn(
            "min-h-0 flex-1 space-y-text overflow-y-auto overscroll-contain [scrollbar-gutter:stable]",
            staleContentClass(stale)
          )}
          aria-label={labels.list}
          data-testid={testIds?.list}
        >
          {items.map((item) => {
            const current = item.id === currentId;
            const editor = renderEditor?.(item) ?? null;
            if (editor !== null) {
              return (
                <li key={item.id}>
                  <div data-surface-tint="accent" className="rounded-md bg-accent-subtle p-action">
                    {editor}
                  </div>
                </li>
              );
            }
            const actions = renderActions?.(item, current);
            // 前後の文は、行の操作の下まで列いっぱいに使う（狭い列で、一致した語の後ろまで読めるように）。
            const excerpt = item.match?.excerpt;
            return (
              <li key={item.id} className="group">
                <div
                  data-surface-tint={current ? "accent" : undefined}
                  className={cn(
                    "grid grid-cols-[minmax(0,1fr)_auto] rounded-md transition-colors",
                    // 1 行目は会話名と操作、2 行目から下は幅いっぱい（日時と往復の数を折り返さない。#7510）。
                    INFORMATION_LIST_ROW_CLASS,
                    current ? "bg-accent-subtle text-fg" : "text-fg-muted hover:bg-surface-hover hover:text-fg"
                  )}
                >
                  <button
                    type="button"
                    onClick={() => onSelect(item)}
                    disabled={disabled}
                    aria-current={current ? "true" : undefined}
                    className={cn(
                      "min-w-0 rounded-md px-frame text-left text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:opacity-60",
                      actions || excerpt
                        ? "col-span-2 col-start-1 row-span-3 row-start-1 grid grid-cols-subgrid grid-rows-subgrid pb-action pt-text"
                        : "col-span-2 flex flex-col justify-center gap-y-text py-action"
                    )}
                  >
                    <span
                      // 操作が見えない間は、その列まで会話名に使う（操作の列は残るので行の高さは変わらない。#7677）。
                      className={cn(
                        "col-start-1 truncate font-medium",
                        (actions || excerpt) && "self-center",
                        actions && !current && HIDDEN_ACTIONS_TITLE_CLASS
                      )}
                      title={item.title}
                    >
                      {item.match ? <CodepointHighlight text={item.title} ranges={item.match.title_ranges} /> : item.title}
                    </span>
                    {item.meta || item.badge ? (
                      <span className="col-span-2 flex flex-wrap items-center gap-x-action gap-y-text text-xs tabular-nums text-fg-muted">
                        {item.meta ? <span>{item.meta}</span> : null}
                        {item.badge}
                      </span>
                    ) : null}
                    {excerpt ? (
                      <span className="col-span-2 truncate text-xs text-fg-muted" title={excerpt}>
                        <CodepointHighlight text={excerpt} ranges={item.match?.excerpt_ranges ?? []} />
                      </span>
                    ) : null}
                  </button>
                  {actions ? (
                    <div
                      className={cn(
                        "col-start-2 row-start-1 flex items-center gap-text self-center pr-text pt-text",
                        !current && HIDDEN_ACTIONS_CLASS
                      )}
                    >
                      {actions}
                    </div>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
      {pagination ? <HistoryPagination pagination={pagination} testId={testIds?.pagination} /> : null}
    </>
  );
}
