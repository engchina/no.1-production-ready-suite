"""品質評価を同時に始めても、同時に動かす数の上限を超えないことを実 Oracle で確かめる（#7608）。

未到達なら oracle_db fixture が skip する（CI の実 Oracle の job は skip を失敗にする）。
"""

from __future__ import annotations

import asyncio
from uuid import uuid4

import pytest

from app.rag.evaluation_jobs import (
    EvaluationJobLimitError,
    EvaluationJobOutcome,
    EvaluationJobService,
    EvaluationProgressCallback,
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
