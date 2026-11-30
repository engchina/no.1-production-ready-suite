"""会話で外している資料と、送り直した質問の検索の範囲の印を実 DB で確かめる（#6053）。"""

from datetime import UTC, datetime
from hashlib import sha256
from uuid import uuid4

import pytest

from app.clients.oracle import OracleClient, StoredMessage
from app.rag.request_context import (
    AuditRequestContext,
    reset_audit_request_context,
    set_audit_request_context,
)


@pytest.mark.usefixtures("oracle_db")
async def test_conversation_exclusions_and_message_scope_round_trip_in_oracle() -> None:
    client = OracleClient()
    profile = await client.ensure_default_search_answer_profile()
    owner = sha256(uuid4().bytes).hexdigest()
    token = set_audit_request_context(
        AuditRequestContext(request_id="file-scope-integration", user_id_hash=owner)
    )
    conversation = await client.create_conversation(search_answer_profile_id=profile.id)
    scope = {"method": "mix", "selected": ["合成 A.md"], "excluded_count": 2}
    try:
        # この機能より前の会話・通常の質問は NULL（外している資料なし・印なし）。
        assert await client.conversation_excluded_documents(conversation.id) == {}
        excluded = {"doc-b": "合成 B.md", "doc-c": "合成 C.md"}
        await client.set_conversation_excluded_documents(conversation.id, excluded)
        assert await client.conversation_excluded_documents(conversation.id) == excluded
        now = datetime.now(UTC)
        plain, resent = uuid4().hex, uuid4().hex
        for message_id, file_scope in ((plain, None), (resent, scope)):
            await client.append_message(
                StoredMessage(
                    id=message_id,
                    conversation_id=conversation.id,
                    role="USER",
                    content="合成の質問",
                    created_at=now,
                    file_scope=file_scope,
                )
            )
        saved = {m.id: m.file_scope for m in await client.list_messages(conversation.id)}
        assert saved == {plain: None, resent: scope}
        # すべて戻すと NULL に戻る。
        await client.set_conversation_excluded_documents(conversation.id, {})
        assert await client.conversation_excluded_documents(conversation.id) == {}
        # 見られない会話（ほかの利用者）は空で、書き換えもしない。
        reset_audit_request_context(token)
        other = sha256(uuid4().bytes).hexdigest()
        token = set_audit_request_context(
            AuditRequestContext(request_id="file-scope-integration", user_id_hash=other)
        )
        await client.set_conversation_excluded_documents(conversation.id, excluded)
        assert await client.conversation_excluded_documents(conversation.id) == {}
        reset_audit_request_context(token)
        token = set_audit_request_context(
            AuditRequestContext(request_id="file-scope-integration", user_id_hash=owner)
        )
        assert await client.conversation_excluded_documents(conversation.id) == {}
    finally:
        await client.delete_conversation(conversation.id)
        reset_audit_request_context(token)
