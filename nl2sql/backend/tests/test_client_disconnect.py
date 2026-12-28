"""画面が待つのをやめたことを、処理中の別の thread から見つける。"""

from __future__ import annotations

import threading
import time

import anyio.to_thread
import httpx
import pytest
import uvicorn
from fastapi import FastAPI, Request

from app.features.nl2sql.client_disconnect import client_disconnect_probe


def test_disconnect_is_seen_from_another_thread() -> None:
    """接続の切断は、endpoint とは別の thread・event loop からも分かる（実際の server）。"""
    seen = threading.Event()
    app = FastAPI()

    def work(request: Request) -> None:
        stopped = client_disconnect_probe(request)

        def poll() -> None:
            limit = time.monotonic() + 5
            while time.monotonic() < limit and not seen.is_set():
                if stopped():
                    seen.set()
                time.sleep(0.05)

        worker = threading.Thread(target=poll)
        worker.start()
        worker.join()

    # conftest が同期の endpoint を別の thread で動かすように替えるので、本番と同じ形で動かす。
    @app.post("/wait")
    async def endpoint(request: Request) -> None:
        await anyio.to_thread.run_sync(work, request)

    server = uvicorn.Server(uvicorn.Config(app, port=0, log_level="error"))
    thread = threading.Thread(target=server.run)
    thread.start()
    try:
        while not server.started:
            time.sleep(0.01)
        port = server.servers[0].sockets[0].getsockname()[1]
        with pytest.raises(httpx.ReadTimeout):
            httpx.post(f"http://127.0.0.1:{port}/wait", json={}, timeout=0.5)
        assert seen.wait(3)
    finally:
        server.should_exit = True
        thread.join()
