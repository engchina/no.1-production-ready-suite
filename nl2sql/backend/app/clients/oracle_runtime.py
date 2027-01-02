"""Oracle driver 初期化と DeepSec 用 Thin-only control/data pool。"""

from __future__ import annotations

import importlib
import logging
import re
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager, suppress
from functools import lru_cache
from typing import Any

from pr_backend_core.oracle_dsn import apply_cli_connect_mode
from pr_backend_core.oracle_pool import BoundOraclePool, OraclePoolSize, SharedOraclePool
from pr_backend_core.oracle_session import init_oracle_session

from app.features.nl2sql.oracle_adapter import (
    _APP_CONNECTION_POOL,
    OracleAdapterError,
    OracleNl2SqlAdapter,
    app_connection_pool,
    app_pool_borrowed,
    close_connection_pools,
    ensure_deepsec_thin_mode,
    holding_pool,
    oracle_connect_kwargs,
    prepare_borrowed_connection,
)
from app.settings import Settings, get_settings

logger = logging.getLogger(__name__)
_ORACLE_INVALID_CREDENTIAL_RE = re.compile(r"\bORA-01017\b", re.IGNORECASE)
_ORACLE_ACCOUNT_LOCKED_RE = re.compile(r"\bORA-28000\b", re.IGNORECASE)
DEEPSEC_DATA_USER_INVALID_CREDENTIAL_MESSAGE = (
    "DeepSec DATA USER の Oracle ログインに失敗しました。Deep Data Security 画面で "
    "DATA USER パスワードを保存し直し、DATA USER 認証の「Oracle へ同期」を実行してください。"
    "基盤構成が未適用の場合は「基盤構成を適用」を実行してください。"
)
DEEPSEC_DATA_USER_LOCKED_MESSAGE = (
    "DeepSec DATA USER の Oracle アカウントがロックされているため、業務データに接続できません。"
    "データベース管理者にロックの解除を依頼し、Deep Data Security 画面で DATA USER パスワードを"
    "保存し直して Oracle END USER へ同期してください。"
)
# 業務データの接続の失敗。この接続を使うのは system_admin でない利用者だけなので、Deep Data
# Security・DATA USER・権限に触れない（D-7707）。原因はログに残す。
DATA_CONNECTION_FAILED_MESSAGE = "データベースに接続できません。管理者に連絡してください。"
# DATA USER のログインが資格情報・アカウントのロックで失敗したら、この秒数のあいだ再接続しない。
# 要求のたびにログインを試すと、1 回ごとに接続の確立（遅延の大きいネットワークで約 3 秒）を待ち、
# 失敗したログインの回数で Oracle がアカウントをロックし続ける。設定の保存（`close_oracle_pools`）で
# 忘れる。
DATA_USER_LOGIN_FAILURE_BACKOFF_SECONDS = 60.0
# 時刻の取得（テストで差し替える）。
_monotonic = time.monotonic
# DeepSec の DATA USER の接続 pool（利用者の context を借りるたびに設定し、返すときに消す）。
_DATA_USER_CONNECTION_POOL = SharedOraclePool(name="nl2sql-deepsec-data")


class OraclePoolManager:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self._oracledb: Any | None = None
        self._lock = threading.RLock()
        # DATA USER のログインが失敗した時刻。期間内は再接続せずに失敗させる。
        self._data_login_failed_at: float | None = None

    def validate_deepsec_configuration(self) -> None:
        """共有 DATA USER の direct logon に必要な DeepSec 設定を検証する。"""
        ensure_deepsec_thin_mode(self.settings)
        if (
            self.settings.oracle_deepsec_enabled
            and not self.settings.oracle_deepsec_data_user_password
        ):
            raise OracleAdapterError(
                "NL2SQL_ORACLE_DEEPSEC_DATA_USER_PASSWORD を設定してください。"
            )

    def validate_deepsec_control_configuration(self) -> None:
        """DeepSec 管理 DDL 用の control-plane 設定を検証する。"""
        ensure_deepsec_thin_mode(self.settings)

    def validate_data_user_login(self) -> None:
        """保存済み DATA USER 認証情報で direct logon できることだけを検証する。"""
        ensure_deepsec_thin_mode(self.settings)
        if not self.settings.oracle_deepsec_data_user_password:
            raise OracleAdapterError(
                "NL2SQL_ORACLE_DEEPSEC_DATA_USER_PASSWORD を設定してください。"
            )
        connection: Any | None = None
        pool: Any | None = None
        try:
            with self._lock:
                oracledb = self._load_oracledb()
                self._initialize_driver(oracledb)
                kwargs = oracle_connect_kwargs(
                    self.settings,
                    user=self.settings.oracle_deepsec_data_user,
                    password=self.settings.oracle_deepsec_data_user_password,
                )
                kwargs.update(min=1, max=1, increment=1, session_callback=init_oracle_session)
                pool = oracledb.create_pool(**kwargs)
            connection = pool.acquire()
        except Exception as exc:
            message = _data_user_login_failure_message(exc)
            if message is None:
                raise
            raise OracleAdapterError(message) from exc
        finally:
            if connection is not None:
                with suppress(Exception):
                    connection.close()
            if pool is not None:
                with suppress(Exception):
                    pool.close(force=True)

    @contextmanager
    def control_connection(self) -> Iterator[Any]:
        """アプリの利用者の接続（DDL・PL/SQL・ALTER SESSION を実行する管理の処理）。

        呼び出しの timeout を付けず session の状態も変えるので、pool から借りず単発の接続にする。
        この中の認証・状態の読み書きは、今までどおり pool から借りる。
        """
        ensure_deepsec_thin_mode(self.settings)
        with OracleNl2SqlAdapter(self.settings).connection() as connection:
            prepare_borrowed_connection(connection, call_timeout_ms=0)
            yield connection

    @contextmanager
    def control_read_connection(self) -> Iterator[Any]:
        """アプリの利用者の接続（辞書ビューなどの読み取りだけの管理の処理）。pool から借りる。

        認証・状態と同じ pool なので、借りている間に認証・状態を読まない（入れ子は単発になる）。
        """
        if app_pool_borrowed():
            with OracleNl2SqlAdapter(self.settings).connection() as connection:
                yield connection
            return
        connection = self._get_pool(data_plane=False).acquire()
        try:
            with holding_pool(_APP_CONNECTION_POOL):
                prepare_borrowed_connection(connection, call_timeout_ms=self._call_timeout_ms())
                yield connection
        finally:
            connection.close()

    @contextmanager
    def data_connection(self, actor_user_uuid: str) -> Iterator[Any]:
        if not actor_user_uuid:
            raise OracleAdapterError("データ接続には認証済み actor_user_uuid が必要です。")
        with self._data_connection_raw() as (pool, connection):
            try:
                with connection.cursor() as cursor:
                    cursor.callproc("NL2SQL_DEEPSEC_CTX_PKG.SET_APP_USER_UUID", [actor_user_uuid])
                yield connection
            finally:
                self._clear_context_or_drop(pool, connection)

    @contextmanager
    def unscoped_data_connection(self) -> Iterator[Any]:
        """DeepSec verification の no-context probe 専用。"""
        with self._data_connection_raw() as (pool, connection):
            self._clear_context_or_drop(pool, connection)
            yield connection

    @contextmanager
    def _data_connection_raw(self) -> Iterator[tuple[Any, Any]]:
        try:
            self.validate_deepsec_configuration()
        except OracleAdapterError as exc:
            logger.error("oracle_deepsec_configuration_invalid", exc_info=True)
            raise OracleAdapterError(DATA_CONNECTION_FAILED_MESSAGE) from exc
        if not self.settings.oracle_deepsec_enabled:
            raise OracleAdapterError(DATA_CONNECTION_FAILED_MESSAGE)
        self._raise_if_data_login_recently_failed()
        try:
            pool = self._get_pool(data_plane=True)
            connection = pool.acquire()
        except Exception as exc:
            if _data_user_login_failure_message(exc) is None:
                raise
            self._remember_data_login_failure(exc)
            raise OracleAdapterError(DATA_CONNECTION_FAILED_MESSAGE) from exc
        self._data_login_failed_at = None
        self._apply_call_timeout(connection)
        try:
            yield pool, connection
        finally:
            try:
                connection.close()
            except Exception:
                logger.warning("oracle_data_connection_close_failed", exc_info=True)
                self._drop_connection_once(pool, connection)

    def close(self) -> None:
        _DATA_USER_CONNECTION_POOL.close()
        self._data_login_failed_at = None

    def _raise_if_data_login_recently_failed(self) -> None:
        """直前の DATA USER のログインの失敗から間もなければ、接続を試さずに同じ文で失敗させる。"""

        failed_at = self._data_login_failed_at
        if failed_at is None:
            return
        if _monotonic() - failed_at < DATA_USER_LOGIN_FAILURE_BACKOFF_SECONDS:
            raise OracleAdapterError(DATA_CONNECTION_FAILED_MESSAGE)
        self._data_login_failed_at = None

    def _remember_data_login_failure(self, exc: BaseException) -> None:
        """ログインの失敗を覚え、作った pool を捨てる（次は新しい pool で 1 回だけ試す）。"""

        self._data_login_failed_at = _monotonic()
        _DATA_USER_CONNECTION_POOL.close()
        logger.warning(
            "oracle_deepsec_data_user_login_failed",
            extra={
                "exception_type": type(exc).__name__,
                "account_locked": bool(_ORACLE_ACCOUNT_LOCKED_RE.search(str(exc))),
                "backoff_seconds": DATA_USER_LOGIN_FAILURE_BACKOFF_SECONDS,
            },
        )

    def _get_pool(self, *, data_plane: bool) -> BoundOraclePool:
        """pool の借り口（pool は最初に借りるときに作り、接続の設定が変わったら作り直す）。"""
        with self._lock:
            ensure_deepsec_thin_mode(self.settings)
            self._initialize_driver(self._load_oracledb())
        if not data_plane:
            return app_connection_pool(self.settings)
        _DATA_USER_CONNECTION_POOL.resize(
            OraclePoolSize.for_process(self.settings.oracle_pool_size)
        )
        return _DATA_USER_CONNECTION_POOL.bind(
            apply_cli_connect_mode(
                oracle_connect_kwargs(
                    self.settings,
                    user=self.settings.oracle_deepsec_data_user,
                    password=self.settings.oracle_deepsec_data_user_password,
                )
            )
        )

    def _load_oracledb(self) -> Any:
        if self._oracledb is None:
            self._oracledb = importlib.import_module("oracledb")
        return self._oracledb

    def _initialize_driver(self, oracledb: Any) -> None:
        ensure_deepsec_thin_mode(self.settings)
        if self.settings.oracle_driver_mode == "thin":
            return
        if not self.settings.oracle_client_lib_dir:
            return
        if getattr(oracledb, "is_thin_mode", lambda: True)():
            oracledb.init_oracle_client(lib_dir=self.settings.oracle_client_lib_dir)

    def _call_timeout_ms(self) -> int:
        return int(max(1.0, float(self.settings.nl2sql_oracle_call_timeout_seconds)) * 1000)

    def _apply_call_timeout(self, connection: Any) -> None:
        if hasattr(connection, "call_timeout"):
            connection.call_timeout = self._call_timeout_ms()

    def _clear_context_or_drop(self, pool: Any, connection: Any) -> None:
        try:
            with connection.cursor() as cursor:
                cursor.callproc("NL2SQL_DEEPSEC_CTX_PKG.CLEAR_APP_USER")
        except Exception as exc:
            logger.warning("oracle_deepsec_context_clear_failed", exc_info=True)
            self._drop_connection_once(pool, connection)
            raise OracleAdapterError(DATA_CONNECTION_FAILED_MESSAGE) from exc

    def _drop_connection_once(self, pool: Any, connection: Any) -> None:
        marker = "_nl2sql_oracle_pool_dropped"
        if getattr(connection, marker, False):
            return
        with suppress(Exception):
            setattr(connection, marker, True)
        with suppress(Exception):
            pool.drop(connection)


def _data_user_login_failure_message(exc: BaseException) -> str | None:
    """DATA USER のログインの失敗（資格情報・アカウントのロック）なら、管理者に出す文を返す。"""

    text = str(exc)
    cause = exc.__cause__
    if cause is not None:
        text = f"{text} {cause}"
    if _ORACLE_ACCOUNT_LOCKED_RE.search(text):
        return DEEPSEC_DATA_USER_LOCKED_MESSAGE
    if _ORACLE_INVALID_CREDENTIAL_RE.search(text):
        return DEEPSEC_DATA_USER_INVALID_CREDENTIAL_MESSAGE
    return None


@lru_cache
def get_oracle_pool_manager() -> OraclePoolManager:
    return OraclePoolManager(get_settings())


def close_oracle_pools() -> None:
    if get_oracle_pool_manager.cache_info().currsize:
        get_oracle_pool_manager().close()
    get_oracle_pool_manager.cache_clear()
    close_connection_pools()
