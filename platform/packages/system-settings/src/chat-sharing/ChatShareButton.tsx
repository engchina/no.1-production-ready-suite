import { useId, useRef, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, Share2, X } from "lucide-react";
import {
  ApiErrorState,
  apiErrorMessage,
  Banner,
  Button,
  compareNames,
  confirmReturnFocus,
  DataLoadFailureState,
  DISPLAY_DATE_TIME,
  displayDateTimeFormat,
  FormStatus,
  SearchableMultiSelect,
  SideSheet,
  TableSkeleton,
  TimedLoadingState,
  toast,
  useConfirm,
  type ChatLayoutAction,
} from "@production-ready/ui";

import { USERS_ROLES_MESSAGES as common } from "../users-roles/messages";
import { CHAT_SHARING_MESSAGES as m } from "./messages";
import type { ChatSharingApi, ShareCandidates, SharePerson, ShareState } from "./types";

/** backend（`chat_sharing/router.py` の `KEYWORD_MIN_CHARS`）と同じ。 */
const KEYWORD_MIN_CHARS = 2;
const dateFormatter = displayDateTimeFormat(DISPLAY_DATE_TIME);

export interface ChatShareOptions {
  api: ChatSharingApi;
  /** 開いている会話。無い間（新しい会話）は押せない。 */
  conversationId: string | null;
  /** 画面に出している分岐の最後の往復。ここまでを見せる。 */
  turnId: string | null;
  /** 回答の作成中など、共有できない間。 */
  disabled?: boolean;
}

const LOAD_LABELS = {
  timeout: common["common.dataLoad.timeout"],
  unavailable: common["common.dataLoad.unavailable"],
  unavailableRestricted: common["common.dataLoad.unavailableRestricted"],
  retry: m.retry,
  staleTitle: (time: string) => common["common.dataLoad.staleTitle"].replace("{time}", time),
  staleOther: common["common.dataLoad.staleOther"],
};

const personDetail = (person: SharePerson) => [person.login_user_id, person.affiliation].filter(Boolean).join("・");

/**
 * 会話の「共有」と、相手を選ぶ右のパネル（3 製品共通。`ChatLayout` の `share` に渡す。D-7303）。
 * 権限「チャットの共有」を持つ人の、自分の会話だけに置く。
 */
export function useChatShare({ api, conversationId, turnId, disabled = false }: ChatShareOptions): ChatLayoutAction {
  const sheetId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  // 「…」の項目から開いたときは、閉じた後に「…」へ戻す（項目はメニューと一緒に消える。#7676）。
  const returnFocusRef = useRef<HTMLElement | null>(null);
  // 会話を替えたら、開いているパネルを閉じる（別の会話の相手を出さない）。
  const [openFor, setOpenFor] = useState<string | null>(null);
  const open = openFor !== null && openFor === conversationId;
  const unavailable = disabled || !conversationId || !turnId;
  const show = () => {
    returnFocusRef.current = triggerRef.current ?? confirmReturnFocus();
    setOpenFor(conversationId);
  };
  return {
    action: {
      id: "share",
      label: m.share,
      icon: Share2,
      disabled: unavailable,
      testId: "chat-share-open",
      onSelect: show,
    },
    button: (
      <Button
        ref={triggerRef}
        type="button"
        variant="secondary"
        size="sm"
        icon={Share2}
        aria-label={m.share}
        tooltip={m.share}
        disabled={unavailable}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? sheetId : undefined}
        data-testid="chat-share-open"
        onClick={show}
      >
        <span className="sr-only @3xl/chat-toolbar:not-sr-only">{m.share}</span>
      </Button>
    ),
    panel: (
      <SideSheet
        id={sheetId}
        open={open}
        onClose={() => setOpenFor(null)}
        title={m.title}
        closeLabel={m.close}
        side="right"
        size="md"
        fullScreenBelowSm
        initialFocus="dialog"
        returnFocusRef={returnFocusRef}
        data-testid="chat-share-panel"
      >
        {open && turnId ? <SharePanel api={api} conversationId={openFor} turnId={turnId} /> : null}
      </SideSheet>
    ),
  };
}

function SharePanel({ api, conversationId, turnId }: { api: ChatSharingApi; conversationId: string; turnId: string }) {
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const base = `/api/chat-shares/${encodeURIComponent(conversationId)}`;
  const queryKey = ["platform", "chat-share", conversationId, turnId];
  const [picked, setPicked] = useState<SharePerson[]>([]);
  const [keyword, setKeyword] = useState("");
  const viewersRef = useRef<HTMLHeadingElement | null>(null);

  const share = useQuery({
    queryKey,
    queryFn: ({ signal }) => api.get<ShareState>(`${base}?turn_id=${encodeURIComponent(turnId)}`, { signal }),
    // 開くたびに読み直す（取り消した相手・消えた利用者を残さない）。
    gcTime: 0,
  });
  const searchable = keyword.replace(/\s/g, "").length >= KEYWORD_MIN_CHARS;
  const candidates = useQuery({
    queryKey: ["platform", "chat-share", conversationId, "candidates", keyword],
    queryFn: ({ signal }) =>
      api.get<ShareCandidates>(`${base}/candidates?keyword=${encodeURIComponent(keyword)}`, { signal }),
    enabled: searchable,
    placeholderData: keepPreviousData,
    gcTime: 0,
  });
  const change = useMutation({
    mutationFn: ({ path, body }: { path: string; body: object; done: string; failed: string }) =>
      api.post<ShareState>(`${base}/${path}`, { ...body, turn_id: turnId }),
    onSuccess: (state, { done }) => {
      queryClient.setQueryData(queryKey, state);
      setPicked([]);
      toast.success(done);
    },
  });
  const revoke = useMutation({
    mutationFn: (person: SharePerson) => api.remove(`${base}/users/${encodeURIComponent(person.user_uuid)}`),
    onSuccess: async () => {
      toast.success(m.revoked);
      viewersRef.current?.focus();
      await queryClient.invalidateQueries({ queryKey });
    },
  });
  const pending = change.isPending || revoke.isPending;

  async function submit(refresh: boolean) {
    revoke.reset();
    change.reset();
    const ok = await confirm({
      title: refresh ? m.refreshTitle : m.confirmTitle,
      description: m.confirmDescription,
      confirmLabel: refresh ? m.refresh : m.submit,
      tone: "warning",
    });
    if (!ok) return;
    change.mutate(
      refresh
        ? { path: "refresh", body: {}, done: m.refreshed, failed: m.refreshFailed }
        : {
            path: "users",
            body: { user_uuids: picked.map((person) => person.user_uuid) },
            done: m.shared,
            failed: m.shareFailed,
          }
    );
  }

  if (share.isPending) {
    return (
      <TimedLoadingState label={m.loading} testId="chat-share-loading">
        <TableSkeleton columns={1} />
      </TimedLoadingState>
    );
  }
  if (!share.data) {
    return (
      <ApiErrorState
        error={share.error}
        fallback={m.loadFailed}
        retryLabel={m.retry}
        retrying={share.isFetching}
        onRetry={() => void share.refetch()}
        testId="chat-share-error"
      />
    );
  }

  const { users, max_users: maxUsers, shared_at: sharedAt, has_updates: hasUpdates, blocked } = share.data;
  const viewers = [...users].sort((a, b) => compareNames(a.display_name, b.display_name));
  const found = searchable ? (candidates.data?.items ?? []) : [];
  const option = (person: SharePerson) => ({
    value: person.user_uuid,
    label: person.display_name,
    description: personDetail(person),
  });
  const known = new Map([...picked, ...found].map((person) => [person.user_uuid, person]));
  const error = change.isError
    ? apiErrorMessage(change.error, change.variables.failed)
    : revoke.isError
      ? apiErrorMessage(revoke.error, m.revokeFailed)
      : null;

  return (
    <div className="grid gap-section">
      {blocked ? (
        <Banner severity={blocked === "no_answer" ? "info" : "warning"}>{m[`blocked_${blocked}`]}</Banner>
      ) : (
        <div className="grid gap-block">
          <SearchableMultiSelect
            id={`chat-share-people-${conversationId}`}
            label={m.people}
            helper={m.peopleHelper}
            options={found.map(option)}
            selectedOptions={picked.map(option)}
            value={picked.map((person) => person.user_uuid)}
            onValueChange={(ids) =>
              setPicked(ids.flatMap((id) => known.get(id) ?? []))
            }
            onQueryChange={setKeyword}
            remote={{
              total: found.length,
              hasMore: false,
              loadingMore: false,
              searching: searchable && candidates.isFetching,
              onLoadMore: () => {},
            }}
            labels={{
              searchPlaceholder: m.peoplePlaceholder,
              empty: m.peopleHint,
              count: (shown) =>
                (searchable && candidates.data?.has_more ? m.peopleMore : m.peopleCount).replace(
                  "{count}",
                  String(shown)
                ),
              ...(searchable ? {} : { noMatch: () => m.peopleHint }),
            }}
            disabled={pending}
          />
          {candidates.isError ? (
            <DataLoadFailureState
              error={candidates.error}
              fallback={m.peopleFailed}
              labels={LOAD_LABELS}
              onRetry={() => void candidates.refetch()}
              retrying={candidates.isFetching}
              layout="field"
              testId="chat-share-people-error"
            />
          ) : null}
          <Button
            type="button"
            size="sm"
            icon={Share2}
            className="justify-self-start"
            disabled={picked.length === 0 || pending}
            loading={change.isPending && change.variables.path === "users"}
            data-testid="chat-share-submit"
            onClick={() => void submit(false)}
          >
            {m.submit}
          </Button>
        </div>
      )}
      {error ? <FormStatus tone="danger" message={error} /> : null}
      <section className="grid gap-action" aria-labelledby={`chat-share-viewers-${conversationId}`}>
        <div className="flex items-baseline justify-between gap-action">
          <h3
            ref={viewersRef}
            id={`chat-share-viewers-${conversationId}`}
            tabIndex={-1}
            className="text-sm font-medium text-fg"
          >
            {m.viewers}
          </h3>
          <p className="tnum text-xs text-fg-muted">
            {m.viewersCount.replace("{count}", String(users.length)).replace("{max}", String(maxUsers))}
          </p>
        </div>
        {viewers.length === 0 ? (
          <p className="text-sm text-fg-muted">{m.noViewers}</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-action">
              <p className="min-w-0 text-xs text-fg-muted">
                {hasUpdates
                  ? m.hasUpdates
                  : sharedAt
                    ? m.sharedAt.replace("{date}", dateFormatter.format(sharedAt))
                    : null}
              </p>
              {hasUpdates && !blocked ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  icon={RefreshCw}
                  disabled={pending}
                  loading={change.isPending && change.variables.path === "refresh"}
                  data-testid="chat-share-refresh"
                  onClick={() => void submit(true)}
                >
                  {m.refresh}
                </Button>
              ) : null}
            </div>
            <ul className="divide-y divide-border rounded-md border border-border" data-testid="chat-share-viewers">
              {viewers.map((person) => (
                <li key={person.user_uuid} className="flex items-center justify-between gap-block px-frame py-action">
                  <span className="grid min-w-0 gap-text">
                    <span className="break-words text-sm font-medium text-fg">{person.display_name}</span>
                    <span className="break-words text-xs text-fg-muted">{personDetail(person)}</span>
                  </span>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    icon={X}
                    aria-label={m.revokeNamed.replace("{name}", person.display_name)}
                    disabled={pending}
                    loading={revoke.isPending && revoke.variables.user_uuid === person.user_uuid}
                    onClick={() => {
                      change.reset();
                      revoke.mutate(person);
                    }}
                  >
                    {m.revoke}
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}
