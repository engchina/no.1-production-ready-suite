"""DB 構造の再取得の失敗は「実行中」に残さず、1 つの対象の失敗で全体を止めない（#7793・#7794）。"""

from __future__ import annotations

from contextlib import contextmanager
from typing import Any

import oracledb
import pytest
from test_nl2sql_incremental_state import _incremental_service, _RefreshAdapter, _table

from app.features.nl2sql.incremental_store import (
    MemoryIncrementalNl2SqlRepository,
    OracleIncrementalNl2SqlRepository,
)
from app.features.nl2sql.models import (
    SchemaCatalog,
    SchemaRefreshJob,
    SchemaRefreshJobStatus,
    SchemaRefreshMode,
    SchemaRefreshTargetObject,
)
from app.features.nl2sql.service import Nl2SqlService

_KEYS = {("APP", "A"), ("APP", "B")}


def _service(
    repository: MemoryIncrementalNl2SqlRepository, monkeypatch: pytest.MonkeyPatch
) -> Nl2SqlService:
    MemoryIncrementalNl2SqlRepository.apply_schema_refresh(
        repository,
        catalog=SchemaCatalog(refreshed_at="before", tables=[]),
        manifest={},
        changed_keys=set(),
        deleted_keys=set(),
    )
    service = _incremental_service(repository)
    adapter = _RefreshAdapter(
        dict.fromkeys(_KEYS, "v1"),
        SchemaCatalog(refreshed_at="after", tables=[_table("A"), _table("B")]),
    )
    monkeypatch.setattr(service, "_oracle_adapter", adapter)
    monkeypatch.setattr(service, "_use_oracle_runtime", lambda: True)
    return service


def _targets(*names: str) -> list[SchemaRefreshTargetObject]:
    return [SchemaRefreshTargetObject(owner="APP", object_name=name) for name in names]


def test_failure_is_recorded_even_when_the_job_is_too_large_to_save(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class Repository(MemoryIncrementalNl2SqlRepository):
        def save_refresh_job(
            self, job: SchemaRefreshJob, *, expected_owner: SchemaRefreshJob | None = None
        ) -> SchemaRefreshJob:
            if len(job.model_dump_json()) > 8192:
                raise RuntimeError("ORA-03146")
            return super().save_refresh_job(job, expected_owner=expected_owner)

    service = _service(Repository(seed_default=False), monkeypatch)
    job = service.start_schema_refresh_job(
        dispatch=False,
        mode=SchemaRefreshMode.TARGETED,
        target_objects=_targets(*(f"T{index}" for index in range(120))),
    )

    assert service._run_schema_refresh_job(job.job_id) is False

    saved = service.get_schema_refresh_job(job.job_id)
    assert saved is not None
    assert (saved.status, saved.error_code) == (
        SchemaRefreshJobStatus.ERROR,
        "schema_refresh_failed",
    )
    assert saved.lease_expires_at is None and saved.finished_at


def test_job_names_the_failed_object_and_counts_the_saved_ones(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class Repository(MemoryIncrementalNl2SqlRepository):
        def apply_schema_refresh(self, **kwargs: Any) -> Any:
            kwargs["on_object_failed"](("APP", "B"), RuntimeError("ORA-12899: 値が大きすぎます"))
            return super().apply_schema_refresh(**kwargs)

    repository = Repository(seed_default=False)
    service = _service(repository, monkeypatch)

    warnings = service._refresh_metadata_targets(_targets("A", "B"))

    assert warnings == [
        "選んだ表を取り直せませんでした（保存済みの情報を表示します）: APP.B",
    ]
    job = repository._refresh_jobs.popitem()[1]
    assert (job.status, job.error_code) == (
        SchemaRefreshJobStatus.ERROR,
        "schema_refresh_objects_failed",
    )
    assert [(item.owner, item.object_name) for item in job.failed_objects] == [("APP", "B")]
    assert job.changed_objects == 1


class _Database:
    """`B` の INSERT だけが失敗する接続。"""

    def __init__(self, error: Exception) -> None:
        self.error = error
        self.calls: list[str] = []
        self.commits = self.rollbacks = 0

    @contextmanager
    def connection(self) -> Any:
        yield self

    cursor = connection

    def execute(self, sql: str, binds: Any = None) -> None:
        name = (binds or {}).get("object_name", "")
        self.calls.append(f"{sql.split(' (')[0]} {name}".strip())
        if sql.startswith("INSERT INTO NL2SQL_SCHEMA_OBJECTS") and name == "B":
            raise self.error

    def fetchone(self) -> Any:
        return (1, 0, "", 0, 0, "", 0)

    def commit(self) -> None:
        self.commits += 1

    def rollback(self) -> None:
        self.rollbacks += 1


def _apply(database: _Database, **options: Any) -> None:
    OracleIncrementalNl2SqlRepository(connection_factory=database.connection).apply_schema_refresh(
        catalog=SchemaCatalog(refreshed_at="after", tables=[_table("A"), _table("B"), _table("C")]),
        manifest={},
        changed_keys={*_KEYS, ("APP", "C")},
        deleted_keys=set(),
        **options,
    )


def test_oracle_rolls_back_only_the_failed_object() -> None:
    database = _Database(oracledb.DatabaseError("ORA-12899"))
    failed: list[tuple[str, str]] = []

    _apply(database, on_object_failed=lambda key, _exc: failed.append(key))

    assert failed == [("APP", "B")]
    index = database.calls.index("INSERT INTO NL2SQL_SCHEMA_OBJECTS B")
    assert database.calls[index + 1] == "ROLLBACK TO SAVEPOINT NL2SQL_SCHEMA_OBJECT"
    assert "INSERT INTO NL2SQL_SCHEMA_OBJECTS C" in database.calls[index:]
    assert (database.commits, database.rollbacks) == (1, 0)


@pytest.mark.parametrize(
    ("error", "options"),
    [
        (oracledb.OperationalError("DPY-4011"), {"on_object_failed": lambda *_args: None}),
        (oracledb.DatabaseError("ORA-12899"), {}),
    ],
    ids=["connection-lost", "without-callback"],
)
def test_oracle_rolls_back_everything(error: Exception, options: dict[str, Any]) -> None:
    database = _Database(error)

    with pytest.raises(type(error)):
        _apply(database, **options)

    assert (database.commits, database.rollbacks) == (0, 1)
