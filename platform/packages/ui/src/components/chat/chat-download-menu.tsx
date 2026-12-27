import { Download, FileSpreadsheet, FileText } from "lucide-react";
import { useState } from "react";

import { apiErrorMessage } from "../../lib/api-error";
import { saveFile } from "../../lib/save-file";
import { toast } from "../../store/toast-store";
import { ActionMenuButton } from "../data/object-actions";

/** 会話の書き出しの形式（3 製品の API の `format`）。 */
export type ChatDownloadFormat = "docx" | "xlsx";

export interface ChatDownloadLabels {
  download: string;
  /** 会話全体のボタンの読み上げ名（見えている文言を先頭に含める）。 */
  downloadConversation: string;
  /** 1 つの回答のボタンの読み上げ名。 */
  downloadAnswer: string;
  formatDocx: string;
  formatXlsx: string;
  downloaded: string;
  downloadFailed: string;
  retryLater: string;
}

/** 書き出しの文言（3 製品で同じ。質問テンプレートの「まとめてダウンロード」と同じ書き方）。 */
export const DEFAULT_CHAT_DOWNLOAD_LABELS: ChatDownloadLabels = {
  download: "ダウンロード",
  downloadConversation: "ダウンロード（会話全体）",
  downloadAnswer: "ダウンロード（この回答）",
  formatDocx: "Word",
  formatXlsx: "Excel",
  downloaded: "ダウンロードしました",
  downloadFailed: "ダウンロードできませんでした",
  retryLater: "時間をおいて、もう一度お試しください。",
};

export interface ChatDownloadMenuProps {
  /** 会話全体（`ChatLayout` の `download`）か、1 つの回答（`ChatAnswerBody` の `actions`）か。 */
  scope: "conversation" | "answer";
  /** ファイルを取る。失敗は throw する（Toast で出す）。 */
  onDownload: (format: ChatDownloadFormat) => Promise<{ blob: Blob; fileName: string }>;
  disabled?: boolean;
  labels?: Partial<ChatDownloadLabels>;
  testId?: string;
}

/**
 * チャットの「ダウンロード」（Word / Excel。3 製品共通。UX 契約 page-archetypes.md §6、#7302）。
 *
 * 会話全体は上端の行の「新しい会話」の左、1 つの回答は見出し「回答」の行の右端に置く。上端の行が狭いときは
 * 会話の名前に場所を残すため、文言を読み上げだけにする（アイコンは残す）。
 */
export function ChatDownloadMenu({
  scope,
  onDownload,
  disabled = false,
  labels: labelOverrides,
  testId = `chat-download-${scope}`,
}: ChatDownloadMenuProps) {
  const labels = { ...DEFAULT_CHAT_DOWNLOAD_LABELS, ...labelOverrides };
  const [pending, setPending] = useState(false);

  async function download(format: ChatDownloadFormat) {
    setPending(true);
    try {
      const { blob, fileName } = await onDownload(format);
      saveFile(blob, fileName);
      toast.success(labels.downloaded);
    } catch (error) {
      toast.error(labels.downloadFailed, { description: apiErrorMessage(error, labels.retryLater) });
    } finally {
      setPending(false);
    }
  }

  return (
    <ActionMenuButton
      label={labels.download}
      ariaLabel={scope === "conversation" ? labels.downloadConversation : labels.downloadAnswer}
      labelClassName={scope === "conversation" ? "sr-only @3xl/chat-toolbar:not-sr-only" : undefined}
      tooltip={scope === "conversation" ? labels.downloadConversation : undefined}
      // 会話の欄が低いと（スマートフォン）、欄の内側に収めたメニューの項目が切れる。
      boundary="viewport"
      icon={Download}
      loading={pending}
      disabled={disabled}
      testId={testId}
      actions={[
        { id: "docx", label: labels.formatDocx, icon: FileText, onSelect: () => void download("docx") },
        { id: "xlsx", label: labels.formatXlsx, icon: FileSpreadsheet, onSelect: () => void download("xlsx") },
      ]}
    />
  );
}
