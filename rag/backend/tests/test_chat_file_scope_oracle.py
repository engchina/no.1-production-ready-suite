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

        async def saved_exclusions() -> dict[str, dict[str, str] | None]:
            return {m.id: m.excluded_documents for m in await client.list_messages(conversation.id)}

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
        # 外した資料は質問ごとに持つ（#7236）。すべて戻した質問は空で、値の無い質問と区別する。
        await client.set_message_excluded_documents(conversation.id, plain, excluded)
        assert await saved_exclusions() == {plain: excluded, resent: None}
        await client.set_message_excluded_documents(conversation.id, plain, {})
        assert await saved_exclusions() == {plain: {}, resent: None}
        # 見られない会話（ほかの利用者）は書き換えない。
        reset_audit_request_context(token)
        other = sha256(uuid4().bytes).hexdigest()
        token = set_audit_request_context(
            AuditRequestContext(request_id="file-scope-integration", user_id_hash=other)
        )
        await client.set_message_excluded_documents(conversation.id, plain, excluded)
        await client.set_active_message(conversation.id, resent)
        reset_audit_request_context(token)
        token = set_audit_request_context(
            AuditRequestContext(request_id="file-scope-integration", user_id_hash=owner)
        )
        assert await saved_exclusions() == {plain: {}, resent: None}
    finally:
        await client.delete_conversation(conversation.id)
        reset_audit_request_context(token)


@pytest.mark.usefixtures("oracle_db")
async def test_branch_parent_and_active_question_round_trip_in_oracle() -> None:
    """質問の親と、最後に使った分岐の末端を実 DB で保存・読み出しする（D-7236）。"""
    client = OracleClient()
    profile = await client.ensure_default_search_answer_profile()
    owner = sha256(uuid4().bytes).hexdigest()
    token = set_audit_request_context(
        AuditRequestContext(request_id="chat-branch-integration", user_id_hash=owner)
    )
    conversation = await client.create_conversation(search_answer_profile_id=profile.id)

    async def active() -> str | None:
        saved = await client.get_conversation(conversation.id)
        assert saved is not None
        return saved.active_message_id

    async def add(role: str, parent: str | None = None, reply_to: str | None = None) -> str:
        message = await client.append_message(
            StoredMessage(
                id=uuid4().hex,
                conversation_id=conversation.id,
                role=role,
                content="合成の本文",
                created_at=datetime.now(UTC),
                parent_message_id=parent,
                reply_to_message_id=reply_to,
            )
        )
        return message.id

    try:
        assert await active() is None
        first = await add("USER", parent="root")
        await add("ASSISTANT", reply_to=first)
        # 回答の保存は、選んでいる分岐を変えない。
        assert await active() == first
        retried = await add("USER", parent="root")
        assert await active() == retried
        await client.set_active_message(conversation.id, first)
        assert await active() == first
        parents = {m.id: m.parent_message_id for m in await client.list_messages(conversation.id)}
        assert parents[first] == parents[retried] == "root"
    finally:
        await client.delete_conversation(conversation.id)
        reset_audit_request_context(token)
