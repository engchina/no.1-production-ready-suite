import type { ReactNode } from "react";

import type { OptimisticChatMessage } from "../../lib/chat-optimistic";
import { cn } from "../../lib/utils";
import { ChatSenderLabel, ChatUserMessage, type ChatUserMessageStatus } from "../ui/chat-message";
import { DEFAULT_CHAT_GUARDRAIL_NOTICE_LABELS } from "./chat-guardrail-notice";
import type { ChatAttachmentItem } from "./chat-attachments";

export interface ChatTurnProps {
  /** 送った質問（改行はそのまま出す）。 */
  question?: ReactNode;
  /** 質問の言語（`ChatUserMessage` の `lang`。渡さなければ文字列の質問から判定する。#3335）。 */
  questionLang?: string | null;
  /**
   * 質問の吹き出しの代わりに出す利用者の側の表示（回答前の確認の答えの `ClarificationRecord`。#1839）。
   * 渡すと `question` の吹き出しは出さない。
   */
  userContent?: ReactNode;
  /** 質問の状態（送信中・失敗・停止。保存済みは `sent`）。 */
  questionStatus?: ChatUserMessageStatus;
  /** 送信できなかったときの質問の下の文（翻訳済み）。 */
  failedLabel?: string;
  /** 安全チェックが止めたときの質問の下の文（翻訳済み。#5191）。 */
  blockedLabel?: string;
  /**
   * 会話の持ち主以外が送った質問の、送った人の表示（翻訳済み。`ChatUserMessage` の `senderLabel`。#1928）。
   * `userContent` を渡したときは、その上に出す。
   */
  questionSender?: string;
  /** 質問に添付したファイル（`ChatUserMessage` の `attachments`。#2517）。 */
  questionAttachments?: ChatAttachmentItem[];
  /** 添付の一覧の名前（翻訳済み。読み上げだけ）。 */
  attachmentsLabel?: string;
  /** 質問の下の操作（`ChatQuestionActions`。編集してやり直す・分岐の切り替え。#7236）。 */
  questionActions?: ReactNode;
  /** 質問の下（回答の入れ物 `ChatAnswer`・失敗の Banner・回答の後の操作）。 */
  children?: ReactNode;
  className?: string;
  testId?: string;
}

/**
 * チャットの 1 往復（3 製品共通。UX 契約 page-archetypes.md §6、#1161）。
 * 質問の吹き出し（`ChatUserMessage`）と、その下の回答の場所を `<article>` にまとめる。
 */
export function ChatTurn({
  question,
  questionLang,
  userContent,
  questionStatus = "sent",
  failedLabel,
  blockedLabel,
  questionSender,
  questionAttachments,
  attachmentsLabel,
  questionActions,
  children,
  className,
  testId,
}: ChatTurnProps) {
  return (
    <article className={cn("space-y-action", className)} data-testid={testId}>
      {userContent ? (
        <>
          {questionSender ? <ChatSenderLabel>{questionSender}</ChatSenderLabel> : null}
          {userContent}
          {questionActions ? <div className="flex flex-col items-end gap-text">{questionActions}</div> : null}
        </>
      ) : (
        <ChatUserMessage
          status={questionStatus}
          failedLabel={failedLabel}
          blockedLabel={blockedLabel}
          senderLabel={questionSender}
          attachments={questionAttachments}
          attachmentsLabel={attachmentsLabel}
          lang={questionLang}
          actions={questionActions}
        >
          {question}
        </ChatUserMessage>
      )}
      {children}
    </article>
  );
}

export interface ChatAnswerProps {
  /** 回答の本文（本文 → 補足・操作の順に並べる。処理の段階は progress に渡す）。 */
  children?: ReactNode;
  /** 処理の経過は回答の枠に入れず、同じ回答グループの直前に置く。 */
  progress?: ReactNode;
  /** 回答の受信・状態の変化を polite で知らせる（回答が後から届く製品。RAG は本文側で知らせる）。 */
  live?: boolean;
  /** 回答への深いリンク（`#message-{id}`）の先。 */
  id?: string;
  className?: string;
  testId?: string;
}

/**
 * チャットの回答の入れ物（3 製品共通。#1161）。枠線の箱（`rounded-md`・`border`・`bg-surface`・`p-3`）で、
 * 中は縦に 0.75rem 間隔で並べる。複数モデルの比較（RAG）では、この箱を列にして並べる。
 */
export function ChatAnswer({ children, progress, live = false, id, className, testId }: ChatAnswerProps) {
  const answer = (
    <div
      id={progress ? undefined : id}
      className={cn("flex min-w-0 flex-col gap-3 rounded-md border border-border bg-surface p-frame empty:hidden", progress ? "flex-1" : className)}
      aria-live={!progress && live ? "polite" : undefined}
      data-chat-answer-card=""
      data-testid={testId}
    >
      {children}
    </div>
  );
  return progress ? <div id={id} className={cn("flex min-w-0 flex-col gap-3", className)} aria-live={live ? "polite" : undefined}>{progress}{answer}</div> : answer;
}

export interface ChatPendingTurnProps {
  /** 送った質問（仮のメッセージ。`createOptimisticChatMessage`）。 */
  message: OptimisticChatMessage;
  /** 送信できなかったときの質問の下の文（翻訳済み。例:「送信できませんでした」）。 */
  failedLabel: string;
  /** 送信の応答を待つ間の回答の場所（`ChatProgress` の「質問を送信しています」）。 */
  progress: ReactNode;
  /** 送信できなかったときの原因と「再送信」（danger の `Banner` / `ApiErrorBanner`）。 */
  failure?: ReactNode;
  /**
   * 安全チェックが止めたとき（`message.status === "blocked"`）の原因と書き換えの案内（`ChatGuardrailNotice`。
   * 再送信は出さない。#5191）。
   */
  blocked?: ReactNode;
  /** 安全チェックが止めたときの質問の下の文（翻訳済み。既定は `DEFAULT_CHAT_GUARDRAIL_NOTICE_LABELS.status`）。 */
  blockedLabel?: string;
  /** 質問に添付したファイル（#2517。`ChatTurn` の `questionAttachments`）。 */
  attachments?: ChatAttachmentItem[];
  /** 添付の一覧の名前（翻訳済み。読み上げだけ）。 */
  attachmentsLabel?: string;
  testId?: string;
}

/**
 * 送った質問（サーバーの応答の前・送れなかったとき。messaging.md §11）。送信中は回答の入れ物に処理の段階を出し、
 * 送れなかったら質問を残したまま原因と「再送信」を出す（入力欄には戻さない）。安全チェックが止めた質問
 * （`blocked`）は、原因と書き換えの案内だけを出す（再送信を出さない。#5191）。確定したら製品が同じ位置の
 * `ChatTurn` に置き換える。
 */
export function ChatPendingTurn({
  message,
  failedLabel,
  progress,
  failure,
  blocked,
  blockedLabel = DEFAULT_CHAT_GUARDRAIL_NOTICE_LABELS.status,
  attachments,
  attachmentsLabel,
  testId,
}: ChatPendingTurnProps) {
  return (
    <ChatTurn
      question={message.content}
      questionStatus={message.status}
      failedLabel={failedLabel}
      blockedLabel={blockedLabel}
      questionAttachments={attachments}
      attachmentsLabel={attachmentsLabel}
      testId={testId}
    >
      {message.status === "failed"
        ? failure
        : message.status === "blocked"
          ? blocked
          : message.status === "sending"
            ? <ChatAnswer progress={progress} />
            : null}
    </ChatTurn>
  );
}
