"""列見出しでの並べ替えの共通部品（#7461）。"""

from typing import Annotated

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

from pr_backend_core.api import ListSort, sort_order_by_sql, sort_params, sort_rows, text_sort_sql


def test_sort_params_accept_only_listed_columns_and_omit_the_default() -> None:
    app = FastAPI()

    @app.get("/items")
    def items(
        sort: Annotated[
            ListSort | None,
            Depends(
                sort_params("name", "updated_at", default="updated_at", default_descending=True)
            ),
        ],
    ) -> list[object]:
        return [] if sort is None else [sort.key, sort.descending]

    client = TestClient(app)
    assert client.get("/items").json() == []
    assert client.get("/items?sort=updated_at&order=desc").json() == []
    assert client.get("/items?sort=updated_at&order=asc").json() == ["updated_at", False]
    assert client.get("/items?sort=name&order=desc").json() == ["name", True]
    for query in ("sort=secret", "sort=name%0A", "sort=name&order=up"):
        assert client.get(f"/items?{query}").status_code == 422

    with pytest.raises(ValueError, match="default"):
        sort_params("name", default="unknown")


def test_sort_order_by_sql_puts_empty_values_last_and_ends_with_the_default() -> None:
    expressions = {"name": ("NATURAL", "NAME"), "size": "SIZE_BYTES"}
    default = "CREATED_AT DESC, ID DESC"
    assert sort_order_by_sql(None, expressions, default=default) == default
    assert (
        sort_order_by_sql(ListSort("size", True), expressions, default=default)
        == "SIZE_BYTES DESC NULLS LAST, CREATED_AT DESC, ID DESC"
    )
    assert (
        sort_order_by_sql(ListSort("name", False), expressions, default=default)
        == "NATURAL ASC NULLS LAST, NAME ASC NULLS LAST, CREATED_AT DESC, ID DESC"
    )


@pytest.mark.parametrize(("descending", "expected"), [(False, "bcade"), (True, "abcde")])
def test_sort_rows_keeps_the_original_order_of_equal_rows_and_empty_last(
    descending: bool, expected: str
) -> None:
    rows = [("d", None), ("a", 2), ("b", 0), ("e", None), ("c", 0)]
    ordered = sort_rows(rows, ListSort("value", descending), {"value": lambda row: row[1]})
    assert "".join(row[0] for row in ordered) == expected
    assert sort_rows(rows, None, {}) == rows


def test_text_sort_sql_compares_only_the_start_of_the_text() -> None:
    assert text_sort_sql("TITLE") == "NLSSORT(SUBSTR(TITLE, 1, 200), 'NLS_SORT=JAPANESE_M')"
    assert "DBMS_LOB.SUBSTR(QUESTION, 200, 1)" in text_sort_sql("QUESTION", clob=True)
