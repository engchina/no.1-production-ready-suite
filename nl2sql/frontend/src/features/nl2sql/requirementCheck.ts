// 回答前の確認（#1439 / #1442）の、検査の後の次の扱いの判定。入力が SQL の文かどうかでは分けない（判断は SQL を
// 1 つに決める最低限の情報があるかだけ。#1727）。
//
// node:test(jiti)から直接 import されるため、"@/" alias でなく相対 path を使う。
import type { QuerySession } from "./ontology/types";

/**
 * session の次の扱い。
 *
 * - `applied`: 反映済み（反映の後、次へ進む前に画面を離れた）。そのまま次へ進む。
 * - `ask`: 確認の質問がある・答えられない・最低の基準を満たさない（1 問ずつ聞く・知らせる）。
 * - `summary`: 確認の質問が無い（0 件）・全部に答えた。確認のカード（まとめ・対象の選び直し・その他（自由入力））
 *   で利用者が確かめ、「この内容で SQL を生成して実行」を押してから次へ進む。質問が 0 件でも自動では反映しない
 *   （#1761。以前の `direct` の自動の反映はやめた）。利用者の質問は書き換えない（#1727）。
 * - `ended`: 中止・期限切れ・失敗で終わった。
 */
export type RequirementNextStep = "applied" | "ask" | "summary" | "ended";

export function requirementNextStep(session: QuerySession): RequirementNextStep {
  if (session.status === "cancelled" || session.status === "error") return "ended";
  if (session.requirement_applied_at) return "applied";
  if (session.status === "done") return "ended";
  const state = session.requirement_state;
  if (!state) return "ended";
  if (state.status === "unanswerable" || state.current_item || !state.can_apply) return "ask";
  return "summary";
}
