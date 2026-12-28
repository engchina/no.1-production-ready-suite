// 回答前の確認（#1442）の次の扱い: 確認の質問が 0 件でも直行しないこと（#1761）、確認の質問・まとめ・終わった確認の見分け。
import assert from "node:assert/strict";
import test from "node:test";

import { requirementNextStep } from "../src/features/nl2sql/requirementCheck.ts";
import type {
  QuerySession,
  RequirementItem,
  RequirementState,
} from "../src/features/nl2sql/ontology/types.ts";

const item: RequirementItem = {
  id: "item-1",
  key: "where_status",
  section: "where",
  label_ja: "受注状態",
  value_ja: "",
  status: "ambiguous",
  answer_kind: "single_select",
  candidates: [],
  source: "question",
  tables: [],
  columns: [],
  relationship_ids: [],
  answered: false,
};

function state(overrides: Partial<RequirementState> = {}): RequirementState {
  return {
    status: "ready",
    current_item: null,
    unresolved_items: [],
    answered_count: 0,
    review_round: 0,
    max_review_rounds: 3,
    review_limit_reached: false,
    select_from_clear: true,
    minimum_missing_ja: [],
    can_apply: true,
    summary_ja: "",
    sql_skeleton: "SELECT …",
    message_ja: "",
    ...overrides,
  };
}

function session(overrides: Partial<QuerySession> = {}): QuerySession {
  return {
    id: "query_session_1",
    profile_id: "sales",
    ontology_revision_id: "rev",
    status: "awaiting_intent_confirmation",
    requirement_state: state(),
    ...overrides,
  };
}

test("確認の質問が 0 件でも直行せず、確認のカードで利用者が確かめてから SQL を作る (#1761)", () => {
  assert.equal(requirementNextStep(session()), "summary");
});

test("確認の質問がある・答えられない・最低の基準を満たさないときは確認事項を聞く", () => {
  assert.equal(
    requirementNextStep(
      session({
        requirement_state: state({
          status: "needs_answer",
          current_item: item,
          unresolved_items: [item],
          can_apply: false,
        }),
      })
    ),
    "ask"
  );
  assert.equal(
    requirementNextStep(session({ requirement_state: state({ status: "unanswerable", can_apply: false }) })),
    "ask"
  );
  assert.equal(
    requirementNextStep(
      session({
        requirement_state: state({
          select_from_clear: false,
          minimum_missing_ja: ["FROM"],
          can_apply: false,
        }),
      })
    ),
    "ask"
  );
});

test("全部に答えたら（再検査の後）まとめを確かめてから SQL を作る", () => {
  assert.equal(
    requirementNextStep(session({ requirement_state: state({ answered_count: 2, review_round: 1 }) })),
    "summary"
  );
  // 上限で残った項目を AI に任せられるときも、まとめを出す。
  assert.equal(
    requirementNextStep(
      session({
        requirement_state: state({
          status: "needs_answer",
          unresolved_items: [item],
          review_limit_reached: true,
          answered_count: 3,
          review_round: 3,
        }),
      })
    ),
    "summary"
  );
});

test("取り消し・期限切れ・反映済みを見分ける", () => {
  assert.equal(requirementNextStep(session({ status: "cancelled" })), "ended");
  assert.equal(requirementNextStep(session({ status: "error" })), "ended");
  assert.equal(requirementNextStep(session({ status: "done" })), "ended");
  assert.equal(
    requirementNextStep(session({ status: "done", requirement_applied_at: "2026-10-12T00:00:00Z" })),
    "applied"
  );
});
