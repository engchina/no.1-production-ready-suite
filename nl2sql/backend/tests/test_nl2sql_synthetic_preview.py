"""確認・再送・認可・破棄の境界。Oracle transaction は live test でも検証する。"""

import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from typing import Any, cast
from unittest.mock import Mock

import pytest
from fastapi import HTTPException
from test_nl2sql_synthetic_runs import actor, request
from test_nl2sql_synthetic_runs import service as service_fixture

from app.features.nl2sql.synthetic_models import SyntheticRun, SyntheticTarget
from app.features.nl2sql.synthetic_preview import (
    INTERRUPTED_MESSAGE,
    SyntheticPreview,
    ordered_tables,
    primary_key_seed,
    reject_mismatched_char_references,
)
from app.settings import Settings

service = service_fixture


def ready(service: Any, **updates: Any) -> SyntheticRun:
    run: SyntheticRun = service.create(request(), actor())
    run.status, run.review_status = "completed", "ready"
    run.finished_at = datetime.now(UTC).isoformat()
    run.staging = {"APP.T": {"name": "APP.NL2SQL_SP_FIXTURE", "checksum": "digest", "count": 1}}
    for key, value in updates.items():
        setattr(run, key, value)
    assert service.store.save(run)
    return run


def test_new_runs_cannot_opt_out_of_preview(service: Any) -> None:
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        request(preview=False)
    run: SyntheticRun = service.create(request(), actor())
    assert run.preview and run.review_status == "pending"
    assert "staging" not in run.public()


def test_generation_only_uses_persisted_staging_targets(service: Any) -> None:
    run: SyntheticRun = service.create(request(), actor())
    run.status = "running"
    service.store.save(run)
    service.execute(run.run_id)
    called = service.adapter.generate_synthetic_data.call_args.kwargs
    assert called["staging"] is True
    assert called["table_name"].startswith("APP.NL2SQL_SP_")
    assert called["table_name"] == service.store.get(run.run_id).staging["APP.T"]["name"]
    assert called["table_name"] != "APP.T"


def test_apply_requires_preview_confirmation_and_is_idempotent(
    service: Any, monkeypatch: Any
) -> None:
    run = ready(service)
    insert = Mock()
    monkeypatch.setattr(service.preview, "apply", insert)
    for confirmation, previews in [
        ("wrong", {"APP.T": "digest"}),
        ("APP.T", {}),
        ("APP.T", {"APP.T": "old"}),
    ]:
        with pytest.raises(HTTPException):
            service.review(run.run_id, actor(), confirmation=confirmation, previews=previews)
        insert.assert_not_called()
    first = service.review(run.run_id, actor(), confirmation="APP.T", previews={"APP.T": "digest"})
    again = service.review(run.run_id, actor(), confirmation="APP.T", previews={"APP.T": "digest"})
    assert first.review_status == again.review_status == "applied"
    assert first.applied_at == again.applied_at
    insert.assert_called_once()
    service.adapter.generate_synthetic_data.assert_not_called()
    with pytest.raises(HTTPException):
        service.review(run.run_id, actor(), discard=True)


@pytest.mark.parametrize(
    "updates",
    [
        {"status": "running"},
        {"status": "partial"},
        {"review_status": "discarded"},
        {"preview": False},
        {"finished_at": (datetime.now(UTC) - timedelta(hours=25)).isoformat()},
    ],
)
def test_invalid_states_never_apply(service: Any, monkeypatch: Any, updates: Any) -> None:
    run = ready(service, **updates)
    insert = Mock()
    monkeypatch.setattr(service.preview, "apply", insert)
    with pytest.raises(HTTPException):
        service.review(run.run_id, actor(), confirmation="APP.T", previews={"APP.T": "digest"})
    insert.assert_not_called()


def test_review_reauthorizes_owner_and_profile(service: Any, monkeypatch: Any) -> None:
    run = ready(service)
    insert = Mock()
    monkeypatch.setattr(service.preview, "apply", insert)
    with pytest.raises(HTTPException) as error:
        service.review(
            run.run_id, actor("another"), confirmation="APP.T", previews={"APP.T": "digest"}
        )
    assert error.value.status_code == 404
    current = service.store.get(run.run_id)
    current.request["profile_id"] = "revoked"
    service.store.save(current)
    with pytest.raises(HTTPException) as error:
        service.review(run.run_id, actor(), confirmation="APP.T", previews={"APP.T": "digest"})
    assert error.value.status_code == 403
    insert.assert_not_called()


def test_apply_failure_keeps_ready_receipt(service: Any, monkeypatch: Any) -> None:
    run = ready(service)
    monkeypatch.setattr(service.preview, "apply", Mock(side_effect=RuntimeError("constraint")))
    with pytest.raises(HTTPException):
        service.review(run.run_id, actor(), confirmation="APP.T", previews={"APP.T": "digest"})
    assert service.store.get(run.run_id).review_status == "ready"
    assert service.store.get(run.run_id).applied_at is None


def test_discard_retries_cleanup_without_purging_receipt(service: Any, monkeypatch: Any) -> None:
    run = ready(service)
    cleanup = Mock(side_effect=RuntimeError("unavailable"))
    monkeypatch.setattr(service.preview, "cleanup", cleanup)
    assert service.review(run.run_id, actor(), discard=True).review_status == "discarded"
    assert service.store.get(run.run_id).staging
    old = service.store.get(run.run_id)
    old.finished_at = (datetime.now(UTC) - timedelta(hours=25)).isoformat()
    service.store.save(old)
    cleanup.side_effect = None
    service.tick()
    # 一時表だけを片付け、生成の記録は残す（#3235）。
    kept = service.store.get(run.run_id)
    assert kept is not None and kept.staging == {} and kept.review_status == "discarded"
    assert service.store.list_cleanup_candidates(service.context) == []
    service.adapter.generate_synthetic_data.assert_not_called()


def test_review_window_expiry_keeps_record_read_only(service: Any, monkeypatch: Any) -> None:
    """確認用データの期間（24 時間）を過ぎた記録は残し、適用・破棄だけを断る（#3235）。"""
    run = ready(service, finished_at=(datetime.now(UTC) - timedelta(hours=25)).isoformat())
    insert = Mock()
    monkeypatch.setattr(service.preview, "apply", insert)
    for kwargs in (
        {"confirmation": "APP.T", "previews": {"APP.T": "digest"}},
        {"discard": True},
    ):
        with pytest.raises(HTTPException) as error:
            service.review(run.run_id, actor(), **kwargs)
        assert error.value.status_code == 409
        assert "24 時間" in error.value.detail
    insert.assert_not_called()
    kept = service.get(run.run_id, actor())
    assert kept.public()["review_expired"] is True
    assert [item.run_id for item in service.list(actor())] == [run.run_id]


def test_fk_order_and_cycle_rejection() -> None:
    plan: dict[str, dict[str, Any]] = {
        "APP.CHILD": {"metadata": {"constraints": [{"kind": "R", "reference": "APP.PARENT"}]}},
        "APP.PARENT": {"metadata": {"constraints": []}},
    }
    assert ordered_tables(plan) == ["APP.PARENT", "APP.CHILD"]
    plan["APP.PARENT"]["metadata"]["constraints"] = [{"kind": "R", "reference": "APP.CHILD"}]
    with pytest.raises(HTTPException):
        ordered_tables(plan)


@pytest.mark.asyncio
async def test_review_api_checks_preview_ownership_and_confirmation(
    service: Any, monkeypatch: Any
) -> None:
    import httpx
    from fastapi import FastAPI, Request

    from app.features.nl2sql import synthetic_router

    app = FastAPI()
    current = actor()

    @app.middleware("http")
    async def authenticate(req: Request, call_next: Any) -> Any:
        req.state.principal = current
        return await call_next(req)

    app.include_router(synthetic_router.router, prefix="/api/nl2sql")
    monkeypatch.setattr(synthetic_router, "get_synthetic_service", lambda: service)
    run = ready(service)
    monkeypatch.setattr(service.preview, "apply", Mock())
    monkeypatch.setattr(
        service.preview,
        "results",
        Mock(
            return_value={
                "preview_digest": "digest",
                "run_id": run.run_id,
                "table_name": "APP.T",
                "results": {"columns": ["ID"], "rows": [{"ID": 1}], "total": 1},
            }
        ),
    )
    path = f"/api/nl2sql/synthetic-data/runs/{run.run_id}"
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        assert (
            await client.post(path + "/apply", json={"confirmation": "APP.T", "previews": {}})
        ).status_code == 409
        result = await client.get(path + "/results?table_name=APP.T")
        assert result.status_code == 200
        checksum = result.json()["data"]["preview_digest"]
        payload = {"confirmation": "APP.T", "previews": {"APP.T": checksum}}
        current = actor("other")
        assert (await client.get(path + "/results?table_name=APP.T")).status_code == 404
        assert (await client.post(path + "/apply", json=payload)).status_code == 404
        assert (await client.post(path + "/discard")).status_code == 404
        current = actor()
        assert (await client.post(path + "/apply", json=payload)).json()["data"][
            "review_status"
        ] == "applied"
        assert (await client.post(path + "/apply", json=payload)).status_code == 200
        assert (await client.post(path + "/discard")).status_code == 409
        assert "staging" not in (await client.get(path)).json()["data"]
    service.preview.apply.assert_called_once()


@pytest.mark.parametrize("stopped", [False, True])
def test_recovery_seals_only_after_original_oracle_execution_stops(
    service: Any, monkeypatch: Any, stopped: bool
) -> None:
    from app.features.nl2sql import synthetic_service

    run = service.create(request(), actor())
    run.status = "unknown"
    run.session = {"sid": 7, "serial": 9}
    assert service.store.save(run)

    def inspect(_: Any, value: SyntheticRun, **_kw: Any) -> SyntheticRun:
        value.status = "completed"
        return value

    monkeypatch.setattr(synthetic_service, "inspect_operation", inspect)
    monkeypatch.setattr(service.preview, "execution_stopped", lambda _: stopped)
    seal = Mock()
    monkeypatch.setattr(service.preview, "seal", seal)
    service.reconcile(service.store.get(run.run_id))
    latest = service.store.get(run.run_id)
    assert latest.status == ("completed" if stopped else "unknown")
    assert seal.call_count == int(stopped)


class InterruptedOracle:
    """operation が RUNNING のまま残った Oracle（session・一時表の行・operation は可変）。"""

    def __init__(
        self,
        *,
        session: bool,
        rows: int,
        operation: str = "RUNNING",
        chunk_session: bool = False,
        counted: bool = True,
    ) -> None:
        self.counted = counted
        self.session, self.rows, self.operation = session, rows, operation
        self.chunk_session = chunk_session
        self.settings = Settings(_env_file=None, oracle_user="APP")
        self.sql: list[str] = []

    @contextmanager
    def connection(self) -> Iterator[Any]:
        yield self

    pooled_connection = connection

    @contextmanager
    def cursor(self) -> Iterator[Any]:
        yield self

    def execute(self, sql: str, params: Any = None) -> None:
        self.sql.append(sql)
        self.params = params
        self.pending = self.rows

    def fetchone(self) -> Any:
        if "$SESSION" in self.sql[-1]:
            alive = self.chunk_session if self.params["sid"] == 70 else self.session
            return (1,) if alive else None
        return (99,)  # ALL_OBJECTS の OBJECT_ID

    def fetchall(self) -> Any:
        if "DBA_LOAD_OPERATIONS" in self.sql[-1]:
            return [(42, self.operation, "SYNTHETIC_DATA$42_STATUS")]
        done = self.operation == "COMPLETED" and self.counted
        return [("APP.STAGE", self.operation, self.rows if done else None, None, None, 70, 90)]

    def fetchmany(self, _size: int) -> Any:
        rows, self.pending = self.pending, 0
        return [(i,) for i in range(rows)]


def interrupted(service: Any, oracle: InterruptedOracle, **updates: Any) -> SyntheticRun:
    """実行中に時間切れで戻った run を作り、Oracle の状態と照合した後の記録を返す。"""
    run: SyntheticRun = service.create(request(row_count=2), actor())
    run.status, run.execution_returned, run.message = "unknown", True, "DPY-4024: call timeout"
    run.session = {
        "sid": 7,
        "serial": 9,
        "username": "APP",
        "since": datetime.now(UTC).isoformat(),
    }
    run.staging = {
        "APP.T": {
            "name": "APP.STAGE",
            "object_id": 99,
            "metadata": {"columns": [["ID", "NUMBER"]], "constraints": []},
            "seeds": [],
        }
    }
    for key, value in updates.items():
        setattr(run, key, value)
    assert service.store.save(run)
    service.adapter = service.preview.adapter = oracle
    service.reconcile(service.store.get(run.run_id))
    latest: SyntheticRun = service.store.get(run.run_id)
    return latest


@pytest.mark.parametrize(
    "rows,status,review",
    [(0, "failed", "pending"), (1, "partial", "ready"), (2, "partial", "ready")],
)
def test_interrupted_generation_ends_with_actual_staging_rows(
    service: Any, rows: int, status: str, review: str
) -> None:
    """時間切れの後に operation が RUNNING のまま残っても、session の終了後に確定する（#7403）。"""
    oracle = InterruptedOracle(session=False, rows=rows)
    latest = interrupted(service, oracle)
    assert (latest.status, latest.review_status) == (status, review)
    assert latest.targets[0].loaded_rows == rows
    assert latest.targets[0].status == "failed" and latest.targets[0].error
    assert latest.message == "DPY-4024: call timeout" and latest.finished_at
    # 別のインスタンスの session を「終了」と誤らない。operation より先に見る。
    assert "GV$SESSION" in oracle.sql[0] and "DBA_LOAD_OPERATIONS" in oracle.sql[1]


def test_interrupted_generation_waits_while_session_remains(service: Any) -> None:
    oracle = InterruptedOracle(session=True, rows=0)
    latest = interrupted(service, oracle)
    assert latest.status == "unknown" and latest.finished_at is None
    # 次の照合でも「生成中」に戻さない。
    service.reconcile(service.store.get(latest.run_id))
    assert service.store.get(latest.run_id).status == "unknown"


def test_active_call_stays_running_and_lost_worker_is_settled(service: Any) -> None:
    active = InterruptedOracle(session=True, rows=0)
    latest = interrupted(service, active, status="running", execution_returned=False, message="")
    assert latest.status == "running"
    # worker が消えて呼び出しの戻りを記録できなくても、session の終了で確定する。
    service.adapter = service.preview.adapter = InterruptedOracle(session=False, rows=0)
    service.reconcile(latest)
    latest = service.store.get(latest.run_id)
    assert latest.status == "failed" and latest.execution_returned
    assert latest.message == INTERRUPTED_MESSAGE


def test_interrupted_generation_waits_for_parallel_chunk_session(service: Any) -> None:
    """元の session が終わっても、chunk を動かす別の session が残る間は確定しない。"""
    oracle = InterruptedOracle(session=False, rows=1, chunk_session=True)
    latest = interrupted(service, oracle)
    assert latest.status == "unknown" and latest.finished_at is None
    oracle.chunk_session = False
    service.reconcile(latest)
    assert service.store.get(latest.run_id).status == "partial"


@pytest.mark.parametrize("operation", ["FAILED", "COMPLETED"])
@pytest.mark.parametrize("session,status", [(True, "unknown"), (False, "failed")])
def test_finished_operation_without_counts_is_settled_after_session_ends(
    service: Any, operation: str, session: bool, status: str
) -> None:
    oracle = InterruptedOracle(session=session, rows=0, operation=operation, counted=False)
    latest = interrupted(service, oracle)
    assert latest.status == status
    assert latest.message == "DPY-4024: call timeout"  # 呼び出しが返した理由を消さない


def test_settled_reason_replaces_interim_reconcile_message(service: Any) -> None:
    latest = interrupted(
        service,
        InterruptedOracle(session=False, rows=0),
        execution_returned=False,
        message="Oracle の生成状況を取得できません。処理を再送せず確認を続けています。",
    )
    assert latest.status == "failed" and latest.message == INTERRUPTED_MESSAGE


def test_completed_operation_is_not_treated_as_interrupted(service: Any) -> None:
    latest = interrupted(service, InterruptedOracle(session=False, rows=2, operation="COMPLETED"))
    assert latest.status == "completed" and latest.review_status == "ready"
    assert latest.targets[0].error == ""


def test_direct_generation_history_is_not_settled(service: Any) -> None:
    """一時表を持たない旧記録（preview=false）は、行数を確かめられないので確定しない。"""
    latest = interrupted(service, InterruptedOracle(session=False, rows=0), preview=False)
    assert latest.status == "unknown" and latest.targets[0].loaded_rows is None


def test_worker_cleans_up_staging_of_interrupted_generation(service: Any, monkeypatch: Any) -> None:
    latest = interrupted(service, InterruptedOracle(session=False, rows=0))
    drop = Mock()
    monkeypatch.setattr(service.preview, "cleanup", drop)
    service.tick()
    drop.assert_called_once()
    assert service.store.get(latest.run_id).staging == {}


def char_stage(name: str, *constraints: dict[str, Any]) -> dict[str, Any]:
    columns = [["ID", "NUMBER", 22, 2, 0], ["GRADE", "CHAR", 4, None, None]]
    return {
        "name": f"APP.{name}",
        "metadata": {"columns": columns, "constraints": list(constraints)},
        "char_columns": {"GRADE": 1},
        "seeds": [],
    }


def test_staging_uses_varchar2_for_char_length_columns_before_sample_rows() -> None:
    """Select AI が INSERT できない CHAR(n CHAR) を、一時表だけ VARCHAR2 にする（#7405）。"""

    class EmptyOracle(InterruptedOracle):
        def commit(self) -> None: ...

        def fetchall(self) -> list[Any]:
            return []

    oracle = EmptyOracle(session=True, rows=0)
    run = SyntheticRun(
        run_id="r",
        actor_id="a",
        context_id="c",
        idempotency_key="k",
        request_hash="h",
        preview=True,
        request={"sample_rows": 3},
        targets=[],
        staging={"APP.T": char_stage("NL2SQL_SP_X_0")},
    )
    SyntheticPreview(cast(Any, oracle)).prepare(run, lambda _: None)
    alter = oracle.sql.index('ALTER TABLE "APP"."NL2SQL_SP_X_0" MODIFY ("GRADE" VARCHAR2(1 CHAR))')
    sample = next(i for i, sql in enumerate(oracle.sql) if sql.startswith("INSERT INTO"))
    assert alter < sample
    # CHAR の空白が参考行に残ると、生成した値と外部キーで一致しない。
    assert """NVL2("GRADE",NVL(RTRIM("GRADE"),' '),NULL)""" in oracle.sql[sample]


@pytest.mark.parametrize(
    ("sample_rows", "keys", "expected"),
    [(0, ["ID", "GRADE"], 1), (3, ["ID", "GRADE"], 3), (3, [], 3), (0, [], None)],
)
def test_staging_starts_from_the_largest_existing_primary_key(
    sample_rows: int, keys: list[str], expected: int | None
) -> None:
    """一時表が空だと主キーが 1 から始まり、適用で既存の行と重なる（#7405）。"""

    class SeedOracle(InterruptedOracle):
        def commit(self) -> None: ...

        def execute(self, sql: str, params: Any = None) -> None:
            super().execute(sql, params)
            if sql.startswith("INSERT INTO"):
                self.seed = (sql, params)

        def fetchall(self) -> list[Any]:
            return [("ROW1",)] if "ROWIDTOCHAR" in self.sql[-1] else []

    oracle = SeedOracle(session=True, rows=0)
    primary = [{"kind": "P", "columns": keys}] if keys else []
    run = SyntheticRun(
        run_id="r",
        actor_id="a",
        context_id="c",
        idempotency_key="k",
        request_hash="h",
        preview=True,
        request={"sample_rows": sample_rows},
        targets=[SyntheticTarget(table_name="APP.T", requested_rows=3)],
        staging={"APP.T": char_stage("NL2SQL_SP_X_0", *primary)},
    )
    SyntheticPreview(cast(Any, oracle)).prepare(run, lambda _: None)
    # 入れた既存の行は、確認と適用の対象から外す。
    assert run.staging["APP.T"]["seeds"] == (["ROW1"] if expected else [])
    if expected is None:
        assert not hasattr(oracle, "seed")
        return
    sql, params = oracle.seed
    assert params == {"n": expected}
    assert ('ORDER BY "ID" DESC,"GRADE" DESC' in sql) == (len(keys) == 2)
    assert ('a."ID"<=96' in sql and 'a."ID"+3' in sql) == (keys == ["ID"])


@pytest.mark.parametrize(
    ("existing", "samples", "seeds"),
    [
        ([1, 2, 3], 1, [3]),
        ([1, 2, 3], 3, [3, 2, 1]),  # 連番の表でも、指定した件数の参考行を入れる
        ([1, 2, 3, 99], 1, [3]),  # 100 は NUMBER(2) に入らない
        ([*range(1, 21), *range(95, 100)], 1, [20]),  # 96 の続きは既存の行と重なる
        ([], 1, []),
    ],
)
def test_primary_key_seed_leaves_room_for_the_requested_rows(
    existing: list[int], samples: int, seeds: list[int]
) -> None:
    meta = char_stage("T", {"kind": "P", "columns": ["ID"]})["metadata"]
    key, clause = primary_key_seed("APP.T", meta, 3)
    assert key == ["ID"]
    # 選ばれる行を、同じ SQL を実行して確かめる（NVL だけ SQLite の IFNULL に読み替える）。
    with sqlite3.connect(":memory:") as db:
        db.execute("ATTACH ':memory:' AS APP")
        db.execute('CREATE TABLE APP."T" ("ID" INTEGER)')
        db.executemany('INSERT INTO APP."T" VALUES (?)', [(value,) for value in existing])
        rows = db.execute(
            f'SELECT "ID" FROM "APP"."T"{clause.replace("NVL(", "IFNULL(")} LIMIT {samples}'
        ).fetchall()
    assert [row[0] for row in rows] == seeds
    meta["columns"][0][3] = None  # 桁の指定が無い NUMBER には上限が無い
    assert primary_key_seed("APP.T", meta, 3) == (["ID"], ' ORDER BY "ID" DESC')


def test_char_reference_outside_targets_is_rejected_before_generation() -> None:
    reference = {
        "kind": "R",
        "columns": ["GRADE"],
        "reference": "APP.P",
        "ref_columns": ["GRADE"],
    }
    child = char_stage("C", reference)
    with pytest.raises(HTTPException, match="APP.P も生成の対象に含めてください"):
        reject_mismatched_char_references({"APP.C": child})
    parent = char_stage("P")
    reject_mismatched_char_references({"APP.C": child, "APP.P": parent})
    # 片方だけ CHAR(n BYTE) なら、一時表では片方だけ型が変わる。
    byte_parent = {**parent, "char_columns": {}}
    with pytest.raises(HTTPException, match="長さの単位"):
        reject_mismatched_char_references({"APP.C": child, "APP.P": byte_parent})
    with pytest.raises(HTTPException, match="長さの単位"):
        reject_mismatched_char_references({"APP.C": {**child, "char_columns": {}}, "APP.P": parent})
    # 型を変えない列の外部キーは、対象外の表を参照してよい。
    plain = {**reference, "columns": ["ID"], "ref_columns": ["ID"]}
    reject_mismatched_char_references({"APP.C": char_stage("C", plain)})
