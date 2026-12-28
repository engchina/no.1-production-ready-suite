import { useRef } from "react";
import {
  AnswerFileReview,
  apiErrorMessage,
  fileScopeDocuments,
  toast,
  type FileReviewState,
  type FileScopeDocument,
} from "@production-ready/ui";
import {
  agentApi,
  FEEDBACK_REASONS,
  request,
  type FeedbackReason,
  type RunFileScopeBody,
  type RunState,
} from "./api";
import { t, type I18nKey } from "./messages";
import { correctedAnswerLabels, FEEDBACK_COMMENT_MAX_CHARS } from "./AnswerFeedback";

export function hasRagAnswer(run: RunState) {
  return run.steps.some(
    (step) =>
      step.status === "completed" &&
      step.tool_result?.success &&
      !!step.tool_result.output?.trace_id &&
      ["rag__rag_chat", "rag__rag_search"].includes(step.tool_call?.name ?? ""),
  );
}

/** 資料を選んで質問を送り直すための、会話の側の操作（#6057。RAG のチャットと同じ形）。 */
export interface FileScopeActions {
  /** 会話で外している資料。 */
  excluded: FileScopeDocument[];
  /** 同じ質問を、資料の範囲を付けて送り直す。送れないときは理由を throw する。 */
  resend: (question: string, scope: RunFileScopeBody) => void;
  /** 外した資料を戻し、残りを返す。 */
  restore: (documentIds: string[]) => Promise<FileScopeDocument[]>;
}

/** backend が返す面の状態（外している資料は会話が持つ）。 */
type SheetView = Pick<FileReviewState, "citations" | "selection_limit">;

const byId = (documents: FileScopeDocument[]) =>
  Object.fromEntries(documents.map((item) => [item.document_id, item.file_name]));

/**
 * RAG を使った回答の評価と、資料を選んで同じ質問を送り直す面（#6057）。
 *
 * 一覧は、その実行の RAG の検索で AI に渡した資料（見ている利用者が今見られるもの。backend が返す）。主ボタンを
 * 押すと面が閉じ、同じ質問の新しい実行が会話の末尾に足される（検索と回答は通常の実行と同じ）。
 */
export function RagAnswerReview({
  run,
  readOnly,
  onSaved,
  fileScope,
}: {
  run: RunState;
  readOnly: boolean;
  onSaved: (run: RunState) => void;
  /** 送り直せない会話（閲覧だけの会話など）では null。 */
  fileScope: FileScopeActions | null;
}) {
  const path = "/api/runs/" + encodeURIComponent(run.id) + "/review";
  // 面に出した資料と上限（送り直すときに、選ばなかった資料を外す資料として渡す）。
  const shown = useRef<SheetView>({ citations: [], selection_limit: null });
  const load = async (): Promise<FileReviewState> => {
    shown.current = await request<SheetView>(path);
    return { ...shown.current, excluded: byId(fileScope?.excluded ?? []) };
  };
  return (
    <AnswerFileReview
      rootId={run.id}
      t={t}
      readOnly={readOnly}
      initialRating={run.feedback?.rating}
      load={load}
      original={(documentId) =>
        request<Record<string, string>>(path + "/original?" + new URLSearchParams({ document_id: documentId }))
      }
      change={async (action) => {
        if (!fileScope) throw new Error(t("fileReview.error"));
        const state = (excluded: FileScopeDocument[]): FileReviewState => ({
          ...shown.current,
          excluded: byId(excluded),
        });
        if (action.action === "restore") return state(await fileScope.restore(action.selected));
        // 面は閉じている。同じ質問を、選んだ資料の範囲で送り直す（選ばなかった資料は外す）。
        fileScope.resend(run.goal, {
          method: action.method,
          ...fileScopeDocuments(shown.current.citations, byId(fileScope.excluded), action.selected),
          source_run_id: run.id,
        });
        return state(fileScope.excluded);
      }}
      vote={async (_id, rating) => onSaved(await agentApi.putRunFeedback(run.id, { rating }))}
      details={{
        reasons: FEEDBACK_REASONS.map((reason) => ({
          value: reason,
          label: t(`feedback.reason.${reason}` as I18nKey),
        })),
        commentMaxLength: FEEDBACK_COMMENT_MAX_CHARS,
        labels: {
          reasonLegend: t("chat.fileReview.reasonLegend"),
          commentLabel: t("chat.feedback.commentLabel"),
          commentPlaceholder: t("chat.feedback.commentPlaceholder"),
          commentCount: (count, max) => t("chat.feedback.commentCount", { count, max }),
          ...correctedAnswerLabels(),
          save: t("chat.feedback.save"),
          cancel: t("common.cancel"),
        },
        correctedAnswer: true,
        value: () => run.feedback && { ...run.feedback, correctedAnswer: run.feedback.corrected_answer },
        save: async (_id, submission) => {
          try {
            onSaved(
              await agentApi.putRunFeedback(run.id, {
                rating: "not_helpful",
                reason: (submission.reason as FeedbackReason | null) ?? undefined,
                comment: submission.comment ?? "",
                corrected_answer: submission.correctedAnswer ?? undefined,
              }),
            );
          } catch (error) {
            throw new Error(apiErrorMessage(error, t("chat.feedback.saveFailed")), { cause: error });
          }
          toast.success(t("chat.feedback.saved"));
        },
      }}
    />
  );
}
