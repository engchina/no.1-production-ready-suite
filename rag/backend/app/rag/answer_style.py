"""利用者に合わせた回答の書き方（#7304。D-7354）。使うのは MCP の ``rag_chat`` だけ。

本人が書いた文を、最後の回答の生成にだけ渡す（``use_answer_style`` のとき）。
"""

from __future__ import annotations

from fastapi.concurrency import run_in_threadpool

from app.rag.request_context import current_audit_request_context
from app.security.service import get_security_service


async def current_answer_style() -> str:
    """いま質問している利用者の回答の書き方。使わない・読めないときは空。"""
    user_uuid = current_audit_request_context().user_uuid or ""
    if not user_uuid:
        return ""
    return await run_in_threadpool(lambda: get_security_service().answer_style.current(user_uuid))
