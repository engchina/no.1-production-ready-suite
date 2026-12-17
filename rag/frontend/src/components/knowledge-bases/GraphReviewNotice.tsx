import { Banner } from "@production-ready/ui";
import { ApiError } from "@/lib/api";
import { t } from "@/lib/i18n";

export function isOutdatedReview(error: unknown) {
  return error instanceof ApiError && error.status === 409 && error.errorCode === "graph_review_outdated";
}

export function GraphReviewNotice({ canCancel }: { canCancel: boolean }) {
  return <Banner severity="warning" title={t("knowledgeBases.graph.outdatedTitle")}>
    {t(canCancel ? "knowledgeBases.graph.outdatedBuild" : "knowledgeBases.graph.outdatedContact")}
  </Banner>;
}
