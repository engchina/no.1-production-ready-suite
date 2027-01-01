"""品質評価を同時に始めても、同時に動かす数の上限を超えないことを実 Oracle で確かめる（#7608）。

未到達なら oracle_db fixture が skip する（CI の実 Oracle の job は skip を失敗にする）。
"""

from __future__ import annotations

import asyncio
import threading
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

import pytest

from app.clients import oracle as oracle_module
from app.clients.oracle import OracleClient
from app.rag.evaluation import EvaluationProgressCallback
from app.rag.evaluation_jobs import (
    EvaluationJobLimitError,
    EvaluationJobOutcome,
    EvaluationJobRecord,
    EvaluationJobService,
    OracleEvaluationJobStore,
)
from tests import _oracle_test_db

pytestmark = pytest.mark.usefixtures("oracle_db")


def _running() -> int:
    with _oracle_test_db._schema_connection() as connection:
        cursor = connection.cursor()
        cursor.execute("SELECT COUNT(*) FROM rag_evaluation_jobs WHERE status = 'RUNNING'")
        return int(cursor.fetchone()[0])


@pytest.mark.parametrize("processes", [1, 2])
@pytest.mark.parametrize(("already_running", "starters"), [(1, 2), (0, 4)])
async def test_simultaneous_starts_do_not_exceed_the_limit(
    already_running: int, starters: int, processes: int
) -> None:
    limit = _running() + 2
    stop = asyncio.Event()
    job_ids: list[str] = []
    # サービスを分けて、複数のプロセスの代わりにする。
    services = [
        EvaluationJobService(OracleEvaluationJobStore(), max_running=limit)
        for _ in range(processes)
    ]

    async def executor(_progress: EvaluationProgressCallback) -> EvaluationJobOutcome:
        await stop.wait()
        return EvaluationJobOutcome(result={})

    async def start(index: int) -> None:
        job_id = f"pytest-{uuid4().hex}"
        job_ids.append(job_id)
        await services[index % processes].submit(
            kind="run", total_cases=1, time_limit_seconds=60, executor=executor, job_id=job_id
        )

    try:
        for _ in range(10):
            stop.clear()
            for index in range(already_running):
                await start(index)
            results = await asyncio.gather(
                *(start(index) for index in range(starters)), return_exceptions=True
            )
            refused = [result for result in results if result is not None]
            assert all(isinstance(result, EvaluationJobLimitError) for result in refused), refused
            assert starters - len(refused) == 2 - already_running
            assert _running() == limit
            stop.set()
            await asyncio.gather(
                *(service.wait_for(job_id) for service in services for job_id in job_ids)
            )
    finally:
        stop.set()
        await asyncio.gather(
            *(service.wait_for(job_id) for service in services for job_id in job_ids)
        )
        with _oracle_test_db._schema_connection() as connection:
            connection.cursor().executemany(
                "DELETE FROM rag_evaluation_jobs WHERE job_id = :1", [(i,) for i in job_ids]
            )
            connection.commit()


async def test_starting_waits_for_another_start_but_running_jobs_do_not() -> None:
    """開始どうしは 1 件ずつ。実行中の評価の heartbeat・進捗・完了は、開始の途中でも待たない。"""
    client = OracleClient()
    store = OracleEvaluationJobStore(client)
    job_ids = [f"pytest-{uuid4().hex}" for _ in range(2)]
    records = [
        EvaluationJobRecord(
            job_id=job_id,
            kind="run",
            status="RUNNING",
            total_cases=1,
            time_limit_seconds=60,
            created_at=datetime.now(UTC),
            lease_owner="pytest-worker",
        )
        for job_id in job_ids
    ]
    assert await store.create(records[0])
    limit = _running() + 1
    started, finish = threading.Event(), threading.Event()

    def start_in_progress(connection: Any) -> None:
        oracle_module._serialize_evaluation_start(connection)
        started.set()
        assert finish.wait(30)

    holding = asyncio.create_task(client._run_transaction(start_in_progress))
    try:
        assert await asyncio.to_thread(started.wait, 30)
        starting = asyncio.create_task(store.create(records[1], max_running=limit))
        async with asyncio.timeout(10):
            assert await store.heartbeat(job_ids[0], lease_owner="pytest-worker")
            assert await store.update_progress(
                job_ids[0], lease_owner="pytest-worker", completed_cases=0, current_case_id="c1"
            )
            assert await store.finish(
                job_ids[0],
                lease_owner="pytest-worker",
                status="SUCCEEDED",
                result={},
                error_message=None,
                evaluation_run_id=None,
            )
        done, _ = await asyncio.wait({starting}, timeout=1)
        finish.set()
        assert await starting
        assert not done
        # 1 つずつにするための行は残らない。
        assert _running() == limit - 1
    finally:
        finish.set()
        await holding
        with _oracle_test_db._schema_connection() as connection:
            connection.cursor().executemany(
                "DELETE FROM rag_evaluation_jobs WHERE job_id = :1", [(i,) for i in job_ids]
            )
            connection.commit()
