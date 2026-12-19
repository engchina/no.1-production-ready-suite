"""製品ごとに独立したプロセスで MCP の HTTP 境界を確認する（#6954）。"""

from __future__ import annotations

import os
import subprocess
from collections.abc import Iterator
from typing import Any

import pytest

from .boundary_support import Client, domain, httpx, keys
from .servers import ROOT, TOOLS, command, running_servers


@pytest.fixture
def servers(tmp_path_factory: pytest.TempPathFactory) -> Iterator[Client]:
    with running_servers(tmp_path_factory.mktemp("mcp")) as client:
        yield client


@pytest.mark.parametrize("product", list(TOOLS))
def test_identity(servers: Client, product: str) -> None:
    """integration: http"""

    def discover(token: str) -> set[str]:
        response = servers.rpc(product, "tools/list", {}, token)
        response.raise_for_status()
        return {t["name"] for t in response.json()["result"]["tools"]}

    assert TOOLS[product] <= discover(keys()["reader"])

    def denied(token: str) -> None:
        status = servers.rpc(product, "tools/list", {}, token).status_code
        assert status in (401, 403)

    denied("")
    if product == "nl2sql":
        denied(keys()["pair"])
    else:
        assert TOOLS[product] <= discover(keys()["pair"])
    limited = keys()["limited"]
    if product == "agent":
        assert "agent_list" in discover(limited)
        with httpx.Client(base_url=servers.url(product), trust_env=False) as browser:
            browser.post(
                "/api/auth/login",
                json={"login_user_id": "test-reader", "password": os.environ["BOUNDARY_PASSWORD"]},
            ).raise_for_status()
            cookies = dict(browser.cookies)
            headers = {
                "Cookie": "; ".join(f"{k}={v}" for k, v in cookies.items()),
                "X-CSRF-Token": cookies[domain.DEFAULT_CSRF_COOKIE_NAME],
            }
            browser.get("/api/auth/me", headers=headers).raise_for_status()
            browser.delete(
                "/api/account/api-keys/" + limited.split("_")[1], headers=headers
            ).raise_for_status()
            browser.post("/api/auth/logout", headers=headers).raise_for_status()
            replay = browser.get("/api/auth/me", headers=headers).status_code
            assert replay == 401
    else:
        assert TOOLS[product] <= discover(servers.token(product))
        other = "rag" if product == "nl2sql" else "nl2sql"
        denied(servers.token(other))
    denied(limited)


@pytest.mark.parametrize(
    "product,tool,field",
    [("agent", "agent_list", "agents"), ("nl2sql", "nl2sql_list_profiles", "profiles")],
)
def test_resource_scope(servers: Client, product: str, tool: str, field: str) -> None:
    """integration: http"""

    def items(token: str) -> list[Any]:
        result = servers.call(tool, {}, product=product, token=token)["result"]
        assert not result["isError"]
        return list(result["structuredContent"][field])

    assert items(keys()["reader"])
    if product == "agent":
        restricted = keys()["scoped"]
    else:
        restricted = servers.token(product, profiles=["restricted"])
        assert items(servers.token(product, profiles=["default"]))
    assert not items(restricted)


@pytest.mark.parametrize("product", ["agent", "nl2sql", "rag"])
def test_product(servers: Client, product: str) -> None:
    """integration: http"""
    subprocess.run(
        [*command(product), "check"], cwd=ROOT / product / "backend", timeout=140, check=True
    )
