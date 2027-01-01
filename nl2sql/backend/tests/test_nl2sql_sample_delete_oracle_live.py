"""実 Oracle AI Database で、サンプルを 1 種類消しても、ほかの表が DB 構造の一覧に残るか（#7705）。

通常 CI では実行しない。`NL2SQL_RUN_ORACLE_INTEGRATION=1` の明示指定時だけ、サンプル 2 種類と一意な
名前の表を作り、片方を消した前後の一覧を比べる。最後にサンプルと表を消す。LLM は呼ばない。
"""

from __future__ import annotations

import os
from typing import Literal
from uuid import uuid4

import pytest
from test_nl2sql_incremental_state import _incremental_service

from app.features.nl2sql import ontology_semantic_build
from app.features.nl2sql.incremental_store import OracleIncrementalNl2SqlRepository
from app.features.nl2sql.models import (
    SampleDataMutationData,
    SampleDataMutationRequest,
    SampleDataset,
    SchemaRefreshJobStatus,
)
from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter
from app.features.nl2sql.sample_datasets import SAMPLE_DATA_CONFIRMATION, SAMPLE_DATASETS
from app.settings import get_settings

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1",
    reason="NL2SQL_RUN_ORACLE_INTEGRATION=1 の明示指定が必要です。",
)


@pytest.mark.parametrize(
    ("deleted", "kept"),
    [
        (SampleDataset.INQUIRIES, SampleDataset.HR),
        (SampleDataset.HR, SampleDataset.INQUIRIES),
    ],
)
def test_deleting_one_sample_keeps_the_other_tables_in_the_catalog(
    deleted: SampleDataset,
    kept: SampleDataset,
    live_catalog_adapter: OracleNl2SqlAdapter,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = get_settings()
    monkeypatch.setattr(settings, "nl2sql_runtime_mode", "oracle")
    monkeypatch.setattr(settings, "nl2sql_schema_refresh_worker_mode", "external")
    monkeypatch.setattr(
        ontology_semantic_build, "rebuild_changed_profiles", lambda *_args, **_kwargs: None
    )
    repository = OracleIncrementalNl2SqlRepository(
        connection_factory=live_catalog_adapter.state_connection
    )
    # プロセスの中の一覧は、起動の直後と同じ空のまま使う。
    service = _incremental_service(repository)
    service._oracle_adapter = live_catalog_adapter

    def refresh(job_id: str) -> None:
        assert job_id and service._run_schema_refresh_job(job_id)
        job = repository.get_refresh_job(job_id)
        assert job is not None and job.status == SchemaRefreshJobStatus.DONE, job

    def request(dataset: SampleDataset) -> SampleDataMutationRequest:
        return SampleDataMutationRequest(dataset=dataset, confirmation=SAMPLE_DATA_CONFIRMATION)

    def delete(dataset: SampleDataset) -> SampleDataMutationData:
        result = service.delete_sample_data(request(dataset))
        assert result.executed, result.warnings
        return result

    def sync_table(expected_state: Literal["present", "absent"]) -> None:
        target = service._schema_refresh_target_for_object_name(
            name, object_type="table", expected_state=expected_state
        )
        assert target is not None
        sync = service._submit_schema_refresh_after_admin_mutation(
            target_objects=[target], source="test"
        )
        refresh(sync.job_id)

    for dataset in (deleted, kept):
        info = service.sample_data_info(dataset)
        if info.imported_objects or info.conflicting_objects:
            # 最後に DROP するので、元からある表を消さない。
            pytest.fail(f"サンプル（{dataset.value}）の無いスキーマで流してください。")
    name = "T7705_" + uuid4().hex[:12].upper()
    with live_catalog_adapter.connection() as connection, connection.cursor() as cursor:
        cursor.execute(f"CREATE TABLE {name} (ID NUMBER)")
    try:
        for dataset in (deleted, kept):
            imported = service.import_sample_data(request(dataset))
            assert imported.executed, imported.warnings
            refresh(imported.schema_refresh_job_id)
        sync_table("present")
        before = {(t.owner, t.table_name): t for t in repository.load_catalog().tables}
        names = {key[1] for key in before}
        assert {name, *SAMPLE_DATASETS[deleted].objects, *SAMPLE_DATASETS[kept].objects} <= names

        refresh(delete(deleted).schema_refresh_job_id)

        after = {(t.owner, t.table_name): t for t in repository.load_catalog().tables}
        gone = set(SAMPLE_DATASETS[deleted].objects)
        assert after == {key: table for key, table in before.items() if key[1] not in gone}

        # 表が既に無いときも、差分同期の job を出して成功する。
        refresh(delete(deleted).schema_refresh_job_id)
        assert after == {(t.owner, t.table_name): t for t in repository.load_catalog().tables}
    finally:
        # 先に DB から全部消す。一覧の同期が失敗しても、表とサンプルを残さない。
        with live_catalog_adapter.connection() as connection, connection.cursor() as cursor:
            cursor.execute(f"DROP TABLE {name} PURGE")
        for dataset in (deleted, kept):
            service.delete_sample_data(request(dataset))
        # 待ちの job に対象が足されるので、1 回の同期で全部が一覧から消える。
        sync_table("absent")
