"""会話への添付を別の接続から変更した後の可視性と解析結果を検査する。"""

from __future__ import annotations

import asyncio
import os
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from threading import Event
from types import SimpleNamespace
from uuid import uuid4

import pytest
from pr_system_settings.chat_attachments import ChatAttachmentError, ChatAttachmentService
from pr_system_settings.chat_attachments.models import (
    AttachmentReadResult,
    ChatAttachmentRecord,
    ParsedAttachment,
)
from pr_system_settings.chat_attachments.service import PARSE_LEASE_SECONDS
from pr_system_settings.chat_attachments.store import OracleChatAttachmentStore

from app.oracle_connection import connect_platform_oracle

pytestmark = pytest.mark.skipif(
    os.environ.get("AGENT_RUN_ORACLE_INTEGRATION") != "1",
    reason="隔離した Oracle でのみ実行する",
)


@dataclass(frozen=True)
class Viewer:
    user_uuid: str = field(default_factory=lambda: str(uuid4()))
    is_system_admin: bool = False


class Uploads:
    def __init__(self) -> None:
        self.now = datetime.now(UTC)
        self.owner = Viewer()
        self.chat = str(uuid4())
        self.ids: list[str] = []
        self.service = self.open()

    def open(self) -> ChatAttachmentService:
        return ChatAttachmentService(
            OracleChatAttachmentStore(connect_platform_oracle),
            product="agent",
            settings=SimpleNamespace,
            clock=lambda: self.now,
            parse_wait_seconds=0,
        )

    def add(self, *, pending: bool = False, data: bytes = b"fixture") -> str:
        key = asyncio.run(
            self.service.upload(self.owner, file_name="sample.txt", data=data)
        ).attachment_id
        self.ids.append(key)
        if not pending:
            self.bind(key, self.chat)
        return key

    def bind(self, key: str, chat: str) -> None:
        self.open().attach_to_conversation(
            self.owner, [key], conversation_id=chat, owner_user_uuid=self.owner.user_uuid
        )

    @contextmanager
    def reading(self, key: str) -> Iterator[list[AttachmentReadResult]]:
        # 解析権を取得した後、結果を保存する前に別の接続から操作する。
        started, finish = Event(), Event()
        worker = self.open()
        old = worker._extract

        def pause(record: ChatAttachmentRecord, content: bytes) -> ParsedAttachment:
            started.set()
            if not finish.wait(30):
                raise TimeoutError
            return old(record, b"late")

        result: list[AttachmentReadResult] = []
        with pytest.MonkeyPatch.context() as patch, ThreadPoolExecutor(1) as pool:
            patch.setattr(worker, "_extract", pause)
            f = pool.submit(worker.ensure_parsed, key)
            try:
                assert started.wait(20)
                yield result
            finally:
                finish.set()
                result.append(f.result(timeout=30))


@pytest.fixture
def docs() -> Iterator[Uploads]:
    d = Uploads()
    try:
        yield d
    finally:
        for key in d.ids:
            d.service.store.delete(key)


def test_deleted_upload_cannot_be_restored_by_reader(docs: Uploads) -> None:
    key = docs.add()
    keep = docs.add()
    with docs.reading(key) as result:
        docs.open().delete(docs.owner, key)
    assert result[0].status == "missing"
    assert docs.service.store.content(key) is None
    assert [r.attachment_id for r in docs.service.conversation_records(docs.chat)] == [keep]


def test_conversation_delete_removes_inflight_and_ready_only(docs: Uploads) -> None:
    key, ready, pending = docs.add(), docs.add(), docs.add(pending=True)
    assert docs.service.ensure_parsed(ready).status == "ready"
    with docs.reading(key) as result:
        assert docs.open().delete_conversation(docs.chat) == 2
    assert result[0].parsed is None
    assert docs.open().toolset(docs.chat).records == []
    assert docs.service.store.content(pending) == b"fixture"
    assert docs.service.store.parsed(ready) is None


def test_expiry_at_completion_hides_unpurged_content(docs: Uploads) -> None:
    key = docs.add()
    record = docs.service.store.get(key)
    assert record
    with docs.reading(key) as result:
        docs.now = record.expires_at
    assert result[0].status == "missing"
    assert docs.open().conversation_records(docs.chat) == []
    row = docs.service.store.get(key)
    assert row and row.outline.parse_status != "ready"


def test_takeover_rejects_old_result_even_after_restart(docs: Uploads) -> None:
    key = docs.add()
    with docs.reading(key) as result:
        docs.now += timedelta(seconds=PARSE_LEASE_SECONDS + 1)
        current = docs.open().ensure_parsed(key)
        assert current.parsed and current.parsed.sections[0].text == "fixture"
    assert result[0].parsed == current.parsed
    assert docs.open().store.parsed(key) == current.parsed


def test_live_lease_blocks_second_reader(docs: Uploads) -> None:
    key = docs.add()
    with docs.reading(key) as result:
        before = docs.service.store.get(key)
        assert before and before.outline.parse_state and before.outline.parse_state.attempt_id
        other = docs.open().ensure_parsed(key)
        assert other.parsed is None
        record = docs.service.store.get(key)
        assert record and record.outline.parse_state == before.outline.parse_state
    assert result[0].status == "ready"
    assert docs.open().ensure_parsed(key).reused


def test_other_user_cannot_delete_upload_during_parse(docs: Uploads) -> None:
    key = docs.add()
    with docs.reading(key) as result, pytest.raises(ChatAttachmentError) as error:
        docs.open().delete(Viewer(), key)
    assert error.value.status_code == 404
    assert result[0].status == "ready"


def test_pending_file_is_private_until_bound(docs: Uploads) -> None:
    key = docs.add(pending=True)
    peer = Viewer()
    assert docs.open().list_items(peer).items == []
    with pytest.raises(ChatAttachmentError) as error:
        docs.open().prepare_attachments(peer, [key], conversation_id=docs.chat)
    assert error.value.status_code == 404
    assert [item.attachment_id for item in docs.service.list_items(docs.owner).items] == [key]


def test_bound_file_cannot_be_sent_to_another_conversation(docs: Uploads) -> None:
    key = docs.add()
    other = str(uuid4())
    with pytest.raises(ChatAttachmentError):
        docs.bind(key, other)
    assert not docs.open().conversation_records(other)
    assert docs.open().conversation_records(docs.chat)[0].attachment_id == key


def test_followup_cannot_extend_already_expired_upload(docs: Uploads) -> None:
    key = docs.add()
    record = docs.service.store.get(key)
    assert record
    docs.now = record.expires_at
    docs.open().bind_references([], conversation_id=docs.chat, owner_user_uuid=docs.owner.user_uuid)
    assert docs.service.content(key) is None


def test_delayed_pending_send_cannot_revive_expired_file(docs: Uploads) -> None:
    key = docs.add(pending=True)
    refs = docs.service.prepare_attachments(docs.owner, [key], conversation_id=None)
    record = docs.service.store.get(key)
    assert record
    docs.now = record.expires_at
    docs.open().bind_references(
        refs, conversation_id=docs.chat, owner_user_uuid=docs.owner.user_uuid
    )
    assert docs.service.conversation_records(docs.chat) == []


def test_delayed_bind_preserves_first_conversation(docs: Uploads) -> None:
    key = docs.add(pending=True)
    refs = docs.service.prepare_attachments(docs.owner, [key], conversation_id=None)
    docs.bind(key, docs.chat)
    other = str(uuid4())
    docs.open().bind_references(refs, conversation_id=other, owner_user_uuid=docs.owner.user_uuid)
    assert not docs.service.conversation_records(other)
    assert docs.service.conversation_records(docs.chat)[0].attachment_id == key


def test_deleted_pending_reference_stays_missing(docs: Uploads) -> None:
    key = docs.add(pending=True)
    refs = docs.service.prepare_attachments(docs.owner, [key], conversation_id=None)
    docs.open().delete(docs.owner, key)
    docs.service.bind_references(
        refs, conversation_id=docs.chat, owner_user_uuid=docs.owner.user_uuid
    )
    assert docs.open().content(key) is None
    assert not docs.service.conversation_records(docs.chat)


def test_followup_refreshes_live_deadline(docs: Uploads) -> None:
    key = docs.add()
    record = docs.service.store.get(key)
    assert record
    docs.now = record.expires_at - timedelta(seconds=10)
    docs.open().bind_references([], conversation_id=docs.chat, owner_user_uuid=docs.owner.user_uuid)
    docs.now = record.expires_at
    assert docs.open().content(key) == b"fixture"
