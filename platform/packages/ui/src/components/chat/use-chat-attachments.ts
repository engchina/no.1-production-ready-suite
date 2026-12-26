import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  formatAttachmentSize,
  type ChatAttachmentItem,
  type ChatAttachmentKind,
  type ChatComposerAttachments,
} from "./chat-attachments";
import type { ChatConversationAttachments } from "./chat-attachment-context";
import { chatAttachmentWarningTexts } from "./chat-attachment-notices";
import type { ChatAttachmentPreviewApi } from "./chat-attachment-preview";

/** 添付の API の結果（製品の API の応答を詰め替えて返す）。 */
export interface ChatAttachmentUploadResult {
  attachmentId: string;
  fileName: string;
  sizeBytes: number;
  kind?: ChatAttachmentKind;
  /** 読み取りの注意（翻訳済み）。 */
  notes?: string[];
}

export interface ChatAttachmentMessages {
  /** 大きすぎる（上限の表示を受け取る。例: "50 MB"。上限と同じ大きさも断る）。 */
  tooLarge: (maxSize: string) => string;
  /** 件数の上限。 */
  tooMany: (maxFiles: number) => string;
  /** 受け付けない種類。 */
  unsupported: string;
  /** API の失敗の理由（製品の API のエラーから作る）。 */
  uploadFailed: (error: unknown) => string;
}

export interface UseChatAttachmentsOptions {
  upload: (file: File) => Promise<ChatAttachmentUploadResult>;
  /** 外す（API の失敗は無視する。期限で消える）。 */
  remove: (attachmentId: string) => Promise<unknown>;
  /** 1 つの大きさの上限（bytes。この大きさ未満を受け付ける）。無ければ確かめない。 */
  maxBytes?: number;
  /** 1 つの会話の件数の上限（アップロード中・添付済み・送った添付の合計）。 */
  maxFiles?: number;
  /** この会話で送った添付の数（外した・期限切れは数えない）。 */
  sentFiles?: number;
  /** 受け付ける拡張子（".pdf" など）。無ければ確かめない。 */
  accept?: readonly string[];
  messages: ChatAttachmentMessages;
  formatSize?: (bytes: number) => string;
}

let localCounter = 0;
// 編集の間に取っておく添付（`ChatEditedAttachments.held`）は再読込の後も残るので、読み込みをまたいで重ねない。
const localPrefix = Date.now().toString(36);
function localId() {
  localCounter += 1;
  return `chat-attachment-${localPrefix}-${localCounter}`;
}

function extensionOf(name: string) {
  const index = name.lastIndexOf(".");
  return index >= 0 ? name.slice(index).toLowerCase() : "";
}

/** 過去の質問を編集している間、次の質問のために取っておく添付か（#7236）。 */
function isHeld(item: ChatAttachmentItem, held: readonly string[]): boolean {
  return held.includes(item.id) || held.includes(item.attachmentId ?? "");
}

/**
 * 入力欄の添付の状態（3 製品共通。#2517）。選んだファイルを 1 つずつ API で添付し、送信に使う
 * `readyIds`（API の添付の ID）を返す。送信が受け付けられたら `clear()` で入力欄から外す
 * （添付は会話に残る）。上限・種類は API でも確かめるが、送る前に分かるものはここで失敗にする。
 */
export function useChatAttachments(options: UseChatAttachmentsOptions) {
  const [items, setItems] = useState<ChatAttachmentItem[]>([]);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  // アップロード中に外したもの（終わったら API でも消す）。
  const removedWhileUploading = useRef(new Set<string>());

  const update = useCallback((id: string, patch: Partial<ChatAttachmentItem>) => {
    setItems((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }, []);

  // 副作用（API の呼び出し）は state の更新関数の外で行う（StrictMode は更新関数を 2 回呼ぶ）。
  const itemsRef = useRef<ChatAttachmentItem[]>([]);
  itemsRef.current = items;

  const startUpload = useCallback(
    (id: string, file: File) => {
      void optionsRef.current
        .upload(file)
        .then((result) => {
          if (removedWhileUploading.current.delete(id)) {
            void optionsRef.current.remove(result.attachmentId).catch(() => undefined);
            return;
          }
          update(id, {
            status: "ready",
            attachmentId: result.attachmentId,
            fileName: result.fileName,
            sizeBytes: result.sizeBytes,
            kind: result.kind,
            notes: result.notes,
          });
        })
        .catch((reason: unknown) => {
          if (removedWhileUploading.current.delete(id)) return;
          update(id, { status: "failed", error: optionsRef.current.messages.uploadFailed(reason) });
        });
    },
    [update]
  );

  const add = useCallback(
    (files: File[]) => {
      const { maxBytes, maxFiles, sentFiles = 0, accept, messages, formatSize } = optionsRef.current;
      let active = sentFiles + itemsRef.current.filter((item) => item.status !== "failed").length;
      const added: ChatAttachmentItem[] = [];
      const uploads: [string, File][] = [];
      for (const file of files) {
        const id = localId();
        const base: ChatAttachmentItem = { id, fileName: file.name, sizeBytes: file.size };
        let error: string | undefined;
        if (accept && accept.length > 0 && !accept.includes(extensionOf(file.name))) {
          error = messages.unsupported;
        } else if (maxBytes !== undefined && file.size >= maxBytes) {
          error = messages.tooLarge((formatSize ?? String)(maxBytes));
        } else if (maxFiles !== undefined && active >= maxFiles) {
          error = messages.tooMany(maxFiles);
        }
        if (error) {
          added.push({ ...base, status: "failed", error });
          continue;
        }
        active += 1;
        added.push({ ...base, status: "uploading" });
        uploads.push([id, file]);
      }
      itemsRef.current = [...itemsRef.current, ...added];
      setItems((current) => [...current, ...added]);
      for (const [id, file] of uploads) startUpload(id, file);
    },
    [startUpload]
  );

  const remove = useCallback((id: string) => {
    const target = itemsRef.current.find((item) => item.id === id);
    if (target?.status === "uploading") removedWhileUploading.current.add(id);
    if (target?.attachmentId) void optionsRef.current.remove(target.attachmentId).catch(() => undefined);
    itemsRef.current = itemsRef.current.filter((item) => item.id !== id);
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);

  /** 送信が受け付けられた後に、入力欄から外す（API の添付は会話に残る）。`held` は送っていない添付。 */
  const clear = useCallback((held: readonly string[] = []) => {
    setItems((current) => current.filter((item) => item.status === "uploading" || isHeld(item, held)));
  }, []);

  /** 送る前の添付を API の一覧から戻す（画面を開き直したとき）。 */
  const restore = useCallback((results: ChatAttachmentUploadResult[]) => {
    setItems(
      results.map((result) => ({
        id: localId(),
        attachmentId: result.attachmentId,
        fileName: result.fileName,
        sizeBytes: result.sizeBytes,
        kind: result.kind,
        notes: result.notes,
        status: "ready" as const,
      }))
    );
  }, []);

  /** 送るのをやめた・受け付けられなかった質問の添付を、入力欄に戻す（選び終えた次の添付は残す）。 */
  const putBack = useCallback((returned: ChatAttachmentItem[]) => {
    setItems((current) => [
      ...returned.filter((item) => !current.some((kept) => kept.attachmentId === item.attachmentId)),
      ...current,
    ]);
  }, []);

  const readyIds = useMemo(
    () => items.flatMap((item) => (item.status === "ready" && item.attachmentId ? [item.attachmentId] : [])),
    [items]
  );
  /** 送信に使う添付（発話の表示に使う）。 */
  const readyItems = useMemo(
    () => items.filter((item) => item.status === "ready" && item.attachmentId),
    [items]
  );
  const uploading = items.some((item) => item.status === "uploading");

  return { items, add, remove, clear, restore, putBack, readyIds, readyItems, uploading };
}

/** 3 製品の添付の API（`/api/chat-attachments`）が返す添付（backend の `ChatAttachmentData`）。 */
export interface ChatAttachmentApiItem {
  attachment_id: string;
  file_name: string;
  kind: ChatAttachmentKind;
  size_bytes: number;
  warnings?: string[];
  /** 解析の状態（#2652。アップロードの直後は pending で、解析は送信した後に読むとき）。 */
  parse_status?: "pending" | "parsing" | "ready" | "failed";
}

/** 添付の上限（backend の `ChatAttachmentLimitsData`）。 */
export interface ChatAttachmentApiLimits {
  max_bytes: number;
  max_files: number;
  ttl_hours: number;
  accept: string[];
  /** 画像を読み取れるモデルがあるか（画像は無くても添付でき、読むときにモデルが無いことを示す）。 */
  image_enabled: boolean;
  /** 製品の「運用設定 › チャットの添付」で有効か。無効なら入力欄に添付の操作を出さない。 */
  enabled: boolean;
}

/** 発話に残る添付（backend の `ChatAttachmentReference`）。 */
export interface ChatAttachmentApiReference {
  attachment_id: string;
  file_name: string;
  kind: ChatAttachmentKind;
  size_bytes?: number;
}

/** API の添付を `useChatAttachments` の結果にする（警告の code は共通の文にする）。 */
export function chatAttachmentUploadResult(item: ChatAttachmentApiItem): ChatAttachmentUploadResult {
  return {
    attachmentId: item.attachment_id,
    fileName: item.file_name,
    sizeBytes: item.size_bytes,
    kind: item.kind,
    notes: chatAttachmentWarningTexts(item.warnings),
  };
}

/** 発話に残る添付を表示の項目にする（`ChatTurn` の `questionAttachments`）。 */
export function chatAttachmentItems(references: readonly ChatAttachmentApiReference[] | undefined): ChatAttachmentItem[] {
  return (references ?? []).map((reference) => ({
    id: reference.attachment_id,
    attachmentId: reference.attachment_id,
    fileName: reference.file_name,
    sizeBytes: reference.size_bytes ?? 0,
    kind: reference.kind,
  }));
}

/** 製品の fetch の作法と URL の作り方（path は 3 製品で同じ `/api/chat-attachments` で、ここが組み立てる）。 */
export type ChatComposerAttachmentsApi = ChatAttachmentPreviewApi;

const ATTACHMENTS_PATH = "/api/chat-attachments";

interface ChatAttachmentListData {
  items: ChatAttachmentApiItem[];
  limits: ChatAttachmentApiLimits;
}

/** 表示している会話（送った添付を開く・外すために使う）。 */
export interface ChatAttachmentConversation {
  /** 会話の ID（まだ無ければ null）。 */
  id: string | null | undefined;
  /** 会話の質問に残っている添付（同じ添付が何度出てもよい）。 */
  attachments: readonly ChatAttachmentApiReference[];
  /** 閲覧だけの会話（他の利用者の会話）。送った添付を外せない。 */
  readOnly: boolean;
}

/** 失敗が「もう無い」（404）か。製品の API のエラーはどれも `status` を持つ。 */
function isGone(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { status?: unknown }).status === 404;
}

/** 過去の質問を編集している間の、入力欄の添付（#7236）。 */
export interface ChatEditedAttachments {
  /** 元の質問に付けた添付。送った添付なので、入力欄から外しても会話からは消さない。 */
  references: ChatAttachmentApiReference[];
  /** 編集の前に入力欄にあった添付。編集が終わるまで出さず、送らない。 */
  held: string[];
  /** 元の質問の添付を入力欄から外した。 */
  onRemove: (attachmentId: string) => void;
}

/** 過去の質問を編集するときの添付の操作（`useChatQuestionRetry` に渡す。#7236）。 */
export interface ChatSentAttachments {
  /** 入力欄の添付を、編集する質問のものに入れ替える（null で編集の前に戻す）。 */
  edit: (edited: ChatEditedAttachments | null) => void;
  /**
   * 今の入力欄にある、送る前の添付（`held` に渡す）。
   * ponytail: アップロード中のものは画面の中の ID だけなので、終わった後に再読込すると編集の添付として見える（外せる）。
   */
  unsent: () => string[];
  /** 期限切れ・外した・添付が無効で、戻せない添付の名前。 */
  missing: (references: readonly ChatAttachmentApiReference[]) => string[];
}

/** 入力欄の添付の文言（製品の i18n。3 製品で同じ文）。 */
export interface ChatComposerAttachmentTexts {
  add: string;
  drop: string;
  list: string;
  remove: (fileName: string) => string;
  uploading: string;
  hint: (limits: { size: string; count: number; hours: number }) => string;
  tooLarge: (size: string) => string;
  tooMany: (count: number) => string;
  unsupported: string;
  uploadFailed: (error: unknown) => string;
}

/**
 * チャットの入力欄の添付（3 製品共通。#2517）。開いたときに送る前の添付と上限を読み（製品の「運用設定 ›
 * チャットの添付」で無効なら `composer` は undefined で、入力欄に添付の操作を出さない）、`ChatComposer` の
 * `attachments` と、送信に使う添付（`take`）を返す。設定の変更は画面を開き直すと反映される。
 *
 * `conversation` は `ChatAttachmentProvider` に渡す（送った添付を開く・外す。#7123）。会話の質問に添付があるときだけ
 * 会話の添付の一覧を読み、無い（外した・期限切れ）ものを使えない表示にする。`api` は毎回同じものを渡す。
 */
export function useChatComposerAttachments(
  api: ChatComposerAttachmentsApi,
  texts: ChatComposerAttachmentTexts,
  { id: conversationId, attachments: sent, readOnly }: ChatAttachmentConversation
) {
  const [limits, setLimits] = useState<ChatAttachmentApiLimits | null>(null);
  const { request } = api;
  const removeAttachment = useCallback(
    async (attachmentId: string) => {
      try {
        await request(`${ATTACHMENTS_PATH}/${encodeURIComponent(attachmentId)}`, { method: "DELETE" });
      } catch (error) {
        if (!isGone(error)) throw error;
      }
    },
    [request]
  );

  // 会話の添付が残っているか（ID ごと。確かめていないものは入れない）。
  const [available, setAvailable] = useState<ReadonlyMap<string, boolean>>(new Map());
  const sentIds = [...new Set(sent.map((reference) => reference.attachment_id))];
  const savedIds = readOnly ? "" : sentIds.join(",");
  const unchecked = sentIds.filter((id) => !available.has(id)).join(",");
  useEffect(() => {
    if (!conversationId || !unchecked) return;
    let active = true;
    request<ChatAttachmentListData>(`${ATTACHMENTS_PATH}?conversation_id=${encodeURIComponent(conversationId)}`)
      .then((data) => {
        if (!active) return;
        const ids = new Set(data.items.map((item) => item.attachment_id));
        setAvailable((current) => new Map([...current, ...unchecked.split(",").map((id) => [id, ids.has(id)] as const)]));
      })
      // 確かめられないときは使えるものとして扱う（開いたときに理由を出す）。
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [request, conversationId, unchecked]);
  const unavailableIds = useMemo(
    () => new Set([...available].flatMap(([id, exists]) => (exists ? [] : [id]))),
    [available]
  );
  const conversation = useMemo<ChatConversationAttachments>(
    () => ({
      api,
      unavailableIds,
      removableIds: new Set(savedIds.split(",")),
      remove: async (attachmentId) => {
        await removeAttachment(attachmentId);
        setAvailable((current) => new Map(current).set(attachmentId, false));
      },
    }),
    [api, unavailableIds, savedIds, removeAttachment]
  );

  const textsRef = useRef(texts);
  textsRef.current = texts;
  const attachments = useChatAttachments({
    upload: async (file) => {
      const body = new FormData();
      body.append("file", file);
      return chatAttachmentUploadResult(
        await request<ChatAttachmentApiItem>(ATTACHMENTS_PATH, { method: "POST", body })
      );
    },
    remove: removeAttachment,
    maxBytes: limits?.max_bytes,
    maxFiles: limits?.max_files,
    sentFiles: sentIds.filter((id) => !unavailableIds.has(id)).length,
    accept: limits?.accept,
    formatSize: formatAttachmentSize,
    messages: {
      tooLarge: (size) => textsRef.current.tooLarge(size),
      tooMany: (count) => textsRef.current.tooMany(count),
      unsupported: texts.unsupported,
      uploadFailed: (error) => textsRef.current.uploadFailed(error),
    },
  });
  const { restore } = attachments;
  useEffect(() => {
    let active = true;
    request<ChatAttachmentListData>(ATTACHMENTS_PATH)
      .then((data) => {
        if (!active) return;
        setLimits(data.limits);
        // 開き直したときは、送る前の添付を戻す。
        if (data.items.length) {
          restore(data.items.map(chatAttachmentUploadResult));
        }
      })
      // 読めない（権限が無い・無効・未作成の表）ときは添付の操作を出さない。
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [request, restore]);

  const enabled = Boolean(limits?.enabled);
  const [edited, setEdited] = useState<ChatEditedAttachments | null>(null);
  const resentItems = useMemo(
    () => chatAttachmentItems(edited?.references.filter((reference) => !unavailableIds.has(reference.attachment_id))),
    [edited, unavailableIds]
  );
  const items = useMemo(
    () => attachments.items.filter((item) => !isHeld(item, edited?.held ?? [])),
    [attachments.items, edited]
  );
  // 送った添付として送り直したもの。受け付けられなかった質問の添付を戻すときは、編集の側（`edit`）が戻す。
  const takenResent = useRef(new Set<string>());
  const { remove: removeAdded, putBack: putBackAdded } = attachments;
  const removeItem = useCallback(
    (id: string) => {
      if (resentItems.some((item) => item.id === id)) {
        edited?.onRemove(id);
      } else {
        removeAdded(id);
      }
    },
    [resentItems, edited, removeAdded]
  );
  const putBack = useCallback(
    (items: ChatAttachmentItem[]) =>
      putBackAdded(items.filter((item) => !takenResent.current.has(item.attachmentId ?? ""))),
    [putBackAdded]
  );
  const limitsLoaded = limits !== null;
  const sentAttachments = useMemo<ChatSentAttachments>(
    () => ({
      edit: setEdited,
      unsent: () => attachments.items.flatMap((item) => [item.id, ...(item.attachmentId ? [item.attachmentId] : [])]),
      missing: (references) =>
        references
          .filter((reference) => (limitsLoaded && !enabled) || unavailableIds.has(reference.attachment_id))
          .map((reference) => reference.file_name),
    }),
    [limitsLoaded, enabled, unavailableIds, attachments.items]
  );
  const composer = useMemo<ChatComposerAttachments | undefined>(
    () =>
      enabled && limits
        ? {
            items: [...resentItems, ...items],
            onAddFiles: attachments.add,
            onRemove: removeItem,
            accept: limits.accept.join(","),
            hint: textsRef.current.hint({
              size: formatAttachmentSize(limits.max_bytes),
              count: limits.max_files,
              hours: limits.ttl_hours,
            }),
            labels: {
              add: textsRef.current.add,
              drop: textsRef.current.drop,
              list: textsRef.current.list,
              remove: (name) => textsRef.current.remove(name),
              uploading: textsRef.current.uploading,
            },
          }
        : undefined,
    [enabled, limits, resentItems, items, attachments.add, removeItem]
  );

  /** 送信に使う添付を取り出し、入力欄から外す（送った質問の下に出す）。 */
  const take = useCallback((): { ids: string[]; items: ChatAttachmentItem[] } => {
    if (!enabled) return { ids: [], items: [] };
    const ready = attachments.readyItems.filter((item) => items.includes(item));
    takenResent.current = new Set(resentItems.map((item) => item.id));
    if (ready.length) attachments.clear(edited?.held);
    const taken = [...resentItems, ...ready.map((item) => ({ ...item }))];
    return { ids: taken.flatMap((item) => item.attachmentId ?? []), items: taken };
  }, [enabled, attachments, items, edited, resentItems]);

  return { composer, conversation, take, putBack, uploading: items.some((item) => item.status === "uploading"), enabled, sent: sentAttachments };
}
