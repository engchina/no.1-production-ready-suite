import { apiErrorMessage, Banner, Button, FeedbackControls, toast } from "@production-ready/ui";
import { useMutation } from "@tanstack/react-query";
import { RotateCcw } from "lucide-react";

import {
  agentApi,
  FEEDBACK_REASONS,
  type FeedbackReason,
  type RunFeedback,
  type RunFeedbackPayload,
  type RunState,
} from "./api";
import { t, type I18nKey } from "./messages";

export const FEEDBACK_COMMENT_MAX_CHARS = 1000;

/**
 * 回答への評価（#774）。見た目と操作は共有の `FeedbackControls`（#805。RAG の回答の評価と同じ部品）で、
 * ここは Run の評価の API と文言をつなぐだけ。
 * 「解決した」はすぐ保存、「解決しなかった」は理由（必須）とコメント（任意）をその場で開いて保存する。付け直すと上書きする。
 *
 * - `owner`: 会話をした本人の評価（チャットの回答の下）。
 * - `admin`: 管理者の評価（Agent 管理の権限。フィードバック・Run の詳細。本人の評価とは別に残す）。
 */
export function AnswerFeedback({
  runId,
  current,
  mode = "owner",
  onSaved,
  onReloadLatest,
}: {
  runId: string;
  current: RunFeedback | null;
  mode?: "owner" | "admin";
  /** 保存した Run。管理者の評価は、`current` の取り直しを待つ Promise を返す（続けて付け直すときの版のため）。 */
  onSaved: (run: RunState) => void | Promise<unknown>;
  /**
   * 管理者の評価: `current` の元の一覧・詳細を取り直す（読めなければ reject する）。Run の詳細の API は、
   * 他人の回答を評価できる Agent 管理者でも読めないことがあるので、ここでは呼ばない。
   */
  onReloadLatest?: () => Promise<unknown>;
}) {
  const admin = mode === "admin";
  const prefix = admin ? "admin-review" : "chat-feedback";

  async function save(payload: RunFeedbackPayload, version = "unrated") {
    const updated = admin
      ? await agentApi.putRunAdminReview(runId, version, payload)
      : await agentApi.putRunFeedback(runId, payload);
    await onSaved(updated);
    toast.success(t("chat.feedback.saved"));
  }

  return (
    <FeedbackControls<FeedbackReason>
      data-testid={`${prefix}-${runId}`}
      // チャットの回答の下は、RAG を使った回答の評価（`AnswerFileReview`）と同じく区切り線なし（#5969）。
      // 管理者の評価は、上の内容（保存済みの評価の表示・節の見出し）と線で区切る。
      className={admin ? "border-t border-border pt-block" : undefined}
      commentId={`${prefix}-comment-${runId}`}
      value={current && { ...current, correctedAnswer: current.corrected_answer, version: current.etag }}
      correctedAnswer={!admin}
      reasons={FEEDBACK_REASONS.map((reason) => ({
        value: reason,
        label: t(`feedback.reason.${reason}` as I18nKey),
      }))}
      commentMaxLength={FEEDBACK_COMMENT_MAX_CHARS}
      labels={{
        question: admin ? t("chat.feedback.adminQuestion") : t("chat.feedback.question"),
        helpful: t("chat.feedback.helpful"),
        notHelpful: t("chat.feedback.notHelpful"),
        savedInline: t("chat.feedback.savedInline"),
        reasonLegend: t("chat.feedback.reasonLegend"),
        commentLabel: t("chat.feedback.commentLabel"),
        commentPlaceholder: t("chat.feedback.commentPlaceholder"),
        commentCount: (count, max) => t("chat.feedback.commentCount", { count, max }),
        ...correctedAnswerLabels(),
        save: t("chat.feedback.save"),
        cancel: t("common.cancel"),
        retry: t("common.retry"),
        saveError: t("chat.feedback.saveFailed"),
      }}
      getErrorMessage={(error) => apiErrorMessage(error, t("chat.feedback.saveFailed"))}
      onReloadLatest={onReloadLatest}
      onSubmit={(submission, version) =>
        save(
          submission.rating === "helpful"
            ? { rating: "helpful" }
            : {
                rating: "not_helpful",
                reason: submission.reason ?? undefined,
                comment: submission.comment ?? "",
                corrected_answer: submission.correctedAnswer ?? undefined,
              },
          version
        )
      }
    />
  );
}

/** 「修正した回答」の文言（RAG のフィードバックと同じ。#7352）。 */
export const correctedAnswerLabels = () => ({
  correctedAnswerLabel: t("chat.feedback.correctedAnswerLabel"),
  correctedAnswerPlaceholder: t("chat.feedback.correctedAnswerPlaceholder"),
  correctedAnswerHelp: t("chat.feedback.correctedAnswerHelp"),
});

const PRODUCT_NAMES = { rag: "RAG", nl2sql: "NL2SQL" } as const;

/** 評価が、回答に使った製品へ届かなかったこと（#7352）。同じ評価をもう一度送れる。 */
export function UndeliveredFeedback({ run, onSaved }: { run: RunState; onSaved: (run: RunState) => void }) {
  const feedback = run.feedback;
  const resend = useMutation({
    mutationFn: ({ rating, reason, comment, corrected_answer }: RunFeedback) =>
      agentApi.putRunFeedback(run.id, {
        rating,
        reason: reason ?? undefined,
        comment,
        corrected_answer: corrected_answer ?? undefined,
      }),
    onSuccess: onSaved,
  });
  if (!feedback?.undelivered?.length) return null;
  return (
    <div data-testid={`chat-feedback-undelivered-${run.id}`}>
      <Banner
        severity="warning"
        action={
          <Button size="sm" variant="secondary" icon={RotateCcw} loading={resend.isPending} onClick={() => resend.mutate(feedback)}>
            {t("chat.feedback.redeliver")}
          </Button>
        }
      >
        {resend.error
          ? apiErrorMessage(resend.error, t("chat.feedback.saveFailed"))
          : t("chat.feedback.undelivered", { products: feedback.undelivered.map((item) => PRODUCT_NAMES[item]).join("・") })}
      </Banner>
    </div>
  );
}
