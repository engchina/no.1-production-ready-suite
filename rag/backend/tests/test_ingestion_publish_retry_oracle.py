"""再取込の中断と切替失敗を同じ候補で検査する。"""

from collections.abc import Mapping
from datetime import UTC, datetime
from uuid import uuid4

import pytest

from app.clients import oracle
from app.clients.recipe_version_log import INSERT_RECIPE_VERSION_LOG_SQL
from app.schemas.document import IngestionJobStatus
from tests.test_ingestion_attempt_fence_oracle import _running_job_reclaimed_by_same_worker
from tests.test_recipe_activation_baseline_oracle import _new_document
from tests.test_reingest_keeps_served_output_oracle import _chunk_set


@pytest.mark.usefixtures("oracle_db")
async def test_reclaimed_job_rolls_back_failed_publication_and_retries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = oracle.OracleClient()
    reader = oracle.OracleClient()
    suffix = uuid4().hex[:12]
    document, recipe = await _new_document(client, suffix)
    old, new = f"prev_{suffix}", f"next_{suffix}"
    try:
        await _chunk_set(client, document, recipe, old, f"orig_{suffix}")
        await client.activate_recipe_chunk_set(
            recipe_id=recipe,
            chunk_set_id=old,
            expected_base_chunk_set_id=None,
            extraction_recipe_id=f"orig_{suffix}",
        )
        [original] = await reader.list_chunk_set_chunks(old)
        await _chunk_set(client, document, recipe, new, f"retry_{suffix}")
        [candidate] = await reader.list_chunk_set_chunks(new)
        # 他のテストの稼働中ジョブには触れず、当該ジョブだけを再取得する。
        stale, current = await _running_job_reclaimed_by_same_worker(client, document, suffix)

        async def publish(attempt: oracle.IngestionJobFence) -> None:
            await client.activate_recipe_chunk_set(
                recipe_id=recipe,
                chunk_set_id=new,
                expected_base_chunk_set_id=old,
                extraction_recipe_id=f"retry_{suffix}",
                job_fence=attempt,
            )

        with pytest.raises(oracle.RecipeActivationFencedError):
            await publish(stale)

        execute = oracle._execute

        def interrupt(
            connection: oracle.OracleConnectionProtocol,
            statement: str,
            binds: Mapping[str, object],
            *,
            input_sizes: Mapping[str, object] | None = None,
        ) -> None:
            execute(connection, statement, binds, input_sizes=input_sizes)
            if statement == INSERT_RECIPE_VERSION_LOG_SQL:
                raise RuntimeError("履歴追加直後に中断")

        with monkeypatch.context() as patch:
            patch.setattr(oracle, "_execute", interrupt)
            with pytest.raises(RuntimeError, match="履歴追加直後に中断"):
                await publish(current)
        [initial] = await reader.list_recipe_version_log(document, recipe)
        assert initial["chunk_set_id"] == old
        assert await reader.retrievable_chunk(document, original.chunk_id) is not None
        assert await reader.retrievable_chunk(document, candidate.chunk_id) is None

        await publish(current)
        finished = await client.transition_ingestion_job(
            current.job_id,
            from_statuses=(IngestionJobStatus.RUNNING,),
            to_status=IngestionJobStatus.SUCCEEDED,
            finished_at=datetime.now(UTC),
            fence=current,
        )
        assert finished is not None and finished.status == IngestionJobStatus.SUCCEEDED
        latest, prior = await reader.list_recipe_version_log(document, recipe)
        assert latest["job_id"] == current.job_id and latest["chunk_set_id"] == new
        assert latest["parent_chunk_set_id"] == old and prior["log_id"] == initial["log_id"]
        assert await reader.retrievable_chunk(document, original.chunk_id) is None
        assert await reader.retrievable_chunk(document, candidate.chunk_id) is not None
    finally:
        for job in await client.list_document_ingestion_jobs(document):
            await client.transition_ingestion_job(
                job.id,
                from_statuses=(IngestionJobStatus.QUEUED, IngestionJobStatus.RUNNING),
                to_status=IngestionJobStatus.CANCELLED,
            )
        await client.delete_document(document)
