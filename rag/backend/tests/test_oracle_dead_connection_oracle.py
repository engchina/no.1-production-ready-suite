"""SQL の途中で DB との接続が切れても、process を落とさない（実 Oracle。#7649）。

python-oracledb の thin mode は、切れた接続の ``call_timeout`` を変えると SIGSEGV で落ちる。
替え玉では確かめられないので、実物の driver と接続で確かめる。
"""

from __future__ import annotations

import os
import socket
from typing import Any, cast

import pytest

from app.clients.oracle import OracleClient, _fetch_all
from app.clients.oracle_call_timeout import db_call_timeout
from app.config import get_settings
from tests import _oracle_test_db


def _sockets() -> set[int]:
    found = set()
    for name in os.listdir("/proc/self/fd"):
        try:
            if os.readlink(f"/proc/self/fd/{name}").startswith("socket:"):
                found.add(int(name))
        except OSError:
            continue
    return found


@pytest.mark.usefixtures("oracle_db")
def test_connection_lost_during_sql_is_an_error_not_a_crash() -> None:
    before = _sockets()
    connection = _oracle_test_db._connect()
    opened = _sockets() - before
    if not connection.thin:
        connection.close()
        pytest.skip("thin mode の driver の不具合を確かめるテストです。")

    class Pool:
        def acquire(self) -> Any:
            return connection

    def lose_connection(borrowed: Any) -> Any:
        for fd in opened:
            with socket.socket(fileno=os.dup(fd)) as opened_socket:
                opened_socket.shutdown(socket.SHUT_RDWR)
        try:
            return _fetch_all(borrowed, "SELECT 1 AS N FROM DUAL", {})
        finally:
            # driver の中の通信の片付けまで進める（この状態で call_timeout を変えると落ちる）。
            assert not borrowed.is_healthy()

    client = OracleClient(settings=get_settings(), pool=cast(Any, Pool()))
    with db_call_timeout(30), pytest.raises(Exception, match="DPY-4011"):
        client._run_with_connection(lose_connection)
