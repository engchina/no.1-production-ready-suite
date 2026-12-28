"""実 Oracle で評価用のビュー定義の範囲とジョブの所有権を確かめる。"""

from __future__ import annotations

import os
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, contextmanager
from datetime import UTC, datetime, timedelta
from threading import Barrier, Event
from typing import Any
from unittest.mock import Mock
from uuid import uuid4

import pytest

from app.features.nl2sql.models import AllowedObjects, Nl2SqlEngine, Nl2SqlProfile
from app.features.nl2sql.oracle_adapter import OracleNl2SqlAdapter
from app.features.nl2sql.quality_evaluation_models import (
    QualityEvaluationDeterministicAnalysis,
    QualityEvaluationJobRecord,
    QualityEvaluationResult,
    QualityEvaluationStatus,
)
from app.features.nl2sql.quality_evaluation_service import QualityEvaluationService
from app.features.nl2sql.quality_evaluation_store import (
    MemoryQualityEvaluationRepository,
    OracleQualityEvaluationRepository,
)
from app.features.nl2sql.service import Nl2SqlService
from app.features.nl2sql.store import MemoryNl2SqlStore

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1", reason="実 Oracle での結合検査のみ"
)


def test_evaluation_catalog_limits_view_definitions(
    live_catalog_adapter: OracleNl2SqlAdapter, monkeypatch: pytest.MonkeyPatch
) -> None:
    adapter = live_catalog_adapter
    name = "Q" + uuid4().hex[:14].upper()
    view, unrelated = name + "A", name + "B"
    with adapter.connection() as conn, conn.cursor() as cur, ExitStack() as cleanup:
        cur.execute("SELECT USER FROM DUAL")
        owner = cur.fetchone()[0]
        # 識別子はこの検査で生成した英数字だけを使う。作成済みのものだけを逆順で破棄する。
        cur.execute(f"CREATE TABLE {name} (C NUMBER, K NUMBER)")
        cleanup.callback(cur.execute, f"DROP TABLE {name} PURGE")
        for obj, limit in ((view, 517), (unrelated, 831)):
            cur.execute(f"CREATE VIEW {obj} AS SELECT C FROM {name} WHERE K > {limit}")
            cleanup.callback(cur.execute, f"DROP VIEW {obj}")
        catalog = adapter.fetch_catalog_objects({(owner, n) for n in (name, view, unrelated)})
        by_name = {t.table_name: t for t in catalog.tables}
        definition = by_name[view].view_definition
        assert "K > 517" in definition and "K > 831" in by_name[unrelated].view_definition
        service = Nl2SqlService(store=MemoryNl2SqlStore())
        profile = service.create_profile(
            Nl2SqlProfile(
                id=name, name=name, allowed_tables=[name], allowed_views=[view, unrelated]
            )
        )
        monkeypatch.setattr(service, "get_catalog", lambda: catalog)
        allowed = service.resolve_allowed_objects(profile.id, AllowedObjects())
        projected = service._generation_schema_catalog(profile, allowed, for_model=True)
        assert projected.tables and all(not t.view_definition for t in projected.tables)
        client = Mock()
        client.generate.return_value = '{"verdict":"correct","confidence":1,"summary":"一致"}'
        monkeypatch.setattr(service, "_enterprise_ai_client", client)
        evaluation = QualityEvaluationService(
            service, repository=MemoryQualityEvaluationRepository()
        )
        sql = f"SELECT C FROM {owner}.{view}"
        evaluation._judge(
            question="番号を表示",
            expected_sql=sql,
            generated_sql=sql,
            profile_id=profile.id,
            analysis=QualityEvaluationDeterministicAnalysis(),
        )
        client.generate.assert_called_once()
        context = client.generate.call_args.kwargs["context"]
        assert definition in context and by_name[unrelated].view_definition not in context
        assert not service.evaluation_view_context(
            catalog, allowed, (f"SELECT C FROM OTHER.{view}",)
        )
        restricted = allowed.model_copy(update={"columns": {f"{owner}.{name}": ["C"]}})
        assert not service.evaluation_view_context(catalog, restricted, (sql,))


def test_job_lease_cancellation_and_result_rollback(
    live_catalog_adapter: OracleNl2SqlAdapter,
) -> None:
    adapter = live_catalog_adapter
    repo = OracleQualityEvaluationRepository(connection_factory=adapter.connection)
    job_id = uuid4().hex
    now = datetime.now(UTC)
    engine = Nl2SqlEngine.SELECT_AI
    job = QualityEvaluationJobRecord(
        job_id=job_id,
        profile_id=job_id,
        profile_name="合成評価",
        engines=[engine],
        repeat_count=1,
        cases=[],
        total_attempts=2,
        created_at=now.isoformat(),
        updated_at=now.isoformat(),
    )
    start = Barrier(2)

    def claim(worker: str) -> QualityEvaluationJobRecord | None:
        start.wait(timeout=20)
        return repo.claim_job(worker_id=worker, lease_seconds=120, job_id=job_id)

    result = QualityEvaluationResult(
        result_id=uuid4().hex,
        job_id=job_id,
        case_no=1,
        case_id="1",
        excel_row=2,
        question="番号を表示",
        expected_sql="SELECT 1 FROM DUAL",
        engine=engine,
        repetition_no=1,
        created_at=now.isoformat(),
    )
    repo.save_job(job)
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            winners = [j for j in pool.map(claim, ["a", "b"]) if j is not None]
        assert len(winners) == 1
        first = winners[0]
        expired = first.model_copy(
            update={"lease_expires_at": (now - timedelta(seconds=1)).isoformat()}
        )
        assert repo.save_job_if_worker_current(expired, worker_id=first.worker_id, attempt_no=1)
        current = repo.claim_job(worker_id="c", lease_seconds=120, job_id=job_id)
        assert current and current.attempt_no == 2
        assert (
            repo.save_job_if_worker_current(first, worker_id=first.worker_id, attempt_no=1) is None
        )
        assert not repo.save_result_if_worker_current(
            result, worker_id=first.worker_id, attempt_no=1
        )
        assert repo.save_result_if_worker_current(result, worker_id="c", attempt_no=2)
        # 同じ結果 ID の再利用を一意制約で失敗させ、別の接続で最初の結果だけを確認する。
        duplicate = result.model_copy(update={"case_no": 2})
        assert not repo.save_result_if_worker_current(duplicate, worker_id="c", attempt_no=2)
        assert repo.all_results(job_id) == [result]
        cancelled = current.model_copy(update={"status": QualityEvaluationStatus.CANCELLED})
        assert repo.save_job_if_active(cancelled)
        late = duplicate.model_copy(update={"result_id": uuid4().hex})
        assert not repo.save_result_if_worker_current(late, worker_id="c", attempt_no=2)
        assert repo.save_job_if_worker_current(current, worker_id="c", attempt_no=2) is None
        # 件数は保存した結果から数え直す（#7370）。この結果は SQL が空なので成功に数えない。
        assert repo.get_job(job_id) == cancelled.model_copy(update={"completed_attempts": 1})
        assert repo.all_results(job_id) == [result]
    finally:
        repo.delete_job(job_id)
    assert repo.get_job(job_id) is None and not repo.all_results(job_id)


def test_cancel_waits_for_result_being_saved(live_catalog_adapter: OracleNl2SqlAdapter) -> None:
    """結果の保存が確定する前に中止しても、件数は保存した結果と合う（#7370）。"""
    adapter = live_catalog_adapter
    repo = OracleQualityEvaluationRepository(connection_factory=adapter.connection)
    inserted, release = Event(), Event()

    class HeldCommit:
        """結果の INSERT の後、合図があるまで commit を待つ接続。"""

        def __init__(self, connection: Any) -> None:
            self._connection = connection

        def __getattr__(self, name: str) -> Any:
            return getattr(self._connection, name)

        def commit(self) -> None:
            inserted.set()
            assert release.wait(timeout=20)
            self._connection.commit()

    @contextmanager
    def held_connection() -> Iterator[Any]:
        with adapter.connection() as connection:
            yield HeldCommit(connection)

    slow = OracleQualityEvaluationRepository(connection_factory=held_connection)
    job_id = uuid4().hex
    now = datetime.now(UTC).isoformat()
    engine = Nl2SqlEngine.SELECT_AI
    repo.save_job(
        QualityEvaluationJobRecord(
            job_id=job_id,
            profile_id=job_id,
            profile_name="合成評価",
            engines=[engine],
            repeat_count=1,
            cases=[],
            total_attempts=2,
            created_at=now,
            updated_at=now,
        )
    )
    result = QualityEvaluationResult(
        result_id=uuid4().hex,
        job_id=job_id,
        case_no=1,
        case_id="1",
        excel_row=2,
        question="番号を表示",
        expected_sql="SELECT 1 FROM DUAL",
        generated_sql="SELECT 1 FROM DUAL",
        engine=engine,
        repetition_no=1,
        created_at=now,
    )
    try:
        current = repo.claim_job(worker_id="a", lease_seconds=120, job_id=job_id)
        assert current is not None
        cancelled = current.model_copy(update={"status": QualityEvaluationStatus.CANCELLED})
        with ThreadPoolExecutor(max_workers=2) as pool:
            try:
                saving = pool.submit(
                    slow.save_result_if_worker_current, result, worker_id="a", attempt_no=1
                )
                assert inserted.wait(timeout=20)
                cancelling = pool.submit(repo.save_job_if_active, cancelled)
                # 結果の保存が確定するまで、中止は終わらない。
                with pytest.raises(TimeoutError):
                    cancelling.result(timeout=2)
            finally:
                release.set()
            assert saving.result(timeout=20)
            assert cancelling.result(timeout=20)
        saved = repo.get_job(job_id)
        assert saved is not None and saved.status == QualityEvaluationStatus.CANCELLED
        assert (saved.completed_attempts, saved.success_count) == (1, 1)
        assert repo.all_results(job_id) == [result]
    finally:
        repo.delete_job(job_id)
