"""実行履歴（#1890）の実 Oracle AI Database の結合テスト（保存・見え方・詳細・期限切れの削除）。"""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import cast
from uuid import uuid4

import pytest
from pr_system_settings.run_history.records import (
    RUN_HISTORY_DDL,
    RUN_HISTORY_MERGE_SQL,
    RUN_HISTORY_TABLE,
)

from app.clients.oracle import OracleClient, OracleConnectionProtocol, _execute
from app.clients.oracle_run_history import RunHistoryStore
from app.rag.request_context import (
    AuditRequestContext,
    reset_audit_request_context,
    set_audit_request_context,
)


@pytest.mark.usefixtures("oracle_db")
async def test_run_history_round_trip_on_real_oracle() -> None:
    """実 Oracle AI Database で、実行の保存・見え方の絞り込み・詳細・期限切れの削除ができる。"""
    from app.clients.oracle import _execute_count

    oracle = OracleClient()
    store = RunHistoryStore(oracle)
    run_ids = ("pytest-run-history-a", "pytest-run-history-b")

    async def cleanup() -> None:
        # テスト用 DB の後始末(cleanup_to_baseline)は文書と KB だけなので、自分で消す。
        await oracle._run_transaction(  # noqa: SLF001
            lambda connection: _execute_count(
                connection,
                "DELETE FROM rag_run_history WHERE run_id IN (:run_a, :run_b)",
                {"run_a": run_ids[0], "run_b": run_ids[1]},
            )
        )

    def context(user: str, *, all_users: bool = False) -> AuditRequestContext:
        return AuditRequestContext(
            request_id="pytest-run-history",
            user_id_hash=user * 64,
            user_uuid=f"uuid-{user}",
            all_users_visible=all_users,
        )

    usage = {
        "models": ["model-a"],
        "requests": 3,
        "input_tokens": 12000,
        "output_tokens": 345,
        "total_tokens": 12345,
        "measurement": "partial",
        "measured_requests": 2,
    }

    await cleanup()
    try:
        for run_id, user in zip(run_ids, ("a", "b"), strict=True):
            token = set_audit_request_context(context(user))
            try:
                await store.save_run(
                    {
                        "run_id": run_id,
                        "surface": "search",
                        "search_answer_profile_id": None,
                        "question": f"受注の登録方法は？ {user}" + "あ" * 400,
                        "answer_generated": user == "a",
                        "status": "success",
                        "citation_count": 2,
                        "elapsed_ms": 1234.5,
                        "stages": {
                            "stages": [{"stage": "answer", "outcome": "success"}],
                            # 利用量（#3419）は a の実行だけ。b は記録の無い実行（未計測）。
                            **({"usage": usage} if user == "a" else {}),
                        },
                        "citations": None if user == "a" else [{"chunk_id": "c1"}],
                    }
                )
            finally:
                reset_audit_request_context(token)

        token = set_audit_request_context(context("a"))
        try:
            hidden = await store.get_run(run_ids[1])
            own = await store.get_run(run_ids[0])
        finally:
            reset_audit_request_context(token)
        token = set_audit_request_context(context("z", all_users=True))
        try:
            other = await store.get_run(run_ids[1])
            purged = await store.purge_runs(3650)
        finally:
            reset_audit_request_context(token)

        assert hidden is None
        assert own is not None
        assert other is not None
        assert own["user_uuid"] == "uuid-a"
        assert str(own["question"]).endswith("あ")
        assert len(str(own["question"])) > 300
        assert own["stages_json"] == {
            "stages": [{"stage": "answer", "outcome": "success"}],
            "usage": usage,
        }
        assert other is not None
        assert other["citations_json"] == [{"chunk_id": "c1"}]
        # 作ったばかりの実行は保持期間の内側なので消えない。
        assert purged >= 0
    finally:
        await cleanup()


@pytest.mark.usefixtures("oracle_db")
@pytest.mark.parametrize("cause_name", ["dns", "refused", "unknown"])
async def test_failure_cause_survives_recorder_oracle_and_authenticated_get(
    monkeypatch: pytest.MonkeyPatch, cause_name: str
) -> None:
    """同じ合成例外を実 Recorder・Oracle・認証済 GET まで通す（外部通信なし）。"""
    import socket
    from uuid import uuid4

    import httpx
    from rag_engine.generation.execution_record import AnswerExecutionError

    from app.clients.oracle import _execute_count
    from app.config import get_settings
    from app.main import app
    from app.rag.request_context import audit_request_context_for_principal
    from app.rag.run_history import RunRecorder
    from tests.security_support import USER_PASSWORD, enable_production_auth, session_headers

    auth = enable_production_auth(monkeypatch)
    user = auth.create_user("synthetic-history-admin", system_admin=True)
    # Recorder の定期削除をこの試験に混ぜず、自分の行だけを finally で削除する。
    monkeypatch.setattr(get_settings(), "rag_answer_record_retention_days", 0)
    oracle = OracleClient()
    store = RunHistoryStore(oracle)
    run_id = f"pytest-diagnosis-{uuid4().hex}"
    private_marker = "synthetic-private-exception-marker"
    causes: dict[str, Exception] = {
        "dns": socket.gaierror(-2, private_marker),
        "refused": ConnectionRefusedError(111, private_marker),
        "unknown": ValueError(private_marker),
    }
    error = AnswerExecutionError(private_marker, private_marker)
    error.__cause__ = causes[cause_name]
    error.__dict__["execution_steps"] = (
        {"name": "根拠の選択", "status": "完了"},
        {"name": "回答の生成", "status": "エラーで中断"},
    )
    expected = {
        "kind": "unknown" if cause_name == "unknown" else "network",
        "network_failure_cause": None if cause_name == "unknown" else cause_name,
        "stage": "回答の生成",
    }
    context = audit_request_context_for_principal(
        {},
        request_id=run_id,
        user_uuid=user.user_uuid,
        allowed_search_answer_profile_ids=None,
        allowed_knowledge_base_ids=None,
    )
    try:
        token = set_audit_request_context(context)
        try:
            await RunRecorder(surface="search", settings=get_settings(), store=store).record(
                run_id=run_id,
                question=None,
                search_answer_profile_id=None,
                answer_generated=False,
                status="error",
                elapsed_ms=1,
                error=error,
            )
            # 新しい Store で読み直す。Recorder のメモリ上の _last_record は使わない。
            saved = await RunHistoryStore(OracleClient()).get_run(run_id)
            assert saved is not None
            stages = saved["stages_json"]
            assert isinstance(stages, dict)
            assert stages["failure_diagnosis"] == expected
            assert stages["error_wrapper_type"] == "AnswerExecutionError"
            assert saved["error_type"] == type(causes[cause_name]).__name__
            assert saved["question"] is None
            assert private_marker not in json.dumps(saved, default=str, ensure_ascii=False)
        finally:
            reset_audit_request_context(token)

        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            login = await client.post(
                "/api/auth/login",
                json={"login_user_id": user.login_user_id, "password": USER_PASSWORD},
            )
            assert login.status_code == 200, login.text
            response = await client.get(
                f"/api/history/runs/{run_id}", headers=session_headers(login)
            )
        assert response.status_code == 200, response.text
        data = response.json()["data"]
        assert data["run_id"] == run_id
        assert data["status"] == "error"
        assert data["failure_diagnosis"] == expected
        assert data["error_type"] == type(causes[cause_name]).__name__
        assert data["question"] is None
        assert private_marker not in response.text
    finally:
        await oracle._run_transaction(  # noqa: SLF001 - 自分の合成行だけを削除する。
            lambda connection: _execute_count(
                connection,
                "DELETE FROM rag_run_history WHERE run_id = :run_id",
                {"run_id": run_id},
            )
        )


@pytest.mark.usefixtures("oracle_db")
async def test_wiki_search_run_is_saved_on_real_oracle(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Wiki 検索の実行（surface = 'wiki'。#6128）を CHECK 制約が受け付け、読み戻せる。"""
    from app.clients.oracle import _execute_count

    oracle = OracleClient()
    store = RunHistoryStore(oracle)
    run_id = "pytest-run-history-wiki"

    async def cleanup() -> None:
        await oracle._run_transaction(  # noqa: SLF001
            lambda connection: _execute_count(
                connection, "DELETE FROM rag_run_history WHERE run_id = :run_id", {"run_id": run_id}
            )
        )

    token = set_audit_request_context(
        AuditRequestContext(request_id="pytest-run-history", user_id_hash="w" * 64)
    )
    await cleanup()
    try:
        await store.save_run(
            {
                "run_id": run_id,
                "surface": "wiki",
                "question": "合成の質問",
                "answer_generated": False,
                "status": "success",
                "citation_count": 1,
                "stages": {"conditions": {"knowledge_bases": [], "total": 1}},
                "citations": [{"chunk_id": "u1", "document_id": "d1", "text": "t", "score": 0}],
            }
        )
        # この種類をまだ読めない版に切り戻す。未対応の行は読まない。
        with monkeypatch.context() as old:
            old.setattr("app.clients.oracle_run_history.RUN_SURFACES", ("search",))
            assert await store.get_run(run_id) is None
        restored = await store.get_run(run_id)
        assert restored is not None and restored["surface"] == "wiki"
    finally:
        await cleanup()
        reset_audit_request_context(token)


@pytest.mark.usefixtures("oracle_db")
async def test_feedback_detail_reads_execution_from_the_run_history() -> None:
    """フィードバックの詳細の実行の情報は、送った本人の実行の履歴から出す（#7232）。"""
    oracle = OracleClient()
    store = RunHistoryStore(oracle)
    owner, other = "e" * 64, "f" * 64
    own_run, foreign_run = f"pytest-{uuid4().hex}", f"pytest-{uuid4().hex}"

    async def execution(trace_id: str) -> object:
        """`owner` が trace_id の回答を評価したときの、詳細の実行の情報。"""
        feedback_id = await oracle.save_feedback(
            {
                "trace_id": trace_id,
                "source_surface": "search",
                "target_type": "answer",
                "rating": "helpful",
            }
        )
        detail = await oracle.get_feedback_detail(feedback_id)
        assert detail is not None
        return detail["execution"]

    try:
        for run_id, user in ((own_run, owner), (foreign_run, other)):
            token = set_audit_request_context(
                AuditRequestContext(request_id="pytest-feedback-execution", user_id_hash=user)
            )
            try:
                await store.save_run(
                    {
                        "run_id": run_id,
                        "surface": "search",
                        "question": "合成の質問",
                        "answer_generated": True,
                        "status": "success",
                        "citation_count": 3,
                        "elapsed_ms": 842.5,
                    }
                )
            finally:
                reset_audit_request_context(token)
        token = set_audit_request_context(
            AuditRequestContext(request_id="pytest-feedback-execution", user_id_hash=owner)
        )
        try:
            own, foreign = await execution(own_run), await execution(foreign_run)
        finally:
            reset_audit_request_context(token)
    finally:

        def cleanup(connection: OracleConnectionProtocol) -> None:
            binds = {"run_a": own_run, "run_b": foreign_run}
            for table, column in (
                ("rag_citation_feedback", "trace_id"),
                ("rag_run_history", "run_id"),
            ):
                _execute(
                    connection, f"DELETE FROM {table} WHERE {column} IN (:run_a, :run_b)", binds
                )

        await oracle._run_transaction(cleanup)
    assert own == {"outcome": "success", "elapsed_ms": 842.5, "citation_count": 3}
    # 他人の実行は結び付けない（#457）。
    assert foreign == {"outcome": None, "elapsed_ms": None, "citation_count": None}


@pytest.mark.usefixtures("oracle_db")
async def test_searches_are_written_to_the_shared_list_on_real_oracle(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """検索の実行だけを、3 製品で共有する一覧に書き、清掃で一緒に消す（#7353）。"""
    from app.clients import oracle_run_history as module

    oracle = OracleClient()
    store = RunHistoryStore(oracle)
    suffix = uuid4().hex[:12]
    table = f"TMP_RH_{suffix}".upper()
    run_ids = {surface: f"pytest-shared-{surface}-{suffix}" for surface in module.RUN_SURFACES}

    async def execute(*statements: str) -> None:
        def operation(connection: OracleConnectionProtocol) -> None:
            for statement in statements:
                _execute(connection, statement, {})

        await oracle._run_transaction(operation)

    async def save(surface: str) -> None:
        await store.save_run(
            {
                "run_id": run_ids[surface],
                "surface": surface,
                "question": "合成の質問 " + "あ" * 5000,
                "status": "success",
                "elapsed_ms": 1500.4,
                "model_id": "model-a",
                "stages": {"usage": {"total_tokens": 7, "measurement": "partial"}},
            }
        )

    async def shared() -> list[dict[str, object]]:
        return await oracle._fetch_all(
            f"SELECT run_id, kind, status, models, total_tokens, elapsed_ms, executor_user_uuid,"
            f" DBMS_LOB.GETLENGTH(question) AS length, started_at FROM {table} ORDER BY kind",
            {},
        )

    names = ", ".join(f"'{run_id}'" for run_id in run_ids.values())
    token = set_audit_request_context(
        AuditRequestContext(request_id="shared", user_id_hash="a" * 64, user_uuid="uuid-a")
    )
    try:
        # 表が無い間も、この製品の記録は残る。
        monkeypatch.setattr(
            module,
            "RUN_HISTORY_MERGE_SQL",
            RUN_HISTORY_MERGE_SQL.replace(RUN_HISTORY_TABLE, table),
        )
        monkeypatch.setattr(module, "SHARED_RUN_HISTORY_TABLE", table)
        await save("search")
        assert await store.get_run(run_ids["search"]) is not None

        await execute(
            *(statement.replace("PLATFORM_RUN_HISTORY", table) for statement in RUN_HISTORY_DDL)
        )
        before = datetime.now(UTC)
        for surface in run_ids:
            await save(surface)
        rows = await shared()
        assert [row["kind"] for row in rows] == ["graph_search", "rag_search", "wiki_search"]
        started = cast(datetime, rows[0]["started_at"]).replace(tzinfo=UTC)
        assert before - timedelta(seconds=2) < started < datetime.now(UTC)
        assert {key: rows[1][key] for key in rows[1] if key != "started_at"} == {
            "run_id": run_ids["search"],
            "kind": "rag_search",
            "status": "succeeded",
            "models": "model-a",
            "total_tokens": 7,
            "elapsed_ms": 1500,
            "executor_user_uuid": "uuid-a",
            "length": 5006,
        }

        await execute(f"DELETE FROM rag_run_history WHERE run_id = '{run_ids['wiki']}'")
        await oracle._run_transaction(module._delete_purged_shared_runs)
        assert [row["kind"] for row in await shared()] == ["graph_search", "rag_search"]
    finally:
        reset_audit_request_context(token)
        await execute(
            f"DELETE FROM rag_run_history WHERE run_id IN ({names})",
            f"DROP TABLE IF EXISTS {table} PURGE",
        )
