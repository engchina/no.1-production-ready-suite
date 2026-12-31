import { describe, expect, it } from "vitest";

import {
  DEFAULT_FEEDBACK_SORT,
  defaultFeedbackSearch,
  feedbackListParams,
  isFeedbackFiltered,
  parseFeedbackUrl,
} from "../../src/rag-screens/feedback/FeedbackClient.logic";

describe("feedback URL state", () => {
  it("restores filters, page size and selected feedback", () => {
    const state = parseFeedbackUrl(
      new URLSearchParams(
        "period=90&search_answer_profile=bv-1&target=answer&rating=not_helpful&reason=incorrect&q=規程&sort=rating&order=asc&size=100&page=3&feedback=fb-1"
      )
    );

    expect(state).toMatchObject({
      periodDays: 90,
      searchAnswerProfileId: "bv-1",
      targetType: "answer",
      rating: "not_helpful",
      reason: "incorrect",
      q: "規程",
      sort: { key: "rating", direction: "asc" },
      pageSize: 100,
      page: 3,
      feedbackId: "fb-1",
    });
    expect(feedbackListParams(state)).toMatchObject({ offset: 200, sort: "rating", order: "asc" });
  });

  it("falls back to stable defaults for invalid parameters", () => {
    const state = parseFeedbackUrl(new URLSearchParams("period=3&size=12&page=-2"));
    expect(state.periodDays).toBe(30);
    // 表示件数は 3 製品の一覧と同じ既定の 100 件（#1891・#7208）。
    expect(state.pageSize).toBe(100);
    expect(state.page).toBe(1);
  });

  // #7461: 前の形（sort=newest / oldest）・知らない列・向きの無い値は既定（日時の新しい順）に戻し、API へは送らない。
  it.each(["", "sort=oldest", "sort=newest&order=asc", "sort=comment&order=asc", "sort=rating", "sort=rating&order=up", defaultFeedbackSearch()])(
    "並べ替えの使えない値は既定に戻す: %s",
    (search) => {
      const state = parseFeedbackUrl(new URLSearchParams(search));
      expect(state.sort).toEqual(DEFAULT_FEEDBACK_SORT);
      expect(feedbackListParams(state)).not.toHaveProperty("sort");
      expect(feedbackListParams(state)).not.toHaveProperty("order");
    }
  );

  // #1891: 独自の 25 / 50 / 100 をやめ、3 製品の一覧と同じ段にした。
  it("表示件数は共通の段（10 / 25 / 50 / 100）だけを受け付ける", () => {
    expect(parseFeedbackUrl(new URLSearchParams("size=10")).pageSize).toBe(10);
    expect(parseFeedbackUrl(new URLSearchParams("size=25")).pageSize).toBe(25);
    expect(parseFeedbackUrl(new URLSearchParams("size=20")).pageSize).toBe(100);
    expect(parseFeedbackUrl(new URLSearchParams(defaultFeedbackSearch())).pageSize).toBe(100);
  });
});

describe("feedback list count", () => {
  it("期間・条件・検索語のどれかがあれば絞り込み中（「N 件（全 M 件）」）", () => {
    expect(isFeedbackFiltered(parseFeedbackUrl(new URLSearchParams("period=all")))).toBe(false);
    expect(isFeedbackFiltered(parseFeedbackUrl(new URLSearchParams("period=all&sort=rating&order=asc&size=50")))).toBe(false);
    expect(isFeedbackFiltered(parseFeedbackUrl(new URLSearchParams(defaultFeedbackSearch())))).toBe(true);
    expect(isFeedbackFiltered(parseFeedbackUrl(new URLSearchParams("period=all&rating=helpful")))).toBe(true);
    expect(isFeedbackFiltered(parseFeedbackUrl(new URLSearchParams("period=all&q=規程")))).toBe(true);
  });
});
