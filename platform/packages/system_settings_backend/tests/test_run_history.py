"""3 製品共通の実行履歴の一覧（#7353）: 見え方・絞り込み・件数・ページ送り・保存の SQL。"""

from __future__ import annotations

import sys
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from pr_backend_core.api import ListSort

from pr_system_settings.auth.domain import Principal, UserIdentity
from pr_system_settings.auth.errors import SecurityApiError
from pr_system_settings.auth.migrations import PLATFORM_AUTH_DDL
from pr_system_settings.auth.service import AuthService
from pr_system_settings.run_history.records import (
    RUN_HISTORY_DDL,
    InMemoryRunHistoryStore,
    OracleRunHistoryStore,
    RunHistoryQuery,
    RunRecord,
    run_binds,
)
from pr_system_settings.run_history.router import build_run_history_router

BASE = datetime(2026, 12, 1, tzinfo=UTC)


def _run(run_id: str, **values: Any) -> RunRecord:
    defaults: dict[str, Any] = {
        "product": "rag",
        "kind": "rag_search",
        "status": "succeeded",
        "question": f"合成の質問 {run_id}",
        "started_at": BASE,
        "executor_user_uuid": "a",
    }
    return RunRecord(run_id=run_id, **{**defaults, **values})


class _Api:
    def __init__(self) -> None:
        self.store = InMemoryRunHistoryStore()
        service = SimpleNamespace(
            run_history=self.store,
            display_identities=lambda uuids: {
                uuid: UserIdentity(uuid, uuid, f"利用者 {uuid}") for uuid in uuids if uuid != "gone"
            },
        )

        def principal(request: Request) -> Principal:
            user = request.headers["x-user"]
            return Principal(
                user_uuid=user,
                login_user_id=user,
                display_name=user,
                status="ACTIVE",
                force_password_change=False,
                role_codes=["SYSTEM_ADMIN"] if user == "admin" else [],
                permissions=set(),
                session_id="",
                csrf_token_hash="",
            )

        app = FastAPI()
        app.include_router(
            build_run_history_router(
                get_service=lambda: cast(AuthService, service), current_principal=principal
            )
        )
        self.client = TestClient(app)

    def page(self, user: str, **params: Any) -> dict[str, Any]:
        response = self.client.get("/run-history", params=params, headers={"x-user": user})
        assert response.status_code == 200, response.text
        return cast(dict[str, Any], response.json()["data"])

    def ids(self, user: str, **params: Any) -> list[str]:
        return [item["run_id"] for item in self.page(user, **params)["items"]]


@pytest.fixture
def api() -> _Api:
    return _Api()


def test_only_the_executor_and_the_conversation_owner_see_a_run(api: _Api) -> None:
    api.store.upsert(
        [
            _run("mine"),
            _run("theirs", executor_user_uuid="b"),
            _run(
                "in-my-chat",
                product="agent",
                kind="chat",
                executor_user_uuid="admin",
                owner_user_uuid="a",
                started_at=BASE + timedelta(minutes=1),
            ),
            _run("orphan", executor_user_uuid=None),
        ]
    )
    page = api.page("a")
    assert [item["run_id"] for item in page["items"]] == ["in-my-chat", "mine"]
    assert (page["total"], page["unfiltered_total"], page["others_visible"]) == (2, 2, True)
    assert [item["executed_by_me"] for item in page["items"]] == [False, True]
    assert page["items"][0]["executor_display_name"] == "利用者 admin"
    assert api.ids("a", executor="mine") == ["mine"]
    assert api.ids("a", executor="others") == ["in-my-chat"]
    assert api.ids("a", keyword="theirs") == []
    assert (api.page("b")["total"], api.page("b")["others_visible"]) == (1, False)
    assert api.page("admin")["total"] == 4


def test_runs_of_a_deleted_conversation_stay_only_for_the_administrator(api: _Api) -> None:
    api.store.upsert([_run("chat", product="agent", kind="chat", owner_user_uuid="a")])
    api.store.upsert(
        [_run("chat", product="agent", kind="chat", owner_user_uuid="a", conversation_deleted=True)]
    )
    assert api.page("a")["unfiltered_total"] == 0
    assert api.ids("admin") == ["chat"]


def test_filters_and_counts(api: _Api) -> None:
    api.store.upsert(
        [
            _run("1", status="failed", target_name="ナレッジベース A"),
            _run("2", product="nl2sql", kind="sql_generation", question="売上 50%"),
            _run("3", product="agent", kind="evaluation"),
            _run("4", product="agent", kind="chat", started_at=BASE - timedelta(days=2)),
        ]
    )
    assert api.ids("a", status="failed") == ["1"]
    assert api.ids("a", kind="sql_generation") == ["2"]
    assert api.ids("a", kind="evaluation") == ["3"]
    assert api.ids("a", since=BASE.isoformat()) == ["3", "2", "1"]
    assert api.ids("a", keyword="ナレッジベース") == ["1"]
    assert api.ids("a", keyword="売上 50%") == ["2"]
    assert api.ids("a", keyword="4") == ["4"]  # 実行 ID は完全一致
    page = api.page("a", kind="not_evaluation")
    assert (page["total"], page["unfiltered_total"], page["evaluation_total"]) == (3, 3, 1)
    assert api.page("a")["unfiltered_total"] == 4


def test_more_than_100_runs_of_three_products_are_paged_without_gaps(api: _Api) -> None:
    products = (("agent", "chat"), ("rag", "wiki_search"), ("nl2sql", "sql_generation"))
    api.store.upsert(
        [
            _run(
                f"{index:03}",
                product=product,
                kind=kind,
                started_at=BASE + timedelta(seconds=index // 2),
            )
            for index in range(230)
            for product, kind in [products[index % 3]]
        ]
    )
    seen: list[str] = []
    for offset in (0, 100, 200):
        page = api.page("a", limit=100, offset=offset)
        assert (page["total"], page["has_next"]) == (230, offset < 200)
        seen += [item["run_id"] for item in page["items"]]
    assert seen == [f"{index:03}" for index in reversed(range(230))]


def test_the_whole_list_is_sorted_before_paging(api: _Api) -> None:
    api.store.upsert(
        [
            _run(name, elapsed_ms=elapsed, started_at=BASE + timedelta(seconds=index))
            for index, (name, elapsed) in enumerate(
                [("a", 30), ("b", None), ("c", 0), ("d", 30), ("e", 200)]
            )
        ]
    )
    # 記録の無い行は、どちらの向きでも末尾。同じ値の行は新しい順。
    assert api.ids("a", sort="elapsed_ms", order="asc") == ["c", "d", "a", "e", "b"]
    assert api.ids("a", sort="elapsed_ms", order="desc", limit=2, offset=1) == ["d", "a"]
    assert api.ids("a", sort="elapsed_ms", order="desc", offset=4) == ["b"]
    assert api.ids("a", sort="started_at", order="asc") == ["a", "b", "c", "d", "e"]
    unknown = api.client.get("/run-history?sort=question", headers={"x-user": "a"})
    assert unknown.status_code == 422


def test_the_list_returns_only_the_start_of_the_question(api: _Api) -> None:
    api.store.upsert([_run("long", question="あ" * 301), _run("blocked", question=None)])
    items = {item["run_id"]: item for item in api.page("a")["items"]}
    assert (len(items["long"]["question"]), items["blocked"]["question"]) == (300, None)


def test_a_startup_rewrite_does_not_add_runs_older_than_the_table() -> None:
    store = InMemoryRunHistoryStore()
    query = RunHistoryQuery("a", False)
    old, new = _run("old", started_at=BASE - timedelta(days=1)), _run("new")
    store.upsert([old], known_only=True)
    assert store.search(query, limit=10, offset=0).total == 0
    store.upsert([_run("first")])
    store.upsert([old, new, _run("first", status="failed")], known_only=True)
    assert [(row.run_id, row.status) for row in store.search(query, limit=10, offset=0).items] == [
        ("new", "succeeded"),
        ("first", "failed"),
    ]


class _Cursor:
    def __init__(self, error: str = "") -> None:
        self.error = error
        self.calls: list[tuple[str, Any]] = []

    def __enter__(self) -> _Cursor:
        return self

    def __exit__(self, *_: object) -> None:
        return None

    def setinputsizes(self, **_: object) -> None:
        return None

    def execute(self, sql: str, binds: Any = None, **_: object) -> None:
        if self.error:
            raise RuntimeError(self.error)
        self.calls.append((sql, binds))

    def executemany(self, sql: str, binds: Any) -> None:
        self.execute(sql, binds)

    def fetchone(self) -> tuple[int, ...]:
        return (0, 0, 0)

    def fetchall(self) -> list[Any]:
        return []


def _oracle(cursor: _Cursor) -> OracleRunHistoryStore:
    @contextmanager
    def connect() -> Iterator[Any]:
        yield SimpleNamespace(cursor=lambda: cursor, commit=lambda: None)

    return OracleRunHistoryStore(connect)


def test_oracle_search_binds_every_value_and_keeps_the_scope() -> None:
    cursor = _Cursor()
    _oracle(cursor).search(
        RunHistoryQuery("a", False, keyword="50%'", status="failed", executor="others"),
        limit=10,
        offset=20,
    )
    scope = "(EXECUTOR_USER_UUID = :viewer OR OWNER_USER_UUID = :viewer)"
    assert all(f"{scope} AND CONVERSATION_DELETED = 0" in sql for sql, _ in cursor.calls)
    sql, binds = cursor.calls[-1]
    assert "50" not in sql
    assert "ORDER BY STARTED_AT DESC, RUN_ID DESC OFFSET" in sql
    assert binds == {
        "viewer": "a",
        "status": "failed",
        "term0": "50%'",
        "written0": "%50\\%'%",
        "run_id0": "50%'",
        "page_offset": 20,
        "page_limit": 10,
    }


def test_oracle_search_sorts_before_paging() -> None:
    cursor = _Cursor()
    _oracle(cursor).search(
        RunHistoryQuery("a", False), limit=10, offset=0, sort=ListSort("elapsed_ms", False)
    )
    assert (
        "ORDER BY ELAPSED_MS ASC NULLS LAST, STARTED_AT DESC, RUN_ID DESC OFFSET"
        in cursor.calls[-1][0]
    )


@pytest.mark.parametrize(
    ("error", "status"), [("ORA-00942: table or view does not exist", 409), ("DPY-6005", 503)]
)
def test_oracle_errors_ask_for_the_migration_or_a_retry(error: str, status: int) -> None:
    with pytest.raises(SecurityApiError) as caught:
        _oracle(_Cursor(error)).search(RunHistoryQuery("a", False), limit=1, offset=0)
    assert caught.value.status_code == status


def test_oracle_upsert_writes_utc_and_bounded_values(monkeypatch: pytest.MonkeyPatch) -> None:
    types = SimpleNamespace(DB_TYPE_CLOB=1, DB_TYPE_NUMBER=2, DB_TYPE_TIMESTAMP=3)
    monkeypatch.setitem(sys.modules, "oracledb", types)
    cursor = _Cursor()
    _oracle(cursor).upsert([_run("1", target_name="名" * 500, models=("m" * 600, "n" * 600))])
    sql, rows = cursor.calls[0]
    assert "MIN(STARTED_AT)" not in sql
    assert rows[0]["started_at"] == BASE.replace(tzinfo=None)
    assert (len(rows[0]["target_name"]), rows[0]["models"]) == (400, "m" * 600)
    assert {f":{name}" for name in run_binds(_run("1"))} <= set(
        sql.replace(",", " ").replace(")", " ").replace("(", " ").split()
    )


def test_the_table_is_created_with_the_shared_schema() -> None:
    assert set(RUN_HISTORY_DDL) <= set(PLATFORM_AUTH_DDL)
