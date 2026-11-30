"""送り直した質問の回答の結び付けと、質問ごとのフィードバックの集計を実 DB で確かめる（#6058）。"""

from hashlib import sha256
from uuid import uuid4

import pytest

from app.api.routes.feedback import _feedback_summary
from app.clients.oracle import OracleClient
from app.rag.request_context import (
    AuditRequestContext,
    reset_audit_request_context,
    set_audit_request_context,
)
from app.schemas.feedback import FeedbackSummary


@pytest.mark.usefixtures("oracle_db")
@pytest.mark.parametrize("surface", ["chat", "search"])
async def test_resent_answers_link_to_the_first_answer_and_count_once(surface: str) -> None:
    client = OracleClient()
    owner = sha256(uuid4().bytes).hexdigest()
    first, second, third = uuid4().hex, uuid4().hex, uuid4().hex
    token = set_audit_request_context(
        AuditRequestContext(request_id="resend-integration", user_id_hash=owner)
    )
    record: dict[str, object] = {
        "trace_id": first,
        "surface": surface,
        "answer_engine": "grounded",
        "question": "合成の質問",
        "answer": "最初の回答",
    }
    vote = {"trace_id": first, "source_surface": surface, "target_type": "answer"}
    details = {
        "content_source": "search_snapshot",
        "question_text": "合成の質問",
        "answer_text": "最初の回答",
        "citations": [],
    }

    async def summary() -> FeedbackSummary:
        _, _, groups, _ = await client.list_feedback_dashboard_rows(
            search_answer_profile_id=None,
            target_type="answer",
            rating=None,
            reason=None,
            period_days=None,
            search_query=None,
            sort_order="newest",
            limit=20,
            offset=0,
        )
        return _feedback_summary(groups)

    async def link(trace_id: str) -> tuple[object, object]:
        row = await client._fetch_one(
            "SELECT review_root_id, review_version FROM rag_answer_records WHERE trace_id = :id",
            {"id": trace_id},
        )
        assert row is not None
        return row["review_root_id"], row["review_version"]

    try:
        await client.save_answer_record(record)
        await client.save_feedback({**vote, "rating": "not_helpful"}, details=details)
        result = await summary()
        assert (result.question_total, result.unretried_unresolved) == (1, 1)
        assert result.regenerated_questions == 0
        # 送り直しの回答は、元の質問の回答へ結び付く。送り直しをもう一度送り直しても、最初の回答へ。
        await client.save_answer_record(
            {**record, "trace_id": second, "answer": "送り直しの回答", "resend_of_trace_id": first}
        )
        await client.save_answer_record(
            {**record, "trace_id": third, "answer": "2 回目の回答", "resend_of_trace_id": second}
        )
        assert await link(first) == (None, None)
        assert await link(second) == (first, 2)
        assert await link(third) == (first, 3)
        # 評価が元の回答だけでも、送り直した質問として数える。質問は 1 つのまま。
        result = await summary()
        assert (result.question_total, result.regenerated_questions) == (1, 1)
        assert (result.unretried_unresolved, result.resolved_after_retry) == (0, 0)
        # 送り直した回答で解決した。質問の評価は、最新の版の評価になる。
        await client.save_feedback(
            {**vote, "trace_id": third, "rating": "helpful"}, details=details
        )
        result = await summary()
        assert (result.total, result.question_total) == (2, 1)
        assert (result.resolved_questions, result.resolved_after_retry) == (1, 1)
        # ほかの利用者の回答・無い回答へは結び付けない。
        orphan = uuid4().hex
        await client.save_answer_record(
            {**record, "trace_id": orphan, "resend_of_trace_id": uuid4().hex}
        )
        assert await link(orphan) == (None, None)
        reset_audit_request_context(token)
        other = sha256(uuid4().bytes).hexdigest()
        token = set_audit_request_context(
            AuditRequestContext(request_id="resend-integration", user_id_hash=other)
        )
        foreign = uuid4().hex
        await client.save_answer_record(
            {**record, "trace_id": foreign, "resend_of_trace_id": first}
        )
        assert await link(foreign) == (None, None)
    finally:
        reset_audit_request_context(token)
