"""Wiki の構築は、KB の画面の権限と構築の権限の両方を要求する（D-7048）。"""

import pytest

from app.api.routes import wiki
from app.config import get_settings
from app.main import app
from app.rag.wiki_jobs import current_actor
from app.security.permissions import (
    KNOWLEDGE_BASES_MANAGE,
    MENU_KNOWLEDGE_BASES,
    WIKI_BUILD,
    expand_permissions,
    grants_all_knowledge_bases,
)
from tests.security_support import enable_production_auth, login
from tests.support import AsgiTestClient

BASE = "/api/knowledge-bases/kb-a/wiki"
WRITES = [("PUT", BASE), ("POST", f"{BASE}/retry"), ("POST", f"{BASE}/documents/doc-a/retry")]


def test_roles_are_not_broadened() -> None:
    assert WIKI_BUILD in expand_permissions([KNOWLEDGE_BASES_MANAGE])
    assert expand_permissions([MENU_KNOWLEDGE_BASES]) == {MENU_KNOWLEDGE_BASES}
    assert expand_permissions([WIKI_BUILD]) == {WIKI_BUILD}
    assert not grants_all_knowledge_bases([WIKI_BUILD])


def test_build_needs_both_permissions_and_state_needs_only_the_menu(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    auth = enable_production_auth(monkeypatch)
    for name, codes in {
        "viewer": [MENU_KNOWLEDGE_BASES],
        "alone": [WIKI_BUILD],
        "builder": [MENU_KNOWLEDGE_BASES, WIKI_BUILD],
    }.items():
        auth.user_with_permissions(name, codes, knowledge_base_ids=["kb-a"])

    class Oracle:
        async def get_knowledge_base_config(self, _kb: str) -> None:
            return None  # 許可された要求は、KB の確認で 404 になる。

    monkeypatch.setattr(wiki, "OracleClient", Oracle)
    client = AsgiTestClient(app)
    for name, read, write in [("viewer", 404, 403), ("alone", 403, 403), ("builder", 404, 404)]:
        headers = login(client, name)
        assert client.get(BASE, headers=headers).status_code == read
        for method, url in WRITES:
            response = client.request(method, url, headers=headers, json={"enabled": True})
            assert response.status_code == write, (name, url)


@pytest.mark.asyncio
async def test_worker_requires_the_current_build_permission(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    auth = enable_production_auth(monkeypatch)
    viewer = auth.user_with_permissions(
        "viewer", [MENU_KNOWLEDGE_BASES], knowledge_base_ids=["kb-a"]
    )
    alone = auth.user_with_permissions("alone", [WIKI_BUILD], knowledge_base_ids=["kb-a"])
    builder = auth.user_with_permissions(
        "builder", [MENU_KNOWLEDGE_BASES, WIKI_BUILD], knowledge_base_ids=["kb-a"]
    )
    for user in (viewer, alone):
        with pytest.raises(PermissionError):
            await current_actor(user.user_uuid, get_settings())
    context = await current_actor(builder.user_uuid, get_settings())
    assert context.allowed_knowledge_base_ids == frozenset({"kb-a"})
