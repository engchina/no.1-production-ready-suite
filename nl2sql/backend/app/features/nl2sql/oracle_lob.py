"""python-oracledb の列の受け取り方（JSON CLOB を文字列で、時差つきの日時を ISO 8601 で）と、
長い文字列の渡し方（CLOB の bind）の補助。"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from importlib import import_module
from typing import Any

_TIME_ZONE_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.FF6TZH:TZM'

# 文字列の bind を CLOB で送る長さ（UTF-8 のバイト数。RAG の #2342 と同じ）。
CLOB_BIND_BYTES = 4000


def bind_as_clob(cursor: Any, *names: str) -> None:
    """次の実行の bind の型を CLOB にする。"""

    cursor.setinputsizes(**dict.fromkeys(names, import_module("oracledb").DB_TYPE_CLOB))


def execute_with_clob(cursor: Any, sql: str, binds: Mapping[str, Any]) -> None:
    """長い文字列を CLOB で bind して実行する。CLOB の列へ書く SQL は必ずこれを通す（#7793）。

    python-oracledb（thin）は `str` を VARCHAR で送る。8,192 バイト以上の VARCHAR を CLOB の列へ
    渡すと、同じ bind を 2 か所で使う `MERGE` は ORA-03146 になり、接続も壊れる。短い文字列は
    そのまま送り、一時 LOB の往復を増やさない。VARCHAR2 の列へは DB が暗黙に変換する。
    """

    names = [
        name
        for name, value in binds.items()
        if isinstance(value, str) and len(value.encode("utf-8")) >= CLOB_BIND_BYTES
    ]
    if names:
        bind_as_clob(cursor, *names)
    cursor.execute(sql, binds)


def _clob_as_text_handler() -> Callable[[Any, Any], Any] | None:
    try:
        oracledb = import_module("oracledb")
    except Exception:  # pragma: no cover - optional driver boundary
        return None

    def output_type_handler(inner_cursor: Any, metadata: Any) -> Any:
        if metadata.type_code is not oracledb.DB_TYPE_CLOB:
            return None
        return inner_cursor.var(
            oracledb.DB_TYPE_LONG,
            arraysize=inner_cursor.arraysize,
        )

    return output_type_handler


def configure_clob_fetch_as_text(cursor: Any) -> None:
    """CLOB locator の行単位 read を避け、DB_TYPE_LONG として一括取得する。"""

    handler = _clob_as_text_handler()
    if handler is not None:
        cursor.outputtypehandler = handler


def configure_connection_clob_fetch_as_text(connection: Any) -> None:
    """接続のすべての query で、CLOB 列を文字列として fetch する（#904）。

    CLOB を LOB locator で受け取ると、`read()` のたびに DB との往復が 1 回増える（遅延の大きい
    ネットワークでは 1 行ごとに約 0.4 秒）。状態の保存先（`NL2SQL_*` の表の JSON CLOB）の接続に
    当て、行と一緒に本文を受け取る。OUT bind（`cursor.var(DB_TYPE_CLOB)`）には影響しない。
    """

    handler = _clob_as_text_handler()
    if handler is not None:
        connection.outputtypehandler = handler


def time_zone_as_iso_sql(expression: str) -> str:
    """時差つきの日時の列を、DB で `datetime.isoformat()` と同じ形の文字にする式（D-7694）。

    地域名の時間帯も、その日時の時差（夏時間を含む）にする。小数秒は値があるときだけ残す。
    """
    return f"REPLACE(TO_CHAR({expression}, '{_TIME_ZONE_FORMAT}'), '.000000')"


def execute_query_keeping_time_zone(
    cursor: Any, sql: str, binds: Mapping[str, Any] | None = None
) -> list[Any]:
    """SELECT を実行し、列の記述（元の列の名前と型）を返す。時差つきの列の値は ISO 8601 の文字。

    python-oracledb（4.0.2 の thin mode）は、時差つきの列を時差の無い `datetime` にし、地域名の
    時間帯は DPY-3022 で読めない。`outputtypehandler` で文字を指定しても、元の型で受け取った後に
    driver が文字にするので、どちらも直らない。このため、時差つきの列があるときだけ、外側の SELECT
    で DB に文字へ変換させて読み直す（ほかの SELECT の往復は増やさない。#904）。
    """
    oracledb = import_module("oracledb")

    def run(statement: str) -> None:
        if binds:
            cursor.execute(statement, dict(binds))
        else:
            cursor.execute(statement)

    unreadable: Exception | None = None
    try:
        run(sql)
    except oracledb.NotSupportedError as exc:
        unreadable = exc
    description = list(cursor.description or [])
    zoned = [
        len(column) > 1 and column[1] is oracledb.DB_TYPE_TIMESTAMP_TZ for column in description
    ]
    if not any(zoned):
        if unreadable is not None:
            raise unreadable
        return description
    # 列は位置で名付け直す（重名・名前の無い式のため）。元の SELECT の後の改行は、末尾の `--` の
    # 注釈に `)` を巻き込ませないため。
    names = [f"C{index}" for index in range(len(description))]
    outputs = ", ".join(
        f"{time_zone_as_iso_sql(name)} AS {name}" if is_zoned else name
        for name, is_zoned in zip(names, zoned, strict=True)
    )
    try:
        run(
            f"WITH PRS_RESULT ({', '.join(names)}) AS (\n{sql}\n) "  # nosec B608
            f"SELECT {outputs} FROM PRS_RESULT"
        )
    except oracledb.DatabaseError as exc:
        # FOR UPDATE・順序の NEXTVAL などは副問い合わせに入れられない。元の SELECT のまま読む
        # （時差は付かない）。中止と接続の失敗は、続けずに伝える。
        if isinstance(exc, oracledb.OperationalError):
            raise
        run(sql)
    return description
