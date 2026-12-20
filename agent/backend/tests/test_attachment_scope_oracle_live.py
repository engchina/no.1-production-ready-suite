"""同じ会話 ID を持つ製品間での所有者と有効期間、削除範囲を検証する。"""

from __future__ import annotations

import asyncio
import os
from datetime import timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest
import test_attachment_race_oracle_live as race
from pr_system_settings.chat_attachments import ChatAttachmentError, ChatAttachmentService
from pr_system_settings.chat_attachments.models import ChatAttachmentProduct

docs = race.docs
Uploads = race.Uploads
Viewer = race.Viewer
pytestmark = pytest.mark.skipif(
    os.getenv("AGENT_RUN_ORACLE_INTEGRATION") != "1", reason="隔離した Oracle でのみ実行する"
)


def _service(d: Uploads, product: ChatAttachmentProduct = "rag") -> ChatAttachmentService:
    return ChatAttachmentService(
        d.open().store, product=product, settings=SimpleNamespace, clock=lambda: d.now
    )


def _add(
    d: Uploads, service: ChatAttachmentService, *, actor: Viewer | None = None, send: bool = True
) -> str:
    user = actor or d.owner
    key = asyncio.run(
        service.upload(
            user,
            file_name="shared.txt",
            data=b"synthetic",
            conversation_id=d.chat,
            conversation_owner_user_uuid=d.owner.user_uuid,
        )
    ).attachment_id
    d.ids.append(key)
    if send:
        service.attach_to_conversation(
            user, [key], conversation_id=d.chat, owner_user_uuid=d.owner.user_uuid
        )
    return key


def test_matching_conversation_ids_never_mix_sources(docs: Uploads) -> None:
    expected = {p: _add(docs, _service(docs, p)) for p in PRODUCTS}
    for p in PRODUCTS:
        assert [r.attachment_id for r in _service(docs, p).toolset(docs.chat).records] == [
            expected[p]
        ]


PRODUCTS: tuple[ChatAttachmentProduct, ...] = ("agent", "rag", "nl2sql")


def test_foreign_document_is_not_accepted_even_from_owner(docs: Uploads) -> None:
    key = docs.add(pending=True)
    with pytest.raises(ChatAttachmentError) as exc:
        _service(docs).prepare_attachments(docs.owner, [key], conversation_id=None)
    assert exc.value.status_code == 404
    docs.bind(key, docs.chat)
    assert docs.open().content(key) == b"fixture"


def test_foreign_admin_cannot_delete_original(docs: Uploads) -> None:
    key = docs.add()
    with pytest.raises(ChatAttachmentError) as exc:
        _service(docs).delete(Viewer(is_system_admin=True), key)
    assert exc.value.status_code == 404
    assert docs.service.content(key) == b"fixture"


def test_foreign_parser_cannot_reuse_persisted_sections(docs: Uploads) -> None:
    key = docs.add()
    assert docs.service.ensure_parsed(key).status == "ready"
    result = _service(docs, "nl2sql").ensure_parsed(key)
    assert result.status == "missing" and result.parsed is None


def test_delete_conversation_is_scoped_to_product(docs: Uploads) -> None:
    agent = docs.add()
    other = _add(docs, _service(docs))
    assert docs.service.delete_conversation(docs.chat) == 1
    assert docs.service.content(agent) is None
    assert _service(docs).content(other) == b"synthetic"


def test_unrelated_followup_cannot_extend_other_products_deadline(docs: Uploads) -> None:
    key = docs.add()
    other = _add(docs, _service(docs))
    row = docs.service.store.get(key)
    assert row
    docs.now = row.expires_at - timedelta(seconds=1)
    docs.service.bind_references(
        [], conversation_id=docs.chat, owner_user_uuid=docs.owner.user_uuid
    )
    docs.now = row.expires_at
    assert docs.service.content(key)
    assert _service(docs).content(other) is None


def test_conversation_owner_sees_delegate_provenance(docs: Uploads) -> None:
    admin = Viewer(is_system_admin=True)
    key = _add(docs, docs.service, actor=admin)
    row = docs.open().store.get(key)
    assert (
        row
        and row.owner_user_uuid == docs.owner.user_uuid
        and row.uploaded_by_user_uuid == admin.user_uuid
    )
    assert not docs.open().list_items(docs.owner, conversation_id=docs.chat).items[0].uploaded_by_me
    assert docs.open().list_items(admin, conversation_id=docs.chat).items[0].uploaded_by_me


def test_delegated_pending_file_only_appears_to_uploader(docs: Uploads) -> None:
    admin = Viewer(is_system_admin=True)
    key = _add(docs, docs.service, actor=admin, send=False)
    assert not docs.open().list_items(docs.owner).items
    assert [i.attachment_id for i in docs.open().list_items(admin).items] == [key]
    assert not docs.open().conversation_records(docs.chat)


def test_owner_can_delete_admin_upload_after_send(docs: Uploads) -> None:
    key = _add(docs, docs.service, actor=Viewer(is_system_admin=True))
    docs.open().delete(docs.owner, key)
    assert docs.service.content(key) is None
    assert not docs.service.toolset(docs.chat).records


def test_replayed_reference_cannot_transfer_owner(docs: Uploads) -> None:
    key = docs.add()
    refs = docs.service.prepare_attachments(docs.owner, [key], conversation_id=docs.chat)
    with pytest.raises(ChatAttachmentError):
        docs.open().bind_references(
            refs, conversation_id=docs.chat, owner_user_uuid=Viewer().user_uuid
        )
    row = docs.service.store.get(key)
    assert row and row.owner_user_uuid == docs.owner.user_uuid


def test_delete_other_thread_preserves_parsed_sections(docs: Uploads) -> None:
    key = docs.add()
    parsed = docs.service.ensure_parsed(key)
    assert parsed.parsed
    assert docs.open().delete_conversation(str(uuid4())) == 0
    cached = docs.open().ensure_parsed(key)
    assert cached.reused and cached.parsed == parsed.parsed


def test_repeated_selection_keeps_order_and_hashes(docs: Uploads) -> None:
    first = docs.add(pending=True)
    second = docs.add(pending=True, data=b"other")
    refs = docs.service.attach_to_conversation(
        docs.owner,
        [second, first, second],
        conversation_id=docs.chat,
        owner_user_uuid=docs.owner.user_uuid,
    )
    assert [r.attachment_id for r in refs] == [second, first]
    assert {r.content_sha256 for r in refs} == {
        r.content_sha256 for r in docs.open().conversation_records(docs.chat)
    }
    assert len({r.content_sha256 for r in refs}) == 2


def test_partial_visibility_rejects_group_before_any_binding(docs: Uploads) -> None:
    pending = docs.add(pending=True)
    foreign = _add(docs, _service(docs), send=False)
    with pytest.raises(ChatAttachmentError):
        docs.service.attach_to_conversation(
            docs.owner,
            [pending, foreign],
            conversation_id=docs.chat,
            owner_user_uuid=docs.owner.user_uuid,
        )
    assert docs.open().list_items(docs.owner).items[0].attachment_id == pending
    assert not docs.open().conversation_records(docs.chat)


def test_clock_skew_cannot_shorten_existing_deadline(docs: Uploads) -> None:
    key = docs.add()
    row = docs.open().store.get(key)
    assert row
    docs.now -= timedelta(minutes=1)
    docs.bind(key, docs.chat)
    current = docs.open().store.get(key)
    assert current and current.expires_at == row.expires_at
