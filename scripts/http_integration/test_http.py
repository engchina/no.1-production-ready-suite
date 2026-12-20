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
                json={
                    "login_user_id": "test-reader",
                    "password": os.environ["BOUNDARY_PASSWORD"],
                },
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
        [*command(product), "check"],
        cwd=ROOT / product / "backend",
        timeout=140,
        check=True,
    )


@pytest.fixture
def warmed_servers(
    tmp_path_factory: pytest.TempPathFactory, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Client]:
    # 通常の短時間検査と夜間の連続検査で同じ測定開始条件にする。
    monkeypatch.setenv("SUITE_WARM_HTTP_POOL", "1")
    with running_servers(tmp_path_factory.mktemp("soak")) as client:
        yield client


def test_parallel_access_and_recovery(
    warmed_servers: Client, capsys: pytest.CaptureFixture[str]
) -> None:
    """integration: http"""
    from concurrent.futures import ThreadPoolExecutor
    from statistics import quantiles
    from time import perf_counter, sleep

    from .soak import measure, verify

    servers = warmed_servers
    credentials = keys()

    def request(task: tuple[str, str]) -> float:
        product, user = task
        start = perf_counter()
        if product == "rag" and user != "limited":
            data = servers.call(
                "rag_search",
                {"query": "合成項目", "search_answer_profile_id": "bv-1"},
                product=product,
                user=user,
            )["result"]
            assert not data["isError"]
            expected = {"d1", "d2"} if user == "reader" else {"d1"}
            assert {e["document_id"] for e in data["structuredContent"]["evidence"]} == expected
            return perf_counter() - start
        response = servers.rpc(product, "tools/list", {}, credentials[user])
        elapsed = perf_counter() - start
        if user == "limited" and product != "agent":
            assert response.status_code in (401, 403)
        else:
            response.raise_for_status()
            assert TOOLS[product] <= {t["name"] for t in response.json()["result"]["tools"]}
        return elapsed

    # 同時に別の利用者と拒否対象を混ぜ、毎回の認証とリクエスト後の資源を確認する。
    batch = [(product, user) for user in ("reader", "peer", "limited") for product in TOOLS]
    with ThreadPoolExecutor(max_workers=6) as pool:
        # 同時検索するワーカーも基準値の測定前に使う。
        list(pool.map(request, [("rag", "reader"), ("rag", "peer")] * 3))
        list(pool.map(request, batch * 2))
        before = measure(servers)
        started = perf_counter()
        seconds = int(os.getenv("SUITE_SOAK_SECONDS", "0"))
        if not 0 <= seconds <= 1800:
            raise ValueError("SUITE_SOAK_SECONDS は 0〜1800 秒で指定してください")
        total = 0
        timings: list[float] = []
        while True:
            if seconds:
                # 製品の制限を変えず、1 分間に各製品 120 件未満に抑える。
                sleep(max(0.0, started + total // len(batch) * 2 - perf_counter()))
            tasks = batch if seconds else batch * 20
            timings.extend(pool.map(request, tasks))
            total += len(tasks)
            duration = perf_counter() - started
            if seconds and total % (len(batch) * 15) and duration < seconds:
                continue
            after = measure(servers)
            with capsys.disabled():
                print(
                    f"HTTP {total} 件 {duration:.1f} 秒 {total / duration:.1f} 件/秒 "
                    f"直近 {len(timings)} 件 p95 {quantiles(timings, n=100)[94] * 1000:.1f} ms"
                )
                # 漸増も検出できるよう、初回の値を固定して比較する。
                verify(before, after)
            timings.clear()
            if duration >= seconds:
                break


@pytest.mark.parametrize(
    "product,tool",
    [
        ("agent", "agent_get_run"),
        ("rag", "rag_read_source"),
        ("nl2sql", "nl2sql_get_job"),
    ],
)
def test_mcp_protocol_and_error_recovery(servers: Client, product: str, tool: str) -> None:
    """integration: http"""
    headers = {"Authorization": "Bearer " + keys()["reader"]}
    with httpx.Client(base_url=servers.url(product), headers=headers, trust_env=False) as client:
        path = "/api/mcp"
        rpc = {"jsonrpc": "2.0", "id": "合成-1", "method": "initialize"}
        version = "2025-06-18"
        reply = client.post(path, json={**rpc, "params": {"protocolVersion": version}})
        assert reply.status_code == 200
        body = reply.json()
        assert body["id"] == rpc["id"] and body["jsonrpc"] == "2.0"
        assert body["result"]["protocolVersion"] == version
        assert "tools" in body["result"]["capabilities"]

        client.headers["MCP-Protocol-Version"] = version
        notice = client.post(path, json={"jsonrpc": "2.0", "method": "notifications/initialized"})
        assert notice.status_code == 202 and not notice.content

        # HTTP での拒否と JSON-RPC のエラー、既知のツールの引数エラーを区別する。
        malformed = client.post(path, content=b"{", headers={"Content-Type": "application/json"})
        unsupported = client.post(path, json=rpc, headers={"MCP-Protocol-Version": "unsupported"})
        for response, code in [(malformed, -32700), (unsupported, -32600)]:
            assert response.status_code == 400
            error = response.json()
            assert error["id"] is None and error["jsonrpc"] == "2.0"
            assert error["error"]["code"] == code and "result" not in error

        for method, params, code in [
            ("synthetic/unknown", {}, -32601),
            ("tools/call", {"name": "synthetic_unknown"}, -32602),
        ]:
            response = client.post(path, json={**rpc, "method": method, "params": params})
            assert response.status_code == 200
            error = response.json()
            assert error["id"] == rpc["id"] and error["jsonrpc"] == "2.0"
            assert error["error"]["code"] == code and "result" not in error

        call = {"name": tool, "arguments": {}}
        response = client.post(path, json={**rpc, "method": "tools/call", "params": call})
        assert response.status_code == 200
        body = response.json()
        assert body["id"] == rpc["id"] and "error" not in body
        assert body["result"]["isError"] is True
        details = body["result"]["structuredContent"]
        assert details["error_code"] == "MCP_TOOL_ARGUMENTS_INVALID"
        assert details["details"]["errors"]

        # 異常応答の後も同じクライアントで数値の ID を保って正常に応答する。
        pong = client.post(path, json={**rpc, "id": 0, "method": "ping"})
        assert pong.status_code == 200
        assert pong.json() == {"jsonrpc": "2.0", "id": 0, "result": {}}


def test_frontend_contracts(servers: Client) -> None:
    """integration: http"""
    from .contracts import check_api_keys

    check_api_keys(servers)


def test_disable_user_blocks_existing_session_and_mcp_key(servers: Client) -> None:
    """integration: http"""
    # 各製品は独立の合成ストアを使う。無効化の操作も製品ごとに行う。
    for product in TOOLS:
        with httpx.Client(base_url=servers.url(product), trust_env=False) as client:

            def login(user: str) -> dict[str, str]:
                client.cookies.clear()
                client.post(
                    "/api/auth/login",
                    json={
                        "login_user_id": "test-" + user,
                        "password": os.environ["BOUNDARY_PASSWORD"],
                    },
                ).raise_for_status()
                return {
                    "Cookie": "; ".join(f"{k}={v}" for k, v in client.cookies.items()),
                    "X-CSRF-Token": client.cookies[domain.DEFAULT_CSRF_COOKIE_NAME],
                }

            reader = login("reader")
            peer = login("peer")
            admin = login("admin")
            assert client.get("/api/auth/me", headers=reader).status_code == 200
            assert servers.rpc(product, "tools/list", {}, keys()["reader"]).status_code == 200
            accounts = client.get("/api/security/users", headers=admin).raise_for_status()
            target = next(u for u in accounts.json()["data"] if u["login_user_id"] == "test-reader")
            client.post(
                f"/api/security/users/{target['user_uuid']}/disable",
                headers=admin,
                json={"version": target["version"]},
            ).raise_for_status()
            assert client.get("/api/auth/me", headers=reader).status_code == 401
            assert servers.rpc(product, "tools/list", {}, keys()["reader"]).status_code in (
                401,
                403,
            )
            assert client.get("/api/auth/me", headers=peer).status_code == 200
            assert servers.rpc(product, "tools/list", {}, keys()["peer"]).status_code == 200


def _agent_result(client: Client, tool: str, **args: Any) -> dict[str, Any]:
    response = client.call(tool, args, product="agent")["result"]
    assert not response["isError"]
    result: dict[str, Any] = response["structuredContent"]
    return result


_ChangedAccess = tuple[Client, str, str, dict[str, Any]]


@pytest.fixture(scope="class")
def changed_access(
    tmp_path_factory: pytest.TempPathFactory,
) -> Iterator[_ChangedAccess]:
    # 同じ利用者が既に取得した履歴と、新しい実行の途中で権限が変わる場合を分ける。
    with running_servers(tmp_path_factory.mktemp("scope")) as client:
        (client.dir / "access-check").touch()
        args = {"agent_id": "boundary", "question": "合成項目の原文を確認", "wait_seconds": 25}
        initial = _agent_result(client, "agent_chat", **args)
        assert initial["status"] == "completed"
        run_id = initial["run_id"]
        first = _agent_result(client, "agent_get_run_observation", run_id=run_id, limit=1)
        assert first["evidence"][0]["document_id"] == "d1"
        cursor = first["next_cursor"]
        assert cursor and first["withheld_evidence_count"] == 0
        page = _agent_result(client, "agent_get_run_observation", run_id=run_id, cursor=cursor)
        assert "d2" in {e["document_id"] for e in page["evidence"]}
        (client.dir / "revoke-after-search").touch()
        response = _agent_result(client, "agent_chat", **args)
        assert response["status"] == "completed"
        yield client, run_id, cursor, response


class TestAgentAccessChange:
    def test_model_receives_only_authorized_source(self, changed_access: _ChangedAccess) -> None:
        """integration: http"""
        client, _, _, response = changed_access
        assert "許可された資料だけ" in response["answer"]
        assert "原文限定B" not in str(response)
        observed = _agent_result(client, "agent_get_run_observation", run_id=response["run_id"])
        assert sorted(c["name"] for c in observed["tool_calls"]) == [
            "rag__rag_read_source",
            "rag__rag_read_source",
            "rag__rag_search",
        ]
        assert "原文限定B" not in str(observed)
        assert not (client.dir / "writes").exists()

    def test_history_filters_past_evidence(self, changed_access: _ChangedAccess) -> None:
        """integration: http"""
        client, run_id, _, _ = changed_access
        observed = _agent_result(client, "agent_get_run_observation", run_id=run_id)
        assert {e["document_id"] for e in observed["evidence"]} == {"d1"}
        assert observed["withheld_evidence_count"] >= 1
        assert observed["evidence_total"] == len(observed["evidence"])
        assert "合成項目 B" not in str(observed)

    def test_previous_cursor_cannot_restore_withheld_evidence(
        self, changed_access: _ChangedAccess
    ) -> None:
        """integration: http"""
        client, run_id, cursor, _ = changed_access
        page = _agent_result(client, "agent_get_run_observation", run_id=run_id, cursor=cursor)
        assert all(e["document_id"] == "d1" for e in page["evidence"])
        assert page["next_cursor"] is None
        assert "合成項目 B" not in str(page) and "B.pdf" not in str(page)

    def test_past_answer_does_not_restore_sources(self, changed_access: _ChangedAccess) -> None:
        """integration: http"""
        client, run_id, _, _ = changed_access
        result = _agent_result(client, "agent_get_run", run_id=run_id)
        assert result["status"] == "completed"
        assert "合成項目 B" not in str(result) and "B.pdf" not in str(result)
        assert result["withheld_evidence_count"] >= 1

    def test_other_user_cannot_read_run(self, changed_access: _ChangedAccess) -> None:
        """integration: http"""
        client, run_id, _, _ = changed_access
        denied = client.call(
            "agent_get_run_observation", {"run_id": run_id}, product="agent", user="peer"
        )["result"]
        assert denied["isError"]
        assert "合成項目" not in str(denied)

    def test_permission_change_does_not_delete_the_document(
        self, changed_access: _ChangedAccess
    ) -> None:
        """integration: http"""
        client, _, _, _ = changed_access
        doc = {"document_id": "d2", "chunk_id": "c2"}
        denied = client.call("rag_read_source", doc, product="rag")["result"]
        assert denied["isError"] and denied["structuredContent"]["error_code"] == "source_not_found"
        allowed = client.call("rag_read_source", doc, product="rag", user="admin")["result"]
        assert not allowed["isError"] and allowed["structuredContent"]["text"] == "原文限定B"


_Outages = tuple[Client, dict[tuple[str, str], dict[str, Any]]]
_QUERY = "nl2sql__nl2sql_query"
_SEARCH = "rag__rag_search"
_WRITE = "boundary_write"


@pytest.fixture(scope="class")
def outages(tmp_path_factory: pytest.TempPathFactory) -> Iterator[_Outages]:
    # 同じプロセスのまま片方の停止、両方の停止、片方の復旧、両方の復旧を順に確認する。
    with running_servers(tmp_path_factory.mktemp("outages")) as client:
        results = {}
        for order, first, second in (("sql", "nl2sql", "rag"), ("search", "rag", "nl2sql")):
            for offline in (first, "rag nl2sql", second, ""):
                (client.dir / "joint-query").write_text(f"{order} {offline}")
                try:
                    run = _agent_result(
                        client,
                        "agent_chat",
                        agent_id="boundary",
                        question="合成項目と一覧を確認",
                        wait_seconds=25,
                    )
                    rejected = {
                        product
                        for product in ("rag", "nl2sql")
                        if (client.dir / f"rejected-{product}").exists()
                    }
                finally:
                    for product in ("rag", "nl2sql"):
                        (client.dir / f"outage-{product}").unlink(missing_ok=True)
                        (client.dir / f"rejected-{product}").unlink(missing_ok=True)
                observed = _agent_result(client, "agent_get_run_observation", run_id=run["run_id"])
                writes = client.dir / "writes"
                results[order, offline] = {
                    "run": run,
                    "rejected": rejected,
                    "observed": observed,
                    "writes": writes.read_text() if writes.exists() else "",
                }
        yield client, results


class TestAgentOutages:
    @pytest.mark.parametrize(
        ("order", "offline", "rejected", "available"),
        [
            ("sql", "nl2sql", {"nl2sql"}, "rag"),
            ("sql", "rag nl2sql", {"rag", "nl2sql"}, None),
            ("sql", "rag", {"rag"}, "nl2sql"),
            # 資料の検索が先に止まると後続の排他操作（照会）は送信前に止まる。
            ("search", "rag", {"rag"}, None),
            ("search", "rag nl2sql", {"rag"}, None),
            ("search", "nl2sql", {"nl2sql"}, "rag"),
        ],
    )
    def test_failed_dependencies(
        self, outages: _Outages, order: str, offline: str, rejected: set[str], available: str | None
    ) -> None:
        """integration: http"""
        _, results = outages
        item = results[order, offline]
        assert item["rejected"] == rejected
        run = item["run"]
        observed = item["observed"]
        assert not run["in_progress"]
        calls = observed["tool_calls"]
        assert sorted(call["name"] for call in calls) == sorted([_SEARCH, _QUERY, _WRITE])
        for call in calls:
            product = call["name"].split("__")[0]
            if product == available:
                assert call["status"] == "completed"
            else:
                assert call["status"] == "failed"
                assert call["error_code"] == (
                    "mcp.http_error" if product in rejected else "tool.predecessor_incomplete"
                )
        if available is None:
            assert run["status"] == "failed" and not run.get("answer")
        else:
            assert run["status"] == "completed"
            assert ("資料だけ" if available == "rag" else "一覧だけ") in run["answer"]

    @pytest.mark.parametrize("order", ["sql", "search"])
    def test_new_request_after_recovery(self, outages: _Outages, order: str) -> None:
        """integration: http"""
        _, results = outages
        item = results[order, ""]
        assert not item["rejected"]
        assert item["run"]["status"] == "completed" and "記録しました" in item["run"]["answer"]
        calls = item["observed"]["tool_calls"]
        assert sorted(c["name"] for c in calls) == sorted([_SEARCH, _QUERY, _WRITE])
        assert all(c["status"] == "completed" for c in calls)

    def test_write_count_matches_complete_pairs_only(self, outages: _Outages) -> None:
        """integration: http"""
        _, results = outages
        expected = ""
        for (_, offline), item in results.items():
            if not offline:
                expected += "1\n"
            assert item["writes"] == expected

    def test_exclusive_query_stops_after_failed_search(self, outages: _Outages) -> None:
        """integration: http"""
        client, _ = outages
        # 照会が先で RAG が停止中の 1 回と、双方復旧後の 2 回。
        assert (client.dir / "executed").read_text() == "111"

    @pytest.mark.parametrize("order", ["sql", "search"])
    def test_no_stale_evidence_after_recovery(self, outages: _Outages, order: str) -> None:
        """integration: http"""
        client, results = outages
        for offline in ("rag", "nl2sql", "rag nl2sql", ""):
            item = results[order, offline]
            history = _agent_result(
                client, "agent_get_run_observation", run_id=item["run"]["run_id"]
            )
            assert history["status"] == item["run"]["status"]
            assert {e["document_id"] for e in history["evidence"]} == (
                set() if "rag" in offline else {"d1", "d2"}
            )

    @pytest.mark.parametrize("offline", ["rag nl2sql", "nl2sql", ""])
    def test_peer_cannot_inspect_error_or_recovered_results(
        self, outages: _Outages, offline: str
    ) -> None:
        """integration: http"""
        client, results = outages
        run = results["sql", offline]["run"]
        denied = client.call(
            "agent_get_run_observation", {"run_id": run["run_id"]}, product="agent", user="peer"
        )["result"]
        assert denied["isError"]
        assert all(
            value not in str(denied) for value in ("合成項目", "DEPARTMENT-1", "mcp.http_error")
        )
