"""回答の先頭を受け取った後で HTTP 接続を閉じ、再購読と会話履歴を実 DB で照合する。"""

import asyncio
import socket
from collections.abc import AsyncIterator
from dataclasses import dataclass, replace
from typing import Any
from uuid import uuid4

import httpx
import pytest
import rag_engine.adapters.oci as engine_oci
import uvicorn
from fastapi import Depends, FastAPI, Request

from app.api.routes import chat
from app.clients.oracle import OracleClient, _execute_count
from app.clients.oracle_run_history import RunHistoryStore
from app.config import get_settings
from app.rag import chat_answer_runs, pipeline
from app.rag.request_context import (
    current_audit_request_context,
    reset_audit_request_context,
    set_audit_request_context,
)
from app.rag.search_answer_profile_config import SearchAnswerProfileConfig
from tests.guardrail_support import enable_oci_stub
from tests.test_answer_engine import _fake_llm
from tests.test_answer_scope_oracle import _chunk, _indexed_document
from tests.test_answer_stream_history_oracle import _Model
from tests.test_chat_api import _sse_events, _stub_answer_models

TEXT = "受注番号を入力し、登録ボタンを押します。"
QUESTION = "受注の登録方法は？"


@dataclass
class Turn:
    http: httpx.AsyncClient
    service: chat_answer_runs.ChatAnswerRunService
    conversation: str
    key: str
    profile: str
    chunk: str
    document_id: str
    started: asyncio.Event
    release: asyncio.Event

    @property
    def messages(self) -> str:
        return f"{self.conversation}/messages"

    @property
    def resume(self) -> str:
        return f"{self.messages}/{self.key}/stream"

    @property
    def cancel(self) -> str:
        return f"{self.messages}/{self.key}/cancel"

    async def disconnect(
        self, *models: str, file_scope: dict[str, Any] | None = None
    ) -> list[dict[str, str]]:
        payload: dict[str, Any] = {
            "client_message_id": self.key,
            "content": QUESTION,
            "model_ids": models,
        }
        if file_scope is not None:
            payload["file_scope"] = file_scope
        async with self.http.stream("POST", self.messages + "/stream", json=payload) as reply:
            assert reply.status_code == 200, (await reply.aread())[:300]
            lines = []
            async for line in reply.aiter_lines():
                lines.append(line)
                if not line:
                    break
        assert lines[:2] == ["id: 1", "event: start"]
        [event] = _sse_events("\n".join(lines) + "\n", "start")
        columns = event["columns"]
        assert isinstance(columns, list) and columns
        await asyncio.wait_for(self.started.wait(), 10)
        assert self.service.is_running(self.key)
        return columns

    async def finish(self) -> None:
        self.release.set()
        await asyncio.wait_for(self.service.wait_for(self.key), 30)

    async def history(self, actor: str = "owner") -> list[dict[str, Any]]:
        reply = await self.http.get(self.conversation, headers={"actor": actor})
        assert reply.status_code == 200, reply.text[:200]
        messages = reply.json()["data"]["messages"]
        assert isinstance(messages, list)
        return messages


@pytest.fixture
async def turn(oracle_db: None, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[Turn]:
    enable_oci_stub(monkeypatch)
    monkeypatch.setattr(engine_oci, "parse_text_response", _fake_llm)
    monkeypatch.setattr(pipeline, "OciGenAiClient", lambda **kw: _Model())
    monkeypatch.setattr(get_settings(), "rag_chat_enabled", True)
    monkeypatch.setattr(get_settings(), "rag_history_rewrite_enabled", False)
    _stub_answer_models(monkeypatch, ["m1", "m2"], text="m1", vision=["m2"])
    db = OracleClient()
    kb = await db.create_knowledge_base(name=uuid4().hex)
    doc = await _indexed_document(
        db, file_name=uuid4().hex + ".pdf", chunks=[_chunk(0, TEXT)], knowledge_base_ids=[kb.id]
    )
    [chunk] = await db.list_document_chunks(doc)
    profile = await db.create_search_answer_profile(
        name=uuid4().hex, config=SearchAnswerProfileConfig(knowledge_base_ids=[kb.id])
    )
    owner = replace(
        current_audit_request_context(),
        user_id_hash=uuid4().hex + uuid4().hex,
        user_uuid=uuid4().hex,
        all_users_visible=False,
    )
    actors = {
        "owner": owner,
        "peer": replace(owner, user_id_hash=uuid4().hex + uuid4().hex, user_uuid=uuid4().hex),
        "limited": replace(owner, allowed_document_ids=frozenset()),
    }

    async def actor(request: Request) -> AsyncIterator[None]:
        token = set_audit_request_context(actors[request.headers.get("actor", "owner")])
        try:
            yield
        finally:
            reset_audit_request_context(token)

    async def pause(*args: Any, **kwargs: Any) -> Any:
        started.set()
        await release.wait()
        return await generate(*args, **kwargs)

    service = chat_answer_runs.ChatAnswerRunService()
    monkeypatch.setattr(chat_answer_runs, "_SERVICE", service)
    started, release = asyncio.Event(), asyncio.Event()
    generate = chat._generate_chat_answer
    monkeypatch.setattr(chat, "_generate_chat_answer", pause)
    app = FastAPI(dependencies=[Depends(actor)])
    app.include_router(chat.router, prefix="/api/chat")
    context = set_audit_request_context(owner)
    conv = await db.create_conversation(search_answer_profile_id=profile.id)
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
                base_url=f"http://127.0.0.1:{sock.getsockname()[1]}/api/chat/conversations/",
                timeout=30,
                trust_env=False,
            ) as client:
                yield Turn(
                    client,
                    service,
                    conv.id,
                    uuid4().hex,
                    profile.id,
                    chunk.chunk_id,
                    doc,
                    started,
                    release,
                )
        finally:
            release.set()
            await service.shutdown()
            server.should_exit = True
            await task
            try:
                await db.delete_conversation(conv.id)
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


async def test_selection_is_checked_before_any_citation_exists(turn: Turn) -> None:
    name = "合成の選択資料.pdf"
    scope = {"method": "only", "selected": [{"document_id": turn.document_id, "file_name": name}]}
    await turn.disconnect("m1", file_scope=scope)
    # まだ start しか無い状態。引用を調べるだけでは、この名前を伏せられない。
    async with turn.http.stream("GET", turn.resume, headers={"actor": "limited"}) as limited:
        assert limited.status_code == 404 and name.encode() not in await limited.aread()
    assert (await turn.history("limited"))[0]["file_scope"]["selected"] == []
    assert (await turn.history())[0]["file_scope"]["selected"] == [name]
    await turn.finish()
    replay = await turn.http.get(turn.resume)
    assert replay.status_code == 200 and "selected_document_ids" not in replay.text
    [start] = _sse_events(replay.text, "start")
    user = start["user_message"]
    assert isinstance(user, dict) and user["file_scope"]["selected"] == [name]


async def test_disconnected_completion_keeps_source_and_run(turn: Turn) -> None:
    [column] = await turn.disconnect()
    await turn.finish()
    user, assistant = await turn.history()
    assert user["message_id"] == assistant["reply_to_message_id"] == turn.key
    assert assistant["message_id"] == column["message_id"]
    assert assistant["status"] == "COMPLETE", assistant
    [citation] = assistant["citations"]
    assert (citation["text"], citation["chunk_id"]) == (TEXT, turn.chunk)
    db = OracleClient()
    trace = assistant["trace_id"]
    record = await RunHistoryStore(db).get_run(trace)
    assert record and record["status"] == "success" and record["citation_count"] == 1
    answer = await db.get_answer_record(trace)
    assert answer and answer["answer"] == assistant["content"]


async def test_reopened_history_hides_revoked_source(turn: Turn) -> None:
    await turn.disconnect()
    await turn.finish()
    _, restricted = await turn.history("limited")
    assert restricted["citations"] == [] and restricted["withheld_evidence_count"] == 1
    _, restored = await turn.history()
    assert restored["citations"][0]["chunk_id"] == turn.chunk
    reply = await turn.http.get(turn.resume, headers={"actor": "limited"})
    assert reply.status_code == 404 and turn.chunk not in reply.text


async def test_reopen_during_generation_keeps_placeholder(turn: Turn) -> None:
    [column] = await turn.disconnect()
    _, pending = await turn.history()
    assert pending["status"] == "STREAMING" and pending["message_id"] == column["message_id"]
    await turn.finish()
    _, saved = await turn.history()
    assert saved["message_id"] == pending["message_id"] and saved["status"] == "COMPLETE"


async def test_subscribe_before_completion_skips_seen_prefix(turn: Turn) -> None:
    [column] = await turn.disconnect()
    async with turn.http.stream("GET", turn.resume, headers={"Last-Event-ID": "1"}) as response:
        assert response.status_code == 200
        await turn.finish()
        body = (await response.aread()).decode()
    assert body.startswith("id: 2\n") and not _sse_events(body, "start")
    [done] = _sse_events(body, "done")
    assert done["message_id"] == column["message_id"]
    _, saved = await turn.history()
    assert "".join(str(data["text"]) for data in _sse_events(body, "delta")) == saved["content"]
    assert _sse_events(body, "all_done") == [{"conversation_id": turn.conversation}]


async def test_resume_after_last_fragment_delivers_citations_once(turn: Turn) -> None:
    await turn.disconnect()
    await turn.finish()
    body = (await turn.http.get(turn.resume)).text
    last = max(
        int(block.splitlines()[0].removeprefix("id: "))
        for block in body.split("\n\n")
        if "event: delta" in block
    )
    resumed = await turn.http.get(
        turn.resume, params={"after": last}, headers={"Last-Event-ID": "1"}
    )
    assert [line for line in resumed.text.splitlines() if line.startswith("event:")] == [
        "event: citations",
        "event: done",
        "event: all_done",
    ]
    [event] = _sse_events(resumed.text, "citations")
    citations = event["citations"]
    assert isinstance(citations, list) and [c["chunk_id"] for c in citations] == [turn.chunk]


async def test_two_subscribers_share_one_persisted_reply(turn: Turn) -> None:
    await turn.disconnect()
    async with (
        turn.http.stream("GET", turn.resume) as first,
        turn.http.stream("GET", turn.resume) as second,
    ):
        await turn.finish()
        left, right = await asyncio.gather(first.aread(), second.aread())
    assert left == right
    [done] = _sse_events(left.decode(), "done")
    user, assistant = await turn.history()
    assert user["message_id"] == turn.key and assistant["message_id"] == done["message_id"]


async def test_expired_subscription_falls_back_to_saved_history(turn: Turn) -> None:
    [column] = await turn.disconnect()
    await turn.finish()
    turn.service.retention_seconds = 0
    assert (await turn.http.get(turn.resume)).status_code == 404
    _, saved = await turn.history()
    assert (
        saved["message_id"] == column["message_id"]
        and saved["citations"][0]["chunk_id"] == turn.chunk
    )


async def test_cancel_after_disconnect_terminates_replay(turn: Turn) -> None:
    [column] = await turn.disconnect()
    response = await turn.http.post(turn.cancel)
    assert response.json()["data"] == {"cancelled": True}
    body = (await turn.http.get(turn.resume)).text
    [error] = _sse_events(body, "error")
    assert error["cancelled"] is True and not _sse_events(body, "done")
    _, saved = await turn.history()
    assert error["message_id"] == saved["message_id"] == column["message_id"]
    assert saved["status"] == "CANCELLED" and saved["citations"] == []


async def test_late_stop_preserves_completed_answer(turn: Turn) -> None:
    await turn.disconnect()
    await turn.finish()
    _, before = await turn.history()
    assert before["status"] == "COMPLETE"
    assert (await turn.http.post(turn.cancel)).json()["data"] == {"cancelled": False}
    _, after = await turn.history()
    assert after == before


async def test_worker_shutdown_is_failure_not_user_stop(turn: Turn) -> None:
    await turn.disconnect()
    await turn.service.shutdown()
    body = (await turn.http.get(turn.resume)).text
    [error] = _sse_events(body, "error")
    assert error["cancelled"] is False and _sse_events(body, "all_done")
    _, saved = await turn.history()
    assert saved["status"] == "ERROR" and saved["message_id"] == error["message_id"]


async def test_worker_without_local_run_can_cancel_in_database(
    turn: Turn, monkeypatch: pytest.MonkeyPatch
) -> None:
    turn.service.heartbeat_seconds = 0.1
    await turn.disconnect()
    with monkeypatch.context() as worker:
        worker.setattr(chat_answer_runs, "_SERVICE", chat_answer_runs.ChatAnswerRunService())
        assert (await turn.http.get(turn.resume)).status_code == 404
        assert (await turn.http.post(turn.cancel)).json()["data"] == {"cancelled": True}
    await asyncio.wait_for(turn.service.wait_for(turn.key), 10)
    _, saved = await turn.history()
    assert saved["status"] == "CANCELLED"
    assert not _sse_events((await turn.http.get(turn.resume)).text, "done")


async def test_resent_question_after_restart_does_not_duplicate_answer(
    turn: Turn, monkeypatch: pytest.MonkeyPatch
) -> None:
    [column] = await turn.disconnect()
    await turn.finish()
    monkeypatch.setattr(chat_answer_runs, "_SERVICE", chat_answer_runs.ChatAnswerRunService())
    duplicate = await turn.http.post(
        turn.messages + "/stream", json={"client_message_id": turn.key, "content": QUESTION}
    )
    assert duplicate.status_code == 409
    user, assistant = await turn.history()
    assert user["message_id"] == turn.key and assistant["message_id"] == column["message_id"]


async def test_disconnected_generation_counts_toward_limit(
    turn: Turn, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(get_settings(), "rag_chat_max_active_answers_per_user", 1)
    await turn.disconnect()
    rejected = await turn.http.post(turn.messages + "/stream", json={"content": "合成の次の質問"})
    assert rejected.status_code == 429
    await turn.finish()
    user, assistant = await turn.history()
    assert user["content"] == QUESTION and assistant["status"] == "COMPLETE"


async def test_other_user_cannot_replay_or_stop(turn: Turn) -> None:
    await turn.disconnect()
    peer = {"actor": "peer"}
    assert (await turn.http.post(turn.cancel, headers=peer)).status_code == 404
    await turn.finish()
    reply = await turn.http.get(turn.resume, headers=peer)
    assert reply.status_code == 404 and turn.chunk not in reply.text
    _, assistant = await turn.history()
    assert assistant["status"] == "COMPLETE"


async def test_same_owner_cannot_mix_conversation_and_message(turn: Turn) -> None:
    await turn.disconnect()
    await turn.finish()
    db = OracleClient()
    other = await db.create_conversation(search_answer_profile_id=turn.profile)
    try:
        crossed = await turn.http.get(f"{other.id}/messages/{turn.key}/stream")
        assert crossed.status_code == 404 and turn.chunk not in crossed.text
        assert (await turn.http.get(other.id)).json()["data"]["messages"] == []
        assert (await turn.http.get(turn.resume)).status_code == 200
    finally:
        await db.delete_conversation(other.id)


async def test_comparison_restores_each_model_once(turn: Turn) -> None:
    columns = await turn.disconnect("m1", "m2")
    await turn.finish()
    expected = {c["model_id"]: c["message_id"] for c in columns}
    assert set(expected) == {"m1", "m2"}
    body = (await turn.http.get(turn.resume)).text
    done = _sse_events(body, "done")
    assert len(done) == 2 and {e["model_id"]: e["message_id"] for e in done} == expected
    user, first, second = await turn.history()
    assert user["message_id"] == turn.key
    for reply in (first, second):
        assert reply["status"] == "COMPLETE" and reply["reply_to_message_id"] == turn.key
        assert reply["message_id"] == expected[reply["model"]]
    assert first["trace_id"] != second["trace_id"]


async def test_revocation_while_building_blocks_late_metadata(turn: Turn) -> None:
    await turn.disconnect()
    async with turn.http.stream(
        "GET", turn.resume, headers={"actor": "limited", "Last-Event-ID": "1"}
    ) as replay:
        assert replay.status_code == 200
        await turn.finish()
        body = (await replay.aread()).decode()
    assert "event:" not in body and turn.chunk not in body
    retry = await turn.http.get(turn.resume, params={"after": 2}, headers={"actor": "limited"})
    assert retry.status_code == 404
    restored = await turn.http.get(turn.resume)
    assert restored.status_code == 200 and turn.chunk in restored.text
