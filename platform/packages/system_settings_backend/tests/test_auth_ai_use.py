"""「AI 活用」の共通の権限（3 製品で 1 つ。D-7348・#7350）。

付与は共通の表に 1 つだけ持ち、製品の表に残る前のコードは読まない（引き継がない）。
"""

from __future__ import annotations

import re
from collections.abc import Iterator
from contextlib import contextmanager
from types import SimpleNamespace
from typing import Any

import pytest

from pr_system_settings.auth.ai_use import (
    AI_USE_GROUP,
    AI_USE_PERMISSION_CODES,
    FORMER_AI_USE_PERMISSION_CODES,
    MENU_CHAT,
    MENU_HISTORY,
    ai_use_catalog,
)
from pr_system_settings.auth.store import (
    PRODUCT_ROLE_PERMISSION_TABLES,
    InMemoryAuthStore,
    OracleAuthStore,
)

SHARED = "PLATFORM_ROLE_AI_USE_PERMISSIONS"


class _Cursor:
    """権限の表だけを持つ cursor。3 製品の store が同じ表を読み書きする。"""

    def __init__(self, tables: dict[str, set[tuple[str, str]]]) -> None:
        self.tables = tables
        self.rows: list[tuple[str, str]] = []

    def __enter__(self) -> _Cursor:
        return self

    def __exit__(self, *_args: object) -> None:
        return None

    def execute(self, sql: str, binds: dict[str, Any]) -> None:
        match = re.match(r"(DELETE|INSERT|SELECT).*?(?:FROM|INTO) (\w+)", " ".join(sql.split()))
        assert match is not None, sql
        verb, table = match.groups()
        rows = self.tables.setdefault(table, set())
        if verb == "SELECT":
            self.rows = sorted(row for row in rows if row[0] in binds.values())
        elif verb == "DELETE":
            rows -= {row for row in rows if row[0] == binds["role_id"]}
        else:
            rows.add((binds["role_id"], binds["code"]))

    def fetchall(self) -> list[tuple[str, str]]:
        return self.rows


class _Store(OracleAuthStore):
    def __init__(self, tables: dict[str, set[tuple[str, str]]]) -> None:
        self.tables = tables

    @contextmanager
    def connection(self, *_args: Any, **_kwargs: Any) -> Iterator[Any]:
        yield SimpleNamespace(cursor=lambda: _Cursor(self.tables))


def _read(tables: dict[str, set[tuple[str, str]]], product: str) -> set[str]:
    select = f"SELECT ROLE_ID, PERMISSION_CODE FROM {PRODUCT_ROLE_PERMISSION_TABLES[product]}"
    sets = OracleAuthStore._role_permission_sets(_Cursor(tables), select, ["r1"])
    return sets.get("r1", set())


def test_catalog_is_one_group_and_takes_only_known_product_implies() -> None:
    catalog = ai_use_catalog({MENU_CHAT: ("x.run",)})
    assert {item.group for item in catalog} == {AI_USE_GROUP}
    assert {item.code for item in catalog} == AI_USE_PERMISSION_CODES
    by_code = {item.code: item.implies for item in catalog}
    assert by_code[MENU_CHAT] == ("menu.question_templates", "x.run")
    # 共通のカタログ自体は、製品だけの権限を含まない。
    assert all(set(item.implies) <= AI_USE_PERMISSION_CODES for item in ai_use_catalog())
    with pytest.raises(ValueError, match=r"menu\.upload"):
        ai_use_catalog({"menu.upload": ()})


@pytest.mark.parametrize("product", sorted(PRODUCT_ROLE_PERMISSION_TABLES))
def test_grant_saved_in_one_product_is_read_by_every_product(product: str) -> None:
    others = {
        table: {("r1", f"{key}.kept")}
        for key, table in PRODUCT_ROLE_PERMISSION_TABLES.items()
        if key != product
    }
    tables = {**others, SHARED: {("r1", "menu.query"), ("r2", MENU_HISTORY)}}
    rest = OracleAuthStore._replace_ai_use_permissions(
        _Cursor(tables), "r1", {MENU_CHAT, MENU_HISTORY, f"{product}.own"}
    )

    # 製品の表に書くのは、その製品だけの権限。ほかのロール・ほかの製品の表は変えない。
    assert rest == [f"{product}.own"]
    assert tables == {
        **others,
        SHARED: {("r1", MENU_CHAT), ("r1", MENU_HISTORY), ("r2", MENU_HISTORY)},
    }
    for key in PRODUCT_ROLE_PERMISSION_TABLES:
        assert {MENU_CHAT, MENU_HISTORY} <= _read(tables, key)


@pytest.mark.parametrize("product", sorted(PRODUCT_ROLE_PERMISSION_TABLES))
def test_former_grants_in_product_tables_are_not_inherited(product: str) -> None:
    table = PRODUCT_ROLE_PERMISSION_TABLES[product]
    former = {("r1", code) for code in FORMER_AI_USE_PERMISSION_CODES}
    tables = {table: former | {("r1", f"{product}.own")}}
    assert _read(tables, product) == {f"{product}.own"}

    # ロールの割り当ての、ほかの製品の権限の判定でも数えない（Oracle・InMemory とも）。
    assert _Store(tables).role_permission_codes(["r1"], tables=[table]) == {
        table: {"r1": {f"{product}.own"}}
    }
    memory = InMemoryAuthStore()
    memory.product_role_permissions = {
        table: {"r1": {*FORMER_AI_USE_PERMISSION_CODES, f"{product}.own"}}
    }
    assert memory.role_permission_codes(["r1"], tables=[table]) == {
        table: {"r1": {f"{product}.own"}}
    }
