import { t } from "@/lib/i18n";

import type { FeedbackRating } from "./types";

export function feedbackRatingLabel(rating?: FeedbackRating | null) {
  if (rating === "good") return t("nl2sql.feedback.good");
  if (rating === "bad") return t("nl2sql.feedback.bad");
  return t("nl2sql.feedback.unrated");
}

/** 利用者評価のバッジの種類。評価の有無ではなく中身で決める（「違う」を成功の色と印で出さない。#7467）。 */
export function userFeedbackRatingVariant(rating?: FeedbackRating | null) {
  if (rating === "good") return "success";
  return rating === "bad" ? "warning" : "neutral";
}

export function userFeedbackRatingBadgeLabel(rating?: FeedbackRating | null) {
  return t("nl2sql.feedback.userRatingBadge", { rating: feedbackRatingLabel(rating) });
}

export function adminFeedbackReviewBadgeLabel(rating?: FeedbackRating | null) {
  return t("nl2sql.feedback.adminReviewBadge", { rating: feedbackRatingLabel(rating) });
}
