"""過去の品質評価の削除（D-7494）のテスト。内容はすべて合成の値。

- 消せるのは、見える評価のうち実行した本人と system_admin だけ。実行中は中止してから消す。
- 結果・ケースの結果・結果の記録と、ほかの評価が使っていないアップロードした Excel も消える。
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Iterator
from dataclasses import replace
from datetime import UTC, datetime
from uuid import uuid4

import httpx
import pytest

from app.clients.evaluation_workbook_store import OracleEvaluationWorkbookStore, SourceWorkbookRow
from app.clients.oracle import OracleClient
from app.main import app
from app.rag import evaluation_jobs
from app.rag.evaluation_jobs import (
    EvaluationJobRecord,
    EvaluationJobService,
    EvaluationJobViewer,
    MemoryEvaluationJobStore,
    OracleEvaluationJobStore,
    set_evaluation_job_service,
)
from app.rag.evaluation_source_workbooks import (
    EvaluationSourceWorkbookService,
    MemoryEvaluationSourceWorkbookStore,
    set_evaluation_source_workbook_service,
)
from app.schemas.evaluation import EvaluationCaseResult
from app.security.audit_events import AUDIT_EVENTS
from app.security.permissions import MENU_EVALUATION, permission_for_route
from tests import _oracle_test_db
from tests.support import TEST_REQUEST_HEADERS

_TENANT = "t" * 64
_OWNER = "o" * 64
_LEASE = "pytest-worker"
_PATH = "/api/evaluation/jobs/job-a"


def _viewer(
    user: str = _OWNER, *, admin: bool = False, visible: bool = True
) -> EvaluationJobViewer:
    return EvaluationJobViewer(
        tenant_id_hash=_TENANT,
        user_id_hash=user,
        all_users_visible=admin,
        allowed_search_answer_profile_ids=frozenset({"profile-a"} if visible else ()),
    )


def _record(job_id: str, workbook_id: str | None = None) -> EvaluationJobRecord:
    return EvaluationJobRecord(
        job_id=job_id,
        kind="run",
        status="RUNNING",
        total_cases=1,
        time_limit_seconds=3600,
        created_at=datetime.now(UTC),
        tenant_id_hash=_TENANT,
        user_id_hash=_OWNER,
        lease_owner=_LEASE,
        search_answer_profile_id="profile-a",
        source_workbook_id=workbook_id,
    )


class _Storage:
    """保存先の代わり（消したファイルを記録する）。"""

    def __init__(self) -> None:
        self.deleted: list[str] = []
        self.fail = False

    async def put(self, key: str, data: bytes, content_type: str) -> str:
        return key

    async def get(self, key: str) -> bytes:
        return b""

    async def delete(self, key: str) -> bool:
        if self.fail:
            raise RuntimeError("保存先の障害")
        self.deleted.append(key)
        return True


@pytest.fixture
def store() -> Iterator[MemoryEvaluationJobStore]:
    installed = MemoryEvaluationJobStore()
    set_evaluation_job_service(EvaluationJobService(installed, worker_id=_LEASE))
    yield installed
    set_evaluation_job_service(None)


@pytest.fixture
def storage() -> Iterator[_Storage]:
    installed = _Storage()
    set_evaluation_source_workbook_service(
        EvaluationSourceWorkbookService(MemoryEvaluationSourceWorkbookStore(), storage=installed)
    )
    yield installed
    set_evaluation_source_workbook_service(None)


@pytest.fixture
async def client(
    store: MemoryEvaluationJobStore, storage: _Storage
) -> AsyncIterator[httpx.AsyncClient]:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
        headers=TEST_REQUEST_HEADERS,
    ) as http:
        yield http


def _as(monkeypatch: pytest.MonkeyPatch, viewer: EvaluationJobViewer) -> None:
    monkeypatch.setattr(evaluation_jobs, "current_evaluation_job_viewer", lambda: viewer)


@pytest.mark.parametrize(
    ("viewer", "status"),
    [
        (_viewer(), 200),
        (_viewer("x" * 64, admin=True), 200),
        (_viewer("x" * 64), 403),
        (_viewer("x" * 64, visible=False), 404),
        (_viewer(visible=False), 404),
    ],
    ids=["owner", "system-admin", "other", "other-hidden", "owner-lost-profile"],
)
async def test_only_the_owner_and_system_admin_can_delete(
    client: httpx.AsyncClient,
    store: MemoryEvaluationJobStore,
    monkeypatch: pytest.MonkeyPatch,
    viewer: EvaluationJobViewer,
    status: int,
) -> None:
    await store.create(_record("job-a"))
    await store.cancel("job-a", error_message="合成の中止")
    _as(monkeypatch, viewer)

    response = await client.delete(_PATH)
    assert response.status_code == status
    remains = await store.get("job-a", viewer=_viewer(admin=True)) is not None
    assert remains is (status != 200)


async def test_running_evaluation_must_be_cancelled_first(
    client: httpx.AsyncClient, store: MemoryEvaluationJobStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    await store.create(_record("job-a"))
    _as(monkeypatch, _viewer())
    assert (await client.delete(_PATH)).status_code == 409
    await store.cancel("job-a", error_message="合成の中止")
    assert (await client.delete(_PATH)).status_code == 200
    assert (await client.get(_PATH)).status_code == 404
    assert (await client.delete(_PATH)).status_code == 404


@pytest.mark.parametrize("storage_fails", [False, True])
async def test_system_admin_deletes_the_workbook_of_the_owner(
    client: httpx.AsyncClient,
    store: MemoryEvaluationJobStore,
    storage: _Storage,
    monkeypatch: pytest.MonkeyPatch,
    storage_fails: bool,
) -> None:
    """Excel は実行した利用者のものを消す。保存先の障害では、評価の削除は成功のままにする。"""
    workbooks = MemoryEvaluationSourceWorkbookStore()
    set_evaluation_source_workbook_service(
        EvaluationSourceWorkbookService(workbooks, storage=storage)
    )
    await workbooks.create(_workbook("book-a"))
    await store.create(_record("job-a", "book-a"))
    await store.cancel("job-a", error_message="合成の中止")
    storage.fail = storage_fails
    _as(monkeypatch, _viewer("x" * 64, admin=True))

    response = await client.delete(_PATH)
    assert response.status_code == 200
    path = "evaluation-workbooks/book-a/source.xlsx"
    assert storage.deleted == ([] if storage_fails else [path])
    # 一緒に消したときだけ ID を返す（画面が検証済みの Excel を外す）。
    assert response.json()["data"] == {
        "deleted_source_workbook_id": None if storage_fails else "book-a"
    }
    if storage_fails:
        # 行を戻すので、保存先が直れば、残ったファイルを後から消せる。
        storage.fail = False
        rows = await workbooks.list_unused(
            tenant_id_hash=_TENANT, user_id_hash=_OWNER, older_than_hours=0
        )
        assert [row.workbook_id for row in rows] == ["book-a"]
        service = EvaluationSourceWorkbookService(workbooks, storage=storage)
        assert await service.delete_released("book-a", owner=(_TENANT, _OWNER))
        assert storage.deleted == [path]


async def test_workbook_used_by_another_evaluation_is_kept(
    client: httpx.AsyncClient,
    store: MemoryEvaluationJobStore,
    storage: _Storage,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    workbooks = MemoryEvaluationSourceWorkbookStore()
    set_evaluation_source_workbook_service(
        EvaluationSourceWorkbookService(workbooks, storage=storage)
    )
    await workbooks.create(_workbook("book-a"))
    for job_id in ("job-a", "job-b"):
        await store.create(_record(job_id, "book-a"))
        await store.cancel(job_id, error_message="合成の中止")
    _as(monkeypatch, _viewer())

    first = await client.delete(_PATH)
    assert first.json()["data"] == {"deleted_source_workbook_id": None}
    assert storage.deleted == []
    second = await client.delete("/api/evaluation/jobs/job-b")
    assert second.json()["data"] == {"deleted_source_workbook_id": "book-a"}
    assert len(storage.deleted) == 1


def test_delete_has_a_permission_and_an_audit_event() -> None:
    route = ("DELETE", "/evaluation/jobs/{job_id}")
    assert permission_for_route(*route) == frozenset({MENU_EVALUATION})
    assert route in AUDIT_EVENTS


# ---- 実 Oracle ----


def _workbook(workbook_id: str) -> SourceWorkbookRow:
    return SourceWorkbookRow(
        workbook_id=workbook_id,
        tenant_id_hash=_TENANT,
        user_id_hash=_OWNER,
        file_name="合成の評価 A.xlsx",
        content_sha256=uuid4().hex,
        byte_size=10,
        object_storage_path=f"evaluation-workbooks/{workbook_id}/source.xlsx",
        created_at=datetime.now(UTC),
    )


def _count(table: str, column: str, value: str) -> int:
    with _oracle_test_db._schema_connection() as connection:
        cursor = connection.cursor()
        cursor.execute(f"SELECT COUNT(*) FROM {table} WHERE {column} = :id", {"id": value})
        return int(cursor.fetchone()[0])


async def test_oracle_delete_removes_results_and_keeps_a_shared_workbook(oracle_db: None) -> None:
    client = OracleClient()
    jobs = OracleEvaluationJobStore()
    storage = _Storage()
    books = OracleEvaluationWorkbookStore()
    workbooks = EvaluationSourceWorkbookService(books, storage=storage)
    book_id = uuid4().hex
    first, second = (f"pytest-{uuid4().hex}" for _ in range(2))
    run_id = await client.save_evaluation_artifact(
        {"tenant_id_hash": _TENANT, "result_summary": {"case_count": 1}, "passed": True}
    )
    await books.create(_workbook(book_id))
    try:
        for job_id in (first, second):
            await jobs.create(replace(_record(job_id), source_workbook_id=book_id))
        await jobs.save_case_result(
            first,
            lease_owner=_LEASE,
            case_index=0,
            case_id="row-2",
            search_answer_profile_id="profile-a",
            result=EvaluationCaseResult(
                case_id="row-2", trace_id="trace-a", elapsed_ms=1.0
            ).model_dump(mode="json"),
        )
        assert not await jobs.delete(first)
        await jobs.finish(
            first,
            lease_owner=_LEASE,
            status="SUCCEEDED",
            result={"case_count": 1},
            evaluation_run_id=run_id,
            error_message=None,
        )
        assert _count("rag_evaluation_job_case_results", "job_id", first) == 1

        assert await jobs.delete(first)
        assert not await jobs.delete(first)
        for table, column, value in (
            ("rag_evaluation_jobs", "job_id", first),
            ("rag_evaluation_job_case_results", "job_id", first),
            ("rag_evaluation_runs", "evaluation_run_id", run_id),
        ):
            assert _count(table, column, value) == 0, table
        assert _count("rag_evaluation_jobs", "job_id", second) == 1

        # 2 つ目の評価が使っている間は Excel を残す。
        owner = (_TENANT, _OWNER)
        assert not await workbooks.delete_released(book_id, owner=owner)
        await jobs.cancel(second, error_message="合成の中止")
        assert await jobs.delete(second)
        assert await workbooks.delete_released(book_id, owner=owner)
        assert len(storage.deleted) == 1
    finally:
        with _oracle_test_db._schema_connection() as connection:
            cursor = connection.cursor()
            for job_id in (first, second):
                cursor.execute("DELETE FROM rag_evaluation_jobs WHERE job_id = :id", {"id": job_id})
            cursor.execute(
                "DELETE FROM rag_evaluation_runs WHERE evaluation_run_id = :id", {"id": run_id}
            )
            cursor.execute(
                "DELETE FROM rag_evaluation_source_workbooks WHERE workbook_id = :id",
                {"id": book_id},
            )
            connection.commit()
