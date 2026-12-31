import {
  t,
} from "@/lib/i18n";
import {
  type FeedbackRating,
} from "./types";
import {
  feedbackRatingLabel,
} from "@production-ready/system-settings/sql-screens/feedbackLabels";

export {
  feedbackRatingLabel,
  userFeedbackRatingVariant,
  userFeedbackRatingBadgeLabel,
} from "@production-ready/system-settings/sql-screens/feedbackLabels";


export function adminFeedbackReviewBadgeLabel(rating?: FeedbackRating | null) {
  return t("nl2sql.feedback.adminReviewBadge", { rating: feedbackRatingLabel(rating) });
}
