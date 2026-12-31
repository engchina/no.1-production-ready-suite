import { ChevronLeft, ChevronRight, Pencil } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  type ReactNode,
  type RefObject,
} from "react";

import { Button } from "../ui/button";
import type { CombinedBannerItem } from "../ui/banner";
import { MessageText } from "../ui/message-text";
import { NO_CHAT_MODEL_CHOICE, type ChatModelChoice } from "./chat-model-select";
import type { ChatAttachmentApiReference, ChatSentAttachments } from "./use-chat-attachments";

/** 文言（3 製品で同じ）。 */
const LABELS = {
  edit: "編集してやり直す",
  branches: "やり直した質問の切り替え",
  previous: "前の質問を表示",
  next: "次の質問を表示",
  editing: "過去の質問を編集しています",
  editingHelp: "元のやり取りは残ります。",
  cancel: "編集をやめる",
  missingAttachments: (names: string) => `添付（${names}）は期限切れなどで戻せません。`,
};

export interface ChatQuestionActionsProps {
  /** この往復の ID（切り替えた後にフォーカスを戻す先。`focusChatBranchSwitch`）。 */
  turnId: string;
  /** この質問を入力欄に戻して編集する。できない会話（閲覧だけ）・質問では渡さない。 */
  onEdit?: () => void;
  /** 送信中・回答の作成中など、今は編集を始められない。 */
  editDisabled?: boolean;
  /** 前の分岐の往復の ID（無ければ端）。前後のどちらも無ければ切り替えを出さない。 */
  previousId?: string | null;
  /** 次の分岐の往復の ID。 */
  nextId?: string | null;
  /** 渡した ID の往復を通る分岐へ切り替える。 */
  onSwitch: (turnId: string) => void;
  switchDisabled?: boolean;
  /** 切り替えの失敗（`ApiErrorBanner` など）。操作の直下に出す。 */
  error?: ReactNode;
}

/**
 * 質問の吹き出しの下の「編集してやり直す」と、分岐の切り替え（3 製品共通。#7236）。`ChatTurn` の
 * `questionActions` に渡す。分岐の番号は出さない（どの分岐を見ているかは質問の文で分かる）。
 */
export function ChatQuestionActions({
  turnId,
  onEdit,
  editDisabled = false,
  previousId,
  nextId,
  onSwitch,
  switchDisabled = false,
  error,
}: ChatQuestionActionsProps) {
  const branched = Boolean(previousId || nextId);
  if (!onEdit && !branched) return null;
  const switchTo = (id: string | null | undefined, direction: "previous" | "next") => {
    if (!id) return;
    pressedDirection = direction;
    onSwitch(id);
  };
  return (
    <>
      <div className="flex max-w-full flex-wrap items-center justify-end gap-text" data-chat-question-actions="">
        {branched ? (
          <div
            role="group"
            aria-label={LABELS.branches}
            className="flex items-center gap-text"
            data-chat-branch-turn={turnId}
          >
            <Button
              type="button"
              variant="ghost"
              size="sm"
              iconOnly
              icon={ChevronLeft}
              aria-label={LABELS.previous}
              data-chat-branch="previous"
              disabled={switchDisabled || !previousId}
              onClick={() => switchTo(previousId, "previous")}
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              iconOnly
              icon={ChevronRight}
              aria-label={LABELS.next}
              data-chat-branch="next"
              disabled={switchDisabled || !nextId}
              onClick={() => switchTo(nextId, "next")}
            />
          </div>
        ) : null}
        {onEdit ? (
          <Button type="button" variant="ghost" size="sm" icon={Pencil} disabled={editDisabled} onClick={onEdit}>
            {LABELS.edit}
          </Button>
        ) : null}
      </div>
      {error}
    </>
  );
}

/** 最後に押した切り替えの向き。同じ向きに続けて進めるよう、切り替えた先でも同じボタンへ戻す。 */
let pressedDirection: "previous" | "next" = "previous";

/**
 * 切り替えた後、切り替えた先の質問の同じボタン（端なら反対）へフォーカスを戻す（切り替える前の往復は消える）。
 * 切り替えの完了が画面に出るまで両方のボタンが無効なので、押せるようになるまで待つ。
 */
export function focusChatBranchSwitch(turnId: string, frames = 30) {
  requestAnimationFrame(() => {
    const switcher = document.querySelector(`[data-chat-branch-turn="${CSS.escape(turnId)}"]`);
    const target =
      switcher?.querySelector<HTMLButtonElement>(`[data-chat-branch="${pressedDirection}"]:not(:disabled)`) ??
      switcher?.querySelector<HTMLButtonElement>("button:not(:disabled)");
    if (target) target.focus();
    else if (frames > 1) focusChatBranchSwitch(turnId, frames - 1);
  });
}

/** 送り直しの対象（編集した質問と、新しい質問を付ける 1 つ前の往復）。 */
export interface ChatRetryPoint {
  turnId: string;
  /** 会話の最初の質問は null。 */
  parentId: string | null;
}

/** 編集している過去の質問。各製品の作業状態（下書きと同じ所）に置く（離れて戻っても、続きの質問として送らない）。 */
export interface ChatQuestionEdit extends ChatRetryPoint {
  conversationId: string;
  /** 元の質問の添付（入力欄で外したものは除く）。 */
  attachments: ChatAttachmentApiReference[];
  /** 編集を始める前に入力欄にあったもの（やめる・送ると戻す）。 */
  previousDraft: string;
  previousAttachments: string[];
  previousModel: ChatModelChoice;
  /** 戻せなかったもの（翻訳済み。添付は `ChatSentAttachments` が決める）。 */
  notes: string[];
  /** 編集を始める前の、製品だけの入力の設定（やめると `onCancel` で戻す）。 */
  previousExtras?: unknown;
}

export function isChatQuestionEdit(value: unknown): value is ChatQuestionEdit | null {
  if (value === null) return true;
  if (typeof value !== "object") return false;
  const edit = value as Partial<ChatQuestionEdit>;
  return (
    typeof edit.conversationId === "string" &&
    typeof edit.turnId === "string" &&
    (edit.parentId === null || typeof edit.parentId === "string") &&
    Array.isArray(edit.attachments) &&
    Array.isArray(edit.previousAttachments) &&
    Array.isArray(edit.notes) &&
    typeof edit.previousDraft === "string" &&
    typeof edit.previousModel === "object"
  );
}

export interface ChatQuestionRetryOptions {
  /** 作業状態の編集（`isChatQuestionEdit` で確かめて読む）。 */
  edit: ChatQuestionEdit | null;
  setEdit: (edit: ChatQuestionEdit | null) => void;
  /** 開いている会話（新しい会話は null）。編集した会話から変わると、編集を終える。 */
  conversationId: string | null;
  draft: string;
  /** `left` は、もう開いていない会話の編集を終えるときの編集（下書きを会話ごとに持つ製品は、その会話の下書きに戻す）。 */
  setDraft: (draft: string, left?: ChatQuestionEdit) => void;
  modelChoice: ChatModelChoice;
  setModelChoice: (choice: ChatModelChoice) => void;
  /** 入力欄の添付（`useChatComposerAttachments` の `sent`）。 */
  attachments: ChatSentAttachments;
  composerRef: RefObject<HTMLTextAreaElement | null>;
  /** 編集をやめた（製品だけの入力の設定を戻す）。 */
  onCancel?: (edit: ChatQuestionEdit) => void;
}

/** `useChatQuestionRetry` で編集を始める質問。 */
export interface ChatRetryQuestion extends ChatRetryPoint {
  question: string;
  attachments?: ChatAttachmentApiReference[];
  /** 元の質問で選んだ回答のモデル（選ばなかった質問は空）。 */
  modelId?: string | null;
  notes?: string[];
  previousExtras?: unknown;
}

/**
 * 過去の質問の編集（3 製品共通。#7236）。質問・添付・回答のモデルを入力欄に戻し、送るときに新しい質問を付ける
 * 往復（`edit.parentId`）を渡す。会話を移ると、どの入口からでも編集を終えて編集の前の入力欄に戻す。
 */
export function useChatQuestionRetry({
  edit: stored,
  setEdit,
  conversationId,
  draft,
  setDraft,
  modelChoice,
  setModelChoice,
  attachments,
  composerRef,
  onCancel,
}: ChatQuestionRetryOptions) {
  const edit = stored && stored.conversationId === conversationId ? stored : null;
  const { edit: showAttachments } = attachments;
  // 編集を始めた・終えたときに入力欄の添付を入れ替える（開き直したときも、編集の途中の添付に戻す）。
  useEffect(() => {
    showAttachments(
      edit && {
        references: edit.attachments,
        held: edit.previousAttachments,
        onRemove: (id) =>
          setEdit({ ...edit, attachments: edit.attachments.filter((item) => item.attachment_id !== id) }),
      }
    );
  }, [showAttachments, edit]);

  const focus = useCallback(() => requestAnimationFrame(() => composerRef.current?.focus()), [composerRef]);

  function start(target: ChatRetryQuestion) {
    const { turnId: id, parentId, question, attachments: sent = [], modelId, notes = [], previousExtras } = target;
    if (!conversationId) return;
    setEdit({
      conversationId,
      turnId: id,
      parentId,
      attachments: sent,
      // 編集の途中で別の質問を編集し始めても、書きかけだった次の質問を残す。
      previousDraft: edit ? edit.previousDraft : draft,
      previousAttachments: edit ? edit.previousAttachments : attachments.unsent(),
      previousModel: edit ? edit.previousModel : modelChoice,
      notes,
      previousExtras: edit ? edit.previousExtras : previousExtras,
    });
    setDraft(question);
    setModelChoice({ conversationId, modelId: modelId ?? "", carried: false });
    focus();
  }

  /** 同じ会話のまま編集を終え、編集の前の入力欄に戻す。 */
  function close() {
    if (!edit) return;
    setEdit(null);
    setDraft(edit.previousDraft);
    setModelChoice(edit.previousModel);
    onCancel?.(edit);
  }

  /** 編集をやめる。 */
  function cancel() {
    close();
    focus();
  }

  /** 送った。入力欄には、編集の前に書いていた質問を戻す。 */
  function sent() {
    if (!edit) return;
    setEdit(null);
    setDraft(edit.previousDraft);
  }

  /** 受け付けられなかったやり直し（安全チェック・確認の中止）を、編集に戻す。書き始めた次の質問は残す。会話を移った後は、空の入力欄に質問だけを戻す。 */
  function resume(previous: ChatQuestionEdit, question: string) {
    if (previous.conversationId !== conversationId) {
      if (!draft.trim()) setDraft(question);
      return;
    }
    setEdit({ ...previous, previousDraft: draft, previousAttachments: attachments.unsent() });
    setDraft(question);
  }

  /** 同じ会話の別の分岐に移る（会話を移るときは下の effect が呼ぶ）。編集していた質問を、移った先に残さない。 */
  function leave() {
    if (!stored) return;
    setEdit(null);
    setDraft(stored.previousDraft, edit ? undefined : stored);
    setModelChoice(NO_CHAT_MODEL_CHOICE);
    onCancel?.(stored);
  }

  // 履歴・リンク・プロファイルの切り替えなど、入口に関わらず会話が変わった描画で終える。画面に出る前に戻すので、
  // 移った先で書いた質問を後から上書きしない。
  const left = stored !== null && !edit;
  useLayoutEffect(() => {
    if (left) leave();
  }, [left]);

  const missing = edit ? attachments.missing(edit.attachments) : [];
  const notes = [...(missing.length ? [LABELS.missingAttachments(missing.join("、"))] : []), ...(edit?.notes ?? [])];
  /** 入力欄の上の案内（`CombinedBanner` の項目）。 */
  const notice: CombinedBannerItem | null = edit
    ? {
        id: "question-edit",
        severity: notes.length ? "warning" : "info",
        title: LABELS.editing,
        testId: "chat-question-edit",
        children: (
          <>
            {[LABELS.editingHelp, ...notes].map((note) => (
              <p key={note}>
                <MessageText text={note} />
              </p>
            ))}
          </>
        ),
        action: (
          <Button type="button" variant="secondary" size="sm" onClick={cancel}>
            {LABELS.cancel}
          </Button>
        ),
      }
    : null;

  return { edit, start, sent, resume, close, leave, notice };
}

/** 編集して送っている間・送れなかったときに、編集した質問とその後の往復を外した会話を返す。 */
export function turnsBeforeRetry<T>(turns: readonly T[], turnId: string | null | undefined, idOf: (turn: T) => string): T[] {
  const index = turnId ? turns.findIndex((turn) => idOf(turn) === turnId) : -1;
  return index < 0 ? [...turns] : turns.slice(0, index);
}
