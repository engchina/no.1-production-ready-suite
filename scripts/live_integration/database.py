"""開発環境の Wallet と Autonomous Database 固有の読み取りを確かめる。"""

import os

from app.oracle_connection import (
    platform_oracle_connect_kwargs,
    platform_oracle_connection,
)
from app.settings import get_settings


def main() -> None:
    if os.getenv("SUITE_LIVE_SYNTHETIC") != "1":
        raise SystemExit(2)
    settings = get_settings()
    if not platform_oracle_connect_kwargs(settings).get("wallet_location"):
        raise RuntimeError("Wallet が必要です")
    with (
        platform_oracle_connection(settings) as connection,
        connection.cursor() as cursor,
    ):
        connection.call_timeout = 15000
        cursor.execute("SELECT SYS_CONTEXT('USERENV','CLOUD_SERVICE'), :n + 1 FROM dual", n=41)
        service, result = cursor.fetchone()
        if not service or result != 42:
            raise RuntimeError("接続先の確認に失敗しました")
        cursor.execute("SELECT COUNT(*) FROM session_privs WHERE privilege = 'CREATE SESSION'")
        if cursor.fetchone()[0] != 1:
            raise RuntimeError("接続権限を確認できません")
        cursor.execute("SELECT 1 FROM dba_load_operations WHERE 1=0")
        if cursor.fetchone() is not None:
            raise RuntimeError("空の結果が必要です")


if __name__ == "__main__":
    main()
