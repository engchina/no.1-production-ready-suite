"""画面が応答を待つのをやめたか（停止した・接続が切れた）を、同期の処理の途中で確かめる。"""

from __future__ import annotations

import threading
from collections.abc import Callable

import anyio
from anyio.lowlevel import current_token
from fastapi import Request


def client_disconnect_probe(request: Request) -> Callable[[], bool]:
    """同期の endpoint で作る。返す関数はどの thread からも呼べる。

    分からなければ、待っているとみなす。
    """
    try:
        token = anyio.from_thread.run_sync(current_token)
    except RuntimeError:  # endpoint の thread ではない（直接呼んだ）
        return lambda: False
    lock = threading.Lock()

    def disconnected() -> bool:
        try:
            with lock:
                return bool(anyio.from_thread.run(request.is_disconnected, token=token))
        except RuntimeError:  # server の終了
            return False

    return disconnected
