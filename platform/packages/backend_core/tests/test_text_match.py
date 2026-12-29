"""表記の違いだけを同じとみなす（#7419）。見本は画面のテストと共通。"""

import json
from pathlib import Path

import pytest

from pr_backend_core.text_match import (
    contains_match,
    find_match,
    match_contains_sql,
    match_key,
    match_key_sql,
    match_terms,
)

SAMPLES = json.loads((Path(__file__).parent / "text_match_samples.json").read_text("utf-8"))


@pytest.mark.parametrize(("left", "right"), SAMPLES["same"])
def test_spelling_variants_are_same(left: str, right: str) -> None:
    assert match_key(left) == match_key(right)


@pytest.mark.parametrize(("left", "right"), SAMPLES["different"])
def test_different_words_stay_different(left: str, right: str) -> None:
    assert match_key(left) != match_key(right)


def test_keys_match_shared_samples() -> None:
    assert {text: match_key(text) for text in SAMPLES["keys"]} == SAMPLES["keys"]
    assert match_key(None) == ""


def test_sql_uses_the_given_expression_only() -> None:
    sql = match_key_sql("d.file_name")

    assert 'PASSING d.file_name AS "x"' in sql
    assert sql.isascii()
    assert "PASSING d.file_name AS" in match_contains_sql("d.file_name", "term")
    assert ':term AS "q"' in match_contains_sql("d.file_name", "term")


@pytest.mark.parametrize(
    ("query", "text", "matched"),
    [
        ("hrm portal", "社内ＨＲＭ　Ｐｏｒｔａｌの手順", "ＨＲＭ　Ｐｏｒｔａｌ"),
        ("ガイド", "新ｶﾞｲﾄﾞです", "ｶﾞｲﾄﾞ"),
        ("(株)", "東京㈱支店", "㈱"),
        ("10~20", "範囲は 10 〜 20 まで", "10 〜 20"),
        ("が", "これか\u3099ある", "か\u3099"),
    ],
)
def test_find_match_returns_the_original_range(query: str, text: str, matched: str) -> None:
    span = find_match(query, text)

    assert span is not None
    assert text[span[0] : span[1]] == matched


def test_find_and_contains_without_a_match() -> None:
    assert find_match("無い", "ある") is None
    assert find_match(" ", "ある") is None
    assert contains_match("hrm", None, "ＨＲＭ") and not contains_match("hrm", None, "HR")
    assert match_terms("　ＨＲＭ  ガイド \u200b") == ["hrm", "ガイド"]
