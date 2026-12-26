"""KB の画面、操作、対象範囲と実行時の再認可を別々に確認する（D-7048）。"""

from dataclasses import replace
from unittest.mock import Mock

import pytest

from app.api.routes import graph_config
from app.clients import graph_config_store as store
from app.config import get_settings
from app.main import app
from app.rag import graph_dispatch as worker
from app.rag import wiki_jobs
from app.rag.request_context import (
    audit_request_context_for_principal,
    current_audit_request_context,
)
from app.schemas.graph_config import GraphConfigData, GraphConfigUpdate
from app.security.domain import as_principal
from app.security.permissions import (
    GRAPH_ACTIONS,
    GRAPH_BUILD,
    GRAPH_DISPLAY,
    GRAPH_EDIT,
    KNOWLEDGE_BASES_MANAGE,
    MENU_GRAPH_SEARCH,
    MENU_KNOWLEDGE_BASES,
    expand_permissions,
    grants_all_knowledge_bases,
)
from tests.security_support import enable_production_auth, login
from tests.support import AsgiTestClient

BASE = "/api/knowledge-bases/kb-a/graph/"


def test_roles_are_not_broadened() -> None:
    assert set(GRAPH_ACTIONS) <= expand_permissions([KNOWLEDGE_BASES_MANAGE])
    assert expand_permissions([MENU_KNOWLEDGE_BASES]) == {MENU_KNOWLEDGE_BASES}
    assert expand_permissions(GRAPH_ACTIONS) == set(GRAPH_ACTIONS)
    assert not grants_all_knowledge_bases(GRAPH_ACTIONS)
    assert MENU_GRAPH_SEARCH not in expand_permissions([KNOWLEDGE_BASES_MANAGE])


@pytest.mark.parametrize("code", GRAPH_ACTIONS)
def test_each_role_needs_the_menu_and_only_the_selected_kb(
    monkeypatch: pytest.MonkeyPatch, code: str
) -> None:
    auth = enable_production_auth(monkeypatch)
    auth.user_with_permissions("alone", [code], knowledge_base_ids=["kb-a"])
    auth.user_with_permissions(
        "delegated", [code, MENU_KNOWLEDGE_BASES], knowledge_base_ids=["kb-a"]
    )
    client = AsgiTestClient(app)

    class Oracle:
        async def _fetch_one(self, sql: str, binds: dict[str, object]) -> dict[str, object] | None:
            assert current_audit_request_context().graph_actions == {code}
            assert "access_knowledge_base_id_0" in sql
            assert binds["access_knowledge_base_id_0"] == "kb-a"
            return {"revision": None} if binds["kb_id"] == "kb-a" else None

    monkeypatch.setattr(graph_config, "OracleClient", Oracle)
    url = BASE + "config"
    assert client.get(url, headers=login(client, "alone")).status_code == 403
    headers = login(client, "delegated")
    assert client.get(url, headers=headers).status_code == 200
    assert client.get(url.replace("kb-a", "kb-b"), headers=headers).status_code == 404
    for method, path, actions in [
        ("PUT", "config", {GRAPH_EDIT, GRAPH_DISPLAY}),
        ("POST", "builds", {GRAPH_BUILD}),
    ]:
        # 本文が空なので許可済みの操作は入力検証で止まる。モデルを呼び出さない。
        response = client.request(method, BASE + path, headers=headers, json={})
        assert response.status_code == (422 if code in actions else 403)


def test_system_admin_role_can_use_graph(monkeypatch: pytest.MonkeyPatch) -> None:
    """システム管理者のロールは権限の行を持たないが、Graph の画面で弾かれない（#7217）。"""
    auth = enable_production_auth(monkeypatch)
    auth.create_user("role-admin", system_admin=True)
    client = AsgiTestClient(app)

    class Oracle:
        async def _fetch_one(self, sql: str, binds: dict[str, object]) -> dict[str, object] | None:
            assert current_audit_request_context().graph_actions == set(GRAPH_ACTIONS)
            return {"revision": None}

    monkeypatch.setattr(graph_config, "OracleClient", Oracle)
    headers = login(client, "role-admin")
    assert client.get(BASE + "config", headers=headers).status_code == 200
    for method, path in [("PUT", "config"), ("POST", "builds")]:
        # 本文が空なので、権限を通ると入力検証で止まる。
        assert client.request(method, BASE + path, headers=headers, json={}).status_code == 422


@pytest.mark.asyncio
async def test_system_admin_role_can_build(monkeypatch: pytest.MonkeyPatch) -> None:
    """Graph と Wiki の構築の実行時の再確認でも、システム管理者のロールを弾かない（#7217）。"""
    auth = enable_production_auth(monkeypatch)
    actor = auth.create_user("role-admin", system_admin=True).user_uuid
    context = await wiki_jobs.current_actor(actor, get_settings())
    context = replace(context, graph_actions=frozenset(GRAPH_ACTIONS))
    monkeypatch.setattr(worker, "current_audit_request_context", Mock(return_value=context))
    assert await worker._authorized(actor)


def test_config_and_color_require_different_grants() -> None:
    current = GraphConfigData.model_validate(
        {
            "revision": 1,
            "display_revision": 1,
            "config": {"schema_version": 1, "entity_types": [{"id": "a", "name": "型 A"}]},
            "display": {"roles": [["a", "technical"]]},
        }
    )
    payload = current.model_dump(mode="json", include={"display", "config"})

    def update() -> GraphConfigUpdate:
        return GraphConfigUpdate.model_validate(
            dict(**payload, expected_revision=1, expected_display_revision=1)
        )

    payload["display"] = {"roles": [["a", "group"]]}
    store._authorize_update(current, update(), frozenset({GRAPH_DISPLAY}))
    with pytest.raises(PermissionError):
        store._authorize_update(current, update(), frozenset({GRAPH_EDIT}))
    payload["config"]["entity_types"] = [{"id": "b", "name": "型 B"}]
    payload["display"] = {"roles": [["b", "primary"]]}
    store._authorize_update(current, update(), frozenset({GRAPH_EDIT}))
    with pytest.raises(PermissionError):
        store._authorize_update(current, update(), frozenset({GRAPH_DISPLAY}))


@pytest.mark.asyncio
async def test_worker_fresh_grants_and_scope(monkeypatch: pytest.MonkeyPatch) -> None:
    auth = enable_production_auth(monkeypatch)
    user = auth.user_with_permissions(
        "builder", [MENU_KNOWLEDGE_BASES, GRAPH_BUILD], knowledge_base_ids=["kb-a"]
    )
    actor = user.user_uuid
    principal = as_principal(auth.service.principal_for_worker(actor))
    context = audit_request_context_for_principal(
        {},
        request_id="test",
        user_uuid=actor,
        allowed_knowledge_base_ids=principal.allowed_knowledge_base_ids,
        allowed_search_answer_profile_ids=principal.allowed_search_answer_profile_ids,
        all_users_visible=False,
        settings=get_settings(),
    )
    monkeypatch.setattr(worker, "current_audit_request_context", Mock(return_value=context))
    assert not await worker._authorized(actor)
    context = replace(context, graph_actions=frozenset(GRAPH_ACTIONS))
    monkeypatch.setattr(worker, "current_audit_request_context", Mock(return_value=context))
    assert await worker._authorized(actor)
    # 公開まで構築の権限だけで進む。構築の権限を外したら続けない（#7174）。
    context = replace(context, graph_actions=frozenset(GRAPH_ACTIONS) - {GRAPH_BUILD})
    monkeypatch.setattr(worker, "current_audit_request_context", Mock(return_value=context))
    assert not await worker._authorized(actor)
    assert not await worker._authorized("other")
