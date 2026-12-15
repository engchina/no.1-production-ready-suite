"""名前の Python での並び（#2765）。"""

from pr_backend_core.name_order import natural_name_key


def test_natural_name_key_orders_like_the_screen() -> None:
    names = [
        "漢字",
        "カキク",
        "あいう",
        "Beta",
        "alpha",
        "item_10",
        "item_2",
        "１００_a",
        "20_a",
        "3_a",
        "#tag",
    ]
    assert sorted(names, key=natural_name_key) == [
        "#tag",
        "3_a",
        "20_a",
        "１００_a",
        "alpha",
        "Beta",
        "item_2",
        "item_10",
        "あいう",
        "カキク",
        "漢字",
    ]


def test_natural_name_key_is_stable_for_folded_duplicates() -> None:
    assert sorted(["ＡＢＣ", "abc", "ABC"], key=natural_name_key) == ["ABC", "abc", "ＡＢＣ"]


def test_natural_name_key_ignores_accents_and_voicing_like_the_screen() -> None:
    assert sorted(["Zeta", "あ", "École", "ガ", "カ", "Eagle"], key=natural_name_key) == [
        "Eagle",
        "École",
        "Zeta",
        "あ",
        "カ",
        "ガ",
    ]


def test_names_keyset_after_sql_compares_natural_then_raw_per_column() -> None:
    from pr_backend_core.oracle_name_order import names_keyset_after_sql, names_order_by_sql

    order = names_order_by_sql("o.OWNER", "o.NAME")
    assert ", o.OWNER, " in order
    assert order.endswith(", o.NAME")
    after = names_keyset_after_sql([("o.OWNER", ":a"), ("o.NAME", ":b")])
    assert after.endswith("o.NAME > :b))))))")
    assert after.count(" OR ") == 3
