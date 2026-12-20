"""文書の所属を変更し、保存済みの引用と原文を現在の閲覧範囲で読み直す（#3252）。"""

import asyncio
import socket
from collections.abc import AsyncIterator
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

import httpx
import pytest
import uvicorn
from fastapi import Depends, FastAPI, Request

from app.api.routes import chat, documents, history, search
from app.clients.oracle import OracleClient, StoredMessage, _execute_count
from app.clients.oracle_run_history import RunHistoryStore
from app.config import get_settings
from app.rag.request_context import (
    current_audit_request_context,
    reset_audit_request_context,
    set_audit_request_context,
)
from app.rag.search_answer_profile_config import SearchAnswerProfileConfig
from tests.test_answer_scope_oracle import _chunk, _indexed_document


@dataclass(frozen=True)
class Evidence:
    doc: str
    chunk: str
    name: str
    text: str

    @property
    def source(self) -> str:
        return f"documents/{self.doc}/chunks/{self.chunk}"

    @property
    def membership(self) -> str:
        return f"documents/{self.doc}/knowledge-bases"

    def citation(self) -> dict[str, object]:
        return {
            "document_id": self.doc,
            "chunk_id": self.chunk,
            "text": self.text,
            "score": 1.0,
            "file_name": self.name,
        }

    def assert_hidden(self, response: httpx.Response) -> None:
        assert all(
            value not in response.text for value in (self.doc, self.chunk, self.name, self.text)
        )


async def _source(db: OracleClient, kb: str) -> Evidence:
    name = uuid4().hex + ".pdf"
    text = "合成の原文" + uuid4().hex
    doc = await _indexed_document(
        db, file_name=name, chunks=[_chunk(0, text)], knowledge_base_ids=[kb]
    )
    [chunk] = await db.list_document_chunks(doc)
    return Evidence(doc, chunk.chunk_id, name, text)


@dataclass
class Move:
    http: httpx.AsyncClient
    a: str
    b: str
    moved: Evidence
    fixed: Evidence
    trace: str
    conv: str

    @property
    def answer(self) -> str:
        return f"search/answers/{self.trace}"

    @property
    def run(self) -> str:
        return f"history/runs/{self.trace}"

    @property
    def thread(self) -> str:
        return f"chat/conversations/{self.conv}"

    async def assign(
        self, *ids: str, actor: str = "all", status: int = 200, doc: str | None = None
    ) -> None:
        reply = await self.http.put(
            f"documents/{doc or self.moved.doc}/knowledge-bases",
            json={"knowledge_base_ids": ids},
            headers={"actor": actor},
        )
        assert reply.status_code == status, reply.text[:160]
        if status == 200:
            assert {row["id"] for row in reply.json()["data"]} == set(ids)

    async def read(self, path: str, actor: str, status: int = 200) -> httpx.Response:
        reply = await self.http.get(path, headers={"actor": actor})
        assert reply.status_code == status, reply.text[:160]
        return reply

    async def visible(self, path: str, actor: str, *expected: Evidence) -> dict[str, Any]:
        reply = await self.read(path, actor)
        data = reply.json()["data"]
        if path == self.thread:
            [data] = data["messages"]
        assert [(row["chunk_id"], row["text"]) for row in data["citations"]] == [
            (item.chunk, item.text) for item in expected
        ]
        assert data["withheld_evidence_count"] == 2 - len(expected)
        for source in (self.moved, self.fixed):
            if source not in expected:
                source.assert_hidden(reply)
        assert isinstance(data, dict)
        return data


@pytest.fixture
async def move(oracle_db: None, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[Move]:
    monkeypatch.setattr(get_settings(), "rag_chat_enabled", True)
    db = OracleClient()
    a, b = [(await db.create_knowledge_base(name=uuid4().hex)).id for _ in range(2)]
    moved, fixed = await _source(db, a), await _source(db, a)
    profile = await db.create_search_answer_profile(
        name=uuid4().hex, config=SearchAnswerProfileConfig(knowledge_base_ids=[a, b])
    )
    owner = replace(
        current_audit_request_context(),
        user_id_hash=uuid4().hex + uuid4().hex,
        user_uuid=uuid4().hex,
        all_users_visible=False,
        answer_records_unrestricted=False,
    )
    old = replace(owner, allowed_knowledge_base_ids=frozenset({a}))
    new = replace(owner, allowed_knowledge_base_ids=frozenset({b}))
    peer = replace(new, user_id_hash=uuid4().hex + uuid4().hex, user_uuid=uuid4().hex)
    actors = {
        "all": owner,
        "a": old,
        "b": new,
        "peer": peer,
        "audit": replace(peer, all_users_visible=True, answer_records_unrestricted=True),
        "no_profile": replace(new, allowed_search_answer_profile_ids=frozenset()),
        "no_docs": replace(new, allowed_document_ids=frozenset({fixed.doc})),
        "no_category": replace(new, allowed_category_names=frozenset({"other"})),
    }

    async def actor(request: Request) -> AsyncIterator[None]:
        token = set_audit_request_context(actors[request.headers["actor"]])
        try:
            yield
        finally:
            reset_audit_request_context(token)

    app = FastAPI(dependencies=[Depends(actor)])
    for name, module in (
        ("chat", chat),
        ("history", history),
        ("search", search),
        ("documents", documents),
    ):
        app.include_router(module.router, prefix="/api/" + name)
    context = set_audit_request_context(owner)
    trace = uuid4().hex
    citations = [moved.citation(), fixed.citation()]
    conv = await db.create_conversation(search_answer_profile_id=profile.id)
    message = await db.append_message(
        StoredMessage(
            id=uuid4().hex,
            conversation_id=conv.id,
            role="ASSISTANT",
            content="合成回答",
            citations=citations,
            trace_id=trace,
            created_at=datetime.now(UTC),
        )
    )
    fields = {
        "surface": "chat",
        "search_answer_profile_id": profile.id,
        "question": "合成質問",
        "citations": citations,
    }
    await db.save_answer_record(
        {
            **fields,
            "trace_id": trace,
            "answer_engine": "basic",
            "answer": "合成回答",
            "diagnostics": {"sources": citations},
        }
    )
    await RunHistoryStore(db).save_run(
        {
            **fields,
            "run_id": trace,
            "answer_generated": True,
            "status": "success",
            "conversation_id": conv.id,
            "message_id": message.id,
            "citation_count": 2,
        }
    )
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        server = uvicorn.Server(
            uvicorn.Config(app, log_config=None, ws="none", lifespan="off", access_log=False)
        )
        task = asyncio.create_task(server.serve(sockets=[sock]))
        try:
            async with asyncio.timeout(10):
                while not server.started:
                    if task.done():
                        await task
                        pytest.fail("サーバーが起動しません")
                    await asyncio.sleep(0.01)
            async with httpx.AsyncClient(
                base_url=f"http://127.0.0.1:{sock.getsockname()[1]}/api/",
                timeout=30,
                trust_env=False,
            ) as client:
                yield Move(client, a, b, moved, fixed, trace, conv.id)
        finally:
            server.should_exit = True
            await task
            try:
                await db.delete_conversation(conv.id)
                await db._run_transaction(
                    lambda c: _execute_count(
                        c, "DELETE FROM rag_run_history WHERE run_id=:rid", {"rid": trace}
                    )
                )
                await db._run_transaction(
                    lambda c: _execute_count(
                        c, "DELETE FROM rag_answer_records WHERE trace_id=:rid", {"rid": trace}
                    )
                )
                await db._run_transaction(
                    lambda c: _execute_count(
                        c,
                        "DELETE FROM rag_search_answer_profiles "
                        "WHERE search_answer_profile_id=:pid",
                        {"pid": profile.id},
                    )
                )
            finally:
                reset_audit_request_context(context)


async def test_moved_document_hides_only_one_saved_citation(move: Move) -> None:
    before = await move.visible(move.answer, "a", move.moved, move.fixed)
    await move.assign(move.b)
    after = await move.visible(move.answer, "a", move.fixed)
    assert before["answer"] == after["answer"] == "合成回答"
    assert [item["text"] for item in after["answer_diagnostics"]["sources"]] == [move.fixed.text]


async def test_history_reloads_diagnostics_for_new_scope(move: Move) -> None:
    await move.visible(move.run, "b")
    await move.assign(move.b)
    saved = await move.visible(move.run, "b", move.moved)
    assert saved["answer_available"] and saved["citation_count"] == 2
    assert saved["answer_diagnostics"]["sources"][0]["document_id"] == move.moved.doc


async def test_chat_citations_restore_without_resaving(move: Move) -> None:
    await move.assign(move.b)
    after = await move.visible(move.thread, "a", move.fixed)
    await move.assign(move.a)
    restored = await move.visible(move.thread, "a", move.moved, move.fixed)
    assert after["message_id"] == restored["message_id"]


async def test_source_link_moves_without_reindex(move: Move) -> None:
    before = await move.read(move.moved.source, "a")
    await move.assign(move.b)
    move.moved.assert_hidden(await move.read(move.moved.source, "a", 404))
    after = await move.read(move.moved.source, "b")
    assert before.json()["data"] == after.json()["data"]
    assert after.json()["data"]["text"] == move.moved.text


async def test_shared_membership_does_not_duplicate_source(move: Move) -> None:
    await move.assign(move.a, move.b)
    await move.visible(move.thread, "all", move.moved, move.fixed)
    await move.visible(move.thread, "b", move.moved)
    assert [
        item["id"] for item in (await move.read(move.moved.membership, "b")).json()["data"]
    ] == [move.b]


async def test_limited_manager_preserves_other_membership(move: Move) -> None:
    await move.assign(move.a, move.b)
    await move.assign(move.a, actor="a")
    remaining = await move.read(move.moved.membership, "all")
    assert {row["id"] for row in remaining.json()["data"]} == {move.a, move.b}
    await move.visible(move.answer, "b", move.moved)


async def test_unavailable_destination_does_not_partially_reassign(move: Move) -> None:
    await move.assign(move.b, uuid4().hex, status=404)
    await move.visible(move.answer, "a", move.moved, move.fixed)
    await move.visible(move.answer, "b")
    await move.read(move.moved.source, "b", 404)


async def test_archived_destination_preserves_old_source(move: Move) -> None:
    await OracleClient().archive_knowledge_base(move.b)
    await move.assign(move.b, status=409)
    memberships = await move.read(move.moved.membership, "all")
    assert [row["id"] for row in memberships.json()["data"]] == [move.a]
    await move.read(move.moved.source, "a")


async def test_old_manager_cannot_reclaim_moved_source(move: Move) -> None:
    await move.assign(move.b)
    await move.assign(move.a, actor="a", status=404)
    await move.read(move.moved.membership, "a", 404)
    await move.visible(move.answer, "b", move.moved)


async def test_raw_source_access_does_not_grant_conversation(move: Move) -> None:
    await move.assign(move.b)
    assert (await move.read(move.moved.source, "peer")).json()["data"]["text"] == move.moved.text
    for endpoint in (move.thread, move.run, move.answer):
        move.moved.assert_hidden(await move.read(endpoint, "peer", 404))


async def test_history_reviewer_is_still_scoped_to_documents(move: Move) -> None:
    await move.assign(move.b)
    await move.visible(move.thread, "audit", move.moved)
    await move.visible(move.run, "audit", move.moved)
    await move.visible(move.answer, "audit", move.moved)


async def test_profile_revocation_removes_saved_answer_access(move: Move) -> None:
    await move.assign(move.b)
    await move.read(move.moved.source, "no_profile")
    move.moved.assert_hidden(await move.read(move.answer, "no_profile", 404))
    await move.visible(move.answer, "b", move.moved)


async def test_document_whitelist_does_not_union_with_membership(move: Move) -> None:
    # 許可文書は A に残る一件、許可ナレッジベースは B。両方を満たすものは無い。
    await move.assign(move.b)
    await move.visible(move.run, "no_docs")
    for item in (move.moved, move.fixed):
        item.assert_hidden(await move.read(item.source, "no_docs", 404))


async def test_category_restriction_follows_source_to_new_membership(move: Move) -> None:
    await move.assign(move.b)
    await move.read(move.moved.source, "b")
    await move.visible(move.thread, "no_category")
    await move.read(move.moved.source, "no_category", 404)


async def test_moving_duplicate_removes_last_access_to_original(move: Move) -> None:
    copy = await OracleClient().create_document(
        file_name=move.moved.name,
        object_storage_path=f"local://{uuid4().hex}.pdf",
        content_type="application/pdf",
        duplicate_of_document_id=move.moved.doc,
        knowledge_base_ids=[move.a],
    )
    await move.assign(move.b)
    await move.visible(move.answer, "a", move.moved, move.fixed)
    await move.read(move.moved.source, "a")
    await move.assign(move.b, doc=copy.id)
    await move.visible(move.answer, "a", move.fixed)
    await move.read(move.moved.source, "a", 404)
    await move.visible(move.answer, "b", move.moved)


async def test_deleted_moved_source_is_not_restored_from_history(move: Move) -> None:
    await move.assign(move.b)
    await move.visible(move.run, "b", move.moved)
    assert await OracleClient().delete_document(move.moved.doc)
    await move.visible(move.run, "all", move.fixed)
    await move.visible(move.answer, "b")
    await move.read(move.moved.source, "all", 404)
