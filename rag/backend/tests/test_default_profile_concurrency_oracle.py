"""空の DB を同時に開いても、既定を 1 つずつ作ることを実 Oracle で確かめる（#7204）。"""

import asyncio
import threading
from contextlib import closing
from hashlib import sha256
from uuid import uuid4

import pytest

from app.clients import oracle
from app.rag.request_context import (
    AuditRequestContext,
    reset_audit_request_context,
    set_audit_request_context,
)
from app.schemas.knowledge_base import DEFAULT_KNOWLEDGE_BASE_NAME
from tests._oracle_test_db import _connect


@pytest.mark.usefixtures("oracle_db")
@pytest.mark.parametrize(
    ("select_name", "knowledge_base_exists"),
    [
        ("_select_knowledge_base_by_name", False),
        ("_select_search_answer_profile_by_name", True),
    ],
)
async def test_concurrent_first_reads_create_one_default_profile(
    monkeypatch: pytest.MonkeyPatch, select_name: str, knowledge_base_exists: bool
) -> None:
    client = oracle.OracleClient()
    # DEFAULT は tenant ごとに 1 つなので、新しい tenant で「まだ無い」状態を作る。
    tenant = sha256(uuid4().bytes).hexdigest()
    token = set_audit_request_context(
        AuditRequestContext(request_id="default-profile-concurrency", tenant_id_hash=tenant)
    )
    try:
        if knowledge_base_exists:
            await client.create_knowledge_base(
                name=DEFAULT_KNOWLEDGE_BASE_NAME, description="合成の説明"
            )
        # 2 本とも「無い」と判定してから作らせる（読み直しは行が見つかるので待たない）。
        select = getattr(oracle, select_name)
        both_missing = threading.Barrier(2)

        def select_then_wait(*args: object) -> object:
            found = select(*args)
            if found is None:
                both_missing.wait(timeout=30)
            return found

        monkeypatch.setattr(oracle, select_name, select_then_wait)
        first, second = await asyncio.gather(
            client.ensure_default_search_answer_profile(),
            client.ensure_default_search_answer_profile(),
        )
        assert first.id == second.id
        assert await client.count_search_answer_profiles() == 1
        assert await client.count_knowledge_bases() == 1
    finally:
        reset_audit_request_context(token)
        with closing(_connect()) as connection:
            connection.cursor().execute(
                "DELETE FROM rag_search_answer_profiles WHERE tenant_id_hash = :tenant",
                {"tenant": tenant},
            )
            connection.commit()
