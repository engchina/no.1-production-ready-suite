"""製品ごとに独立したプロセスで MCP の HTTP 境界を確認する（#6954）。"""

from __future__ import annotations

import json
import os
import secrets
import socket
import subprocess
import time
from collections.abc import Iterator
from contextlib import ExitStack
from pathlib import Path
from typing import Any

import pytest

from scripts.http_integration.boundary_support import Client, api_keys, domain, httpx, keys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
TOOLS = {
    "agent": {"agent_list", "agent_chat", "agent_get_run", "agent_cancel_run"},
    "rag": {"rag_search", "rag_read_source"},
    "nl2sql": {
        "nl2sql_list_profiles",
        "nl2sql_get_profile_schema",
        "nl2sql_query",
        "nl2sql_get_job",
        "nl2sql_cancel_job",
        "nl2sql_cancel_requirement",
    },
}


def command(product: str) -> list[str]:
    backend = ROOT / product / "backend"
    return [str(backend / ".venv/bin/python"), str(HERE / "run.py"), product]


def shutdown(proc: subprocess.Popen[bytes]) -> None:
    proc.terminate()
    try:
        proc.wait(timeout=8)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait()


@pytest.fixture
def servers(tmp_path_factory: pytest.TempPathFactory) -> Iterator[Client]:
    directory = tmp_path_factory.mktemp("mcp")
    with ExitStack() as stack:
        patch = stack.enter_context(pytest.MonkeyPatch.context())
        patch.delenv("PYTHONOPTIMIZE", raising=False)
        for name in list(os.environ):
            if name.startswith(
                ("PLATFORM_", "NL2SQL_", "AGENT_", "RAG_", "OCI_", "OPENAI_", "PYTHONPATH")
            ):
                patch.delenv(name)
        sockets = {}
        urls = {}
        for product in TOOLS:
            sock = stack.enter_context(socket.socket())
            sock.bind(("127.0.0.1", 0))
            sockets[product] = sock
            urls[product] = f"http://127.0.0.1:{sock.getsockname()[1]}"
        tokens = {
            uid: api_keys.new_api_key(name=uid, owner_user_uuid=uid, products=list(TOOLS))[1]
            for uid in ("reader", "peer", "admin", "limited", "pair", "scoped")
        }
        for k, v in {
            "BOUNDARY_DIR": str(directory),
            "BOUNDARY_PASSWORD": secrets.token_urlsafe(32),
            "BOUNDARY_URLS": json.dumps(urls),
            "BOUNDARY_KEYS": json.dumps(tokens),
            "PLATFORM_SERVICE_TOKEN_SECRET": secrets.token_urlsafe(48),
            "PLATFORM_AUTH_MODE": "authenticated",
            "PLATFORM_ENVIRONMENT": "local",
            "AGENT_RUNTIME_REPOSITORY_BACKEND": "memory",
            "AGENT_EXTERNAL_RAG_MCP_URL": urls["rag"] + "/api/mcp",
            "AGENT_EXTERNAL_NL2SQL_MCP_URL": urls["nl2sql"] + "/api/mcp",
            "NO_PROXY": "127.0.0.1,localhost",
        }.items():
            patch.setenv(k, v)
        running = {}
        for product, sock in sockets.items():
            fd = sock.fileno()
            proc = subprocess.Popen(
                [*command(product), "serve", str(fd)],
                cwd=ROOT / product / "backend",
                pass_fds=(fd,),
            )
            stack.callback(shutdown, proc)
            running[product] = proc
            sock.close()
        client = Client()
        deadline = time.monotonic() + 100
        for product, proc in running.items():
            while time.monotonic() < deadline:
                if proc.poll() is not None:
                    pytest.fail(f"{product} が起動中に終了しました")
                try:
                    if (directory / ("loaded-" + product)).exists():
                        response = client.rpc(product, "tools/list", {}, tokens["reader"])
                        response.raise_for_status()
                        break
                except httpx.ConnectError:
                    pass
                time.sleep(0.1)
            else:
                pytest.fail(f"{product} の起動待ちが時間切れです")
        yield client
        assert all(proc.poll() is None for proc in running.values())
        assert not list(directory.glob("server-error-*"))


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
