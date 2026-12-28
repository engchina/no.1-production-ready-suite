/**
 * 会話の共有の API 契約（backend は `pr_system_settings.chat_sharing`。3 製品で共有。D-7303）。
 * 通信（認証 cookie・CSRF・エラー形式）は製品の API client が持ち、この型を満たす `api` を部品へ渡す。
 */
export interface ChatSharingApi {
  /** 同じ画面で 2 つの API（共通のチャットと前のチャット）を使うときに、取得した一覧を分ける名前（#7352）。 */
  source?: string;
  /** `path` は base の無い API の path（query つき）。 */
  get: <T>(path: string, options: { signal?: AbortSignal }) => Promise<T>;
  post: <T>(path: string, body: unknown) => Promise<T>;
  remove: (path: string) => Promise<unknown>;
}

export interface SharePerson {
  user_uuid: string;
  display_name: string;
  login_user_id: string;
  affiliation: string;
}

export interface ShareCandidates {
  items: SharePerson[];
  has_more: boolean;
}

export interface ShareState {
  users: SharePerson[];
  max_users: number;
  shared_at: string | null;
  /** 共有した後に、画面に出している往復が増えた・変わった。 */
  has_updates: boolean;
  blocked: "personal_documents" | "no_answer" | "unavailable" | null;
}

/** 開いている「共有された会話」（作業状態に残す）。 */
export interface SharedChatRef {
  conversation_id: string;
  title: string;
  owner_name: string;
}

export interface SharedChatItem extends SharedChatRef {
  shared_at: string | null;
}

export interface SharedChatPage {
  items: SharedChatItem[];
  total: number;
}

export const SHARED_CHATS_QUERY_KEY = ["platform", "shared-chats"] as const;
export const sharedChatPath = (conversationId: string) => `/api/shared-chats/${encodeURIComponent(conversationId)}`;

/** 作業状態から戻した値の検査。 */
export function isSharedChatRef(value: unknown): value is SharedChatRef | null {
  if (value === null) return true;
  const item = value as Partial<SharedChatRef> | undefined;
  return (
    typeof item === "object" &&
    typeof item.conversation_id === "string" &&
    typeof item.title === "string" &&
    typeof item.owner_name === "string"
  );
}
