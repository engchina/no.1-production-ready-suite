"""実行中の SELECT を DB ドライバーで止め、利用者の接続枠を再び使えることを確かめる。"""

import os
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from time import sleep

import oracledb
import pytest

from app.features.nl2sql.oracle_adapter import (
    OracleNl2SqlAdapter,
    close_runtime_connection_pool,
)
from app.security.request_actor import actor_scope

pytestmark = pytest.mark.skipif(
    os.getenv("NL2SQL_RUN_ORACLE_INTEGRATION") != "1", reason="実 Oracle での結合検査のみ"
)

# スキーマに関数を残さず、CPU や他セッションのロックを使わずに待つ。
_WAIT = """
WITH FUNCTION delay_value RETURN NUMBER IS
BEGIN
    DBMS_SESSION.SLEEP(5);
    RETURN 42;
END;
SELECT delay_value() FROM dual
"""


@pytest.mark.parametrize("cancel", [True, False], ids=["interrupt", "timeout"])
def test_running_select_releases_runtime_slot(
    live_catalog_adapter: OracleNl2SqlAdapter, cancel: bool
) -> None:
    settings = live_catalog_adapter.settings.model_copy(
        update={"nl2sql_oracle_runtime_pool_max": 1, "nl2sql_oracle_call_timeout_seconds": 15}
    )
    adapter = OracleNl2SqlAdapter(settings)
    try:
        with actor_scope("reader"):
            with adapter.runtime_connection(call_timeout_seconds=10 if cancel else 1) as conn:
                started = Event()

                def execute() -> None:
                    with conn.cursor() as cursor:
                        started.set()
                        cursor.execute(_WAIT)
                        cursor.fetchone()

                with ThreadPoolExecutor(max_workers=1) as pool:
                    pending = pool.submit(execute)
                    assert started.wait(3)
                    if cancel and not pending.done():
                        # 呼出し中の接続を別スレッドから中断する。画面の段階間取消とは異なる。
                        sleep(0.3)
                        conn.cancel()
                    expected = (
                        "ORA-01013"
                        if cancel
                        else "DPY-4024|DPI-1067|socket timed out while recovering"
                    )
                    with pytest.raises(oracledb.Error, match=expected):
                        pending.result(timeout=12)

            with adapter.runtime_connection() as next_conn:
                assert next_conn.call_timeout == 15_000
            assert adapter.execute_select("SELECT 42 AS K FROM DUAL", 1).rows == [{"K": 42}]
    finally:
        close_runtime_connection_pool()
