"""チャットの回答への評価を、回答に使った RAG / NL2SQL の回答へ送る（#7352）。

会話は Agent にあるので、評価は Agent に保存したうえで、Run が使った RAG の回答（`trace_id`）と
NL2SQL の実行履歴（`history_id`）のすべてへ、評価した利用者として送る。呼び先の内部のツールが、
画面の評価と同じ判定（本人の回答だけ・安全チェック）で保存する。利用者の操作の印
（claim `purpose`）が無い呼び出しは受け取らないので、Run の中のモデルは評価を付けられない。
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Literal

from app.features.agent.data_scope import NL2SQL_CONNECTION_ID, RAG_CONNECTION_ID
from app.features.agent.rag_figures import RunFigureUrlError, service_client
from app.features.agent.run_facts import RUN_SOURCE_EVALUATION, RUN_SOURCE_REPLAY, run_source
from app.features.agent.support_task import (
    NL2SQL_GET_JOB,
    NL2SQL_QUERY,
    RAG_ANSWER_TOOLS,
    is_approved_faq_candidates,
)
from app.features.agent.tools import ExternalToolError, mcp_base_tool_name, mcp_function_name

if TYPE_CHECKING:
    from app.features.agent.runtime import RunFeedback, RunState

logger = logging.getLogger(__name__)

# 画面の操作で付けた評価の印（サービストークンの claim `purpose`。RAG・NL2SQL と同じ値）。
ANSWER_FEEDBACK_PURPOSE = "answer_feedback"
FEEDBACK_TOOLS = {
    RAG_CONNECTION_ID: "rag_submit_answer_feedback",
    NL2SQL_CONNECTION_ID: "nl2sql_submit_answer_feedback",
}
# 画面は評価の応答を待つので、回答の生成の長い時間切れを使わない。
_TIMEOUT_SECONDS = 15.0
_ANSWER_TOOLS = {
    **{mcp_function_name(RAG_CONNECTION_ID, tool): RAG_CONNECTION_ID for tool in RAG_ANSWER_TOOLS},
    **{
        mcp_function_name(NL2SQL_CONNECTION_ID, tool): NL2SQL_CONNECTION_ID
        for tool in (NL2SQL_QUERY, NL2SQL_GET_JOB)
    },
}
AgentAnswer = Literal["as_is", "rewritten", "combined"]


@dataclass(frozen=True)
class AnswerSource:
    """回答に使った製品の回答 1 つ（`id` は RAG の trace_id か NL2SQL の history_id）。"""

    connection_id: str
    id: str
    answer: str | None = None


def answer_sources(run: RunState) -> list[AnswerSource]:
    """Run の回答に使った RAG の回答と NL2SQL の結果（重複なし、呼んだ順）。

    回答していない呼び出し（登録済みQ&Aの候補・条件の確認・失敗）は評価の対象にしない。
    """
    found: dict[tuple[str, str], AnswerSource] = {}
    for step in run.steps:
        call, result = step.tool_call, step.tool_result
        if call is None or result is None or not result.success:
            continue
        connection_id = _ANSWER_TOOLS.get(call.name)
        output = result.output
        if connection_id is None or not isinstance(output, dict):
            continue
        if mcp_base_tool_name(call.name) in RAG_ANSWER_TOOLS:
            answer = output.get("answer")
            if (
                is_approved_faq_candidates(output)
                or output.get("outcome") == "needs_clarification"
                or not isinstance(answer, str)
                or not answer.strip()
            ):
                continue
            source = AnswerSource(connection_id, str(output.get("trace_id") or ""), answer)
        else:
            source = AnswerSource(connection_id, str(output.get("history_id") or ""))
        if source.id:
            found.setdefault((source.connection_id, source.id), source)
    return list(found.values())


def agent_answer_kind(
    source: AnswerSource, sources: list[AnswerSource], answer: str | None
) -> AgentAnswer:
    """Agent の回答での `source` の使い方（そのまま返した・書き直した・複数を合わせた）。"""
    if source.answer is not None and source.answer.strip() == (answer or "").strip():
        return "as_is"
    return "combined" if len(sources) > 1 else "rewritten"


def _arguments(source: AnswerSource, feedback: RunFeedback, kind: AgentAnswer) -> dict[str, Any]:
    helpful = feedback.rating == "helpful"
    if source.connection_id == NL2SQL_CONNECTION_ID:
        return {
            "history_id": source.id,
            "rating": "good" if helpful else "bad",
            "comment": feedback.comment,
            "agent_answer": kind,
        }
    # 「ツールの使い方が違う」は Agent だけの理由（RAG の回答の理由ではない）。
    reason = feedback.reason if feedback.reason != "wrong_action" else None
    return {
        "trace_id": source.id,
        "rating": feedback.rating.value,
        **({"reason": reason.value} if reason is not None else {}),
        **({"comment": feedback.comment} if feedback.comment else {}),
        **({"corrected_answer": feedback.corrected_answer} if feedback.corrected_answer else {}),
        "agent_answer": kind,
    }


def deliver_run_feedback(run: RunState, feedback: RunFeedback, *, rater: str) -> list[str]:
    """評価を送り、届かなかった製品（接続の ID。送り直せるものだけ）を返す（同期。thread で呼ぶ）。

    品質評価・再実行の Run は送らない（利用者の質問への評価ではない）。
    """
    from app.features.agent.runtime import run_answer_text

    if run_source(run.metadata) in {RUN_SOURCE_EVALUATION, RUN_SOURCE_REPLAY}:
        return []
    sources = answer_sources(run)
    answer = run_answer_text(run)
    undelivered: list[str] = []
    for source in sources:
        if source.connection_id in undelivered:
            continue  # 同じ製品に続けて失敗を待たない。
        try:
            client, trace_id = service_client(
                run,
                rater,
                ANSWER_FEEDBACK_PURPOSE,
                connection_id=source.connection_id,
                timeout_seconds=_TIMEOUT_SECONDS,
            )
            client.call_tool(
                FEEDBACK_TOOLS[source.connection_id],
                _arguments(source, feedback, agent_answer_kind(source, sources, answer)),
                idempotent=True,
                trace_id=trace_id,
            )
        except (RunFigureUrlError, ExternalToolError) as exc:
            details = getattr(exc, "details", {})
            if details.get("status") == 404:
                # 呼び先に回答の記録が無い（止めた・保持期間で消えた）。送り直しても届かない。
                continue
            logger.warning(
                "agent_answer_feedback_undelivered",
                extra={
                    "run_id": run.id,
                    "connection_id": source.connection_id,
                    "error_code": details.get("error_code") or getattr(exc, "code", None),
                },
            )
            undelivered.append(source.connection_id)
    return undelivered
