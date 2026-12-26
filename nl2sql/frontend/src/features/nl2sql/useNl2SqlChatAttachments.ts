import { useMemo } from "react";
import {
  useChatComposerAttachments,
  type ChatAttachmentConversation,
  type ChatComposerAttachmentsApi,
  type ChatComposerAttachmentTexts,
} from "@production-ready/ui";

import { ApiError, settingsRequest } from "@/lib/api";
import { appPath } from "@/lib/base-path";
import { t } from "@/lib/i18n";

const ATTACHMENTS_API: ChatComposerAttachmentsApi = { request: settingsRequest, url: (path) => appPath(path) };

/**
 * チャットの添付（#2517・#7123）。仕組みは共通の `useChatComposerAttachments`、ここは API の呼び方と文言だけ。
 * 製品の「運用設定 › チャットの添付」で無効なら `composer` は undefined（入力欄に添付の操作を出さない）。
 */
export function useNl2SqlChatAttachments(conversation: ChatAttachmentConversation) {
  const texts = useMemo<ChatComposerAttachmentTexts>(
    () => ({
      add: t("chat.attachments.add"),
      drop: t("chat.attachments.drop"),
      list: t("chat.attachments.list"),
      remove: (name) => t("chat.attachments.remove", { name }),
      uploading: t("chat.attachments.uploading"),
      hint: ({ size, count, hours }) => t("chat.attachments.hint", { size, count, hours }),
      tooLarge: (size) => t("chat.attachments.tooLarge", { size }),
      tooMany: (count) => t("chat.attachments.tooMany", { count }),
      unsupported: t("chat.attachments.unsupported"),
      uploadFailed: (error) => (error instanceof ApiError ? error.message : t("chat.attachments.failed")),
    }),
    []
  );
  return useChatComposerAttachments(ATTACHMENTS_API, texts, conversation);
}
