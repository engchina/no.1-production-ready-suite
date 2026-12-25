"""KB ごとの Graph 設定。実際の認証と対象範囲を通し、SQL の実行だけを置き換える。"""

from typing import Any

import pytest

from app.api.routes import graph_config
from app.clients import graph_config_store as store
from app.main import app
from app.security.permissions import KNOWLEDGE_BASES_MANAGE, MENU_KNOWLEDGE_BASES
from tests.security_support import enable_production_auth, login
from tests.support import AsgiTestClient

client = AsgiTestClient(app)
URL = "/api/knowledge-bases/kb-a/graph/config"
UPDATE: dict[str, Any] = {
    "expected_revision": 0,
    "expected_display_revision": 0,
    "config": {"schema_version": 1, "entity_types": [{"id": "a", "name": "型 A"}]},
    "display": {"roles": []},
}


@pytest.fixture
def api(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    auth = enable_production_auth(monkeypatch)
    manager = auth.user_with_permissions(
        "manager", [KNOWLEDGE_BASES_MANAGE], knowledge_base_ids=["kb-a"]
    )
    auth.user_with_permissions("reader", [MENU_KNOWLEDGE_BASES], knowledge_base_ids=["kb-a"])
    data: dict[str, Any] = {"status": "ACTIVE", "changes": [], "row": {"revision": None}}

    def read(conn: Any, sql: str, binds: dict[str, Any]) -> Any:
        # KB 管理権限は全 KB を対象にする。個別の範囲は下のテストで確認する。
        assert "access_knowledge_base_id_0" not in sql
        if binds["kb_id"] != "kb-a":
            return None
        if "FOR UPDATE" in sql:
            data["locked"] = True
            return {"status": data["status"]}
        return {"status": data["status"], "tenant_id_hash": None, **data["row"]}

    def write(conn: Any, sql: str, binds: dict[str, Any], **kwargs: Any) -> None:
        assert data.pop("locked")
        assert binds["actor"] == manager.user_uuid
        assert binds["kb_id"] == "kb-a"
        data["changes"].append(sql.split()[0])
        data["row"] = {
            "revision": binds["rev"],
            "config_json": binds["payload"],
            "config_digest": binds["digest"],
        }

    class Oracle:
        async def _fetch_one(self, sql: str, binds: dict[str, Any]) -> Any:
            return read(self, sql, binds)

        async def _run_transaction(self, operation: Any) -> Any:
            return operation(self)

    monkeypatch.setattr(graph_config, "OracleClient", Oracle)
    monkeypatch.setattr(store, "_fetch_one", read)
    monkeypatch.setattr(store, "_execute", write)
    data["manager"] = login(client, "manager")
    data["reader"] = login(client, "reader")
    return data


def test_initial_save_revision_and_display(api: dict[str, Any]) -> None:
    headers = api["manager"]
    initial = client.get(URL, headers=headers).json()["data"]
    assert initial["config"]["mode"] == "automatic"
    assert initial["revision"] == initial["display_revision"] == 0
    saved = client.put(URL, json=UPDATE, headers=headers).json()["data"]
    assert saved["revision"] == 1 and saved["config"]["mode"] == "typed"
    assert client.get(URL, headers=headers).json()["data"] == saved
    assert client.put(URL, json=UPDATE, headers=headers).status_code == 409
    duplicate = {**UPDATE, "expected_revision": 1}
    assert client.put(URL, json=duplicate, headers=headers).json()["data"] == saved
    color = {**duplicate, "display": {"roles": [["a", "technical"]]}}
    digest = api["row"]["config_digest"]
    changed = client.put(URL, json=color, headers=headers).json()["data"]
    assert changed["revision"] == 1 and changed["display_revision"] == 1
    assert changed["display"] == color["display"] and api["row"]["config_digest"] == digest
    assert client.put(URL, json=duplicate, headers=headers).status_code == 409
    replace = {
        **color,
        "expected_display_revision": 1,
        "config": {**saved["config"], "mode": "automatic"},
    }
    result = client.put(URL, json=replace, headers=headers).json()["data"]
    assert result["revision"] == 2 and result["display_revision"] == 1
    assert api["changes"] == ["INSERT", "UPDATE", "INSERT"]


@pytest.mark.parametrize("method", ["GET", "PUT"])
def test_scope_and_management_permission(method: str, api: dict[str, Any]) -> None:
    kwargs = {"json": UPDATE} if method == "PUT" else {}
    assert client.request(method, URL, headers=api["reader"], **kwargs).status_code == 403
    other = URL.replace("kb-a", "kb-b")
    assert client.request(method, other, headers=api["manager"], **kwargs).status_code == 404
    assert not api["changes"]


def test_archived(api: dict[str, Any]) -> None:
    api["status"] = "ARCHIVED"
    assert client.put(URL, json=UPDATE, headers=api["manager"]).status_code == 409
    assert not api["changes"]


@pytest.mark.parametrize(
    "invalid",
    [
        {"expected_revision": False},
        {"expected_display_revision": -1},
        {"display": {"roles": [["b", "primary"]]}},
        {"display": {"roles": [["a", "red"]]}},
        {"config": {"schema_version": 1, "mode": "typed"}},
        {"actor_uuid": "other"},
    ],
)
def test_reject_invalid_values(invalid: dict[str, Any], api: dict[str, Any]) -> None:
    response = client.put(URL, json={**UPDATE, **invalid}, headers=api["manager"])
    assert response.status_code == 422
    assert not api["changes"]


@pytest.mark.asyncio
async def test_restricted_tenant_and_kb(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.clients.oracle import OracleClient
    from app.rag.request_context import (
        AuditRequestContext,
        reset_audit_request_context,
        set_audit_request_context,
    )
    from app.schemas.graph_config import GraphConfigUpdate

    def read(conn: Any, sql: str, binds: dict[str, Any]) -> None:
        assert "access_knowledge_base_id_0" in sql and ":tenant_id_hash" in sql
        assert binds == {
            "kb_id": "kb-b",
            "access_knowledge_base_id_0": "kb-a",
            "tenant_id_hash": "tenant",
        }

    async def fetch(sql: str, binds: dict[str, Any]) -> None:
        read(None, sql, binds)

    async def transaction(operation: Any) -> None:
        operation(None)

    oracle = OracleClient()
    monkeypatch.setattr(oracle, "_fetch_one", fetch)
    monkeypatch.setattr(oracle, "_run_transaction", transaction)
    monkeypatch.setattr(store, "_fetch_one", read)
    token = set_audit_request_context(
        AuditRequestContext(
            user_uuid="u", allowed_knowledge_base_ids=frozenset({"kb-a"}), tenant_id_hash="tenant"
        )
    )
    try:
        repo = store.GraphConfigStore(oracle)
        assert await repo.get("kb-b") is None
        assert await repo.save("kb-b", GraphConfigUpdate.model_validate(UPDATE)) is None
    finally:
        reset_audit_request_context(token)


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "config/export"),
        ("POST", "config/preview"),
        ("GET", "trial-documents"),
        ("POST", "trial-estimates"),
        ("POST", "suggestions"),
        ("POST", "previews"),
    ],
)
def test_retired_operations_do_not_exist(method: str, path: str, api: dict[str, Any]) -> None:
    """型の提案と試し抽出、設定の取り込みと書き出しは無い（#6998）。"""
    url = URL.removesuffix("config") + path
    body: dict[str, Any] = {"json": {}} if method == "POST" else {}
    assert client.request(method, url, headers=api["manager"], **body).status_code == 404
    assert not api["changes"]
