"""作成中の回答を別プロセスの HTTP から止め、Oracle の履歴と生成側を照合する。"""

import asyncio
import multiprocessing
import secrets
import socket
from collections.abc import AsyncIterator, Callable, Iterator
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from functools import cache
from hashlib import sha256
from multiprocessing.connection import Connection
from typing import Any
from uuid import uuid4

import httpx
import pytest
import uvicorn
from fastapi import Depends, FastAPI, HTTPException, Request

from app.api.routes import chat
from app.clients.oracle import OracleClient, StoredMessage, _execute_count
from app.config import get_settings
from app.rag.chat_answer_runs import (
    CHAT_ANSWER_CANCELLED_MESSAGE,
    CHAT_ANSWER_HEARTBEAT_LOST,
    CHAT_ANSWER_NOT_SAVED,
    CHAT_ANSWER_SERVICE_STOPPED,
    CHAT_ANSWER_TIMED_OUT,
    ChatAnswerRun,
    ChatAnswerRunService,
)
from app.rag.request_context import (
    AuditRequestContext,
    reset_audit_request_context,
    set_audit_request_context,
)
from tests._oracle_test_db import apply_real_oracle_settings


def _actor(token: str) -> AuditRequestContext:
    return AuditRequestContext(
        request_id=uuid4().hex, user_id_hash=sha256(token.encode()).hexdigest()
    )


def _serve(channel: Connection, owner: str, peer: str) -> None:
    # 生成側と接続プール・実行中タスクを共有しない。テスト用の合言葉を持つ二人に限定する。
    settings = get_settings()
    apply_real_oracle_settings(settings)
    settings.rag_chat_enabled = True

    async def identify(request: Request) -> AsyncIterator[None]:
        token = request.headers.get("authorization", "")
        if token not in (owner, peer):
            raise HTTPException(401)
        current = set_audit_request_context(_actor(token))
        try:
            yield
        finally:
            reset_audit_request_context(current)

    app = FastAPI(dependencies=[Depends(identify)])
    path = "/api/chat/conversations/{conversation_id}"
    app.get(path)(chat.get_conversation)
    app.get(path + "/messages/{assistant_message_id}/trace")(chat.get_answer_trace)
    app.post(path + "/messages/{message_id}/cancel")(chat.cancel_message_answer)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        server = uvicorn.Server(
            uvicorn.Config(app, lifespan="off", access_log=False, ws="none", log_config=None)
        )

        async def run() -> None:
            task = asyncio.create_task(server.serve(sockets=[sock]))
            while not server.started and not task.done():
                await asyncio.sleep(0.01)
            if server.started:
                channel.send(sock.getsockname()[1])
                while not channel.poll() and not task.done():
                    await asyncio.sleep(0.05)
                server.should_exit = True
            await task

        asyncio.run(run())


@dataclass(repr=False)
class Remote:
    port: int
    owner: str
    peer: str


@contextmanager
def _remote() -> Iterator[Remote]:
    ctx = multiprocessing.get_context("spawn")
    parent, child = ctx.Pipe()
    owner, peer = secrets.token_hex(32), secrets.token_hex(32)
    process = ctx.Process(target=_serve, args=(child, owner, peer))
    process.start()
    child.close()
    try:
        assert parent.poll(90)
        yield Remote(parent.recv(), owner, peer)
    finally:
        if process.is_alive():
            parent.send("stop")
        parent.close()
        process.join(10)
        if process.is_alive():
            process.kill()
            process.join(10)
        assert process.exitcode == 0
        process.close()


@pytest.fixture(scope="module")
def remote() -> Iterator[Callable[[], Remote]]:
    # 実 DB を使わない環境ではサーバーも起動しない。
    with ExitStack() as stack:

        @cache
        def start() -> Remote:
            return stack.enter_context(_remote())

        yield start


@dataclass
class Turn:
    db: OracleClient
    service: ChatAnswerRunService
    client: httpx.AsyncClient
    api: Remote
    conversation: str
    question: str

    async def append(self) -> StoredMessage:
        answer = StoredMessage(
            id=uuid4().hex,
            conversation_id=self.conversation,
            role="ASSISTANT",
            content="",
            created_at=datetime.now(UTC),
            reply_to_message_id=self.question,
            status="STREAMING",
            lease_owner=self.service.worker_id,
            heartbeat_at=datetime.now(UTC),
        )
        await self.db.append_message(answer)
        return answer

    async def history(self) -> list[dict[str, Any]]:
        reply = await self.client.get(self.conversation)
        assert reply.status_code == 200, reply.text[:200]
        return [msg for msg in reply.json()["data"]["messages"] if msg["role"] == "ASSISTANT"]

    async def cancel(self) -> bool:
        reply = await self.client.post(f"{self.conversation}/messages/{self.question}/cancel")
        assert reply.status_code == 200, reply.text[:200]
        return bool(reply.json()["data"]["cancelled"])

    async def finish(self, answer: StoredMessage) -> bool:
        return await self.db.finish_chat_message(
            replace(answer, status="COMPLETE", content="合成の回答"),
            lease_owner=self.service.worker_id,
        )


@pytest.fixture
async def turn(oracle_db: None, remote: Callable[[], Remote]) -> AsyncIterator[Turn]:
    api = remote()
    db = OracleClient()
    profile = await db.ensure_default_search_answer_profile()
    current = set_audit_request_context(_actor(api.owner))
    service = ChatAnswerRunService(heartbeat_seconds=0.1)
    try:
        conversation = await db.create_conversation(search_answer_profile_id=profile.id)
        try:
            question = uuid4().hex
            await db.append_message(
                StoredMessage(
                    id=question,
                    conversation_id=conversation.id,
                    role="USER",
                    content="合成の質問",
                    created_at=datetime.now(UTC),
                )
            )
            async with httpx.AsyncClient(
                base_url=f"http://127.0.0.1:{api.port}/api/chat/conversations/",
                headers={"authorization": api.owner},
                trust_env=False,
                timeout=30,
            ) as client:
                yield Turn(db, service, client, api, conversation.id, question)
        finally:
            await service.shutdown()
            if await db.get_conversation(conversation.id) is not None:
                await db.delete_conversation(conversation.id)
    finally:
        reset_audit_request_context(current)


async def test_delayed_answer_cannot_overwrite_remote_cancel(turn: Turn) -> None:
    answer = await turn.append()
    assert await turn.cancel()
    assert not await turn.finish(answer)
    [saved] = await turn.history()
    assert saved["status"] == "CANCELLED" and saved["content"] == CHAT_ANSWER_CANCELLED_MESSAGE


async def _running(turn: Turn, answer: StoredMessage, *, timeout: float = 45) -> ChatAnswerRun:
    actor = _actor(turn.api.owner)
    run = turn.service.register(
        run_id=turn.question,
        conversation_id=turn.conversation,
        tenant_id_hash=actor.tenant_id_hash,
        user_id_hash=actor.user_id_hash,
        store=turn.db,
    )
    run.message_ids["model"] = answer.id
    started = asyncio.Event()

    async def generate(current: ChatAnswerRun) -> None:
        current.publish("start", {"message_id": answer.id})
        started.set()
        await asyncio.Event().wait()

    turn.service.start(run, generate, timeout_seconds=timeout)
    await asyncio.wait_for(started.wait(), timeout=10)
    return run


async def _stale(turn: Turn, answer: StoredMessage) -> None:
    assert (
        await turn.db._run_transaction(
            lambda conn: _execute_count(
                conn,
                "UPDATE rag_messages SET heartbeat_at=SYSTIMESTAMP - INTERVAL '10' MINUTE "
                "WHERE message_id=:mid",
                {"mid": answer.id},
            )
        )
        == 1
    )


async def test_remote_cancel_interrupts_generation_on_next_heartbeat(turn: Turn) -> None:
    answer = await turn.append()
    run = await _running(turn, answer)
    assert await turn.cancel()
    async with asyncio.timeout(20):
        await turn.service.wait_for(turn.question)
    assert run.done and run.cancel_requested and not turn.service.is_running(turn.question)
    assert [e.name for e in run.events] == ["start", "error", "all_done"]
    assert run.events[1].payload["cancelled"]
    assert not await turn.db.heartbeat_chat_message(answer.id, lease_owner=turn.service.worker_id)
    assert (await turn.history())[0]["status"] == "CANCELLED"


async def test_simultaneous_cancel_has_one_winner(turn: Turn) -> None:
    await turn.append()
    results = await asyncio.gather(turn.cancel(), turn.cancel())
    assert sorted(results) == [False, True]
    [answer] = await turn.history()
    assert answer["status"] == "CANCELLED"


async def test_completed_answer_cannot_be_cancelled(turn: Turn) -> None:
    answer = await turn.append()
    assert await turn.finish(answer)
    assert not await turn.cancel()
    [saved] = await turn.history()
    assert saved["status"] == "COMPLETE" and saved["content"] == "合成の回答"


async def test_cancel_stops_only_unfinished_models(turn: Turn) -> None:
    first, second, third = await turn.append(), await turn.append(), await turn.append()
    assert await turn.finish(second)
    assert await turn.cancel()
    assert {msg["message_id"]: msg["status"] for msg in await turn.history()} == {
        first.id: "CANCELLED",
        second.id: "COMPLETE",
        third.id: "CANCELLED",
    }


async def test_cancelling_one_turn_does_not_block_next_question(turn: Turn) -> None:
    first = await turn.append()
    assert await turn.cancel()
    another = replace(turn, question=uuid4().hex)
    await turn.db.append_message(
        StoredMessage(
            id=another.question,
            conversation_id=turn.conversation,
            role="USER",
            content="次の質問",
            created_at=datetime.now(UTC),
            # 製品と同じく親を書く。時刻は秒までで、同じ秒の質問の順は決まらない（#7236）。
            parent_message_id=turn.question,
        )
    )
    current = await another.append()
    assert not await turn.cancel()
    assert not await turn.finish(first)
    assert await another.finish(current)
    assert {msg["reply_to_message_id"]: msg["status"] for msg in await turn.history()} == {
        turn.question: "CANCELLED",
        another.question: "COMPLETE",
    }


async def test_other_reader_cannot_view_or_cancel(turn: Turn) -> None:
    answer = await turn.append()
    headers = {"authorization": turn.api.peer}
    detail = await turn.client.get(turn.conversation, headers=headers)
    stopped = await turn.client.post(
        f"{turn.conversation}/messages/{turn.question}/cancel", headers=headers
    )
    for reply in (detail, stopped):
        assert reply.status_code == 404
        assert answer.id not in reply.text and "合成の質問" not in reply.text
    assert await turn.finish(answer)
    assert (await turn.history())[0]["status"] == "COMPLETE"


async def test_heartbeat_loss_is_recorded_once_before_late_result(turn: Turn) -> None:
    answer = await turn.append()
    await _stale(turn, answer)
    [saved] = await turn.history()
    assert saved["status"] == "ERROR" and saved["content"] == CHAT_ANSWER_HEARTBEAT_LOST.message
    assert not await turn.finish(answer) and not await turn.cancel()
    assert await turn.history() == [saved]


async def test_valid_heartbeat_refreshes_lease_before_other_worker_reads(turn: Turn) -> None:
    answer = await turn.append()
    await _stale(turn, answer)
    assert await turn.db.heartbeat_chat_message(answer.id, lease_owner=turn.service.worker_id)
    assert (await turn.history())[0]["status"] == "STREAMING"
    assert await turn.finish(answer)
    assert (await turn.history())[0]["status"] == "COMPLETE"


async def test_unrelated_worker_cannot_extend_or_finish_active_answer(turn: Turn) -> None:
    answer = await turn.append()
    other = replace(turn, service=ChatAnswerRunService())
    assert not await turn.db.heartbeat_chat_message(answer.id, lease_owner=other.service.worker_id)
    assert not await other.finish(answer)
    assert not await turn.db.close_streaming_chat_message(
        answer.id, status="ERROR", content="別の実行", lease_owner=other.service.worker_id
    )
    assert (await turn.history())[0]["status"] == "STREAMING"
    assert await turn.finish(answer)


async def test_late_progress_cannot_replace_cancellation_trace(turn: Turn) -> None:
    answer = await turn.append()
    progress = {"trace_id": uuid4().hex, "trace_dropped_spans": 0, "span_details": {}}
    assert await turn.db.update_chat_message_progress(
        answer.id, lease_owner=turn.service.worker_id, progress=progress
    )
    assert await turn.cancel()
    assert not await turn.db.update_chat_message_progress(
        answer.id,
        lease_owner=turn.service.worker_id,
        progress={**progress, "trace_id": uuid4().hex},
    )
    saved = await turn.db.get_chat_message(turn.conversation, answer.id)
    assert saved and saved.progress == progress
    assert saved.status == "CANCELLED"
    assert (await turn.history())[0]["content"] == CHAT_ANSWER_CANCELLED_MESSAGE


async def test_deleting_conversation_stops_worker_and_prevents_recreation(turn: Turn) -> None:
    answer = await turn.append()
    run = await _running(turn, answer)
    await turn.db.delete_conversation(turn.conversation)
    async with asyncio.timeout(20):
        await turn.service.wait_for(turn.question)
    assert run.done
    assert not await turn.finish(answer)
    assert (await turn.client.get(turn.conversation)).status_code == 404
    # 残した記録では、作成中のままではなく停止になる（D-7300）。
    [saved] = await turn.db._fetch_all(
        "SELECT status FROM rag_messages WHERE message_id = :id", {"id": answer.id}
    )
    assert saved["status"] == "CANCELLED"


async def test_shutdown_is_distinct_from_user_cancel(turn: Turn) -> None:
    answer = await turn.append()
    await _running(turn, answer)
    await turn.service.shutdown()
    assert not await turn.cancel()
    [saved] = await turn.history()
    assert saved["status"] == "ERROR" and saved["content"] == CHAT_ANSWER_SERVICE_STOPPED.message


async def test_timeout_is_terminal_for_late_model_output(turn: Turn) -> None:
    answer = await turn.append()
    await _running(turn, answer, timeout=0.2)
    async with asyncio.timeout(20):
        await turn.service.wait_for(turn.question)
    assert not await turn.finish(answer)
    [saved] = await turn.history()
    assert saved["status"] == "ERROR" and saved["content"] == CHAT_ANSWER_TIMED_OUT.message


async def test_missing_final_save_is_not_a_success(turn: Turn) -> None:
    answer = await turn.append()
    run = turn.service.register(
        run_id=turn.question,
        conversation_id=turn.conversation,
        tenant_id_hash=None,
        user_id_hash=_actor(turn.api.owner).user_id_hash,
        store=turn.db,
    )
    run.message_ids["model"] = answer.id

    async def incomplete(current: ChatAnswerRun) -> None:
        current.publish("token", {"text": "合成の途中結果"})

    turn.service.start(run, incomplete, timeout_seconds=20)
    await turn.service.wait_for(turn.question)
    [saved] = await turn.history()
    assert saved["status"] == "ERROR" and saved["content"] == CHAT_ANSWER_NOT_SAVED.message
    assert not await turn.cancel()


async def test_cancel_before_any_progress_has_terminal_event(turn: Turn) -> None:
    # 最初の工程がまだ保存されていなくても、回答の状態から終端を返す。
    answer = await turn.append()
    path = f"{turn.conversation}/messages/{answer.id}/trace"
    before = await turn.client.get(path)
    assert before.status_code == 200 and before.json()["data"]["events"] == []
    assert await turn.cancel()
    response = await turn.client.get(path)
    assert response.status_code == 200
    events = response.json()["data"]["events"]
    assert events[-1]["type"] == "terminal" and events[-1]["status"] == "cancelled"
