"""チャットの「会話の履歴」のキーワード検索（#7301）。"""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from pr_backend_core.chat_history_search import (
    CHAT_HISTORY_QUERY_MAX_LENGTH,
    ChatHistoryMatch,
    ChatHistorySearchRequest,
    chat_history_like_pattern,
    chat_history_match,
)


def _marked(text: str, ranges: list[tuple[int, int]]) -> list[str]:
    return [text[start:end] for start, end in ranges]


def test_request_strips_and_limits_query() -> None:
    assert ChatHistorySearchRequest(query="  在庫 差 ").query == "在庫 差"
    for bad in ("", "   ", "\u3000", "あ" * (CHAT_HISTORY_QUERY_MAX_LENGTH + 1)):
        with pytest.raises(ValidationError):
            ChatHistorySearchRequest(query=bad)


def test_like_pattern_treats_symbols_as_characters() -> None:
    assert chat_history_like_pattern("50%_a\\b") == "%50\\%\\_a\\\\b%"


@pytest.mark.parametrize("query", ["50%", "A_B", "a\\b", ".*", "(x"])
def test_symbols_match_only_themselves(query: str) -> None:
    found = chat_history_match(query, title="", texts=[("m1", f"前{query}後")])
    assert found is not None
    assert _marked(found.excerpt, found.excerpt_ranges) == [query]
    assert chat_history_match(query, title="50 AxB ab", texts=[("m1", "50 AxB ab")]) is None


def test_title_and_first_matching_text() -> None:
    found = chat_history_match(
        "index",
        title="Index の設計",
        texts=[("m3", "関係の無い文"), ("m2", "INDEX を使う"), ("m1", "index")],
    )
    assert found is not None
    assert _marked("Index の設計", found.title_ranges) == ["Index"]
    assert found.item_id == "m2"
    assert _marked(found.excerpt, found.excerpt_ranges) == ["INDEX"]


def test_title_only_has_no_excerpt() -> None:
    assert chat_history_match("設計", title="表の設計", texts=[("m1", "別の話")]) == (
        ChatHistoryMatch(title_ranges=[(2, 4)])
    )


def test_excerpt_drops_markdown_and_line_breaks() -> None:
    text = (
        "# 見出し\n\n- **担当**：[手順](https://example.com/a)と\n在庫の`差`を表にする\n\n"
        "| 品目 | 差 |\n|---|---|\n| STOCK_QTY | 3 |"
    )
    found = chat_history_match("在庫", title="", texts=[("m1", text)])
    assert found is not None
    assert found.excerpt == "…出し 担当：手順と 在庫の差を表にする 品目 差 STOCK_QTY 3"
    assert _marked(found.excerpt, found.excerpt_ranges) == ["在庫"]


@pytest.mark.parametrize(
    ("query", "text", "excerpt"),
    [
        ("在庫", "在庫 > 5 のとき", "在庫 > 5 のとき"),
        ("在庫", "在庫 - 出荷 = 差", "在庫 - 出荷 = 差"),
        ("在庫", "| 在庫の差 | 3 |", "在庫の差 3"),
        ("手順", "[手順書](https://example.com/a)", "手順書"),
        ("**", "**在庫**の差", "**在庫**の差"),
        ("example", "[手順書](https://example.com/a)", "…](https://example.com/a)"),
    ],
)
def test_marks_next_to_the_match(query: str, text: str, excerpt: str) -> None:
    """一致の直後の記号は行頭の記号ではない。一致をまたぐ表・リンクは両側とも外す。"""
    found = chat_history_match(query, title="", texts=[("m1", text)])
    assert found is not None
    assert found.excerpt == excerpt
    assert _marked(found.excerpt, found.excerpt_ranges) == [query]


def test_long_text_is_cut_around_match_without_splitting_characters() -> None:
    family = "👨\u200d👩\u200d👧"
    text = "あ" * 50 + family + "い" * 7 + "在庫" + "う" * 79 + "か\u3099" + "え" * 50
    found = chat_history_match("在庫", title="", texts=[("m1", text)])
    assert found is not None
    assert found.excerpt.startswith(f"…{family}い")
    assert found.excerpt.endswith("うか\u3099…")
    assert _marked(found.excerpt, found.excerpt_ranges) == ["在庫"]
