import { AnswerFileReview, type FileReviewState, type ReviewCitation } from "@production-ready/ui";
import { useQueryClient } from "@tanstack/react-query";
import {
  api,
  ApiError,
  type FeedbackContentSnapshot,
  type FeedbackSourceSurface,
  type RetrievedChunk,
} from "@/lib/api";
import { t } from "@/lib/i18n";
import { DataLoadFailure, DataLoadStaleNotice } from "@/components/DataLoadStates";
import { useCurrentFeedback, useSubmitFeedback } from "@/lib/queries";
import { toast } from "@/lib/toast";
import { FEEDBACK_ANSWER_REASONS, FEEDBACK_REASON_LABEL_KEYS } from "./FeedbackClient.logic";
import { fileScopeBody, shownDocuments, useFileScope } from "./file-scope";

/** 面で一度に選べる資料の数の上限（RAG の設定。#5981）。回答ごとに読まず、画面で 1 回だけ読む。 */
const FILE_SCOPE_LIMITS = ["file-scope-limits"] as const;

interface FeedbackControlsProps {
  traceId: string | null | undefined;
  searchAnswerProfileId: string | null | undefined;
  sourceSurface: FeedbackSourceSurface;
  messageId?: string | null;
  contentSnapshot?: FeedbackContentSnapshot | null;
  readOnly?: boolean;
  /** この回答の質問（資料を選んで送り直すときに、同じ質問を送る。#6053）。 */
  question: string;
  /** この回答で AI に渡した資料（面に出す一覧）。 */
  citations: RetrievedChunk[];
}

export function FeedbackControls({
  traceId,
  searchAnswerProfileId,
  sourceSurface,
  messageId,
  contentSnapshot,
  readOnly,
  question,
  citations,
}: FeedbackControlsProps) {
  const current = useCurrentFeedback(!readOnly && traceId ? traceId : null);
  const mutation = useSubmitFeedback();
  const queryClient = useQueryClient();
  const fileScope = useFileScope();
  if (!traceId) return null;
  if (!readOnly && current.isError && current.data === undefined) {
    return (
      <DataLoadFailure
        error={current.error}
        fallback={t("feedback.controls.loadError")}
        onRetry={() => void current.refetch()}
        retrying={current.isFetching}
        testId="feedback-current-load-failed"
      />
    );
  }
  // 面の状態は画面で組み立てる（#6053）: 一覧はこの回答で AI に渡した資料、外している資料は画面（会話・検索）の
  // もの。検索と回答は面の中で行わず、同じ質問の送り直しとして画面に任せる。
  const reviewState = (excluded: Record<string, string>, selectionLimit: number): FileReviewState => ({
    revision: 0,
    versions: [
      {
        id: traceId,
        answer: "",
        sources: {
          question: { title: question, trace_id: traceId, answer: "", citations: citations as ReviewCitation[] },
        },
        rating: current.data?.find((item) => item.target_type === "answer")?.rating ?? null,
      },
    ],
    kept: {},
    seen: [],
    excluded,
    pending: {},
    selection_limit: selectionLimit,
  });
  const selectionLimit = async () =>
    (
      await queryClient.fetchQuery({
        queryKey: FILE_SCOPE_LIMITS,
        queryFn: api.getFileScopeLimits,
        staleTime: 5 * 60_000,
      })
    ).selection_limit;
  const load = async () => reviewState(fileScope?.excluded ?? {}, await selectionLimit());
  return (
    <>
      {!readOnly && current.isError ? (
        <DataLoadStaleNotice
          error={current.error}
          dataUpdatedAt={current.dataUpdatedAt}
          onRetry={() => void current.refetch()}
          retrying={current.isFetching}
        />
      ) : null}
      <AnswerFileReview
        key={traceId}
        rootId={traceId}
        // 回答の版は持たない（送り直した回答は、会話の末尾の新しい回答になる）。
        onHistory={noHistory}
        renderVersion={noVersion}
        resend
        t={t}
        readOnly={readOnly}
        disabled={current.isError}
        loadingRating={!readOnly && current.isLoading}
        load={load}
        loadOnMount={false}
        initialRating={current.data?.find((item) => item.target_type === "answer")?.rating}
        change={async (action) => {
          if (!fileScope) throw new Error(t("fileReview.error"));
          if (action.action === "restore") {
            return reviewState(await fileScope.restore(action.selected), await selectionLimit());
          }
          // 面は閉じている。同じ質問を、選んだ資料の範囲で送り直す（選ばなかった資料は外す）。
          fileScope.resend(
            question,
            fileScopeBody(
              action.method === "mix" ? "mix" : "only",
              action.selected,
              shownDocuments(citations, fileScope.excluded),
              traceId,
            ),
          );
          return reviewState(fileScope.excluded, await selectionLimit());
        }}
        vote={async (id, rating) => {
          await mutation.mutateAsync({
            trace_id: id,
            search_answer_profile_id: searchAnswerProfileId ?? null,
            source_surface: sourceSurface,
            target_type: "answer",
            rating,
            message_id: id === traceId ? messageId : undefined,
            content_snapshot: id === traceId && sourceSurface === "search" ? contentSnapshot : undefined,
          });
        }}
        details={{
          reasons: FEEDBACK_ANSWER_REASONS.map((reason) => ({
            value: reason,
            label: t(FEEDBACK_REASON_LABEL_KEYS[reason]),
          })),
          correctedAnswer: true,
          labels: {
            reasonLegend: t("feedback.controls.reasonLegend"),
            commentLabel: t("feedback.controls.commentLabel"),
            commentPlaceholder: t("feedback.controls.commentPlaceholder"),
            commentCount: (count) => t("feedback.controls.commentCount", { count }),
            correctedAnswerLabel: t("feedback.controls.correctedAnswerLabel"),
            correctedAnswerPlaceholder: t("feedback.controls.correctedAnswerPlaceholder"),
            correctedAnswerHelp: t("feedback.controls.correctedAnswerHelp"),
            save: t("feedback.controls.save"),
            cancel: t("common.cancel"),
          },
          value: (id) => {
            const saved = current.data?.find((item) => item.target_type === "answer" && item.trace_id === id);
            return saved
              ? {
                  rating: saved.rating,
                  reason: saved.reason ?? null,
                  comment: saved.comment ?? null,
                  correctedAnswer: saved.corrected_answer ?? null,
                }
              : null;
          },
          save: async (id, submission) => {
            try {
              await mutation.mutateAsync({
                trace_id: id,
                search_answer_profile_id: searchAnswerProfileId ?? null,
                source_surface: sourceSurface,
                target_type: "answer",
                rating: "not_helpful",
                reason: submission.reason as (typeof FEEDBACK_ANSWER_REASONS)[number] | null,
                comment: submission.comment,
                corrected_answer: submission.correctedAnswer,
                message_id: id === traceId ? messageId : undefined,
                content_snapshot: id === traceId && sourceSurface === "search" ? contentSnapshot : undefined,
              });
            } catch (error) {
              throw new Error(error instanceof ApiError ? error.message : t("feedback.controls.saveError"), {
                cause: error,
              });
            }
            toast.success(t("feedback.controls.savedToast"));
          },
        }}
      />
    </>
  );
}

const noHistory = () => undefined;
const noVersion = () => null;

export function buildFeedbackContentSnapshot(
  question: string,
  answer: string,
  citations: RetrievedChunk[],
): FeedbackContentSnapshot | null {
  const normalizedQuestion = question.trim();
  if (!normalizedQuestion || !answer.trim()) return null;
  return {
    question: normalizedQuestion,
    answer: answer.trim() || null,
    citations: citations.slice(0, 50).map((chunk) => ({
      document_id: chunk.document_id,
      chunk_id: chunk.chunk_id,
      file_name: chunk.file_name,
      section_title: metadataString(chunk.metadata.section_title),
      page_number: metadataInteger(chunk.metadata.page_number ?? chunk.metadata.page),
      content_preview: chunk.text.slice(0, 2000),
      rerank_score: chunk.rerank_score,
    })),
  };
}

function metadataString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 1000) : null;
}

function metadataInteger(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
}
