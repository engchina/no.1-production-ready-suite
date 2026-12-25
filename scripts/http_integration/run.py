"""製品の仮想環境内で検査用サーバーまたは検査クライアントを実行する。"""

from __future__ import annotations

import asyncio
import importlib
import json
import os
import socket
import sys
import time
from pathlib import Path
from typing import Any

uvicorn = importlib.import_module("uvicorn")
support = importlib.import_module("boundary_support")
config_module = importlib.import_module("pr_backend_core.config")
logging_module = importlib.import_module("pr_backend_core.logging")


def main() -> None:
    product, mode = sys.argv[1:3]
    config_module.isolate_env_files_for_tests(product.upper() + "_")
    sys.path.extend([str(Path.cwd()), str(Path.cwd() / "tests")])
    module = importlib.import_module("browser_boundary" if mode == "browser" else "http_boundary")
    if mode == "check":
        module.check(support.Client())
        return
    app = module.build_app()

    warmup = mode != "browser" and os.getenv("SUITE_WARM_HTTP_POOL") == "1"

    async def wrapped(scope: Any, receive: Any, send: Any) -> None:
        nonlocal warmup
        if warmup:
            # 起動確認で既定のプールを先に使い、遅延生成をスレッドの漏れと区別する。
            warmup = False
            await asyncio.gather(*(asyncio.to_thread(time.sleep, 0.05) for _ in range(32)))

        if product in {"rag", "nl2sql"} and (support.shared_dir() / ("outage-" + product)).exists():
            # 意図した停止だけを記録し、アプリ自身の 5xx は従来どおり検出する。
            (support.shared_dir() / ("rejected-" + product)).touch()
            await send(
                {"type": "http.response.start", "status": 503, "headers": [(b"retry-after", b"0")]}
            )
            await send({"type": "http.response.body", "body": b""})
            return

        def mark_error(detail: str) -> None:
            # 失敗した要求を後から特定できるよう、method・path と状態だけを残す（#7204）。
            # query・本文・例外の文言は、認証情報や質問を含み得るので残さない。
            request = f"{scope.get('method', scope['type'])} {scope.get('path', '')}"
            with (support.shared_dir() / ("server-error-" + product)).open("a") as log:
                log.write(f"{request} {detail}\n")

        async def checked_send(message: Any) -> None:
            if message.get("status", 0) >= 500:
                mark_error(str(message["status"]))
            await send(message)

        try:
            support.apply_changes(product)
            await app(scope, receive, checked_send)
        except Exception as error:
            mark_error(json.dumps(logging_module.safe_exception_fields(error)))
            raise

    sock = socket.socket(fileno=int(sys.argv[3]))
    config = uvicorn.Config(
        wrapped,
        lifespan="off",
        access_log=False,
        log_level="error",
        proxy_headers=False,
    )
    server = uvicorn.Server(config)
    (support.shared_dir() / ("loaded-" + product)).touch()
    server.run(sockets=[sock])


if __name__ == "__main__":
    main()
