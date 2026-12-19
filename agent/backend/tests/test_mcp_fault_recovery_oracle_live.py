"""実 HTTP の MCP 再試行と Oracle の確定前・確定後の障害を組み合わせる。"""

from __future__ import annotations

import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Event, Thread
from uuid import uuid4

import oracledb
import pytest

from app.features.agent.config import McpConnectionConfig
from app.features.agent.tools import (
    OPERATION_KEY_META,
    OUTCOME_UNKNOWN,
    ExternalToolError,
    McpConnectionClient,
    ToolInvocationContext,
)
from app.oracle_connection import platform_oracle_connection

pytestmark = pytest.mark.skipif(
    os.getenv("AGENT_RUN_ORACLE_INTEGRATION") != "1", reason="実 Oracle の結合検査のみ"
)


def test_recovery_across_commit_boundary() -> None:
    """未確定なら同じ操作を再試行し、確定後の応答喪失なら再送しない。"""
    table = "T" + uuid4().hex[:20].upper()
    attempts: list[str] = []
    release = Event()
    committed = Event()

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            message = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            key = message["params"]["_meta"][OPERATION_KEY_META]
            attempts.append(key)
            if len(attempts) == 1:
                self.respond(429)
                return
            # 2 回目だけ書き込み途中で一意制約に違反させる。pool 返却時に
            # ロールバックされなければ 3 回目の同じキーの挿入も失敗する。
            try:
                with platform_oracle_connection() as conn, conn.cursor() as cur:
                    insert = f"INSERT INTO {table} (OP_ID) VALUES (:op)"
                    cur.execute(insert, op=key)
                    if len(attempts) == 2:
                        cur.execute(insert, op=key)
                    conn.commit()
            except oracledb.IntegrityError:
                self.respond(503)
                return
            if key == "lost":
                # 確定後に応答を保留し、クライアントの実際の読み取り期限を超える。
                committed.set()
                release.wait(10)
                return
            self.respond(200, message["id"])

        def respond(self, status: int, request_id: str = "") -> None:
            body = json.dumps(
                {
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "result": {"structuredContent": {"ok": True}},
                }
            ).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Retry-After", "0")
            self.end_headers()
            self.wfile.write(body)

    with platform_oracle_connection() as observer, observer.cursor() as cur:
        cur.execute(f"CREATE TABLE {table} (OP_ID VARCHAR2(64) PRIMARY KEY)")
        try:
            with HTTPServer(("127.0.0.1", 0), Handler) as server:
                config = McpConnectionConfig(
                    server_id="synthetic",
                    base_url=f"http://127.0.0.1:{server.server_port}/mcp",
                    auth_mode="none",
                    session_id="test-session",
                    timeout_seconds=10,
                )
                client = McpConnectionClient(
                    config, context=ToolInvocationContext(user_uuid="reader")
                )
                worker = Thread(target=server.serve_forever, daemon=True)
                worker.start()
                try:
                    assert client.call_tool("write", {}, operation_key="first") == {"ok": True}
                    assert attempts == ["first"] * 3
                    config.timeout_seconds = 2
                    try:
                        with pytest.raises(ExternalToolError) as failure:
                            client.call_tool("write", {}, operation_key="lost")
                        assert committed.is_set()
                        assert failure.value.code == "mcp.timeout"
                        assert failure.value.details["outcome"] == OUTCOME_UNKNOWN
                    finally:
                        release.set()
                    config.timeout_seconds = 10
                    assert client.call_tool("write", {}, operation_key="next") == {"ok": True}
                finally:
                    release.set()
                    server.shutdown()
                    worker.join()
            assert attempts == ["first"] * 3 + ["lost", "next"]
            cur.execute(f"SELECT OP_ID FROM {table} ORDER BY OP_ID")
            assert cur.fetchall() == [("first",), ("lost",), ("next",)]
        finally:
            cur.execute(f"DROP TABLE {table} PURGE")
