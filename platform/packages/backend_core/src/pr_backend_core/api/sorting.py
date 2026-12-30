"""サーバー側でページングする一覧の、列見出しでの並べ替え（サービス横断で共通。#7461）。

- `sort_params()` の依存で `sort`（列）/ `order`（`asc` / `desc`）を受け取る。一覧に無い列は 422。
- 並べ替えはページングの前に全件へ行う。Oracle は `sort_order_by_sql()`、メモリ上の一覧は
  `sort_rows()`。
- 値の無い行はどちらの向きでも末尾に置き、同じ値の行は一覧の既定の順にする（ページをまたいで順が
  変わらない）。
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from fastapi import Query

#: 長い文（質問など）を並べ替えるときに比べる先頭の文字数。NLSSORT の値が、
#: MAX_STRING_SIZE=STANDARD の上限（2000 バイト）に収まる長さ（1 文字は約 8 バイト）。
TEXT_SORT_PREFIX_CHARS = 200


@dataclass(frozen=True, slots=True)
class ListSort:
    """利用者が見出しで選んだ並べ替え。"""

    key: str
    descending: bool


def sort_params(
    *keys: str, default: str, default_descending: bool = False
) -> Callable[..., ListSort | None]:
    """`sort` / `order` を受け取る FastAPI の依存を作る。既定の並びと同じなら None を返す。

    使い方: `sort: Annotated[ListSort | None, Depends(sort_params("name", "updated_at",
    default="name"))]`。
    """
    if default not in keys:
        raise ValueError(f"default は keys のどれかにする: {default}")
    default_order = "desc" if default_descending else "asc"

    def dependency(
        sort: str = Query(default, pattern=f"^({'|'.join(keys)})$", description="並べ替える列"),
        order: str = Query(default_order, pattern="^(asc|desc)$", description="並べ替えの向き"),
    ) -> ListSort | None:
        if (sort, order) == (default, default_order):
            return None
        return ListSort(key=sort, descending=order == "desc")

    return dependency


def text_sort_sql(expression: str, *, clob: bool = False) -> str:
    """長い文を日本語の辞書順で比べる式（先頭だけを比べる）。名前は `natural_name_order_sql`。

    CLOB の列は `clob=True`。先頭だけを文字列にする（VARCHAR2 の 4000 バイトを超えて切り出すと
    ORA-06502 になる）。
    """
    head = (
        f"DBMS_LOB.SUBSTR({expression}, {TEXT_SORT_PREFIX_CHARS}, 1)"
        if clob
        else f"SUBSTR({expression}, 1, {TEXT_SORT_PREFIX_CHARS})"
    )
    return f"NLSSORT({head}, 'NLS_SORT=JAPANESE_M')"


def sort_order_by_sql(
    sort: ListSort | None, expressions: Mapping[str, str | Sequence[str]], *, default: str
) -> str:
    """`ORDER BY` の並び。`expressions` は列ごとの SQL の式（固定の SQL だけ。値は渡さない）。

    `default` は一覧の既定の並び（一意な ID で終わる）で、同じ値の行の順にも使う。
    """
    if sort is None:
        return default
    selected = expressions[sort.key]
    columns = [selected] if isinstance(selected, str) else selected
    direction = "DESC" if sort.descending else "ASC"
    return ", ".join([*(f"{column} {direction} NULLS LAST" for column in columns), default])


def sort_rows[T](
    rows: Iterable[T], sort: ListSort | None, values: Mapping[str, Callable[[T], Any]]
) -> list[T]:
    """既定の順に並んだ `rows` を並べ替える（SQL の `sort_order_by_sql` と同じ規則）。"""
    items = list(rows)
    if sort is None:
        return items
    value = values[sort.key]
    filled = [row for row in items if value(row) not in (None, "")]
    empty = [row for row in items if value(row) in (None, "")]
    # reverse=True でも、同じ値の行は元の順のまま。
    return [*sorted(filled, key=value, reverse=sort.descending), *empty]
