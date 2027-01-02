"""DB 構造の参照 API（`/schema/*`）が返す範囲は、使える業務プロファイルの対象と同じ。

DB 構造を扱う管理の権限を持つ人は全体、ほかの利用者は使える業務プロファイルの対象の和だけを読む。
範囲は「SQL を直接実行」で実行できる範囲と同じで、件数・続きのカーソル・owner の一覧・ETag も
この範囲で決まる。範囲の外の object は、無い object と同じ 404 にする（D-7707）。
"""

from __future__ import annotations

import re
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from test_nl2sql_execute_scope import _service

from app.features.nl2sql import router as nl2sql_router
from app.features.nl2sql.incremental_store import (
    MemoryIncrementalNl2SqlRepository,
    OracleIncrementalNl2SqlRepository,
)
from app.features.nl2sql.models import (
    AllowedObjects,
    Nl2SqlProfile,
    SchemaCatalog,
    SchemaColumn,
    SchemaConstraintDetail,
    SchemaRefreshJob,
    SchemaRefreshTargetObject,
    SchemaTable,
    SchemaViewDependency,
)
from app.features.nl2sql.service import Nl2SqlService
from app.features.schema import router as schema_router
from app.security.domain import SYSTEM_ADMIN_ROLE_CODE, Principal
from app.security.permissions import (
    PROFILE_MANAGE_PERMISSION,
    SCHEMA_MANAGE_PERMISSIONS,
    SCHEMA_REFRESH_PERMISSION,
    expand_permissions,
)

ALL_NAMES = ["CUSTOMERS", "MIXED_CASE", "Mixed_Case", "ORDERS", "V_ORDERS", "V_STAFF_ORDERS"]


def _table(name: str, *, owner: str = "APP", columns: int = 1, **fields: Any) -> SchemaTable:
    return SchemaTable(
        owner=owner,
        table_name=name,
        logical_name=f"{name} の論理名",
        columns=[
            SchemaColumn(column_name=f"C{index}", logical_name=f"C{index}", data_type="NUMBER")
            for index in range(columns)
        ],
        **fields,
    )


def _foreign_key(name: str, owner: str, table: str) -> SchemaConstraintDetail:
    return SchemaConstraintDetail(
        constraint_name=name,
        constraint_type="R",
        owner="APP",
        table_name="ORDERS",
        columns=["C0"],
        referenced_owner=owner,
        referenced_table=table,
        referenced_columns=["C0"],
    )


def _depends(view: str, owner: str, name: str) -> SchemaViewDependency:
    return SchemaViewDependency(
        owner="APP", view_name=view, referenced_owner=owner, referenced_name=name
    )


CATALOG = SchemaCatalog(
    refreshed_at="2026-09-01T00:00:00+00:00",
    schema_fingerprint="scope-v1",
    current_owner="APP",
    excluded_oracle_maintained_count=3,
    tables=[
        _table("CUSTOMERS", columns=2),
        _table("MIXED_CASE"),
        _table("Mixed_Case"),
        _table(
            "ORDERS",
            columns=3,
            constraints=["FK_CUSTOMER R(C0)", "FK_STAFF R(C0)"],
            constraint_details=[
                _foreign_key("FK_CUSTOMER", "APP", "CUSTOMERS"),
                _foreign_key("FK_STAFF", "HR", "STAFF"),
            ],
        ),
        _table("V_ORDERS", table_type="view", view_definition="SELECT C0 FROM ORDERS"),
        _table(
            "V_STAFF_ORDERS",
            table_type="view",
            view_definition="SELECT o.C0 FROM ORDERS o JOIN HR.STAFF s ON s.C0 = o.C0",
        ),
        _table("STAFF", owner="HR", columns=5),
    ],
    view_dependencies=[
        _depends("V_ORDERS", "APP", "ORDERS"),
        _depends("V_STAFF_ORDERS", "APP", "ORDERS"),
        _depends("V_STAFF_ORDERS", "HR", "STAFF"),
    ],
)


def _principal(*permissions: str, profiles: tuple[str, ...] = (), admin: bool = False) -> Principal:
    return Principal(
        user_uuid="user-1",
        login_user_id="user1",
        display_name="利用者",
        status="ACTIVE",
        force_password_change=False,
        role_codes=[SYSTEM_ADMIN_ROLE_CODE] if admin else ["ANALYST"],
        permissions=expand_permissions(set(permissions)),
        data_entitlements=[],
        allowed_profile_ids=set(profiles),
        session_id="session-1",
        csrf_token_hash="csrf",
    )


class _Api:
    """`principal` を入れ替えながら `/schema/*` を呼ぶ。"""

    def __init__(self, client: TestClient, service: Nl2SqlService, state: dict[str, Any]) -> None:
        self.client = client
        self.service = service
        self._state = state

    def sign_in(self, principal: Principal | None) -> None:
        self._state["principal"] = principal

    def get(self, path: str, **kwargs: Any) -> Any:
        response = self.client.get(f"/schema{path}", **kwargs)
        assert response.status_code == 200, response.text
        return response.json()["data"]


@pytest.fixture
def api(monkeypatch: pytest.MonkeyPatch) -> Iterator[_Api]:
    repository = MemoryIncrementalNl2SqlRepository(seed_default=False)
    manifest = {(table.owner, table.table_name): "v1" for table in CATALOG.tables}
    repository.apply_schema_refresh(
        catalog=CATALOG.model_copy(deep=True),
        manifest=manifest,
        changed_keys=set(manifest),
        deleted_keys=set(),
    )
    for profile in (
        Nl2SqlProfile(
            id="sales",
            name="SALES",
            allowed_tables=["APP.ORDERS", 'APP."Mixed_Case"'],
            allowed_views=["APP.V_ORDERS", "APP.V_STAFF_ORDERS"],
        ),
        Nl2SqlProfile(id="customers", name="CUSTOMERS", allowed_tables=["APP.CUSTOMERS"]),
        Nl2SqlProfile(id="staff", name="STAFF", allowed_tables=["HR.STAFF"]),
        Nl2SqlProfile(id="old", name="OLD", allowed_tables=["HR.STAFF"], archived=True),
    ):
        repository.save_profile(profile, expected_etag=None)
    service = _service(repository)
    monkeypatch.setattr(schema_router, "nl2sql_service", service)
    monkeypatch.setattr(nl2sql_router, "nl2sql_service", service)
    state: dict[str, Any] = {"principal": None}
    app = FastAPI()

    @app.middleware("http")
    async def _sign_in(request: Request, call_next: Any) -> Any:
        request.state.principal = state["principal"]
        return await call_next(request)

    app.include_router(schema_router.router)
    app.include_router(nl2sql_router.router)
    with TestClient(app) as client:
        yield _Api(client, service, state)


def _names(page: dict[str, Any]) -> list[str]:
    return [item["object_name"] for item in page["items"]]


# ---- 使えるプロファイルが 0 件 ----


@pytest.mark.parametrize("profiles", [(), ("old",), ("missing",)])
def test_reader_without_usable_profiles_gets_an_empty_structure(
    api: _Api, profiles: tuple[str, ...]
) -> None:
    api.sign_in(_principal("menu.query", profiles=profiles))

    catalog = api.get("/catalog")
    assert (catalog["tables"], catalog["view_dependencies"]) == ([], [])
    assert (catalog["current_owner"], catalog["excluded_oracle_maintained_count"]) == ("", 0)
    head = api.get("/catalog/head")
    assert (head["object_count"], head["column_count"]) == (0, 0)
    page = api.get("/objects")
    assert (page["items"], page["total"], page["next_cursor"]) == ([], 0, None)
    assert (page["table_count"], page["view_count"]) == (0, 0)
    assert api.get("/owners") == {
        "current_owner": "",
        "owners": [],
        "excluded_oracle_maintained_count": 0,
    }
    assert api.client.get("/schema/objects/APP/ORDERS").status_code == 404


# ---- 使えるプロファイルが 1 件 ----


def test_reader_gets_only_the_objects_of_the_usable_profile(api: _Api) -> None:
    api.sign_in(_principal("menu.query", profiles=("sales",)))
    expected = ["Mixed_Case", "ORDERS", "V_ORDERS", "V_STAFF_ORDERS"]

    catalog = api.get("/catalog")
    assert [table["table_name"] for table in catalog["tables"]] == expected
    assert {(item["view_name"], item["referenced_name"]) for item in catalog["view_dependencies"]}
    assert all(item["referenced_owner"] == "APP" for item in catalog["view_dependencies"])
    head = api.get("/catalog/head")
    assert (head["object_count"], head["column_count"]) == (4, 6)
    page = api.get("/objects")
    assert sorted(_names(page)) == expected
    assert (page["total"], page["table_count"], page["view_count"]) == (4, 2, 2)
    owners = api.get("/owners")
    assert owners["current_owner"] == "APP"
    assert owners["owners"] == [
        {"owner": "APP", "is_current": True, "table_count": 2, "view_count": 2}
    ]
    assert api.get('/objects/APP/"Mixed_Case"')["table"]["table_name"] == "Mixed_Case"


def test_reader_scope_is_the_union_of_usable_profiles(api: _Api) -> None:
    api.sign_in(_principal("menu.query", profiles=("customers", "staff")))

    assert sorted(_names(api.get("/objects"))) == ["CUSTOMERS", "STAFF"]
    owners = api.get("/owners")["owners"]
    assert [(item["owner"], item["table_count"]) for item in owners] == [("APP", 1), ("HR", 1)]
    assert api.get("/objects", params={"profile_id": "staff"})["total"] == 1


def test_object_outside_the_scope_is_the_same_as_a_missing_object(api: _Api) -> None:
    api.sign_in(_principal("menu.query", profiles=("sales",)))

    missing = api.client.get("/schema/objects/APP/NO_SUCH_OBJECT")
    assert missing.status_code == 404
    for path in ("/schema/objects/HR/STAFF", "/schema/objects/APP/MIXED_CASE"):
        response = api.client.get(path)
        assert (response.status_code, response.json()) == (404, missing.json())


def test_related_object_names_stay_within_the_scope(api: _Api) -> None:
    """外部キー・ビューの参照先と定義は、参照先も範囲の中にあるときだけ返す。"""

    api.sign_in(_principal("menu.query", profiles=("sales",)))
    for detail in (
        api.get("/objects/APP/ORDERS")["table"],
        next(t for t in api.get("/catalog")["tables"] if t["table_name"] == "ORDERS"),
    ):
        assert (detail["constraints"], detail["constraint_details"]) == ([], [])
    assert api.get("/objects/APP/V_ORDERS")["table"]["view_definition"] == "SELECT C0 FROM ORDERS"
    joined = api.get("/objects/APP/V_STAFF_ORDERS")
    assert joined["table"]["view_definition"] == ""
    assert [item["referenced_name"] for item in joined["dependencies"]] == ["ORDERS"]

    api.sign_in(_principal("menu.query", profiles=("sales", "customers", "staff")))
    table = api.get("/objects/APP/ORDERS")["table"]
    assert table["constraints"] == ["FK_CUSTOMER R(C0)", "FK_STAFF R(C0)"]
    assert "HR.STAFF" in api.get("/objects/APP/V_STAFF_ORDERS")["table"]["view_definition"]


def test_search_and_paging_count_only_the_scope(api: _Api) -> None:
    api.sign_in(_principal("menu.query", profiles=("sales",)))

    first = api.get("/objects", params={"limit": 2})
    assert first["total"] == 4
    second = api.get("/objects", params={"limit": 2, "cursor": first["next_cursor"]})
    assert second["next_cursor"] is None
    assert len({*_names(first), *_names(second)}) == 4
    for params in ({"q": "STAFF"}, {"owner": "HR"}):
        page = api.get("/objects", params=params)
        assert "STAFF" not in _names(page)
        assert page["total"] == len(page["items"])


def test_profile_filter_requires_a_usable_profile(api: _Api) -> None:
    api.sign_in(_principal("menu.query", profiles=("sales",)))

    assert api.get("/objects", params={"profile_id": "sales"})["total"] == 4
    denied = api.client.get("/schema/objects", params={"profile_id": "staff"})
    unknown = api.client.get("/schema/objects", params={"profile_id": "missing"})
    assert denied.status_code == unknown.status_code == 403
    assert denied.json() == unknown.json()


# ---- 管理する人 ----


@pytest.mark.parametrize(
    "principal",
    [
        None,
        _principal(admin=True),
        *(_principal(code) for code in sorted(SCHEMA_MANAGE_PERMISSIONS)),
        _principal("menu.query", "menu.profiles", profiles=("sales",)),
    ],
    ids=["auth-off", "system-admin", *sorted(SCHEMA_MANAGE_PERMISSIONS), "query-and-profiles"],
)
def test_managers_read_the_whole_structure(api: _Api, principal: Principal | None) -> None:
    api.sign_in(principal)

    assert len(api.get("/catalog")["tables"]) == len(CATALOG.tables)
    head = api.get("/catalog/head")
    assert (head["object_count"], head["column_count"], head["etag"]) == (7, 14, "scope-v1")
    page = api.get("/objects")
    assert sorted(_names(page)) == sorted([*ALL_NAMES, "STAFF"])
    assert page["total"] == 7
    assert [item["owner"] for item in api.get("/owners")["owners"]] == ["APP", "HR"]
    assert api.get("/objects/HR/STAFF")["table"]["table_name"] == "STAFF"
    assert len(api.get("/objects/APP/ORDERS")["table"]["constraint_details"]) == 2


def test_every_management_menu_that_refreshes_the_structure_reads_all_of_it() -> None:
    """DB 構造の再取得を含むメニューを足したら、全体を読む権限の一覧にも足す。"""

    from app.security.permissions import PERMISSION_CATALOG

    for item in PERMISSION_CATALOG:
        granted = expand_permissions({item.code})
        if item.code.startswith("menu.") and SCHEMA_REFRESH_PERMISSION in granted:
            assert granted & SCHEMA_MANAGE_PERMISSIONS, item.code


# ---- 「SQL を直接実行」だけの人 ----


@pytest.mark.parametrize("profiles", [(), ("sales",), ("sales", "staff")])
def test_direct_sql_reader_sees_exactly_what_can_be_executed(
    api: _Api, profiles: tuple[str, ...]
) -> None:
    api.sign_in(_principal("menu.direct_sql", profiles=profiles))
    readable = {table["qualified_name"] for table in api.get("/catalog")["tables"]}

    allowed = api.service.resolve_direct_sql_allowed_objects(
        AllowedObjects(), profile_ids=set(profiles)
    )
    executable = {
        table.qualified_name
        for table in CATALOG.tables
        if api.service.analyze_sql(
            f"SELECT C0 FROM {table.qualified_name}", allowed, None
        ).safety.is_safe
    }
    assert readable == executable


# ---- SQL の説明・SQL の解析 ----


class _EnterpriseAi:
    """渡した文脈を覚えておく。モデルは呼ばない。"""

    def __init__(self) -> None:
        self.contexts: list[str] = []

    def is_configured(self) -> bool:
        return True

    def generate(self, *, context: str, **_kwargs: Any) -> str:
        self.contexts.append(context)
        return "{}"


@pytest.mark.parametrize("path", ["/nl2sql/reverse", "/nl2sql/reverse/deep"])
def test_sql_explanation_uses_only_the_structure_in_the_scope(
    api: _Api, monkeypatch: pytest.MonkeyPatch, path: str
) -> None:
    client = _EnterpriseAi()
    monkeypatch.setattr(api.service, "_enterprise_ai_client", client)

    def explain(table: str) -> str:
        client.contexts.clear()
        response = api.client.post(
            path, json={"sql": f"SELECT C0 FROM {table}", "profile_id": "sales"}
        )
        assert response.status_code == 200, response.text
        return response.text + "".join(client.contexts)

    api.sign_in(_principal("menu.sql_to_question", profiles=("sales",)))
    assert "ORDERS の論理名" in explain("APP.ORDERS")
    assert "Mixed_Case の論理名" in explain('APP."Mixed_Case"')
    for table in ("HR.STAFF", "APP.MIXED_CASE", "APP.NO_SUCH_OBJECT"):
        assert "の論理名" not in explain(table)
    assert bool(client.contexts) == path.endswith("/deep")

    api.sign_in(_principal("menu.sql_to_question", profiles=("sales", "staff")))
    assert "STAFF の論理名" in explain("HR.STAFF")
    api.sign_in(_principal(admin=True))
    assert "STAFF の論理名" in explain("HR.STAFF")


def test_sql_analysis_suggests_only_the_objects_in_the_scope(
    api: _Api, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = _EnterpriseAi()
    monkeypatch.setattr(api.service, "_enterprise_ai_client", client)
    repository = api.service._incremental_repository
    assert repository is not None
    repository.save_profile(
        Nl2SqlProfile(
            id="default", name="DEFAULT", allowed_tables=["HR.STAFF"], sql_rules=["既定のルール"]
        ),
        expected_etag=None,
    )

    def analyze() -> str:
        client.contexts.clear()
        response = api.client.post(
            "/nl2sql/analyze", json={"sql": "SELECT X FROM APP.NO_SUCH_OBJECT", "use_llm": True}
        )
        assert response.status_code == 200, response.text
        assert client.contexts
        return response.text + "".join(client.contexts)

    def mentioned(text: str) -> set[str]:
        names = {table.table_name for table in CATALOG.tables}
        return {name for name in names if re.search(rf"\b{name}\b", text)}

    api.sign_in(_principal("menu.direct_sql"))
    assert mentioned(analyze()) == set()
    api.sign_in(_principal("menu.direct_sql", profiles=("customers",)))
    analyzed = analyze()
    assert mentioned(analyzed) == {"CUSTOMERS"}
    assert "既定のルール" not in analyzed
    api.sign_in(_principal("menu.direct_sql", profiles=("default",)))
    assert "既定のルール" in analyze()


# ---- ETag ----


@pytest.mark.parametrize("path", ["/catalog/head", "/objects", "/objects/APP/ORDERS"])
def test_etag_changes_with_the_scope(api: _Api, path: str) -> None:
    """版が同じでも、読める範囲が違う利用者・対象を変えた業務プロファイルに 304 を返さない。"""

    def fetch(etag: str = "") -> Any:
        return api.client.get(f"/schema{path}", headers={"If-None-Match": etag} if etag else {})

    api.sign_in(_principal(admin=True))
    whole = fetch().headers["etag"]
    api.sign_in(_principal("menu.query", profiles=("sales",)))
    scoped = fetch(whole)
    assert scoped.status_code == 200
    etag = scoped.headers["etag"]
    assert fetch(etag).status_code == 304

    repository = api.service._incremental_repository
    assert repository is not None
    profile = repository.get_profile("sales")
    assert profile is not None
    repository.save_profile(
        profile.model_copy(update={"allowed_tables": ["APP.ORDERS", "APP.CUSTOMERS"]}),
        expected_etag=profile.etag,
    )
    changed = fetch(etag)
    assert changed.status_code == 200
    assert changed.headers["etag"] != etag


# ---- DB 構造の再取得の job ----


def test_refresh_job_lists_only_the_objects_in_the_scope(
    api: _Api, monkeypatch: pytest.MonkeyPatch
) -> None:
    targets = [
        SchemaRefreshTargetObject(owner="APP", object_name="ORDERS"),
        SchemaRefreshTargetObject(owner="HR", object_name="STAFF"),
    ]
    job = SchemaRefreshJob(
        job_id="job-1", created_at="now", target_objects=targets, failed_objects=targets[1:]
    )
    monkeypatch.setattr(api.service, "get_active_schema_refresh_job", lambda: job)
    monkeypatch.setattr(api.service, "get_schema_refresh_job", lambda _job_id: job)

    def names(targets: list[dict[str, str]]) -> list[str]:
        return [target["object_name"] for target in targets]

    def read() -> list[tuple[list[str], list[str]]]:
        jobs = [api.get("/refresh-jobs/active")["active_job"], api.get("/refresh-jobs/job-1")]
        return [(names(data["target_objects"]), names(data["failed_objects"])) for data in jobs]

    api.sign_in(_principal("menu.query", SCHEMA_REFRESH_PERMISSION, profiles=("sales",)))
    assert read() == [(["ORDERS"], [])] * 2
    api.sign_in(_principal(PROFILE_MANAGE_PERMISSION))
    assert read() == [(["ORDERS", "STAFF"], ["STAFF"])] * 2


def test_targeted_refresh_outside_the_scope_is_the_same_as_an_unresolved_target(api: _Api) -> None:
    api.sign_in(_principal("menu.query", SCHEMA_REFRESH_PERMISSION, profiles=("sales",)))
    responses = [
        api.client.post(
            "/schema/refresh-jobs",
            json={"mode": "targeted", "target_objects": [{"owner": "HR", "object_name": name}]},
        )
        for name in ("STAFF", "NO_SUCH_OBJECT")
    ]
    assert [response.status_code for response in responses] == [409, 409]
    assert responses[0].json() == responses[1].json()


# ---- 保存先なし・Oracle の SQL ----


def test_scope_without_a_repository_uses_the_current_catalog(api: _Api) -> None:
    api.service._incremental_repository = None
    scope = {"APP.ORDERS", "HR.STAFF"}

    assert api.service.scoped_catalog_head(scope).object_count == 2
    assert [item.owner for item in api.service.scoped_schema_owners(scope).owners] == ["APP", "HR"]


def test_owner_counts_are_narrowed_in_sql() -> None:
    from test_nl2sql_system_object_sql_filter import OWNER, _Database

    database = _Database()
    database.connection.executemany(
        "INSERT INTO NL2SQL_SCHEMA_OBJECTS VALUES (?, ?, ?, ?, '', 1, ?, '')",
        [("HR", "STAFF", "TABLE", "STAFF", 5), ("HR", "PAYROLL", "TABLE", "PAYROLL", 9)],
    )
    repository = OracleIncrementalNl2SqlRepository(connection_factory=database.connect)
    allowed = {f"{OWNER}.EMPLOYEE", f"{OWNER}.V_EMP_DEPT", f"{OWNER}.NL2SQL_JOBS_01", "HR.STAFF"}

    assert repository.schema_owner_counts(allowed) == [(OWNER, 1, 1, 2), ("HR", 1, 0, 5)]
    assert repository.schema_owner_counts(set()) == []
    assert "GROUP BY o.OWNER_NAME" in database.executed[-1]
