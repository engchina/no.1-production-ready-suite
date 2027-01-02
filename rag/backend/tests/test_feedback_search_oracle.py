"""フィードバックの一覧の検索で、明細・集計・件数が同じ数になることを実 DB で確かめる（#7854）。"""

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


@pytest.mark.usefixtures("oracle_db")
async def test_feedback_search_returns_the_same_count_for_rows_and_summary() -> None:
    client = OracleClient()
    token = set_audit_request_context(
        AuditRequestContext(
            request_id="feedback-search", user_id_hash=sha256(uuid4().bytes).hexdigest()
        )
    )

    async def search(query: str) -> tuple[list[str], int, int]:
        rows, total, groups, _ = await client.list_feedback_dashboard_rows(
            search_answer_profile_id=None,
            target_type="answer",
            rating=None,
            reason=None,
            period_days=None,
            search_query=query,
            sort=None,
            limit=100,
            offset=0,
        )
        questions = sorted(str(row["question_preview"]) for row in rows)
        return questions, total, _feedback_summary(groups).total

    try:
        # どの行にも「T」がある。Oracle Text の点数では、ほかの行が 0 に丸まって数だけに入っていた。
        for number in range(61, 73):
            trace_id = uuid4().hex
            await client.save_feedback(
                {
                    "trace_id": trace_id,
                    "source_surface": "search",
                    "target_type": "answer",
                    "rating": "helpful",
                },
                details={
                    "content_source": "search_snapshot",
                    "question_text": f"合成の質問 T-{number:03}",
                    "answer_text": "手順 ① の\n回答",
                    "citations": [],
                },
            )
        assert await search("T-063") == (["合成の質問 T-063"], 1, 1)
        # 語の途中でも当たり、全角と半角・大文字と小文字・空白の違いは区別しない。
        assert await search("の質問Ｔ－０６") == (
            [f"合成の質問 T-{number:03}" for number in range(61, 70)],
            9,
            9,
        )
        assert (await search("手順1の回答"))[1:] == (12, 12)
        # 記号はただの文字として探す。
        assert await search("T%063") == ([], 0, 0)
    finally:
        reset_audit_request_context(token)
