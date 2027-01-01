"""製品ごとに独立したプロセスで MCP の HTTP 境界を確認する（#6954）。"""

from __future__ import annotations

import json
import os
import re
import secrets
import socket
import subprocess
import sys
import time
from collections.abc import Iterator
from contextlib import ExitStack, contextmanager
from functools import partial
from pathlib import Path
from tempfile import TemporaryFile

import pytest

from .boundary_support import Client, api_keys, httpx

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


def report_exit(
    product: str,
    proc: subprocess.Popen[bytes],
    failure: type[BaseException] | None,
    *_: object,
) -> None:
    """検査が失敗したとき、止める前にサーバーが落ちていたら終了コードを残す（#7640）。

    負の値は signal（-9 は強制終了、-11 は不正なメモリの参照）。
    """
    code = proc.poll()
    if failure is not None and code is not None:
        print(product, "検査中に終了:", code, file=sys.stderr)


@contextmanager
def running_servers(
    directory: Path, browser: str = "", database: dict[str, str] | None = None
) -> Iterator[Client]:
    def report_errors() -> None:
        # 呼び出し側の検査が先に失敗しても、落ちた要求を CI のログに残す（#7204）。
        for path in sorted(directory.glob("server-error-*")):
            print(path.name, path.read_text(), sep="\n", file=sys.stderr)

    with ExitStack() as stack:
        stack.callback(report_errors)
        patch = stack.enter_context(pytest.MonkeyPatch.context())
        patch.delenv("PYTHONOPTIMIZE", raising=False)
        for name in list(os.environ):
            if name.startswith(
                ("PLATFORM_", "NL2SQL_", "AGENT_", "RAG_", "OCI_", "OPENAI_", "PYTHONPATH")
            ):
                patch.delenv(name)
        for name in ("ORACLE_CI_PASSWORD", "PLAYWRIGHT_HERMETIC_API", "FRONTEND_BASE_PATH"):
            patch.delenv(name, raising=False)
        sockets = {}
        urls = {}
        for product in TOOLS if browser in ("", "agent") else [browser]:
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
            "AGENT_EXTERNAL_RAG_MCP_URL": urls.get("rag", "") + "/api/mcp",
            "AGENT_EXTERNAL_NL2SQL_MCP_URL": urls.get("nl2sql", "") + "/api/mcp",
            "NO_PROXY": "127.0.0.1,localhost",
        }.items():
            patch.setenv(k, v)
        running = {}
        temp_dir = (directory / "tmp").resolve()
        temp_dir.mkdir()
        logs = stack.enter_context(TemporaryFile(dir=directory)) if browser else None
        if logs is not None:
            secrets_to_check = [
                *tokens.values(),
                os.environ["BOUNDARY_PASSWORD"],
                os.environ["PLATFORM_SERVICE_TOKEN_SECRET"],
                (database or {})["PLATFORM_ORACLE_PASSWORD"],
            ]
            if database and "BOUNDARY_READER_PASSWORD" in database:
                secrets_to_check.append(database["BOUNDARY_READER_PASSWORD"])

            def inspect_log(failure: type[BaseException] | None, *_: object) -> None:
                logs.seek(0)
                data = logs.read()
                if any(value.encode() in data for value in secrets_to_check):
                    raise RuntimeError("サーバーログに認証情報が含まれています")
                if re.search(
                    rb"(?i)(?:bearer +[a-z0-9_.-]{12,}|pr_session=|pr_csrf=|set-cookie:)", data
                ):
                    raise RuntimeError("ログに認証ヘッダーまたは Cookie が含まれています")
                if failure is not None:
                    # 認証情報が無いと確かめたログだけを、検査が失敗したときに残す（#7514）。
                    print("サーバーログ", data.decode(errors="replace"), sep="\n", file=sys.stderr)

            stack.push(inspect_log)
        for product, sock in sockets.items():
            fd = sock.fileno()
            env = os.environ.copy()
            env["TMPDIR"] = str(temp_dir)
            # native の異常終了でも、落ちた場所の stack をログに残す（#7640）。
            env["PYTHONFAULTHANDLER"] = "1"
            mode = "serve"
            if product == browser:
                mode = "browser"
                env.update(database or {})
                if product == "agent":
                    env["AGENT_RUNTIME_REPOSITORY_BACKEND"] = "oracle_checkpoint"
            proc = subprocess.Popen(
                [*command(product), mode, str(fd)],
                env=env,
                stdout=logs,
                stderr=logs,
                cwd=ROOT / product / "backend",
                pass_fds=(fd,),
            )
            stack.callback(shutdown, proc)
            stack.push(partial(report_exit, product, proc))
            running[product] = proc
            sock.close()
        client = Client()
        client.pids = {name: proc.pid for name, proc in running.items()}
        deadline = time.monotonic() + 100
        for product, proc in running.items():
            while time.monotonic() < deadline:
                if proc.poll() is not None:
                    pytest.fail(f"{product} が起動中に終了しました")
                try:
                    if (directory / ("loaded-" + product)).exists():
                        if product == browser:
                            auth = httpx.get(urls[product] + "/api/auth/me", trust_env=False)
                            assert auth.status_code == 401
                            break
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
