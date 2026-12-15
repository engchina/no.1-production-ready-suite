"""名前で探す一覧の、Oracle での既定の並び（#2765）。

画面の ``compareNames``（``@production-ready/ui``）と同じ考え方で、数字の連続を数値の順に比べる。
サーバー側でページングする一覧は、ページングの前にこの順で並べる。
"""

from __future__ import annotations


def natural_name_order_sql(expression: str) -> str:
    """名前の数字の連続を桁数と値で比較する ``ORDER BY`` の式。SQL の内部の列式だけを受け取る。

    全角の数字をそろえ、先頭のゼロを外した桁数を固定幅で前置する（数字の連続は 999 桁まで）。
    数値への変換はせず、Oracle の NUMBER の精度より長い数字も比較する。
    """
    normalized = f"TRANSLATE({expression}, '０１２３４５６７８９', '0123456789')"
    significant = "COALESCE(LTRIM(name_token, '0'), '0')"
    return (
        "NLSSORT(("  # nosec B608 - 列式は呼び出し元の固定の SQL だけ（利用者の値は bind で渡す）
        "SELECT LISTAGG("
        f"CASE WHEN REGEXP_LIKE(name_token, '^[0-9]+$') "
        f"THEN LPAD(LENGTH({significant}), 3, '0') || {significant} "
        "ELSE name_token END, '') WITHIN GROUP (ORDER BY token_index) "
        "FROM (SELECT LEVEL AS token_index, "
        f"REGEXP_SUBSTR({normalized}, '[0-9]+|[^0-9]+', 1, LEVEL) AS name_token "
        f"FROM dual CONNECT BY LEVEL <= REGEXP_COUNT({normalized}, '[0-9]+|[^0-9]+'))"
        "), 'NLS_SORT=JAPANESE_M_CI')"
    )


def name_order_by_sql(name: str, unique_id: str) -> str:
    """名前の自然順 → 表記の差 → 一意な ID の ``ORDER BY`` の並び。

    同じ名前でも、ページ送りと取得し直しで順が変わらない。
    """
    return (
        f"{natural_name_order_sql(name)}, NLSSORT({name}, 'NLS_SORT=JAPANESE_M'), "
        f"{name} ASC, {unique_id} ASC"
    )


def _keyset_keys(columns: list[tuple[str, str]]) -> list[tuple[str, str]]:
    keys: list[tuple[str, str]] = []
    for column, bind in columns:
        keys += [(natural_name_order_sql(column), natural_name_order_sql(bind)), (column, bind)]
    return keys


def names_order_by_sql(*columns: str) -> str:
    """複数の名前の列（owner → オブジェクト名など）の ``ORDER BY``。列ごとに自然順 → 元の値。"""
    return ", ".join(f"{natural_name_order_sql(column)}, {column}" for column in columns)


def names_keyset_after_sql(columns: list[tuple[str, str]]) -> str:
    """``names_order_by_sql`` の順で、行が cursor（列ごとの bind）より後ろにある条件。

    ``columns`` は ``(列の式, ":bind")`` の組。cursor には元の値を入れる。
    """
    condition = ""
    for left, right in reversed(_keyset_keys(columns)):
        condition = (
            f"{left} > {right}"
            if not condition
            else f"({left} > {right} OR ({left} = {right} AND {condition}))"
        )
    return condition
