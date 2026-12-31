import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";

import { toast } from "../../store/toast-store";
import { useConfirm } from "../ui/confirm-dialog";
import { SideSheet } from "../ui/side-sheet";
import { ChatAttachmentPreview, type ChatAttachmentPreviewApi } from "./chat-attachment-preview";

/** 会話の添付の状態と操作（`useChatComposerAttachments` の `conversation`）。 */
export interface ChatConversationAttachments {
  api: ChatAttachmentPreviewApi;
  /** もう使えない（外した・期限切れ）添付の ID。 */
  unavailableIds: ReadonlySet<string>;
  /**
   * 外せる添付の ID（自分の会話に残っている質問の添付）。送信中・確認中・送れなかった質問の添付は、送り直す要求が
   * 使うので外せない。
   */
  removableIds: ReadonlySet<string>;
  /** 送った添付を外す（外し終わったら `unavailableIds` に入る）。 */
  remove: (attachmentId: string) => Promise<void>;
}

interface ChatAttachmentActions {
  open: (attachmentId: string, fileName: string) => void;
  /** 確認してから外す（`removableIds` にあるものだけ）。外したら true。 */
  remove: (attachmentId: string, fileName: string) => Promise<boolean>;
  unavailableIds: ReadonlySet<string>;
  removableIds: ReadonlySet<string>;
}

const ChatAttachmentContext = createContext<ChatAttachmentActions | null>(null);

/** 添付の一覧（`ChatAttachmentList`）が使う操作。`ChatAttachmentProvider` の外では null（名前だけを出す）。 */
export function useChatAttachmentActions() {
  return useContext(ChatAttachmentContext);
}

/**
 * チャットの画面の添付の操作（3 製品共通。#7123）。中の `ChatAttachmentList`（入力欄・送った質問の下）で、ファイル名を
 * 押すと右のパネルにプレビューを開き、送った添付を外せる。製品は `useChatComposerAttachments` の `conversation` を渡す。
 */
export function ChatAttachmentProvider({
  attachments,
  children,
}: {
  attachments: ChatConversationAttachments;
  children: ReactNode;
}) {
  const { api, unavailableIds, removableIds, remove: removeAttachment } = attachments;
  const confirm = useConfirm();
  // 閉じた後も前の添付を覚え、パネルが滑って消える間も中身を出す（フォーカスは開いた操作へ戻る）。
  const [shown, setShown] = useState<{ attachmentId: string; fileName: string } | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const open = useCallback((attachmentId: string, fileName: string) => {
    setShown({ attachmentId, fileName });
    setIsOpen(true);
  }, []);
  const remove = useCallback(
    async (attachmentId: string, fileName: string) => {
      const accepted = await confirm({
        title: `「${fileName}」を外しますか？`,
        description: "次の質問から使いません。外したファイルは元に戻せません。",
        confirmLabel: "外す",
        tone: "danger",
      });
      if (!accepted) return false;
      try {
        await removeAttachment(attachmentId);
        return true;
      } catch {
        toast.error("添付を外せませんでした。もう一度お試しください。");
        return false;
      }
    },
    [confirm, removeAttachment]
  );
  const actions = useMemo<ChatAttachmentActions>(
    () => ({ open, remove, unavailableIds, removableIds }),
    [open, remove, unavailableIds, removableIds]
  );
  return (
    <ChatAttachmentContext.Provider value={actions}>
      {children}
      {shown ? (
        <SideSheet
          open={isOpen}
          onClose={() => setIsOpen(false)}
          title={shown.fileName}
          closeLabel="プレビューを閉じる"
          side="right"
          size="wide"
          initialFocus="dialog"
          bodyClassName="gap-block"
          data-testid="chat-attachment-preview"
        >
          <ChatAttachmentPreview
            key={shown.attachmentId}
            api={api}
            attachmentId={shown.attachmentId}
            fileName={shown.fileName}
          />
        </SideSheet>
      ) : null}
    </ChatAttachmentContext.Provider>
  );
}
